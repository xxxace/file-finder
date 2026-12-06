import type http from 'node:http';

export type ReqLike<T = any> = http.IncomingMessage & { params?: URLSearchParams; body?: T };
export type SendJson = (res: http.ServerResponse, body: unknown, status?: number) => void;
export type RouteEntry = [string, (req: ReqLike, res: http.ServerResponse) => unknown];

export interface RouteDeps {
    sendJson: SendJson;
}
