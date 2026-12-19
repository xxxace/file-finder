/**
 * 「仅打开（不缓存）」目录快照的持久化仓库（独立 `uncached.sqlite`）。
 *
 * 职责边界：只做 SQLite 持久化（建表 / 读写 / 删除 / LRU 淘汰 / 指纹汇总），不碰业务与 req/res。
 * 与正式缓存库 `cache.sqlite` 物理隔离 ⇒ 不进缓存记录、统计、全盘搜索、备份导入导出；
 * 仅用于重启后复用上次快照与封面指纹，避免重复读盘抽帧。
 * 读多写少：纯读取不写库，只有快照真正变化时才 upsert。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import config from '../../config';
import { encodeCacheData, decodeCacheData } from '../cacheCodec';
import { CACHE_VERSION } from './cacheRepo';
import type { OpenMode, SearchCache } from '../../../shared/contracts';

export const UNCACHED_DB_FILE = 'uncached.sqlite';
/** 持久层容量上限（按 touched_at 最久未用淘汰）；内存热层另有更小上限 */
export const MAX_UNCACHED_ENTRIES = 512;
/** 超过该时长未被访问/更新的快照在下次启动时清掉（防止已删目录的残留长期占盘并保护过期指纹） */
export const MAX_UNCACHED_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export interface UncachedSnapshotRecord {
    doc: SearchCache;
    subDirMtimes: Map<string, number>;
    dirCoverNames: Map<string, string>;
    touchedAt: number;
}

interface RawUncachedRow {
    serial: string;
    rel_path_lower: string;
    mode: string;
    rel_path: string;
    v: number;
    create_at: string;
    dir_mtime: number | null;
    data_zstd: Uint8Array;
    sub_dir_mtimes: string;
    dir_cover_names: string;
    touched_at: number;
}

let db: DatabaseSync | null = null;
let dbPath = '';
let loadError: Error | null = null;

const keyLower = (relPath: string) => (relPath || '').toLowerCase();

function closeDbHandle(): void {
    if (db) {
        try {
            db.close();
        } catch {
            // ignore close errors during reset
        }
        db = null;
    }
}

function openDb(filePath: string): DatabaseSync {
    const conn = new DatabaseSync(filePath);
    try {
        conn.exec(`
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA busy_timeout = 5000;
            PRAGMA auto_vacuum = INCREMENTAL;

            CREATE TABLE IF NOT EXISTS uncached_entries (
                serial TEXT NOT NULL,
                rel_path_lower TEXT NOT NULL,
                mode TEXT NOT NULL,
                rel_path TEXT NOT NULL,
                v INTEGER NOT NULL,
                create_at TEXT NOT NULL,
                dir_mtime REAL,
                data_zstd BLOB NOT NULL,
                sub_dir_mtimes TEXT NOT NULL,
                dir_cover_names TEXT NOT NULL,
                sigs TEXT NOT NULL,
                touched_at INTEGER NOT NULL,
                PRIMARY KEY (serial, rel_path_lower, mode)
            ) WITHOUT ROWID;

            CREATE INDEX IF NOT EXISTS idx_uncached_touched
                ON uncached_entries (touched_at);
        `);
        // 缓存版本升级后旧快照作废（与 cache.sqlite 同一条版本纪律）
        conn.prepare('DELETE FROM uncached_entries WHERE v != ?').run(CACHE_VERSION);
        // 清理长期未访问的残留快照（已删/改名目录不会永远占着容量与指纹保护）
        conn.prepare('DELETE FROM uncached_entries WHERE touched_at < ?').run(Date.now() - MAX_UNCACHED_AGE_MS);
        return conn;
    } catch (err) {
        try {
            conn.close();
        } catch {
            // ignore
        }
        throw err;
    }
}

/** 初始化（或切换）未缓存快照库。失败降级为仅内存态，不阻塞主流程。 */
export function initUncachedRepo(dataDir?: string): void {
    closeDbHandle();
    loadError = null;
    const dir = dataDir ?? config.userBasePath;
    dbPath = path.join(dir, UNCACHED_DB_FILE);
    try {
        fs.mkdirSync(dir, { recursive: true });
        db = openDb(dbPath);
    } catch (err) {
        db = null;
        loadError = err instanceof Error ? err : new Error(String(err));
        console.error('[uncachedRepo] 未缓存快照库初始化失败（将仅保留内存态）:', loadError);
    }
}

/** 迁移数据目录 / 退出前冲刷并关闭句柄 */
export function closeUncachedRepo(): void {
    if (db) {
        try {
            db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
        } catch {
            // ignore
        }
    }
    closeDbHandle();
}

export function uncachedRepoFailed(): Error | null {
    return loadError;
}

function pruneOverflow(conn: DatabaseSync): void {
    const row = conn.prepare('SELECT COUNT(*) AS cnt FROM uncached_entries').get() as { cnt: number } | undefined;
    const overflow = (Number(row?.cnt) || 0) - MAX_UNCACHED_ENTRIES;
    if (overflow <= 0) return;
    conn.prepare(`
        DELETE FROM uncached_entries
        WHERE (serial, rel_path_lower, mode) IN (
            SELECT serial, rel_path_lower, mode FROM uncached_entries
            ORDER BY touched_at ASC LIMIT ?
        )
    `).run(overflow);
}

function parseNumberMap(raw: string): Map<string, number> {
    const out = new Map<string, number>();
    try {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) {
            for (const pair of arr) {
                if (Array.isArray(pair) && typeof pair[0] === 'string' && typeof pair[1] === 'number') {
                    out.set(pair[0], pair[1]);
                }
            }
        }
    } catch {
        // 损坏的元信息按空表处理
    }
    return out;
}

function parseStringMap(raw: string): Map<string, string> {
    const out = new Map<string, string>();
    try {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) {
            for (const pair of arr) {
                if (Array.isArray(pair) && typeof pair[0] === 'string' && typeof pair[1] === 'string') {
                    out.set(pair[0], pair[1]);
                }
            }
        }
    } catch {
        // 损坏的元信息按空表处理
    }
    return out;
}

/** 保存（或覆盖）一份目录快照；超出容量上限按最久未用淘汰。 */
export function saveUncachedSnapshot(record: UncachedSnapshotRecord): void {
    if (!db) return;
    const { doc } = record;
    const sigs = new Set<string>();
    for (const item of doc.data) {
        if (typeof item.sig === 'string' && item.sig) sigs.add(item.sig.toLowerCase());
    }
    try {
        const blob = encodeCacheData(doc.relPath, doc.data);
        db.prepare(`
            INSERT OR REPLACE INTO uncached_entries
            (serial, rel_path_lower, mode, rel_path, v, create_at, dir_mtime, data_zstd,
             sub_dir_mtimes, dir_cover_names, sigs, touched_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
            doc.serial,
            keyLower(doc.relPath),
            doc.mode,
            doc.relPath,
            CACHE_VERSION,
            doc.create_at,
            doc.dirMtime ?? null,
            blob,
            JSON.stringify([...record.subDirMtimes.entries()]),
            JSON.stringify([...record.dirCoverNames.entries()]),
            JSON.stringify([...sigs]),
            record.touchedAt,
        );
        pruneOverflow(db);
    } catch (err) {
        console.error('[uncachedRepo] 保存未缓存快照失败:', doc.relPath, err);
    }
}

/** 读取一份目录快照（版本不匹配 / 损坏一律按未命中处理）。 */
export function loadUncachedSnapshot(
    serial: string,
    relPath: string,
    mode: OpenMode,
): UncachedSnapshotRecord | null {
    if (!db) return null;
    try {
        const row = db.prepare(`
            SELECT serial, rel_path_lower, mode, rel_path, v, create_at, dir_mtime, data_zstd,
                   sub_dir_mtimes, dir_cover_names, touched_at
            FROM uncached_entries
            WHERE serial = ? AND rel_path_lower = ? AND mode = ?
        `).get(serial, keyLower(relPath), mode) as RawUncachedRow | undefined;
        if (!row || Number(row.v) !== CACHE_VERSION) return null;
        const data = decodeCacheData(row.rel_path, row.data_zstd);
        const doc: SearchCache = {
            v: Number(row.v),
            serial: row.serial,
            relPath: row.rel_path,
            mode: row.mode as OpenMode,
            count: data.length,
            data,
            create_at: row.create_at,
            ...(row.dir_mtime !== null && row.dir_mtime !== undefined ? { dirMtime: Number(row.dir_mtime) } : {}),
        };
        return {
            doc,
            subDirMtimes: parseNumberMap(row.sub_dir_mtimes),
            dirCoverNames: parseStringMap(row.dir_cover_names),
            touchedAt: Number(row.touched_at) || Date.now(),
        };
    } catch (err) {
        console.error('[uncachedRepo] 读取未缓存快照失败:', relPath, err);
        return null;
    }
}

/** 删除一份目录快照（转正缓存 / 目录消失 / 撤销时清理） */
export function deleteUncachedSnapshot(serial: string, relPath: string, mode: OpenMode): void {
    if (!db) return;
    try {
        db.prepare('DELETE FROM uncached_entries WHERE serial = ? AND rel_path_lower = ? AND mode = ?')
            .run(serial, keyLower(relPath), mode);
    } catch (err) {
        console.error('[uncachedRepo] 删除未缓存快照失败:', relPath, err);
    }
}

/** 轻量续期：只更新 touched_at（避免纯读取也整行重编码；供跨重启载入时低频调用） */
export function touchUncachedSnapshot(serial: string, relPath: string, mode: OpenMode, touchedAt: number): void {
    if (!db) return;
    try {
        db.prepare('UPDATE uncached_entries SET touched_at = ? WHERE serial = ? AND rel_path_lower = ? AND mode = ?')
            .run(touchedAt, serial, keyLower(relPath), mode);
    } catch (err) {
        console.error('[uncachedRepo] 续期未缓存快照失败:', relPath, err);
    }
}

/** 汇总持久层仍保留的所有封面指纹（供孤儿图片清理保护，不读取/解压快照正文） */
export function collectUncachedSnapshotSigs(): Set<string> {
    const out = new Set<string>();
    if (!db) return out;
    try {
        const rows = db.prepare('SELECT sigs FROM uncached_entries').all() as Array<{ sigs: string }>;
        for (const row of rows) {
            try {
                const arr = JSON.parse(row.sigs);
                if (Array.isArray(arr)) {
                    for (const sig of arr) {
                        if (typeof sig === 'string' && sig) out.add(sig.toLowerCase());
                    }
                }
            } catch {
                // 单行损坏不影响其余行
            }
        }
    } catch (err) {
        console.error('[uncachedRepo] 汇总未缓存指纹失败:', err);
    }
    return out;
}

if (process.env.NODE_ENV !== 'test') {
    initUncachedRepo();
}
