import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initLibraryDb, closeLibraryDb } from '../electron/server/repos/libraryDb';
import {
    getActorDetail,
    getScrapeHit,
    upsertActorProfile,
    upsertWorkAndActors,
} from '../electron/server/repos/libraryRepo';
import {
    createScrapeJob,
    getScrapeJob,
    listScrapeEvents,
    listScrapeJobItems,
    listScrapeJobs,
    pruneExpiredScrapeJobs,
    recoverInterruptedScrapeJobs,
} from '../electron/server/repos/scrapeRepo';
import { DEFAULT_JAVDB_RATE_POLICY, PaceState } from '../electron/server/assistant/scrape/pacing';
import { classifyHtmlResponse } from '../electron/server/assistant/scrape/httpClient';
import {
    fetchMinnanoActorProfile,
    MINNANO_429_COOLDOWN_MS,
    MINNANO_RATE_POLICY,
    type MinnanoFetchFn,
    type MinnanoProviderContext,
} from '../electron/server/assistant/scrape/providers/minnanoProvider';
import { createAssistantRoutes } from '../electron/server/assistant/routes';
import { createRouteTable } from '../electron/server/routes/types';
import { cancelJob, getJob, listJobs } from '../electron/server/assistant/stores/jobs';
import {
    CloudflareChallengeError,
    HttpBlockedError,
    LoginWallError,
    ParseError,
} from '../electron/server/assistant/scrape/types';
import type { ActorProfileJobSnapshot, ActorProfileTarget } from '../shared/contracts';

async function withTempDb(fn: () => Promise<void>): Promise<void> {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-stageB-minnano-'));
    try {
        await initLibraryDb(tmpDir);
        await fn();
    } finally {
        for (const j of listJobs()) {
            if (j.status === 'running' || j.status === 'paused') cancelJob(j.id);
        }
        await closeLibraryDb();
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

function makeSearchHtml(rowsHtml: string, nextHref?: string): string {
    return `<!DOCTYPE html><html><body>
      <form class="form-search" action="search_result.php" method="GET">
        <input type="text" name="search_word" value="q" />
      </form>
      <section id="main-area"><main class="main-column list-table">
        <table class="tbllist actress"><tbody>${rowsHtml}</tbody></table>
        ${nextHref ? `<div class="pagination"><a href="${nextHref}">次へ</a></div>` : ''}
      </main></section>
    </body></html>`;
}

function makeDetailHtml(name: string): string {
    return `<!DOCTYPE html><html><body>
      <section id="main-section" class="main-column details">
        <h1>${name}<span>てすと / Test Name</span></h1>
        <div class="act-profile"><table>
          <tr><td><span>生年月日</span><p>1997年4月5日</p></td></tr>
          <tr><td><span>出身地</span><p>東京都</p></td></tr>
          <tr><td><span>サイズ</span><p>T160 / B85(C) / W58 / H84</p></td></tr>
        </table></div>
      </section>
    </body></html>`;
}

function makeRoutes(tmpDir: string, fetchHtml: MinnanoFetchFn) {
    const sendJson = ((res: any, body: unknown, status?: number) => {
        res.status = status ?? 200;
        res.body = body;
    }) as any;
    let fakeNow = Date.now();
    const router = createRouteTable(sendJson);
    router.register(
        createAssistantRoutes({
            dataDir: tmpDir,
            sendJson,
            actorJobDeps: {
                fetchHtml,
                now: () => fakeNow,
                rand: () => 0.5,
                sleep: async (ms) => {
                    fakeNow += ms;
                },
                eventFlushIntervalMs: 10,
            },
        }),
    );
    return async (method: string, pathname: string, query: Record<string, string> = {}, body?: unknown) => {
        const res = { status: 0, body: null as any, writeHead: () => {}, end: () => {} };
        await router.dispatch({ method, params: new URLSearchParams(query), body } as any, res as any, pathname);
        return res;
    };
}

test('PaceState: bucketCapacity<=0 skips bucket, perRequestLognormalGapMs waits on first & step requests', () => {
    const minnanoPace = new PaceState(MINNANO_RATE_POLICY, () => 0.5);
    assert.equal(minnanoPace.bucketTokens, 0);
    const p1 = minnanoPace.prepareNextRequest('work', null, 10_000);
    assert.ok(p1.targetAt >= 14_500 && p1.targetAt <= 24_400, 'first request also waits [4500, 14400]');
    minnanoPace.completeRequestWait(p1.targetAt);
    assert.equal(minnanoPace.bucketTokens, 0, 'bucketCapacity<=0 does not accumulate deficit');

    const p2 = minnanoPace.prepareNextRequest('step', null, 20_000);
    assert.ok(p2.targetAt >= 24_500 && p2.targetAt <= 34_400);

    // JavDB default policy keeps original behavior (first request at lastResponseAt=0 has targetAt === now)
    const javdbPace = new PaceState(DEFAULT_JAVDB_RATE_POLICY, () => 0.5);
    const jp1 = javdbPace.prepareNextRequest('work', null, 10_000);
    assert.equal(jp1.targetAt, 10_000);
});

test('httpClient ParseError carries httpStatus >= 400 and 401 keeps status=401', async () => {
    await assert.rejects(
        () =>
            classifyHtmlResponse({
                status: 404,
                url: 'https://www.minnano-av.com/actress999.html',
                origin: 'https://www.minnano-av.com',
                html: 'Not found',
                getCookies: async () => [],
            }),
        (err: unknown) => err instanceof ParseError && err.httpStatus === 404,
    );
    await assert.rejects(
        () =>
            classifyHtmlResponse({
                status: 401,
                url: 'https://www.minnano-av.com/actress999.html',
                origin: 'https://www.minnano-av.com',
                html: 'Unauthorized',
                getCookies: async () => [],
            }),
        (err: unknown) => err instanceof HttpBlockedError && err.status === 401,
    );
});

test('minnanoProvider: headers, pagination cap=5, 429 cooldown=75s once, and 3-attempt transient retries', async () => {
    const waits: number[] = [];
    const cooldowns: number[] = [];
    const backoffs: number[] = [];
    const seenHeaders: Array<Record<string, string> | undefined> = [];
    let calls = 0;

    const makeCtx = (fetchHtml: MinnanoFetchFn): MinnanoProviderContext => ({
        getSignal: () => new AbortController().signal,
        isPausedOrCancelled: () => false,
        waitBeforeRequest: async (b) => {
            waits.push(b === 'work' ? 1 : 2);
        },
        waitCooldown: async (ms) => {
            cooldowns.push(ms);
        },
        waitRetryBackoff: async (ms) => {
            backoffs.push(ms);
        },
        noteResponseDone: () => {},
        emitEvent: () => {},
        fetchHtml,
    });

    // 1. Transient failure -> 5s -> 429 -> 75s cooldown -> 200 -> detail 200
    const outcome = await fetchMinnanoActorProfile(
        { actorId: 'a1', canonicalName: '测试演员一' },
        makeCtx(async (url, opts) => {
            seenHeaders.push(opts.headers);
            calls += 1;
            if (calls === 1) throw new Error('fetch failed');
            if (calls === 2) throw new HttpBlockedError(429, '429', url, 'HTTP 429');
            if (url.includes('search_result.php')) {
                return {
                    status: 200,
                    url,
                    html: makeSearchHtml(`<tr><td><h2 class="ttl"><a href="actress42.html">测试演员一</a></h2><p class="furi">てすと / Test</p></td></tr>`),
                };
            }
            return { status: 200, url, html: makeDetailHtml('测试演员一') };
        }),
    );
    assert.equal(outcome.ok, true);
    assert.deepEqual(backoffs, [5_000]);
    assert.deepEqual(cooldowns, [MINNANO_429_COOLDOWN_MS]);
    assert.equal(seenHeaders[0]?.['Accept-Language'], 'ja');
    assert.equal(seenHeaders[0]?.Referer, 'https://www.minnano-av.com/');

    // 2. Second 429 stops batch
    let c429 = 0;
    await assert.rejects(
        () =>
            fetchMinnanoActorProfile(
                { actorId: 'a2', canonicalName: '限速二连' },
                makeCtx(async (url) => {
                    c429 += 1;
                    throw new HttpBlockedError(429, '429', url, `429-${c429}`);
                }),
            ),
        (err: unknown) => err instanceof HttpBlockedError && err.status === 429,
    );
    assert.equal(c429, 2);

    // 3. 3 transient failures stop immediately after [5s, 10s] (no 15s wait)
    backoffs.length = 0;
    let cNet = 0;
    await assert.rejects(
        () =>
            fetchMinnanoActorProfile(
                { actorId: 'a3', canonicalName: '断网三连' },
                makeCtx(async () => {
                    cNet += 1;
                    throw new Error('ERR_PROXY_CONNECTION_FAILED');
                }),
            ),
        /ERR_PROXY_CONNECTION_FAILED/,
    );
    assert.equal(cNet, 3);
    assert.deepEqual(backoffs, [5_000, 10_000]);

    // 4. Pagination capped at 5 pages -> truncated ambiguous
    let pageIdx = 0;
    const trunc = await fetchMinnanoActorProfile(
        { actorId: 'a4', canonicalName: '翻页截断' },
        makeCtx(async (url) => {
            pageIdx += 1;
            return {
                status: 200,
                url,
                html: makeSearchHtml(
                    `<tr><td><h2 class="ttl"><a href="actress${pageIdx}.html">其他${pageIdx}</a></h2></td></tr>`,
                    `?search_scope=actress&search_word=x&page=${pageIdx + 1}`,
                ),
            };
        }),
    );
    assert.equal(pageIdx, 5);
    assert.equal(trunc.ok, false);
    if (!trunc.ok) assert.equal(trunc.subtype, 'truncated');

    // 5. Search 302 direct redirect to detail page: matching name skips second fetch; mismatched name yields pending candidate
    let directFetchCount = 0;
    const directMatched = await fetchMinnanoActorProfile(
        { actorId: 'a5', canonicalName: '直跳测试演员' },
        makeCtx(async () => {
            directFetchCount += 1;
            return {
                status: 200,
                url: 'https://www.minnano-av.com/actress777.html',
                html: makeDetailHtml('直跳测试演员'),
            };
        }),
    );
    assert.equal(directFetchCount, 1);
    assert.equal(directMatched.ok, true);
    if (directMatched.ok) {
        assert.equal(directMatched.minnanoId, '777');
        assert.equal(directMatched.matchedBy, 'equal');
    }

    const directMismatch = await fetchMinnanoActorProfile(
        { actorId: 'a6', canonicalName: '原名检索词' },
        makeCtx(async () => ({
            status: 200,
            url: 'https://www.minnano-av.com/actress778.html',
            html: makeDetailHtml('另一显示艺名'),
        })),
    );
    assert.equal(directMismatch.ok, false);
    if (!directMismatch.ok) {
        assert.equal(directMismatch.terminalReason, 'ambiguous');
        assert.equal(directMismatch.candidates.length, 1);
        assert.equal(directMismatch.candidates[0].id, '778');
    }
});

test('pruneExpiredScrapeJobs keeps 50 per kind without evicting metadata-http jobs', async () => {
    await withTempDb(async () => {
        const now = Date.now();
        for (let i = 0; i < 3; i++) {
            await createScrapeJob({
                jobId: `meta-${i}`,
                kind: 'metadata-http',
                status: 'done',
                serial: 'S1',
                scope: '',
                total: 1,
                startedAt: now - 10_000 + i,
            });
        }
        for (let i = 0; i < 55; i++) {
            await createScrapeJob({
                jobId: `actor-${i}`,
                kind: 'actor-profile-http',
                status: 'done',
                serial: null,
                scope: 'single',
                total: 1,
                startedAt: now + i,
            });
        }

        const { prunedJobs } = await pruneExpiredScrapeJobs({ nowMs: now + 100 });
        assert.equal(prunedJobs, 5, 'only excess 5 actor jobs pruned');
        assert.equal(listScrapeJobs({ kind: 'metadata-http', limit: 100 }).length, 3);
        assert.equal(listScrapeJobs({ kind: 'actor-profile-http', limit: 100 }).length, 50);
    });
});

test('Stage B routes: scan/pending/override, 404->blocked(4xx), LoginWall->blocked(login), 409 conflict & resume', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-stageB-routes-'));
    try {
        await withTempDb(async () => {
            const a1 = await upsertActorProfile({ canonicalName: '路由演员甲', gender: 'female' });
            const a2 = await upsertActorProfile({ canonicalName: '路由演员乙', gender: 'female' });
            assert.equal(a1.ok && a2.ok, true);
            if (!a1.ok || !a2.ok) return;

            await upsertWorkAndActors({ workKey: 'B-1', title: 'W1', actors: [{ name: '路由演员甲' }], metaSource: 'javbus', markMetaComplete: true });
            await upsertWorkAndActors({ workKey: 'B-2', title: 'W2', actors: [{ name: '路由演员乙' }], metaSource: 'javbus', markMetaComplete: true });

            let mode: '404' | 'login' | 'ok' = 'ok';
            const call = makeRoutes(tmpDir, async (url) => {
                if (mode === '404') throw new ParseError('HTTP 404', url, 404);
                if (mode === 'login') throw new LoginWallError('https://www.minnano-av.com', url, 'unexpected');
                if (url.includes('search_result.php')) {
                    if (url.includes(encodeURIComponent('路由演员乙'))) {
                        return {
                            status: 200,
                            url,
                            html: makeSearchHtml(`<tr><td><h2 class="ttl"><a href="actress2002.html">路由演员乙</a></h2></td></tr>`),
                        };
                    }
                    return {
                        status: 200,
                        url,
                        html: makeSearchHtml(`<tr><td><h2 class="ttl"><a href="actress2001.html">路由演员甲</a></h2></td></tr>`),
                    };
                }
                return { status: 200, url, html: makeDetailHtml(url.includes('2002') ? '路由演员乙' : '路由演员甲') };
            });

            // 1. Scan
            const scanRes = await call('POST', '/assistant/actors/profile/scan', {}, {});
            assert.equal(scanRes.status, 200);
            assert.equal(scanRes.body.data.counts.pending, 2);

            // 2. 404 -> paused blocked('4xx') with URL in message, item queued
            mode = '404';
            const start404 = await call('POST', '/assistant/jobs', {}, {
                kind: 'actor-profile-http',
                actorIds: [a1.actorId],
            });
            assert.equal(start404.status, 200);
            const jobId1 = start404.body.data.jobId as string;

            for (let i = 0; i < 40; i++) {
                const j = getJob(jobId1);
                if (j && j.status === 'paused') break;
                await new Promise((r) => setTimeout(r, 10));
            }
            const snap404 = (await call('GET', '/assistant/jobs', { id: jobId1 })).body.data.job as ActorProfileJobSnapshot;
            assert.equal(snap404.status, 'paused');
            assert.equal(snap404.message.includes('HTTP 404'), true);

            // 409 job-conflict carries jobId
            const conflict = await call('POST', '/assistant/jobs', {}, { kind: 'actor-profile-http' });
            assert.equal(conflict.status, 409);
            assert.equal(conflict.body.kind, 'job-conflict');
            assert.equal(conflict.body.jobId, jobId1);

            // Resume & succeed
            mode = 'ok';
            const resu = await call('POST', '/assistant/jobs', { id: jobId1, act: 'resume' });
            assert.equal(resu.status, 200);
            for (let i = 0; i < 40; i++) {
                const j = getJob(jobId1);
                if (j && j.status === 'done') break;
                await new Promise((r) => setTimeout(r, 10));
            }
            assert.equal(getJob(jobId1)?.status, 'done');
            assert.equal(getActorDetail(a1.actorId)?.siteRefs[0]?.externalKey, '2001');
            assert.equal(getScrapeHit(a1.actorId, 'actor_bio')?.tombstone, false);

            // Check listScrapeJobs kind filter & listScrapeJobItems kind parsing
            const actorJobs = listScrapeJobs({ kind: 'actor-profile-http' });
            assert.equal(actorJobs.length, 1);
            const items = listScrapeJobItems<ActorProfileTarget>(jobId1);
            assert.equal(items[0].target.actorId, a1.actorId);
            assert.equal(items[0].status, 'ok');

            // 3. LoginWallError -> blocked('login') pause without JavDB login window
            mode = 'login';
            const startLogin = await call('POST', '/assistant/jobs', {}, {
                kind: 'actor-profile-http',
                actorIds: [a2.actorId],
            });
            const jobId2 = startLogin.body.data.jobId as string;
            for (let i = 0; i < 40; i++) {
                const j = getJob(jobId2);
                if (j && j.status === 'paused') break;
                await new Promise((r) => setTimeout(r, 10));
            }
            assert.equal(getJob(jobId2)?.status, 'paused');

            // Cancel writes DB + single job_cancelled event
            const delRes = await call('DELETE', '/assistant/jobs', { id: jobId2 });
            assert.equal(delRes.body.data.cancelled, true);
            for (let i = 0; i < 30; i++) {
                if (getScrapeJob(jobId2)?.status === 'cancelled') break;
                await new Promise((r) => setTimeout(r, 10));
            }
            const evs = listScrapeEvents(jobId2).events.filter((e) => e.action === 'job_cancelled');
            assert.equal(evs.length, 1, 'job_cancelled event must not duplicate');

            // 4. Crash recovery & resume via resumeJobId
            mode = 'ok';
            await createScrapeJob({
                jobId: 'interrupted-actor-1',
                kind: 'actor-profile-http',
                status: 'running',
                serial: null,
                scope: 'single',
                total: 1,
                options: { actorIds: [a2.actorId] },
                items: [
                    {
                        seq: 0,
                        workKey: a2.actorId,
                        writeRel: a2.actorId,
                        target: { actorId: a2.actorId, writeRel: a2.actorId, canonicalName: '路由演员乙' },
                        status: 'running',
                    },
                ],
            });
            await recoverInterruptedScrapeJobs();
            assert.equal(getScrapeJob('interrupted-actor-1')?.status, 'interrupted');

            const resumed = await call('POST', '/assistant/jobs', {}, {
                kind: 'actor-profile-http',
                resumeJobId: 'interrupted-actor-1',
            });
            assert.equal(resumed.status, 200);
            for (let i = 0; i < 40; i++) {
                const j = getJob('interrupted-actor-1');
                if (j && j.status === 'done') break;
                await new Promise((r) => setTimeout(r, 10));
            }
            assert.equal(getJob('interrupted-actor-1')?.status, 'done');
            assert.equal(getActorDetail(a2.actorId)?.siteRefs[0]?.externalKey, '2002');
        });
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});
