/**
 * 补封面 · 抽帧（把视频关键帧当封面）
 * ===========================================================================
 * 立场：**抽帧是"另一个取图来源"，不是另一条写入链路。**
 * 它产出的行与抓取同形（`FrameRow extends GrabRow`），进同一个 job 表、驱动同一张卡、
 * 经同一个 `/assistant/apply` 写盘。差别只有一处：写盘取字节时读本地缓存文件，而不是下载 URL。
 *
 * 三件事必须成立：
 *   1. **先上卡、再写入**。抽出来的帧只落系统盘缓存，盘上一个字节都不动；用户看了满意才写。
 *      （他要"每次往前些，防止黑色当封面"——没有预览就没有这个"再来一帧"的循环。）
 *   2. **帧缓存一张卡一份**。8 个分卷共用一张脸；按 writeRel 各存一份等于抽 8 次。
 *   3. **引用关系由缓存记录判定**（`readFrameIndex` / `inventory`）。卡键可复算 ⇒ 不需要
 *      sidecar 之类的第二份账；"已经补上正式封面"的卡不在"仍缺封面"集合里，它的帧自然是废的。
 */
import * as fsasync from 'node:fs/promises';
import path from 'node:path';
import { nativeImage } from 'electron';
import { atomicWrite } from '../../../utils/fileAtomic';
import { findDriveBySerial, getDrives } from '../../../utils/driveIdentity';
import { frameJpegAt, probeVideoSeconds, secondsOf } from '../../../utils/thumbnail';
import { cardKeyOf, key16Of } from '../lib/cardKey';
import { FLAT_RATIO, FLAT_SAMPLE, PCT_LADDER, flatRatio, pctOf } from '../lib/frameMath';
import { isVideo } from '../../videoExt';
import { loadMeta } from '../../repos/cacheRepo';
import { scanMissingCovers } from './scan';
import type { ScanTarget } from './scan';
import type { GrabRow } from './grab';
import type { Job } from '../stores/jobs';
import { bumpProgress, finishJob, pushRow } from '../stores/jobs';

/** 抽帧失败的原因。归到 `status:'error'`，不扩 `GrabStatus` 枚举（界面按它换一句人话） */
export type FrameWhy = 'no-video' | 'probe-failed' | 'no-frame' | 'offline';

export interface FrameRow extends GrabRow {
    /** 帧缓存文件名（不含目录）。同一张卡的所有 writeRel 共用一个 */
    frameFile: string;
    /** 实际用的档位（百分比） */
    pct: number;
    /** 阶梯下标。下次「换一帧」= attempt + 1 */
    attempt: number;
    /** 这一张自动跳过了几档纯色帧 */
    skipped: number;
    why?: FrameWhy;
}

/** 纯色帧最多往下跳几档（跳满就认了，否则一部片能耗十几秒） */
const MAX_SKIP = 3;

/**
 * 片花 / 预告的关键词。`kind:'dir'` 的目标要在目录里挑一个视频，而这类文件常与正片同目录
 * 且**文件名排序靠前**（`sample` 的 s 比多数数字小）—— 不剔除就会把片花当封面。
 * 不用"取最大的那个"：`readdir` 只给名字，比大小要 n 次 `stat`，那就是 n 次寻道。
 */
const SAMPLE_RE = /(?:^|[^a-z])(sample|trailer|preview|teaser|cm)(?:[^a-z]|$)|特典|予告|预告/i;

const frameDirOf = (dataDir: string, serial: string) => path.join(dataDir, 'frames', serial);

/** 帧缓存文件名。`nonce` 每次变 ⇒ 预览 URL 跟着变 ⇒ 换一帧不会被浏览器缓存顶住 */
export function frameFileName(k16: string, attempt: number, pct: number, skipped: number, nonce: string): string {
    return `${k16}_a${attempt}_p${pct}_s${skipped}_n${nonce}.jpg`;
}

/** 帧缓存绝对路径。文件名必须已过白名单（路由层负责），这里只拼接 */
export function framePath(dataDir: string, serial: string, file: string): string {
    return path.join(frameDirOf(dataDir, serial), file);
}

/** 从文件名解析元数据。不符合命名的一律 null（半截文件 / 用户手放的东西） */
const FRAME_NAME_RE = /^([0-9a-f]{16})_a(\d{1,2})_p(\d{1,3})_s(\d)_n([0-9a-z]+)\.jpg$/;

function parseFrameName(file: string): { k16: string; attempt: number; pct: number; skipped: number } | null {
    const m = FRAME_NAME_RE.exec(file);
    if (!m) return null;
    return { k16: m[1], attempt: Number(m[2]), pct: Number(m[3]), skipped: Number(m[4]) };
}

/** 盘内相对路径拼接 / 取父目录（本地实现，避免与 server/index.ts 成环） */
const joinRel = (parent: string, name: string) => (parent ? `${parent}/${name}` : name);

/** 卡 → 它的目标们（一张多分卷卡有多个 writeRel） */
function groupByCard(targets: ScanTarget[]): Map<string, ScanTarget[]> {
    const out = new Map<string, ScanTarget[]>();
    for (const t of targets) {
        const key = cardKeyOf({ kind: t.kind, writeRel: t.writeRel, query: t.query });
        const list = out.get(key);
        if (list) {
            if (!list.some(x => x.writeRel === t.writeRel)) list.push(t);
        } else out.set(key, [t]);
    }
    return out;
}

/** 文件名自然序比较（`TST-2` 排在 `TST-10` 前面） */
const natural = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

/**
 * 挑一个能抽帧的视频：`kind:'file'` 用 `srcRel`（扫描时已给），`kind:'dir'` 现场 readdir 找。
 *
 * `kind:'dir'` 会**读一次盘**（readdir，不 stat），这是 spec §八 明列的那一次；
 * 盘离线时根本走不到这里（路由层已挡）。
 */
async function pickVideo(root: string, absOf: (rel: string) => string, t: ScanTarget): Promise<{ rel: string; abs: string } | null> {
    if (t.kind === 'file') {
        if (!t.srcRel) return null;
        return { rel: t.srcRel, abs: absOf(t.srcRel) };
    }
    // 目录形态：目录自己就是影片（scan 的 addFolderFace 只在"目录名能认出番号"时产出）
    const dirRel = t.writeRel.slice(0, t.writeRel.lastIndexOf('/'));
    let names: string[];
    try {
        names = await fsasync.readdir(absOf(dirRel));
    } catch {
        return null;
    }
    const videos = names
        .filter(n => !SAMPLE_RE.test(n) && isVideo(n.slice(n.lastIndexOf('.') + 1)))
        .sort(natural);
    if (!videos.length) return null;
    const rel = joinRel(dirRel, videos[0]);
    return { rel, abs: absOf(rel) };
}

/** 把 JPEG 缩到 64×64 取位图，算最大同色占比。解不开返回 1（当作废帧，宁可往后跳一档） */
function flatnessOf(jpg: Buffer): number {
    const img = nativeImage.createFromBuffer(jpg);
    if (img.isEmpty()) return 1;
    const small = img.resize({ width: FLAT_SAMPLE, height: FLAT_SAMPLE });
    const { width, height } = small.getSize();
    return flatRatio(small.toBitmap(), width, height);
}

/**
 * 抽一张能用的帧：从 `start` 档往后，遇到纯色就再往后（最多跳 MAX_SKIP 档）。
 * 返回 null = 这一部抽不出来（调用方记 `no-frame`，不写半张图）。
 */
async function extractCard(
    videoAbs: string,
    start: number,
    shouldStop: () => boolean,
    /**
     * 取消信号。抽帧是**子进程**，不接信号就只能等它自己结束 + 20 秒超时兜底 ——
     * 用户点了「终止/暂停」还在抽，体感就是"按钮没用"（2026-11-23）。
     */
    signal?: AbortSignal,
): Promise<{ jpg: Buffer; attempt: number; pct: number; skipped: number } | null> {
    // ⚠️ 时长**只 probe 一次**：每跳一档都重 probe 等于在移动硬盘上多读一遍文件头，
    //    最多会变成 12 个子进程（2.5″ 盘最怕的形态）。之后循环里只换秒数。
    const duration = await probeVideoSeconds(videoAbs, signal);
    if (duration === null) return null;

    let attempt = start;
    let skipped = 0;
    for (;;) {
        // 终止/暂停也在这里看一眼：一张纯色卡最坏要抽 4 档，被打断后不该再跑完后三档
        if (shouldStop() || signal?.aborted) return null;

        const pct = pctOf(attempt);
        const jpg = await frameJpegAt(videoAbs, secondsOf(duration, pct), undefined, signal);
        if (!jpg) return null;

        const flat = flatnessOf(jpg) >= FLAT_RATIO;
        // 跳满 MAX_SKIP 档、或已经到阶梯末档 ⇒ 认了这一张（再往后也不会更好）
        const canSkip = flat && skipped < MAX_SKIP && attempt < PCT_LADDER.length - 1;
        if (!canSkip) return { jpg, attempt, pct, skipped };

        attempt += 1;
        skipped += 1;
    }
}

/**
 * 跑一次抽帧任务。**串行、一次一部** —— 机械盘上并发抽帧只会让寻道更密、整体更慢。
 */
export async function runFrameJob(
    serial: string,
    targets: ScanTarget[],
    job: Job<FrameRow>,
    dataDir: string,
    /** 调用方已经查过的盘根。给了就不再自己扫一遍盘表（一次动作只扫一趟） */
    rootHint?: string,
    opts: { append?: boolean } = {},
): Promise<void> {
    let root = rootHint ?? '';
    if (!root) {
        const drive = await findDriveBySerial(serial);
        if (!drive) {
            finishJob(job, 'error', '这块盘现在不在线，插上盘再抽帧');
            return;
        }
        root = drive.root.endsWith('/') || drive.root.endsWith('\\') ? drive.root : `${drive.root}/`;
    }
    const absOf = (rel: string) => path.join(root, rel.replace(/\//g, path.sep));

    const cards = groupByCard(targets);
    const append = opts.append === true;
    bumpProgress(job, {
        total: append ? (job.progress.total ?? 0) + cards.size : cards.size,
        processed: append ? (job.progress.processed ?? 0) : 0,
        hits: append ? (job.progress.hits ?? 0) : 0,
        misses: append ? (job.progress.misses ?? 0) : 0,
    });
    if (!cards.size) {
        finishJob(job, 'done', '没有可抽帧的目标');
        return;
    }

    const dir = frameDirOf(dataDir, serial);
    await fsasync.mkdir(dir, { recursive: true }).catch(() => { });

    /**
     * 帧目录里已有什么，**整个任务只 readdir 一次**。
     * 原先是每张卡都 readdir 一遍再全表正则扫 —— N 张卡就是 N 次目录读 + N×M 次解析，
     * 而目录在循环里还在增长，纯属自己给自己加活。
     */
    const existing = new Map<string, { file: string; attempt: number; pct: number; skipped: number }>();
    for (const f of await fsasync.readdir(dir).catch(() => [] as string[])) {
        const p = parseFrameName(f);
        if (p && (!existing.has(p.k16) || p.attempt >= existing.get(p.k16)!.attempt)) {
            existing.set(p.k16, { file: f, attempt: p.attempt, pct: p.pct, skipped: p.skipped });
        }
    }

    let hits = append ? (job.progress.hits ?? 0) : 0;
    let misses = append ? (job.progress.misses ?? 0) : 0;

    /** 一条失败/成功的记账口：一张卡的所有 writeRel 都要各推一行，否则写盘只知道一个分卷 */
    const pushFor = (list: ScanTarget[], row: Omit<FrameRow, 'writeRel' | 'kind' | 'name' | 'query' | 'srcRel'>) => {
        for (const t of list) {
            pushRow(job, {
                ...row,
                writeRel: t.writeRel,
                kind: t.kind,
                name: t.name,
                query: t.query ?? t.name,
                srcRel: t.srcRel,
                // 字节来源与站点行同形（apply 只认这一个字段，不再看"封面 URL 空不空"）
                source: row.frameFile ? { kind: 'frame', frameFile: row.frameFile } : undefined,
            } as FrameRow);
        }
    };

    try {
        /**
         * 待抽队列（**不是**索引游标）：暂停会中断在飞的 ffprobe/ffmpeg ⇒ 被打断的那张
         * 要放回队首（2026-11-23 暂停语义反转，见 `jobs.pauseJob`）。
         */
        const queued = [...cards.entries()];
        while (queued.length) {
            if (job.cancelled) break;
            await job.gate.wait();
            if (job.cancelled) break;
            const [key, list] = queued.shift()!;

            /**
             * 本张卡用的信号。⚠️ 必须**现在取一份存着**：暂停会给 `job.controller` 换新，
             * 事后再读 `job.controller.signal` 拿到的是没被 abort 的新 signal，
             * "这张是不是被打断的"就永远判不出来（会把中断记成抽帧失败）。
             */
            const signal = job.controller.signal;

            bumpProgress(job, { current: list[0].name });
            /**
             * 在飞登记。抽帧是**串行**的 ⇒ 这里恒为"当前这一卡"。
             * 整体赋值（而不是 push/splice）就够了：同一时刻只有一张。
             * 界面只给这一张转圈 —— 把整批几十张一起点亮既是假象，又要几十个 Canvas 同时跑。
             */
            job.inflight = list.map(t => t.writeRel);
            const k16 = key16Of(key);
            const video = await pickVideo(root, absOf, list[0]);

            if (!video) {
                misses += 1;
                pushFor(list, {
                    frameFile: '', pct: 0, attempt: 0, skipped: 0,
                    status: 'error', why: 'no-video', coverUrl: null, hitSite: null,
                    title: null, message: '这个目录里没有能抽帧的视频',
                });
            } else {
                // 上一次抽到第几档，由**已存在的帧文件名**告知（无需前端传状态）：
                // 换一帧 = 往后一档；上次抽失败（没有帧文件）= 从 0 重来。
                const prevHit = existing.get(k16);
                const start = Math.min(prevHit ? prevHit.attempt + 1 : 0, PCT_LADDER.length - 1);

                const got = await extractCard(video.abs, start, () => job.cancelled, signal);
                /**
                 * ⚠️ **抽不到 ≠ 被打断**。暂停时 probe/抽帧都返回 null，若照常记 `no-frame`，
                 * 用户点一下暂停就会看到一半的卡变成"抽帧失败"—— 而它们其实一张都还没抽。
                 * 归还队首，等「继续」按原档位重来（`existing` 因此不能被更新）。
                 */
                if (!got && signal.aborted) {
                    if (job.cancelled) break;
                    queued.unshift([key, list]);
                    job.inflight = [];
                    continue;
                }
                // 重抽失败但**上一帧还在** ⇒ 继续用上一帧，别把已经拿到的好封面弄丢了
                if (!got && prevHit) {
                    misses += 1;
                    pushFor(list, {
                        frameFile: prevHit.file, pct: prevHit.pct,
                        attempt: prevHit.attempt, skipped: prevHit.skipped,
                        status: 'ok', coverUrl: null, hitSite: null, title: null,
                        message: '重抽失败，仍用上一帧',
                    });
                } else if (!got) {
                    misses += 1;
                    pushFor(list, {
                        frameFile: '', pct: 0, attempt: 0, skipped: 0,
                        status: 'error', why: 'no-frame', coverUrl: null, hitSite: null,
                        title: null, message: '抽帧失败（视频读不出时长或取不到画面）',
                    });
                } else {
                    const nonce = Date.now().toString(36);
                    const file = frameFileName(k16, got.attempt, got.pct, got.skipped, nonce);
                    await atomicWrite(path.join(dir, file), got.jpg); // 原子落位：读不到写一半的图
                    // 同一条逻辑对象的替换：同卡旧帧删掉，只留最新这一张
                    if (prevHit && prevHit.file !== file) {
                        await fsasync.unlink(path.join(dir, prevHit.file)).catch(() => { });
                    }
                    existing.set(k16, { file, attempt: got.attempt, pct: got.pct, skipped: got.skipped });
                    hits += 1;
                    pushFor(list, {
                        frameFile: file, pct: got.pct, attempt: got.attempt, skipped: got.skipped,
                        status: 'ok', coverUrl: null, hitSite: null, title: null, message: '',
                    });
                }
            }

            bumpProgress(job, { processed: (job.progress.processed ?? 0) + 1, hits, misses });
            job.inflight = [];
        }
    } catch (e) {
        job.inflight = [];
        finishJob(job, 'error', e instanceof Error ? e.message : String(e));
        return;
    }

    job.inflight = [];
    if (job.cancelled) {
        finishJob(job, 'cancelled', `已终止，抽到 ${hits} 部`);
        return;
    }
    finishJob(job, 'done', `抽帧结束：${hits} 部有封面，${misses} 部抽不出`);
}

/**
 * 回填：这块盘上**已经抽过的**帧，按 writeRel 列出来（打开/重扫面板后接着用）。
 *
 * 只 readdir + 算卡键，**零读盘**（移动盘一个字节都不碰）。卡键可复算 ⇒ 不需要 sidecar。
 *
 * 返回里带 `kind/query/srcRel/name`：写盘时这些帧可能**不在任何 job 里**
 * （关面板重开后 job 已经回收），`/assistant/apply` 要能把它们补成完整的行喂给 `buildGroups`。
 */
export interface FrameIndexEntry extends GrabRow {
    frameFile: string;
    pct: number;
    attempt: number;
    skipped: number;
}

export async function readFrameIndex(
    dataDir: string,
    serial: string,
    targets: ScanTarget[],
): Promise<FrameIndexEntry[]> {
    const files = await fsasync.readdir(frameDirOf(dataDir, serial)).catch(() => [] as string[]);
    if (!files.length) return [];

    // 卡键 → 该卡最新的帧文件（同卡理论上只有一个，多出来的是上次没删干净的）
    const latest = new Map<string, { file: string; pct: number; attempt: number; skipped: number }>();
    for (const f of files) {
        const p = parseFrameName(f);
        if (!p) continue;
        const cur = latest.get(p.k16);
        if (!cur || p.attempt >= cur.attempt) {
            latest.set(p.k16, { file: f, pct: p.pct, attempt: p.attempt, skipped: p.skipped });
        }
    }
    if (!latest.size) return [];

    const out: FrameIndexEntry[] = [];
    for (const [key, list] of groupByCard(targets)) {
        const hit = latest.get(key16Of(key));
        if (!hit) continue;
        for (const t of list) {
            out.push({
                writeRel: t.writeRel, query: t.query ?? t.name, hitSite: null, coverUrl: null,
                title: null, status: 'ok', message: '',
                kind: t.kind, name: t.name, srcRel: t.srcRel,
                source: { kind: 'frame', frameFile: hit.file },
                frameFile: hit.file, pct: hit.pct, attempt: hit.attempt, skipped: hit.skipped,
            });
        }
    }
    return out;
}

/**
 * 无引用的帧至少要多"老"才列出来。
 *
 * 为什么需要这个门槛（2026-11-10 复核发现）：引用判据只有一条 —— "这张卡还缺不缺封面"。
 * 而「换封面」的卡**本来就有封面**（用户是要换掉），它永远不会出现在"仍缺封面"集合里，
 * 于是刚抽出来的那张帧会被当场判成垃圾。24 小时是给它留的工作窗口：
 * 换封面是当场就写完的动作，超过一天还没写的基本就是忘了。
 */
const ORPHAN_MIN_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * 帧缓存盘点用的辅助：把这块盘"仍缺封面"的卡键集合算出来（纯缓存，零读盘）。
 * 集合外的帧 = 没人引用了（作品已删/改名/换盘/后来补上了正式封面）。
 *
 * ⚠️ `maxDocs: Infinity` 不是可选项 —— 默认 3000 截断会让超出上限的卡"消失"，
 *    它们的帧被判成孤儿，用户点清理就真删了还能用的东西。
 */
export async function liveKeysOf(serial: string): Promise<Map<string, ScanTarget[]>> {
    const res = await scanMissingCovers(serial, '', { maxDocs: Infinity });
    return groupByCard(res.targets);
}

/** 帧缓存里的一项（设置页列表用） */
export interface FrameCacheItem {
    file: string;
    serial: string;
    bytes: number;
    mtime: number;
    pct: number;
    attempt: number;
    /** `true` = 系统判定为"没有引用"，可以清 */
    orphan: boolean;
}

export interface FrameInventory {
    /** 全部帧（张数 / 字节），用来显示区块头 */
    total: number;
    bytes: number;
    /** 其中被判为无引用的（只列这些给用户看） */
    orphans: FrameCacheItem[];
    /** 仍被引用的张数（不列，只用于"共 N 张 / M 张在用"这种说明） */
    live: number;
    /** 因为盘不在线而没核实到的张数（级二跳过的那批） */
    offlineSkipped: number;
    /** 级二**实际 stat 了几项**。用户点了"核实"必须知道它真的做了事、做了多少 */
    checked: number;
}

/** 帧目录下的盘序列号（一个子目录一块盘）。没有帧就返回空数组 */
async function serialsWithFrames(dataDir: string): Promise<string[]> {
    const entries = await fsasync.readdir(path.join(dataDir, 'frames'), { withFileTypes: true }).catch(() => []);
    return entries.filter(e => e.isDirectory()).map(e => e.name);
}

/**
 * 盘点（级一，**零读盘**）：只读系统盘 + 缓存记录，移动硬盘一个字节都不碰。
 *
 * 判据只有一条：帧的卡键还在不在"仍缺封面"的集合里。已经补上正式封面的卡不在集合里，
 * 它的抽帧帧自然判废 —— 这就是主人说的"有封面且有抽帧封面，指定是要废弃的"。
 *
 * @param verify 级二：对仍判"在用"的项，按盘上真实路径 stat 一次。**只 stat 有帧的那几项**，
 *   不是扫盘；盘离线就整批跳过并计入 `offlineSkipped`。
 */
export async function inventoryFrames(
    dataDir: string,
    opts: { verify?: boolean; serial?: string } = {},
): Promise<FrameInventory> {
    const verify = opts.verify === true;
    // 只看某一块盘（补封面面板要的是"当前这块盘有没有垃圾"，不是全机器的账）
    const all = await serialsWithFrames(dataDir);
    const serials = opts.serial ? all.filter(x => x === opts.serial) : all;

    /**
     * 只有**有缓存记录**的盘才敢判"没人要了"：缓存库被清空/重建时，所有盘都会"没有任何卡"，
     * 那种情况下把帧全判成孤儿就是一场灾难。
     *
     * ⚠️ 惰性求值：没有帧的时候连 `loadMeta` 都不做。这一个函数被**补封面面板每次扫描**
     * 调一次（`checkOrphans`），而"一张帧都没有"是最常见的状态 —— 为它把整库缓存文档
     * 读进内存纯属白烧 CPU。`loadMeta` 本身不碰盘，但它会把全量文档搬进内存。
     */
    let known: Set<string> | null = null;
    const knownSerials = async () => (known ??= new Set((await loadMeta()).map(m => m.serial)));

    const out: FrameInventory = { total: 0, bytes: 0, orphans: [], live: 0, offlineSkipped: 0, checked: 0 };
    let drives = verify ? await getDrives() : [];
    let refreshedOnce = false;

    for (const serial of serials) {
        const dir = frameDirOf(dataDir, serial);
        const files = await fsasync.readdir(dir, { withFileTypes: true }).catch(() => []);
        const jpgs = files.filter(e => e.isFile() && FRAME_NAME_RE.test(e.name)).map(e => e.name);
        if (!jpgs.length) continue;

        const sizes = new Map<string, { bytes: number; mtime: number }>();
        for (const f of jpgs) {
            const st = await fsasync.stat(path.join(dir, f)).catch(() => null);
            if (st) sizes.set(f, { bytes: st.size, mtime: st.mtimeMs });
        }

        const canJudge = (await knownSerials()).has(serial);
        const liveByKey16 = new Map<string, ScanTarget[]>();
        if (canJudge) {
            for (const [k, v] of await liveKeysOf(serial)) liveByKey16.set(key16Of(k), v);
        }
        let drive = drives.find(d => d.serial === serial);
        if (verify && !drive && !refreshedOnce) {
            refreshedOnce = true;
            drives = await getDrives(true);
            drive = drives.find(d => d.serial === serial);
        }
        const root = drive ? (drive.root.endsWith('/') || drive.root.endsWith('\\') ? drive.root : `${drive.root}/`) : '';

        for (const file of jpgs) {
            const meta = parseFrameName(file)!;
            const size = sizes.get(file);
            out.total += 1;
            out.bytes += size?.bytes ?? 0;

            const targets = liveByKey16.get(meta.k16);
            // 判不了的盘（没有缓存记录）一律算"在用"：宁可不列，也不能让用户误删
            if (!canJudge || targets?.length) {
                // 级二：盘在线才核实"缓存说的还在"是不是真的还在
                if (verify && targets?.length && drive && root) {
                    const t = targets[0];
                    const rel = t.kind === 'file' ? t.srcRel : t.writeRel.slice(0, t.writeRel.lastIndexOf('/'));
                    if (rel) {
                        out.checked += 1;
                        const alive = await fsasync.stat(path.join(root, rel.replace(/\//g, path.sep)))
                            .then(() => true, () => false);
                        if (!alive) {
                            out.orphans.push({ file, serial, bytes: size?.bytes ?? 0, mtime: size?.mtime ?? 0, pct: meta.pct, attempt: meta.attempt, orphan: true });
                            continue;
                        }
                    }
                } else if (verify && targets?.length && !drive) {
                    out.offlineSkipped += 1;
                }
                out.live += 1;
                continue;
            }

            // 卡已经不需要这张帧了 —— 但刚抽出来的那张先留着（见 ORPHAN_MIN_AGE_MS）
            if ((size?.mtime ?? 0) > Date.now() - ORPHAN_MIN_AGE_MS) {
                out.live += 1;
                continue;
            }
            out.orphans.push({
                file, serial, bytes: size?.bytes ?? 0, mtime: size?.mtime ?? 0,
                pct: meta.pct, attempt: meta.attempt, orphan: true,
            });
        }
    }

    return out;
}

/**
 * 清掉无引用的帧。**不信任前端传的文件名**：重算一遍盘点，只删确实落在孤儿集合里的。
 * 重算是零读盘的一遍扫描，不引入"清理列表过期"的窗口。
 */
export async function purgeFrames(
    dataDir: string,
    files: string[],
    /** 与上一次「核实」同口径重算：级二发现的孤儿，只有带 verify 的盘点才认得出来 */
    verify = false,
): Promise<{ removed: number; freed: number; skipped: number }> {
    const want = new Set(files.filter(f => FRAME_NAME_RE.test(f)));
    if (!want.size) return { removed: 0, freed: 0, skipped: 0 };

    const inv = await inventoryFrames(dataDir, { verify });
    let removed = 0;
    let freed = 0;
    for (const item of inv.orphans) {
        if (!want.has(item.file)) continue;
        try {
            await fsasync.unlink(framePath(dataDir, item.serial, item.file));
            removed += 1;
            freed += item.bytes;
        } catch {
            // 删不掉（被占用 / 已不在）—— 最后按 want.size - removed 统计算作 skipped，不打断整批
        }
    }
    // 想删但已经不在孤儿集合里的（期间被重抽了 / 盘插回来了）一个都不动
    return { removed, freed, skipped: want.size - removed };
}
