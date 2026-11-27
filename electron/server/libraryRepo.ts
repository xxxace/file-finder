import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { getLibraryDb, enqueueLibraryWrite } from './libraryDb';
import { normalizeActorName, toKanjiVariant } from './assistant/textNormalize';

export type WorkLocationKind = 'work' | 'bare-file';
export type ActorLinkSource = 'manual' | 'folder' | 'scraped';
export type ScrapeFieldKind = 'cover' | 'metadata';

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
    actors?: { name: string; link?: string }[];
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
    avatarUrl: string | null;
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
    avatarUrl: string | null;
    avatarSig: string | null;
    avatarSource: string | null;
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

function safeParseJsonArray(raw: string | null): string[] {
    if (!raw) return [];
    try {
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
    } catch {
        return [];
    }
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
    actor: { name: string; link?: string },
    aliasSource: 'scraped' | 'manual' = 'scraped',
): string {
    const rawName = (actor.name || '').trim();
    const externalKey = extractSiteActorKey(siteId, actor.link);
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
        conn.prepare('INSERT INTO actors (actor_id, canonical_name, updated_at) VALUES (?, ?, ?)').run(
            actorId,
            canonicalName,
            now,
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
                meta_source = excluded.meta_source,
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

        if (location) {
            conn.prepare(`
                INSERT INTO work_locations (serial, rel_path, work_key, kind, last_seen_at)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(serial, rel_path) DO UPDATE SET
                    work_key = excluded.work_key,
                    kind = excluded.kind,
                    last_seen_at = excluded.last_seen_at
            `).run(location.serial, location.relPath, input.workKey, location.kind, now);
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
                movedWorks++;
            }
        }
        conn.prepare('DELETE FROM work_actors WHERE actor_id = ?').run(fromActorId);

        // 迁移已有别名
        conn.prepare('UPDATE actor_aliases SET actor_id = ? WHERE actor_id = ?').run(toActorId, fromActorId);

        // 将源演员 canonical_name 记录为目标演员的 manual 别名
        let addedAliases = 0;
        const now = Date.now();
        const fromCanon = fromActor.canonical_name.trim();
        const fromCanonNorm = normalizeActorName(fromCanon);
        if (fromCanonNorm) {
            const res = conn
                .prepare(`
                    INSERT INTO actor_aliases (alias_norm, alias_raw, actor_id, source, created_at)
                    VALUES (?, ?, ?, 'manual', ?)
                    ON CONFLICT(alias_norm) DO UPDATE SET
                        actor_id = excluded.actor_id,
                        source = 'manual'
                `)
                .run(fromCanonNorm, fromCanon, toActorId, now);
            addedAliases += Number(res.changes ?? 0);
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

        conn.prepare('DELETE FROM actors WHERE actor_id = ?').run(fromActorId);

        return { movedWorks, addedAliases };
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
            SELECT a.actor_id, a.canonical_name, a.avatar_url, wa.role_order, wa.source
            FROM work_actors wa
            JOIN actors a ON a.actor_id = wa.actor_id
            WHERE wa.work_key = ?
            ORDER BY wa.role_order ASC, a.canonical_name ASC
        `)
        .all(workKey) as Array<{
        actor_id: string;
        canonical_name: string;
        avatar_url: string | null;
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
        tags: safeParseJsonArray(work.tags_json),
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
            avatarUrl: a.avatar_url,
            roleOrder: a.role_order,
            source: a.source,
        })),
    };
}

export function listActors(opts?: { q?: string }): ActorSummary[] {
    const conn = getLibraryDb();
    const q = opts?.q?.trim() ?? '';

    const baseSelect = `
        SELECT a.actor_id, a.canonical_name, a.avatar_url, a.avatar_sig, a.avatar_source, a.updated_at,
               COUNT(wa.work_key) AS work_count
        FROM actors a
        LEFT JOIN work_actors wa ON wa.actor_id = a.actor_id
    `;

    let rows: Array<{
        actor_id: string;
        canonical_name: string;
        avatar_url: string | null;
        avatar_sig: string | null;
        avatar_source: string | null;
        updated_at: number | null;
        work_count: number;
    }>;

    if (q) {
        const likeRaw = `%${q}%`;
        const qNorm = normalizeActorName(q);
        const likeNorm = qNorm ? `%${qNorm}%` : likeRaw;
        rows = conn
            .prepare(`
                ${baseSelect}
                WHERE a.canonical_name LIKE ?
                   OR a.actor_id IN (
                       SELECT actor_id FROM actor_aliases
                       WHERE alias_raw LIKE ? OR alias_norm LIKE ?
                   )
                GROUP BY a.actor_id
                ORDER BY work_count DESC, a.canonical_name ASC
            `)
            .all(likeRaw, likeRaw, likeNorm) as typeof rows;
    } else {
        rows = conn
            .prepare(`
                ${baseSelect}
                GROUP BY a.actor_id
                ORDER BY work_count DESC, a.canonical_name ASC
            `)
            .all() as typeof rows;
    }

    return rows.map((r) => ({
        actorId: r.actor_id,
        canonicalName: r.canonical_name,
        avatarUrl: r.avatar_url,
        avatarSig: r.avatar_sig,
        avatarSource: r.avatar_source,
        updatedAt: r.updated_at,
        workCount: Number(r.work_count ?? 0),
    }));
}

export function getActorDetail(actorId: string): ActorDetail | null {
    const conn = getLibraryDb();
    const actor = conn
        .prepare(`
            SELECT actor_id, canonical_name, avatar_url, avatar_sig, avatar_source, bio_json, updated_at
            FROM actors
            WHERE actor_id = ?
        `)
        .get(actorId) as
        | {
              actor_id: string;
              canonical_name: string;
              avatar_url: string | null;
              avatar_sig: string | null;
              avatar_source: string | null;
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
        avatarUrl: actor.avatar_url,
        avatarSig: actor.avatar_sig,
        avatarSource: actor.avatar_source,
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

export function updateActorAvatar(
    actorId: string,
    opts: { avatarUrl?: string | null; avatarSig?: string | null; avatarSource?: string },
): Promise<void> {
    return withWriteTx((conn) => {
        const now = Date.now();
        conn.prepare(`
            UPDATE actors
            SET avatar_url = CASE WHEN ? THEN ? ELSE avatar_url END,
                avatar_sig = CASE WHEN ? THEN ? ELSE avatar_sig END,
                avatar_source = CASE WHEN ? THEN ? ELSE avatar_source END,
                updated_at = ?
            WHERE actor_id = ?
        `).run(
            opts.avatarUrl !== undefined ? 1 : 0,
            opts.avatarUrl ?? null,
            opts.avatarSig !== undefined ? 1 : 0,
            opts.avatarSig ?? null,
            opts.avatarSource !== undefined ? 1 : 0,
            opts.avatarSource ?? null,
            now,
            actorId,
        );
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
