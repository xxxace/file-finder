import test from 'node:test';
import assert from 'node:assert/strict';
import {
    buildScrapeSummary,
    computeCrossTabPill,
    computePaceBanner,
    estimateEtaMs,
    extractFieldBits,
    formatCountdown,
    mergeLiveJobItems,
    parseManualWorkKeys,
    sortPickCandidates,
} from '../src/views/Library/scrape/scrapeModel';
import type { MetadataHttpJobSnapshot, MetadataScanTarget, ScrapeJobItemRow } from '../shared/contracts';

test('parseManualWorkKeys 提取换行/逗号/文件路径中的番号并去重', () => {
    const keys = parseManualWorkKeys(`
        SSIS-001, abp-420
        H:/片库/MIDV-102.mp4
        fc2ppv-1234567
        ssis-001
        [1pondo] 123123-001.mkv
    `);
    assert.deepEqual(keys, ['SSIS-001', 'ABP-420', 'MIDV-102', 'FC2-PPV-1234567', '123123-001']);
});

test('extractFieldBits 计算核心 6 字段完整度与缺失标签、手工锁定标记（不含导演与系列）', () => {
    const res = extractFieldBits(
        {
            title: '示例标题',
            releaseDate: '2025-01-01',
            duration: '120 分钟',
            tags: ['单体作品'],
            actors: [{ name: '演员A' }],
        },
        ['studio'],
    );
    assert.equal(res.count, 5);
    assert.equal(res.total, 6);
    assert.deepEqual(res.missingLabels, ['片商']);
    assert.equal(res.bits.find((b) => b.key === 'studio')?.locked, true);
});

test('formatCountdown 与 estimateEtaMs 计算倒计时与粗估剩余时间', () => {
    assert.equal(formatCountdown(92_000), '01:32');
    const base = {
        status: 'running' as const,
        startedAt: 1_000_000,
        progress: { total: 10, processed: 4, hits: 4, misses: 0, blocked: 0, current: '' },
    };
    // 已过 120s / 完成 4 部 => 均 30s/部 × 剩 6 部 = 180s
    assert.equal(estimateEtaMs(base, 1_120_000), 180_000);
    assert.equal(estimateEtaMs({ ...base, status: 'paused' }, 1_120_000), null);
    // 还没完成第 1 部时用默认单部提示值外推（10 部 × 35s）
    assert.equal(
        estimateEtaMs({ ...base, progress: { ...base.progress, processed: 0 } }, 1_120_000),
        350_000,
    );
});

test('computePaceBanner 与 computeCrossTabPill 精确区分冷却、长休、节拍与登录墙', () => {
    const now = 1_000_000;
    const baseSnap: MetadataHttpJobSnapshot = {
        id: 'job-123456',
        kind: 'metadata-http',
        status: 'running',
        progress: { total: 20, processed: 5, hits: 4, misses: 0, blocked: 1, current: 'SSIS-001' },
        rows: [],
        inflight: [],
        message: '',
        startedAt: now - 10_000,
        endedAt: null,
        cooldownUntil: now + 92_000,
        nextPaceAt: null,
        paceKind: 'cooldown',
        consecutiveBlocks: 1,
    };

    assert.equal(formatCountdown(92_000), '01:32');
    const cdBanner = computePaceBanner(baseSnap, now);
    assert.equal(cdBanner?.kind, 'cooldown');
    assert.match(cdBanner?.text ?? '', /01:32/);

    const cdPill = computeCrossTabPill({
        liveSnap: baseSnap,
        interruptedJobs: [],
        unseenJob: null,
        nowMs: now,
    });
    assert.equal(cdPill?.dot, 'warn');
    assert.equal(cdPill?.text, '冷却 01:32');

    const longBreakSnap: MetadataHttpJobSnapshot = {
        ...baseSnap,
        cooldownUntil: null,
        nextPaceAt: now + 78_000,
        paceKind: 'long-break',
    };
    assert.equal(computePaceBanner(longBreakSnap, now)?.kind, 'long-break');
    assert.match(computeCrossTabPill({
        liveSnap: longBreakSnap,
        interruptedJobs: [],
        unseenJob: null,
        nowMs: now,
    })?.text ?? '', /长休 01:18/);

    const loginSnap: MetadataHttpJobSnapshot = {
        ...baseSnap,
        status: 'paused',
        message: '站点要求登录，请在弹出窗口登录后继续',
    };
    assert.equal(computePaceBanner(loginSnap, now)?.kind, 'login');
    assert.equal(
        computeCrossTabPill({
            liveSnap: loginSnap,
            interruptedJobs: [],
            unseenJob: null,
            nowMs: now,
        })?.text,
        '抓取已暂停 · 需登录',
    );
});

test('mergeLiveJobItems 与 buildScrapeSummary 合并 DB 队列、实时行与在飞状态', () => {
    const dbItems: ScrapeJobItemRow[] = [
        {
            jobId: 'j1',
            seq: 0,
            workKey: 'W-1',
            writeRel: 'W-1/W-1.jpg',
            target: { kind: 'dir', dir: 'W-1', name: 'W-1', writeRel: 'W-1/W-1.jpg', query: 'W-1' },
            status: 'queued',
            reason: null,
            hitSite: null,
            blockedKind: null,
            errorDetail: null,
            attempts: 0,
            row: null,
            updatedAt: 1,
            coverThumb: 't-w1.enc',
            coverPreview: 'p-w1.enc',
        },
        {
            jobId: 'j1',
            seq: 1,
            workKey: 'W-2',
            writeRel: 'W-2/W-2.jpg',
            target: { kind: 'dir', dir: 'W-2', name: 'W-2', writeRel: 'W-2/W-2.jpg', query: 'W-2' },
            status: 'queued',
            reason: null,
            hitSite: null,
            blockedKind: null,
            errorDetail: null,
            attempts: 0,
            row: null,
            updatedAt: 1,
        },
    ];

    const liveSnap: MetadataHttpJobSnapshot = {
        id: 'j1',
        kind: 'metadata-http',
        status: 'running',
        progress: { total: 2, processed: 1, hits: 1, misses: 0, blocked: 0, current: 'W-2' },
        rows: [
            {
                writeRel: 'W-1/W-1.jpg',
                query: 'W-1',
                workKey: 'W-1',
                status: 'ok',
                hitSite: 'javdb',
                route: 'javdb-http',
                coverUrl: null,
                title: '片名一',
                persistedAt: 10,
                cacheWrittenAt: 10,
                reason: 'ok',
                durations: { searchMs: 100, detailMs: 200, totalMs: 300 },
                hitCache: false,
                metadata: {
                    title: '片名一',
                    releaseDate: '2024-01-01',
                    duration: '120 分钟',
                    director: 'D',
                    studio: 'S',
                    series: 'Sr',
                    tags: ['T'],
                    actors: [{ name: 'A' }],
                    imgCount: 0,
                    sampleSrcs: [],
                },
            },
        ],
        inflight: ['W-2/W-2.jpg'],
        message: '',
        startedAt: 1,
        endedAt: null,
    };

    const merged = mergeLiveJobItems(dbItems, liveSnap);
    assert.equal(merged[0]?.status, 'ok');
    assert.equal(merged[0]?.isInflight, false);
    assert.equal(merged[0]?.coverThumb, 't-w1.enc');
    assert.equal(merged[0]?.coverPreview, 'p-w1.enc');
    assert.equal(merged[1]?.status, 'running');
    assert.equal(merged[1]?.isInflight, true);
    assert.equal(merged[1]?.coverThumb, null);
    assert.equal(merged[1]?.coverPreview, null);

    const summary = buildScrapeSummary(merged, 2);
    assert.equal(summary.ok, 1);
    assert.equal(summary.full, 1);
    assert.equal(summary.partial, 0);
});

test('sortPickCandidates 将未入库/未抓资料置前，资料齐全优先于资料不全（墓碑压尾）', () => {
    const mk = (query: string, extra: Partial<MetadataScanTarget>): MetadataScanTarget => ({
        kind: 'dir',
        dir: query,
        name: query,
        writeRel: `${query}/${query}.jpg`,
        query,
        ...extra,
    });
    const sorted = sortPickCandidates([
        mk('TOMB-1', { inLibrary: false, isTombstone: true }),
        mk('PART-1', { inLibrary: true, hasMetadata: true, isPartial: true }),
        mk('FULL-1', { inLibrary: true, hasMetadata: true, isPartial: false }),
        mk('NOMETA-1', { inLibrary: true, hasMetadata: false, isPartial: true }),
        mk('NEW-1', { inLibrary: false, hasMetadata: false }),
        mk('PART-2', { inLibrary: true, hasMetadata: true, isPartial: true }),
    ]);
    assert.deepEqual(
        sorted.map((x) => x.query),
        ['NEW-1', 'NOMETA-1', 'FULL-1', 'PART-1', 'PART-2', 'TOMB-1'],
    );
});
