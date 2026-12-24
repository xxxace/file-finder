import test from 'node:test';
import assert from 'node:assert/strict';
import * as fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { FileInfo, MetadataHttpRow, MetadataHttpTarget } from '../shared/contracts';
import { closeLibraryDb, initLibraryDb } from '../electron/server/repos/libraryDb';
import { getCoverProvenance, saveCoverProvenance } from '../electron/server/repos/libraryRepo';
import { applyVerifiedCoverRows } from '../electron/server/assistant/pipelines/apply';
import type { GrabRow } from '../electron/server/assistant/pipelines/grab';
import { createWorkCoverSync, isFrameCoverMatch } from '../electron/server/assistant/scrape/coverSync';
import { DEFAULT_JAVDB_RATE_POLICY } from '../electron/server/assistant/scrape/pacing';
import { runScrapeQueue } from '../electron/server/assistant/scrape/runner';
import type { ScrapeProvider } from '../electron/server/assistant/scrape/types';
import { createJob } from '../electron/server/assistant/stores/jobs';
import { describeRowStatus } from '../src/views/Library/scrape/scrapeModel';

const FAKE_OLD_JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x01, 0xff, 0xd9]);
const FAKE_NEW_JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x02, 0x03, 0xff, 0xd9]);

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ff-cover-sync-'));
    try {
        return await fn(dir);
    } finally {
        await fsp.rm(dir, { recursive: true, force: true });
    }
}

test('cover_provenance：大小写归一写入、读取与 frame → remote 切换', async () => {
    await withTempDir(async (dir) => {
        await initLibraryDb(dir);
        try {
            assert.equal(getCoverProvenance('fe91e472', 'Movies/TST-001/TST-001.jpg'), null);

            await saveCoverProvenance({
                serial: 'fe91e472',
                relPath: 'Movies\\TST-001\\TST-001.jpg',
                workKey: 'TST-001',
                source: 'frame',
                fileSize: 1234,
                fileMtime: 5678,
            });
            const frame = getCoverProvenance('FE91E472', 'movies/tst-001/tst-001.jpg');
            assert.ok(frame);
            assert.equal(frame.serial, 'FE91E472');
            assert.equal(frame.relPath, 'Movies/TST-001/TST-001.jpg');
            assert.equal(frame.workKey, 'TST-001');
            assert.equal(frame.source, 'frame');
            assert.equal(frame.fileSize, 1234);
            assert.equal(frame.fileMtime, 5678);

            await saveCoverProvenance({
                serial: 'FE91E472',
                relPath: 'Movies/TST-001/TST-001.jpg',
                source: 'remote',
                sourceSite: 'javdb',
                fileSize: 9999,
                fileMtime: 8888,
            });
            const remote = getCoverProvenance('FE91E472', 'Movies/TST-001/TST-001.jpg');
            assert.ok(remote);
            assert.equal(remote.source, 'remote');
            assert.equal(remote.sourceSite, 'javdb');
            assert.equal(remote.workKey, 'TST-001');
            assert.equal(remote.fileSize, 9999);
            assert.equal(remote.fileMtime, 8888);
        } finally {
            await closeLibraryDb();
        }
    });
});

test('applyVerifiedCoverRows：覆盖抽帧封面先备份并刷新来源账，裸视频分卷建夹搬迁', async () => {
    await withTempDir(async (tmp) => {
        const dataDir = path.join(tmp, 'data');
        const driveRoot = path.join(tmp, 'drive');
        await fsp.mkdir(dataDir, { recursive: true });
        await fsp.mkdir(path.join(driveRoot, 'Movies', 'TST-001'), { recursive: true });
        await fsp.mkdir(path.join(driveRoot, 'Inbox'), { recursive: true });
        await initLibraryDb(dataDir);

        try {
            // 1) 抽帧封面覆盖
            const oldCoverAbs = path.join(driveRoot, 'Movies', 'TST-001', 'TST-001.jpg');
            await fsp.writeFile(oldCoverAbs, FAKE_OLD_JPG);
            const oldStat = await fsp.stat(oldCoverAbs);
            await saveCoverProvenance({
                serial: 'AAAA1111',
                relPath: 'Movies/TST-001/TST-001.jpg',
                workKey: 'TST-001',
                source: 'frame',
                fileSize: oldStat.size,
                fileMtime: oldStat.mtimeMs,
            });

            const scanned: string[] = [];
            const refreshed: string[] = [];
            const replaceRow: GrabRow = {
                kind: 'cover',
                writeRel: 'Movies/TST-001/TST-001.jpg',
                name: 'TST-001',
                query: 'TST-001',
                workKey: 'TST-001',
                hitSite: 'javdb',
                coverUrl: 'https://c0.jdbstatic.com/covers/ts/tst001.jpg',
                title: null,
                status: 'ok',
                message: '',
                source: { kind: 'remote', url: 'https://c0.jdbstatic.com/covers/ts/tst001.jpg' },
            };

            const replaceRes = await applyVerifiedCoverRows({
                serial: 'AAAA1111',
                root: driveRoot,
                drive: 'X',
                rows: [replaceRow],
                jpg: FAKE_NEW_JPG,
                dataDir,
                scanAndCache: async (_s, _d, rel) => {
                    scanned.push(rel);
                },
                refreshCoverRendition: async (_s, targetDir, coverWriteRel) => {
                    refreshed.push(`${targetDir}|${coverWriteRel}`);
                    return true;
                },
                upsertWork: false,
            });

            assert.equal(replaceRes.written, 1);
            assert.equal(replaceRes.failed, 0);
            assert.deepEqual(await fsp.readFile(oldCoverAbs), FAKE_NEW_JPG);
            assert.deepEqual(scanned, ['Movies']);
            assert.deepEqual(refreshed, ['Movies|Movies/TST-001/TST-001.jpg']);

            const backupDir = path.join(dataDir, 'assistant', 'cover-backup', 'AAAA1111');
            const backups = await fsp.readdir(backupDir);
            assert.equal(backups.length, 1);
            assert.deepEqual(await fsp.readFile(path.join(backupDir, backups[0]!)), FAKE_OLD_JPG);

            const afterProv = getCoverProvenance('AAAA1111', 'Movies/TST-001/TST-001.jpg');
            assert.equal(afterProv?.source, 'remote');
            assert.equal(afterProv?.sourceSite, 'javdb');
            assert.equal(afterProv?.fileSize, FAKE_NEW_JPG.length);

            // 2) 裸视频双分卷建夹搬迁
            await fsp.writeFile(path.join(driveRoot, 'Inbox', 'tst-002-a.mp4'), 'a');
            await fsp.writeFile(path.join(driveRoot, 'Inbox', 'tst-002-b.mp4'), 'b');
            const fillRows: GrabRow[] = [
                {
                    kind: 'file',
                    writeRel: 'Inbox/tst-002-a.jpg',
                    srcRel: 'Inbox/tst-002-a.mp4',
                    name: 'tst-002-a',
                    query: 'TST-002',
                    workKey: 'TST-002',
                    hitSite: 'javdb',
                    coverUrl: 'https://c0.jdbstatic.com/covers/ts/tst002.jpg',
                    title: null,
                    status: 'ok',
                    message: '',
                    source: { kind: 'remote', url: 'https://c0.jdbstatic.com/covers/ts/tst002.jpg' },
                },
                {
                    kind: 'file',
                    writeRel: 'Inbox/tst-002-b.jpg',
                    srcRel: 'Inbox/tst-002-b.mp4',
                    name: 'tst-002-b',
                    query: 'TST-002',
                    workKey: 'TST-002',
                    hitSite: 'javdb',
                    coverUrl: 'https://c0.jdbstatic.com/covers/ts/tst002.jpg',
                    title: null,
                    status: 'ok',
                    message: '',
                    source: { kind: 'remote', url: 'https://c0.jdbstatic.com/covers/ts/tst002.jpg' },
                },
            ];

            const fillRes = await applyVerifiedCoverRows({
                serial: 'AAAA1111',
                root: driveRoot,
                drive: 'X',
                rows: fillRows,
                jpg: FAKE_NEW_JPG,
                dataDir,
                upsertWork: false,
            });
            assert.equal(fillRes.written, 1);
            assert.equal(fillRes.failed, 0);
            const movedFiles = (await fsp.readdir(path.join(driveRoot, 'Inbox', 'TST-002'))).sort();
            assert.deepEqual(movedFiles, ['TST-002-A.mp4', 'TST-002-B.mp4', 'TST-002.jpg']);
            const fillProv = getCoverProvenance('AAAA1111', 'Inbox/TST-002/TST-002.jpg');
            assert.equal(fillProv?.source, 'remote');

            // 3) 抽帧来源写盘时应记录 source=frame 并在 apply.log 留下标签
            await fsp.mkdir(path.join(dataDir, 'frames', 'AAAA1111'), { recursive: true });
            const frameLogRes = await applyVerifiedCoverRows({
                serial: 'AAAA1111',
                root: driveRoot,
                drive: 'X',
                rows: [
                    {
                        kind: 'cover',
                        writeRel: 'Movies/TST-001/TST-001.jpg',
                        name: 'TST-001',
                        query: 'TST-001',
                        workKey: 'TST-001',
                        hitSite: null,
                        coverUrl: null,
                        title: null,
                        status: 'ok',
                        message: '',
                        source: { kind: 'frame', frameFile: '0000000000000000_a0_p1_s0_n1.jpg' },
                    },
                ],
                jpg: FAKE_OLD_JPG,
                dataDir,
                upsertWork: false,
            });
            assert.equal(frameLogRes.written, 1);
            assert.equal(getCoverProvenance('AAAA1111', 'Movies/TST-001/TST-001.jpg')?.source, 'frame');
            const applyLog = await fsp.readFile(path.join(dataDir, 'apply.log'), 'utf8');
            assert.match(applyLog, /封面来源：抽帧/);
            assert.match(applyLog, /封面来源：站点/);
        } finally {
            await closeLibraryDb();
        }
    });
});

test('createWorkCoverSync：仅在抽帧封面或无封面且盘在线时按需下载，并保留原扩展名与多盘分流', async () => {
    assert.equal(
        isFrameCoverMatch(
            { serial: 'A', relPath: 'x.jpg', workKey: 'X', source: 'frame', sourceSite: null, fileSize: 10, fileMtime: 20, updatedAt: 1 },
            { srcBytes: 10, srcMtime: 20 },
        ),
        true,
    );
    assert.equal(
        isFrameCoverMatch(
            { serial: 'A', relPath: 'x.jpg', workKey: 'X', source: 'frame', sourceSite: null, fileSize: 10, fileMtime: 20, updatedAt: 1 },
            { srcBytes: 99, srcMtime: 20 },
        ),
        false,
    );

    const target = (wk: string, serial = 'AAAA1111'): MetadataHttpTarget => ({
        kind: 'dir',
        serial,
        dir: 'Movies',
        name: wk,
        writeRel: `Movies/${wk}/${wk}.jpg`,
        workRel: `Movies/${wk}`,
        query: wk,
    });

    // ① 正版/无标记封面 → 0 次 CDN 下载
    {
        let downloads = 0;
        const sync = createWorkCoverSync({
            dataDir: '/tmp',
            ensureLocationsReady: async () => undefined,
            listLocationsFor: () => new Map(),
            findCache: async () => ({
                relPath: 'Movies',
                data: [
                    { dir: 'Movies/TST-100', name: 'TST-100', ext: 'jpg', type: 'work', isDirectory: false, size: 1, srcBytes: 100, srcMtime: 200 },
                ] as FileInfo[],
            }),
            getCoverProvenance: () => null,
            findDriveBySerial: async () => ({ serial: 'AAAA1111', drive: 'H', root: 'H:/', label: '' }),
            getVerifiedCover: async () => {
                downloads += 1;
                return { ok: true, jpg: FAKE_NEW_JPG, urlBad: false, why: '' };
            },
            hasActiveWriteJob: () => false,
        });
        const res = await sync({
            workKey: 'TST-100',
            targets: [target('TST-100')],
            coverUrl: 'https://c0.jdbstatic.com/covers/ts/tst100.jpg',
            providerId: 'javdb',
            providerOrigin: 'https://javdb.com',
            getSignal: () => new AbortController().signal,
        });
        assert.equal(res.action, 'skipped');
        assert.equal(downloads, 0);
    }

    // ② 抽帧封面但盘不在线 → 0 次 CDN 下载，返回 offline
    {
        let downloads = 0;
        const sync = createWorkCoverSync({
            dataDir: '/tmp',
            ensureLocationsReady: async () => undefined,
            listLocationsFor: () => new Map(),
            findCache: async () => ({
                relPath: 'Movies',
                data: [
                    { dir: 'Movies/TST-101', name: 'TST-101', ext: 'jpg', type: 'work', isDirectory: false, size: 1, srcBytes: 100, srcMtime: 200 },
                ] as FileInfo[],
            }),
            getCoverProvenance: () => ({
                serial: 'AAAA1111', relPath: 'Movies/TST-101/TST-101.jpg', workKey: 'TST-101',
                source: 'frame', sourceSite: null, fileSize: 100, fileMtime: 200, updatedAt: 1,
            }),
            findDriveBySerial: async () => null,
            getVerifiedCover: async () => {
                downloads += 1;
                return { ok: true, jpg: FAKE_NEW_JPG, urlBad: false, why: '' };
            },
            hasActiveWriteJob: () => false,
        });
        const res = await sync({
            workKey: 'TST-101',
            targets: [target('TST-101')],
            coverUrl: 'https://c0.jdbstatic.com/covers/ts/tst101.jpg',
            providerId: 'javdb',
            providerOrigin: 'https://javdb.com',
            getSignal: () => new AbortController().signal,
        });
        assert.equal(res.action, 'offline');
        assert.equal(downloads, 0);
    }

    // ③ 多盘副本：A 盘抽帧(.png) + B 盘正版 → 只下载 1 次，仅覆盖 A 盘真实 .png 路径
    {
        let downloads = 0;
        let seenReferer: string | undefined;
        const applied: Array<{ serial: string; rows: GrabRow[] }> = [];
        const sync = createWorkCoverSync({
            dataDir: '/tmp',
            ensureLocationsReady: async () => undefined,
            listLocationsFor: () =>
                new Map([
                    [
                        'TST-102',
                        [
                            { serial: 'AAAA1111', relPath: 'Movies/TST-102', kind: 'work' },
                            { serial: 'BBBB2222', relPath: 'Movies/TST-102', kind: 'work' },
                        ],
                    ],
                ]),
            findCache: async (serial) => ({
                relPath: 'Movies',
                data: [
                    {
                        dir: 'Movies/TST-102',
                        name: 'cover',
                        ext: serial === 'AAAA1111' ? 'png' : 'jpg',
                        type: 'work',
                        isDirectory: false,
                        size: 1,
                        srcBytes: 100,
                        srcMtime: 200,
                    },
                ] as FileInfo[],
            }),
            getCoverProvenance: (serial, rel) =>
                serial === 'AAAA1111' && rel === 'Movies/TST-102/cover.png'
                    ? {
                          serial: 'AAAA1111', relPath: rel, workKey: 'TST-102',
                          source: 'frame', sourceSite: null, fileSize: 100, fileMtime: 200, updatedAt: 1,
                      }
                    : null,
            findDriveBySerial: async (serial) => ({ serial, drive: serial === 'AAAA1111' ? 'H' : 'I', root: 'H:/', label: '' }),
            getVerifiedCover: async (_url, _sig, referer) => {
                downloads += 1;
                seenReferer = referer;
                return { ok: true, jpg: FAKE_NEW_JPG, urlBad: false, why: '' };
            },
            applyRows: async (input) => {
                applied.push({ serial: input.serial, rows: input.rows });
                return {
                    written: 1,
                    failed: 0,
                    results: input.rows.map((r) => ({ writeRel: r.writeRel, kind: 'dir', overwrite: true, ok: true, message: 'ok' })),
                };
            },
            hasActiveWriteJob: () => false,
        });
        const res = await sync({
            workKey: 'TST-102',
            targets: [target('TST-102', 'BBBB2222')],
            coverUrl: 'https://c0.jdbstatic.com/covers/ts/tst102.jpg',
            providerId: 'javdb',
            providerOrigin: 'https://javdb.com',
            getSignal: () => new AbortController().signal,
        });
        assert.equal(res.action, 'replaced');
        assert.equal(downloads, 1);
        assert.equal(seenReferer, 'https://javdb.com/');
        assert.equal(applied.length, 1);
        assert.equal(applied[0]!.serial, 'AAAA1111');
        assert.equal(applied[0]!.rows[0]!.kind, 'cover');
        assert.equal(applied[0]!.rows[0]!.writeRel, 'Movies/TST-102/cover.png');
    }

    // ④ 裸视频分卷（仅选中其中 1 卷）→ 扫描同层全部同番号视频并一起补封面搬迁
    {
        const appliedRows: GrabRow[] = [];
        const sync = createWorkCoverSync({
            dataDir: '/tmp',
            ensureLocationsReady: async () => undefined,
            listLocationsFor: () => new Map(),
            findCache: async () => ({
                relPath: 'Inbox',
                data: [
                    { dir: 'Inbox', name: 'TST-103-a', ext: 'mp4', type: 'video', isDirectory: false, size: 1 },
                    { dir: 'Inbox', name: 'TST-103-b', ext: 'mp4', type: 'video', isDirectory: false, size: 1 },
                ] as FileInfo[],
            }),
            getCoverProvenance: () => null,
            findDriveBySerial: async () => ({ serial: 'AAAA1111', drive: 'H', root: 'H:/', label: '' }),
            getVerifiedCover: async () => ({ ok: true, jpg: FAKE_NEW_JPG, urlBad: false, why: '' }),
            applyRows: async (input) => {
                appliedRows.push(...input.rows);
                return {
                    written: 1,
                    failed: 0,
                    results: [{ writeRel: 'Inbox/TST-103/TST-103.jpg', kind: 'file', overwrite: false, ok: true, message: 'ok' }],
                };
            },
            hasActiveWriteJob: () => false,
        });
        const res = await sync({
            workKey: 'TST-103',
            targets: [
                {
                    kind: 'file',
                    serial: 'AAAA1111',
                    dir: 'Inbox',
                    name: 'TST-103-a',
                    writeRel: 'Inbox/TST-103-a.jpg',
                    srcRel: 'Inbox/TST-103-a.mp4',
                    query: 'TST-103',
                },
            ],
            coverUrl: 'https://c0.jdbstatic.com/covers/ts/tst103.jpg',
            providerId: 'javdb',
            getSignal: () => new AbortController().signal,
        });
        assert.equal(res.action, 'filled');
        assert.deepEqual(
            appliedRows.map((r) => r.srcRel).sort(),
            ['Inbox/TST-103-a.mp4', 'Inbox/TST-103-b.mp4'],
        );
    }

    // ⑤ 影片目录内视频不重复套娃建夹；若父层已有封面则跳过
    {
        let downloads = 0;
        const appliedRows: GrabRow[] = [];
        const syncMovieDir = createWorkCoverSync({
            dataDir: '/tmp',
            ensureLocationsReady: async () => undefined,
            listLocationsFor: () => new Map(),
            findCache: async (_s, rel) =>
                rel === 'Movies/TST-104'
                    ? {
                          relPath: 'Movies/TST-104',
                          data: [{ dir: 'Movies/TST-104', name: 'TST-104-A', ext: 'mp4', type: 'video', isDirectory: false, size: 1 }] as FileInfo[],
                      }
                    : { relPath: 'Movies', data: [] },
            getCoverProvenance: () => null,
            findDriveBySerial: async () => ({ serial: 'AAAA1111', drive: 'H', root: 'H:/', label: '' }),
            getVerifiedCover: async () => {
                downloads += 1;
                return { ok: true, jpg: FAKE_NEW_JPG, urlBad: false, why: '' };
            },
            applyRows: async (input) => {
                appliedRows.push(...input.rows);
                return {
                    written: 1,
                    failed: 0,
                    results: [{ writeRel: 'Movies/TST-104/TST-104.jpg', kind: 'dir', overwrite: false, ok: true, message: 'ok' }],
                };
            },
            hasActiveWriteJob: () => false,
        });
        const res = await syncMovieDir({
            workKey: 'TST-104',
            targets: [
                {
                    kind: 'file',
                    serial: 'AAAA1111',
                    dir: 'Movies/TST-104',
                    name: 'TST-104-A',
                    writeRel: 'Movies/TST-104/TST-104-A.jpg',
                    srcRel: 'Movies/TST-104/TST-104-A.mp4',
                    query: 'TST-104',
                },
            ],
            coverUrl: 'https://c0.jdbstatic.com/covers/ts/tst104.jpg',
            providerId: 'javdb',
            getSignal: () => new AbortController().signal,
        });
        assert.equal(res.action, 'filled');
        assert.equal(downloads, 1);
        assert.equal(appliedRows[0]!.kind, 'dir');
        assert.equal(appliedRows[0]!.writeRel, 'Movies/TST-104/TST-104.jpg');
    }

    // ⑥ 并发写入任务存在时零下载并提示失败
    {
        let downloads = 0;
        const sync = createWorkCoverSync({
            dataDir: '/tmp',
            ensureLocationsReady: async () => undefined,
            listLocationsFor: () => new Map(),
            findCache: async () => ({
                relPath: 'Inbox',
                data: [{ dir: 'Inbox', name: 'TST-105', ext: 'mp4', type: 'video', isDirectory: false, size: 1 }] as FileInfo[],
            }),
            getCoverProvenance: () => null,
            findDriveBySerial: async () => ({ serial: 'AAAA1111', drive: 'H', root: 'H:/', label: '' }),
            getVerifiedCover: async () => {
                downloads += 1;
                return { ok: true, jpg: FAKE_NEW_JPG, urlBad: false, why: '' };
            },
            hasActiveWriteJob: () => true,
        });
        const res = await sync({
            workKey: 'TST-105',
            targets: [
                { kind: 'file', serial: 'AAAA1111', dir: 'Inbox', name: 'TST-105', writeRel: 'Inbox/TST-105.jpg', srcRel: 'Inbox/TST-105.mp4', query: 'TST-105' },
            ],
            coverUrl: 'https://c0.jdbstatic.com/covers/ts/tst105.jpg',
            providerId: 'javdb',
            getSignal: () => new AbortController().signal,
        });
        assert.equal(res.action, 'failed');
        assert.equal(downloads, 0);
    }
});

test('runScrapeQueue：缓存命中与出网成功均触发封面同步并透出 coverAction 与事件', async () => {
    const syncCalls: Array<{ workKey: string; coverUrl: string | null }> = [];
    const jobEvents: Array<{ action: string; workKey?: string }> = [];
    const job = createJob<MetadataHttpRow>('metadata-http', 2);

    const provider: ScrapeProvider = {
        id: 'javdb',
        name: 'JavDB',
        capabilities: ['metadata', 'cover'],
        requiresAuth: true,
        origin: 'https://javdb.com',
        ratePolicy: DEFAULT_JAVDB_RATE_POLICY,
        buildCandidates: (wk) => [wk],
        fetchWork: async (wk) => ({
            ok: true,
            providerId: 'javdb',
            durations: { searchMs: 10, detailMs: 20, totalMs: 30 },
            draft: {
                primarySite: 'javdb',
                fieldSources: { title: 'javdb', cover: 'javdb' },
                fields: {
                    title: `${wk} title`,
                    releaseDate: '2024-01-02',
                    cover: 'https://c0.jdbstatic.com/covers/net/net1.jpg',
                    imgCount: 0,
                    sampleSrcs: [],
                },
            },
        }),
    };

    await runScrapeQueue({
        job,
        targets: [
            { kind: 'dir', serial: 'AAAA1111', dir: 'Movies', name: 'CACHE-1', writeRel: 'Movies/CACHE-1/CACHE-1.jpg', workRel: 'Movies/CACHE-1', query: 'CACHE-1' },
            { kind: 'dir', serial: 'AAAA1111', dir: 'Movies', name: 'NET-1', writeRel: 'Movies/NET-1/NET-1.jpg', workRel: 'Movies/NET-1', query: 'NET-1' },
        ],
        providers: [provider],
        deps: {
            sleep: async () => undefined,
            getWorkDetail: () => null,
            upsertWorkAndActors: async () => undefined,
            getScrapeHit: (wk) =>
                wk === 'CACHE-1'
                    ? {
                          workKey: 'CACHE-1',
                          fieldKind: 'metadata',
                          hitSite: 'javdb',
                          coverUrl: 'https://c0.jdbstatic.com/covers/ca/cache1.jpg',
                          payload: { title: 'Cached Title', releaseDate: '2023-05-01', imgCount: 0, sampleSrcs: [] },
                          tombstone: false,
                          updatedAt: 1000,
                      }
                    : null,
            saveScrapeHit: async () => undefined,
            markScrapeTombstone: async () => undefined,
            upsertScrapeArchive: async () => undefined,
            updateScrapeJob: async () => undefined,
            updateScrapeJobItemsBatch: async () => undefined,
            appendScrapeEventsBatch: async (evs) => {
                jobEvents.push(...evs.map((e) => ({ action: e.action, workKey: e.workKey })));
                return evs.length;
            },
            syncWorkCover: async (input) => {
                syncCalls.push({ workKey: input.workKey, coverUrl: input.coverUrl });
                if (input.workKey === 'CACHE-1') {
                    return { action: 'replaced', replacedCount: 1, message: '已替换抽帧封面' };
                }
                return { action: 'filled', filledCount: 1, message: '已补全封面' };
            },
        },
    });

    assert.deepEqual(syncCalls, [
        { workKey: 'CACHE-1', coverUrl: 'https://c0.jdbstatic.com/covers/ca/cache1.jpg' },
        { workKey: 'NET-1', coverUrl: 'https://c0.jdbstatic.com/covers/net/net1.jpg' },
    ]);
    assert.equal(job.rows.length, 2);
    assert.equal(job.rows[0]!.coverAction, 'replaced');
    assert.equal(job.rows[0]!.coverMessage, '已替换抽帧封面');
    assert.equal(job.rows[1]!.coverAction, 'filled');
    assert.equal(job.rows[1]!.coverMessage, '已补全封面');
    assert.ok(jobEvents.some((e) => e.workKey === 'CACHE-1' && e.action === 'cover_replaced'));
    assert.ok(jobEvents.some((e) => e.workKey === 'NET-1' && e.action === 'cover_filled'));
});

test('describeRowStatus：ok 行携带 coverAction 时展示对应状态标签', () => {
    const base = {
        writeRel: 'Movies/TST-1/TST-1.jpg',
        seq: 0,
        workKey: 'TST-1',
        target: { kind: 'dir' as const, dir: 'Movies', name: 'TST-1', writeRel: 'Movies/TST-1/TST-1.jpg' },
        status: 'ok' as const,
        isInflight: false,
        title: 'Title',
        hitSite: 'javdb',
        hitCache: false,
        durationMs: 100,
        blockedKind: null,
        message: '',
        errorDetail: null,
        metadata: null,
        coverThumb: null,
        coverPreview: null,
    };

    const replaced = describeRowStatus({
        ...base,
        row: {
            writeRel: base.writeRel, query: 'TST-1', workKey: 'TST-1', status: 'ok', hitSite: 'javdb', route: 'javdb-http',
            coverUrl: null, coverAction: 'replaced', coverMessage: '已替换抽帧封面', title: 'Title',
            persistedAt: 1, cacheWrittenAt: 1, reason: 'ok', durations: { searchMs: 1, detailMs: 1, totalMs: 2 }, hitCache: false,
        },
    });
    assert.equal(replaced.reasonTag, '已换封面');
    assert.equal(replaced.reasonText, '已替换抽帧封面');
});
