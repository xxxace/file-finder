import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { ensureGfriendsIndex } from '../electron/server/assistant/pipelines/gfriends';
import {
    compactHits,
    loadHits,
    exportActiveHits,
    mergeHits,
    appendHit,
    type HitRecord,
} from '../electron/server/assistant/stores/hits';

process.env.NODE_ENV = 'test';

test('1. gfriends migrates legacy filetree.json to filetree.zst, deletes legacy json, and reads back identically', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-gfriends-test-'));
    try {
        const cacheDir = path.join(tmpDir, 'gfriends');
        await fs.mkdir(cacheDir, { recursive: true });

        const actors: Record<string, string> = {};
        for (let i = 0; i < 500; i++) {
            const name = `Actress_${String(i).padStart(3, '0')}`;
            actors[name] = `Content/A/${name}.jpg`;
        }
        const legacyIndex = {
            version: '1.0',
            updatedAt: Date.now(),
            actors,
        };
        const legacyJsonPath = path.join(cacheDir, 'filetree.json');
        const zstPath = path.join(cacheDir, 'filetree.zst');
        const rawJson = JSON.stringify(legacyIndex);
        await fs.writeFile(legacyJsonPath, rawJson, 'utf8');

        const loaded = await ensureGfriendsIndex(tmpDir, false);
        assert.deepEqual(loaded, legacyIndex);

        // Legacy filetree.json must be deleted
        await assert.rejects(fs.stat(legacyJsonPath), { code: 'ENOENT' });

        // New filetree.zst must exist and be significantly smaller than JSON
        const zstStat = await fs.stat(zstPath);
        assert.ok(zstStat.size > 0, 'filetree.zst should be non-empty');
        assert.ok(
            zstStat.size < Buffer.byteLength(rawJson, 'utf8') * 0.5,
            `expected zst (${zstStat.size}) to be < 50% of json (${Buffer.byteLength(rawJson, 'utf8')})`,
        );

        // Decompressing filetree.zst directly yields identical JSON
        const zstBuf = await fs.readFile(zstPath);
        const decompressed = zlib.zstdDecompressSync(zstBuf).toString('utf8');
        assert.deepEqual(JSON.parse(decompressed), legacyIndex);

        // Subsequent call reads directly from filetree.zst
        const reloaded = await ensureGfriendsIndex(tmpDir, false);
        assert.deepEqual(reloaded, legacyIndex);
    } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
    }
});

test('2. compactHits removes duplicate ids and tombstone lines, keeping only latest active records', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-hits-compact-'));
    try {
        const jsonlPath = path.join(tmpDir, 'assistant-hits.jsonl');
        const lines = [
            JSON.stringify({
                id: 'SSNI-001',
                hitSite: 'siteA',
                coverUrl: 'https://example.com/old.jpg',
                title: 'Old Title',
                actresses: [{ name: 'A' }],
                at: '2026-01-01T00:00:00.000Z',
            }),
            JSON.stringify({
                id: 'SSNI-001',
                hitSite: 'siteB',
                coverUrl: 'https://example.com/new.jpg',
                title: 'New Title',
                actresses: [{ name: 'A' }],
                at: '2026-02-01T00:00:00.000Z',
            }),
            JSON.stringify({
                id: 'DEAD-002',
                hitSite: 'siteA',
                coverUrl: 'https://example.com/dead.jpg',
                title: 'Dead',
                actresses: [],
                at: '2026-01-10T00:00:00.000Z',
            }),
            JSON.stringify({
                id: 'DEAD-002',
                hitSite: '',
                coverUrl: '',
                title: null,
                actresses: [],
                at: '2026-02-10T00:00:00.000Z',
            }),
            JSON.stringify({
                id: 'IPX-100',
                hitSite: 'siteC',
                coverUrl: 'https://example.com/ipx100.jpg',
                title: 'IPX 100',
                actresses: [{ name: 'B' }],
                at: '2026-01-15T00:00:00.000Z',
            }),
        ];
        await fs.writeFile(jsonlPath, `${lines.join('\n')}\n`, 'utf8');

        const stats = await compactHits(tmpDir);
        assert.equal(stats.beforeLines, 5);
        assert.equal(stats.afterLines, 2);

        const afterText = await fs.readFile(jsonlPath, 'utf8');
        const afterLines = afterText.trim().split('\n').filter(Boolean);
        assert.equal(afterLines.length, 2);

        const exported = await exportActiveHits(tmpDir);
        assert.equal(exported.length, 2);
        const map = new Map(exported.map((r) => [r.id, r]));
        assert.equal(map.get('SSNI-001')?.coverUrl, 'https://example.com/new.jpg');
        assert.equal(map.get('IPX-100')?.coverUrl, 'https://example.com/ipx100.jpg');
        assert.equal(map.has('DEAD-002'), false);
    } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
    }
});

test('3. loadHits triggers auto-compaction when totalLines exceeds hits.size * 1.2 + 20', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-hits-autocompact-'));
    try {
        const jsonlPath = path.join(tmpDir, 'assistant-hits.jsonl');
        const lines: string[] = [];
        for (let i = 0; i < 30; i++) {
            lines.push(JSON.stringify({
                id: 'SAME-001',
                hitSite: 'siteA',
                coverUrl: `https://example.com/${i}.jpg`,
                title: `Title ${i}`,
                actresses: [],
                at: `2026-01-${String((i % 28) + 1).padStart(2, '0')}T00:00:00.000Z`,
            }));
        }
        await fs.writeFile(jsonlPath, `${lines.join('\n')}\n`, 'utf8');

        const map = await loadHits(tmpDir);
        assert.equal(map.size, 1);
        assert.equal(map.get('SAME-001')?.coverUrl, 'https://example.com/29.jpg');

        const afterText = await fs.readFile(jsonlPath, 'utf8');
        const afterLines = afterText.trim().split('\n').filter(Boolean);
        assert.equal(afterLines.length, 1);
    } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
    }
});

test('4. mergeHits keeps newer non-tombstone records and does not overwrite newer local records', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-hits-merge-'));
    try {
        const jsonlPath = path.join(tmpDir, 'assistant-hits.jsonl');
        const localRecords: HitRecord[] = [
            {
                id: 'KEEP-LOCAL',
                hitSite: 'localSite',
                coverUrl: 'https://local.example/keep.jpg',
                title: 'Local Newer',
                actresses: [{ name: 'Local' }],
                at: '2026-05-01T10:00:00.000Z',
            },
            {
                id: 'UPDATE-ME',
                hitSite: 'localSite',
                coverUrl: 'https://local.example/old.jpg',
                title: 'Local Older',
                actresses: [{ name: 'Old' }],
                at: '2026-01-01T10:00:00.000Z',
            },
        ];
        await fs.writeFile(
            jsonlPath,
            `${localRecords.map((r) => JSON.stringify(r)).join('\n')}\n`,
            'utf8',
        );

        const incoming: HitRecord[] = [
            {
                id: 'KEEP-LOCAL',
                hitSite: 'remoteSite',
                coverUrl: 'https://remote.example/older.jpg',
                title: 'Remote Older',
                actresses: [{ name: 'Remote' }],
                at: '2026-03-01T10:00:00.000Z',
            },
            {
                id: 'UPDATE-ME',
                hitSite: 'remoteSite',
                coverUrl: 'https://remote.example/newer.jpg',
                title: 'Remote Newer',
                actresses: [{ name: 'New' }],
                at: '2026-06-01T10:00:00.000Z',
            },
            {
                id: 'ADD-NEW',
                hitSite: 'remoteSite',
                coverUrl: 'https://remote.example/new.jpg',
                title: 'Brand New',
                actresses: [{ name: 'Brand' }],
                at: '2026-04-01T10:00:00.000Z',
            },
            {
                id: 'IGNORE-TOMBSTONE',
                hitSite: '',
                coverUrl: '',
                title: null,
                actresses: [],
                at: '2026-07-01T10:00:00.000Z',
            },
        ];

        const res = await mergeHits(tmpDir, incoming);
        assert.deepEqual(res, { added: 1, updated: 1 });

        const merged = await loadHits(tmpDir);
        assert.equal(merged.size, 3);
        assert.equal(merged.get('KEEP-LOCAL')?.coverUrl, 'https://local.example/keep.jpg');
        assert.equal(merged.get('UPDATE-ME')?.coverUrl, 'https://remote.example/newer.jpg');
        assert.equal(merged.get('ADD-NEW')?.coverUrl, 'https://remote.example/new.jpg');
        assert.equal(merged.has('IGNORE-TOMBSTONE'), false);

        // Verify no leftover .tmp files
        const files = await fs.readdir(tmpDir);
        assert.equal(files.some((f) => f.endsWith('.tmp')), false);
    } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
    }
});

test('5. concurrent appendHit with compactHits and mergeHits never loses appended records', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-hits-race-'));
    try {
        const jsonlPath = path.join(tmpDir, 'assistant-hits.jsonl');
        const seedLines: string[] = [];
        for (let i = 0; i < 40; i++) {
            seedLines.push(JSON.stringify({
                id: 'SEED-001',
                hitSite: 'seedSite',
                coverUrl: `https://seed.example/${i}.jpg`,
                title: `Seed ${i}`,
                actresses: [],
                at: `2026-01-01T00:00:${String(i).padStart(2, '0')}.000Z`,
            }));
        }
        await fs.writeFile(jsonlPath, `${seedLines.join('\n')}\n`, 'utf8');

        const recA: HitRecord = {
            id: 'APPEND-A',
            hitSite: 'siteA',
            coverUrl: 'https://example.com/a.jpg',
            title: 'A',
            actresses: [],
            at: '2026-06-01T00:00:00.000Z',
        };
        const recB: HitRecord = {
            id: 'MERGE-B',
            hitSite: 'siteB',
            coverUrl: 'https://example.com/b.jpg',
            title: 'B',
            actresses: [],
            at: '2026-06-01T00:01:00.000Z',
        };
        const recC: HitRecord = {
            id: 'APPEND-C',
            hitSite: 'siteC',
            coverUrl: 'https://example.com/c.jpg',
            title: 'C',
            actresses: [],
            at: '2026-06-01T00:02:00.000Z',
        };

        const compactPromise = compactHits(tmpDir);
        appendHit(tmpDir, recA);
        const mergePromise = mergeHits(tmpDir, [recB]);
        appendHit(tmpDir, recC);

        await Promise.all([compactPromise, mergePromise]);
        // Flush queued lock operations by awaiting one more locked call
        await compactHits(tmpDir);

        const loaded = await loadHits(tmpDir);
        assert.equal(loaded.get('SEED-001')?.coverUrl, 'https://seed.example/39.jpg');
        assert.equal(loaded.get('APPEND-A')?.coverUrl, 'https://example.com/a.jpg');
        assert.equal(loaded.get('MERGE-B')?.coverUrl, 'https://example.com/b.jpg');
        assert.equal(loaded.get('APPEND-C')?.coverUrl, 'https://example.com/c.jpg');
    } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
    }
});

test('6. withHitsLock does not emit unhandledRejection when a locked operation rejects', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-hits-reject-'));
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
    process.on('unhandledRejection', onUnhandled);
    try {
        // Use a regular file path as dataDir so mkdir inside writeHitsAtomic rejects
        const fileAsDir = path.join(tmpDir, 'not-a-dir');
        await fs.writeFile(fileAsDir, 'occupied', 'utf8');

        await assert.rejects(
            mergeHits(fileAsDir, [{
                id: 'ERR-1',
                hitSite: 'site',
                coverUrl: 'https://example.com/err.jpg',
                title: 'Err',
                actresses: [],
                at: '2026-06-01T00:00:00.000Z',
            }]),
        );

        await new Promise((r) => setImmediate(r));
        assert.equal(unhandled.length, 0, 'expected no unhandledRejection from withHitsLock');
    } finally {
        process.off('unhandledRejection', onUnhandled);
        await fs.rm(tmpDir, { recursive: true, force: true });
    }
});
