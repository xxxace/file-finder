import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { encodeCacheData, decodeCacheData } from '../electron/server/cacheCodec';
import {
    CACHE_VERSION,
    initCacheDb,
    closeCacheDbForTest,
    insertCache,
    findCache,
    removeCache,
    loadMeta,
    findSubtreeLeafItems,
    exportAllCacheDocs,
    collectTunnelCovers,
    collectReferencedSigsFromCache,
    reloadFromDisk,
    snapshotCacheTo,
    restoreCacheFromSnapshot,
    replaceAllCacheDocs,
    setDecodeSpyForTest,
} from '../electron/server/repos/cacheRepo';
import { encryptLine } from '../electron/utils/cacheCrypto';
import type { FileInfo, SearchCache } from '../shared/contracts';

process.env.NODE_ENV = 'test';

test('1. cacheCodec encode/decode roundtrips files, folders, converged covers with significant compression', () => {
    const relPath = 'Movies/2026';
    const items: FileInfo[] = [
        {
            dir: 'Movies/2026',
            name: 'SubFolder',
            isDirectory: true,
            type: 'folder',
            size: 0,
        },
        {
            dir: 'Movies/2026',
            name: 'poster',
            ext: 'jpg',
            isDirectory: false,
            type: 'image',
            size: 204800,
            sig: '0123456789abcdef0123456789abcdef01234567',
            srcMtime: 1730000000123.5,
            srcBytes: 204800,
        },
        {
            dir: 'Movies/2026/ABC-123',
            name: 'cover',
            ext: 'jpg',
            isDirectory: false,
            type: 'image',
            size: 1048576000,
            sig: 'fedcba9876543210fedcba9876543210fedcba98',
            srcMtime: 1730000009999,
            srcBytes: 512000,
            files: [
                { name: 'cover.jpg', size: 512000 },
                { name: 'ABC-123.mp4', size: 1048064000 },
            ],
        },
    ];
    // Extra repeated entries so zstd compression ratio is clearly visible
    for (let i = 0; i < 20; i++) {
        items.push({
            dir: 'Movies/2026',
            name: `track-${String(i).padStart(2, '0')}`,
            ext: 'mp4',
            isDirectory: false,
            type: 'video',
            size: 1024 * (i + 1),
            sig: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            srcMtime: 1730000000000 + i,
            srcBytes: 1024 * (i + 1),
        });
    }

    const plainSize = Buffer.byteLength(JSON.stringify(items), 'utf8');
    const blob = encodeCacheData(relPath, items);
    assert.ok(Buffer.isBuffer(blob), 'encoded output must be a Buffer');
    assert.ok(blob.length < plainSize * 0.6, `expected compressed blob (${blob.length}) < 60% of plain JSON (${plainSize})`);

    const decoded = decodeCacheData(relPath, blob);
    assert.deepEqual(decoded, items);
});

test('2. cache.sqlite CRUD & case-insensitive relPath contract with upsert replacement', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-db-crud-'));
    try {
        await initCacheDb(dataDir);

        const doc1: SearchCache = {
            v: CACHE_VERSION,
            serial: 'AABBCCDD',
            relPath: 'Actors/Julia',
            mode: 'cover',
            count: 1,
            data: [
                {
                    dir: 'Actors/Julia',
                    name: 'cover',
                    ext: 'jpg',
                    isDirectory: false,
                    type: 'image',
                    size: 12345,
                },
            ],
            create_at: '2026-11-26 10:00:00',
            dirMtime: 1730000000,
        };

        await insertCache(doc1);

        const hit = await findCache('AABBCCDD', 'actors/julia', 'cover');
        assert.ok(hit, 'case-insensitive findCache should hit');
        assert.equal(hit.relPath, 'Actors/Julia');
        assert.equal(hit.data.length, 1);
        assert.equal(hit.data[0].size, 12345);

        // Upsert with same primary key (different casing) should replace without duplicates
        const doc2: SearchCache = {
            ...doc1,
            relPath: 'Actors/JULIA',
            count: 2,
            data: [
                ...doc1.data,
                {
                    dir: 'Actors/JULIA',
                    name: 'movie',
                    ext: 'mp4',
                    isDirectory: false,
                    type: 'video',
                    size: 90000,
                },
            ],
        };
        await insertCache(doc2);

        const metaAll = await loadMeta({});
        assert.equal(metaAll.length, 1, 'duplicate primary key insert must replace existing row');
        assert.equal(metaAll[0].count, 2);

        const removed = await removeCache('AABBCCDD', 'ACTORS/JULIA', 'cover');
        assert.equal(removed, 1);
        const afterRemove = await findCache('AABBCCDD', 'Actors/Julia', 'cover');
        assert.equal(afterRemove, null);
    } finally {
        await closeCacheDbForTest();
        await fs.rm(dataDir, { recursive: true, force: true });
    }
});

test('3. loadMeta({ withBytes, sortBy: "path", dir: 1 }) returns precomputed bytes, count, synthetic _id without decoding', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-db-meta-'));
    try {
        await initCacheDb(dataDir);

        await insertCache({
            v: CACHE_VERSION,
            serial: '22222222',
            relPath: 'B/Dir',
            mode: 'cover',
            count: 2,
            data: [
                { dir: 'B/Dir', name: 'a', ext: 'jpg', isDirectory: false, type: 'image', size: 100 },
                { dir: 'B/Dir', name: 'b', ext: 'mp4', isDirectory: false, type: 'video', size: 250 },
            ],
            create_at: '2026-11-26 10:00:00',
        });
        await insertCache({
            v: CACHE_VERSION,
            serial: '11111111',
            relPath: 'A/Dir',
            mode: 'folder',
            count: 1,
            data: [
                { dir: 'A/Dir', name: 'sub', isDirectory: true, type: 'folder', size: 0 },
            ],
            create_at: '2026-11-26 11:00:00',
        });

        let decodeCalls = 0;
        setDecodeSpyForTest(() => {
            decodeCalls++;
        });

        const rows = await loadMeta({ withBytes: true, sortBy: 'path', dir: 1 });
        setDecodeSpyForTest(null);

        assert.equal(decodeCalls, 0, 'loadMeta must NOT call decodeCacheData');
        assert.equal(rows.length, 2);
        assert.equal(rows[0].serial, '11111111');
        assert.equal(rows[0].bytes, 0);
        assert.equal(rows[0].count, 1);
        assert.equal(rows[0]._id, '11111111\0a/dir\0folder');

        assert.equal(rows[1].serial, '22222222');
        assert.equal(rows[1].bytes, 350);
        assert.equal(rows[1].count, 2);
        assert.equal(rows[1]._id, '22222222\0b/dir\0cover');
    } finally {
        setDecodeSpyForTest(null);
        await closeCacheDbForTest();
        await fs.rm(dataDir, { recursive: true, force: true });
    }
});

test('4. findSubtreeLeafItems and exportAllCacheDocs + collectTunnelCovers filter and decode matching entries', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-db-tree-'));
    try {
        await initCacheDb(dataDir);

        await insertCache({
            v: CACHE_VERSION,
            serial: '33333333',
            relPath: 'Root',
            mode: 'cover',
            count: 2,
            data: [
                { dir: 'Root', name: 'Sub', isDirectory: true, type: 'folder', size: 0 },
                { dir: 'Root', name: 'root-vid', ext: 'mp4', isDirectory: false, type: 'video', size: 500 },
            ],
            create_at: '2026-11-26 10:00:00',
        });
        await insertCache({
            v: CACHE_VERSION,
            serial: '33333333',
            relPath: 'Root/Sub',
            mode: 'cover',
            count: 1,
            data: [
                { dir: 'Root/Sub', name: 'sub-img', ext: 'jpg', isDirectory: false, type: 'image', size: 300, sig: 'deadbeef' },
            ],
            create_at: '2026-11-26 10:01:00',
        });
        await insertCache({
            v: CACHE_VERSION,
            serial: '33333333',
            relPath: 'RootExtra',
            mode: 'cover',
            count: 1,
            data: [
                { dir: 'RootExtra', name: 'other', ext: 'mp4', isDirectory: false, type: 'video', size: 700 },
            ],
            create_at: '2026-11-26 10:02:00',
        });

        const leaves = await findSubtreeLeafItems('33333333', 'Root', 'cover');
        assert.deepEqual(leaves.map((x) => x.name), ['sub-img', 'root-vid']);

        // 作品目录自身存在独立缓存记录时，flat 模式不得将其展开成散文件
        await insertCache({
            v: CACHE_VERSION,
            serial: '33333333',
            relPath: 'Root/Actor',
            mode: 'cover',
            count: 3,
            data: [
                {
                    dir: 'Root/Actor/WORK-001',
                    name: 'WORK-001-cover',
                    ext: 'jpg',
                    isDirectory: false,
                    type: 'work',
                    size: 1200,
                    files: [{ name: 'WORK-001.mp4', size: 1000 }],
                },
                {
                    dir: 'Root/Actor/OLD-002',
                    name: 'cover',
                    ext: 'jpg',
                    isDirectory: false,
                    type: 'image',
                    size: 900,
                    files: [{ name: 'OLD-002.mp4', size: 800 }],
                },
                {
                    dir: 'Root/Actor',
                    name: 'WORK-001-part2',
                    isDirectory: true,
                    type: 'folder',
                    size: 0,
                },
            ],
            create_at: '2026-11-26 10:03:00',
        });
        await insertCache({
            v: CACHE_VERSION,
            serial: '33333333',
            relPath: 'Root/Actor/WORK-001',
            mode: 'cover',
            count: 3,
            data: [
                { dir: 'Root/Actor/WORK-001', name: 'WORK-001-cover', ext: 'jpg', isDirectory: false, type: 'image', size: 200 },
                { dir: 'Root/Actor/WORK-001', name: 'WORK-001', ext: 'mp4', isDirectory: false, type: 'video', size: 1000 },
                { dir: 'Root/Actor/WORK-001', name: 'WORK-001', ext: 'nfo', isDirectory: false, type: 'file', size: 50 },
            ],
            create_at: '2026-11-26 10:04:00',
        });
        await insertCache({
            v: CACHE_VERSION,
            serial: '33333333',
            relPath: 'Root/Actor/WORK-001/extras',
            mode: 'cover',
            count: 1,
            data: [
                { dir: 'Root/Actor/WORK-001/extras', name: 'bonus', ext: 'mp4', isDirectory: false, type: 'video', size: 300 },
            ],
            create_at: '2026-11-26 10:04:30',
        });
        await insertCache({
            v: CACHE_VERSION,
            serial: '33333333',
            relPath: 'Root/Actor/OLD-002',
            mode: 'cover',
            count: 1,
            data: [
                { dir: 'Root/Actor/OLD-002', name: 'OLD-002', ext: 'mp4', isDirectory: false, type: 'video', size: 800 },
            ],
            create_at: '2026-11-26 10:05:00',
        });
        await insertCache({
            v: CACHE_VERSION,
            serial: '33333333',
            relPath: 'Root/Actor/WORK-001-part2',
            mode: 'cover',
            count: 1,
            data: [
                { dir: 'Root/Actor/WORK-001-part2', name: 'sibling-vid', ext: 'mp4', isDirectory: false, type: 'video', size: 600 },
            ],
            create_at: '2026-11-26 10:06:00',
        });

        // 父层未挂载到 Root 下时（兜底循环场景），同样不得展开 WORK-001 / OLD-002 / extras，且不影响同前缀目录
        const flatWithWork = await findSubtreeLeafItems('33333333', 'Root', 'cover');
        assert.deepEqual(
            flatWithWork.map((x) => x.name),
            ['sub-img', 'root-vid', 'WORK-001-cover', 'cover', 'sibling-vid'],
        );

        // 直接停留在作品目录本身执行平铺时，仍保留当前目录及其子目录自己的内容（不会把自己整层吞掉）
        const insideWork = await findSubtreeLeafItems('33333333', 'Root/Actor/WORK-001', 'cover');
        assert.deepEqual(
            insideWork.map((x) => x.name),
            ['WORK-001-cover', 'WORK-001', 'WORK-001', 'bonus'],
        );

        // 带点目录名按 diskName (name.ext) 递归，保全 DFS 原生顺序
        await insertCache({
            v: CACHE_VERSION,
            serial: '33333333',
            relPath: 'DotRoot',
            mode: 'cover',
            count: 2,
            data: [
                { dir: 'DotRoot', name: 'v1', ext: '0', isDirectory: true, type: 'folder', size: 0 },
                { dir: 'DotRoot', name: 'tail', ext: 'mp4', isDirectory: false, type: 'video', size: 100 },
            ],
            create_at: '2026-11-26 10:07:00',
        });
        await insertCache({
            v: CACHE_VERSION,
            serial: '33333333',
            relPath: 'DotRoot/v1.0',
            mode: 'cover',
            count: 1,
            data: [
                { dir: 'DotRoot/v1.0', name: 'inside-dot', ext: 'mp4', isDirectory: false, type: 'video', size: 100 },
            ],
            create_at: '2026-11-26 10:08:00',
        });
        const dotLeaves = await findSubtreeLeafItems('33333333', 'DotRoot', 'cover');
        assert.deepEqual(dotLeaves.map((x) => x.name), ['inside-dot', 'tail']);

        const covers = collectTunnelCovers(
            await exportAllCacheDocs(),
            (name) => name === 't-deadbeef.enc',
            '33333333',
        );
        assert.equal(covers.length, 1);
        assert.equal(covers[0].name, 'sub-img');
        assert.equal(covers[0].sig, 'deadbeef');
    } finally {
        await closeCacheDbForTest();
        await fs.rm(dataDir, { recursive: true, force: true });
    }
});

test('5. migrates legacy searchCache.db (encrypted, $$deleted, plaintext, v2 thumbData) into cache.sqlite and backs up old file', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-db-migrate-'));
    try {
        const legacyPath = path.join(dataDir, 'searchCache.db');
        const pngBytes = Buffer.from('fake-legacy-thumb-bytes');
        const expectedSig = crypto.createHash('sha1').update(pngBytes).digest('hex');
        const dataUrl = `data:image/jpeg;base64,${pngBytes.toString('base64')}`;

        const encDoc = {
            _id: 'doc-enc',
            v: 3,
            serial: '44444444',
            relPath: 'EncDir',
            mode: 'cover',
            count: 1,
            data: [{ dir: 'EncDir', name: 'a', ext: 'mp4', isDirectory: false, type: 'video', size: 100 }],
            create_at: '2026-11-25 10:00:00',
        };
        const deletedDoc = {
            _id: 'doc-del',
            v: 3,
            serial: '44444444',
            relPath: 'DeletedDir',
            mode: 'cover',
            count: 1,
            data: [{ dir: 'DeletedDir', name: 'gone', ext: 'mp4', isDirectory: false, type: 'video', size: 50 }],
            create_at: '2026-11-25 10:00:00',
        };
        const deletedTombstone = { _id: 'doc-del', $$deleted: true };
        const plainDoc = {
            _id: 'doc-plain',
            v: 3,
            serial: '44444444',
            relPath: 'PlainDir',
            mode: 'folder',
            count: 1,
            data: [{ dir: 'PlainDir', name: 'p', ext: 'jpg', isDirectory: false, type: 'image', size: 200 }],
            create_at: '2026-11-25 10:00:00',
        };
        const v2Doc = {
            _id: 'doc-v2',
            v: 2,
            serial: '55555555',
            relPath: 'LegacyV2',
            mode: 'cover',
            count: 1,
            data: [
                {
                    dir: 'LegacyV2',
                    name: 'hero',
                    ext: 'jpg',
                    isDirectory: false,
                    type: 'image',
                    size: 300,
                    thumb: 'legacy',
                    thumbData: dataUrl,
                    avatarThumbData: dataUrl,
                },
            ],
            create_at: '2026-10-01 10:00:00',
        };

        const lines = [
            encryptLine(JSON.stringify(encDoc)),
            encryptLine(JSON.stringify(deletedDoc)),
            encryptLine(JSON.stringify(deletedTombstone)),
            JSON.stringify(plainDoc),
            encryptLine(JSON.stringify(v2Doc)),
            JSON.stringify({ $$indexCreated: { fieldName: 'serial', unique: false, sparse: false } }),
        ].join('\n') + '\n';

        await fs.writeFile(legacyPath, lines, 'utf8');

        const writtenBins: { name: string; bytes: Buffer }[] = [];
        await initCacheDb(dataDir, {
            putBin: async (name, bytes) => {
                writtenBins.push({ name, bytes });
            },
        });

        // Active records migrated (3 total, deletedDoc excluded)
        const meta = await loadMeta({});
        assert.equal(meta.length, 3);
        assert.equal(await findCache('44444444', 'DeletedDir', 'cover'), null);

        const hitEnc = await findCache('44444444', 'EncDir', 'cover');
        assert.ok(hitEnc);
        const hitPlain = await findCache('44444444', 'PlainDir', 'folder');
        assert.ok(hitPlain);

        const hitV2 = await findCache('55555555', 'LegacyV2', 'cover');
        assert.ok(hitV2);
        assert.equal(hitV2.v, CACHE_VERSION);
        assert.equal(hitV2.data[0].sig, expectedSig);
        assert.equal('thumbData' in hitV2.data[0], false);
        assert.equal('thumb' in hitV2.data[0], false);
        assert.equal('avatarThumbData' in hitV2.data[0], false);

        assert.equal(writtenBins.length, 1);
        assert.equal(writtenBins[0].name, `t-${expectedSig}.enc`);
        assert.equal(writtenBins[0].bytes.equals(pngBytes), true);

        // Old file renamed to searchCache.db.migrated.bak
        await assert.rejects(() => fs.stat(legacyPath));
        const bakStat = await fs.stat(path.join(dataDir, 'searchCache.db.migrated.bak'));
        assert.ok(bakStat.isFile());
    } finally {
        await closeCacheDbForTest();
        await fs.rm(dataDir, { recursive: true, force: true });
    }
});

test('6. collectReferencedSigsFromCache returns ok on empty db and ok: false on corrupt db', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-db-sigs-'));
    try {
        await initCacheDb(dataDir);
        const emptyRes = await collectReferencedSigsFromCache();
        assert.equal(emptyRes.ok, true);
        assert.equal(emptyRes.count, 0);
        assert.equal(emptyRes.sigs.size, 0);

        // Corrupt the sqlite file
        await closeCacheDbForTest();
        await fs.writeFile(path.join(dataDir, 'cache.sqlite'), 'not a valid sqlite database');
        await assert.rejects(() => initCacheDb(dataDir));
        const corruptRes = await collectReferencedSigsFromCache();
        assert.equal(corruptRes.ok, false);
    } finally {
        await closeCacheDbForTest();
        await fs.rm(dataDir, { recursive: true, force: true });
    }
});

test('7. reloadFromDisk recovers cleanly after a failed/corrupted initCacheDb once a valid DB is restored', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-db-recover-'));
    try {
        // Create a valid snapshot first
        await initCacheDb(dataDir);
        await insertCache({
            v: CACHE_VERSION,
            serial: '66666666',
            relPath: 'Recovered',
            mode: 'cover',
            count: 1,
            data: [{ dir: 'Recovered', name: 'ok', ext: 'jpg', isDirectory: false, type: 'image', size: 123 }],
            create_at: '2026-11-26 12:00:00',
        });
        const backupFile = path.join(dataDir, 'valid-backup.sqlite');
        await snapshotCacheTo(backupFile);

        // Corrupt active DB and fail initCacheDb
        await closeCacheDbForTest();
        await fs.writeFile(path.join(dataDir, 'cache.sqlite'), 'corrupted-bytes');
        await assert.rejects(() => initCacheDb(dataDir));
        await assert.rejects(() => loadMeta({}));

        // Restore valid DB file and call reloadFromDisk()
        await fs.copyFile(backupFile, path.join(dataDir, 'cache.sqlite'));
        await reloadFromDisk();

        const meta = await loadMeta({});
        assert.equal(meta.length, 1);
        assert.equal(meta[0].relPath, 'Recovered');
    } finally {
        await closeCacheDbForTest();
        await fs.rm(dataDir, { recursive: true, force: true });
    }
});

test('8. restoreCacheFromSnapshot cleanly rolls back an open WAL DB on Windows', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-db-rollback-'));
    try {
        await initCacheDb(dataDir);
        await insertCache({
            v: CACHE_VERSION,
            serial: '77777777',
            relPath: 'Before',
            mode: 'cover',
            count: 1,
            data: [{ dir: 'Before', name: 'old', ext: 'jpg', isDirectory: false, type: 'image', size: 100 }],
            create_at: '2026-11-26 12:00:00',
        });
        const snapPath = path.join(dataDir, 'snap.sqlite');
        await snapshotCacheTo(snapPath);

        // Mutate live DB (still open with WAL)
        await replaceAllCacheDocs([
            {
                v: CACHE_VERSION,
                serial: '88888888',
                relPath: 'After',
                mode: 'cover',
                count: 1,
                data: [{ dir: 'After', name: 'new', ext: 'jpg', isDirectory: false, type: 'image', size: 200 }],
                create_at: '2026-11-26 13:00:00',
            },
        ]);
        assert.equal((await loadMeta({}))[0].relPath, 'After');

        // Roll back while DB handle is still open
        await restoreCacheFromSnapshot(snapPath);
        const meta = await loadMeta({});
        assert.equal(meta.length, 1);
        assert.equal(meta[0].relPath, 'Before');
    } finally {
        await closeCacheDbForTest();
        await fs.rm(dataDir, { recursive: true, force: true });
    }
});
