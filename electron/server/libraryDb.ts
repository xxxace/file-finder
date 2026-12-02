import { DatabaseSync, backup } from 'node:sqlite';
import crypto from 'node:crypto';
import * as fsasync from 'node:fs/promises';
import path from 'node:path';
import config from '../config';
import { ALIAS_MAP } from './assistant/gfriends';
import type { HitRecord } from './assistant/hits';
import { normalizeActorName, relOfPath } from './assistant/textNormalize';
import { rebuildWorkTagsInConn } from './libraryTags';

/**
 * 旧 `javbus-actresses.json` 的一条记录（**只用于一次性迁移**）。
 * 原定义住在已废弃的 `assistant/javbus.ts`，随那个私有爬虫一起搬到这里 ——
 * 迁移是"读历史文件"，类型也该跟着历史数据走，而不是跟着实现走。
 */
interface JavBusCacheRecord {
    matchedName: string;
    avatarUrl: string;
    starId: string;
    updatedAt: number;
}

let activeDataDir = config.userBasePath;

export let LIBRARY_DB_PATH = path.join(activeDataDir, 'library.sqlite');
export let BEFORE_RESTORE_LIBRARY_PATH = path.join(activeDataDir, 'library-before-restore.sqlite');

let db: DatabaseSync | null = null;
let loadError: Error | null = null;
let initPromise: Promise<void> | null = null;
let initQueue: Promise<unknown> = Promise.resolve();
let writeQueue: Promise<unknown> = Promise.resolve();

function applyPragmasAndSchema(conn: DatabaseSync): void {
    conn.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
        PRAGMA busy_timeout = 5000;
        PRAGMA foreign_keys = ON;

        CREATE TABLE IF NOT EXISTS works (
            work_key TEXT PRIMARY KEY,
            title TEXT,
            release_date TEXT,
            duration TEXT,
            director TEXT,
            studio TEXT,
            series TEXT,
            tags_json TEXT,
            summary TEXT,
            meta_source TEXT,
            meta_updated_at INTEGER,
            created_at INTEGER
        );

        CREATE TABLE IF NOT EXISTS work_locations (
            serial TEXT NOT NULL,
            rel_path TEXT NOT NULL,
            work_key TEXT NOT NULL,
            kind TEXT NOT NULL,
            last_seen_at INTEGER,
            PRIMARY KEY (serial, rel_path)
        );

        CREATE INDEX IF NOT EXISTS idx_work_locations_work_key
            ON work_locations (work_key);

        CREATE TABLE IF NOT EXISTS actors (
            actor_id TEXT PRIMARY KEY,
            canonical_name TEXT NOT NULL,
            gender TEXT NOT NULL DEFAULT 'unknown',
            avatar_url TEXT,
            avatar_sig TEXT,
            avatar_source TEXT,
            bio_json TEXT,
            wall_hidden INTEGER NOT NULL DEFAULT 0,
            updated_at INTEGER
        );

        CREATE TABLE IF NOT EXISTS actor_aliases (
            alias_norm TEXT PRIMARY KEY,
            alias_raw TEXT NOT NULL,
            actor_id TEXT NOT NULL,
            source TEXT NOT NULL,
            created_at INTEGER
        );

        CREATE INDEX IF NOT EXISTS idx_actor_aliases_actor_id
            ON actor_aliases (actor_id);

        -- 合并的账：合并会把源记录删掉，事后想拆开只能靠这里记下"当时搬走了什么"。
        -- 只记**真正搬过去**的作品（本来就在目标名下的不算），否则拆出会把目标自己的作品也带走。
        CREATE TABLE IF NOT EXISTS actor_merges (
            merge_id INTEGER PRIMARY KEY AUTOINCREMENT,
            to_actor_id TEXT NOT NULL,
            from_name TEXT NOT NULL,
            from_alias_norm TEXT NOT NULL,
            work_keys_json TEXT NOT NULL,
            alias_norms_json TEXT NOT NULL,
            created_at INTEGER
        );

        CREATE INDEX IF NOT EXISTS idx_actor_merges_to
            ON actor_merges (to_actor_id);

        -- 这个人用过的头像（含合并带过来的）。换头像 / 合并都会先把旧的那张记在这里，
        -- 否则真图一覆盖就再也找不回来（bin 里的字节还在，sig 丢了等于线索断了）。
        CREATE TABLE IF NOT EXISTS actor_avatar_candidates (
            actor_id TEXT NOT NULL,
            sig TEXT NOT NULL,
            source TEXT,
            created_at INTEGER,
            PRIMARY KEY (actor_id, sig)
        );

        CREATE TABLE IF NOT EXISTS actor_site_refs (
            site_id TEXT NOT NULL,
            external_key TEXT NOT NULL,
            actor_id TEXT NOT NULL,
            PRIMARY KEY (site_id, external_key)
        );

        CREATE INDEX IF NOT EXISTS idx_actor_site_refs_actor_id
            ON actor_site_refs (actor_id);

        CREATE TABLE IF NOT EXISTS work_actors (
            work_key TEXT NOT NULL,
            actor_id TEXT NOT NULL,
            role_order INTEGER NOT NULL DEFAULT 0,
            source TEXT NOT NULL,
            PRIMARY KEY (work_key, actor_id)
        );

        CREATE INDEX IF NOT EXISTS idx_work_actors_actor_id
            ON work_actors (actor_id);

        CREATE TABLE IF NOT EXISTS scrape_hits (
            work_key TEXT NOT NULL,
            field_kind TEXT NOT NULL DEFAULT 'cover',
            hit_site TEXT NOT NULL,
            cover_url TEXT,
            payload_json TEXT,
            tombstone INTEGER NOT NULL DEFAULT 0,
            updated_at INTEGER,
            PRIMARY KEY (work_key, field_kind)
        );

        -- 类型归一（派生自 works.tags_json，见 libraryTags.ts）
        CREATE TABLE IF NOT EXISTS tags (
            tag_key TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            created_at INTEGER
        );

        CREATE TABLE IF NOT EXISTS tag_aliases (
            alias_norm TEXT PRIMARY KEY,
            alias_raw TEXT NOT NULL,
            tag_key TEXT NOT NULL,
            source TEXT NOT NULL,
            created_at INTEGER
        );

        CREATE INDEX IF NOT EXISTS idx_tag_aliases_tag_key
            ON tag_aliases (tag_key);

        CREATE TABLE IF NOT EXISTS work_tags (
            work_key TEXT NOT NULL,
            tag_key TEXT NOT NULL,
            sort_order INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (work_key, tag_key)
        );

        CREATE INDEX IF NOT EXISTS idx_work_tags_tag_key
            ON work_tags (tag_key);

        -- 领域库自身的元信息（目前只存词表版本）
        CREATE TABLE IF NOT EXISTS library_meta (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
    `);

    const cols = conn.prepare('PRAGMA table_info(actors)').all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === 'gender')) {
        conn.exec("ALTER TABLE actors ADD COLUMN gender TEXT NOT NULL DEFAULT 'unknown'");
    }
    // 抓不到头像的演员由用户标记跳过：全量补不再带上她，前端显示内置占位图（2026-12-01）
    if (!cols.some((c) => c.name === 'avatar_skip')) {
        conn.exec('ALTER TABLE actors ADD COLUMN avatar_skip INTEGER NOT NULL DEFAULT 0');
    }
    /**
     * 手动移出演员墙（2026-12-02）。
     * ⚠️ 必须与 `gender` 分开：`gender` 是**事实**（站点给的男女，抓取会写），
     *    这一列是**偏好**（主人不想看到她）。合成一列就等于伪造事实。
     */
    if (!cols.some((c) => c.name === 'wall_hidden')) {
        conn.exec('ALTER TABLE actors ADD COLUMN wall_hidden INTEGER NOT NULL DEFAULT 0');
    }
}

function openSqliteConnection(filePath: string): DatabaseSync {
    const conn = new DatabaseSync(filePath);
    try {
        applyPragmasAndSchema(conn);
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

function closeDbHandle(): void {
    if (db) {
        try {
            db.close();
        } catch {
            // ignore
        }
        db = null;
    }
}

async function fileExists(p: string): Promise<boolean> {
    try {
        await fsasync.access(p);
        return true;
    } catch {
        return false;
    }
}

function runInTransaction(conn: DatabaseSync, fn: () => void): void {
    conn.exec('BEGIN');
    try {
        fn();
        conn.exec('COMMIT');
    } catch (err) {
        try {
            conn.exec('ROLLBACK');
        } catch {
            // ignore
        }
        throw err;
    }
}

/** 串行写队列，避免并发写触发 SQLITE_BUSY */
export function enqueueLibraryWrite<T>(fn: () => T | Promise<T>): Promise<T> {
    const next = writeQueue.then(fn, fn);
    writeQueue = next.then(() => undefined, () => undefined);
    return next;
}

/** 将 gfriends.ts 的 ALIAS_MAP 幂等写入 actors + actor_aliases (source = 'seed') */
function seedAliasMap(conn: DatabaseSync): void {
    const now = Date.now();
    const findAliasStmt = conn.prepare('SELECT actor_id FROM actor_aliases WHERE alias_norm = ?');
    const findActorByNameStmt = conn.prepare('SELECT actor_id FROM actors WHERE canonical_name = ?');
    const insertActorStmt = conn.prepare(
        'INSERT INTO actors (actor_id, canonical_name, updated_at) VALUES (?, ?, ?)'
    );
    const insertAliasStmt = conn.prepare(
        "INSERT OR IGNORE INTO actor_aliases (alias_norm, alias_raw, actor_id, source, created_at) VALUES (?, ?, ?, 'seed', ?)"
    );

    runInTransaction(conn, () => {
        for (const [aliasRaw, canonicalName] of Object.entries(ALIAS_MAP)) {
            const canonTrimmed = canonicalName.trim();
            const aliasTrimmed = aliasRaw.trim();
            if (!canonTrimmed) continue;

            const canonNorm = normalizeActorName(canonTrimmed);
            const aliasNorm = normalizeActorName(aliasTrimmed);

            let actorId: string | undefined;
            if (canonNorm) {
                const byAlias = findAliasStmt.get(canonNorm) as { actor_id: string } | undefined;
                actorId = byAlias?.actor_id;
            }
            if (!actorId) {
                const byName = findActorByNameStmt.get(canonTrimmed) as { actor_id: string } | undefined;
                actorId = byName?.actor_id;
            }
            if (!actorId) {
                actorId = crypto.randomUUID();
                insertActorStmt.run(actorId, canonTrimmed, now);
            }

            if (canonNorm) {
                insertAliasStmt.run(canonNorm, canonTrimmed, actorId, now);
            }
            if (aliasNorm) {
                insertAliasStmt.run(aliasNorm, aliasTrimmed, actorId, now);
            }
        }
    });
}

/**
 * 一次性迁移：把 `work_locations.rel_path` 里混进来的 `\` 归一成 `/`。
 *
 * ⚠️ 判据（`relOfPath`）：rel_path 只允许 `/` 分隔、无首尾分隔符。历史上有 7 行是
 *    `父目录\子目录/文件名`（某条生产路径用了 `path.join` 再和 `/` 拼）。
 *    **不只是显示难看**：`PRIMARY KEY (serial, rel_path)` 会把它和规范形式当成两行，
 *    同一位置存两份、按路径反查会落空。
 * ⚠️ 归一后若与已有行撞键 ⇒ **丢掉脏的那条**：同一位置留一份就够。
 * 空跑成本：`instr` 一次全表扫（706 行，微秒级）；修完再跑就是 0 行。
 */
function normalizeWorkLocationRels(conn: DatabaseSync): void {
    const dirty = conn.prepare(
        'SELECT serial, rel_path FROM work_locations WHERE instr(rel_path, char(92)) > 0',
    ).all() as Array<{ serial: string; rel_path: string }>;
    if (!dirty.length) return;

    const exists = conn.prepare('SELECT 1 FROM work_locations WHERE serial = ? AND rel_path = ?');
    const update = conn.prepare('UPDATE work_locations SET rel_path = ? WHERE serial = ? AND rel_path = ?');
    const drop = conn.prepare('DELETE FROM work_locations WHERE serial = ? AND rel_path = ?');

    for (const row of dirty) {
        const clean = relOfPath(row.rel_path);
        if (!clean || clean === row.rel_path) continue;
        if (exists.get(row.serial, clean)) drop.run(row.serial, row.rel_path);
        else update.run(clean, row.serial, row.rel_path);
    }
}

/**
 * 一次性迁移 assistant-hits.jsonl -> scrape_hits (field_kind = 'cover')。
 * 按最后出现状态保留活跃命中或墓碑（tombstone = 1），绝不写入 works.meta_updated_at。
 */
async function migrateLegacyAssistantHits(dataDir: string, conn: DatabaseSync): Promise<void> {
    const legacyPath = path.join(dataDir, 'assistant-hits.jsonl');
    if (!(await fileExists(legacyPath))) return;

    const text = await fsasync.readFile(legacyPath, 'utf8');
    const latestById = new Map<string, { rec: HitRecord; tombstone: number }>();

    for (const rawLine of text.split('\n')) {
        const line = rawLine.trim();
        if (!line) continue;
        let rec: HitRecord;
        try {
            rec = JSON.parse(line) as HitRecord;
        } catch {
            continue;
        }
        if (!rec?.id) continue;
        const tombstone = rec.coverUrl ? 0 : 1;
        latestById.set(rec.id, { rec, tombstone });
    }

    const insertHitStmt = conn.prepare(`
        INSERT OR IGNORE INTO scrape_hits (
            work_key, field_kind, hit_site, cover_url, payload_json, tombstone, updated_at
        ) VALUES (?, 'cover', ?, ?, ?, ?, ?)
    `);

    const now = Date.now();
    runInTransaction(conn, () => {
        for (const [workKey, { rec, tombstone }] of latestById.entries()) {
            const parsedAt = rec.at ? Date.parse(rec.at) : NaN;
            const updatedAt = Number.isNaN(parsedAt) ? now : parsedAt;
            const payloadJson = JSON.stringify({
                title: rec.title ?? null,
                actresses: Array.isArray(rec.actresses) ? rec.actresses : [],
                at: rec.at ?? null,
            });
            insertHitStmt.run(
                workKey,
                rec.hitSite || 'unknown',
                rec.coverUrl || null,
                payloadJson,
                tombstone,
                updatedAt,
            );
        }
    });

    await fsasync.rename(legacyPath, `${legacyPath}.migrated`);
}

/**
 * 一次性迁移 javbus-actresses.json -> actors / actor_aliases / actor_site_refs。
 */
async function migrateLegacyJavbusActresses(dataDir: string, conn: DatabaseSync): Promise<void> {
    const legacyPath = path.join(dataDir, 'javbus-actresses.json');
    if (!(await fileExists(legacyPath))) return;

    const text = await fsasync.readFile(legacyPath, 'utf8');
    let parsed: Record<string, JavBusCacheRecord> = {};
    try {
        const obj = JSON.parse(text);
        if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
            parsed = obj as Record<string, JavBusCacheRecord>;
        }
    } catch {
        // 损坏的旧缓存直接改名归档
        await fsasync.rename(legacyPath, `${legacyPath}.migrated`);
        return;
    }

    const findSiteRefStmt = conn.prepare(
        "SELECT actor_id FROM actor_site_refs WHERE site_id = 'javbus' AND external_key = ?"
    );
    const findAliasStmt = conn.prepare('SELECT actor_id FROM actor_aliases WHERE alias_norm = ?');
    const findActorByNameStmt = conn.prepare('SELECT actor_id FROM actors WHERE canonical_name = ?');
    const insertActorStmt = conn.prepare(`
        INSERT INTO actors (actor_id, canonical_name, avatar_url, avatar_sig, avatar_source, bio_json, updated_at)
        VALUES (?, ?, ?, NULL, 'javbus', NULL, ?)
    `);
    const updateActorAvatarStmt = conn.prepare(`
        UPDATE actors
        SET avatar_url = COALESCE(avatar_url, ?),
            avatar_source = COALESCE(avatar_source, 'javbus'),
            updated_at = COALESCE(updated_at, ?)
        WHERE actor_id = ?
    `);
    const insertAliasStmt = conn.prepare(`
        INSERT OR IGNORE INTO actor_aliases (alias_norm, alias_raw, actor_id, source, created_at)
        VALUES (?, ?, ?, 'scraped', ?)
    `);
    const insertSiteRefStmt = conn.prepare(`
        INSERT OR IGNORE INTO actor_site_refs (site_id, external_key, actor_id)
        VALUES ('javbus', ?, ?)
    `);

    const now = Date.now();
    runInTransaction(conn, () => {
        for (const [key, rec] of Object.entries(parsed)) {
            if (!rec || typeof rec !== 'object') continue;
            const canonicalName = (rec.matchedName || key || '').trim();
            if (!canonicalName) continue;

            const starId = (rec.starId || '').trim();
            const externalKey = starId ? (starId.startsWith('/star/') ? starId : `/star/${starId}`) : '';
            const canonNorm = normalizeActorName(canonicalName);
            const keyNorm = normalizeActorName(key);
            const updatedAt = typeof rec.updatedAt === 'number' && rec.updatedAt > 0 ? rec.updatedAt : now;
            const avatarUrl = rec.avatarUrl || null;

            let actorId: string | undefined;
            if (externalKey) {
                const ref = findSiteRefStmt.get(externalKey) as { actor_id: string } | undefined;
                actorId = ref?.actor_id;
            }
            if (!actorId && canonNorm) {
                const al = findAliasStmt.get(canonNorm) as { actor_id: string } | undefined;
                actorId = al?.actor_id;
            }
            if (!actorId && keyNorm) {
                const al = findAliasStmt.get(keyNorm) as { actor_id: string } | undefined;
                actorId = al?.actor_id;
            }
            if (!actorId) {
                const byName = findActorByNameStmt.get(canonicalName) as { actor_id: string } | undefined;
                actorId = byName?.actor_id;
            }

            if (!actorId) {
                actorId = crypto.randomUUID();
                insertActorStmt.run(actorId, canonicalName, avatarUrl, updatedAt);
            } else if (avatarUrl) {
                updateActorAvatarStmt.run(avatarUrl, updatedAt, actorId);
            }

            if (canonNorm) {
                insertAliasStmt.run(canonNorm, canonicalName, actorId, now);
            }
            if (keyNorm) {
                insertAliasStmt.run(keyNorm, key, actorId, now);
            }
            if (externalKey) {
                insertSiteRefStmt.run(externalKey, actorId);
            }
        }
    });

    await fsasync.rename(legacyPath, `${legacyPath}.migrated`);
}

/**
 * 初始化（或切换）领域数据库 `library.sqlite`。
 * - 默认使用 `config.userBasePath`
 * - 幂等：重复调用会安全关闭旧句柄并重新打开，已迁移的旧文件跳过
 */
export async function initLibraryDb(dataDir?: string): Promise<void> {
    const targetDir = dataDir ?? config.userBasePath;

    const p = initQueue.then(async () => {
        await writeQueue.catch(() => {});
        closeDbHandle();
        loadError = null;

        activeDataDir = targetDir;
        LIBRARY_DB_PATH = path.join(targetDir, 'library.sqlite');
        BEFORE_RESTORE_LIBRARY_PATH = path.join(targetDir, 'library-before-restore.sqlite');

        await fsasync.mkdir(targetDir, { recursive: true });
        const conn = openSqliteConnection(LIBRARY_DB_PATH);
        db = conn;

        seedAliasMap(conn);
        await migrateLegacyAssistantHits(targetDir, conn);
        await migrateLegacyJavbusActresses(targetDir, conn);

        // rel_path 归一（混进过 `\` 的旧行），写盘侧已在 `upsertWork` 卡住，这里补历史
        runInTransaction(conn, () => {
            normalizeWorkLocationRels(conn);
        });

        // 类型归一：词表版本变了（或库里有没归一的旧记录）就整体重算
        runInTransaction(conn, () => {
            rebuildWorkTagsInConn(conn);
        });
    }).catch((err) => {
        loadError = err instanceof Error ? err : new Error(String(err));
        console.error('[libraryDb] 领域库载入失败:', loadError);
        throw loadError;
    }).finally(() => {
        if (initPromise === p) {
            initPromise = null;
        }
    });

    initQueue = p.catch(() => undefined);
    initPromise = p;
    await p;
}

if (process.env.NODE_ENV !== 'test') {
    void initLibraryDb().catch(() => {
        // loadError 已记录，后续访问由 getLibraryDb() 抛出
    });
}

/** 安全落盘并关闭领域数据库句柄 */
export async function closeLibraryDb(): Promise<void> {
    if (initPromise) {
        await initPromise.catch(() => {});
    }
    await writeQueue.catch(() => {});
    if (db) {
        try {
            db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
        } catch {
            // ignore
        }
    }
    closeDbHandle();
}

/** 获取已就绪的领域数据库同步句柄 */
export function getLibraryDb(): DatabaseSync {
    if (loadError) {
        throw new Error(`领域库不可用：${loadError.message}`);
    }
    if (!db) {
        throw new Error('领域库尚未初始化');
    }
    return db;
}

/** 使用 node:sqlite backup() 生成一致的快照文件 */
export async function snapshotLibraryTo(targetPath: string): Promise<void> {
    if (initPromise) {
        await initPromise;
    }
    const conn = getLibraryDb();
    await fsasync.rm(targetPath, { force: true }).catch(() => {});
    await backup(conn, targetPath);
}
