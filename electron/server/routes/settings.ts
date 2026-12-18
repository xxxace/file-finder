import type http from 'node:http';
import path from 'node:path';
import * as fsasync from 'node:fs/promises';
import config from '../../config';
import { atomicWrite } from '../../utils/fileAtomic';
import {
    applyScrapeProxyToSession,
    readScrapeProxyConfig,
    saveScrapeProxyConfig,
    testScrapeProxyConnection,
    validateScrapeProxyInput,
} from '../services/proxyConfig';
import type { ReqLike, RouteEntry, SendJson } from './types';

/** 数据目录迁移会就地更新 config.userBasePath，路径必须在每次读写时现算，不能模块加载时定格。 */
function serverPortFile(): string {
    return path.join(config.userBasePath, 'server-port.json');
}

export function normalizePort(raw: unknown): number | null {
    if (raw === null || raw === undefined || raw === '' || raw === 0) return null;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1024 || n > 65535) return null;
    return n;
}

export async function readConfiguredPort(): Promise<number | null> {
    try {
        const text = await fsasync.readFile(serverPortFile(), 'utf8');
        const parsed = JSON.parse(text) as { port?: unknown };
        return normalizePort(parsed?.port);
    } catch {
        return null;
    }
}

async function writeConfiguredPort(port: number | null): Promise<void> {
    await atomicWrite(serverPortFile(), JSON.stringify({ port }, null, 2));
}

export interface SettingsRouteDeps {
    sendJson: SendJson;
    getPortState: () => { configuredPort: number | null; activePort: number; fallbackFrom: number | null };
    setConfiguredPort: (port: number | null) => void;
}

export function createSettingsRoutes(deps: SettingsRouteDeps): RouteEntry[] {
    const { sendJson, getPortState, setConfiguredPort } = deps;

    async function serverPortController(req: ReqLike, res: http.ServerResponse) {
        const state = getPortState();
        if (req.method?.toUpperCase() === 'POST') {
            const raw = (req.body as { port?: unknown } | undefined)?.port;
            const isAuto = raw === null || raw === undefined || raw === '' || raw === 0;
            const nextPort = normalizePort(raw);
            if (!isAuto && nextPort === null) {
                return sendJson(res, { code: 400, error: '端口号必须是 1024 ~ 65535 之间的整数，或留空自动分配' }, 400);
            }
            await writeConfiguredPort(nextPort);
            setConfiguredPort(nextPort);
            return sendJson(res, {
                code: 200,
                data: {
                    configuredPort: nextPort,
                    activePort: state.activePort,
                    fallbackFrom: state.fallbackFrom,
                    restartRequired: nextPort !== null ? nextPort !== state.activePort : false,
                },
            });
        }

        return sendJson(res, {
            code: 200,
            data: {
                configuredPort: state.configuredPort,
                activePort: state.activePort,
                fallbackFrom: state.fallbackFrom,
            },
        });
    }

    async function proxyConfigController(req: ReqLike, res: http.ServerResponse) {
        if (req.method?.toUpperCase() === 'POST') {
            const validated = validateScrapeProxyInput(req.body);
            if (!validated.ok) {
                return sendJson(res, { code: 400, error: validated.error }, 400);
            }
            const saved = await saveScrapeProxyConfig(validated.config);
            await applyScrapeProxyToSession(saved, { closeConnections: true });
            return sendJson(res, { code: 200, data: saved });
        }

        const current = await readScrapeProxyConfig();
        return sendJson(res, { code: 200, data: current });
    }

    async function proxyTestController(req: ReqLike, res: http.ServerResponse) {
        const validated = validateScrapeProxyInput(req.body);
        if (!validated.ok) {
            return sendJson(res, { code: 400, error: validated.error }, 400);
        }
        const result = await testScrapeProxyConnection(validated.config);
        return sendJson(res, { code: 200, data: result });
    }

    return [
        [['GET', 'POST'], '/serverPort', serverPortController],
        [['GET', 'POST'], '/proxyConfig', proxyConfigController],
        [['POST'], '/proxyConfig/test', proxyTestController],
    ];
}
