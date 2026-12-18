/**
 * 管理助手 · 路由工厂
 * ===========================================================================
 * 用依赖注入（sendJson / dataDir）而不是从 server/index.ts import，避免循环引用：
 * server/index.ts import 本模块拿路由、本模块 import server/index.ts 拿 sendJson，
 * 会形成环。所以把 sendJson 当参数传进来。
 *
 * 路由经 server/index.ts 的 `route()` 咽喉点注册 → 自动受 token 校验与统一兜底。
 * ⚠️ `route()` 是**精确匹配 pathname**（`server/index.ts:1106`），不支持 `/:id` 这类
 * 路径参数 —— 所以任务 id 一律走 query（`?id=`），不要往下加路径段。
 *
 *   GET    /assistant/rules     列出规则
 *   POST   /assistant/rules     新增/更新一条规则（body = SiteRule）
 *   DELETE /assistant/rules?id= 删除一条规则
 *   POST   /assistant/dryrun    单站试跑：{ siteId | rule, query, show? } → 抽出字段（不写盘）
 *   POST   /assistant/openPage  打开目标页给用户自己看（可见窗，不自动关）→ { id }
 *   POST   /assistant/windowUrl 读那个窗当前地址 + 反推入口模板
 *   POST   /assistant/pick      点选一张图 → 生成选择器（长请求，用户操作）
 *   POST   /assistant/record    录制用户的输入/点击 → 动作序列（长请求）
 *   POST   /assistant/scan      找缺封面：{ serial, relPath } → 待补目标（**零读盘**）
 *   POST   /assistant/faces     换封面：{ serial, picks } → 待换目标（**零读盘**；scan 的补集）
 *   POST   /assistant/jobs      起长任务：{ kind, … } → { jobId }
 *   POST   /assistant/jobs?id=&act=pause|resume  暂停 / 继续（保留队列与结果）
 *   GET    /assistant/jobs      读进度：?id= → 单个快照；不带 id → 列表
 *   DELETE /assistant/jobs?id=  终止任务（已产出的结果保留，可写入）
 *   POST   /assistant/apply     写盘：{ serial, jobId }（把 grab job 的命中行写进盘）
 *
 * 长任务分三段的原因见 jobs.ts 顶部。**扫描（scan）不走 job**：
 * 它只读内存里的 nedb，快，且结果要立刻给用户看。
 */
import type http from 'node:http';
import * as fsp from 'node:fs/promises';
import path from 'node:path';
import { deleteRule, loadRules, reorderRules, saveRule } from './stores/rules';
import type { ExtractedFields, SiteRule } from './stores/rules';
import { clearSiteSession, passChallenge, runExtract } from './browser/siteFetch';
import type { PageSnapshot } from './browser/siteFetch';
import { openVisiblePage, runFlows, visiblePageUrl } from './browser/siteActions';
import { prepareRun } from './browser/gateScan';
import { runTakeover } from './browser/takeover';
import { pickImageOnPage, recordOnPage } from './browser/siteRecord';
import { deriveTemplate, expandUrl } from './lib/urlTemplate';
import type { StepOutcome } from './browser/siteActions';
import { combineSignals } from './browser/queue';
import { runGrab } from './pipelines/grab';
import { javdbRule } from './browser/sources/javdb';

/**
 * 补资料用哪些站 —— **用户启用的站排前面，javdb 压尾**。
 *
 * 顺序的判据是**耗时**而不是字段多少：javbus 一步直达（约 2 秒），javdb 要
 * 「搜索 → 详情」两步、首访还要过 Cloudflare（5~40 秒）。两个站现在都能给全
 * 八字段（前提是 javbus 的规则是 10 字段那版 —— 老版本只有 4 个字段，已升级）。
 *
 * ⚠️ 不要把 javdb 排前面：它慢，且 `fetchOnce` 命中即停，排前面等于让每部片都付两份成本。
 * ⚠️ 之前"只留 javdb"的做法是权宜 —— 真正的病根是 javbus 的规则文件停在 4 字段老版本。
 */
/**
 * 补资料的**唯一数据源**：javdb。
 *
 * 2026-11-29 裁决：封面与资料彻底分家 —— 补封面继续走 javbus（封面快、出图稳），
 * 资料只认 javdb。理由是 javbus 的登记有明显小毛病（系列抽成标题、发行日偶有 0000-00-00、
 * 时长格式不统一），而 javdb 一次给齐十项、演员还带性别。
 *
 * ⚠️ **不要再把别的站拼进来**：调用方的 `siteIds` 一律忽略（前端那个下拉在补资料模式下也已隐藏）。
 *    以前是 `[...非javdb的, javdbRule()]`，"javbus 优先、javdb 兜底"—— 那让 javbus 的小毛病
 *    一直能盖住 javdb 的正确值（命中即停）。
 */
function metadataSources(): SiteRule[] {
    return [javdbRule()];
}
import type { GrabRow } from './pipelines/grab';
import { bumpProgress, cancelJob, createJob, finishJob, getJob, listJobs, pauseJob, pushJobEvent, reopenJob, resumeJob, snapshotJob } from './stores/jobs';
import type { Job } from './stores/jobs';
import { CappedPreviewCache } from './stores/previewCache';
import { loadMeta } from '../repos/cacheRepo';
import type { OpenMode } from '../repos/cacheRepo';
import { runApply, readWrittenDirs } from './pipelines/apply';
import type { ApplyRow, AvatarWriteItem } from './pipelines/apply';
import { getVerifiedCover, isUsableCoverUrl } from './lib/coverImage';
import { scanMissingCovers, scanMissingMetadata, deepScanMissingCovers, collectFaces } from './pipelines/scan';
import type { ScanTarget, FacePick } from './pipelines/scan';
import { runFrameJob, readFrameIndex, framePath, inventoryFrames, purgeFrames } from './pipelines/frame';
import type { FrameRow } from './pipelines/frame';
import { findDriveBySerial, getDrives, parseAnchor } from '../../utils/driveIdentity';
import { ensureGfriendsIndex } from './pipelines/gfriends';
import { scanActorFolders } from './pipelines/avatarScan';
import { isSafeSubRelPath, relOfPath } from './lib/textNormalize';
import { matchActorAvatar, startAvatarFillJob } from './pipelines/actorMatch';
import type { AvatarFillRow } from './pipelines/actorMatch';
import type { ReqLike, RouteEntry, SendJson } from '../routes/types';
import type {
    ActorProfileOptions,
    ActorProfileOverrideRequest,
    AssistantJobKind,
    MetadataHttpTarget,
    ScrapeJobStatus,
} from '../../../shared/contracts';
import { ensureLibraryDbReady } from '../repos/libraryDb';
import {
    listActorProfileCandidates,
    listLocationsFor,
    listPendingActorProfiles,
    upsertActorProfileOverride,
} from '../repos/libraryRepo';
import {
    appendScrapeEventsBatch,
    getScrapeArchive,
    getScrapeJob,
    listScrapeEvents,
    listScrapeJobItems,
    listScrapeJobs,
    restoreScrapeJobs,
    runScrapeStartupMaintenance,
    softDeleteScrapeJobs,
    updateScrapeJob,
} from '../repos/scrapeRepo';
import { ensureLocationsReady } from '../services/locationIndex';
import { resolveWorkMediaFromCache } from '../services/workMedia';
import { focusLoginWindow, isLoginWindowOpen, resetLoginWallTracker } from './scrape/loginWindow';
import { recordScrapePersistFailure } from './scrape/scrapeControl';
import {
    launchFreshMetadataHttpJob,
    launchResumedMetadataHttpJob,
    prepareMetadataHttpTargets,
    prepareResumeMetadataHttp,
} from './scrape/pipeline';
import {
    launchFreshActorProfileJob,
    launchResumedActorProfileJob,
    prepareActorProfileTargets,
    prepareResumeActorProfileJob,
    type ActorJobDeps,
} from './scrape/providers/actorJob';
import { listScrapeProviders } from './scrape/providers';
import type { ScrapeRunnerDeps } from './scrape/runner';
import type { ScrapeProvider } from './scrape/types';

export interface AssistantDeps {
    sendJson: SendJson;
    /** 数据目录（config.userBasePath，即 ~/.file-finder） */
    dataDir: string;
    scanAndCache?: (
        serial: string, drive: string, relPath: string, mode: OpenMode, opts?: { lazyRenditions?: boolean },
    ) => Promise<unknown>;
    /** 测试注入用：覆盖默认 HTTP 抓取 Provider 与 Runner 依赖 */
    scrapeProviders?: readonly ScrapeProvider[];
    scrapeRunnerDeps?: ScrapeRunnerDeps;
    actorJobDeps?: ActorJobDeps;
}

export type AssistantRoute = RouteEntry;

export function createAssistantRoutes(deps: AssistantDeps): AssistantRoute[] {
    const { sendJson, dataDir } = deps;

    if (process.env.NODE_ENV !== 'test') {
        void ensureLibraryDbReady()
            .then(() => runScrapeStartupMaintenance())
            .catch((err) => {
                console.warn('[assistant] scrape startup maintenance failed:', err);
            });
    }

    async function listRules(_req: ReqLike, res: http.ServerResponse) {
        sendJson(res, { code: 200, data: { rules: await loadRules(dataDir) } });
    }

    async function upsertRule(req: ReqLike, res: http.ServerResponse) {
        const rule = req.body as SiteRule | undefined;
        if (!rule || !rule.id || !rule.detailUrl) {
            sendJson(res, { code: 400, error: '缺少 rule.id / rule.detailUrl' });
            return;
        }
        // 软校验：只挡明显写不通的规则（硬闸门「试跑通过才允许保存」在 UI 上，
        // 后端不强制 —— 否则脚本化调用与探针也会被挡住）。
        if (!/^https?:\/\//i.test(rule.detailUrl)) {
            sendJson(res, { code: 400, error: 'detailUrl 必须是 http(s) 地址' });
            return;
        }
        for (const s of rule.steps ?? []) {
            if ((s.act === 'type' || s.act === 'click') && !s.selector) {
                sendJson(res, { code: 400, error: '动作步骤缺少 selector' });
                return;
            }
        }
        // 卡口的软校验同口径：没有特征就永远命不中；`auto` 没有目标就是"点了没反应"。
        // 两种都会在库里堆成"看着有、其实没用"的假规则，所以在唯一写入点挡掉。
        for (const g of rule.gates ?? []) {
            if (!Array.isArray(g.when) || !g.when.some(w => !!(w && (w.css || w.url || w.text)))) {
                sendJson(res, { code: 400, error: `卡口「${g.name || g.id}」没有特征（when）` });
                return;
            }
            if (g.on !== 'human' && !g.do) {
                sendJson(res, { code: 400, error: `自动卡口「${g.name || g.id}」缺少目标（do）` });
                return;
            }
        }
        sendJson(res, { code: 200, data: { rules: await saveRule(dataDir, rule) } });
    }

    async function reorderRuleList(req: ReqLike, res: http.ServerResponse) {
        const body = (req.body || {}) as { ids?: unknown };
        if (!Array.isArray(body.ids) || !body.ids.every(id => typeof id === 'string')) {
            sendJson(res, { code: 400, error: '缺少 ids 字符串数组' }, 400);
            return;
        }
        sendJson(res, { code: 200, data: { rules: await reorderRules(dataDir, body.ids) } });
    }

    async function removeRule(req: ReqLike, res: http.ServerResponse) {
        const id = req.params?.get('id') || '';
        if (!id) {
            sendJson(res, { code: 400, error: '缺少 id' });
            return;
        }
        sendJson(res, { code: 200, data: { rules: await deleteRule(dataDir, id) } });
    }

    /**
     * 把失败现场落盘（**数据目录**，不碰移动硬盘），只留最近 5 份。
     *
     * 为什么必须给文件而不是只给一句话：界面说"被站点验证拦住了"，用户没法验证真假。
     * 有这份 HTML，挑战页（`Just a moment...` / `#challenge-form`）和正常页面一眼可分，
     * 也能直接看出"选择器到底在不在页面上"。
     */
    async function saveSnapshotFile(snap?: PageSnapshot): Promise<{
        file: string; title: string; url: string; size: number;
    } | null> {
        if (!snap) return null;
        try {
            const dir = path.join(dataDir, 'assistant', 'fail');
            await fsp.mkdir(dir, { recursive: true });
            const stamp = new Date().toISOString().replace(/[:.]/g, '-');
            const file = path.join(dir, `fail-${stamp}.html`);
            await fsp.writeFile(
                file,
                `<!-- url: ${snap.url} -->\n<!-- title: ${snap.title} -->\n${snap.html}`,
                'utf8',
            );
            const old = (await fsp.readdir(dir)).filter(f => f.startsWith('fail-')).sort();
            for (const f of old.slice(0, Math.max(0, old.length - 5))) {
                await fsp.unlink(path.join(dir, f)).catch(() => undefined);
            }
            return { file, title: snap.title, url: snap.url, size: snap.html.length };
        } catch {
            return null; // 落盘失败不能连累试跑结果
        }
    }

    async function dryRun(req: ReqLike, res: http.ServerResponse) {
        // 两种入参都支持（向后兼容 PRD §15 里那条自测命令）：
        //   { siteId, query }  试跑**已保存**的规则
        //   { rule,   query }  试跑**编辑器里的草稿**（尚未保存 ⇒ 不写盘）
        const body = (req.body || {}) as { siteId?: string; query?: string; rule?: SiteRule; show?: boolean };
        const { query } = body;
        /** 「显示窗口」：试跑时把抓取窗露出来，让用户看到访问过程（结束仍会自动关闭） */
        const show = !!body.show;
        if (!query || (!body.siteId && !body.rule)) {
            sendJson(res, { code: 400, error: '缺少 query，以及 siteId / rule 之一' });
            return;
        }
        const rule = body.rule ?? (await loadRules(dataDir)).find(r => r.id === body.siteId);
        if (!rule) {
            sendJson(res, { code: 404, error: `未知站点：${body.siteId}` });
            return;
        }
        /**
         * 规则 → 执行计划（拼法在 `gateScan` 里，试跑与批量补封面**共用同一份**）。
         * 试跑与批量必须走同一个 `prepareRun`：两处各拼一次，门槛/流程迟早漂移。
         */
        const plan = prepareRun(rule, query);
        const url = plan.url;
        // 试跑也必须是**可中断**的：前端点「取消」⇒ 连接断开 ⇒ 立刻销毁抓取窗。
        // 原来没接这根信号，一次试跑最长会白等到超时（用户 2026-10-22 反馈）。
        const signal = abortOnClose(res);

        // ⚠️ 有动作就必须走**动作通道**（每步只执行一次）；没有动作才走原来的幂等抽取通道。
        // 两条通道不能混：把 click 塞进 runExtract 的轮询循环会反复点击。
        // 有卡口也必须走动作通道 —— 一步到位（零 step）的站照样要过闸。
        const noSteps = plan.flows.every(f => !f.steps.length);
        if (!noSteps || plan.gates.length) {
            const r = await runFlows<ExtractedFields>(plan, {
                show,
                signal,
                isReady: (f) => !!(f && f.cover),
            });
            const snap = r.ok ? null : await saveSnapshotFile(r.snapshot);
            if (!res.writableEnded) sendJson(res, {
                code: 200,
                data: {
                    url,
                    ok: r.ok,
                    cf: r.cf,
                    err: r.err ?? null,
                    fields: r.data ?? null,
                    steps: r.steps,
                    gate: r.gate ?? null,
                    gateLog: r.gateLog ?? [],
                    flow: r.flow ?? null,
                    httpStatus: r.httpStatus ?? 0,
                    pageTitle: r.pageTitle || snap?.title || '',
                    snapshot: snap,
                },
            });
            return;
        }

        const result = await runExtract<ExtractedFields>(url, plan.extractScript, {
            show,
            signal,
            isReady: (f) => !!(f && f.cover),
        });
        const snap = result.ok ? null : await saveSnapshotFile(result.snapshot);
        if (!res.writableEnded) sendJson(res, {
            code: 200,
            data: {
                url,
                ok: result.ok,
                cf: result.cf,
                err: result.err ?? null,
                fields: result.data ?? null,
                steps: [] as StepOutcome[],
                httpStatus: result.httpStatus ?? 0,
                pageTitle: snap?.title || '',
                snapshot: snap,
            },
        });
    }

    /**
     * 打开目标页给用户**自己研究**（可见窗，不自动关闭，用户看完自己关）。
     * 用户反馈「必须打开自己的浏览器去研究目标网站」⇒ 这件事由我们代劳，
     * 顺带两个好处：同一个 partition ⇒ 在这里过掉的验证后续抓取直接复用；
     * 用户看到的页面 = 抓取时看到的页面（不会出现"我浏览器能看、它抓不到"）。
     */
    async function openPage(req: ReqLike, res: http.ServerResponse) {
        const body = (req.body || {}) as { url?: string; rule?: SiteRule; query?: string };
        if (!body.url && !body.rule) {
            sendJson(res, { code: 400, error: '缺少 url 或 rule' });
            return;
        }
        // 传 rule 时由**后端**展开模板 —— 保证「打开看看」和真正的抓取用的是同一套拼法
        const target = body.url
            || expandUrl(body.rule!.detailUrl, body.query || '', body.rule!.queryTransform);
        const r = await openVisiblePage(target);
        sendJson(res, r.ok ? { code: 200, data: { id: r.id } } : { code: 500, error: r.err || '打不开这个地址' });
    }

    /**
     * 读某个浏览窗当前地址，并**反推入口模板**（把番号那一段换成占位符）。
     * 这就是「用户不知道 {q} 该写在地址哪里」的解法：让他先把作品页打开，我们从地址里认出来。
     */
    async function windowUrl(req: ReqLike, res: http.ServerResponse) {
        const body = (req.body || {}) as { id?: string; query?: string };
        if (!body.id) {
            sendJson(res, { code: 400, error: '缺少 id' });
            return;
        }
        const url = visiblePageUrl(body.id);
        if (!url) {
            sendJson(res, { code: 404, error: '那个窗口已经关掉了' });
            return;
        }
        const d = deriveTemplate(url, body.query || '');
        sendJson(res, { code: 200, data: { url, ok: d.ok, template: d.template, hit: d.hit } });
    }

    /** 目标地址：直接用 url，或由 rule+query 展开（前后端拼法永远一致） */
    function targetOf(body: { url?: string; rule?: SiteRule; query?: string }): string | null {
        if (body.url) return body.url;
        if (!body.rule) return null;
        return expandUrl(body.rule.detailUrl, body.query || '', body.rule.queryTransform);
    }

    /**
     * 长请求的取消信号：前端关弹窗 / 刷新页面 ⇒ 连接断开 ⇒ 立刻中止。
     * 否则那个可见窗与轮询循环会一直活到 10 分钟上限（用户已经不管了，窗口还杵在屏幕上）。
     * ⚠️ `close` 在**正常响应结束**时也会触发，所以要排除"已经写完"的情况。
     */
    function abortOnClose(res: http.ServerResponse): AbortSignal {
        const ac = new AbortController();
        res.on('close', () => {
            if (!res.writableEnded) ac.abort();
        });
        return ac.signal;
    }

    /**
     * 点选图片：开可见窗让用户点一下要抓的图，回传生成的选择器。
     * ⚠️ 这两个接口都是**长请求**（用户在窗里操作，最长 10 分钟）—— 不要给它加超时。
     */
    async function pickImage(req: ReqLike, res: http.ServerResponse) {
        const body = (req.body || {}) as { url?: string; rule?: SiteRule; query?: string; kind?: 'cover' | 'text' | 'link' };
        // 有规则就先按规则算计划：点选窗要**先走一遍站内动作**，否则人一开窗站在首页
        const plan = body.rule ? prepareRun(body.rule, body.query || '') : undefined;
        const target = plan?.url || targetOf(body);
        if (!target) {
            sendJson(res, { code: 400, error: '缺少 url 或 rule' });
            return;
        }
        const r = await pickImageOnPage(target, abortOnClose(res), body.kind || 'cover', plan);
        if (!res.writableEnded) sendJson(res, { code: 200, data: r });
    }

    async function challengeRule(req: ReqLike, res: http.ServerResponse) {
        const body = (req.body || {}) as { url?: string; rule?: SiteRule; query?: string };
        const target = targetOf(body);
        if (!target) {
            sendJson(res, { code: 400, error: '缺少 url 或 rule' });
            return;
        }
        const r = await passChallenge(target, abortOnClose(res));
        if (!res.writableEnded) sendJson(res, { code: 200, data: r });
    }

    async function clearRuleSession(req: ReqLike, res: http.ServerResponse) {
        const body = (req.body || {}) as { url?: string; rule?: SiteRule; query?: string };
        const target = targetOf(body);
        if (!target) {
            sendJson(res, { code: 400, error: '缺少 url 或 rule' });
            return;
        }
        const cleared = await clearSiteSession(target);
        sendJson(res, { code: 200, data: { ok: cleared } });
    }

    /** 录制动作：用户在可见窗里自己搜一次，我们把他做的「输入 / 点击」记成动作序列 */
    async function recordActions(req: ReqLike, res: http.ServerResponse) {
        const body = (req.body || {}) as { url?: string; rule?: SiteRule; query?: string };
        // ⚠️ 录制**故意不预走流程**：录制的目的就是"从入口开始重新走一遍"，
        // 先跳到详情页反而没东西可录。要重录就先把旧步骤删掉。
        const target = targetOf(body);
        if (!target) {
            sendJson(res, { code: 400, error: '缺少 url 或 rule' });
            return;
        }
        const r = await recordOnPage(target, body.query || '', abortOnClose(res));
        if (!res.writableEnded) sendJson(res, { code: 200, data: r });
    }

    /**
     * 接管：撞上过不去的墙（年龄验证 / 登录 / 验证码）时，开一个可见窗交给主人。
     * 他点一下那个按钮 ⇒ 回传一条卡口候选（容器 + 目标），前端塞进规则的 `gates` 等他保存。
     * ⚠️ 长请求，不要加超时；取消靠 `abortOnClose`（前端 abort / 关窗都会断连接）。
     */
    async function takeoverRule(req: ReqLike, res: http.ServerResponse) {
        const body = (req.body || {}) as { url?: string; rule?: SiteRule; query?: string };
        const plan = body.rule ? prepareRun(body.rule, body.query || '') : undefined;
        const target = plan?.url || targetOf(body);
        if (!target) {
            sendJson(res, { code: 400, error: '缺少 url 或 rule' });
            return;
        }
        const r = await runTakeover(target, abortOnClose(res), plan);
        if (!res.writableEnded) sendJson(res, { code: 200, data: r });
    }

    /** 找缺封面：只读缓存，不碰盘，所以直接同步返回结果（不走 job） */
    async function scan(req: ReqLike, res: http.ServerResponse) {
        const body = (req.body || {}) as { serial?: string; relPath?: string };
        if (!body.serial) {
            sendJson(res, { code: 400, error: '缺少 serial（盘序列号，见 /getDisks）' });
            return;
        }
        const result = await scanMissingCovers(body.serial, body.relPath || '');
        sendJson(res, { code: 200, data: result });
    }

    /**
     * 从主界面选中的位置**反推这块盘的序列号**。
     *
     * 为什么需要：主界面渲染网格时手上只有路径（`H:/影片/演员A`），**拿不到序列号**
     * （那是"按盘查缓存"才需要的东西，只有服务端知道映射关系）。而换封面的清单
     * 必须按 `(serial, relPath)` 去查缓存 —— 所以这一步只能在服务端做。
     *
     * 两种形态都认：
     *   · 只读锚点 `#<serial>/…` —— **自带序列号**，直接取
     *   · 完整路径 `H:/…`       —— 取盘符，再去盘列表里换（**盘符不是身份、序列号才是**）
     *
     * ⚠️ 用 `getDrives()`（内存态）而不是实时 stat 盘符：这里只是"把盘符换成序列号"，
     * 猜错了最坏结果是查不到缓存、界面显示 0 条，**不会写错盘**（写盘那一步会再校验一次）。
     * 为这个去碰一次盘不划算。
     */
    async function serialOfPicks(picks: FacePick[]): Promise<string> {
        for (const p of picks) {
            const raw = p.dir || '';
            const parsed = parseAnchor(raw);
            if (parsed?.serial) return parsed.serial;
            const m = /^([A-Za-z]):/.exec(raw);
            if (!m) continue;
            const letter = m[1].toUpperCase();
            let drives = await getDrives();
            if (!drives.length) drives = await getDrives(true);
            const hit = drives.find(d => (d.drive || '').toUpperCase() === letter);
            if (hit?.serial) return hit.serial;
        }
        return '';
    }

    /**
     * 「换封面」：把主界面选中的位置展开成目标清单（**零读盘**，只读缓存）。
     *
     * body = `{ picks: FacePick[], serial? }` → `{ code, serial, targets }`
     *
     * 与 `/assistant/scan` 是**互补的两半**：scan 找"没有封面的"（让程序去补），
     * 这里找"有封面、但用户自己挑出来要换的"。两者的返回值形状**完全相同**
     * （都是 `ScanTarget[]`）⇒ 下游 grab / apply / 弹窗全链路零改动。
     *
     * ⚠️ 走 `picks` 而不是 `relPath`：用户在主界面里可以跨目录挑（选一个演员目录 =
     * 展开它下面全部），所以"选中的东西"是**一组位置**，不是一个范围。
     * ⚠️ `serial` 通常**不用传** —— 服务端从 picks 的路径/锚点自己反推，并把结果回给前端，
     * 前端顺手把盘选对上（多盘机器上这一步很关键：picks 来自哪块盘，界面就该查哪块）。
     */
    async function faces(req: ReqLike, res: http.ServerResponse) {
        const body = (req.body || {}) as { serial?: string; picks?: unknown };
        if (body.picks !== undefined && !Array.isArray(body.picks)) {
            sendJson(res, { code: 400, error: 'picks 必须是数组' }, 400);
            return;
        }
        const picks = (body.picks ?? []) as FacePick[];
        if (!picks.length) {
            sendJson(res, { code: 200, data: { serial: body.serial ?? '', targets: [], probed: 0, received: 0 } });
            return;
        }

        // ① 先按"显式给了序列号"或"从路径反推"来查 —— 快，且绝大多数情况都对
        let serial = body.serial || await serialOfPicks(picks);
        let targets = serial ? await collectFaces(serial, picks) : [];
        let probed = serial ? 1 : 0;

        // ② 兜底：推不出序列号（盘刚拔、盘符被复用、盘列表还没扫过），或者推出来的那块盘上
        //    匹配不到 —— 就**在每一块有缓存的盘上再找一遍**。
        //
        //    "这个位置在哪块盘的缓存里"是**可以直接查出来的事实**，不该因为推不出盘符就放弃。
        //    代价可控：所有盘的哈希表本来就在内存里（`loadMeta` 零读盘），一台机器也就几块盘。
        if (!targets.length) {
            const all = [...new Set((await loadMeta()).map(m => m.serial))];
            for (const s of all) {
                if (s === serial) continue;
                probed += 1;
                const t = await collectFaces(s, picks);
                if (t.length) { serial = s; targets = t; break; }
            }
        }

        // 找不到也返回 **200 + 空**（不是错误）：这是"确实没有这些东西"的正常结果。
        // `probed` / `received` 交给前端显示 —— 空态里说清"收到几个位置、查了几块盘"，
        // 用户一眼看得出是"没传过来"还是"位置没匹配上"，不用再来回猜。
        sendJson(res, { code: 200, data: { serial: serial ?? '', targets, probed, received: picks.length } });
    }

    async function startJob(req: ReqLike, res: http.ServerResponse) {
        const body = (req.body || {}) as {
            kind?: string;
            serial?: string;
            relPath?: string;
            siteIds?: string[];
            targets?: ScanTarget[];
            url?: string;
            siteId?: string;
            /** 只对 `kind:'grab'` 有意义：绕开命中缓存、真打站点（「换封面」用） */
            force?: boolean;
            /** 只对 `kind:'grab'` 有意义：把这一批追加到已有 job（重抓失败项用） */
            jobId?: string;
            /** 只对 `kind:'frame'` 有意义：单卡「换一帧」把新行并进同一个 job */
            appendTo?: string;
            /** 只对 `kind:'avatar'` 有意义：要写入头像的目录与图片地址 */
            items?: AvatarWriteItem[];
            /** 只对 `kind:'avatar-fill'` 有意义：要给哪些演员补头像 */
            actorIds?: string[];
            /** 只对 `kind:'metadata-http'` 有意义 */
            retryFailed?: boolean;
            includePartial?: boolean;
            resumeJobId?: string;
            providers?: string[];
            /** 只对 `kind:'actor-profile-http'` 有意义 */
            refresh?: boolean;
            missingFields?: string[];
            limit?: number;
            searchWord?: string;
            searchWords?: Record<string, string>;
        };

        if (body.kind === 'challenge') return startChallenge(body, res);
        if (body.kind === 'apply') return startApply(body, res);
        if (body.kind === 'avatar') return startAvatarApply(body, res);
        if (body.kind === 'avatar-fill') return startAvatarFill(body, res);
        if (body.kind === 'frame') return startFrame(body, res);
        if (body.kind === 'metadata') return startMetadata(body, res);
        if (body.kind === 'metadata-http') return startMetadataHttp(body, res);
        if (body.kind === 'actor-profile-http') return startActorProfileHttp(body as ActorProfileOptions, res);
        if (body.kind !== 'grab') {
            sendJson(res, { code: 400, error: `未知任务类型：${body.kind ?? '(空)'}` });
            return;
        }
        return startGrab(body, res);
    }

    function findLiveJobByKinds(kinds: readonly Job['kind'][]): Job | undefined {
        return listJobs().find(
            (j) => kinds.includes(j.kind) && (j.status === 'running' || j.status === 'paused'),
        );
    }

    /**
     * 「这块盘现在能不能动」的**唯一判据**（抓取 / 抽帧 / 写入都要先过它）。
     *
     * 为什么收成一个函数：离线盘上抓取和抽帧都是白费力气 —— 抽帧读不到视频，抓取到的封面
     * 也写不进去（写入那边本来就判了盘在线）。三处各写一遍 `find(d => d.serial === serial)`
     * 只会漂成三种口径，而漂错的那一种的表现是"点了没反应"。
     */
    async function onlineRoot(serial: string): Promise<{ why: string; root: string }> {
        const drive = await findDriveBySerial(serial);
        if (!drive) return { why: '这块盘现在不在线，插上盘再操作', root: '' };
        const root = drive.root.endsWith('/') || drive.root.endsWith('\\') ? drive.root : `${drive.root}/`;
        return { why: '', root };
    }

    /**
     * 兼容旧调用点：只问"能不能动"。
     * ⚠️ 抽帧那条路要是再自己 `getDrives(true)` 一遍，一次动作会扫 24 个盘根两趟 ——
     * 所以 `startFrame` 拿 `onlineRoot` 的 root 直接传给 worker。
     */
    const assertOnline = async (serial: string) => (await onlineRoot(serial)).why;

    async function startGrab(
        body: {
            serial?: string; relPath?: string; siteIds?: string[]; targets?: ScanTarget[];
            force?: boolean;
            /** 把这一批**追加到已有 job**（重抓失败项 / 过验证后重抓） */
            jobId?: string;
        },
        res: http.ServerResponse,
    ) {
        if (body.serial) {
            const why = await assertOnline(body.serial);
            if (why) {
                sendJson(res, { code: 409, error: why });
                return;
            }
        }
        const targets = body.targets?.length
            ? body.targets
            : body.serial
              ? (await scanMissingCovers(body.serial, body.relPath || '')).targets
              : [];

        const rules = await loadRules(dataDir);
        // 前端点名了站点就按点名的来（并强制启用）；没点名就用规则里已启用的
        const picked = body.siteIds?.length
            ? rules.filter(r => body.siteIds!.includes(r.id)).map(r => ({ ...r, enabled: true }))
            : rules;

        // ── 追加：结果必须并进同一个 job ───────────────────────────────────
        // 起新 job 会把原来命中/失败的行整批丢掉（前端的结果表、确认弹窗都是
        // `job.rows` 的函数）⇒ 重抓完成后用户之前抓到的那些会凭空消失。
        const httpMetaConflict = findLiveJobByKinds(['metadata-http']);
        if (httpMetaConflict) {
            sendJson(
                res,
                {
                    code: 409,
                    error: 'HTTP 补资料任务正在运行或暂停中，请先处理后再启动抓取',
                    kind: 'job-conflict',
                    jobId: httpMetaConflict.id,
                },
                409,
            );
            return;
        }
        if (body.jobId) {
            const job = getJob<GrabRow>(body.jobId);
            if (!job || job.kind !== 'grab') {
                sendJson(res, { code: 404, error: '找不到那个抓取任务（可能已被回收），重新抓一次' });
                return;
            }
            if (job.status === 'running' || job.status === 'paused') {
                sendJson(res, { code: 409, error: '这个任务还在跑，先暂停或终止它再补抓' });
                return;
            }
            if (!targets.length) {
                sendJson(res, { code: 200, data: { jobId: null, total: 0, message: '没有需要重抓的项' } });
                return;
            }
            reopenJob(job);
            void runGrab(targets, picked, job, dataDir, {
                // `force` = 「换封面」：用户已经表示"这张不好、换一张"，再去复用命中缓存
                // 等于把同一张图拿回来；同时它**不允许**写库（换图不该顺手改演员表）。
                mode: body.force === true ? 'face-replace' : 'cover',
                force: body.force === true,
                append: true,
            });
            sendJson(res, { code: 200, data: { jobId: job.id, total: targets.length, appended: true } });
            return;
        }

        if (!targets.length) {
            sendJson(res, { code: 200, data: { jobId: null, total: 0, message: '没有找到缺封面的视频' } });
            return;
        }

        // 同一时刻只允许一个抓取任务。重复点击起第二个只会多一条进度条、
        // 而且两条都在同一个串行队列里排队 ⇒ 把已有任务还给前端让它挂上去（200 而不是报错：
        // 前端的期望行为就是"接上正在跑的那个"，回 409 它只会弹一句看不懂的失败）。
        const running = listJobs().find(j => j.kind === 'grab' && (j.status === 'running' || j.status === 'paused'));
        if (running) {
            sendJson(res, {
                code: 200,
                data: {
                    jobId: running.id,
                    total: running.progress.total,
                    reused: true,
                    message: running.status === 'paused' ? '这个任务正暂停着，先继续或终止它' : '',
                },
            });
            return;
        }

        const job = createJob<GrabRow>('grab', targets.length);
        void runGrab(targets, picked, job, dataDir, {
            mode: body.force === true ? 'face-replace' : 'cover',
            force: body.force === true,
        });
        sendJson(res, { code: 200, data: { jobId: job.id, total: targets.length } });
    }

    /**
     * 抽帧：把"抓取没拿到封面"的卡用视频关键帧补上。
     *
     * 与 `startGrab` 的形状刻意一致（建 job → 立刻回 id → 异步跑），差别只有：
     *   · 目标必须真的在盘上（要抽帧就得读到视频）⇒ 先过 `assertOnline`
     *   · `appendTo` 让单卡「换一帧」把新行并进同一个 job，卡不会因为换了 job 丢回 idle
     *   · 同一时刻只允许一个抽帧任务（机械盘并发寻道只会更慢）
     */
    async function startFrame(
        body: { serial?: string; targets?: ScanTarget[]; appendTo?: string },
        res: http.ServerResponse,
    ) {
        if (!body.serial) {
            sendJson(res, { code: 400, error: '缺少 serial' });
            return;
        }
        const online = await onlineRoot(body.serial);
        if (online.why) {
            sendJson(res, { code: 409, error: online.why });
            return;
        }
        const targets = (body.targets ?? []).filter(t => t?.writeRel);
        if (!targets.length) {
            sendJson(res, { code: 200, data: { jobId: null, total: 0, message: '没有可抽帧的目标' } });
            return;
        }

        if (body.appendTo) {
            const job = getJob<FrameRow>(body.appendTo);
            if (!job || job.kind !== 'frame') {
                sendJson(res, { code: 404, error: '找不到那个抽帧任务（可能已被回收），重新抽一次' });
                return;
            }
            if (job.status === 'running' || job.status === 'paused') {
                sendJson(res, { code: 409, error: '这个任务还在跑，先暂停或终止它' });
                return;
            }
            reopenJob(job);
            void runFrameJob(body.serial, targets, job, dataDir, online.root, { append: true });
            sendJson(res, { code: 200, data: { jobId: job.id, total: targets.length, appended: true } });
            return;
        }

        const running = listJobs().find(j => j.kind === 'frame' && (j.status === 'running' || j.status === 'paused'));
        if (running) {
            sendJson(res, {
                code: 200,
                data: {
                    jobId: running.id,
                    total: running.progress.total,
                    reused: true,
                    message: running.status === 'paused' ? '这个任务正暂停着，先继续或终止它' : '已接上正在跑的那个抽帧任务',
                },
            });
            return;
        }

        const job = createJob<FrameRow>('frame', targets.length);
        void runFrameJob(body.serial, targets, job, dataDir, online.root);
        sendJson(res, { code: 200, data: { jobId: job.id, total: targets.length } });
    }

    /** 帧缓存回填：这块盘上已经抽过的帧（零读盘，只 readdir + 算卡键） */
    async function frameIndex(req: ReqLike, res: http.ServerResponse) {
        const body = (req.body || {}) as { serial?: string; targets?: ScanTarget[] };
        if (!body.serial) {
            sendJson(res, { code: 400, error: '缺少 serial' });
            return;
        }
        // targets 由前端带过来（就是它刚扫出来的那批）：避免这里为了回填再跑一次全盘缓存扫描，
        // 也保证"回填的卡"与"界面上的卡"是同一批。
        const targets = body.targets ?? (await scanMissingCovers(body.serial, '')).targets;
        sendJson(res, { code: 200, data: { frames: await readFrameIndex(dataDir, body.serial, targets) } });
    }

    /**
     * 帧预览。文件名一律过白名单正则 —— 这是本项目**唯一**一个把调用方给的字符串拼进
     * 文件系统路径的地方，不挡就是目录穿越。
     */
    async function framePreview(req: ReqLike, res: http.ServerResponse) {
        const serial = req.params?.get('serial') || '';
        const file = req.params?.get('f') || '';
        if (!serial || !/^[0-9a-f]{16}_a\d{1,2}_p\d{1,3}_s\d_n[0-9a-z]+\.jpg$/.test(file)) {
            sendJson(res, { code: 400, error: '文件名不合法' });
            return;
        }
        // ⚠️ `serial` 会被拼进路径：不校验就等于把目录穿越换了个参数送进来。
        //    但**不能**要求它"现在挂在盘表里" —— 帧住在系统盘，盘拔了也该看得见
        //    （那正是设置页清理离线盘缓存的前提）。卷序列号恒为 8 位十六进制，
        //    这条格式闸门足以杀掉 `..` 与分隔符。
        if (!/^[0-9A-Fa-f]{8}$/.test(serial)) {
            sendJson(res, { code: 400, error: '序列号不合法' });
            return;
        }
        try {
            const buf = await fsp.readFile(framePath(dataDir, serial, file));
            res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' });
            res.end(buf);
        } catch {
            sendJson(res, { code: 404, error: '帧缓存不在了' }, 404);
        }
    }

    /**
     * 帧缓存盘点 / 核实 / 清理（设置 → 通用 → 抽帧缓存）。
     *
     * 级一（inventory）= 只读缓存 + 系统盘，**零读盘、离线也能做**；
     * 级二（verify）= 对仍判在用的项按真实路径 stat 一次，盘离线就整批跳过。
     * 清理不信前端：服务端重算一遍再删。
     */
    async function frameInventory(req: ReqLike, res: http.ServerResponse, verify: boolean) {
        const body = (req.body || {}) as { verify?: boolean; serial?: string };
        const inv = await inventoryFrames(dataDir, {
            verify: verify || body.verify === true,
            serial: body.serial,
        });
        sendJson(res, { code: 200, data: inv });
    }

    async function framePurge(req: ReqLike, res: http.ServerResponse) {
        const rawFiles = (req.body || {}).files;
        if (!Array.isArray(rawFiles) || !rawFiles.length) {
            sendJson(res, { code: 400, error: '没有要清理的文件' }, 400);
            return;
        }
        const files = rawFiles.filter((f): f is string => typeof f === 'string' && f.length > 0);
        if (!files.length) {
            sendJson(res, { code: 400, error: '没有要清理的文件' }, 400);
            return;
        }
        sendJson(res, { code: 200, data: await purgeFrames(dataDir, files, (req.body || {}).verify === true) });
    }

    /**
     * 写盘：把已完成任务里的命中结果真正写进盘。
     * 输入 `{serial, jobId, picks?}` —— 封面 URL 在 grab 行里，不信任前端转发的第二份；
     * `picks` 是确认弹窗勾选的 writeRel 白名单（不传 = 全写）。
     */
    async function startApply(
        body: { serial?: string; jobId?: string; jobIds?: string[]; picks?: string[]; targets?: ScanTarget[] },
        res: http.ServerResponse,
    ) {
        if (!body.serial) {
            sendJson(res, { code: 400, error: '缺少 serial' });
            return;
        }
        /**
         * 收**多个** job 的结果：一条主流程可能是"抓取没抓到 → 抽帧补上"，
         * 两边各有一个 job。原来只收一个 grab job ⇒ 抽帧的结果永远写不进去。
         * 旧单值 `jobId` 保留，兼容已打开的旧面板。
         */
        const ids = body.jobIds?.length ? body.jobIds : (body.jobId ? [body.jobId] : []);
        const jobs = ids.map(id => getJob(id)).filter((j): j is Job => !!j);
        // 没有 job 也可能有活要干：关面板重开后 job 早被回收，盘上只有回填的帧
        if (!jobs.length && !body.targets?.length) {
            sendJson(res, { code: 404, error: '找不到这个任务（任务可能在内存里被回收了，重新抓一次）' });
            return;
        }
        const badKind = jobs.find(j => j.kind !== 'grab' && j.kind !== 'frame');
        if (badKind) {
            sendJson(res, { code: 400, error: `这个任务不能写入（${badKind.kind}）` });
            return;
        }
        if (jobs.some(j => j.status === 'running')) {
            sendJson(res, { code: 409, error: '任务还没跑完，等它结束再写入' });
            return;
        }
        // 只写命中的行：站点行要有能下载的 URL，帧行要有本地字节（`frame === true`）。
        // 同一个 writeRel 在多个 job 里出现时**后者说了算**（抽帧是用户的后续动作）；
        // `ok` 行本身可能重复（同一部片多个分卷共用一张），那是刻意的。
        const byRel = new Map<string, GrabRow>();
        for (const j of jobs) {
            for (const r of j.rows as GrabRow[]) {
                if (r.status !== 'ok') continue;
                // 判据只有一条：这一行有明确的字节来源（站点 URL 或抽帧缓存文件）
                if (!r.source) continue;
                byRel.set(r.writeRel, r);
            }
        }
        const rows0 = [...byRel.values()];
        /**
         * 回填的帧不在任何 job 里（关面板重开后 job 已回收）—— 只靠 `jobIds` 会把它们**静默漏掉**，
         * 而底栏已经承诺了"确认写入 N 部"。这里用 `targets` 现算一遍帧索引补上。
         * 顺序上前插：job 行排在后面 = 更晚发生 ⇒ 后者说了算的规则对它们同样成立。
         */
        const covered = new Set(rows0.map(r => r.writeRel));
        const fromIndex = body.targets?.length
            ? (await readFrameIndex(dataDir, body.serial, body.targets)).filter(r => !covered.has(r.writeRel))
            : [];
        const rows = [...fromIndex, ...rows0];
        if (!rows.length) {
            sendJson(res, { code: 200, data: { jobId: null, total: 0, message: '没有可写入的封面（这一批没有命中）' } });
            return;
        }

        // 同一时刻只允许一个写盘任务 —— 它真的在动移动硬盘，更不能并发
        const running = listJobs().find(j => j.kind === 'apply' && j.status === 'running');
        if (running) {
            sendJson(res, { code: 409, error: '已经有一个写入任务在跑', jobId: running.id });
            return;
        }

        const job = createJob<ApplyRow>('apply', rows.length);
        void runApply(body.serial, rows, job, dataDir, body.picks, deps.scanAndCache);
        sendJson(res, { code: 200, data: { jobId: job.id, total: rows.length } });
    }

    /**
     * 头像批量写入。与 `startApply` 同一套形状：先建 job、立刻返回 id，再异步跑。
     * 已有同类任务在跑/暂停 ⇒ 直接把那个还给前端（它自己会挂上去），
     * 因为界面上写入按钮在任务活着时本来就是禁用的，走到这里说明是重开面板那条路。
     */
    /**
     * 头像批量写盘。
     *
     * ⚠️ 2026-11-27 Stage 3：不再有独立的下载/写盘链路（`avatarApply.ts` 已删）——
     * 这里把"目录 + 头像 URL"翻译成 `kind:'person'` 的写盘行，交给**同一个** `runApply`：
     * 同一个原子写、同一个备份目录、同一份日志、同一套缓存失效。
     * 代价是并发从 8 降到串行；头像批次是"几十张"量级，换来的是唯一口径，划算。
     */
    async function startAvatarApply(
        body: { serial?: string; items?: AvatarWriteItem[] },
        res: http.ServerResponse,
    ) {
        if (!body.serial) {
            sendJson(res, { code: 400, error: '缺少 serial' });
            return;
        }
        const items = (body.items ?? []).filter(i => i?.relDir && i?.avatarUrl);
        if (!items.length) {
            sendJson(res, { code: 200, data: { jobId: null, total: 0, message: '没有可写入的头像（这一批没有有效匹配）' } });
            return;
        }

        const normalizedItems: Array<{ item: AvatarWriteItem; relDir: string }> = [];
        for (const item of items) {
            const relDir = relOfPath(item.relDir);
            if (!isSafeSubRelPath(relDir)) {
                sendJson(res, { code: 400, error: `目录路径不合法：${item.relDir}` }, 400);
                return;
            }
            normalizedItems.push({ item, relDir });
        }

        const running = listJobs().find(j =>
            j.kind === 'avatar' && (j.status === 'running' || j.status === 'paused'));
        if (running) {
            sendJson(res, {
                code: 200,
                data: {
                    jobId: running.id,
                    total: running.progress.total,
                    reused: true,
                    message: '上一次写入还没结束，先继续或终止它',
                },
            });
            return;
        }

        const rows: GrabRow[] = normalizedItems.map(({ item: i, relDir }) => ({
            kind: 'person',
            writeRel: `${relDir}/avatar.jpg`,
            query: i.name || relDir.split('/').filter(Boolean).pop() || '',
            name: i.name,
            coverUrl: i.avatarUrl,
            title: null,
            hitSite: null,
            status: 'ok',
            message: '',
            source: { kind: 'remote', url: i.avatarUrl },
        }));

        const job = createJob<ApplyRow>('avatar', rows.length);
        void runApply(body.serial, rows, job, dataDir, undefined, deps.scanAndCache);
        sendJson(res, { code: 200, data: { jobId: job.id, total: rows.length } });
    }

    /**
     * 「补全影片资料」：扫已识别番号、但库里资料不全的作品，抓站落库。
     *
     * ⚠️ 这条任务**不写盘**（`/assistant/apply` 也不收 metadata job）——
     * 用户要的是"把资料补上"，不是"把我的封面和文件名改一遍"。
     */
    async function startMetadata(
        body: { serial?: string; relPath?: string; targets?: ScanTarget[]; siteIds?: string[] },
        res: http.ServerResponse,
    ) {
        if (!body.serial) {
            sendJson(res, { code: 400, error: '缺少 serial' });
            return;
        }
        const targets = body.targets?.length
            ? body.targets
            : (await scanMissingMetadata(body.serial, body.relPath || '')).targets;
        if (!targets.length) {
            sendJson(res, { code: 200, data: { jobId: null, total: 0, message: '没有需要补资料的作品（都已齐或认不出番号）' } });
            return;
        }
        // 补资料只有一个数据源（javdb，见 metadataSources 的注释）。
        // `body.siteIds` 从此是历史参数 —— 留着是为了旧调用不报错，值一律忽略。
        const httpConflict = findLiveJobByKinds(['metadata-http']);
        if (httpConflict) {
            sendJson(
                res,
                {
                    code: 409,
                    error: 'HTTP 补资料任务正在运行或暂停中，请先处理后再启动',
                    kind: 'job-conflict',
                    jobId: httpConflict.id,
                },
                409,
            );
            return;
        }
        const running = listJobs().find(j =>
            j.kind === 'metadata' && (j.status === 'running' || j.status === 'paused'));
        if (running) {
            sendJson(res, {
                code: 200,
                data: {
                    jobId: running.id,
                    total: running.progress.total,
                    reused: true,
                    message: running.status === 'paused' ? '这个任务正暂停着，先继续或终止它' : '已接上正在跑的那个补资料任务',
                },
            });
            return;
        }

        const job = createJob<GrabRow>('metadata', targets.length);
        void runGrab(targets, metadataSources(), job, dataDir, {
            mode: 'metadata',
        });
        sendJson(res, { code: 200, data: { jobId: job.id, total: targets.length } });
    }

    /**
     * HTTP-First 补全影片资料（DB-First + 可中断断点恢复 + 墓碑过滤）。
     * 全局单飞互斥在所有 await 之后、同步 createJob 之前原子执行。
     */
    async function startMetadataHttp(
        body: {
            serial?: string;
            relPath?: string;
            targets?: ScanTarget[];
            retryFailed?: boolean;
            retryTombstones?: boolean;
            includePartial?: boolean;
            includeBareVideo?: boolean;
            resumeJobId?: string;
            providers?: string[];
        },
        res: http.ServerResponse,
    ) {
        if (body.providers !== undefined) {
            if (!Array.isArray(body.providers)) {
                sendJson(res, { code: 400, error: 'providers 必须是字符串数组' }, 400);
                return;
            }
            const knownIds = new Set([
                ...listScrapeProviders().map((p) => p.id),
                ...(deps.scrapeProviders ?? []).map((p) => p.id),
            ]);
            const unknownIds = body.providers
                .map((id) => (typeof id === 'string' ? id.trim() : ''))
                .filter((id) => !id || !knownIds.has(id));
            if (unknownIds.length) {
                sendJson(res, { code: 400, error: `未知抓取源：${unknownIds.join(', ') || '(空)'}` }, 400);
                return;
            }
        }
        if (body.resumeJobId) {
            const plan = prepareResumeMetadataHttp(body.resumeJobId);
            if (!plan) {
                sendJson(res, { code: 404, error: '找不到可恢复的中断任务' }, 404);
                return;
            }
            const conflict = findLiveJobByKinds(['metadata', 'metadata-http', 'grab', 'challenge']);
            if (conflict) {
                sendJson(
                    res,
                    {
                        code: 409,
                        error: '已有补资料、抓取或验证任务正在运行或暂停中，请先处理后再恢复',
                        kind: 'job-conflict',
                        jobId: conflict.id,
                    },
                    409,
                );
                return;
            }
            const job = await launchResumedMetadataHttpJob(plan, {
                providers: deps.scrapeProviders,
                runnerDeps: deps.scrapeRunnerDeps,
                dataDir,
            });
            sendJson(res, {
                code: 200,
                data: {
                    jobId: job.id,
                    total: plan.dbJob.total,
                    message: '已从断点恢复任务',
                },
            });
            return;
        }

        const serial = (body.serial || '').trim() || (body.targets?.length ? 'manual' : '');
        if (!serial) {
            sendJson(res, { code: 400, error: '缺少 serial' });
            return;
        }

        const prepared = await prepareMetadataHttpTargets({
            serial,
            relPath: body.relPath || '',
            targets: body.targets as MetadataHttpTarget[] | undefined,
            retryFailed: Boolean(body.retryFailed),
            retryTombstones: Boolean(body.retryTombstones),
            includePartial: Boolean(body.includePartial),
            includeBareVideo: body.includeBareVideo ?? serial === '__all__',
        });

        if (!prepared.targets.length) {
            sendJson(res, {
                code: 200,
                data: {
                    jobId: null,
                    total: 0,
                    skippedCount: prepared.skippedCount,
                    message:
                        prepared.message ||
                        '没有需要补资料的作品（都已齐或认不出番号）',
                },
            });
            return;
        }

        // 所有 await 之后、同步 createJob 之前执行原子单飞互斥校验
        const conflict = findLiveJobByKinds(['metadata', 'metadata-http', 'grab', 'challenge']);
        if (conflict) {
            sendJson(
                res,
                {
                    code: 409,
                    error: '已有补资料、抓取或验证任务正在运行或暂停中，请先处理后再启动',
                    kind: 'job-conflict',
                    jobId: conflict.id,
                },
                409,
            );
            return;
        }

        const job = await launchFreshMetadataHttpJob({
            serial,
            dataDir,
            relPath: body.relPath || '',
            targets: prepared.targets,
            options: {
                retryFailed: Boolean(body.retryFailed),
                ...(body.retryTombstones ? { retryTombstones: true } : {}),
                includePartial: Boolean(body.includePartial),
                providers: body.providers,
            },
            providers: deps.scrapeProviders,
            runnerDeps: deps.scrapeRunnerDeps,
        });

        sendJson(res, {
            code: 200,
            data: {
                jobId: job.id,
                total: prepared.targets.length,
                ...(prepared.skippedCount ? { skippedCount: prepared.skippedCount } : {}),
                ...(prepared.message ? { message: prepared.message } : {}),
            },
        });
    }

    async function startActorProfileHttp(body: ActorProfileOptions, res: http.ServerResponse) {
        if (body.resumeJobId) {
            const plan = prepareResumeActorProfileJob(body.resumeJobId);
            if (!plan) {
                sendJson(res, { code: 404, error: '找不到可恢复的演员补资料中断任务' }, 404);
                return;
            }
            const conflict = findLiveJobByKinds(['actor-profile-http']);
            if (conflict) {
                sendJson(
                    res,
                    {
                        code: 409,
                        error: '演员补资料任务正在运行或暂停中，请先处理后再恢复',
                        kind: 'job-conflict',
                        jobId: conflict.id,
                    },
                    409,
                );
                return;
            }
            const job = await launchResumedActorProfileJob(plan, { deps: deps.actorJobDeps });
            sendJson(res, {
                code: 200,
                data: {
                    jobId: job.id,
                    total: plan.dbJob.total,
                    message: '已从断点恢复演员补资料任务',
                },
            });
            return;
        }

        const prepared = prepareActorProfileTargets(body);
        if (!prepared.targets.length) {
            sendJson(res, {
                code: 200,
                data: {
                    jobId: null,
                    total: 0,
                    skippedCount: prepared.skippedCount,
                    message: prepared.message || '没有需要补资料的演员',
                },
            });
            return;
        }

        const conflict = findLiveJobByKinds(['actor-profile-http']);
        if (conflict) {
            sendJson(
                res,
                {
                    code: 409,
                    error: '演员补资料任务正在运行或暂停中，请先处理后再启动',
                    kind: 'job-conflict',
                    jobId: conflict.id,
                },
                409,
            );
            return;
        }

        const job = await launchFreshActorProfileJob({
            targets: prepared.targets,
            options: body,
            deps: deps.actorJobDeps,
        });
        sendJson(res, {
            code: 200,
            data: {
                jobId: job.id,
                total: prepared.targets.length,
                skippedCount: prepared.skippedCount,
                ...(prepared.message ? { message: prepared.message } : {}),
            },
        });
    }

    /**
     * 批量补演员头像（「演员」页的显式动作）。
     * 结果只写 `library.sqlite` + `bin.sqlite`，**不碰移动硬盘**；创建逻辑在
     * `actorMatch.startAvatarFillJob`（与 `/library/actors/avatars/fill` 共用一份）。
     */
    async function startAvatarFill(body: { actorIds?: string[] }, res: http.ServerResponse) {
        sendJson(res, { code: 200, data: await startAvatarFillJob(body.actorIds ?? [], dataDir) });
    }

    async function startChallenge(body: { url?: string; siteId?: string }, res: http.ServerResponse) {
        const running = listJobs().find(j => j.kind === 'challenge' && j.status === 'running');
        if (running) {
            sendJson(res, { code: 409, error: '已经有一个验证窗口开着', jobId: running.id });
            return;
        }

        let url = body.url || '';
        if (!url && body.siteId) {
            const rule = (await loadRules(dataDir)).find(r => r.id === body.siteId);
            if (!rule) {
                sendJson(res, { code: 404, error: `未知站点：${body.siteId}` });
                return;
            }
            // cf_clearance 是**按主机**发的，所以拿站点根地址去挑战就够了
            try {
                url = `${new URL(expandUrl(rule.detailUrl, '')).origin}/`;
            } catch {
                url = '';
            }
        }
        if (!url) {
            sendJson(res, { code: 400, error: '缺少 url 或 siteId' });
            return;
        }

        const httpConflict = findLiveJobByKinds(['metadata-http']);
        if (httpConflict) {
            sendJson(
                res,
                {
                    code: 409,
                    error: 'HTTP 补资料任务正在运行或暂停中，请先处理后再发起验证',
                    kind: 'job-conflict',
                    jobId: httpConflict.id,
                },
                409,
            );
            return;
        }

        const job = createJob<unknown>('challenge', 1);
        void runChallenge(url, job);
        sendJson(res, { code: 200, data: { jobId: job.id, url } });
    }

    async function runChallenge(url: string, job: Job) {
        try {
            bumpProgress(job, { current: '等待你在弹出的窗口里完成验证…' });
            const r = await passChallenge(url, job.controller.signal);
            if (r.ok) {
                bumpProgress(job, { processed: 1, hits: 1 });
                finishJob(job, 'done', '验证已通过，之后的抓取会自动复用');
            } else if (r.timeout) {
                finishJob(job, 'error', '等太久还没通过，可以再试一次');
            } else {
                finishJob(job, 'cancelled', '验证窗口被关闭');
            }
        } catch (e) {
            finishJob(job, 'error', e instanceof Error ? e.message : String(e));
        }
    }

    function readJobs(req: ReqLike, res: http.ServerResponse) {
        const id = req.params?.get('id') || '';
        if (id) {
            const job = getJob(id);
            if (!job) {
                sendJson(res, { code: 404, error: '任务不存在或已被回收' }, 404);
                return;
            }
            sendJson(res, { code: 200, data: { job: snapshotJob(job) } });
            return;
        }
        sendJson(res, { code: 200, data: { jobs: listJobs().map(snapshotJob) } });
    }

    const SCRAPE_JOB_KINDS = new Set<AssistantJobKind>(['metadata-http', 'actor-profile-http']);

    function removeJob(req: ReqLike, res: http.ServerResponse) {
        const id = req.params?.get('id') || '';
        if (!id) {
            sendJson(res, { code: 400, error: '缺少 id' });
            return;
        }
        const curJob = getJob(id);
        const cancelled = cancelJob(id);
        if (cancelled && curJob && SCRAPE_JOB_KINDS.has(curJob.kind)) {
            const now = Date.now();
            void updateScrapeJob(id, { status: 'cancelled', endedAt: now }).catch((err) => {
                recordScrapePersistFailure(curJob, 'cancelJob', err);
            });
            if (!curJob.cancelEventEmitted) {
                curJob.cancelEventEmitted = true;
                const ev = { ts: now, level: 'info' as const, scope: 'job' as const, action: 'job_cancelled' };
                pushJobEvent(curJob, ev);
                void appendScrapeEventsBatch([{ ...ev, jobId: id }]).catch((err) => {
                    recordScrapePersistFailure(curJob, 'appendCancelEvent', err);
                });
            }
        }
        sendJson(res, { code: 200, data: { cancelled } });
    }

    /**
     * 暂停 / 继续。`POST /assistant/jobs?id=<jobId>&act=pause|resume`。
     * 与「终止」（DELETE）分开：暂停不 abort、不丢结果，继续就从原地接着跑。
     */
    function controlJob(req: ReqLike, res: http.ServerResponse) {
        const id = req.params?.get('id') || '';
        const act = req.params?.get('act') || '';
        if (!id) {
            sendJson(res, { code: 400, error: '缺少 id' });
            return;
        }
        if (act !== 'pause' && act !== 'resume') {
            sendJson(res, { code: 400, error: `未知操作：${act || '(空)'}` });
            return;
        }
        if (act === 'resume' && isLoginWindowOpen() && getJob(id)?.kind === 'metadata-http') {
            focusLoginWindow();
            sendJson(
                res,
                {
                    code: 409,
                    error: '请先在弹出的登录窗口完成 JavDB 登录',
                    kind: 'login-window-open',
                },
                409,
            );
            return;
        }
        const ok = act === 'pause' ? pauseJob(id) : resumeJob(id);
        const curJob = getJob(id);
        if (ok && curJob && SCRAPE_JOB_KINDS.has(curJob.kind)) {
            if (act === 'resume' && curJob.kind === 'metadata-http') {
                resetLoginWallTracker(id);
            }
            void updateScrapeJob(id, {
                status: curJob.status,
                ...(act === 'resume' ? { message: null } : {}),
            }).catch((err) => {
                recordScrapePersistFailure(curJob, `controlJob:${act}`, err);
            });
            const ev = {
                ts: Date.now(),
                level: 'info' as const,
                scope: 'job' as const,
                action: act === 'pause' ? 'job_paused' : 'job_resumed',
            };
            pushJobEvent(curJob, ev);
            void appendScrapeEventsBatch([{ ...ev, jobId: id }]).catch((err) => {
                recordScrapePersistFailure(curJob, `appendControlEvent:${act}`, err);
            });
        }
        // ok=false 表示它在你看这一眼的工夫已经换了状态（跑完了 / 没在跑）——
        // 不是错误，但必须如实回给前端，否则按钮会一直显示"暂停中"。
        sendJson(res, { code: 200, data: { ok, status: curJob?.status ?? '' } });
    }

    /**
     * 深度重扫（**零抽帧**，用户 2026-09-25 拍板）：把 apply.log 里写过的层用
     * **纯 readdir+stat 的实时清单**替换掉缓存里的旧貌，再跑同一套"找没封面"规则。
     * 不生成缩略图、不抽帧、**不写缓存** —— 缓存永远只由 scanAndCache 这一条入口管。
     * 盘不在线时 refreshed=0，结果退化为普通缓存扫描。
     */
    async function deepScan(req: ReqLike, res: http.ServerResponse) {
        const body = (req.body || {}) as { serial?: string; relPath?: string };
        if (!body.serial) {
            sendJson(res, { code: 400, error: '缺少 serial（盘序列号，见 /getDisks）' });
            return;
        }
        const dirs = await readWrittenDirs(dataDir, body.serial);
        const result = await deepScanMissingCovers(body.serial, body.relPath || '', dirs);
        sendJson(res, { code: 200, data: result });
    }

    /**
     * 封面 / 头像预览代理（GET，`?url=`）：渲染层直接 <img> 外站图片会被防盗链拦
     * （真机 2026-09-25），而写盘走的是带 session 的 Chromium 下载 —— 预览改走
     * **同一条通道**，预览能显示的就一定能写入，所见即所得。
     *
     * ⚠️ 2026-11-10：这里原先把上游字节**原样**回给浏览器 —— HTTP 200 的 HTML 错误页、
     *    0 字节、改后缀的假图都会变成碎图图标，而卡片还在说"已抓到"。
     *    现在与抓取、写盘共用 `getVerifiedCover()` 这一个判据：只回**已解码成真 JPEG**
     *    的字节，取不到就明确报错（前端 `<img @error>` 把卡标成"封面取不到"）。
     *    验证过的字节按 URL 缓存在 coverImage 里 ⇒ 抓取验过一次，这里 0 网络开销。
     *
     * `previewCache` = 这个出口自己的短命缓存：同一张卡反复重渲染（换屏 / 逐字过滤）
     * 时不重复走一遍下载+解码。它与 `coverImage` 里那份已验字节缓存刻意分开 ——
     * 那边是"抓取验过的、要给写盘复用"的语义，这边只是"刚给浏览器发过"。
     */
    const previewCache = new CappedPreviewCache(64 * 1024 * 1024, 500);

    async function preview(req: ReqLike, res: http.ServerResponse) {
        const raw = req.params?.get('url') || '';
        if (!isUsableCoverUrl(raw)) {
            sendJson(res, { code: 400, error: 'url 不合法（只收公网 http/https 绝对地址）' }, 400);
            return;
        }

        const cached = previewCache.get(raw);
        if (cached?.buf?.length) {
            res.writeHead(200, { 'Content-Type': cached.type || 'image/jpeg', 'Content-Length': cached.buf.length });
            res.end(cached.buf);
            return;
        }

        const timeout = AbortSignal.timeout(20_000);
        const onClose = abortOnClose(res);
        const merged = combineSignals(timeout, onClose);
        try {
            const cover = await getVerifiedCover(raw, merged.signal);
            if (res.writableEnded) return;
            if (!cover.ok) {
                sendJson(res, { code: 404, error: cover.why }, 404);
                return;
            }
            const jpg = cover.jpg!;
            previewCache.set(raw, { buf: jpg, type: 'image/jpeg' });
            res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': jpg.length });
            res.end(jpg);
        } catch {
            if (!res.writableEnded) sendJson(res, { code: 502, error: '预览图下载失败' }, 502);
        } finally {
            merged.dispose();
        }
    }

    async function avatarIndexStatus(_req: ReqLike, res: http.ServerResponse) {
        const index = await ensureGfriendsIndex(dataDir, false);
        sendJson(res, {
            code: 200,
            data: {
                updatedAt: index.updatedAt,
                actorCount: Object.keys(index.actors || {}).length,
            },
        });
    }

    async function avatarIndexUpdate(_req: ReqLike, res: http.ServerResponse) {
        const index = await ensureGfriendsIndex(dataDir, true);
        sendJson(res, {
            code: 200,
            data: {
                updatedAt: index.updatedAt,
                actorCount: Object.keys(index.actors || {}).length,
            },
        });
    }

    async function avatarScan(req: ReqLike, res: http.ServerResponse) {
        const { serial, relPath } = (req.body || {}) as { serial?: unknown; relPath?: unknown };
        if (typeof serial !== 'string' || !serial.trim()) {
            sendJson(res, { code: 400, error: '缺少 serial' }, 400);
            return;
        }
        const candidates = await scanActorFolders(serial.trim(), typeof relPath === 'string' ? relPath : '');
        sendJson(res, { code: 200, data: { candidates } });
    }

    /**
     * 演员头像检索。
     *
     * ⚠️ 来源顺序（已知主页 → 站点搜索 → Gfriends）收在 `actorMatch.ts` 一处，
     * 这里只管协议与错误兜底。
     */
    async function avatarMatch(req: ReqLike, res: http.ServerResponse) {
        const { name, source, actorId } = (req.body || {}) as { name?: unknown; source?: unknown; actorId?: unknown };
        if (typeof name !== 'string' || !name.trim()) {
            sendJson(res, { code: 400, error: '缺少 name' }, 400);
            return;
        }
        const rules = await loadRules(dataDir);
        const hit = await matchActorAvatar({
            name: name.trim(),
            actorId: typeof actorId === 'string' && actorId ? actorId : null,
            dataDir,
            rules,
            // `source === 'gfriends'` = 用户点名只查本地索引（UI 上那两档来源开关）
            onlySource: source === 'gfriends' ? 'gfriends' : null,
        });
        if (!hit) {
            sendJson(res, { code: 200, data: { matched: false } });
            return;
        }
        sendJson(res, {
            code: 200,
            data: {
                matched: true,
                matchedName: hit.matchedName,
                avatarUrl: hit.avatarUrl,
                source: hit.source,
            },
        });
    }

    /** 补全资料的目标清单（零读盘：只读缓存 + 领域库，支持单盘 / __all__ / manual） */
    async function metadataScan(req: ReqLike, res: http.ServerResponse) {
        const body = (req.body || {}) as {
            serial?: string;
            relPath?: string;
            includePartial?: boolean;
            includeFull?: boolean;
            includeBareVideo?: boolean;
            queries?: string[];
        };
        if (!body.serial) {
            sendJson(res, { code: 400, error: '缺少 serial（盘序列号，见 /getDisks）' });
            return;
        }
        const result = await scanMissingMetadata(body.serial, body.relPath || '', {
            includePartial: Boolean(body.includePartial),
            includeFull: Boolean(body.includeFull),
            includeBareVideo: body.includeBareVideo,
            queries: Array.isArray(body.queries) ? body.queries : undefined,
        });
        sendJson(res, { code: 200, data: result });
    }

    async function readScrapeItems(req: ReqLike, res: http.ServerResponse) {
        const jobId = (req.params?.get('jobId') || '').trim();
        if (!jobId) {
            sendJson(res, { code: 400, error: '缺少 jobId' }, 400);
            return;
        }
        const items = listScrapeJobItems(jobId);
        const job = getScrapeJob(jobId);
        if (items.length && (!job || job.kind === 'metadata-http')) {
            const keys = [...new Set(items.map((it) => it.workKey).filter(Boolean))];
            if (keys.length) {
                await ensureLocationsReady();
                const locations = listLocationsFor(keys);
                const mediaMap = await resolveWorkMediaFromCache(keys, locations, new Map<string, string>());
                sendJson(res, {
                    code: 200,
                    data: {
                        items: items.map((it) => {
                            const media = it.workKey ? mediaMap.get(it.workKey) : undefined;
                            return {
                                ...it,
                                coverThumb: media?.coverThumb ?? null,
                                coverPreview: media?.coverPreview ?? null,
                            };
                        }),
                    },
                });
                return;
            }
        }
        sendJson(res, { code: 200, data: { items } });
    }

    function readScrapeArchive(req: ReqLike, res: http.ServerResponse) {
        const workKey = (req.params?.get('workKey') || '').trim();
        if (!workKey) {
            sendJson(res, { code: 400, error: '缺少 workKey' }, 400);
            return;
        }
        const providerId = (req.params?.get('providerId') || '').trim();
        const archive = getScrapeArchive(workKey, providerId || undefined);
        sendJson(res, { code: 200, data: { archive } });
    }

    function actorProfileScan(req: ReqLike, res: http.ServerResponse) {
        const body = (req.body || {}) as {
            includeHidden?: boolean;
            includeDone?: boolean;
            includeTombstone?: boolean;
            minWorks?: number;
            missingFields?: string[];
        };
        const result = listActorProfileCandidates({
            includeHidden: Boolean(body.includeHidden),
            includeDone: Boolean(body.includeDone),
            includeTombstone: Boolean(body.includeTombstone),
            ...(typeof body.minWorks === 'number' ? { minWorks: body.minWorks } : {}),
            ...(Array.isArray(body.missingFields) ? { missingFields: body.missingFields } : {}),
        });
        sendJson(res, { code: 200, data: result });
    }

    function actorProfilePending(_req: ReqLike, res: http.ServerResponse) {
        const items = listPendingActorProfiles();
        sendJson(res, { code: 200, data: { items } });
    }

    async function actorProfileOverride(req: ReqLike, res: http.ServerResponse) {
        const body = (req.body || {}) as ActorProfileOverrideRequest;
        const out = await upsertActorProfileOverride(body);
        if (!out.ok) {
            const status = out.reason === 'notfound' ? 404 : 400;
            sendJson(res, { code: status, error: out.message }, status);
            return;
        }
        sendJson(res, { code: 200, data: { override: out.override } });
    }

    function readScrapeJobs(req: ReqLike, res: http.ServerResponse) {
        const rawStatuses = (req.params?.get('statuses') || '').trim();
        const rawKind = (req.params?.get('kind') || '').trim();
        const rawLimit = Number(req.params?.get('limit') || 0);
        const statuses = rawStatuses
            ? (rawStatuses
                  .split(',')
                  .map((s) => s.trim())
                  .filter(Boolean) as ScrapeJobStatus[])
            : undefined;
        const kinds = rawKind
            ? (rawKind
                  .split(',')
                  .map((s) => s.trim())
                  .filter(Boolean) as AssistantJobKind[])
            : undefined;
        const jobs = listScrapeJobs({
            ...(statuses?.length ? { statuses } : {}),
            ...(kinds?.length ? { kind: kinds.length === 1 ? kinds[0] : kinds } : {}),
            ...(Number.isFinite(rawLimit) && rawLimit > 0 ? { limit: rawLimit } : {}),
        });
        sendJson(res, { code: 200, data: { jobs } });
    }

    function readScrapeEvents(req: ReqLike, res: http.ServerResponse) {
        const jobId = (req.params?.get('jobId') || '').trim();
        if (!jobId) {
            sendJson(res, { code: 400, error: '缺少 jobId' }, 400);
            return;
        }
        const afterEventId = Number(req.params?.get('afterEventId') || 0);
        const limit = Number(req.params?.get('limit') || 200);
        const data = listScrapeEvents(jobId, {
            afterEventId: Number.isFinite(afterEventId) && afterEventId > 0 ? afterEventId : 0,
            limit: Number.isFinite(limit) && limit > 0 ? limit : 200,
        });
        sendJson(res, { code: 200, data });
    }

    function parseJobIds(body: unknown): string[] {
        const rawIds = (body as { jobIds?: unknown } | undefined)?.jobIds;
        return Array.isArray(rawIds)
            ? [...new Set(rawIds.map((x) => (typeof x === 'string' ? x.trim() : '')).filter(Boolean))]
            : [];
    }

    async function removeScrapeJobs(req: ReqLike, res: http.ServerResponse) {
        const jobIds = parseJobIds(req.body);
        if (!jobIds.length) {
            sendJson(res, { code: 400, error: '请选择至少一条要删除的任务记录' }, 400);
            return;
        }

        for (const id of jobIds) {
            const isActive = [getJob(id)?.status, getScrapeJob(id)?.status].some(
                (s) => s === 'running' || s === 'paused',
            );
            if (isActive) {
                sendJson(
                    res,
                    { code: 409, error: '进行中或暂停中的任务无法删除，请先终止后再删', kind: 'job-conflict', jobId: id },
                    409,
                );
                return;
            }
        }

        const result = await softDeleteScrapeJobs(jobIds);
        sendJson(res, { code: 200, data: result });
    }

    async function undoRemoveScrapeJobs(req: ReqLike, res: http.ServerResponse) {
        const jobIds = parseJobIds(req.body);
        if (!jobIds.length) {
            sendJson(res, { code: 400, error: '缺少要恢复的任务 ID' }, 400);
            return;
        }
        const result = await restoreScrapeJobs(jobIds);
        sendJson(res, { code: 200, data: result });
    }

    return [
        ['GET', '/assistant/rules', listRules],
        ['POST', '/assistant/rules', upsertRule],
        ['DELETE', '/assistant/rules', removeRule],
        ['POST', '/assistant/rules/reorder', reorderRuleList],
        ['POST', '/assistant/rules/challenge', challengeRule],
        ['POST', '/assistant/rules/clear-session', clearRuleSession],
        ['POST', '/assistant/dryrun', dryRun],
        ['POST', '/assistant/scan', scan],
        ['POST', '/assistant/openPage', openPage],
        ['POST', '/assistant/windowUrl', windowUrl],
        ['POST', '/assistant/pick', pickImage],
        ['POST', '/assistant/record', recordActions],
        ['POST', '/assistant/takeover', takeoverRule],
        ['POST', '/assistant/faces', faces],
        // 这是**专用端点**，不走 startJob 的 kind 分发 —— /assistant/jobs 才需要 kind。
        ['POST', '/assistant/apply', (req, res) => startApply(req.body || {}, res)],
        ['POST', '/assistant/rebuild', deepScan],
        ['POST', '/assistant/frames', frameIndex],
        ['GET', '/assistant/frame', framePreview],
        ['POST', '/assistant/frames/inventory', (req, res) => frameInventory(req, res, false)],
        ['POST', '/assistant/frames/verify', (req, res) => frameInventory(req, res, true)],
        ['POST', '/assistant/frames/purge', framePurge],
        ['GET', '/assistant/preview', preview],
        ['GET', '/assistant/avatar/index-status', avatarIndexStatus],
        ['POST', '/assistant/avatar/index-update', avatarIndexUpdate],
        ['POST', '/assistant/avatar/scan', avatarScan],
        ['POST', '/assistant/avatar/match', avatarMatch],
        ['POST', '/assistant/metadata/scan', metadataScan],
        ['POST', '/assistant/actors/profile/scan', actorProfileScan],
        ['GET', '/assistant/actors/profile/pending', actorProfilePending],
        ['POST', '/assistant/actors/profile/override', actorProfileOverride],
        ['GET', '/assistant/scrape/jobs', readScrapeJobs],
        ['POST', '/assistant/scrape/jobs/delete', removeScrapeJobs],
        ['POST', '/assistant/scrape/jobs/restore', undoRemoveScrapeJobs],
        ['GET', '/assistant/scrape/items', readScrapeItems],
        ['GET', '/assistant/scrape/events', readScrapeEvents],
        ['GET', '/assistant/scrape/archive', readScrapeArchive],
        // 带 act 的 POST = 暂停/继续（与"起任务"共用路径，靠 query 区分）
        ['POST', '/assistant/jobs', (req, res) => (req.params?.get('act') ? controlJob(req, res) : startJob(req, res))],
        ['GET', '/assistant/jobs', readJobs],
        ['DELETE', '/assistant/jobs', removeJob],
    ];
}
