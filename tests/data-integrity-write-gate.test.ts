import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
    initBinStore,
    whenBinReady,
    closeBinStoreForTest,
    putBin,
    putBinsBatch,
    putBinEncrypted,
    hasBin,
    getBin,
    binStoreFailed,
    thumbNameOf,
} from '../electron/utils/binStore';
import { encryptBlob } from '../electron/utils/cacheCrypto';
import {
    initCacheDb,
    closeCacheDbForTest,
    insertCache,
    findCache,
    replaceAllCacheDocs,
    withCacheRestoreGate,
    beginRestore,
    endRestore,
} from '../electron/server/repos/cacheRepo';
import { scanAndCache } from '../electron/server/services/folderCache';
import {
    runRestoreFromFile,
    runMergeCache,
    getImportProgress,
} from '../electron/server/services/backupService';
import { writeFfbak } from '../electron/utils/ffbak';
import { initLibraryDb, closeLibraryDb, getLibraryDb } from '../electron/server/repos/libraryDb';
import { splitPath } from '../electron/utils/driveIdentity';

process.env.NODE_ENV = 'test';

const PNG_1X1 = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
);

function sha1Hex(buf: Buffer): string {
    return crypto.createHash('sha1').update(buf).digest('hex');
}

function fakeJpeg(seed: string): Buffer {
    return Buffer.concat([
        Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]),
        Buffer.from(`payload-${seed}`, 'utf8'),
    ]);
}

function cacheDoc(serial: string, relPath: string, name = 'marker') {
    return {
        v: 3,
        serial,
        relPath,
        mode: 'cover' as const,
        count: 1,
        create_at: '2026-12-18 10:00:00',
        data: [{ dir: relPath, name, ext: 'jpg', isDirectory: false, type: 'image' as const, size: 123 }],
    };
}

async function writeBackup(
    file: string,
    opts: {
        cacheEntries: unknown[];
        images?: { kind?: 't' | 'p'; data: Buffer }[];
        playlists?: unknown[];
        hits?: unknown[];
        library?: unknown;
    },
): Promise<void> {
    const images = (opts.images ?? []).map((img) => ({
        kind: img.kind ?? ('t' as const),
        fmt: 1 as const,
        sigHex: sha1Hex(img.data),
        data: img.data,
    }));
    await writeFfbak(file, {
        includePreviews: false,
        meta: {
            manifest: {
                format: 1,
                app: 'file-finder',
                createdAt: '2026-12-18 10:00:00',
                cacheVersion: 3,
                includePreviews: false,
                dbEntries: opts.cacheEntries.length,
                images: images.length,
                playlists: (opts.playlists ?? []).length,
                hits: (opts.hits ?? []).length,
            },
            cacheEntries: opts.cacheEntries,
            disks: {},
            playlists: opts.playlists ?? [],
            hits: opts.hits ?? [],
            siteRules: [],
            ...(opts.library !== undefined ? { library: opts.library } : {}),
        },
        images,
    });
}

async function cleanupStores(): Promise<void> {
    await closeLibraryDb();
    await closeBinStoreForTest();
    await closeCacheDbForTest();
}

test('1. binStore 写入失败向等待方拒绝且不记索引；成功路径仍合并写入', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-bin-fail-'));
    try {
        await initBinStore(dir);
        await whenBinReady();

        const okBuf = fakeJpeg('ok');
        const okName = thumbNameOf(sha1Hex(okBuf))!;
        await Promise.all([putBin(okName, okBuf), putBin(thumbNameOf(sha1Hex(fakeJpeg('ok2')))!, fakeJpeg('ok2'))]);
        assert.ok(getBin(okName)?.buf.equals(okBuf), '成功路径必须落盘可读');

        const encBuf = fakeJpeg('encrypted');
        const encName = thumbNameOf(sha1Hex(encBuf))!;
        await putBinEncrypted(encName, encryptBlob(encBuf));
        assert.ok(getBin(encName)?.buf.equals(encBuf), 'putBinEncrypted 成功路径保持可用');

        // 关闭底层 SQLite 句柄模拟存储不可写：putBin / putBinsBatch / putBinEncrypted 必须拒绝
        await closeBinStoreForTest();
        const failBuf = fakeJpeg('fail');
        const failName = thumbNameOf(sha1Hex(failBuf))!;
        await assert.rejects(() => putBin(failName, failBuf), /图片仓未就绪/);
        assert.equal(hasBin(failName), false, '写入失败不得进入内存索引');
        await assert.rejects(() => putBinsBatch([{ name: failName, buf: failBuf }]), /图片仓未就绪/);
        assert.equal(hasBin(failName), false, '批量写入失败不得进入内存索引');
        await assert.rejects(() => putBinEncrypted(failName, encryptBlob(failBuf)), /图片仓未就绪/);
        assert.equal(hasBin(failName), false);
        // 解密失败也必须拒绝，不能静默当成功
        await assert.rejects(() => putBinEncrypted(failName, Buffer.from('not-a-valid-encrypted-blob')));

        // 初始化失败（路径是文件而非目录）同样让所有写入口拒绝
        const badTarget = path.join(dir, 'not-a-dir');
        await fs.writeFile(badTarget, 'x');
        await initBinStore(badTarget);
        assert.equal(binStoreFailed(), true);
        await assert.rejects(() => putBin(failName, failBuf), /图片仓不可用/);
        await assert.rejects(() => putBinsBatch([{ name: failName, buf: failBuf }]), /图片仓不可用/);
        await assert.rejects(() => putBinEncrypted(failName, encryptBlob(failBuf)), /图片仓不可用/);
    } finally {
        await cleanupStores();
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
});

test('2. 图仓落盘失败时扫描不把 sig 写进缓存（不会出现有 sig 无图）', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-scan-bin-fail-'));
    try {
        await fs.writeFile(path.join(dir, 'a.png'), PNG_1X1);
        await initCacheDb(dir);
        await initBinStore(dir);
        await whenBinReady();
        await closeBinStoreForTest();

        const parts = splitPath(dir);
        assert.ok(parts, '需要带盘符的临时目录');
        const serial = 'SCANFAIL';
        const doc = await scanAndCache(serial, parts.drive, parts.relPath, 'cover');
        const img = doc.data.find((it) => it.type === 'image');
        assert.ok(img, '扫描仍应返回条目');
        assert.equal(img.sig, undefined, '图片没落盘就不给条目 sig');
        assert.equal(hasBin(thumbNameOf('0'.repeat(40))!), false);

        const stored = await findCache(serial, doc.relPath, 'cover');
        assert.ok(stored);
        assert.equal(stored.data[0].sig, undefined, '缓存文档不得留下没有图片的 sig');
    } finally {
        await cleanupStores();
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
});

test('3. 还原整段窗口持有 restoring 闸门：并发写被拒，成功/失败后关闸恢复', async () => {
    const dst = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-restore-gate-'));
    const work = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-restore-gate-bak-'));
    try {
        await initCacheDb(dst);
        await initBinStore(dst);
        await whenBinReady();

        const N = 600;
        const images: { data: Buffer }[] = [];
        for (let i = 0; i < N; i++) {
            const data = Buffer.alloc(256);
            data.writeUInt32LE(i, 0);
            data.write('frame', 4, 'ascii');
            images.push({ data });
        }
        const bak = path.join(work, 'big.ffbak');
        await writeBackup(bak, {
            cacheEntries: [cacheDoc('RESTORED', 'newdir')],
            images,
        });

        const restorePromise = runRestoreFromFile(dst, bak);
        let sawWindow = false;
        const start = Date.now();
        while (Date.now() - start < 10_000) {
            const p = getImportProgress();
            if (p.active && p.phase === 'images') {
                sawWindow = true;
                break;
            }
            await new Promise((r) => setImmediate(r));
        }
        assert.ok(sawWindow, '应观察到还原的 images 阶段窗口');

        await assert.rejects(
            () => insertCache(cacheDoc('INTRUDER', 'intruder')),
            /缓存库正在还原/,
            '还原窗口内并发写缓存必须被拒',
        );
        await assert.rejects(
            () => replaceAllCacheDocs([cacheDoc('INTRUDER2', 'intruder2')]),
            /缓存库正在还原/,
        );

        const res = await restorePromise;
        assert.equal(res.code, 200);
        assert.equal(res.images, N);
        assert.ok(await findCache('RESTORED', 'newdir', 'cover'));
        assert.equal(await findCache('INTRUDER', 'intruder', 'cover'), null);
        assert.ok(hasBin(thumbNameOf(sha1Hex(images[0].data))!), '图片已导入');
        // 闸门已关闭：归还能写
        await insertCache(cacheDoc('AFTER', 'after'));
        assert.ok(await findCache('AFTER', 'after', 'cover'));
    } finally {
        await cleanupStores();
        await fs.rm(dst, { recursive: true, force: true }).catch(() => {});
        await fs.rm(work, { recursive: true, force: true }).catch(() => {});
    }
});

test('4. 替换缓存库阶段失败回滚不死锁，错误如实，闸门释放', async () => {
    const dst = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-restore-cache-fail-'));
    const work = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-restore-cache-bak-'));
    try {
        await initCacheDb(dst);
        await initBinStore(dst);
        await whenBinReady();
        await insertCache(cacheDoc('OLD', 'olddir'));

        const broken = cacheDoc('BROKEN', 'broken');
        // files 非数组会让 replaceAllCacheDocs 内的 encodeCacheData 在事务中抛错并回滚
        (broken.data[0] as unknown as Record<string, unknown>).files = 5;
        const bak = path.join(work, 'broken.ffbak');
        await writeBackup(bak, { cacheEntries: [broken] });

        await assert.rejects(
            () => runRestoreFromFile(dst, bak),
            (e: Error) => /还原失败（替换缓存库阶段/.test(e.message) && /已回滚缓存到还原前的状态/.test(e.message),
        );

        assert.ok(await findCache('OLD', 'olddir', 'cover'), '失败后旧缓存必须被快照恢复');
        assert.equal(await findCache('BROKEN', 'broken', 'cover'), null);
        await insertCache(cacheDoc('AFTER_ROLLBACK', 'after-rollback'));
        assert.ok(await findCache('AFTER_ROLLBACK', 'after-rollback', 'cover'), '闸门必须释放');

        // 直接验证统一闸门：闸内受保护入口可用，闸外并发写被拒；手动 begin/end 兼容
        let releaseGate!: () => void;
        let signalReady!: () => void;
        const gateReady = new Promise<void>((r) => { signalReady = r; });
        const gatePromise = withCacheRestoreGate(async () => {
            await replaceAllCacheDocs([cacheDoc('ONLY', 'only')]);
            signalReady();
            await new Promise<void>((r) => { releaseGate = r; });
        });
        await gateReady;
        await assert.rejects(() => insertCache(cacheDoc('X', 'x')), /缓存库正在还原/);
        releaseGate();
        await gatePromise;
        assert.ok(await findCache('ONLY', 'only', 'cover'));
        assert.equal(await findCache('AFTER_ROLLBACK', 'after-rollback', 'cover'), null);

        beginRestore();
        try {
            await assert.rejects(() => insertCache(cacheDoc('Y', 'y')), /缓存库正在还原/);
        } finally {
            endRestore();
        }
        await insertCache(cacheDoc('Z', 'z'));
        assert.ok(await findCache('Z', 'z', 'cover'));
    } finally {
        await cleanupStores();
        await fs.rm(dst, { recursive: true, force: true }).catch(() => {});
        await fs.rm(work, { recursive: true, force: true }).catch(() => {});
    }
});

test('5. 后段失败：导入图片失败回滚缓存并清理已写图片；错误说明状态', async () => {
    const dst = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-restore-bin-fail-'));
    const work = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-restore-bin-bak-'));
    try {
        await initCacheDb(dst);
        await initBinStore(dst);
        await whenBinReady();
        await insertCache(cacheDoc('OLD', 'olddir'));

        const img = fakeJpeg('restore-image');
        const bak = path.join(work, 'bin.ffbak');
        await writeBackup(bak, {
            cacheEntries: [cacheDoc('NEW', 'newdir')],
            images: [{ data: img }],
        });

        // 让图片导入阶段必然失败（图片仓不可写）
        await closeBinStoreForTest();
        await assert.rejects(
            () => runRestoreFromFile(dst, bak),
            (e: Error) =>
                /还原失败（导入图片阶段/.test(e.message)
                && /已回滚缓存到还原前的状态/.test(e.message),
        );

        assert.ok(await findCache('OLD', 'olddir', 'cover'), '缓存必须回滚到旧状态');
        assert.equal(await findCache('NEW', 'newdir', 'cover'), null, '新缓存不得残留');
        await initBinStore(dst);
        await whenBinReady();
        assert.equal(hasBin(thumbNameOf(sha1Hex(img))!), false, '失败批次图片未落盘');
        await insertCache(cacheDoc('AFTER', 'after'));
        assert.ok(await findCache('AFTER', 'after', 'cover'), '还原失败后缓存库仍可用');
    } finally {
        await cleanupStores();
        await fs.rm(dst, { recursive: true, force: true }).catch(() => {});
        await fs.rm(work, { recursive: true, force: true }).catch(() => {});
    }
});

test('6. 后段失败：领域库合并失败按既有契约回传 libraryError，缓存新状态一致且事务未留半成品', async () => {
    const dst = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-restore-lib-fail-'));
    const work = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-restore-lib-bak-'));
    try {
        await initCacheDb(dst);
        await initBinStore(dst);
        await whenBinReady();
        await initLibraryDb(dst);
        await insertCache(cacheDoc('OLD', 'olddir'));

        const bak = path.join(work, 'lib.ffbak');
        // work_key 为对象，SQLite 绑定会抛错 ⇒ mergeLibrarySnapshot 事务回滚
        await writeBackup(bak, {
            cacheEntries: [cacheDoc('NEW', 'newdir')],
            library: { works: [{ work_key: { bad: true } }] },
        });

        const res = await runRestoreFromFile(dst, bak);
        assert.equal(res.code, 200);
        assert.ok(res.libraryError, 'libraryError 必须如实回传');
        assert.ok(await findCache('NEW', 'newdir', 'cover'), '缓存已还原到新状态');
        const worksCount = (getLibraryDb().prepare('SELECT COUNT(*) AS n FROM works').get() as { n: number }).n;
        assert.equal(worksCount, 0, '领域库合并事务必须整体回滚');
        assert.ok(
            (await fs.stat(path.join(dst, 'library-before-restore.sqlite')).catch(() => null)),
            '领域库合并前快照应已生成',
        );
        await insertCache(cacheDoc('AFTER_LIB', 'after-lib'));
        assert.ok(await findCache('AFTER_LIB', 'after-lib', 'cover'));
    } finally {
        await cleanupStores();
        await fs.rm(dst, { recursive: true, force: true }).catch(() => {});
        await fs.rm(work, { recursive: true, force: true }).catch(() => {});
    }
});

test('8. 旧版 NeDB 迁移缩略图写盘失败时中止并保留旧库（不丢内联图片）', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-nedb-putfail-'));
    try {
        const legacyPath = path.join(dir, 'searchCache.db');
        const thumbBytes = Buffer.from('legacy-thumb-bytes');
        const dataUrl = `data:image/jpeg;base64,${thumbBytes.toString('base64')}`;
        const v2Doc = {
            _id: 'doc-v2',
            v: 2,
            serial: 'LEGACY',
            relPath: 'Legacy',
            mode: 'cover',
            count: 1,
            create_at: '2026-10-01 10:00:00',
            data: [{
                dir: 'Legacy',
                name: 'hero',
                ext: 'jpg',
                isDirectory: false,
                type: 'image',
                size: 100,
                thumbData: dataUrl,
                avatarThumbData: dataUrl,
            }],
        };
        await fs.writeFile(legacyPath, `${JSON.stringify(v2Doc)}\n`, 'utf8');

        await assert.rejects(
            () => initCacheDb(dir, {
                putBin: async () => { throw new Error('disk full'); },
            }),
            /旧缩略图落盘失败/,
        );
        // 旧库不能被改名/消费掉，cache.sqlite 也不应留下半成品
        assert.ok(await fs.stat(legacyPath).then((s) => s.isFile(), () => false));
        assert.equal(await fs.stat(path.join(dir, 'cache.sqlite')).then(() => true, () => false), false);
    } finally {
        await cleanupStores();
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
});

test('7. 合并路径也在统一闸门内完成且异常后释放；图片失败如实报错', async () => {
    const dst = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-merge-gate-'));
    const work = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-merge-gate-bak-'));
    try {
        await initCacheDb(dst);
        await initBinStore(dst);
        await whenBinReady();

        const bak = path.join(work, 'merge.ffbak');
        await writeBackup(bak, {
            cacheEntries: [cacheDoc('MERGED', 'merged')],
            images: [{ data: fakeJpeg('merge-image') }],
        });

        await closeBinStoreForTest();
        await assert.rejects(
            () => runMergeCache(dst, bak),
            (e: Error) => /合并中断（导入图片阶段/.test(e.message) && /重新执行同一份合并可继续补齐/.test(e.message),
        );
        // 合并文档已增量写入（说明闸内 route 正常穿过 assertUsable）
        assert.ok(await findCache('MERGED', 'merged', 'cover'));
        // 失败后闸门释放
        await insertCache(cacheDoc('AFTER', 'after'));
        assert.ok(await findCache('AFTER', 'after', 'cover'));
    } finally {
        await cleanupStores();
        await fs.rm(dst, { recursive: true, force: true }).catch(() => {});
        await fs.rm(work, { recursive: true, force: true }).catch(() => {});
    }
});
