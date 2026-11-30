/**
 * 管理助手 · 抓取编排
 * ===========================================================================
 * 把「待补目标 + 启用站点」跑成一张结果表，整个过程活在一个 job 里
 * （进度/结果/取消都从 job 读，见 jobs.ts）。
 *
 * 三条设计约束（都是被前面的坑逼出来的）：
 *
 *  1. **同一番号只抓一次**。大片切 3 份时会有 3 个待补目标（PRD §9），
 *     但它们查的是同一个番号、拿的是同一张封面。所以按解析出的番号做 memo：
 *     第一次真抓，后面直接复用结果 —— 既省请求（降封禁），也满足 AC-2。
 *
 *  2. **失败是结果不是异常**。`runExtract` 用 `{ok:false, err}` 表达失败，
 *     所以"重试"要看**返回值**（见 `enqueueWithRetry` 的 isRetryable）。
 *     唯一会抛的是取消（`CancelledError`）—— 那是控制流，不能被记成"这条抓失败了"。
 *
 *  3. **多站点顺序 fallback 到第一个命中为止**。规则里 `enabled:false` 的站直接跳过。
 *
 *  4. **⚠️「命中」= 拿到了一张能解码成 JPEG 的图，不是抽到一个字符串**（2026-11-10）。
 *     原来 `if (f && f.cover)` 就记 `status:'ok'`，空链接 / 404 / HTML 错误页 / 0 字节
 *     一路绿灯 ⇒ 界面碎图却报"已抓到"，点了写入还把视频搬进没封面的新文件夹。
 *     现在所有来源（真抓 + 落盘命中缓存）都过 `getVerifiedCover()` 这一个判据；
 *     验不过就继续走下一个站点，绝不记命中、也绝不写进命中缓存。
 *
 *  5. **⚠️「命中」按任务能力判，不再一刀切要封面**（2026-11-27 Stage 3）：
 *     `mode: 'cover'` 要真封面；`mode: 'metadata'` 要 `title` + 至少一项详情字段，
 *     这样素人片 / FC2 页面（天然没有演员或系列）不会把备用站点一轮轮耗尽。
 *     判据本体在 `rules.ts` 的 `isExtractReady()`，这里只按模式选它。
 *
 *  6. **只有 `cover` / `metadata` 两种模式写 `library.sqlite`**，`face-replace`（换封面）
 *     一个字都不碰资料 —— 用户换一张图不该顺手改掉他的演员表（设计 §5.2 L4）。
 */
import { CancelledError, combineSignals, enqueueWithRetry, hostOf, runPaced, sleep } from './queue';
import { runExtract, SITE_BUDGET_MS, TARGET_BUDGET_MS } from './siteFetch';
import type { FetchResult } from './siteFetch';
import { getVerifiedCover, isUsableCoverUrl } from './coverImage';
import { runFlows } from './siteActions';
import { prepareRun } from './gateScan';
import type { StepsResult } from './siteActions';
import {
    hasCapability, isExtractReady, metadataReady, normalizeReleaseDate,
} from './rules';
import type { ExtractedActor, ExtractedFields, ExtractMode, SiteRule } from './rules';
import { expandUrl } from './urlTemplate';
import { JAVDB_SITE_ID, javdbRule, resolveJavdbDetailUrl } from './sources/javdb';
import { parseTitle } from './match';
import { getScrapeHit, markScrapeTombstone, saveScrapeHit, upsertWorkAndActors } from '../libraryRepo';
import type { ScrapeFieldKind } from '../libraryRepo';
import type { ScanTarget, TargetKind } from './scan';
import type { Job } from './jobs';
import { bumpProgress, finishJob, pushRow } from './jobs';

import { cardKeyOf } from './cardKey';

/**
 * 单个站点的抓取预算。
 *
 * javdb 给**三份**：它要两步导航（搜索页 → 详情页），每次都可能冷启动 7~15s，
 * 两份预算会被后半步吃光。
 *
 * ⚠️ 这个数必须由 `cardBudgetMs` 用**同一个函数**算出来，不能两处分头写 ——
 *    2026-11-29 就把 javdb 提到 48s 却忘了 cardBudget 仍按 1 份（45s）算，
 *    外层 `Math.min(deadline, ...)` 当场把多给的预算截回去，改等于没改。
 */
const siteBudgetOf = (rule: SiteRule): number =>
    rule.id === JAVDB_SITE_ID ? SITE_BUDGET_MS * 3 : SITE_BUDGET_MS;

export type GrabStatus = 'ok' | 'no-id' | 'no-match' | 'blocked' | 'bad-cover' | 'error';

/**
 * 封面的**字节来源**。封面与抽帧共用同一套写盘/备份/搬迁逻辑，
 * 差别只在"字节从哪来" —— 所以把差别收成一个联合类型，而不是在行上挂布尔补丁。
 */
export type CoverSource =
    | { kind: 'remote'; url: string }
    | { kind: 'frame'; frameFile: string };

/**
 * 三种任务形态（**互不重叠**，各有各的完成判据与写库权限）：
 *   - `cover`       补封面：要真封面；命中顺带把本次页内抓到的 10 字段与演员关系入库
 *   - `metadata`    补全影片资料：不要求封面，要 `title` + 至少一项详情；只写库、不动盘
 *   - `face-replace` 换封面：绕开命中缓存重抓，**绝不**写库（用户只是要换一张图）
 */
export type GrabMode = 'cover' | 'metadata' | 'face-replace';

/**
 * 这张卡超出了 45 秒预算。**不是**用户取消 —— 它是"这一条判超时、继续下一条"的结果。
 *
 * 为什么单独一个类型：`CancelledError` 是控制流（worker 要把它归还队列重跑），
 * 两者混用会让"暂停"和"超时"互相伪装 —— 暂停被记成超时、超时被当成暂停重跑，
 * 都是主人真机上看得到的错。
 */
class BudgetExceeded extends Error {
    constructor() {
        super('budget exceeded');
        this.name = 'BudgetExceeded';
    }
}

/** 兼容旧导出名（`GrabActor` 在 avatar/apply 侧还引用着） */
export type GrabActor = ExtractedActor;

/** 一行结果 = 一个"将要写入的封面"。界面预览表直接渲染它 */
export interface GrabRow {
    /** 将写入的文件（盘内相对路径） */
    writeRel: string;
    /** 实际发出去的查询词（番号） */
    query: string;
    hitSite: string | null;
    /** 站点封面地址。抽帧行为 null ⇒ 取字节看 `source` */
    coverUrl: string | null;
    title: string | null;
    /** 本次抓到的 10 字段快照（`face-replace` 也有，只是不写库） */
    metadata?: ExtractedFields;
    /** 这部片的规范标识（library.sqlite 的 works.work_key） */
    workKey?: string;
    status: GrabStatus;
    /** 人类可读的原因（失败时必填） */
    message: string;
    /**
     * 只对 `status:'blocked'` 有意义：是**哪个站点**把人拦下的（以及实际被拦的页面 URL）。
     * 人工过验证（`kind:'challenge'`）优先打开实际被拦的 URL —— 解决“首页无盾、详情页有盾”导致验证弹窗秒退的问题。
     */
    blockedSite?: string;
    blockedUrl?: string;
    /**
     * 源视频完整相对路径（透传自 ScanTarget.srcRel，只有 `kind:'file'` 目标有）。
     * apply 的「文件夹化搬迁」按它把视频 rename 进番号文件夹。
     */
    srcRel?: string;
    /**
     * 目标形态（透传自 ScanTarget.kind）。apply 的分组靠它，**不靠文件名猜** ——
     * 封面改成与文件夹同名后，writeRel 的 basename 不再能区分两种形态。
     */
    kind?: TargetKind;
    /**
     * 目标的显示名（透传自 ScanTarget.name）。确认弹窗要拿它当卡片标题 ——
     * `writeRel` 的最后一段对 `kind:'cover'` 是**文件名**（如 `TST-xxx.jpg`），
     * 而这里是**去扩展名的显示名**，正是界面该显示的东西。
     */
    name?: string;
    /**
     * 封面字节从哪来。`status:'ok'` 时必填（站点行 → remote，抽帧行 → frame）。
     * ⚠️ 取字节只有这一处判据（`apply.ts` 的 `coverBytesOf`），不再看 `coverUrl` 是否为空。
     */
    source?: CoverSource;
}

/** 命中结果（与具体写入位置无关，因此可以在同名影片间复用） */
interface GrabMatch {
    hitSite: string;
    coverUrl: string | null;
    metadata: ExtractedFields;
}

/**
 * 同时在飞的抓取数 = 5（2026-11-14 主人裁决：「并发不能开到 5 吗」）。
 *
 * ⚠️ 这个数**不是**"越大越快"的旋钮。昨天 5 个并发会卡，根因不是 5，而是当时每条都要
 * 「新建窗口 → 等整个页面 load 完（含全站图片/广告）→ 销毁窗口」⇒ 5 个渲染进程同时
 * 解码图片、跑广告脚本。11-13 把它降到 2，只是把症状盖住了。
 *
 * 11-14 改的是**单窗成本**（见 `siteFetch.ts` 的 `SKIP_RESOURCE_TYPES` 与 `loadURL` 那段）：
 * 拦掉字体/媒体/beacon（**不含 image**，理由见那里的回退记录），配合 `HOST_GAP_MS` 1200
 * ⇒ 现在 5 个窗口的总开销低于当年轻飘飘的 2 个。
 * ⚠️ 试过"只等 dom-ready"与"连 image 一起拦"，两者都会让懒加载站的封面抽成占位图，已回滚。
 *
 * ⚠️ **提速到什么程度由 `HOST_GAP_MS` 封顶，不由这个数决定**：
 *     稳态吞吐 = min(N / T单条, 1 / HOST_GAP_MS)
 *   N=5、间隔 1.2s ⇒ 上限 0.83 条/秒。也就是说 **单条耗时 T > 6 秒** 时，加这个数才看得见；
 *   T ≤ 6 秒时早就被间隔封顶了，再往上加就是空转（只多占内存和渲染进程）。
 *
 * ⚠️ 改这个数**必须**同步 `queue.ts` 的 `MAX_ACTIVE_PER_HOST`（它必须 ≥ 这里）。
 */
const GRAB_PARALLEL = 5;

/** 一次站点尝试的完整结果（match 为 null 时 blocked/why 说明原因） */
interface MatchOutcome {
    match: GrabMatch | null;
    blocked: boolean;
    blockedSite?: string;
    blockedUrl?: string;
    why: string;
    /** 站点给了链接、但链接取不到真图 —— 与"站点没有这部片"是两件事 */
    badCover?: boolean;
}

/**
 * 测试注入点（**生产路径永远不传**）。
 *
 * 只替换两条边：站内抽取 与 封面字节判据 —— 模式分流、写库、命中缓存、
 * 取消/预算控制全部跑真实实现，测试才测得到真东西（不是把被测逻辑也换成假的）。
 */
export interface GrabDeps {
    extract?: (
        rule: SiteRule,
        url: string,
        id: string,
        signal: AbortSignal,
        isReady: (f: unknown) => boolean,
        deadline: number,
    ) => Promise<FetchResult<ExtractedFields>>;
    verify?: (url: string, signal: AbortSignal) => Promise<{ ok: boolean; urlBad: boolean; why: string }>;
}

export interface GrabOptions {
    mode: GrabMode;
    /**
     * `true` = **绕开落盘命中缓存，真打站点**。
     * 「换封面」恒为 true（用户已经表示"这张不好"），补封面/补资料默认 false。
     */
    force?: boolean;
    /** `true` = 追加一批目标到**已有的** job（重抓失败项 / 过验证后重抓）。 */
    append?: boolean;
    /**
     * 盘序列号。只有它能让 `library.sqlite` 记下 `work_locations` ——
     * 而 `ScanTarget` 里全是盘内相对路径，反推不出是哪块盘。
     */
    serial?: string;
    /** 见 `GrabDeps`：只有单测会传 */
    deps?: GrabDeps;
}

/** 老数据里 target 没带 workRel 时，按形态反推"作品在盘上的位置" */
function workRelOf(t: ScanTarget): string {
    if (t.workRel) return t.workRel;
    if (t.kind === 'dir') {
        const i = t.writeRel.lastIndexOf('/');
        return i === -1 ? t.writeRel : t.writeRel.slice(0, i);
    }
    const q = t.query || t.name;
    return t.dir ? `${t.dir}/${q}` : q;
}

/** 抓取模式 → 抽取完成判据（换封面只要真封面，与补封面同判） */
function readyModeOf(mode: GrabMode): ExtractMode {
    return mode === 'metadata' ? 'metadata' : 'cover';
}

export async function runGrab(
    targets: ScanTarget[],
    rules: SiteRule[],
    job: Job<GrabRow>,
    dataDir: string,
    opts: GrabOptions,
): Promise<void> {
    const { mode } = opts;
    const force = opts.force === true;
    const append = opts.append === true;
    const needed = mode === 'metadata' ? 'metadata' : 'cover';
    const active = rules.filter(r => r.enabled && hasCapability(r, needed));
    /** 预解析结果（番号 → 详情页地址）。一次任务一份，同一部片只搜一次。 */
    const resolved = new Map<string, string>();
    const deps = opts.deps;
    const verifyCover = deps?.verify ?? ((url: string, signal: AbortSignal) => getVerifiedCover(url, signal));

    // 按卡键收拢：多卷（8 个分卷）同一部片只作为 1 个抓取任务，彻底杜绝重复抓取
    const cardGroups = new Map<string, ScanTarget[]>();
    for (const t of targets) {
        const key = cardKeyOf({ kind: t.kind, writeRel: t.writeRel, query: t.query });
        const list = cardGroups.get(key);
        if (list) list.push(t);
        else cardGroups.set(key, [t]);
    }
    const cardList = [...cardGroups.values()];

    if (append) {
        // 追加重抓（单卡重抓 / 补抓失败项 / 过验证重抓）：先撤掉这些卡的旧结果并扣回旧计数，
        // 避免 total 无限膨胀、hits/total 对不上
        const retryRels = new Set(targets.map(t => t.writeRel));
        const prevRows = job.rows.filter(r => retryRels.has(r.writeRel));
        job.rows = job.rows.filter(r => !retryRels.has(r.writeRel));

        const prevCards = new Map<string, GrabRow[]>();
        for (const r of prevRows) {
            const k = cardKeyOf({ kind: r.kind ?? 'file', writeRel: r.writeRel, query: r.query });
            const arr = prevCards.get(k);
            if (arr) arr.push(r);
            else prevCards.set(k, [r]);
        }
        let dProc = 0, dHits = 0, dMiss = 0, dBlk = 0;
        for (const grp of prevCards.values()) {
            dProc += 1;
            if (grp.some(r => r.status === 'ok')) dHits += 1;
            else if (grp.some(r => r.status === 'blocked')) dBlk += 1;
            else dMiss += 1;
        }
        const netNew = Math.max(0, cardList.length - prevCards.size);
        bumpProgress(job, {
            total: job.progress.total + netNew,
            processed: Math.max(0, job.progress.processed - dProc),
            hits: Math.max(0, job.progress.hits - dHits),
            misses: Math.max(0, job.progress.misses - dMiss),
            blocked: Math.max(0, job.progress.blocked - dBlk),
        });
    } else {
        bumpProgress(job, { total: cardList.length });
    }

    if (!active.length) {
        finishJob(job, 'error', mode === 'metadata'
            ? '没有启用任何「资料」站点：去「站点规则」里给某个站勾上 metadata 能力并启用'
            : '没有启用任何站点规则：先去「站点规则」里启用一个');
        return;
    }

    /**
     * 跨任务/跨重启的命中缓存（`library.sqlite` 的 `scrape_hits`）。
     * `cover` 与 `metadata` 是**两种资源**，各存一行（设计 §5.3），所以补封面不会
     * 把补资料的缓存顶掉，反之亦然。
     */
    const hitKind: ScrapeFieldKind = mode === 'metadata' ? 'metadata' : 'cover';

    const readHit = (id: string) => {
        try {
            return getScrapeHit(id, hitKind);
        } catch {
            // 领域库没就绪（首次启动 / 迁移中）⇒ 当作没有缓存，照样真抓
            return null;
        }
    };

    /**
     * 把这次命中的 10 字段与演员关系写进领域库。
     * `markMetaComplete` 只认"title + 至少一项详情" —— 只抓到封面的老片仍然留空，
     * 后续「补全影片资料」按 `meta_updated_at IS NULL` 把它们捞回来（设计 §5.2 L4）。
     */
    async function persistMetadata(
        workKey: string,
        siteId: string,
        meta: ExtractedFields,
        workRel?: string,
    ): Promise<void> {
        await upsertWorkAndActors(
            {
                workKey,
                title: meta.title ?? null,
                releaseDate: normalizeReleaseDate(meta.releaseDate) ?? null,
                duration: meta.duration ?? null,
                director: meta.director ?? null,
                studio: meta.studio ?? null,
                series: meta.series ?? null,
                tags: meta.tags?.length ? meta.tags : null,
                summary: meta.summary ?? null,
                actors: meta.actors ?? [],
                metaSource: siteId,
                markMetaComplete: metadataReady(meta),
            },
            workRel && opts.serial ? { serial: opts.serial, relPath: workRel, kind: 'work' } : undefined,
        );
    }

    /**
     * 番号 → 尝试结果（Promise 形态）。
     * 全链路 memoize，不管是命中缓存验证还是打站点，同一番号天然只发一次！
     */
    const outcomeMemo = new Map<string, Promise<MatchOutcome>>();

    /**
     * ⚠️ 这里**刻意没有**「某站被拦几次就整批跳过」的熔断（2026-11-23 自检后撤掉）：
     * 抓取是 5 并发，同一瞬间会有 5 张卡一起撞同一个站的墙 —— "连续两次拦截"在并发下
     * 根本不含"试过多次"的语义，而是**一眨眼就被判定成整站报废**，后面所有卡连试都不试。
     * 而 CF 经常只拦某些详情页（页级拦截），这一刀会把本来能命中的卡一起砍掉。
     *
     * 省时间的正确手段只有两条，都已经有了：挑战页 **4 秒**放弃（`WAF_GIVE_UP_MS`）
     * 和每张卡 **45 秒**总预算（`TARGET_BUDGET_MS`）。整站被拦的代价 = 4 秒/卡 ÷ 并发，
     * 这个代价换命中率是划算的。
     */

    /**
     * 真打站点：按启用站点顺序 fallback 到第一个命中为止。
     * 每个站点受单站预算（`SITE_BUDGET_MS`）限制，防止第一个站卡死饿死所有备用站点。
     */
    async function fetchOnce(id: string, deadline: number, signal: AbortSignal, logs: string[]): Promise<MatchOutcome> {
        let blocked = false;
        let blockedSite: string | undefined;
        let blockedUrl: string | undefined;
        let badCover = false;
        let match: GrabMatch | null = null;

        for (const rule of active) {
            if (signal.aborted || job.cancelled) throw new CancelledError();

            badCover = false;
            const siteStart = Date.now();
            const remaining = deadline - Date.now();
            if (remaining <= 0) break;

            // 单站硬上限，避免第 1 站占满整张卡预算导致后续站点零机会。
            // ⚠️ javdb 是**两步站**（先搜索再进详情），且首次要过 Cloudflare 挑战
            //    （实测首访 11s、cookie 复用后 2~3s），按单步的 16s 算会把搜索就吃光、
            //    详情必然超时 —— 2026-11-28 第一张卡整卡失败就是这个。
            // ⚠️ javdb 给三份（见 `siteBudgetOf`）：两步导航、每次冷启动 7~15s。
            //    2026-11-29 实测单部搜索就 7.5s；并发压上来之后两次 15s 会撞满 32s 预算，
            //    表现成成片的 `javdb:error timeout`。
            const siteBudget = siteBudgetOf(rule);
            const siteDeadline = Math.min(deadline, Date.now() + siteBudget);
            const siteName = rule.name || rule.id;

            bumpProgress(job, { current: `${id} → ${rule.id}` });
            let url = expandUrl(rule.detailUrl, id, rule.queryTransform);
            if (rule.id === JAVDB_SITE_ID) {
                // 两步里的第一步：先搜到站内 id。同一部片只搜一次（`resolved` 缓存）
                const cached = resolved.get(id);
                if (cached) {
                    url = cached;
                } else {
                    const r = await resolveJavdbDetailUrl(id, (u, s) =>
                        runPaced(hostOf(u), () => runExtract<{ items?: unknown; rendered?: boolean }>(u, s, {
                            signal,
                            deadline: siteDeadline,
                            captureSnapshot: false,
                            // ⚠️ 必须是 `rendered`，不能靠默认的 `!!data`：
                            // 空结果的返回值也是对象，会在页面渲染前就被判成"抽完了"，
                            // 于是全部误报"查无"、整批退回 javbus（2026-11-28 实测 112/112）。
                            isReady: (d) => Boolean(d && d.rendered),
                        }), signal),
                    );
                    if (signal.aborted || r.reason === 'aborted') throw new CancelledError();
                    if (!r.url) {
                        if (r.reason === 'blocked' || r.reason === 'login') {
                            // 登录失效与被验证拦截都归 blocked：都要人工去站点处理，
                            // 记成普通 miss 会让界面只说"没抽到资料"，看不出该去登录。
                            blocked = true;
                            blockedSite = blockedSite || rule.id;
                            blockedUrl = blockedUrl || url;
                        }
                        // 查无/歧义/网络错都记进站点日志，交给上层决定"下一个站"。
                        // 同时打一行到主进程输出：这条日志是排查"为什么全走了备用站"的唯一线索
                        // （`logs` 只在任务结束时汇总，跑完就找不回来了）。
                        logs.push(`javdb:${r.reason} ${r.detail}`);
                        console.warn(`[javdb] ${id} ${r.reason} ${r.detail} 用时 ${Date.now() - siteStart}ms`);
                        continue;
                    }
                    resolved.set(id, r.url);
                    url = r.url;
                }
            }
            /**
             * 执行计划：拼法在 `gateScan.prepareRun` 里 —— 试跑与批量**共用同一份**，
             * 两处各拼一次，门槛/流程迟早漂移。
             * ⚠️ javdb 的两步解析会给出真正的详情页地址，必须覆盖计划里的起点；
             *    复制一份而不是改原对象：`plan` 还可能被别处按原起点用。
             */
            const plan = prepareRun(rule, id);
            const runPlan = url === plan.url ? plan : { ...plan, url };
            // 没有动作、也没有卡口 ⇒ 还是原来那条幂等抽取快路径（行为与 v1 完全一致）
            const useFlows = runPlan.gates.length > 0 || runPlan.flows.some(f => f.steps.length > 0);
            // 就绪判据按**任务**取（补封面要封面、补资料要字段齐），不是两种任务各写一份
            const readyMode = readyModeOf(mode);
            const isReady = (f: unknown) => isExtractReady(f as ExtractedFields | undefined, readyMode);

            let res: FetchResult<ExtractedFields> | StepsResult;
            try {
                // 测试注入点（生产路径永不传）：命中判据/顺序的真实性由它之外的代码保证
                res = deps?.extract
                    ? await deps.extract(rule, url, id, signal, isReady, siteDeadline)
                    : await enqueueWithRetry<FetchResult<ExtractedFields> | StepsResult>(
                        hostOf(url),
                        () => (useFlows
                            ? runFlows<ExtractedFields>(runPlan, {
                                signal, deadline: siteDeadline, captureSnapshot: false, isReady,
                            })
                            : runExtract<ExtractedFields>(url, runPlan.extractScript, {
                                signal, deadline: siteDeadline, captureSnapshot: false, isReady,
                            })),
                        // 仅在剩余预算充足时对纯粹超时做一次快速重试；404/网络错/被拦绝不重试
                        r => !useFlows && !r.ok && r.err === 'timeout' && siteDeadline - Date.now() > 3_500,
                        signal,
                        siteDeadline,
                    );
            } catch (e) {
                if (e instanceof CancelledError || signal.aborted) throw new CancelledError();
                logs.push(`${siteName}: ${e instanceof Error ? e.message : String(e)}`);
                continue;
            }

            // 中断信号优先判定（防止暂停/终止瞬间返回了 timeout 而被误记为失败）
            if (signal.aborted || res.err === 'aborted') throw new CancelledError();

            if (!res.ok) {
                const errKind = String(res.err || 'timeout');
                // ⚠️ 批量里遇到「人工」卡口**不弹窗等人**（无人值守，一个登录墙会拖死整批）：
                //    按条跳过、记一行，人下次在试跑面板处理一次，cookie 留在分区里就自动了。
                if (errKind === 'gate') {
                    const g = (res as StepsResult).gate;
                    const why = g?.reason === 'human' ? '需人工' : '卡口过不去';
                    // 按 blocked 记：这条卡在界面上就有"被拦"的入口（能跳到试跑去点一下）。
                    // ⚠️ 只影响**这一张卡**，批量继续跑下一条 —— 不弹窗、不整站熔断（11-23 的裁决）。
                    blocked = true;
                    blockedSite = blockedSite || rule.id;
                    blockedUrl = blockedUrl || res.finalUrl || url;
                    logs.push(`${siteName}: ${why}（${g?.name || g?.id || '特征'}）`);
                } else if (errKind === 'cloudflare') {
                    blocked = true;
                    blockedSite = blockedSite || rule.id;
                    blockedUrl = blockedUrl || res.finalUrl || url;
                    logs.push(`${siteName}: 被验证拦截`);
                } else if (res.err === 'login') {
                    /**
                     * 落到登录页：不是"没抓到"，是"这个站要登录才给搜"。
                     * 归到 blocked 让人工介入（去登录），而不是记成一条普通的 miss。
                     * 2026-11-30：javdb 未登录时就是这样，原来表现成每卡白等 48 秒的"超时"。
                     */
                    blocked = true;
                    blockedSite = blockedSite || rule.id;
                    blockedUrl = blockedUrl || res.finalUrl || url;
                    logs.push(`${siteName}: 需要登录（站点把请求导向登录页）`);
                } else if (res.err === 'http') {
                    logs.push(`${siteName}: HTTP ${res.httpStatus || 404}（无此作品）`);
                } else if (res.err === 'net') {
                    logs.push(`${siteName}: ${res.netErr || '连接失败'}`);
                } else {
                    logs.push(`${siteName}: 站点超时`);
                }
                continue;
            }

            const f = res.data as ExtractedFields | undefined;
            if (!f) {
                logs.push(`${siteName}: 没抽到任何字段（规则可能过期）`);
                continue;
            }

            // ── 判据分两种：要封面就得验字节；补资料只要字段齐 ────────────────
            if (mode === 'metadata') {
                if (!isExtractReady(f, 'metadata')) {
                    logs.push(`${siteName}: 资料不完整（只有标题或连标题都没有）`);
                    continue;
                }
                match = { hitSite: rule.id, coverUrl: f.cover ?? null, metadata: f };
                break;
            }

            if (!f.cover) {
                logs.push(`${siteName}: 未抽到封面（规则可能过期）`);
                continue;
            }
            const check = await verifyCover(f.cover, signal);
            if (signal.aborted) throw new CancelledError();
            if (!check.ok) {
                logs.push(`${siteName}: 封面不可用（${check.why}）`);
                badCover = true;
                continue;
            }
            match = { hitSite: rule.id, coverUrl: f.cover, metadata: f };
            break;
        }
        return {
            match,
            blocked,
            blockedSite,
            blockedUrl,
            why: logs.join('；') || (mode === 'metadata' ? '所有站点都没抽到完整资料' : '所有站点都没抽到封面'),
            badCover,
        };
    }

    /**
     * 取番号的尝试结果（全过程 Promise 级别 memo，防止重复请求）：
     *   ① 落盘命中缓存（以前抓到过）→ ② 真打站点。
     *
     * `deadline` / `signal` 都是**第一次**领取这张卡时的那一份（同一次领取内跨站点、
     * 跨重试共享）。暂停归还后重领会重算 —— 刻意的：用户手动暂停十分钟再继续，
     * 不该一放行就判超时。
     */
    function outcomeOf(id: string, deadline: number, signal: AbortSignal, logs: string[]): Promise<MatchOutcome> {
        let p = outcomeMemo.get(id);
        if (!p) {
            p = (async () => {
                const hit = force ? null : readHit(id);
                if (hit && !hit.tombstone) {
                    if (mode === 'metadata') {
                        // 补资料缓存不需要出网校验：字段都在 payload 里
                        const meta = hit.payload as ExtractedFields | null;
                        if (meta && metadataReady(meta)) {
                            return {
                                match: { hitSite: hit.hitSite, coverUrl: hit.coverUrl, metadata: meta },
                                blocked: false,
                                why: '',
                            };
                        }
                    } else if (isUsableCoverUrl(hit.coverUrl)) {
                        const check = await verifyCover(hit.coverUrl, signal);
                        if (check.ok) {
                            const meta = (hit.payload as ExtractedFields | null) ?? {
                                cover: hit.coverUrl, imgCount: 0, sampleSrcs: [],
                            };
                            return {
                                match: { hitSite: hit.hitSite, coverUrl: hit.coverUrl, metadata: meta },
                                blocked: false,
                                why: '',
                            };
                        }
                        if (check.urlBad) {
                            try { await markScrapeTombstone(id, hitKind); } catch { /* 库没就绪就算了 */ }
                        }
                    }
                }
                return fetchOnce(id, deadline, signal, logs);
            })();
            /**
             * ⚠️ 被打断（暂停 / 终止 / 预算到点）的 promise **不能留在 memo 里**。
             * 它是一条 rejected promise；下次重跑同一番号会原样再抛一次 ⇒ 那张卡永久失败。
             * 症状是"暂停再继续，一半的卡直接变红"（2026-11-23 顺手堵掉）。
             */
            p.catch(() => outcomeMemo.delete(id));
            outcomeMemo.set(id, p);
        }
        return p;
    }

    function recordFail(
        list: ScanTarget[],
        query: string,
        status: GrabStatus,
        message: string,
        extra?: { blockedSite?: string; blockedUrl?: string },
    ): void {
        for (const t of list) {
            pushRow(job, {
                writeRel: t.writeRel,
                query,
                hitSite: null,
                coverUrl: null,
                title: null,
                status,
                message,
                srcRel: t.srcRel,
                kind: t.kind,
                name: t.name,
                ...extra,
            });
        }
        step(job, status === 'blocked' ? 'blocked' : 'miss');
    }

    /** 处理一部片（含这一部的所有分卷，只抓一次）：解析番号 → 取结果 → 给各分卷各记一行 */
    async function grabCard(list: ScanTarget[]): Promise<void> {
        const t0 = list[0];
        const id = t0.query || parseTitle(t0.name).id;
        if (!id) {
            recordFail(list, '', 'no-id', '认不出番号，已跳过');
            return;
        }

        let outcome: MatchOutcome;
        /** 这张卡打过的站点与失败原因（预算耗尽时把最后两条带进提示 —— 否则界面只剩一句"超时"） */
        const cardLogs: string[] = [];
        const cardStart = Date.now();
        const cardBudgetMs = Math.min(
            90_000,
            Math.max(TARGET_BUDGET_MS, active.reduce((sum, r) => sum + siteBudgetOf(r), 0)),
        );
        const budget = new AbortController();
        const deadline = Date.now() + cardBudgetMs;
        const merged = combineSignals(job.controller.signal, budget.signal);
        let budgetTimer: ReturnType<typeof setTimeout> | undefined;
        const timeout = new Promise<never>((_, reject) => {
            budgetTimer = setTimeout(() => {
                budget.abort();
                reject(new BudgetExceeded());
            }, cardBudgetMs);
        });
        try {
            outcome = await Promise.race([outcomeOf(id, deadline, merged.signal, cardLogs), timeout]);
        } catch (e) {
            const overBudget =
                e instanceof BudgetExceeded ||
                (e instanceof CancelledError && !job.cancelled && budget.signal.aborted);
            if (overBudget) {
                const spent = Math.round((Date.now() - cardStart) / 1000);
                const tail = cardLogs.slice(-2).join('；') || '一个站点都还没开始（卡在预解析/排队）';
                recordFail(
                    list, id, 'no-match',
                    `超时：${Math.round(cardBudgetMs / 1000)} 秒内没拿到${mode === 'metadata' ? '资料' : '封面'}（实耗 ${spent}s｜${tail}）`,
                );
                return;
            }
            if (e instanceof CancelledError) throw e;
            recordFail(list, id, 'error', e instanceof Error ? e.message : String(e));
            return;
        } finally {
            if (budgetTimer) clearTimeout(budgetTimer);
            merged.dispose();
        }

        if (job.cancelled && !outcome.match) return;

        if (outcome.match) {
            const meta = outcome.match.metadata;

            /**
             * 落库 + 落命中缓存。**换封面不写库**（设计 §5.2 L4）。
             * ⚠️ 这两个动作失败不能连累"这一张抓到了"这个事实 —— 它们只是缓存/索引。
             */
            if (mode !== 'face-replace') {
                const workRel = mode === 'metadata' ? workRelOf(t0) : undefined;
                try {
                    await persistMetadata(id, outcome.match.hitSite, meta, workRel);
                } catch (e) {
                    console.error('[grab] 写领域库失败:', id, e);
                }
            }
            try {
                await saveScrapeHit({
                    workKey: id,
                    fieldKind: hitKind,
                    hitSite: outcome.match.hitSite,
                    coverUrl: outcome.match.coverUrl,
                    payload: {
                        ...meta,
                        cover: outcome.match.coverUrl ?? meta.cover ?? null,
                    },
                });
            } catch (e) {
                console.error('[grab] 写命中缓存失败:', id, e);
            }

            const source: CoverSource | undefined = outcome.match.coverUrl
                ? { kind: 'remote', url: outcome.match.coverUrl }
                : undefined;

            for (const t of list) {
                pushRow(job, {
                    writeRel: t.writeRel,
                    query: id,
                    hitSite: outcome.match.hitSite,
                    coverUrl: outcome.match.coverUrl,
                    title: meta.title ?? null,
                    metadata: meta,
                    // ⚠️ 换封面**不带 workKey**：`apply` 只有看到它才会写 `work_locations`，
                    //    而"换一张图"不该让一部没入库的片悄悄进库（设计 §5.2 L4）
                    workKey: mode === 'face-replace' ? undefined : id,
                    status: 'ok',
                    message: '',
                    srcRel: t.srcRel,
                    kind: t.kind,
                    name: t.name,
                    source,
                });
            }
            step(job, 'hit');
        } else {
            const status: GrabStatus = outcome.blocked ? 'blocked' : outcome.badCover ? 'bad-cover' : 'no-match';
            recordFail(list, id, status, outcome.why, {
                blockedSite: outcome.blockedSite,
                blockedUrl: outcome.blockedUrl,
            });
        }
    }

    /**
     * 待处理队列（**不是**索引游标）。2026-11-23 改：暂停现在会**中断在飞请求**，
     * 被打断的那张没出结果 ⇒ worker 必须能把它放回队首重跑。
     * 用 `next++` 做不到"归还"：并发下两个 worker 同时回退游标会互相踩，直接丢卡。
     */
    const queued = [...cardList];
    const worker = async () => {
        for (;;) {
            if (job.cancelled) return;
            await job.gate.wait();
            if (job.cancelled) return;
            const card = queued.shift();
            if (!card) return;
            /**
             * 在飞登记 —— 界面只给这几张卡转圈。
             * 放在 worker 里而不是 `grabCard` 里：`finally` 能兜住取消（CancelledError）、
             * 异常、以及未来的提前 return，三种出口都不会把卡永久留在 inflight 里。
             */
            const rels = card.map(t => t.writeRel);
            job.inflight.push(...rels);
            try {
                await grabCard(card);
                /**
                 * 补资料每部之间再停一下。站点把"浏览速度远高于真人"当成抓取特征
                 * （2026-11-30 账号因此被停 24 小时），光靠请求间隔不够 —— 一部要两次导航，
                 * 两次之间的停顿也是"看不看得像人"的一部分。等长可被暂停打断。
                 */
                if (mode === 'metadata' && !job.cancelled && queued.length > 0) {
                    await sleep(8_000, job.controller.signal).catch(() => undefined);
                }
            } catch (e) {
                /**
                 * ⚠️ **暂停**打断（非终止）⇒ 这张卡还没出结果，放回队首等「继续」。
                 * 丢了它等于让用户白等一轮；而终止（`job.cancelled`）是真丢 —— 那条
                 * 由下面的 throw 交给 `Promise.allSettled` 收尾。
                 */
                if (e instanceof CancelledError && !job.cancelled) {
                    queued.unshift(card);
                    continue;
                }
                throw e;
            } finally {
                for (const r of rels) {
                    const k = job.inflight.indexOf(r);
                    if (k !== -1) job.inflight.splice(k, 1);
                }
            }
        }
    };

    try {
        /**
         * 补资料（metadata）**串行**，补封面才用满 `GRAB_PARALLEL`。
         *
         * 理由：补资料只有一个源（`metadataSources()` 只给 javdb），而该 host 的并发上限是 **1**
         * （`MAX_ACTIVE_PER_HOST`）。worker 数一旦超过可用槽位，多出来的 worker 只会**排队**，
         * 而卡级 48 秒预算是在排队**之前**就开始计时的 ⇒ 排到队尾的那张卡还没开抓就被判超时，
         * 界面显示"48 秒内没拿到资料（一个站点都还没开始）"。
         * 2026-11-30 主人实测 9 张：8 成、最后 1 张正好是这个形态 —— 不是站点问题，是排队吃预算。
         * ⚠️ 若以后要把这里的并发提上去，**必须同时**把预算起点改成"拿到 host 槽位之后"，
         *    否则同样的症状会以"最后几张总是超时"的形式复发。
         */
        const parallel = mode === 'metadata' ? 1 : GRAB_PARALLEL;
        const settled = await Promise.allSettled(
            Array.from({ length: parallel }, () => worker()),
        );
        const rejected = settled.find(r => r.status === 'rejected');
        if (rejected) throw (rejected as PromiseRejectedResult).reason;

        const { processed, total, hits: hCount, misses, blocked } = job.progress;
        if (job.cancelled) {
            finishJob(job, 'cancelled',
                `已终止：处理了 ${processed}/${total}，命中 ${hCount} 张（可以写入）`);
        } else {
            finishJob(job, 'done', `完成：命中 ${hCount}，未命中 ${misses}，被拦 ${blocked}`);
        }
    } catch (e) {
        if (e instanceof CancelledError) {
            const { processed, total, hits: hCount } = job.progress;
            finishJob(job, 'cancelled',
                `已终止：处理了 ${processed}/${total}，命中 ${hCount} 张（可以写入）`);
        } else {
            finishJob(job, 'error', e instanceof Error ? e.message : String(e));
        }
    }
}

/** 记一条结果并推进计数。命中/被拦/未命中三档互斥，保证相加恒等于已处理数 */
function step(job: Job<GrabRow>, kind: 'hit' | 'miss' | 'blocked'): void {
    const p = job.progress;
    bumpProgress(job, {
        processed: p.processed + 1,
        hits: p.hits + (kind === 'hit' ? 1 : 0),
        misses: p.misses + (kind === 'miss' ? 1 : 0),
        blocked: p.blocked + (kind === 'blocked' ? 1 : 0),
        current: '',
    });
}
