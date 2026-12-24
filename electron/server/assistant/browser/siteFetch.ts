/**
 * 管理助手 · 隐藏窗口抓取层
 * ===========================================================================
 * 对应 PRD D1 / D12，以及 S1 spike 实测结论：
 *   - 抓取全程留在 **Chromium 网络栈**（隐藏 BrowserWindow）。cf_clearance 与
 *     IP+UA+TLS 三绑定，不能取出来交给 Node fetch（会失效）。
 *   - webPreferences 严格按 D12：nodeIntegration:false / contextIsolation:true /
 *     sandbox:true ＋ 真实 Chrome UA（不暴露 Electron 指纹）。
 *   - partition:'persist:assistant'：CF 过的 session 落盘，跨请求/跨重启复用。
 *   - 不能只等 did-finish-load（CF 挑战页会先完成）→ 轮询「非挑战页 + 目标内容」。
 *   - Phase 1 采用**一次一窗、用完即毁**：天然规避 D12 的窗口生命周期冲突
 *     （session 靠 partition 持久化，不依赖窗口常驻）。Phase 2 若要复用单例窗，
 *     必须同时在主窗关闭时 destroy 之。
 *
 * Phase 2 增补：
 *   - `signal` 取消：监听 abort 直接 destroy 窗口 —— **立刻**停，不用等超时。
 *   - `passChallenge`：人工过验证。CF 的交互式挑战（Turnstile）机器过不去，
 *     只能给用户开一个**可见窗**让他自己点。过完 cookie 落在同一个 partition，
 *     后续隐藏窗自动复用 —— 这就是 S1 里 javdock "靠 1 次人工过即通过" 的机制化。
 *   - 窗口登记进 `queue.ts` 的登记处：主窗关闭时一起销毁，否则 `window-all-closed`
 *     永远不触发（应用退不掉）。
 */
import { BrowserWindow, session, type Session } from 'electron';
import { ASSISTANT_PARTITION, ensureScrapeProxyApplied } from '../../services/proxyConfig';
import {
    CHALLENGE_TIMEOUT,
    FATAL_NAV_ERRORS,
    formatChallengeDiagnostic,
    isChallengePassReady,
    LAZY_NUDGE_AT,
    LAZY_SCROLL_SCRIPT,
    NAV_TIMEOUT,
    POLL_INTERVAL,
    POLL_TIMEOUT,
    REQUIRED_CHALLENGE_PASS_STREAK,
    siblingOriginsOf,
    SNAPSHOT_SCRIPT,
    WAF_DETECT,
    WAF_GIVE_UP_MS,
    WAF_INTERACTIVE_GIVE_UP_MS,
    WAF_STATUS,
    type ChallengeResult,
    type FetchResult,
    type PageSnapshot,
    type WafProbeState,
} from './challengeState';
import { attachPopupGuide, guardPopupClose, popupWindowOptions, type PopupCloseGuard } from './popupGuide';
import { sleep, trackWindow, untrackWindow } from './queue';
import {
    clearRealChromeSiteCookies,
    extractViaRealChrome,
    isRealChromeAvailable,
    isRealChromeEnabledForUrl,
    passChallengeViaRealChrome,
} from './realChrome';

export {
    FATAL_NAV_ERRORS,
    LAZY_SCROLL_SCRIPT,
    NAV_TIMEOUT,
    POLL_INTERVAL,
    POLL_TIMEOUT,
    SNAPSHOT_SCRIPT,
    WAF_DETECT,
    WAF_GIVE_UP_MS,
    WAF_INTERACTIVE_GIVE_UP_MS,
    WAF_STATUS,
    type ChallengeResult,
    type FetchResult,
    type PageSnapshot,
};

export const PARTITION = ASSISTANT_PARTITION;
const CHROME_VER = process.versions.chrome || '144.0.0.0';
export const CHROME_UA =
    `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ` +
    `(KHTML, like Gecko) Chrome/${CHROME_VER} Safari/537.36`;

let sessionUaApplied = false;

/**
 * 统一 window 与 session 级 UA（避免 Worker/ServiceWorker 漏出 Electron 标记）。
 * ⚠️ 不改写 `navigator.webdriver`：Electron 默认已是继承态 `false`，与真实 Chrome 一致；
 * 强行 defineProperty 成 `undefined` 反而会制造反常的 own property。
 */
export function attachStealth(win: BrowserWindow): void {
    win.webContents.setUserAgent(CHROME_UA);
    if (!sessionUaApplied) {
        try {
            const ses = session.fromPartition(PARTITION);
            if (typeof ses?.setUserAgent === 'function') {
                ses.setUserAgent(CHROME_UA);
                sessionUaApplied = true;
            }
        } catch {
            // 某些环境/单测下 session 不可用时不阻断窗口启动
        }
    }
}

/** 清理指定域名（含 `www.` / 裸域兄弟域）在 Electron 与真实 Chrome 会话下的缓存与 Cookie */
export async function clearSiteSession(targetUrl: string): Promise<boolean> {
    try {
        const origins = siblingOriginsOf(targetUrl);
        if (!origins.length) return false;
        const ses = session.fromPartition(PARTITION);
        await Promise.all(origins.map((origin) => ses.clearStorageData({ origin })));
        await clearRealChromeSiteCookies(targetUrl);
        return true;
    } catch {
        return false;
    }
}

/**
 * **一个抓取目标（一张卡）的总预算**，2026-11-23 主人定：「一个任务长时间没反馈要超时，默认 45s」。
 *
 * 为什么必须是"总预算"而不是"导航 25s + 轮询 20s"：两者相加只是**一次**尝试的上限，
 * 而一张卡还要跨 2 次超时重试、跨 6 个站点 fallback、跨图片验证 ⇒ 实测能拖到几分钟，
 * 界面上就是"这五张卡一直不动"。预算从**领取这张卡**那一刻开始算，谁花都一样。
 *
 * ⚠️ 它不是"网络多快"的旋钮，是**放弃阈值**。调大只会让卡顿更久，除非确认某站
 * 正常加载真的超过 45 秒（先看底栏 `抓取中 x/y` 的推进节奏再动）。
 */
export const TARGET_BUDGET_MS = 45_000;
/** 单站抓取上限（防止第一个站点卡死而饿死后续备用站点） */
export const SITE_BUDGET_MS = 16_000;

/**
 * 盯主框架加载失败。返回一个 getter：非 null ⇒ 这一页注定打不开。
 * 只在**主框架**上判定（子 iframe / 广告域失败是常态，判它会误伤正常页面）。
 */
export function watchNavFailure(win: BrowserWindow): () => { code: number; desc: string } | null {
    let failed: { code: number; desc: string } | null = null;
    win.webContents.on('did-fail-load', (_e, code, desc, _url, isMainFrame) => {
        if (isMainFrame && FATAL_NAV_ERRORS.has(code)) failed = { code, desc };
    });
    return () => failed;
}

/**
 * 抓取窗里**不需要**的资源类型。
 *
 * ⚠️ **不许拦 `image`**（2026-11-14 凌晨踩到的回退）：封面站的图片基本都走懒加载
 * （`<img src="占位.jpg" data-src="真图.jpg">`），而 `rawSrc` 的取值顺序是
 * `src || data-src || …` —— 图片一旦被拦、懒加载脚本不替换，`src` 就永远停在占位图，
 * 抽出来的是占位地址 ⇒ `getVerifiedCover` 验不过 ⇒ 换下一站 ⇒ 每条卡满 20 秒才超时。
 * 表现就是"前 5 个任务一直不动"。拦图片省下的带宽不值得用这个换。
 *
 * 留下的这几类都是**与 DOM 属性无关**的：字体不下、媒体不播、beacon 不发，
 * 抽出来的字段一个都不会少，`load` 也能早一点触发。
 */
const SKIP_RESOURCE_TYPES = new Set(['font', 'media', 'ping', 'cspReport']);

/**
 * 正在抓取的窗口（`webContents.id`）。
 *
 * ⚠️ `session.webRequest.onBeforeRequest` **整个 session 只有一个**监听器（后装的覆盖先装的），
 * 而所有抓取窗共用 `persist:assistant` ⇒ 不能"每个窗口装一个"，只能装一次 + 按 id 白名单生效。
 * 白名单同时保证主界面、人工验证窗一张图都不会被误拦。
 */
const fetchWindowIds = new Set<number>();
let requestBlockerInstalled = false;

function ensureRequestBlocker(ses: Session): void {
    if (requestBlockerInstalled) return;
    requestBlockerInstalled = true;
    ses.webRequest.onBeforeRequest((details, callback) => {
        // `webContentsId` 在少数请求（如 worker 内部发起的）上是 undefined ⇒ 一律放过
        const wid = details.webContentsId;
        if (wid === undefined || !fetchWindowIds.has(wid)) {
            callback({ cancel: false });
            return;
        }
        callback({ cancel: SKIP_RESOURCE_TYPES.has(details.resourceType) });
    });
}

/**
 * 懒加载触发补救：滚到底 → 滚回顶，各一次（`tries` 从 1 开始数，只在抽不到时调用）。
 * 隐藏抓取窗不滚动会导致首屏外图片不进视口、`IntersectionObserver` 不触发；
 * 分两拍（中间隔 `POLL_INTERVAL`）是为了给懒加载回调留出执行窗口。
 * 失败（页面正在跳转 / 窗口已销毁）直接咽掉 —— 它只是补救，不是必经步骤。
 */
export async function lazyNudge(win: BrowserWindow, tries: number): Promise<void> {
    if (tries !== LAZY_NUDGE_AT && tries !== LAZY_NUDGE_AT + 1) return;
    try {
        await win.webContents.executeJavaScript(LAZY_SCROLL_SCRIPT);
    } catch {
        /* ignore */
    }
}

/** 旧名保留给"只关心 CF"的调用点（人工过验证）。判据是同一份，不要再抄第二份 */
export const CF_DETECT = WAF_DETECT;

/** 拍快照。窗口已销毁 / 页面正在跳转 → null（调用方按"没有证据"处理，不报错） */
export async function snapshotOf(win: BrowserWindow): Promise<PageSnapshot | null> {
    try {
        if (win.isDestroyed()) return null;
        const r = (await win.webContents.executeJavaScript(SNAPSHOT_SCRIPT)) as PageSnapshot | null;
        if (!r || typeof r.html !== 'string') return null;
        return { url: String(r.url || ''), title: String(r.title || ''), html: r.html };
    } catch {
        return null;
    }
}

/**
 * `_blank` 接管：**只**把**同源**的弹窗导航进当前窗，异源一律拦掉并记录日志。
 *
 * ⚠️ 为什么不能无条件接管：站点广告/统计脚本经常自己调 `window.open` —— 无条件 `loadURL`
 * 会把当前窗导航到广告页，后续动作与抽取全落错页面。
 * ⚠️ 为什么必须设：不设 handler 时 `window.open` 会创建**未登记**的新窗口 ⇒
 * `window-all-closed` 永不触发、应用退不掉。
 */
export function adoptSameOriginPopups(win: BrowserWindow): void {
    win.webContents.setWindowOpenHandler(({ url: target }) => {
        try {
            const cur = win.webContents.getURL();
            if (/^https?:/i.test(target) && cur && new URL(target).origin === new URL(cur).origin) {
                void win.loadURL(target);
            } else if (/^https?:/i.test(target)) {
                console.info(`[popup] blocked cross-origin window.open: ${target} (from ${cur})`);
            }
        } catch {
            /* ignore */
        }
        return { action: 'deny' };
    });
}

export interface RunExtractOptions<T = unknown> {
    /** 轮询总超时（毫秒）。只在**没给 `deadline`** 时生效 */
    timeoutMs?: number;
    /**
     * **绝对**截止时刻（`Date.now()` 口径）。给了就以它为准，导航、挑战等待、轮询全吃这一份预算
     * —— 调用方（grab）按"一张卡"算预算，这样跨站点 fallback 与重试加在一起也不会超。
     */
    deadline?: number;
    /** 取消信号；abort 会立刻销毁窗口 */
    signal?: AbortSignal;
    /** 判定抽取结果是否“已命中可退出轮询”（默认仅判 truthy；传它可避免空诊断对象提前退出） */
    isReady?: (data: T) => boolean;
    /**
     * 拍不拍失败现场快照（URL/标题/整页 HTML，最长 800KB）。
     *
     * 默认拍（试跑面板要靠它看"到底是挑战页还是选择器不对"）。
     * ⚠️ **批量抓取必须传 false**：`grab` 从不读 `snapshot`，而每次失败都序列化一份
     * 800KB HTML 是纯烧主进程 CPU —— 5 个并发窗口同时干这件事，界面就跟着卡
     * （2026-11-23 主人报"会卡顿"，这是一条实打实的来源）。
     */
    captureSnapshot?: boolean;
    /**
     * 把抓取窗**显示出来**（默认隐藏）。
     * 用户反馈「看不到页面访问的过程」⇒ 试跑时可以打开它，让流程看得见；
     * 窗口仍会在结束时自动销毁（不是给用户浏览用的那个，那个是 `openVisiblePage`）。
     */
    show?: boolean;
}

/**
 * 加载 url，轮询直到页面脱离 CF 挑战并成功执行 `script`（返回真值），或超时。
 * 窗口必被销毁，不会泄漏、也不会把应用钉在运行中。
 */
export async function runExtract<T>(
    url: string,
    script: string,
    opts: RunExtractOptions<T> = {},
): Promise<FetchResult<T>> {
    // 已经通过真实 Chrome/Edge 过验证的站点，继续走同一真实浏览器会话抓取，
    // 确保 TLS / Client Hints / Cookie / 代理出口完全一致，不跨环境搬运 Cookie。
    if (isRealChromeEnabledForUrl(url) && isRealChromeAvailable()) {
        return extractViaRealChrome<T>(url, script, opts);
    }

    const { timeoutMs = POLL_TIMEOUT, signal, captureSnapshot = true } = opts;
    /**
     * 整次尝试的硬截止。给了 `deadline` 就认它（导航也吃这份预算）。
     *
     * ⚠️ 没给的时候是 `NAV_TIMEOUT + timeoutMs`，**不是** `timeoutMs`：原来导航与轮询
     * 是两段独立计时（25s + 20s）。只写 `now + timeoutMs` 会让导航一口吃掉全部预算，
     * 试跑面板（不传 deadline）直接变成"一点开就超时"。
     */
    const deadline = opts.deadline ?? Date.now() + NAV_TIMEOUT + timeoutMs;

    await ensureScrapeProxyApplied();
    const win = new BrowserWindow({
        ...(opts.show ? popupWindowOptions('show') : {}),
        show: !!opts.show,
        width: 1_000,
        height: 720,
        autoHideMenuBar: true,
        webPreferences: {
            partition: PARTITION,
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
        },
    });
    trackWindow(win);
    let closeGuard: PopupCloseGuard | null = null;
    if (opts.show) {
        attachPopupGuide(win, 'show');
        closeGuard = guardPopupClose(win, 'show');
    }
    // 这个窗口进来的图片/字体/媒体一律不发（见 SKIP_RESOURCE_TYPES）。
    // 人工过验证窗**不登记**：那是给用户看的，页面得完整。
    const wid = win.webContents.id;
    fetchWindowIds.add(wid);
    ensureRequestBlocker(win.webContents.session);

    /**
     * 站点级**固定 cookie**：有些站的界面语言只认 cookie，URL 上的 `?locale=en` 会被
     * 已有 cookie 盖掉 —— 表现是"参数明明带了，返回的还是中文"（javdb 就是这样：
     * 搜索与详情 URL 都带 locale=en，时长仍旧返回「150 分鍾」）。
     * 所以加载前把 cookie 定死一次，这是 `locale=en` 唯一真正生效的地方。
     */
    const FIXED_COOKIES: Record<string, { name: string; value: string }[]> = {
        'javdb.com': [{ name: 'locale', value: 'en' }],
    };
    try {
        const host = new URL(url).host.replace(/^www\./, '');
        for (const c of FIXED_COOKIES[host] ?? []) {
            await win.webContents.session.cookies.set({ url, name: c.name, value: c.value });
        }
    } catch {
        /* URL 解析失败 / 设置失败都不阻断抓取：只是语言回到站点默认 */
    }

    // 取消 = 立刻销毁窗口。之后所有 webContents 调用都会抛，统一归到 'aborted'。
    const onAbort = () => {
        closeGuard?.allowClose();
        try {
            if (!win.isDestroyed()) win.destroy();
        } catch {
            /* ignore */
        }
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    const aborted: FetchResult<T> = { ok: false, cf: false, err: 'aborted' };

    try {
        if (signal?.aborted) return aborted;

        // 真实 Chrome UA + 反检测补丁：与内核版本对齐（D12）
        attachStealth(win);
        // 抓取窗也不跟随弹窗（同源才导航）—— 否则站点脚本的 window.open 会漏出未登记窗口
        adoptSameOriginPopups(win);
        /**
         * 等 **`load`**，不等 `dom-ready`。
         *
         * ⚠️ 2026-11-14 凌晨试过只等 `dom-ready`，当场回滚：封面站的图几乎都是懒加载
         * （`src` 先是占位图，脚本加载完才换成 `data-src` 里的真地址），而 `dom-ready` 太早 ——
         * 抽取脚本按 `src || data-src` 取值，于是抽到的是**占位地址** ⇒ 验证不过 ⇒ 换下一站 ⇒
         * 每条卡满 20 秒超时。症状就是"前面 5 个任务一直不动"。
         * 省下的那 2 秒，不值得用"抽不到 / 抽错图"去换。提速只能靠并发与限速（见 grab.ts）。
         *
         * ⚠️ 导航这一等也吃**同一份**预算（`deadline`）：原来它是独立计时 25 秒，于是
         * "导航 25s + 轮询 20s"叠出来 45 秒，再乘上重试与站点 fallback 就成了几分钟。
         */
        // 主框架真实 HTTP 状态：有些 WAF 直接回 403/429/503 空页，DOM 里连挑战特征都没有
        let httpStatus = 0;
        win.webContents.on('did-navigate', (_e, _u, code: number) => {
            if (code) httpStatus = code;
        });
        // 连不上（DNS / 掐连接 / SSL 握手失败）⇒ 注定打不开，别轮询到预算耗尽
        const navFailed = watchNavFailure(win);

        // 初始导航最多等 6 秒：避免被广告/统计脚本拖住 load 事件而吃掉整个站点预算，
        // 若主文档已就绪但外部资源卡住，6 秒后即进入轮询抽取（仍会等待真实图片或懒加载完成）。
        const initialNavWait = Math.min(6_000, NAV_TIMEOUT, Math.max(deadline - Date.now(), 0));
        await Promise.race([
            win.loadURL(url).catch(() => undefined),
            sleep(initialNavWait, signal).catch(() => undefined),
        ]);

        let lastCf = false;
        let lastInteractive = false;
        /** 连续被判定为挑战页的起点（0 = 当前不是挑战页）。见 `WAF_GIVE_UP_MS` */
        let wafSince = 0;
        let tries = 0;
        let lastData: T | undefined;
        while (Date.now() < deadline) {
            if (signal?.aborted || win.isDestroyed()) return aborted;

            /**
             * ⚠️ 主框架已经告诉我们"连不上"了，就别再抽。这是"报错了还在等"的唯一解：
             * 不做这一步，一个 SSL 握手被掐断的站点会被轮询到 45 秒预算耗尽，
             * 日志刷满屏、进度一动不动（2026-11-23 主人贴的就是这个）。
             */
            const failed = navFailed();
            if (failed) {
                try { win.webContents.stop(); } catch { /* 已停 */ }
                return {
                    ok: false, cf: WAF_STATUS.has(httpStatus),
                    err: WAF_STATUS.has(httpStatus) ? 'cloudflare' : 'net',
                    netErr: `${failed.desc}（${failed.code}）`,
                };
            }

            let cfInfo: { cf?: boolean; interactive?: boolean; login?: boolean } | undefined;
            try {
                cfInfo = (await win.webContents.executeJavaScript(WAF_DETECT)) as { cf?: boolean; interactive?: boolean; login?: boolean };
            } catch {
                await sleep(POLL_INTERVAL, signal);
                continue;
            }
            lastCf = !!cfInfo?.cf;
            lastInteractive = !!cfInfo?.interactive;
            wafSince = lastCf ? (wafSince || Date.now()) : 0;

            // ⚠️ 即使判定为挑战页也**先抽一次**：CF 判定可能误伤正常页面，而"抽得到"
            // 才是页面正常的最硬证据。抽不到，再按 cf 解释原因（它是解释，不是否决权）。
            let data: unknown;
            try {
                data = await win.webContents.executeJavaScript(script);
            } catch {
                await sleep(POLL_INTERVAL, signal);
                continue;
            }
            if (data !== undefined && data !== null) lastData = data as T;
            const ready = opts.isReady ? (data !== undefined && data !== null && opts.isReady(data as T)) : !!data;
            let curUrl = url;
            try { if (!win.isDestroyed()) curUrl = win.webContents.getURL() || url; } catch { /* ignore */ }
            if (ready) return { ok: true, cf: false, data: data as T, finalUrl: curUrl };

            /**
             * 抽不到 + 页面是登录页 ⇒ **立刻收工**，别等满预算。
             * 2026-11-30：javdb 未登录时搜索页 = `Sign in | JavDB`，脚本每轮 return null，
             * 硬跑到 48 秒才报"超时"，主人只能猜是被封还是没登录。这里直接给 `login`。
             * ⚠️ 只在"抽不到"之后才采信：正常页面也可能有登录入口，标题/路径才是可靠信号。
             */
            if (cfInfo?.login) {
                return {
                    ok: false, cf: false, err: 'login', httpStatus: httpStatus || undefined, finalUrl: curUrl,
                    data: lastData,
                    snapshot: captureSnapshot ? ((await snapshotOf(win)) ?? undefined) : undefined,
                };
            }

            // 主框架明确返回 HTTP 错误：
            // - 非 WAF 状态（如 404/410/500）：给 2 轮宽限（~1s，防止 SPA 假 404）后立刻快失败，不重试、不空等 45s
            // - WAF 状态（403/429/503）且 DOM 无自动挑战特征：2 轮后立刻判 blocked，不空等
            if (httpStatus >= 400 && !WAF_STATUS.has(httpStatus) && !lastCf && tries >= 1) {
                return {
                    ok: false, cf: false, err: 'http', httpStatus, finalUrl: curUrl, data: lastData,
                    snapshot: captureSnapshot ? ((await snapshotOf(win)) ?? undefined) : undefined,
                };
            }
            if (WAF_STATUS.has(httpStatus) && !lastCf && tries >= 1) {
                return {
                    ok: false, cf: true, err: 'cloudflare', httpStatus, finalUrl: curUrl, data: lastData,
                    snapshot: captureSnapshot ? ((await snapshotOf(win)) ?? undefined) : undefined,
                };
            }

            /**
             * 连续挑战页超时直接放弃：交互式 Turnstile 给 3 秒快速放弃，自动 JS 盾给 6.5 秒。
             */
            const wafBudget = lastInteractive ? WAF_INTERACTIVE_GIVE_UP_MS : WAF_GIVE_UP_MS;
            if (wafSince && Date.now() - wafSince >= wafBudget) break;
            // 抽不到：滚一下看看是不是懒加载还没触发。挑战页滚了也没用，跳过
            if (!lastCf) await lazyNudge(win, ++tries);
            else tries++;
            await sleep(POLL_INTERVAL, signal);
        }
        if (signal?.aborted || win.isDestroyed()) return aborted;
        let endUrl = url;
        try { if (!win.isDestroyed()) endUrl = win.webContents.getURL() || url; } catch { /* ignore */ }
        const blockedNow = lastCf || WAF_STATUS.has(httpStatus);
        if (blockedNow) {
            console.info(`[waf] electron blocked url=${endUrl} status=${httpStatus || 0}; use passChallenge/openPage to switch to real Chrome/Edge`);
        }
        const isHttpErr = !blockedNow && httpStatus >= 400;
        return {
            ok: false,
            cf: blockedNow,
            err: blockedNow ? 'cloudflare' : isHttpErr ? 'http' : 'timeout',
            httpStatus: httpStatus || undefined,
            finalUrl: endUrl,
            data: lastData,
            snapshot: captureSnapshot ? ((await snapshotOf(win)) ?? undefined) : undefined,
        };
    } catch {
        // 窗口被销毁 / sleep 被 abort 都落这里
        return signal?.aborted ? aborted : { ok: false, cf: false, err: 'timeout' };
    } finally {
        signal?.removeEventListener('abort', onAbort);
        untrackWindow(win);
        fetchWindowIds.delete(wid);
        closeGuard?.allowClose();
        try {
            if (!win.isDestroyed()) win.destroy();
        } catch {
            /* ignore */
        }
    }
}

/**
 * 人工过验证：
 * - 优先使用本机真实 Chrome/Edge（独立 profile + 跟随应用代理配置），过完后标记该站点
 *   后续抓取也走同一真实浏览器会话，彻底规避 Electron 环境不一致导致的循环；
 * - 若本机未安装 Chrome/Edge，则回退到 Electron 可见窗，并用连续稳定非挑战判定防止误关窗。
 */
export async function passChallenge(url: string, signal?: AbortSignal): Promise<ChallengeResult> {
    if (isRealChromeAvailable()) {
        return passChallengeViaRealChrome(url, signal);
    }

    await ensureScrapeProxyApplied();
    const win = new BrowserWindow({
        ...popupWindowOptions('challenge'),
        width: 1_000,
        height: 720,
        show: true,
        autoHideMenuBar: true,
        webPreferences: {
            partition: PARTITION,
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
        },
    });
    trackWindow(win);
    attachPopupGuide(win, 'challenge');
    const closeGuard = guardPopupClose(win, 'challenge');

    let abandoned = false;
    win.on('closed', () => {
        abandoned = true;
    });

    let httpStatus = 0;
    win.webContents.on('did-navigate', (_e, _u, code: number) => {
        if (code) httpStatus = code;
    });

    // 取消 = 关掉那个验证窗。用户点了"取消任务"还留着一个窗口杵在那儿会很怪。
    const onAbort = () => {
        closeGuard.allowClose();
        try {
            if (!win.isDestroyed()) win.destroy();
        } catch {
            /* ignore */
        }
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    const cookieNamesOf = async (target: string): Promise<string[]> => {
        try {
            const list = await win.webContents.session.cookies.get({ url: target });
            return list.map((c) => c.name).filter(Boolean);
        } catch {
            return [];
        }
    };

    try {
        attachStealth(win);
        adoptSameOriginPopups(win);
        await Promise.race([
            win.loadURL(url).catch(() => undefined),
            sleep(NAV_TIMEOUT, signal).catch(() => undefined),
        ]);

        const deadline = Date.now() + CHALLENGE_TIMEOUT;
        let passStreak = 0;
        let lastProbe: WafProbeState | null = null;
        while (Date.now() < deadline) {
            if (abandoned || win.isDestroyed() || signal?.aborted) {
                console.info(formatChallengeDiagnostic({
                    engine: 'electron',
                    outcome: 'abandoned',
                    finalUrl: lastProbe?.url || url,
                    httpStatus,
                    title: lastProbe?.title,
                }));
                return { ok: false, timeout: false, abandoned: true };
            }

            let probe: WafProbeState | null = null;
            try {
                probe = (await win.webContents.executeJavaScript(CF_DETECT)) as WafProbeState;
                lastProbe = probe;
            } catch {
                // 页面正在跳转（挑战通过后常有整页跳转）→ 当作"还没好"，继续轮询
                probe = null;
            }
            if (isChallengePassReady(probe, httpStatus)) {
                passStreak += 1;
                if (passStreak >= REQUIRED_CHALLENGE_PASS_STREAK) {
                    const finalUrl = probe?.url || url;
                    console.info(formatChallengeDiagnostic({
                        engine: 'electron',
                        outcome: 'ok',
                        finalUrl,
                        httpStatus,
                        title: probe?.title,
                        cookieNames: await cookieNamesOf(finalUrl),
                    }));
                    return { ok: true, timeout: false, abandoned: false };
                }
            } else {
                passStreak = 0;
            }

            await sleep(POLL_INTERVAL, signal);
        }
        const finalUrl = lastProbe?.url || url;
        console.info(formatChallengeDiagnostic({
            engine: 'electron',
            outcome: 'timeout',
            finalUrl,
            httpStatus,
            title: lastProbe?.title,
            cookieNames: await cookieNamesOf(finalUrl),
        }));
        return { ok: false, timeout: true, abandoned: false };
    } catch {
        return { ok: false, timeout: false, abandoned: true };
    } finally {
        signal?.removeEventListener('abort', onAbort);
        closeGuard.allowClose();
        try {
            if (!win.isDestroyed()) win.destroy();
        } catch {
            /* ignore */
        }
        untrackWindow(win);
    }
}

