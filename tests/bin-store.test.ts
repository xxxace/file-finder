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
    hasBin,
    getBin,
    thumbNameOf,
    previewNameOf,
    readBinEntryForBackup,
    getLegacyBinPendingCount,
    waitForLegacyMigration,
    deleteBinsBatch,
    getBinDbBytes,
    binStats,
    listBinEntries,
    type BinKey,
} from '../electron/utils/binStore';
import { encryptBlob } from '../electron/utils/cacheCrypto';

process.env.NODE_ENV = 'test';

function makeFakeJpeg(seed: string): Buffer {
    // JPEG SOI + APP0 marker + deterministic payload
    const header = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]);
    const body = crypto.createHash('sha256').update(`jpeg-${seed}`).digest();
    return Buffer.concat([header, body]);
}

function makeFakeWebp(seed: string): Buffer {
    // RIFF....WEBP header + deterministic payload
    const payload = crypto.createHash('sha256').update(`webp-${seed}`).digest();
    const header = Buffer.alloc(12);
    header.write('RIFF', 0, 'ascii');
    header.writeUInt32LE(4 + payload.length, 4);
    header.write('WEBP', 8, 'ascii');
    return Buffer.concat([header, payload]);
}

function sha1Hex(buf: Buffer): string {
    return crypto.createHash('sha1').update(buf).digest('hex');
}

test('1. binStore stores WebP and JPEG buffers via putBin / putBinsBatch with accurate fmt & contentType', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-bin-fmt-'));
    try {
        await initBinStore(dataDir);
        await whenBinReady();

        const jpegBuf = makeFakeJpeg('1');
        const webpBuf = makeFakeWebp('2');
        const jpegSig = sha1Hex(jpegBuf);
        const webpSig = sha1Hex(webpBuf);

        const tJpeg = thumbNameOf(jpegSig);
        const pWebp = previewNameOf(webpSig);
        assert.ok(tJpeg && pWebp);

        // Concurrent putBin calls should coalesce cleanly
        await Promise.all([
            putBin(tJpeg, jpegBuf),
            putBin(pWebp, webpBuf),
        ]);

        assert.equal(hasBin(tJpeg), true);
        assert.equal(hasBin(pWebp), true);

        const gotJpeg = getBin(tJpeg);
        assert.ok(gotJpeg);
        assert.equal(gotJpeg.contentType, 'image/jpeg');
        assert.equal(gotJpeg.buf.equals(jpegBuf), true);

        const gotWebp = getBin(pWebp);
        assert.ok(gotWebp);
        assert.equal(gotWebp.contentType, 'image/webp');
        assert.equal(gotWebp.buf.equals(webpBuf), true);

        const backupJpeg = readBinEntryForBackup('t', jpegSig);
        assert.ok(backupJpeg);
        assert.equal(backupJpeg.fmt, 1);
        assert.equal(backupJpeg.data.equals(jpegBuf), true);

        const backupWebp = readBinEntryForBackup('p', webpSig);
        assert.ok(backupWebp);
        assert.equal(backupWebp.fmt, 2);
        assert.equal(backupWebp.data.equals(webpBuf), true);

        // putBinsBatch also works
        const jpegBuf2 = makeFakeJpeg('3');
        const sig2 = sha1Hex(jpegBuf2);
        const tJpeg2 = thumbNameOf(sig2);
        assert.ok(tJpeg2);
        await putBinsBatch([{ name: tJpeg2, buf: jpegBuf2 }]);

        assert.equal(hasBin(tJpeg2), true);
        const stats = await binStats();
        assert.equal(stats.count, 3);
        assert.equal(stats.bytes, jpegBuf.length + webpBuf.length + jpegBuf2.length);
        assert.equal(listBinEntries().length, 3);
    } finally {
        await closeBinStoreForTest();
        await fs.rm(dataDir, { recursive: true, force: true });
    }
});

test('2. non-blocking whenBinReady + dual-read fallback + progressive 80-item batch migration of 120 .enc files', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-bin-migrate-'));
    try {
        const legacyDir = path.join(dataDir, 'bin');
        await fs.mkdir(legacyDir, { recursive: true });

        const items: { name: string; plain: Buffer; kind: 't' | 'p'; sig: string }[] = [];
        for (let i = 0; i < 120; i++) {
            const plain = makeFakeJpeg(`legacy-${i}`);
            const sig = sha1Hex(plain);
            const kind = i % 2 === 0 ? 't' : 'p';
            const name = `${kind}-${sig}.enc`;
            const enc = encryptBlob(plain);
            await fs.writeFile(path.join(legacyDir, name), enc);
            items.push({ name, plain, kind, sig });
        }

        await initBinStore(dataDir);
        await whenBinReady();

        // whenBinReady() must resolve before background migration finishes
        assert.ok(
            getLegacyBinPendingCount() > 0,
            'expected pending legacy .enc files immediately after whenBinReady()',
        );

        // During migration, all 120 items must be readable via dual-source fallback
        for (const item of items) {
            assert.equal(hasBin(item.name), true, `hasBin failed during migration for ${item.name}`);
        }
        const sampleMid = getBin(items[119].name);
        assert.ok(sampleMid);
        assert.equal(sampleMid.contentType, 'image/jpeg');
        assert.equal(sampleMid.buf.equals(items[119].plain), true);

        // Wait for background migration to complete
        await waitForLegacyMigration();

        assert.equal(getLegacyBinPendingCount(), 0);
        const stats = await binStats();
        assert.equal(stats.count, 120);

        // Legacy bin/ directory should have no .enc files left (and be removed if empty)
        let remainingEnc: string[] = [];
        try {
            remainingEnc = (await fs.readdir(legacyDir)).filter((f) => f.endsWith('.enc'));
        } catch {
            remainingEnc = [];
        }
        assert.equal(remainingEnc.length, 0);

        // All 120 entries remain readable from bin.sqlite with exact bytes
        for (const item of items) {
            assert.equal(hasBin(item.name), true);
            const got = getBin(item.name);
            assert.ok(got);
            assert.equal(got.contentType, 'image/jpeg');
            assert.equal(got.buf.equals(item.plain), true);
        }
    } finally {
        await closeBinStoreForTest();
        await fs.rm(dataDir, { recursive: true, force: true });
    }
});

test('3. deleteBinsBatch removes rows and reclaims disk space via incremental_vacuum', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-bin-vacuum-'));
    try {
        await initBinStore(dataDir);
        await whenBinReady();

        const batch: { name: string; buf: Buffer }[] = [];
        const keys: BinKey[] = [];
        for (let i = 0; i < 20; i++) {
            const payload = crypto.randomBytes(64 * 1024); // 64 KB incompressible random data
            const sig = sha1Hex(payload);
            batch.push({ name: `p-${sig}.enc`, buf: payload });
            keys.push({ kind: 'p', sig });
        }
        await putBinsBatch(batch);

        const beforeBytes = await getBinDbBytes();
        assert.ok(beforeBytes && beforeBytes > 1024 * 1024, `expected >1MB before delete, got ${beforeBytes}`);

        // Delete 18 out of 20 entries
        const toDelete = keys.slice(0, 18);
        const res = await deleteBinsBatch(toDelete);
        assert.equal(res.removed, 18);
        assert.equal(res.freed, 18 * 64 * 1024);

        for (let i = 0; i < 18; i++) {
            assert.equal(hasBin(`p-${keys[i].sig}.enc`), false);
        }
        for (let i = 18; i < 20; i++) {
            assert.equal(hasBin(`p-${keys[i].sig}.enc`), true);
        }

        const afterBytes = await getBinDbBytes();
        assert.ok(
            afterBytes !== undefined && afterBytes < beforeBytes * 0.35,
            `expected bin.sqlite (${afterBytes}) to shrink significantly from ${beforeBytes}`,
        );
    } finally {
        await closeBinStoreForTest();
        await fs.rm(dataDir, { recursive: true, force: true });
    }
});
