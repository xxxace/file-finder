import path from 'node:path';
import { SCRAPE_ETA_WORK_HINT_MS } from '../../../../shared/contracts';
import type {
    MetadataHttpOptions,
    MetadataHttpRow,
    MetadataHttpTarget,
    OpenMode,
    ScrapeEvent,
    ScrapeJobRecord,
} from '../../../../shared/contracts';
import { getScrapeHit } from '../../repos/libraryRepo';
import {
    createScrapeJob,
    getScrapeJob,
    listScrapeEvents,
    listScrapeJobItems,
    updateScrapeJob,
} from '../../repos/scrapeRepo';
import { parseTitle } from '../lib/match';
import { scanMissingMetadata } from '../pipelines/scan';
import { createJob, finishJob, type Job, type JobProgress } from '../stores/jobs';
import type { CoverRenditionRefresher } from '../pipelines/apply';
import { createWorkCoverSync } from './coverSync';
import { createFilePacerStore, DEFAULT_JAVDB_RATE_POLICY, PaceState } from './pacing';
import { resolveScrapeProviders } from './providers';
import { runScrapeQueue, type ScrapeRunnerDeps } from './runner';
import type { ScrapeProvider } from './types';

function resolveWorkKey(t: MetadataHttpTarget): string {
    const q = (t.query ?? '').trim();
    if (q) return q;
    return parseTitle(t.name).id.trim();
}

export interface PreparedMetadataTargets {
    targets: MetadataHttpTarget[];
    skippedCount: number;
    message: string;
}

export async function prepareMetadataHttpTargets(opts: {
    serial: string;
    relPath?: string;
    targets?: MetadataHttpTarget[];
    retryFailed?: boolean;
    retryTombstones?: boolean;
    includePartial?: boolean;
    includeBareVideo?: boolean;
}): Promise<PreparedMetadataTargets> {
    const rawTargets = opts.targets?.length
        ? opts.targets
        : opts.serial === 'manual'
          ? []
          : ((await scanMissingMetadata(opts.serial, opts.relPath || '', {
                includePartial: Boolean(opts.includePartial),
                includeBareVideo: opts.includeBareVideo ?? opts.serial === '__all__',
            })).targets as MetadataHttpTarget[]);

    if (opts.retryFailed || opts.retryTombstones) {
        return { targets: rawTargets, skippedCount: 0, message: '' };
    }

    const kept: MetadataHttpTarget[] = [];
    let skippedCount = 0;

    for (const t of rawTargets) {
        const wk = resolveWorkKey(t);
        if (wk) {
            let isTombstone = false;
            try {
                isTombstone = getScrapeHit(wk, 'metadata')?.tombstone === true;
            } catch {
                isTombstone = false;
            }
            if (isTombstone) {
                skippedCount += 1;
                continue;
            }
        }
        kept.push(t);
    }

    const message = skippedCount
        ? kept.length
            ? `已跳过 ${skippedCount} 部已确认无结果的作品`
            : `已跳过 ${skippedCount} 部已确认无结果的作品，没有剩余待补目标`
        : '';

    return { targets: kept, skippedCount, message };
}

export interface PreparedResumePlan {
    dbJob: ScrapeJobRecord;
    restoredRows: MetadataHttpRow[];
    restoredProgress: JobProgress;
    restoredEvents: ScrapeEvent[];
    pendingTargets: MetadataHttpTarget[];
}

export function prepareResumeMetadataHttp(resumeJobId: string): PreparedResumePlan | null {
    const dbJob = getScrapeJob(resumeJobId);
    if (!dbJob || dbJob.kind !== 'metadata-http' || dbJob.status !== 'interrupted') {
        return null;
    }

    const items = listScrapeJobItems(resumeJobId);
    const restoredRows: MetadataHttpRow[] = [];
    const pendingTargets: MetadataHttpTarget[] = [];
    let hits = 0;
    let misses = 0;
    let blocked = 0;
    let processed = 0;

    for (const item of items) {
        if (item.status === 'queued' || item.status === 'running') {
            pendingTargets.push(item.target);
            continue;
        }
        if (item.row) {
            restoredRows.push(item.row);
        }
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

export interface LaunchFreshMetadataHttpInput {
    serial: string;
    /** 数据目录（~/.file-finder），用于跨任务持久化节拍令牌桶 */
    dataDir?: string;
    relPath?: string;
    targets: MetadataHttpTarget[];
    options: MetadataHttpOptions;
    providers?: readonly ScrapeProvider[];
    runnerDeps?: ScrapeRunnerDeps;
    scanAndCache?: (
        serial: string, drive: string, relPath: string, mode: OpenMode, opts?: { lazyRenditions?: boolean },
    ) => Promise<unknown>;
    refreshCoverRendition?: CoverRenditionRefresher;
    onQueueDone?: (job: Job<MetadataHttpRow>) => void;
}

function withDefaultCoverSync(
    runnerDeps: ScrapeRunnerDeps | undefined,
    opts: {
        dataDir?: string;
        serial?: string | null;
        scanAndCache?: LaunchFreshMetadataHttpInput['scanAndCache'];
        refreshCoverRendition?: CoverRenditionRefresher;
    },
): ScrapeRunnerDeps | undefined {
    if (runnerDeps?.syncWorkCover || !opts.dataDir) return runnerDeps;
    return {
        ...runnerDeps,
        syncWorkCover: createWorkCoverSync({
            dataDir: opts.dataDir,
            fallbackSerial: opts.serial ?? undefined,
            scanAndCache: opts.scanAndCache,
            refreshCoverRendition: opts.refreshCoverRendition,
        }),
    };
}

function makePaceState(
    policy = DEFAULT_JAVDB_RATE_POLICY,
    rand?: () => number,
    dataDir?: string,
): PaceState {
    const store = dataDir ? createFilePacerStore(path.join(dataDir, 'scrape-pacing.json')) : undefined;
    return new PaceState(policy, rand, store ? { store } : undefined);
}

/**
 * ⚠️ 调用方必须在所有 await 之后、调用本函数之前完成同步单飞校验：
 * 本函数首行即同步 `createJob`，确保后续异步持久化期间不会被并发请求穿透。
 */
export async function launchFreshMetadataHttpJob(
    input: LaunchFreshMetadataHttpInput,
): Promise<Job<MetadataHttpRow>> {
    const job = createJob<MetadataHttpRow>('metadata-http', input.targets.length);
    try {
        const providers = input.providers?.length
            ? [...input.providers]
            : resolveScrapeProviders(input.options.providers);
        const paceState = makePaceState(
            providers[0]?.ratePolicy ?? DEFAULT_JAVDB_RATE_POLICY,
            input.runnerDeps?.rand,
            input.dataDir,
        );

        await createScrapeJob({
            jobId: job.id,
            kind: 'metadata-http',
            serial: input.serial,
            scope: input.relPath ?? '',
            total: input.targets.length,
            options: input.options,
            items: input.targets.map((t, seq) => ({
                seq,
                workKey: resolveWorkKey(t),
                writeRel: t.writeRel,
                target: t,
            })),
        });

        void runScrapeQueue({
            job,
            targets: input.targets,
            providers,
            force: Boolean(input.options.retryFailed),
            includePartial: Boolean(input.options.includePartial),
            paceState,
            deps: withDefaultCoverSync(input.runnerDeps, {
                dataDir: input.dataDir,
                serial: input.serial,
                scanAndCache: input.scanAndCache,
                refreshCoverRendition: input.refreshCoverRendition,
            }),
        }).finally(() => {
            input.onQueueDone?.(job);
        });
    } catch (err) {
        // 初始化/建任务写库失败：内存 job 必须收尾为 error，否则单飞检查会一直 409 锁死
        finishJob(job, 'error', err instanceof Error ? err.message : String(err));
        throw err;
    }

    return job;
}

/**
 * ⚠️ 调用方必须在所有 await 之后、调用本函数之前完成同步单飞校验。
 */
export async function launchResumedMetadataHttpJob(
    plan: PreparedResumePlan,
    opts?: {
        providers?: readonly ScrapeProvider[];
        runnerDeps?: ScrapeRunnerDeps;
        dataDir?: string;
        scanAndCache?: LaunchFreshMetadataHttpInput['scanAndCache'];
        refreshCoverRendition?: CoverRenditionRefresher;
        onQueueDone?: (job: Job<MetadataHttpRow>) => void;
    },
): Promise<Job<MetadataHttpRow>> {
    const { dbJob, restoredRows, restoredProgress, restoredEvents, pendingTargets } = plan;
    const job = createJob<MetadataHttpRow>('metadata-http', dbJob.total, {
        id: dbJob.jobId,
        rows: restoredRows,
        progress: restoredProgress,
        events: restoredEvents,
    });
    if (restoredProgress.processed > 0) {
        job.startedAt = Date.now() - restoredProgress.processed * SCRAPE_ETA_WORK_HINT_MS;
    }
    try {
        const providers = opts?.providers?.length
            ? [...opts.providers]
            : resolveScrapeProviders(dbJob.options?.providers);

        const paceState = makePaceState(
            providers[0]?.ratePolicy ?? DEFAULT_JAVDB_RATE_POLICY,
            opts?.runnerDeps?.rand,
            opts?.dataDir,
        );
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

        void runScrapeQueue({
            job,
            targets: pendingTargets,
            providers,
            force: Boolean(dbJob.options?.retryFailed),
            includePartial: Boolean(dbJob.options?.includePartial),
            paceState,
            deps: withDefaultCoverSync(opts?.runnerDeps, {
                dataDir: opts?.dataDir,
                serial: dbJob.serial,
                scanAndCache: opts?.scanAndCache,
                refreshCoverRendition: opts?.refreshCoverRendition,
            }),
        }).finally(() => {
            opts?.onQueueDone?.(job);
        });
    } catch (err) {
        // 恢复写库失败：内存 job 收尾为 error，避免单飞被永久占住
        finishJob(job, 'error', err instanceof Error ? err.message : String(err));
        throw err;
    }

    return job;
}
