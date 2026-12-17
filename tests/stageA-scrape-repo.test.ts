import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeLibraryDb, getLibraryDb, initLibraryDb } from '../electron/server/repos/libraryDb';
import {
    exportLibrarySnapshot,
    getWorkDetail,
    mergeLibrarySnapshot,
} from '../electron/server/repos/libraryRepo';
import {
    appendScrapeEventsBatch,
    createScrapeJob,
    getScrapeArchive,
    getScrapeJob,
    listScrapeEvents,
    listScrapeJobItems,
    listScrapeJobs,
    pruneExpiredScrapeJobs,
    recoverInterruptedScrapeJobs,
    restoreScrapeJobs,
    runScrapeStartupMaintenance,
    softDeleteScrapeJobs,
    updateScrapeJob,
    updateScrapeJobItemsBatch,
    upsertScrapeArchive,
} from '../electron/server/repos/scrapeRepo';

async function withTempDb(fn: () => Promise<void>): Promise<void> {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-scrape-repo-'));
    try {
        await initLibraryDb(tmpDir);
        await fn();
    } finally {
        await closeLibraryDb();
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

test('4 张独立运行/归档表已建表、零外键耦合且不进入快照导入导出', async () => {
    await withTempDb(async () => {
        const conn = getLibraryDb();
        const tables = (
            conn
                .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'scrape_%'")
                .all() as Array<{ name: string }>
        ).map((r) => r.name);

        for (const t of ['scrape_jobs', 'scrape_job_items', 'scrape_events', 'scrape_archives']) {
            assert.ok(tables.includes(t), `missing table ${t}`);
            const fks = conn.prepare(`PRAGMA foreign_key_list(${t})`).all();
            assert.equal(fks.length, 0, `${t} must have zero foreign keys`);
        }

        await createScrapeJob({
            jobId: 'job-snap-1',
            kind: 'metadata-http',
            serial: 'VOL1',
            scope: '',
            total: 1,
            items: [
                {
                    seq: 0,
                    workKey: 'ABC-123',
                    writeRel: 'ABC-123/ABC-123.jpg',
                    target: {
                        kind: 'dir',
                        dir: 'ABC-123',
                        name: 'ABC-123',
                        writeRel: 'ABC-123/ABC-123.jpg',
                        query: 'ABC-123',
                    },
                },
            ],
        });
        await upsertScrapeArchive({
            workKey: 'ABC-123',
            providerId: 'javdb',
            raw: { publisher: 'TestPub', code: 'ABC-123' },
            durations: { searchMs: 100, detailMs: 200, totalMs: 300 },
        });

        const snap = exportLibrarySnapshot() as unknown as Record<string, unknown>;
        assert.equal('scrapeJobs' in snap, false);
        assert.equal('scrapeJobItems' in snap, false);
        assert.equal('scrapeEvents' in snap, false);
        assert.equal('scrapeArchives' in snap, false);
        assert.equal(getWorkDetail('ABC-123'), null, 'upsertScrapeArchive must not touch works');

        const merged = await mergeLibrarySnapshot(exportLibrarySnapshot());
        assert.equal(merged.works, 0);
    });
});

test('scrapeRepo 读写任务、子项增量更新与单事务批量事件分页查询', async () => {
    await withTempDb(async () => {
        await createScrapeJob({
            jobId: 'job-batch-1',
            kind: 'metadata-http',
            serial: 'S1',
            scope: 'sub',
            total: 2,
            options: { retryFailed: false, includePartial: true },
            items: [
                {
                    seq: 0,
                    workKey: 'IPX-100',
                    writeRel: 'IPX-100/a.jpg',
                    target: { kind: 'dir', dir: 'IPX-100', name: 'IPX-100', writeRel: 'IPX-100/a.jpg' },
                },
                {
                    seq: 1,
                    workKey: 'IPX-101',
                    writeRel: 'IPX-101/b.jpg',
                    target: { kind: 'dir', dir: 'IPX-101', name: 'IPX-101', writeRel: 'IPX-101/b.jpg' },
                },
            ],
        });

        await updateScrapeJob('job-batch-1', {
            processed: 1,
            hits: 1,
            cooldownUntil: 123456,
            nextPaceAt: 234567,
            netIdx: 12,
            consecutiveBlocks: 2,
            consecutiveTransient: 1,
        });
        await updateScrapeJobItemsBatch([
            {
                jobId: 'job-batch-1',
                writeRel: 'IPX-100/a.jpg',
                status: 'ok',
                reason: 'ok',
                hitSite: 'javdb',
                attemptsDelta: 1,
            },
        ]);

        const job = getScrapeJob('job-batch-1');
        assert.ok(job);
        assert.equal(job.processed, 1);
        assert.equal(job.hits, 1);
        assert.equal(job.cooldownUntil, 123456);
        assert.equal(job.nextPaceAt, 234567);
        assert.equal(job.netIdx, 12);
        assert.equal(job.consecutiveBlocks, 2);
        assert.equal(job.consecutiveTransient, 1);
        assert.equal(job.options?.includePartial, true);

        const items = listScrapeJobItems('job-batch-1');
        assert.equal(items.length, 2);
        assert.equal(items[0].status, 'ok');
        assert.equal(items[0].attempts, 1);
        assert.equal(items[1].status, 'queued');

        // 未传 row 的状态更新必须保留已有 row_json；显式传 row 才覆盖
        const preservedRow = {
            writeRel: 'IPX-100/a.jpg',
            query: 'IPX-100',
            workKey: 'IPX-100',
            status: 'ok' as const,
            hitSite: 'javdb',
            route: 'javdb-http' as const,
            coverUrl: null,
            title: 'Preserved Title',
            persistedAt: 100,
            cacheWrittenAt: 100,
            reason: 'ok' as const,
            durations: { searchMs: 1, detailMs: 2, totalMs: 3 },
            hitCache: false,
        };
        await updateScrapeJobItemsBatch([
            {
                jobId: 'job-batch-1',
                writeRel: 'IPX-100/a.jpg',
                status: 'ok',
                reason: 'ok',
                hitSite: 'javdb',
                row: preservedRow,
            },
        ]);
        await updateScrapeJobItemsBatch([
            {
                jobId: 'job-batch-1',
                writeRel: 'IPX-100/a.jpg',
                status: 'queued',
            },
        ]);
        const afterStatusOnly = listScrapeJobItems('job-batch-1')[0];
        assert.equal(afterStatusOnly.status, 'queued');
        assert.equal(afterStatusOnly.row?.title, 'Preserved Title');

        // row === null 表示显式清空 row_json，与未传 row 区分
        await updateScrapeJobItemsBatch([
            {
                jobId: 'job-batch-1',
                writeRel: 'IPX-100/a.jpg',
                status: 'queued',
                row: null,
            },
        ]);
        const afterExplicitClear = listScrapeJobItems('job-batch-1')[0];
        assert.equal(afterExplicitClear.row, null);

        const events = Array.from({ length: 5 }, (_, i) => ({
            jobId: 'job-batch-1',
            ts: 1000 + i,
            level: 'info' as const,
            scope: 'work' as const,
            action: `step_${i}`,
            workKey: 'IPX-100',
            data: { idx: i },
        }));
        const inserted = await appendScrapeEventsBatch(events);
        assert.equal(inserted, 5);

        const page1 = listScrapeEvents('job-batch-1', { limit: 2 });
        assert.equal(page1.total, 5);
        assert.equal(page1.events.length, 2);
        assert.equal(page1.events[0].action, 'step_0');

        const page2 = listScrapeEvents('job-batch-1', {
            afterEventId: page1.events[1].eventId,
            limit: 10,
        });
        assert.equal(page2.events.length, 3);
        assert.equal(page2.events[0].action, 'step_2');
        assert.deepEqual(page2.events[2].data, { idx: 4 });

        const archive = await upsertScrapeArchive({
            workKey: 'IPX-100',
            providerId: 'javdb',
            raw: { publisher: 'IdeaPocket', rawDuration: '120 minute(s)' },
            durations: { searchMs: 80, detailMs: 90, totalMs: 170 },
        }).then(() => getScrapeArchive('IPX-100', 'javdb'));
        assert.ok(archive);
        assert.deepEqual(archive.raw, { publisher: 'IdeaPocket', rawDuration: '120 minute(s)' });
    });
});

test('启动自愈将遗留 running/paused 转为 interrupted 且受 NODE_ENV !== test 保护', async () => {
    await withTempDb(async () => {
        await createScrapeJob({
            jobId: 'j-run',
            kind: 'metadata-http',
            status: 'running',
            total: 1,
            items: [
                {
                    seq: 0,
                    workKey: 'A-1',
                    writeRel: 'A-1/a.jpg',
                    target: { kind: 'dir', dir: 'A-1', name: 'A-1', writeRel: 'A-1/a.jpg' },
                    status: 'running',
                },
            ],
        });
        await createScrapeJob({
            jobId: 'j-pause',
            kind: 'metadata-http',
            status: 'paused',
            total: 1,
        });
        await createScrapeJob({
            jobId: 'j-done',
            kind: 'metadata-http',
            status: 'done',
            total: 1,
        });

        // run-tests.mjs 下 NODE_ENV === 'test'，因此启动保护函数必须返回 0 且不动库
        assert.equal(process.env.NODE_ENV, 'test');
        const skipped = await runScrapeStartupMaintenance();
        assert.deepEqual(skipped, { recoveredJobs: 0, resetItems: 0, prunedJobs: 0 });
        assert.equal(getScrapeJob('j-run')?.status, 'running');

        // 显式调用启动自愈逻辑：running/paused -> interrupted，running item -> queued
        const rec = await recoverInterruptedScrapeJobs();
        assert.equal(rec.recoveredJobs, 2);
        assert.equal(rec.resetItems, 1);
        assert.equal(getScrapeJob('j-run')?.status, 'interrupted');
        assert.equal(getScrapeJob('j-pause')?.status, 'interrupted');
        assert.equal(getScrapeJob('j-done')?.status, 'done');
        assert.equal(listScrapeJobItems('j-run')[0].status, 'queued');
    });
});

test('30 天过期与最多保留 50 条已结束任务清理，不误删未结束任务与归档', async () => {
    await withTempDb(async () => {
        const now = 1_765_000_000_000;
        const day = 24 * 60 * 60 * 1000;

        // 1 个超过 30 天的任务
        await createScrapeJob({
            jobId: 'old-expired',
            kind: 'metadata-http',
            status: 'done',
            total: 1,
            startedAt: now - 35 * day,
            items: [
                {
                    seq: 0,
                    workKey: 'OLD-1',
                    writeRel: 'OLD-1/a.jpg',
                    target: { kind: 'dir', dir: 'OLD-1', name: 'OLD-1', writeRel: 'OLD-1/a.jpg' },
                },
            ],
        });
        await updateScrapeJob('old-expired', { endedAt: now - 31 * day, updatedAt: now - 31 * day });
        await appendScrapeEventsBatch([
            { jobId: 'old-expired', ts: now - 31 * day, level: 'info', scope: 'job', action: 'done' },
        ]);

        // 55 个近期已结束任务（应只保留最新 50 个）
        for (let i = 0; i < 55; i++) {
            const id = `recent-${String(i).padStart(2, '0')}`;
            await createScrapeJob({
                jobId: id,
                kind: 'metadata-http',
                status: 'done',
                total: 1,
                startedAt: now - 10 * day + i * 1000,
            });
            await updateScrapeJob(id, {
                endedAt: now - 10 * day + i * 1000,
                updatedAt: now - 10 * day + i * 1000,
            });
        }

        // 1 个很老的 interrupted 任务（绝不能删）
        await createScrapeJob({
            jobId: 'old-interrupted',
            kind: 'metadata-http',
            status: 'interrupted',
            total: 1,
            startedAt: now - 60 * day,
        });

        await upsertScrapeArchive({
            workKey: 'OLD-1',
            providerId: 'javdb',
            raw: { keep: true },
        });

        const { prunedJobs } = await pruneExpiredScrapeJobs({ nowMs: now });
        // 1 个超 30 天 + 55 个近期超出的 5 个 = 6 个
        assert.equal(prunedJobs, 6);
        assert.equal(getScrapeJob('old-expired'), null);
        assert.equal(listScrapeJobItems('old-expired').length, 0);
        assert.equal(listScrapeEvents('old-expired').total, 0);

        for (let i = 0; i < 5; i++) {
            assert.equal(getScrapeJob(`recent-${String(i).padStart(2, '0')}`), null);
        }
        assert.ok(getScrapeJob('recent-05'));
        assert.ok(getScrapeJob('recent-54'));
        assert.ok(getScrapeJob('old-interrupted'));
        assert.ok(getScrapeArchive('OLD-1', 'javdb'));
        assert.equal(listScrapeJobs({ statuses: ['done'], limit: 100 }).length, 50);
    });
});

test('listScrapeEvents tail 返回最近 N 条并保持 event_id 升序，默认分页仍从最旧开始', async () => {
    await withTempDb(async () => {
        await createScrapeJob({ jobId: 'job-tail', kind: 'metadata-http', total: 1 });
        const events = Array.from({ length: 505 }, (_, i) => ({
            jobId: 'job-tail',
            ts: 1000 + i,
            level: 'info' as const,
            scope: 'work' as const,
            action: `step_${i}`,
            data: { idx: i },
        }));
        await appendScrapeEventsBatch(events);

        const oldest = listScrapeEvents('job-tail', { limit: 500 });
        assert.equal(oldest.total, 505);
        assert.equal(oldest.events[0].action, 'step_0');

        const latest = listScrapeEvents('job-tail', { limit: 500, tail: true });
        assert.equal(latest.total, 505);
        assert.equal(latest.events.length, 500);
        assert.equal(latest.events[0].action, 'step_5');
        assert.equal(latest.events[499].action, 'step_504');
        for (let i = 1; i < latest.events.length; i++) {
            assert.ok(latest.events[i].eventId > latest.events[i - 1].eventId, 'tail 结果必须按 event_id 升序');
        }
    });
});

test('softDeleteScrapeJobs 软删与 restoreScrapeJobs 撤销恢复及宽限期后物理清理', async () => {
    await withTempDb(async () => {
        const now = 5_000_000;
        await createScrapeJob({
            jobId: 'job-del-done',
            kind: 'metadata-http',
            total: 1,
            items: [
                {
                    seq: 0,
                    workKey: 'DEL-1',
                    writeRel: 'DEL-1/a.jpg',
                    target: { kind: 'dir', dir: 'DEL-1', name: 'DEL-1', writeRel: 'DEL-1/a.jpg' },
                },
            ],
        });
        await updateScrapeJob('job-del-done', { status: 'done', endedAt: now - 1000 });
        await appendScrapeEventsBatch([
            { jobId: 'job-del-done', ts: now, level: 'info', scope: 'job', action: 'job_done' },
        ]);

        await createScrapeJob({ jobId: 'job-del-running', kind: 'metadata-http', total: 1 });

        const delRes = await softDeleteScrapeJobs(['job-del-done', 'job-del-running'], now);
        assert.deepEqual(delRes.deletedIds, ['job-del-done'], 'running 任务不能被软删');
        assert.equal(getScrapeJob('job-del-done'), null);
        assert.ok(getScrapeJob('job-del-done', { includeDeleted: true }));
        assert.equal(listScrapeJobs().some((j) => j.jobId === 'job-del-done'), false);

        // 撤销恢复：明细与事件日志一并回到可见态
        const resRes = await restoreScrapeJobs(delRes.deletedIds);
        assert.deepEqual(resRes.restoredIds, ['job-del-done']);
        assert.ok(getScrapeJob('job-del-done'));
        assert.equal(listScrapeJobItems('job-del-done').length, 1);
        assert.equal(listScrapeEvents('job-del-done').total, 1);

        // 再软删后超过宽限期，pruneExpiredScrapeJobs 物理清掉
        await softDeleteScrapeJobs(['job-del-done'], now);
        await pruneExpiredScrapeJobs({ nowMs: now + 5 * 60_000, softDeleteGraceMs: 10 * 60_000 });
        assert.ok(getScrapeJob('job-del-done', { includeDeleted: true }), '宽限期内保留');

        await pruneExpiredScrapeJobs({ nowMs: now + 11 * 60_000, softDeleteGraceMs: 10 * 60_000 });
        assert.equal(getScrapeJob('job-del-done', { includeDeleted: true }), null, '过宽限期物理清除');
        assert.equal(listScrapeJobItems('job-del-done').length, 0);
        assert.equal(listScrapeEvents('job-del-done').total, 0);
    });
});
