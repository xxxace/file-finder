import { session, type Cookie, type Session } from 'electron';
import { ensureScrapeProxyApplied } from '../../services/proxyConfig';
import { combineSignals } from '../browser/queue';
import { CHROME_UA, PARTITION } from '../browser/siteFetch';
import {
    CloudflareChallengeError,
    HttpBlockedError,
    LoginWallError,
    ParseError,
    RequestTimeoutError,
    UserCancelledError,
} from './types';

export const DEFAULT_REQUEST_TIMEOUT_MS = 25_000;

export interface FetchHtmlOptions {
    /** 请求发起瞬间读取最新 signal；禁止在请求完成后重读 job.controller.signal */
    getSignal: () => AbortSignal;
    isPausedOrCancelled?: () => boolean;
    timeoutMs?: number;
    origin?: string;
    hasExpectedContainer?: (html: string) => boolean;
    /** 测试注入用：替代 Electron session.fetch / cookies.get */
    session?: Pick<Session, 'fetch' | 'cookies'>;
    headers?: Record<string, string>;
}

export interface FetchHtmlResult {
    status: number;
    url: string;
    html: string;
}

/**
 * 判断响应体是否命中 Cloudflare / WAF 拦截页。
 * ⚠️ Gate 1.1 已证实正常页面自带 `challenge-platform` 脚本，严禁拿 `challenge-platform` 判 CF。
 */
export function hasCloudflareChallenge(html: string): boolean {
    if (!html) return false;
    return (
        /Just a moment\.\.\./i.test(html) ||
        /cf-browser-verification/i.test(html) ||
        /id\s*=\s*["']challenge-form["']/i.test(html)
    );
}

/**
 * 判断响应是否为登录墙（前 4KB 标题或登录表单特征）。
 */
export function hasLoginWallHtml(html: string): boolean {
    if (!html) return false;
    const head = html.slice(0, 4096);
    if (/Sign in\s*\|\s*JavDB/i.test(head)) return true;
    if (/<form\b[^>]*\baction\s*=\s*["'][^"']*\/sessions\b/i.test(html)) return true;
    if (/<input\b[^>]*\bname\s*=\s*["']password["']/i.test(html)) return true;
    return false;
}

export function hasValidSessionCookie(cookies: readonly Pick<Cookie, 'name' | 'value'>[]): boolean {
    return cookies.some((c) => {
        const name = (c.name || '').toLowerCase();
        return (name.includes('session') || name.includes('_jdb')) && Boolean((c.value || '').trim());
    });
}

function isTlsOrConnectionBlock(err: unknown): boolean {
    const msg = err instanceof Error ? err.message : String(err ?? '');
    return /tls|ssl|cert|handshake|econnreset|eproto|err_ssl|err_connection_closed/i.test(msg);
}

export interface ClassifyResponseInput {
    status: number;
    url: string;
    origin: string;
    html: string;
    hasExpectedContainer?: (html: string) => boolean;
    getCookies: () => Promise<readonly Pick<Cookie, 'name' | 'value'>[]>;
}

/**
 * 按 SPEC §2.2 严格顺序对响应做错误分类（不处理中止/超时，调用前已完成分离）。
 */
export async function classifyHtmlResponse(input: ClassifyResponseInput): Promise<FetchHtmlResult> {
    const { status, url, origin, html, hasExpectedContainer, getCookies } = input;
    const cfHit = hasCloudflareChallenge(html);

    if (status === 401) {
        throw new HttpBlockedError(401, '403', url, 'HTTP 401');
    }
    if (status === 403) {
        if (cfHit) throw new CloudflareChallengeError(url, 403);
        throw new HttpBlockedError(403, '403', url, 'HTTP 403');
    }
    if (status === 429) {
        throw new HttpBlockedError(429, '429', url, 'HTTP 429');
    }
    if (status >= 500) {
        if (cfHit) throw new CloudflareChallengeError(url, status);
        throw new HttpBlockedError(status, '5xx', url, `HTTP ${status}`);
    }
    if (status >= 400) {
        throw new ParseError(`HTTP ${status}`, url, status);
    }
    if (cfHit) {
        throw new CloudflareChallengeError(url, status);
    }
    if (hasLoginWallHtml(html)) {
        throw new LoginWallError(origin, url, 'login-wall-html');
    }

    if (hasExpectedContainer && !hasExpectedContainer(html)) {
        let cookies: readonly Pick<Cookie, 'name' | 'value'>[] = [];
        try {
            cookies = await getCookies();
        } catch {
            cookies = [];
        }
        if (!hasValidSessionCookie(cookies)) {
            throw new LoginWallError(origin, url, 'missing-session-cookie');
        }
        throw new ParseError('missing-expected-container', url);
    }

    return { status, url, html };
}

export async function fetchHtml(url: string, opts: FetchHtmlOptions): Promise<FetchHtmlResult> {
    const reqSignal = opts.getSignal();
    if (opts.isPausedOrCancelled?.() || reqSignal.aborted) {
        throw new UserCancelledError();
    }

    if (!opts.session) {
        await ensureScrapeProxyApplied();
    }
    const ses = opts.session ?? session.fromPartition(PARTITION);
    const origin = opts.origin ?? new URL(url).origin;
    const timeoutMs = opts.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;

    const timeoutController = new AbortController();
    const timer = setTimeout(() => timeoutController.abort(), timeoutMs);
    const combined = combineSignals(reqSignal, timeoutController.signal);

    let res: Response;
    let html: string;
    try {
        res = await ses.fetch(url, {
            method: 'GET',
            redirect: 'follow',
            signal: combined.signal,
            headers: {
                'User-Agent': CHROME_UA,
                Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                'Accept-Language': 'en-US,en;q=0.9,zh-CN;q=0.8',
                ...opts.headers,
            },
        });
        html = await res.text();
    } catch (err) {
        // 严禁在请求返回/抛错后重读 job.controller.signal，仅认 reqSignal 快照与 isPausedOrCancelled
        if (opts.isPausedOrCancelled?.() || reqSignal.aborted) {
            throw new UserCancelledError();
        }
        if (timeoutController.signal.aborted) {
            throw new RequestTimeoutError(url, `request timeout after ${timeoutMs}ms`);
        }
        if (isTlsOrConnectionBlock(err)) {
            const msg = err instanceof Error ? err.message : String(err);
            throw new HttpBlockedError(0, 'tls', url, msg);
        }
        throw err instanceof Error ? err : new Error(String(err));
    } finally {
        clearTimeout(timer);
        combined.dispose();
    }

    if (opts.isPausedOrCancelled?.() || reqSignal.aborted) {
        throw new UserCancelledError();
    }
    if (timeoutController.signal.aborted) {
        throw new RequestTimeoutError(url, `request timeout after ${timeoutMs}ms`);
    }

    // Gate 1.1 实测 Response.url 可能为空串，回退使用请求 url
    const finalUrl = res.url || url;
    return classifyHtmlResponse({
        status: res.status,
        url: finalUrl,
        origin,
        html,
        hasExpectedContainer: opts.hasExpectedContainer,
        getCookies: () => ses.cookies.get({ url: origin }),
    });
}
