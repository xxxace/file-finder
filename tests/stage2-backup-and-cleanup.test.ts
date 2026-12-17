import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { initCacheDb, insertCache, closeCacheDb, closeCacheDbForTest } from '../electron/server/repos/cacheRepo';
import { initBinStore, putBin, hasBin, closeBinStoreForTest } from '../electron/utils/binStore';
import { initLibraryDb, closeLibraryDb, getLibraryDb } from '../electron/server/repos/libraryDb';
import {
    upsertWorkAndActors,
    assignManualActors,
    mergeActors,
    updateActorAvatar,
    getWorkDetail,
    listActors,
    getActorDetail,
    collectActorAvatarSigs,
    collectActorAvatarCandidateSigs,
    exportLibrarySnapshot,
    mergeLibrarySnapshot,
    setActorGender,
    setActorWallHidden,
    setActorAvatarSkip,
    unlinkWorkActor,
    type LibraryBackupSnapshot,
} from '../electron/server/repos/libraryRepo';
import { inventoryRedundantStorage, purgeRedundantStorage } from '../electron/server/services/storageCleanup';
import { runBackupToFile, runRestoreFromFile, runMergeCache, mergeAuxiliaryBackupData } from '../electron/server/services/backupService';
import { getScrapeArchive, upsertScrapeArchive } from '../electron/server/repos/scrapeRepo';

process.env.NODE_ENV = 'test';

function makeSig(label: string): string {
    return crypto.createHash('sha1').update(label).digest('hex');
}

const FAKE_WEBP = Buffer.concat([Buffer.from('RIFF\x10\x00\x00\x00WEBPVP8 '), crypto.randomBytes(2048)]);

test('1. storageCleanup protects actors.avatar_sig and detects library-before-restore.sqlite leftover', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-stage2-cleanup-'));
    try {
        await initCacheDb(dir);
        await initBinStore(dir);
        await initLibraryDb(dir);

        const cacheSig = makeSig('cache-work-cover');
        const actorAvatarSig = makeSig('actor-avatar-only').toUpperCase();
        const orphanSig = makeSig('unreferenced-old-bin');

        await insertCache({
            v: 3,
            serial: 'VOL1',
            relPath: 'movies',
            mode: 'cover',
            count: 1,
            create_at: '2026-11-27 10:00:00',
            data: [{ dir: 'movies', name: 'A', isDirectory: false, type: 'image', size: 100, sig: cacheSig }],
        });

        await upsertWorkAndActors({
            workKey: 'SSIS-900',
            title: 'Test Work',
            actors: [{ name: '测试演员A', link: '/star/a1' }],
            metaSource: 'javbus',
            markMetaComplete: true,
        });
        const actors = listActors();
        const targetActor = actors.find((a) => a.canonicalName === '测试演员A');
        assert.ok(targetActor);
        await updateActorAvatar(targetActor.actorId, {
            avatarUrl: 'https://example.com/a1.jpg',
            avatarSig: actorAvatarSig,
            avatarSource: 'gfriends',
        });

        const sigSet = collectActorAvatarSigs();
        assert.ok(sigSet.has(actorAvatarSig.toLowerCase()));

        await putBin(`t-${cacheSig}.enc`, FAKE_WEBP);
        await putBin(`t-${actorAvatarSig.toLowerCase()}.enc`, FAKE_WEBP);
        await putBin(`t-${orphanSig}.enc`, FAKE_WEBP);

        await fs.writeFile(path.join(dir, 'library-before-restore.sqlite'), Buffer.from('sqlite-bak'));

        const inv = await inventoryRedundantStorage(dir, { nowMs: Date.now() + 2 * 3600_000 });
        assert.equal(inv.blockedReason, undefined);
        const orphanNames = inv.orphanBins.map((b) => b.name);
        assert.ok(!orphanNames.includes(`t-${actorAvatarSig.toLowerCase()}.enc`), 'actor avatar_sig must not be marked orphan');
        assert.ok(!orphanNames.includes(`t-${cacheSig}.enc`), 'cache sig must not be marked orphan');
        assert.ok(orphanNames.includes(`t-${orphanSig}.enc`), 'unreferenced old bin must be reported as orphan');

        const leftoverNames = inv.leftovers.map((l) => l.name);
        assert.ok(leftoverNames.includes('library-before-restore.sqlite'));

        const purgeRes = await purgeRedundantStorage(
            dir,
            {
                orphanBins: [`t-${actorAvatarSig.toLowerCase()}.enc`, `t-${orphanSig}.enc`],
                leftovers: ['library-before-restore.sqlite'],
            },
            { nowMs: Date.now() + 2 * 3600_000 },
        );
        assert.equal(purgeRes.removed, 2);
        assert.ok(hasBin(`t-${actorAvatarSig.toLowerCase()}.enc`));
        assert.ok(!hasBin(`t-${orphanSig}.enc`));
    } finally {
        await closeLibraryDb();
        await closeBinStoreForTest();
        await closeCacheDb();
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
});

test('2. mergeLibrarySnapshot preserves manual provenance and reconciles actor IDs across machines', async () => {
    const dirA = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-stage2-merge-a-'));
    const dirB = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-stage2-merge-b-'));
    try {
        // Machine A (older backup): has SSIS-100 (scraped actor "旧艺名" with siteRef /star/xyz) + SSIS-200
        await initLibraryDb(dirA);
        await upsertWorkAndActors({
            workKey: 'SSIS-100',
            title: 'Old Title 100',
            actors: [{ name: '旧艺名', link: 'https://www.javbus.com/star/xyz' }],
            metaSource: 'javbus',
            markMetaComplete: true,
        });
        await upsertWorkAndActors({
            workKey: 'SSIS-200',
            title: 'Backup Only Work 200',
            actors: [{ name: '仅备份演员' }],
            metaSource: 'javbus',
            markMetaComplete: true,
        });
        const snapshotFromA = exportLibrarySnapshot();
        await closeLibraryDb();

        // Machine B (local): has SSIS-100 with newer manual actor assignment & merged actor identity
        await initLibraryDb(dirB);
        await upsertWorkAndActors({
            workKey: 'SSIS-100',
            title: 'Local Newer Title 100',
            actors: [{ name: '新艺名', link: '/star/xyz' }],
            metaSource: 'javbus',
            markMetaComplete: true,
        });
        const localActor = listActors().find((a) => a.canonicalName === '新艺名');
        assert.ok(localActor);

        // Create another actor and manually merge into localActor, and assign manual actors to SSIS-100
        await upsertWorkAndActors({
            workKey: 'SSIS-100',
            actors: [{ name: '手工补充演员' }],
            metaSource: 'javbus',
            markMetaComplete: false,
        });
        const manualActor = listActors().find((a) => a.canonicalName === '手工补充演员');
        assert.ok(manualActor);
        await assignManualActors('SSIS-100', [localActor.actorId, manualActor.actorId]);

        // Also create an actor matching "旧艺名" alias in a different actor_id scenario
        const res = await mergeLibrarySnapshot(snapshotFromA);
        assert.ok(res.works >= 1);

        // SSIS-200 from backup should be imported
        const work200 = getWorkDetail('SSIS-200');
        assert.ok(work200);
        assert.equal(work200.title, 'Backup Only Work 200');

        // SSIS-100 manual work_actors must be preserved
        const work100 = getWorkDetail('SSIS-100');
        assert.ok(work100);
        const manualLinks = work100.actors.filter((a) => a.source === 'manual');
        assert.equal(manualLinks.length, 2);

        // Actor with /star/xyz must NOT be duplicated on merge
        const actorsWithXyz = listActors().filter((a) => {
            const detail = getActorDetail(a.actorId);
            return detail?.siteRefs.some((r) => r.siteId === 'javbus' && r.externalKey === '/star/xyz');
        });
        assert.equal(actorsWithXyz.length, 1, 'reconciled actor must not split into two actor rows');
        const reconciledDetail = getActorDetail(actorsWithXyz[0].actorId);
        assert.ok(reconciledDetail?.aliases.some((al) => al.aliasRaw === '旧艺名'));
    } finally {
        await closeLibraryDb();
        await fs.rm(dirA, { recursive: true, force: true });
        await fs.rm(dirB, { recursive: true, force: true });
    }
});

test('3. mergeAuxiliaryBackupData and mergeLibrarySnapshot safely handle absent library (legacy .ffbak)', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-stage2-legacy-'));
    try {
        await initLibraryDb(dir);
        const auxRes = await mergeAuxiliaryBackupData(dir, {
            disks: null,
            playlists: [],
            hits: [],
            siteRules: [],
        });
        assert.equal(auxRes.playlists, 0);

        const emptyMerge = await mergeLibrarySnapshot(undefined as unknown as LibraryBackupSnapshot);
        assert.deepEqual(emptyMerge, {
            works: 0,
            actors: 0,
            aliases: 0,
            workActors: 0,
            hits: 0,
            exclusions: 0,
            merges: 0,
            avatarCandidates: 0,
            scrapeArchives: 0,
        });
    } finally {
        await closeLibraryDb();
        await fs.rm(dir, { recursive: true, force: true });
    }
});

test('4. .ffbak backup, restoreFromFile, and mergeCache preserve library.sqlite and actor avatar bins', async () => {
    const dirSrc = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-stage2-ffbak-src-'));
    const dirDst = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-stage2-ffbak-dst-'));
    const bakPath = path.join(dirSrc, 'test-backup.ffbak');
    try {
        // Source machine: 1 work + 1 actor with avatar_sig
        await initCacheDb(dirSrc);
        await initBinStore(dirSrc);
        await initLibraryDb(dirSrc);

        const avatarSig = makeSig('ffbak-actor-avatar');
        await upsertWorkAndActors({
            workKey: 'ABP-001',
            title: 'FFBAK Work 001',
            actors: [{ name: '备份测试演员', link: '/star/ff1' }],
            metaSource: 'javbus',
            markMetaComplete: true,
        });
        const actor = listActors().find((a) => a.canonicalName === '备份测试演员');
        assert.ok(actor);
        await updateActorAvatar(actor.actorId, {
            avatarSig,
            avatarSource: 'gfriends',
        });
        await putBin(`t-${avatarSig}.enc`, FAKE_WEBP);

        const bakRes = await runBackupToFile(dirSrc, bakPath, false);
        assert.equal(bakRes.code, 200);
        assert.ok(bakRes.images >= 1);

        await closeLibraryDb();
        await closeBinStoreForTest();
        await closeCacheDbForTest();

        // Destination machine: has local work LOC-999 and manual actor
        await initCacheDb(dirDst);
        await initBinStore(dirDst);
        await initLibraryDb(dirDst);

        await upsertWorkAndActors({
            workKey: 'LOC-999',
            title: 'Local Work 999',
            actors: [{ name: '本地独占演员' }],
            metaSource: 'javbus',
            markMetaComplete: true,
        });
        const localOnlyActor = listActors().find((a) => a.canonicalName === '本地独占演员');
        assert.ok(localOnlyActor);
        await assignManualActors('LOC-999', [localOnlyActor.actorId]);

        const restoreRes = await runRestoreFromFile(dirDst, bakPath);
        assert.equal(restoreRes.code, 200);
        assert.ok(hasBin(`t-${avatarSig}.enc`), 'actor avatar bin must be restored from .ffbak');
        assert.ok(getWorkDetail('ABP-001'), 'backup work must be merged on restore');
        assert.ok(getWorkDetail('LOC-999'), 'local work must NOT be wiped on restore');
        const locWork = getWorkDetail('LOC-999');
        assert.equal(locWork?.actors[0]?.source, 'manual');

        // Snapshot library-before-restore.sqlite should have been created on restore
        const beforeRestoreStat = await fs.stat(path.join(dirDst, 'library-before-restore.sqlite')).catch(() => null);
        assert.ok(beforeRestoreStat, 'library-before-restore.sqlite should exist after restoreFromFile');

        // mergeCache should also merge cleanly
        const mergeRes = await runMergeCache(dirDst, bakPath);
        assert.equal(mergeRes.code, 200);
    } finally {
        await closeLibraryDb();
        await closeBinStoreForTest();
        await closeCacheDb();
        await fs.rm(dirSrc, { recursive: true, force: true }).catch(() => {});
        await fs.rm(dirDst, { recursive: true, force: true }).catch(() => {});
    }
});

test('5. 换机恢复保住 actors 的三列（性别/移出/跳过头像）与三张账（解绑/合并/旧头像）', async () => {
    const dirA = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-stage2-take-a-'));
    const dirB = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-stage2-take-b-'));
    const countRows = (sql: string): number =>
        (getLibraryDb().prepare(sql).get() as { n: number }).n;
    try {
        await initLibraryDb(dirA);
        await upsertWorkAndActors({
            workKey: 'TAKE-001',
            title: 'Take 001',
            actors: [{ name: '甲' }, { name: '乙' }],
            metaSource: 'javbus',
            markMetaComplete: true,
        });
        const jia = listActors().find((a) => a.canonicalName === '甲');
        const yi = listActors().find((a) => a.canonicalName === '乙');
        assert.ok(jia && yi);

        // 换两次头像 ⇒ 第一张进「用过的头像」；之后才标"别抓"，否则设头像会把 skip 清掉
        await updateActorAvatar(jia.actorId, { avatarSig: makeSig('jia-old'), avatarSource: 'disk' });
        await updateActorAvatar(jia.actorId, { avatarSig: makeSig('jia-new'), avatarSource: 'disk' });
        await setActorAvatarSkip(jia.actorId, true);
        await setActorGender(jia.actorId, 'female');
        await setActorWallHidden(jia.actorId, true);

        // 解绑账：乙不该在这部片里
        await unlinkWorkActor('TAKE-001', yi.actorId);

        // 合并账：丙合并进甲
        await upsertWorkAndActors({
            workKey: 'TAKE-002',
            title: 'Take 002',
            actors: [{ name: '丙' }],
            metaSource: 'javbus',
            markMetaComplete: true,
        });
        const bing = listActors().find((a) => a.canonicalName === '丙');
        assert.ok(bing);
        await mergeActors(bing.actorId, jia.actorId);

        const before = {
            exclusions: countRows('SELECT COUNT(*) n FROM work_actor_exclusions'),
            merges: countRows('SELECT COUNT(*) n FROM actor_merges'),
            candidates: countRows('SELECT COUNT(*) n FROM actor_avatar_candidates'),
        };
        assert.ok(before.exclusions >= 1, '解绑账必须产生');
        assert.ok(before.merges >= 1, '合并账必须产生');
        assert.ok(before.candidates >= 1, '旧头像必须记下来');

        const snapshot = exportLibrarySnapshot();
        assert.ok(snapshot.workActorExclusions.length >= 1);
        assert.ok(snapshot.actorMerges.length >= 1);
        assert.ok(snapshot.actorAvatarCandidates.length >= 1);
        assert.ok(collectActorAvatarCandidateSigs().size >= 1, '旧头像的字节也要进包');

        await closeLibraryDb();

        // B 机：全新空库
        await initLibraryDb(dirB);
        const res = await mergeLibrarySnapshot(snapshot);
        assert.equal(res.exclusions, before.exclusions);
        assert.equal(res.merges, before.merges);
        assert.equal(res.avatarCandidates, before.candidates);

        const restored = getLibraryDb()
            .prepare("SELECT gender, wall_hidden, avatar_skip FROM actors WHERE canonical_name = '甲'")
            .get() as { gender: string; wall_hidden: number; avatar_skip: number } | undefined;
        assert.ok(restored, '甲必须被恢复');
        assert.equal(restored.gender, 'female', '性别不能退回 unknown（否则男演员会跑上墙）');
        assert.equal(restored.wall_hidden, 1, '移出演员墙的裁定不能丢');
        assert.equal(restored.avatar_skip, 1, '跳过抓头像的裁定不能丢');

        assert.equal(countRows('SELECT COUNT(*) n FROM work_actor_exclusions'), before.exclusions);
        assert.equal(countRows('SELECT COUNT(*) n FROM actor_merges'), before.merges);
        assert.equal(countRows('SELECT COUNT(*) n FROM actor_avatar_candidates'), before.candidates);
    } finally {
        await closeLibraryDb();
        await fs.rm(dirA, { recursive: true, force: true }).catch(() => {});
        await fs.rm(dirB, { recursive: true, force: true }).catch(() => {});
    }
});

test('6. .ffbak respects includeScrapeArchives on export and always parses scrape_archives on restore/merge', async () => {
    const dirSrc = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-stage2-arch-src-'));
    const dirDst = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-stage2-arch-dst-'));
    const fullBak = path.join(dirSrc, 'with-archives.ffbak');
    const liteBak = path.join(dirSrc, 'without-archives.ffbak');
    try {
        await initCacheDb(dirSrc);
        await initBinStore(dirSrc);
        await initLibraryDb(dirSrc);

        await upsertWorkAndActors({
            workKey: 'ARCH-001',
            title: 'Archive Work 1',
            actors: [{ name: '演员甲', link: '/actors/a1' }],
            metaSource: 'javdb',
            markMetaComplete: true,
        });
        const actorSrc = listActors().find((a) => a.canonicalName === '演员甲');
        assert.ok(actorSrc);

        await upsertScrapeArchive({
            workKey: 'ARCH-001',
            providerId: 'javdb',
            raw: { id: 'X1', code: 'ARCH-001', title: 'Archive Work 1' },
            durations: { searchMs: 10, detailMs: 20, totalMs: 30 },
            updatedAt: 2_000_000,
        });
        await upsertScrapeArchive({
            workKey: actorSrc.actorId,
            providerId: 'minnano',
            raw: { minnano_id: '888888', minnano_name: '演员甲' },
            updatedAt: 2_000_500,
        });

        const withRes = await runBackupToFile(dirSrc, fullBak, false, true);
        assert.equal(withRes.manifest.includeScrapeArchives, true);
        assert.equal(withRes.manifest.libraryScrapeArchives, 2);

        const withoutRes = await runBackupToFile(dirSrc, liteBak, false, false);
        assert.equal(withoutRes.manifest.includeScrapeArchives, false);
        assert.equal(withoutRes.manifest.libraryScrapeArchives, 0);

        await closeLibraryDb();
        await closeBinStoreForTest();
        await closeCacheDb();

        // 目标库先有一个同名不同 actorId 的演员（测试 minnano archive 跨机 actorId 重映射）
        await initCacheDb(dirDst);
        await initBinStore(dirDst);
        await initLibraryDb(dirDst);
        await upsertWorkAndActors({
            workKey: 'OTHER-001',
            title: 'Other Work',
            actors: [{ name: '演员甲' }],
            metaSource: 'javdb',
            markMetaComplete: true,
        });
        const actorDst = listActors().find((a) => a.canonicalName === '演员甲');
        assert.ok(actorDst);
        assert.notEqual(actorDst.actorId, actorSrc.actorId);

        // 先用不含归档的包还原：不能凭空有 archive
        const resWithout = await runRestoreFromFile(dirDst, liteBak);
        assert.equal(resWithout.library?.scrapeArchives ?? 0, 0);
        assert.equal(getScrapeArchive('ARCH-001', 'javdb'), null);

        // 再用包含归档的包合并：无视任何开关，一律解析并重映射 minnano actorId
        const resWith = await runMergeCache(dirDst, fullBak);
        assert.equal(resWith.library?.scrapeArchives, 2);

        const javdbArch = getScrapeArchive('ARCH-001', 'javdb');
        assert.ok(javdbArch);
        assert.equal((javdbArch.raw as { id?: string }).id, 'X1');

        const minnanoArch = getScrapeArchive(actorDst.actorId, 'minnano');
        assert.ok(minnanoArch, 'minnano archive must remap to destination actorId');
        assert.equal((minnanoArch.raw as { minnano_id?: string }).minnano_id, '888888');
    } finally {
        await closeLibraryDb();
        await closeBinStoreForTest();
        await closeCacheDb();
        await fs.rm(dirSrc, { recursive: true, force: true }).catch(() => {});
        await fs.rm(dirDst, { recursive: true, force: true }).catch(() => {});
    }
});
