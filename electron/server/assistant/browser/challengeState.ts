/**
 * 管理助手 · 挑战识别与完成判据（纯逻辑，无 Electron / IO 依赖）
 *
 * 供 `siteFetch.ts`（Electron 窗口）与 `realChrome.ts`（本机真实 Chrome/Edge）
 * 共用同一套判据，避免双引擎判定漂移，也便于在 Node 测试环境直接单测。
 */

export const NAV_TIMEOUT = 25_000;
export const POLL_INTERVAL = 500;
export const POLL_TIMEOUT = 20_000;
/** 人工过验证最多等多久：交互式挑战由用户掌控节奏，给足 5 分钟 */
export const CHALLENGE_TIMEOUT = 300_000;

/**
 * 连续判定"卡在挑战页"多久就直接放弃这个站。
 * - 自动 JS 盾通常 3~6 秒内跳走，给足 6.5 秒；
 * - 明确检测到交互式 Turnstile / Captcha 时 3 秒快速放弃，留给人工过验证。
 */
export const WAF_GIVE_UP_MS = 6_500;
export const WAF_INTERACTIVE_GIVE_UP_MS = 3_000;

/** 人工过验证需要连续多少次轮询都判定为"已脱离挑战且页面稳定"才关窗 */
export const REQUIRED_CHALLENGE_PASS_STREAK = 2;

/** 这些状态码本身就是"被挡在门外"，不靠 DOM 特征也能判（有些 WAF 直接回 403 空页） */
export const WAF_STATUS = new Set([403, 429, 503]);

/** 主框架注定打不开的 Chromium net_error 错误码（立刻收工，不轮询到预算耗尽） */
export const FATAL_NAV_ERRORS = new Set([
    -100, // ERR_CONNECTION_CLOSED
    -101, // ERR_CONNECTION_RESET
    -102, // ERR_CONNECTION_REFUSED
    -105, // ERR_NAME_NOT_RESOLVED
    -107, // ERR_SSL_PROTOCOL_ERROR
    -113, // ERR_SSL_VERSION_OR_CIPHER_MISMATCH
    -118, // ERR_CONNECTION_TIMED_OUT
    -200, // ERR_CERT_COMMON_NAME_INVALID
    -202, // ERR_CERT_AUTHORITY_INVALID
]);

/** 第几轮开始补滚触发懒加载：给正常页面 3 轮（约 1.5s）先自己命中 */
export const LAZY_NUDGE_AT = 3;

export const LAZY_SCROLL_SCRIPT = `(function(){
  try {
    var st = window.__ffLazyStage || 0;
    var H = Math.max(document.body.scrollHeight, document.documentElement.scrollHeight) || 0;
    if (st === 0) { window.__ffLazyStage = 1; window.scrollTo(0, H); return 'down'; }
    if (st === 1) { window.__ffLazyStage = 2; window.scrollTo(0, 0); return 'up'; }
    return 'idle';
  } catch (e) { return 'err'; }
})()`;

/**
 * 页面内判断是否卡在 Web 防火墙挑战页（Cloudflare / DDoS-Guard / Imperva / PerimeterX 等）。
 * 宁可漏判也不能误判：误判会让抽取脚本一次都不执行，所以只认挑战页专有特征。
 */
export const WAF_DETECT = `(function(){
  try {
    var t = (document.title || '').toLowerCase();
    var u = (location.href || '').toLowerCase();
    var titleHit = /just a moment|checking your browser|verify you are (a )?human|attention required|one more step|ddos-guard|pardon our interruption|checking if the site connection is secure|请稍候|正在验证|人机验证|安全验证/.test(t);
    var interactiveDom = !!document.querySelector('iframe[src*="challenges.cloudflare.com"], #px-captcha, #sec-if-cpt-container');
    var domHit = interactiveDom || !!document.querySelector('#cf-challenge-running, .cf-challenge, #challenge-form, form[action*="__cf_chl"], #ddos-guard, #challenge-body-text');
    var cfOpt = !!window._cf_chl_opt;
    var urlHit = /\\/cdn-cgi\\/challenge-platform|\\/__cf_chl/.test(u);
    var loginHit = /\\/login|\\/signin|\\/sign-in/.test(u)
      || /(^|[^a-z])(sign in|signin|log ?in|登入|登录)([^a-z]|$)/.test(t);
    var body = document.body;
    var hasBody = !!body && (body.children.length > 0 || (body.innerText || '').trim().length > 0);
    return {
      cf: titleHit || domHit || cfOpt || urlHit,
      interactive: interactiveDom,
      login: loginHit,
      url: location.href,
      title: document.title || '',
      readyState: document.readyState || '',
      hasBody: hasBody,
    };
  } catch (e) {
    return { cf: false, interactive: false, login: false, url: '', title: '', readyState: '', hasBody: false };
  }
})()`;

export interface WafProbeState {
    cf?: boolean;
    interactive?: boolean;
    login?: boolean;
    url?: string;
    title?: string;
    readyState?: string;
    hasBody?: boolean;
}

export const SNAPSHOT_SCRIPT = `(function(){
  try {
    return {
      url: location.href,
      title: document.title || '',
      html: ((document.documentElement ? document.documentElement.outerHTML : '') || '').slice(0, 800000)
    };
  } catch (e) { return null; }
})()`;

export interface PageSnapshot {
    url: string;
    title: string;
    html: string;
}

export interface FetchResult<T> {
    ok: boolean;
    cf: boolean;
    data?: T;
    err?: 'cloudflare' | 'http' | 'timeout' | 'login' | 'net' | 'aborted';
    httpStatus?: number;
    finalUrl?: string;
    netErr?: string;
    snapshot?: PageSnapshot;
}

export interface ChallengeResult {
    /** 挑战已通过（页面稳定脱离 WAF，且非错误状态） */
    ok: boolean;
    /** 等太久仍未通过 */
    timeout: boolean;
    /** 用户自己把窗口关了（= 放弃，不算超时） */
    abandoned: boolean;
}

/**
 * 归一化主机名（去端口、转小写、去前导 `www.`），用于粘性路由与 Cookie 同站清理。
 */
export function normalizeHostKey(targetUrl: string): string | null {
    try {
        const parsed = new URL(targetUrl);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
        const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
        return host || null;
    } catch {
        return null;
    }
}

/**
 * 返回目标 origin 及它的 `www.` / 裸域兄弟 origin，用于清理站点缓存时避免漏掉另一份 Cookie。
 */
export function siblingOriginsOf(targetUrl: string): string[] {
    try {
        const parsed = new URL(targetUrl);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return [];
        const out = new Set<string>([parsed.origin]);
        const host = parsed.hostname.toLowerCase();
        const portPart = parsed.port ? `:${parsed.port}` : '';
        const bare = host.replace(/^www\./, '');
        if (bare && bare.includes('.')) {
            out.add(`${parsed.protocol}//${bare}${portPart}`);
            out.add(`${parsed.protocol}//www.${bare}${portPart}`);
        }
        return [...out];
    } catch {
        return [];
    }
}

/**
 * 判断某个 Cookie 的 domain 是否属于目标站（精确匹配、`www.` 兄弟或父域通配）。
 */
export function cookieMatchesHost(cookieDomain: string, hostKey: string): boolean {
    const cleanDomain = cookieDomain.trim().toLowerCase().replace(/^\./, '').replace(/^www\./, '');
    const cleanHost = hostKey.trim().toLowerCase().replace(/^www\./, '');
    if (!cleanDomain || !cleanHost) return false;
    return cleanHost === cleanDomain || cleanHost.endsWith(`.${cleanDomain}`);
}

/**
 * 人工过验证单轮稳定性判定：
 * 仅当页面是真实 http(s) 地址、文档加载完成、body 非空、主框架状态码非 4xx/5xx、
 * 且未命中 WAF 特征时，才算这一轮"像真正通过了"；调用方还需连续命中
 * `REQUIRED_CHALLENGE_PASS_STREAK` 轮，避免重定向中间空白页触发误关窗。
 */
export function isChallengePassReady(probe: WafProbeState | null | undefined, httpStatus: number): boolean {
    if (!probe) return false;
    if (probe.cf) return false;
    const url = (probe.url || '').trim();
    if (!/^https?:\/\//i.test(url)) return false;
    if (probe.readyState !== 'complete') return false;
    if (!probe.hasBody) return false;
    if (httpStatus >= 400 || WAF_STATUS.has(httpStatus)) return false;
    return true;
}

export const FATAL_CHROME_NAV_ERROR_RE =
    /ERR_CONNECTION_CLOSED|ERR_CONNECTION_RESET|ERR_CONNECTION_REFUSED|ERR_NAME_NOT_RESOLVED|ERR_SSL_|ERR_CERT_|ERR_CONNECTION_TIMED_OUT/;

export function isMainFrameDocumentEvent(
    params: Record<string, unknown>,
    mainFrameId: string,
): boolean {
    if (params.type !== 'Document') return false;
    if (mainFrameId && typeof params.frameId === 'string' && params.frameId !== mainFrameId) {
        return false;
    }
    return true;
}

/**
 * 仅允许把同源 http(s) 弹窗接管进当前页，避免广告/统计脚本把抓取窗带偏。
 */
export function isSameOriginHttpUrl(candidateUrl: string, currentUrl: string): boolean {
    if (!/^https?:/i.test(candidateUrl) || !/^https?:/i.test(currentUrl)) return false;
    try {
        return new URL(candidateUrl).origin === new URL(currentUrl).origin;
    } catch {
        return false;
    }
}

export function formatChallengeDiagnostic(info: {
    engine: 'electron' | 'chrome';
    outcome: 'ok' | 'timeout' | 'abandoned';
    finalUrl?: string;
    httpStatus?: number;
    title?: string;
    cookieNames?: string[];
}): string {
    const names = info.cookieNames?.length ? info.cookieNames.join(',') : '(none)';
    return (
        `[challenge] engine=${info.engine} outcome=${info.outcome}` +
        ` status=${info.httpStatus ?? 0}` +
        ` url=${info.finalUrl || '(unknown)'}` +
        ` title=${JSON.stringify((info.title || '').slice(0, 80))}` +
        ` cookies=[${names}]`
    );
}
