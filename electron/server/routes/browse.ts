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
import {
    isRenditionStalled,
    noteBulkScanActivity,
    resumeFromItems,
    resumeRenditionForDoc,
} from '../services/renditionQueue';
import { getEphemeralFolder, putEphemeralFolder } from '../services/ephemeralFolder';
import type { FileInfo, FolderThumbState, OpenMode } from '../../../shared/contracts';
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
        // 批量扫描的步进探测也算"正在读盘"：后台补图队列据此让路（同一时刻一路读盘）
        noteBulkScanActivity();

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
        // 批量扫描专用：不挂后台补图（图等用户打开这层时再补）；真读盘时让后台补图队列让路
        const deferRender = req.params?.get('deferRender') === 'true';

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
            // 平铺把多层文档合在一起：有待补条目时按条目反推所在文档续补（见 renditionQueue）
            if (!deferRender) resumeFromItems(serial, drive, mode, items);
            return sendJson(res, { code: 200, data: await toWire(items, drive, serial, relPath) });
        }

        const existing = await findCache(serial, relPath, mode);
        const cached = noCache ? null : existing;
        const shouldWriteCache = !noSave && (!saveIfCached || Boolean(existing));

        let data: FileInfo[];
        if (cached) {
            data = cached.data;
            // 上次离开/重启时没补完的图：列表照旧秒回，后台接着补（心跳由 /folderThumbs 轮询续）
            if (!deferRender) resumeRenditionForDoc(cached, drive);
            if (verifyRequested) {
                await verifyAndEvictIfDeleted(drive, serial, relPath);
            }
        } else if (shouldWriteCache) {
            // 快速扫描：列表先回，封面/抽帧交给后台补图队列（见 renditionQueue）
            if (deferRender) noteBulkScanActivity();
            const doc = await scanAndCache(serial, drive, relPath, mode, { lazyRenditions: true });
            data = doc.data;
            if (!deferRender) resumeRenditionForDoc(doc, drive);
        } else {
            // 不落盘视图（仅打开不缓存 / F5 刷新未缓存目录）：同样快速扫描 + 后台补图，
            // 只是补图状态写回进程内存里的临时文档（不写 cache.sqlite）；三屏体验一致。
            // 同一目录短时间再次打开（临时文档还在）可复用既有 sig，少重抽一遍
            if (deferRender) noteBulkScanActivity();
            const prevEph = getEphemeralFolder(serial, relPath, mode, false);
            const lazyData = await readFolderChecked(
                drive, serial, relPath, mode, existing?.data ?? prevEph?.data, { lazyRenditions: true },
            );
            const eph = putEphemeralFolder({ serial, relPath, mode, data: lazyData });
            if (!deferRender) resumeRenditionForDoc(eph, drive, 'ephemeral');
            data = lazyData;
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

    /**
     * 增量补图状态（前后端唯一轮询口）：返回本目录全部条目的最小状态 + 还差几张。
     * 同时它是「心跳」：页面在轮询 ⇒ 后台补图队列继续；离开不再轮询 ⇒ ~15s 后自动停。
     */
    async function folderThumbsController(req: ReqLike, res: http.ServerResponse) {
        const raw = req.params?.get('path') || '';
        const mode = (req.params?.get('mode') || 'cover') as OpenMode;
        const flat = req.params?.get('flat') === 'true';
        const empty = { pending: 0, items: [] as FolderThumbState[] };
        if (!raw || parseAnchor(raw)) return sendJson(res, { code: 200, data: empty });
        const parts = splitPath(raw);
        if (!parts) return sendJson(res, { code: 200, data: empty });
        const disk = await findDriveByLetter(parts.drive);
        if (!disk) return sendJson(res, { code: 200, data: empty });
        const { serial, drive } = disk;
        const relPath = parts.relPath;

        let items: FileInfo[];
        let source: 'cache' | 'ephemeral' = 'cache';
        if (flat) {
            items = await findSubtreeLeafItems(serial, relPath, mode);
            resumeFromItems(serial, drive, mode, items);
        } else {
            // 缓存库优先；没有就是「仅打开（不缓存）」的内存临时文档（同一套轮询口）
            let doc = await findCache(serial, relPath, mode);
            if (!doc) {
                doc = getEphemeralFolder(serial, relPath, mode);
                if (doc) source = 'ephemeral';
            }
            if (!doc) return sendJson(res, { code: 200, data: empty });
            items = doc.data;
            resumeRenditionForDoc(doc, drive, source);
        }

        const wired = await toWire(items, drive, serial, relPath);
        const states: FolderThumbState[] = wired.map(it => ({
            dir: it.dir,
            name: it.name,
            ...(it.ext !== undefined ? { ext: it.ext } : {}),
            type: it.type,
            ...(it.thumb ? { thumb: it.thumb } : {}),
            ...(it.preview ? { preview: it.preview } : {}),
            ...(it.previewReady ? { previewReady: true } : {}),
            ...(it.thumbPending ? { thumbPending: true } : {}),
        }));
        const pending = wired.reduce((n, it) => n + (it.thumbPending ? 1 : 0), 0);
        sendJson(res, {
            code: 200,
            data: {
                pending,
                items: states,
                ...(isRenditionStalled(serial, relPath, mode, source) ? { stalled: true } : {}),
            },
        });
    }

    return [
        ['GET', '/getFileTree', getFileTree],
        ['GET', '/anchorOf', anchorOfController],
        ['POST', '/probeLayers', probeLayersController],
        ['GET', '/isFolderCached', isFolderCachedController],
        ['POST', '/unCacheFolder', unCacheFolderController],
        ['GET', '/openFolder', openFolderController],
        ['GET', '/folderThumbs', folderThumbsController],
        ['GET', '/resolveAnchor', resolveAnchorController],
        ['GET', '/getAllCovers', getAllCoversController],
    ];
}
