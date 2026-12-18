import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { mergeAuxiliaryBackupData } from '../electron/server/services/backupService';

process.env.NODE_ENV = 'test';

const PLAYER = 'TESTSERIAL';

test('mergeAuxiliaryBackupData：成功时各附属块照常合并，不带 auxiliaryErrors', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-aux-ok-'));
    try {
        const res = await mergeAuxiliaryBackupData(dir, {
            disks: null,
            playlists: [{
                id: 'pl-backup',
                name: '备份收藏夹',
                items: [{ serial: PLAYER, relPath: 'movies/a.mp4', name: 'a.mp4' }],
            }],
            hits: [{ id: 'hit-1', coverUrl: 'https://example.com/cover.jpg', at: '2026-12-18T00:00:00.000Z' }],
            siteRules: [{ id: 'rule-1', name: 'Rule 1', detailUrl: 'https://example.com/', fields: {} }],
        });
        assert.equal(res.playlists, 1);
        assert.equal(res.playlistItems, 1);
        assert.equal(res.hitsAdded, 1);
        assert.equal(res.siteRules, 1);
        assert.equal(res.auxiliaryErrors, undefined);
    } finally {
        await fs.rm(dir, { recursive: true, force: true });
    }
});

test('mergeAuxiliaryBackupData：某块附属合并失败时记入 auxiliaryErrors，不静默变成 0 计数', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-aux-fail-'));
    // 用一个普通文件冒充数据目录：各附属块写入必然失败，但函数本身不得抛、不得静默
    const notDir = path.join(root, 'not-a-dir');
    await fs.writeFile(notDir, 'x');
    try {
        const res = await mergeAuxiliaryBackupData(notDir, {
            disks: null,
            playlists: [{
                id: 'pl-fail',
                name: '备份收藏夹',
                items: [{ serial: PLAYER, relPath: 'movies/a.mp4', name: 'a.mp4' }],
            }],
            hits: [{ id: 'hit-fail', coverUrl: 'https://example.com/cover.jpg', at: '2026-12-18T00:00:00.000Z' }],
            siteRules: [{ id: 'rule-fail', name: 'Rule', detailUrl: 'https://example.com/', fields: {} }],
        });
        assert.equal(res.playlists, 0);
        assert.equal(res.hitsAdded, 0);
        assert.equal(res.siteRules, 0);
        const errors = res.auxiliaryErrors ?? [];
        const parts = errors.map(e => e.part).sort();
        assert.deepEqual(parts, ['hits', 'playlists', 'siteRules']);
        for (const e of errors) {
            assert.ok(e.message.length > 0, `${e.part} 失败必须有真实原因`);
        }
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});
