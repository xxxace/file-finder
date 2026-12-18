import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
    writeFfbak,
    readFfbakMetaAndVerify,
    streamFfbakImages,
    detectBackupFormat,
    type FfbakMetaBundle,
} from '../electron/utils/ffbak';
import {
    runBackupToFile,
    runRestoreFromFile,
    runMergeCache,
} from '../electron/server/services/backupService';
import {
    initCacheDb,
    replaceAllCacheDocs,
    closeCacheDbForTest,
} from '../electron/server/repos/cacheRepo';
import {
    initBinStore,
    whenBinReady,
    putBin,
    thumbNameOf,
    previewNameOf,
    closeBinStoreForTest,
} from '../electron/utils/binStore';
import { initLibraryDb, closeLibraryDb } from '../electron/server/repos/libraryDb';
import { mergePlaylists, loadPlaylists } from '../electron/server/repos/playlistStore';
import { mergeHits, exportActiveHits } from '../electron/server/assistant/stores/hits';

process.env.NODE_ENV = 'test';

function makeFakeJpeg(seed: number, size = 64): Buffer {
    const header = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]);
    const body = Buffer.alloc(size);
    for (let i = 0; i < size; i++) {
        body[i] = (seed * 31 + i * 17) & 0xff;
    }
    return Buffer.concat([header, body]);
}

function makeFakeWebp(seed: number, size = 64): Buffer {
    const body = Buffer.alloc(size);
    for (let i = 0; i < size; i++) {
        body[i] = (seed * 47 + i * 13) & 0xff;
    }
    const header = Buffer.alloc(12);
    header.write('RIFF', 0, 'ascii');
    header.writeUInt32LE(4 + body.length, 4);
    header.write('WEBP', 8, 'ascii');
    return Buffer.concat([header, body]);
}

function sha1Hex(buf: Buffer): string {
    return crypto.createHash('sha1').update(buf).digest('hex');
}

test('1. .ffbak writeFfbak + readFfbakMetaAndVerify + streamFfbakImages roundtrip with obfuscated meta and exact image bytes', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-ffbak-rt-'));
    try {
        const target = path.join(workDir, 'test.ffbak');
        const jpegBuf = makeFakeJpeg(1, 128);
        const webpBuf = makeFakeWebp(2, 256);
        const sig1 = sha1Hex(jpegBuf);
        const sig2 = sha1Hex(webpBuf);

        const meta: FfbakMetaBundle = {
            manifest: {
                format: 1,
                app: 'file-finder',
                createdAt: '2026-11-26 21:00:00',
                cacheVersion: 3,
                includePreviews: true,
                dbEntries: 1,
                images: 2,
                playlists: 1,
                hits: 1,
            },
            cacheEntries: [
                {
                    v: 3,
                    serial: 'DISK-SECRET-SERIAL',
                    relPath: 'Movies/SecretTitle',
                    mode: 'folder',
                    count: 1,
                    create_at: '2026-11-26 20:00:00',
                    data: [{ dir: 'Movies/SecretTitle', name: 'Sample', isDirectory: false, size: 1024, sig: sig1 }],
                },
            ],
            disks: { 'DISK-SECRET-SERIAL': { label: 'MyDrive', firstSeenAt: 1000, lastSeenAt: 2000 } },
            playlists: [{ id: 'pl_1', name: 'FavoritesSecret', createdAt: 1000, items: [] }],
            hits: [{ id: 'hit_1', coverUrl: 'https://example.com/a.jpg', at: 1000 }],
        };

        const res = await writeFfbak(target, {
            includePreviews: true,
            meta,
            images: [
                { kind: 't', fmt: 1, sigHex: sig1, data: jpegBuf },
                { kind: 'p', fmt: 2, sigHex: sig2, data: webpBuf },
            ],
        });

        assert.equal(res.imageCount, 2);
        assert.ok(res.bytes > 0);
        assert.equal(await detectBackupFormat(target), 'ffbak');

        const rawFile = await fs.readFile(target);
        assert.equal(rawFile.subarray(0, 4).toString('ascii'), 'FFBK');
        assert.equal(rawFile.subarray(rawFile.length - 4).toString('ascii'), 'FEND');
        // JSON plaintext must not be readable in raw file
        assert.equal(rawFile.includes(Buffer.from('DISK-SECRET-SERIAL', 'utf8')), false);
        assert.equal(rawFile.includes(Buffer.from('FavoritesSecret', 'utf8')), false);

        const verified = await readFfbakMetaAndVerify(target);
        assert.equal(verified.version, 1);
        assert.equal(verified.includePreviews, true);
        assert.equal(verified.binCount, 2);
        assert.deepEqual(verified.meta, meta);

        const extracted: { kind: string; fmt: number; sigHex: string; data: Buffer }[] = [];
        await streamFfbakImages(target, verified.imagesOffset, verified.binCount, (entry) => {
            extracted.push(entry);
        });

        assert.equal(extracted.length, 2);
        assert.equal(extracted[0].kind, 't');
        assert.equal(extracted[0].fmt, 1);
        assert.equal(extracted[0].sigHex, sig1);
        assert.equal(extracted[0].data.equals(jpegBuf), true);

        assert.equal(extracted[1].kind, 'p');
        assert.equal(extracted[1].fmt, 2);
        assert.equal(extracted[1].sigHex, sig2);
        assert.equal(extracted[1].data.equals(webpBuf), true);
    } finally {
        await fs.rm(workDir, { recursive: true, force: true });
    }
});

test('2. readFfbakMetaAndVerify rejects truncated files, corrupted MetaChunk, corrupted image DataCRC32, and corrupted FEND', async () => {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-ffbak-corrupt-'));
    try {
        const validPath = path.join(workDir, 'valid.ffbak');
        const img = makeFakeJpeg(9, 100);
        const sig = sha1Hex(img);
        await writeFfbak(validPath, {
            includePreviews: false,
            meta: {
                manifest: {
                    format: 1,
                    app: 'file-finder',
                    createdAt: '2026-11-26',
                    cacheVersion: 3,
                    includePreviews: false,
                    dbEntries: 0,
                    images: 1,
                    playlists: 0,
                    hits: 0,
                },
                cacheEntries: [],
                disks: {},
                playlists: [],
                hits: [],
            },
            images: [{ kind: 't', fmt: 1, sigHex: sig, data: img }],
        });
        const orig = await fs.readFile(validPath);

        // 2a. Truncated tail
        const truncPath = path.join(workDir, 'trunc.ffbak');
        await fs.writeFile(truncPath, orig.subarray(0, orig.length - 2));
        await assert.rejects(() => readFfbakMetaAndVerify(truncPath));

        // 2b. Corrupted MetaChunk byte (offset 20 is start of MetaChunk)
        const badMetaPath = path.join(workDir, 'bad-meta.ffbak');
        const badMeta = Buffer.from(orig);
        badMeta[21] ^= 0xff;
        await fs.writeFile(badMetaPath, badMeta);
        await assert.rejects(() => readFfbakMetaAndVerify(badMetaPath), /CRC|校验|Meta/i);

        // 2c. Corrupted image DataCRC32 or Data byte
        const badImgPath = path.join(workDir, 'bad-img.ffbak');
        const badImg = Buffer.from(orig);
        badImg[badImg.length - 10] ^= 0xff;
        await fs.writeFile(badImgPath, badImg);
        await assert.rejects(() => readFfbakMetaAndVerify(badImgPath), /CRC|校验|图片|data/i);

        // 2d. Corrupted FEND footer
        const badFooterPath = path.join(workDir, 'bad-footer.ffbak');
        const badFooter = Buffer.from(orig);
        badFooter[badFooter.length - 1] = 0x00;
        await fs.writeFile(badFooterPath, badFooter);
        await assert.rejects(() => readFfbakMetaAndVerify(badFooterPath), /FEND|结尾|footer|尾/i);
    } finally {
        await fs.rm(workDir, { recursive: true, force: true });
    }
});

test('3. lightweight backup mode (includePreviews: false) excludes p- previews and is significantly smaller', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-ffbak-lite-data-'));
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-ffbak-lite-'));
    try {
        await initCacheDb(dataDir);
        await initBinStore(dataDir);
        await initLibraryDb(dataDir);
        await whenBinReady();

        // Seed DB + binStore with 1 thumb and 1 large preview
        const thumbBuf = makeFakeWebp(10, 128);
        const prevBuf = makeFakeJpeg(11, 64 * 1024);
        const sig = sha1Hex(thumbBuf);

        await putBin(thumbNameOf(sig)!, thumbBuf);
        await putBin(previewNameOf(sig)!, prevBuf);
        await new Promise((r) => setImmediate(r));

        await replaceAllCacheDocs([
            {
                v: 3,
                serial: 'DISK-LITE',
                relPath: 'Lite',
                mode: 'folder',
                count: 1,
                create_at: '2026-11-26 10:00:00',
                data: [{ dir: 'Lite', name: 'Item1', isDirectory: false, type: 'image', size: 500, sig }],
            },
        ]);

        const fullPath = path.join(workDir, 'full.ffbak');
        const litePath = path.join(workDir, 'lite.ffbak');

        const fullRes = await runBackupToFile(dataDir, fullPath, true);
        const liteRes = await runBackupToFile(dataDir, litePath, false);

        assert.equal(fullRes.manifest.images, 2);
        assert.equal(liteRes.manifest.images, 1);
        assert.ok(liteRes.bytes < fullRes.bytes / 2);

        const liteVerified = await readFfbakMetaAndVerify(litePath);
        assert.equal(liteVerified.includePreviews, false);
        assert.equal(liteVerified.binCount, 1);
        const imgs: { kind: string }[] = [];
        await streamFfbakImages(litePath, liteVerified.imagesOffset, liteVerified.binCount, (e) => { imgs.push(e); });
        assert.equal(imgs.length, 1);
        assert.equal(imgs[0].kind, 't');
    } finally {
        await closeLibraryDb();
        await closeBinStoreForTest();
        await closeCacheDbForTest();
        await fs.rm(workDir, { recursive: true, force: true });
        await fs.rm(dataDir, { recursive: true, force: true });
    }
});

test('4. backup skips orphan images, restore add-merges playlists & hits, and rejects legacy .zip restore/merge', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-ffbak-int-data-'));
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-ffbak-int-'));
    try {
        await initCacheDb(dataDir);
        await initBinStore(dataDir);
        await initLibraryDb(dataDir);
        await whenBinReady();

        // Seed active image + orphan image
        const activeThumb = makeFakeWebp(21, 100);
        const activeSig = sha1Hex(activeThumb);
        const orphanThumb = makeFakeWebp(22, 100);
        const orphanSig = sha1Hex(orphanThumb);

        await putBin(thumbNameOf(activeSig)!, activeThumb);
        await putBin(thumbNameOf(orphanSig)!, orphanThumb);
        await new Promise((r) => setImmediate(r));

        await replaceAllCacheDocs([
            {
                v: 3,
                serial: 'DISK-1',
                relPath: 'A',
                mode: 'folder',
                count: 1,
                create_at: '2026-11-26 12:00:00',
                data: [{ dir: 'A', name: 'Active', isDirectory: false, type: 'image', size: 100, sig: activeSig }],
            },
        ]);
        await mergePlaylists(dataDir, [
            {
                id: 'pl_local',
                name: 'LocalList',
                createdAt: 1000,
                items: [{
                    id: 'it_1',
                    serial: 'DISK-1',
                    relPath: 'A',
                    name: 'Active',
                    type: 'image',
                    size: 100,
                    sig: activeSig,
                    addedAt: 1000,
                }],
            },
        ]);
        await mergeHits(dataDir, [
            {
                id: 'hit_local',
                hitSite: 'javbus',
                coverUrl: 'https://example.com/local.jpg',
                title: 'Local Hit',
                actresses: [],
                at: '2026-01-01T00:00:00.000Z',
            },
        ]);

        const bak1 = path.join(workDir, 'bak1.ffbak');
        const bak1Res = await runBackupToFile(dataDir, bak1, true);
        // Orphan image must be skipped
        assert.equal(bak1Res.manifest.images, 1);

        const bak1Meta = await readFfbakMetaAndVerify(bak1);
        assert.equal(bak1Meta.meta.hits.length, 1);
        assert.equal(bak1Meta.meta.playlists.length >= 1, true);

        // Mutate local state (new playlist + new hit) then restore bak1 -> playlists & hits must be add-merged (not wiped)
        await mergePlaylists(dataDir, [
            {
                id: 'pl_extra',
                name: 'ExtraList',
                createdAt: 2000,
                items: [],
            },
        ]);
        await mergeHits(dataDir, [
            {
                id: 'hit_extra',
                hitSite: 'javbus',
                coverUrl: 'https://example.com/extra.jpg',
                title: 'Extra Hit',
                actresses: [],
                at: '2026-02-01T00:00:00.000Z',
            },
        ]);

        await runRestoreFromFile(dataDir, bak1);
        const plsAfterRestore = await loadPlaylists(dataDir);
        assert.ok(plsAfterRestore.some((p) => p.id === 'pl_local'));
        assert.ok(plsAfterRestore.some((p) => p.id === 'pl_extra'));
        const hitsAfterRestore = await exportActiveHits(dataDir);
        assert.ok(hitsAfterRestore.some((h) => h.id === 'hit_local'));
        assert.ok(hitsAfterRestore.some((h) => h.id === 'hit_extra'));

        // Non-.ffbak (e.g. .zip) is cleanly rejected
        const zipPath = path.join(workDir, 'legacy.zip');
        await fs.writeFile(zipPath, Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00]));
        assert.equal(await detectBackupFormat(zipPath), 'zip');
        await assert.rejects(() => runRestoreFromFile(dataDir, zipPath), /仅支持 \.ffbak/);
        await assert.rejects(() => runMergeCache(dataDir, zipPath), /仅支持 \.ffbak/);
    } finally {
        await closeLibraryDb();
        await closeBinStoreForTest();
        await closeCacheDbForTest();
        await fs.rm(workDir, { recursive: true, force: true });
        await fs.rm(dataDir, { recursive: true, force: true });
    }
});
