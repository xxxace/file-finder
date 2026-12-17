import type { DatabaseSync } from 'node:sqlite';
import type {
    ActorProfileOptions,
    ActorProfileRow,
    ActorProfileTarget,
    AssistantJobKind,
    MetadataHttpOptions,
    MetadataHttpRow,
    MetadataHttpTarget,
    ScrapeArchiveRecord,
    ScrapeBlockedKind,
    ScrapeEvent,
    ScrapeEventLevel,
    ScrapeEventRecord,
    ScrapeEventScope,
    ScrapeFailureReason,
    ScrapeJobItemRow,
    ScrapeJobItemStatus,
    ScrapeJobRecord,
    ScrapeJobStatus,
} from '../../../shared/contracts';
import { enqueueLibraryWrite, getLibraryDb } from './libraryDb';

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const SOFT_DELETE_GRACE_MS = 10 * 60 * 1000;
const DEFAULT_KEEP_RECENT_FINISHED = 50;

function withWriteTx<T>(fn: (conn: DatabaseSync) => T): Promise<T> {
    return enqueueLibraryWrite(() => {
        const conn = getLibraryDb();
        conn.exec('BEGIN');
        try {
            const res = fn(conn);
            conn.exec('COMMIT');
            return res;
        } catch (err) {
            try {
                conn.exec('ROLLBACK');
            } catch {
                // ignore rollback errors
            }
            throw err;
        }
    });
}

function safeParseJson<T>(raw: string | null): T | null {
    if (!raw) return null;
    try {
        return JSON.parse(raw) as T;
    } catch {
        return null;
    }
}

interface RawScrapeJobRow {
    job_id: string;
    kind: string;
    status: string;
    serial: string | null;
    scope: string | null;
    total: number;
    processed: number;
    hits: number;
    misses: number;
    blocked: number;
    cooldown_until: number | null;
    next_pace_at: number | null;
    net_idx: number | null;
    consecutive_blocks: number | null;
    consecutive_transient: number | null;
    options_json: string | null;
    message: string | null;
    started_at: number;
    updated_at: number;
    ended_at: number | null;
}

function mapJobRow<TOptions = MetadataHttpOptions>(r: RawScrapeJobRow): ScrapeJobRecord<TOptions> {
    return {
        jobId: r.job_id,
        kind: r.kind as AssistantJobKind,
        status: r.status as ScrapeJobStatus,
        serial: r.serial,
        scope: r.scope,
        total: r.total,
        processed: r.processed,
        hits: r.hits,
        misses: r.misses,
        blocked: r.blocked,
        cooldownUntil: r.cooldown_until,
        nextPaceAt: r.next_pace_at,
        netIdx: r.net_idx ?? 0,
        consecutiveBlocks: r.consecutive_blocks ?? 0,
        consecutiveTransient: r.consecutive_transient ?? 0,
        options: safeParseJson<TOptions>(r.options_json),
        message: r.message,
        startedAt: r.started_at,
        updatedAt: r.updated_at,
        endedAt: r.ended_at,
    };
}

interface RawScrapeJobItemRow {
    job_id: string;
    seq: number;
    work_key: string;
    write_rel: string;
    target_json: string;
    status: string;
    reason: string | null;
    hit_site: string | null;
    blocked_kind: string | null;
    error_detail: string | null;
    attempts: number;
    row_json: string | null;
    updated_at: number;
}

function defaultTargetForKind(kind: string, r: RawScrapeJobItemRow): MetadataHttpTarget | ActorProfileTarget {
    if (kind === 'actor-profile-http') {
        return {
            actorId: r.work_key,
            writeRel: r.write_rel,
            canonicalName: r.work_key,
        };
    }
    return {
        kind: 'dir',
        dir: '',
        name: r.work_key,
        writeRel: r.write_rel,
    };
}

function mapJobItemRow<TTarget = MetadataHttpTarget, TRow = MetadataHttpRow>(
    r: RawScrapeJobItemRow,
    kind = 'metadata-http',
): ScrapeJobItemRow<TTarget, TRow> {
    const target = (safeParseJson<TTarget>(r.target_json) ?? defaultTargetForKind(kind, r)) as TTarget;
    return {
        jobId: r.job_id,
        seq: r.seq,
        workKey: r.work_key,
        writeRel: r.write_rel,
        target,
        status: r.status as ScrapeJobItemStatus,
        reason: (r.reason as ScrapeFailureReason | null) ?? null,
        hitSite: r.hit_site,
        blockedKind: (r.blocked_kind as ScrapeBlockedKind | null) ?? null,
        errorDetail: r.error_detail,
        attempts: r.attempts,
        row: safeParseJson<TRow>(r.row_json),
        updatedAt: r.updated_at,
    };
}

export interface CreateScrapeJobInput {
    jobId: string;
    kind: AssistantJobKind;
    status?: ScrapeJobStatus;
    serial?: string | null;
    scope?: string | null;
    total: number;
    options?: MetadataHttpOptions | ActorProfileOptions | null;
    message?: string | null;
    startedAt?: number;
    items?: Array<{
        seq: number;
        workKey: string;
        writeRel: string;
        target: MetadataHttpTarget | ActorProfileTarget;
        status?: ScrapeJobItemStatus;
    }>;
}

export function createScrapeJob(input: CreateScrapeJobInput): Promise<void> {
    return withWriteTx((conn) => {
        const now = input.startedAt ?? Date.now();
        conn.prepare(`
            INSERT INTO scrape_jobs (
                job_id, kind, status, serial, scope, total, processed, hits, misses, blocked,
                cooldown_until, next_pace_at, options_json, message, started_at, updated_at, ended_at
            ) VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0, 0, NULL, NULL, ?, ?, ?, ?, NULL)
        `).run(
            input.jobId,
            input.kind,
            input.status ?? 'running',
            input.serial ?? null,
            input.scope ?? null,
            input.total,
            input.options ? JSON.stringify(input.options) : null,
            input.message ?? null,
            now,
            now,
        );

        if (input.items?.length) {
            const insertItem = conn.prepare(`
                INSERT INTO scrape_job_items (
                    job_id, seq, work_key, write_rel, target_json, status,
                    reason, hit_site, blocked_kind, error_detail, attempts, row_json, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, 0, NULL, ?)
            `);
            for (const item of input.items) {
                insertItem.run(
                    input.jobId,
                    item.seq,
                    item.workKey,
                    item.writeRel,
                    JSON.stringify(item.target),
                    item.status ?? 'queued',
                    now,
                );
            }
        }
    });
}

export interface UpdateScrapeJobPatch {
    status?: ScrapeJobStatus;
    processed?: number;
    hits?: number;
    misses?: number;
    blocked?: number;
    cooldownUntil?: number | null;
    nextPaceAt?: number | null;
    netIdx?: number;
    consecutiveBlocks?: number;
    consecutiveTransient?: number;
    message?: string | null;
    endedAt?: number | null;
    updatedAt?: number;
}

export function updateScrapeJob(jobId: string, patch: UpdateScrapeJobPatch): Promise<void> {
    return withWriteTx((conn) => {
        const sets: string[] = [];
        const params: Array<string | number | null> = [];
        const push = (col: string, val: string | number | null) => {
            sets.push(`${col} = ?`);
            params.push(val);
        };

        if (patch.status !== undefined) push('status', patch.status);
        if (patch.processed !== undefined) push('processed', patch.processed);
        if (patch.hits !== undefined) push('hits', patch.hits);
        if (patch.misses !== undefined) push('misses', patch.misses);
        if (patch.blocked !== undefined) push('blocked', patch.blocked);
        if (patch.cooldownUntil !== undefined) push('cooldown_until', patch.cooldownUntil);
        if (patch.nextPaceAt !== undefined) push('next_pace_at', patch.nextPaceAt);
        if (patch.netIdx !== undefined) push('net_idx', patch.netIdx);
        if (patch.consecutiveBlocks !== undefined) push('consecutive_blocks', patch.consecutiveBlocks);
        if (patch.consecutiveTransient !== undefined) push('consecutive_transient', patch.consecutiveTransient);
        if (patch.message !== undefined) push('message', patch.message);
        if (patch.endedAt !== undefined) push('ended_at', patch.endedAt);

        if (!sets.length) return;
        push('updated_at', patch.updatedAt ?? Date.now());
        params.push(jobId);

        conn.prepare(`UPDATE scrape_jobs SET ${sets.join(', ')} WHERE job_id = ?`).run(...params);
    });
}

export function getScrapeJob(jobId: string, opts?: { includeDeleted?: boolean }): ScrapeJobRecord | null {
    const conn = getLibraryDb();
    const sql = opts?.includeDeleted
        ? 'SELECT * FROM scrape_jobs WHERE job_id = ?'
        : 'SELECT * FROM scrape_jobs WHERE job_id = ? AND deleted_at IS NULL';
    const row = conn.prepare(sql).get(jobId) as RawScrapeJobRow | undefined;
    return row ? mapJobRow(row) : null;
}

export function listScrapeJobs<TOptions = MetadataHttpOptions>(opts?: {
    statuses?: ScrapeJobStatus[];
    kind?: AssistantJobKind | AssistantJobKind[];
    limit?: number;
}): ScrapeJobRecord<TOptions>[] {
    const conn = getLibraryDb();
    const limit = Math.max(1, Math.min(200, opts?.limit ?? 50));
    const statuses = opts?.statuses?.filter(Boolean) ?? [];
    const kinds = Array.isArray(opts?.kind)
        ? opts!.kind.filter(Boolean)
        : opts?.kind
          ? [opts.kind]
          : [];

    const clauses: string[] = ['deleted_at IS NULL'];
    const params: Array<string | number> = [];
    if (statuses.length) {
        clauses.push(`status IN (${statuses.map(() => '?').join(', ')})`);
        params.push(...statuses);
    }
    if (kinds.length) {
        clauses.push(`kind IN (${kinds.map(() => '?').join(', ')})`);
        params.push(...kinds);
    }
    const whereClause = `WHERE ${clauses.join(' AND ')}`;
    const rows = conn
        .prepare(`SELECT * FROM scrape_jobs ${whereClause} ORDER BY started_at DESC LIMIT ?`)
        .all(...params, limit) as unknown as RawScrapeJobRow[];
    return rows.map((r) => mapJobRow<TOptions>(r));
}

export function listScrapeJobItems<TTarget = MetadataHttpTarget, TRow = MetadataHttpRow>(
    jobId: string,
): ScrapeJobItemRow<TTarget, TRow>[] {
    const conn = getLibraryDb();
    const jobRow = conn
        .prepare('SELECT kind FROM scrape_jobs WHERE job_id = ?')
        .get(jobId) as { kind: string } | undefined;
    const jobKind = jobRow?.kind ?? 'metadata-http';
    const rows = conn
        .prepare('SELECT * FROM scrape_job_items WHERE job_id = ? ORDER BY seq ASC')
        .all(jobId) as unknown as RawScrapeJobItemRow[];
    return rows.map((r) => mapJobItemRow<TTarget, TRow>(r, jobKind));
}

export interface UpdateScrapeJobItemInput {
    jobId: string;
    writeRel: string;
    status: ScrapeJobItemStatus;
    reason?: ScrapeFailureReason | null;
    hitSite?: string | null;
    blockedKind?: ScrapeBlockedKind | null;
    errorDetail?: string | null;
    /** 增量增加 attempts（与直接赋值 attempts 二选一） */
    attemptsDelta?: number;
    attempts?: number;
    row?: MetadataHttpRow | ActorProfileRow | null;
    updatedAt?: number;
}

export function updateScrapeJobItemsBatch(items: UpdateScrapeJobItemInput[]): Promise<void> {
    if (!items.length) return Promise.resolve();
    return withWriteTx((conn) => {
        const now = Date.now();
        const stmtSetAttempts = conn.prepare(`
            UPDATE scrape_job_items
            SET status = ?,
                reason = ?,
                hit_site = ?,
                blocked_kind = ?,
                error_detail = ?,
                attempts = ?,
                row_json = CASE WHEN ? = 1 THEN ? ELSE row_json END,
                updated_at = ?
            WHERE job_id = ? AND write_rel = ?
        `);
        const stmtDeltaAttempts = conn.prepare(`
            UPDATE scrape_job_items
            SET status = ?,
                reason = ?,
                hit_site = ?,
                blocked_kind = ?,
                error_detail = ?,
                attempts = attempts + ?,
                row_json = CASE WHEN ? = 1 THEN ? ELSE row_json END,
                updated_at = ?
            WHERE job_id = ? AND write_rel = ?
        `);

        for (const it of items) {
            const setRow = it.row !== undefined ? 1 : 0;
            const rowJson = it.row === undefined ? null : it.row ? JSON.stringify(it.row) : null;
            const ts = it.updatedAt ?? now;
            if (it.attempts !== undefined) {
                stmtSetAttempts.run(
                    it.status,
                    it.reason ?? null,
                    it.hitSite ?? null,
                    it.blockedKind ?? null,
                    it.errorDetail ?? null,
                    it.attempts,
                    setRow,
                    rowJson,
                    ts,
                    it.jobId,
                    it.writeRel,
                );
            } else {
                stmtDeltaAttempts.run(
                    it.status,
                    it.reason ?? null,
                    it.hitSite ?? null,
                    it.blockedKind ?? null,
                    it.errorDetail ?? null,
                    it.attemptsDelta ?? 0,
                    setRow,
                    rowJson,
                    ts,
                    it.jobId,
                    it.writeRel,
                );
            }
        }
    });
}

export interface AppendScrapeEventInput extends ScrapeEvent {
    jobId: string;
}

/** 单事务批量写入事件，避免高频逐条落盘触发写锁抖动 */
export function appendScrapeEventsBatch(events: AppendScrapeEventInput[]): Promise<number> {
    if (!events.length) return Promise.resolve(0);
    return withWriteTx((conn) => {
        const stmt = conn.prepare(`
            INSERT INTO scrape_events (job_id, ts, level, scope, action, work_key, data_json)
            VALUES (?, ?, ?, ?, ?, ?, ?)
        `);
        for (const ev of events) {
            stmt.run(
                ev.jobId,
                ev.ts,
                ev.level,
                ev.scope,
                ev.action,
                ev.workKey ?? null,
                ev.data !== undefined ? JSON.stringify(ev.data) : null,
            );
        }
        return events.length;
    });
}

export function listScrapeEvents(
    jobId: string,
    opts?: { afterEventId?: number; limit?: number; tail?: boolean },
): { events: ScrapeEventRecord[]; total: number } {
    const conn = getLibraryDb();
    const afterId = opts?.afterEventId ?? 0;
    const limit = Math.max(1, Math.min(500, opts?.limit ?? 200));

    const total = (conn
        .prepare('SELECT COUNT(*) AS c FROM scrape_events WHERE job_id = ?')
        .get(jobId) as { c: number } | undefined)?.c ?? 0;

    const tail = opts?.tail === true;
    const rows = conn
        .prepare(`
            SELECT event_id, job_id, ts, level, scope, action, work_key, data_json
            FROM scrape_events
            WHERE job_id = ? AND event_id > ?
            ORDER BY event_id ${tail ? 'DESC' : 'ASC'}
            LIMIT ?
        `)
        .all(jobId, afterId, limit) as Array<{
        event_id: number;
        job_id: string;
        ts: number;
        level: string;
        scope: string;
        action: string;
        work_key: string | null;
        data_json: string | null;
    }>;
    if (tail) rows.reverse();

    return {
        total,
        events: rows.map((r) => ({
            eventId: r.event_id,
            jobId: r.job_id,
            ts: r.ts,
            level: r.level as ScrapeEventLevel,
            scope: r.scope as ScrapeEventScope,
            action: r.action,
            ...(r.work_key !== null ? { workKey: r.work_key } : {}),
            ...(r.data_json !== null ? { data: safeParseJson<Record<string, unknown>>(r.data_json) ?? undefined } : {}),
        })),
    };
}

export interface UpsertScrapeArchiveInput {
    workKey: string;
    providerId: string;
    raw: unknown;
    durations?: unknown;
    updatedAt?: number;
}

export type { ScrapeArchiveRecord };

/** 站点原生归档独立写库，绝不污染 works 与 scrape_hits */
export function upsertScrapeArchive(input: UpsertScrapeArchiveInput): Promise<void> {
    return withWriteTx((conn) => {
        const now = input.updatedAt ?? Date.now();
        conn.prepare(`
            INSERT INTO scrape_archives (work_key, provider_id, raw_json, durations_json, updated_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(work_key, provider_id) DO UPDATE SET
                raw_json = excluded.raw_json,
                durations_json = excluded.durations_json,
                updated_at = excluded.updated_at
        `).run(
            input.workKey,
            input.providerId,
            JSON.stringify(input.raw ?? {}),
            input.durations !== undefined ? JSON.stringify(input.durations) : null,
            now,
        );
    });
}

export function getScrapeArchive(workKey: string, providerId?: string): ScrapeArchiveRecord | null {
    const conn = getLibraryDb();
    const row = (
        providerId
            ? conn
                  .prepare(`
                      SELECT work_key, provider_id, raw_json, durations_json, updated_at
                      FROM scrape_archives
                      WHERE work_key = ? AND provider_id = ?
                  `)
                  .get(workKey, providerId)
            : conn
                  .prepare(`
                      SELECT work_key, provider_id, raw_json, durations_json, updated_at
                      FROM scrape_archives
                      WHERE work_key = ?
                      ORDER BY updated_at DESC
                      LIMIT 1
                  `)
                  .get(workKey)
    ) as
        | {
              work_key: string;
              provider_id: string;
              raw_json: string;
              durations_json: string | null;
              updated_at: number;
          }
        | undefined;
    if (!row) return null;
    return {
        workKey: row.work_key,
        providerId: row.provider_id,
        raw: safeParseJson(row.raw_json),
        durations: safeParseJson(row.durations_json),
        updatedAt: row.updated_at,
    };
}

/**
 * 启动自愈：把进程崩溃遗留的 running/paused 任务转为 interrupted，
 * 把处于 running 的子项复位为 queued，供后续一键断点续跑。
 */
export function recoverInterruptedScrapeJobs(): Promise<{ recoveredJobs: number; resetItems: number }> {
    return withWriteTx((conn) => {
        const now = Date.now();
        const jobRes = conn
            .prepare(`
                UPDATE scrape_jobs
                SET status = 'interrupted', updated_at = ?
                WHERE status IN ('running', 'paused') AND deleted_at IS NULL
            `)
            .run(now);
        const itemRes = conn
            .prepare(`
                UPDATE scrape_job_items
                SET status = 'queued', updated_at = ?
                WHERE status = 'running'
                  AND job_id IN (SELECT job_id FROM scrape_jobs WHERE deleted_at IS NULL)
            `)
            .run(now);
        return {
            recoveredJobs: Number(jobRes.changes ?? 0),
            resetItems: Number(itemRes.changes ?? 0),
        };
    });
}

/**
 * 软删除已结束或中断的历史任务（running / paused 不可删），
 * 子表明细与事件日志原样保留以支持即时“撤销”恢复。
 */
export function softDeleteScrapeJobs(
    jobIds: readonly string[],
    nowMs = Date.now(),
): Promise<{ deletedIds: string[] }> {
    const ids = [...new Set(jobIds.map((id) => id.trim()).filter(Boolean))];
    if (!ids.length) return Promise.resolve({ deletedIds: [] });

    return withWriteTx((conn) => {
        const ph = ids.map(() => '?').join(', ');
        const rows = conn
            .prepare(`
                SELECT job_id
                FROM scrape_jobs
                WHERE job_id IN (${ph})
                  AND deleted_at IS NULL
                  AND status NOT IN ('running', 'paused')
            `)
            .all(...ids) as Array<{ job_id: string }>;
        const deletedIds = rows.map((r) => r.job_id);
        if (!deletedIds.length) return { deletedIds: [] };

        const phDel = deletedIds.map(() => '?').join(', ');
        conn.prepare(`UPDATE scrape_jobs SET deleted_at = ? WHERE job_id IN (${phDel})`).run(nowMs, ...deletedIds);
        return { deletedIds };
    });
}

/** 撤销软删除，恢复对应任务记录及其明细/事件日志 */
export function restoreScrapeJobs(jobIds: readonly string[]): Promise<{ restoredIds: string[] }> {
    const ids = [...new Set(jobIds.map((id) => id.trim()).filter(Boolean))];
    if (!ids.length) return Promise.resolve({ restoredIds: [] });

    return withWriteTx((conn) => {
        const ph = ids.map(() => '?').join(', ');
        const rows = conn
            .prepare(`SELECT job_id FROM scrape_jobs WHERE job_id IN (${ph}) AND deleted_at IS NOT NULL`)
            .all(...ids) as Array<{ job_id: string }>;
        const restoredIds = rows.map((r) => r.job_id);
        if (!restoredIds.length) return { restoredIds: [] };

        const phRes = restoredIds.map(() => '?').join(', ');
        conn.prepare(`UPDATE scrape_jobs SET deleted_at = NULL WHERE job_id IN (${phRes})`).run(...restoredIds);
        return { restoredIds };
    });
}

export interface PruneScrapeJobsOptions {
    nowMs?: number;
    maxAgeMs?: number;
    keepRecentFinished?: number;
    softDeleteGraceMs?: number;
}

/**
 * 清理已结束的历史任务及已过撤销宽限期的软删任务：
 * 按 `kind` 各自保留最近 50 条（且不早于 30 天）；保留所有 running / paused / interrupted 任务以及 scrape_archives。
 */
export function pruneExpiredScrapeJobs(opts?: PruneScrapeJobsOptions): Promise<{ prunedJobs: number }> {
    return withWriteTx((conn) => {
        const now = opts?.nowMs ?? Date.now();
        const maxAgeMs = opts?.maxAgeMs ?? THIRTY_DAYS_MS;
        const keepRecent = Math.max(0, opts?.keepRecentFinished ?? DEFAULT_KEEP_RECENT_FINISHED);
        const softGraceMs = Math.max(0, opts?.softDeleteGraceMs ?? SOFT_DELETE_GRACE_MS);
        const cutoff = now - maxAgeMs;
        const softCutoff = now - softGraceMs;

        const finished = conn
            .prepare(`
                SELECT job_id, kind, COALESCE(ended_at, updated_at) AS end_ts
                FROM scrape_jobs
                WHERE deleted_at IS NULL AND status IN ('done', 'cancelled', 'error')
                ORDER BY COALESCE(ended_at, updated_at) DESC, started_at DESC, job_id DESC
            `)
            .all() as Array<{ job_id: string; kind: string; end_ts: number }>;

        const victims: string[] = [];
        const seenPerKind = new Map<string, number>();
        for (const row of finished) {
            const idxInKind = seenPerKind.get(row.kind) ?? 0;
            seenPerKind.set(row.kind, idxInKind + 1);
            if (idxInKind >= keepRecent || row.end_ts < cutoff) {
                victims.push(row.job_id);
            }
        }

        const softVictims = conn
            .prepare('SELECT job_id FROM scrape_jobs WHERE deleted_at IS NOT NULL AND deleted_at < ?')
            .all(softCutoff) as Array<{ job_id: string }>;
        for (const r of softVictims) {
            if (!victims.includes(r.job_id)) victims.push(r.job_id);
        }

        if (!victims.length) return { prunedJobs: 0 };

        const delEvents = conn.prepare('DELETE FROM scrape_events WHERE job_id = ?');
        const delItems = conn.prepare('DELETE FROM scrape_job_items WHERE job_id = ?');
        const delJob = conn.prepare('DELETE FROM scrape_jobs WHERE job_id = ?');
        for (const jobId of victims) {
            delEvents.run(jobId);
            delItems.run(jobId);
            delJob.run(jobId);
        }

        return { prunedJobs: victims.length };
    });
}

/**
 * 服务启动入口调用的自愈与清理（绝不在模块顶层副作用触发，且受 NODE_ENV !== 'test' 保护）。
 */
export async function runScrapeStartupMaintenance(
    opts?: PruneScrapeJobsOptions,
): Promise<{ recoveredJobs: number; resetItems: number; prunedJobs: number }> {
    if (process.env.NODE_ENV === 'test') {
        return { recoveredJobs: 0, resetItems: 0, prunedJobs: 0 };
    }
    const { recoveredJobs, resetItems } = await recoverInterruptedScrapeJobs();
    const { prunedJobs } = await pruneExpiredScrapeJobs(opts);
    return { recoveredJobs, resetItems, prunedJobs };
}
