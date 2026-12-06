import type http from 'node:http';
import config from '../../config';
import {
    inventoryRedundantStorage,
    purgeRedundantStorage,
    readCleanupAsset,
} from '../services/storageCleanup';
import type { ReqLike, RouteDeps, RouteEntry } from './types';

export function createStorageRoutes(deps: RouteDeps): RouteEntry[] {
    const { sendJson } = deps;

    return [
        ['POST', '/storage/inventory', async (_req: ReqLike, res: http.ServerResponse) => {
            const inv = await inventoryRedundantStorage(config.userBasePath);
            sendJson(res, { code: 200, data: inv });
        }],
        ['GET', '/storage/asset', async (req: ReqLike, res: http.ServerResponse) => {
            const cat = req.params?.get('cat');
            const key = req.params?.get('k') || '';
            if (cat !== 'bin' && cat !== 'backup') {
                res.writeHead(400, { 'Content-Type': 'text/plain' });
                return res.end('bad category');
            }
            const asset = await readCleanupAsset(config.userBasePath, cat, key);
            if (!asset) {
                res.writeHead(404, { 'Content-Type': 'text/plain' });
                return res.end('not found');
            }
            res.writeHead(200, {
                'Content-Type': asset.contentType,
                'Content-Length': asset.buf.length,
                'Cache-Control': 'no-store',
            });
            res.end(asset.buf);
        }],
        ['POST', '/storage/purge', async (req: ReqLike, res: http.ServerResponse) => {
            const body = (req.body || {}) as { orphanBins?: string[]; coverBackups?: string[]; leftovers?: string[] };
            const result = await purgeRedundantStorage(config.userBasePath, body);
            sendJson(res, { code: 200, data: result });
        }],
    ];
}
