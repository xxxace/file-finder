import type http from 'node:http';
import config from '../../config';
import {
    getImportProgress,
    runBackupToFile,
    runMergeCache,
    runRestoreFromFile,
} from '../services/backupService';
import type { ReqLike, RouteDeps, RouteEntry } from './types';

function bodyPath(req: ReqLike): string {
    const p = (req.body as { path?: unknown } | undefined)?.path;
    if (typeof p !== 'string' || !p.trim()) {
        const err = new Error('参数 path 不能为空') as Error & { status?: number };
        err.status = 400;
        throw err;
    }
    return p;
}

export function createBackupRoutes(deps: RouteDeps): RouteEntry[] {
    const { sendJson } = deps;

    async function backupToFile(req: ReqLike, res: http.ServerResponse) {
        const target = bodyPath(req);
        const body = req.body as { includePreviews?: unknown; includeScrapeArchives?: unknown } | undefined;
        const includePreviews = body?.includePreviews !== false;
        const includeScrapeArchives = body?.includeScrapeArchives !== false;
        const result = await runBackupToFile(config.userBasePath, target, includePreviews, includeScrapeArchives);
        sendJson(res, { code: 200, data: result });
    }

    async function restoreFromFile(req: ReqLike, res: http.ServerResponse) {
        const source = bodyPath(req);
        const result = await runRestoreFromFile(config.userBasePath, source);
        sendJson(res, { code: 200, data: result });
    }

    async function mergeCache(req: ReqLike, res: http.ServerResponse) {
        const source = bodyPath(req);
        const result = await runMergeCache(config.userBasePath, source);
        sendJson(res, { code: 200, data: result });
    }

    function importProgressRoute(_req: ReqLike, res: http.ServerResponse) {
        return sendJson(res, { code: 200, data: { progress: getImportProgress() } });
    }

    return [
        ['POST', '/backupToFile', backupToFile],
        ['POST', '/restoreFromFile', restoreFromFile],
        ['POST', '/mergeCache', mergeCache],
        ['GET', '/importProgress', importProgressRoute],
    ];
}
