/**
 * 后台补图队列 —— 配「快速扫描」（`readFolder(..., { lazyRenditions: true })`）：1000 个视频同步抽帧
 * 要 5~15 分钟才回列表（`thumbnail.ts` 自注 0.3~0.9s/个），这里把出图挪到后台、列表先回；
 * 页面用 `/folderThumbs` 每秒问一次并把新图原地贴回卡片。
 *
 * 约束：① 全进程同一时刻只处理一张、严格串行（2.5″ 移动盘 5V/1A、USB 口 0.9A 会掉压掉盘，
 * 见 `useScanFlow.ts` 顶部）；CPU 并发已由 ffmpeg / sharp 内部多线程给。② 心跳才干活：页面轮询
 * 刷新 `watchUntil`，离开约 15s 自动停，剩余保持 `rendition:'pending'` 下次续补。③ 写回用
 * `updateCacheDataQuiet`（只改 sig/rendition，不动目录/名字，不必整库重建），并且进
 * `queueCacheWrite` 同主键队列重读最新文档，避免盖掉并发 rescan。
 */
import { findCache, updateCacheDataQuiet } from '../repos/cacheRepo';
import { diskNameOf, getExt, makeRenditions, queueCacheWrite } from './folderCache';
import { dropEphemeralFolder, getEphemeralFolder, persistEphemeralFolder } from './ephemeralFolder';
import { findDriveByLetter, toFullPath } from '../../utils/driveIdentity';
import type { FileInfo, OpenMode, SearchCache } from '../../../shared/contracts';

export interface RenditionJobCtx {
    serial: string;
    drive: string;
    relPath: string;
    mode: OpenMode;
    /** 'ephemeral' = 「仅打开（不缓存）」的内存文档（不落 cache.sqlite）；缺省 'cache' */
    source?: 'cache' | 'ephemeral';
}

interface RenditionUpdate {
    srcMtime?: number;
    srcBytes?: number;
    /** 缺省 = 生成失败 */
    sig?: string;
}

interface RenditionJob {
    key: string;
    ctx: RenditionJobCtx;
    watchUntil: number;
    /** 本轮已尝试过的条目身份（含源 mtime/size）—— 防同一张被反复挑中 */
    attempted: Set<string>;
    updates: Map<string, RenditionUpdate>;
    lastFlushAt: number;
    writeFailed: boolean;
    /** ephemeral 快照有未落盘的补图结果（节流持久化用） */
    ephemeralDirty: boolean;
    lastPersistAt: number;
}

const HEARTBEAT_MS = 15_000;
const FLUSH_EVERY = 3;
const FLUSH_MS = 1500;
/** 写回失败后的冷却：期间轮询得到 `stalled:true`（前端停轮询，不再反复触发重抽） */
const STALL_MS = 30_000;
/** 未缓存快照的补图进度持久化节流：整份目录重编码 + 写库较贵，攒够间隔或任务收尾时落一次 */
const EPHEMERAL_PERSIST_MS = 5_000;

let heartbeatMs = HEARTBEAT_MS;
let driveCheck = defaultDriveCheck;
async function defaultDriveCheck(drive: string, serial: string): Promise<boolean> {
    const d = await findDriveByLetter(drive).catch(() => null);
    return d?.serial === serial;
}

const jobs = new Map<string, RenditionJob>();
const stalledUntil = new Map<string, number>();
let pumping = false;
/** 批量扫描读盘期间（`deferRender` 请求刷新）后台补图让路 —— 同一时刻只有一路盘上读 */
let bulkBusyUntil = 0;
export function noteBulkScanActivity(windowMs = 5000): void {
    bulkBusyUntil = Math.max(bulkBusyUntil, Date.now() + windowMs);
}

const jobKeyOf = (ctx: RenditionJobCtx) =>
    `${ctx.source === 'ephemeral' ? 'e' : 'c'}\u0000${ctx.serial}\u0000${(ctx.relPath || '').toLowerCase()}\u0000${ctx.mode}`;
const applyKeyOf = (item: FileInfo) =>
    `${item.type}\u0000${item.dir}\u0000${item.name}\u0000${item.ext || ''}`;
const attemptKeyOf = (item: FileInfo) =>
    `${applyKeyOf(item)}\u0000${item.srcMtime ?? ''}\u0000${item.srcBytes ?? ''}`;

/** 入队 / 心跳续期（同一目录重复调用只刷新；刷新后排到最新 = 优先） */
export function enqueueRenditionJob(ctx: RenditionJobCtx): void {
    if (!ctx.serial || !ctx.drive) return;
    const norm: RenditionJobCtx = {
        serial: ctx.serial,
        drive: ctx.drive,
        relPath: ctx.relPath || '',
        mode: ctx.mode,
        source: ctx.source === 'ephemeral' ? 'ephemeral' : 'cache',
    };
    const key = jobKeyOf(norm);
    const now = Date.now();
    const until = stalledUntil.get(key);
    if (until !== undefined) {
        if (now < until) return;
        stalledUntil.delete(key);
    }
    const existing = jobs.get(key);
    if (existing) {
        existing.watchUntil = now + heartbeatMs;
        jobs.delete(key);
        jobs.set(key, existing);
    } else {
        jobs.set(key, {
            key,
            ctx: norm,
            watchUntil: now + heartbeatMs,
            attempted: new Set(),
            updates: new Map(),
            lastFlushAt: now,
            writeFailed: false,
            ephemeralDirty: false,
            lastPersistAt: now,
        });
    }
    void pump().catch(e => console.error('[renditionQueue] pump 异常:', e));
}

/** `/openFolder` 命中缓存文档时：还有待补条就挂队列（重启/离开后续补） */
export function resumeRenditionForDoc(doc: SearchCache, drive: string, source: 'cache' | 'ephemeral' = 'cache'): void {
    if (!drive || !doc?.data?.some(it => it.rendition === 'pending')) return;
    if (source === 'cache') dropEphemeralFolder(doc.serial, doc.relPath, doc.mode);
    enqueueRenditionJob({ serial: doc.serial, drive, relPath: doc.relPath, mode: doc.mode, source });
}

/**
 * 平铺这类「一条列表跨多份缓存文档」的入口：按条目反推要续补的文档。
 * 媒体条目的 `dir` 就是所在文档 relPath；收敛作品卡（work）挂在父层文档 ⇒ 再加父目录候选。
 */
export function resumeFromItems(serial: string, drive: string, mode: OpenMode, items: FileInfo[]): void {
    if (!serial || !drive) return;
    const candidates = new Set<string>();
    for (const it of items) {
        if (it.rendition !== 'pending') continue;
        candidates.add(it.dir || '');
        if (it.type === 'work') {
            const cut = (it.dir || '').lastIndexOf('/');
            candidates.add(cut === -1 ? '' : it.dir.slice(0, cut));
        }
    }
    for (const rel of candidates) enqueueRenditionJob({ serial, drive, relPath: rel, mode });
}

/** 写回停摆冷却期内 ⇒ 前端本轮先别轮询（下次重新打开再试） */
export function isRenditionStalled(
    serial: string, relPath: string, mode: OpenMode, source: 'cache' | 'ephemeral' = 'cache',
): boolean {
    const key = jobKeyOf({ serial, drive: '', relPath, mode, source });
    const until = stalledUntil.get(key);
    if (until === undefined) return false;
    if (Date.now() >= until) {
        stalledUntil.delete(key);
        return false;
    }
    return true;
}

/** 把一批补图结果应用到某份文档（只动仍是 pending 且源身份未变的条目） */
function applyUpdates(data: FileInfo[], updates: Map<string, RenditionUpdate>): boolean {
    let changed = false;
    for (const it of data) {
        if (it.rendition !== 'pending') continue;
        const u = updates.get(applyKeyOf(it));
        // 源文件在扫描后又变了（或整层被 rescan 替换）⇒ 这条更新作废，交给新扫描/下一轮
        if (!u || it.srcMtime !== u.srcMtime || it.srcBytes !== u.srcBytes) continue;
        if (u.sig) {
            it.sig = u.sig;
            delete it.rendition;
        } else {
            it.rendition = 'failed';
        }
        changed = true;
    }
    return changed;
}

/** 任务收尾 / 离开时把节流期间攒下的 ephemeral 进度立即落盘 */
function persistEphemeralIfDirty(job: RenditionJob): void {
    if (job.ctx.source !== 'ephemeral' || !job.ephemeralDirty) return;
    persistEphemeralFolder(job.ctx.serial, job.ctx.relPath, job.ctx.mode);
    job.ephemeralDirty = false;
    job.lastPersistAt = Date.now();
}

async function flushJob(job: RenditionJob): Promise<void> {
    const updates = job.updates;
    if (!updates.size || job.writeFailed) return;
    job.updates = new Map();
    job.lastFlushAt = Date.now();
    if (job.ctx.source === 'ephemeral') {
        // 「仅打开（不缓存）」快照：不写 cache.sqlite，只更新自己的快照（内存 + uncached.sqlite）
        const doc = getEphemeralFolder(job.ctx.serial, job.ctx.relPath, job.ctx.mode, false);
        if (doc && applyUpdates(doc.data, updates)) job.ephemeralDirty = true;
        if (job.ephemeralDirty) {
            const noPending = !doc || !doc.data.some(it => it.rendition === 'pending');
            if (noPending || Date.now() - job.lastPersistAt >= EPHEMERAL_PERSIST_MS) {
                persistEphemeralFolder(job.ctx.serial, job.ctx.relPath, job.ctx.mode);
                job.ephemeralDirty = false;
                job.lastPersistAt = Date.now();
            }
        }
        return;
    }
    try {
        await queueCacheWrite(job.ctx.serial, job.ctx.relPath, job.ctx.mode, async () => {
            const fresh = await findCache(job.ctx.serial, job.ctx.relPath, job.ctx.mode);
            if (!fresh) return;
            if (applyUpdates(fresh.data, updates)) {
                await updateCacheDataQuiet(job.ctx.serial, job.ctx.relPath, job.ctx.mode, fresh.data);
            }
        });
    } catch (e) {
        // 写库失败：丢掉这批结果、停任务并进冷却（条目仍是 pending，下次打开再试）；
        // 不降级成"无限重抽"—— 否则每秒轮询会反复抽同一批视频。
        job.writeFailed = true;
        stalledUntil.set(job.key, Date.now() + STALL_MS);
        console.error('[renditionQueue] 写回补图状态失败:', job.ctx.relPath, e);
    }
}

async function processOne(job: RenditionJob, item: FileInfo): Promise<void> {
    job.attempted.add(attemptKeyOf(item));
    const ext = item.ext !== undefined ? item.ext : getExt(diskNameOf(item));
    const filepath = `${toFullPath(job.ctx.drive, item.dir)}/${diskNameOf(item)}`;
    let sig = '';
    try {
        // 图仓落盘成功才算拿到指纹；makeRenditions 等待 putBin，失败返回空串按"这次没成"处理
        sig = await makeRenditions(filepath, ext);
    } catch {
        sig = '';
    }
    if (!sig && !(await driveCheck(job.ctx.drive, job.ctx.serial))) {
        // 盘可能被拔了：不能误标 failed —— 保持 pending，等下次打开续补
        await flushJob(job);
        persistEphemeralIfDirty(job);
        jobs.delete(job.key);
        return;
    }
    job.updates.set(applyKeyOf(item), {
        srcMtime: item.srcMtime,
        srcBytes: item.srcBytes,
        ...(sig ? { sig } : {}),
    });
    if (job.updates.size >= FLUSH_EVERY || Date.now() - job.lastFlushAt >= FLUSH_MS) {
        await flushJob(job);
    }
}

async function pump(): Promise<void> {
    if (pumping) return;
    pumping = true;
    try {
        while (jobs.size > 0) {
            // 取最新（最近在看）的那一项；它做完自然轮到次新的
            const job = [...jobs.values()].pop()!;
            if (Date.now() >= job.watchUntil) {
                persistEphemeralIfDirty(job);
                jobs.delete(job.key);
                continue;
            }
            if (Date.now() < bulkBusyUntil) {
                // 批量扫描正在读盘：等它停（期间轮询仍可续心跳；过期下一轮丢掉）
                await new Promise(resolve => setTimeout(resolve, 250));
                continue;
            }
            // ephemeral 文档用 touch=false：没人轮询时它应该按 TTL 正常过期
            const doc = job.ctx.source === 'ephemeral'
                ? getEphemeralFolder(job.ctx.serial, job.ctx.relPath, job.ctx.mode, false)
                : await findCache(job.ctx.serial, job.ctx.relPath, job.ctx.mode).catch(() => null);
            if (!doc) {
                jobs.delete(job.key);
                continue;
            }
            const item = doc.data.find(it => it.rendition === 'pending' && !job.attempted.has(attemptKeyOf(it)));
            if (!item) {
                await flushJob(job);
                persistEphemeralIfDirty(job);
                jobs.delete(job.key);
                continue;
            }
            if (!(await driveCheck(job.ctx.drive, job.ctx.serial))) {
                // 盘不在：保留 pending，丢掉任务（下次打开重新入队）
                persistEphemeralIfDirty(job);
                jobs.delete(job.key);
                continue;
            }
            await processOne(job, item);
            if (job.writeFailed) jobs.delete(job.key);
        }
    } finally {
        pumping = false;
    }
}

/** 测试用：等队列跑空（最多 timeoutMs） */
export function whenRenditionQueueIdle(timeoutMs = 10_000): Promise<void> {
    return new Promise((resolve, reject) => {
        const start = Date.now();
        const tick = () => {
            if (!pumping && jobs.size === 0) return resolve();
            if (Date.now() - start > timeoutMs) return reject(new Error('renditionQueue idle timeout'));
            setTimeout(tick, 10);
        };
        tick();
    });
}

/** 仅测试：改心跳/盘在线判定；传 null 恢复默认（不碰真实磁盘） */
export function __setRenditionQueueForTest(opts: {
    heartbeatMs?: number;
    driveCheck?: (drive: string, serial: string) => Promise<boolean>;
} | null): void {
    if (!opts) {
        heartbeatMs = HEARTBEAT_MS;
        driveCheck = defaultDriveCheck;
        stalledUntil.clear();
        bulkBusyUntil = 0;
        return;
    }
    if (opts.heartbeatMs !== undefined) heartbeatMs = opts.heartbeatMs;
    if (opts.driveCheck) driveCheck = opts.driveCheck;
}
