import type http from 'node:http';
import path from 'node:path';
import * as fsasync from 'node:fs/promises';
import config from '../../config';
import { atomicWrite } from '../../utils/fileAtomic';
import type { ReqLike, RouteEntry, SendJson } from './types';

const SERVER_PORT_FILE = path.join(config.userBasePath, 'server-port.json');

export function normalizePort(raw: unknown): number | null {
    if (raw === null || raw === undefined || raw === '' || raw === 0) return null;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1024 || n > 65535) return null;
    return n;
}

export async function readConfiguredPort(): Promise<number | null> {
    try {
        const text = await fsasync.readFile(SERVER_PORT_FILE, 'utf8');
        const parsed = JSON.parse(text) as { port?: unknown };
        return normalizePort(parsed?.port);
    } catch {
        return null;
    }
}

async function writeConfiguredPort(port: number | null): Promise<void> {
    await atomicWrite(SERVER_PORT_FILE, JSON.stringify({ port }, null, 2));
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

    return [[['GET', 'POST'], '/serverPort', serverPortController]];
}
