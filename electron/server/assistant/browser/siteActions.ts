/**
 * 管理助手 · 窗口「动作」层
 * ===========================================================================
 * 与 `siteFetch.ts` 的分工（**别混**）：
 *   - `siteFetch.ts`：**幂等**的窗口操作 —— 抽取（可反复轮询）、人工过验证（等用户点）。
 *   - 本文件：**有副作用**的窗口操作 —— 动作序列（每步只执行一次）、
 *     以及一个**不自动关闭**的浏览窗（给用户自己研究目标站点）。
 * 两者均优先复用本机真实 Chrome/Edge 独立会话，未安装时回退 `persist:assistant` ⇒ 会话与过验证状态互通。
 */
import { BrowserWindow } from 'electron';
import { ensureScrapeProxyApplied } from '../../services/proxyConfig';
import { attachPopupGuide, guardPopupClose, popupWindowOptions, type PopupCloseGuard } from './popupGuide';
import { sleep, trackWindow, untrackWindow } from './queue';
import {
    adoptSameOriginPopups, attachStealth, CF_DETECT, lazyNudge, NAV_TIMEOUT, PARTITION, POLL_INTERVAL,
    POLL_TIMEOUT, snapshotOf, WAF_GIVE_UP_MS, WAF_INTERACTIVE_GIVE_UP_MS, WAF_STATUS, watchNavFailure,
    type PageSnapshot, type RunExtractOptions,
} from './siteFetch';
import {
    isRealChromeAvailable,
    openVisiblePageViaRealChrome,
    runStepsViaRealChrome,
    visiblePageUrlViaRealChrome,
} from './realChrome';
import { buildScanScript, type PlannedGate, type PlannedStep, type PreparedRun } from './gateScan';

/** 计划里的「一步」—— 定义搬到 gateScan（纯逻辑层），这里只转出去 */
export type { PlannedStep };

export interface StepOutcome {
    index: number;
    act: string;
    ok: boolean;
    /** 失败原因：'not-found' | 'timeout' | 'navigated'（导航打断=成功）| 'error:...' */
    why?: string;
}

export interface StepsResult {
    ok: boolean;
    cf: boolean;
    /**
     * 'gate' = 停在卡口上（`human` 要人点一下 / `stuck` 点了也没用），见 `runFlows`。
     * 与 'login' 并列：两个都是"要人去看一眼"的失败，不是普通 miss。
     */
    err?: 'cloudflare' | 'http' | 'timeout' | 'login' | 'gate' | 'net' | 'aborted';
    steps: StepOutcome[];
    data?: unknown;
    /** `err:'net'` 时的底层原因（Chromium 描述） */
    netErr?: string;
    /** 主框架最后一次导航的 HTTP 状态 —— 试跑面板靠它区分「番号不存在」与「选择器不对」 */
    httpStatus?: number;
    finalUrl?: string;
    pageTitle?: string;
    /** 失败时的现场快照（挑战页 / 正常页一眼可分） */
    snapshot?: PageSnapshot;
    /** 卡口拦下时带上它：`human` = 特征标了人工；`stuck` = 点了没用/反复命中 */
    gate?: { id: string; name?: string; hint?: string; reason?: 'human' | 'stuck' };
    /** 自动过掉的卡口（按顺序），给试跑面板显示"它替你点了什么" */
    gateLog?: string[];
    /** 命中/停在的流程 id（候选流程按顺序试，这里是那一条） */
    flow?: string;
}

/** 每步之间给导航留的稳定时间（点击常触发整页跳转） */
const STEP_SETTLE_MS = 600;

/** 同一 (步骤, 卡口) 最多自动过几次。循环没有界，就等于回到"空转到超时"那个坑 */
const GATE_MAX_ROUNDS = 3;

/** `stopAfterSteps`：只走动作、不抽字段 —— 点选/录制/接管靠它「先走到目标页」 */
export interface RunFlowOptions<T> extends RunExtractOptions<T> {
    stopAfterSteps?: boolean;
}

/**
 * 执行「动作序列 → 抽取」。
 *
 * ⚠️ 与 `runExtract` 的分工（**本模块最容易写错的地方**）：
 *   - `runExtract` = 幂等抽取 ⇒ 可以**反复轮询**直到抽到；
 *   - 本函数 = 动作**每步只执行一次**，跑完再执行一次（可重试的）抽取。
 *   把 click 丢进 `runExtract` 的 while 循环 ⇒ click 返回 undefined ⇒ 循环不退出 ⇒ **反复点击**。
 *
 * ⚠️ `_blank` 必须接管：站点常把搜索结果用新窗口打开。不接管会
 *   ① 开出一个**未登记**的窗口（`window-all-closed` 永不触发、应用关不掉）；
 *   ② 当前窗停在列表页 ⇒ 抽到的是列表页而不是详情页。
 */
export async function runSteps<T = unknown>(
    url: string,
    planned: PlannedStep[],
    extractScript: string,
    opts: RunFlowOptions<T> = {},
    gates: PlannedGate[] = [],
): Promise<StepsResult> {
    if (isRealChromeAvailable()) {
        return runStepsViaRealChrome<T>(
            url,
            planned,
            extractScript,
            {
                ...opts,
                stepSettleMs: STEP_SETTLE_MS,
                gateMaxRounds: GATE_MAX_ROUNDS,
            },
            gates,
        );
    }

    const { timeoutMs = POLL_TIMEOUT, signal, captureSnapshot = true } = opts;
    /**
     * 整次尝试（导航 + 等挑战 + 走动作 + 抽取）共享的硬截止，口径同 `runExtract`。
     * 没给 `deadline` 时按"导航 + 轮询"两段加起来算 —— 写成 `now + timeoutMs` 会让
     * 导航一口吃掉全部预算（试跑面板就是这么用的，会变成一点开就超时）。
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

    let httpStatus = 0;
    win.webContents.on('did-navigate', (_e, _u, code) => {
        if (code) httpStatus = code;
    });
    /** 连不上（DNS / 掐连接 / SSL 失败）⇒ 立刻收工，别等预算耗完（理由见 siteFetch 同名逻辑） */
    const navFailed = watchNavFailure(win);
    adoptSameOriginPopups(win);

    const onAbort = () => {
        closeGuard?.allowClose();
        try {
            if (!win.isDestroyed()) win.destroy();
        } catch {
            /* ignore */
        }
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    const steps: StepOutcome[] = [];
    const aborted: StepsResult = { ok: false, cf: false, err: 'aborted', steps };
    /** 主框架注定打不开 ⇒ 收工（三处循环共用，避免各写一份） */
    const deadOnNav = (): StepsResult | null => {
        const f = navFailed();
        if (!f) return null;
        try { win.webContents.stop(); } catch { /* 已停 */ }
        return { ok: false, cf: false, err: 'net', steps, httpStatus, netErr: `${f.desc}（${f.code}）` };
    };

    /**
     * 卡口闸：**每一步执行前**都过一遍（2026-11-27 判据 2）。
     * 返回 StepsResult ⇒ 本次到此为止（要人 / 点了没用 / 循环超限）；返回 null ⇒ 通过，继续。
     * `gates` 为空时一次都不扫 —— 一步到位的站零开销。
     */
    const scanScript = gates.length ? buildScanScript(gates) : '';
    const gateLog: string[] = [];
    const gateSeen = new Map<string, string>();
    /** 停手时也要知道"停在哪一页"——点选/接管的窗口就从这儿打开 */
    const urlNow = (): string => {
        try {
            return win.webContents.getURL() || url;
        } catch {
            return url;
        }
    };
    const gatePass = async (label: string): Promise<StepsResult | null> => {
        if (!gates.length) return null;
        for (let round = 0; round < GATE_MAX_ROUNDS; round++) {
            if (signal?.aborted || win.isDestroyed()) return aborted;
            // 只在页面稳定后扫：半渲染时的骨架元素会把流程带偏
            const settleEnd = Math.min(deadline, Date.now() + 10_000);
            while (win.webContents.isLoading() && Date.now() < settleEnd) {
                if (signal?.aborted || win.isDestroyed()) return aborted;
                await sleep(200, signal);
            }
            let snap: { hit?: string[]; url?: string } | null = null;
            try {
                snap = (await win.webContents.executeJavaScript(scanScript)) as { hit?: string[]; url?: string };
            } catch {
                return null; // 正在导航 ⇒ 下一步再判
            }
            const ids = snap?.hit ?? [];
            if (!ids.length) return null;
            // 同时命中时 auto 先于 human：先把不改变身份的障碍清掉，再叫人
            const g = gates.find(p => ids.indexOf(p.id) >= 0 && p.on === 'auto')
                ?? gates.find(p => ids.indexOf(p.id) >= 0);
            if (!g) return null;
            if (g.on === 'human') {
                return {
                    ok: false, cf: false, err: 'gate', steps, httpStatus, gateLog, finalUrl: urlNow(),
                    gate: { id: g.id, name: g.name, hint: g.hint, reason: 'human' },
                };
            }
            const fp = `${snap?.url || ''}|${ids.slice().sort().join(',')}`;
            if (gateSeen.get(`${label}:${g.id}`) === fp) {
                // 同一个按钮、同一个页面 ⇒ 点了没用，点第三次也一样
                return {
                    ok: false, cf: false, err: 'gate', steps, httpStatus, gateLog, finalUrl: urlNow(),
                    gate: { id: g.id, name: g.name, reason: 'stuck' },
                };
            }
            gateSeen.set(`${label}:${g.id}`, fp);
            if (g.script) {
                try {
                    await win.webContents.executeJavaScript(g.script);
                } catch {
                    /* 触发了导航 ⇒ 算成功 */
                }
            }
            gateLog.push(`${g.name} → 已自动过`);
            await sleep(STEP_SETTLE_MS, signal);
        }
        return {
            ok: false, cf: false, err: 'gate', steps, httpStatus, gateLog,
            gate: { id: 'loop', name: '卡口反复命中', reason: 'stuck' },
        };
    };

    try {
        if (signal?.aborted) return aborted;
        attachStealth(win);
        // 初始导航最多等 8 秒，避免慢广告拖住 load 事件导致后续动作步骤没有时间执行
        const initialNavWait = Math.min(8_000, NAV_TIMEOUT, Math.max(deadline - Date.now(), 0));
        await Promise.race([
            win.loadURL(url).catch(() => undefined),
            sleep(initialNavWait, signal).catch(() => undefined),
        ]);

        // ① 等脱离挑战（排除仍停在 about:blank 的瞬时未提交状态，避免提前退出）
        const wafDeadline = Math.min(deadline, Date.now() + WAF_GIVE_UP_MS);
        let lastCf = false;
        let lastInteractive = false;
        let lastLogin = false;
        let wafSince = 0;
        const probeCfNow = async (): Promise<boolean> => {
            if (win.isDestroyed()) return lastCf;
            try {
                const info = (await win.webContents.executeJavaScript(CF_DETECT)) as { cf?: boolean };
                lastCf = !!info?.cf;
            } catch {
                // 页面正在跳转时沿用最近一次已知状态
            }
            return lastCf;
        };
        while (Date.now() < wafDeadline) {
            if (signal?.aborted || win.isDestroyed()) return aborted;
            const dead = deadOnNav();
            if (dead) return dead;
            let onHttp = false;
            try {
                const cfInfo = (await win.webContents.executeJavaScript(CF_DETECT)) as {
                    cf?: boolean;
                    interactive?: boolean;
                    login?: boolean;
                    url?: string;
                };
                lastCf = !!cfInfo?.cf;
                lastInteractive = !!cfInfo?.interactive;
                lastLogin = !!cfInfo?.login;
                onHttp = /^https?:\/\//i.test(cfInfo?.url || '');
            } catch {
                lastCf = true; // 正在跳转 → 当作"还没好"
            }
            if (!lastCf && onHttp) break;
            wafSince = lastCf ? (wafSince || Date.now()) : 0;
            if (lastCf && lastInteractive && Date.now() - wafSince >= WAF_INTERACTIVE_GIVE_UP_MS) break;
            await sleep(POLL_INTERVAL, signal);
        }
        /**
         * 落到登录页 ⇒ 后面的 click/type 全是对着登录表单做的，抽不到任何字段。
         * 立刻收工交给上层提示"去登录"，别把站点预算耗完（2026-11-30 javdb 就是这种行为）。
         */
        if (lastLogin && !lastCf) {
            return { ok: false, cf: false, err: 'login', steps, httpStatus: httpStatus || undefined, finalUrl: win.webContents.getURL() };
        }

        // ② 逐步执行（支持 Auto-Wait、goto、press、导航稳定等待）
        // 进页面先过一遍闸：一步到位（没有任何 step）的站也必须过
        const gOpen = await gatePass('open');
        if (gOpen) return gOpen;

        for (let i = 0; i < planned.length; i++) {
            if (signal?.aborted || win.isDestroyed()) return aborted;
            const dead = deadOnNav();
            if (dead) return dead;

            const step = planned[i];
            if (step.act === 'goto') {
                let targetUrl = '';
                try { targetUrl = JSON.parse(step.script) as string; } catch { targetUrl = step.script; }
                await Promise.race([
                    win.loadURL(targetUrl).catch(() => undefined),
                    sleep(Math.min(NAV_TIMEOUT, Math.max(deadline - Date.now(), 0)), signal).catch(() => undefined),
                ]);
                steps.push({ index: i, act: 'goto', ok: true });
                await sleep(STEP_SETTLE_MS, signal);
                continue;
            }

            // 闸：本步执行前再过一遍（弹窗常常在点进下一页之后才出现）
            const gStep = await gatePass(`s${i}`);
            if (gStep) return gStep;

            // Auto-Wait：执行前等待目标元素出现（最多等 8s 或剩余预算）
            if (step.waitSelector) {
                const waitEnd = Math.min(deadline, Date.now() + 8_000);
                const selJson = JSON.stringify(step.waitSelector);
                while (Date.now() < waitEnd) {
                    if (signal?.aborted || win.isDestroyed()) return aborted;
                    try {
                        const found = await win.webContents.executeJavaScript(`!!document.querySelector(${selJson})`);
                        if (found) break;
                    } catch {
                        /* 正在导航，继续等 */
                    }
                    await sleep(250, signal);
                }
            }

            let r: { ok?: boolean; why?: string } | undefined;
            try {
                r = (await win.webContents.executeJavaScript(step.script)) as {
                    ok?: boolean;
                    why?: string;
                };
            } catch {
                r = { ok: true, why: 'navigated' };
            }
            const rec: StepOutcome = { index: i, act: step.act, ok: r?.ok !== false, why: r?.why };
            steps.push(rec);
            if (!rec.ok) {
                const blockedNow = (await probeCfNow()) || WAF_STATUS.has(httpStatus);
                return {
                    ok: false, cf: blockedNow, err: blockedNow ? 'cloudflare' : 'timeout', steps, httpStatus,
                    snapshot: captureSnapshot ? ((await snapshotOf(win)) ?? undefined) : undefined,
                };
            }
            await sleep(STEP_SETTLE_MS, signal);
            // 若点击/回车触发了主框架加载，等待加载稳定再走下一步
            if (win.webContents.isLoading()) {
                const loadWaitEnd = Math.min(deadline, Date.now() + 10_000);
                while (win.webContents.isLoading() && Date.now() < loadWaitEnd) {
                    if (signal?.aborted || win.isDestroyed()) return aborted;
                    await sleep(250, signal);
                }
            }
        }

        // 只走动作、不抽字段：点选 / 录制 / 接管靠这条路「先站到该站的那一页」。
        // 抽字段那一步会白等一个轮询周期，对这三种入口毫无意义。
        if (opts.stopAfterSteps) {
            let title = '';
            try { title = win.webContents.getTitle(); } catch { /* ignore */ }
            return { ok: true, cf: false, steps, httpStatus, finalUrl: urlNow(), pageTitle: title, gateLog };
        }

        // ③ 抽取（幂等 ⇒ 允许重试 + 懒加载补滚 + isReady 判据）
        // 抽之前再过一遍闸：卡口可能在最后一步的导航里才弹出来
        const gExtract = await gatePass('extract');
        if (gExtract) return gExtract;

        let data: unknown;
        let lastData: unknown;
        let ok = false;
        let tries = 0;
        while (Date.now() < deadline) {
            if (signal?.aborted || win.isDestroyed()) return aborted;
            const dead = deadOnNav();
            if (dead) return dead;
            try {
                data = await win.webContents.executeJavaScript(extractScript);
            } catch {
                data = undefined;
            }
            if (data !== undefined && data !== null) lastData = data;
            const ready = opts.isReady ? (data !== undefined && data !== null && opts.isReady(data as T)) : !!data;
            if (ready) {
                ok = true;
                break;
            }
            if (httpStatus >= 400 && !WAF_STATUS.has(httpStatus) && !lastCf && tries >= 1) {
                break;
            }
            await lazyNudge(win, ++tries);
            await sleep(POLL_INTERVAL, signal);
        }
        if (signal?.aborted || win.isDestroyed()) return aborted;
        let title = '';
        let finalUrl = url;
        try {
            title = win.webContents.getTitle();
            finalUrl = win.webContents.getURL() || url;
        } catch {
            /* ignore */
        }
        const blockedNow = ok ? false : ((await probeCfNow()) || WAF_STATUS.has(httpStatus));
        const isHttpErr = !ok && !blockedNow && httpStatus >= 400;
        return {
            ok, cf: ok ? false : blockedNow,
            err: ok ? undefined : (blockedNow ? 'cloudflare' : isHttpErr ? 'http' : 'timeout'),
            steps, data: ok ? data : lastData, httpStatus, finalUrl, pageTitle: title,
            snapshot: ok || !captureSnapshot ? undefined : ((await snapshotOf(win)) ?? undefined),
            gateLog,
        };
    } catch {
        return signal?.aborted ? aborted : { ok: false, cf: false, err: 'timeout', steps };
    } finally {
        signal?.removeEventListener('abort', onAbort);
        closeGuard?.allowClose();
        try {
            if (!win.isDestroyed()) win.destroy();
        } catch {
            /* ignore */
        }
        untrackWindow(win);
    }
}

/**
 * 候选流程逐个试：**第一条抽出有效数据即胜**。
 *
 * 为什么要多流程：哈希 URL 的站直连不了，只能「首页 → 搜索 → 点第一条」；
 * 而能一步到位的站不该陪着多跳两次。两种形态并存，谁先成谁赢。
 *
 * ⚠️ 卡口命中（要人 / 点了没用）**直接收工**，不换下一条流程 ——
 * 换一条也会撞同一堵墙，白白多等一个导航周期。
 */
export async function runFlows<T = unknown>(plan: PreparedRun, opts: RunFlowOptions<T> = {}): Promise<StepsResult> {
    let last: StepsResult | null = null;
    for (const flow of plan.flows) {
        if (opts.signal?.aborted) {
            return { ok: false, cf: false, err: 'aborted', steps: last?.steps ?? [] };
        }
        const r = await runSteps<T>(plan.url, flow.steps, plan.extractScript, opts, plan.gates);
        r.flow = flow.id;
        if (r.ok) return r;
        if (r.err === 'aborted' || r.err === 'gate') return r;
        last = r;
        if (opts.deadline && Date.now() >= opts.deadline) return r;
    }
    return last ?? { ok: false, cf: false, err: 'timeout', steps: [] };
}

/**
 * 按流程走到「该停下的那一页」，只为拿到地址。
 *
 * 存在的理由：点选 / 录制 / 接管原本只打开 `detailUrl` —— 对「必须先站内搜索」的站，
 * 人一开窗就站在首页，明明录过动作也一步都不会点（主人 2026-11-27 当场发现）。
 * 这里复用同一条流程（含卡口），走完把落点交回去。
 *
 * 没有动作也没有卡口 ⇒ 原样返回 detailUrl：不多开一次窗、不多等一次导航。
 */
export async function travelTo(
    plan: PreparedRun,
    opts: RunFlowOptions<unknown> = {},
): Promise<{ url: string; stoppedBy?: string }> {
    const hasSteps = plan.flows.some(f => f.steps.length > 0);
    if (!hasSteps && !plan.gates.length) return { url: plan.url };
    const r = await runFlows(plan, { ...opts, stopAfterSteps: true, captureSnapshot: false });
    return {
        url: r.finalUrl || plan.url,
        stoppedBy: r.err === 'gate' ? (r.gate?.name || r.gate?.id) : undefined,
    };
}

/**
 * 打开一个**可见窗**让用户自己浏览目标站点（研究页面结构用）。
 *
 * 存在的理由：① 优先复用本机真实 Chrome/Edge 独立会话（未安装时回退 `persist:assistant`），
 * 在这里过掉的验证会被后续同引擎抓取复用；② 用户看到的就是我们抓到的同一网络栈。
 *
 * 与 `passChallenge` 的区别：不等任何条件、**不自动关闭** —— 用户看完自己关。
 * ⚠️ 窗口登记在 `openWindows` 里：主窗关闭时会一起销毁，否则 `window-all-closed` 永不触发。
 */
/** 用户浏览窗：id → 窗口。用于「用它做模板」时读它当前停在哪一页 */
const PAGES = new Map<string, BrowserWindow>();
let pageSeq = 0;

export async function openVisiblePage(url: string): Promise<{ ok: boolean; id?: string; err?: string }> {
    if (!/^https?:/i.test(url)) return { ok: false, err: 'bad-url' };

    // 调试「打开页面」优先走本机真实 Chrome/Edge（独立 profile + 跟随应用代理）：
    // 用户在真实窗口里过完验证后，该站点自动切到同一真实会话，避免在 Electron 里反复撞挑战。
    if (isRealChromeAvailable()) {
        return openVisiblePageViaRealChrome(url);
    }

    await ensureScrapeProxyApplied();
    const win = new BrowserWindow({
        ...popupWindowOptions('preview'),
        width: 1_000,
        height: 760,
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
    attachPopupGuide(win, 'preview');
    const id = `p${++pageSeq}`;
    PAGES.set(id, win);
    win.on('closed', () => {
        PAGES.delete(id);
        untrackWindow(win);
    });
    attachStealth(win);
    adoptSameOriginPopups(win);

    try {
        // ⚠️ 必须与 NAV_TIMEOUT 竞速：目标站一直加载不完时，`POST /assistant/openPage`
        // 会永久挂住（前端按钮一直转圈，且没有任何超时兜底）。
        await Promise.race([
            win.loadURL(url).catch(() => undefined),
            sleep(NAV_TIMEOUT).catch(() => undefined),
        ]);
        // 打不开（DNS/网络/超时）：窗口留着就是个空白窗，还会给 PAGES 留一个孤儿条目 ⇒ 收掉
        let landed = '';
        try {
            landed = win.webContents.getURL();
        } catch {
            /* ignore */
        }
        if (!landed || landed === 'about:blank') {
            try {
                win.destroy();
            } catch {
                /* ignore */
            }
            return { ok: false, err: 'load-failed' };
        }
        return { ok: true, id };
    } catch (e) {
        try {
            if (!win.isDestroyed()) win.destroy();
        } catch {
            /* ignore */
        }
        return { ok: false, err: String(e) };
    }
}

/** 读某个浏览窗**当前停在哪一页**（窗口已关 ⇒ null）。反推入口模板就靠它。 */
export async function visiblePageUrl(id: string): Promise<string | null> {
    if (id.startsWith('rc-')) {
        return visiblePageUrlViaRealChrome(id);
    }
    const win = PAGES.get(id);
    if (!win || win.isDestroyed()) return null;
    try {
        return win.webContents.getURL();
    } catch {
        return null;
    }
}
