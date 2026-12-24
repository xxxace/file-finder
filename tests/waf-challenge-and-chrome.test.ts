import assert from 'node:assert/strict';
import test from 'node:test';
import {
    cookieMatchesHost,
    FATAL_CHROME_NAV_ERROR_RE,
    formatChallengeDiagnostic,
    isChallengePassReady,
    isMainFrameDocumentEvent,
    isSameOriginHttpUrl,
    normalizeHostKey,
    siblingOriginsOf,
} from '../electron/server/assistant/browser/challengeState';
import { APP_BLANK_URL, buildChromeLaunchArgs, resolveChromeProxyArgsForConfig } from '../electron/server/assistant/browser/realChrome';
import { buildGuideBannerScript } from '../electron/server/assistant/browser/popupGuide';

test('normalizeHostKey strips scheme, port, and leading www', () => {
    assert.equal(normalizeHostKey('https://www.Example.COM:8443/path?a=1'), 'example.com');
    assert.equal(normalizeHostKey('http://sub.example.com/item'), 'sub.example.com');
    assert.equal(normalizeHostKey('about:blank'), null);
    assert.equal(normalizeHostKey('not a url'), null);
});

test('siblingOriginsOf covers both www and bare domain origins', () => {
    assert.deepEqual(
        siblingOriginsOf('https://example.com/path').sort(),
        ['https://example.com', 'https://www.example.com'],
    );
    assert.deepEqual(
        siblingOriginsOf('https://www.example.com:8443/path').sort(),
        ['https://example.com:8443', 'https://www.example.com:8443'],
    );
    assert.deepEqual(siblingOriginsOf('file:///C:/foo'), []);
});

test('cookieMatchesHost matches exact, www sibling, and parent domain cookies', () => {
    assert.equal(cookieMatchesHost('.example.com', 'example.com'), true);
    assert.equal(cookieMatchesHost('.example.com', 'www.example.com'), true);
    assert.equal(cookieMatchesHost('www.example.com', 'example.com'), true);
    assert.equal(cookieMatchesHost('.example.com', 'sub.example.com'), true);
    assert.equal(cookieMatchesHost('badexample.com', 'example.com'), false);
    assert.equal(cookieMatchesHost('example.com', 'other.org'), false);
});

test('isChallengePassReady rejects blank, loading, challenge, and error states', () => {
    const okProbe = {
        cf: false,
        url: 'https://example.com/detail/1',
        title: 'Detail',
        readyState: 'complete',
        hasBody: true,
    };
    assert.equal(isChallengePassReady(okProbe, 200), true);
    assert.equal(isChallengePassReady(okProbe, 0), true);

    assert.equal(isChallengePassReady(null, 200), false);
    assert.equal(isChallengePassReady({ ...okProbe, cf: true }, 200), false);
    assert.equal(isChallengePassReady({ ...okProbe, url: 'about:blank' }, 200), false);
    assert.equal(isChallengePassReady({ ...okProbe, url: 'chrome-error://chromewebdata/' }, 200), false);
    assert.equal(isChallengePassReady({ ...okProbe, readyState: 'loading' }, 200), false);
    assert.equal(isChallengePassReady({ ...okProbe, hasBody: false }, 200), false);
    assert.equal(isChallengePassReady(okProbe, 403), false);
    assert.equal(isChallengePassReady(okProbe, 429), false);
    assert.equal(isChallengePassReady(okProbe, 503), false);
    assert.equal(isChallengePassReady(okProbe, 404), false);
});

test('isMainFrameDocumentEvent filters out subframes and non-document events', () => {
    assert.equal(isMainFrameDocumentEvent({ type: 'Document', frameId: 'main-1' }, 'main-1'), true);
    assert.equal(isMainFrameDocumentEvent({ type: 'Document', frameId: 'iframe-2' }, 'main-1'), false);
    assert.equal(isMainFrameDocumentEvent({ type: 'XHR', frameId: 'main-1' }, 'main-1'), false);
    assert.equal(isMainFrameDocumentEvent({ type: 'Document', frameId: 'any-1' }, ''), true);
    assert.equal(isMainFrameDocumentEvent({ type: 'Document' }, 'main-1'), true);
});

test('isSameOriginHttpUrl adopts only same-origin http(s) popups', () => {
    assert.equal(isSameOriginHttpUrl('https://example.com/item/1', 'https://example.com/search?q=a'), true);
    assert.equal(isSameOriginHttpUrl('https://other.com/ad', 'https://example.com/search?q=a'), false);
    assert.equal(isSameOriginHttpUrl('http://example.com/item/1', 'https://example.com/search?q=a'), false);
    assert.equal(isSameOriginHttpUrl('javascript:void(0)', 'https://example.com/'), false);
    assert.equal(isSameOriginHttpUrl('not-a-url', 'https://example.com/'), false);
});

test('FATAL_CHROME_NAV_ERROR_RE matches unrecoverable network errors only', () => {
    assert.equal(FATAL_CHROME_NAV_ERROR_RE.test('net::ERR_CONNECTION_CLOSED'), true);
    assert.equal(FATAL_CHROME_NAV_ERROR_RE.test('net::ERR_SSL_PROTOCOL_ERROR'), true);
    assert.equal(FATAL_CHROME_NAV_ERROR_RE.test('net::ERR_CERT_AUTHORITY_INVALID'), true);
    assert.equal(FATAL_CHROME_NAV_ERROR_RE.test('net::ERR_ABORTED'), false);
});

test('resolveChromeProxyArgsForConfig respects app proxy mode without assuming user setup', () => {
    assert.deepEqual(
        resolveChromeProxyArgsForConfig({ mode: 'system', protocol: 'http', host: '127.0.0.1', port: null }),
        [],
    );
    assert.deepEqual(
        resolveChromeProxyArgsForConfig({ mode: 'direct', protocol: 'http', host: '127.0.0.1', port: null }),
        ['--no-proxy-server'],
    );
    assert.deepEqual(
        resolveChromeProxyArgsForConfig({ mode: 'custom', protocol: 'http', host: '127.0.0.1', port: 7897 }),
        ['--proxy-server=http://127.0.0.1:7897'],
    );
    assert.deepEqual(
        resolveChromeProxyArgsForConfig({ mode: 'custom', protocol: 'socks5', host: '127.0.0.1', port: 1080 }),
        ['--proxy-server=socks5://127.0.0.1:1080'],
    );
});

test('formatChallengeDiagnostic logs cookie names only', () => {
    const line = formatChallengeDiagnostic({
        engine: 'chrome',
        outcome: 'ok',
        finalUrl: 'https://example.com/',
        httpStatus: 200,
        title: 'Home',
        cookieNames: ['cf_clearance', 'locale'],
    });
    assert.match(line, /engine=chrome/);
    assert.match(line, /outcome=ok/);
    assert.match(line, /cookies=\[cf_clearance,locale\]/);
});

test('challenge guide banner starts collapsed to avoid blocking top page controls', () => {
    const challengeScript = buildGuideBannerScript('challenge');
    const loginScript = buildGuideBannerScript('login');
    assert.match(challengeScript, /bar\.className = 'bar collapsed'/);
    assert.match(challengeScript, /toggle\.textContent = '展开'/);
    assert.match(loginScript, /bar\.className = 'bar'/);
    assert.match(loginScript, /toggle\.textContent = '收起'/);
});

test('buildChromeLaunchArgs isolates profile, disables sync/extensions, and uses app mode', () => {
    const args = buildChromeLaunchArgs({
        profileDir: 'C:\\tmp\\assistant-chrome-profile',
        port: 19226,
        proxyArgs: ['--proxy-server=http://127.0.0.1:7897'],
        initialUrl: 'https://example.com/',
    });
    assert.ok(args.includes('--user-data-dir=C:\\tmp\\assistant-chrome-profile'));
    assert.ok(args.includes('--remote-debugging-port=19226'));
    assert.ok(args.includes('--disable-sync'));
    assert.ok(args.includes('--disable-extensions'));
    assert.ok(args.includes('--proxy-server=http://127.0.0.1:7897'));
    assert.ok(args.includes('--app=https://example.com/'));
    assert.ok(!args.includes('--incognito'));

    const blankArgs = buildChromeLaunchArgs({
        profileDir: 'C:\\tmp\\p',
        port: 19227,
        proxyArgs: [],
        initialUrl: '',
    });
    assert.ok(blankArgs.includes(`--app=${APP_BLANK_URL}`));
});
