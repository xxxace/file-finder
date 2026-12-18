import { SCRAPE_ETA_WORK_HINT_MS } from '../../../../../shared/contracts';
import type {
    ActorProfileOptions,
    ActorProfileOverride,
    ActorProfileRow,
    ActorProfileTarget,
    ScrapeBlockedKind,
    ScrapeEvent,
    ScrapeJobRecord,
} from '../../../../../shared/contracts';
import { getLibraryDb } from '../../../repos/libraryDb';
import {
    applyActorProfile,
    getActorDetail,
    listActorProfileCandidates,
    markScrapeTombstone,
    saveScrapeHit,
    type ApplyActorProfileInput,
    type ApplyActorProfileResult,
} from '../../../repos/libraryRepo';
import {
    appendScrapeEventsBatch,
    createScrapeJob,
    getScrapeJob,
    listScrapeEvents,
    listScrapeJobItems,
    updateScrapeJob,
    updateScrapeJobItemsBatch,
    upsertScrapeArchive,
    type AppendScrapeEventInput,
    type UpdateScrapeJobItemInput,
    type UpdateScrapeJobPatch,
    type UpsertScrapeArchiveInput,
} from '../../../repos/scrapeRepo';
import { CancelledError, sleep } from '../../browser/queue';
import {
    bumpProgress,
    createJob,
    finishJob,
    pauseJob,
    pushRow,
    type Job,
    type JobProgress,
} from '../../stores/jobs';
import { PaceState } from '../pacing';
import {
    createScrapeController,
    EVENT_FLUSH_INTERVAL_MS,
    EventBatcher,
    isUserInterrupt,
    recordScrapePersistFailure,
} from '../scrapeControl';
import {
    CloudflareChallengeError,
    HttpBlockedError,
    LoginWallError,
    ParseError,
    QualityError,
    RequestTimeoutError,
} from '../types';
import {
    fetchMinnanoActorProfile,
    MINNANO_PROVIDER_ID,
    MINNANO_RATE_POLICY,
    type MinnanoActorFetchInput,
    type MinnanoFetchFn,
    type MinnanoFetchOutcome,
    type MinnanoProviderContext,
} from './minnanoProvider';

export interface ActorJobDeps {
    now?: () => number;
    rand?: () => number;
    sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
    fetchHtml?: MinnanoFetchFn;
    fetchActorFn?: (input: MinnanoActorFetchInput, ctx: MinnanoProviderContext) => Promise<MinnanoFetchOutcome>;
    getActorDetail?: typeof getActorDetail;
    applyActorProfile?: (input: ApplyActorProfileInput) => Promise<ApplyActorProfileResult>;
    saveScrapeHit?: typeof saveScrapeHit;
    markScrapeTombstone?: typeof markScrapeTombstone;
    upsertScrapeArchive?: (input: UpsertScrapeArchiveInput) => Promise<void>;
    updateScrapeJob?: (jobId: string, patch: UpdateScrapeJobPatch) => Promise<void>;
    updateScrapeJobItemsBatch?: (items: UpdateScrapeJobItemInput[]) => Promise<void>;
    appendScrapeEventsBatch?: (events: AppendScrapeEventInput[]) => Promise<number>;
    pauseJobFn?: (jobId: string) => boolean;
    eventFlushIntervalMs?: number;
}

export interface PreparedActorTargets {
    targets: ActorProfileTarget[];
    skippedCount: number;
    message: string;
}

function buildScopeTag(opts: ActorProfileOptions): string {
    if (opts.refresh) return 'refresh';
    if (opts.retryFailed) return 'retry-failed';
    if (opts.actorIds?.length === 1) return 'single';
    return 'batch';
}

export function prepareActorProfileTargets(opts: ActorProfileOptions): PreparedActorTargets {
    const limit = opts.limit === undefined ? 30 : Math.max(0, Number(opts.limit));
    const searchWordsMap = opts.searchWords ?? {};

    if (opts.actorIds?.length) {
        const conn = getLibraryDb();
        const targets: ActorProfileTarget[] = [];
        for (const rawId of opts.actorIds) {
            const actorId = (rawId || '').trim();
            if (!actorId) continue;
            const row = conn
                .prepare('SELECT actor_id, canonical_name FROM actors WHERE actor_id = ?')
                .get(actorId) as { actor_id: string; canonical_name: string } | undefined;
            if (!row) continue;
            const customWord = (
                searchWordsMap[actorId] ??
                (opts.actorIds.length === 1 ? opts.searchWord : undefined) ??
                ''
            ).trim();
            targets.push({
                actorId: row.actor_id,
                writeRel: row.actor_id,
                canonicalName: row.canonical_name,
                ...(customWord ? { searchWord: customWord } : {}),
            });
        }
        return {
            targets,
            skippedCount: 0,
            message: targets.length ? '' : '未找到指定的演员',
        };
    }

    const scan = listActorProfileCandidates({
        includeDone: Boolean(opts.refresh),
        includeTombstone: Boolean(opts.retryFailed),
        missingFields: opts.missingFields,
    });

    let picked = scan.candidates;
    if (opts.refresh) {
        picked = picked.filter((c) => Boolean(c.minnanoId));
    } else if (opts.retryFailed) {
        picked = picked.filter((c) => c.bucket === 'tombstone');
        if (opts.retrySubtype) {
            picked = picked.filter(
                (c) => (c.tombstoneReason ?? 'not_found') === opts.retrySubtype,
            );
        }
    } else {
        picked = picked.filter((c) => c.bucket === 'pending');
    }

    const limited = limit > 0 ? picked.slice(0, limit) : picked;
    const targets: ActorProfileTarget[] = limited.map((c) => {
        const customWord = (searchWordsMap[c.actorId] ?? '').trim();
        return {
            actorId: c.actorId,
            writeRel: c.actorId,
            canonicalName: c.canonicalName,
            ...(customWord ? { searchWord: customWord } : {}),
        };
    });

    return {
        targets,
        skippedCount: Math.max(0, picked.length - targets.length),
        message: targets.length ? '' : '没有符合条件的待补资料演员',
    };
}

export interface PreparedActorResumePlan {
    dbJob: ScrapeJobRecord<ActorProfileOptions>;
    restoredRows: ActorProfileRow[];
    restoredProgress: JobProgress;
    restoredEvents: ScrapeEvent[];
    pendingTargets: ActorProfileTarget[];
}

export function prepareResumeActorProfileJob(resumeJobId: string): PreparedActorResumePlan | null {
    const raw = getScrapeJob(resumeJobId);
    if (!raw || raw.kind !== 'actor-profile-http' || raw.status !== 'interrupted') {
        return null;
    }
    const dbJob = raw as unknown as ScrapeJobRecord<ActorProfileOptions>;
    const items = listScrapeJobItems<ActorProfileTarget, ActorProfileRow>(resumeJobId);

    const restoredRows: ActorProfileRow[] = [];
    const pendingTargets: ActorProfileTarget[] = [];
    let hits = 0;
    let misses = 0;
    let blocked = 0;
    let processed = 0;

    for (const item of items) {
        if (item.status === 'queued' || item.status === 'running') {
            pendingTargets.push(item.target);
            continue;
        }
        if (item.row) restoredRows.push(item.row);
        processed += 1;
        if (item.status === 'ok') hits += 1;
        else if (item.status === 'blocked') blocked += 1;
        else misses += 1;
    }

    const eventsRes = listScrapeEvents(resumeJobId, { limit: 500, tail: true });
    const restoredEvents: ScrapeEvent[] = eventsRes.events.map((e) => ({
        ts: e.ts,
        level: e.level,
        scope: e.scope,
        action: e.action,
        ...(e.workKey !== undefined ? { workKey: e.workKey } : {}),
        ...(e.data !== undefined ? { data: e.data } : {}),
    }));

    return {
        dbJob,
        restoredRows,
        restoredProgress: {
            total: dbJob.total,
            processed,
            hits,
            misses,
            blocked,
            current: '',
        },
        restoredEvents,
        pendingTargets,
    };
}

function classifyActorBlockError(err: unknown): {
    isHardBlock: boolean;
    blockedKind: ScrapeBlockedKind | null;
    message: string;
    blockedUrl?: string;
} {
    if (err instanceof LoginWallError) {
        return {
            isHardBlock: true,
            blockedKind: 'login',
            message: '意外遇到登录拦截，已暂停任务',
            blockedUrl: err.url,
        };
    }
    if (err instanceof CloudflareChallengeError) {
        return {
            isHardBlock: true,
            blockedKind: 'cf',
            message: 'minnano 触发 Cloudflare 验证，请在弹出的 Chrome 窗口完成后点继续',
            blockedUrl: err.url,
        };
    }
    if (err instanceof HttpBlockedError) {
        if (err.status === 401) {
            return {
                isHardBlock: true,
                blockedKind: '4xx',
                message: `HTTP 401 未授权（${err.url}），已暂停`,
                blockedUrl: err.url,
            };
        }
        if (err.blockedKind === 'tls') {
            return {
                isHardBlock: true,
                blockedKind: 'tls',
                message: `连接/TLS 连续 3 次失败，请检查代理后继续（${err.message}）`,
                blockedUrl: err.url,
            };
        }
        if (err.blockedKind === '429') {
            return {
                isHardBlock: true,
                blockedKind: '429',
                message: '连续触发 429 限速，已暂停，请稍后继续',
                blockedUrl: err.url,
            };
        }
        return {
            isHardBlock: true,
            blockedKind: err.blockedKind,
            message: `站点拦截 HTTP ${err.status}（${err.url}），已暂停`,
            blockedUrl: err.url,
        };
    }
    if (err instanceof ParseError && (err.httpStatus ?? 0) >= 400) {
        const urlHint = err.url ? `（${err.url}）` : '';
        return {
            isHardBlock: true,
            blockedKind: '4xx',
            message: `请求返回 HTTP ${err.httpStatus}${urlHint}，请检查链接或稍后继续`,
            blockedUrl: err.url || undefined,
        };
    }
    if (err instanceof RequestTimeoutError) {
        return {
            isHardBlock: true,
            blockedKind: 'tls',
            message: `连续 3 次请求超时，请检查代理设置后继续（${err.url}）`,
            blockedUrl: err.url,
        };
    }
    if (err instanceof ParseError || err instanceof QualityError) {
        return {
            isHardBlock: false,
            blockedKind: null,
            message: err instanceof QualityError ? '抓取字段不足 2 项（empty_parse）' : `页面结构异常：${err.message}`,
        };
    }
    // 其余未归类的传输错误（如 fetch failed / ERR_PROXY_CONNECTION_FAILED）经 3 次重试后同样停批保护
    const msg = err instanceof Error ? err.message : String(err ?? 'network error');
    return {
        isHardBlock: true,
        blockedKind: 'tls',
        message: `网络/代理连接连续 3 次失败，请检查代理后继续（${msg}）`,
    };
}

function buildActorSummaryMessage(job: Job<ActorProfileRow>): string {
    const { total, hits, misses } = job.progress;
    if (job.cancelled) {
        return `已终止：${total} 位演员里成功 ${hits} · 未命中/异常 ${misses}`;
    }
    return `完成：${total} 位演员里成功 ${hits} · 未命中/异常 ${misses}`;
}

export async function runActorProfileQueue(options: {
    job: Job<ActorProfileRow>;
    targets: ActorProfileTarget[];
    jobOptions: ActorProfileOptions;
    paceState?: PaceState;
    deps?: ActorJobDeps;
}): Promise<void> {
    const { job, targets, jobOptions } = options;
    const deps = options.deps ?? {};
    const nowFn = deps.now ?? Date.now;
    const randFn = deps.rand ?? Math.random;
    const sleepFn = deps.sleep ?? sleep;
    const getDetailFn = deps.getActorDetail ?? getActorDetail;
    const applyProfileFn = deps.applyActorProfile ?? applyActorProfile;
    const saveHitFn = deps.saveScrapeHit ?? saveScrapeHit;
    const markTombstoneFn = deps.markScrapeTombstone ?? markScrapeTombstone;
    const upsertArchiveFn = deps.upsertScrapeArchive ?? upsertScrapeArchive;
    const updateJobFn = deps.updateScrapeJob ?? updateScrapeJob;
    const updateItemsFn = deps.updateScrapeJobItemsBatch ?? updateScrapeJobItemsBatch;
    const pauseJobFn = deps.pauseJobFn ?? pauseJob;
    const fetchActorFn = deps.fetchActorFn ?? fetchMinnanoActorProfile;

    const paceState = options.paceState ?? new PaceState(MINNANO_RATE_POLICY, randFn);
    const eventBatcher = new EventBatcher<ActorProfileRow>(
        job,
        deps.appendScrapeEventsBatch ?? appendScrapeEventsBatch,
        deps.eventFlushIntervalMs ?? EVENT_FLUSH_INTERVAL_MS,
    );
    const { syncJobCounters, waitUntil, waitCooldown, waitNextRequest } = createScrapeController({
        job,
        paceState,
        nowFn,
        sleepFn,
        updateJobFn,
    });

    const emit = (ev: Omit<ScrapeEvent, 'ts'> & { ts?: number }) => eventBatcher.push(ev);

    const onPersistErr = (op: string) => (err: unknown) => {
        recordScrapePersistFailure(job, op, err);
    };

    const markTargetQueued = async (t: ActorProfileTarget) => {
        await updateItemsFn([
            { jobId: job.id, writeRel: t.writeRel, status: 'queued' },
        ]).catch(onPersistErr('actorQueued'));
    };

    const queue = [...targets];

    emit({
        level: 'info',
        scope: 'job',
        action: 'job_started',
        data: {
            total: targets.length,
            refresh: Boolean(jobOptions.refresh),
            retryFailed: Boolean(jobOptions.retryFailed),
        },
    });

    try {
        while (queue.length) {
            await job.gate.wait();
            if (job.cancelled) break;

            const target = queue.shift()!;
            job.inflight.push(target.writeRel);
            bumpProgress(job, { current: target.canonicalName });

            try {
                await updateItemsFn([
                    { jobId: job.id, writeRel: target.writeRel, status: 'running' },
                ]).catch(onPersistErr('actorRunning'));

                let detail: ReturnType<typeof getActorDetail> = null;
                try {
                    detail = getDetailFn(target.actorId);
                } catch {
                    detail = null;
                }
                const override: ActorProfileOverride | null = detail?.override ?? null;
                const refMinnanoId =
                    detail?.siteRefs.find((r) => r.siteId === MINNANO_PROVIDER_ID)?.externalKey ?? null;
                const canonicalName = detail?.canonicalName || target.canonicalName;

                const ctx: MinnanoProviderContext = {
                    getSignal: () => job.controller.signal,
                    isPausedOrCancelled: () => job.cancelled || job.status === 'paused',
                    waitBeforeRequest: async (boundary) => {
                        await waitCooldown();
                        await waitNextRequest(boundary, MINNANO_RATE_POLICY.detailGapMs);
                    },
                    waitCooldown: async (ms) => {
                        const until = nowFn() + ms;
                        paceState.cooldownUntil = until;
                        job.cooldownUntil = until;
                        job.paceKind = 'cooldown';
                        await syncJobCounters();
                        await waitCooldown();
                        await syncJobCounters();
                    },
                    waitRetryBackoff: async (ms) => {
                        await waitUntil(nowFn() + ms);
                    },
                    noteResponseDone: () => {
                        paceState.noteResponseDone(nowFn());
                    },
                    emitEvent: (ev) => emit({ workKey: target.actorId, ...ev }),
                    fetchHtml: deps.fetchHtml,
                };

                let outcome: MinnanoFetchOutcome;
                try {
                    outcome = await fetchActorFn(
                        {
                            actorId: target.actorId,
                            canonicalName,
                            override,
                            requestSearchWord: target.searchWord,
                            refMinnanoId,
                            refresh: Boolean(jobOptions.refresh),
                        },
                        ctx,
                    );
                } catch (err) {
                    if (isUserInterrupt(err, job)) {
                        if (job.cancelled) {
                            await markTargetQueued(target);
                            throw new CancelledError();
                        }
                        queue.unshift(target);
                        await markTargetQueued(target);
                        await syncJobCounters({ status: 'paused' });
                        await eventBatcher.flush();
                        continue;
                    }

                    const cls = classifyActorBlockError(err);
                    if (cls.isHardBlock) {
                        queue.unshift(target);
                        await markTargetQueued(target);
                        pauseJobFn(job.id);
                        job.message = cls.message;
                        paceState.cooldownUntil = 0;
                        paceState.nextPaceAt = 0;
                        paceState.paceKind = null;
                        job.cooldownUntil = null;
                        job.nextPaceAt = null;
                        job.paceKind = null;
                        emit({
                            level: 'warn',
                            scope: 'http',
                            action: 'actor_blocked_pause',
                            workKey: target.actorId,
                            data: {
                                blockedKind: cls.blockedKind,
                                message: cls.message,
                                blockedUrl: cls.blockedUrl,
                            },
                        });
                        await syncJobCounters({ status: 'paused', message: cls.message });
                        await eventBatcher.flush();
                        continue;
                    }

                    const isQuality = err instanceof QualityError;
                    const reason = isQuality ? 'quality' : 'parse';
                    const errorDetail = isQuality ? 'empty_parse' : err instanceof Error ? err.message : String(err);
                    const row: ActorProfileRow = {
                        writeRel: target.writeRel,
                        actorId: target.actorId,
                        canonicalName,
                        query: target.searchWord || canonicalName,
                        searchWord: target.searchWord || canonicalName,
                        workKey: target.actorId,
                        status: 'error',
                        hitSite: null,
                        route: 'minnano-http',
                        minnanoId: null,
                        minnanoName: null,
                        filledCount: 0,
                        message: cls.message,
                        persistedAt: null,
                        reason,
                        durations: { searchMs: 0, detailMs: null, totalMs: 0 },
                        hitCache: false,
                        errorDetail,
                    };
                    pushRow(job, row);
                    bumpProgress(job, {
                        processed: job.progress.processed + 1,
                        misses: job.progress.misses + 1,
                    });
                    await updateItemsFn([
                        {
                            jobId: job.id,
                            writeRel: target.writeRel,
                            status: 'error',
                            reason,
                            errorDetail,
                            attemptsDelta: 1,
                            row,
                        },
                    ]).catch(onPersistErr('actorParseFail'));
                    await syncJobCounters();
                    emit({
                        level: 'warn',
                        scope: 'parse',
                        action: isQuality ? 'actor_quality_fail' : 'actor_parse_fail',
                        workKey: target.actorId,
                        data: { errorDetail },
                    });
                    continue;
                }

                // ── 成功抓取详情 → 落库 + 归档 + 记 hit ──
                if (outcome.ok) {
                    let applyRes: ApplyActorProfileResult;
                    try {
                        applyRes = await applyProfileFn({
                            actorId: target.actorId,
                            minnanoId: outcome.minnanoId,
                            profile: outcome.profile,
                            providerId: MINNANO_PROVIDER_ID,
                        });
                    } catch (err) {
                        const msg = err instanceof Error ? err.message : String(err);
                        const row: ActorProfileRow = {
                            writeRel: target.writeRel,
                            actorId: target.actorId,
                            canonicalName,
                            query: outcome.searchWord || canonicalName,
                            searchWord: outcome.searchWord || canonicalName,
                            workKey: target.actorId,
                            status: 'error',
                            hitSite: null,
                            route: 'minnano-http',
                            minnanoId: outcome.minnanoId,
                            minnanoName: outcome.profile.minnano_name,
                            filledCount: outcome.filledCount,
                            matchedBy: outcome.matchedBy,
                            message: `写库失败：${msg}`,
                            persistedAt: null,
                            reason: 'error',
                            durations: outcome.durations,
                            hitCache: false,
                            errorDetail: msg,
                        };
                        pushRow(job, row);
                        bumpProgress(job, {
                            processed: job.progress.processed + 1,
                            misses: job.progress.misses + 1,
                        });
                        await updateItemsFn([
                            {
                                jobId: job.id,
                                writeRel: target.writeRel,
                                status: 'error',
                                reason: 'error',
                                errorDetail: msg,
                                attemptsDelta: 1,
                                row,
                            },
                        ]).catch(onPersistErr('actorApplyFail'));
                        await syncJobCounters();
                        continue;
                    }

                    if (!applyRes.ok || applyRes.refConflict) {
                        const detailTag = applyRes.refConflict ? 'ref_conflict' : (applyRes.conflicts[0] || 'write_failed');
                        const row: ActorProfileRow = {
                            writeRel: target.writeRel,
                            actorId: target.actorId,
                            canonicalName,
                            query: outcome.searchWord || canonicalName,
                            searchWord: outcome.searchWord || canonicalName,
                            workKey: target.actorId,
                            status: 'error',
                            hitSite: null,
                            route: 'minnano-http',
                            minnanoId: outcome.minnanoId,
                            minnanoName: outcome.profile.minnano_name,
                            filledCount: outcome.filledCount,
                            matchedBy: outcome.matchedBy,
                            matchSubtype: applyRes.refConflict ? 'ref_conflict' : undefined,
                            message: applyRes.refConflict
                                ? `站点 ID ${outcome.minnanoId} 已被另一演员占用，待合并`
                                : `写库失败：${detailTag}`,
                            persistedAt: null,
                            reason: 'error',
                            durations: outcome.durations,
                            hitCache: false,
                            errorDetail: detailTag,
                        };
                        pushRow(job, row);
                        bumpProgress(job, {
                            processed: job.progress.processed + 1,
                            misses: job.progress.misses + 1,
                        });
                        await updateItemsFn([
                            {
                                jobId: job.id,
                                writeRel: target.writeRel,
                                status: 'error',
                                reason: 'error',
                                errorDetail: detailTag,
                                attemptsDelta: 1,
                                row,
                            },
                        ]).catch(onPersistErr('actorConflict'));
                        await syncJobCounters();
                        emit({
                            level: 'warn',
                            scope: 'db',
                            action: 'actor_ref_conflict',
                            workKey: target.actorId,
                            data: {
                                minnanoId: outcome.minnanoId,
                                occupiedByActorId: applyRes.occupiedByActorId,
                            },
                        });
                        continue;
                    }

                    await upsertArchiveFn({
                        workKey: target.actorId,
                        providerId: MINNANO_PROVIDER_ID,
                        raw: outcome.profile,
                        durations: outcome.durations,
                    }).catch(onPersistErr('actorUpsertArchive'));

                    await saveHitFn({
                        workKey: target.actorId,
                        fieldKind: 'actor_bio',
                        hitSite: MINNANO_PROVIDER_ID,
                        payload: {
                            minnanoId: outcome.minnanoId,
                            minnanoName: outcome.profile.minnano_name,
                            filledCount: applyRes.filledCount,
                            matchedBy: outcome.matchedBy,
                        },
                    }).catch(onPersistErr('actorSaveHit'));

                    const persistedAt = nowFn();
                    const row: ActorProfileRow = {
                        writeRel: target.writeRel,
                        actorId: target.actorId,
                        canonicalName,
                        query: outcome.searchWord || canonicalName,
                        searchWord: outcome.searchWord || canonicalName,
                        workKey: target.actorId,
                        status: 'ok',
                        hitSite: MINNANO_PROVIDER_ID,
                        route: 'minnano-http',
                        minnanoId: outcome.minnanoId,
                        minnanoName: outcome.profile.minnano_name,
                        filledCount: applyRes.filledCount,
                        matchedBy: outcome.matchedBy,
                        matchSubtype: outcome.matchedBy,
                        candidates: outcome.candidates,
                        equalNames: outcome.equalNames,
                        containsNames: outcome.containsNames,
                        aliasConflicts: applyRes.aliasConflicts,
                        dupIds: applyRes.dupIds,
                        persistedAt,
                        reason: 'ok',
                        durations: outcome.durations,
                        hitCache: false,
                    };
                    pushRow(job, row);
                    bumpProgress(job, {
                        processed: job.progress.processed + 1,
                        hits: job.progress.hits + 1,
                    });
                    await updateItemsFn([
                        {
                            jobId: job.id,
                            writeRel: target.writeRel,
                            status: 'ok',
                            reason: 'ok',
                            hitSite: MINNANO_PROVIDER_ID,
                            attemptsDelta: 1,
                            row,
                        },
                    ]).catch(onPersistErr('actorSuccess'));
                    await syncJobCounters();
                    emit({
                        level: 'info',
                        scope: 'work',
                        action: 'actor_profile_ok',
                        workKey: target.actorId,
                        data: {
                            minnanoId: outcome.minnanoId,
                            matchedBy: outcome.matchedBy,
                            filledCount: applyRes.filledCount,
                            aliasConflicts: applyRes.aliasConflicts,
                            dupIds: applyRes.dupIds,
                        },
                    });
                    continue;
                }

                // ── 未匹配 / 歧义 → 写墓碑留候选 ──
                await markTombstoneFn(target.actorId, 'actor_bio', {
                    hitSite: MINNANO_PROVIDER_ID,
                    payload: {
                        reason: outcome.terminalReason,
                        subtype: outcome.subtype,
                        searchWord: outcome.searchWord,
                        candidates: outcome.candidates,
                    },
                }).catch(onPersistErr('actorTombstone'));

                const row: ActorProfileRow = {
                    writeRel: target.writeRel,
                    actorId: target.actorId,
                    canonicalName,
                    query: outcome.searchWord || canonicalName,
                    searchWord: outcome.searchWord || canonicalName,
                    workKey: target.actorId,
                    status: 'no-match',
                    hitSite: null,
                    route: 'minnano-http',
                    minnanoId: null,
                    minnanoName: null,
                    filledCount: 0,
                    matchSubtype: outcome.subtype,
                    candidates: outcome.candidates,
                    equalNames: outcome.equalNames,
                    containsNames: outcome.containsNames,
                    message:
                        outcome.terminalReason === 'not_found'
                            ? '站点无匹配候选'
                            : `待人工确认（${outcome.subtype}，候选 ${outcome.candidates.length}）`,
                    persistedAt: null,
                    reason: outcome.terminalReason,
                    durations: outcome.durations,
                    hitCache: false,
                };
                pushRow(job, row);
                bumpProgress(job, {
                    processed: job.progress.processed + 1,
                    misses: job.progress.misses + 1,
                });
                await updateItemsFn([
                    {
                        jobId: job.id,
                        writeRel: target.writeRel,
                        status: 'no-match',
                        reason: outcome.terminalReason,
                        attemptsDelta: 1,
                        row,
                    },
                ]).catch(onPersistErr('actorNoMatch'));
                await syncJobCounters();
                emit({
                    level: 'info',
                    scope: 'work',
                    action: 'actor_profile_no_match',
                    workKey: target.actorId,
                    data: {
                        reason: outcome.terminalReason,
                        subtype: outcome.subtype,
                        searchWord: outcome.searchWord,
                        candidateCount: outcome.candidates.length,
                        equalNames: outcome.equalNames,
                        containsNames: outcome.containsNames,
                    },
                });
            } finally {
                job.inflight = job.inflight.filter((w) => w !== target.writeRel);
            }
        }

        const finalStatus = job.cancelled ? 'cancelled' : 'done';
        const msg = buildActorSummaryMessage(job);
        paceState.cooldownUntil = 0;
        paceState.nextPaceAt = 0;
        paceState.nextBucketAt = 0;
        paceState.paceKind = null;
        job.cooldownUntil = null;
        job.nextPaceAt = null;
        job.paceKind = null;
        finishJob(job, finalStatus, msg);
        await syncJobCounters({ status: finalStatus, message: msg, endedAt: job.endedAt ?? nowFn() });
        if (finalStatus !== 'cancelled' || !job.cancelEventEmitted) {
            if (finalStatus === 'cancelled') job.cancelEventEmitted = true;
            emit({
                level: 'info',
                scope: 'job',
                action: finalStatus === 'cancelled' ? 'job_cancelled' : 'job_done',
                data: { ...job.progress },
            });
        }
    } catch (err) {
        if (job.cancelled || err instanceof CancelledError) {
            const msg = buildActorSummaryMessage(job);
            finishJob(job, 'cancelled', msg);
            await syncJobCounters({ status: 'cancelled', message: msg, endedAt: job.endedAt ?? nowFn() });
            if (!job.cancelEventEmitted) {
                job.cancelEventEmitted = true;
                emit({
                    level: 'info',
                    scope: 'job',
                    action: 'job_cancelled',
                    data: { ...job.progress },
                });
            }
        } else {
            const msg = err instanceof Error ? err.message : String(err);
            finishJob(job, 'error', msg);
            await syncJobCounters({ status: 'error', message: msg, endedAt: job.endedAt ?? nowFn() });
            emit({
                level: 'error',
                scope: 'job',
                action: 'job_error',
                data: { error: msg },
            });
        }
    } finally {
        await eventBatcher.flush();
    }
}

export async function launchFreshActorProfileJob(input: {
    targets: ActorProfileTarget[];
    options: ActorProfileOptions;
    deps?: ActorJobDeps;
    onQueueDone?: (job: Job<ActorProfileRow>) => void;
}): Promise<Job<ActorProfileRow>> {
    const job = createJob<ActorProfileRow>('actor-profile-http', input.targets.length);
    try {
        const paceState = new PaceState(MINNANO_RATE_POLICY, input.deps?.rand);
        await createScrapeJob({
            jobId: job.id,
            kind: 'actor-profile-http',
            serial: null,
            scope: buildScopeTag(input.options),
            total: input.targets.length,
            options: input.options,
            items: input.targets.map((t, seq) => ({
                seq,
                workKey: t.actorId,
                writeRel: t.writeRel,
                target: t,
            })),
        });

        void runActorProfileQueue({
            job,
            targets: input.targets,
            jobOptions: input.options,
            paceState,
            deps: input.deps,
        }).finally(() => {
            input.onQueueDone?.(job);
        });
    } catch (err) {
        finishJob(job, 'error', err instanceof Error ? err.message : String(err));
        throw err;
    }
    return job;
}

export async function launchResumedActorProfileJob(
    plan: PreparedActorResumePlan,
    opts?: {
        deps?: ActorJobDeps;
        onQueueDone?: (job: Job<ActorProfileRow>) => void;
    },
): Promise<Job<ActorProfileRow>> {
    const { dbJob, restoredRows, restoredProgress, restoredEvents, pendingTargets } = plan;
    const job = createJob<ActorProfileRow>('actor-profile-http', dbJob.total, {
        id: dbJob.jobId,
        rows: restoredRows,
        progress: restoredProgress,
        events: restoredEvents,
    });
    if (restoredProgress.processed > 0) {
        job.startedAt = Date.now() - restoredProgress.processed * SCRAPE_ETA_WORK_HINT_MS;
    }
    try {
        const paceState = new PaceState(MINNANO_RATE_POLICY, opts?.deps?.rand);
        paceState.cooldownUntil = dbJob.cooldownUntil ?? 0;
        paceState.nextPaceAt = dbJob.nextPaceAt ?? 0;
        paceState.netIdx = dbJob.netIdx ?? 0;
        paceState.consecutiveBlocks = dbJob.consecutiveBlocks ?? 0;
        paceState.consecutiveTransient = dbJob.consecutiveTransient ?? 0;

        await updateScrapeJob(dbJob.jobId, {
            status: 'running',
            endedAt: null,
            message: null,
        });

        void runActorProfileQueue({
            job,
            targets: pendingTargets,
            jobOptions: dbJob.options ?? {},
            paceState,
            deps: opts?.deps,
        }).finally(() => {
            opts?.onQueueDone?.(job);
        });
    } catch (err) {
        finishJob(job, 'error', err instanceof Error ? err.message : String(err));
        throw err;
    }
    return job;
}
