import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { initLibraryDb, closeLibraryDb, getLibraryDb } from '../electron/server/repos/libraryDb';
import {
    applyActorProfile,
    exportLibrarySnapshot,
    getActorDetail,
    getActorProfileOverride,
    getScrapeHit,
    listActorProfileCandidates,
    listPendingActorProfiles,
    markScrapeTombstone,
    mergeActors,
    mergeLibrarySnapshot,
    saveScrapeHit,
    splitMergedActor,
    upsertActorProfile,
    upsertActorProfileOverride,
    upsertWorkAndActors,
} from '../electron/server/repos/libraryRepo';
import { createLibraryRoutes } from '../electron/server/routes/library';
import { createRouteTable } from '../electron/server/routes/types';
import { normalizeActorName } from '../electron/server/assistant/lib/textNormalize';
import type { MinnanoDetailProfile } from '../electron/server/assistant/scrape/providers/minnanoParser';

async function withTempDb(fn: () => Promise<void>): Promise<void> {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-stageA-actor-'));
    try {
        await initLibraryDb(tmpDir);
        await fn();
    } finally {
        await closeLibraryDb();
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

function makeProfile(overrides: Partial<MinnanoDetailProfile> = {}): MinnanoDetailProfile {
    return {
        minnano_id: '10001',
        minnano_name: '测试演员甲',
        kana: 'てすとこう',
        romaji: 'Test Kou',
        birthday: '1999-02-03',
        bloodType: 'A',
        heightCm: '162',
        bustCm: '86',
        waistCm: '58',
        hipCm: '85',
        cup: 'D',
        birthplace: '東京都',
        debutYear: '2020',
        agency: 'TestAgency',
        hobby: '読書',
        activeYears: '2020年 -',
        sizeRaw: 'T162 / B86(D) / W58 / H85 / S',
        shoeSize: '',
        aliases: ['旧艺名甲', 'TestAliasA'],
        aliasReadings: [{ name: '旧艺名甲', kana: 'きゅうこう', romaji: 'TestAliasA' }],
        tags: ['TagA'],
        ...overrides,
    };
}

test('libraryDb migrates legacy database with actor_profile_overrides and actors.manual_fields_json', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-stageA-legacy-'));
    try {
        const legacyConn = new DatabaseSync(path.join(tmpDir, 'library.sqlite'));
        legacyConn.exec(`
            CREATE TABLE actors (
                actor_id TEXT PRIMARY KEY,
                canonical_name TEXT NOT NULL,
                bio_json TEXT,
                updated_at INTEGER
            );
        `);
        legacyConn.close();

        await initLibraryDb(tmpDir);
        const conn = getLibraryDb();
        const cols = conn.prepare('PRAGMA table_info(actors)').all() as Array<{ name: string }>;
        assert.equal(cols.some((c) => c.name === 'manual_fields_json'), true);
        const tbl = conn
            .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'actor_profile_overrides'")
            .get() as { name: string } | undefined;
        assert.equal(tbl?.name, 'actor_profile_overrides');
    } finally {
        await closeLibraryDb();
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('applyActorProfile merges bio, respects manual_fields_json locks, unlocks explicitly via route, and skips conflicting aliases', async () => {
    await withTempDb(async () => {
        const a1 = await upsertActorProfile({
            canonicalName: '演员一号',
            gender: 'female',
            bio: { birthday: '1995-01-01', heightCm: '170', agency: '' },
        });
        assert.equal(a1.ok, true);
        if (!a1.ok) return;

        // 另一位演员占用了某别名与某规范名（含简繁变体）
        const a2 = await upsertActorProfile({
            canonicalName: '亚衣占用',
            gender: 'female',
            aliases: ['碰撞别名'],
        });
        assert.equal(a2.ok, true);

        const detailBefore = getActorDetail(a1.actorId);
        assert.ok(detailBefore);
        assert.equal(detailBefore.manualFields.includes('birthday'), true);
        assert.equal(detailBefore.manualFields.includes('heightCm'), true);
        assert.equal(detailBefore.manualFields.includes('agency'), true, 'clearing field still locks it');

        const res1 = await applyActorProfile({
            actorId: a1.actorId,
            minnanoId: '5001',
            profile: makeProfile({
                minnano_name: '站点演员一号',
                birthday: '1999-12-31',
                heightCm: '155',
                agency: 'ScrapedAgency',
                birthplace: '神奈川県',
                sizeRaw: 'T155 / B86(D) / W58 / H85',
                aliases: ['碰撞别名', '亜衣占用', '合法新别名'],
            }),
        });

        assert.equal(res1.ok, true);
        assert.equal(res1.aliasConflicts.includes('碰撞别名'), true);
        assert.equal(res1.aliasConflicts.includes('亜衣占用'), true, 'catches canonical_name toKanjiVariant collision');
        assert.equal(res1.aliasConflicts.includes('合法新别名'), false);

        const detailAfter = getActorDetail(a1.actorId)!;
        const bio1 = JSON.parse(detailAfter.bioJson!);
        assert.equal(bio1.birthday, '1995-01-01', 'locked birthday preserved');
        assert.equal(bio1.heightCm, '170', 'locked heightCm preserved');
        assert.equal(bio1.agency, undefined, 'cleared & locked agency not overwritten');
        assert.equal(bio1.sizeRaw, undefined, 'sizeRaw not rewritten when size field locked');
        assert.equal(bio1.birthplace, '神奈川県');
        assert.equal(bio1._src, 'minnano');
        assert.equal(typeof bio1._at, 'number');
        assert.equal(bio1._at < 10_000_000_000, true, '_at stored in Unix seconds');
        assert.equal('minnano_id' in bio1, false);
        assert.equal(detailAfter.siteRefs.some((r) => r.siteId === 'minnano' && r.externalKey === '5001'), true);
        assert.equal(detailAfter.aliases.some((al) => al.aliasRaw === '合法新别名' && al.source === 'minnano'), true);
        assert.equal(detailAfter.aliases.some((al) => al.aliasRaw === '站点演员一号' && al.source === 'minnano'), true);
        assert.equal(detailAfter.aliases.some((al) => al.aliasRaw === 'てすとこう'), false, 'kana never enters actor_aliases');

        // Explicit unlock via /library/actor/profile route
        const sendJson = ((res: any, body: unknown, status?: number) => {
            res.status = status ?? 200;
            res.body = body;
        }) as any;
        const router = createRouteTable(sendJson);
        router.register(createLibraryRoutes({ dataDir: os.tmpdir(), drives: async () => [], sendJson }));
        const fakeRes = { status: 0, body: null as any, writeHead: () => {}, end: () => {} };
        await router.dispatch(
            {
                method: 'POST',
                params: new URLSearchParams(),
                body: {
                    actorId: a1.actorId,
                    canonicalName: '演员一号',
                    bio: {},
                    unlock: ['birthday', 'heightCm', 'agency', 'not_allowed_field'],
                },
            } as any,
            fakeRes as any,
            '/library/actor/profile',
        );
        assert.equal(fakeRes.status, 200);
        const unlocked = getActorDetail(a1.actorId)!;
        assert.deepEqual(unlocked.manualFields, []);

        // Now re-applying updates unlocked fields & replaces old minnano ref when id changes
        await applyActorProfile({
            actorId: a1.actorId,
            minnanoId: '5002',
            profile: makeProfile({
                birthday: '1999-12-31',
                heightCm: '155',
                agency: 'ScrapedAgency',
                sizeRaw: 'T155 / B86(D) / W58 / H85',
                birthplace: '', // empty must NOT overwrite existing 神奈川県
                aliases: [],
            }),
        });
        const finalDetail = getActorDetail(a1.actorId)!;
        const finalBio = JSON.parse(finalDetail.bioJson!);
        assert.equal(finalBio.birthday, '1999-12-31');
        assert.equal(finalBio.birthplace, '神奈川県', 'empty value keeps old value');
        assert.equal(finalBio.sizeRaw, 'T155 / B86(D) / W58 / H85');
        const minnanoRefs = finalDetail.siteRefs.filter((r) => r.siteId === 'minnano');
        assert.deepEqual(minnanoRefs, [{ siteId: 'minnano', externalKey: '5002' }]);
    });
});

test('applyActorProfile ref_conflict aborts write and marks pending tombstone; markScrapeTombstone updates payload on conflict', async () => {
    await withTempDb(async () => {
        const a1 = await upsertActorProfile({ canonicalName: '占用者甲', gender: 'female' });
        const a2 = await upsertActorProfile({ canonicalName: '冲突者乙', gender: 'female' });
        assert.equal(a1.ok && a2.ok, true);
        if (!a1.ok || !a2.ok) return;

        await applyActorProfile({ actorId: a1.actorId, minnanoId: '7777', profile: makeProfile() });
        const conflictRes = await applyActorProfile({
            actorId: a2.actorId,
            minnanoId: '7777',
            profile: makeProfile({ birthplace: '大阪府' }),
        });
        assert.equal(conflictRes.ok, false);
        assert.equal(conflictRes.refConflict, true);
        assert.equal(conflictRes.occupiedByActorId, a1.actorId);

        const a2Detail = getActorDetail(a2.actorId)!;
        assert.equal(a2Detail.siteRefs.length, 0);
        assert.equal(JSON.parse(a2Detail.bioJson || '{}').birthplace, undefined);

        const hit = getScrapeHit(a2.actorId, 'actor_bio');
        assert.equal(hit?.tombstone, true);
        assert.equal((hit?.payload as { reason?: string })?.reason, 'ref_conflict');

        // markScrapeTombstone ON CONFLICT updates hit_site & payload_json
        await markScrapeTombstone(a2.actorId, 'actor_bio', {
            hitSite: 'minnano',
            payload: { reason: 'ambiguous', subtype: 'multiple_equal', searchWord: '冲突者乙', candidates: [{ id: '1', name: 'X', kana: '', romaji: '', url: 'u' }] },
        });
        const updatedHit = getScrapeHit(a2.actorId, 'actor_bio');
        assert.equal(updatedHit?.hitSite, 'minnano');
        assert.equal((updatedHit?.payload as { reason?: string })?.reason, 'ambiguous');
    });
});

test('listActorProfileCandidates buckets, unconsumed override consumption, partial override patch & pending list', async () => {
    await withTempDb(async () => {
        const uPending = await upsertActorProfile({ canonicalName: '待补演员', gender: 'female' });
        const uDoneRef = await upsertActorProfile({ canonicalName: '存量有Ref', gender: 'female' });
        const uTomb = await upsertActorProfile({ canonicalName: '墓碑演员', gender: 'female' });
        const uDep = await upsertActorProfile({ canonicalName: '废弃演员', gender: 'female' });
        const uMale = await upsertActorProfile({ canonicalName: '男演员', gender: 'male' });
        const uHidden = await upsertActorProfile({ canonicalName: '移出墙演员', gender: 'female' });
        const uNoWork = await upsertActorProfile({ canonicalName: '无作品演员', gender: 'female' });
        assert.equal(uPending.ok && uDoneRef.ok && uTomb.ok && uDep.ok && uMale.ok && uHidden.ok && uNoWork.ok, true);
        if (!uPending.ok || !uDoneRef.ok || !uTomb.ok || !uDep.ok || !uMale.ok || !uHidden.ok || !uNoWork.ok) return;

        // Give works to everyone except uNoWork
        for (const [idx, nm] of ['待补演员', '存量有Ref', '墓碑演员', '废弃演员', '男演员', '移出墙演员'].entries()) {
            await upsertWorkAndActors({
                workKey: `TST-${idx + 1}`,
                title: 'T',
                actors: [{ name: nm }],
                metaSource: 'javbus',
                markMetaComplete: true,
            });
        }
        getLibraryDb().prepare('UPDATE actors SET wall_hidden = 1 WHERE actor_id = ?').run(uHidden.actorId);
        // Legacy ref without scrape_hit
        getLibraryDb().prepare("INSERT INTO actor_site_refs (site_id, external_key, actor_id) VALUES ('minnano', '9001', ?)").run(uDoneRef.actorId);

        await markScrapeTombstone(uTomb.actorId, 'actor_bio', {
            hitSite: 'minnano',
            payload: { reason: 'not_found', subtype: 'zero_candidates', searchWord: '墓碑演员', candidates: [] },
        });
        await upsertActorProfileOverride({ actorId: uDep.actorId, deprecated: true, note: '无资料' });

        const scan1 = listActorProfileCandidates();
        assert.deepEqual(scan1.counts, {
            pending: 1,
            done: 1,
            tombstone: 1,
            refConflict: 0,
            deprecated: 1,
            hidden: 1,
            male: 1,
            noWork: 1,
        });
        assert.deepEqual(scan1.candidates.map((c) => c.actorId), [uPending.actorId]);

        // Partial override patch: set searchWord then toggle deprecated without wiping searchWord
        await upsertActorProfileOverride({ actorId: uTomb.actorId, searchWord: '新搜索词' });
        assert.equal(getActorProfileOverride(uTomb.actorId)?.searchWord, '新搜索词');
        // Tombstone was cleared by override, and unconsumed override puts uTomb into pending
        const scan2 = listActorProfileCandidates();
        assert.equal(scan2.counts.pending, 2);
        assert.equal(scan2.counts.tombstone, 0);

        // Once consumed (applyActorProfile + saveScrapeHit), returns to done and never re-queues
        await applyActorProfile({ actorId: uTomb.actorId, minnanoId: '9002', profile: makeProfile() });
        await saveScrapeHit({ workKey: uTomb.actorId, fieldKind: 'actor_bio', hitSite: 'minnano', payload: { ok: true } });
        const scan3 = listActorProfileCandidates();
        assert.equal(scan3.counts.done, 2);
        assert.equal(scan3.counts.pending, 1);

        // Partial patch deprecated keeps searchWord intact
        await upsertActorProfileOverride({ actorId: uTomb.actorId, deprecated: true });
        const ov = getActorProfileOverride(uTomb.actorId)!;
        assert.equal(ov.deprecated, true);
        assert.equal(ov.searchWord, '新搜索词');

        // Pending list shows tombstones + non-deprecated unconsumed overrides
        await markScrapeTombstone(uPending.actorId, 'actor_bio', {
            hitSite: 'minnano',
            payload: { reason: 'ambiguous', subtype: 'multiple_equal', searchWord: '待补演员', candidates: [{ id: '12', name: '待补演员', kana: 'k', romaji: 'r', url: 'u' }] },
        });
        const pending = listPendingActorProfiles();
        assert.equal(pending.length, 1);
        assert.equal(pending[0].actorId, uPending.actorId);
        assert.equal(pending[0].candidates.length, 1);

        await upsertActorProfileOverride({ actorId: uTomb.actorId, clear: true });
        assert.equal(getActorProfileOverride(uTomb.actorId), null);
    });
});

test('mergeActors, splitMergedActor & mergeLibrarySnapshot preserve locks, refs, overrides and remap actor_bio hits', async () => {
    await withTempDb(async () => {
        const a = await upsertActorProfile({
            canonicalName: '目标演员',
            gender: 'female',
            bio: { birthday: '1991-01-01' },
        });
        const b = await upsertActorProfile({
            canonicalName: '源演员',
            gender: 'female',
            bio: { heightCm: '165', birthplace: '北海道' },
        });
        assert.equal(a.ok && b.ok, true);
        if (!a.ok || !b.ok) return;

        await upsertWorkAndActors({
            workKey: 'W-M1',
            title: 'W',
            actors: [{ name: '源演员' }],
            metaSource: 'javbus',
            markMetaComplete: true,
        });
        getLibraryDb().prepare("INSERT INTO actor_site_refs (site_id, external_key, actor_id) VALUES ('minnano', '111', ?)").run(b.actorId);
        await upsertActorProfileOverride({ actorId: b.actorId, deprecated: true, note: '弃' });
        await saveScrapeHit({ workKey: a.actorId, fieldKind: 'actor_bio', hitSite: 'minnano', payload: { ok: true } });
        await upsertActorProfileOverride({ actorId: a.actorId, searchWord: '目标关键词' });

        await mergeActors(b.actorId, a.actorId);
        const mergedDetail = getActorDetail(a.actorId)!;
        assert.deepEqual(mergedDetail.siteRefs.filter((r) => r.siteId === 'minnano'), [{ siteId: 'minnano', externalKey: '111' }]);
        const mergedBio = JSON.parse(mergedDetail.bioJson!);
        assert.equal(mergedBio.birthplace, '北海道', 'inherits missing bio when inheriting minnano ref');
        assert.equal(mergedDetail.manualFields.includes('heightCm'), true, 'inherits lock of filled key');
        assert.equal(mergedDetail.override?.deprecated, false, 'must NOT inherit deprecated=1 from fromActor');
        assert.equal(mergedDetail.override?.searchWord, '目标关键词');

        // splitMergedActor must NOT wipe toActorId's valid override or active actor_bio hit, only tombstone=1
        await markScrapeTombstone(a.actorId, 'actor_bio', { hitSite: 'minnano', payload: { reason: 'ref_conflict' } });
        const splitRes = await splitMergedActor(a.actorId, normalizeActorName('源演员'));
        assert.ok(splitRes);
        assert.equal(getActorProfileOverride(a.actorId)?.searchWord, '目标关键词');
        assert.equal(getScrapeHit(a.actorId, 'actor_bio'), null, 'only tombstone=1 cleared');

        // Re-save active hit and export snapshot, then merge into a fresh DB with different actor_id
        await saveScrapeHit({ workKey: a.actorId, fieldKind: 'actor_bio', hitSite: 'minnano', payload: { ok: true } });
        const snap = exportLibrarySnapshot();
        assert.equal((snap.actorProfileOverrides?.length ?? 0) >= 1, true);

        const tmpDir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-stageA-snap2-'));
        try {
            await initLibraryDb(tmpDir2);
            const localActor = await upsertActorProfile({
                canonicalName: '目标演员',
                gender: 'female',
                bio: { birthday: '1988-08-08' },
            });
            assert.equal(localActor.ok, true);
            if (!localActor.ok) return;

            // Make incoming actor updated_at newer, local still has locked birthday
            for (const row of snap.actors) {
                if (row.actor_id === a.actorId) row.updated_at = Date.now() + 10_000;
            }
            // Add an unmapped actor_bio hit in snapshot that must be skipped
            snap.scrapeHits.push({
                work_key: 'non-existent-uuid',
                field_kind: 'actor_bio',
                hit_site: 'minnano',
                cover_url: null,
                payload_json: '{}',
                tombstone: 0,
                updated_at: Date.now(),
            });

            await mergeLibrarySnapshot(snap);
            const localDetail = getActorDetail(localActor.actorId)!;
            assert.equal(JSON.parse(localDetail.bioJson!).birthday, '1988-08-08', 'local locked key preserved even when incoming bio_json is newer');
            assert.equal(localDetail.manualFields.includes('heightCm'), true, 'manual_fields_json unioned');
            assert.equal(getActorProfileOverride(localActor.actorId)?.searchWord, '目标关键词', 'override remapped by actorIdMap');
            assert.equal(getScrapeHit(localActor.actorId, 'actor_bio')?.tombstone, false, 'actor_bio hit remapped by actorIdMap');
            assert.equal(getScrapeHit('non-existent-uuid', 'actor_bio'), null, 'unmapped actor_bio hit skipped');
        } finally {
            await closeLibraryDb();
            fs.rmSync(tmpDir2, { recursive: true, force: true });
        }
    });
});
