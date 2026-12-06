import type http from 'node:http';
import { hasBin, previewNameOf, thumbNameOf } from '../../utils/binStore';
import { getDrives, readRegistry, toAnchorPath, toFullPath } from '../../utils/driveIdentity';
import {
    cacheBackup, loadMeta, parseSynthId, removeCache, searchAllCachedItems,
} from '../repos/cacheRepo';
import { pickFileInfo, queueCacheWrite } from '../services/folderCache';
import type { CacheMeta, GlobalSearchSort, SortOrder, WiredFileInfo } from '../../../shared/contracts';
import type { ReqLike, RouteDeps, RouteEntry } from './types';

interface HistoryRow extends CacheMeta {
    bytes?: number;
    path: string;
    online: boolean;
}

export function createHistoryRoutes(deps: RouteDeps): RouteEntry[] {
    const { sendJson } = deps;

    async function getHistory(req: ReqLike, res: http.ServerResponse) {
        const serial = req.params?.get('serial') || '';
        const keyword = (req.params?.get('path') || '').trim().toLowerCase();
        const rawPage = Number(req.params?.get('pageNo'));
        const pageNo = Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1;
        const rawSize = Number(req.params?.get('pageSize'));
        const pageSize = Number.isFinite(rawSize) && rawSize >= 1 ? Math.min(Math.floor(rawSize), 1000) : 10;
        const rawSort = req.params?.get('sort') || 'create_at';
        const sortBy: 'path' | 'count' | 'bytes' | 'create_at' = (
            rawSort === 'path' || rawSort === 'count' || rawSort === 'bytes' || rawSort === 'create_at'
        ) ? rawSort : 'create_at';
        const dir: 1 | -1 = req.params?.get('dir') === 'asc' ? 1 : -1;

        const drives = await getDrives();
        const letterOf = new Map<string, string>(drives.map(d => [d.serial, d.drive]));

        let metas = await loadMeta({
            ...(serial ? { serial } : {}),
            withBytes: true,
            sortBy,
            dir,
        });
        if (keyword) {
            const diskHit = new Set(
                [...letterOf.entries()]
                    .filter(([, letter]) => {
                        const l = letter.toLowerCase();
                        return l === keyword || `${l}:` === keyword;
                    })
                    .map(([s]) => s),
            );
            metas = metas.filter(m => m.relPath.toLowerCase().includes(keyword) || diskHit.has(m.serial));
        }

        const records: HistoryRow[] = metas
            .slice((pageNo - 1) * pageSize, pageNo * pageSize)
            .map(m => {
                const drive = letterOf.get(m.serial);
                return {
                    ...m,
                    path: drive ? toFullPath(drive, m.relPath) : toAnchorPath(m.serial, m.relPath),
                    online: !!drive,
                };
            });

        sendJson(res, {
            code: 200,
            data: { records, total: metas.length, current: pageNo, size: pageSize },
        });
    }

    async function removeHistoryBatch(req: ReqLike, res: http.ServerResponse) {
        const raw = (req.body as { ids?: unknown } | undefined)?.ids ?? req.params?.get('ids');
        const idList = (Array.isArray(raw) ? raw.map(String) : String(raw ?? '').split(','))
            .map(s => s.trim())
            .filter(Boolean);
        if (!idList.length) {
            return sendJson(res, { code: 400, error: '参数 ids 不能为空' }, 400);
        }

        let numRemoved = 0;
        for (const id of idList) {
            const parsed = parseSynthId(id);
            if (!parsed) continue;
            await queueCacheWrite(parsed.serial, parsed.relPath, parsed.mode, async () => {
                numRemoved += await removeCache(parsed.serial, parsed.relPath, parsed.mode);
            });
        }

        sendJson(res, {
            code: 200,
            data: { removed: numRemoved, message: `${numRemoved} 条数据已删除` },
        });
    }

    async function backup(_req: ReqLike, res: http.ServerResponse) {
        await cacheBackup();
        sendJson(res, { code: 200, data: { message: 'backup success' } });
    }

    async function searchAllController(req: ReqLike, res: http.ServerResponse) {
        const q = (req.params?.get('q') || '').trim();
        const rawLimit = Number(req.params?.get('limit') || 200);
        const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.floor(rawLimit), 1000) : 200;
        const rawSort = req.params?.get('sort') || 'relevance';
        const sort: GlobalSearchSort = (rawSort === 'name' || rawSort === 'disk' || rawSort === 'size') ? rawSort : 'relevance';
        const rawOrder = req.params?.get('order');
        const order: SortOrder = (rawOrder === 'asc' || rawOrder === 'desc') ? rawOrder : (sort === 'size' ? 'desc' : 'asc');
        if (!q) {
            return sendJson(res, { code: 200, data: { items: [], total: 0, truncated: false } });
        }

        const [drives, registry] = await Promise.all([getDrives(), readRegistry()]);
        const driveMap = new Map<string, string>();
        for (const d of drives) {
            if (d.serial && d.drive) {
                driveMap.set(d.serial.toUpperCase(), d.drive);
            }
        }
        const labelMap = new Map<string, string>();
        for (const [serial, rec] of Object.entries(registry)) {
            const alias = typeof rec?.label === 'string' ? rec.label.trim() : '';
            if (alias) {
                labelMap.set(serial.toUpperCase(), alias);
            }
        }

        const { hits, total, truncated } = await searchAllCachedItems(q, limit, driveMap, sort, order);

        const items: WiredFileInfo[] = hits.map(({ serial, docRelPath, item }) => {
            const key = serial.toUpperCase();
            const drive = driveMap.get(key);
            const alias = labelMap.get(key) || '';
            const live = !!drive;
            const base = pickFileInfo(item);
            const thumbName = thumbNameOf(item.sig);
            const exists = hasBin(thumbName);
            const previewName = previewNameOf(item.sig);
            const dir = live ? toFullPath(drive, item.dir) : toAnchorPath(serial, item.dir);
            const diskLabel = live
                ? (alias ? `${alias} (${drive}:)` : `${drive}:`)
                : (alias ? `离线 · ${alias}` : `离线 · ${serial.slice(-4)}`);
            return {
                ...base,
                dir,
                thumb: exists ? thumbName : undefined,
                preview: (hasBin(previewName) || (live && (item.type === 'image' || item.type === 'work'))) ? previewName : undefined,
                previewReady: hasBin(previewName),
                diskLabel,
                cacheRelPath: docRelPath,
            };
        });

        sendJson(res, { code: 200, data: { items, total, truncated } });
    }

    return [
        ['GET', '/getHistory', getHistory],
        ['POST', '/removeHistoryBatch', removeHistoryBatch],
        [['POST', 'DELETE'], '/backup', backup],
        ['GET', '/searchAll', searchAllController],
    ];
}
