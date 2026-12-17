import fs from 'node:fs';
import * as fsasync from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { app, session } from 'electron';
import type {
    ScrapeProxyConfig,
    ScrapeProxyMode,
    ScrapeProxyProtocol,
    ScrapeProxyTestResult,
} from '../../../shared/contracts';
import config from '../../config';
import { atomicWrite } from '../../utils/fileAtomic';

export const ASSISTANT_PARTITION = 'persist:assistant';
const PROXY_BYPASS_RULES = 'localhost,127.0.0.1,<local>';
const DEFAULT_PROXY_TEST_TIMEOUT_MS = 4_000;

export const DEFAULT_SCRAPE_PROXY_CONFIG: ScrapeProxyConfig = {
    mode: 'system',
    protocol: 'http',
    host: '127.0.0.1',
    port: null,
};

const PROXY_MODES = new Set<ScrapeProxyMode>(['system', 'custom', 'direct']);
const PROXY_PROTOCOLS = new Set<ScrapeProxyProtocol>(['http', 'socks5']);

function defaultProxyFilePath(): string {
    return path.join(config.userBasePath, 'scrape-proxy.json');
}

function cloneDefaultConfig(): ScrapeProxyConfig {
    return { ...DEFAULT_SCRAPE_PROXY_CONFIG };
}

export function normalizeProxyPort(raw: unknown): number | null {
    if (raw === null || raw === undefined || raw === '' || raw === 0) return null;
    const n = typeof raw === 'number' ? raw : Number(String(raw).trim());
    if (!Number.isInteger(n) || n < 1 || n > 65535) return null;
    return n;
}

export function normalizeProxyHost(raw: unknown): string | null {
    if (raw === null || raw === undefined) return '';
    if (typeof raw !== 'string') return null;
    let host = raw.trim();
    if (!host) return '';
    if (host.startsWith('[') && host.endsWith(']') && host.length > 2) {
        host = host.slice(1, -1).trim();
    }
    // 禁止空白、协议头、路径、认证信息及 Chrome CLI 分隔符，防止配置污染或参数拼接异常
    if (/[\s/\\@?#;,"'`]|:\/\//.test(host)) return null;
    if (host.includes(':') && net.isIPv6(host) === false) return null;
    return host;
}

export type ProxyValidationResult =
    | { ok: true; config: ScrapeProxyConfig }
    | { ok: false; error: string };

export function validateScrapeProxyInput(raw: unknown): ProxyValidationResult {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return { ok: false, error: '代理配置格式无效' };
    }
    const obj = raw as Record<string, unknown>;

    const mode = obj.mode as ScrapeProxyMode;
    if (!PROXY_MODES.has(mode)) {
        return { ok: false, error: '代理模式无效，仅支持 system / custom / direct' };
    }

    const protocol: ScrapeProxyProtocol =
        obj.protocol === undefined || obj.protocol === ''
            ? 'http'
            : (obj.protocol as ScrapeProxyProtocol);
    if (!PROXY_PROTOCOLS.has(protocol)) {
        return { ok: false, error: '代理协议仅支持 HTTP 或 SOCKS5' };
    }

    const host = normalizeProxyHost(obj.host);
    if (host === null) {
        return { ok: false, error: '代理地址格式无效（请仅填写 IP 或主机名，例如 127.0.0.1）' };
    }

    const hasPortValue = obj.port !== null && obj.port !== undefined && obj.port !== '';
    const port = normalizeProxyPort(obj.port);
    if (hasPortValue && port === null) {
        return { ok: false, error: '代理端口必须是 1 ~ 65535 之间的整数' };
    }

    if (mode === 'custom') {
        if (!host) {
            return { ok: false, error: '请输入代理 IP 或主机名（如 127.0.0.1）' };
        }
        if (port === null) {
            return { ok: false, error: '请输入代理端口（1 ~ 65535）' };
        }
    }

    return {
        ok: true,
        config: {
            mode,
            protocol,
            host: host || DEFAULT_SCRAPE_PROXY_CONFIG.host,
            port,
        },
    };
}

function formatHostPort(host: string, port: number): string {
    const wrapped = host.includes(':') ? `[${host}]` : host;
    return `${wrapped}:${port}`;
}

export function getProxySignature(cfg: ScrapeProxyConfig): string {
    if (cfg.mode === 'custom' && cfg.host && cfg.port !== null) {
        return `custom:${cfg.protocol}://${formatHostPort(cfg.host, cfg.port)}`;
    }
    return cfg.mode === 'direct' ? 'direct' : 'system';
}

export function toElectronProxyConfig(cfg: ScrapeProxyConfig): Electron.ProxyConfig {
    if (cfg.mode === 'direct') {
        return { mode: 'direct' };
    }
    if (cfg.mode === 'custom' && cfg.host && cfg.port !== null) {
        const hp = formatHostPort(cfg.host, cfg.port);
        const proxyRules =
            cfg.protocol === 'socks5'
                ? `socks5://${hp}`
                : `http=${hp};https=${hp}`;
        return {
            mode: 'fixed_servers',
            proxyRules,
            proxyBypassRules: PROXY_BYPASS_RULES,
        };
    }
    return { mode: 'system' };
}

export function toChromeProxyFlag(cfg: ScrapeProxyConfig): string | null {
    if (cfg.mode === 'direct') {
        // 显式禁用独立 Chrome 的系统代理探测，否则“直连”模式仍会偷走 OS 代理
        return '--no-proxy-server';
    }
    if (cfg.mode === 'custom' && cfg.host && cfg.port !== null) {
        const hp = formatHostPort(cfg.host, cfg.port);
        const scheme = cfg.protocol === 'socks5' ? 'socks5' : 'http';
        return `--proxy-server=${scheme}://${hp}`;
    }
    return null;
}

let cachedConfig: ScrapeProxyConfig | null = null;
let appliedSignature: string | null = null;
type ProxyChangeListener = (cfg: ScrapeProxyConfig, signature: string) => Promise<void> | void;
const proxyChangeListeners = new Set<ProxyChangeListener>();

export function onScrapeProxyChange(listener: ProxyChangeListener): () => void {
    proxyChangeListeners.add(listener);
    return () => {
        proxyChangeListeners.delete(listener);
    };
}

/** 供测试隔离使用，清空进程内代理配置缓存 */
export function resetScrapeProxyCacheForTest(): void {
    cachedConfig = null;
    appliedSignature = null;
}

function parsePersistedConfig(rawText: string): ScrapeProxyConfig {
    try {
        const parsed = JSON.parse(rawText) as unknown;
        const validated = validateScrapeProxyInput(parsed);
        if (validated.ok) return validated.config;
    } catch {
        // 文件损坏时回落默认配置，避免阻断应用启动与抓取
    }
    return cloneDefaultConfig();
}

export async function readScrapeProxyConfig(filePath = defaultProxyFilePath()): Promise<ScrapeProxyConfig> {
    try {
        const text = await fsasync.readFile(filePath, 'utf8');
        const cfg = parsePersistedConfig(text);
        if (filePath === defaultProxyFilePath()) {
            cachedConfig = cfg;
        }
        return { ...cfg };
    } catch {
        const fallback = cloneDefaultConfig();
        if (filePath === defaultProxyFilePath()) {
            cachedConfig = fallback;
        }
        return fallback;
    }
}

export function getCachedScrapeProxyConfig(): ScrapeProxyConfig {
    if (cachedConfig) return { ...cachedConfig };
    try {
        const text = fs.readFileSync(defaultProxyFilePath(), 'utf8');
        cachedConfig = parsePersistedConfig(text);
    } catch {
        cachedConfig = cloneDefaultConfig();
    }
    return { ...cachedConfig };
}

export async function saveScrapeProxyConfig(
    next: ScrapeProxyConfig,
    filePath = defaultProxyFilePath(),
): Promise<ScrapeProxyConfig> {
    const validated = validateScrapeProxyInput(next);
    if (!validated.ok) {
        throw new Error(validated.error);
    }
    await atomicWrite(filePath, JSON.stringify(validated.config, null, 2));
    if (filePath === defaultProxyFilePath()) {
        cachedConfig = { ...validated.config };
        const sig = getProxySignature(validated.config);
        for (const listener of proxyChangeListeners) {
            await Promise.resolve(listener({ ...validated.config }, sig)).catch(() => undefined);
        }
    }
    return { ...validated.config };
}

export async function applyScrapeProxyToSession(
    cfg?: ScrapeProxyConfig,
    opts?: { force?: boolean; closeConnections?: boolean },
): Promise<boolean> {
    const target = cfg ?? (await readScrapeProxyConfig());
    const nextSig = getProxySignature(target);

    if (!opts?.force && appliedSignature === nextSig) {
        return false;
    }
    if (typeof app?.isReady === 'function' && !app.isReady()) {
        return false;
    }
    if (typeof session?.fromPartition !== 'function') {
        return false;
    }

    const ses = session.fromPartition(ASSISTANT_PARTITION);
    if (!ses || typeof ses.setProxy !== 'function') {
        return false;
    }

    await ses.setProxy(toElectronProxyConfig(target));
    appliedSignature = nextSig;

    if (opts?.closeConnections && typeof ses.closeAllConnections === 'function') {
        await ses.closeAllConnections().catch(() => undefined);
    }
    return true;
}

export async function ensureScrapeProxyApplied(): Promise<ScrapeProxyConfig> {
    const cfg = cachedConfig ? { ...cachedConfig } : await readScrapeProxyConfig();
    await applyScrapeProxyToSession(cfg);
    return cfg;
}

function probeTcpEndpoint(host: string, port: number, timeoutMs = DEFAULT_PROXY_TEST_TIMEOUT_MS): Promise<number> {
    return new Promise((resolve, reject) => {
        const started = Date.now();
        const socket = net.createConnection({ host, port });
        let settled = false;

        const finish = (fn: () => void) => {
            if (settled) return;
            settled = true;
            socket.removeAllListeners();
            socket.destroy();
            fn();
        };

        socket.setTimeout(timeoutMs);
        socket.once('connect', () => {
            const latencyMs = Math.max(1, Date.now() - started);
            finish(() => resolve(latencyMs));
        });
        socket.once('timeout', () => {
            finish(() => reject(new Error(`连接超时（${Math.round(timeoutMs / 1000)} 秒）`)));
        });
        socket.once('error', (err: NodeJS.ErrnoException) => {
            const code = err?.code;
            if (code === 'ECONNREFUSED') {
                finish(() => reject(new Error('连接被拒绝，请确认代理客户端已启动且端口一致')));
                return;
            }
            if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
                finish(() => reject(new Error('无法解析代理主机名')));
                return;
            }
            finish(() => reject(new Error(err?.message || '连接失败')));
        });
    });
}

function parseResolvedSystemProxy(raw: string): { host: string; port: number; label: string } | null {
    const match = /\b(?:PROXY|HTTPS|SOCKS5?)\s+([^;\s]+)/i.exec(raw || '');
    const hp = match?.[1]?.trim();
    if (!hp) return null;

    let host = '';
    let portStr = '';
    if (hp.startsWith('[')) {
        const idx = hp.indexOf(']:');
        if (idx > 0) {
            host = hp.slice(1, idx);
            portStr = hp.slice(idx + 2);
        }
    } else {
        const lastColon = hp.lastIndexOf(':');
        if (lastColon > 0) {
            host = hp.slice(0, lastColon);
            portStr = hp.slice(lastColon + 1);
        }
    }

    const port = normalizeProxyPort(portStr);
    if (!host || port === null) return null;
    return { host, port, label: formatHostPort(host, port) };
}

export async function testScrapeProxyConnection(cfg: ScrapeProxyConfig): Promise<ScrapeProxyTestResult> {
    if (cfg.mode === 'direct') {
        return {
            ok: true,
            latencyMs: 0,
            message: '当前为直连模式（不使用代理）',
        };
    }

    if (cfg.mode === 'custom') {
        if (!cfg.host || cfg.port === null) {
            return {
                ok: false,
                latencyMs: 0,
                message: '请填写完整的代理 IP 与端口',
            };
        }
        try {
            const latencyMs = await probeTcpEndpoint(cfg.host, cfg.port);
            return {
                ok: true,
                latencyMs,
                message: `代理端口 ${formatHostPort(cfg.host, cfg.port)}（${cfg.protocol.toUpperCase()}）连通正常（${latencyMs} ms）`,
            };
        } catch (err) {
            return {
                ok: false,
                latencyMs: 0,
                message: `无法连接 ${formatHostPort(cfg.host, cfg.port)}：${err instanceof Error ? err.message : String(err)}`,
            };
        }
    }

    // system 模式：尽量解析系统当前对外部站点的代理并测活
    try {
        if (typeof session?.fromPartition === 'function') {
            const ses = session.fromPartition(ASSISTANT_PARTITION);
            if (ses && typeof ses.resolveProxy === 'function') {
                const raw = await ses.resolveProxy('https://javdb.com/');
                const parsed = parseResolvedSystemProxy(raw);
                if (!parsed) {
                    return {
                        ok: true,
                        latencyMs: 0,
                        message: '当前系统代理解析为直连（未配置系统代理）',
                    };
                }
                const latencyMs = await probeTcpEndpoint(parsed.host, parsed.port);
                return {
                    ok: true,
                    latencyMs,
                    message: `已检测到系统代理 ${parsed.label}，连通正常（${latencyMs} ms）`,
                };
            }
        }
    } catch (err) {
        return {
            ok: false,
            latencyMs: 0,
            message: `系统代理连接异常：${err instanceof Error ? err.message : String(err)}`,
        };
    }

    return {
        ok: true,
        latencyMs: 0,
        message: '已设为跟随系统代理',
    };
}
