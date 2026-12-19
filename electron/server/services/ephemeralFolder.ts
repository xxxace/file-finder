/**
 * 「仅打开（不缓存）」目录快照服务：内存热层 + 持久层（`uncachedFolderRepo`）。
 *
 * 职责边界：
 * - 本模块只管快照的生命周期与热层 LRU，不直接碰 SQLite；
 * - 持久化交给 `uncachedFolderRepo`，与正式缓存库物理隔离（不进缓存记录/备份导入导出）；
 * - 重启后首次打开由 `loadEphemeralEntry` 从持久层载入并标 `needsRevalidate=true`，
 *   再由后台 `/revalidateFolder` 增量核对；文件未变则零抽帧、零写库。
 */
import dayjs from 'dayjs';
import { CACHE_VERSION } from '../repos/cacheRepo';
import {
    collectUncachedSnapshotSigs,
    deleteUncachedSnapshot,
    loadUncachedSnapshot,
    saveUncachedSnapshot,
    touchUncachedSnapshot,
} from '../repos/uncachedFolderRepo';
import type { FileInfo, OpenMode, SearchCache } from '../../../shared/contracts';

/** 内存热层容量上限（超出按最久未用丢，持久层仍保留，下次打开再载入） */
const MAX_DOCS = 128;
/** 跨重启载入时，若持久层 touched_at 超过该间隔才写一次续期（避免每次打开都写盘） */
const TOUCH_REFRESH_MS = 24 * 60 * 60 * 1000;

export interface EphemeralEntry {
    doc: SearchCache;
    /** 第一层子目录名（小写）→ 上次读取时的目录 mtimeMs（cover 增量复用跳过未变动子目录） */
    subDirMtimes: Map<string, number>;
    /** 第一层普通文件夹名（小写）→ 命中的目录封面文件名（跳过 4 次固定封面 stat） */
    dirCoverNames: Map<string, string>;
    /** RAM / 持久层载入的复用结果在回到这一屏时需后台做一次增量核对；刚完成扫描/核对时为 false */
    needsRevalidate: boolean;
    touchedAt: number;
    /** 上次写入持久层 touched_at 的时间（内存 LRU 与持久层续期节流各用一份） */
    dbTouchedAt: number;
}

const docs = new Map<string, EphemeralEntry>();

const keyOf = (serial: string, relPath: string, mode: OpenMode) =>
    `${serial}\u0000${(relPath || '').toLowerCase()}\u0000${mode}`;

/** 容量上限淘汰（内存热层；持久层由仓库按自己的上限淘汰） */
function sweep(): void {
    while (docs.size > MAX_DOCS) {
        const oldest = docs.keys().next().value as string | undefined;
        if (oldest === undefined) break;
        docs.delete(oldest);
    }
}

function persistEntry(entry: EphemeralEntry): void {
    saveUncachedSnapshot({
        doc: entry.doc,
        subDirMtimes: entry.subDirMtimes,
        dirCoverNames: entry.dirCoverNames,
        touchedAt: entry.touchedAt,
    });
}

export function putEphemeralFolder(input: {
    serial: string;
    relPath: string;
    mode: OpenMode;
    data: FileInfo[];
    dirMtime?: number;
    subDirMtimes?: Map<string, number>;
    dirCoverNames?: Map<string, string>;
    needsRevalidate?: boolean;
}): SearchCache {
    const now = Date.now();
    const relPath = input.relPath || '';
    const doc: SearchCache = {
        v: CACHE_VERSION,
        serial: input.serial,
        relPath,
        mode: input.mode,
        count: input.data.length,
        data: input.data,
        create_at: dayjs().format('YYYY-MM-DD HH:mm:ss'),
        ...(input.dirMtime !== undefined ? { dirMtime: input.dirMtime } : {}),
    };
    const key = keyOf(doc.serial, doc.relPath, doc.mode);
    const entry: EphemeralEntry = {
        doc,
        subDirMtimes: input.subDirMtimes ? new Map(input.subDirMtimes) : new Map(),
        dirCoverNames: input.dirCoverNames ? new Map(input.dirCoverNames) : new Map(),
        needsRevalidate: Boolean(input.needsRevalidate),
        touchedAt: now,
        dbTouchedAt: now,
    };
    docs.delete(key);
    docs.set(key, entry);
    sweep();
    persistEntry(entry);
    return doc;
}

/**
 * 读取完整临时条目（含子目录增量元信息）。
 * `touch=true` 会刷新 LRU 位置（页面打开/轮询时）；后台补图队列传 `false`。
 */
export function getEphemeralEntry(
    serial: string,
    relPath: string,
    mode: OpenMode,
    touch = true,
): EphemeralEntry | null {
    const key = keyOf(serial, relPath, mode);
    const e = docs.get(key);
    if (!e) return null;
    if (touch) {
        const now = Date.now();
        e.touchedAt = now;
        // 持久层续期同样节流（≥24h 才写一次），避免每次打开都产生磁盘写
        if (now - e.dbTouchedAt >= TOUCH_REFRESH_MS) {
            touchUncachedSnapshot(serial, relPath, mode, now);
            e.dbTouchedAt = now;
        }
        docs.delete(key);
        docs.set(key, e);
    }
    return e;
}

/**
 * 取快照：内存热层优先；miss 时从持久层载入（应用重启后的首次打开）。
 *
 * ⚠️ 从持久层载入的条目一律 `needsRevalidate=true`：关闭期间磁盘可能已变化，
 *    必须由随后的 `/revalidateFolder` 做一次轻量增量核对。
 * 从持久层读快照本身不写库；仅 `touch=true` 且 `touched_at` 超过 `TOUCH_REFRESH_MS` 时低频续期一次
 *（`touch=false` 的 F5 / 后台取数路径不续期，避免把读取变成写盘）。
 */
export function loadEphemeralEntry(
    serial: string,
    relPath: string,
    mode: OpenMode,
    touch = true,
): EphemeralEntry | null {
    const hit = getEphemeralEntry(serial, relPath, mode, touch);
    if (hit) return hit;
    const rec = loadUncachedSnapshot(serial, relPath, mode);
    if (!rec) return null;
    const now = Date.now();
    let dbTouchedAt = rec.touchedAt;
    if (touch && now - dbTouchedAt >= TOUCH_REFRESH_MS) {
        touchUncachedSnapshot(serial, relPath, mode, now);
        dbTouchedAt = now;
    }
    const entry: EphemeralEntry = {
        doc: rec.doc,
        subDirMtimes: rec.subDirMtimes,
        dirCoverNames: rec.dirCoverNames,
        needsRevalidate: true,
        touchedAt: now,
        dbTouchedAt,
    };
    const key = keyOf(rec.doc.serial, rec.doc.relPath, rec.doc.mode);
    docs.delete(key);
    docs.set(key, entry);
    sweep();
    return entry;
}

export function getEphemeralFolder(serial: string, relPath: string, mode: OpenMode, touch = true): SearchCache | null {
    return getEphemeralEntry(serial, relPath, mode, touch)?.doc ?? null;
}

export function markEphemeralNeedsRevalidate(
    serial: string,
    relPath: string,
    mode: OpenMode,
    value = true,
): void {
    const e = docs.get(keyOf(serial, relPath, mode));
    if (e) e.needsRevalidate = value;
}

/** 后台补图队列把新 sig/failed 写回内存文档后，同步落一份到持久层（不写正式缓存库） */
export function persistEphemeralFolder(serial: string, relPath: string, mode: OpenMode): void {
    const e = docs.get(keyOf(serial, relPath, mode));
    if (!e) return;
    const now = Date.now();
    e.touchedAt = now;
    e.dbTouchedAt = now;
    persistEntry(e);
}

/** 同一目录已经落盘缓存后，临时文档就不该再被用（下次 `/folderThumbs` 会走缓存库） */
export function dropEphemeralFolder(serial: string, relPath: string, mode: OpenMode): void {
    docs.delete(keyOf(serial, relPath, mode));
    deleteUncachedSnapshot(serial, relPath, mode);
}

/** 汇总内存热层 + 持久层仍保留的缩略图指纹，防止清理冗余把在用的未缓存封面当孤儿删掉 */
export function collectEphemeralSigs(): Set<string> {
    const sigs = collectUncachedSnapshotSigs();
    for (const entry of docs.values()) {
        for (const item of entry.doc.data) {
            if (typeof item.sig === 'string' && item.sig) {
                sigs.add(item.sig.toLowerCase());
            }
        }
    }
    return sigs;
}

/** 切换数据目录时清空内存热层（持久层由仓库自行切换） */
export function clearEphemeralFolders(): void {
    docs.clear();
}

export function clearEphemeralFoldersForTest(): void {
    docs.clear();
}
