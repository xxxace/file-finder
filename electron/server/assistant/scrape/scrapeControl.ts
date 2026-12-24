import type { ScrapeEvent } from '../../../../shared/contracts';
import {
    appendScrapeEventsBatch,
    updateScrapeJob,
    type AppendScrapeEventInput,
    type UpdateScrapeJobPatch,
} from '../../repos/scrapeRepo';
import { CancelledError, sleep } from '../browser/queue';
import { pushJobEvent, type Job } from '../stores/jobs';
import { type PaceState, type ScrapeRequestBoundary } from './pacing';
import { UserCancelledError } from './types';

export const EVENT_BATCH_SIZE = 50;
export const EVENT_FLUSH_INTERVAL_MS = 1_000;

/**
 * 记录非阻断性的任务持久化失败：不中断昂贵的抓取队列，但留下日志并在任务上累计警告计数，
 * 避免重启/切页后历史状态与内存不一致却无任何提示。
 */
export function recordScrapePersistFailure(
    job: Pick<Job<unknown>, 'id' | 'persistErrors'> | undefined,
    op: string,
    err: unknown,
): void {
    console.warn(`[scrape] 持久化失败 (${op})${job ? ` [job=${job.id}]` : ''}:`, err);
    if (job) {
        job.persistErrors = (job.persistErrors ?? 0) + 1;
    }
}

export class EventBatcher<Row = unknown> {
    private readonly job: Job<Row>;
    private readonly appendFn: (events: AppendScrapeEventInput[]) => Promise<number>;
    private readonly flushIntervalMs: number;
    private pending: AppendScrapeEventInput[] = [];
    private timer: ReturnType<typeof setTimeout> | null = null;
    private flushChain: Promise<void> = Promise.resolve();

    constructor(
        job: Job<Row>,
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
            .catch((err) => {
                // 事件落盘失败不能拖垮主抓取队列
                recordScrapePersistFailure(this.job, 'appendEvents', err);
            });
        return this.flushChain;
    }
}

export function isUserInterrupt(err: unknown, job: Pick<Job, 'cancelled' | 'status'>): boolean {
    if (err instanceof CancelledError || err instanceof UserCancelledError) return true;
    return job.cancelled || job.status === 'paused';
}

export interface ScrapeControlDeps<Row = unknown> {
    job: Job<Row>;
    paceState: PaceState;
    nowFn?: () => number;
    sleepFn?: (ms: number, signal?: AbortSignal) => Promise<void>;
    updateJobFn?: (jobId: string, patch: UpdateScrapeJobPatch) => Promise<void>;
}

export interface ScrapeController {
    syncJobCounters: (extra?: UpdateScrapeJobPatch) => Promise<void>;
    waitUntil: (targetAt: number) => Promise<void>;
    waitCooldown: () => Promise<void>;
    waitNextRequest: (kind: ScrapeRequestBoundary, stepRange?: readonly [number, number] | null) => Promise<void>;
}

export function createScrapeController<Row = unknown>(deps: ScrapeControlDeps<Row>): ScrapeController {
    const { job, paceState } = deps;
    const nowFn = deps.nowFn ?? Date.now;
    const sleepFn = deps.sleepFn ?? sleep;
    const updateJobFn = deps.updateJobFn ?? updateScrapeJob;
    const persistAllPaceWaits = Boolean(paceState.policy.persistAllPaceWaits);

    const syncJobCounters = async (extra: UpdateScrapeJobPatch = {}) => {
        const visibleNextPaceAt = persistAllPaceWaits
            ? paceState.nextPaceAt > 0
                ? paceState.nextPaceAt
                : null
            : (paceState.paceKind === 'long-break' || paceState.paceKind === 'long-tail') && paceState.nextPaceAt > 0
              ? paceState.nextPaceAt
              : null;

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
        } catch (err) {
            // DB 审计更新失败不阻断队列
            recordScrapePersistFailure(job, 'updateJob', err);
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
        if (persistAllPaceWaits && target > nowFn()) {
            await syncJobCounters();
        }
        await waitUntil(target);
        paceState.cooldownUntil = 0;
        job.cooldownUntil = null;
        if (job.paceKind === 'cooldown') job.paceKind = null;
        if (persistAllPaceWaits) {
            await syncJobCounters();
        }
    };

    const waitNextRequest = async (
        kind: ScrapeRequestBoundary,
        stepRange: readonly [number, number] | null = null,
    ): Promise<void> => {
        const plan = paceState.prepareNextRequest(kind, stepRange, nowFn());
        if (plan.targetAt > nowFn()) {
            job.paceKind = plan.paceKind ?? 'pace';
            job.nextPaceAt = plan.targetAt;
            if (persistAllPaceWaits || plan.paceKind === 'long-break' || plan.paceKind === 'long-tail') {
                await syncJobCounters();
            }
            await waitUntil(plan.targetAt);
        }
        paceState.completeRequestWait(nowFn());
        if (job.paceKind === 'long-break' || job.paceKind === 'long-tail' || job.paceKind === 'pace') {
            job.paceKind = null;
            job.nextPaceAt = null;
        }
        if (persistAllPaceWaits) {
            await syncJobCounters();
        }
    };

    return {
        syncJobCounters,
        waitUntil,
        waitCooldown,
        waitNextRequest,
    };
}
