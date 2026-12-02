import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { getLibraryDb, enqueueLibraryWrite } from './libraryDb';
import { parseTagsJson, syncWorkTagsInConn } from './libraryTags';
import { actorNameTokens, normalizeActorName, relOfPath, toKanjiVariant } from './assistant/textNormalize';

export type WorkLocationKind = 'work' | 'bare-file';
export type ActorLinkSource = 'manual' | 'folder' | 'scraped';
export type ScrapeFieldKind = 'cover' | 'metadata';
export type ActorGender = 'female' | 'male' | 'unknown';

function normalizeGender(raw?: string | null): ActorGender {
    return raw === 'female' || raw === 'male' ? raw : 'unknown';
}

export interface WorkMetadataInput {
    workKey: string;
    title?: string | null;
    releaseDate?: string | null;
    duration?: string | null;
    director?: string | null;
    studio?: string | null;
    series?: string | null;
    tags?: string[] | null;
    summary?: string | null;
    actors?: { name: string; link?: string; gender?: ActorGender }[];
    metaSource: string;
    markMetaComplete: boolean;
}

export interface WorkLocationInput {
    serial: string;
    relPath: string;
    kind: WorkLocationKind;
}

export interface WorkLocationRecord {
    serial: string;
    relPath: string;
    kind: WorkLocationKind;
    lastSeenAt: number | null;
}

export interface WorkActorRecord {
    actorId: string;
    canonicalName: string;
    gender: ActorGender;
    avatarUrl: string | null;
    avatarSig: string | null;
    roleOrder: number;
    source: string;
}

export interface WorkDetail {
    workKey: string;
    title: string | null;
    releaseDate: string | null;
    duration: string | null;
    director: string | null;
    studio: string | null;
    series: string | null;
    tags: string[];
    summary: string | null;
    metaSource: string | null;
    metaUpdatedAt: number | null;
    createdAt: number | null;
    locations: WorkLocationRecord[];
    actors: WorkActorRecord[];
}

export interface ActorSummary {
    actorId: string;
    canonicalName: string;
    gender: ActorGender;
    avatarUrl: string | null;
    avatarSig: string | null;
    avatarSource: string | null;
    /** 用户标记「抓不到，别再自动补」；前端据此显示内置占位图并在全量补中排除 */
    avatarSkip: boolean;
    /**
     * 是否显示在演员墙上。**服务端算好**（`isOnWall`），前端不许再自己拼一遍判据 ——
     * 否则「男演员也算移出」这条规则就有了第二份实现。
     */
    onWall: boolean;
    updatedAt: number | null;
    workCount: number;
}

export interface ActorDetail extends ActorSummary {
    bioJson: string | null;
    aliases: Array<{ aliasNorm: string; aliasRaw: string; source: string; createdAt: number | null }>;
    siteRefs: Array<{ siteId: string; externalKey: string }>;
    works: Array<{ workKey: string; title: string | null; releaseDate: string | null; roleOrder: number; source: string }>;
}

export interface ScrapeHitRecord {
    workKey: string;
    fieldKind: ScrapeFieldKind;
    hitSite: string;
    coverUrl: string | null;
    payload: unknown;
    tombstone: boolean;
    updatedAt: number | null;
}

const PROVENANCE_RANK: Record<string, number> = {
    manual: 3,
    folder: 2,
    scraped: 1,
};

function provenanceRank(source: string): number {
    return PROVENANCE_RANK[source] ?? 0;
}

/** 串行写队列 + 单事务包裹，异常自动回滚 */
function withWriteTx<T>(fn: (conn: DatabaseSync) => T): Promise<T> {
    return enqueueLibraryWrite(() => {
        const conn = getLibraryDb();
        conn.exec('BEGIN');
        try {
            const res = fn(conn);
            conn.exec('COMMIT');
            return res;
        } catch (err) {
            try {
                conn.exec('ROLLBACK');
            } catch {
                // ignore rollback errors
            }
            throw err;
        }
    });
}

function safeParseJson(raw: string | null): unknown {
    if (!raw) return null;
    try {
        return JSON.parse(raw);
    } catch {
        return null;
    }
}

/**
 * 归一化站点演员链接为稳定的站点内 externalKey。
 * 例如 `https://www.javbus.com/star/ok8` 或 `/star/ok8/` -> `/star/ok8`。
 */
export function extractSiteActorKey(siteId: string | null, link?: string | null): string | null {
    if (!siteId || !siteId.trim() || !link) return null;
    const trimmed = link.trim();
    if (!trimmed) return null;

    let pathname: string;
    if (/^https?:\/\//i.test(trimmed)) {
        try {
            pathname = new URL(trimmed).pathname;
        } catch {
            return null;
        }
    } else {
        pathname = trimmed.split(/[?#]/)[0];
        if (!pathname.startsWith('/')) {
            pathname = `/${pathname}`;
        }
    }

    if (pathname.length > 1 && pathname.endsWith('/')) {
        pathname = pathname.slice(0, -1);
    }
    return pathname && pathname !== '/' ? pathname : null;
}

function recordActorAliases(
    conn: DatabaseSync,
    actorId: string,
    rawName: string,
    source: string,
    now: number,
): number {
    if (!rawName) return 0;
    const insertAliasStmt = conn.prepare(`
        INSERT OR IGNORE INTO actor_aliases (alias_norm, alias_raw, actor_id, source, created_at)
        VALUES (?, ?, ?, ?, ?)
    `);
    let added = 0;

    const norm = normalizeActorName(rawName);
    if (norm) {
        const res = insertAliasStmt.run(norm, rawName, actorId, source, now);
        added += Number(res.changes ?? 0);
    }

    const kanjiName = toKanjiVariant(rawName);
    const kanjiNorm = normalizeActorName(kanjiName);
    if (kanjiNorm && kanjiNorm !== norm) {
        const res = insertAliasStmt.run(kanjiNorm, kanjiName, actorId, source, now);
        added += Number(res.changes ?? 0);
    }

    return added;
}

function resolveOrCreateActorInConn(
    conn: DatabaseSync,
    siteId: string | null,
    actor: { name: string; link?: string; gender?: ActorGender },
    aliasSource: 'scraped' | 'manual' = 'scraped',
): string {
    const rawName = (actor.name || '').trim();
    const externalKey = extractSiteActorKey(siteId, actor.link);
    const incomingGender = normalizeGender(actor.gender);
    const norm = normalizeActorName(rawName);
    const kanjiName = toKanjiVariant(rawName);
    const kanjiNorm = normalizeActorName(kanjiName);
    const now = Date.now();

    let actorId: string | undefined;

    // 1. 优先按 (site_id, external_key) 解析
    if (siteId && externalKey) {
        const refRow = conn
            .prepare('SELECT actor_id FROM actor_site_refs WHERE site_id = ? AND external_key = ?')
            .get(siteId, externalKey) as { actor_id: string } | undefined;
        actorId = refRow?.actor_id;
    }

    // 2. 其次按 actor_aliases (alias_norm)，含简繁日汉字变体
    if (!actorId && norm) {
        const aliasRow = conn
            .prepare('SELECT actor_id FROM actor_aliases WHERE alias_norm = ?')
            .get(norm) as { actor_id: string } | undefined;
        actorId = aliasRow?.actor_id;
    }
    if (!actorId && kanjiNorm && kanjiNorm !== norm) {
        const aliasRow = conn
            .prepare('SELECT actor_id FROM actor_aliases WHERE alias_norm = ?')
            .get(kanjiNorm) as { actor_id: string } | undefined;
        actorId = aliasRow?.actor_id;
    }
    // 2.5 括号拆解兜底（如 "Hitomi（田中瞳）" 命中已存在的 "Hitomi" 或 "田中瞳"）
    if (!actorId && rawName) {
        for (const tok of actorNameTokens(rawName)) {
            if (tok === norm || tok === kanjiNorm) continue;
            const aliasRow = conn
                .prepare('SELECT actor_id FROM actor_aliases WHERE alias_norm = ?')
                .get(tok) as { actor_id: string } | undefined;
            if (aliasRow?.actor_id) {
                actorId = aliasRow.actor_id;
                break;
            }
        }
    }

    // 3. 兜底按 actors.canonical_name 精确匹配
    if (!actorId && rawName) {
        const byName = conn
            .prepare('SELECT actor_id FROM actors WHERE canonical_name = ?')
            .get(rawName) as { actor_id: string } | undefined;
        actorId = byName?.actor_id;
    }

    // 4. 未命中则创建新演员 UUID
    if (!actorId) {
        actorId = crypto.randomUUID();
        const canonicalName = rawName || externalKey || 'Unknown';
        conn.prepare('INSERT INTO actors (actor_id, canonical_name, gender, updated_at) VALUES (?, ?, ?, ?)').run(
            actorId,
            canonicalName,
            incomingGender,
            now,
        );
    } else if (incomingGender !== 'unknown') {
        conn.prepare("UPDATE actors SET gender = ? WHERE actor_id = ? AND gender = 'unknown'").run(
            incomingGender,
            actorId,
        );
    }

    if (rawName) {
        recordActorAliases(conn, actorId, rawName, aliasSource, now);
    }

    if (siteId && externalKey) {
        conn.prepare(
            'INSERT OR IGNORE INTO actor_site_refs (site_id, external_key, actor_id) VALUES (?, ?, ?)',
        ).run(siteId, externalKey, actorId);
    }

    return actorId;
}

/**
 * 解析或创建演员（可在活跃事务内或独立调用）。
 */
export function resolveOrCreateActor(siteId: string | null, actor: { name: string; link?: string }): string {
    return resolveOrCreateActorInConn(getLibraryDb(), siteId, actor, 'scraped');
}

/**
 * 写入/更新作品元数据、位置与刮削演员关联。
 * 重新刮削时保留已有 `source = 'manual'` 或 `'folder'` 的演员关联。
 */
export function upsertWorkAndActors(
    input: WorkMetadataInput,
    location?: WorkLocationInput,
): Promise<void> {
    return withWriteTx((conn) => {
        const now = Date.now();
        const tagsJson = input.tags ? JSON.stringify(input.tags) : null;
        const metaUpdatedAt = input.markMetaComplete ? now : null;

        conn.prepare(`
            INSERT INTO works (
                work_key, title, release_date, duration, director, studio, series,
                tags_json, summary, meta_source, meta_updated_at, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(work_key) DO UPDATE SET
                title = COALESCE(excluded.title, works.title),
                release_date = COALESCE(excluded.release_date, works.release_date),
                duration = COALESCE(excluded.duration, works.duration),
                director = COALESCE(excluded.director, works.director),
                studio = COALESCE(excluded.studio, works.studio),
                series = COALESCE(excluded.series, works.series),
                tags_json = COALESCE(excluded.tags_json, works.tags_json),
                summary = COALESCE(excluded.summary, works.summary),
                -- ⚠️ 空串**不能**盖掉已有的来源：写盘侧记位置时只关心 location，
                --    传进来的 metaSource 可能是空（那条路不掌握"资料来自哪个站"）
                meta_source = COALESCE(NULLIF(excluded.meta_source, ''), works.meta_source),
                meta_updated_at = CASE
                    WHEN excluded.meta_updated_at IS NOT NULL THEN excluded.meta_updated_at
                    ELSE works.meta_updated_at
                END
        `).run(
            input.workKey,
            input.title ?? null,
            input.releaseDate ?? null,
            input.duration ?? null,
            input.director ?? null,
            input.studio ?? null,
            input.series ?? null,
            tagsJson,
            input.summary ?? null,
            input.metaSource,
            metaUpdatedAt,
            now,
        );

        // 类型归一：只有这一次**真的写了 tags_json** 才重算 work_tags。
        // `input.tags` 为空 ⇒ 上面的 COALESCE 保留了旧 tags_json，此时动 work_tags 会让两边打架。
        if (input.tags) {
            syncWorkTagsInConn(conn, input.workKey, input.tags, now);
        }

        if (location) {
            /**
             * `rel_path` 只允许一种规范形式：`/` 分隔、无首尾分隔符（`relOfPath` 的口径）。
             * ⚠️ 生产侧混进过 `path.join` 的 `\`（2026-11-30 实测库里 7/706 行是 `父目录\子目录/文件名`），
             *    后果不只是详情页显示成 `F:/videos\美…`：`PRIMARY KEY (serial, rel_path)` 认不出它和
             *    规范形式的"同一个位置" ⇒ 同一位置可能存两份、按路径反查会落空。
             *    所以在这里（**唯一的写入点**）归一 —— 而不是在读取处各自擦屁股。
             */
            conn.prepare(`
                INSERT INTO work_locations (serial, rel_path, work_key, kind, last_seen_at)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(serial, rel_path) DO UPDATE SET
                    work_key = excluded.work_key,
                    kind = excluded.kind,
                    last_seen_at = excluded.last_seen_at
            `).run(location.serial, relOfPath(location.relPath), input.workKey, location.kind, now);
        }

        if (input.actors !== undefined) {
            conn.prepare("DELETE FROM work_actors WHERE work_key = ? AND source = 'scraped'").run(input.workKey);

            const insertWorkActorStmt = conn.prepare(`
                INSERT INTO work_actors (work_key, actor_id, role_order, source)
                VALUES (?, ?, ?, 'scraped')
                ON CONFLICT(work_key, actor_id) DO NOTHING
            `);

            const siteId = input.metaSource || null;
            for (let i = 0; i < input.actors.length; i++) {
                const actor = input.actors[i];
                const hasName = Boolean(actor.name && actor.name.trim());
                const hasKey = Boolean(extractSiteActorKey(siteId, actor.link));
                if (!hasName && !hasKey) continue;

                const actorId = resolveOrCreateActorInConn(conn, siteId, actor, 'scraped');
                insertWorkActorStmt.run(input.workKey, actorId, i);
            }
        }
    });
}

/**
 * 为作品手工绑定演员（支持已有 actorIds 与新演员名），来源标记为 `'manual'`。
 */
export function assignManualActors(
    workKey: string,
    actorIds: string[],
    newActorNames?: string[],
): Promise<string[]> {
    return withWriteTx((conn) => {
        const resolvedIds: string[] = [];
        const seen = new Set<string>();

        for (const id of actorIds) {
            const trimmed = id.trim();
            if (!trimmed || seen.has(trimmed)) continue;
            seen.add(trimmed);
            resolvedIds.push(trimmed);
        }

        for (const rawName of newActorNames ?? []) {
            const trimmed = rawName.trim();
            if (!trimmed) continue;
            const actorId = resolveOrCreateActorInConn(conn, null, { name: trimmed }, 'manual');
            if (!seen.has(actorId)) {
                seen.add(actorId);
                resolvedIds.push(actorId);
            }
        }

        const upsertStmt = conn.prepare(`
            INSERT INTO work_actors (work_key, actor_id, role_order, source)
            VALUES (?, ?, ?, 'manual')
            ON CONFLICT(work_key, actor_id) DO UPDATE SET
                source = 'manual',
                role_order = excluded.role_order
        `);

        for (let i = 0; i < resolvedIds.length; i++) {
            upsertStmt.run(workKey, resolvedIds[i], i);
        }

        return resolvedIds;
    });
}

/**
 * 合并两位演员：将 `fromActorId` 的作品、别名、站点引用迁移到 `toActorId` 并删除 `fromActorId`。
 * 作品冲突时保留最高来源优先级（manual > folder > scraped）。
 */
export function mergeActors(
    fromActorId: string,
    toActorId: string,
): Promise<{ movedWorks: number; addedAliases: number }> {
    if (fromActorId === toActorId) {
        return Promise.resolve({ movedWorks: 0, addedAliases: 0 });
    }

    return withWriteTx((conn) => {
        const fromActor = conn
            .prepare('SELECT actor_id, canonical_name, avatar_url, avatar_sig, avatar_source FROM actors WHERE actor_id = ?')
            .get(fromActorId) as
            | {
                  actor_id: string;
                  canonical_name: string;
                  avatar_url: string | null;
                  avatar_sig: string | null;
                  avatar_source: string | null;
              }
            | undefined;

        if (!fromActor) {
            return { movedWorks: 0, addedAliases: 0 };
        }

        const toActor = conn
            .prepare('SELECT actor_id, avatar_url FROM actors WHERE actor_id = ?')
            .get(toActorId) as { actor_id: string; avatar_url: string | null } | undefined;
        if (!toActor) {
            throw new Error(`目标演员不存在: ${toActorId}`);
        }

        const fromWorks = conn
            .prepare('SELECT work_key, role_order, source FROM work_actors WHERE actor_id = ?')
            .all(fromActorId) as Array<{ work_key: string; role_order: number; source: string }>;

        const findTargetWorkStmt = conn.prepare(
            'SELECT source FROM work_actors WHERE work_key = ? AND actor_id = ?',
        );
        const updateTargetWorkStmt = conn.prepare(
            'UPDATE work_actors SET source = ?, role_order = ? WHERE work_key = ? AND actor_id = ?',
        );
        const insertTargetWorkStmt = conn.prepare(
            'INSERT INTO work_actors (work_key, actor_id, role_order, source) VALUES (?, ?, ?, ?)',
        );

        let movedWorks = 0;
        /** 真正搬过去的作品（目标名下本来就有这份关联的不算）—— 拆出时按它对账 */
        const movedWorkKeys: string[] = [];
        for (const row of fromWorks) {
            const existing = findTargetWorkStmt.get(row.work_key, toActorId) as
                | { source: string }
                | undefined;
            if (existing) {
                if (provenanceRank(row.source) > provenanceRank(existing.source)) {
                    updateTargetWorkStmt.run(row.source, row.role_order, row.work_key, toActorId);
                }
            } else {
                insertTargetWorkStmt.run(row.work_key, toActorId, row.role_order, row.source);
                movedWorkKeys.push(row.work_key);
                movedWorks++;
            }
        }
        conn.prepare('DELETE FROM work_actors WHERE actor_id = ?').run(fromActorId);

        const fromAliasNorms = (
            conn.prepare('SELECT alias_norm FROM actor_aliases WHERE actor_id = ?').all(fromActorId) as Array<{
                alias_norm: string;
            }>
        ).map((r) => r.alias_norm);

        // 迁移已有别名
        conn.prepare('UPDATE actor_aliases SET actor_id = ? WHERE actor_id = ?').run(toActorId, fromActorId);

        // 将源演员 canonical_name 记录为目标演员的别名。
        // ⚠️ source 用 'merge' 而不是 'manual'：这是"能拆回去"的唯一判据 ——
        //    手动加的别名背后没有账，拆不出任何东西来。
        let addedAliases = 0;
        const now = Date.now();
        const fromCanon = fromActor.canonical_name.trim();
        const fromCanonNorm = normalizeActorName(fromCanon);
        if (fromCanonNorm) {
            const res = conn
                .prepare(`
                    INSERT INTO actor_aliases (alias_norm, alias_raw, actor_id, source, created_at)
                    VALUES (?, ?, ?, 'merge', ?)
                    ON CONFLICT(alias_norm) DO UPDATE SET
                        actor_id = excluded.actor_id,
                        source = 'merge'
                `)
                .run(fromCanonNorm, fromCanon, toActorId, now);
            addedAliases += Number(res.changes ?? 0);

            conn.prepare(`
                INSERT INTO actor_merges (to_actor_id, from_name, from_alias_norm, work_keys_json, alias_norms_json, created_at)
                VALUES (?, ?, ?, ?, ?, ?)
            `).run(
                toActorId,
                fromCanon,
                fromCanonNorm,
                JSON.stringify(movedWorkKeys),
                JSON.stringify(fromAliasNorms),
                now,
            );
        }

        // 迁移站点引用
        conn.prepare('UPDATE OR IGNORE actor_site_refs SET actor_id = ? WHERE actor_id = ?').run(
            toActorId,
            fromActorId,
        );
        conn.prepare('DELETE FROM actor_site_refs WHERE actor_id = ?').run(fromActorId);

        // 若目标演员缺少头像，继承源演员头像
        if (!toActor.avatar_url && fromActor.avatar_url) {
            conn.prepare(`
                UPDATE actors
                SET avatar_url = ?, avatar_sig = ?, avatar_source = ?, updated_at = ?
                WHERE actor_id = ?
            `).run(fromActor.avatar_url, fromActor.avatar_sig, fromActor.avatar_source, now, toActorId);
        }

        // 合并带过来的那张脸一律留档：目标已有头像时不会被覆盖，但主人事后可能就想改用对方那张
        if (fromActor.avatar_sig) {
            rememberAvatarInConn(conn, toActorId, fromActor.avatar_sig, fromActor.avatar_source, now);
        }

        conn.prepare('DELETE FROM actors WHERE actor_id = ?').run(fromActorId);

        return { movedWorks, addedAliases };
    });
}

/**
 * 把一次合并拆回去（合并的逆操作）。
 *
 * 判据是 `actor_merges` 那本账，不是猜：
 *   - 只还**当时真的搬过去**的作品 ⇒ 合并之后才挂到目标名下的片不会被带走
 *   - 别名按快照还回去，源名字那条从 `merge` 改回 `manual`（它现在又是某个人的本体名了）
 * 不还的东西：站点锚点（合并时是 UPDATE OR IGNORE 迁移，没留账）、角色顺序（还回去排 0）。
 * 这两样丢了不影响"这是两个人"这个事实，而他拆开的唯一目的就是那个。
 */
export function splitMergedActor(
    toActorId: string,
    fromAliasNorm: string,
): Promise<{ actorId: string; movedWorks: number } | null> {
    return withWriteTx((conn) => {
        const row = conn
            .prepare(`
                SELECT merge_id, from_name, work_keys_json, alias_norms_json
                FROM actor_merges
                WHERE to_actor_id = ? AND from_alias_norm = ?
                ORDER BY merge_id DESC
                LIMIT 1
            `)
            .get(toActorId, fromAliasNorm) as
            | { merge_id: number; from_name: string; work_keys_json: string; alias_norms_json: string }
            | undefined;
        if (!row) return null;

        const now = Date.now();
        const actorId = crypto.randomUUID();
        conn.prepare('INSERT INTO actors (actor_id, canonical_name, gender, updated_at) VALUES (?, ?, ?, ?)').run(
            actorId,
            row.from_name,
            'unknown',
            now,
        );

        const moveAliasStmt = conn.prepare('UPDATE actor_aliases SET actor_id = ? WHERE alias_norm = ?');
        for (const norm of JSON.parse(row.alias_norms_json) as string[]) {
            moveAliasStmt.run(actorId, norm);
        }
        conn.prepare("UPDATE actor_aliases SET actor_id = ?, source = 'manual' WHERE alias_norm = ?").run(
            actorId,
            fromAliasNorm,
        );

        const workExists = conn.prepare('SELECT 1 AS x FROM works WHERE work_key = ?');
        const addLink = conn.prepare(
            "INSERT OR IGNORE INTO work_actors (work_key, actor_id, role_order, source) VALUES (?, ?, 0, 'manual')",
        );
        const dropLink = conn.prepare('DELETE FROM work_actors WHERE work_key = ? AND actor_id = ?');
        let movedWorks = 0;
        for (const key of JSON.parse(row.work_keys_json) as string[]) {
            if (!workExists.get(key)) continue; // 作品资料后来被清掉了 ⇒ 账上这条作废
            addLink.run(key, actorId);
            dropLink.run(key, toActorId);
            movedWorks++;
        }

        conn.prepare('DELETE FROM actor_merges WHERE merge_id = ?').run(row.merge_id);
        return { actorId, movedWorks };
    });
}

/**
 * 同步已追踪作品位置路径；若 `(serial, oldRelPath)` 不存在则绝不插入新行，返回 `false`。
 */
export function syncWorkLocationPath(
    serial: string,
    oldRelPath: string,
    newRelPath: string,
    newKind?: WorkLocationKind,
): Promise<boolean> {
    return withWriteTx((conn) => {
        const existing = conn
            .prepare('SELECT kind FROM work_locations WHERE serial = ? AND rel_path = ?')
            .get(serial, oldRelPath) as { kind: WorkLocationKind } | undefined;

        if (!existing) {
            return false;
        }

        const now = Date.now();
        const targetKind = newKind ?? existing.kind;
        conn.prepare(`
            UPDATE work_locations
            SET rel_path = ?, kind = ?, last_seen_at = ?
            WHERE serial = ? AND rel_path = ?
        `).run(newRelPath, targetKind, now, serial, oldRelPath);

        return true;
    });
}

/**
 * 位置自愈的写回（读时修）：旧位置在缓存里已对不上，而按身份（作品目录名 = work_key）
 * 在全缓存里**唯一**命中了新位置 ⇒ 删旧插新（同一事务）。
 *
 * ⚠️ 调用方必须先保证"唯一命中"，这里不猜（0 个或多个命中都不许走到这）。
 * ⚠️ DELETE 必须带 `work_key` 限定：坐标撞车时绝不能误删别的作品的行。
 */
export function relocateWorkLocation(
    workKey: string,
    from: Array<{ serial: string; relPath: string }>,
    to: { serial: string; relPath: string },
): Promise<void> {
    return withWriteTx((conn) => {
        const del = conn.prepare('DELETE FROM work_locations WHERE work_key = ? AND serial = ? AND rel_path = ?');
        for (const f of from) del.run(workKey, f.serial, f.relPath);
        // 占用守卫：目标坐标若已被**别的**作品占着（番号变体的两行挤同一个目录），绝不抢行 —— 放弃自愈
        const owner = conn.prepare('SELECT work_key FROM work_locations WHERE serial = ? AND rel_path = ?')
            .get(to.serial, to.relPath) as { work_key: string } | undefined;
        if (owner && owner.work_key !== workKey) {
            // ⚠️ 报错文案不带对方作品键 —— 日志可能入库，写值就违规了
            throw new Error('目标位置已被其他作品占用，放弃自愈');
        }
        conn.prepare(`
            INSERT INTO work_locations (serial, rel_path, work_key, kind, last_seen_at)
            VALUES (?, ?, ?, 'work', ?)
            ON CONFLICT(serial, rel_path) DO UPDATE SET
                work_key = excluded.work_key,
                kind = excluded.kind,
                last_seen_at = excluded.last_seen_at
        `).run(to.serial, to.relPath, workKey, Date.now());
    });
}

export function getWorkDetail(workKey: string): WorkDetail | null {
    const conn = getLibraryDb();
    const work = conn
        .prepare(`
            SELECT work_key, title, release_date, duration, director, studio, series,
                   tags_json, summary, meta_source, meta_updated_at, created_at
            FROM works
            WHERE work_key = ?
        `)
        .get(workKey) as
        | {
              work_key: string;
              title: string | null;
              release_date: string | null;
              duration: string | null;
              director: string | null;
              studio: string | null;
              series: string | null;
              tags_json: string | null;
              summary: string | null;
              meta_source: string | null;
              meta_updated_at: number | null;
              created_at: number | null;
          }
        | undefined;

    if (!work) return null;

    // 归一后的类型名（同一概念只出现一次，用站点给的顺序）。
    // 一行都没有 ⇒ 说明还没归一（旧库/刚还原），退回原始串，别让详情页凭空变空。
    const tagRows = conn
        .prepare(`
            SELECT wtag.tag_key, tag.name
            FROM work_tags wtag
            LEFT JOIN tags tag ON tag.tag_key = wtag.tag_key
            WHERE wtag.work_key = ?
            ORDER BY wtag.sort_order ASC, wtag.tag_key ASC
        `)
        .all(workKey) as Array<{ tag_key: string; name: string | null }>;
    const tags = tagRows.length
        ? tagRows.map((t) => t.name ?? t.tag_key)
        : parseTagsJson(work.tags_json);

    const locations = conn
        .prepare('SELECT serial, rel_path, kind, last_seen_at FROM work_locations WHERE work_key = ? ORDER BY serial, rel_path')
        .all(workKey) as Array<{
        serial: string;
        rel_path: string;
        kind: WorkLocationKind;
        last_seen_at: number | null;
    }>;

    const actors = conn
        .prepare(`
            SELECT a.actor_id, a.canonical_name, a.gender, a.avatar_url, a.avatar_sig, wa.role_order, wa.source
            FROM work_actors wa
            JOIN actors a ON a.actor_id = wa.actor_id
            WHERE wa.work_key = ?
            ORDER BY wa.role_order ASC, a.canonical_name ASC
        `)
        .all(workKey) as Array<{
        actor_id: string;
        canonical_name: string;
        gender: string | null;
        avatar_url: string | null;
        avatar_sig: string | null;
        role_order: number;
        source: string;
    }>;

    return {
        workKey: work.work_key,
        title: work.title,
        releaseDate: work.release_date,
        duration: work.duration,
        director: work.director,
        studio: work.studio,
        series: work.series,
        tags,
        summary: work.summary,
        metaSource: work.meta_source,
        metaUpdatedAt: work.meta_updated_at,
        createdAt: work.created_at,
        locations: locations.map((l) => ({
            serial: l.serial,
            relPath: l.rel_path,
            kind: l.kind,
            lastSeenAt: l.last_seen_at,
        })),
        actors: actors.map((a) => ({
            actorId: a.actor_id,
            canonicalName: a.canonical_name,
            gender: normalizeGender(a.gender),
            avatarUrl: a.avatar_url,
            avatarSig: a.avatar_sig,
            roleOrder: a.role_order,
            source: a.source,
        })),
    };
}

/**
 * 一次取回多部作品的盘上位置（跨盘聚合要按作品列出所有位置）。
 *
 * 逐条 `getWorkDetail` 是 N 次查询 + N 次演员/位置查询；「演员」页一次要列上百部，
 * 所以这里按 `IN (...)` 分批查，只取位置表。
 */
export function listLocationsFor(workKeys: string[]): Map<string, WorkLocationRecord[]> {
    const out = new Map<string, WorkLocationRecord[]>();
    if (!workKeys.length) return out;
    const conn = getLibraryDb();
    const CHUNK = 400;
    for (let i = 0; i < workKeys.length; i += CHUNK) {
        const chunk = workKeys.slice(i, i + CHUNK);
        const marks = chunk.map(() => '?').join(',');
        const rows = conn
            .prepare(`SELECT work_key, serial, rel_path, kind, last_seen_at FROM work_locations WHERE work_key IN (${marks})`)
            .all(...chunk) as Array<{
                work_key: string;
                serial: string;
                rel_path: string;
                kind: WorkLocationKind;
                last_seen_at: number | null;
            }>;
        for (const r of rows) {
            const list = out.get(r.work_key) ?? [];
            list.push({ serial: r.serial, relPath: r.rel_path, kind: r.kind, lastSeenAt: r.last_seen_at });
            out.set(r.work_key, list);
        }
    }
    return out;
}

/**
 * 「在墙上」的唯一判据。
 *
 * 墙上与已移出是**同一判据的两面**：`listActors` 的 hidden 作用域一律写成它的 `NOT (...)`，
 * 不另抄一条 —— 抄两遍迟早有一边忘改，那就会出现"移出了却找不到恢复入口"。
 * `gender`/`wall_hidden` 都是 NOT NULL ⇒ 取反不会掉进 NULL 三值逻辑。
 */
const ON_WALL_SQL = "a.gender != 'male' AND a.wall_hidden = 0";

/** JS 侧的同一判据（与 `ON_WALL_SQL` 逐字对应，改一处必须改两处）。 */
function isOnWall(gender: string | null, wallHidden: number | null): boolean {
    return normalizeGender(gender) !== 'male' && Number(wallHidden) !== 1;
}

/**
 * 排序：**主人手动移出的排在抓来的男演员前面** ——
 * 他要恢复的几乎总是自己点掉的那些，不该在一屏男配角里找。
 * 墙上全员 wall_hidden=0 ⇒ 这一项对墙的排序没有任何影响。
 */
const ORDER_BY = 'a.wall_hidden DESC, work_count DESC, a.canonical_name ASC';

export function listActors(opts?: {
    q?: string;
    includeMale?: boolean;
    minWorks?: number;
    /** wall = 墙上（默认）；hidden = 已移出（抓来的男演员 + 主人手动移出的） */
    scope?: 'wall' | 'hidden';
}): ActorSummary[] {
    const conn = getLibraryDb();
    const q = opts?.q?.trim() ?? '';
    const wallClause = opts?.includeMale ? 'a.wall_hidden = 0' : ON_WALL_SQL;
    const genderFilter = opts?.scope === 'hidden' ? `NOT (${ON_WALL_SQL})` : wallClause;
    const havingClause = (opts?.minWorks ?? 0) > 0 ? `HAVING COUNT(wa.work_key) >= ${Number(opts!.minWorks)}` : '';

    const baseSelect = `
        SELECT a.actor_id, a.canonical_name, a.gender, a.avatar_url, a.avatar_sig, a.avatar_source,
               a.avatar_skip, a.wall_hidden, a.updated_at,
               COUNT(wa.work_key) AS work_count
        FROM actors a
        LEFT JOIN work_actors wa ON wa.actor_id = a.actor_id
    `;

    let rows: Array<{
        actor_id: string;
        canonical_name: string;
        gender: string | null;
        avatar_url: string | null;
        avatar_sig: string | null;
        avatar_source: string | null;
        avatar_skip: number | null;
        wall_hidden: number | null;
        updated_at: number | null;
        work_count: number;
    }>;

    if (q) {
        const likeRaw = `%${q}%`;
        const qNorm = normalizeActorName(q);
        const likeNorm = qNorm ? `%${qNorm}%` : likeRaw;
        const genderClause = genderFilter ? `${genderFilter} AND` : '';
        rows = conn
            .prepare(`
                ${baseSelect}
                WHERE ${genderClause} (
                    a.canonical_name LIKE ?
                    OR a.actor_id IN (
                        SELECT actor_id FROM actor_aliases
                        WHERE alias_raw LIKE ? OR alias_norm LIKE ?
                    )
                )
                GROUP BY a.actor_id
                ${havingClause}
                ORDER BY ${ORDER_BY}
            `)
            .all(likeRaw, likeRaw, likeNorm) as typeof rows;
    } else {
        const whereClause = genderFilter ? `WHERE ${genderFilter}` : '';
        rows = conn
            .prepare(`
                ${baseSelect}
                ${whereClause}
                GROUP BY a.actor_id
                ${havingClause}
                ORDER BY ${ORDER_BY}
            `)
            .all() as typeof rows;
    }

    return rows.map((r) => ({
        actorId: r.actor_id,
        canonicalName: r.canonical_name,
        gender: normalizeGender(r.gender),
        avatarUrl: r.avatar_url,
        avatarSig: r.avatar_sig,
        avatarSource: r.avatar_source,
        avatarSkip: Number(r.avatar_skip) === 1,
        onWall: isOnWall(r.gender, r.wall_hidden),
        updatedAt: r.updated_at,
        workCount: Number(r.work_count ?? 0),
    }));
}

export function getActorDetail(actorId: string): ActorDetail | null {
    const conn = getLibraryDb();
    const actor = conn
        .prepare(`
            SELECT actor_id, canonical_name, gender, avatar_url, avatar_sig, avatar_source, avatar_skip, wall_hidden, bio_json, updated_at
            FROM actors
            WHERE actor_id = ?
        `)
        .get(actorId) as
        | {
              actor_id: string;
              canonical_name: string;
              gender: string | null;
              avatar_url: string | null;
              avatar_sig: string | null;
              avatar_source: string | null;
              avatar_skip: number | null;
              wall_hidden: number | null;
              bio_json: string | null;
              updated_at: number | null;
          }
        | undefined;

    if (!actor) return null;

    const aliases = conn
        .prepare('SELECT alias_norm, alias_raw, source, created_at FROM actor_aliases WHERE actor_id = ? ORDER BY created_at ASC')
        .all(actorId) as Array<{
        alias_norm: string;
        alias_raw: string;
        source: string;
        created_at: number | null;
    }>;

    const siteRefs = conn
        .prepare('SELECT site_id, external_key FROM actor_site_refs WHERE actor_id = ? ORDER BY site_id, external_key')
        .all(actorId) as Array<{ site_id: string; external_key: string }>;

    const works = conn
        .prepare(`
            SELECT w.work_key, w.title, w.release_date, wa.role_order, wa.source
            FROM work_actors wa
            JOIN works w ON w.work_key = wa.work_key
            WHERE wa.actor_id = ?
            ORDER BY w.release_date DESC, w.work_key ASC
        `)
        .all(actorId) as Array<{
        work_key: string;
        title: string | null;
        release_date: string | null;
        role_order: number;
        source: string;
    }>;

    return {
        actorId: actor.actor_id,
        canonicalName: actor.canonical_name,
        gender: normalizeGender(actor.gender),
        avatarUrl: actor.avatar_url,
        avatarSig: actor.avatar_sig,
        avatarSource: actor.avatar_source,
        avatarSkip: Number(actor.avatar_skip) === 1,
        onWall: isOnWall(actor.gender, actor.wall_hidden),
        bioJson: actor.bio_json,
        updatedAt: actor.updated_at,
        workCount: works.length,
        aliases: aliases.map((a) => ({
            aliasNorm: a.alias_norm,
            aliasRaw: a.alias_raw,
            source: a.source,
            createdAt: a.created_at,
        })),
        siteRefs: siteRefs.map((s) => ({
            siteId: s.site_id,
            externalKey: s.external_key,
        })),
        works: works.map((w) => ({
            workKey: w.work_key,
            title: w.title,
            releaseDate: w.release_date,
            roleOrder: w.role_order,
            source: w.source,
        })),
    };
}

/**
 * 一次取回全部作品的资料状态（`work_key → meta_updated_at`）。
 *
 * 给「补全影片资料」的扫描用：那条路要逐条问"这部片资料齐了吗"，
 * 逐条 `getWorkDetail` 就是 N 次 SQL（几千条时肉眼可见地发僵）。
 */
export function listWorkMetaStates(): Map<string, number | null> {
    const out = new Map<string, number | null>();
    try {
        const conn = getLibraryDb();
        const rows = conn
            .prepare('SELECT work_key, meta_updated_at FROM works')
            .all() as Array<{ work_key: string; meta_updated_at: number | null }>;
        for (const r of rows) out.set(r.work_key, r.meta_updated_at ?? null);
    } catch {
        // 领域库没就绪 ⇒ 全部当作"还没有资料"（宁可多抓一次，也不漏掉用户显式要求的那批）
    }
    return out;
}

export function listWorksMissingActors(): Array<{
    workKey: string;
    title: string | null;
    metaSource: string | null;
    createdAt: number | null;
}> {
    const conn = getLibraryDb();
    const rows = conn
        .prepare(`
            SELECT w.work_key, w.title, w.meta_source, w.created_at
            FROM works w
            WHERE NOT EXISTS (
                SELECT 1 FROM work_actors wa WHERE wa.work_key = w.work_key
            )
            ORDER BY w.created_at DESC, w.work_key ASC
        `)
        .all() as Array<{
        work_key: string;
        title: string | null;
        meta_source: string | null;
        created_at: number | null;
    }>;

    return rows.map((r) => ({
        workKey: r.work_key,
        title: r.title,
        metaSource: r.meta_source,
        createdAt: r.created_at,
    }));
}

export function importActorAliases(
    pairs: Array<{ canonical: string; alias: string }>,
): Promise<{ added: number }> {
    return withWriteTx((conn) => {
        const now = Date.now();
        let added = 0;

        for (const pair of pairs) {
            const canonical = (pair.canonical || '').trim();
            const alias = (pair.alias || '').trim();
            if (!canonical || !alias) continue;

            const actorId = resolveOrCreateActorInConn(conn, null, { name: canonical }, 'manual');
            added += recordActorAliases(conn, actorId, alias, 'manual', now);
        }

        return { added };
    });
}

export function clearAllActorAvatars(): Promise<number> {
    return withWriteTx((conn) => {
        const res = conn.prepare(
            'UPDATE actors SET avatar_url = NULL, avatar_sig = NULL, avatar_source = NULL, updated_at = ? WHERE avatar_url IS NOT NULL OR avatar_sig IS NOT NULL',
        ).run(Date.now());
        return Number(res.changes ?? 0);
    });
}

export function unlinkWorkActor(workKey: string, actorId: string): Promise<void> {
    return withWriteTx((conn) => {
        conn.prepare('DELETE FROM work_actors WHERE work_key = ? AND actor_id = ?').run(workKey, actorId);
    });
}

export interface WorkMetaClearResult {
    works: number;
    actors: number;
    tags: number;
    hits: number;
}

/**
 * 清空一部作品的**资料**（不是文件）。
 *
 * 四张表一起删：`works`（元数据）/ `work_actors`（演员关联）/ `work_tags`（类型）/
 * `scrape_hits`（抓取缓存）。
 *
 * ⚠️ **`scrape_hits` 必须一起删**：留着它，下次补资料 `readHit()` 会直接命中缓存、
 *    把旧 payload 原样返回，等于没清（这是"清完重抓还是老样子"的唯一原因）。
 * ⚠️ **`work_locations` 不许删**：那是作品与盘上文件的唯一联系。删了这部片就从库里
 *    彻底消失，连"待补清单"都进不去 —— 而它其实还在盘上。
 *    保留位置 ⇒ 它会自动重新出现在待补清单里，抓一次就回来。
 * ⚠️ `actors` 表不碰：演员是跨作品共享实体，删掉会牵连别的片子。
 */
export function clearWorkMeta(workKey: string): Promise<WorkMetaClearResult> {
    return withWriteTx((conn) => {
        const del = (sql: string) => Number(conn.prepare(sql).run(workKey).changes ?? 0);
        return {
            works: del('DELETE FROM works WHERE work_key = ?'),
            actors: del('DELETE FROM work_actors WHERE work_key = ?'),
            tags: del('DELETE FROM work_tags WHERE work_key = ?'),
            hits: del('DELETE FROM scrape_hits WHERE work_key = ?'),
        };
    });
}

export function removeActorAlias(actorId: string, aliasNorm: string): Promise<void> {
    return withWriteTx((conn) => {
        conn.prepare('DELETE FROM actor_aliases WHERE actor_id = ? AND alias_norm = ?').run(actorId, aliasNorm);
    });
}

/**
 * 给指定演员加一个手动别名。
 *
 * ⚠️ 按 `actorId` 加，不按名字解析：主人是站在**某一位演员**页上操作，
 *    用名字回查会落到另一条同名记录上（库里本来就有这种重复），静默挂错人。
 * ⚠️ `alias_norm` 是主键 ⇒ 这个写法已经被别人占了就加不进去。**必须报出来**，
 *    否则界面提示"已添加"、实际什么都没发生 —— 主人只会以为功能坏了。
 */
export function addActorAlias(
    actorId: string,
    aliasRaw: string,
): Promise<{ ok: boolean; reason?: 'empty' | 'taken'; takenBy?: string }> {
    return withWriteTx((conn) => {
        const raw = (aliasRaw || '').trim();
        if (!raw) return { ok: false as const, reason: 'empty' as const };

        const norms = [normalizeActorName(raw), normalizeActorName(toKanjiVariant(raw))]
            .filter((n, i, arr): n is string => Boolean(n) && arr.indexOf(n) === i);
        if (!norms.length) return { ok: false as const, reason: 'empty' as const };

        const findStmt = conn.prepare('SELECT actor_id FROM actor_aliases WHERE alias_norm = ?');
        for (const norm of norms) {
            const row = findStmt.get(norm) as { actor_id: string } | undefined;
            if (!row || row.actor_id === actorId) continue; // 空着 / 已经是自己的 ⇒ 可写（INSERT OR IGNORE 幂等）
            const owner = conn
                .prepare('SELECT canonical_name FROM actors WHERE actor_id = ?')
                .get(row.actor_id) as { canonical_name: string } | undefined;
            return { ok: false as const, reason: 'taken' as const, takenBy: owner?.canonical_name ?? '' };
        }

        recordActorAliases(conn, actorId, raw, 'manual', Date.now());
        conn.prepare('UPDATE actors SET updated_at = ? WHERE actor_id = ?').run(Date.now(), actorId);
        return { ok: true };
    });
}

export function setActorGender(actorId: string, gender: ActorGender): Promise<void> {
    return withWriteTx((conn) => {
        conn.prepare('UPDATE actors SET gender = ?, updated_at = ? WHERE actor_id = ?').run(
            normalizeGender(gender),
            Date.now(),
            actorId,
        );
    });
}

/**
 * 移出 / 恢复到演员墙 —— **一个意图，一次写事务**。
 *
 * - `hidden=true` 可同时带 `gender`：主人点的是「标为男/女演员并移出墙外」，
 *   那是同一句话里的两个事实（判断 + 偏好）。拆成两次请求会出现"标完了却没移出"的半截状态。
 * - `hidden=false` 且这条当初是按**男演员**移出的（`gender='male'`），把性别一并退回 `'unknown'`：
 *   墙上的判据是"非男性"，不撤销这枚标记，恢复点了也是白点（`isOnWall`）。
 *   退回未定而不是改成女：那是在替主人断言她的性别。
 */
export function setActorWallHidden(actorId: string, hidden: boolean, gender?: ActorGender): Promise<void> {
    return withWriteTx((conn) => {
        conn.prepare('UPDATE actors SET wall_hidden = ?, updated_at = ? WHERE actor_id = ?').run(
            hidden ? 1 : 0,
            Date.now(),
            actorId,
        );
        if (gender) {
            conn.prepare('UPDATE actors SET gender = ? WHERE actor_id = ?').run(normalizeGender(gender), actorId);
        } else if (!hidden) {
            conn.prepare("UPDATE actors SET gender = 'unknown' WHERE actor_id = ? AND gender = 'male'").run(actorId);
        }
    });
}

export function updateActorAvatar(
    actorId: string,
    opts: { avatarUrl?: string | null; avatarSig?: string | null; avatarSource?: string | null },
): Promise<void> {
    return withWriteTx((conn) => writeActorAvatarInConn(conn, actorId, opts));
}

/** 记一张"这人用过的头像"。`INSERT OR IGNORE` ⇒ 重复换回来不会堆一堆同样的行。 */
function rememberAvatarInConn(
    conn: DatabaseSync,
    actorId: string,
    sig: string,
    source: string | null,
    now: number,
): void {
    if (!sig) return;
    conn.prepare(`
        INSERT OR IGNORE INTO actor_avatar_candidates (actor_id, sig, source, created_at)
        VALUES (?, ?, ?, ?)
    `).run(actorId, sig, source, now);
}

/**
 * 头像写入的唯一实现（`updateActorAvatar` 与 `useAvatarCandidate` 共用）。
 * ⚠️ 覆盖前先把**当前那张**记进候选：不然「移除」或「换成别的」之后，原来那张就永久丢了。
 */
function writeActorAvatarInConn(
    conn: DatabaseSync,
    actorId: string,
    opts: { avatarUrl?: string | null; avatarSig?: string | null; avatarSource?: string | null },
): void {
    const now = Date.now();
    const cur = conn.prepare('SELECT avatar_sig, avatar_source FROM actors WHERE actor_id = ?').get(actorId) as
        | { avatar_sig: string | null; avatar_source: string | null }
        | undefined;
    const curSig = cur?.avatar_sig ?? null;
    if (opts.avatarSig !== undefined && curSig && curSig !== (opts.avatarSig ?? null)) {
        rememberAvatarInConn(conn, actorId, curSig, cur?.avatar_source ?? null, now);
    }

    // 设上真头像 ⇒ 跳过标记自动失效（单一状态：真图 > 默认占位；skip 只在无真图时有意义）
    conn.prepare(`
        UPDATE actors
        SET avatar_url = CASE WHEN ? THEN ? ELSE avatar_url END,
            avatar_sig = CASE WHEN ? THEN ? ELSE avatar_sig END,
            avatar_source = CASE WHEN ? THEN ? ELSE avatar_source END,
            avatar_skip = CASE WHEN ? THEN 0 ELSE avatar_skip END,
            updated_at = ?
        WHERE actor_id = ?
    `).run(
        opts.avatarUrl !== undefined ? 1 : 0,
        opts.avatarUrl ?? null,
        opts.avatarSig !== undefined ? 1 : 0,
        opts.avatarSig ?? null,
        opts.avatarSource !== undefined ? 1 : 0,
        opts.avatarSource ?? null,
        (opts.avatarSig !== undefined && opts.avatarSig !== null) ? 1 : 0,
        now,
        actorId,
    );
}

/** 这人用过的头像（新的在前）。当前那张也在里面，界面自己按 `avatarSig` 比对。 */
export function listAvatarCandidates(
    actorId: string,
): Array<{ sig: string; source: string | null; createdAt: number | null }> {
    const conn = getLibraryDb();
    const rows = conn
        .prepare('SELECT sig, source, created_at FROM actor_avatar_candidates WHERE actor_id = ? ORDER BY created_at DESC')
        .all(actorId) as Array<{ sig: string; source: string | null; created_at: number | null }>;
    return rows.map((r) => ({ sig: r.sig, source: r.source, createdAt: r.created_at }));
}

/**
 * 换成"用过的"某一版头像（合并后想换回原来那位的脸就走这条）。
 * 只接受候选表里真的有的 sig —— 否则任何字符串都能被写成头像键。
 */
export function useAvatarCandidate(actorId: string, sig: string): Promise<boolean> {
    return withWriteTx((conn) => {
        const row = conn
            .prepare('SELECT source FROM actor_avatar_candidates WHERE actor_id = ? AND sig = ?')
            .get(actorId, sig) as { source: string | null } | undefined;
        if (!row) return false;
        writeActorAvatarInConn(conn, actorId, { avatarSig: sig, avatarSource: row.source ?? 'disk' });
        return true;
    });
}

/** 标记 / 撤销「抓不到头像，别再自动补」 */
export function setActorAvatarSkip(actorId: string, skip: boolean): Promise<void> {
    return withWriteTx((conn) => {
        conn.prepare('UPDATE actors SET avatar_skip = ?, updated_at = ? WHERE actor_id = ?')
            .run(skip ? 1 : 0, Date.now(), actorId);
    });
}

export function getScrapeHit(
    workKey: string,
    fieldKind: ScrapeFieldKind = 'cover',
): ScrapeHitRecord | null {
    const conn = getLibraryDb();
    const row = conn
        .prepare(`
            SELECT work_key, field_kind, hit_site, cover_url, payload_json, tombstone, updated_at
            FROM scrape_hits
            WHERE work_key = ? AND field_kind = ?
        `)
        .get(workKey, fieldKind) as
        | {
              work_key: string;
              field_kind: ScrapeFieldKind;
              hit_site: string;
              cover_url: string | null;
              payload_json: string | null;
              tombstone: number;
              updated_at: number | null;
          }
        | undefined;

    if (!row) return null;

    return {
        workKey: row.work_key,
        fieldKind: row.field_kind,
        hitSite: row.hit_site,
        coverUrl: row.cover_url,
        payload: safeParseJson(row.payload_json),
        tombstone: row.tombstone !== 0,
        updatedAt: row.updated_at,
    };
}

export function saveScrapeHit(hit: {
    workKey: string;
    fieldKind?: ScrapeFieldKind;
    hitSite: string;
    coverUrl?: string | null;
    payload?: unknown;
}): Promise<void> {
    return withWriteTx((conn) => {
        const fieldKind = hit.fieldKind ?? 'cover';
        const payloadJson = hit.payload !== undefined ? JSON.stringify(hit.payload) : null;
        const now = Date.now();

        conn.prepare(`
            INSERT INTO scrape_hits (
                work_key, field_kind, hit_site, cover_url, payload_json, tombstone, updated_at
            ) VALUES (?, ?, ?, ?, ?, 0, ?)
            ON CONFLICT(work_key, field_kind) DO UPDATE SET
                hit_site = excluded.hit_site,
                cover_url = excluded.cover_url,
                payload_json = excluded.payload_json,
                tombstone = 0,
                updated_at = excluded.updated_at
        `).run(hit.workKey, fieldKind, hit.hitSite, hit.coverUrl ?? null, payloadJson, now);
    });
}

export function markScrapeTombstone(
    workKey: string,
    fieldKind: ScrapeFieldKind = 'cover',
): Promise<void> {
    return withWriteTx((conn) => {
        const now = Date.now();
        conn.prepare(`
            INSERT INTO scrape_hits (
                work_key, field_kind, hit_site, cover_url, payload_json, tombstone, updated_at
            ) VALUES (?, ?, 'unknown', NULL, NULL, 1, ?)
            ON CONFLICT(work_key, field_kind) DO UPDATE SET
                cover_url = NULL,
                tombstone = 1,
                updated_at = excluded.updated_at
        `).run(workKey, fieldKind, now);
    });
}

export interface LibraryWorkRow {
    work_key: string;
    title: string | null;
    release_date: string | null;
    duration: string | null;
    director: string | null;
    studio: string | null;
    series: string | null;
    tags_json: string | null;
    summary: string | null;
    meta_source: string | null;
    meta_updated_at: number | null;
    created_at: number | null;
}

export interface LibraryWorkLocationRow {
    serial: string;
    rel_path: string;
    work_key: string;
    kind: string;
    last_seen_at: number | null;
}

export interface LibraryActorRow {
    actor_id: string;
    canonical_name: string;
    avatar_url: string | null;
    avatar_sig: string | null;
    avatar_source: string | null;
    bio_json: string | null;
    updated_at: number | null;
}

export interface LibraryActorAliasRow {
    alias_norm: string;
    alias_raw: string;
    actor_id: string;
    source: string;
    created_at: number | null;
}

export interface LibraryActorSiteRefRow {
    site_id: string;
    external_key: string;
    actor_id: string;
}

export interface LibraryWorkActorRow {
    work_key: string;
    actor_id: string;
    role_order: number;
    source: string;
}

export interface LibraryScrapeHitRow {
    work_key: string;
    field_kind: string;
    hit_site: string;
    cover_url: string | null;
    payload_json: string | null;
    tombstone: number;
    updated_at: number | null;
}

export interface LibraryBackupSnapshot {
    works: LibraryWorkRow[];
    workLocations: LibraryWorkLocationRow[];
    actors: LibraryActorRow[];
    actorAliases: LibraryActorAliasRow[];
    actorSiteRefs: LibraryActorSiteRefRow[];
    workActors: LibraryWorkActorRow[];
    scrapeHits: LibraryScrapeHitRow[];
}

const SIG_HEX_RE = /^[0-9a-f]{40}$/i;

/** 收集 actors.avatar_sig 中所有有效的 40 位小写 hex 签名，供备份与孤儿清理保护使用 */
export function collectActorAvatarSigs(): Set<string> {
    const sigs = new Set<string>();
    try {
        const conn = getLibraryDb();
        const rows = conn
            .prepare("SELECT avatar_sig FROM actors WHERE avatar_sig IS NOT NULL AND avatar_sig != ''")
            .all() as Array<{ avatar_sig: string }>;
        for (const r of rows) {
            const norm = r.avatar_sig.trim().toLowerCase();
            if (SIG_HEX_RE.test(norm)) {
                sigs.add(norm);
            }
        }
    } catch {
        // 领域库尚未初始化或不可用时返回空集
    }
    return sigs;
}

/** 导出领域库全量逻辑快照（用于 .ffbak 备份） */
export function exportLibrarySnapshot(): LibraryBackupSnapshot {
    const conn = getLibraryDb();
    return {
        works: conn.prepare('SELECT * FROM works').all() as unknown as LibraryWorkRow[],
        workLocations: conn.prepare('SELECT * FROM work_locations').all() as unknown as LibraryWorkLocationRow[],
        actors: conn.prepare('SELECT * FROM actors').all() as unknown as LibraryActorRow[],
        actorAliases: conn.prepare('SELECT * FROM actor_aliases').all() as unknown as LibraryActorAliasRow[],
        actorSiteRefs: conn.prepare('SELECT * FROM actor_site_refs').all() as unknown as LibraryActorSiteRefRow[],
        workActors: conn.prepare('SELECT * FROM work_actors').all() as unknown as LibraryWorkActorRow[],
        scrapeHits: conn.prepare('SELECT * FROM scrape_hits').all() as unknown as LibraryScrapeHitRow[],
    };
}

/**
 * 增量合并领域库快照（不删除本地数据，保留 manual 来源与较新时间戳，跨机器对齐 actor_id）。
 */
export function mergeLibrarySnapshot(
    incoming: LibraryBackupSnapshot,
): Promise<{ works: number; actors: number; aliases: number; workActors: number; hits: number }> {
    if (!incoming || typeof incoming !== 'object') {
        return Promise.resolve({ works: 0, actors: 0, aliases: 0, workActors: 0, hits: 0 });
    }

    return withWriteTx((conn) => {
        let worksCount = 0;
        let actorsCount = 0;
        let aliasesCount = 0;
        let workActorsCount = 0;
        let hitsCount = 0;

        // 1. 合并 works
        const findWorkStmt = conn.prepare('SELECT * FROM works WHERE work_key = ?');
        const insertWorkStmt = conn.prepare(`
            INSERT INTO works (
                work_key, title, release_date, duration, director, studio, series,
                tags_json, summary, meta_source, meta_updated_at, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        const updateWorkStmt = conn.prepare(`
            UPDATE works SET
                title = ?, release_date = ?, duration = ?, director = ?, studio = ?,
                series = ?, tags_json = ?, summary = ?, meta_source = ?, meta_updated_at = ?, created_at = ?
            WHERE work_key = ?
        `);
        const touchedWorks = new Set<string>();

        for (const w of Array.isArray(incoming.works) ? incoming.works : []) {
            if (!w?.work_key) continue;
            const existing = findWorkStmt.get(w.work_key) as LibraryWorkRow | undefined;
            if (!existing) {
                insertWorkStmt.run(
                    w.work_key,
                    w.title ?? null,
                    w.release_date ?? null,
                    w.duration ?? null,
                    w.director ?? null,
                    w.studio ?? null,
                    w.series ?? null,
                    w.tags_json ?? null,
                    w.summary ?? null,
                    w.meta_source ?? null,
                    w.meta_updated_at ?? null,
                    w.created_at ?? null,
                );
                worksCount += 1;
                touchedWorks.add(w.work_key);
            } else {
                const incomingNewer = (w.meta_updated_at ?? 0) > (existing.meta_updated_at ?? 0);                const pick = <T>(cur: T | null, inc: T | null): T | null =>
                    incomingNewer ? (inc ?? cur) : (cur ?? inc);
                const minCreated =
                    existing.created_at != null && w.created_at != null
                        ? Math.min(existing.created_at, w.created_at)
                        : (existing.created_at ?? w.created_at ?? null);
                updateWorkStmt.run(
                    pick(existing.title, w.title ?? null),
                    pick(existing.release_date, w.release_date ?? null),
                    pick(existing.duration, w.duration ?? null),
                    pick(existing.director, w.director ?? null),
                    pick(existing.studio, w.studio ?? null),
                    pick(existing.series, w.series ?? null),
                    pick(existing.tags_json, w.tags_json ?? null),
                    pick(existing.summary, w.summary ?? null),
                    incomingNewer ? (w.meta_source ?? existing.meta_source) : (existing.meta_source ?? w.meta_source ?? null),
                    incomingNewer ? (w.meta_updated_at ?? existing.meta_updated_at) : (existing.meta_updated_at ?? w.meta_updated_at ?? null),
                    minCreated,
                    w.work_key,
                );
                worksCount += 1;
                touchedWorks.add(w.work_key);
            }
        }

        // 1.5 归一后的类型跟着 tags_json 重算：`work_tags` 只在这一个写入点产生，
        //     快照里的 tags_json 比本地新时也不会留下上一版残留。
        if (touchedWorks.size) {
            const tagNow = Date.now();
            for (const workKey of touchedWorks) {
                const row = findWorkStmt.get(workKey) as LibraryWorkRow | undefined;
                syncWorkTagsInConn(conn, workKey, parseTagsJson(row?.tags_json ?? null), tagNow);
            }
        }

        // 2. 合并 work_locations
        const upsertLocStmt = conn.prepare(`
            INSERT INTO work_locations (serial, rel_path, work_key, kind, last_seen_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(serial, rel_path) DO UPDATE SET
                last_seen_at = MAX(COALESCE(work_locations.last_seen_at, 0), COALESCE(excluded.last_seen_at, 0))
        `);
        for (const loc of Array.isArray(incoming.workLocations) ? incoming.workLocations : []) {
            if (!loc?.serial || !loc?.rel_path || !loc?.work_key) continue;
            upsertLocStmt.run(loc.serial, loc.rel_path, loc.work_key, loc.kind || 'work', loc.last_seen_at ?? null);
        }

        // 3. 合并 actors 并对齐 actor_id
        const incomingRefsByActor = new Map<string, LibraryActorSiteRefRow[]>();
        for (const ref of Array.isArray(incoming.actorSiteRefs) ? incoming.actorSiteRefs : []) {
            if (!ref?.actor_id || !ref?.site_id || !ref?.external_key) continue;
            const list = incomingRefsByActor.get(ref.actor_id) ?? [];
            list.push(ref);
            incomingRefsByActor.set(ref.actor_id, list);
        }

        const incomingAliasesByActor = new Map<string, LibraryActorAliasRow[]>();
        for (const al of Array.isArray(incoming.actorAliases) ? incoming.actorAliases : []) {
            if (!al?.actor_id || !al?.alias_norm) continue;
            const list = incomingAliasesByActor.get(al.actor_id) ?? [];
            list.push(al);
            incomingAliasesByActor.set(al.actor_id, list);
        }

        const findBySiteRefStmt = conn.prepare(
            'SELECT actor_id FROM actor_site_refs WHERE site_id = ? AND external_key = ?',
        );
        const findByAliasStmt = conn.prepare('SELECT actor_id FROM actor_aliases WHERE alias_norm = ?');
        const findActorByIdStmt = conn.prepare('SELECT * FROM actors WHERE actor_id = ?');
        const findActorByNameStmt = conn.prepare('SELECT actor_id FROM actors WHERE canonical_name = ?');
        const insertActorStmt = conn.prepare(`
            INSERT INTO actors (actor_id, canonical_name, avatar_url, avatar_sig, avatar_source, bio_json, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
        `);
        const updateActorStmt = conn.prepare(`
            UPDATE actors SET
                canonical_name = ?, avatar_url = ?, avatar_sig = ?, avatar_source = ?, bio_json = ?, updated_at = ?
            WHERE actor_id = ?
        `);

        const actorIdMap = new Map<string, string>();

        for (const a of Array.isArray(incoming.actors) ? incoming.actors : []) {
            if (!a?.actor_id) continue;

            let localId: string | undefined;

            // (a) 优先按 (site_id, external_key) 匹配
            for (const ref of incomingRefsByActor.get(a.actor_id) ?? []) {
                const hit = findBySiteRefStmt.get(ref.site_id, ref.external_key) as { actor_id: string } | undefined;
                if (hit?.actor_id) {
                    localId = hit.actor_id;
                    break;
                }
            }

            // (b) 其次按 alias_norm 匹配
            if (!localId) {
                for (const al of incomingAliasesByActor.get(a.actor_id) ?? []) {
                    const hit = findByAliasStmt.get(al.alias_norm) as { actor_id: string } | undefined;
                    if (hit?.actor_id) {
                        localId = hit.actor_id;
                        break;
                    }
                }
            }

            // (c) 其次按 actor_id 匹配
            if (!localId) {
                const hit = findActorByIdStmt.get(a.actor_id) as LibraryActorRow | undefined;
                if (hit?.actor_id) {
                    localId = hit.actor_id;
                }
            }

            // (d) 兜底按规范名/别名匹配
            if (!localId && a.canonical_name) {
                const norm = normalizeActorName(a.canonical_name);
                if (norm) {
                    const hit = findByAliasStmt.get(norm) as { actor_id: string } | undefined;
                    localId = hit?.actor_id;
                }
                if (!localId) {
                    const hit = findActorByNameStmt.get(a.canonical_name) as { actor_id: string } | undefined;
                    localId = hit?.actor_id;
                }
            }

            if (localId) {
                actorIdMap.set(a.actor_id, localId);
                const existing = findActorByIdStmt.get(localId) as LibraryActorRow | undefined;
                if (existing) {
                    const incomingNewer = (a.updated_at ?? 0) > (existing.updated_at ?? 0);
                    const pick = <T>(cur: T | null, inc: T | null): T | null =>
                        incomingNewer ? (inc ?? cur) : (cur ?? inc);
                    updateActorStmt.run(
                        incomingNewer && a.canonical_name ? a.canonical_name : existing.canonical_name,
                        pick(existing.avatar_url, a.avatar_url ?? null),
                        pick(existing.avatar_sig, a.avatar_sig ?? null),
                        pick(existing.avatar_source, a.avatar_source ?? null),
                        pick(existing.bio_json, a.bio_json ?? null),
                        incomingNewer ? (a.updated_at ?? existing.updated_at) : (existing.updated_at ?? a.updated_at ?? null),
                        localId,
                    );
                }
            } else {
                insertActorStmt.run(
                    a.actor_id,
                    a.canonical_name || 'Unknown',
                    a.avatar_url ?? null,
                    a.avatar_sig ?? null,
                    a.avatar_source ?? null,
                    a.bio_json ?? null,
                    a.updated_at ?? null,
                );
                actorIdMap.set(a.actor_id, a.actor_id);
                actorsCount += 1;
            }
        }

        // 4. 合并 actor_aliases
        const findAliasRowStmt = conn.prepare('SELECT actor_id, source FROM actor_aliases WHERE alias_norm = ?');
        const insertAliasRowStmt = conn.prepare(
            'INSERT INTO actor_aliases (alias_norm, alias_raw, actor_id, source, created_at) VALUES (?, ?, ?, ?, ?)',
        );
        const upgradeAliasSourceStmt = conn.prepare(
            'UPDATE actor_aliases SET source = ? WHERE alias_norm = ?',
        );

        for (const al of Array.isArray(incoming.actorAliases) ? incoming.actorAliases : []) {
            if (!al?.alias_norm || !al?.actor_id) continue;
            const targetActorId = actorIdMap.get(al.actor_id) ?? al.actor_id;
            if (!findActorByIdStmt.get(targetActorId)) continue;

            const existing = findAliasRowStmt.get(al.alias_norm) as { actor_id: string; source: string } | undefined;
            if (!existing) {
                insertAliasRowStmt.run(
                    al.alias_norm,
                    al.alias_raw || al.alias_norm,
                    targetActorId,
                    al.source || 'scraped',
                    al.created_at ?? null,
                );
                aliasesCount += 1;
            } else if (provenanceRank(al.source) > provenanceRank(existing.source)) {
                upgradeAliasSourceStmt.run(al.source, al.alias_norm);
            }
        }

        // 5. 合并 actor_site_refs
        const insertSiteRefRowStmt = conn.prepare(
            'INSERT OR IGNORE INTO actor_site_refs (site_id, external_key, actor_id) VALUES (?, ?, ?)',
        );
        for (const ref of Array.isArray(incoming.actorSiteRefs) ? incoming.actorSiteRefs : []) {
            if (!ref?.site_id || !ref?.external_key || !ref?.actor_id) continue;
            const targetActorId = actorIdMap.get(ref.actor_id) ?? ref.actor_id;
            if (!findActorByIdStmt.get(targetActorId)) continue;
            insertSiteRefRowStmt.run(ref.site_id, ref.external_key, targetActorId);
        }

        // 6. 合并 work_actors（保留更高 provenance，例如 manual > folder > scraped）
        const findWorkActorStmt = conn.prepare(
            'SELECT role_order, source FROM work_actors WHERE work_key = ? AND actor_id = ?',
        );
        const insertWorkActorStmt = conn.prepare(
            'INSERT INTO work_actors (work_key, actor_id, role_order, source) VALUES (?, ?, ?, ?)',
        );
        const updateWorkActorStmt = conn.prepare(
            'UPDATE work_actors SET role_order = ?, source = ? WHERE work_key = ? AND actor_id = ?',
        );

        for (const wa of Array.isArray(incoming.workActors) ? incoming.workActors : []) {
            if (!wa?.work_key || !wa?.actor_id) continue;
            const targetActorId = actorIdMap.get(wa.actor_id) ?? wa.actor_id;
            if (!findActorByIdStmt.get(targetActorId)) continue;

            const existing = findWorkActorStmt.get(wa.work_key, targetActorId) as
                | { role_order: number; source: string }
                | undefined;
            if (!existing) {
                insertWorkActorStmt.run(wa.work_key, targetActorId, wa.role_order ?? 0, wa.source || 'scraped');
                workActorsCount += 1;
            } else if (provenanceRank(wa.source) > provenanceRank(existing.source)) {
                updateWorkActorStmt.run(wa.role_order ?? existing.role_order, wa.source, wa.work_key, targetActorId);
                workActorsCount += 1;
            }
        }

        // 7. 合并 scrape_hits（按 updated_at 取较新）
        const findHitStmt = conn.prepare('SELECT updated_at FROM scrape_hits WHERE work_key = ? AND field_kind = ?');
        const insertHitStmt = conn.prepare(`
            INSERT INTO scrape_hits (work_key, field_kind, hit_site, cover_url, payload_json, tombstone, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
        `);
        const updateHitStmt = conn.prepare(`
            UPDATE scrape_hits
            SET hit_site = ?, cover_url = ?, payload_json = ?, tombstone = ?, updated_at = ?
            WHERE work_key = ? AND field_kind = ?
        `);

        for (const h of Array.isArray(incoming.scrapeHits) ? incoming.scrapeHits : []) {
            if (!h?.work_key || !h?.field_kind) continue;
            const existing = findHitStmt.get(h.work_key, h.field_kind) as { updated_at: number | null } | undefined;
            if (!existing) {
                insertHitStmt.run(
                    h.work_key,
                    h.field_kind,
                    h.hit_site || 'unknown',
                    h.cover_url ?? null,
                    h.payload_json ?? null,
                    h.tombstone ? 1 : 0,
                    h.updated_at ?? null,
                );
                hitsCount += 1;
            } else if ((h.updated_at ?? 0) > (existing.updated_at ?? 0)) {
                updateHitStmt.run(
                    h.hit_site || 'unknown',
                    h.cover_url ?? null,
                    h.payload_json ?? null,
                    h.tombstone ? 1 : 0,
                    h.updated_at ?? null,
                    h.work_key,
                    h.field_kind,
                );
                hitsCount += 1;
            }
        }

        return {
            works: worksCount,
            actors: actorsCount,
            aliases: aliasesCount,
            workActors: workActorsCount,
            hits: hitsCount,
        };
    });
}
