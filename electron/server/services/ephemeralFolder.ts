/**
 * 「仅打开（不缓存）」这类不落盘屏幕的内存文档仓库。
 *
 * 为什么：快速扫描把图交给后台补图队列，队列需要一份"sig / rendition 写回哪里"的文档。
 * noSave / saveIfCached-未缓存 按语义不能写 cache.sqlite，就放进程内存（同形 SearchCache）；
 * `/folderThumbs` 在缓存库查不到时来这里找。只靠轮询/打开续命（TTL），离开后自然过期，不落盘。
 */
import dayjs from 'dayjs';
import { CACHE_VERSION } from '../repos/cacheRepo';
import type { FileInfo, OpenMode, SearchCache } from '../../../shared/contracts';

const TTL_MS = 5 * 60_000;
const MAX_DOCS = 8;

interface EphemeralEntry {
    doc: SearchCache;
    touchedAt: number;
}

const docs = new Map<string, EphemeralEntry>();

const keyOf = (serial: string, relPath: string, mode: OpenMode) =>
    `${serial}\u0000${(relPath || '').toLowerCase()}\u0000${mode}`;

/** 过期清理 + 容量上限（超出按最久未用丢） */
function sweep(now = Date.now()): void {
    for (const [k, e] of docs) {
        if (now - e.touchedAt > TTL_MS) docs.delete(k);
    }
    while (docs.size > MAX_DOCS) {
        const oldest = docs.keys().next().value as string | undefined;
        if (oldest === undefined) break;
        docs.delete(oldest);
    }
}

export function putEphemeralFolder(input: {
    serial: string;
    relPath: string;
    mode: OpenMode;
    data: FileInfo[];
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
    };
    const key = keyOf(doc.serial, doc.relPath, doc.mode);
    docs.delete(key);
    docs.set(key, { doc, touchedAt: now });
    sweep(now);
    return doc;
}

/**
 * touch=true 续命（页面打开/轮询时）；后台队列取文档传 false —— 没人看时别让临时文档永不退场。
 */
export function getEphemeralFolder(serial: string, relPath: string, mode: OpenMode, touch = true): SearchCache | null {
    const key = keyOf(serial, relPath, mode);
    const e = docs.get(key);
    if (!e) return null;
    const now = Date.now();
    if (now - e.touchedAt > TTL_MS) {
        docs.delete(key);
        return null;
    }
    if (touch) {
        e.touchedAt = now;
        docs.delete(key);
        docs.set(key, e);
    }
    return e.doc;
}

/** 同一目录已经落盘缓存后，临时文档就不该再被用（下次 `/folderThumbs` 会走缓存库） */
export function dropEphemeralFolder(serial: string, relPath: string, mode: OpenMode): void {
    docs.delete(keyOf(serial, relPath, mode));
}
