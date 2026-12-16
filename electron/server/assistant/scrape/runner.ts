import { session, type Session } from 'electron';
import type {
    MetadataHttpRow,
    MetadataHttpTarget,
    ScrapeBlockedKind,
    ScrapeEvent,
    ScrapeFailureReason,
} from '../../../../shared/contracts';
import {
    getScrapeHit,
    getWorkDetail,
    markScrapeTombstone,
    saveScrapeHit,
    upsertWorkAndActors,
    type ScrapeHitRecord,
    type WorkDetail,
    type WorkMetadataInput,
} from '../../repos/libraryRepo';
import {
    appendScrapeEventsBatch,
    updateScrapeJob,
    updateScrapeJobItemsBatch,
    upsertScrapeArchive,
    type AppendScrapeEventInput,
    type UpdateScrapeJobItemInput,
    type UpdateScrapeJobPatch,
    type UpsertScrapeArchiveInput,
} from '../../repos/scrapeRepo';
import { CancelledError, sleep } from '../browser/queue';
import { PARTITION } from '../browser/siteFetch';
import { parseTitle } from '../lib/match';
import {
    bumpProgress,
    finishJob,
    pauseJob,
    pushJobEvent,
    pushRow,
    type Job,
} from '../stores/jobs';
import { metadataReady } from '../stores/rules';
import {
    clearLoginWallTracker,
    getLoginWallTracker,
    handleLoginWall,
    LoginWallTracker,
    type HandleLoginWallDeps,
    type HandleLoginWallResult,
} from './loginWindow';
import { isFullWork, mergeDrafts, toMergedWorkInput, type MergedWorkDraft } from './merge';
import { normalizeCachedMetadata } from './normalize';
import { DEFAULT_JAVDB_RATE_POLICY, PaceState } from './pacing';
import {
    CloudflareChallengeError,
    HttpBlockedError,
    LoginWallError,
    ParseError,
    QualityError,
    RequestTimeoutError,
    UserCancelledError,
    type ClassifiedFailure,
    type ScrapeContext,
    type ScrapeProvider,
    type WorkDraft,
    type WorkGroup,
} from './types';

const EVENT_BATCH_SIZE = 50;
const EVENT_FLUSH_INTERVAL_MS = 1_000;

export class EventBatcher {
    private readonly job: Job<MetadataHttpRow>;
    private readonly appendFn: (events: AppendScrapeEventInput[]) => Promise<number>;
    private readonly flushIntervalMs: number;
    private pending: AppendScrapeEventInput[] = [];
    private timer: ReturnType<typeof setTimeout> | null = null;
    private flushChain: Promise<void> = Promise.resolve();

    constructor(
        job: Job<MetadataHttpRow>,
        appendFn: (events: AppendScrapeEventInput[]) => Promise<number> = appendScrapeEventsBatch,
        flushIntervalMs = EVENT_FLUSH_INTERVAL_MS,
    ) {
        this.job = job;
        this.appendFn = appendFn;
        this.flushIntervalMs = flushIntervalMs;
    }

    push(ev: Omit<ScrapeEvent, 'ts'> & { ts?: number }): void {
        const full: ScrapeEvent = {
            ts: ev.ts ?? Date.now(),
            level: ev.level,
            scope: ev.scope,
            action: ev.action,
            ...(ev.workKey !== undefined ? { workKey: ev.workKey } : {}),
            ...(ev.data !== undefined ? { data: ev.data } : {}),
        };
        pushJobEvent(this.job, full);
        this.pending.push({ ...full, jobId: this.job.id });

        if (this.pending.length >= EVENT_BATCH_SIZE) {
            void this.flush();
        } else if (!this.timer) {
            this.timer = setTimeout(() => {
                this.timer = null;
                void this.flush();
            }, this.flushIntervalMs);
            if (typeof (this.timer as { unref?: () => void }).unref === 'function') {
                (this.timer as { unref: () => void }).unref();
            }
        }
    }

    flush(): Promise<void> {
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        if (!this.pending.length) {
            return this.flushChain;
        }
        const batch = this.pending.splice(0, this.pending.length);
        this.flushChain = this.flushChain
            .then(async () => {
                await this.appendFn(batch);
            })
            .catch(() => {
                // 事件落盘失败不能拖垮主抓取队列
            });
        return this.flushChain;
    }
}

export function isUserInterrupt(err: unknown, job: Pick<Job, 'cancelled' | 'status'>): boolean {
    if (err instanceof CancelledError || err instanceof UserCancelledError) return true;
    return job.cancelled || job.status === 'paused';
}

export function classifyFinalFailure(err: unknown): ClassifiedFailure {
    if (err instanceof LoginWallError) {
        return {
            status: 'blocked',
            reason: 'blocked',
            blockedKind: 'login',
            message: '站点要求登录',
            errorDetail: err.message,
        };
    }
    if (err instanceof CloudflareChallengeError) {
        return {
            status: 'blocked',
            reason: 'blocked',
            blockedKind: 'cf',
            message: '站点触发安全验证拦截',
            errorDetail: err.message,
        };
    }
    if (err instanceof HttpBlockedError) {
        if (err.blockedKind === 'tls') {
            return {
                status: 'error',
                reason: 'error',
                blockedKind: null,
                message: '连接异常（TLS）',
                errorDetail: err.message,
            };
        }
        return {
            status: 'blocked',
            reason: 'blocked',
            blockedKind: err.blockedKind,
            message: `站点拦截（${err.blockedKind}）`,
            errorDetail: err.message,
        };
    }
    if (err instanceof ParseError) {
        const httpMatch = /^HTTP \d+$/.test(err.message);
        return {
            status: 'error',
            reason: 'parse',
            blockedKind: null,
            message: httpMatch ? `请求返回 ${err.message}` : '页面结构解析失败',
            errorDetail: err.message,
        };
    }
    if (err instanceof QualityError) {
        return {
            status: 'error',
            reason: 'quality',
            blockedKind: null,
            message: '抓取字段未达最低可用标准',
            errorDetail: err.message,
        };
    }
    if (err instanceof RequestTimeoutError) {
        return {
            status: 'error',
            reason: 'error',
            blockedKind: null,
            message: '请求超时',
            errorDetail: err.message,
        };
    }
    const msg = err instanceof Error ? err.message : String(err ?? 'unknown error');
    return {
        status: 'error',
        reason: 'error',
        blockedKind: null,
        message: msg || '抓取失败',
        errorDetail: msg,
    };
}

export interface ScrapeRunnerDeps {
    now?: () => number;
    rand?: () => number;
    sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
    getSession?: () => Session | null;
    getWorkDetail?: (workKey: string) => WorkDetail | null;
    upsertWorkAndActors?: (input: WorkMetadataInput) => Promise<void>;
    getScrapeHit?: (workKey: string, fieldKind?: 'cover' | 'metadata') => ScrapeHitRecord | null;
    saveScrapeHit?: (hit: {
        workKey: string;
        fieldKind?: 'cover' | 'metadata';
        hitSite: string;
        coverUrl?: string | null;
        payload?: unknown;
    }) => Promise<void>;
    markScrapeTombstone?: (workKey: string, fieldKind?: 'cover' | 'metadata') => Promise<void>;
    upsertScrapeArchive?: (input: UpsertScrapeArchiveInput) => Promise<void>;
    updateScrapeJob?: (jobId: string, patch: UpdateScrapeJobPatch) => Promise<void>;
    updateScrapeJobItemsBatch?: (items: UpdateScrapeJobItemInput[]) => Promise<void>;
    appendScrapeEventsBatch?: (events: AppendScrapeEventInput[]) => Promise<number>;
    pauseJobFn?: (jobId: string) => boolean;
    handleLoginWallFn?: (
        job: Job<MetadataHttpRow>,
        err: LoginWallError,
        tracker: LoginWallTracker,
        deps: HandleLoginWallDeps,
    ) => Promise<HandleLoginWallResult>;
    loginWallDeps?: HandleLoginWallDeps;
    providerWeights?: Record<string, number>;
    eventFlushIntervalMs?: number;
}

export interface RunScrapeQueueOptions {
    job: Job<MetadataHttpRow>;
    targets: MetadataHttpTarget[];
    providers: readonly ScrapeProvider[];
    force?: boolean;
    includePartial?: boolean;
    paceState?: PaceState;
    deps?: ScrapeRunnerDeps;
}

function removeInflight(job: Job<MetadataHttpRow>, rels: readonly string[]): void {
    if (!rels.length || !job.inflight.length) return;
    const drop = new Set(rels);
    job.inflight = job.inflight.filter((r) => !drop.has(r));
}

function targetKindForRow(kind: MetadataHttpTarget['kind']): MetadataHttpRow['kind'] {
    if (kind === 'dir' || kind === 'file' || kind === 'cover') return kind;
    return undefined;
}

function resolveTargetWorkKey(target: MetadataHttpTarget): string {
    const q = (target.query ?? '').trim();
    if (q) return q;
    return parseTitle(target.name).id.trim();
}

function buildSummaryMessage(job: Job<MetadataHttpRow>): string {
    const { total, hits, misses, blocked } = job.progress;
    if (job.cancelled) {
        return `已终止：${total} 部里成功 ${hits} · 未命中 ${misses} · 被拦 ${blocked}`;
    }
    return `完成：${total} 部里成功 ${hits} · 未命中 ${misses} · 被拦 ${blocked}`;
}

export async function runScrapeQueue(options: RunScrapeQueueOptions): Promise<void> {
    const { job, targets, providers } = options;
    const force = Boolean(options.force);
    const includePartial = Boolean(options.includePartial);
    const deps = options.deps ?? {};

    const nowFn = deps.now ?? Date.now;
    const randFn = deps.rand ?? Math.random;
    const sleepFn = deps.sleep ?? sleep;
    const getWorkDetailFn = deps.getWorkDetail ?? getWorkDetail;
    const upsertWorkFn = deps.upsertWorkAndActors ?? upsertWorkAndActors;
    const getHitFn = deps.getScrapeHit ?? getScrapeHit;
    const saveHitFn = deps.saveScrapeHit ?? saveScrapeHit;
    const markTombstoneFn = deps.markScrapeTombstone ?? markScrapeTombstone;
    const upsertArchiveFn = deps.upsertScrapeArchive ?? upsertScrapeArchive;
    const updateJobFn = deps.updateScrapeJob ?? updateScrapeJob;
    const updateItemsFn = deps.updateScrapeJobItemsBatch ?? updateScrapeJobItemsBatch;
    const pauseJobFn = deps.pauseJobFn ?? pauseJob;
    const handleLoginWallFn = deps.handleLoginWallFn ?? handleLoginWall;

    const paceState =
        options.paceState ??
        new PaceState(providers[0]?.ratePolicy ?? DEFAULT_JAVDB_RATE_POLICY, randFn);
    const loginTracker = getLoginWallTracker(job.id);
    loginTracker.reset();
    const preparedProviders = new Set<string>();
    const eventBatcher = new EventBatcher(
        job,
        deps.appendScrapeEventsBatch ?? appendScrapeEventsBatch,
        deps.eventFlushIntervalMs ?? EVENT_FLUSH_INTERVAL_MS,
    );

    const syncJobCounters = async (extra: UpdateScrapeJobPatch = {}) => {
        const visibleNextPaceAt =
            paceState.paceKind === 'long-break' && paceState.nextPaceAt > 0 ? paceState.nextPaceAt : null;
        job.cooldownUntil = paceState.cooldownUntil || null;
        job.nextPaceAt = visibleNextPaceAt;
        job.consecutiveBlocks = paceState.consecutiveBlocks;
        try {
            await updateJobFn(job.id, {
                processed: job.progress.processed,
                hits: job.progress.hits,
                misses: job.progress.misses,
                blocked: job.progress.blocked,
                cooldownUntil: paceState.cooldownUntil || null,
                nextPaceAt: visibleNextPaceAt,
                netIdx: paceState.netIdx,
                consecutiveBlocks: paceState.consecutiveBlocks,
                consecutiveTransient: paceState.consecutiveTransient,
                ...extra,
            });
        } catch {
            // DB 审计更新失败不阻断队列
        }
    };

    const waitUntil = async (targetAt: number): Promise<void> => {
        for (;;) {
            await job.gate.wait();
            if (job.cancelled) throw new CancelledError();
            const rem = targetAt - nowFn();
            if (rem <= 0) return;
            await sleepFn(rem, job.controller.signal);
        }
    };

    const waitCooldown = async (): Promise<void> => {
        if (paceState.cooldownUntil <= 0) return;
        const target = paceState.cooldownUntil;
        job.cooldownUntil = target;
        job.paceKind = 'cooldown';
        await waitUntil(target);
        paceState.cooldownUntil = 0;
        job.cooldownUntil = null;
        if (job.paceKind === 'cooldown') job.paceKind = null;
    };

    const markGroupQueued = async (group: WorkGroup): Promise<void> => {
        await updateItemsFn(
            group.targets.map((t) => ({
                jobId: job.id,
                writeRel: t.writeRel,
                status: 'queued',
            })),
        ).catch(() => undefined);
    };

    const waitNextRequest = async (
        kind: 'work' | 'step',
        stepRange: readonly [number, number] | null = null,
    ): Promise<void> => {
        const plan = paceState.prepareNextRequest(kind, stepRange, nowFn());
        if (plan.targetAt > nowFn()) {
            job.paceKind = plan.paceKind ?? 'pace';
            job.nextPaceAt = plan.targetAt;
            if (plan.paceKind === 'long-break') await syncJobCounters();
            await waitUntil(plan.targetAt);
        }
        paceState.completeRequestWait(nowFn());
        if (job.paceKind === 'long-break' || job.paceKind === 'pace') {
            job.paceKind = null;
            job.nextPaceAt = null;
        }
    };

    const emit = (ev: Omit<ScrapeEvent, 'ts'> & { ts?: number }) => {
        eventBatcher.push(ev);
    };

    const buildRow = (
        target: MetadataHttpTarget,
        workKey: string,
        fields: Partial<MetadataHttpRow> & {
            status: MetadataHttpRow['status'];
            reason: ScrapeFailureReason;
            hitSite: string | null;
            coverUrl: string | null;
            title: string | null;
            persistedAt: number | null;
            cacheWrittenAt: number | null;
            durations: { searchMs: number; detailMs: number | null; totalMs: number };
            hitCache: boolean;
        },
    ): MetadataHttpRow => ({
        writeRel: target.writeRel,
        name: target.name,
        kind: targetKindForRow(target.kind),
        query: workKey,
        workKey,
        route: 'javdb-http',
        ...fields,
    });

    const persistNoIdTarget = async (target: MetadataHttpTarget) => {
        const row = buildRow(target, '', {
            status: 'no-id',
            reason: 'not_found',
            hitSite: null,
            coverUrl: null,
            title: null,
            message: '无法识别番号',
            persistedAt: null,
            cacheWrittenAt: null,
            durations: { searchMs: 0, detailMs: null, totalMs: 0 },
            hitCache: false,
        });
        pushRow(job, row);
        bumpProgress(job, {
            processed: job.progress.processed + 1,
            misses: job.progress.misses + 1,
        });
        await updateItemsFn([
            {
                jobId: job.id,
                writeRel: target.writeRel,
                status: 'no-id',
                reason: 'not_found',
                row,
            },
        ]).catch(() => undefined);
        await syncJobCounters();
    };

    const tryHitFromCache = async (group: WorkGroup): Promise<boolean> => {
        let hit: ScrapeHitRecord | null = null;
        try {
            hit = getHitFn(group.workKey, 'metadata');
        } catch {
            hit = null;
        }
        if (!hit || hit.tombstone) return false;

        const normalized = normalizeCachedMetadata(hit.payload, providers[0]?.origin);
        if (!normalized) return false;
        const okByCompleteness = includePartial
            ? isFullWork(normalized)
            : metadataReady(normalized);
        if (!okByCompleteness) return false;

        const draft: WorkDraft = {
            fields: normalized,
            publisher: null,
            fieldSources: {},
            primarySite: hit.hitSite || providers[0]?.id || 'javdb',
        };

        let persistedAt: number | null = null;
        try {
            const existing = getWorkDetailFn(group.workKey);
            if (existing?.metaUpdatedAt && !includePartial) {
                persistedAt = existing.metaUpdatedAt;
            } else {
                await upsertWorkFn(toMergedWorkInput(group.workKey, draft));
                persistedAt = nowFn();
            }
        } catch (err) {
            // 缓存命中但写库失败：与网络成功路径保持一致，落 error 行且不重试网络
            const msg = err instanceof Error ? err.message : String(err);
            await persistWorkFailure(group, {
                status: 'error',
                reason: 'error',
                blockedKind: null,
                message: `写入本地资料失败：${msg}`,
                errorDetail: msg,
                durations: { searchMs: 0, detailMs: null, totalMs: 0 },
            }).catch(() => undefined);
            return true;
        }

        const itemUpdates: UpdateScrapeJobItemInput[] = [];
        for (const target of group.targets) {
            const row = buildRow(target, group.workKey, {
                status: 'ok',
                reason: 'ok',
                hitSite: draft.primarySite,
                coverUrl: normalized.cover ?? hit.coverUrl ?? null,
                title: normalized.title ?? null,
                metadata: normalized,
                persistedAt,
                cacheWrittenAt: hit.updatedAt ?? null,
                durations: { searchMs: 0, detailMs: null, totalMs: 0 },
                hitCache: true,
            });
            pushRow(job, row);
            itemUpdates.push({
                jobId: job.id,
                writeRel: target.writeRel,
                status: 'ok',
                reason: 'ok',
                hitSite: draft.primarySite,
                row,
            });
        }
        bumpProgress(job, {
            processed: job.progress.processed + group.targets.length,
            hits: job.progress.hits + group.targets.length,
        });
        await updateItemsFn(itemUpdates).catch(() => undefined);
        await syncJobCounters();
        emit({
            level: 'info',
            scope: 'db',
            action: 'cache_hit',
            workKey: group.workKey,
            data: { targets: group.targets.length, hitSite: draft.primarySite },
        });
        return true;
    };

    const persistWorkSuccess = async (
        group: WorkGroup,
        merged: MergedWorkDraft,
        durations: { searchMs: number; detailMs: number | null; totalMs: number },
    ) => {
        paceState.onNetworkSuccess();
        loginTracker.reset();

        let persistedAt: number | null = null;
        let existing: WorkDetail | null = null;
        try {
            existing = getWorkDetailFn(group.workKey);
        } catch {
            existing = null;
        }
        if (existing?.metaUpdatedAt && !includePartial) {
            persistedAt = existing.metaUpdatedAt;
        } else {
            await upsertWorkFn(toMergedWorkInput(group.workKey, merged));
            persistedAt = nowFn();
        }

        let cacheWrittenAt: number | null = null;
        try {
            await saveHitFn({
                workKey: group.workKey,
                fieldKind: 'metadata',
                hitSite: merged.primarySite,
                coverUrl: merged.fields.cover ?? null,
                payload: merged.fields,
            });
            cacheWrittenAt = nowFn();
        } catch {
            cacheWrittenAt = null;
        }

        const itemUpdates: UpdateScrapeJobItemInput[] = [];
        for (const target of group.targets) {
            const row = buildRow(target, group.workKey, {
                status: 'ok',
                reason: 'ok',
                hitSite: merged.primarySite,
                coverUrl: merged.fields.cover ?? null,
                title: merged.fields.title ?? null,
                ...(merged.publisher !== undefined ? { publisher: merged.publisher } : {}),
                metadata: merged.fields,
                persistedAt,
                cacheWrittenAt,
                durations,
                hitCache: false,
            });
            pushRow(job, row);
            itemUpdates.push({
                jobId: job.id,
                writeRel: target.writeRel,
                status: 'ok',
                reason: 'ok',
                hitSite: merged.primarySite,
                attemptsDelta: 1,
                row,
            });
        }

        bumpProgress(job, {
            processed: job.progress.processed + group.targets.length,
            hits: job.progress.hits + group.targets.length,
        });
        await updateItemsFn(itemUpdates).catch(() => undefined);
        await syncJobCounters();
        emit({
            level: 'info',
            scope: 'work',
            action: 'work_ok',
            workKey: group.workKey,
            data: { hitSite: merged.primarySite, durations, targets: group.targets.length },
        });
    };

    const persistWorkFailure = async (
        group: WorkGroup,
        failure: ClassifiedFailure,
        durations = failure.durations ?? { searchMs: 0, detailMs: null, totalMs: 0 },
    ) => {
        if (failure.reason === 'not_found') {
            paceState.onNetworkSuccess();
            loginTracker.reset();
            await markTombstoneFn(group.workKey, 'metadata').catch(() => undefined);
        } else if (failure.reason === 'ambiguous') {
            paceState.onNetworkSuccess();
            loginTracker.reset();
        }

        const itemUpdates: UpdateScrapeJobItemInput[] = [];
        for (const target of group.targets) {
            const row = buildRow(target, group.workKey, {
                status: failure.status,
                reason: failure.reason,
                hitSite: null,
                coverUrl: null,
                title: null,
                message: failure.message,
                ...(failure.blockedKind !== undefined ? { blockedKind: failure.blockedKind } : {}),
                ...(failure.errorDetail !== undefined ? { errorDetail: failure.errorDetail } : {}),
                persistedAt: null,
                cacheWrittenAt: null,
                durations,
                hitCache: false,
            });
            pushRow(job, row);
            itemUpdates.push({
                jobId: job.id,
                writeRel: target.writeRel,
                status: failure.status,
                reason: failure.reason,
                blockedKind: failure.blockedKind,
                errorDetail: failure.errorDetail ?? null,
                attemptsDelta: 1,
                row,
            });
        }

        const isBlocked = failure.status === 'blocked';
        bumpProgress(job, {
            processed: job.progress.processed + group.targets.length,
            ...(isBlocked
                ? { blocked: job.progress.blocked + group.targets.length }
                : { misses: job.progress.misses + group.targets.length }),
        });
        await updateItemsFn(itemUpdates).catch(() => undefined);
        await syncJobCounters();
        emit({
            level: failure.status === 'error' || isBlocked ? 'warn' : 'info',
            scope: 'work',
            action: 'work_failed',
            workKey: group.workKey,
            data: {
                status: failure.status,
                reason: failure.reason,
                blockedKind: failure.blockedKind,
                message: failure.message,
            },
        });
    };

    const fetchGroupWithProviders = async (
        group: WorkGroup,
    ): Promise<
        | {
              ok: true;
              merged: MergedWorkDraft;
              durations: { searchMs: number; detailMs: number | null; totalMs: number };
          }
        | {
              ok: false;
              terminalReason: 'not_found' | 'ambiguous';
              durations: { searchMs: number; detailMs: number | null; totalMs: number };
          }
    > => {
        const drafts: WorkDraft[] = [];
        let lastTerminal: 'not_found' | 'ambiguous' | null = null;
        let lastDurations = { searchMs: 0, detailMs: null as number | null, totalMs: 0 };

        for (const provider of providers) {
            if (job.cancelled || job.status === 'paused') {
                throw new CancelledError();
            }

            if (provider.prepareSession && !preparedProviders.has(provider.id)) {
                const ses = deps.getSession
                    ? deps.getSession()
                    : (() => {
                          try {
                              return session.fromPartition(PARTITION);
                          } catch {
                              return null;
                          }
                      })();
                if (ses) {
                    await provider.prepareSession(ses).catch(() => undefined);
                }
                preparedProviders.add(provider.id);
            }

            const ctx: ScrapeContext = {
                jobId: job.id,
                workKey: group.workKey,
                getSignal: () => job.controller.signal,
                isPausedOrCancelled: () => job.cancelled || job.status === 'paused',
                emitEvent: (ev) => emit({ workKey: group.workKey, ...ev }),
                sleepGap: async (rangeMs) => {
                    paceState.noteResponseDone(nowFn());
                    await waitNextRequest('step', rangeMs);
                },
                markNetworkUsed: () => {
                    group.didNetwork = true;
                },
            };

            group.didNetwork = true;
            const outcome = await provider.fetchWork(group.workKey, ctx);
            lastDurations = outcome.durations;

            if (outcome.ok) {
                loginTracker.reset();
                if (outcome.draft.rawArchive) {
                    await upsertArchiveFn({
                        workKey: group.workKey,
                        providerId: provider.id,
                        raw: outcome.draft.rawArchive,
                        durations: outcome.durations,
                    }).catch(() => undefined);
                }
                drafts.push(outcome.draft);
                const mergedNow = mergeDrafts(drafts, {
                    providerWeights: deps.providerWeights,
                    origin: provider.origin,
                });
                if (providers.length === 1 || isFullWork(mergedNow.fields)) {
                    if (!metadataReady(mergedNow.fields)) {
                        throw new QualityError('metadataReady check failed');
                    }
                    return { ok: true, merged: mergedNow, durations: outcome.durations };
                }
                continue;
            }

            if (outcome.terminalReason === 'not_found' || outcome.terminalReason === 'ambiguous') {
                loginTracker.reset();
                lastTerminal = outcome.terminalReason;
                continue;
            }

            if (outcome.retryableError) {
                if (drafts.length > 0) continue;
                throw outcome.retryableError;
            }
        }

        if (drafts.length > 0) {
            const merged = mergeDrafts(drafts, {
                providerWeights: deps.providerWeights,
                origin: providers[0]?.origin,
            });
            if (!metadataReady(merged.fields)) {
                throw new QualityError('metadataReady check failed after merge');
            }
            return { ok: true, merged, durations: lastDurations };
        }

        if (lastTerminal) {
            return { ok: false, terminalReason: lastTerminal, durations: lastDurations };
        }

        throw new QualityError('no provider produced metadata');
    };

    const queue: WorkGroup[] = [];
    const groupByKey = new Map<string, WorkGroup>();

    emit({
        level: 'info',
        scope: 'job',
        action: 'job_started',
        data: {
            total: targets.length,
            providers: providers.map((p) => p.id),
            force,
            includePartial,
        },
    });

    try {
        for (const t of targets) {
            const workKey = resolveTargetWorkKey(t);
            if (!workKey) {
                await persistNoIdTarget(t);
                continue;
            }
            let g = groupByKey.get(workKey);
            if (!g) {
                g = { workKey, targets: [], writeRels: [], didNetwork: false };
                groupByKey.set(workKey, g);
                queue.push(g);
            }
            g.targets.push(t);
            g.writeRels.push(t.writeRel);
        }

        while (queue.length) {
            await job.gate.wait();
            if (job.cancelled) break;

            const group = queue.shift()!;
            group.didNetwork = false;
            job.inflight.push(...group.writeRels);
            bumpProgress(job, { current: group.workKey });

            try {
                // A. 缓存快路径（不睡眠、不计入 netIdx）
                if (!force && (await tryHitFromCache(group))) {
                    continue;
                }

                await updateItemsFn(
                    group.targets.map((t) => ({
                        jobId: job.id,
                        writeRel: t.writeRel,
                        status: 'running',
                    })),
                ).catch(() => undefined);

                let groupCompleted = false;

                // B. 出网路径：单层 attempt = 0..1，每次真正出网前先过冷却 + 节拍/令牌桶
                for (let attempt = 0; attempt < 2; attempt++) {
                    let res: Awaited<ReturnType<typeof fetchGroupWithProviders>>;
                    try {
                        await waitCooldown();
                        await waitNextRequest(
                            attempt === 0 ? 'work' : 'step',
                            attempt === 0 ? null : paceState.policy.detailGapMs,
                        );
                        res = await fetchGroupWithProviders(group).finally(() => {
                            paceState.noteResponseDone(nowFn());
                        });
                    } catch (err) {
                        if (err instanceof LoginWallError) {
                            queue.unshift(group);
                            await markGroupQueued(group);
                            pauseJobFn(job.id);
                            await syncJobCounters({ status: 'paused' });
                            await eventBatcher.flush();
                            await handleLoginWallFn(job, err, loginTracker, {
                                ...deps.loginWallDeps,
                                emitEvent: (ev) => emit(ev),
                            });
                            await syncJobCounters({ status: job.status, message: job.message });
                            break;
                        }
                        if (isUserInterrupt(err, job)) {
                            if (job.cancelled) {
                                await markGroupQueued(group);
                                throw new CancelledError();
                            }
                            queue.unshift(group);
                            await markGroupQueued(group);
                            await syncJobCounters({ status: 'paused' });
                            await eventBatcher.flush();
                            break;
                        }

                        if (attempt === 0) {
                            if (err instanceof ParseError || err instanceof QualityError) {
                                await persistWorkFailure(group, classifyFinalFailure(err)).catch(() => undefined);
                                groupCompleted = true;
                                break;
                            }
                            const decision = paceState.onErrorAndComputeCooldown(err, group.workKey);
                            paceState.cooldownUntil = nowFn() + decision.cooldownMs;
                            job.cooldownUntil = paceState.cooldownUntil;
                            job.paceKind = 'cooldown';
                            preparedProviders.clear();
                            emit({
                                level: 'warn',
                                scope: 'retry',
                                action: decision.circuitBreak ? 'circuit_break_pause' : 'cooldown_scheduled',
                                workKey: group.workKey,
                                data: {
                                    attempt,
                                    cooldownMs: decision.cooldownMs,
                                    consecutiveBlocks: decision.consecutiveBlocks,
                                    error: err instanceof Error ? err.message : String(err),
                                },
                            });
                            if (decision.circuitBreak) {
                                queue.unshift(group);
                                await markGroupQueued(group);
                                pauseJobFn(job.id);
                                job.message = '连续多次被站点拦截，已自动暂停以保护账号，请稍后再继续';
                                await syncJobCounters({
                                    status: 'paused',
                                    message: job.message,
                                });
                                await eventBatcher.flush();
                                break;
                            }
                            await syncJobCounters();
                            continue;
                        }

                        await persistWorkFailure(group, classifyFinalFailure(err)).catch(() => undefined);
                        groupCompleted = true;
                        break;
                    }

                    // 网络阶段已结束：结果持久化失败绝不触发冷却重试或再次出网
                    if (res.ok) {
                        try {
                            await persistWorkSuccess(group, res.merged, res.durations);
                        } catch (err) {
                            const msg = err instanceof Error ? err.message : String(err);
                            await persistWorkFailure(
                                group,
                                {
                                    status: 'error',
                                    reason: 'error',
                                    blockedKind: null,
                                    message: `写入本地资料失败：${msg}`,
                                    errorDetail: msg,
                                    durations: res.durations,
                                },
                                res.durations,
                            ).catch(() => undefined);
                        }
                        groupCompleted = true;
                        break;
                    }
                    if (res.terminalReason === 'not_found') {
                        await persistWorkFailure(group, {
                            status: 'no-match',
                            reason: 'not_found',
                            blockedKind: null,
                            message: '站点无此番号记录',
                            durations: res.durations,
                        }).catch(() => undefined);
                        groupCompleted = true;
                        break;
                    }
                    if (res.terminalReason === 'ambiguous') {
                        await persistWorkFailure(group, {
                            status: 'no-match',
                            reason: 'ambiguous',
                            blockedKind: null,
                            message: '存在多个匹配候选，已跳过',
                            durations: res.durations,
                        }).catch(() => undefined);
                        groupCompleted = true;
                        break;
                    }
                    break;
                }

                // C. 只统计确实出网并完成的组数；长休在实际有下一次出网请求前计算
                if (groupCompleted && group.didNetwork) {
                    paceState.netIdx += 1;
                    await syncJobCounters();
                }
            } finally {
                removeInflight(job, group.writeRels);
            }
        }

        const finalStatus = job.cancelled ? 'cancelled' : 'done';
        const msg = buildSummaryMessage(job);
        paceState.cooldownUntil = 0;
        paceState.nextPaceAt = 0;
        paceState.nextBucketAt = 0;
        paceState.paceKind = null;
        job.cooldownUntil = null;
        job.nextPaceAt = null;
        job.paceKind = null;
        finishJob(job, finalStatus, msg);
        await syncJobCounters({ status: finalStatus, message: msg, endedAt: job.endedAt ?? nowFn() });
        emit({
            level: 'info',
            scope: 'job',
            action: finalStatus === 'cancelled' ? 'job_cancelled' : 'job_done',
            data: { ...job.progress },
        });
    } catch (err) {
        if (job.cancelled || err instanceof CancelledError || err instanceof UserCancelledError) {
            const msg = buildSummaryMessage(job);
            finishJob(job, 'cancelled', msg);
            await syncJobCounters({ status: 'cancelled', message: msg, endedAt: job.endedAt ?? nowFn() });
            emit({
                level: 'info',
                scope: 'job',
                action: 'job_cancelled',
                data: { ...job.progress },
            });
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
        clearLoginWallTracker(job.id);
        await eventBatcher.flush();
    }
}
