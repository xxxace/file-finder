import test from 'node:test';
import assert from 'node:assert/strict';
import {
    buildScrapeSummary,
    computeCrossTabPill,
    computePaceBanner,
    estimateEtaMs,
    extractFieldBits,
    formatCountdown,
    formatElapsedMs,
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

test('formatCountdown / formatElapsedMs / estimateEtaMs：已用与剩余严格分离且随倒计时递减', () => {
    assert.equal(formatCountdown(92_000), '01:32');
    const now = 1_120_000;
    const base = {
        status: 'running' as const,
        startedAt: 1_000_000,
        progress: { total: 2, processed: 1, hits: 1, misses: 0, blocked: 0, current: 'TST-2' },
        cooldownUntil: null,
        nextPaceAt: now + 2_000,
        rows: [],
    };
    const rows = [{ durationMs: 9_000, hitCache: false }];

    // 即使已经花了 120s，最后 1 部倒计时只剩 2s 时，还剩 = 2s + 9s = 11s（绝不涨回 02:00）
    assert.equal(formatElapsedMs(base, now), 120_000);
    assert.equal(estimateEtaMs(base, now, rows), 11_000);
    // 再过 1s 倒计时只剩 1s，ETA 同步递减
    assert.equal(estimateEtaMs(base, now + 1_000, rows), 10_000);
    // 正在发起请求（无等待倒计时）时给半个执行耗时兜底
    assert.equal(estimateEtaMs({ ...base, nextPaceAt: null }, now, rows), 4_500);
    // 多部剩余时：当前剩余 + (remaining - 1) * (中位执行耗时 + 平均间隔 13s)
    assert.equal(
        estimateEtaMs({ ...base, progress: { ...base.progress, total: 4, processed: 1 } }, now, rows),
        11_000 + 2 * (9_000 + 13_000),
    );
    // 暂停态不展示
    assert.equal(estimateEtaMs({ ...base, status: 'paused' }, now, rows), null);
    assert.equal(formatElapsedMs({ ...base, status: 'paused' }, now), null);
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
    assert.equal(computePaceBanner(longBreakSnap, now)?.text, '长休 01:18 · 每 12 部');
    assert.match(computeCrossTabPill({
        liveSnap: longBreakSnap,
        interruptedJobs: [],
        unseenJob: null,
        nowMs: now,
    })?.text ?? '', /长休 01:18/);

    const longTailSnap: MetadataHttpJobSnapshot = {
        ...baseSnap,
        cooldownUntil: null,
        nextPaceAt: now + 75_000,
        paceKind: 'long-tail',
    };
    assert.equal(computePaceBanner(longTailSnap, now)?.kind, 'long-tail');
    assert.equal(computePaceBanner(longTailSnap, now)?.text, '长停顿 01:15');
    assert.match(computeCrossTabPill({
        liveSnap: longTailSnap,
        interruptedJobs: [],
        unseenJob: null,
        nowMs: now,
    })?.text ?? '', /长停 01:15/);

    const normalPaceSnap: MetadataHttpJobSnapshot = {
        ...baseSnap,
        cooldownUntil: null,
        nextPaceAt: now + 12_000,
        paceKind: 'pace',
    };
    assert.equal(computePaceBanner(normalPaceSnap, now)?.text, '等待 00:12');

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
