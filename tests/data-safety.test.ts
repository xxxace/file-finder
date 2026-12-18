import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import config from '../electron/config';
import {
    closeBinStore,
    closeBinStoreForTest,
    getBin,
    hasBin,
    initBinStore,
    putBin,
} from '../electron/utils/binStore';
import { closeCacheDb, findCache, initCacheDb, insertCache } from '../electron/server/repos/cacheRepo';
import { closeLibraryDb, getLibraryDb, initLibraryDb } from '../electron/server/repos/libraryDb';
import { migrateDataDir } from '../electron/server/services/dataDirService';
import {
    getImportProgress,
    runBackupToFile,
    runMergeCache,
    runRestoreFromFile,
} from '../electron/server/services/backupService';
import {
    cancelJob,
    createJob,
    currentDataExclusiveOp,
    finishJob,
    getJob,
    listActiveJobs,
    listJobs,
    pauseJob,
} from '../electron/server/assistant/stores/jobs';

process.env.NODE_ENV = 'test';

const FAKE_JPEG = Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]),
    crypto.randomBytes(256),
]);

function sigOf(buf: Buffer): string {
    return crypto.createHash('sha1').update(buf).digest('hex');
}

function cacheDoc(serial: string, relPath: string) {
    return {
        v: 3,
        serial,
        relPath,
        mode: 'cover' as const,
        count: 1,
        create_at: '2026-12-17 10:00:00',
        data: [{
            dir: relPath,
            name: 'marker.jpg',
            ext: 'jpg',
            isDirectory: false,
            type: 'image' as const,
            size: FAKE_JPEG.length,
            sig: sigOf(FAKE_JPEG),
        }],
    };
}

async function cleanupStores(): Promise<void> {
    await closeLibraryDb();
    await closeBinStore();
    await closeCacheDb();
}

async function cleanupJobs(): Promise<void> {
    for (const j of listJobs()) {
        if (j.status === 'running' || j.status === 'paused') {
            cancelJob(j.id);
            finishJob(j, 'cancelled');
        }
    }
}

async function expectConflict(fn: () => Promise<unknown>): Promise<Error> {
    try {
        await fn();
    } catch (e) {
        const err = e as Error & { status?: number; kind?: string };
        assert.equal(err.status, 409, `expected 409, got ${err.status}: ${err.message}`);
        assert.equal(err.kind, 'job-conflict');
        return err;
    }
    assert.fail('expected operation to be rejected with 409');
}

test('data dir migration rollback reopens bin/cache/library stores at the source directory', async () => {
    const originalConfigDir = config.userBasePath;
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-datadir-rollback-'));
    const src = path.join(root, 'src');
    const dest = path.join(root, 'dest');
    const defaultDir = path.join(root, 'default');
    const pointerFile = path.join(defaultDir, 'data-dir.json');
    await fs.mkdir(src, { recursive: true });
    try {
        await initCacheDb(src);
        await initBinStore(src);
        await initLibraryDb(src);

        const oldImg = FAKE_JPEG;
        const oldName = `t-${sigOf(oldImg)}.enc`;
        await putBin(oldName, oldImg);
        await insertCache(cacheDoc('SRC1', 'movies'));
        assert.ok(getLibraryDb().prepare('SELECT 1 AS ok').get());

        // 让复制阶段确定性失败：目标同名位置是目录、源是文件 => fs.cp 抛 ERR_FS_CP_NON_DIR_TO_DIR
        await fs.writeFile(path.join(src, 'zzz-copy-fail'), 'file');
        await fs.mkdir(path.join(dest, 'zzz-copy-fail'), { recursive: true });
        await fs.writeFile(path.join(dest, 'zzz-copy-fail', 'inner'), 'inner');

        await assert.rejects(
            () => migrateDataDir(dest, { currentDir: src, defaultDir, pointerFile }),
            (e: any) => e?.status === 500 && /迁移失败/.test(e.message),
        );

        assert.equal(path.resolve(config.userBasePath), path.resolve(src), 'runtime data dir must roll back to src');
        assert.equal(currentDataExclusiveOp(), null);
        await assert.rejects(() => fs.access(pointerFile), 'failed migration must not write data-dir pointer');

        // 旧 bug：closeBinStore 后 initBinStore(src) 命中 stale readyPromise，db 保持 null，
        // 读不到旧图、新图写入静默丢弃。现在必须能正常读写。
        assert.ok(hasBin(oldName));
        const oldHit = getBin(oldName);
        assert.ok(oldHit);
        assert.deepEqual(oldHit.buf, oldImg);

        const newImg = Buffer.concat([FAKE_JPEG, Buffer.from('after-rollback')]);
        const newName = `t-${sigOf(newImg)}.enc`;
        await putBin(newName, newImg);
        assert.ok(hasBin(newName));
        assert.deepEqual(getBin(newName)?.buf, newImg);

        const marker = await findCache('SRC1', 'movies', 'cover');
        assert.ok(marker, 'cache db must still be readable after rollback');
        await insertCache(cacheDoc('SRC1', 'movies2'));
        assert.ok(await findCache('SRC1', 'movies2', 'cover'));
        assert.ok(getLibraryDb().prepare('SELECT 1 AS ok').get());
    } finally {
        await cleanupStores();
        config.userBasePath = originalConfigDir;
        await fs.rm(root, { recursive: true, force: true }).catch(() => {});
    }
});

test('data dir migration success reopens stores at destination without restart', async () => {
    const originalConfigDir = config.userBasePath;
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-datadir-success-'));
    const src = path.join(root, 'src');
    const dest = path.join(root, 'dest');
    const defaultDir = path.join(root, 'default');
    const pointerFile = path.join(defaultDir, 'data-dir.json');
    await fs.mkdir(src, { recursive: true });
    try {
        await initCacheDb(src);
        await initBinStore(src);
        await initLibraryDb(src);

        const img = FAKE_JPEG;
        const name = `t-${sigOf(img)}.enc`;
        await putBin(name, img);
        await insertCache(cacheDoc('SRC2', 'movies'));

        const res = await migrateDataDir(dest, { currentDir: src, defaultDir, pointerFile });
        assert.equal(res.targetDir, path.resolve(dest));
        assert.equal(path.resolve(config.userBasePath), path.resolve(dest));

        const pointer = JSON.parse(await fs.readFile(pointerFile, 'utf8')) as { dataDir: string };
        assert.equal(path.resolve(pointer.dataDir), path.resolve(dest));

        assert.deepEqual(getBin(name)?.buf, img, 'existing bin readable from destination');
        const newImg = Buffer.concat([FAKE_JPEG, Buffer.from('at-dest')]);
        const newName = `t-${sigOf(newImg)}.enc`;
        await putBin(newName, newImg);
        assert.deepEqual(getBin(newName)?.buf, newImg, 'new bin writes go to destination');

        assert.ok(await findCache('SRC2', 'movies', 'cover'), 'cache readable at destination');
        await insertCache(cacheDoc('SRC2', 'movies-new'));
        assert.ok(await findCache('SRC2', 'movies-new', 'cover'));
        assert.ok(getLibraryDb().prepare('SELECT 1 AS ok').get());

        await assert.rejects(() => fs.access(path.join(src, 'cache.sqlite')), 'old source files cleaned');
    } finally {
        await cleanupStores();
        config.userBasePath = originalConfigDir;
        await fs.rm(root, { recursive: true, force: true }).catch(() => {});
    }
});

test('restore/merge are rejected while background jobs are active and recover after jobs end', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-restore-guard-'));
    const src = path.join(root, 'src');
    const dst = path.join(root, 'dst');
    const backupPath = path.join(root, 'snapshot.ffbak');
    await fs.mkdir(src, { recursive: true });
    await fs.mkdir(dst, { recursive: true });
    try {
        await initCacheDb(src);
        await initBinStore(src);
        await initLibraryDb(src);
        await insertCache(cacheDoc('PACK', 'movies'));
        await putBin(`t-${sigOf(FAKE_JPEG)}.enc`, FAKE_JPEG);
        const backup = await runBackupToFile(src, backupPath, false);
        assert.equal(backup.code, 200);

        await initCacheDb(dst);
        await initBinStore(dst);
        await initLibraryDb(dst);
        await insertCache(cacheDoc('KEEP', 'local'));

        const job = createJob('grab', 1);
        const restoreErr = await expectConflict(() => runRestoreFromFile(dst, backupPath));
        assert.match(restoreErr.message, /后台任务/);
        const mergeErr = await expectConflict(() => runMergeCache(dst, backupPath));
        assert.match(mergeErr.message, /后台任务/);

        // 被拒时不得杀掉/截断用户任务，也不得把导入进度或缓存库改坏
        assert.equal(getJob(job.id)?.status, 'running');
        assert.equal(cancelJob(job.id), true);
        finishJob(job, 'cancelled');
        assert.equal(getImportProgress().active, false);
        assert.ok(await findCache('KEEP', 'local', 'cover'), 'cache untouched on rejected restore');
        assert.equal(currentDataExclusiveOp(), null);

        // paused 任务同样会 resume 写库，也必须拦
        const paused = createJob('grab', 1);
        assert.equal(pauseJob(paused.id), true);
        await expectConflict(() => runRestoreFromFile(dst, backupPath));
        assert.equal(getJob(paused.id)?.status, 'paused');
        cancelJob(paused.id);
        finishJob(paused, 'cancelled');

        // 没有活任务后正常通过（merge 与 restore 两个分支都要能走）
        assert.equal(listActiveJobs().length, 0);
        const mergeRes = await runMergeCache(dst, backupPath);
        assert.equal(mergeRes.code, 200);
        const restoreRes = await runRestoreFromFile(dst, backupPath);
        assert.equal(restoreRes.code, 200);
        assert.equal(getImportProgress().active, false);
        assert.equal(currentDataExclusiveOp(), null);
    } finally {
        await cleanupJobs();
        await cleanupStores();
        await fs.rm(root, { recursive: true, force: true }).catch(() => {});
    }
});

test('starting a background job is rejected while restore is in progress', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-restore-reverse-'));
    const src = path.join(root, 'src');
    const dst = path.join(root, 'dst');
    const backupPath = path.join(root, 'snapshot.ffbak');
    await fs.mkdir(src, { recursive: true });
    await fs.mkdir(dst, { recursive: true });
    try {
        await initCacheDb(src);
        await initBinStore(src);
        await initLibraryDb(src);
        await insertCache(cacheDoc('PACK2', 'movies'));
        await runBackupToFile(src, backupPath, false);

        await initCacheDb(dst);
        await initBinStore(dst);
        await initLibraryDb(dst);

        const restorePromise = runRestoreFromFile(dst, backupPath);
        assert.equal(getImportProgress().active, true);
        let thrown: any = null;
        try {
            createJob('grab', 1);
        } catch (e) {
            thrown = e;
        }
        assert.ok(thrown, 'createJob must throw while restore is in progress');
        assert.equal(thrown.status, 409);
        assert.equal(thrown.kind, 'job-conflict');
        assert.equal(listJobs().filter(j => j.status === 'running' || j.status === 'paused').length, 0);

        const res = await restorePromise;
        assert.equal(res.code, 200);
        assert.equal(getImportProgress().active, false);
        assert.equal(currentDataExclusiveOp(), null);

        // 独占解除后可以正常起任务
        const after = createJob('grab', 1);
        assert.equal(getJob(after.id)?.status, 'running');
    } finally {
        await cleanupJobs();
        await cleanupStores();
        await closeBinStoreForTest();
        await fs.rm(root, { recursive: true, force: true }).catch(() => {});
    }
});
