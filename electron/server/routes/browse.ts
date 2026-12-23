import type http from 'node:http';
import * as fsasync from 'node:fs/promises';
import { hasBin, previewNameOf } from '../../utils/binStore';
import {
    findDriveByLetter, findDriveBySerial, getDrives,
    parseAnchor, serialOfDrive, splitPath, toAnchorPath, toFullPath,
} from '../../utils/driveIdentity';
import { findAllCachedCovers, findCache, findSubtreeLeafItems, insertCache, removeCache } from '../repos/cacheRepo';
import {
    haveFileItemsChanged,
    layerSourceChanged,
    mergeFreshRenditions,
    queueCacheWrite,
    readFolder,
    readFolderChecked,
    refreshCachedSubtree,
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
import {
    dropEphemeralFolder,
    getEphemeralEntry,
    loadEphemeralEntry,
    markEphemeralNeedsRevalidate,
    putEphemeralFolder,
} from '../services/ephemeralFolder';
import { setActiveFolderWatch, subscribeActiveFolderWatch } from '../services/activeFolderWatch';
import type { FileInfo, FolderCachePromotionResult, FolderRevalidateResult, FolderThumbState, OpenMode } from '../../../shared/contracts';
import type { ReqLike, RouteDeps, RouteEntry } from './types';

/** 比较两份增量元信息（子目录 mtime / 目录封面名）是否有差异 */
function mapsEqual<T>(a: Map<string, T>, b: Map<string, T>): boolean {
    if (a.size !== b.size) return false;
    for (const [k, v] of a) {
        if (!b.has(k) || b.get(k) !== v) return false;
    }
    return true;
}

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
            let changed = !doc || doc.dirMtime === undefined || doc.dirMtime !== st.mtimeMs;
            // 目录 mtime 不反映覆盖同名文件：目录没变时再核对条目源文件/封面，避免"更新读取"跳过改过封面的层
            if (!changed && doc) changed = await layerSourceChanged(drive.drive, doc.data);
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
            const existing = await findCache(serial, relPath, mode);
            if (existing) {
                putEphemeralFolder({
                    serial,
                    relPath: existing.relPath,
                    mode,
                    data: existing.data,
                    dirMtime: existing.dirMtime,
                    needsRevalidate: true,
                });
            }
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
            // 平铺把子树多份文档合成一屏：F5 / 显式重读必须按盘上实况刷新这些文档，
            // 否则改过的封面/文件在平铺里永远读的是旧缓存（旧实现直接忽略 noCache）
            if (noCache) await refreshCachedSubtree(serial, drive, relPath, mode);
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
            // 不落盘视图（仅打开不缓存 / F5 刷新未缓存目录）：
            // 非显式刷新且命中会话临时仓时直接秒开返回，再由前端后台增量核对；
            // 显式 F5（noCache）或首次打开则全量重扫子目录（仍复用未变动视频/图片指纹，不重抽）。
            const prevEntry = loadEphemeralEntry(serial, relPath, mode, !noCache);
            if (!noCache && prevEntry) {
                markEphemeralNeedsRevalidate(serial, relPath, mode, true);
                if (!deferRender) resumeRenditionForDoc(prevEntry.doc, drive, 'ephemeral');
                data = prevEntry.doc.data;
            } else {
                if (deferRender) noteBulkScanActivity();
                const outSubDirMtimes = new Map<string, number>();
                const outDirCoverNames = new Map<string, string>();
                const prevData = existing?.data ?? prevEntry?.doc.data;
                const lazyData = await readFolderChecked(
                    drive, serial, relPath, mode, prevData,
                    {
                        lazyRenditions: true,
                        prevSubDirMtimes: existing || noCache ? undefined : prevEntry?.subDirMtimes,
                        prevDirCoverNames: existing || noCache ? undefined : prevEntry?.dirCoverNames,
                        outSubDirMtimes,
                        outDirCoverNames,
                        retryFailed: noCache,
                    },
                );
                const dirMtime = await fsasync.stat(toFullPath(drive, relPath)).then((s) => s.mtimeMs, () => undefined);
                const eph = putEphemeralFolder({
                    serial,
                    relPath,
                    mode,
                    data: lazyData,
                    dirMtime,
                    subDirMtimes: outSubDirMtimes,
                    dirCoverNames: outDirCoverNames,
                    needsRevalidate: false,
                });
                if (!deferRender) resumeRenditionForDoc(eph, drive, 'ephemeral');
                data = lazyData;
            }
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
            // 缓存库优先；没有就是「仅打开（不缓存）」的快照（内存 / 持久层，同一套轮询口）
            let doc = await findCache(serial, relPath, mode);
            if (!doc) {
                const eph = loadEphemeralEntry(serial, relPath, mode);
                if (eph) {
                    doc = eph.doc;
                    source = 'ephemeral';
                }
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

    /** 切回或监听到变更时对会话临时目录做轻量增量核对；`deep` 时不按子目录 mtime 跳过 */
    async function revalidateFolderController(req: ReqLike, res: http.ServerResponse) {
        const body = (req.body || {}) as { path?: string; mode?: OpenMode; force?: boolean; deep?: boolean };
        const raw = body.path || '';
        const mode = (body.mode || 'cover') as OpenMode;
        const force = Boolean(body.force);
        const deep = Boolean(body.deep);
        const noop: FolderRevalidateResult = { changed: false };
        if (!raw || parseAnchor(raw)) return sendJson(res, { code: 200, data: noop });

        const parts = splitPath(raw);
        if (!parts) return sendJson(res, { code: 200, data: noop });
        const disk = await findDriveByLetter(parts.drive);
        if (!disk) return sendJson(res, { code: 200, data: { changed: false, offline: true } satisfies FolderRevalidateResult });

        const { serial, drive } = disk;
        const relPath = parts.relPath;
        const existing = await findCache(serial, relPath, mode);
        if (existing) {
            dropEphemeralFolder(serial, relPath, mode);
            return sendJson(res, { code: 200, data: { changed: false, cached: true } satisfies FolderRevalidateResult });
        }

        const prevEntry = loadEphemeralEntry(serial, relPath, mode, true);
        if (!prevEntry) {
            return sendJson(res, { code: 200, data: { changed: false, cached: false } satisfies FolderRevalidateResult });
        }
        if (!prevEntry.needsRevalidate && !force) {
            return sendJson(res, { code: 200, data: { changed: false, cached: false } satisfies FolderRevalidateResult });
        }

        const outSubDirMtimes = new Map<string, number>();
        const outDirCoverNames = new Map<string, string>();
        let freshData: FileInfo[];
        try {
            freshData = await readFolderChecked(
                drive, serial, relPath, mode, prevEntry.doc.data,
                {
                    lazyRenditions: true,
                    prevSubDirMtimes: deep ? undefined : prevEntry.subDirMtimes,
                    prevDirCoverNames: deep ? undefined : prevEntry.dirCoverNames,
                    outSubDirMtimes,
                    outDirCoverNames,
                    retryFailed: false,
                },
            );
        } catch (err: unknown) {
            const kind = (err as { kind?: string } | null)?.kind;
            if (kind === 'notFound') {
                dropEphemeralFolder(serial, relPath, mode);
                return sendJson(res, {
                    code: 200,
                    data: { changed: true, missing: true, cached: false } satisfies FolderRevalidateResult,
                });
            }
            if (kind === 'offline') {
                return sendJson(res, {
                    code: 200,
                    data: { changed: false, offline: true, cached: false } satisfies FolderRevalidateResult,
                });
            }
            throw err;
        }

        const latestEntry = getEphemeralEntry(serial, relPath, mode, false);
        const baseline = latestEntry?.doc.data ?? prevEntry.doc.data;
        const merged = mergeFreshRenditions(freshData, baseline);
        const changed = haveFileItemsChanged(baseline, merged);
        const dirMtime = await fsasync.stat(toFullPath(drive, relPath)).then((s) => s.mtimeMs, () => undefined);
        const metaChanged = dirMtime !== prevEntry.doc.dirMtime
            || !mapsEqual(prevEntry.subDirMtimes, outSubDirMtimes)
            || !mapsEqual(prevEntry.dirCoverNames, outDirCoverNames);
        if (changed || metaChanged) {
            const eph = putEphemeralFolder({
                serial,
                relPath,
                mode,
                data: merged,
                dirMtime,
                subDirMtimes: outSubDirMtimes,
                dirCoverNames: outDirCoverNames,
                needsRevalidate: false,
            });
            resumeRenditionForDoc(eph, drive, 'ephemeral');
        } else {
            // 核对结果与快照一致：只清内存待核对标记，不写库（减少无意义磁盘写）
            markEphemeralNeedsRevalidate(serial, relPath, mode, false);
        }

        if (!changed) {
            return sendJson(res, { code: 200, data: { changed: false, cached: false } satisfies FolderRevalidateResult });
        }
        return sendJson(res, {
            code: 200,
            data: {
                changed: true,
                cached: false,
                items: await toWire(merged, drive, serial, relPath),
            } satisfies FolderRevalidateResult,
        });
    }

    /** 把当前会话临时目录一键转正写入永久缓存库（复用已有列表与视频指纹，无需重复读盘抽帧） */
    async function cacheFolderController(req: ReqLike, res: http.ServerResponse) {
        const body = (req.body || {}) as { path?: string; mode?: OpenMode };
        const raw = body.path || '';
        const mode = (body.mode || 'cover') as OpenMode;
        const parts = splitPath(raw);
        if (!parts) {
            return sendJson(res, { code: 400, error: '当前路径不支持缓存' }, 400);
        }
        const disk = await findDriveByLetter(parts.drive);
        if (!disk) {
            return sendJson(res, { code: 500, error: `盘 ${parts.drive}: 现在不在`, kind: 'offline' }, 500);
        }
        const { serial, drive } = disk;
        const relPath = parts.relPath;

        const existing = await findCache(serial, relPath, mode);
        if (existing) {
            dropEphemeralFolder(serial, relPath, mode);
            return sendJson(res, {
                code: 200,
                data: { cached: true, count: existing.count } satisfies FolderCachePromotionResult,
            });
        }

        const ephEntry = loadEphemeralEntry(serial, relPath, mode, false);
        let doc = ephEntry?.doc ?? null;
        if (doc && ephEntry?.needsRevalidate) {
            const outSubDirMtimes = new Map<string, number>();
            const outDirCoverNames = new Map<string, string>();
            const fresh = await readFolderChecked(
                drive, serial, relPath, mode, doc.data,
                {
                    lazyRenditions: true,
                    prevSubDirMtimes: ephEntry.subDirMtimes,
                    prevDirCoverNames: ephEntry.dirCoverNames,
                    outSubDirMtimes,
                    outDirCoverNames,
                    retryFailed: false,
                },
            );
            const latest = getEphemeralEntry(serial, relPath, mode, false)?.doc.data ?? doc.data;
            const merged = mergeFreshRenditions(fresh, latest);
            const dirMtime = await fsasync.stat(toFullPath(drive, relPath)).then((s) => s.mtimeMs, () => undefined);
            doc = putEphemeralFolder({
                serial,
                relPath,
                mode,
                data: merged,
                dirMtime,
                subDirMtimes: outSubDirMtimes,
                dirCoverNames: outDirCoverNames,
                needsRevalidate: false,
            });
        }

        if (!doc) {
            doc = await scanAndCache(serial, drive, relPath, mode, { lazyRenditions: true });
            resumeRenditionForDoc(doc, drive, 'cache');
            return sendJson(res, {
                code: 200,
                data: { cached: true, count: doc.count } satisfies FolderCachePromotionResult,
            });
        }

        let canonicalRelPath = relPath;
        if (relPath) {
            try {
                const real = await fsasync.realpath(toFullPath(drive, relPath));
                const realParts = splitPath(real);
                if (realParts && realParts.drive.toUpperCase() === drive.toUpperCase()) {
                    const normReq = relPath.replace(/\/+$/, '').toLowerCase();
                    const normReal = realParts.relPath.replace(/\/+$/, '').toLowerCase();
                    if (normReq === normReal) {
                        canonicalRelPath = realParts.relPath.replace(/\/+$/, '');
                    }
                }
            } catch {
                // 真实路径规范化失败时保留原 relPath
            }
        }

        const persisted = {
            ...doc,
            relPath: canonicalRelPath,
            count: doc.data.length,
            dirMtime: doc.dirMtime ?? await fsasync.stat(toFullPath(drive, canonicalRelPath)).then((s) => s.mtimeMs, () => undefined),
        };
        await queueCacheWrite(serial, canonicalRelPath, mode, async () => {
            if (canonicalRelPath.toLowerCase() === relPath.toLowerCase() && canonicalRelPath !== relPath) {
                await removeCache(serial, relPath, mode);
            }
            await removeCache(serial, canonicalRelPath, mode);
            await insertCache(persisted);
        });
        dropEphemeralFolder(serial, relPath, mode);
        resumeRenditionForDoc(persisted, drive, 'cache');

        return sendJson(res, {
            code: 200,
            data: { cached: true, count: persisted.count } satisfies FolderCachePromotionResult,
        });
    }

    /** 切换当前停驻目录的单点实时监听（传入空 path 立即释放句柄） */
    async function watchFolderController(req: ReqLike, res: http.ServerResponse) {
        const body = (req.body || {}) as { path?: string | null; mode?: OpenMode };
        const raw = typeof body.path === 'string' ? body.path : '';
        const mode = (body.mode || 'cover') as OpenMode;
        if (!raw || parseAnchor(raw)) {
            setActiveFolderWatch(null);
            return sendJson(res, { code: 200, data: { watching: false } });
        }
        const parts = splitPath(raw);
        if (!parts) {
            setActiveFolderWatch(null);
            return sendJson(res, { code: 200, data: { watching: false } });
        }
        const disk = await findDriveByLetter(parts.drive);
        if (!disk) {
            setActiveFolderWatch(null);
            return sendJson(res, { code: 200, data: { watching: false } });
        }
        const watching = setActiveFolderWatch({
            fullPath: toFullPath(disk.drive, parts.relPath),
            serial: disk.serial,
            relPath: parts.relPath,
            mode,
        });
        return sendJson(res, { code: 200, data: { watching } });
    }

    function watchFolderStreamController(req: ReqLike, res: http.ServerResponse) {
        res.writeHead(200, {
            'Content-Type': 'text/event-stream;charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
        });
        res.write(': connected\n\n');
        const unsub = subscribeActiveFolderWatch((ev) => {
            if (!res.writableEnded) {
                res.write(`data: ${JSON.stringify(ev)}\n\n`);
            }
        });
        let closed = false;
        const cleanup = () => {
            if (closed) return;
            closed = true;
            unsub();
            if (!res.writableEnded) res.end();
        };
        req.on('close', cleanup);
        res.on('close', cleanup);
    }

    return [
        ['GET', '/getFileTree', getFileTree],
        ['GET', '/anchorOf', anchorOfController],
        ['POST', '/probeLayers', probeLayersController],
        ['GET', '/isFolderCached', isFolderCachedController],
        ['POST', '/unCacheFolder', unCacheFolderController],
        ['POST', '/revalidateFolder', revalidateFolderController],
        ['POST', '/cacheFolder', cacheFolderController],
        ['POST', '/watchFolder', watchFolderController],
        ['GET', '/watchFolderStream', watchFolderStreamController],
        ['GET', '/openFolder', openFolderController],
        ['GET', '/folderThumbs', folderThumbsController],
        ['GET', '/resolveAnchor', resolveAnchorController],
        ['GET', '/getAllCovers', getAllCoversController],
    ];
}
