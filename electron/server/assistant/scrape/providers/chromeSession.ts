import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { session } from 'electron';
import config from '../../../../config';
import {
    applyScrapeProxyToSession,
    getProxySignature,
    onScrapeProxyChange,
    readScrapeProxyConfig,
    toChromeProxyFlag,
} from '../../../services/proxyConfig';
import { PARTITION } from '../../browser/siteFetch';
import {
    CloudflareChallengeError,
    HttpBlockedError,
    ParseError,
    RequestTimeoutError,
    UserCancelledError,
} from '../types';
import { hasMinnanoChallenge, MINNANO_BASE } from './minnanoParser';

const DEFAULT_TIMEOUT_MS = 30_000;

function sleepMs(ms: number, signal?: AbortSignal): Promise<void> {
    if (ms <= 0) return Promise.resolve();
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            reject(new UserCancelledError());
            return;
        }
        const onAbort = () => {
            clearTimeout(timer);
            reject(new UserCancelledError());
        };
        const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
        }, ms);
        signal?.addEventListener('abort', onAbort, { once: true });
    });
}

function findDesktopBrowserExe(): string | null {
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

async function getFreePort(): Promise<number> {
    return await new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.unref();
        srv.on('error', reject);
        srv.listen(0, '127.0.0.1', () => {
            const addr = srv.address();
            const port = typeof addr === 'object' && addr ? addr.port : 19225;
            srv.close(() => resolve(port));
        });
    });
}

async function resolveEffectiveProxyArg(): Promise<{ arg: string | null; signature: string }> {
    const cfg = await readScrapeProxyConfig();
    const signature = getProxySignature(cfg);
    if (cfg.mode !== 'system') {
        return { arg: toChromeProxyFlag(cfg), signature };
    }
    await applyScrapeProxyToSession(cfg);
    try {
        const ses = session?.fromPartition?.(PARTITION);
        if (ses && typeof ses.resolveProxy === 'function') {
            const raw = await ses.resolveProxy(`${MINNANO_BASE}/`);
            const match = /\bPROXY\s+([^;\s]+)/i.exec(raw || '');
            if (match?.[1]) return { arg: `--proxy-server=http://${match[1]}`, signature };
            const socks = /\bSOCKS5?\s+([^;\s]+)/i.exec(raw || '');
            if (socks?.[1]) return { arg: `--proxy-server=socks5://${socks[1]}`, signature };
        }
    } catch {
        // ignore in test or non-Electron context
    }
    return { arg: null, signature };
}

interface PendingCdp {
    resolve: (v: unknown) => void;
    reject: (e: Error) => void;
}

/**
 * 复用本机真实 Chrome/Edge 会话（专用持久化 profile，保留 `cf_clearance` 与 18+ 年龄确认态）。
 * 遇 Cloudflare 拦截时聚焦真实浏览器窗供人工点过，过闸后同一页内 `fetch(..., { credentials: 'include' })`
 * 保持同 TLS/ClientHints 指纹连续采集。
 */
class ChromeCdpSession {
    private proc: ChildProcess | null = null;
    private ws: WebSocket | null = null;
    private port = 0;
    private msgId = 0;
    private pending = new Map<number, PendingCdp>();
    private launching: Promise<void> | null = null;
    private activeProxySignature: string | null = null;

    private isAlive(): boolean {
        return Boolean(
            this.proc &&
            this.proc.exitCode === null &&
            this.ws &&
            this.ws.readyState === WebSocket.OPEN,
        );
    }

    private closeConn(): void {
        try {
            this.ws?.close();
        } catch {
            // ignore
        }
        this.ws = null;
        for (const [, p] of this.pending) {
            p.reject(new Error('CDP connection closed'));
        }
        this.pending.clear();
    }

    private cdp<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
        return new Promise((resolve, reject) => {
            if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
                reject(new Error('Chrome CDP 未连接'));
                return;
            }
            const id = ++this.msgId;
            this.pending.set(id, {
                resolve: resolve as (v: unknown) => void,
                reject,
            });
            this.ws.send(JSON.stringify({ id, method, params }));
        });
    }

    private async evalJs<T = unknown>(expression: string): Promise<T> {
        const res = await this.cdp<{ result?: { value?: T }; exceptionDetails?: { text?: string } }>('Runtime.evaluate', {
            expression,
            awaitPromise: true,
            returnByValue: true,
        });
        if (res.exceptionDetails) {
            throw new Error(res.exceptionDetails.text || 'Chrome script evaluate failed');
        }
        return res.result?.value as T;
    }

    async setWindowState(windowState: 'minimized' | 'normal'): Promise<void> {
        try {
            const target = await this.cdp<{ windowId?: number }>('Browser.getWindowForTarget');
            if (typeof target?.windowId === 'number') {
                await this.cdp('Browser.setWindowBounds', {
                    windowId: target.windowId,
                    bounds: { windowState },
                });
            }
        } catch {
            // ignore unsupported window state CDP calls
        }
    }

    async close(): Promise<void> {
        this.closeConn();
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

    async ensureReady(signal?: AbortSignal): Promise<void> {
        if (this.isAlive()) {
            const cfg = await readScrapeProxyConfig();
            const nextSig = getProxySignature(cfg);
            if (this.activeProxySignature === nextSig) return;
            await this.close();
        }
        if (this.launching) {
            try {
                await this.launching;
            } catch (err) {
                await this.close();
                throw err;
            }
            return;
        }
        this.launching = this.startInternal(signal).finally(() => {
            this.launching = null;
        });
        try {
            await this.launching;
        } catch (err) {
            await this.close();
            throw err;
        }
    }

    private async startInternal(signal?: AbortSignal): Promise<void> {
        this.closeConn();
        if (this.proc && this.proc.exitCode === null) {
            try {
                this.proc.kill();
            } catch {
                // ignore
            }
            this.proc = null;
        }

        const exe = findDesktopBrowserExe();
        if (!exe) {
            throw new Error('未在本机找到 Chrome 或 Edge，无法启动 minnano 浏览器会话');
        }

        const profileDir = path.join(config.userBasePath, 'minnano-chrome-profile');
        fs.mkdirSync(profileDir, { recursive: true });
        this.port = await getFreePort();
        const { arg: proxyArg, signature: proxySig } = await resolveEffectiveProxyArg();
        this.activeProxySignature = proxySig;

        const args = [
            `--user-data-dir=${profileDir}`,
            `--remote-debugging-port=${this.port}`,
            '--no-first-run',
            '--no-default-browser-check',
            // 仅限制自身磁盘缓存上限并关闭 CRX 组件更新，避免 profile 无限膨胀，不碰 UA / Cookie / 反爬特征
            '--disk-cache-size=20971520',
            '--disable-component-update',
            ...(proxyArg ? [proxyArg] : []),
            `${MINNANO_BASE}/`,
        ];

        const proc = spawn(exe, args, { stdio: 'ignore', detached: false });
        this.proc = proc;
        proc.once('exit', () => {
            this.closeConn();
            if (this.proc === proc) this.proc = null;
        });

        let targetWsUrl: string | null = null;
        for (let i = 0; i < 40; i++) {
            if (signal?.aborted) throw new UserCancelledError();
            if (proc.exitCode !== null) {
                throw new Error('Chrome 浏览器启动后被关闭');
            }
            try {
                const list = (await fetch(`http://127.0.0.1:${this.port}/json/list`).then((r) => r.json())) as Array<{
                    type?: string;
                    webSocketDebuggerUrl?: string;
                    url?: string;
                }>;
                const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
                if (page?.webSocketDebuggerUrl) {
                    targetWsUrl = page.webSocketDebuggerUrl;
                    break;
                }
            } catch {
                // wait for CDP port
            }
            await sleepMs(300, signal);
        }

        if (!targetWsUrl) {
            throw new Error('连接 Chrome 调试端口超时');
        }

        const ws = new WebSocket(targetWsUrl);
        this.ws = ws;
        await new Promise<void>((resolve, reject) => {
            const onErr = () => reject(new Error('Chrome WebSocket 连接失败'));
            ws.addEventListener('open', () => resolve(), { once: true });
            ws.addEventListener('error', onErr, { once: true });
        });

        ws.addEventListener('message', (ev) => {
            if (this.ws !== ws) return;
            const msg = JSON.parse(String(ev.data)) as { id?: number; result?: unknown; error?: { message?: string } };
            if (msg.id && this.pending.has(msg.id)) {
                const item = this.pending.get(msg.id)!;
                this.pending.delete(msg.id);
                if (msg.error) item.reject(new Error(msg.error.message || 'CDP error'));
                else item.resolve(msg.result);
            }
        });
        ws.addEventListener('close', () => {
            if (this.ws === ws) this.closeConn();
        });

        await this.cdp('Page.enable');
        await this.cdp('Runtime.enable');

        // 等首页首屏离开瞬态加载
        for (let i = 0; i < 15; i++) {
            if (signal?.aborted) throw new UserCancelledError();
            try {
                const info = await this.evalJs<{ readyState: string; href: string }>(
                    `({ readyState: document.readyState, href: location.href })`,
                );
                if (info?.readyState === 'complete' && info.href.startsWith('http')) break;
            } catch {
                // navigating
            }
            await sleepMs(400, signal);
        }

        // 默认静默最小化后台运行；仅真撞 Cloudflare 校验时才在 bringToFront 恢复并前置
        await this.setWindowState('minimized');
    }

    async bringToFront(navigateUrl?: string): Promise<void> {
        try {
            await this.setWindowState('normal');
            if (navigateUrl) {
                await this.cdp('Page.navigate', { url: navigateUrl });
            }
            await this.cdp('Page.bringToFront');
        } catch {
            // ignore focus failure
        }
    }

    async fetchHtml(
        url: string,
        opts: { getSignal: () => AbortSignal; isPausedOrCancelled?: () => boolean; timeoutMs?: number },
    ): Promise<{ status: number; url: string; html: string }> {
        const signal = opts.getSignal();
        if (opts.isPausedOrCancelled?.() || signal.aborted) {
            throw new UserCancelledError();
        }

        await this.ensureReady(signal);
        const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;

        let abortListener: (() => void) | null = null;
        let timer: ReturnType<typeof setTimeout> | null = null;

        const execPromise = this.evalJs<{ ok: boolean; status: number; url: string; html: string; err?: string }>(`(async () => {
            const ac = new AbortController();
            const tm = setTimeout(() => ac.abort(), ${Math.max(1000, timeoutMs)});
            try {
                const res = await fetch(${JSON.stringify(url)}, {
                    method: 'GET',
                    credentials: 'include',
                    redirect: 'follow',
                    signal: ac.signal,
                    headers: { 'Accept-Language': 'ja' },
                });
                const html = await res.text();
                return { ok: true, status: res.status, url: res.url || ${JSON.stringify(url)}, html };
            } catch (e) {
                return { ok: false, status: 0, url: ${JSON.stringify(url)}, html: '', err: e && e.name === 'AbortError' ? 'TIMEOUT' : String(e) };
            } finally {
                clearTimeout(tm);
            }
        })()`);

        const racePromise = new Promise<Awaited<typeof execPromise>>((resolve, reject) => {
            abortListener = () => reject(new UserCancelledError());
            signal.addEventListener('abort', abortListener, { once: true });
            timer = setTimeout(() => reject(new RequestTimeoutError(url)), timeoutMs + 2000);
            execPromise.then(resolve, reject);
        });

        let result: Awaited<typeof execPromise>;
        try {
            result = await racePromise;
        } finally {
            if (timer) clearTimeout(timer);
            if (abortListener) signal.removeEventListener('abort', abortListener);
            if (opts.isPausedOrCancelled?.() || signal.aborted) {
                throw new UserCancelledError();
            }
        }

        if (!result.ok) {
            if (result.err === 'TIMEOUT') {
                throw new RequestTimeoutError(url);
            }
            throw new Error(result.err || 'fetch failed');
        }

        const { status, html, url: finalUrl } = result;
        const cfHit = hasMinnanoChallenge(html);

        if (status === 401) {
            throw new HttpBlockedError(401, '403', finalUrl, 'HTTP 401');
        }
        if (status === 403) {
            if (cfHit) {
                await this.bringToFront(`${MINNANO_BASE}/`);
                throw new CloudflareChallengeError(finalUrl, 403);
            }
            throw new HttpBlockedError(403, '403', finalUrl, 'HTTP 403');
        }
        if (status === 429) {
            throw new HttpBlockedError(429, '429', finalUrl, 'HTTP 429');
        }
        if (status >= 500) {
            if (cfHit) {
                await this.bringToFront(`${MINNANO_BASE}/`);
                throw new CloudflareChallengeError(finalUrl, status);
            }
            throw new HttpBlockedError(status, '5xx', finalUrl, `HTTP ${status}`);
        }
        if (status >= 400) {
            throw new ParseError(`HTTP ${status}`, finalUrl, status);
        }
        if (cfHit) {
            await this.bringToFront(`${MINNANO_BASE}/`);
            throw new CloudflareChallengeError(finalUrl, status);
        }

        return { status, url: finalUrl, html };
    }
}

const singleton = new ChromeCdpSession();
onScrapeProxyChange((_cfg, signature) => singleton.syncProxy(signature));

export async function fetchMinnanoHtmlViaChrome(
    url: string,
    opts: { getSignal: () => AbortSignal; isPausedOrCancelled?: () => boolean; timeoutMs?: number },
): Promise<{ status: number; url: string; html: string }> {
    return singleton.fetchHtml(url, opts);
}

export async function focusMinnanoChromeWindow(): Promise<void> {
    await singleton.bringToFront();
}

export async function closeMinnanoChromeSession(): Promise<void> {
    await singleton.close();
}
