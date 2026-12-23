import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { isWorkEntry } from '../electron/server/services/folderClassify';
import {
    collectTunnelCovers,
    workKeyOf,
    initCacheDb,
    insertCache,
    closeCacheDb,
    CACHE_VERSION,
    type SearchCache,
} from '../electron/server/repos/cacheRepo';
import { GENERIC_COVER_NAMES } from '../electron/server/services/dirCover';
import {
    cacheRelOfItem,
    reconcileItemWithCache,
    wireItem,
} from '../electron/server/routes/playlist';
import type { PlaylistItem } from '../electron/server/repos/playlistStore';
import { loadPlaylists, persistPlaylists } from '../electron/server/repos/playlistStore';
import {
    evaluateDocs,
    collectFaces,
    liveHandleCover,
} from '../electron/server/assistant/pipelines/scan';
import { syncPlaylistsAfterApply } from '../electron/server/assistant/pipelines/apply';
import type { FileInfo } from '../shared/contracts';

test('isWorkEntry matches work and legacy image+files, rejects folder and plain image', () => {
    assert.equal(isWorkEntry({ type: 'work' }), true);
    assert.equal(isWorkEntry({ type: 'work', files: [] }), true);
    assert.equal(isWorkEntry({ type: 'image', files: [{ name: 'a.mp4', size: 10 }] }), true);
    assert.equal(isWorkEntry({ type: 'image', files: [] }), false);
    assert.equal(isWorkEntry({ type: 'image' }), false);
    assert.equal(isWorkEntry({ type: 'folder', files: [{ name: 'a.mp4', size: 10 }] }), false);
    assert.equal(isWorkEntry({ type: 'video' }), false);
});

test('collectTunnelCovers collects work and legacy image, excludes folder/video, deduplicates GENERIC_COVER_NAMES', () => {
    const rows: SearchCache[] = [
        {
            serial: 'S1',
            relPath: 'root',
            mode: 'cover',
            v: 4,
            count: 5,
            createAt: 1,
            data: [
                {
                    dir: 'root/TST-201',
                    name: 'cover',
                    isDirectory: false,
                    ext: 'jpg',
                    type: 'work',
                    size: 100,
                    sig: 'sig_work_1',
                    files: [{ name: 'TST-201.mp4', size: 90 }],
                },
                {
                    // Same generic cover name in same leaf dir -> deduplicated by workKeyOf
                    dir: 'root/TST-201',
                    name: 'poster',
                    isDirectory: false,
                    ext: 'jpg',
                    type: 'image',
                    size: 100,
                    sig: 'sig_dup_workkey',
                    files: [{ name: 'TST-201.mp4', size: 90 }],
                },
                {
                    dir: 'root/TST-202',
                    name: 'TST-202',
                    isDirectory: false,
                    ext: 'jpg',
                    type: 'image',
                    size: 200,
                    sig: 'sig_legacy_img',
                },
                {
                    dir: 'root',
                    name: 'ActorA',
                    isDirectory: false, // even if isDirectory is false, type === 'folder' must be excluded
                    ext: '',
                    type: 'folder',
                    size: 0,
                    sig: 'sig_folder',
                },
                {
                    dir: 'root',
                    name: 'bare',
                    isDirectory: false,
                    ext: 'mp4',
                    type: 'video',
                    size: 500,
                    sig: 'sig_video',
                },
            ],
        },
    ];

    const items = collectTunnelCovers(rows, () => true);
    assert.equal(items.length, 2);
    assert.equal(items[0].type, 'work');
    assert.equal(items[0].sig, 'sig_work_1');
    assert.equal(items[1].type, 'image');
    assert.equal(items[1].sig, 'sig_legacy_img');

    for (const g of GENERIC_COVER_NAMES) {
        assert.equal(workKeyOf({ name: `${g}.jpg`, dir: 'actors/TST-203' }), 'tst-203');
    }
});

test('playlist cacheRelOfItem, reconcileItemWithCache, and wireItem handle work, legacy image+files, and folderRole', () => {
    const workItem: PlaylistItem = {
        id: 'it_1',
        serial: 'S1',
        relPath: 'Actors/TST-201',
        name: 'TST-201',
        ext: 'jpg',
        type: 'work',
        size: 100,
        sig: 'old_sig',
        files: [{ name: 'TST-201.mp4', size: 90 }],
        addedAt: 1,
    };
    const legacyItem: PlaylistItem = {
        ...workItem,
        id: 'it_2',
        type: 'image',
    };
    const plainImgItem: PlaylistItem = {
        id: 'it_3',
        serial: 'S1',
        relPath: 'Photos',
        name: '001',
        ext: 'jpg',
        type: 'image',
        size: 50,
        addedAt: 1,
    };

    assert.equal(cacheRelOfItem(workItem), 'Actors');
    assert.equal(cacheRelOfItem(legacyItem), 'Actors');
    assert.equal(cacheRelOfItem(plainImgItem), 'Photos');

    const cache = {
        data: [
            {
                dir: 'Actors/TST-201',
                name: 'TST-201',
                type: 'work',
                sig: 'new_sig',
                size: 120,
                files: [{ name: 'TST-201.mp4', size: 110 }],
            },
        ],
    };

    const recWork = reconcileItemWithCache(workItem, cache, 'D');
    assert.equal(recWork.changed, true);
    assert.equal(recWork.item.type, 'work');
    assert.equal(recWork.item.sig, 'new_sig');

    const recLegacy = reconcileItemWithCache(legacyItem, cache, 'D');
    assert.equal(recLegacy.changed, true);
    assert.equal(recLegacy.item.type, 'work');
    assert.equal(recLegacy.item.sig, 'new_sig');

    // Bare video upgraded to work when cache shows type: 'work'
    const bareVideo: PlaylistItem = {
        id: 'it_4',
        serial: 'S1',
        relPath: 'Actors',
        name: 'TST-201',
        ext: 'mp4',
        type: 'video',
        size: 90,
        addedAt: 1,
    };
    const recBare = reconcileItemWithCache(bareVideo, cache, 'D');
    assert.equal(recBare.changed, true);
    assert.equal(recBare.item.type, 'work');
    assert.equal(recBare.item.relPath, 'Actors/TST-201');

    // Wired output emits thumb (never avatar) and folderRole
    const folderItem: PlaylistItem = {
        id: 'it_5',
        serial: 'S1',
        relPath: '',
        name: 'ActorA',
        type: 'folder',
        folderRole: 'person',
        size: 0,
        addedAt: 1,
    };
    const wiredWork = wireItem(workItem, 'D');
    assert.equal('avatar' in wiredWork, false);
    assert.equal(wiredWork.type, 'work');
    assert.equal(wiredWork.preview, 'p-old_sig.enc');

    const wiredFolder = wireItem(folderItem, 'D');
    assert.equal(wiredFolder.folderRole, 'person');
    assert.equal('avatar' in wiredFolder, false);
});

test('scan evaluateDocs, collectFaces, and liveHandleCover handle work and legacy image+files', async () => {
    // 1. evaluateDocs: already-covered work (type: 'work') and legacy (type: 'image') suppress missing-cover report
    const docs = new Map<string, FileInfo[]>([
        ['Actors', [
            { dir: 'Actors', name: 'TST-201', isDirectory: false, ext: 'jpg', type: 'work', size: 100, files: [{ name: 'TST-201.mp4', size: 90 }] },
            { dir: 'Actors', name: 'TST-201', isDirectory: false, ext: 'mp4', type: 'video', size: 90 },
            { dir: 'Actors', name: 'TST-202', isDirectory: false, ext: 'jpg', type: 'image', size: 100, files: [{ name: 'TST-202.mp4', size: 90 }] },
            { dir: 'Actors', name: 'TST-202', isDirectory: false, ext: 'mp4', type: 'video', size: 90 },
        ]],
        ['Actors/ABC-123', [
            { dir: 'Actors/ABC-123', name: 'cover', isDirectory: false, ext: 'jpg', type: 'work', size: 100, files: [{ name: 'ABC-123.mp4', size: 90 }] },
            { dir: 'Actors/ABC-123', name: 'ABC-123', isDirectory: false, ext: 'mp4', type: 'video', size: 90 },
        ]],
    ]);
    const evalRes = evaluateDocs('', docs);
    assert.equal(evalRes.targets.length, 0);

    // 2. liveHandleCover via temp dir: photo-only folder stays null, work folder returns type: 'work'
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-scan-live-'));
    try {
        const photoDir = path.join(tmpRoot, 'PhotoSet');
        await fs.mkdir(photoDir);
        await fs.writeFile(path.join(photoDir, '001.jpg'), 'img');
        await fs.writeFile(path.join(photoDir, '002.jpg'), 'img');
        assert.equal(await liveHandleCover(photoDir, 'PhotoSet'), null);

        const workDir = path.join(tmpRoot, 'TST-201');
        await fs.mkdir(workDir);
        await fs.writeFile(path.join(workDir, 'cover.jpg'), 'img');
        await fs.writeFile(path.join(workDir, 'TST-201.mp4'), 'vid');
        const converged = await liveHandleCover(workDir, 'TST-201');
        assert.ok(converged && converged.length === 1);
        assert.equal(converged[0].type, 'work');
        assert.equal(converged[0].name, 'cover');
    } finally {
        await fs.rm(tmpRoot, { recursive: true, force: true });
    }

    // 3. collectFaces recognizes type: 'work' and legacy type: 'image'
    const dbDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-scan-db-'));
    try {
        await initCacheDb(dbDir);
        await insertCache({
            serial: 'S_SCAN',
            relPath: 'Actors',
            mode: 'cover',
            v: CACHE_VERSION,
            count: 2,
            createAt: Date.now(),
            data: [
                {
                    dir: 'Actors/TST-201',
                    name: 'TST-201',
                    isDirectory: false,
                    ext: 'jpg',
                    type: 'work',
                    size: 100,
                    sig: 'sig1',
                    files: [{ name: 'TST-201.mp4', size: 90 }],
                },
                {
                    dir: 'Actors/TST-202',
                    name: 'TST-202',
                    isDirectory: false,
                    ext: 'jpg',
                    type: 'image',
                    size: 100,
                    sig: 'sig2',
                    files: [{ name: 'TST-202.mp4', size: 90 }],
                },
            ],
        });

        const faces = await collectFaces('S_SCAN', [
            { kind: 'dir', dir: 'D:/Actors', name: 'TST-201', ext: '' },
            { kind: 'dir', dir: 'D:/Actors', name: 'TST-202', ext: '' },
        ]);
        assert.equal(faces.length, 2);
        assert.equal(faces[0].kind, 'cover');
        assert.equal(faces[1].kind, 'cover');
    } finally {
        await closeCacheDb();
        await fs.rm(dbDir, { recursive: true, force: true });
    }
});

test('scan evaluateDocs: stale child doc under converged work card must not be reported', () => {
    const docs = new Map<string, FileInfo[]>([
        ['actor', [
            {
                dir: 'actor/TST-204', name: 'TST-204', isDirectory: false, ext: 'jpg',
                type: 'work', size: 100, sig: 'sig-work', files: [{ name: 'part1.wmv', size: 90 }, { name: 'part2.wmv', size: 80 }],
            },
            { dir: 'actor', name: 'TST-205', isDirectory: true, ext: '', type: 'folder', size: 0, sig: 'sig-face' },
            { dir: 'actor', name: 'TST-900', isDirectory: true, ext: '', type: 'folder', size: 0 },
        ]],
        // 过期子文档：盘上已有封面，但这份快照还只有两个视频
        ['actor/TST-204', [
            { dir: 'actor/TST-204', name: '[TST-204] Part 1', isDirectory: false, ext: 'wmv', type: 'video', size: 90 },
            { dir: 'actor/TST-204', name: '[TST-204] Part 2', isDirectory: false, ext: 'wmv', type: 'video', size: 80 },
        ]],
        // folder 条目已有 sig：自身旧文档里的裸视频也不该再被折成封面目标
        ['actor/TST-205', [
            { dir: 'actor/TST-205', name: 'TST-205A', isDirectory: false, ext: 'mp4', type: 'video', size: 50 },
        ]],
        ['actor/TST-900', [
            { dir: 'actor/TST-900', name: 'TST-900', isDirectory: false, ext: 'mp4', type: 'video', size: 50 },
        ]],
    ]);
    const res = evaluateDocs('', docs);
    const writeRels = res.targets.map(t => t.writeRel).sort();
    // 只有真正没脸的 TST-900 被报；已有父层作品卡/folder sig 的不报
    assert.deepEqual(writeRels, ['actor/TST-900/TST-900.jpg']);
    assert.equal(res.unmatched.length, 0);
});

test('scan evaluateDocs: faced folder still lets uncovered subfolders through', () => {
    const docs = new Map<string, FileInfo[]>([
        ['actor', [
            { dir: 'actor', name: 'ActorA', isDirectory: true, ext: '', type: 'folder', size: 0, sig: 'sig-actor' },
        ]],
        ['actor/ActorA', [
            { dir: 'actor/ActorA', name: 'TST-901', isDirectory: true, ext: '', type: 'folder', size: 0 },
        ]],
        ['actor/ActorA/TST-901', [
            { dir: 'actor/ActorA/TST-901', name: 'TST-901', isDirectory: false, ext: 'mp4', type: 'video', size: 50 },
        ]],
    ]);
    const res = evaluateDocs('', docs);
    assert.deepEqual(res.targets.map(t => t.writeRel), ['actor/ActorA/TST-901/TST-901.jpg']);
});

test('scan evaluateDocs: odd work entry pointing at doc itself must not swallow the layer', () => {
    const docs = new Map<string, FileInfo[]>([
        ['Actors', [
            {
                dir: 'Actors', name: 'TST-201', isDirectory: false, ext: 'jpg',
                type: 'work', size: 100, files: [{ name: 'TST-201.mp4', size: 90 }],
            },
            { dir: 'Actors', name: 'TST-902', isDirectory: true, ext: '', type: 'folder', size: 0 },
        ]],
        ['Actors/TST-902', [
            { dir: 'Actors/TST-902', name: 'TST-902', isDirectory: false, ext: 'mp4', type: 'video', size: 50 },
        ]],
    ]);
    const res = evaluateDocs('', docs);
    assert.deepEqual(res.targets.map(t => t.writeRel), ['Actors/TST-902/TST-902.jpg']);
});

test('syncPlaylistsAfterApply matches hit.type work or image and preserves type', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-apply-pl-'));
    try {
        await persistPlaylists(dataDir, [
            {
                id: 'pl_1',
                name: '收藏',
                system: true,
                createdAt: 1,
                items: [
                    {
                        id: 'it_w',
                        serial: 'S1',
                        relPath: 'Root',
                        name: 'TST-201',
                        ext: 'mp4',
                        type: 'video',
                        size: 100,
                        addedAt: 1,
                    },
                    {
                        id: 'it_i',
                        serial: 'S1',
                        relPath: 'Root',
                        name: 'TST-202',
                        ext: 'mp4',
                        type: 'video',
                        size: 100,
                        addedAt: 1,
                    },
                ],
            },
        ]);

        const fakeFindCache = async () => ({
            data: [
                {
                    name: 'TST-201',
                    dir: 'Root/TST-201',
                    type: 'work',
                    sig: 'sig_w',
                    size: 120,
                    files: [{ name: 'TST-201.mp4', size: 100 }],
                },
                {
                    name: 'TST-202',
                    dir: 'Root/TST-202',
                    type: 'image',
                    sig: 'sig_i',
                    size: 120,
                    files: [{ name: 'TST-202.mp4', size: 100 }],
                },
            ],
        });

        await syncPlaylistsAfterApply(
            dataDir,
            'S1',
            [
                { kind: 'file', query: 'TST-201', layerDir: 'Root', folderRel: 'Root/TST-201' },
                { kind: 'file', query: 'TST-202', layerDir: 'Root', folderRel: 'Root/TST-202' },
            ],
            fakeFindCache,
        );

        const pls = await loadPlaylists(dataDir);
        const items = pls[0].items;
        assert.equal(items[0].type, 'work');
        assert.equal(items[0].relPath, 'Root/TST-201');
        assert.equal(items[1].type, 'image');
        assert.equal(items[1].relPath, 'Root/TST-202');
    } finally {
        await fs.rm(dataDir, { recursive: true, force: true });
    }
});
