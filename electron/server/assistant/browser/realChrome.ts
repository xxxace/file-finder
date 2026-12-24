/**
 * 管理助手 · 真实 Chrome/Edge 会话引擎（独立 profile + CDP + `--app` 简洁窗）
 * ===========================================================================
 * 为什么需要它：
 *   Electron 内嵌的是开源 Chromium，缺少 Google Chrome 专有 Client Hints、`window.chrome`
 *   等原生身份面，面对 Cloudflare 等多层自洽性 WAF 校验会反复循环。
 *
 * 隔离与代理一致性（不假设终端用户个人浏览器怎么配）：
 *   1. 独立持久化 profile（`assistant-chrome-profile`）+ `--disable-sync` + `--disable-extensions`，
 *      与用户个人 Chrome 完全物理隔离（不混历史、书签、Cookie、账号或扩展）；
 *      不用 `--incognito`，因为独立 profile 已足够隔离，且能保留已通过的验证 Cookie 减少重复验证。
 *   2. 严格跟随应用自己的代理配置（`system` 模式不传 `--proxy-server` 让真实浏览器原生
 *      遵循 OS 系统代理/PAC/TUN；`custom` 显式传代理端点；`direct` 显式 `--no-proxy-server`）。
 *   3. 过验证、打开页面、点选、录制、接管与后续抓取共用同一进程与网络栈，不跨环境搬运 Cookie。
 *   4. 使用 `--app=` 启动，默认无地址栏/标签栏/书签栏，并复用初始锚点页，避免出现多余空标签页。
 *   5. 人机验证页（`challenge`）保持零 DOM 注入；点选/录制/接管等工具页仅在脱离挑战后注入引导条与脚本，
 *      并在释放时移除 `addScriptToEvaluateOnNewDocument` 脚本，防止污染下一次任务。
 */
import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import type { ScrapeProxyConfig } from '../../../../shared/contracts';
import config from '../../../config';
import { atomicWrite } from '../../../utils/fileAtomic';
import {
    getProxySignature,
    onScrapeProxyChange,
    readScrapeProxyConfig,
    toChromeProxyFlag,
} from '../../services/proxyConfig';
import {
    CHALLENGE_TIMEOUT,
    cookieMatchesHost,
    formatChallengeDiagnostic,
    isChallengePassReady,
    isMainFrameDocumentEvent,
    LAZY_NUDGE_AT,
    LAZY_SCROLL_SCRIPT,
    NAV_TIMEOUT,
    normalizeHostKey,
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
import { CancelledError, sleep } from './queue';

const MAX_CONCURRENT_EXTRACT_TABS = 3;
/** 空闲多久后自动退出后台 Chrome/Edge 进程，避免任务结束后任务栏一直挂着窗口 */
const IDLE_CLOSE_MS = 90_000;
export const APP_BLANK_URL = 'data:text/html,<title>File%20Finder</title>';

export function findDesktopBrowserExe(): string | null {
    const candidates = process.platform === 'win32'
        ? [
              path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Google\\Chrome\\Application\\chrome.exe'),
              path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Google\\Chrome\\Application\\chrome.exe'),
              path.join(process.env.LocalAppData || '', 'Google\\Chrome\\Application\\chrome.exe'),
              path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft\\Edge\\Application\\msedge.exe'),
              path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft\\Edge\\Application\\msedge.exe'),
          ]
        : process.platform === 'darwin'
          ? [
                '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
                '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
            ]
          : ['google-chrome', 'chromium', 'microsoft-edge'];

    for (const p of candidates) {
        if (!p) continue;
        if (!p.includes('/') && !p.includes('\\')) return p;
        if (fs.existsSync(p)) return p;
    }
    return null;
}

export function isRealChromeAvailable(): boolean {
    return findDesktopBrowserExe() !== null;
}

/**
 * 为真实 Chrome/Edge 生成代理参数：
 * - `system` 返回空数组，让 Chrome/Edge 原生遵循 OS 系统代理/PAC/TUN；
 * - `custom` 返回 `--proxy-server=...`；
 * - `direct` 返回 `--no-proxy-server`。
 */
export function resolveChromeProxyArgsForConfig(cfg: ScrapeProxyConfig): string[] {
    const flag = toChromeProxyFlag(cfg);
    return flag ? [flag] : [];
}

/**
 * 生成隔离的 Chrome 启动参数（独立 profile、禁同步、禁扩展、`--app` 无地址栏窗口）。
 */
export function buildChromeLaunchArgs(opts: {
    profileDir: string;
    port: number;
    proxyArgs: string[];
    initialUrl: string;
}): string[] {
    return [
        `--user-data-dir=${opts.profileDir}`,
        `--remote-debugging-port=${opts.port}`,
        '--remote-debugging-address=127.0.0.1',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-sync',
        '--disable-extensions',
        '--disk-cache-size=20971520',
        '--disable-component-update',
        ...opts.proxyArgs,
        `--app=${opts.initialUrl || APP_BLANK_URL}`,
    ];
}

function realBrowserHostsFile(): string {
    return path.join(config.userBasePath, 'assistant', 'real-browser-hosts.json');
}

let realBrowserHostsCache: Set<string> | null = null;

function loadRealBrowserHosts(): Set<string> {
    if (realBrowserHostsCache) return realBrowserHostsCache;
    const next = new Set<string>();
    try {
        const raw = fs.readFileSync(realBrowserHostsFile(), 'utf8');
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed)) {
            for (const item of parsed) {
                if (typeof item === 'string' && item.trim()) {
                    next.add(item.trim().toLowerCase().replace(/^www\./, ''));
                }
            }
        }
    } catch {
        // 首次使用或文件损坏时视为空集合，不阻断抓取
    }
    realBrowserHostsCache = next;
    return next;
}

async function persistRealBrowserHosts(hosts: Set<string>): Promise<void> {
    const list = [...hosts].sort();
    await atomicWrite(realBrowserHostsFile(), JSON.stringify(list, null, 2)).catch(() => undefined);
}

export function isRealChromeEnabledForUrl(url: string): boolean {
    const host = normalizeHostKey(url);
    if (!host) return false;
    return loadRealBrowserHosts().has(host);
}

export async function markRealChromeHost(url: string): Promise<void> {
    const host = normalizeHostKey(url);
    if (!host) return;
    const hosts = loadRealBrowserHosts();
    if (hosts.has(host)) return;
    hosts.add(host);
    await persistRealBrowserHosts(hosts);
}

async function getFreePort(): Promise<number> {
    return await new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.unref();
        srv.on('error', reject);
        srv.listen(0, '127.0.0.1', () => {
            const addr = srv.address();
            const port = typeof addr === 'object' && addr ? addr.port : 19226;
            srv.close(() => resolve(port));
        });
    });
}

interface PendingCdp {
    resolve: (v: unknown) => void;
    reject: (e: Error) => void;
}

interface CdpEventMessage {
    id?: number;
    method?: string;
    params?: Record<string, unknown>;
    result?: unknown;
    error?: { message?: string };
}

class CdpClient {
    private ws: WebSocket;
    private msgId = 0;
    private pending = new Map<number, PendingCdp>();
    private listeners = new Map<string, Set<(params: Record<string, unknown>) => void>>();
    private closed = false;

    private constructor(ws: WebSocket) {
        this.ws = ws;
        ws.addEventListener('message', (ev) => {
            if (this.ws !== ws) return;
            let msg: CdpEventMessage;
            try {
                msg = JSON.parse(String(ev.data)) as CdpEventMessage;
            } catch {
                return;
            }
            if (typeof msg.id === 'number' && this.pending.has(msg.id)) {
                const entry = this.pending.get(msg.id)!;
                this.pending.delete(msg.id);
                if (msg.error) entry.reject(new Error(msg.error.message || 'CDP error'));
                else entry.resolve(msg.result);
                return;
            }
            if (msg.method) {
                const handlers = this.listeners.get(msg.method);
                if (handlers) {
                    const params = msg.params ?? {};
                    for (const fn of [...handlers]) fn(params);
                }
            }
        });
        ws.addEventListener('close', () => {
            this.closed = true;
            this.rejectAll('CDP connection closed');
        });
    }

    static async connect(wsUrl: string): Promise<CdpClient> {
        const ws = new WebSocket(wsUrl);
        await new Promise<void>((resolve, reject) => {
            const onOpen = () => {
                ws.removeEventListener('error', onErr);
                resolve();
            };
            const onErr = () => {
                ws.removeEventListener('open', onOpen);
                reject(new Error('Chrome WebSocket 连接失败'));
            };
            ws.addEventListener('open', onOpen, { once: true });
            ws.addEventListener('error', onErr, { once: true });
        });
        return new CdpClient(ws);
    }

    private rejectAll(reason: string): void {
        for (const [, entry] of this.pending) entry.reject(new Error(reason));
        this.pending.clear();
    }

    isOpen(): boolean {
        return !this.closed && this.ws.readyState === WebSocket.OPEN;
    }

    on(method: string, fn: (params: Record<string, unknown>) => void): () => void {
        let set = this.listeners.get(method);
        if (!set) {
            set = new Set();
            this.listeners.set(method, set);
        }
        set.add(fn);
        return () => {
            set?.delete(fn);
        };
    }

    send<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
        return new Promise((resolve, reject) => {
            if (!this.isOpen()) {
                reject(new Error('Chrome CDP 未连接'));
                return;
            }
            const id = ++this.msgId;
            this.pending.set(id, {
                resolve: resolve as (v: unknown) => void,
                reject,
            });
            try {
                this.ws.send(JSON.stringify({ id, method, params }));
            } catch (err) {
                this.pending.delete(id);
                reject(err instanceof Error ? err : new Error(String(err)));
            }
        });
    }

    async evalJs<T = unknown>(expression: string): Promise<T> {
        const res = await this.send<{ result?: { value?: T }; exceptionDetails?: { text?: string } }>('Runtime.evaluate', {
            expression,
            awaitPromise: true,
            returnByValue: true,
        });
        if (res.exceptionDetails) {
            throw new Error(res.exceptionDetails.text || 'Chrome script evaluate failed');
        }
        return res.result?.value as T;
    }

    close(): void {
        this.closed = true;
        this.rejectAll('CDP connection closed');
        try {
            this.ws.close();
        } catch {
            // ignore
        }
    }
}

class Semaphore {
    private active = 0;
    private queue: Array<() => void> = [];
    constructor(private readonly max: number) {}

    async acquire(signal?: AbortSignal): Promise<boolean> {
        if (signal?.aborted) return false;
        if (this.active < this.max) {
            this.active += 1;
            return true;
        }
        return await new Promise<boolean>((resolve) => {
            let settled = false;
            const onAbort = () => {
                if (settled) return;
                settled = true;
                this.queue = this.queue.filter((fn) => fn !== grant);
                resolve(false);
            };
            const grant = () => {
                if (settled) return;
                settled = true;
                signal?.removeEventListener('abort', onAbort);
                this.active += 1;
                resolve(true);
            };
            signal?.addEventListener('abort', onAbort, { once: true });
            this.queue.push(grant);
        });
    }

    release(): void {
        this.active = Math.max(0, this.active - 1);
        const next = this.queue.shift();
        if (next) next();
    }
}

interface ExtractOptions<T> {
    timeoutMs?: number;
    deadline?: number;
    signal?: AbortSignal;
    isReady?: (data: T) => boolean;
    captureSnapshot?: boolean;
    show?: boolean;
}

export interface RealChromeInteractiveOptions {
    url: string;
    guideScript?: string;
    injectScript: string;
    readScript: string;
    clearScript?: string;
    challengeWaitMs?: number;
    maxWaitMs?: number;
    pollMs?: number;
    signal?: AbortSignal;
}

export interface RealChromeInteractiveResult {
    ok: boolean;
    value: unknown;
    err?: string;
    cancelled?: boolean;
    finalUrl?: string;
    title?: string;
}

interface VisibleTabLease {
    targetId: string;
    pageCdp: CdpClient;
    reusedAnchor: boolean;
    alreadyNavigated: boolean;
}

class AssistantChromeSession {
    private proc: ChildProcess | null = null;
    private browserCdp: CdpClient | null = null;
    private port = 0;
    private anchorTargetId: string | null = null;
    private anchorInUse = false;
    private launching: Promise<void> | null = null;
    private activeProxySignature: string | null = null;
    private extractSemaphore = new Semaphore(MAX_CONCURRENT_EXTRACT_TABS);
    private activeExtracts = 0;
    private visiblePages = new Map<string, string>();
    private visiblePageSeq = 0;
    private idleCloseTimer: ReturnType<typeof setTimeout> | null = null;

    private cancelIdleClose(): void {
        if (this.idleCloseTimer) {
            clearTimeout(this.idleCloseTimer);
            this.idleCloseTimer = null;
        }
    }

    private scheduleIdleClose(): void {
        this.cancelIdleClose();
        if (!this.isAlive() || this.launching || this.anchorInUse || this.visiblePages.size > 0 || this.activeExtracts > 0) {
            return;
        }
        const timer = setTimeout(() => {
            this.idleCloseTimer = null;
            if (this.launching || this.anchorInUse || this.visiblePages.size > 0 || this.activeExtracts > 0) {
                return;
            }
            console.info('[realChrome] idle timeout reached, closing background browser');
            void this.close();
        }, IDLE_CLOSE_MS);
        timer.unref();
        this.idleCloseTimer = timer;
    }

    isAlive(): boolean {
        return Boolean(this.proc && this.proc.exitCode === null && this.browserCdp?.isOpen());
    }

    async close(): Promise<void> {
        this.cancelIdleClose();
        this.browserCdp?.close();
        this.browserCdp = null;
        this.anchorTargetId = null;
        this.anchorInUse = false;
        this.visiblePages.clear();
        if (this.proc && this.proc.exitCode === null) {
            try {
                this.proc.kill();
            } catch {
                // ignore
            }
        }
        this.proc = null;
        this.activeProxySignature = null;
    }

    async syncProxy(nextSignature: string): Promise<void> {
        if (this.activeProxySignature !== null && this.activeProxySignature !== nextSignature) {
            await this.close();
        }
    }

    /**
     * 确保真实 Chrome/Edge 已启动。
     * `initialUrl` + `startVisible` 让冷启动的可见任务（验证/打开/点选/录制/接管）直接
     * 落在目标 URL 的 `--app` 单窗口上，不再先闪一个空窗口或留下多余空标签页。
     */
    async ensureReady(opts?: { signal?: AbortSignal; initialUrl?: string; startVisible?: boolean }): Promise<boolean> {
        this.cancelIdleClose();
        if (this.isAlive()) {
            const cfg = await readScrapeProxyConfig();
            const nextSig = getProxySignature(cfg);
            if (this.activeProxySignature === nextSig) return false;
            await this.close();
        }
        if (this.launching) {
            await this.launching;
            return false;
        }
        let coldStarted = false;
        this.launching = this.startInternal(opts?.signal, opts?.initialUrl, !!opts?.startVisible)
            .then(() => {
                coldStarted = true;
            })
            .finally(() => {
                this.launching = null;
            });
        try {
            await this.launching;
            return coldStarted;
        } catch (err) {
            await this.close();
            throw err;
        }
    }

    private async startInternal(signal?: AbortSignal, initialUrl?: string, startVisible = false): Promise<void> {
        await this.close();
        const exe = findDesktopBrowserExe();
        if (!exe) {
            throw new Error('未在本机找到 Chrome 或 Edge');
        }

        const profileDir = path.join(config.userBasePath, 'assistant-chrome-profile');
        fs.mkdirSync(profileDir, { recursive: true });
        this.port = await getFreePort();
        const cfg = await readScrapeProxyConfig();
        this.activeProxySignature = getProxySignature(cfg);
        const proxyArgs = resolveChromeProxyArgsForConfig(cfg);
        const launchUrl = initialUrl && /^https?:\/\//i.test(initialUrl) ? initialUrl : APP_BLANK_URL;

        const args = buildChromeLaunchArgs({
            profileDir,
            port: this.port,
            proxyArgs,
            initialUrl: launchUrl,
        });

        const proc = spawn(exe, args, { stdio: 'ignore', detached: false });
        this.proc = proc;
        proc.once('exit', () => {
            if (this.proc === proc) {
                this.browserCdp?.close();
                this.browserCdp = null;
                this.anchorTargetId = null;
                this.anchorInUse = false;
                this.visiblePages.clear();
                this.proc = null;
                this.activeProxySignature = null;
            }
        });

        let browserWsUrl: string | null = null;
        for (let i = 0; i < 40; i++) {
            if (signal?.aborted) throw new Error('aborted');
            if (proc.exitCode !== null) {
                throw new Error('Chrome 浏览器启动后被关闭');
            }
            try {
                const version = (await fetch(`http://127.0.0.1:${this.port}/json/version`).then((r) => r.json())) as {
                    webSocketDebuggerUrl?: string;
                };
                if (version?.webSocketDebuggerUrl) {
                    browserWsUrl = version.webSocketDebuggerUrl;
                    break;
                }
            } catch {
                // wait for CDP port
            }
            await sleep(250, signal);
        }

        if (!browserWsUrl) {
            throw new Error('连接 Chrome 调试端口超时');
        }

        this.browserCdp = await CdpClient.connect(browserWsUrl);
        await this.browserCdp.send('Target.setDiscoverTargets', { discover: true }).catch(() => undefined);
        this.browserCdp.on('Target.targetDestroyed', (params) => {
            const destroyedId = typeof params.targetId === 'string' ? params.targetId : '';
            if (!destroyedId) return;
            if (destroyedId === this.anchorTargetId) {
                this.anchorTargetId = null;
                this.anchorInUse = false;
            }
            for (const [id, targetId] of [...this.visiblePages.entries()]) {
                if (targetId === destroyedId) this.visiblePages.delete(id);
            }
            this.scheduleIdleClose();
        });

        try {
            const list = (await fetch(`http://127.0.0.1:${this.port}/json/list`).then((r) => r.json())) as Array<{
                id?: string;
                type?: string;
                webSocketDebuggerUrl?: string;
            }>;
            const anchor = list.find((t) => t.type === 'page' && t.id);
            this.anchorTargetId = anchor?.id ?? null;
            if (!startVisible && anchor?.webSocketDebuggerUrl) {
                const anchorCdp = await CdpClient.connect(anchor.webSocketDebuggerUrl).catch(() => null);
                if (anchorCdp) {
                    await this.setWindowStateForTarget(anchorCdp, 'minimized');
                    anchorCdp.close();
                }
            }
        } catch {
            this.anchorTargetId = null;
        }
    }

    private async findPageWsUrl(targetId: string): Promise<string> {
        for (let i = 0; i < 20; i++) {
            try {
                const list = (await fetch(`http://127.0.0.1:${this.port}/json/list`).then((r) => r.json())) as Array<{
                    id?: string;
                    webSocketDebuggerUrl?: string;
                }>;
                const match = list.find((t) => t.id === targetId && t.webSocketDebuggerUrl);
                if (match?.webSocketDebuggerUrl) return match.webSocketDebuggerUrl;
            } catch {
                // ignore transient CDP listing errors while tab is initializing
            }
            await sleep(100);
        }
        throw new Error('无法连接 Chrome 标签页调试通道');
    }

    private async getMainFrameId(pageCdp: CdpClient): Promise<string> {
        try {
            const tree = await pageCdp.send<{ frameTree?: { frame?: { id?: string } } }>('Page.getFrameTree');
            return tree.frameTree?.frame?.id || '';
        } catch {
            return '';
        }
    }

    private async setWindowStateForTarget(pageCdp: CdpClient, windowState: 'minimized' | 'normal'): Promise<void> {
        try {
            const res = await pageCdp.send<{ windowId?: number }>('Browser.getWindowForTarget');
            if (typeof res?.windowId === 'number') {
                await pageCdp.send('Browser.setWindowBounds', {
                    windowId: res.windowId,
                    bounds: { windowState },
                });
            }
        } catch {
            // ignore unsupported window state call
        }
    }

    private async getCookieNamesForUrl(pageCdp: CdpClient, url: string): Promise<string[]> {
        try {
            const res = await pageCdp.send<{ cookies?: Array<{ name?: string }> }>('Network.getCookies', {
                urls: [url],
            });
            return (res.cookies ?? []).map((c) => c.name || '').filter(Boolean);
        } catch {
            return [];
        }
    }

    private async attachPageCdp(targetId: string): Promise<CdpClient> {
        const pageWsUrl = await this.findPageWsUrl(targetId);
        const pageCdp = await CdpClient.connect(pageWsUrl);
        await pageCdp.send('Page.enable');
        await pageCdp.send('Runtime.enable');
        await pageCdp.send('Network.enable');
        return pageCdp;
    }

    private async openTab(url: string, background: boolean, newWindow = false): Promise<{ targetId: string; pageCdp: CdpClient }> {
        if (!this.browserCdp) throw new Error('Chrome 尚未启动');
        const created = await this.browserCdp.send<{ targetId?: string }>('Target.createTarget', {
            url,
            background,
            ...(newWindow ? { newWindow: true } : {}),
        });
        if (!created?.targetId) throw new Error('无法创建 Chrome 标签页');
        const pageCdp = await this.attachPageCdp(created.targetId);
        return { targetId: created.targetId, pageCdp };
    }

    /**
     * 申请一个前台可见窗：
     * - 冷启动直接复用 `--app=<url>` 创建的单窗口；
     * - 热启动且锚点页空闲时复用锚点页（无多余空标签）；
     * - 若锚点页正被另一个可见任务占用，则另开独立窗口。
     */
    private async acquireVisibleTab(url: string, signal?: AbortSignal): Promise<VisibleTabLease> {
        const coldStarted = await this.ensureReady({ signal, initialUrl: url, startVisible: true });
        if (coldStarted && this.anchorTargetId) {
            this.anchorInUse = true;
            const pageCdp = await this.attachPageCdp(this.anchorTargetId);
            await this.setWindowStateForTarget(pageCdp, 'normal');
            await pageCdp.send('Page.bringToFront').catch(() => undefined);
            return {
                targetId: this.anchorTargetId,
                pageCdp,
                reusedAnchor: true,
                alreadyNavigated: true,
            };
        }
        if (this.anchorTargetId && !this.anchorInUse) {
            this.anchorInUse = true;
            const pageCdp = await this.attachPageCdp(this.anchorTargetId);
            await this.setWindowStateForTarget(pageCdp, 'normal');
            await pageCdp.send('Page.bringToFront').catch(() => undefined);
            return {
                targetId: this.anchorTargetId,
                pageCdp,
                reusedAnchor: true,
                alreadyNavigated: false,
            };
        }
        const opened = await this.openTab(url, false, true);
        await this.setWindowStateForTarget(opened.pageCdp, 'normal');
        await opened.pageCdp.send('Page.bringToFront').catch(() => undefined);
        return {
            targetId: opened.targetId,
            pageCdp: opened.pageCdp,
            reusedAnchor: false,
            alreadyNavigated: true,
        };
    }

    private async releaseVisibleTab(lease: VisibleTabLease, minimizeIfAnchor = true): Promise<void> {
        if (lease.reusedAnchor) {
            if (lease.pageCdp.isOpen() && minimizeIfAnchor) {
                await lease.pageCdp.send('Page.navigate', { url: APP_BLANK_URL }).catch(() => undefined);
                await this.setWindowStateForTarget(lease.pageCdp, 'minimized');
            }
            lease.pageCdp.close();
            this.anchorInUse = false;
            this.scheduleIdleClose();
            return;
        }
        lease.pageCdp.close();
        if (this.browserCdp?.isOpen() && lease.targetId) {
            await this.browserCdp.send('Target.closeTarget', { targetId: lease.targetId }).catch(() => undefined);
        }
        this.scheduleIdleClose();
    }

    private async closeTab(targetId: string, pageCdp?: CdpClient | null): Promise<void> {
        pageCdp?.close();
        if (this.browserCdp?.isOpen() && targetId && targetId !== this.anchorTargetId) {
            await this.browserCdp.send('Target.closeTarget', { targetId }).catch(() => undefined);
        }
    }

    async clearSiteCookies(targetUrl: string): Promise<boolean> {
        if (!this.isAlive() || !this.browserCdp) return true;
        const hostKey = normalizeHostKey(targetUrl);
        if (!hostKey) return false;
        let tabId = '';
        let pageCdp: CdpClient | null = null;
        try {
            const opened = await this.openTab('about:blank', true);
            tabId = opened.targetId;
            pageCdp = opened.pageCdp;
            for (const origin of siblingOriginsOf(targetUrl)) {
                await pageCdp.send('Storage.clearDataForOrigin', {
                    origin,
                    storageTypes: 'local_storage,session_storage,indexeddb,cache_storage,service_workers',
                }).catch(() => undefined);
            }
            const res = await pageCdp.send<{ cookies?: Array<{ name: string; domain: string; path: string }> }>(
                'Network.getAllCookies',
            );
            for (const c of res.cookies ?? []) {
                if (cookieMatchesHost(c.domain || '', hostKey)) {
                    await pageCdp.send('Network.deleteCookies', {
                        name: c.name,
                        domain: c.domain,
                        path: c.path || '/',
                    }).catch(() => undefined);
                }
            }
            return true;
        } catch {
            return false;
        } finally {
            if (tabId) await this.closeTab(tabId, pageCdp);
        }
    }

    /** 人工过验证：保持页面零 DOM 注入，以免干扰 Cloudflare / WAF 脚本 */
    async passChallenge(url: string, signal?: AbortSignal): Promise<ChallengeResult> {
        let lease: VisibleTabLease | null = null;
        let targetGone = false;
        let offDestroyed: (() => void) | null = null;
        let mainStatus = 0;
        let lastProbe: WafProbeState | null = null;

        try {
            lease = await this.acquireVisibleTab(url, signal);
            const { targetId, pageCdp, alreadyNavigated } = lease;
            const mainFrameId = await this.getMainFrameId(pageCdp);

            offDestroyed = this.browserCdp!.on('Target.targetDestroyed', (params) => {
                if (params.targetId === targetId) targetGone = true;
            });

            pageCdp.on('Network.responseReceived', (params) => {
                if (!isMainFrameDocumentEvent(params, mainFrameId)) return;
                const resp = params.response as { status?: number } | undefined;
                if (typeof resp?.status === 'number' && resp.status > 0) mainStatus = resp.status;
            });

            if (!alreadyNavigated) {
                await pageCdp.send('Page.navigate', { url }).catch(() => undefined);
            }

            const deadline = Date.now() + CHALLENGE_TIMEOUT;
            let passStreak = 0;

            while (Date.now() < deadline) {
                if (signal?.aborted || targetGone || !this.isAlive() || !pageCdp.isOpen()) {
                    console.info(formatChallengeDiagnostic({
                        engine: 'chrome',
                        outcome: 'abandoned',
                        finalUrl: lastProbe?.url || url,
                        httpStatus: mainStatus,
                        title: lastProbe?.title,
                    }));
                    return { ok: false, timeout: false, abandoned: true };
                }

                let probe: WafProbeState | null = null;
                try {
                    probe = await pageCdp.evalJs<WafProbeState>(WAF_DETECT);
                    lastProbe = probe;
                } catch {
                    probe = null;
                }

                if (isChallengePassReady(probe, mainStatus)) {
                    passStreak += 1;
                    if (passStreak >= REQUIRED_CHALLENGE_PASS_STREAK) {
                        const finalUrl = probe?.url || url;
                        const cookieNames = await this.getCookieNamesForUrl(pageCdp, finalUrl);
                        await markRealChromeHost(finalUrl);
                        await markRealChromeHost(url);
                        console.info(formatChallengeDiagnostic({
                            engine: 'chrome',
                            outcome: 'ok',
                            finalUrl,
                            httpStatus: mainStatus,
                            title: probe?.title,
                            cookieNames,
                        }));
                        return { ok: true, timeout: false, abandoned: false };
                    }
                } else {
                    passStreak = 0;
                }

                await sleep(POLL_INTERVAL, signal);
            }

            const cookieNames = await this.getCookieNamesForUrl(pageCdp, lastProbe?.url || url);
            console.info(formatChallengeDiagnostic({
                engine: 'chrome',
                outcome: 'timeout',
                finalUrl: lastProbe?.url || url,
                httpStatus: mainStatus,
                title: lastProbe?.title,
                cookieNames,
            }));
            return { ok: false, timeout: true, abandoned: false };
        } catch (err) {
            if (signal?.aborted || err instanceof CancelledError) {
                console.info(formatChallengeDiagnostic({
                    engine: 'chrome',
                    outcome: 'abandoned',
                    finalUrl: lastProbe?.url || url,
                    httpStatus: mainStatus,
                    title: lastProbe?.title,
                }));
                return { ok: false, timeout: false, abandoned: true };
            }
            console.error('[realChrome] passChallenge failed:', err);
            return { ok: false, timeout: false, abandoned: true };
        } finally {
            offDestroyed?.();
            if (lease) await this.releaseVisibleTab(lease, true);
        }
    }

    /**
     * 交互式工具窗（点选 / 录制 / 接管共用）：
     * 1. 先在零注入状态等待脱离 WAF（用户可直接在真实 Chrome 窗口过验证）；
     * 2. 脱离后才挂载引导条与交互脚本，并注册 `addScriptToEvaluateOnNewDocument` 跨导航常驻；
     * 3. 退出时移除常驻脚本并重置/收起窗口，防止污染下一次任务。
     */
    async runInteractive(opts: RealChromeInteractiveOptions): Promise<RealChromeInteractiveResult> {
        const challengeWaitMs = opts.challengeWaitMs ?? CHALLENGE_TIMEOUT;
        const maxWaitMs = opts.maxWaitMs ?? 10 * 60 * 1000;
        const pollMs = opts.pollMs ?? 400;

        let lease: VisibleTabLease | null = null;
        let targetGone = false;
        let offDestroyed: (() => void) | null = null;
        let injectedScriptId: string | null = null;
        let lastUrl = opts.url;
        let lastTitle = '';

        try {
            lease = await this.acquireVisibleTab(opts.url, opts.signal);
            const { targetId, pageCdp, alreadyNavigated } = lease;

            offDestroyed = this.browserCdp!.on('Target.targetDestroyed', (params) => {
                if (params.targetId === targetId) targetGone = true;
            });

            if (!alreadyNavigated) {
                await pageCdp.send('Page.navigate', { url: opts.url }).catch(() => undefined);
            }

            const gone = () => targetGone || !!opts.signal?.aborted || !this.isAlive() || !pageCdp.isOpen();

            // 阶段 1：零注入等待脱离 WAF 挑战
            const cfDeadline = Date.now() + challengeWaitMs;
            while (Date.now() < cfDeadline) {
                if (gone()) return { ok: false, value: null, cancelled: true };
                let probe: WafProbeState | null = null;
                try {
                    probe = await pageCdp.evalJs<WafProbeState>(WAF_DETECT);
                } catch {
                    probe = null;
                }
                if (probe && !probe.cf && /^https?:\/\//i.test(probe.url || '')) {
                    lastUrl = probe.url || lastUrl;
                    lastTitle = probe.title || lastTitle;
                    await markRealChromeHost(lastUrl);
                    await markRealChromeHost(opts.url);
                    break;
                }
                await sleep(POLL_INTERVAL, opts.signal);
            }

            if (gone()) return { ok: false, value: null, cancelled: true };

            if (opts.clearScript) {
                await pageCdp.evalJs(opts.clearScript).catch(() => undefined);
            }

            // 阶段 2：仅在通过验证后挂引导条与点选/录制/接管脚本（用 `;` 分隔相邻 IIFE，防止 `})()\n(function(){` 语法碰撞）
            const combinedScript = [opts.guideScript, opts.injectScript]
                .filter((s): s is string => !!s && s.trim().length > 0)
                .map((s) => `${s.trim()};`)
                .join('\n');
            if (combinedScript) {
                try {
                    const added = await pageCdp.send<{ identifier?: string }>('Page.addScriptToEvaluateOnNewDocument', {
                        source: combinedScript,
                    });
                    injectedScriptId = added?.identifier ?? null;
                } catch {
                    injectedScriptId = null;
                }
            }

            const deadline = Date.now() + maxWaitMs;
            while (Date.now() < deadline) {
                if (gone()) return { ok: false, value: null, cancelled: true };
                if (combinedScript) {
                    await pageCdp.evalJs(combinedScript).catch(() => undefined);
                }
                let r: { done?: boolean; value?: unknown } | null = null;
                try {
                    r = await pageCdp.evalJs<{ done?: boolean; value?: unknown }>(opts.readScript);
                } catch {
                    r = null;
                }
                if (r && r.done) {
                    try {
                        const meta = await pageCdp.evalJs<{ url?: string; title?: string }>(
                            `({ url: location.href, title: document.title || '' })`,
                        );
                        lastUrl = meta?.url || lastUrl;
                        lastTitle = meta?.title || lastTitle;
                    } catch {
                        // ignore
                    }
                    return { ok: true, value: r.value, finalUrl: lastUrl, title: lastTitle };
                }
                await sleep(pollMs, opts.signal);
            }

            return { ok: false, value: null, err: 'timeout', finalUrl: lastUrl, title: lastTitle };
        } catch (err) {
            if (opts.signal?.aborted || err instanceof CancelledError) {
                return { ok: false, value: null, cancelled: true };
            }
            console.error('[realChrome] runInteractive failed:', err);
            return {
                ok: false,
                value: null,
                cancelled: false,
                err: err instanceof Error ? err.message : String(err),
            };
        } finally {
            offDestroyed?.();
            if (injectedScriptId && lease?.pageCdp.isOpen()) {
                await lease.pageCdp.send('Page.removeScriptToEvaluateOnNewDocument', {
                    identifier: injectedScriptId,
                }).catch(() => undefined);
            }
            if (lease) await this.releaseVisibleTab(lease, true);
        }
    }

    async openVisiblePage(url: string): Promise<{ ok: boolean; id?: string; err?: string }> {
        let lease: VisibleTabLease | null = null;
        let id = '';
        try {
            lease = await this.acquireVisibleTab(url);
            const { targetId, pageCdp, alreadyNavigated } = lease;
            id = `rc-${++this.visiblePageSeq}`;
            this.visiblePages.set(id, targetId);
            await markRealChromeHost(url);
            if (!alreadyNavigated) {
                await pageCdp.send('Page.navigate', { url }).catch(() => undefined);
            }
            pageCdp.close();
            console.info(`[realChrome] opened visible page id=${id} url=${url}`);
            return { ok: true, id };
        } catch (err) {
            if (id) this.visiblePages.delete(id);
            if (lease) await this.releaseVisibleTab(lease, true).catch(() => undefined);
            console.error('[realChrome] openVisiblePage failed:', err);
            return { ok: false, err: err instanceof Error ? err.message : String(err) };
        }
    }

    async getVisiblePageUrl(id: string): Promise<string | null> {
        const targetId = this.visiblePages.get(id);
        if (!targetId || !this.isAlive()) {
            this.visiblePages.delete(id);
            return null;
        }
        try {
            const list = (await fetch(`http://127.0.0.1:${this.port}/json/list`).then((r) => r.json())) as Array<{
                id?: string;
                url?: string;
            }>;
            const match = list.find((t) => t.id === targetId);
            if (!match) {
                this.visiblePages.delete(id);
                return null;
            }
            return match.url || null;
        } catch {
            return null;
        }
    }

    async extract<T>(url: string, script: string, opts: ExtractOptions<T> = {}): Promise<FetchResult<T>> {
        const { timeoutMs = POLL_TIMEOUT, signal, captureSnapshot = true, show = false } = opts;
        const deadline = opts.deadline ?? Date.now() + NAV_TIMEOUT + timeoutMs;
        const aborted: FetchResult<T> = { ok: false, cf: false, err: 'aborted' };

        const acquired = await this.extractSemaphore.acquire(signal);
        if (!acquired || signal?.aborted) return aborted;

        this.cancelIdleClose();
        this.activeExtracts += 1;
        let targetId = '';
        let pageCdp: CdpClient | null = null;
        let offDestroyed: (() => void) | null = null;
        let targetGone = false;

        try {
            await this.ensureReady({ signal });
            if (signal?.aborted) return aborted;

            const opened = await this.openTab('about:blank', !show, show);
            targetId = opened.targetId;
            pageCdp = opened.pageCdp;

            offDestroyed = this.browserCdp!.on('Target.targetDestroyed', (params) => {
                if (params.targetId === targetId) targetGone = true;
            });

            if (show) {
                await this.setWindowStateForTarget(pageCdp, 'normal');
                await pageCdp.send('Page.bringToFront').catch(() => undefined);
            }

            let httpStatus = 0;
            const mainFrameId = await this.getMainFrameId(pageCdp);
            let navErrText = '';
            pageCdp.on('Network.responseReceived', (params) => {
                if (!isMainFrameDocumentEvent(params, mainFrameId)) return;
                const resp = params.response as { status?: number } | undefined;
                if (typeof resp?.status === 'number' && resp.status > 0) httpStatus = resp.status;
            });
            pageCdp.on('Network.loadingFailed', (params) => {
                if (!isMainFrameDocumentEvent(params, mainFrameId)) return;
                const errText = String(params.errorText || '');
                if (/ERR_CONNECTION_CLOSED|ERR_CONNECTION_RESET|ERR_CONNECTION_REFUSED|ERR_NAME_NOT_RESOLVED|ERR_SSL_|ERR_CERT_|ERR_CONNECTION_TIMED_OUT/.test(errText)) {
                    navErrText = errText;
                }
            });

            const initialNavWait = Math.min(6_000, NAV_TIMEOUT, Math.max(deadline - Date.now(), 0));
            await Promise.race([
                pageCdp.send('Page.navigate', { url }).catch(() => undefined),
                sleep(initialNavWait, signal).catch(() => undefined),
            ]);

            let lastCf = false;
            let lastInteractive = false;
            let wafSince = 0;
            let tries = 0;
            let lastData: T | undefined;
            let curUrl = url;

            const snapOf = async (): Promise<PageSnapshot | undefined> => {
                if (!captureSnapshot || !pageCdp?.isOpen()) return undefined;
                try {
                    const snap = await pageCdp.evalJs<PageSnapshot | null>(SNAPSHOT_SCRIPT);
                    if (!snap || typeof snap.html !== 'string') return undefined;
                    return { url: String(snap.url || ''), title: String(snap.title || ''), html: snap.html };
                } catch {
                    return undefined;
                }
            };

            while (Date.now() < deadline) {
                if (signal?.aborted || targetGone || !pageCdp.isOpen()) return aborted;

                if (navErrText) {
                    return {
                        ok: false,
                        cf: WAF_STATUS.has(httpStatus),
                        err: WAF_STATUS.has(httpStatus) ? 'cloudflare' : 'net',
                        netErr: navErrText,
                    };
                }

                let cfInfo: WafProbeState | undefined;
                try {
                    cfInfo = await pageCdp.evalJs<WafProbeState>(WAF_DETECT);
                } catch {
                    await sleep(POLL_INTERVAL, signal);
                    continue;
                }
                lastCf = !!cfInfo?.cf;
                lastInteractive = !!cfInfo?.interactive;
                wafSince = lastCf ? (wafSince || Date.now()) : 0;
                if (cfInfo?.url) curUrl = cfInfo.url;

                let data: unknown;
                try {
                    data = await pageCdp.evalJs<unknown>(script);
                } catch {
                    await sleep(POLL_INTERVAL, signal);
                    continue;
                }
                if (data !== undefined && data !== null) lastData = data as T;
                const ready = opts.isReady ? (data !== undefined && data !== null && opts.isReady(data as T)) : !!data;
                if (ready) return { ok: true, cf: false, data: data as T, finalUrl: curUrl };

                if (cfInfo?.login) {
                    return {
                        ok: false,
                        cf: false,
                        err: 'login',
                        httpStatus: httpStatus || undefined,
                        finalUrl: curUrl,
                        data: lastData,
                        snapshot: await snapOf(),
                    };
                }

                if (httpStatus >= 400 && !WAF_STATUS.has(httpStatus) && !lastCf && tries >= 1) {
                    return {
                        ok: false,
                        cf: false,
                        err: 'http',
                        httpStatus,
                        finalUrl: curUrl,
                        data: lastData,
                        snapshot: await snapOf(),
                    };
                }
                if (WAF_STATUS.has(httpStatus) && !lastCf && tries >= 1) {
                    return {
                        ok: false,
                        cf: true,
                        err: 'cloudflare',
                        httpStatus,
                        finalUrl: curUrl,
                        data: lastData,
                        snapshot: await snapOf(),
                    };
                }

                const wafBudget = lastInteractive ? WAF_INTERACTIVE_GIVE_UP_MS : WAF_GIVE_UP_MS;
                if (wafSince && Date.now() - wafSince >= wafBudget) break;
                tries += 1;
                if (!lastCf && (tries === LAZY_NUDGE_AT || tries === LAZY_NUDGE_AT + 1)) {
                    await pageCdp.evalJs(LAZY_SCROLL_SCRIPT).catch(() => undefined);
                }
                await sleep(POLL_INTERVAL, signal);
            }

            if (signal?.aborted) return aborted;
            const blockedNow = lastCf || WAF_STATUS.has(httpStatus);
            const isHttpErr = !blockedNow && httpStatus >= 400;
            return {
                ok: false,
                cf: blockedNow,
                err: blockedNow ? 'cloudflare' : isHttpErr ? 'http' : 'timeout',
                httpStatus: httpStatus || undefined,
                finalUrl: curUrl,
                data: lastData,
                snapshot: await snapOf(),
            };
        } catch (err) {
            if (signal?.aborted || err instanceof CancelledError) return aborted;
            console.error('[realChrome] extract failed:', err);
            return { ok: false, cf: false, err: 'timeout' };
        } finally {
            offDestroyed?.();
            if (targetId) await this.closeTab(targetId, pageCdp);
            this.activeExtracts = Math.max(0, this.activeExtracts - 1);
            this.extractSemaphore.release();
            this.scheduleIdleClose();
        }
    }
}

const singleton = new AssistantChromeSession();
if (typeof onScrapeProxyChange === 'function') {
    onScrapeProxyChange((_cfg, signature) => singleton.syncProxy(signature));
}

export async function passChallengeViaRealChrome(url: string, signal?: AbortSignal): Promise<ChallengeResult> {
    return singleton.passChallenge(url, signal);
}

export async function extractViaRealChrome<T>(
    url: string,
    script: string,
    opts?: ExtractOptions<T>,
): Promise<FetchResult<T>> {
    return singleton.extract<T>(url, script, opts);
}

export async function clearRealChromeSiteCookies(targetUrl: string): Promise<boolean> {
    return singleton.clearSiteCookies(targetUrl);
}

export async function openVisiblePageViaRealChrome(url: string): Promise<{ ok: boolean; id?: string; err?: string }> {
    return singleton.openVisiblePage(url);
}

export async function visiblePageUrlViaRealChrome(id: string): Promise<string | null> {
    return singleton.getVisiblePageUrl(id);
}

export async function runInteractiveViaRealChrome(
    opts: RealChromeInteractiveOptions,
): Promise<RealChromeInteractiveResult> {
    return singleton.runInteractive(opts);
}

export async function closeAssistantChromeSession(): Promise<void> {
    await singleton.close();
}
