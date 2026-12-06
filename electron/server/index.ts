import http from 'node:http';
import type { AddressInfo } from 'node:net';
import events from 'node:events';
import { whenBinReady } from '../utils/binStore';
import { getDrives } from '../utils/driveIdentity';
import config from '../config';
import { LOCAL_TOKEN } from './token';
import { createAssistantRoutes } from './assistant/routes';
import { scanAndCache } from './services/folderCache';
import { initLocationIndex } from './services/locationIndex';
import { createBackupRoutes } from './routes/backup';
import { createBrowseRoutes } from './routes/browse';
import { createDataDirRoutes } from './routes/dataDir';
import { createDiskRoutes } from './routes/disks';
import { createHistoryRoutes } from './routes/history';
import { createLibraryRoutes } from './routes/library';
import { createMediaRoutes } from './routes/media';
import { createPlaylistRoutes } from './routes/playlist';
import { createRenameRoutes } from './routes/rename';
import { createSettingsRoutes, readConfiguredPort } from './routes/settings';
import { createStorageRoutes } from './routes/storage';
import type { ReqLike, RouteEntry } from './routes/types';
import type { FileInfo, WiredFileInfo } from '../../shared/contracts';

export type { FileInfo, WiredFileInfo };

const event = new events.EventEmitter();

function sendJson(res: http.ServerResponse, body: unknown, status?: number) {
    const inferred = (
        status === undefined
        && body !== null
        && typeof body === 'object'
        && typeof (body as { code?: unknown }).code === 'number'
        && Number.isInteger((body as { code: number }).code)
        && (body as { code: number }).code >= 200
        && (body as { code: number }).code < 600
    )
        ? (body as { code: number }).code
        : 200;
    const text = JSON.stringify(body);
    res.writeHead(status ?? inferred, {
        'Content-Type': 'application/json;charset=utf-8',
        'Content-Length': Buffer.byteLength(text),
    });
    res.end(text);
}

/**
 * 路由注册的唯一咽喉点：统一兜住所有 async/同步抛错，按 `{ code, error, kind }` 回 JSON。
 * `event.emit` 本身是同步调用，不在这里 `.catch()` 会变成 unhandledRejection 使前端永久挂起。
 */
function route(routePath: string, handler: (req: ReqLike, res: http.ServerResponse) => unknown) {
    event.on(routePath, (req: ReqLike, res: http.ServerResponse) => {
        Promise.resolve().then(() => handler(req, res)).catch((e: unknown) => {
            console.error(`[route] ${routePath} 处理失败:`, e);
            if (res.headersSent) {
                if (!res.writableEnded) res.end();
                return;
            }
            const rawStatus = (e as { status?: unknown })?.status;
            const status = typeof rawStatus === 'number' && rawStatus >= 400 && rawStatus < 600 ? rawStatus : 500;
            sendJson(res, {
                code: status,
                error: e instanceof Error ? e.message : String(e),
                kind: (e as { kind?: string })?.kind ?? 'unknown',
            }, status);
        });
    });
}

function registerRoutes(entries: RouteEntry[]) {
    for (const [routePath, handler] of entries) {
        route(routePath, handler);
    }
}

let activePort = 3060;
let configuredPort: number | null = null;
let fallbackFromPort: number | null = null;
let serverReadyPromise: Promise<number> | null = null;

// 启动位置索引（订阅缓存写入并预构建），必须在路由注册前或随初始化触发
initLocationIndex();

registerRoutes(createHistoryRoutes({ sendJson }));
registerRoutes(createBrowseRoutes({ sendJson }));
registerRoutes(createMediaRoutes());
registerRoutes(createRenameRoutes({ sendJson }));
registerRoutes(createBackupRoutes({ sendJson }));
registerRoutes(createStorageRoutes({ sendJson }));
registerRoutes(createDiskRoutes({ sendJson }));
registerRoutes(createDataDirRoutes({ sendJson }));
registerRoutes(createSettingsRoutes({
    sendJson,
    getPortState: () => ({ configuredPort, activePort, fallbackFrom: fallbackFromPort }),
    setConfiguredPort: (port) => { configuredPort = port; },
}));
registerRoutes(createAssistantRoutes({ sendJson, dataDir: config.userBasePath, scanAndCache }));
registerRoutes(createPlaylistRoutes({ sendJson, dataDir: config.userBasePath }));
registerRoutes(createLibraryRoutes({
    sendJson,
    dataDir: config.userBasePath,
    drives: async () => (await getDrives()).filter(d => d.root).map(d => ({ serial: d.serial, root: d.root })),
}));

route('/', (_req, res) => {
    res.end('hi! i`m ace.');
});

/** 只放行本机 Origin 与 Electron `file://`（Origin: 'null'） */
function cors(req: ReqLike, res: http.ServerResponse) {
    const origin = req.headers.origin;
    const allowed = !origin || origin === 'null' || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);

    if (allowed) {
        res.setHeader('Access-Control-Allow-Origin', origin || '*');
        res.setHeader('Vary', 'Origin');
    }
    res.setHeader('Access-Control-Allow-Methods', 'OPTIONS, GET, POST, DELETE');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, token');
}

const MAX_JSON_BODY_BYTES = 16 * 1024 * 1024;

const app = http.createServer((req: ReqLike, res) => {
    const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const method = req.method?.toUpperCase();
    const routePath = parsedUrl.pathname;
    req.params = parsedUrl.searchParams;

    cors(req, res);

    if (method === 'OPTIONS') {
        res.writeHead(204);
        return res.end();
    }

    // 口令放在 URL 查询参数 `?t=`，因为 `<img src>` 无法附带自定义请求头
    if (req.params.get('t') !== LOCAL_TOKEN) {
        return sendJson(res, { code: 403, error: 'forbidden' }, 403);
    }

    const next = () => {
        if (events.getEventListeners(event, routePath).length) {
            event.emit(routePath, req, res);
        } else {
            sendJson(res, { code: 404, error: 'Not Found' }, 404);
        }
    };

    if (method === 'POST') {
        const chunks: Buffer[] = [];
        let totalBytes = 0;
        let tooLarge = false;
        let errored = false;

        req.on('error', () => {
            errored = true;
            if (!res.writableEnded) {
                if (res.headersSent) res.end();
                else sendJson(res, { code: 400, error: '读取请求体失败' }, 400);
            }
        });
        req.on('data', (chunk: Buffer | string) => {
            if (tooLarge || errored) return;
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            totalBytes += buf.length;
            if (totalBytes > MAX_JSON_BODY_BYTES) {
                tooLarge = true;
                chunks.length = 0;
                return;
            }
            chunks.push(buf);
        });
        req.on('end', () => {
            if (errored) return;
            if (tooLarge) {
                return sendJson(res, { code: 413, error: '请求体过大' }, 413);
            }
            const raw = Buffer.concat(chunks).toString('utf8').trim();
            if (!raw) {
                req.body = {};
                return next();
            }
            try {
                const parsed: unknown = JSON.parse(raw);
                if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
                    return sendJson(res, { code: 400, error: '请求体必须是 JSON 对象' }, 400);
                }
                req.body = parsed;
            } catch {
                return sendJson(res, { code: 400, error: '请求体不是有效的 JSON' }, 400);
            }
            next();
        });
        return;
    }

    if (method === 'GET' || method === 'DELETE') return next();

    sendJson(res, { code: 405, error: 'method not allowed' }, 405);
});

function listenOnPort(port: number): Promise<number> {
    return new Promise((resolve, reject) => {
        const onError = (err: NodeJS.ErrnoException) => {
            app.off('error', onError);
            reject(err);
        };
        app.once('error', onError);
        app.listen(port, '127.0.0.1', () => {
            app.off('error', onError);
            const addr = app.address() as AddressInfo | null;
            resolve(addr?.port || port);
        });
    });
}

export function getServerPort(): number {
    return activePort;
}

/** 必须等 binStore 索引就绪后再监听，避免首屏误判缺图；且显式绑定 127.0.0.1 */
export function whenServerReady(): Promise<number> {
    if (process.env.FF_NO_AUTO_LISTEN === '1') return Promise.resolve(0);
    if (serverReadyPromise) return serverReadyPromise;
    serverReadyPromise = (async () => {
        await whenBinReady();
        configuredPort = await readConfiguredPort();
        fallbackFromPort = null;

        if (configuredPort !== null) {
            try {
                activePort = await listenOnPort(configuredPort);
                console.log(`Local Server: http://127.0.0.1:${activePort}/`);
                return activePort;
            } catch (err) {
                const code = (err as NodeJS.ErrnoException)?.code;
                console.warn(`[server] 配置端口 ${configuredPort} 启动失败 (${code || err})，自动回退到空闲端口`);
                fallbackFromPort = configuredPort;
            }
        }

        activePort = await listenOnPort(0);
        console.log(`Local Server (auto): http://127.0.0.1:${activePort}/`);
        return activePort;
    })();
    return serverReadyPromise;
}

app.on('error', (err: NodeJS.ErrnoException) => {
    console.error('[server] 本地服务异常:', err);
});

if (process.env.NODE_ENV !== 'test') {
    void whenServerReady().catch((err) => {
        console.error('[server] 本地服务启动失败:', err);
    });
}
