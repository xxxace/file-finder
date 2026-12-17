import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { MetadataHttpRow, MetadataHttpTarget, ScrapeJobRecord } from '../shared/contracts';
import { closeLibraryDb, initLibraryDb } from '../electron/server/repos/libraryDb';
import { closeCacheDb, initCacheDb, insertCache, CACHE_VERSION } from '../electron/server/repos/cacheRepo';
import {
    getScrapeHit,
    getWorkDetail,
    listPartialWorkKeys,
    markScrapeTombstone,
    upsertWorkAndActors,
} from '../electron/server/repos/libraryRepo';
import {
    appendScrapeEventsBatch,
    createScrapeJob,
    getScrapeArchive,
    getScrapeJob,
    listScrapeJobItems,
    listScrapeJobs,
    recoverInterruptedScrapeJobs,
    updateScrapeJob,
    updateScrapeJobItemsBatch,
} from '../electron/server/repos/scrapeRepo';
import { getLoginWallTracker } from '../electron/server/assistant/scrape/loginWindow';
import { createAssistantRoutes } from '../electron/server/assistant/routes';
import { scanMissingMetadata } from '../electron/server/assistant/pipelines/scan';
import { cancelJob, createJob, finishJob, getJob, listJobs } from '../electron/server/assistant/stores/jobs';
import { createRouteTable } from '../electron/server/routes/types';
import { DEFAULT_JAVDB_RATE_POLICY } from '../electron/server/assistant/scrape/pacing';
import {
    launchFreshMetadataHttpJob,
    launchResumedMetadataHttpJob,
    prepareResumeMetadataHttp,
} from '../electron/server/assistant/scrape/pipeline';
import { HttpBlockedError, type ScrapeProvider } from '../electron/server/assistant/scrape/types';
import { CancelledError } from '../electron/server/assistant/browser/queue';

function targetOf(wk: string): MetadataHttpTarget {
    return {
        kind: 'dir',
        dir: wk,
        name: wk,
        writeRel: `${wk}/${wk}.jpg`,
        query: wk,
        workRel: wk,
    };
}

function makeMockProvider(
    handler: (workKey: string) => Promise<{
        title: string;
        studio?: string;
        publisher?: string;
        notFound?: boolean;
    }>,
): ScrapeProvider {
    return {
        id: 'javdb',
        name: 'JavDB Mock',
        capabilities: ['metadata'],
        requiresAuth: true,
        origin: 'https://javdb.com',
        ratePolicy: DEFAULT_JAVDB_RATE_POLICY,
        buildCandidates: (wk) => [wk],
        async fetchWork(wk) {
            const r = await handler(wk);
            if (r.notFound) {
                return {
                    ok: false,
                    providerId: 'javdb',
                    terminalReason: 'not_found',
                    durations: { searchMs: 5, detailMs: null, totalMs: 5 },
                };
            }
            return {
                ok: true,
                providerId: 'javdb',
                durations: { searchMs: 5, detailMs: 10, totalMs: 15 },
                draft: {
                    primarySite: 'javdb',
                    publisher: r.publisher ?? 'MockPub',
                    rawArchive: { code: wk, publisher: r.publisher ?? 'MockPub', rawDuration: '100 min' },
                    fieldSources: { title: 'javdb', studio: 'javdb' },
                    fields: {
                        title: r.title,
                        studio: r.studio ?? 'MockStudio',
                        duration: '100 分钟',
                        imgCount: 0,
                        sampleSrcs: [],
                    },
                },
            };
        },
    };
}

function makeRouter(
    dataDir: string,
    providers?: ScrapeProvider[],
    runnerDeps?: Record<string, unknown>,
) {
    const sendJson = ((res: any, body: unknown, status?: number) => {
        res.status = status ?? 200;
        res.body = body;
    }) as any;
    const router = createRouteTable(sendJson);
    let defaultNow = Date.now();
    router.register(
        createAssistantRoutes({
            sendJson,
            dataDir,
            ...(providers ? { scrapeProviders: providers } : {}),
            scrapeRunnerDeps: {
                now: () => defaultNow,
                sleep: async (ms: number) => {
                    defaultNow += ms;
                },
                ...(runnerDeps ?? {}),
            },
        }),
    );

    return async (
        method: string,
        pathname: string,
        query: Record<string, string> = {},
        body?: unknown,
    ) => {
        assert.ok(router.has(pathname), `missing route ${pathname}`);
        const res = { status: 0, body: null as any, writeHead: () => {}, end: () => {} };
        const params = new URLSearchParams(query);
        await router.dispatch({ method, params, body } as any, res as any, pathname);
        return res;
    };
}

async function withTempEnv(fn: (tmpDir: string) => Promise<void>): Promise<void> {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-stageb-routes-'));
    try {
        await initLibraryDb(tmpDir);
        await initCacheDb(tmpDir);
        await fn(tmpDir);
    } finally {
        await closeCacheDb();
        await closeLibraryDb();
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

async function waitUntilJobSettled(jobId: string, timeoutMs = 2000): Promise<void> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        const j = getJob(jobId);
        if (j && j.status !== 'running' && j.status !== 'paused') return;
        await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error(`job ${jobId} did not settle within ${timeoutMs}ms`);
}

test('routes 校验未知 providers 返回 400 且不启动任务，已知 provider 正常启动', async () => {
    await withTempEnv(async (tmpDir) => {
        const dispatch = makeRouter(tmpDir, [makeMockProvider(async (wk) => ({ title: wk }))]);

        const bad = await dispatch('POST', '/assistant/jobs', {}, {
            kind: 'metadata-http',
            serial: 'VOL1',
            targets: [targetOf('PROV-1')],
            providers: ['no-such-provider'],
        });
        assert.equal(bad.status, 400);
        assert.equal(bad.body.code, 400);
        assert.match(bad.body.error, /未知抓取源/);
        assert.equal(listJobs().filter((j) => j.kind === 'metadata-http').length, 0);

        const ok = await dispatch('POST', '/assistant/jobs', {}, {
            kind: 'metadata-http',
            serial: 'VOL1',
            targets: [targetOf('PROV-2')],
            providers: ['javdb'],
        });
        assert.equal(ok.status, 200);
        await waitUntilJobSettled(ok.body.data.jobId as string);
    });
});

test('取消在飞任务后 DB 无 running 子项且 cancelled 不会被当作 interrupted 续跑', async () => {
    await withTempEnv(async (tmpDir) => {
        const baseProvider = makeMockProvider(async (wk) => ({ title: wk }));
        const blockingProvider: ScrapeProvider = {
            ...baseProvider,
            async fetchWork(_wk, ctx) {
                await new Promise<never>((_, reject) => {
                    const signal = ctx.getSignal();
                    if (signal.aborted) reject(new CancelledError());
                    else signal.addEventListener('abort', () => reject(new CancelledError()), { once: true });
                });
            },
        };
        const dispatch = makeRouter(tmpDir, [blockingProvider]);
        const start = await dispatch('POST', '/assistant/jobs', {}, {
            kind: 'metadata-http',
            serial: 'VOL1',
            targets: [targetOf('CANCEL-DB-1')],
        });
        assert.equal(start.status, 200);
        const jobId = start.body.data.jobId as string;

        let sawRunning = false;
        for (let i = 0; i < 100; i++) {
            if (listScrapeJobItems(jobId)[0]?.status === 'running') {
                sawRunning = true;
                break;
            }
            await new Promise((r) => setTimeout(r, 5));
        }
        assert.equal(sawRunning, true, '请求在飞时 DB 子项应为 running');

        cancelJob(jobId);
        await waitUntilJobSettled(jobId);

        const items = listScrapeJobItems(jobId);
        assert.equal(items.length, 1);
        assert.equal(items[0].status, 'queued');
        assert.equal(getScrapeJob(jobId)?.status, 'cancelled');

        const rec = await recoverInterruptedScrapeJobs();
        assert.equal(rec.recoveredJobs, 0);
        assert.equal(getScrapeJob(jobId)?.status, 'cancelled');
        const resume = await dispatch('POST', '/assistant/jobs', {}, {
            kind: 'metadata-http',
            serial: 'VOL1',
            resumeJobId: jobId,
        });
        assert.equal(resume.status, 404);
    });
});

test('routes 双向单飞互斥：metadata-http 与 metadata / grab / challenge 互相返回 409', async () => {
    await withTempEnv(async (tmpDir) => {
        let releaseGate!: () => void;
        const blockPromise = new Promise<void>((resolve) => {
            releaseGate = resolve;
        });

        const slowProvider = makeMockProvider(async (wk) => {
            await blockPromise;
            return { title: wk };
        });

        const dispatch = makeRouter(tmpDir, [slowProvider]);

        const startRes = await dispatch('POST', '/assistant/jobs', {}, {
            kind: 'metadata-http',
            serial: 'VOL1',
            targets: [targetOf('LOCK-1')],
        });
        assert.equal(startRes.status, 200);
        const jobId = startRes.body.data.jobId as string;
        assert.ok(jobId);

        // 已有 metadata-http 运行中 -> 再起 metadata / grab / challenge / metadata-http 全部 409
        for (const payload of [
            { kind: 'metadata-http', serial: 'VOL1', targets: [targetOf('LOCK-2')] },
            { kind: 'metadata', serial: 'VOL1', targets: [targetOf('LOCK-2')] },
            { kind: 'grab', targets: [targetOf('LOCK-2')] },
            { kind: 'challenge', url: 'https://javdb.com/' },
        ]) {
            const conflict = await dispatch('POST', '/assistant/jobs', {}, payload);
            assert.equal(conflict.status, 409, `expected 409 for ${payload.kind}`);
            assert.equal(conflict.body.code, 409);
        }

        releaseGate();
        await waitUntilJobSettled(jobId);

        // 反向检查：先存在 running 的 grab 任务 -> 启动 metadata-http 同样 409
        const grabJob = createJob('grab', 1);
        const revConflict = await dispatch('POST', '/assistant/jobs', {}, {
            kind: 'metadata-http',
            serial: 'VOL1',
            targets: [targetOf('LOCK-3')],
        });
        assert.equal(revConflict.status, 409);
        cancelJob(grabJob.id);
        finishJob(grabJob, 'cancelled');
    });
});

test('routes 墓碑过滤、retryFailed 绕过清墓碑、以及内联幂等写库与归档隔离', async () => {
    await withTempEnv(async (tmpDir) => {
        await markScrapeTombstone('DEAD-1', 'metadata');
        // 预置一部已有 metaUpdatedAt 的作品，验证幂等保留原有 title，且仍写 archive 与 scrape_hits
        await upsertWorkAndActors({
            workKey: 'KEEP-1',
            title: 'Original Saved Title',
            metaSource: 'javdb',
            markMetaComplete: true,
        });

        const provider = makeMockProvider(async (wk) => ({
            title: `Fresh ${wk}`,
            publisher: `Pub ${wk}`,
        }));
        const dispatch = makeRouter(tmpDir, [provider]);

        // 1. 全部命中墓碑且 retryFailed=false -> jobId=null，不写入 scrape_jobs
        const allSkipped = await dispatch('POST', '/assistant/jobs', {}, {
            kind: 'metadata-http',
            serial: 'VOL1',
            targets: [targetOf('DEAD-1')],
            retryFailed: false,
        });
        assert.equal(allSkipped.status, 200);
        assert.equal(allSkipped.body.data.jobId, null);
        assert.equal(allSkipped.body.data.skippedCount, 1);
        assert.match(allSkipped.body.data.message, /已跳过 1 部/);
        assert.equal(listScrapeJobs().length, 0);

        // 2. 混合目标：跳过 DEAD-1，仅执行 KEEP-1（验证幂等写库 + 清墓碑 + 归档隔离）
        const partialRun = await dispatch('POST', '/assistant/jobs', {}, {
            kind: 'metadata-http',
            serial: 'VOL1',
            targets: [targetOf('DEAD-1'), targetOf('KEEP-1')],
            retryFailed: false,
        });
        assert.equal(partialRun.status, 200);
        assert.equal(partialRun.body.data.skippedCount, 1);
        assert.equal(partialRun.body.data.total, 1);
        const jobId1 = partialRun.body.data.jobId as string;
        await waitUntilJobSettled(jobId1);

        // 已有 metaUpdatedAt 保留原 title，但 scrape_hits 清墓碑且 scrape_archives 入库
        assert.equal(getWorkDetail('KEEP-1')?.title, 'Original Saved Title');
        assert.equal(getScrapeHit('KEEP-1', 'metadata')?.tombstone, false);
        assert.equal((getScrapeArchive('KEEP-1', 'javdb')?.raw as any)?.publisher, 'Pub KEEP-1');

        // 3. retryFailed=true 绕过 DEAD-1 墓碑，成功抓回后清掉 tombstone=0 并写 works + archive
        const retryRun = await dispatch('POST', '/assistant/jobs', {}, {
            kind: 'metadata-http',
            serial: 'VOL1',
            targets: [targetOf('DEAD-1')],
            retryFailed: true,
        });
        assert.equal(retryRun.status, 200);
        assert.equal(retryRun.body.data.total, 1);
        const jobId2 = retryRun.body.data.jobId as string;
        await waitUntilJobSettled(jobId2);

        assert.equal(getWorkDetail('DEAD-1')?.title, 'Fresh DEAD-1');
        assert.equal(getScrapeHit('DEAD-1', 'metadata')?.tombstone, false);
        assert.equal((getScrapeArchive('DEAD-1', 'javdb')?.raw as any)?.publisher, 'Pub DEAD-1');
    });
});

test('断点续跑 resumeJobId 恢复已完成行与进度并仅执行剩余队列，只读接口返回历史任务与事件', async () => {
    await withTempEnv(async (tmpDir) => {
        const t1 = targetOf('RES-1');
        const t2 = targetOf('RES-2');
        const doneRow: MetadataHttpRow = {
            writeRel: t1.writeRel,
            name: t1.name,
            kind: 'dir',
            query: 'RES-1',
            workKey: 'RES-1',
            status: 'ok',
            hitSite: 'javdb',
            route: 'javdb-http',
            coverUrl: null,
            title: 'Restored RES-1',
            persistedAt: 1000,
            cacheWrittenAt: 1000,
            reason: 'ok',
            durations: { searchMs: 10, detailMs: 20, totalMs: 30 },
            hitCache: false,
        };

        await createScrapeJob({
            jobId: 'resume-job-1',
            kind: 'metadata-http',
            status: 'running',
            serial: 'VOL1',
            scope: '',
            total: 2,
            items: [
                { seq: 0, workKey: 'RES-1', writeRel: t1.writeRel, target: t1, status: 'ok' },
                { seq: 1, workKey: 'RES-2', writeRel: t2.writeRel, target: t2, status: 'running' },
            ],
        });
        await updateScrapeJobItemsBatch([
            { jobId: 'resume-job-1', writeRel: t1.writeRel, status: 'ok', reason: 'ok', row: doneRow },
        ]);
        await appendScrapeEventsBatch([
            { jobId: 'resume-job-1', ts: 900, level: 'info', scope: 'work', action: 'work_ok', workKey: 'RES-1' },
        ]);
        // 写入中断前的冷却时钟，验证断点恢复会补足剩余 cooldownUntil
        const baseNow = 5_000_000;
        await updateScrapeJob('resume-job-1', { cooldownUntil: baseNow + 42_000 });
        // 模拟进程重启恢复：running -> interrupted，running item -> queued
        await recoverInterruptedScrapeJobs();

        let nowMs = baseNow;
        const resumedSlept: number[] = [];
        const calledWorks: string[] = [];
        const provider = makeMockProvider(async (wk) => {
            calledWorks.push(wk);
            return { title: `Resumed ${wk}` };
        });
        const dispatch = makeRouter(tmpDir, [provider], {
            now: () => nowMs,
            sleep: async (ms: number) => {
                resumedSlept.push(ms);
                nowMs += ms;
            },
        });

        // 只读查询 interrupted 列表
        const jobsRes = await dispatch('GET', '/assistant/scrape/jobs', { statuses: 'interrupted' });
        assert.equal(jobsRes.status, 200);
        assert.equal(jobsRes.body.data.jobs.length, 1);
        assert.equal(jobsRes.body.data.jobs[0].jobId, 'resume-job-1');

        // 发起断点续跑
        const resumeRes = await dispatch('POST', '/assistant/jobs', {}, {
            kind: 'metadata-http',
            resumeJobId: 'resume-job-1',
        });
        assert.equal(resumeRes.status, 200);
        assert.equal(resumeRes.body.data.jobId, 'resume-job-1');
        assert.equal(resumeRes.body.data.total, 2);

        await waitUntilJobSettled('resume-job-1');

        // 严格补足了遗留的 42_000ms 冷却后再发请求
        assert.ok(resumedSlept.includes(42_000), `expected resumed cooldown 42000 in ${JSON.stringify(resumedSlept)}`);
        // 只抓了剩余的 RES-2，没有重抓 RES-1
        assert.deepEqual(calledWorks, ['RES-2']);
        const memJob = getJob<MetadataHttpRow>('resume-job-1');
        assert.ok(memJob);
        assert.equal(memJob.status, 'done');
        assert.equal(memJob.progress.processed, 2);
        assert.equal(memJob.progress.hits, 2);
        assert.equal(memJob.rows.length, 2);
        assert.equal(getScrapeJob('resume-job-1')?.status, 'done');

        // 只读事件分页接口（缺失 jobId 返回 400）
        const badEv = await dispatch('GET', '/assistant/scrape/events');
        assert.equal(badEv.status, 400);
        const evRes = await dispatch('GET', '/assistant/scrape/events', { jobId: 'resume-job-1' });
        assert.equal(evRes.status, 200);
        assert.ok(evRes.body.data.total >= 2);
    });
});

test('includePartial 扫描补充核心 6 字段未齐且未手工锁定的作品', async () => {
    await withTempEnv(async () => {
        await insertCache({
            v: CACHE_VERSION,
            serial: 'VOL9',
            relPath: '',
            mode: 'cover',
            count: 2,
            create_at: new Date().toISOString(),
            data: [
                {
                    dir: 'PART-101',
                    name: 'PART-101',
                    isDirectory: false,
                    type: 'work',
                    size: 100,
                },
                {
                    dir: 'FULL-101',
                    name: 'FULL-101',
                    isDirectory: false,
                    type: 'work',
                    size: 100,
                },
            ],
        });

        await upsertWorkAndActors({
            workKey: 'PART-101',
            title: 'Only Title',
            metaSource: 'javdb',
            markMetaComplete: true,
        });
        await upsertWorkAndActors({
            workKey: 'FULL-101',
            title: 'Full Work',
            releaseDate: '2024-01-01',
            duration: '120 分钟',
            director: 'D',
            studio: 'S',
            series: 'Sr',
            tags: ['T1'],
            actors: [{ name: 'Actor1', gender: 'female' }],
            metaSource: 'javdb',
            markMetaComplete: true,
        });

        const partials = listPartialWorkKeys();
        assert.equal(partials.has('PART-101'), true);
        assert.equal(partials.has('FULL-101'), false);

        const normalScan = await scanMissingMetadata('VOL9', '');
        assert.equal(normalScan.targets.length, 0);

        const partialScan = await scanMissingMetadata('VOL9', '', { includePartial: true });
        assert.equal(partialScan.targets.length, 1);
        assert.equal(partialScan.targets[0].query, 'PART-101');
    });
});

test('routes controlJob resume 重置连续登录墙熔断计数并清空遗留警告文案', async () => {
    await withTempEnv(async (tmpDir) => {
        const dispatch = makeRouter(tmpDir);
        const t1 = targetOf('MSG-1');
        const job = createJob('metadata-http', 1);
        await createScrapeJob({
            jobId: job.id,
            kind: 'metadata-http',
            status: 'running',
            serial: 'VOL1',
            scope: '',
            total: 1,
            items: [{ seq: 0, workKey: 'MSG-1', writeRel: t1.writeRel, target: t1 }],
        });
        getLoginWallTracker(job.id).onLoginWall();
        getLoginWallTracker(job.id).onLoginWall();
        assert.equal(getLoginWallTracker(job.id).consecutiveLoginWalls, 2);

        const pRes = await dispatch('POST', '/assistant/jobs', { id: job.id, act: 'pause' }, {});
        assert.equal(pRes.status, 200);
        assert.equal(pRes.body.data.ok, true);
        job.message = '连续多次被站点拦截，已自动暂停以保护账号，请稍后再继续';
        await updateScrapeJob(job.id, { status: 'paused', message: job.message });

        const rRes = await dispatch('POST', '/assistant/jobs', { id: job.id, act: 'resume' }, {});
        assert.equal(rRes.status, 200);
        assert.equal(rRes.body.data.ok, true);
        assert.equal(getLoginWallTracker(job.id).consecutiveLoginWalls, 0);
        assert.equal(job.message, '');

        // 排入一条同队列写事务以确定性冲刷前面的 updateScrapeJob，再核查 scrape_jobs.message 已清空
        await updateScrapeJob(job.id, { processed: 0 });
        const dbJob = getScrapeJob(job.id);
        assert.equal(dbJob?.status, 'running');
        assert.equal(dbJob?.message, null);

        cancelJob(job.id);
        finishJob(job, 'cancelled');
    });
});

test('routes 全盘 __all__ 扫描覆盖裸视频、附带条目级库状态标记、支持 manual 直建与 items/archive 只读接口', async () => {
    await withTempEnv(async (tmpDir) => {
        // 磁盘 1：一个有封面作品 + 一个无封面裸视频
        await insertCache({
            v: CACHE_VERSION,
            serial: 'DISK-A',
            relPath: '',
            mode: 'cover',
            count: 2,
            create_at: new Date().toISOString(),
            data: [
                { dir: 'ALL-101', name: 'ALL-101', isDirectory: false, ext: 'jpg', type: 'work', size: 100 },
                { dir: '', name: 'BARE-202', isDirectory: false, ext: 'mp4', type: 'video', size: 200 },
            ],
        });
        // 磁盘 2：另一个有封面作品（已墓碑）+ 与磁盘 1 同番号的裸视频（应优先保留磁盘 1 的有封面形态）
        await insertCache({
            v: CACHE_VERSION,
            serial: 'DISK-B',
            relPath: '',
            mode: 'cover',
            count: 2,
            create_at: new Date().toISOString(),
            data: [
                { dir: '', name: 'ALL-101', isDirectory: false, ext: 'mp4', type: 'video', size: 150 },
                { dir: 'TOMB-303', name: 'TOMB-303', isDirectory: false, ext: 'jpg', type: 'work', size: 120 },
            ],
        });

        await upsertWorkAndActors({
            workKey: 'ALL-101',
            title: 'Partial Title',
            metaSource: 'javdb',
            markMetaComplete: true,
        });
        await markScrapeTombstone('TOMB-303', 'metadata');

        const provider = makeMockProvider(async (wk) => ({
            title: `Scraped ${wk}`,
            publisher: `Pub ${wk}`,
        }));
        const dispatch = makeRouter(tmpDir, [provider]);

        // 0. 默认扫描（不含 includePartial）：已抓过资料的作品 ALL-101 即使缺少某些字段也不再入列
        const defaultAllScan = await dispatch('POST', '/assistant/metadata/scan', {}, {
            serial: '__all__',
            relPath: '',
        });
        assert.equal(defaultAllScan.status, 200);
        const defaultKeys = (defaultAllScan.body.data.targets as Array<{ query: string }>).map((t) => t.query);
        assert.equal(defaultKeys.includes('ALL-101'), false);
        assert.equal(defaultKeys.includes('BARE-202'), true);

        // 1. 全盘扫描（含 partial）
        const scanRes = await dispatch('POST', '/assistant/metadata/scan', {}, {
            serial: '__all__',
            relPath: '',
            includePartial: true,
        });
        assert.equal(scanRes.status, 200);
        const targets = scanRes.body.data.targets as Array<{
            query: string;
            serial?: string;
            kind: string;
            writeRel: string;
            inLibrary?: boolean;
            isPartial?: boolean;
            isTombstone?: boolean;
            missingFieldCount?: number;
        }>;
        assert.equal(targets.length, 3);
        const byKey = new Map(targets.map((t) => [t.query, t]));

        assert.equal(byKey.get('ALL-101')?.kind, 'dir');
        assert.equal(byKey.get('ALL-101')?.inLibrary, true);
        assert.equal(byKey.get('ALL-101')?.isPartial, true);
        assert.equal(byKey.get('ALL-101')?.missingFieldCount, 5);

        assert.equal(byKey.get('BARE-202')?.kind, 'file');
        assert.equal(byKey.get('BARE-202')?.inLibrary, false);
        assert.equal(byKey.get('BARE-202')?.missingFieldCount, 6);

        assert.equal(byKey.get('TOMB-303')?.isTombstone, true);

        // 仅缺导演与系列的作品不应进入 includePartial 待补清单
        await insertCache({
            v: CACHE_VERSION,
            serial: 'DISK-C',
            relPath: '',
            mode: 'cover',
            count: 2,
            create_at: new Date().toISOString(),
            data: [
                { dir: 'NODIR-404', name: 'NODIR-404', isDirectory: false, ext: 'jpg', type: 'work', size: 100 },
                { dir: 'AMATEUR-505', name: 'AMATEUR-505', isDirectory: false, ext: 'jpg', type: 'work', size: 100 },
            ],
        });
        await upsertWorkAndActors({
            workKey: 'NODIR-404',
            title: 'No Director Or Series',
            releaseDate: '2024-01-01',
            duration: '120 分钟',
            studio: 'S1',
            tags: ['单体'],
            actors: [{ name: '演员X', gender: 'female' }],
            metaSource: 'javdb',
            markMetaComplete: true,
        });
        // 站点已抓过且本身无 studio/actors 的素人作品，不再重复进入待补清单
        await upsertWorkAndActors({
            workKey: 'AMATEUR-505',
            title: 'Amateur Work',
            releaseDate: '2024-02-02',
            duration: '60 分钟',
            tags: ['素人'],
            metaSource: 'javdb',
            markMetaComplete: true,
        });
        const { saveScrapeHit } = await import('../electron/server/repos/libraryRepo');
        await saveScrapeHit({
            workKey: 'AMATEUR-505',
            fieldKind: 'metadata',
            hitSite: 'javdb',
            payload: { title: 'Amateur Work', releaseDate: '2024-02-02', duration: '60 分钟', tags: ['素人'] },
        });
        const diskCScan = await scanMissingMetadata('DISK-C', '', { includePartial: true });
        assert.equal(diskCScan.targets.length, 0);

        // 2. 手动番号清单预检 + 直建任务
        const manualScan = await dispatch('POST', '/assistant/metadata/scan', {}, {
            serial: 'manual',
            relPath: '',
            queries: ['MAN-501', 'TOMB-303'],
        });
        assert.equal(manualScan.status, 200);
        assert.equal(manualScan.body.data.targets.length, 2);

        const startRes = await dispatch('POST', '/assistant/jobs', {}, {
            kind: 'metadata-http',
            serial: 'manual',
            targets: [manualScan.body.data.targets[0]],
        });
        assert.equal(startRes.status, 200);
        const jobId = startRes.body.data.jobId as string;
        await waitUntilJobSettled(jobId);

        // 3. 只读明细与归档接口
        const badItems = await dispatch('GET', '/assistant/scrape/items');
        assert.equal(badItems.status, 400);
        const itemsRes = await dispatch('GET', '/assistant/scrape/items', { jobId });
        assert.equal(itemsRes.status, 200);
        assert.equal(itemsRes.body.data.items.length, 1);
        assert.equal(itemsRes.body.data.items[0].workKey, 'MAN-501');
        assert.equal(itemsRes.body.data.items[0].status, 'ok');

        const badArch = await dispatch('GET', '/assistant/scrape/archive');
        assert.equal(badArch.status, 400);
        const archRes = await dispatch('GET', '/assistant/scrape/archive', { workKey: 'MAN-501' });
        assert.equal(archRes.status, 200);
        assert.equal((archRes.body.data.archive?.raw as any)?.publisher, 'Pub MAN-501');
    });
});

test('prepareResumeMetadataHttp 恢复最近 500 条事件并保持升序', async () => {
    await withTempEnv(async () => {
        const t1 = targetOf('EV-1');
        await createScrapeJob({
            jobId: 'resume-events-job',
            kind: 'metadata-http',
            status: 'interrupted',
            serial: 'VOL1',
            scope: '',
            total: 1,
            items: [{ seq: 0, workKey: 'EV-1', writeRel: t1.writeRel, target: t1, status: 'queued' }],
        });
        await appendScrapeEventsBatch(
            Array.from({ length: 505 }, (_, i) => ({
                jobId: 'resume-events-job',
                ts: 1000 + i,
                level: 'info' as const,
                scope: 'work' as const,
                action: `step_${i}`,
            })),
        );
        const plan = prepareResumeMetadataHttp('resume-events-job');
        assert.ok(plan);
        assert.equal(plan.restoredEvents.length, 500);
        assert.equal(plan.restoredEvents[0].action, 'step_5');
        assert.equal(plan.restoredEvents[499].action, 'step_504');
    });
});

test('断点续跑恢复 netIdx 长休节拍与 consecutiveBlocks 熔断计数', async () => {
    await withTempEnv(async (tmpDir) => {
        // 1) netIdx=12 + 最近响应时间 -> 恢复后首部即触发长休（rand=0.5 => 120s）
        const baseNow = 5_000_000;
        fs.writeFileSync(
            path.join(tmpDir, 'scrape-pacing.json'),
            JSON.stringify({ tokens: 4, updatedAt: baseNow, lastResponseAt: baseNow }),
            'utf8',
        );
        const t1 = targetOf('NI-1');
        await createScrapeJob({
            jobId: 'resume-netidx',
            kind: 'metadata-http',
            status: 'running',
            serial: 'VOL1',
            scope: '',
            total: 1,
            items: [{ seq: 0, workKey: 'NI-1', writeRel: t1.writeRel, target: t1, status: 'queued' }],
        });
        await updateScrapeJob('resume-netidx', { netIdx: 12 });
        await recoverInterruptedScrapeJobs();

        let nowMs = baseNow;
        const slept: number[] = [];
        const provider = makeMockProvider(async (wk) => ({ title: `Resumed ${wk}` }));
        const dispatch = makeRouter(tmpDir, [provider], {
            now: () => nowMs,
            sleep: async (ms: number) => {
                slept.push(ms);
                nowMs += ms;
            },
            rand: () => 0.5,
        });
        const res = await dispatch('POST', '/assistant/jobs', {}, {
            kind: 'metadata-http',
            resumeJobId: 'resume-netidx',
        });
        assert.equal(res.status, 200);
        await waitUntilJobSettled('resume-netidx');
        assert.ok(slept.includes(120_000), `expected restored long break 120000 in ${JSON.stringify(slept)}`);

        // 2) consecutiveBlocks=2 已持久化 -> 恢复后再遇 1 次拦截即熔断暂停
        fs.writeFileSync(
            path.join(tmpDir, 'scrape-pacing.json'),
            JSON.stringify({ tokens: 4, updatedAt: 6_000_000, lastResponseAt: 0 }),
            'utf8',
        );
        const t2 = targetOf('CB-1');
        await createScrapeJob({
            jobId: 'resume-blocks',
            kind: 'metadata-http',
            status: 'running',
            serial: 'VOL1',
            scope: '',
            total: 1,
            items: [{ seq: 0, workKey: 'CB-1', writeRel: t2.writeRel, target: t2, status: 'queued' }],
        });
        await updateScrapeJob('resume-blocks', { consecutiveBlocks: 2 });
        await recoverInterruptedScrapeJobs();

        let nowB = 6_000_000;
        const blockedProvider = makeMockProvider(async () => {
            throw new HttpBlockedError(403, '403', 'https://javdb.com/search');
        });
        const dispatchB = makeRouter(tmpDir, [blockedProvider], {
            now: () => nowB,
            sleep: async (ms: number) => {
                nowB += ms;
            },
            rand: () => 0.5,
        });
        const resB = await dispatchB('POST', '/assistant/jobs', {}, {
            kind: 'metadata-http',
            resumeJobId: 'resume-blocks',
        });
        assert.equal(resB.status, 200);
        const start = Date.now();
        while (Date.now() - start < 2000 && getJob('resume-blocks')?.status !== 'paused') {
            await new Promise((r) => setTimeout(r, 10));
        }
        const blockedJob = getJob('resume-blocks');
        assert.equal(blockedJob?.status, 'paused');
        assert.match(blockedJob?.message ?? '', /自动暂停/);
        cancelJob('resume-blocks');
        await new Promise((r) => setTimeout(r, 30));
    });
});

test('launchFresh/launchResumed 写库失败时内存 job 收尾为 error 不再占住单飞', async () => {
    await closeLibraryDb();
    await assert.rejects(() =>
        launchFreshMetadataHttpJob({
            serial: 'VOL1',
            targets: [targetOf('ZOMBIE-1')],
            options: {},
        }),
    );
    const freshErr = listJobs().find(
        (j) => j.kind === 'metadata-http' && j.status === 'error' && /领域库/.test(j.message),
    );
    assert.ok(freshErr, 'fresh 写库失败后内存 job 应已收尾为 error');
    assert.equal(
        listJobs().some((j) => j.kind === 'metadata-http' && j.status === 'running'),
        false,
    );

    const t2 = targetOf('ZOMBIE-2');
    const dbJob: ScrapeJobRecord = {
        jobId: 'zombie-resume-1',
        kind: 'metadata-http',
        status: 'interrupted',
        serial: 'VOL1',
        scope: '',
        total: 1,
        processed: 0,
        hits: 0,
        misses: 0,
        blocked: 0,
        cooldownUntil: null,
        nextPaceAt: null,
        netIdx: 0,
        consecutiveBlocks: 0,
        consecutiveTransient: 0,
        options: {},
        message: null,
        startedAt: 1,
        updatedAt: 1,
        endedAt: null,
    };
    await assert.rejects(() =>
        launchResumedMetadataHttpJob({
            dbJob,
            restoredRows: [],
            restoredProgress: { total: 1, processed: 0, hits: 0, misses: 0, blocked: 0, current: '' },
            restoredEvents: [],
            pendingTargets: [t2],
        }),
    );
    const resumedJob = getJob('zombie-resume-1');
    assert.equal(resumedJob?.status, 'error');
    assert.match(resumedJob?.message ?? '', /领域库/);
});

test('POST /assistant/scrape/jobs/delete 与 /restore 软删、拦截运行中任务与撤销', async () => {
    await withTempEnv(async (tmpDir) => {
        const dispatch = makeRouter(tmpDir);

        await createScrapeJob({ jobId: 'r-done-1', kind: 'metadata-http', total: 1 });
        await updateScrapeJob('r-done-1', { status: 'done', endedAt: Date.now() });
        await createScrapeJob({ jobId: 'r-run-1', kind: 'metadata-http', total: 1 });

        // 运行中任务返回 409
        const conflictRes = await dispatch('POST', '/assistant/scrape/jobs/delete', {}, {
            jobIds: ['r-run-1'],
        });
        assert.equal(conflictRes.status, 409);

        // 已完成任务软删成功
        const delRes = await dispatch('POST', '/assistant/scrape/jobs/delete', {}, {
            jobIds: ['r-done-1'],
        });
        assert.equal(delRes.status, 200);
        assert.deepEqual(delRes.body.data.deletedIds, ['r-done-1']);

        const listAfterDel = await dispatch('GET', '/assistant/scrape/jobs', { kind: 'metadata-http' });
        assert.equal(listAfterDel.body.data.jobs.some((j: any) => j.jobId === 'r-done-1'), false);

        // 撤销恢复
        const restoreRes = await dispatch('POST', '/assistant/scrape/jobs/restore', {}, {
            jobIds: ['r-done-1'],
        });
        assert.equal(restoreRes.status, 200);
        assert.deepEqual(restoreRes.body.data.restoredIds, ['r-done-1']);

        const listAfterRestore = await dispatch('GET', '/assistant/scrape/jobs', { kind: 'metadata-http' });
        assert.equal(listAfterRestore.body.data.jobs.some((j: any) => j.jobId === 'r-done-1'), true);
    });
});
