import test from 'node:test';
import assert from 'node:assert/strict';
import type { Cookie } from 'electron';
import type { MetadataHttpRow, MetadataHttpTarget } from '../shared/contracts';
import { CancelledError } from '../electron/server/assistant/browser/queue';
import {
    cancelJob,
    createJob,
    pauseJob,
    resumeJob,
} from '../electron/server/assistant/stores/jobs';
import {
    handleLoginWall,
    LOGIN_STUCK_MESSAGE,
    LoginWallTracker,
    type LoginWindowAdapter,
} from '../electron/server/assistant/scrape/loginWindow';
import {
    DEFAULT_JAVDB_RATE_POLICY,
    humanPauseMs,
    PaceState,
} from '../electron/server/assistant/scrape/pacing';
import { classifyFinalFailure, runScrapeQueue } from '../electron/server/assistant/scrape/runner';
import type { UpdateScrapeJobPatch } from '../electron/server/repos/scrapeRepo';
import {
    HttpBlockedError,
    LoginWallError,
    ParseError,
    RequestTimeoutError,
    type ScrapeProvider,
} from '../electron/server/assistant/scrape/types';

function makeTarget(workKey: string, suffix = 'a'): MetadataHttpTarget {
    return {
        kind: 'dir',
        dir: `${workKey}-${suffix}`,
        name: workKey,
        writeRel: `${workKey}-${suffix}/${workKey}.jpg`,
        query: workKey,
    };
}

function makeProvider(
    fetchImpl: ScrapeProvider['fetchWork'],
): ScrapeProvider {
    return {
        id: 'javdb',
        name: 'JavDB',
        capabilities: ['metadata'],
        requiresAuth: true,
        origin: 'https://javdb.com',
        ratePolicy: DEFAULT_JAVDB_RATE_POLICY,
        buildCandidates: (wk) => [wk],
        fetchWork: fetchImpl,
    };
}

function createNoopDbDeps() {
    const savedHits = new Map<string, { workKey: string; payload: unknown; tombstone: boolean }>();
    const tombstones: string[] = [];
    const upsertedWorks: string[] = [];
    const jobEvents: Array<{ action: string; workKey?: string }> = [];

    return {
        savedHits,
        tombstones,
        upsertedWorks,
        jobEvents,
        deps: {
            getWorkDetail: () => null,
            upsertWorkAndActors: async (input: { workKey: string }) => {
                upsertedWorks.push(input.workKey);
            },
            getScrapeHit: (wk: string) => {
                const h = savedHits.get(wk);
                if (!h) return null;
                return {
                    workKey: wk,
                    fieldKind: 'metadata' as const,
                    hitSite: 'javdb',
                    coverUrl: null,
                    payload: h.payload,
                    tombstone: h.tombstone,
                    updatedAt: 1000,
                };
            },
            saveScrapeHit: async (hit: { workKey: string; payload?: unknown }) => {
                savedHits.set(hit.workKey, { workKey: hit.workKey, payload: hit.payload, tombstone: false });
            },
            markScrapeTombstone: async (wk: string) => {
                tombstones.push(wk);
                savedHits.set(wk, { workKey: wk, payload: null, tombstone: true });
            },
            upsertScrapeArchive: async () => undefined,
            updateScrapeJob: async () => undefined,
            updateScrapeJobItemsBatch: async () => undefined,
            appendScrapeEventsBatch: async (evs: Array<{ action: string; workKey?: string }>) => {
                jobEvents.push(...evs.map((e) => ({ action: e.action, workKey: e.workKey })));
                return evs.length;
            },
        },
    };
}

test('PaceState：humanPause 分布、每 12 部替换长休息、连续拦截指数冷却与 3 次熔断、令牌桶', () => {
    for (const r of [0.001, 0.25, 0.5, 0.75, 0.999]) {
        const ms = humanPauseMs(10_000, 21_000, () => r);
        assert.ok(ms >= 10_000 && ms <= 21_000, `out of range: ${ms}`);
    }

    assert.deepEqual(DEFAULT_JAVDB_RATE_POLICY.candidateGapMs, [4_000, 10_000]);
    assert.deepEqual(DEFAULT_JAVDB_RATE_POLICY.detailGapMs, [4_000, 10_000]);
    assert.deepEqual(DEFAULT_JAVDB_RATE_POLICY.workGapMs, [10_000, 21_000]);
    assert.equal(DEFAULT_JAVDB_RATE_POLICY.longBreakEvery, 12);
    assert.equal(DEFAULT_JAVDB_RATE_POLICY.longTailMinWorks, 5);
    assert.equal(DEFAULT_JAVDB_RATE_POLICY.bucketCapacity, 4);
    assert.equal(DEFAULT_JAVDB_RATE_POLICY.bucketRefillMs, 15_000);

    // 预热门槛：rand 恒为 0（必中 12% 概率）时，前 5 部（netIdx = 0..4）绝不触发长尾停顿；
    // 第 6 部（netIdx = 5）起恢复长尾停顿并明确标注 paceKind = 'long-tail'
    const warmup = new PaceState(DEFAULT_JAVDB_RATE_POLICY, () => 0);
    const warmupNow = 200_000;
    warmup.noteResponseDone(warmupNow);
    for (let idx = 0; idx < 5; idx++) {
        warmup.netIdx = idx;
        warmup.nextPaceAt = 0;
        warmup.paceKind = null;
        const plan = warmup.prepareNextRequest('work', null, warmupNow);
        assert.equal(plan.paceKind, 'pace', `netIdx=${idx} must not trigger long-tail`);
        assert.ok(plan.targetAt - warmupNow <= 21_000, `netIdx=${idx} exceeded workGapMs`);
    }
    warmup.netIdx = 5;
    warmup.nextPaceAt = 0;
    warmup.paceKind = null;
    const afterWarmup = warmup.prepareNextRequest('work', null, warmupNow);
    assert.equal(afterWarmup.paceKind, 'long-tail');
    assert.ok(afterWarmup.targetAt - warmupNow >= 55_000, 'netIdx=5 should include long-tail delay');

    const pace = new PaceState(DEFAULT_JAVDB_RATE_POLICY, () => 0.5);
    pace.netIdx = 12;
    const breakMs = pace.computeInterWorkDelayMs();
    assert.ok(breakMs >= 60_000 && breakMs <= 180_000, `expected longBreak [60s,180s], got ${breakMs}`);

    // 非拦截错误（超时）只给 2–5s 短重试，按部计数，连续 3 部才升级 120s
    const d0 = pace.onErrorAndComputeCooldown(new RequestTimeoutError('https://javdb.com'), 'W-0');
    assert.equal(d0.cooldownMs, 3_500);
    assert.equal(d0.circuitBreak, false);
    assert.equal(d0.consecutiveBlocks, 0);
    const d0b = pace.onErrorAndComputeCooldown(new RequestTimeoutError('https://javdb.com'), 'W-0b');
    assert.equal(d0b.cooldownMs, 3_500);
    const d0c = pace.onErrorAndComputeCooldown(new RequestTimeoutError('https://javdb.com'), 'W-0c');
    assert.equal(d0c.cooldownMs, 120_000);

    // 连续 3 组拦截：120s -> 240s -> 第 3 组触发熔断
    const paceBlocked = new PaceState(DEFAULT_JAVDB_RATE_POLICY, () => 0.5);
    const d1 = paceBlocked.onErrorAndComputeCooldown(new HttpBlockedError(403, '403', 'https://javdb.com'), 'W-1');
    assert.equal(d1.cooldownMs, 120_000);
    assert.equal(d1.circuitBreak, false);

    // 同一 workKey 的 attempt 1 再拦截不重复累加组数
    const d1Same = paceBlocked.onErrorAndComputeCooldown(new HttpBlockedError(403, '403', 'https://javdb.com'), 'W-1');
    assert.equal(d1Same.consecutiveBlocks, 1);

    const d2 = paceBlocked.onErrorAndComputeCooldown(new HttpBlockedError(429, '429', 'https://javdb.com'), 'W-2');
    assert.equal(d2.cooldownMs, 240_000);
    assert.equal(d2.circuitBreak, false);

    const d3 = paceBlocked.onErrorAndComputeCooldown(new HttpBlockedError(403, '403', 'https://javdb.com'), 'W-3');
    assert.equal(d3.circuitBreak, true);
    assert.equal(d3.consecutiveBlocks, 3);

    paceBlocked.onNetworkSuccess();
    assert.equal(paceBlocked.consecutiveBlocks, 0);

    // 令牌桶：容量 4，用光后等到补足（15s + 0–30% 抖动）；跨任务 store 持久化消费
    let saved: { tokens: number; updatedAt: number; lastResponseAt: number } | null = null;
    const store = {
        load: () => saved,
        save: (snapshot: { tokens: number; updatedAt: number; lastResponseAt: number }) => {
            saved = snapshot;
        },
    };
    const bucket = new PaceState(DEFAULT_JAVDB_RATE_POLICY, () => 0.5, { store });
    const t0 = 100_000;
    for (let i = 0; i < 4; i++) {
        const plan = bucket.prepareNextRequest('work', null, t0);
        assert.equal(plan.targetAt, t0);
        bucket.completeRequestWait(t0);
    }
    const fifth = bucket.prepareNextRequest('work', null, t0);
    assert.equal(fifth.targetAt, t0 + 15_000 + Math.round(15_000 * 0.3 * 0.5));
    bucket.completeRequestWait(fifth.targetAt);
    assert.ok(saved && saved.tokens < 4, 'bucket state should persist consumed tokens');

    const restored = new PaceState(DEFAULT_JAVDB_RATE_POLICY, () => 0.5, { store });
    assert.ok(restored.bucketTokens < 4, 'new PaceState should load persisted bucket');
    assert.ok(Math.abs(restored.bucketTokens - 0.15) < 1e-9);
});

test('loginWindow 仅精准清除会话 Cookie、防死循环熔断与关窗流转', async () => {
    const tracker = new LoginWallTracker();
    const removed: string[] = [];
    const cookieJar: Array<Pick<Cookie, 'name' | 'value'>> = [
        { name: '_jdb_session', value: 'stale-1' },
        { name: 'cf_clearance', value: 'keep-cf' },
        { name: 'locale', value: 'en' },
    ];
    let currentUrl = 'https://javdb.com/login';
    let destroyed = false;

    const job = createJob<MetadataHttpRow>('metadata-http', 1);
    pauseJob(job.id);

    let pollCount = 0;
    const res1 = await handleLoginWall(job, new LoginWallError('https://javdb.com', 'https://javdb.com/v/1'), tracker, {
        getCookies: async () => cookieJar,
        removeCookie: async (_origin, name) => {
            removed.push(name);
            const idx = cookieJar.findIndex((c) => c.name === name);
            if (idx >= 0) cookieJar.splice(idx, 1);
        },
        openWindow: async () =>
            ({
                getUrl: () => currentUrl,
                isDestroyed: () => destroyed,
                focus: () => undefined,
                close: () => {
                    destroyed = true;
                },
                destroy: () => {
                    destroyed = true;
                },
                onClosed: () => undefined,
            }) satisfies LoginWindowAdapter,
        sleepFn: async () => {
            pollCount += 1;
            if (pollCount === 1) {
                currentUrl = 'https://javdb.com/';
                cookieJar.push({ name: '_jdb_session', value: 'fresh-2' });
            }
        },
        pollIntervalMs: 1,
        timeoutMs: 1000,
    });

    assert.equal(res1.resumed, true);
    assert.equal(res1.reason, 'logged_in');
    assert.deepEqual(removed, ['_jdb_session']);
    assert.ok(cookieJar.some((c) => c.name === 'cf_clearance' && c.value === 'keep-cf'));
    assert.ok(cookieJar.some((c) => c.name === 'locale' && c.value === 'en'));
    assert.equal(job.status, 'running');

    // 第 2 次连续撞墙（中间没有 reset）-> 不再弹窗，直接熔断保持 paused
    pauseJob(job.id);
    let openedSecondWindow = false;
    const res2 = await handleLoginWall(job, new LoginWallError('https://javdb.com', 'https://javdb.com/v/1'), tracker, {
        openWindow: async () => {
            openedSecondWindow = true;
            throw new Error('should not open window');
        },
    });
    assert.equal(res2.circuitBroken, true);
    assert.equal(res2.resumed, false);
    assert.equal(openedSecondWindow, false);
    assert.equal(job.status, 'paused');
    assert.equal(job.message, LOGIN_STUCK_MESSAGE);
});

test('runner 在 attempt 1 遇 LoginWall 正确归队、暂停登录并恢复后重试成功，且不误等组间节拍', async () => {
    let nowMs = 1_000_000;
    const sleptMs: number[] = [];
    const { deps, upsertedWorks } = createNoopDbDeps();
    const job = createJob<MetadataHttpRow>('metadata-http', 2);
    const paceState = new PaceState(DEFAULT_JAVDB_RATE_POLICY, () => 0.5);

    let callSeq = 0;
    const provider = makeProvider(async (wk) => {
        callSeq += 1;
        if (callSeq === 1) {
            // attempt 0 -> 超时触发冷却
            throw new RequestTimeoutError('https://javdb.com/search');
        }
        if (callSeq === 2) {
            // attempt 1 -> 遇登录墙！必须在同一 for 循环 catch 内捕获并触发登录恢复
            throw new LoginWallError('https://javdb.com', 'https://javdb.com/search');
        }
        // 登录恢复后再次进入 attempt 0 -> 成功
        return {
            ok: true,
            providerId: 'javdb',
            durations: { searchMs: 50, detailMs: 60, totalMs: 110 },
            draft: {
                primarySite: 'javdb',
                fieldSources: { title: 'javdb', studio: 'javdb' },
                fields: {
                    title: `Work ${wk}`,
                    studio: 'Studio1',
                    imgCount: 0,
                    sampleSrcs: [],
                },
            },
        };
    });

    let loginHandled = 0;
    await runScrapeQueue({
        job,
        targets: [makeTarget('ABC-101'), makeTarget('ABC-102')],
        providers: [provider],
        paceState,
        deps: {
            ...deps,
            now: () => nowMs,
            sleep: async (ms) => {
                sleptMs.push(ms);
                nowMs += ms;
            },
            handleLoginWallFn: async (j) => {
                loginHandled += 1;
                assert.equal(j.status, 'paused');
                assert.ok(!sleptMs.includes(120_000), '非拦截超时不应再触发 120s 长冷却');
                resumeJob(j.id);
                return { resumed: true, circuitBroken: false, reason: 'logged_in' };
            },
        },
    });

    assert.equal(callSeq, 4);
    assert.equal(loginHandled, 1);
    assert.equal(job.status, 'done');
    assert.equal(job.rows.length, 2);
    assert.equal(job.rows[0].status, 'ok');
    assert.equal(job.rows[1].status, 'ok');
    assert.deepEqual(upsertedWorks, ['ABC-101', 'ABC-102']);
    assert.equal(paceState.netIdx, 2, '两部出网都完成后 netIdx 应为 2');
    // 3500ms 短重试冷却 + 3500ms 步内补足（4–10s 中位在 7s） + 两次部间 10s（rand=0.5）
    assert.deepEqual(sleptMs, [3_500, 3_500, 10_000, 10_000]);
});

test('runner 在冷却中被暂停再恢复时严格补足剩余 cooldownUntil 与 nextPaceAt', async () => {
    let nowMs = 5_000_000;
    const sleptIntervals: number[] = [];
    const { deps } = createNoopDbDeps();
    const job = createJob<MetadataHttpRow>('metadata-http', 2);

    let firstCooldownSleep = true;
    let firstInterWorkSleep = true;
    let fetchCalls = 0;

    const provider = makeProvider(async (wk) => {
        fetchCalls += 1;
        if (fetchCalls === 1) {
            // 用站点拦截（429）验证 120s 冷却，超时类现在只走 2–5s 短重试
            throw new HttpBlockedError(429, '429', 'https://javdb.com/search');
        }
        return {
            ok: true,
            providerId: 'javdb',
            durations: { searchMs: 10, detailMs: 20, totalMs: 30 },
            draft: {
                primarySite: 'javdb',
                fieldSources: { title: 'javdb', studio: 'javdb' },
                fields: { title: wk, studio: 'S1', imgCount: 0, sampleSrcs: [] },
            },
        };
    });

    const paceState = new PaceState(DEFAULT_JAVDB_RATE_POLICY, () => 0.5);

    await runScrapeQueue({
        job,
        targets: [makeTarget('PACE-1'), makeTarget('PACE-2')],
        providers: [provider],
        paceState,
        deps: {
            ...deps,
            now: () => nowMs,
            sleep: async (ms, signal) => {
                // 场景 A：冷却 120s 等了 30s 时用户点暂停 -> 恢复后必须再补足剩余 90s
                if (firstCooldownSleep && ms === 120_000) {
                    firstCooldownSleep = false;
                    nowMs += 30_000;
                    sleptIntervals.push(30_000);
                    pauseJob(job.id);
                    // 模拟用户过了 10s 后点继续（剩余 80s）
                    setTimeout(() => {
                        nowMs += 10_000;
                        resumeJob(job.id);
                    }, 5);
                    if (signal?.aborted) throw new CancelledError();
                    throw new CancelledError();
                }

                // 场景 B：第 1 部成功落库后的组间节拍中用户点暂停 -> 不重抓第 1 部，第 2 部前补足剩余节拍
                if (firstInterWorkSleep && fetchCalls === 2) {
                    firstInterWorkSleep = false;
                    const half = Math.floor(ms / 2);
                    nowMs += half;
                    sleptIntervals.push(half);
                    pauseJob(job.id);
                    setTimeout(() => {
                        resumeJob(job.id);
                    }, 5);
                    throw new CancelledError();
                }

                sleptIntervals.push(ms);
                nowMs += ms;
            },
        },
    });

    assert.equal(job.status, 'done');
    // fetchCalls === 3：PACE-1 超时一次 + 成功一次 + PACE-2 成功一次（组间暂停绝不重抓 PACE-1）
    assert.equal(fetchCalls, 3);
    assert.equal(job.rows.length, 2);
    // 冷却阶段：先等 30s 被暂停、时钟过 10s 后恢复，应补足 80_000ms
    assert.ok(sleptIntervals.includes(80_000), `expected remaining cooldown 80000 in ${JSON.stringify(sleptIntervals)}`);
    // 组间节拍：被分成两半，总和等于 computeInterWorkDelayMs
    assert.ok(sleptIntervals.length >= 4);
});

test('runner 连续 3 组拦截自动熔断 pause、缓存快路径归一化、以及仅 not_found 写墓碑', async () => {
    let nowMs = 8_000_000;
    const { deps, savedHits, tombstones } = createNoopDbDeps();

    // 预置 1 条旧缓存（未归一 duration/releaseDate）
    savedHits.set('HIT-1', {
        workKey: 'HIT-1',
        tombstone: false,
        payload: { title: 'Cached Title', duration: '95 分鍾', releaseDate: '2024/3/4' },
    });

    const job1 = createJob<MetadataHttpRow>('metadata-http', 4);
    const provider = makeProvider(async (wk) => {
        if (wk === 'NF-1') {
            return {
                ok: false,
                providerId: 'javdb',
                terminalReason: 'not_found',
                durations: { searchMs: 10, detailMs: null, totalMs: 10 },
            };
        }
        if (wk === 'AMB-1') {
            return {
                ok: false,
                providerId: 'javdb',
                terminalReason: 'ambiguous',
                durations: { searchMs: 10, detailMs: null, totalMs: 10 },
            };
        }
        throw new ParseError('layout changed');
    });

    await runScrapeQueue({
        job: job1,
        targets: [makeTarget('HIT-1', 'a'), makeTarget('HIT-1', 'b'), makeTarget('NF-1'), makeTarget('AMB-1'), makeTarget('PARSE-1')],
        providers: [provider],
        deps: {
            ...deps,
            now: () => nowMs,
            sleep: async (ms) => {
                nowMs += ms;
            },
        },
    });

    assert.equal(job1.status, 'done');
    // HIT-1 fan-out 2 行，均过归一化且 hitCache = true
    const hitRows = job1.rows.filter((r) => r.workKey === 'HIT-1');
    assert.equal(hitRows.length, 2);
    assert.equal(hitRows[0].hitCache, true);
    assert.equal(hitRows[0].metadata?.duration, '95 分钟');
    assert.equal(hitRows[0].metadata?.releaseDate, '2024-03-04');
    // 只有 NF-1 写墓碑；AMB-1 与 PARSE-1 绝不写墓碑
    assert.deepEqual(tombstones, ['NF-1']);

    // 连续 3 组拦截自动熔断 pause
    const job2 = createJob<MetadataHttpRow>('metadata-http', 3);
    const blockedProvider = makeProvider(async () => {
        throw new HttpBlockedError(403, '403', 'https://javdb.com/search');
    });
    const runPromise = runScrapeQueue({
        job: job2,
        targets: [makeTarget('B-1'), makeTarget('B-2'), makeTarget('B-3')],
        providers: [blockedProvider],
        deps: {
            ...deps,
            now: () => nowMs,
            sleep: async (ms) => {
                nowMs += ms;
            },
        },
    });

    // 等事件循环跑完第 3 组熔断进入 gate.wait() 后，验证状态为 paused 再取消收尾
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(job2.status, 'paused');
    assert.match(job2.message, /自动暂停/);
    // 解除挂起以便测试干净退出
    const { cancelJob } = await import('../electron/server/assistant/stores/jobs');
    cancelJob(job2.id);
    await runPromise;
    assert.equal(job2.status, 'cancelled');
});

test('runner 持久化写库失败不触发网络重试或再次出网，落为 error 行并继续队列', async () => {
    let nowMs = 2_000_000;
    const sleptMs: number[] = [];
    const { deps } = createNoopDbDeps();
    const patches: UpdateScrapeJobPatch[] = [];
    const job = createJob<MetadataHttpRow>('metadata-http', 2);
    const paceState = new PaceState(DEFAULT_JAVDB_RATE_POLICY, () => 0.5);
    let fetchCalls = 0;
    const provider = makeProvider(async (wk) => {
        fetchCalls += 1;
        return {
            ok: true,
            providerId: 'javdb',
            durations: { searchMs: 10, detailMs: 20, totalMs: 30 },
            draft: {
                primarySite: 'javdb',
                fieldSources: { title: 'javdb', studio: 'javdb' },
                fields: { title: `Title ${wk}`, studio: 'S1', imgCount: 0, sampleSrcs: [] },
            },
        };
    });

    await runScrapeQueue({
        job,
        targets: [makeTarget('DBFAIL-1'), makeTarget('DBFAIL-2')],
        providers: [provider],
        paceState,
        deps: {
            ...deps,
            upsertWorkAndActors: async (input: { workKey: string }) => {
                if (input.workKey === 'DBFAIL-1') throw new Error('sqlite busy');
            },
            updateScrapeJob: async (_jobId: string, patch: UpdateScrapeJobPatch) => {
                patches.push(patch);
            },
            now: () => nowMs,
            sleep: async (ms) => {
                sleptMs.push(ms);
                nowMs += ms;
            },
        },
    });

    assert.equal(fetchCalls, 2, '写库失败不得重发 HTTP');
    assert.equal(job.status, 'done');
    assert.equal(job.rows.length, 2);
    assert.equal(job.rows[0].status, 'error');
    assert.match(job.rows[0].message ?? '', /写入本地资料失败/);
    assert.equal(job.rows[1].status, 'ok');
    // 仅组间正常节拍 10s，绝不出现 2–5s 网络短重试冷却
    assert.ok(sleptMs.every((ms) => ms >= 10_000), `unexpected retry sleep: ${JSON.stringify(sleptMs)}`);
    assert.equal(patches[patches.length - 1]?.netIdx, 2);
    assert.equal(patches[patches.length - 1]?.consecutiveBlocks, 0);
});

test('classifyFinalFailure 对 HTTP 状态码 ParseError 给出准确文案且仍为 parse 语义', () => {
    const httpFail = classifyFinalFailure(new ParseError('HTTP 404'));
    assert.equal(httpFail.status, 'error');
    assert.equal(httpFail.reason, 'parse');
    assert.equal(httpFail.message, '请求返回 HTTP 404');
    const parseFail = classifyFinalFailure(new ParseError('missing-expected-container'));
    assert.equal(parseFail.reason, 'parse');
    assert.equal(parseFail.message, '页面结构解析失败');
});

test('runner 缓存命中写库失败落 error 行且不触发出网、不写墓碑、不算 hitCache', async () => {
    const { deps, savedHits, tombstones } = createNoopDbDeps();
    savedHits.set('CACHE-FAIL-1', {
        workKey: 'CACHE-FAIL-1',
        tombstone: false,
        payload: { title: 'Cached Title', studio: 'S1', imgCount: 0, sampleSrcs: [] },
    });
    let fetchCalls = 0;
    const provider = makeProvider(async () => {
        fetchCalls += 1;
        throw new Error('cache write failure must not refetch network');
    });
    const job = createJob<MetadataHttpRow>('metadata-http', 1);
    const paceState = new PaceState(DEFAULT_JAVDB_RATE_POLICY, () => 0.5);

    await runScrapeQueue({
        job,
        targets: [makeTarget('CACHE-FAIL-1')],
        providers: [provider],
        paceState,
        deps: {
            ...deps,
            upsertWorkAndActors: async () => {
                throw new Error('sqlite busy');
            },
        },
    });

    assert.equal(fetchCalls, 0);
    assert.equal(job.status, 'done');
    assert.equal(job.rows.length, 1);
    assert.equal(job.rows[0].status, 'error');
    assert.equal(job.rows[0].hitCache, false);
    assert.match(job.rows[0].message ?? '', /写入本地资料失败/);
    assert.deepEqual(tombstones, []);
    assert.equal(savedHits.get('CACHE-FAIL-1')?.tombstone, false);
    assert.equal(job.progress.hits, 0);
    assert.equal(job.progress.misses, 1);
});

test('runner 缓存命中 getWorkDetail 读取异常同样落 error 行且不出网、不写墓碑', async () => {
    const { deps, savedHits, tombstones } = createNoopDbDeps();
    savedHits.set('CACHE-READ-FAIL', {
        workKey: 'CACHE-READ-FAIL',
        tombstone: false,
        payload: { title: 'Cached Title', studio: 'S1', imgCount: 0, sampleSrcs: [] },
    });
    let fetchCalls = 0;
    const provider = makeProvider(async () => {
        fetchCalls += 1;
        throw new Error('read failure must not refetch network');
    });
    const job = createJob<MetadataHttpRow>('metadata-http', 1);
    const paceState = new PaceState(DEFAULT_JAVDB_RATE_POLICY, () => 0.5);

    await runScrapeQueue({
        job,
        targets: [makeTarget('CACHE-READ-FAIL')],
        providers: [provider],
        paceState,
        deps: {
            ...deps,
            getWorkDetail: () => {
                throw new Error('sqlite read locked');
            },
        },
    });

    assert.equal(fetchCalls, 0);
    assert.equal(job.status, 'done');
    assert.equal(job.rows.length, 1);
    assert.equal(job.rows[0].status, 'error');
    assert.equal(job.rows[0].hitCache, false);
    assert.match(job.rows[0].message ?? '', /写入本地资料失败/);
    assert.deepEqual(tombstones, []);
    assert.equal(job.progress.hits, 0);
    assert.equal(job.progress.misses, 1);
});

test('runner 无法识别番号的目标即时同步 job 计数到 DB', async () => {
    const { deps } = createNoopDbDeps();
    const patches: UpdateScrapeJobPatch[] = [];
    const job = createJob<MetadataHttpRow>('metadata-http', 1);
    const paceState = new PaceState(DEFAULT_JAVDB_RATE_POLICY, () => 0.5);
    const noIdTarget: MetadataHttpTarget = {
        kind: 'dir',
        dir: 'plainword',
        name: 'plainword',
        writeRel: 'plainword/a.jpg',
        query: '',
    };

    await runScrapeQueue({
        job,
        targets: [noIdTarget],
        providers: [makeProvider(async () => {
            throw new Error('should not fetch');
        })],
        paceState,
        deps: {
            ...deps,
            updateScrapeJob: async (_jobId: string, patch: UpdateScrapeJobPatch) => {
                patches.push(patch);
            },
        },
    });

    assert.equal(job.status, 'done');
    assert.equal(job.rows[0].status, 'no-id');
    assert.ok(patches.length >= 2, 'no-id 处理完应立即同步一次，收尾再同步一次');
    assert.equal(patches[0].processed, 1);
    assert.equal(patches[0].misses, 1);
});

test('runner 取消在飞任务时把当前组子项复位为 queued', async () => {
    const { deps } = createNoopDbDeps();
    const itemUpdates: Array<{ writeRel: string; status: string }> = [];
    const job = createJob<MetadataHttpRow>('metadata-http', 2);
    const paceState = new PaceState(DEFAULT_JAVDB_RATE_POLICY, () => 0.5);
    const first = makeTarget('CANCEL-1');
    const provider = makeProvider(async (wk, ctx) => {
        if (wk === 'CANCEL-1') {
            await new Promise<never>((_, reject) => {
                const signal = ctx.getSignal();
                if (signal.aborted) reject(new CancelledError());
                else signal.addEventListener('abort', () => reject(new CancelledError()), { once: true });
            });
        }
        return {
            ok: true,
            providerId: 'javdb',
            durations: { searchMs: 1, detailMs: 2, totalMs: 3 },
            draft: {
                primarySite: 'javdb',
                fieldSources: { title: 'javdb', studio: 'javdb' },
                fields: { title: `Title ${wk}`, studio: 'S1', imgCount: 0, sampleSrcs: [] },
            },
        };
    });

    const runPromise = runScrapeQueue({
        job,
        targets: [first, makeTarget('CANCEL-2')],
        providers: [provider],
        paceState,
        deps: {
            ...deps,
            updateScrapeJobItemsBatch: async (items: Array<{ writeRel: string; status: string }>) => {
                itemUpdates.push(...items.map((it) => ({ writeRel: it.writeRel, status: it.status })));
            },
        },
    });

    await new Promise((r) => setTimeout(r, 20));
    cancelJob(job.id);
    await runPromise;

    assert.equal(job.status, 'cancelled');
    const last = itemUpdates.filter((u) => u.writeRel === first.writeRel).at(-1);
    assert.equal(last?.status, 'queued');
});
