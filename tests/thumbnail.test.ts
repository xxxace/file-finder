import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { path as ffmpegPath } from '@ffmpeg-installer/ffmpeg';
import { imageRenditions } from '../electron/utils/thumbnail';

process.env.NODE_ENV = 'test';

const execFileAsync = promisify(execFile);

function assertIsWebP(buf: Buffer, label: string): void {
    assert.ok(Buffer.isBuffer(buf), `${label} should be a Buffer`);
    assert.ok(buf.length >= 12, `${label} should be at least 12 bytes`);
    assert.equal(buf.subarray(0, 4).toString('ascii'), 'RIFF', `${label} should start with RIFF`);
    assert.equal(buf.subarray(8, 12).toString('ascii'), 'WEBP', `${label} should have WEBP at offset 8..12`);
}

test('1. thumbnail converts a 2400x1600 PNG to WebP thumb (width 384) and WebP preview (long edge 2048)', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-thumb-large-'));
    try {
        const file = path.join(dir, 'large.png');
        await sharp({
            create: {
                width: 2400,
                height: 1600,
                channels: 3,
                background: { r: 64, g: 128, b: 192 },
            },
        })
            .png()
            .toFile(file);

        const { thumb, preview } = await imageRenditions(file);
        assert.ok(thumb && preview, 'both renditions should be produced');
        assertIsWebP(thumb, 'thumb');
        assertIsWebP(preview, 'preview');

        const thumbMeta = await sharp(thumb).metadata();
        assert.equal(thumbMeta.width, 384);

        const previewMeta = await sharp(preview).metadata();
        assert.equal(Math.max(previewMeta.width ?? 0, previewMeta.height ?? 0), 2048);
    } finally {
        await fs.rm(dir, { recursive: true, force: true });
    }
});

test('2. thumbnail keeps verbatim source JPEG when WebP q86 would be larger (size guard)', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-thumb-verbatim-'));
    try {
        const width = 640;
        const height = 480;
        // High-frequency noise so q10 JPEG is much smaller than q86 WebP
        const pixels = Buffer.alloc(width * height * 3);
        for (let i = 0; i < pixels.length; i++) {
            pixels[i] = (i * 131 + (i >> 5) * 17) & 0xff;
        }
        const sourceJpegBuf = await sharp(pixels, { raw: { width, height, channels: 3 } })
            .jpeg({ quality: 10 })
            .toBuffer();

        const file = path.join(dir, 'tiny-q10.jpg');
        await fs.writeFile(file, sourceJpegBuf);

        const { thumb, preview } = await imageRenditions(file);
        assert.ok(thumb, 'thumb should be produced');
        assert.ok(preview, 'preview should be produced');
        assertIsWebP(thumb, 'thumb');
        assert.equal(preview.equals(sourceJpegBuf), true, 'preview should equal verbatim source JPEG');
    } finally {
        await fs.rm(dir, { recursive: true, force: true });
    }
});

test('3. imageRenditions returns { thumb: null, preview: null } for non-existent file without throwing', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-thumb-missing-'));
    try {
        const missing = path.join(dir, 'does-not-exist-12345.jpg');
        const res = await imageRenditions(missing);
        assert.deepEqual(res, { thumb: null, preview: null });
    } finally {
        await fs.rm(dir, { recursive: true, force: true });
    }
});

test('4. thumbnail falls back to ffmpeg transcode when sharp cannot decode input directly', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-thumb-fallback-'));
    try {
        // Generate a BMP via ffmpeg (sharp does not natively decode BMP) and give it a non-standard extension
        const srcPng = path.join(dir, 'fallback-src.png');
        const bmpFile = path.join(dir, 'fallback-image.weirdext');
        await sharp({
            create: {
                width: 800,
                height: 600,
                channels: 3,
                background: { r: 200, g: 100, b: 50 },
            },
        })
            .png()
            .toFile(srcPng);

        await execFileAsync(ffmpegPath, ['-y', '-i', srcPng, '-f', 'image2', '-vcodec', 'bmp', bmpFile]);

        const { thumb, preview } = await imageRenditions(bmpFile);
        assert.ok(thumb && preview, 'fallback renditions should be produced');
        assertIsWebP(thumb, 'fallback thumb');
        assertIsWebP(preview, 'fallback preview');

        const thumbMeta = await sharp(thumb).metadata();
        assert.equal(thumbMeta.width, 384);
    } finally {
        await fs.rm(dir, { recursive: true, force: true });
    }
});
