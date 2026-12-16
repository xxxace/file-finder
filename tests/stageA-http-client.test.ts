import test from 'node:test';
import assert from 'node:assert/strict';
import type { Cookie } from 'electron';
import { fetchHtml } from '../electron/server/assistant/scrape/httpClient';
import {
    CloudflareChallengeError,
    HttpBlockedError,
    LoginWallError,
    ParseError,
    RequestTimeoutError,
    UserCancelledError,
} from '../electron/server/assistant/scrape/types';

function makeSession(
    handler: (url: string, init?: RequestInit) => Promise<Response>,
    cookies: Array<Pick<Cookie, 'name' | 'value'>> = [{ name: '_jdb_session', value: 'valid-token' }],
) {
    return {
        fetch: handler as unknown as Electron.Session['fetch'],
        cookies: {
            get: async () => cookies as Cookie[],
        } as unknown as Electron.Session['cookies'],
    };
}

test('httpClient 区分 UserCancelledError 与 RequestTimeoutError，且请求后不重读 getSignal()', async () => {
    // 1. 仅超时（非用户暂停）-> RequestTimeoutError
    let paused = false;
    const ctl1 = new AbortController();
    await assert.rejects(
        () =>
            fetchHtml('https://javdb.com/search?q=ABC-123', {
                getSignal: () => ctl1.signal,
                isPausedOrCancelled: () => paused,
                timeoutMs: 20,
                session: makeSession(
                    (_url, init) =>
                        new Promise((_resolve, reject) => {
                            init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
                        }),
                ),
            }),
        (err) => err instanceof RequestTimeoutError,
    );

    // 2. 用户暂停中止 reqSignal -> UserCancelledError；即便之后换新 controller 也不误判
    let activeCtl = new AbortController();
    let getSignalCalls = 0;
    const fetchPromise = fetchHtml('https://javdb.com/search?q=ABC-123', {
        getSignal: () => {
            getSignalCalls += 1;
            return activeCtl.signal;
        },
        isPausedOrCancelled: () => paused,
        timeoutMs: 5_000,
        session: makeSession(
            (_url, init) =>
                new Promise((_resolve, reject) => {
                    init?.signal?.addEventListener('abort', () => {
                        // 模拟 pauseJob 顺序：先 abort 旧 controller，再换新 controller
                        reject(new Error('aborted by user'));
                    });
                }),
        ),
    });

    paused = true;
    const oldCtl = activeCtl;
    oldCtl.abort();
    activeCtl = new AbortController();

    await assert.rejects(() => fetchPromise, (err) => err instanceof UserCancelledError);
    assert.equal(getSignalCalls, 1, '请求完成后绝不能重读 getSignal()');
});

test('httpClient 精确识别 401/403/429/5xx、TLS 阻断与 Cloudflare（不误判 challenge-platform）', async () => {
    const ctl = new AbortController();
    const baseOpts = { getSignal: () => ctl.signal };

    // 403 普通拦截
    await assert.rejects(
        () =>
            fetchHtml('https://javdb.com/v/1', {
                ...baseOpts,
                session: makeSession(async () => new Response('Forbidden', { status: 403 })),
            }),
        (err) => err instanceof HttpBlockedError && err.blockedKind === '403',
    );

    // 429 限流
    await assert.rejects(
        () =>
            fetchHtml('https://javdb.com/v/1', {
                ...baseOpts,
                session: makeSession(async () => new Response('Too Many Requests', { status: 429 })),
            }),
        (err) => err instanceof HttpBlockedError && err.blockedKind === '429',
    );

    // 502 服务端错误
    await assert.rejects(
        () =>
            fetchHtml('https://javdb.com/v/1', {
                ...baseOpts,
                session: makeSession(async () => new Response('Bad Gateway', { status: 502 })),
            }),
        (err) => err instanceof HttpBlockedError && err.blockedKind === '5xx',
    );

    // TLS 握手阻断
    await assert.rejects(
        () =>
            fetchHtml('https://javdb.com/v/1', {
                ...baseOpts,
                session: makeSession(async () => {
                    throw new Error('ERR_SSL_PROTOCOL_ERROR: TLS handshake failed');
                }),
            }),
        (err) => err instanceof HttpBlockedError && err.blockedKind === 'tls',
    );

    // CF 挑战（200 或 403 带特征）
    await assert.rejects(
        () =>
            fetchHtml('https://javdb.com/v/1', {
                ...baseOpts,
                session: makeSession(async () => new Response('<title>Just a moment...</title>', { status: 200 })),
            }),
        (err) => err instanceof CloudflareChallengeError,
    );

    // Gate 1.1 实测正常页自带 challenge-platform 脚本，绝不能误判成 CF
    const normalRes = await fetchHtml('https://javdb.com/search?q=JUQ-439', {
        ...baseOpts,
        hasExpectedContainer: (html) => html.includes('movie-list'),
        session: makeSession(
            async () =>
                new Response(
                    '<html><head><script src="/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1"></script></head><body><div class="movie-list"></div></body></html>',
                    { status: 200 },
                ),
        ),
    });
    assert.equal(normalRes.status, 200);
});

test('httpClient 区分登录墙、无有效会话 Cookie 与正常空搜索页 vs 结构异常 ParseError', async () => {
    const ctl = new AbortController();

    // 1. 前 4KB 含 Sign in | JavDB -> LoginWallError
    await assert.rejects(
        () =>
            fetchHtml('https://javdb.com/search?q=ABC-1', {
                getSignal: () => ctl.signal,
                session: makeSession(async () => new Response('<title>Sign in | JavDB</title>', { status: 200 })),
            }),
        (err) => err instanceof LoginWallError,
    );

    // 2. 登录表单 -> LoginWallError
    await assert.rejects(
        () =>
            fetchHtml('https://javdb.com/search?q=ABC-2', {
                getSignal: () => ctl.signal,
                session: makeSession(
                    async () => new Response('<form action="/sessions"><input name="password"></form>', { status: 200 }),
                ),
            }),
        (err) => err instanceof LoginWallError,
    );

    // 3. 缺失期望容器且无有效 session/_jdb Cookie -> LoginWallError
    await assert.rejects(
        () =>
            fetchHtml('https://javdb.com/search?q=ABC-3', {
                getSignal: () => ctl.signal,
                hasExpectedContainer: (html) => html.includes('movie-list'),
                session: makeSession(async () => new Response('<html><body>empty shell</body></html>', { status: 200 }), [
                    { name: 'locale', value: 'en' },
                ]),
            }),
        (err) => err instanceof LoginWallError,
    );

    // 4. 缺失期望容器但有有效 session Cookie -> ParseError（绝不误判为 not_found 墓碑）
    await assert.rejects(
        () =>
            fetchHtml('https://javdb.com/search?q=ABC-4', {
                getSignal: () => ctl.signal,
                hasExpectedContainer: (html) => html.includes('movie-list'),
                session: makeSession(async () => new Response('<html><body>layout changed</body></html>', { status: 200 })),
            }),
        (err) => err instanceof ParseError,
    );

    // 5. 有 .movie-list 容器的空搜索页 -> 正常返回给调用方判 not_found
    const emptySearch = await fetchHtml('https://javdb.com/search?q=NO-SUCH', {
        getSignal: () => ctl.signal,
        hasExpectedContainer: (html) => html.includes('movie-list'),
        session: makeSession(
            async () => new Response('<html><body><div class="movie-list"></div></body></html>', { status: 200 }),
        ),
    });
    assert.equal(emptySearch.status, 200);
});
