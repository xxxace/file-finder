import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
    initCacheDb, closeCacheDbForTest, insertCache, findCache, updateCacheDataQuiet, onCacheChanged,
} from '../electron/server/repos/cacheRepo';
import { initBinStore, closeBinStoreForTest, hasBin, thumbNameOf } from '../electron/utils/binStore';
import { encodeCacheData, decodeCacheData } from '../electron/server/cacheCodec';
import { readFolder, scanAndCache, wire } from '../electron/server/services/folderCache';
import { getEphemeralFolder, putEphemeralFolder } from '../electron/server/services/ephemeralFolder';
import {
    __setRenditionQueueForTest,
    enqueueRenditionJob,
    resumeRenditionForDoc,
    whenRenditionQueueIdle,
} from '../electron/server/services/renditionQueue';
import { splitPath } from '../electron/utils/driveIdentity';
import type { FileInfo } from '../shared/contracts';

process.env.NODE_ENV = 'test';

const PNG_1X1 = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
);
const SERIAL = 'TESTSERIAL';
const driveOnline = async () => true;

async function setup() {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-lazy-rend-'));
    await initCacheDb(dir);
    await initBinStore(dir);
    const parts = splitPath(dir);
    assert.ok(parts, '需要带盘符的临时目录（Windows）');
    return { dir, drive: parts.drive };
}

async function cleanup(dir: string) {
    __setRenditionQueueForTest(null);
    await closeCacheDbForTest();
    await closeBinStoreForTest();
    await fs.rm(dir, { recursive: true, force: true });
}

test('1. codec 保留 rendition；wire 对 pending 发 thumbPending', async () => {
    const items: FileInfo[] = [
        { dir: 'a', name: 'x', isDirectory: false, ext: 'png', type: 'image', size: 3, srcMtime: 1, srcBytes: 3, rendition: 'pending' },
        { dir: 'a', name: 'y', isDirectory: false, ext: 'mp4', type: 'video', size: 4, rendition: 'failed' },
        { dir: 'a', name: 'z', isDirectory: false, ext: 'png', type: 'image', size: 5 },
    ];
    const back = decodeCacheData('a', encodeCacheData('a', items));
    assert.equal(back[0].rendition, 'pending');
    assert.equal(back[0].srcMtime, 1);
    assert.equal(back[1].rendition, 'failed');
    assert.equal(back[2].rendition, undefined);

    const wired = await wire(items, SERIAL, 'a');
    assert.equal(wired[0].thumbPending, true);
    assert.equal(wired[0].thumb, undefined);
    assert.equal(wired[1].thumbPending, undefined);
});

test('2. readFolder lazy：媒体/作品卡标 pending 不出图；文件夹自己的脸照旧同步', async () => {
    const env = await setup();
    try {
        await fs.writeFile(path.join(env.dir, 'a.png'), PNG_1X1);
        await fs.mkdir(path.join(env.dir, 'work1'));
        await fs.writeFile(path.join(env.dir, 'work1', 'cover.png'), PNG_1X1);
        await fs.writeFile(path.join(env.dir, 'work1', 'abc.mp4'), 'x');
        await fs.mkdir(path.join(env.dir, 'cat', 'sub'), { recursive: true });
        await fs.writeFile(path.join(env.dir, 'cat', 'avatar.jpg'), PNG_1X1);

        const lazy = await readFolder(env.dir, 'cover', SERIAL, '', undefined, { lazyRenditions: true });
        const img = lazy.find(i => i.type === 'image');
        const work = lazy.find(i => i.type === 'work');
        const cat = lazy.find(i => i.type === 'folder' && i.name === 'cat');
        assert.ok(img && work && cat);

        assert.equal(img.rendition, 'pending');
        assert.equal(img.sig, undefined);
        assert.equal(work.rendition, 'pending');
        assert.equal(work.sig, undefined);
        // 收敛作品卡：封面文件不算在 files 清单里，其余文件才在
        assert.equal(work.files?.some(f => f.name === 'abc.mp4'), true);
        assert.equal(work.files?.some(f => f.name === 'cover.png'), false);

        // 文件夹自己的脸（makeDirCover）保持同步：补封面/补头像扫描靠 folder 的 sig 判"有脸"
        assert.ok(cat.sig && /^[0-9a-f]{40}$/.test(cat.sig));
        assert.equal(cat.rendition, undefined);
        assert.equal(hasBin(thumbNameOf(cat.sig)), true);
        assert.equal(hasBin(thumbNameOf(img.sig)), false);

        const wired = await wire(lazy, SERIAL, '');
        const wImg = wired.find(i => i.type === 'image');
        const wCat = wired.find(i => i.type === 'folder' && i.name === 'cat');
        assert.equal(wImg?.thumbPending, true);
        assert.equal(wImg?.thumb, undefined);
        assert.equal(wCat?.thumbPending, undefined);
        assert.ok(wCat?.thumb);
    } finally {
        await cleanup(env.dir);
    }
});

test('3. updateCacheDataQuiet 写回文档但不触发缓存变更通知', async () => {
    const env = await setup();
    let events = 0;
    const off = onCacheChanged(() => { events += 1; });
    try {
        await insertCache({
            v: 3, serial: SERIAL, relPath: 'qd', mode: 'cover', count: 1, create_at: '2026-12-17 00:00:00',
            data: [{ dir: 'qd', name: 'x', isDirectory: false, ext: 'png', type: 'image', size: 1, rendition: 'pending' }],
        });
        events = 0;
        const sig = 'a'.repeat(40);
        await updateCacheDataQuiet(SERIAL, 'qd', 'cover', [
            { dir: 'qd', name: 'x', isDirectory: false, ext: 'png', type: 'image', size: 1, sig, srcMtime: 7, srcBytes: 1 },
        ]);
        assert.equal(events, 0);
        const doc = await findCache(SERIAL, 'qd', 'cover');
        assert.equal(doc?.data[0].sig, sig);
        assert.equal(doc?.data[0].rendition, undefined);
    } finally {
        off();
        await cleanup(env.dir);
    }
});

test('4. 后台队列：快速扫描后补出 sig 写回缓存并落 bin', async () => {
    const env = await setup();
    __setRenditionQueueForTest({ driveCheck: driveOnline });
    try {
        const folder = path.join(env.dir, 'vids');
        await fs.mkdir(folder);
        await fs.writeFile(path.join(folder, 'a.png'), PNG_1X1);
        await fs.writeFile(path.join(folder, 'b.png'), PNG_1X1);
        const fp = splitPath(folder);
        assert.ok(fp);

        const doc = await scanAndCache(SERIAL, fp.drive, fp.relPath, 'cover', { lazyRenditions: true });
        assert.equal(doc.data.length, 2);
        assert.equal(doc.data.every(it => it.rendition === 'pending' && !it.sig), true);

        resumeRenditionForDoc(doc, fp.drive);
        await whenRenditionQueueIdle(20000);

        const after = await findCache(SERIAL, doc.relPath, 'cover');
        assert.ok(after);
        for (const it of after.data) {
            assert.equal(it.rendition, undefined);
            assert.ok(it.sig && /^[0-9a-f]{40}$/.test(it.sig));
            assert.equal(hasBin(thumbNameOf(it.sig)), true);
        }
    } finally {
        await cleanup(env.dir);
    }
});

test('5. 生成失败标 failed 只试一次；盘离线 / 心跳过期保持 pending', async () => {
    const env = await setup();
    const pendingItem = (dir: string, name: string): FileInfo => ({
        dir, name, isDirectory: false, ext: 'png', type: 'image', size: 1,
        srcMtime: 111, srcBytes: 1, rendition: 'pending',
    });
    try {
        __setRenditionQueueForTest({ driveCheck: driveOnline });
        // 失败：源文件不存在 → makeRenditions 返回空 → failed（不是无限 pending）
        await insertCache({
            v: 3, serial: SERIAL, relPath: 'ghost', mode: 'cover', count: 1, create_at: 'x',
            data: [pendingItem('ghost', 'nope')],
        });
        enqueueRenditionJob({ serial: SERIAL, drive: 'C', relPath: 'ghost', mode: 'cover' });
        await whenRenditionQueueIdle(10000);
        let doc = await findCache(SERIAL, 'ghost', 'cover');
        assert.equal(doc?.data[0].rendition, 'failed');
        assert.equal(doc?.data[0].sig, undefined);

        // 盘不在线：保持 pending（不能误标 failed），下次打开再续
        __setRenditionQueueForTest({ driveCheck: async () => false });
        await insertCache({
            v: 3, serial: SERIAL, relPath: 'off', mode: 'cover', count: 1, create_at: 'x',
            data: [pendingItem('off', 'x')],
        });
        enqueueRenditionJob({ serial: SERIAL, drive: 'C', relPath: 'off', mode: 'cover' });
        await whenRenditionQueueIdle(10000);
        doc = await findCache(SERIAL, 'off', 'cover');
        assert.equal(doc?.data[0].rendition, 'pending');

        // 心跳过期（heartbeatMs=0）：一条都不处理，保持 pending
        const folder = path.join(env.dir, 'hb');
        await fs.mkdir(folder);
        await fs.writeFile(path.join(folder, 'a.png'), PNG_1X1);
        const fp = splitPath(folder);
        assert.ok(fp);
        const hbDoc = await scanAndCache(SERIAL, fp.drive, fp.relPath, 'cover', { lazyRenditions: true });
        __setRenditionQueueForTest({ heartbeatMs: 0, driveCheck: driveOnline });
        resumeRenditionForDoc(hbDoc, fp.drive);
        await whenRenditionQueueIdle(10000);
        const hbAfter = await findCache(SERIAL, hbDoc.relPath, 'cover');
        assert.equal(hbAfter?.data[0].rendition, 'pending');
    } finally {
        await cleanup(env.dir);
    }
});

test('6. 仅打开不缓存（ephemeral）：同样后台补图，但不落 cache.sqlite', async () => {
    const env = await setup();
    __setRenditionQueueForTest({ driveCheck: driveOnline });
    try {
        const folder = path.join(env.dir, 'tmpview');
        await fs.mkdir(folder);
        await fs.writeFile(path.join(folder, 'a.png'), PNG_1X1);
        await fs.writeFile(path.join(folder, 'b.png'), PNG_1X1);
        const fp = splitPath(folder);
        assert.ok(fp);

        const data = await readFolder(folder, 'cover', SERIAL, fp.relPath, undefined, { lazyRenditions: true });
        assert.equal(data.length, 2);
        assert.equal(data.every(it => it.rendition === 'pending' && !it.sig), true);

        const eph = putEphemeralFolder({ serial: SERIAL, relPath: fp.relPath, mode: 'cover', data });
        resumeRenditionForDoc(eph, fp.drive, 'ephemeral');
        await whenRenditionQueueIdle(20000);

        const after = getEphemeralFolder(SERIAL, fp.relPath, 'cover');
        assert.ok(after);
        for (const it of after.data) {
            assert.equal(it.rendition, undefined);
            assert.ok(it.sig && /^[0-9a-f]{40}$/.test(it.sig));
            assert.equal(hasBin(thumbNameOf(it.sig)), true);
        }
        // 不落盘：缓存库里查不到这条文档
        assert.equal(await findCache(SERIAL, fp.relPath, 'cover'), null);
    } finally {
        await cleanup(env.dir);
    }
});
