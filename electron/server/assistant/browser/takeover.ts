/**
 * 管理助手 · 接管窗（人工兜底，全系统唯一的人工入口）
 * ===========================================================================
 * 为什么需要它：有些墙我们永远过不去（验证码、真登录、随机类名的弹窗）。
 * 这时**不要猜**，把窗口交给主人，让他点一下就过 —— 并把这次点出来的东西存成一条卡口，
 * 下次同一种墙就不用再问他。
 *
 * 三个出口（缺一个就回到"关窗还一直转"的老坑）：
 *   · 点中一个元素 → 立刻收工，回传这条卡口
 *   · 「放弃」   → cancelled
 *   · 直接关窗   → cancelled（closed 事件）
 *   · 10 分钟没动静 → 超时收工
 *
 * ⚠️ 与 `siteRecord.ts` 的分工：那边是"配规则时抓字段"，这边是"撞墙时抓过墙动作"。
 * 优先复用本机真实 Chrome/Edge 独立会话，未安装时回退到 `persist:assistant` 分区。
 */
import { BrowserWindow } from 'electron';
import { ensureScrapeProxyApplied } from '../../services/proxyConfig';
import { attachPopupGuide, buildGuideBannerScript, guardPopupClose, popupWindowOptions } from './popupGuide';
import { sleep, trackWindow, untrackWindow } from './queue';
import { isRealChromeAvailable, runInteractiveViaRealChrome } from './realChrome';
import { adoptSameOriginPopups, attachStealth, NAV_TIMEOUT, PARTITION } from './siteFetch';
import { buildClearScript, buildReadScript, buildTakeoverScript, TAKE_KEY } from './pageScripts';
import { travelTo } from './siteActions';
import type { PreparedRun } from './gateScan';

const POLL_MS = 400;
/** 人在操作，给足 10 分钟（同点选/录制的尺度） */
const MAX_WAIT_MS = 10 * 60 * 1000;

/** 从接管窗里点出来的一条卡口（前端会把它塞进规则的 gates） */
export interface GateSeed {
    name: string;
    when: { css: string }[];
    on: 'auto' | 'human';
    act: 'click';
    do: string;
}

export interface TakeoverResult {
    ok: boolean;
    cancelled?: boolean;
    gate?: GateSeed;
    finalUrl?: string;
    title?: string;
    err?: string;
}

interface RawPick { a: 'pick' | 'cancel'; when?: string; do?: string; text?: string; pw?: boolean }

export async function runTakeover(url: string, signal?: AbortSignal, plan?: PreparedRun): Promise<TakeoverResult> {
    if (!/^https?:/i.test(url)) return { ok: false, err: 'bad-url' };

    // 先把已录的动作走一遍：撞墙的位置通常在流程走到一半，不是入口
    let landed = url;
    if (plan && (plan.gates.length > 0 || plan.flows.some(f => f.steps.length > 0))) {
        const t = await travelTo(plan, { signal });
        if (signal?.aborted) return { ok: false, cancelled: true };
        landed = t.url;
    }

    if (isRealChromeAvailable()) {
        const r = await runInteractiveViaRealChrome({
            url: landed,
            guideScript: buildGuideBannerScript('takeover'),
            injectScript: buildTakeoverScript(),
            readScript: buildReadScript(TAKE_KEY),
            clearScript: buildClearScript(),
            maxWaitMs: MAX_WAIT_MS,
            pollMs: POLL_MS,
            signal,
        });
        if (r.cancelled) return { ok: false, cancelled: true };
        if (!r.ok || !r.value) return { ok: false, err: r.err || 'timeout' };
        const v = r.value as RawPick;
        if (v.a === 'cancel') return { ok: false, cancelled: true };
        if (v.a === 'pick' && v.when && v.do) {
            return {
                ok: true,
                gate: {
                    name: (v.text || '门槛').slice(0, 20),
                    when: [{ css: v.when }],
                    on: v.pw ? 'human' : 'auto',
                    act: 'click',
                    do: v.do,
                },
                finalUrl: r.finalUrl,
                title: r.title,
            };
        }
        return { ok: false, err: 'no-pick' };
    }

    await ensureScrapeProxyApplied();
    const win = new BrowserWindow({
        ...popupWindowOptions('takeover'),
        width: 1_100,
        height: 800,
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
    attachPopupGuide(win, 'takeover');
    const closeGuard = guardPopupClose(win, 'takeover');
    let closed = false;
    win.on('closed', () => { closed = true; });

    const onAbort = () => {
        closeGuard.allowClose();
        try {
            if (!win.isDestroyed()) win.destroy();
        } catch {
            /* ignore */
        }
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    const gone = () => closed || !!signal?.aborted || win.isDestroyed();

    try {
        attachStealth(win);
        adoptSameOriginPopups(win);
        await Promise.race([
            win.loadURL(landed).catch(() => undefined),
            sleep(NAV_TIMEOUT, signal).catch(() => undefined),
        ]);
        try {
            await win.webContents.executeJavaScript(buildClearScript());
        } catch {
            /* ignore */
        }

        const inject = buildTakeoverScript();
        const read = buildReadScript(TAKE_KEY);
        const deadline = Date.now() + MAX_WAIT_MS;
        while (Date.now() < deadline) {
            if (gone()) return { ok: false, cancelled: true };
            try {
                await win.webContents.executeJavaScript(inject);
            } catch {
                /* 正在导航，下一轮补 */
            }
            let r: { done?: boolean; value?: RawPick | null } | null = null;
            try {
                r = (await win.webContents.executeJavaScript(read)) as { done?: boolean; value?: RawPick | null };
            } catch {
                r = null;
            }
            if (r && r.done && r.value) {
                const v = r.value;
                if (v.a === 'cancel') return { ok: false, cancelled: true };
                if (v.a === 'pick' && v.when && v.do) {
                    return {
                        ok: true,
                        gate: {
                            // 名字用按钮文案：主人在列表里一眼认出"这就是那个我已满18岁"
                            name: (v.text || '门槛').slice(0, 20),
                            when: [{ css: v.when }],
                            // 有密码框 ⇒ 永远叫人，不给自动填的口子
                            on: v.pw ? 'human' : 'auto',
                            act: 'click',
                            do: v.do,
                        },
                        finalUrl: win.webContents.getURL(),
                        title: win.webContents.getTitle(),
                    };
                }
            }
            await sleep(POLL_MS, signal);
        }
        return { ok: false, err: 'timeout' };
    } catch (e) {
        return { ok: false, err: String(e) };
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
