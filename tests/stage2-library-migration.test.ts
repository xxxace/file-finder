import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
    initLibraryDb,
    closeLibraryDb,
    getLibraryDb,
    snapshotLibraryTo,
} from '../electron/server/libraryDb';
import { normalizeActorName } from '../electron/server/assistant/textNormalize';

const EXPECTED_TABLES = [
    'works',
    'work_locations',
    'actors',
    'actor_aliases',
    'actor_site_refs',
    'work_actors',
    'scrape_hits',
];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

test('initLibraryDb creates 7 tables, seeds ALIAS_MAP, migrates legacy files idempotently', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-library-mig-'));
    try {
        const hitsLines = [
            JSON.stringify({
                id: 'SSIS-001',
                hitSite: 'javbus',
                coverUrl: 'https://ex/ssis001.jpg',
                title: 'Sample Work 1',
                actresses: [{ name: '三上悠亚', link: 'https://www.javbus.com/star/ok8' }],
                at: '2026-01-01T00:00:00.000Z',
            }),
            JSON.stringify({
                id: 'SSIS-002',
                hitSite: 'javbus',
                coverUrl: 'https://ex/ssis002.jpg',
                title: 'Sample Work 2',
                actresses: [],
                at: '2026-01-01T01:00:00.000Z',
            }),
            JSON.stringify({
                id: 'SSIS-002',
                hitSite: 'javbus',
                coverUrl: '',
                title: null,
                actresses: [],
                at: '2026-01-02T00:00:00.000Z',
            }),
        ];
        fs.writeFileSync(path.join(tmpDir, 'assistant-hits.jsonl'), `${hitsLines.join('\n')}\n`, 'utf8');

        const javbusCache = {
            '三上悠亚': {
                matchedName: '三上悠亜',
                avatarUrl: 'https://ex/1.jpg',
                starId: 'ok8',
                updatedAt: 1000,
            },
        };
        fs.writeFileSync(
            path.join(tmpDir, 'javbus-actresses.json'),
            JSON.stringify(javbusCache, null, 2),
            'utf8',
        );

        await initLibraryDb(tmpDir);
        const db = getLibraryDb();

        // 1. All 7 tables exist
        const tables = db.prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
        ).all() as Array<{ name: string }>;
        const tableSet = new Set(tables.map((t) => t.name));
        for (const expected of EXPECTED_TABLES) {
            assert.equal(tableSet.has(expected), true, `Missing table: ${expected}`);
        }

        // 2. scrape_hits has SSIS-001 (tombstone = 0) and SSIS-002 (tombstone = 1)
        const hitsRows = db.prepare(
            'SELECT work_key, field_kind, hit_site, cover_url, tombstone FROM scrape_hits ORDER BY work_key'
        ).all() as Array<{
            work_key: string;
            field_kind: string;
            hit_site: string;
            cover_url: string | null;
            tombstone: number;
        }>;
        assert.equal(hitsRows.length, 2);
        assert.equal(hitsRows[0].work_key, 'SSIS-001');
        assert.equal(hitsRows[0].field_kind, 'cover');
        assert.equal(hitsRows[0].tombstone, 0);
        assert.equal(hitsRows[0].cover_url, 'https://ex/ssis001.jpg');

        assert.equal(hitsRows[1].work_key, 'SSIS-002');
        assert.equal(hitsRows[1].field_kind, 'cover');
        assert.equal(hitsRows[1].tombstone, 1);

        // 3. works is empty (cover-only hits never seed works.meta_updated_at)
        const worksCount = (db.prepare('SELECT COUNT(*) AS cnt FROM works').get() as { cnt: number }).cnt;
        assert.equal(worksCount, 0);

        // 4. actors has 三上悠亜 with UUID actor_id, actor_site_refs has ('javbus', '/star/ok8')
        const actorRow = db.prepare(
            'SELECT actor_id, canonical_name, avatar_url, avatar_source FROM actors WHERE canonical_name = ?'
        ).get('三上悠亜') as {
            actor_id: string;
            canonical_name: string;
            avatar_url: string;
            avatar_source: string;
        } | undefined;
        assert.ok(actorRow, 'Expected actor 三上悠亜');
        assert.match(actorRow.actor_id, UUID_RE);
        assert.equal(actorRow.avatar_url, 'https://ex/1.jpg');
        assert.equal(actorRow.avatar_source, 'javbus');

        const siteRefRow = db.prepare(
            'SELECT actor_id FROM actor_site_refs WHERE site_id = ? AND external_key = ?'
        ).get('javbus', '/star/ok8') as { actor_id: string } | undefined;
        assert.ok(siteRefRow, 'Expected actor_site_refs for /star/ok8');
        assert.equal(siteRefRow.actor_id, actorRow.actor_id);

        // 5. actor_aliases has scraped alias 三上悠亚 AND seed ALIAS_MAP entries (e.g. 河北彩伽 -> 河北彩花)
        const scrapedAlias = db.prepare(
            'SELECT alias_raw, actor_id, source FROM actor_aliases WHERE alias_norm = ?'
        ).get(normalizeActorName('三上悠亚')) as {
            alias_raw: string;
            actor_id: string;
            source: string;
        } | undefined;
        assert.ok(scrapedAlias);
        assert.equal(scrapedAlias.actor_id, actorRow.actor_id);
        assert.equal(scrapedAlias.source, 'scraped');

        const seedAlias = db.prepare(
            'SELECT a.canonical_name, al.source FROM actor_aliases al JOIN actors a ON a.actor_id = al.actor_id WHERE al.alias_norm = ?'
        ).get(normalizeActorName('河北彩伽')) as {
            canonical_name: string;
            source: string;
        } | undefined;
        assert.ok(seedAlias, 'Expected seed alias 河北彩伽');
        assert.equal(seedAlias.canonical_name, '河北彩花');
        assert.equal(seedAlias.source, 'seed');

        // 6. Migrated files renamed, originals gone
        assert.equal(fs.existsSync(path.join(tmpDir, 'assistant-hits.jsonl')), false);
        assert.equal(fs.existsSync(path.join(tmpDir, 'assistant-hits.jsonl.migrated')), true);
        assert.equal(fs.existsSync(path.join(tmpDir, 'javbus-actresses.json')), false);
        assert.equal(fs.existsSync(path.join(tmpDir, 'javbus-actresses.json.migrated')), true);

        // Snapshot counts before second init
        const countOf = (tbl: string) =>
            (getLibraryDb().prepare(`SELECT COUNT(*) AS cnt FROM ${tbl}`).get() as { cnt: number }).cnt;
        const beforeCounts = Object.fromEntries(EXPECTED_TABLES.map((t) => [t, countOf(t)]));

        // 7. Idempotent second init
        await initLibraryDb(tmpDir);
        const afterCounts = Object.fromEntries(EXPECTED_TABLES.map((t) => [t, countOf(t)]));
        assert.deepEqual(afterCounts, beforeCounts);

        // 8. snapshotLibraryTo works
        const snapPath = path.join(tmpDir, 'snap.sqlite');
        await snapshotLibraryTo(snapPath);
        assert.equal(fs.existsSync(snapPath), true);

        await closeLibraryDb();
    } finally {
        await closeLibraryDb().catch(() => {});
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});
