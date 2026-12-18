/**
 * 管理助手 · 长任务注册表（job 化）
 * ===========================================================================
 * 对应 PRD D5：前端 `fetch` 没有超时，一个抓取批次可能跑几分钟
 * （几十条 × 每条约 3–30 秒）。**单请求挂死**是这个模块最容易出的故障形态，
 * 所以长任务一律拆成三段：
 *
 *     POST /assistant/jobs   → 立刻返回 { jobId }（起任务）
 *     POST /assistant/jobs?id=&act=pause|resume → 暂停 / 继续
 *     GET  /assistant/jobs   → 轮询进度/结果（读快照）
 *     DELETE /assistant/jobs → 终止（abort 在飞请求；**已经拿到的结果全部保留**）
 *
 * 「暂停」与「终止」的分界（2026-11-23 定稿）：
 * 暂停 = 不再取新条目，**在飞的几条跑完即停**，可继续；
 * 终止 = 立刻中断在飞请求，且不再继续，但已产出的行照样留在 `rows` 里供写入。
 * 两者都**不能丢结果** —— 丢了就等于让用户白等一轮。
 *
 * 三件事必须是这样：
 *   1. **纯内存**。job 是"这一次会话的进度"，不是数据 —— 落盘反而要处理
 *      "上次没跑完的 job 怎么办"，那是另一套状态机，MVP 不需要。
 *   2. **快照与内部对象分离**。内部 Job 带 `controller`（AbortController），
 *      JSON.stringify 会把它序列化成一坨没用的东西；必须只下发白名单字段。
 *   3. **有上限**。跑完的 job 留在 Map 里供轮询，但不能无限涨 —— 超过上限就淘汰最老的。
 */
import { randomUUID } from 'node:crypto';
import type { AssistantJobKind, AssistantJobStatus, ScrapeEvent, ScrapePaceKind } from '../../../../shared/contracts';

/**
 * `avatar` = 女优头像批量写入（2026-11-08 从一次性 POST 改成任务）。
 * 与 `apply` 分开而不是复用：两者的行形状、并发度、缓存失效口径都不同，
 * 塞进一个 kind 只会让下游到处 `if`。
 */
export type JobKind = AssistantJobKind;
export type JobStatus = AssistantJobStatus;

const MAX_JOB_EVENTS = 500;

export interface JobProgress {
    total: number;
    processed: number;
    hits: number;
    misses: number;
    blocked: number;
    /** 当前正在处理什么，给前端做"实时行"用；空串表示没在跑 */
    current: string;
}

/**
 * 暂停闸门。worker 每取一条之前 `await gate.wait()` —— 暂停时挂在这里，
 * `resume()` / `cancelJob()` 放行。
 *
 * ⚠️ 为什么不是「取消 + 重跑一遍」：抓取是逐条出结果的，重跑等于把已经拿到的
 * 封面全丢掉（2026-10-22 用户反馈的核心问题）。暂停必须让队列**原地停住**。
 * ⚠️ 终止也必须 `resume()`：否则卡在闸门上的 worker 永不返回，`Promise.all`
 * 不 resolve ⇒ job 永远停在 running，前端一直转圈。
 */
class Gate {
    private paused = false;
    private waiters: (() => void)[] = [];

    pause(): void {
        this.paused = true;
    }

    resume(): void {
        this.paused = false;
        const w = this.waiters;
        this.waiters = [];
        for (const fn of w) fn();
    }

    async wait(): Promise<void> {
        if (!this.paused) return;
        await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
}

export interface Job<Row = unknown> {
    id: string;
    kind: JobKind;
    status: JobStatus;
    progress: JobProgress;
    rows: Row[];
    /** 仅 `metadata-http` 等事件流任务使用；未初始化时不出现在 snapshotJob 中 */
    events?: ScrapeEvent[];
    /**
     * **此刻真正在飞的**目标（`writeRel` 列表），由 worker 在取到/交还一条时维护。
     *
     * 为什么不拿 `progress.current` 顶：那是一个字符串，一次只能表达一条；
     * 并发 3 的时候界面需要知道"这三张正在请求"。而"已排队但还没轮到"的卡
     * **不该**转圈 —— 那会让人以为几十张同时在跑（2026-11-14 主人报的就是这个）。
     */
    inflight: string[];
    /** 一句话结果 / 失败原因（面向用户，前端直接显示） */
    message: string;
    startedAt: number;
    endedAt: number | null;
    /** 软取消标记。worker 每处理一条都检查它 */
    cancelled: boolean;
    /** 防止 removeJob 与 worker 退出路径重复写入 job_cancelled 事件 */
    cancelEventEmitted?: boolean;
    /** 暂停时刻（用于恢复时把暂停时长从 startedAt 排掉，避免 ETA 被暂停拉高） */
    pausedAt?: number;
    /** 给 enqueue / runExtract 用的取消信号 */
    controller: AbortController;
    /** 暂停闸门：worker 在取每一条之前等它 */
    gate: Gate;
    /** 仅 `metadata-http` 等节拍/冷却任务透出的运行态时间戳（未设置时不出现在 snapshotJob 中） */
    cooldownUntil?: number | null;
    nextPaceAt?: number | null;
    paceKind?: ScrapePaceKind | null;
    consecutiveBlocks?: number;
    /** 抓取过程中非阻断性写库失败次数（不中断队列，但用于提示历史记录可能不完整） */
    persistErrors?: number;
}

/** 跑完的 job 最多留这么多条。轮询是秒级的，20 条足够覆盖任何界面停留时间 */
const MAX_KEPT = 20;

const JOBS = new Map<string, Job>();

/** 运行中或暂停中的任务都算「活着」：暂停的任务下一秒可以被 resume 写库/写盘。 */
export function listActiveJobs(): Job[] {
    return listJobs().filter(j => j.status === 'running' || j.status === 'paused');
}

export type DataExclusiveOp = 'restore' | 'merge' | 'migrate';

const DATA_EXCLUSIVE_LABELS: Record<DataExclusiveOp, string> = {
    restore: '还原备份',
    merge: '合并备份',
    migrate: '迁移数据目录',
};

/**
 * 数据目录级独占操作（还原/合并备份、迁移数据目录）。
 * 与后台任务互斥：独占期间不能创建/恢复后台任务；独占开始前也拒绝存在活任务。
 * 状态只有这一份，两个方向都以它为准，避免只在单侧入口加判断留下反向竞态。
 */
let dataExclusiveOp: DataExclusiveOp | null = null;

export function currentDataExclusiveOp(): DataExclusiveOp | null {
    return dataExclusiveOp;
}

export function dataExclusiveLabel(op: DataExclusiveOp): string {
    return DATA_EXCLUSIVE_LABELS[op];
}

export function tryBeginDataExclusive(op: DataExclusiveOp): boolean {
    if (dataExclusiveOp) return false;
    dataExclusiveOp = op;
    return true;
}

export function endDataExclusive(op: DataExclusiveOp): void {
    if (dataExclusiveOp === op) dataExclusiveOp = null;
}

export function jobConflictError(message: string): Error & { status: number; kind: string } {
    const err = new Error(message) as Error & { status: number; kind: string };
    err.status = 409;
    err.kind = 'job-conflict';
    return err;
}

function assertNoDataExclusiveForJobStart(): void {
    if (!dataExclusiveOp) return;
    throw jobConflictError(`正在${DATA_EXCLUSIVE_LABELS[dataExclusiveOp]}，请等它结束再启动后台任务`);
}

function sweep(): void {
    if (JOBS.size < MAX_KEPT) return;
    // 只淘汰**已结束**的，按开始时间从老到新。还在跑或暂停中的一条都不能动
    // （暂停中的 job 下一秒就可能被「继续」，淘汰它等于把结果删了）。
    const finished = [...JOBS.values()]
        .filter(j => j.status !== 'running' && j.status !== 'paused')
        .sort((a, b) => a.startedAt - b.startedAt);
    while (JOBS.size >= MAX_KEPT && finished.length) {
        const victim = finished.shift()!;
        JOBS.delete(victim.id);
    }
}

export interface CreateJobOptions<Row = unknown> {
    id?: string;
    rows?: Row[];
    progress?: Partial<JobProgress>;
    events?: ScrapeEvent[];
}

export function createJob<Row = unknown>(kind: JobKind, total = 0, opts?: CreateJobOptions<Row>): Job<Row> {
    assertNoDataExclusiveForJobStart();
    sweep();
    const job: Job<Row> = {
        id: opts?.id || randomUUID(),
        kind,
        status: 'running',
        progress: {
            total,
            processed: 0,
            hits: 0,
            misses: 0,
            blocked: 0,
            current: '',
            ...opts?.progress,
        },
        rows: opts?.rows ? [...opts.rows] : [],
        ...(opts?.events !== undefined ? { events: [...opts.events] } : {}),
        inflight: [],
        message: '',
        startedAt: Date.now(),
        endedAt: null,
        cancelled: false,
        controller: new AbortController(),
        gate: new Gate(),
    };
    JOBS.set(job.id, job as Job);
    return job;
}

/**
 * 取 job。泛型只为调用方少写断言 —— Map 里存的是同一个对象，
 * 真正决定 `rows` 形状的是**创建它的那个 kind**（grab / apply）。
 */
export function getJob<Row = unknown>(id: string): Job<Row> | undefined {
    return JOBS.get(id) as Job<Row> | undefined;
}

export function listJobs(): Job[] {
    return [...JOBS.values()].sort((a, b) => b.startedAt - a.startedAt);
}

/**
 * 暂停：**不再开始新条目，且立刻掐断在飞请求**，队列原地停住可继续。
 * 返回 false = 这个 job 不存在 / 已经停了 —— 前端据此提示，而不是假装暂停成功。
 *
 * ⚠️ 2026-11-23 **第三版，也是最终版**（主人连着两次打回：「怎么还在跑」
 *    「别给旧的上下文影响了你」）：
 *    只挂闸门的做法会让界面写着「已暂停 0 / 4」，而几条卡还在后台跑满 45 秒 ——
 *    那就是"暂停没用"。**在飞必须立刻断**。
 *
 * ⚠️ 11-08 那句「在飞的不掐断」是**旧裁决，已被推翻**，不要拿它当依据。
 *
 * 不丢结果靠**归还队列**：worker 被打断时把这条放回队首
 * （`CancelledError && !job.cancelled ⇒ unshift`），「继续」从队首接着跑，
 * 已产出的 `rows` 一个不动。
 */
export function pauseJob(id: string): boolean {
    const job = JOBS.get(id);
    if (!job || job.status !== 'running') return false;
    job.status = 'paused';
    job.pausedAt = Date.now();
    job.gate.pause();
    /**
     * ⚠️ 顺序必须**先 abort 再换代**：在飞请求握着的是旧 signal，先换就再也 abort 不到了。
     * ⚠️ 必须换新 controller：abort 过的 signal 永远 aborted，复用会让「继续」一发就判取消。
     */
    job.controller.abort();
    job.controller = new AbortController();
    job.progress.current = '';
    return true;
}

/** 继续：放行闸门，从暂停处接着跑（已产出的行、剩余队列都还在） */
export function resumeJob(id: string): boolean {
    const job = JOBS.get(id);
    if (!job || job.status !== 'paused') return false;
    assertNoDataExclusiveForJobStart();
    job.status = 'running';
    job.message = '';
    if (job.pausedAt !== undefined) {
        job.startedAt += Math.max(0, Date.now() - job.pausedAt);
        job.pausedAt = undefined;
    }
    // ⚠️ 不要在这里换 `controller`：在飞的下载还握着旧的 signal，
    // 换掉之后 `cancelJob` 就再也 abort 不到它们了。
    job.gate.resume();
    return true;
}

/**
 * 终止。`cancelled` 让 worker 不再取新条目、`abort` 立刻销毁在飞窗口。
 *
 * ⚠️ **已经产出的 `rows` 一个字都不删**：用户点终止时最关心"抓到的那些还算不算"，
 * 所以 `finishJob` 之后前端照样能拿这些行去写入（`startApply` 只挡 running）。
 */
export function cancelJob(id: string): boolean {
    const job = JOBS.get(id);
    if (!job || (job.status !== 'running' && job.status !== 'paused')) return false;
    job.cancelled = true;
    job.gate.resume(); // 放行卡在闸门上的 worker，让它看到 cancelled 后退出
    job.controller.abort();
    return true;
}

/**
 * 重新打开一个已结束的 job，好让新一批目标**追加到同一个结果表**里。
 *
 * 为什么必须复用同一个 job（而不是起个新的）：结果是按 `job.rows` 发布的 ——
 * 起新 job 等于把原来命中/失败的行整批丢掉（「过验证后重抓被拦项」曾经就丢过一次）。
 * `controller` 必须换新的：abort 过的 signal 永远处于 aborted，复用它会让新一批
 * 一发起就判成取消。
 */
export function reopenJob<Row>(job: Job<Row>): void {
    assertNoDataExclusiveForJobStart();
    job.status = 'running';
    job.cancelled = false;
    job.endedAt = null;
    job.pausedAt = undefined;
    job.gate.resume();
    // 上一批若异常退出，可能留着一张"永远在飞"的卡 ⇒ 重开时先清干净
    job.inflight = [];
    job.controller = new AbortController();
}

export function bumpProgress(job: Job, patch: Partial<JobProgress>): void {
    Object.assign(job.progress, patch);
}

export function pushRow<Row>(job: Job<Row>, row: Row): void {
    job.rows.push(row);
}

/** 仅向需要结构化事件流的任务写入内存滚动日志（最多保留 500 条） */
export function pushJobEvent(job: Job, event: ScrapeEvent): void {
    if (!job.events) job.events = [];
    job.events.push(event);
    if (job.events.length > MAX_JOB_EVENTS) {
        job.events.splice(0, job.events.length - MAX_JOB_EVENTS);
    }
}

export function finishJob(job: Job, status: Exclude<JobStatus, 'running' | 'paused'>, message = ''): void {
    // ⚠️ `paused` 也算"还没收尾"：从暂停态直接终止时，这里若只放行 running，
    // job 会永远停在 paused（前端一直显示"已暂停"，写入/重扫全被 busy 挡住）。
    if (job.status !== 'running' && job.status !== 'paused') return;
    job.status = status;
    job.message = message;
    job.progress.current = '';
    // 收尾时一律清空：worker 正常退出会自己清，但异常/取消路径可能漏一张，
    // 留着就是界面上永远转圈的那张卡（它已经不会再出结果了）
    job.inflight = [];
    job.endedAt = Date.now();
}

/** 下发用白名单视图 —— **绝不**把内部对象直接 sendJson 出去 */
export function snapshotJob(job: Job): Record<string, unknown> {
    return {
        id: job.id,
        kind: job.kind,
        status: job.status,
        progress: { ...job.progress },
        rows: job.rows,
        ...(job.events !== undefined ? { events: [...job.events] } : {}),
        inflight: [...job.inflight],
        message: job.message,
        startedAt: job.startedAt,
        endedAt: job.endedAt,
        ...(job.cooldownUntil !== undefined ? { cooldownUntil: job.cooldownUntil } : {}),
        ...(job.nextPaceAt !== undefined ? { nextPaceAt: job.nextPaceAt } : {}),
        ...(job.paceKind !== undefined ? { paceKind: job.paceKind } : {}),
        ...(job.consecutiveBlocks !== undefined ? { consecutiveBlocks: job.consecutiveBlocks } : {}),
        ...(job.persistErrors ? { persistErrors: job.persistErrors } : {}),
    };
}
