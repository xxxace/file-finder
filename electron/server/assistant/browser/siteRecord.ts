/**
 * 管理助手 · 用户交互式采集（点选图片 / 录制动作）
 * ===========================================================================
 * 流程：开**可见窗** → 等脱离 CF → 清残留 → 注入脚本 → **轮询** `sessionStorage` 直到用户完成。
 *
 * 为什么轮询而不是等 Promise：用户点一下可能触发整页跳转，脚本上下文销毁后 Promise 永不 resolve。
 * 每次轮询都**重注入**一次脚本（幂等，页面内用 `window.__ffXxx` 守卫）—— 顺便把跳转后丢掉的脚本补回来。
 */
import { BrowserWindow } from 'electron';
import { attachPopupGuide, buildGuideBannerScript, guardPopupClose, popupWindowOptions, type PopupKind } from './popupGuide';
import { sleep, trackWindow, untrackWindow } from './queue';
import { isRealChromeAvailable, runInteractiveViaRealChrome } from './realChrome';
import { adoptSameOriginPopups, attachStealth, CF_DETECT, NAV_TIMEOUT, PARTITION, POLL_INTERVAL } from './siteFetch';
import {
    buildClearScript, buildPickerScript, buildReadScript, buildRecorderScript, PICK_KEY, REC_KEY,
} from './pageScripts';
import { replaceQueryInValue } from '../lib/urlTemplate';
import { travelTo } from './siteActions';
import type { PreparedRun } from './gateScan';

const POLL_MS = 400;
/** 用户自己操作的窗口，给足 10 分钟 */
const MAX_WAIT_MS = 10 * 60 * 1000;
/** 等用户自己过验证的上限（同 passChallenge 的尺度） */
const CHALLENGE_WAIT_MS = 5 * 60 * 1000;

export interface RecStep { act: 'type' | 'click' | 'press'; selector: string; value?: string; key?: string }
export interface PickResult { ok: boolean; selector?: string; xpath?: string; attr?: string; src?: string; weak?: boolean; cancelled?: boolean; err?: string }
export interface RecordResult { ok: boolean; steps: RecStep[]; cancelled?: boolean; err?: string }

async function runInteractive(
    url: string,
    mode: 'pick' | 'record',
    signal?: AbortSignal,
    pickKind: 'cover' | 'text' | 'link' = 'cover',
    plan?: PreparedRun,
): Promise<{ ok: boolean; value: unknown; err?: string; cancelled?: boolean }> {
    // 先把「站内动作」走一遍，再开窗交给人点。
    // 不走这一步，录过动作的站在点选时人还站在首页，明明录了也一步都不会点（主人 2026-11-27 当场发现）。
    let landed = url;
    if (plan && (plan.gates.length > 0 || plan.flows.some(f => f.steps.length > 0))) {
        const t = await travelTo(plan, { signal });
        if (signal?.aborted) return { ok: false, value: null, cancelled: true };
        landed = t.url;
    }

    const kind: PopupKind = mode === 'pick'
        ? (pickKind === 'cover' ? 'pick-cover' : pickKind === 'link' ? 'pick-link' : 'pick-text')
        : 'record';
    const key = mode === 'pick' ? PICK_KEY : REC_KEY;
    const inject = mode === 'pick' ? buildPickerScript(pickKind) : buildRecorderScript();
    const read = buildReadScript(key);

    if (isRealChromeAvailable()) {
        return runInteractiveViaRealChrome({
            url: landed,
            guideScript: buildGuideBannerScript(kind),
            injectScript: inject,
            readScript: read,
            clearScript: buildClearScript(),
            challengeWaitMs: CHALLENGE_WAIT_MS,
            maxWaitMs: MAX_WAIT_MS,
            pollMs: POLL_MS,
            signal,
        });
    }

    const win = new BrowserWindow({
        ...popupWindowOptions(kind),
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
    attachPopupGuide(win, kind);
    const closeGuard = guardPopupClose(win, kind);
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

        // 等脱离 CF —— 用户也可以在这个可见窗里自己过一次验证
        const cfDeadline = Date.now() + CHALLENGE_WAIT_MS;
        while (Date.now() < cfDeadline) {
            if (gone()) return { ok: false, value: null, cancelled: true };
            let cf = true;
            try {
                cf = !!(await win.webContents.executeJavaScript(CF_DETECT)).cf;
            } catch {
                cf = true;
            }
            if (!cf) break;
            await sleep(POLL_INTERVAL, signal);
        }

        // 清掉上一次的残留（同源 sessionStorage 会跨次保留）
        try {
            await win.webContents.executeJavaScript(buildClearScript());
        } catch {
            /* ignore */
        }

        const deadline = Date.now() + MAX_WAIT_MS;
        while (Date.now() < deadline) {
            if (gone()) return { ok: false, value: null, cancelled: true };
            try {
                await win.webContents.executeJavaScript(inject);
            } catch {
                /* 正在导航，下一轮再补 */
            }
            let r: { done?: boolean; value?: unknown } | null = null;
            try {
                r = (await win.webContents.executeJavaScript(read)) as { done?: boolean; value?: unknown };
            } catch {
                r = null;
            }
            if (r && r.done) return { ok: true, value: r.value };
            await sleep(POLL_MS, signal);
        }
        return { ok: false, value: null, err: 'timeout' };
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

export async function pickImageOnPage(
    url: string,
    signal?: AbortSignal,
    kind: 'cover' | 'text' | 'link' = 'cover',
    plan?: PreparedRun,
): Promise<PickResult> {
    const r = await runInteractive(url, 'pick', signal, kind, plan);
    if (!r.ok) return { ok: false, err: r.err, cancelled: r.cancelled };
    const v = (r.value || {}) as {
        selector?: string; xpath?: string; attr?: string; src?: string; weak?: boolean; cancel?: boolean;
    };
    if (v.cancel) return { ok: false, cancelled: true };
    if (!v.selector && !v.xpath) return { ok: false, err: 'no-selector' };
    return { ok: true, selector: v.selector, xpath: v.xpath, attr: v.attr, src: v.src, weak: v.weak };
}

export async function recordOnPage(
    url: string,
    query: string,
    signal?: AbortSignal,
    plan?: PreparedRun,
): Promise<RecordResult> {
    const r = await runInteractive(url, 'record', signal, 'cover', plan);
    if (!r.ok) return { ok: false, steps: [], err: r.err, cancelled: r.cancelled };
    const raw = Array.isArray(r.value) ? (r.value as RecStep[]) : [];
    const steps = raw
        .filter((s) => s && s.act && s.selector)
        .map((s) => (s.act === 'type' ? { ...s, value: replaceQueryInValue(s.value || '', query) } : s));
    return { ok: steps.length > 0, steps, err: steps.length ? undefined : 'empty' };
}
