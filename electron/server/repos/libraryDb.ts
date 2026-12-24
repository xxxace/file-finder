import { DatabaseSync, backup } from 'node:sqlite';
import crypto from 'node:crypto';
import * as fsasync from 'node:fs/promises';
import path from 'node:path';
import config from '../../config';
import type { HitRecord } from '../assistant/stores/hits';
import { normalizeActorName } from '../assistant/lib/textNormalize';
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

        -- work_locations 已删（2026-12-02）：位置从扫描缓存派生（见 locationIndex.ts）。
        -- 老库里那张表在下方 migrateAwayWorkLocations 里 DROP。

        -- 解绑账（2026-12-02）：手动从一部片移除的演员，重抓不再加回来。
        -- 这是**主人的裁定**（"这个人不该在这部片里"），不是缓存 —— 所以独立于 work_locations 存在，
        -- 清资料也不清它；把人重新手动绑回去的那一下会自动销账。
        CREATE TABLE IF NOT EXISTS work_actor_exclusions (
            work_key TEXT NOT NULL,
            actor_id TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            PRIMARY KEY (work_key, actor_id)
        );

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

        CREATE TABLE IF NOT EXISTS actor_profile_overrides (
            actor_id TEXT NOT NULL,
            provider_id TEXT NOT NULL DEFAULT 'minnano',
            manual_url TEXT,
            selected_minnano_id TEXT,
            search_word TEXT,
            note TEXT,
            deprecated INTEGER NOT NULL DEFAULT 0,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (actor_id, provider_id)
        );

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

        CREATE INDEX IF NOT EXISTS idx_scrape_hits_kind_tombstone
            ON scrape_hits (field_kind, tombstone, work_key);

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

        CREATE INDEX IF NOT EXISTS idx_works_release_date ON works (release_date);
        CREATE INDEX IF NOT EXISTS idx_works_studio ON works (studio);
        CREATE INDEX IF NOT EXISTS idx_works_series ON works (series);
        CREATE INDEX IF NOT EXISTS idx_works_director ON works (director);

        -- 抓取引擎运行态与原生归档（独立于业务主表，零外键耦合，不进 .ffbak 导入导出）
        CREATE TABLE IF NOT EXISTS scrape_jobs (
            job_id TEXT PRIMARY KEY,
            kind TEXT NOT NULL,
            status TEXT NOT NULL,
            serial TEXT,
            scope TEXT,
            total INTEGER NOT NULL DEFAULT 0,
            processed INTEGER NOT NULL DEFAULT 0,
            hits INTEGER NOT NULL DEFAULT 0,
            misses INTEGER NOT NULL DEFAULT 0,
            blocked INTEGER NOT NULL DEFAULT 0,
            cooldown_until INTEGER,
            next_pace_at INTEGER,
            net_idx INTEGER NOT NULL DEFAULT 0,
            consecutive_blocks INTEGER NOT NULL DEFAULT 0,
            consecutive_transient INTEGER NOT NULL DEFAULT 0,
            options_json TEXT,
            message TEXT,
            started_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            ended_at INTEGER,
            deleted_at INTEGER
        );

        CREATE TABLE IF NOT EXISTS scrape_job_items (
            job_id TEXT NOT NULL,
            seq INTEGER NOT NULL,
            work_key TEXT NOT NULL,
            write_rel TEXT NOT NULL,
            target_json TEXT NOT NULL,
            status TEXT NOT NULL,
            reason TEXT,
            hit_site TEXT,
            blocked_kind TEXT,
            error_detail TEXT,
            attempts INTEGER NOT NULL DEFAULT 0,
            row_json TEXT,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (job_id, write_rel)
        );

        CREATE INDEX IF NOT EXISTS idx_scrape_items_job_seq
            ON scrape_job_items (job_id, seq);

        CREATE TABLE IF NOT EXISTS scrape_events (
            event_id INTEGER PRIMARY KEY AUTOINCREMENT,
            job_id TEXT NOT NULL,
            ts INTEGER NOT NULL,
            level TEXT NOT NULL,
            scope TEXT NOT NULL,
            action TEXT NOT NULL,
            work_key TEXT,
            data_json TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_scrape_events_job_id
            ON scrape_events (job_id, event_id);

        CREATE TABLE IF NOT EXISTS scrape_archives (
            work_key TEXT NOT NULL,
            provider_id TEXT NOT NULL,
            raw_json TEXT NOT NULL,
            durations_json TEXT,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (work_key, provider_id)
        );

        -- 盘上封面来源账（本机物理状态，不进 .ffbak 导出）：
        -- 记录经助手写入的封面是抽帧（frame）还是远端站点图（remote），供片库抓取按需替换抽帧封面。
        CREATE TABLE IF NOT EXISTS cover_provenance (
            serial TEXT NOT NULL,
            rel_path_lower TEXT NOT NULL,
            rel_path TEXT NOT NULL,
            work_key TEXT,
            source TEXT NOT NULL,
            source_site TEXT,
            file_size INTEGER,
            file_mtime REAL,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (serial, rel_path_lower)
        );

        CREATE INDEX IF NOT EXISTS idx_cover_provenance_work_key
            ON cover_provenance (work_key);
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
    if (!cols.some((c) => c.name === 'manual_fields_json')) {
        conn.exec('ALTER TABLE actors ADD COLUMN manual_fields_json TEXT');
    }

    /**
     * `works` 上被主人手改过的字段名（JSON 数组，如 `["title","summary"]`）。
     *
     * ⚠️ 单独一列而不是给每个字段加一个 `*_locked`：字段有 6 个，加 6 列就等于 6 处要同步；
     *    而"哪些是人改的"是一件事，一件事只该有一个落点。
     * 判据：重抓（`upsertWorkAndActors`）遇到这里列出的字段，一律保留库里的值，不覆盖。
     */
    const workCols = conn.prepare('PRAGMA table_info(works)').all() as Array<{ name: string }>;
    if (!workCols.some((c) => c.name === 'manual_fields_json')) {
        conn.exec('ALTER TABLE works ADD COLUMN manual_fields_json TEXT');
    }

    // 断点续跑需要恢复长休节拍（netIdx）与熔断/连续异常计数（2026-12-16）
    const scrapeJobCols = conn.prepare('PRAGMA table_info(scrape_jobs)').all() as Array<{ name: string }>;
    if (!scrapeJobCols.some((c) => c.name === 'net_idx')) {
        conn.exec('ALTER TABLE scrape_jobs ADD COLUMN net_idx INTEGER NOT NULL DEFAULT 0');
    }
    if (!scrapeJobCols.some((c) => c.name === 'consecutive_blocks')) {
        conn.exec('ALTER TABLE scrape_jobs ADD COLUMN consecutive_blocks INTEGER NOT NULL DEFAULT 0');
    }
    if (!scrapeJobCols.some((c) => c.name === 'consecutive_transient')) {
        conn.exec('ALTER TABLE scrape_jobs ADD COLUMN consecutive_transient INTEGER NOT NULL DEFAULT 0');
    }
    if (!scrapeJobCols.some((c) => c.name === 'deleted_at')) {
        conn.exec('ALTER TABLE scrape_jobs ADD COLUMN deleted_at INTEGER');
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

/**
 * 清掉「只由别名表种下、没有任何作品」的演员。
 *
 * 背景（2026-12-04 主人裁定）：`initLibraryDb` 曾把 `ALIAS_MAP` 的 11 个标准名直接写进
 * `actors` + `actor_aliases` 当占位锚点。结果是**空库打开时也躺着 11 个没有作品的演员** ——
 * 主人要的是"第一次打开就是白纸"，不要这种占位。
 *
 * 别名归并**不受影响**：`ALIAS_MAP` 仍然在代码里，`matchGfriends`（头像候选展开）和
 * `actorMatch`（等价组）都直接用它，两者都不读库里的 seed 行。
 *
 * 判据（四条全部满足才删，宁可留也不误删）：
 * ① 没有任何作品；② 没有任何站点引用；③ 别名全部来自 `seed`；
 * ④ 没有被解绑账 / 合并账 / 旧头像引用。
 * **有作品的种子演员保留** —— 它们已经是真实数据，删了会让作品挂空。
 */
function purgeSeedOnlyActors(conn: DatabaseSync): void {
    const rows = conn
        .prepare(`
            SELECT a.actor_id FROM actors a
            WHERE NOT EXISTS (SELECT 1 FROM work_actors w WHERE w.actor_id = a.actor_id)
              AND NOT EXISTS (SELECT 1 FROM actor_site_refs r WHERE r.actor_id = a.actor_id)
              AND NOT EXISTS (SELECT 1 FROM work_actor_exclusions e WHERE e.actor_id = a.actor_id)
              AND NOT EXISTS (SELECT 1 FROM actor_merges m WHERE m.to_actor_id = a.actor_id)
              AND NOT EXISTS (SELECT 1 FROM actor_avatar_candidates c WHERE c.actor_id = a.actor_id)
              AND EXISTS (SELECT 1 FROM actor_aliases al WHERE al.actor_id = a.actor_id AND al.source = 'seed')
              AND NOT EXISTS (SELECT 1 FROM actor_aliases al WHERE al.actor_id = a.actor_id AND al.source != 'seed')
        `)
        .all() as Array<{ actor_id: string }>;
    if (!rows.length) return;

    const delAlias = conn.prepare('DELETE FROM actor_aliases WHERE actor_id = ?');
    const delActor = conn.prepare('DELETE FROM actors WHERE actor_id = ?');
    runInTransaction(conn, () => {
        for (const r of rows) {
            delAlias.run(r.actor_id);
            delActor.run(r.actor_id);
        }
    });
}

/**
 * 一次性撤掉 `work_locations`（2026-12-02）。
 *
 * 那张表是扫描缓存的二手拷贝，四处手写必然漏（实测缓存知 127 处多副本，表里只有 57）。
 * 位置现在从缓存派生，这张表留着只会让人以为它是真相源 ⇒ 直接删。
 *
 * ⚠️ 只删"位置"，不碰 works / work_actors / work_tags / actor_* —— 那些是资料与关系，不是缓存。
 */
function migrateAwayWorkLocations(conn: DatabaseSync): void {
    conn.exec('DROP TABLE IF EXISTS work_locations');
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

        // 别名表**不再种进库**（2026-12-04 主人裁定：空库打开就该是白纸）；
        // 顺手清掉旧版本留下的、没有任何作品的占位演员。
        purgeSeedOnlyActors(conn);
        await migrateLegacyAssistantHits(targetDir, conn);
        await migrateLegacyJavbusActresses(targetDir, conn);

        runInTransaction(conn, () => {
            migrateAwayWorkLocations(conn);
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

/** 等待自动初始化完成（或尚未开始时触发初始化），供启动维护使用 */
export async function ensureLibraryDbReady(): Promise<void> {
    if (db) return;
    if (initPromise) {
        await initPromise;
        return;
    }
    await initLibraryDb();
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
