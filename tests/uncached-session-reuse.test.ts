import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
    initCacheDb,
    closeCacheDbForTest,
    findCache,
    insertCache,
} from '../electron/server/repos/cacheRepo';
import {
    initBinStore,
    closeBinStoreForTest,
    putBin,
    hasBin,
    thumbNameOf,
    previewNameOf,
} from '../electron/utils/binStore';
import {
    clearEphemeralFoldersForTest,
    getEphemeralEntry,
    getEphemeralFolder,
    loadEphemeralEntry,
    putEphemeralFolder,
} from '../electron/server/services/ephemeralFolder';
import {
    closeUncachedRepo,
    initUncachedRepo,
    loadUncachedSnapshot,
    touchUncachedSnapshot,
} from '../electron/server/repos/uncachedFolderRepo';
import { haveFileItemsChanged, readFolder } from '../electron/server/services/folderCache';
import {
    __setRenditionQueueForTest,
    whenRenditionQueueIdle,
} from '../electron/server/services/renditionQueue';
import { inventoryRedundantStorage } from '../electron/server/services/storageCleanup';
import {
    getActiveWatchTargetForTest,
    setActiveFolderWatch,
    stopActiveFolderWatch,
    subscribeActiveFolderWatch,
} from '../electron/server/services/activeFolderWatch';
import { createBrowseRoutes } from '../electron/server/routes/browse';
import { createRouteTable, type ReqLike } from '../electron/server/routes/types';
import { splitPath } from '../electron/utils/driveIdentity';
import {
    isCacheableDrivePath,
    sessionFolderKey,
} from '../src/views/FileFinder/sessionPath';
import type { FileInfo } from '../shared/contracts';

process.env.NODE_ENV = 'test';

const PNG_1X1 = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
);
const FAKE_WEBP = Buffer.concat([Buffer.from('RIFF\x10\x00\x00\x00WEBPVP8 '), Buffer.alloc(128, 1)]);

async function setupEnv() {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-uncached-session-'));
    await initCacheDb(dir);
    await initBinStore(dir);
    initUncachedRepo(dir);
    clearEphemeralFoldersForTest();
    return dir;
}

async function cleanupEnv(dir: string) {
    stopActiveFolderWatch();
    __setRenditionQueueForTest(null);
    clearEphemeralFoldersForTest();
    closeUncachedRepo();
    await closeCacheDbForTest();
    await closeBinStoreForTest();
    await fs.rm(dir, { recursive: true, force: true });
}

function createJsonRouter() {
    let lastStatus = 200;
    let lastBody: any = null;
    let resolver: ((v: { status: number; json: any }) => void) | null = null;
    const sendJson = (_res: http.ServerResponse, body: unknown, status?: number) => {
        lastStatus = status ?? (typeof (body as any)?.code === 'number' ? (body as any).code : 200);
        lastBody = body;
        resolver?.({ status: lastStatus, json: lastBody });
    };
    const router = createRouteTable(sendJson);
    router.register(createBrowseRoutes({ sendJson }));

    const call = (method: 'GET' | 'POST', urlPath: string, body?: Record<string, unknown>) =>
        new Promise<{ status: number; json: any }>((resolve, reject) => {
            resolver = resolve;
            const parsed = new URL(`http://127.0.0.1${urlPath}`);
            const req = {
                method,
                url: urlPath,
                params: parsed.searchParams,
                body,
                on: () => req,
            } as unknown as ReqLike;
            const res = {
                headersSent: false,
                writableEnded: false,
                writeHead() {},
                end() {
                    res.writableEnded = true;
                },
            } as unknown as http.ServerResponse;
            Promise.resolve(router.dispatch(req, res, parsed.pathname)).catch(reject);
        });

    return { call };
}

test('1. ephemeralFolder 超过旧 8 条上限仍保留，且会话内活跃指纹受清理保护', async () => {
    const dir = await setupEnv();
    try {
        // 写一条真实缓存保证 storageCleanup 安全闸门放行
        await insertCache({
            v: 3, serial: 'S1', relPath: 'anchor', mode: 'cover', count: 1, create_at: '2026-12-18 00:00:00',
            data: [{ dir: 'anchor', name: 'x', isDirectory: false, type: 'image', size: 1, sig: 'b'.repeat(40) }],
        });
        await putBin(`t-${'b'.repeat(40)}.enc`, FAKE_WEBP);

        for (let i = 0; i < 16; i++) {
            putEphemeralFolder({
                serial: 'S1',
                relPath: `dir-${i}`,
                mode: 'cover',
                data: [{
                    dir: `dir-${i}`,
                    name: `item-${i}`,
                    isDirectory: false,
                    ext: 'mp4',
                    type: 'video',
                    size: 100 + i,
                    sig: `${i.toString(16).padStart(40, 'a')}`,
                }],
            });
        }

        // 第 0 条仍在（不再受旧 8 条限制）
        const first = getEphemeralFolder('S1', 'dir-0', 'cover');
        assert.ok(first);
        const firstSig = first.data[0].sig!;
        await putBin(`t-${firstSig}.enc`, FAKE_WEBP);

        // 超过 1 小时宽限期也不被当作孤儿图
        const inv = await inventoryRedundantStorage(dir, { nowMs: Date.now() + 3 * 3600_000 });
        assert.equal(inv.orphanBins.some((b) => b.sig === firstSig), false);
    } finally {
        await cleanupEnv(dir);
    }
});

test('2. 增量 readFolder 跳过未变动的作品子目录、保留未变动视频 sig 与 failed 状态', async () => {
    const dir = await setupEnv();
    try {
        const folder = path.join(dir, 'library');
        const workDir = path.join(folder, 'workA');
        await fs.mkdir(workDir, { recursive: true });
        await fs.writeFile(path.join(workDir, 'cover.png'), PNG_1X1);
        await fs.writeFile(path.join(workDir, 'clip.mp4'), 'video-bytes-1');
        const rootVid = path.join(folder, 'solo.mp4');
        await fs.writeFile(rootVid, 'solo-bytes');
        const badVid = path.join(folder, 'broken.mp4');
        await fs.writeFile(badVid, 'broken-bytes');

        const vidStat = await fs.stat(rootVid);
        const badStat = await fs.stat(badVid);

        const outSub1 = new Map<string, number>();
        const outCov1 = new Map<string, string>();
        const first = await readFolder(folder, 'cover', 'SER', '', undefined, {
            lazyRenditions: true,
            outSubDirMtimes: outSub1,
            outDirCoverNames: outCov1,
        });

        // 模拟后台已完成 solo.mp4 与 workA 封面的指纹写入，broken.mp4 标记 failed
        const fakeVidSig = '1'.repeat(40);
        const fakeWorkSig = '2'.repeat(40);
        await putBin(thumbNameOf(fakeVidSig)!, FAKE_WEBP);
        await putBin(previewNameOf(fakeVidSig)!, FAKE_WEBP);
        await putBin(thumbNameOf(fakeWorkSig)!, FAKE_WEBP);
        await putBin(previewNameOf(fakeWorkSig)!, FAKE_WEBP);

        const seeded: FileInfo[] = first.map((it) => {
            if (it.type === 'work') {
                return { ...it, sig: fakeWorkSig, rendition: undefined };
            }
            if (it.name === 'solo') {
                return { ...it, sig: fakeVidSig, srcMtime: vidStat.mtimeMs, srcBytes: vidStat.size, rendition: undefined };
            }
            if (it.name === 'broken') {
                return { ...it, srcMtime: badStat.mtimeMs, srcBytes: badStat.size, rendition: 'failed' };
            }
            return it;
        });

        // 无任何变化再次增量扫描：workA 跳过 readdir，solo 复用 sig，broken 保持 failed 不重抽
        const outSub2 = new Map<string, number>();
        const outCov2 = new Map<string, string>();
        const second = await readFolder(folder, 'cover', 'SER', '', seeded, {
            lazyRenditions: true,
            prevSubDirMtimes: outSub1,
            prevDirCoverNames: outCov1,
            outSubDirMtimes: outSub2,
            outDirCoverNames: outCov2,
            retryFailed: false,
        });
        assert.equal(haveFileItemsChanged(seeded, second), false);
        assert.equal(second.find((i) => i.name === 'solo')?.sig, fakeVidSig);
        assert.equal(second.find((i) => i.name === 'broken')?.rendition, 'failed');
        assert.equal(second.find((i) => i.type === 'work')?.sig, fakeWorkSig);

        // 只更新 solo.mp4 的内容 → 只有 solo 需要重抽，workA 与 broken 保持原状
        await fs.writeFile(rootVid, 'solo-bytes-updated-v2');
        const third = await readFolder(folder, 'cover', 'SER', '', second, {
            lazyRenditions: true,
            prevSubDirMtimes: outSub2,
            prevDirCoverNames: outCov2,
            outSubDirMtimes: new Map(),
            outDirCoverNames: new Map(),
        });
        assert.equal(haveFileItemsChanged(second, third), true);
        const thirdSolo = third.find((i) => i.name === 'solo');
        assert.equal(thirdSolo?.rendition, 'pending');
        assert.equal(thirdSolo?.sig, undefined);
        assert.equal(third.find((i) => i.type === 'work')?.sig, fakeWorkSig);

        // 显式 F5（retryFailed: true）才让 broken 重新进 pending
        const fourth = await readFolder(folder, 'cover', 'SER', '', third, {
            lazyRenditions: true,
            retryFailed: true,
        });
        assert.equal(fourth.find((i) => i.name === 'broken')?.rendition, 'pending');
    } finally {
        await cleanupEnv(dir);
    }
});

test('3. 路由联调：noSave 秒开复用 → revalidateFolder 识别新增 → cacheFolder 一键转正 → unCacheFolder 保留会话热态', async () => {
    const dir = await setupEnv();
    __setRenditionQueueForTest({ driveCheck: async () => true });
    const { call } = createJsonRouter();
    try {
        const folder = path.join(dir, 'browse-test');
        await fs.mkdir(folder);
        await fs.writeFile(path.join(folder, 'a.png'), PNG_1X1);
        const parts = splitPath(folder);
        assert.ok(parts);

        // 1) 首次仅打开不缓存
        const r1 = await call('GET', `/openFolder?path=${encodeURIComponent(folder)}&mode=cover&noSave=true`);
        assert.equal(r1.status, 200);
        assert.equal(r1.json.data.length, 1);
        await whenRenditionQueueIdle(15000);

        const eph1 = getEphemeralEntry(
            (await import('../electron/utils/driveIdentity')).serialOfDrive(parts.drive),
            parts.relPath,
            'cover',
            false,
        );
        assert.ok(eph1);
        assert.equal(eph1.needsRevalidate, false);
        assert.ok(eph1.doc.data[0].sig);
        const origSig = eph1.doc.data[0].sig;

        // 冷开刚扫过时 revalidate 不做重复扫描
        const revFresh = await call('POST', '/revalidateFolder', { path: folder, mode: 'cover' });
        assert.equal(revFresh.json.data.changed, false);

        // 2) 切走再切回：命中 RAM 秒开并置 needsRevalidate=true，且不重抽 a.png
        const r2 = await call('GET', `/openFolder?path=${encodeURIComponent(folder)}&mode=cover&noSave=true`);
        assert.equal(r2.status, 200);
        assert.equal(r2.json.data.length, 1);
        assert.equal(r2.json.data[0].thumb, thumbNameOf(origSig));
        assert.equal(eph1.needsRevalidate, true);

        // 无变动时 revalidate 返回 changed:false
        const revSame = await call('POST', '/revalidateFolder', { path: folder, mode: 'cover' });
        assert.equal(revSame.json.data.changed, false);
        assert.equal(revSame.json.data.cached, false);

        // 3) 外部新增文件 b.png 后切回：revalidate 识别新增并保留 a.png 原指纹
        await fs.writeFile(path.join(folder, 'b.png'), PNG_1X1);
        await call('GET', `/openFolder?path=${encodeURIComponent(folder)}&mode=cover&noSave=true`);
        const revAdded = await call('POST', '/revalidateFolder', { path: folder, mode: 'cover' });
        assert.equal(revAdded.json.data.changed, true);
        assert.equal(revAdded.json.data.items.length, 2);
        const aWire = revAdded.json.data.items.find((it: any) => it.name === 'a');
        assert.equal(aWire?.thumb, thumbNameOf(origSig));
        assert.equal(hasBin(thumbNameOf(origSig)), true);

        await whenRenditionQueueIdle(15000);

        // 4) 地址栏一键转正缓存：直接落 cache.sqlite 且清空 ephemeral
        const promo = await call('POST', '/cacheFolder', { path: folder, mode: 'cover' });
        assert.equal(promo.json.data.cached, true);
        assert.equal(promo.json.data.count, 2);

        const serial = eph1.doc.serial;
        const persisted = await findCache(serial, parts.relPath, 'cover');
        assert.ok(persisted);
        assert.equal(persisted.data.length, 2);
        assert.equal(getEphemeralFolder(serial, parts.relPath, 'cover', false), null);
        // 转正后未缓存快照（内存 + 持久层）必须彻底清空，不能残留旧副本
        clearEphemeralFoldersForTest();
        assert.equal(loadEphemeralEntry(serial, parts.relPath, 'cover', false), null);

        // 5) 撤销缓存后重新退回未缓存快照（并落持久层），不丢缩略图
        await call('POST', '/unCacheFolder', { path: folder, mode: 'cover' });
        assert.equal(await findCache(serial, parts.relPath, 'cover'), null);
        clearEphemeralFoldersForTest();
        const backToEph = loadEphemeralEntry(serial, parts.relPath, 'cover', false);
        assert.ok(backToEph);
        assert.equal(backToEph.doc.data.length, 2);
    } finally {
        await cleanupEnv(dir);
    }
});

test('4. activeFolderWatch 监听文件改动并能即时释放目录句柄', async () => {
    const dir = await setupEnv();
    try {
        const watched = path.join(dir, 'watched');
        await fs.mkdir(watched);

        const events: string[] = [];
        const unsub = subscribeActiveFolderWatch((ev) => {
            events.push(ev.path);
        });

        const ok = setActiveFolderWatch({
            fullPath: watched,
            serial: 'SER',
            relPath: 'watched',
            mode: 'cover',
        });
        assert.equal(ok, true);
        assert.ok(getActiveWatchTargetForTest());

        await fs.writeFile(path.join(watched, 'new-file.txt'), 'hello');
        await new Promise((r) => setTimeout(r, 600));
        assert.ok(events.length >= 1);

        // SSE 断线：最后订阅者退出只收句柄，监听目标保留；重新订阅（EventSource 重连）自动恢复监听
        unsub();
        assert.equal(getActiveWatchTargetForTest()?.relPath, 'watched');
        const eventsAfterReconnect: string[] = [];
        const unsub2 = subscribeActiveFolderWatch((ev) => {
            eventsAfterReconnect.push(ev.path);
        });
        await fs.writeFile(path.join(watched, 'new-file-2.txt'), 'hello');
        await new Promise((r) => setTimeout(r, 600));
        assert.ok(eventsAfterReconnect.length >= 1);

        // 离开时清空监听：必须立刻释放句柄，Windows 下可无阻塞删除该目录
        unsub2();
        setActiveFolderWatch(null);
        assert.equal(getActiveWatchTargetForTest(), null);
        await fs.rm(watched, { recursive: true, force: true });
    } finally {
        await cleanupEnv(dir);
    }
});

test('6. 未缓存快照跨重启持久化：复用 sig 不重抽、孤儿清理保护、文件更新后才变化', async () => {
    const dir = await setupEnv();
    __setRenditionQueueForTest({ driveCheck: async () => true });
    try {
        const folder = path.join(dir, 'persist-test');
        await fs.mkdir(folder);
        await fs.writeFile(path.join(folder, 'a.png'), PNG_1X1);
        const parts = splitPath(folder);
        assert.ok(parts);
        const serial = (await import('../electron/utils/driveIdentity')).serialOfDrive(parts.drive);

        const { call } = createJsonRouter();
        const r1 = await call('GET', `/openFolder?path=${encodeURIComponent(folder)}&mode=cover&noSave=true`);
        assert.equal(r1.status, 200);
        await whenRenditionQueueIdle(15000);
        const origSig = getEphemeralEntry(serial, parts.relPath, 'cover', false)?.doc.data[0]?.sig;
        assert.ok(origSig);

        // 模拟重启：清内存 + 关库 + 重开同一数据目录
        clearEphemeralFoldersForTest();
        closeUncachedRepo();
        initUncachedRepo(dir);

        // 持久层载入：带 sig 且标记需增量核对；纯读取不应重抽
        const loaded = loadEphemeralEntry(serial, parts.relPath, 'cover', false);
        assert.ok(loaded);
        assert.equal(loaded.doc.data[0].sig, origSig);
        assert.equal(loaded.needsRevalidate, true);

        // 重启后孤儿图片清理仍保护持久层引用的 sig
        const inv = await inventoryRedundantStorage(dir, { nowMs: Date.now() + 3 * 3600_000 });
        assert.equal(inv.orphanBins.some((b) => b.sig === origSig), false);

        // 核对无变化：changed=false，且不丢 sig
        const revSame = await call('POST', '/revalidateFolder', { path: folder, mode: 'cover' });
        assert.equal(revSame.json.data.changed, false);
        assert.equal(getEphemeralEntry(serial, parts.relPath, 'cover', false)?.doc.data[0].sig, origSig);

        // 文件新增后重新打开（模拟切回该屏）：先秒开旧快照并置 needsRevalidate，再由核对识别变化
        await fs.writeFile(path.join(folder, 'b.png'), PNG_1X1);
        const reopen = await call('GET', `/openFolder?path=${encodeURIComponent(folder)}&mode=cover&noSave=true`);
        assert.equal(reopen.json.data.length, 1);
        const revAdded = await call('POST', '/revalidateFolder', { path: folder, mode: 'cover' });
        assert.equal(revAdded.json.data.changed, true);
        const aWire = revAdded.json.data.items.find((it: any) => it.name === 'a');
        assert.equal(aWire?.thumb, thumbNameOf(origSig));
    } finally {
        await cleanupEnv(dir);
    }
});

test('5. 渲染层会话路径键归一化与可缓存盘符判据', () => {
    assert.equal(sessionFolderKey('D:\\Movies\\', 'cover'), sessionFolderKey('d:/movies', 'cover'));
    assert.equal(sessionFolderKey('D:\\', 'cover'), sessionFolderKey('d:/', 'cover'));
    assert.notEqual(sessionFolderKey('D:/Movies', 'cover'), sessionFolderKey('D:/Movies', 'folder'));

    assert.equal(isCacheableDrivePath('D:/Movies'), true);
    assert.equal(isCacheableDrivePath('d:\\'), true);
    assert.equal(isCacheableDrivePath('@home'), false);
    assert.equal(isCacheableDrivePath('@pl:123'), false);
    assert.equal(isCacheableDrivePath('#ABC/Movies'), false);
    assert.equal(isCacheableDrivePath('\\\\nas\\share'), false);
});

test('7. F5（noCache）与 deep 核对不按子目录 mtime 跳过 work 子目录（发现原地覆盖）', async () => {
    const dir = await setupEnv();
    __setRenditionQueueForTest({ driveCheck: async () => true });
    const { call } = createJsonRouter();
    try {
        const folder = path.join(dir, 'f5-work');
        const work = path.join(folder, 'workA');
        await fs.mkdir(work, { recursive: true });
        await fs.writeFile(path.join(work, 'cover.png'), PNG_1X1);
        const clip = path.join(work, 'clip.mp4');
        await fs.writeFile(clip, 'clip-v1');

        const openNoSave = await call('GET', `/openFolder?path=${encodeURIComponent(folder)}&mode=cover&noSave=true`);
        assert.equal(openNoSave.status, 200);
        assert.equal(openNoSave.json.data.some((it: any) => it.type === 'work'), true);
        await whenRenditionQueueIdle(15000);

        const clipV2 = 'clip-v2-longer-content';
        await fs.writeFile(clip, clipV2);

        // 浅增量（未传 deep）：子目录 mtime 未变 ⇒ 允许跳过（增量核对的既定取舍）
        const shallow = await call('POST', '/revalidateFolder', { path: folder, mode: 'cover', force: true });
        assert.equal(shallow.json.data.changed, false);

        // deep：真实重扫子目录，发现非封面文件原地覆盖
        const deep = await call('POST', '/revalidateFolder', { path: folder, mode: 'cover', force: true, deep: true });
        assert.equal(deep.json.data.changed, true);
        assert.equal(deep.json.data.items.some((it: any) =>
            it.type === 'work' && it.files?.some((f: any) => f.name === 'clip.mp4' && f.size === Buffer.byteLength(clipV2)),
        ), true);

        // 显式 F5（noCache）同样全量重扫子目录
        const clipV3 = 'clip-v3-even-longer-content';
        await fs.writeFile(clip, clipV3);
        const f5 = await call('GET', `/openFolder?path=${encodeURIComponent(folder)}&mode=cover&noSave=true&noCache=true`);
        assert.equal(f5.status, 200);
        assert.equal(f5.json.data.some((it: any) =>
            it.type === 'work' && it.files?.some((f: any) => f.name === 'clip.mp4' && f.size === Buffer.byteLength(clipV3)),
        ), true);
    } finally {
        await cleanupEnv(dir);
    }
});

test('8. touch=false 的持久层载入不续期，仅 touch=true 才低频续期', async () => {
    const dir = await setupEnv();
    try {
        putEphemeralFolder({
            serial: 'S1',
            relPath: 'touch-case',
            mode: 'cover',
            data: [{ dir: 'touch-case', name: 'a', isDirectory: false, ext: 'png', type: 'image', size: 1, sig: 'c'.repeat(40) }],
        });
        const old = Date.now() - 25 * 60 * 60 * 1000;
        touchUncachedSnapshot('S1', 'touch-case', 'cover', old);
        clearEphemeralFoldersForTest();
        assert.equal(loadUncachedSnapshot('S1', 'touch-case', 'cover')?.touchedAt, old);

        assert.ok(loadEphemeralEntry('S1', 'touch-case', 'cover', false));
        assert.equal(loadUncachedSnapshot('S1', 'touch-case', 'cover')?.touchedAt, old);

        clearEphemeralFoldersForTest();
        assert.ok(loadEphemeralEntry('S1', 'touch-case', 'cover', true));
        assert.ok((loadUncachedSnapshot('S1', 'touch-case', 'cover')?.touchedAt ?? 0) > old);
    } finally {
        await cleanupEnv(dir);
    }
});
