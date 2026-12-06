import type http from 'node:http';
import * as fsasync from 'node:fs/promises';
import { hasBin, previewNameOf } from '../../utils/binStore';
import {
    findDriveByLetter, findDriveBySerial, getDrives,
    parseAnchor, serialOfDrive, splitPath, toAnchorPath, toFullPath,
} from '../../utils/driveIdentity';
import { findAllCachedCovers, findCache, findSubtreeLeafItems, removeCache } from '../repos/cacheRepo';
import {
    queueCacheWrite,
    readFolder,
    readFolderChecked,
    scanAndCache,
    toAnchor,
    toWire,
    verifyAndEvictIfDeleted,
    wire,
} from '../services/folderCache';
import type { FileInfo, OpenMode } from '../../../shared/contracts';
import type { ReqLike, RouteDeps, RouteEntry } from './types';

async function collectCodeList(root: string, level = 0): Promise<Record<string, any>[]> {
    let names: string[];
    try {
        names = await fsasync.readdir(root);
    } catch (e) {
        console.error('[collectCodeList] 读取目录失败:', root, e);
        return [];
    }

    const result: Record<string, any>[] = [];

    for (const name of names) {
        const sub: Record<string, any> = { name, level };

        try {
            if ((await fsasync.stat(`${root}/${name}`)).isDirectory()) {
                sub.children = await collectCodeList(`${root}/${name}`, level + 1);
            }
        } catch {
            // 单项读不到不影响整棵树
        }

        result.push(sub);
    }

    return result;
}

export function createBrowseRoutes(deps: RouteDeps): RouteEntry[] {
    const { sendJson } = deps;

    async function getFileTree(req: ReqLike, res: http.ServerResponse) {
        const p = req.params?.get('path');
        if (!p) return sendJson(res, { code: 200, data: [] });
        sendJson(res, { code: 200, data: await collectCodeList(p) });
    }

    function anchorOfController(req: ReqLike, res: http.ServerResponse) {
        const raw = req.params?.get('path') || '';
        const parts = splitPath(raw);
        if (!parts) return sendJson(res, { code: 200, data: { anchor: '' } });
        const serial = serialOfDrive(parts.drive);
        if (!serial) return sendJson(res, { code: 200, data: { anchor: '' } });
        sendJson(res, { code: 200, data: { anchor: toAnchorPath(serial, parts.relPath) } });
    }

    async function probeLayersController(req: ReqLike, res: http.ServerResponse) {
        const body = (req.body || {}) as { serial?: string; mode?: OpenMode; rels?: string[] };
        const serial = body.serial || '';
        const mode = (body.mode || 'cover') as OpenMode;
        const rels = (body.rels ?? []).filter(r => typeof r === 'string');
        if (!serial || !rels.length) return sendJson(res, { code: 200, data: [] });

        const drive = (await getDrives()).find(d => d.serial === serial);
        if (!drive) {
            return sendJson(res, {
                code: 200,
                data: rels.map(rel => ({ rel, changed: false, missing: true, offline: true })),
            });
        }

        const out: { rel: string; changed: boolean; missing: boolean; dirs?: string[]; needsPreview?: boolean }[] = [];
        for (const rel of rels) {
            const doc = await findCache(serial, rel, mode);
            const st = await fsasync.stat(toFullPath(drive.drive, rel)).catch(() => null);
            if (!st) {
                out.push({ rel, changed: false, missing: true });
                continue;
            }
            const changed = !doc || doc.dirMtime === undefined || doc.dirMtime !== st.mtimeMs;
            out.push({
                rel, changed, missing: false,
                dirs: changed ? undefined : doc!.data.filter(i => i.isDirectory).map(i => i.name),
                needsPreview: !changed && doc!.data.some(i => i.sig && !hasBin(previewNameOf(i.sig))),
            });
        }
        return sendJson(res, { code: 200, data: out });
    }

    async function isFolderCachedController(req: ReqLike, res: http.ServerResponse) {
        const raw = req.params?.get('path') || '';
        const mode = (req.params?.get('mode') || 'cover') as OpenMode;
        if (!raw || parseAnchor(raw)) {
            return sendJson(res, { code: 200, data: { cacheable: false, cached: false } });
        }
        const parts = splitPath(raw);
        if (!parts) {
            return sendJson(res, { code: 200, data: { cacheable: false, cached: false } });
        }
        const disk = await findDriveByLetter(parts.drive);
        if (!disk) {
            return sendJson(res, { code: 200, data: { cacheable: false, cached: false } });
        }
        const cached = Boolean(await findCache(disk.serial, parts.relPath, mode));
        return sendJson(res, { code: 200, data: { cacheable: true, cached } });
    }

    async function unCacheFolderController(req: ReqLike, res: http.ServerResponse) {
        const body = (req.body || {}) as { path?: string; mode?: OpenMode };
        const raw = body.path || '';
        const mode = (body.mode || 'cover') as OpenMode;
        const parts = splitPath(raw);
        if (!parts) return sendJson(res, { code: 200, data: { removed: false } });
        const disk = await findDriveByLetter(parts.drive);
        if (!disk) return sendJson(res, { code: 200, data: { removed: false } });

        const { serial } = disk;
        const relPath = parts.relPath;
        await queueCacheWrite(serial, relPath, mode, async () => {
            await removeCache(serial, relPath, mode);
        });
        return sendJson(res, { code: 200, data: { removed: true } });
    }

    async function openFolderController(req: ReqLike, res: http.ServerResponse) {
        const raw = req.params?.get('path');
        const mode = (req.params?.get('mode') || 'folder') as OpenMode;
        const noCache = req.params?.get('noCache') === 'true';
        const noSave = req.params?.get('noSave') === 'true';
        const saveIfCached = req.params?.get('saveIfCached') === 'true';
        const verifyRequested = req.params?.get('verify') === 'true';
        const flat = req.params?.get('flat') === 'true';

        if (!raw) return sendJson(res, { code: 200, data: [] });

        // 只读锚点（`#序列号/盘内路径`）：只读缓存、零读盘
        const anchor = parseAnchor(raw);
        if (anchor) {
            if (flat) {
                const items = await findSubtreeLeafItems(anchor.serial, anchor.relPath, mode);
                return sendJson(res, { code: 200, data: await toAnchor(items, anchor.serial, anchor.relPath) });
            }
            const cached = await findCache(anchor.serial, anchor.relPath, mode);
            if (!cached) {
                const err = new Error('这一层没缓存过，只读视图读不到它') as Error & { kind?: string };
                err.kind = 'notCached';
                throw err;
            }
            return sendJson(res, { code: 200, data: await toAnchor(cached.data, anchor.serial, anchor.relPath) });
        }

        const parts = splitPath(raw);
        const disk = parts ? await findDriveByLetter(parts.drive) : null;

        if (!parts) {
            console.warn('[openFolder] 路径不是盘符开头，本次跳过缓存:', raw);
            return sendJson(res, { code: 200, data: await wire(await readFolder(raw, mode, '', raw)) });
        }

        if (!disk) {
            return sendJson(res, { code: 500, error: `盘 ${parts.drive}: 现在不在`, kind: 'offline' }, 500);
        }

        const { serial, drive } = disk;
        const relPath = parts.relPath;

        if (flat) {
            const items = await findSubtreeLeafItems(serial, relPath, mode);
            return sendJson(res, { code: 200, data: await toWire(items, drive, serial, relPath) });
        }

        const existing = await findCache(serial, relPath, mode);
        const cached = noCache ? null : existing;
        const shouldWriteCache = !noSave && (!saveIfCached || Boolean(existing));

        let data: FileInfo[];
        if (cached) {
            data = cached.data;
            if (verifyRequested) {
                await verifyAndEvictIfDeleted(drive, serial, relPath);
            }
        } else if (shouldWriteCache) {
            const doc = await scanAndCache(serial, drive, relPath, mode);
            data = doc.data;
        } else {
            data = await readFolderChecked(drive, serial, relPath, mode, existing?.data);
        }

        sendJson(res, { code: 200, data: await toWire(data, drive, serial, relPath) });
    }

    async function resolveAnchorController(req: ReqLike, res: http.ServerResponse) {
        const anchor = req.params?.get('path') || '';
        const parsed = parseAnchor(anchor);
        if (!parsed) {
            return sendJson(res, { code: 400, error: '不是一条可解析的只读地址' }, 400);
        }

        const drive = (await findDriveBySerial(parsed.serial))?.drive;
        if (!drive) {
            return sendJson(res, { code: 404, kind: 'offline', error: '这块盘现在不在（没插或还没就绪）' }, 404);
        }

        sendJson(res, { code: 200, data: { path: toFullPath(drive, parsed.relPath) } });
    }

    async function getAllCoversController(req: ReqLike, res: http.ServerResponse) {
        const serial = req.params?.get('serial') || undefined;
        const items = await findAllCachedCovers(serial);
        sendJson(res, { code: 200, data: { items, total: items.length } });
    }

    return [
        ['GET', '/getFileTree', getFileTree],
        ['GET', '/anchorOf', anchorOfController],
        ['POST', '/probeLayers', probeLayersController],
        ['GET', '/isFolderCached', isFolderCachedController],
        ['POST', '/unCacheFolder', unCacheFolderController],
        ['GET', '/openFolder', openFolderController],
        ['GET', '/resolveAnchor', resolveAnchorController],
        ['GET', '/getAllCovers', getAllCoversController],
    ];
}
