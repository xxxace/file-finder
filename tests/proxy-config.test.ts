import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {
    getProxySignature,
    readScrapeProxyConfig,
    resetScrapeProxyCacheForTest,
    saveScrapeProxyConfig,
    testScrapeProxyConnection,
    toChromeProxyFlag,
    toElectronProxyConfig,
    validateScrapeProxyInput,
} from '../electron/server/services/proxyConfig';
import { createSettingsRoutes } from '../electron/server/routes/settings';
import { createRouteTable } from '../electron/server/routes/types';

test('validateScrapeProxyInput 校验各模式与非法输入', () => {
    const sys = validateScrapeProxyInput({ mode: 'system', protocol: 'http', host: '', port: null });
    assert.equal(sys.ok, true);
    if (sys.ok) {
        assert.equal(sys.config.mode, 'system');
        assert.equal(sys.config.host, '127.0.0.1');
        assert.equal(sys.config.port, null);
    }

    const customHttp = validateScrapeProxyInput({
        mode: 'custom',
        protocol: 'http',
        host: ' 127.0.0.1 ',
        port: 7890,
    });
    assert.equal(customHttp.ok, true);
    if (customHttp.ok) {
        assert.deepEqual(customHttp.config, {
            mode: 'custom',
            protocol: 'http',
            host: '127.0.0.1',
            port: 7890,
        });
    }

    const customIpv6 = validateScrapeProxyInput({
        mode: 'custom',
        protocol: 'socks5',
        host: '[::1]',
        port: '10808',
    });
    assert.equal(customIpv6.ok, true);
    if (customIpv6.ok) {
        assert.equal(customIpv6.config.host, '::1');
        assert.equal(customIpv6.config.port, 10808);
    }

    assert.equal(validateScrapeProxyInput({ mode: 'custom', protocol: 'http', host: '', port: 7890 }).ok, false);
    assert.equal(validateScrapeProxyInput({ mode: 'custom', protocol: 'http', host: '127.0.0.1', port: null }).ok, false);
    assert.equal(validateScrapeProxyInput({ mode: 'custom', protocol: 'http', host: '127.0.0.1', port: 70000 }).ok, false);
    assert.equal(
        validateScrapeProxyInput({ mode: 'custom', protocol: 'http', host: 'http://127.0.0.1', port: 7890 }).ok,
        false,
    );
    assert.equal(validateScrapeProxyInput({ mode: 'bad', protocol: 'http', host: '127.0.0.1', port: 7890 }).ok, false);
});

test('toElectronProxyConfig / toChromeProxyFlag / getProxySignature 映射一致', () => {
    const sysCfg = { mode: 'system' as const, protocol: 'http' as const, host: '127.0.0.1', port: null };
    assert.deepEqual(toElectronProxyConfig(sysCfg), { mode: 'system' });
    assert.equal(toChromeProxyFlag(sysCfg), null);
    assert.equal(getProxySignature(sysCfg), 'system');

    const directCfg = { mode: 'direct' as const, protocol: 'http' as const, host: '127.0.0.1', port: 7890 };
    assert.deepEqual(toElectronProxyConfig(directCfg), { mode: 'direct' });
    assert.equal(toChromeProxyFlag(directCfg), '--no-proxy-server');
    assert.equal(getProxySignature(directCfg), 'direct');

    const httpCfg = { mode: 'custom' as const, protocol: 'http' as const, host: '127.0.0.1', port: 7890 };
    assert.deepEqual(toElectronProxyConfig(httpCfg), {
        mode: 'fixed_servers',
        proxyRules: 'http=127.0.0.1:7890;https=127.0.0.1:7890',
        proxyBypassRules: 'localhost,127.0.0.1,<local>',
    });
    assert.equal(toChromeProxyFlag(httpCfg), '--proxy-server=http://127.0.0.1:7890');
    assert.equal(getProxySignature(httpCfg), 'custom:http://127.0.0.1:7890');

    const socksCfg = { mode: 'custom' as const, protocol: 'socks5' as const, host: '::1', port: 10808 };
    assert.deepEqual(toElectronProxyConfig(socksCfg), {
        mode: 'fixed_servers',
        proxyRules: 'socks5://[::1]:10808',
        proxyBypassRules: 'localhost,127.0.0.1,<local>',
    });
    assert.equal(toChromeProxyFlag(socksCfg), '--proxy-server=socks5://[::1]:10808');
    assert.equal(getProxySignature(socksCfg), 'custom:socks5://[::1]:10808');
});

test('代理配置持久化读写与损坏文件兜底', async () => {
    resetScrapeProxyCacheForTest();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-proxy-cfg-'));
    const cfgFile = path.join(tmpDir, 'scrape-proxy.json');

    try {
        const initial = await readScrapeProxyConfig(cfgFile);
        assert.equal(initial.mode, 'system');

        const saved = await saveScrapeProxyConfig(
            { mode: 'custom', protocol: 'socks5', host: '192.168.1.10', port: 1080 },
            cfgFile,
        );
        assert.deepEqual(saved, {
            mode: 'custom',
            protocol: 'socks5',
            host: '192.168.1.10',
            port: 1080,
        });

        const reloaded = await readScrapeProxyConfig(cfgFile);
        assert.deepEqual(reloaded, saved);

        fs.writeFileSync(cfgFile, '{broken-json', 'utf8');
        const fallback = await readScrapeProxyConfig(cfgFile);
        assert.equal(fallback.mode, 'system');
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('testScrapeProxyConnection 实测本机监听端口与未监听端口', async () => {
    const server = net.createServer((socket) => socket.end());
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    assert.ok(port > 0);

    try {
        const okRes = await testScrapeProxyConnection({
            mode: 'custom',
            protocol: 'http',
            host: '127.0.0.1',
            port,
        });
        assert.equal(okRes.ok, true);
        assert.ok(okRes.latencyMs >= 1);

        const directRes = await testScrapeProxyConnection({
            mode: 'direct',
            protocol: 'http',
            host: '127.0.0.1',
            port: null,
        });
        assert.equal(directRes.ok, true);
    } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
    }

    const closedRes = await testScrapeProxyConnection({
        mode: 'custom',
        protocol: 'http',
        host: '127.0.0.1',
        port,
    });
    assert.equal(closedRes.ok, false);
});

test('settings 路由 /proxyConfig 与 /proxyConfig/test 校验与响应契约', async () => {
    const sendJson = ((res: any, body: unknown, status?: number) => {
        res.status = status ?? 200;
        res.body = body;
    }) as any;
    const router = createRouteTable(sendJson);
    let configuredPort: number | null = null;
    router.register(
        createSettingsRoutes({
            sendJson,
            getPortState: () => ({ configuredPort, activePort: 3060, fallbackFrom: null }),
            setConfiguredPort: (p) => {
                configuredPort = p;
            },
        }),
    );

    const badReq: any = { method: 'POST', params: new URLSearchParams(), body: { mode: 'custom', host: '', port: 7890 } };
    const badRes: any = {};
    await router.dispatch(badReq, badRes, '/proxyConfig');
    assert.equal(badRes.status, 400);
    assert.equal(badRes.body.code, 400);

    const testReq: any = {
        method: 'POST',
        params: new URLSearchParams(),
        body: { mode: 'direct', protocol: 'http', host: '127.0.0.1', port: null },
    };
    const testRes: any = {};
    await router.dispatch(testReq, testRes, '/proxyConfig/test');
    assert.equal(testRes.status, 200);
    assert.equal(testRes.body.code, 200);
    assert.equal(testRes.body.data.ok, true);
});
