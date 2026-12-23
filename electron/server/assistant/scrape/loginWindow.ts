import { BrowserWindow, session, type Cookie } from 'electron';
import { ensureScrapeProxyApplied } from '../../services/proxyConfig';
import { sleep, trackWindow, untrackWindow } from '../browser/queue';
import { adoptSameOriginPopups, attachStealth, PARTITION } from '../browser/siteFetch';
import { attachPopupGuide, guardPopupClose, popupWindowOptions } from '../browser/popupGuide';
import { resumeJob, type Job } from '../stores/jobs';
import type { ScrapeEvent } from '../../../../shared/contracts';
import type { LoginWallError } from './types';

export const LOGIN_WINDOW_TIMEOUT_MS = 10 * 60 * 1_000;
export const LOGIN_POLL_INTERVAL_MS = 1_000;
export const LOGIN_STUCK_MESSAGE = '登录态未生效，请手动登录后再点继续';

let activeLoginWin: BrowserWindow | null = null;

export function isLoginWindowOpen(): boolean {
    return Boolean(activeLoginWin && !activeLoginWin.isDestroyed());
}

export function focusLoginWindow(): boolean {
    if (!activeLoginWin || activeLoginWin.isDestroyed()) return false;
    try {
        if (activeLoginWin.isMinimized()) activeLoginWin.restore();
        activeLoginWin.focus();
        return true;
    } catch {
        return false;
    }
}

export function isSessionCookieName(name: string): boolean {
    const lower = (name || '').toLowerCase();
    return lower.includes('session') || lower.includes('_jdb');
}

export function snapshotSessionCookies(
    cookies: readonly Pick<Cookie, 'name' | 'value'>[],
): Record<string, string> {
    const snap: Record<string, string> = {};
    for (const c of cookies) {
        if (!isSessionCookieName(c.name)) continue;
        snap[c.name] = c.value ?? '';
    }
    return snap;
}

export function hasNewValidSessionCookie(
    cookies: readonly Pick<Cookie, 'name' | 'value'>[],
    prevSnapshot: Record<string, string>,
): boolean {
    for (const c of cookies) {
        if (!isSessionCookieName(c.name)) continue;
        const val = (c.value ?? '').trim();
        if (!val) continue;
        if (!(c.name in prevSnapshot) || prevSnapshot[c.name] !== val) {
            return true;
        }
    }
    return false;
}

export function isLoginPath(url: string): boolean {
    if (!url) return true;
    try {
        const pathname = new URL(url).pathname.toLowerCase();
        return /\/login\/?$/.test(pathname) || /\/signin\/?$/.test(pathname);
    } catch {
        return /\/login(?:[?#]|$)/i.test(url);
    }
}

export class LoginWallTracker {
    consecutiveLoginWalls = 0;

    reset(): void {
        this.consecutiveLoginWalls = 0;
    }

    onLoginWall(): number {
        this.consecutiveLoginWalls += 1;
        return this.consecutiveLoginWalls;
    }
}

const jobLoginTrackers = new Map<string, LoginWallTracker>();

export function getLoginWallTracker(jobId: string): LoginWallTracker {
    let t = jobLoginTrackers.get(jobId);
    if (!t) {
        t = new LoginWallTracker();
        jobLoginTrackers.set(jobId, t);
    }
    return t;
}

export function resetLoginWallTracker(jobId: string): void {
    jobLoginTrackers.get(jobId)?.reset();
}

export function clearLoginWallTracker(jobId: string): void {
    jobLoginTrackers.delete(jobId);
}

export interface LoginWindowAdapter {
    getUrl: () => string;
    isDestroyed: () => boolean;
    focus: () => void;
    close: () => void;
    destroy: () => void;
    onClosed: (cb: () => void) => void;
}

export interface HandleLoginWallDeps {
    getCookies?: (origin: string) => Promise<readonly Pick<Cookie, 'name' | 'value'>[]>;
    removeCookie?: (origin: string, name: string) => Promise<void>;
    openWindow?: (loginUrl: string, signal: AbortSignal) => Promise<LoginWindowAdapter>;
    resumeJobFn?: (jobId: string) => boolean;
    sleepFn?: (ms: number, signal?: AbortSignal) => Promise<void>;
    nowFn?: () => number;
    pollIntervalMs?: number;
    timeoutMs?: number;
    emitEvent?: (ev: ScrapeEvent) => void;
}

export interface HandleLoginWallResult {
    resumed: boolean;
    circuitBroken: boolean;
    reason: 'logged_in' | 'circuit_broken' | 'manual_close' | 'timeout' | 'cancelled' | 'already_open';
}

async function openRealElectronLoginWindow(
    loginUrl: string,
    signal: AbortSignal,
): Promise<LoginWindowAdapter> {
    await ensureScrapeProxyApplied();
    const win = new BrowserWindow({
        ...popupWindowOptions('login'),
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
    attachPopupGuide(win, 'login');
    const closeGuard = guardPopupClose(win, 'login');
    activeLoginWin = win;
    trackWindow(win);

    const cleanup = () => {
        if (activeLoginWin === win) activeLoginWin = null;
        untrackWindow(win);
    };
    win.once('closed', cleanup);

    const onAbort = () => {
        closeGuard.allowClose();
        try {
            if (!win.isDestroyed()) win.destroy();
        } catch {
            // ignore
        }
    };
    if (signal.aborted) {
        onAbort();
    } else {
        signal.addEventListener('abort', onAbort, { once: true });
    }
    win.once('closed', () => {
        signal.removeEventListener('abort', onAbort);
    });

    attachStealth(win);
    adoptSameOriginPopups(win);
    void win.loadURL(loginUrl).catch(() => undefined);

    return {
        getUrl: () => {
            try {
                return win.isDestroyed() ? '' : win.webContents.getURL();
            } catch {
                return '';
            }
        },
        isDestroyed: () => win.isDestroyed(),
        focus: () => {
            try {
                if (!win.isDestroyed()) {
                    if (win.isMinimized()) win.restore();
                    win.focus();
                }
            } catch {
                // ignore
            }
        },
        close: () => {
            closeGuard.allowClose();
            try {
                if (!win.isDestroyed()) win.close();
            } catch {
                // ignore
            }
        },
        destroy: () => {
            closeGuard.allowClose();
            try {
                if (!win.isDestroyed()) win.destroy();
            } catch {
                // ignore
            }
        },
        onClosed: (cb: () => void) => {
            win.once('closed', cb);
        },
    };
}

/**
 * 处理 LoginWallError：
 * 1. 连续 2 次（且中间无正常非登录页响应）撞墙 → 熔断弹窗，保持 paused + 明确提示。
 * 2. 记录失效的 session/_jdb Cookie 快照，并仅精准删除这些会话 Cookie（不动 cf_clearance / locale）。
 * 3. 开单例登录窗轮询 10 分钟；仅 URL 脱离 /login 且出现不同于快照的新 session/_jdb Cookie 时自动关窗并 resumeJob。
 */
export async function handleLoginWall(
    job: Pick<Job, 'id' | 'status' | 'cancelled' | 'controller' | 'message'>,
    err: Pick<LoginWallError, 'origin' | 'url' | 'reason'>,
    tracker: LoginWallTracker,
    deps: HandleLoginWallDeps = {},
): Promise<HandleLoginWallResult> {
    const count = tracker.onLoginWall();
    const emit = deps.emitEvent ?? (() => undefined);

    if (count >= 2) {
        job.message = LOGIN_STUCK_MESSAGE;
        emit({
            ts: (deps.nowFn ?? Date.now)(),
            level: 'warn',
            scope: 'cookie',
            action: 'login_wall_circuit_break',
            data: { consecutiveLoginWalls: count, origin: err.origin },
        });
        return { resumed: false, circuitBroken: true, reason: 'circuit_broken' };
    }

    const ses = !deps.getCookies || !deps.removeCookie ? session.fromPartition(PARTITION) : null;
    const getCookies = deps.getCookies ?? ((origin: string) => ses!.cookies.get({ url: origin }));
    const removeCookie =
        deps.removeCookie ?? ((origin: string, name: string) => ses!.cookies.remove(origin, name));
    const resumeJobFn = deps.resumeJobFn ?? resumeJob;
    const sleepFn = deps.sleepFn ?? sleep;
    const nowFn = deps.nowFn ?? Date.now;
    const pollIntervalMs = deps.pollIntervalMs ?? LOGIN_POLL_INTERVAL_MS;
    const timeoutMs = deps.timeoutMs ?? LOGIN_WINDOW_TIMEOUT_MS;

    const origin = err.origin || 'https://javdb.com';
    const existingCookies = await getCookies(origin).catch(() => [] as Cookie[]);
    const prevSnapshot = snapshotSessionCookies(existingCookies);
    const removedNames: string[] = [];

    for (const name of Object.keys(prevSnapshot)) {
        try {
            await removeCookie(origin, name);
            removedNames.push(name);
        } catch {
            // ignore individual cookie removal failures
        }
    }

    emit({
        ts: nowFn(),
        level: 'warn',
        scope: 'cookie',
        action: 'login_wall_detected',
        data: {
            origin,
            url: err.url,
            removedSessionCookies: removedNames,
        },
    });

    if (!deps.openWindow && isLoginWindowOpen()) {
        focusLoginWindow();
        job.message = '请先在弹出的登录窗口完成 JavDB 登录';
        return { resumed: false, circuitBroken: false, reason: 'already_open' };
    }

    job.message = '需要登录 JavDB，请在弹出的窗口中完成登录';

    const openWindow = deps.openWindow ?? openRealElectronLoginWindow;
    // ⚠️ 此时 pauseJob(job.id) 已完成 controller 换代，绑定新 signal 以便 cancelJob 立即销毁窗口
    const signal = job.controller.signal;
    const win = await openWindow(`${origin.replace(/\/+$/, '')}/login`, signal);

    let closedManually = false;
    win.onClosed(() => {
        closedManually = true;
    });

    const deadline = nowFn() + timeoutMs;
    let loggedIn = false;
    let timedOut = false;

    try {
        while (!job.cancelled && !signal.aborted && !closedManually && !win.isDestroyed()) {
            const curUrl = win.getUrl();
            const cookies = await getCookies(origin).catch(() => [] as Cookie[]);
            if (!isLoginPath(curUrl) && hasNewValidSessionCookie(cookies, prevSnapshot)) {
                loggedIn = true;
                win.close();
                break;
            }
            if (nowFn() >= deadline) {
                timedOut = true;
                win.close();
                break;
            }
            try {
                await sleepFn(pollIntervalMs, signal);
            } catch {
                break;
            }
        }
    } finally {
        if (!win.isDestroyed()) {
            win.destroy();
        }
    }

    if (job.cancelled || signal.aborted) {
        return { resumed: false, circuitBroken: false, reason: 'cancelled' };
    }

    if (!loggedIn) {
        const finalCookies = await getCookies(origin).catch(() => [] as Cookie[]);
        // 若用户关窗前已完成跳转并拿到新会话 Cookie，同样视为成功
        const curUrl = win.getUrl();
        if ((!curUrl || !isLoginPath(curUrl)) && hasNewValidSessionCookie(finalCookies, prevSnapshot)) {
            loggedIn = true;
        }
    }

    if (loggedIn) {
        job.message = '';
        const resumed = resumeJobFn(job.id);
        emit({
            ts: nowFn(),
            level: 'info',
            scope: 'cookie',
            action: 'login_window_resumed',
            data: { origin, resumed },
        });
        return { resumed, circuitBroken: false, reason: 'logged_in' };
    }

    job.message = timedOut
        ? '登录窗口等待超时，请手动登录后再点继续'
        : '未检测到新登录态，任务已保持暂停';
    emit({
        ts: nowFn(),
        level: 'warn',
        scope: 'cookie',
        action: timedOut ? 'login_window_timeout' : 'login_window_closed_unauthenticated',
        data: { origin },
    });
    return {
        resumed: false,
        circuitBroken: false,
        reason: timedOut ? 'timeout' : 'manual_close',
    };
}
