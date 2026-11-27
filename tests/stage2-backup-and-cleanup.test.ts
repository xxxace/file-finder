import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { initCacheDb, insertCache, closeCacheDb, closeCacheDbForTest } from '../electron/server/nedb';
import { initBinStore, putBin, hasBin, closeBinStoreForTest } from '../electron/utils/binStore';
import { initLibraryDb, closeLibraryDb, getLibraryDb } from '../electron/server/libraryDb';
import {
    upsertWorkAndActors,
    assignManualActors,
    mergeActors,
    updateActorAvatar,
    getWorkDetail,
    listActors,
    getActorDetail,
    collectActorAvatarSigs,
    exportLibrarySnapshot,
    mergeLibrarySnapshot,
    type LibraryBackupSnapshot,
} from '../electron/server/libraryRepo';
import { inventoryRedundantStorage, purgeRedundantStorage } from '../electron/server/storageCleanup';
import { runBackupToFile, runRestoreFromFile, runMergeCache, mergeAuxiliaryBackupData } from '../electron/server/index';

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
        assert.deepEqual(emptyMerge, { works: 0, actors: 0, aliases: 0, workActors: 0, hits: 0 });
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
