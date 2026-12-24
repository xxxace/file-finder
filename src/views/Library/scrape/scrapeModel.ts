/**
 * 「片库 · 抓取」工作台纯模型逻辑（无 Vue / DOM / 网络依赖，可直接单测）。
 */
import { formatDiskDisplay } from '@/utils/index';
import { SCRAPE_LONG_BREAK_EVERY } from '../../../../shared/contracts';
import type {
    DiskRow,
    ExtractedFields,
    MetadataHttpJobSnapshot,
    MetadataHttpRow,
    MetadataHttpTarget,
    MetadataScanTarget,
    ScrapeBlockedKind,
    ScrapeJobItemRow,
    ScrapeJobItemStatus,
    ScrapeJobRecord,
    WorkDetailRow,
} from '../../../../shared/contracts';

export interface MetaFieldDef {
    key: 'title' | 'releaseDate' | 'duration' | 'studio' | 'tags' | 'actors';
    label: string;
}

/**
 * 核心 6 字段（片名、发行日、时长、片商、标签、演员）。
 * 导演（director）与系列（series）在许多作品上站点本身无记录，不作为"资料不全"待抓判据。
 */
export const CORE_META_FIELDS: readonly MetaFieldDef[] = [
    { key: 'title', label: '片名' },
    { key: 'releaseDate', label: '发行日' },
    { key: 'duration', label: '时长' },
    { key: 'studio', label: '片商' },
    { key: 'tags', label: '标签' },
    { key: 'actors', label: '演员' },
] as const;

export interface FieldBit {
    key: MetaFieldDef['key'];
    label: string;
    filled: boolean;
    locked: boolean;
}

export interface FieldCompleteness {
    bits: FieldBit[];
    count: number;
    total: number;
    missingLabels: string[];
}

export function extractFieldBits(
    meta: Partial<Pick<ExtractedFields, 'title' | 'releaseDate' | 'duration' | 'studio' | 'tags' | 'actors'>> | WorkDetailRow | null | undefined,
    manualFields?: readonly string[],
): FieldCompleteness {
    const lockedSet = new Set(manualFields ?? []);
    const bits: FieldBit[] = [];
    const missingLabels: string[] = [];
    let count = 0;

    for (const def of CORE_META_FIELDS) {
        let filled = false;
        if (meta) {
            if (def.key === 'tags') filled = Boolean(meta.tags && meta.tags.length > 0);
            else if (def.key === 'actors') filled = Boolean(meta.actors && meta.actors.length > 0);
            else filled = Boolean((meta as Record<string, unknown>)[def.key]);
        }
        if (filled) count += 1;
        else missingLabels.push(def.label);
        bits.push({
            key: def.key,
            label: def.label,
            filled,
            locked: lockedSet.has(def.key),
        });
    }

    return {
        bits,
        count,
        total: CORE_META_FIELDS.length,
        missingLabels,
    };
}

const MANUAL_ID_PATTERNS: readonly { re: RegExp; build: (m: RegExpMatchArray) => string }[] = [
    { re: /\bFC2[-_ ]?PPV[-_ ]?(\d{3,8})(?![0-9A-Za-z])/i, build: (m) => `FC2-PPV-${m[1]}` },
    {
        re: /\b(\d{0,3}[A-Za-z][A-Za-z0-9]{1,7})[-_](\d{2,6})(?![0-9A-Za-z])/,
        build: (m) => `${m[1].toUpperCase()}-${m[2]}`,
    },
    {
        re: /\b([A-Za-z][A-Za-z0-9]{1,7})[-_]([A-Za-z]\d{1,5})(?![0-9A-Za-z])/,
        build: (m) => `${m[1].toUpperCase()}-${m[2].toUpperCase()}`,
    },
    {
        re: /\b(\d{6})[-_](\d{2,4})(?![0-9A-Za-z])/,
        build: (m) => `${m[1]}-${m[2]}`,
    },
];

/**
 * 从多行文本 / 逗号空格分隔 / 文件路径中提取并去重番号清单。
 */
export function parseManualWorkKeys(raw: string): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    const normalizedInput = raw.replace(/\[[^\]]*\]|【[^】]*】|\([^)]*\)/g, ' ');
    const tokens = normalizedInput
        .split(/[\r\n,;\t\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);

    for (const token of tokens) {
        const cleaned = token
            .replace(/^.*[\\/]/, '')
            .replace(/\.[a-z0-9]{2,5}$/i, '')
            .trim();
        if (!cleaned) continue;

        let code = '';
        for (const pat of MANUAL_ID_PATTERNS) {
            const m = cleaned.match(pat.re);
            if (m) {
                code = pat.build(m);
                break;
            }
        }
        if (!code && /^[A-Za-z0-9]+[-_][A-Za-z0-9_-]{1,20}$/.test(cleaned) && /\d/.test(cleaned)) {
            code = cleaned.toUpperCase();
        }
        if (code && !seen.has(code)) {
            seen.add(code);
            out.push(code);
        }
    }
    return out;
}

export function formatCountdown(ms: number): string {
    const totalSec = Math.max(0, Math.ceil(ms / 1000));
    const min = Math.floor(totalSec / 60);
    const sec = totalSec % 60;
    return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

const DEFAULT_WORK_EXEC_MS = 10_000;
const AVG_WORK_GAP_MS = 13_000;

function medianOf(nums: number[]): number | null {
    if (!nums.length) return null;
    const sorted = [...nums].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 1
        ? sorted[mid]!
        : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export function formatElapsedMs(
    snap: Pick<MetadataHttpJobSnapshot, 'status' | 'startedAt'> | null | undefined,
    nowMs: number,
): number | null {
    if (!snap || snap.status !== 'running' || !Number.isFinite(snap.startedAt) || snap.startedAt <= 0) {
        return null;
    }
    return Math.max(0, nowMs - snap.startedAt);
}

/**
 * 剩余时间估算：严格分离「当前正在等待的倒计时」与「纯请求耗时」，
 * 绝不把当前这部已等待掉的时间算进已完成均值里（避免倒计时快归零时 ETA 反而涨成已耗时）。
 */
export function estimateEtaMs(
    snap: Pick<
        MetadataHttpJobSnapshot,
        'status' | 'progress' | 'startedAt' | 'cooldownUntil' | 'nextPaceAt' | 'rows'
    > | null | undefined,
    nowMs: number,
    displayRows?: readonly Pick<ScrapeDisplayRow, 'durationMs' | 'hitCache'>[],
): number | null {
    if (!snap || snap.status !== 'running') return null;
    const { total, processed } = snap.progress;
    const remaining = total - processed;
    if (remaining <= 0) return null;

    const cdRem = Math.max(0, (snap.cooldownUntil ?? 0) - nowMs);
    const paceRem = Math.max(0, (snap.nextPaceAt ?? 0) - nowMs);
    const activeWaitMs = Math.max(cdRem, paceRem);

    const execSamples: number[] = [];
    if (displayRows?.length) {
        for (const r of displayRows) {
            if (!r.hitCache && typeof r.durationMs === 'number' && Number.isFinite(r.durationMs) && r.durationMs > 0) {
                execSamples.push(r.durationMs);
            }
        }
    } else if (snap.rows?.length) {
        for (const r of snap.rows) {
            const totalMs = r.durations?.totalMs;
            if (!r.hitCache && typeof totalMs === 'number' && Number.isFinite(totalMs) && totalMs > 0) {
                execSamples.push(totalMs);
            }
        }
    }

    const execMs = medianOf(execSamples) ?? DEFAULT_WORK_EXEC_MS;
    const currentRemMs = activeWaitMs > 0
        ? activeWaitMs + execMs
        : Math.max(2_000, Math.round(execMs * 0.5));
    const laterCount = Math.max(0, remaining - 1);
    return Math.round(currentRemMs + laterCount * (execMs + AVG_WORK_GAP_MS));
}

export function formatDurationMs(ms: number | null | undefined, hitCache?: boolean): string {
    if (hitCache) return '0ms';
    if (ms === null || ms === undefined || !Number.isFinite(ms) || ms <= 0) return '—';
    if (ms < 1000) return `${Math.round(ms)}ms`;
    return `${(ms / 1000).toFixed(1)}s`;
}

export function shortJobId(jobId: string): string {
    if (!jobId) return '';
    return jobId.slice(0, 6);
}

export function resolveScopeLabel(
    serial: string | null | undefined,
    scope: string | null | undefined,
    disks: readonly DiskRow[],
): string {
    let base = '未知来源';
    if (!serial || serial === '__all__') {
        base = '全部磁盘';
    } else if (serial === 'manual') {
        base = '手动番号';
    } else {
        const d = disks.find((x) => x.serial === serial);
        base = d
            ? formatDiskDisplay({ serial: d.serial, drive: d.drive, label: d.label, online: d.online })
            : serial;
    }
    const sub = (scope || '').trim();
    return sub ? `${base} / ${sub}` : base;
}

export type ScrapeRowFilter = 'all' | 'ok' | 'no-match' | 'blocked' | 'error';

export interface ScrapeDisplayRow {
    writeRel: string;
    seq: number;
    workKey: string;
    target: MetadataHttpTarget;
    status: ScrapeJobItemStatus;
    isInflight: boolean;
    title: string | null;
    hitSite: string | null;
    hitCache: boolean;
    durationMs: number | null;
    blockedKind: ScrapeBlockedKind | null;
    message: string;
    errorDetail: string | null;
    metadata: ExtractedFields | null;
    row: MetadataHttpRow | null;
    coverThumb: string | null;
    coverPreview: string | null;
}

export function classifyItemFilter(
    status: ScrapeJobItemStatus,
): Exclude<ScrapeRowFilter, 'all'> | null {
    if (status === 'ok') return 'ok';
    if (status === 'no-match' || status === 'no-id') return 'no-match';
    if (status === 'blocked') return 'blocked';
    if (status === 'error' || status === 'bad-cover') return 'error';
    return null;
}

export function blockedKindLabel(kind: ScrapeBlockedKind | null | undefined): string {
    if (!kind) return '';
    if (kind === 'cf') return 'CF';
    if (kind === 'login') return '登录墙';
    if (kind === '429') return '429';
    if (kind === '403') return '403';
    if (kind === '4xx') return '4xx';
    if (kind === '5xx') return '5xx';
    if (kind === 'tls') return 'TLS';
    return String(kind);
}

export function describeRowStatus(row: ScrapeDisplayRow): {
    badge: string;
    tone: 'active' | 'ok' | 'warn' | 'err' | 'muted';
    reasonTag: string;
    reasonText: string;
} {
    if (row.isInflight || row.status === 'running') {
        return { badge: '在飞', tone: 'active', reasonTag: '', reasonText: '请求中…' };
    }
    if (row.status === 'queued') {
        return { badge: '排队', tone: 'muted', reasonTag: '', reasonText: '等待队列' };
    }
    if (row.status === 'ok') {
        const coverAction = row.row?.coverAction;
        const coverMessage = row.row?.coverMessage;
        if (coverAction === 'replaced') {
            return { badge: '命中', tone: 'ok', reasonTag: '已换封面', reasonText: coverMessage || '已替换抽帧封面' };
        }
        if (coverAction === 'filled') {
            return { badge: '命中', tone: 'ok', reasonTag: '已补封面', reasonText: coverMessage || '已补全封面' };
        }
        if (coverAction === 'offline') {
            return { badge: '命中', tone: 'warn', reasonTag: '盘离线', reasonText: coverMessage || '盘不在线，暂未换封面' };
        }
        if (coverAction === 'failed') {
            return { badge: '命中', tone: 'warn', reasonTag: '封面失败', reasonText: coverMessage || '封面未替换' };
        }
        return {
            badge: '命中',
            tone: 'ok',
            reasonTag: '',
            reasonText: row.hitCache ? '本地缓存复用' : '—',
        };
    }
    if (row.status === 'blocked') {
        const tag = blockedKindLabel(row.blockedKind) || '被拦';
        return {
            badge: '被拦',
            tone: 'warn',
            reasonTag: tag,
            reasonText: row.message || row.errorDetail || '触发站点拦截',
        };
    }
    if (row.status === 'no-match' || row.status === 'no-id') {
        return {
            badge: '未命中',
            tone: 'muted',
            reasonTag: row.status === 'no-id' ? '无番号' : '无记录',
            reasonText: row.message || (row.status === 'no-id' ? '无法识别番号' : '站点无此番号记录'),
        };
    }
    return {
        badge: '出错',
        tone: 'err',
        reasonTag: '异常',
        reasonText: row.message || row.errorDetail || '请求失败',
    };
}

/**
 * 合并 DB 持久化条目与内存实时快照（`rows` + `inflight`），确保执行中可见完整队列与实时状态。
 */
export function mergeLiveJobItems(
    dbItems: readonly ScrapeJobItemRow[],
    liveSnap: MetadataHttpJobSnapshot | null | undefined,
): ScrapeDisplayRow[] {
    const inflightSet = new Set(liveSnap?.inflight ?? []);
    const liveRowByRel = new Map<string, MetadataHttpRow>();
    for (const r of liveSnap?.rows ?? []) {
        liveRowByRel.set(r.writeRel, r);
    }

    if (!dbItems.length && liveSnap?.rows.length) {
        return liveSnap.rows.map((r, idx) => ({
            writeRel: r.writeRel,
            seq: idx,
            workKey: r.workKey || r.query,
            target: {
                kind: r.kind ?? 'dir',
                dir: '',
                name: r.name || r.workKey || r.query,
                writeRel: r.writeRel,
                query: r.query || r.workKey,
            },
            status: r.status,
            isInflight: inflightSet.has(r.writeRel),
            title: r.title ?? null,
            hitSite: r.hitSite ?? null,
            hitCache: Boolean(r.hitCache),
            durationMs: r.durations?.totalMs ?? null,
            blockedKind: r.blockedKind ?? null,
            message: r.message ?? '',
            errorDetail: r.errorDetail ?? null,
            metadata: r.metadata ?? null,
            row: r,
            coverThumb: null,
            coverPreview: null,
        }));
    }

    return dbItems.map((item) => {
        const liveRow = liveRowByRel.get(item.writeRel);
        const row = liveRow ?? item.row ?? null;
        const isInflight = inflightSet.has(item.writeRel);
        const status: ScrapeJobItemStatus = isInflight
            ? 'running'
            : liveRow
              ? liveRow.status
              : item.status;

        return {
            writeRel: item.writeRel,
            seq: item.seq,
            workKey: item.workKey || row?.workKey || row?.query || '',
            target: item.target,
            status,
            isInflight,
            title: row?.title ?? null,
            hitSite: row?.hitSite ?? item.hitSite ?? null,
            hitCache: Boolean(row?.hitCache),
            durationMs: row?.durations?.totalMs ?? null,
            blockedKind: row?.blockedKind ?? item.blockedKind ?? null,
            message: row?.message ?? '',
            errorDetail: row?.errorDetail ?? item.errorDetail ?? null,
            metadata: row?.metadata ?? null,
            row,
            coverThumb: item.coverThumb ?? null,
            coverPreview: item.coverPreview ?? null,
        };
    });
}

export interface ScrapeSummary {
    total: number;
    done: number;
    ok: number;
    full: number;
    partial: number;
    noMatch: number;
    blocked: number;
    error: number;
    failedTargets: MetadataHttpTarget[];
    blockedTargets: MetadataHttpTarget[];
}

export function buildScrapeSummary(rows: readonly ScrapeDisplayRow[], totalOverride?: number): ScrapeSummary {
    let ok = 0;
    let full = 0;
    let partial = 0;
    let noMatch = 0;
    let blocked = 0;
    let error = 0;
    const failedTargets: MetadataHttpTarget[] = [];
    const blockedTargets: MetadataHttpTarget[] = [];
    const seenFailed = new Set<string>();
    const seenBlocked = new Set<string>();

    for (const r of rows) {
        const cls = classifyItemFilter(r.status);
        if (!cls) continue;
        if (cls === 'ok') {
            ok += 1;
            const c = extractFieldBits(r.metadata).count;
            if (c >= CORE_META_FIELDS.length) full += 1;
            else partial += 1;
            continue;
        }
        if (cls === 'no-match') noMatch += 1;
        else if (cls === 'blocked') blocked += 1;
        else error += 1;

        const key = r.workKey || r.writeRel;
        if (key && !seenFailed.has(key)) {
            seenFailed.add(key);
            failedTargets.push(r.target);
        }
        if (cls === 'blocked' && key && !seenBlocked.has(key)) {
            seenBlocked.add(key);
            blockedTargets.push(r.target);
        }
    }

    const done = ok + noMatch + blocked + error;
    return {
        total: totalOverride ?? rows.length,
        done,
        ok,
        full,
        partial,
        noMatch,
        blocked,
        error,
        failedTargets,
        blockedTargets,
    };
}

export interface PaceBannerState {
    kind: 'login' | 'circuit' | 'cooldown' | 'long-break' | 'long-tail' | 'pace' | 'paused';
    text: string;
    remainingMs: number;
    tone: 'warn' | 'active' | 'muted';
}

export function computePaceBanner(
    snap: Pick<
        MetadataHttpJobSnapshot,
        'status' | 'message' | 'cooldownUntil' | 'nextPaceAt' | 'paceKind' | 'inflight' | 'progress' | 'consecutiveBlocks'
    > | null | undefined,
    nowMs: number,
): PaceBannerState | null {
    if (!snap) return null;
    if (snap.status === 'paused') {
        const msg = snap.message || '';
        if (msg.includes('登录')) {
            return {
                kind: 'login',
                text: msg,
                remainingMs: 0,
                tone: 'warn',
            };
        }
        if (msg.includes('熔断') || msg.includes('连续多次被站点拦截')) {
            return {
                kind: 'circuit',
                text: msg,
                remainingMs: 0,
                tone: 'warn',
            };
        }
        return {
            kind: 'paused',
            text: msg || '任务已暂停 · 在飞请求已安全中断归队，已抓结果已落库',
            remainingMs: 0,
            tone: 'muted',
        };
    }

    if (snap.status !== 'running') return null;

    const cdRem = (snap.cooldownUntil ?? 0) - nowMs;
    if (cdRem > 0) {
        const blocks = snap.consecutiveBlocks ?? 0;
        const suffix = blocks > 0 ? ` · ${blocks}/3` : '';
        return {
            kind: 'cooldown',
            text: `冷却重试 ${formatCountdown(cdRem)}${suffix}`,
            remainingMs: cdRem,
            tone: 'warn',
        };
    }

    const paceRem = (snap.nextPaceAt ?? 0) - nowMs;
    if (paceRem > 0) {
        if (snap.paceKind === 'long-break') {
            return {
                kind: 'long-break',
                text: `长休 ${formatCountdown(paceRem)} · 每 ${SCRAPE_LONG_BREAK_EVERY} 部`,
                remainingMs: paceRem,
                tone: 'active',
            };
        }
        if (snap.paceKind === 'long-tail') {
            return {
                kind: 'long-tail',
                text: `长停顿 ${formatCountdown(paceRem)}`,
                remainingMs: paceRem,
                tone: 'active',
            };
        }
        return {
            kind: 'pace',
            text: `等待 ${formatCountdown(paceRem)}`,
            remainingMs: paceRem,
            tone: 'active',
        };
    }

    if (snap.progress.current) {
        return {
            kind: 'pace',
            text: `抓取中 ${snap.progress.current}`,
            remainingMs: 0,
            tone: 'active',
        };
    }

    return null;
}

export interface CrossTabPillState {
    visible: boolean;
    dot: 'active' | 'warn' | 'ok';
    text: string;
    targetJobId: string;
}

export function computeCrossTabPill(params: {
    liveSnap: MetadataHttpJobSnapshot | null;
    interruptedJobs: readonly ScrapeJobRecord[];
    unseenJob: MetadataHttpJobSnapshot | null;
    nowMs: number;
}): CrossTabPillState | null {
    const { liveSnap, interruptedJobs, unseenJob, nowMs } = params;

    if (liveSnap && (liveSnap.status === 'running' || liveSnap.status === 'paused')) {
        if (liveSnap.status === 'paused') {
            const needLogin = (liveSnap.message || '').includes('登录');
            const isCircuit = (liveSnap.message || '').includes('连续多次');
            return {
                visible: true,
                dot: 'warn',
                text: needLogin
                    ? '抓取已暂停 · 需登录'
                    : isCircuit
                      ? '抓取已暂停 · 熔断保护'
                      : `抓取已暂停 ${liveSnap.progress.processed}/${liveSnap.progress.total}`,
                targetJobId: liveSnap.id,
            };
        }

        const cdRem = (liveSnap.cooldownUntil ?? 0) - nowMs;
        if (cdRem > 0) {
            return {
                visible: true,
                dot: 'warn',
                text: `冷却 ${formatCountdown(cdRem)}`,
                targetJobId: liveSnap.id,
            };
        }
        const paceRem = (liveSnap.nextPaceAt ?? 0) - nowMs;
        if (paceRem > 0) {
            const prefix =
                liveSnap.paceKind === 'long-break'
                    ? '长休'
                    : liveSnap.paceKind === 'long-tail'
                      ? '长停'
                      : '等待';
            return {
                visible: true,
                dot: 'active',
                text: `${prefix} ${formatCountdown(paceRem)} · ${liveSnap.progress.processed}/${liveSnap.progress.total}`,
                targetJobId: liveSnap.id,
            };
        }
        return {
            visible: true,
            dot: 'active',
            text: `抓取 ${liveSnap.progress.processed}/${liveSnap.progress.total}`,
            targetJobId: liveSnap.id,
        };
    }

    if (unseenJob) {
        return {
            visible: true,
            dot: unseenJob.status === 'error' ? 'warn' : 'ok',
            text: `抓取完成 ${unseenJob.progress.hits}/${unseenJob.progress.total}`,
            targetJobId: unseenJob.id,
        };
    }

    if (interruptedJobs.length > 0) {
        const top = interruptedJobs[0]!;
        return {
            visible: true,
            dot: 'warn',
            text: `有中断抓取 ${top.processed}/${top.total}`,
            targetJobId: top.jobId,
        };
    }

    return null;
}

export function scanTargetKey(t: Pick<MetadataScanTarget, 'query' | 'writeRel' | 'name'>): string {
    return (t.query || t.writeRel || t.name).trim();
}

export function formatMissingFieldsText(fields?: readonly string[]): string {
    if (!fields?.length) return '';
    const labels = new Map(CORE_META_FIELDS.map((f) => [f.key, f.label]));
    return fields.map((k) => labels.get(k as MetaFieldDef['key']) ?? k).join('、');
}

function candidatePriority(t: MetadataScanTarget): number {
    if (t.isTombstone) return 4;
    if (!t.inLibrary) return 0;
    if (!t.hasMetadata) return 1;
    if (t.isPartial) return 3;
    return 2;
}

/**
 * 按「未入库 → 未抓资料 → 资料齐全 → 资料不全 → 墓碑」稳定排序，
 * 让真正未入库/未抓过的作品优先展示并优先入队，资料不全固定排到最后（墓碑压尾）。
 */
export function sortPickCandidates(list: readonly MetadataScanTarget[]): MetadataScanTarget[] {
    return list
        .map((item, idx) => ({ item, idx, prio: candidatePriority(item) }))
        .sort((a, b) => (a.prio !== b.prio ? a.prio - b.prio : a.idx - b.idx))
        .map((x) => x.item);
}
