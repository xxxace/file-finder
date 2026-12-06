import type http from 'node:http';

export type ReqLike<T = any> = http.IncomingMessage & { params?: URLSearchParams; body?: T };
export type SendJson = (res: http.ServerResponse, body: unknown, status?: number) => void;
export type HttpMethod = 'GET' | 'POST' | 'DELETE';
export type RouteHandler = (req: ReqLike, res: http.ServerResponse) => unknown;
export type RouteEntry =
    | [string, RouteHandler]
    | [HttpMethod | readonly HttpMethod[], string, RouteHandler];

export interface RouteDeps {
    sendJson: SendJson;
}

/**
 * 按 `(pathname, HTTP method)` 精确分发路由，统一承接 404/405 与同步/异步异常边界。
 * 2 元组 `[path, handler]` 保持方法通配（`*`），3 元组 `[method, path, handler]` 由表层统一拦 405。
 */
export function createRouteTable(sendJson: SendJson) {
    const table = new Map<string, Map<string, RouteHandler>>();

    function register(entries: RouteEntry[]) {
        for (const entry of entries) {
            if (entry.length === 2) {
                const [routePath, handler] = entry;
                const byMethod = table.get(routePath) ?? new Map<string, RouteHandler>();
                byMethod.set('*', handler);
                table.set(routePath, byMethod);
            } else {
                const [methods, routePath, handler] = entry;
                const byMethod = table.get(routePath) ?? new Map<string, RouteHandler>();
                for (const m of (Array.isArray(methods) ? methods : [methods])) {
                    byMethod.set(m, handler);
                }
                table.set(routePath, byMethod);
            }
        }
    }

    function dispatch(req: ReqLike, res: http.ServerResponse, routePath: string): Promise<unknown> | void {
        const byMethod = table.get(routePath);
        if (!byMethod) {
            return sendJson(res, { code: 404, error: 'Not Found' }, 404);
        }
        const method = req.method?.toUpperCase() || 'GET';
        const handler = byMethod.get(method) ?? byMethod.get('*');
        if (!handler) {
            return sendJson(res, { code: 405, error: 'method not allowed' }, 405);
        }
        return Promise.resolve().then(() => handler(req, res)).catch((e: unknown) => {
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
    }

    const has = (routePath: string) => table.has(routePath);

    return { register, dispatch, has };
}
