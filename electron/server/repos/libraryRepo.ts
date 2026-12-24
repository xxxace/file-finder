import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { getLibraryDb, enqueueLibraryWrite } from './libraryDb';
import { parseTagsJson, syncWorkTagsInConn } from './libraryTags';
import { locationsForMany, locationsOf } from '../services/locationIndex';
import { actorNameTokens, normalizeActorName, relOfPath, toKanjiVariant } from '../assistant/lib/textNormalize';
import {
    BIO_KEYS,
    extractMinnanoIdFromUrl,
    isPlaceholderValue,
    validateMinnanoManualUrl,
    type MinnanoDetailProfile,
} from '../assistant/scrape/providers/minnanoParser';

export type WorkLocationKind = 'work' | 'bare-file';
export type ScrapeFieldKind = 'cover' | 'metadata' | 'actor_bio';
import type {
    ActorGender,
    ActorProfileBucket,
    ActorProfileCandidate,
    ActorProfileOverride,
    ActorProfileOverrideRequest,
    ActorProfilePendingItem,
    ActorProfileScanCandidate,
    ActorProfileScanCounts,
    ActorProfileScanResponse,
} from '../../../shared/contracts';
export type { ActorGender };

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

export interface WorkLocationRecord {
    serial: string;
    relPath: string;
    kind: WorkLocationKind;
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
    /** 被主人手改过的字段名（重抓不会覆盖它们）；界面据此画锁 */
    manualFields: string[];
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
    /**
     * 别名原文（去重、按加入时间）。随列表一起下发，因为**搜索在渲染层做**：
     * 只给主名的话，`ssy` 这种靠别名才认得出的写法永远搜不到。
     */
    aliasRaw: string[];
}

export interface ActorDetail extends ActorSummary {
    bioJson: string | null;
    manualFields: string[];
    override: ActorProfileOverride | null;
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
    minnano: 1,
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
export function upsertWorkAndActors(input: WorkMetadataInput): Promise<void> {
    return withWriteTx((conn) => {
        const now = Date.now();
        const metaUpdatedAt = input.markMetaComplete ? now : null;

        /**
         * 主人手改过的字段：**这一趟不写**（`COALESCE` 之外的另一条路，见下）。
         *
         * 做法是把"库里的现值"当成这一趟的入参传下去 —— COALESCE 于是保留现值，SQL 一个字不用改。
         * 不改成 6 个 `CASE WHEN`：那既要在 SQL 里解析 JSON，又让这段 SQL 没法一眼读懂。
         * ⚠️ 锁只保护"人写的那几个字段"，位置 / 来源 / 演员关联照旧按抓取走。
         */
        const before = conn
            .prepare(`
                SELECT title, release_date, duration, director, studio, series, summary, tags_json, manual_fields_json
                FROM works WHERE work_key = ?
            `)
            .get(input.workKey) as
            | {
                title: string | null; release_date: string | null; duration: string | null;
                director: string | null; studio: string | null;
                series: string | null; summary: string | null; tags_json: string | null;
                manual_fields_json: string | null;
            }
            | undefined;
        const locked = parseManualFields(before?.manual_fields_json);
        const keep = (field: ManualWorkField, next: string | null | undefined, prev: string | null | undefined) =>
            locked.has(field) ? (prev ?? null) : (next ?? null);

        const tagsJson = locked.has('tags')
            ? (before?.tags_json ?? null)
            : (input.tags ? JSON.stringify(input.tags) : null);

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
            keep('title', input.title, before?.title),
            keep('releaseDate', input.releaseDate, before?.release_date),
            keep('duration', input.duration, before?.duration),
            keep('director', input.director, before?.director),
            keep('studio', input.studio, before?.studio),
            keep('series', input.series, before?.series),
            tagsJson,
            keep('summary', input.summary, before?.summary),
            input.metaSource,
            metaUpdatedAt,
            now,
        );

        // 类型归一：只有这一次**真的写了 tags_json** 才重算 work_tags。
        // `input.tags` 为空（或 tags 被锁）⇒ 上面保留的是旧 tags_json，此时动 work_tags 会让两边打架。
        if (input.tags && !locked.has('tags')) {
            syncWorkTagsInConn(conn, input.workKey, input.tags, now);
        }

        // 位置**不在这里写**（2026-12-02）：它从扫描缓存派生，见 `locationIndex.ts`。
        // 一部作品在盘上哪儿，由"扫描过"这件事决定，不是由哪条业务路径顺手记一笔决定。

        if (input.actors !== undefined) {
            conn.prepare("DELETE FROM work_actors WHERE work_key = ? AND source = 'scraped'").run(input.workKey);

            const insertWorkActorStmt = conn.prepare(`
                INSERT INTO work_actors (work_key, actor_id, role_order, source)
                VALUES (?, ?, ?, 'scraped')
                ON CONFLICT(work_key, actor_id) DO NOTHING
            `);

            const siteId = input.metaSource || null;
            /** 主人手动移除过的演员：重抓不再加回（解绑账，见 `work_actor_exclusions`） */
            const excluded = new Set(
                (conn.prepare('SELECT actor_id FROM work_actor_exclusions WHERE work_key = ?')
                    .all(input.workKey) as Array<{ actor_id: string }>).map(r => r.actor_id),
            );
            for (let i = 0; i < input.actors.length; i++) {
                const actor = input.actors[i];
                const hasName = Boolean(actor.name && actor.name.trim());
                const hasKey = Boolean(extractSiteActorKey(siteId, actor.link));
                if (!hasName && !hasKey) continue;

                const actorId = resolveOrCreateActorInConn(conn, siteId, actor, 'scraped');
                if (excluded.has(actorId)) continue;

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

        // 手动绑回去 = 解除解绑账（对称撤销）：不然这次是绑上了，下次重抓又把她跳过
        const clearExclusion = conn.prepare('DELETE FROM work_actor_exclusions WHERE work_key = ? AND actor_id = ?');
        for (const id of resolvedIds) clearExclusion.run(workKey, id);

        const upsertStmt = conn.prepare(`
            INSERT INTO work_actors (work_key, actor_id, role_order, source)
            VALUES (?, ?, ?, 'manual')
            ON CONFLICT(work_key, actor_id) DO UPDATE SET
                source = 'manual',
                role_order = excluded.role_order
        `);

        /**
         * 番位接着现有的往后排 —— **不能从 0 重来**：抓来的那几位占着 0..n，
         * 人工补的也从 0 起就会跟他们并列，而 `getWorkDetail` 是按 `role_order` 排的
         * ⇒ 刚补的人可能插到第一个去（看起来像"补错了人"）。
         * 空片（待分配那条路）MAX 为 -1，仍然从 0 开始，行为不变。
         */
        const maxOrder = (conn
            .prepare('SELECT COALESCE(MAX(role_order), -1) AS m FROM work_actors WHERE work_key = ?')
            .get(workKey) as { m: number } | undefined)?.m ?? -1;

        for (let i = 0; i < resolvedIds.length; i++) {
            upsertStmt.run(workKey, resolvedIds[i], maxOrder + 1 + i);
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
            .prepare('SELECT actor_id, canonical_name, avatar_url, avatar_sig, avatar_source, bio_json, manual_fields_json FROM actors WHERE actor_id = ?')
            .get(fromActorId) as
            | {
                  actor_id: string;
                  canonical_name: string;
                  avatar_url: string | null;
                  avatar_sig: string | null;
                  avatar_source: string | null;
                  bio_json: string | null;
                  manual_fields_json: string | null;
              }
            | undefined;

        if (!fromActor) {
            return { movedWorks: 0, addedAliases: 0 };
        }

        const toActor = conn
            .prepare('SELECT actor_id, avatar_url, bio_json, manual_fields_json FROM actors WHERE actor_id = ?')
            .get(toActorId) as
            | {
                  actor_id: string;
                  avatar_url: string | null;
                  bio_json: string | null;
                  manual_fields_json: string | null;
              }
            | undefined;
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

        // 迁移站点引用（保证合并后最多保留一条 minnano ref；若继承自源演员则补齐缺失 bio 与对应锁）
        const toMinnanoRef = conn
            .prepare("SELECT external_key FROM actor_site_refs WHERE site_id = 'minnano' AND actor_id = ?")
            .get(toActorId) as { external_key: string } | undefined;
        const fromMinnanoRef = conn
            .prepare("SELECT external_key FROM actor_site_refs WHERE site_id = 'minnano' AND actor_id = ?")
            .get(fromActorId) as { external_key: string } | undefined;

        if (toMinnanoRef) {
            conn.prepare("DELETE FROM actor_site_refs WHERE actor_id = ? AND site_id = 'minnano'").run(fromActorId);
        }
        conn.prepare('UPDATE OR IGNORE actor_site_refs SET actor_id = ? WHERE actor_id = ?').run(
            toActorId,
            fromActorId,
        );
        conn.prepare('DELETE FROM actor_site_refs WHERE actor_id = ?').run(fromActorId);

        if (!toMinnanoRef && fromMinnanoRef && fromActor.bio_json) {
            const toBio = (safeParseJson(toActor.bio_json) as Record<string, unknown> | null) ?? {};
            const fromBio = (safeParseJson(fromActor.bio_json) as Record<string, unknown> | null) ?? {};
            const toLocked = parseManualFields(toActor.manual_fields_json);
            const fromLocked = parseManualFields(fromActor.manual_fields_json);
            let bioChanged = false;
            for (const [k, v] of Object.entries(fromBio)) {
                const cur = toBio[k];
                const curEmpty = cur === undefined || cur === null || cur === '' || (Array.isArray(cur) && cur.length === 0);
                const incEmpty = v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
                if (curEmpty && !incEmpty) {
                    toBio[k] = v;
                    if (fromLocked.has(k)) toLocked.add(k);
                    bioChanged = true;
                }
            }
            if (bioChanged) {
                conn.prepare('UPDATE actors SET bio_json = ?, manual_fields_json = ?, updated_at = ? WHERE actor_id = ?').run(
                    JSON.stringify(toBio),
                    toLocked.size ? JSON.stringify([...toLocked]) : null,
                    now,
                    toActorId,
                );
            }
        }

        // overrides 与 actor_bio hits：仅当目标缺少时迁入非废弃/非冲突记录，绝不继承源方的 deprecated=1
        const toOverride = conn
            .prepare("SELECT 1 AS x FROM actor_profile_overrides WHERE actor_id = ? AND provider_id = 'minnano'")
            .get(toActorId);
        const fromOverride = conn
            .prepare("SELECT * FROM actor_profile_overrides WHERE actor_id = ? AND provider_id = 'minnano'")
            .get(fromActorId) as LibraryActorProfileOverrideRow | undefined;
        if (!toOverride && fromOverride && Number(fromOverride.deprecated) !== 1) {
            conn.prepare(`
                INSERT INTO actor_profile_overrides (
                    actor_id, provider_id, manual_url, selected_minnano_id, search_word, note, deprecated, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, 0, ?)
            `).run(
                toActorId,
                fromOverride.provider_id,
                fromOverride.manual_url,
                fromOverride.selected_minnano_id,
                fromOverride.search_word,
                fromOverride.note,
                fromOverride.updated_at,
            );
        }
        conn.prepare('DELETE FROM actor_profile_overrides WHERE actor_id = ?').run(fromActorId);

        const toHit = conn
            .prepare("SELECT 1 AS x FROM scrape_hits WHERE work_key = ? AND field_kind = 'actor_bio'")
            .get(toActorId);
        const fromHit = conn
            .prepare("SELECT * FROM scrape_hits WHERE work_key = ? AND field_kind = 'actor_bio'")
            .get(fromActorId) as LibraryScrapeHitRow | undefined;
        if (!toHit && fromHit) {
            const payload = safeParseJson(fromHit.payload_json) as { reason?: string } | null;
            const isRefConflict = Number(fromHit.tombstone) === 1 && payload?.reason === 'ref_conflict';
            if (!isRefConflict) {
                conn.prepare(`
                    INSERT INTO scrape_hits (work_key, field_kind, hit_site, cover_url, payload_json, tombstone, updated_at)
                    VALUES (?, 'actor_bio', ?, ?, ?, ?, ?)
                `).run(
                    toActorId,
                    fromHit.hit_site,
                    fromHit.cover_url,
                    fromHit.payload_json,
                    fromHit.tombstone,
                    fromHit.updated_at,
                );
            }
        }
        conn.prepare("DELETE FROM scrape_hits WHERE work_key = ? AND field_kind = 'actor_bio'").run(fromActorId);
        conn.prepare("DELETE FROM scrape_archives WHERE work_key = ? AND provider_id = 'minnano'").run(fromActorId);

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
        // 拆出只清留存方名下的 tombstone=1 待处理标记（如 ref_conflict），严禁删有效 overrides 与成功 hit
        conn.prepare("DELETE FROM scrape_hits WHERE work_key = ? AND field_kind = 'actor_bio' AND tombstone = 1").run(
            toActorId,
        );
        return { actorId, movedWorks };
    });
}

export function getWorkDetail(workKey: string): WorkDetail | null {
    const conn = getLibraryDb();
    const work = conn
        .prepare(`
            SELECT work_key, title, release_date, duration, director, studio, series,
                   tags_json, summary, meta_source, meta_updated_at, created_at, manual_fields_json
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
              manual_fields_json: string | null;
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

    const locations = locationsOf(workKey);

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
        manualFields: [...parseManualFields(work.manual_fields_json)],
        locations: locations.map((l) => ({ serial: l.serial, relPath: l.relPath, kind: l.kind })),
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
    return locationsForMany(workKeys);
}

/** 快照合并时的人工字段**并集**：两边改过的都要保住，谁也不能把谁顶掉 */
function unionManualFields(a: string | null | undefined, b: string | null | undefined): string | null {
    const set = new Set([...parseManualFields(a), ...parseManualFields(b)]);
    return set.size ? JSON.stringify([...set]) : null;
}

/** 可手改、且会被"锁定"保护的作品字段（与 `updateWorkMeta` 的白名单同一份） */
export const MANUAL_WORK_FIELDS = ['title', 'releaseDate', 'duration', 'director', 'studio', 'series', 'summary', 'tags'] as const;
export type ManualWorkField = (typeof MANUAL_WORK_FIELDS)[number];

/** 可手改、且会被"锁定"保护的演员资料字段（与 `upsertActorProfile` / `applyActorProfile` 共用） */
export const MANUAL_ACTOR_FIELDS = [
    'birthday', 'bloodType', 'birthplace', 'agency', 'debutYear', 'activeYears', 'hobby',
    'heightCm', 'bustCm', 'waistCm', 'hipCm', 'cup', 'shoeSize', 'tags',
] as const;
export type ManualActorField = (typeof MANUAL_ACTOR_FIELDS)[number];
const MANUAL_ACTOR_FIELDS_SET = new Set<string>(MANUAL_ACTOR_FIELDS);

/**
 * 解析 `works.manual_fields_json`。
 * 坏数据一律当空：手工值没了顶多被重抓覆盖一次，而抛错会让整条抓取链断掉。
 */
function parseManualFields(raw: string | null | undefined): Set<string> {
    if (!raw) return new Set();
    try {
        const arr = JSON.parse(raw);
        return new Set(Array.isArray(arr) ? arr.filter((v): v is string => typeof v === 'string') : []);
    } catch {
        return new Set();
    }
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

    /**
     * 别名一次取全表再按 id 分桶（1401 行，微秒级）。
     * 不用 `IN (...)`：演员数会涨，占位符有上限；全表扫一遍没有这个隐患。
     */
    const aliasMap = new Map<string, string[]>();
    const aliasRows = conn
        .prepare('SELECT actor_id, alias_raw FROM actor_aliases ORDER BY created_at ASC')
        .all() as Array<{ actor_id: string; alias_raw: string }>;
    for (const a of aliasRows) {
        const list = aliasMap.get(a.actor_id) ?? [];
        if (!list.includes(a.alias_raw)) list.push(a.alias_raw);
        aliasMap.set(a.actor_id, list);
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
        aliasRaw: aliasMap.get(r.actor_id) ?? [],
    }));
}

export function getActorDetail(actorId: string): ActorDetail | null {
    const conn = getLibraryDb();
    const actor = conn
        .prepare(`
            SELECT actor_id, canonical_name, gender, avatar_url, avatar_sig, avatar_source, avatar_skip, wall_hidden, bio_json, manual_fields_json, updated_at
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
              manual_fields_json: string | null;
              updated_at: number | null;
          }
        | undefined;

    if (!actor) return null;

    const overrideRow = conn
        .prepare("SELECT actor_id, provider_id, manual_url, selected_minnano_id, search_word, note, deprecated, updated_at FROM actor_profile_overrides WHERE actor_id = ? AND provider_id = 'minnano'")
        .get(actorId) as LibraryActorProfileOverrideRow | undefined;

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
        manualFields: [...parseManualFields(actor.manual_fields_json)],
        override: overrideRow ? mapOverrideRow(overrideRow) : null,
        updatedAt: actor.updated_at,
        workCount: works.length,
        aliasRaw: aliases.map((a) => a.alias_raw).filter((v, i, arr) => arr.indexOf(v) === i),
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
    } catch (err) {
        // 领域库没就绪 ⇒ 全部当作"还没有资料"（宁可多抓一次，也不漏掉用户显式要求的那批）
        console.warn('[libraryRepo] listWorkMetaStates 读取失败:', err);
    }
    return out;
}

/**
 * 一次列出所有已入库（`meta_updated_at IS NOT NULL`）作品的**核心缺失字段**清单
 * （片名、发行日、时长、片商、标签、演员；不含站点常天然缺省的导演与系列），
 * 排除已手工锁定（`manual_fields_json`）的字段，并排除「元信息抓取缓存已确认站点无该字段」的情况，
 * 避免本身就无某字段的作品反复出现在待抓清单中。
 */
export function listWorkMissingFieldsMap(): Map<string, string[]> {
    const out = new Map<string, string[]>();
    try {
        const conn = getLibraryDb();
        const hasActors = new Set(
            (conn.prepare('SELECT DISTINCT work_key FROM work_actors').all() as Array<{ work_key: string }>)
                .map((r) => r.work_key),
        );
        const hitPayloads = new Map<string, Record<string, unknown>>();
        const hitRows = conn
            .prepare("SELECT work_key, payload_json FROM scrape_hits WHERE field_kind = 'metadata' AND tombstone = 0")
            .all() as Array<{ work_key: string; payload_json: string | null }>;
        for (const h of hitRows) {
            const parsed = safeParseJson(h.payload_json);
            if (parsed && typeof parsed === 'object') {
                hitPayloads.set(h.work_key, parsed as Record<string, unknown>);
            }
        }

        const rows = conn
            .prepare(`
                SELECT work_key, title, release_date, duration, studio, tags_json, manual_fields_json
                FROM works
                WHERE meta_updated_at IS NOT NULL
            `)
            .all() as Array<{
            work_key: string;
            title: string | null;
            release_date: string | null;
            duration: string | null;
            studio: string | null;
            tags_json: string | null;
            manual_fields_json: string | null;
        }>;

        for (const r of rows) {
            const locked = parseManualFields(r.manual_fields_json);
            const tags = parseTagsJson(r.tags_json);
            const hit = hitPayloads.get(r.work_key);
            const missing: string[] = [];

            const siteCanProvide = (field: string): boolean => {
                if (!hit) return true;
                if (field === 'tags') return Array.isArray(hit.tags) && hit.tags.length > 0;
                if (field === 'actors') return Array.isArray(hit.actors) && hit.actors.length > 0;
                return Boolean(hit[field]);
            };

            if (!r.title && !locked.has('title') && siteCanProvide('title')) missing.push('title');
            if (!r.release_date && !locked.has('releaseDate') && siteCanProvide('releaseDate')) missing.push('releaseDate');
            if (!r.duration && !locked.has('duration') && siteCanProvide('duration')) missing.push('duration');
            if (!r.studio && !locked.has('studio') && siteCanProvide('studio')) missing.push('studio');
            if (!tags.length && !locked.has('tags') && siteCanProvide('tags')) missing.push('tags');
            if (!hasActors.has(r.work_key) && siteCanProvide('actors')) missing.push('actors');
            if (missing.length) out.set(r.work_key, missing);
        }
    } catch (err) {
        console.warn('[libraryRepo] listWorkMissingFieldsMap 读取失败:', err);
    }
    return out;
}

/**
 * 找出「已抓过基础资料、但核心 6 字段未齐且对应字段未被手工锁定」的作品 workKey，
 * 供 `includePartial: true` 补缺扫描使用。
 */
export function listPartialWorkKeys(): Set<string> {
    return new Set(listWorkMissingFieldsMap().keys());
}

/**
 * 批量读取已标为元信息墓碑（站点确认无结果）的 workKey 集合。
 */
export function listMetadataTombstones(): Set<string> {
    const out = new Set<string>();
    try {
        const conn = getLibraryDb();
        const rows = conn
            .prepare("SELECT work_key FROM scrape_hits WHERE field_kind = 'metadata' AND tombstone != 0")
            .all() as Array<{ work_key: string }>;
        for (const r of rows) out.add(r.work_key);
    } catch (err) {
        console.warn('[libraryRepo] listMetadataTombstones 读取失败:', err);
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

export function listKnownWorkKeys(): Set<string> {
    const conn = getLibraryDb();
    const rows = conn.prepare('SELECT work_key FROM works').all() as Array<{ work_key: string }>;
    return new Set(rows.map((r) => r.work_key));
}

export function hasWorkKey(workKey: string): boolean {
    if (!workKey) return false;
    try {
        const row = getLibraryDb()
            .prepare('SELECT 1 AS x FROM works WHERE work_key = ?')
            .get(workKey) as { x: number } | undefined;
        return Boolean(row);
    } catch (err) {
        console.warn('[libraryRepo] hasWorkKey 查询失败:', err);
        return false;
    }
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

/**
 * 手动把一位演员从一部片移除。
 *
 * ⚠️ 移除会**记一笔账**（`work_actor_exclusions`）：不记的话，下一次重抓（同一站点还会给出她）
 *    会把她原样加回来 —— "删错的人"永远删不掉。账是主人的裁定，不是缓存 ⇒ 清资料不清它。
 * 撤销的方式是**对称的**：把人手动绑回去（`assignManualActors`）时自动销账。
 */
export function unlinkWorkActor(workKey: string, actorId: string): Promise<void> {
    return withWriteTx((conn) => {
        conn.prepare('DELETE FROM work_actors WHERE work_key = ? AND actor_id = ?').run(workKey, actorId);
        conn.prepare(`
            INSERT INTO work_actor_exclusions (work_key, actor_id, created_at)
            VALUES (?, ?, ?)
            ON CONFLICT(work_key, actor_id) DO NOTHING
        `).run(workKey, actorId, Date.now());
    });
}

export interface WorkMetaClearResult {
    works: number;
    actors: number;
    tags: number;
    hits: number;
}

export interface WorkMetaPatch {
    title?: string | null;
    releaseDate?: string | null;
    duration?: string | null;
    director?: string | null;
    studio?: string | null;
    series?: string | null;
    summary?: string | null;
    tags?: string[];
}

/**
 * 手改一部作品的资料（只写传进来的字段）。
 *
 * 写过的字段进 `manual_fields_json` ⇒ 之后重抓不覆盖（`upsertWorkAndActors` 读同一份清单）。
 * `unlock` 只**解除保护、不动值**：下次抓取就能重新喂它（Plex 那个锁图标就是这个意思）。
 *
 * ⚠️ 只接受 `MANUAL_WORK_FIELDS` 白名单：`work_key` / 位置 / 演员关系不在这条路上 ——
 *    那是别的语义（身份 / 缓存 / 关系），各有各的入口。
 */
export function updateWorkMeta(
    workKey: string,
    patch: WorkMetaPatch,
    unlock: string[] = [],
): Promise<{ ok: boolean; reason?: 'empty'; manualFields: string[] }> {
    return withWriteTx((conn) => {
        const row = conn
            .prepare('SELECT manual_fields_json FROM works WHERE work_key = ?')
            .get(workKey) as { manual_fields_json: string | null } | undefined;

        // ── 从零补（2026-12-02 主人："怎么都抓不到，我想手补"）──
        // 库里没有这一行 ⇒ patch 里的值就是初始资料，建行并把提交过的字段全部标为手改。
        // ⚠️ 资料来源标 'manual'、meta_updated_at 记当前时间：这条片"资料是齐的"，
        //    不能再进「补全影片资料」的待补清单让人白抓一遍。
        if (!row) {
            const normStr = (v: string | null | undefined) => (v == null ? null : v.trim() || null);
            const title = normStr(patch.title);
            const releaseDate = normStr(patch.releaseDate);
            const duration = normStr(patch.duration);
            const director = normStr(patch.director);
            const studio = normStr(patch.studio);
            const series = normStr(patch.series);
            const summary = normStr(patch.summary);
            const tags = patch.tags ?? null;
            const manual = MANUAL_WORK_FIELDS.filter((f) => patch[f] !== undefined);
            if (!manual.length) {
                return { ok: false, reason: 'empty' as const, manualFields: [] };
            }
            conn.prepare(`
                INSERT INTO works (
                    work_key, title, release_date, duration, director, studio, series, tags_json, summary,
                    meta_source, meta_updated_at, created_at, manual_fields_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual', ?, ?, ?)
            `).run(
                workKey, title, releaseDate, duration, director, studio, series,
                tags !== null ? JSON.stringify(tags) : null, summary,
                Date.now(), Date.now(),
                JSON.stringify(manual),
            );
            if (tags) syncWorkTagsInConn(conn, workKey, tags, Date.now());
            return { ok: true, manualFields: manual };
        }

        const locked = parseManualFields(row.manual_fields_json);
        const sets: string[] = [];
        const args: Array<string | null> = [];

        for (const field of MANUAL_WORK_FIELDS) {
            if (field === 'tags') continue;
            const v = patch[field];
            if (v === undefined) continue;
            const col = field === 'releaseDate' ? 'release_date' : field;
            sets.push(`${col} = ?`);
            args.push(v === null ? null : String(v).trim() || null);
            locked.add(field);
        }
        if (patch.tags !== undefined) {
            sets.push('tags_json = ?');
            args.push(JSON.stringify(patch.tags));
            locked.add('tags');
        }
        // 解锁优先于加锁：同一个字段既改了值又点了锁 ⇒ 以"别再管它"为准
        for (const u of unlock) locked.delete(u);

        sets.push('manual_fields_json = ?');
        args.push(locked.size ? JSON.stringify([...locked]) : null);
        conn.prepare(`UPDATE works SET ${sets.join(', ')} WHERE work_key = ?`).run(...args, workKey);

        if (patch.tags !== undefined) {
            syncWorkTagsInConn(conn, workKey, patch.tags, Date.now());
        }
        return { ok: true, manualFields: [...locked] };
    });
}

export interface ActorProfileInput {
    /** 空 = 新建；给了 = 编辑那一位 */
    actorId?: string | null;
    canonicalName: string;
    gender?: ActorGender;
    /** 基础资料补丁：只提交用户改过的项；**空串 / 空数组 = 删除该项**（不想留就清空） */
    bio?: Record<string, string | string[]>;
    /** 显式解除人工保护锁的字段（白名单过滤 MANUAL_ACTOR_FIELDS） */
    unlock?: string[];
    /** 别名列表（新建写入；编辑传了才同步，且保护 source='merge' 不被误删） */
    aliases?: string[];
    /** 头像网址（新建时可直接给；编辑用「更换头像」，那里还有本地文件与站点候选） */
    avatarUrl?: string;
}

export type ActorProfileResult =
    | { ok: true; actorId: string; canonicalName: string; created: boolean }
    | { ok: false; reason: 'invalid' | 'notfound' | 'taken'; takenBy?: string; conflictText?: string };

const ACTOR_SIZE_KEYS = new Set(['heightCm', 'bustCm', 'waistCm', 'hipCm', 'cup', 'shoeSize']);

function applyActorBioPatch(
    bio: Record<string, unknown>,
    patch: Record<string, string | string[]> | undefined,
): Record<string, unknown> {
    let sizeEdited = false;
    for (const [k, v] of Object.entries(patch ?? {})) {
        if (ACTOR_SIZE_KEYS.has(k)) sizeEdited = true;
        if (Array.isArray(v)) {
            const arr = v
                .map((x) => String(x ?? '').trim())
                .filter((x, i, a) => Boolean(x) && a.indexOf(x) === i);
            if (arr.length) bio[k] = arr;
            else delete bio[k];
        } else {
            const val = String(v ?? '').trim();
            if (val) bio[k] = val;
            else delete bio[k];
        }
    }
    // 编辑过结构化尺寸后必须清掉抓取原文 sizeRaw，否则主页优先渲染旧原文
    if (sizeEdited) delete bio.sizeRaw;
    return bio;
}

/**
 * 演员资料的**唯一表单入口**：新建与编辑是同一件事的两种初始状态（主人 2026-12-02："不要拆成两个功能"）。
 *
 * 改名语义与 `renameActor` 完全一致（旧名留成别名、撞别人的写法就拒绝）——这里不再各写一份判据。
 * bio 合并：patch 只覆盖提交的 key，**其余原样保留**（kana / romaji / aliasReadings 这些采集来的东西不动）。
 */
export function upsertActorProfile(input: ActorProfileInput): Promise<ActorProfileResult> {
    return withWriteTx((conn) => {
        const trimmed = (input.canonicalName || '').trim();
        const norm = normalizeActorName(trimmed);
        if (!trimmed || !norm) return { ok: false as const, reason: 'invalid' as const };

        const selfId = input.actorId || null;
        let self: { canonical_name: string; gender: string | null; bio_json: string | null; manual_fields_json: string | null } | undefined;
        if (selfId) {
            self = conn
                .prepare('SELECT canonical_name, gender, bio_json, manual_fields_json FROM actors WHERE actor_id = ?')
                .get(selfId) as { canonical_name: string; gender: string | null; bio_json: string | null; manual_fields_json: string | null } | undefined;
            if (!self) return { ok: false as const, reason: 'notfound' as const };
        }

        const readOwnerName = (ownerId: string) => {
            const owner = conn
                .prepare('SELECT canonical_name FROM actors WHERE actor_id = ?')
                .get(ownerId) as { canonical_name: string } | undefined;
            return owner?.canonical_name;
        };

        // ── 全部冲突校验前置到任何写 SQL 之前，防止部分写入（withWriteTx 仅抛异常才回滚） ──
        const byNorm = conn.prepare('SELECT actor_id FROM actor_aliases WHERE alias_norm = ?').get(norm) as
            | { actor_id: string }
            | undefined;
        const byName = conn
            .prepare('SELECT actor_id FROM actors WHERE canonical_name = ? AND actor_id <> ?')
            .get(trimmed, selfId ?? '') as { actor_id: string } | undefined;
        const nameOwnerId = [byNorm?.actor_id, byName?.actor_id].find((id) => id && id !== selfId);
        if (nameOwnerId) {
            return {
                ok: false as const,
                reason: 'taken' as const,
                takenBy: readOwnerName(nameOwnerId),
                conflictText: trimmed,
            };
        }

        const cleanAliases: string[] = [];
        const aliasNorms = new Set<string>();
        if (input.aliases !== undefined) {
            const findAliasOwner = conn.prepare('SELECT actor_id FROM actor_aliases WHERE alias_norm = ?');
            const findCanonOwner = conn.prepare('SELECT actor_id FROM actors WHERE canonical_name = ? AND actor_id <> ?');
            for (const raw of input.aliases) {
                const alias = raw.trim();
                const aNorm = normalizeActorName(alias);
                if (!aNorm || aNorm === norm) continue;
                const variants = [aNorm, normalizeActorName(toKanjiVariant(alias))].filter(
                    (v, idx, arr): v is string => Boolean(v) && arr.indexOf(v) === idx,
                );
                for (const v of variants) {
                    const row = findAliasOwner.get(v) as { actor_id: string } | undefined;
                    if (row && row.actor_id !== selfId) {
                        return {
                            ok: false as const,
                            reason: 'taken' as const,
                            takenBy: readOwnerName(row.actor_id),
                            conflictText: alias,
                        };
                    }
                    aliasNorms.add(v);
                }
                const canonRow = findCanonOwner.get(alias, selfId ?? '') as { actor_id: string } | undefined;
                if (canonRow) {
                    return {
                        ok: false as const,
                        reason: 'taken' as const,
                        takenBy: readOwnerName(canonRow.actor_id),
                        conflictText: alias,
                    };
                }
                cleanAliases.push(alias);
            }
        }

        const now = Date.now();

        if (selfId && self) {
            const gender =
                input.gender === 'female' || input.gender === 'male' || input.gender === 'unknown'
                    ? input.gender
                    : normalizeGender(self.gender);

            // bio 合并：patch 覆盖提交的 key（空串/空数组 = 清掉），其余原样保留
            let bio: Record<string, unknown> = {};
            if (self.bio_json) {
                try {
                    const parsed = JSON.parse(self.bio_json);
                    if (parsed && typeof parsed === 'object') bio = parsed as Record<string, unknown>;
                } catch { /* 坏了就当空，别让编辑入口打不开 */ }
            }
            applyActorBioPatch(bio, input.bio);

            const locked = parseManualFields(self.manual_fields_json);
            for (const key of Object.keys(input.bio ?? {})) {
                if (MANUAL_ACTOR_FIELDS_SET.has(key)) locked.add(key);
            }
            for (const u of input.unlock ?? []) {
                if (MANUAL_ACTOR_FIELDS_SET.has(u)) locked.delete(u);
            }
            const manualFieldsJson = locked.size ? JSON.stringify([...locked]) : null;

            conn.prepare('UPDATE actors SET canonical_name = ?, gender = ?, bio_json = ?, manual_fields_json = ?, updated_at = ? WHERE actor_id = ?')
                .run(trimmed, gender, JSON.stringify(bio), manualFieldsJson, now, selfId);

            const oldNorm = normalizeActorName(self.canonical_name);
            if (input.aliases !== undefined) {
                const keepNorms = new Set<string>([norm, ...aliasNorms]);
                if (oldNorm && oldNorm !== norm) keepNorms.add(oldNorm);
                const existing = conn
                    .prepare('SELECT alias_norm FROM actor_aliases WHERE actor_id = ?')
                    .all(selfId) as Array<{ alias_norm: string }>;
                // 保护 source='merge' 不被编辑资料误删（那是拆出合并演员的唯一账本）
                const delAlias = conn.prepare(
                    "DELETE FROM actor_aliases WHERE actor_id = ? AND alias_norm = ? AND source <> 'merge'",
                );
                for (const row of existing) {
                    if (!keepNorms.has(row.alias_norm)) delAlias.run(selfId, row.alias_norm);
                }
                for (const alias of cleanAliases) {
                    recordActorAliases(conn, selfId, alias, 'manual', now);
                }
            }

            if (oldNorm && oldNorm !== norm) {
                conn.prepare("INSERT OR IGNORE INTO actor_aliases (alias_norm, alias_raw, actor_id, source, created_at) VALUES (?, ?, ?, 'rename', ?)")
                    .run(oldNorm, self.canonical_name, selfId, now);
            }
            conn.prepare("INSERT OR IGNORE INTO actor_aliases (alias_norm, alias_raw, actor_id, source, created_at) VALUES (?, ?, ?, 'rename', ?)")
                .run(norm, trimmed, selfId, now);

            return { ok: true as const, actorId: selfId, canonicalName: trimmed, created: false as const };
        }

        // ── 新建 ──
        const gender = normalizeGender(input.gender);
        const bio = applyActorBioPatch({}, input.bio);
        const locked = new Set<string>();
        for (const key of Object.keys(input.bio ?? {})) {
            if (MANUAL_ACTOR_FIELDS_SET.has(key)) locked.add(key);
        }
        for (const u of input.unlock ?? []) {
            if (MANUAL_ACTOR_FIELDS_SET.has(u)) locked.delete(u);
        }
        const manualFieldsJson = locked.size ? JSON.stringify([...locked]) : null;
        const actorId = crypto.randomUUID();
        conn.prepare(`
            INSERT INTO actors (actor_id, canonical_name, gender, avatar_url, avatar_source, bio_json, manual_fields_json, updated_at)
            VALUES (?, ?, ?, ?, 'manual', ?, ?, ?)
        `).run(actorId, trimmed, gender, input.avatarUrl?.trim() || null, JSON.stringify(bio), manualFieldsJson, now);
        conn.prepare(
            "INSERT OR IGNORE INTO actor_aliases (alias_norm, alias_raw, actor_id, source, created_at) VALUES (?, ?, ?, 'manual', ?)",
        ).run(norm, trimmed, actorId, now);
        for (const alias of cleanAliases) {
            recordActorAliases(conn, actorId, alias, 'manual', now);
        }

        return { ok: true as const, actorId, canonicalName: trimmed, created: true as const };
    });
}

export type RenameActorResult =
    | { ok: true; canonicalName: string }
    | { ok: false; reason: 'invalid' | 'notfound' | 'taken'; takenBy?: string };

/**
 * 改演员主名。
 *
 * 三条判据：
 *   ① **旧名留成别名**（source='rename'）—— 站点下次还用旧写法时仍然认得是她；
 *   ② 新名也落一条别名 —— 与 `seedAliasMap` / 抓取侧同一口径（主名一定在别名表里）；
 *   ③ 写法已被别人占用就**拒绝**，并告诉他是谁 —— 同一写法不可能属于两个人，
 *      那种情况唯一正确的动作是「合并」，不是硬改。
 */
export function renameActor(actorId: string, name: string): Promise<RenameActorResult> {
    return withWriteTx((conn) => {
        const trimmed = name.trim();
        const norm = normalizeActorName(trimmed);
        if (!trimmed || !norm) return { ok: false as const, reason: 'invalid' as const };

        const self = conn
            .prepare('SELECT canonical_name FROM actors WHERE actor_id = ?')
            .get(actorId) as { canonical_name: string } | undefined;
        if (!self) return { ok: false as const, reason: 'notfound' as const };

        const byNorm = conn
            .prepare('SELECT actor_id FROM actor_aliases WHERE alias_norm = ?')
            .get(norm) as { actor_id: string } | undefined;
        const byName = conn
            .prepare('SELECT actor_id FROM actors WHERE canonical_name = ? AND actor_id <> ?')
            .get(trimmed, actorId) as { actor_id: string } | undefined;
        const ownerId = [byNorm?.actor_id, byName?.actor_id].find((id) => id && id !== actorId);
        if (ownerId) {
            const owner = conn
                .prepare('SELECT canonical_name FROM actors WHERE actor_id = ?')
                .get(ownerId) as { canonical_name: string } | undefined;
            return { ok: false as const, reason: 'taken' as const, takenBy: owner?.canonical_name };
        }

        const now = Date.now();
        conn.prepare('UPDATE actors SET canonical_name = ?, updated_at = ? WHERE actor_id = ?')
            .run(trimmed, now, actorId);

        const insertAlias = conn.prepare(
            "INSERT OR IGNORE INTO actor_aliases (alias_norm, alias_raw, actor_id, source, created_at) VALUES (?, ?, ?, 'rename', ?)",
        );
        const oldNorm = normalizeActorName(self.canonical_name);
        if (oldNorm && oldNorm !== norm) {
            insertAlias.run(oldNorm, self.canonical_name, actorId, now);
        }
        insertAlias.run(norm, trimmed, actorId, now);

        return { ok: true as const, canonicalName: trimmed };
    });
}

/**
 * 清空一部作品的**资料**（不是文件）。
 *
 * 四张表一起删：`works`（元数据）/ `work_actors`（演员关联）/ `work_tags`（类型）/
 * `scrape_hits`（抓取缓存）。
 *
 * ⚠️ **`scrape_hits` 必须一起删**：留着它，下次补资料 `readHit()` 会直接命中缓存、
 *    把旧 payload 原样返回，等于没清（这是"清完重抓还是老样子"的唯一原因）。
 * ⚠️ 位置**不存在于库**（2026-12-02 改从缓存派生）：清掉资料后，只要缓存里那个目录还在，
 *    位置自动就回来了 —— "清资料重抓"不再需要任何人为的保留动作。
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
    opts?: { hitSite?: string; payload?: unknown },
): Promise<void> {
    return withWriteTx((conn) => {
        const now = Date.now();
        const hitSite = opts?.hitSite || 'unknown';
        const payloadJson = opts?.payload !== undefined ? JSON.stringify(opts.payload) : null;
        conn.prepare(`
            INSERT INTO scrape_hits (
                work_key, field_kind, hit_site, cover_url, payload_json, tombstone, updated_at
            ) VALUES (?, ?, ?, NULL, ?, 1, ?)
            ON CONFLICT(work_key, field_kind) DO UPDATE SET
                hit_site = excluded.hit_site,
                cover_url = NULL,
                payload_json = excluded.payload_json,
                tombstone = 1,
                updated_at = excluded.updated_at
        `).run(workKey, fieldKind, hitSite, payloadJson, now);
    });
}

// ── 盘上封面来源账（供片库抓取识别抽帧封面） ──────────────────────────────────

export type CoverProvenanceSource = 'frame' | 'remote';

export interface CoverProvenanceRecord {
    serial: string;
    relPath: string;
    workKey: string | null;
    source: CoverProvenanceSource;
    sourceSite: string | null;
    fileSize: number | null;
    fileMtime: number | null;
    updatedAt: number;
}

export interface SaveCoverProvenanceInput {
    serial: string;
    relPath: string;
    workKey?: string | null;
    source: CoverProvenanceSource;
    sourceSite?: string | null;
    fileSize?: number | null;
    fileMtime?: number | null;
}

function normalizeProvenanceKey(serial: string, relPath: string): {
    serialNorm: string;
    relNorm: string;
    relLower: string;
} {
    const serialNorm = serial.trim().toUpperCase();
    const relNorm = relOfPath(relPath);
    return { serialNorm, relNorm, relLower: relNorm.toLowerCase() };
}

function mapCoverProvenanceRow(row: {
    serial: string;
    rel_path: string;
    work_key: string | null;
    source: string;
    source_site: string | null;
    file_size: number | null;
    file_mtime: number | null;
    updated_at: number;
}): CoverProvenanceRecord {
    return {
        serial: row.serial,
        relPath: row.rel_path,
        workKey: row.work_key,
        source: row.source === 'frame' ? 'frame' : 'remote',
        sourceSite: row.source_site,
        fileSize: row.file_size,
        fileMtime: row.file_mtime,
        updatedAt: row.updated_at,
    };
}

export function getCoverProvenance(serial: string, relPath: string): CoverProvenanceRecord | null {
    const { serialNorm, relLower } = normalizeProvenanceKey(serial, relPath);
    if (!serialNorm || !relLower) return null;
    const conn = getLibraryDb();
    const row = conn
        .prepare(`
            SELECT serial, rel_path, work_key, source, source_site, file_size, file_mtime, updated_at
            FROM cover_provenance
            WHERE serial = ? AND rel_path_lower = ?
        `)
        .get(serialNorm, relLower) as
        | {
              serial: string;
              rel_path: string;
              work_key: string | null;
              source: string;
              source_site: string | null;
              file_size: number | null;
              file_mtime: number | null;
              updated_at: number;
          }
        | undefined;
    return row ? mapCoverProvenanceRow(row) : null;
}

export function saveCoverProvenance(input: SaveCoverProvenanceInput): Promise<void> {
    const { serialNorm, relNorm, relLower } = normalizeProvenanceKey(input.serial, input.relPath);
    if (!serialNorm || !relLower) return Promise.resolve();
    return withWriteTx((conn) => {
        const now = Date.now();
        const workKey = input.workKey?.trim() || null;
        const sourceSite = input.sourceSite?.trim() || null;
        const fileSize =
            typeof input.fileSize === 'number' && Number.isFinite(input.fileSize)
                ? input.fileSize
                : null;
        const fileMtime =
            typeof input.fileMtime === 'number' && Number.isFinite(input.fileMtime)
                ? input.fileMtime
                : null;
        conn.prepare(`
            INSERT INTO cover_provenance (
                serial, rel_path_lower, rel_path, work_key, source, source_site, file_size, file_mtime, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(serial, rel_path_lower) DO UPDATE SET
                rel_path = excluded.rel_path,
                work_key = COALESCE(excluded.work_key, cover_provenance.work_key),
                source = excluded.source,
                source_site = excluded.source_site,
                file_size = excluded.file_size,
                file_mtime = excluded.file_mtime,
                updated_at = excluded.updated_at
        `).run(serialNorm, relLower, relNorm, workKey, input.source, sourceSite, fileSize, fileMtime, now);
    });
}

// ── minnano 演员资料写库 / 人工裁定 / 候选扫描 ────────────────────────────────

export interface LibraryActorProfileOverrideRow {
    actor_id: string;
    provider_id: string;
    manual_url: string | null;
    selected_minnano_id: string | null;
    search_word: string | null;
    note: string | null;
    deprecated: number;
    updated_at: number;
}

function mapOverrideRow(r: LibraryActorProfileOverrideRow): ActorProfileOverride {
    return {
        actorId: r.actor_id,
        providerId: r.provider_id,
        manualUrl: r.manual_url,
        selectedMinnanoId: r.selected_minnano_id,
        searchWord: r.search_word,
        note: r.note,
        deprecated: Number(r.deprecated) === 1,
        updatedAt: Number(r.updated_at),
    };
}

export function getActorProfileOverride(actorId: string, providerId = 'minnano'): ActorProfileOverride | null {
    const conn = getLibraryDb();
    const row = conn
        .prepare(
            'SELECT actor_id, provider_id, manual_url, selected_minnano_id, search_word, note, deprecated, updated_at FROM actor_profile_overrides WHERE actor_id = ? AND provider_id = ?',
        )
        .get(actorId, providerId) as LibraryActorProfileOverrideRow | undefined;
    return row ? mapOverrideRow(row) : null;
}

/**
 * 局部补丁语义更新 `actor_profile_overrides`：
 * - 仅更新本次显式传入的字段（如仅切换 deprecated 不抹掉 manualUrl / searchWord / selectedMinnanoId）；
 * - `clear: true` 整条删除；
 * - 写后清理该 actor 名下待处理墓碑（含 `ref_conflict`）。
 */
export function upsertActorProfileOverride(
    input: ActorProfileOverrideRequest,
): Promise<{ ok: true; override: ActorProfileOverride | null } | { ok: false; reason: 'notfound' | 'invalid'; message: string }> {
    const providerId = (input.providerId || 'minnano').trim() || 'minnano';
    if (!input.actorId) {
        return Promise.resolve({ ok: false, reason: 'invalid', message: '缺少 actorId' });
    }

    if (input.selectedMinnanoId !== undefined && input.selectedMinnanoId !== null && input.selectedMinnanoId !== '') {
        if (!/^\d+$/.test(input.selectedMinnanoId.trim())) {
            return Promise.resolve({ ok: false, reason: 'invalid', message: 'selectedMinnanoId 必须是纯数字' });
        }
    }
    let normalizedManualUrl: string | null | undefined = undefined;
    if (input.manualUrl !== undefined) {
        if (input.manualUrl === null || input.manualUrl.trim() === '') {
            normalizedManualUrl = null;
        } else {
            const validated = validateMinnanoManualUrl(input.manualUrl);
            if (!validated) {
                return Promise.resolve({ ok: false, reason: 'invalid', message: 'manualUrl 仅接受本站 actress<数字>.html 链接' });
            }
            normalizedManualUrl = validated;
        }
    }

    return withWriteTx((conn) => {
        const actor = conn.prepare('SELECT actor_id FROM actors WHERE actor_id = ?').get(input.actorId);
        if (!actor) {
            return { ok: false as const, reason: 'notfound' as const, message: '演员不存在' };
        }

        if (input.clear) {
            conn.prepare('DELETE FROM actor_profile_overrides WHERE actor_id = ? AND provider_id = ?').run(
                input.actorId,
                providerId,
            );
            conn.prepare("DELETE FROM scrape_hits WHERE work_key = ? AND field_kind = 'actor_bio' AND tombstone = 1").run(
                input.actorId,
            );
            return { ok: true as const, override: null };
        }

        const existing = conn
            .prepare(
                'SELECT actor_id, provider_id, manual_url, selected_minnano_id, search_word, note, deprecated, updated_at FROM actor_profile_overrides WHERE actor_id = ? AND provider_id = ?',
            )
            .get(input.actorId, providerId) as LibraryActorProfileOverrideRow | undefined;

        const manualUrl = normalizedManualUrl !== undefined ? normalizedManualUrl : (existing?.manual_url ?? null);
        const selectedMinnanoId =
            input.selectedMinnanoId !== undefined
                ? (input.selectedMinnanoId ? input.selectedMinnanoId.trim() : null)
                : (existing?.selected_minnano_id ?? null);
        const searchWord =
            input.searchWord !== undefined
                ? (input.searchWord ? input.searchWord.trim() : null)
                : (existing?.search_word ?? null);
        const note =
            input.note !== undefined
                ? (input.note ? input.note.trim() : null)
                : (existing?.note ?? null);
        const deprecated =
            input.deprecated !== undefined ? (input.deprecated ? 1 : 0) : (existing ? Number(existing.deprecated) : 0);
        const now = Date.now();

        conn.prepare(`
            INSERT INTO actor_profile_overrides (
                actor_id, provider_id, manual_url, selected_minnano_id, search_word, note, deprecated, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(actor_id, provider_id) DO UPDATE SET
                manual_url = excluded.manual_url,
                selected_minnano_id = excluded.selected_minnano_id,
                search_word = excluded.search_word,
                note = excluded.note,
                deprecated = excluded.deprecated,
                updated_at = excluded.updated_at
        `).run(input.actorId, providerId, manualUrl, selectedMinnanoId, searchWord, note, deprecated, now);

        conn.prepare("DELETE FROM scrape_hits WHERE work_key = ? AND field_kind = 'actor_bio' AND tombstone = 1").run(
            input.actorId,
        );

        return {
            ok: true as const,
            override: {
                actorId: input.actorId,
                providerId,
                manualUrl,
                selectedMinnanoId,
                searchWord,
                note,
                deprecated: deprecated === 1,
                updatedAt: now,
            },
        };
    });
}

export interface ApplyActorProfileInput {
    actorId: string;
    minnanoId: string;
    profile: MinnanoDetailProfile;
    providerId?: string;
}

export interface ApplyActorProfileResult {
    ok: boolean;
    refConflict?: boolean;
    occupiedByActorId?: string;
    filledCount: number;
    minnanoId: string;
    dupIds: string[];
    aliasConflicts: string[];
    conflicts: string[];
}

/**
 * minnano 演员资料唯一写库入口（每演员一独立事务）：
 * - 先校验 minnano_id 是否被其他演员占用；冲突则整条不写、标 ref_conflict 待人工；
 * - bio 非空覆盖空/旧值，跳过 `manual_fields_json` 锁定字段（尺寸任一项锁住时不重写 `sizeRaw`）；
 * - 写入 `actor_aliases(source='minnano')` 前按 `actors.canonical_name` + `actor_aliases` 归一防撞名。
 */
export function applyActorProfile(input: ApplyActorProfileInput): Promise<ApplyActorProfileResult> {
    const minnanoId = (input.minnanoId || '').trim();
    if (!/^\d+$/.test(minnanoId)) {
        return Promise.resolve({
            ok: false,
            filledCount: 0,
            minnanoId,
            dupIds: [],
            aliasConflicts: [],
            conflicts: ['invalid_minnano_id'],
        });
    }

    return withWriteTx((conn) => {
        const actor = conn
            .prepare('SELECT actor_id, canonical_name, bio_json, manual_fields_json FROM actors WHERE actor_id = ?')
            .get(input.actorId) as
            | { actor_id: string; canonical_name: string; bio_json: string | null; manual_fields_json: string | null }
            | undefined;

        if (!actor) {
            return {
                ok: false,
                filledCount: 0,
                minnanoId,
                dupIds: [],
                aliasConflicts: [],
                conflicts: ['actor_not_found'],
            };
        }

        // 1. actor_site_refs 冲突前置检验
        const existingRefOwner = conn
            .prepare("SELECT actor_id FROM actor_site_refs WHERE site_id = 'minnano' AND external_key = ?")
            .get(minnanoId) as { actor_id: string } | undefined;

        if (existingRefOwner && existingRefOwner.actor_id !== input.actorId) {
            const nowMs = Date.now();
            const payloadJson = JSON.stringify({
                reason: 'ref_conflict',
                minnanoId,
                occupiedByActorId: existingRefOwner.actor_id,
            });
            conn.prepare(`
                INSERT INTO scrape_hits (
                    work_key, field_kind, hit_site, cover_url, payload_json, tombstone, updated_at
                ) VALUES (?, 'actor_bio', 'minnano', NULL, ?, 1, ?)
                ON CONFLICT(work_key, field_kind) DO UPDATE SET
                    hit_site = excluded.hit_site,
                    cover_url = NULL,
                    payload_json = excluded.payload_json,
                    tombstone = 1,
                    updated_at = excluded.updated_at
            `).run(input.actorId, payloadJson, nowMs);
            return {
                ok: false,
                refConflict: true,
                occupiedByActorId: existingRefOwner.actor_id,
                filledCount: 0,
                minnanoId,
                dupIds: [],
                aliasConflicts: [],
                conflicts: ['ref_conflict'],
            };
        }

        // 替换本人旧的不同 minnano ref（保证一人最多一条 minnano ref）
        conn.prepare("DELETE FROM actor_site_refs WHERE site_id = 'minnano' AND actor_id = ? AND external_key != ?").run(
            input.actorId,
            minnanoId,
        );
        conn.prepare("INSERT OR IGNORE INTO actor_site_refs (site_id, external_key, actor_id) VALUES ('minnano', ?, ?)").run(
            minnanoId,
            input.actorId,
        );

        // 2. bio 合并（非空覆盖、空沿用旧、锁定保护）
        const bio = ((safeParseJson(actor.bio_json) as Record<string, unknown> | null) ?? {});
        const locked = parseManualFields(actor.manual_fields_json);
        const sizeLocked = [...ACTOR_SIZE_KEYS].some((k) => locked.has(k));

        let filledCount = 0;
        for (const k of BIO_KEYS) {
            const rawVal = (input.profile[k] || '').trim();
            const isEmpty = !rawVal || isPlaceholderValue(rawVal);
            if (!isEmpty) filledCount++;
            if (isEmpty) continue;
            if (locked.has(k)) continue;
            if (k === 'sizeRaw' && sizeLocked) continue;
            bio[k] = rawVal;
        }

        const displayFields = ['minnano_name', 'kana', 'romaji'] as const;
        for (const df of displayFields) {
            const v = (input.profile[df] || '').trim();
            if (v && !isPlaceholderValue(v)) bio[df] = v;
        }
        if (Array.isArray(input.profile.aliasReadings) && input.profile.aliasReadings.length > 0) {
            bio.aliasReadings = input.profile.aliasReadings;
        }
        if (!locked.has('tags') && Array.isArray(input.profile.tags) && input.profile.tags.length > 0) {
            bio.tags = input.profile.tags;
        }
        delete bio.minnano_id;
        bio._src = 'minnano';
        bio._at = Math.floor(Date.now() / 1000);

        const nowMs = Date.now();
        conn.prepare('UPDATE actors SET bio_json = ?, updated_at = ? WHERE actor_id = ?').run(
            JSON.stringify(bio),
            nowMs,
            input.actorId,
        );

        // 3. actor_aliases 写入（只写别名与与本地主名不同的站点主名；读音不进别名表）
        const occupied = new Set<string>();
        for (const row of conn
            .prepare('SELECT canonical_name FROM actors WHERE actor_id != ?')
            .all(input.actorId) as Array<{ canonical_name: string }>) {
            const n = normalizeActorName(row.canonical_name);
            if (n) occupied.add(n);
            const kn = normalizeActorName(toKanjiVariant(row.canonical_name));
            if (kn) occupied.add(kn);
        }
        for (const row of conn
            .prepare('SELECT alias_norm FROM actor_aliases WHERE actor_id != ?')
            .all(input.actorId) as Array<{ alias_norm: string }>) {
            if (row.alias_norm) occupied.add(row.alias_norm);
        }

        const aliasCandidates: string[] = [];
        for (const raw of input.profile.aliases ?? []) {
            const t = (raw || '').trim();
            if (t && !aliasCandidates.includes(t)) aliasCandidates.push(t);
        }
        const siteName = (input.profile.minnano_name || '').trim();
        if (siteName && normalizeActorName(siteName) !== normalizeActorName(actor.canonical_name)) {
            if (!aliasCandidates.includes(siteName)) aliasCandidates.push(siteName);
        }

        const aliasConflicts: string[] = [];
        for (const rawAlias of aliasCandidates) {
            const v1 = normalizeActorName(rawAlias);
            const v2 = normalizeActorName(toKanjiVariant(rawAlias));
            if ((v1 && occupied.has(v1)) || (v2 && occupied.has(v2))) {
                if (!aliasConflicts.includes(rawAlias)) aliasConflicts.push(rawAlias);
                continue;
            }
            recordActorAliases(conn, input.actorId, rawAlias, 'minnano', nowMs);
        }

        conn.prepare("DELETE FROM scrape_hits WHERE work_key = ? AND field_kind = 'actor_bio' AND tombstone = 1").run(
            input.actorId,
        );

        return {
            ok: true,
            refConflict: false,
            filledCount,
            minnanoId,
            dupIds: [],
            aliasConflicts,
            conflicts: [],
        };
    });
}

export function isActorOverrideUnconsumed(
    override: ActorProfileOverride | null | undefined,
    refMinnanoId: string | null,
    successHitUpdatedAt: number | null,
): boolean {
    if (!override || override.deprecated) return false;
    const clueId = override.selectedMinnanoId || extractMinnanoIdFromUrl(override.manualUrl);
    const hasClue = Boolean(clueId || override.searchWord);
    if (!hasClue) return false;

    const hasSuccess = Boolean(refMinnanoId || successHitUpdatedAt !== null);
    if (!hasSuccess) return true;
    if (clueId && clueId !== refMinnanoId) return true;
    return override.updatedAt > (successHitUpdatedAt ?? 0);
}

const MISSING_CHECK_FIELDS = ['birthday', 'bloodType', 'heightCm', 'bustCm', 'waistCm', 'hipCm', 'cup', 'birthplace', 'debutYear', 'agency', 'hobby', 'activeYears', 'sizeRaw', 'shoeSize', 'tags'] as const;

function computeMissingBioFields(bioJson: string | null): string[] {
    const bio = (safeParseJson(bioJson) as Record<string, unknown> | null) ?? {};
    const missing: string[] = [];
    for (const f of MISSING_CHECK_FIELDS) {
        const v = bio[f];
        if (f === 'tags') {
            if (!Array.isArray(v) || v.length === 0) missing.push(f);
        } else if (typeof v !== 'string' || !v.trim() || isPlaceholderValue(v)) {
            missing.push(f);
        }
    }
    return missing;
}

export interface ListActorProfileCandidatesOptions {
    includeHidden?: boolean;
    includeDone?: boolean;
    includeTombstone?: boolean;
    minWorks?: number;
    missingFields?: string[];
}

export function listActorProfileCandidates(
    opts: ListActorProfileCandidatesOptions = {},
): ActorProfileScanResponse {
    const conn = getLibraryDb();
    const minWorks = Math.max(0, opts.minWorks ?? 1);
    const includeHidden = Boolean(opts.includeHidden);
    const includeDone = Boolean(opts.includeDone);
    const includeTombstone = Boolean(opts.includeTombstone);
    const requiredMissing = (opts.missingFields ?? []).filter(Boolean);

    const rows = conn
        .prepare(`
            SELECT a.actor_id, a.canonical_name, a.gender, a.avatar_sig, a.avatar_skip, a.wall_hidden,
                   a.bio_json, COUNT(wa.work_key) AS work_count
            FROM actors a
            LEFT JOIN work_actors wa ON wa.actor_id = a.actor_id
            GROUP BY a.actor_id
            ORDER BY work_count DESC, a.canonical_name ASC
        `)
        .all() as Array<{
        actor_id: string;
        canonical_name: string;
        gender: string | null;
        avatar_sig: string | null;
        avatar_skip: number | null;
        wall_hidden: number | null;
        bio_json: string | null;
        work_count: number;
    }>;

    const aliasMap = new Map<string, string[]>();
    for (const a of conn
        .prepare('SELECT actor_id, alias_raw FROM actor_aliases ORDER BY created_at ASC')
        .all() as Array<{ actor_id: string; alias_raw: string }>) {
        const trimmed = (a.alias_raw || '').trim();
        if (!trimmed) continue;
        const list = aliasMap.get(a.actor_id) ?? [];
        if (!list.includes(trimmed)) list.push(trimmed);
        aliasMap.set(a.actor_id, list);
    }

    const refMap = new Map<string, string>();
    for (const r of conn
        .prepare("SELECT actor_id, external_key FROM actor_site_refs WHERE site_id = 'minnano'")
        .all() as Array<{ actor_id: string; external_key: string }>) {
        if (!refMap.has(r.actor_id)) refMap.set(r.actor_id, r.external_key);
    }

    const hitMap = new Map<string, { tombstone: number; payload_json: string | null; updated_at: number | null }>();
    for (const h of conn
        .prepare("SELECT work_key, tombstone, payload_json, updated_at FROM scrape_hits WHERE field_kind = 'actor_bio'")
        .all() as Array<{ work_key: string; tombstone: number; payload_json: string | null; updated_at: number | null }>) {
        hitMap.set(h.work_key, h);
    }

    const overrideMap = new Map<string, ActorProfileOverride>();
    for (const o of conn
        .prepare(
            "SELECT actor_id, provider_id, manual_url, selected_minnano_id, search_word, note, deprecated, updated_at FROM actor_profile_overrides WHERE provider_id = 'minnano'",
        )
        .all() as unknown as LibraryActorProfileOverrideRow[]) {
        overrideMap.set(o.actor_id, mapOverrideRow(o));
    }

    const counts: ActorProfileScanCounts = {
        pending: 0,
        done: 0,
        tombstone: 0,
        refConflict: 0,
        deprecated: 0,
        hidden: 0,
        male: 0,
        noWork: 0,
    };

    const candidates: ActorProfileScanCandidate[] = [];

    for (const r of rows) {
        const workCount = Number(r.work_count ?? 0);
        const onWall = isOnWall(r.gender, r.wall_hidden);
        const refId = refMap.get(r.actor_id) ?? null;
        const hit = hitMap.get(r.actor_id);
        const override = overrideMap.get(r.actor_id) ?? null;
        const payload = hit ? (safeParseJson(hit.payload_json) as { reason?: string } | null) : null;
        const successHitAt = hit && Number(hit.tombstone) === 0 ? (hit.updated_at ?? 0) : null;
        const unconsumedOverride = isActorOverrideUnconsumed(override, refId, successHitAt);

        let bucket: ActorProfileBucket;
        if (normalizeGender(r.gender) === 'male') {
            bucket = 'male';
        } else if (!onWall) {
            bucket = 'hidden';
        } else if (workCount < minWorks) {
            bucket = 'noWork';
        } else if (override?.deprecated) {
            bucket = 'deprecated';
        } else if (hit && Number(hit.tombstone) === 1 && payload?.reason === 'ref_conflict') {
            bucket = 'refConflict';
        } else if (hit && Number(hit.tombstone) === 1 && !unconsumedOverride) {
            bucket = 'tombstone';
        } else if ((refId || successHitAt !== null) && !unconsumedOverride) {
            bucket = 'done';
        } else {
            bucket = 'pending';
        }

        counts[bucket] += 1;

        let include = false;
        if (bucket === 'pending') include = true;
        else if (bucket === 'hidden' && includeHidden && workCount >= minWorks) include = true;
        else if (bucket === 'done' && includeDone) include = true;
        else if (bucket === 'tombstone' && includeTombstone) include = true;

        if (!include) continue;

        const missingFields = computeMissingBioFields(r.bio_json);
        if (requiredMissing.length > 0 && !requiredMissing.some((f) => missingFields.includes(f))) {
            continue;
        }

        const aliases = (aliasMap.get(r.actor_id) ?? []).filter(
            (al) => al !== r.canonical_name.trim(),
        );

        candidates.push({
            actorId: r.actor_id,
            canonicalName: r.canonical_name,
            aliases,
            workCount,
            onWall,
            minnanoId: refId,
            bucket,
            override,
            ...(bucket === 'tombstone'
                ? { tombstoneReason: payload?.reason === 'ambiguous' ? 'ambiguous' : 'not_found' }
                : {}),
            missingFields,
        });
    }

    return { candidates, counts };
}

export function listPendingActorProfiles(): ActorProfilePendingItem[] {
    const conn = getLibraryDb();
    const actorsMap = new Map<string, string>();
    for (const a of conn.prepare('SELECT actor_id, canonical_name FROM actors').all() as Array<{
        actor_id: string;
        canonical_name: string;
    }>) {
        actorsMap.set(a.actor_id, a.canonical_name);
    }

    const overrideMap = new Map<string, ActorProfileOverride>();
    for (const o of conn
        .prepare(
            "SELECT actor_id, provider_id, manual_url, selected_minnano_id, search_word, note, deprecated, updated_at FROM actor_profile_overrides WHERE provider_id = 'minnano'",
        )
        .all() as unknown as LibraryActorProfileOverrideRow[]) {
        overrideMap.set(o.actor_id, mapOverrideRow(o));
    }

    const refMap = new Map<string, string>();
    for (const r of conn
        .prepare("SELECT actor_id, external_key FROM actor_site_refs WHERE site_id = 'minnano'")
        .all() as Array<{ actor_id: string; external_key: string }>) {
        if (!refMap.has(r.actor_id)) refMap.set(r.actor_id, r.external_key);
    }

    const hits = conn
        .prepare("SELECT work_key, tombstone, payload_json, updated_at FROM scrape_hits WHERE field_kind = 'actor_bio'")
        .all() as Array<{ work_key: string; tombstone: number; payload_json: string | null; updated_at: number | null }>;

    const items: ActorProfilePendingItem[] = [];
    const seen = new Set<string>();

    for (const h of hits) {
        if (Number(h.tombstone) !== 1) continue;
        const canonicalName = actorsMap.get(h.work_key);
        if (!canonicalName) continue;
        const override = overrideMap.get(h.work_key) ?? null;
        if (override?.deprecated) continue;

        const payload = (safeParseJson(h.payload_json) as {
            reason?: string;
            subtype?: string;
            searchWord?: string;
            candidates?: ActorProfileCandidate[];
        } | null) ?? {};

        const reason: ActorProfilePendingItem['reason'] =
            payload.reason === 'ref_conflict'
                ? 'ref_conflict'
                : payload.reason === 'ambiguous'
                  ? 'ambiguous'
                  : 'not_found';

        seen.add(h.work_key);
        items.push({
            actorId: h.work_key,
            canonicalName,
            reason,
            subtype: payload.subtype ?? (reason === 'ref_conflict' ? 'ref_conflict' : null),
            searchWord: payload.searchWord ?? null,
            candidates: Array.isArray(payload.candidates) ? payload.candidates : [],
            override,
        });
    }

    const successHitMap = new Map<string, number>();
    for (const h of hits) {
        if (Number(h.tombstone) === 0) successHitMap.set(h.work_key, h.updated_at ?? 0);
    }

    for (const [actorId, override] of overrideMap.entries()) {
        if (seen.has(actorId) || override.deprecated) continue;
        const canonicalName = actorsMap.get(actorId);
        if (!canonicalName) continue;
        const refId = refMap.get(actorId) ?? null;
        const successAt = successHitMap.get(actorId) ?? null;
        if (!isActorOverrideUnconsumed(override, refId, successAt)) continue;
        items.push({
            actorId,
            canonicalName,
            reason: 'override',
            subtype: null,
            searchWord: override.searchWord,
            candidates: [],
            override,
        });
    }

    return items;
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
    /** 主人手改过的字段名（JSON 数组）。快照合并时取**并集**，谁改的都保住 */
    manual_fields_json: string | null;
}

export interface LibraryActorRow {
    actor_id: string;
    canonical_name: string;
    avatar_url: string | null;
    avatar_sig: string | null;
    avatar_source: string | null;
    bio_json: string | null;
    updated_at: number | null;
    /** 事实：站点给的性别。合并时"已知值优先"，别让兜底值 unknown 盖掉真值 */
    gender?: string | null;
    /** 裁定：抓不到头像，别再自动补 */
    avatar_skip?: number | null;
    /** 裁定：手动移出演员墙 */
    wall_hidden?: number | null;
    /** 主人手改过的资料字段名（JSON 数组） */
    manual_fields_json?: string | null;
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

export interface LibraryScrapeArchiveRow {
    work_key: string;
    provider_id: string;
    raw_json: string;
    durations_json: string | null;
    updated_at: number;
}

/** 解绑账：手动从一部片移除的演员（主人裁定，不可再生） */
export interface LibraryWorkActorExclusionRow {
    work_key: string;
    actor_id: string;
    created_at: number;
}

/** 合并账：合并搬走了什么（拆出时的唯一依据，不可再生）。`merge_id` 是自增主键，合并时让库自己生成 */
export interface LibraryActorMergeRow {
    merge_id?: number;
    to_actor_id: string;
    from_name: string;
    from_alias_norm: string;
    work_keys_json: string;
    alias_norms_json: string;
    created_at: number | null;
}

/** 用过的头像（换头像/合并时把旧的那张记下来，否则 sig 一丢线索就断） */
export interface LibraryActorAvatarCandidateRow {
    actor_id: string;
    sig: string;
    source: string | null;
    created_at: number | null;
}

export interface LibraryBackupSnapshot {
    works: LibraryWorkRow[];
    actors: LibraryActorRow[];
    actorAliases: LibraryActorAliasRow[];
    actorSiteRefs: LibraryActorSiteRefRow[];
    workActors: LibraryWorkActorRow[];
    scrapeHits: LibraryScrapeHitRow[];
    /**
     * 三张「账」，不是缓存：解绑 / 合并 / 旧头像。
     * 2026-12-04 补：之前它们不在快照里，换机后主人的裁定全丢（合并过的拆不开、解绑的会被重抓加回来）。
     */
    workActorExclusions: LibraryWorkActorExclusionRow[];
    actorMerges: LibraryActorMergeRow[];
    actorAvatarCandidates: LibraryActorAvatarCandidateRow[];
    actorProfileOverrides?: LibraryActorProfileOverrideRow[];
    scrapeArchives?: LibraryScrapeArchiveRow[];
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

/**
 * 收集 `actor_avatar_candidates` 里所有历史头像签名，供备份打包与孤儿清理保护使用。
 * 与 `collectActorAvatarSigs` 的区别：那份是**当前**用的头像，这份是**用过的**。
 * 备份时两者都要带上 —— 只导表不导字节，恢复后候选行会指向不存在的图。
 */
export function collectActorAvatarCandidateSigs(): Set<string> {
    const sigs = new Set<string>();
    try {
        const conn = getLibraryDb();
        const rows = conn.prepare('SELECT sig FROM actor_avatar_candidates').all() as Array<{ sig: string }>;
        for (const r of rows) {
            const norm = (r.sig || '').trim().toLowerCase();
            if (SIG_HEX_RE.test(norm)) {
                sigs.add(norm);
            }
        }
    } catch {
        // 领域库尚未初始化或不可用时返回空集
    }
    return sigs;
}

/**
 * 导出领域库全量逻辑快照（用于 .ffbak 备份）。
 *
 * ⚠️ 这里**一律 `SELECT *`**：包的结构要跟着表结构走，不能手写列清单。
 *    与其对称的另一半（`mergeLibrarySnapshot`）也是列驱动的 —— 两边任何一边手写，
 *    新增字段就会被静默丢弃（2026-12-04 实测：actors 加了 gender/avatar_skip/wall_hidden
 *    三列，导入端还写死 7 列，换机后 54 个已移出的演员全部回墙）。
 */
export interface ExportLibrarySnapshotOptions {
    includeScrapeArchives?: boolean;
}

export function exportLibrarySnapshot(opts?: ExportLibrarySnapshotOptions): LibraryBackupSnapshot {
    const conn = getLibraryDb();
    const includeScrapeArchives = opts?.includeScrapeArchives === true;
    return {
        works: conn.prepare('SELECT * FROM works').all() as unknown as LibraryWorkRow[],
        // 位置**不在快照里**：它从扫描缓存派生，不是"跨机器要同步的资料"（work_locations 表已删）。
        actors: conn.prepare('SELECT * FROM actors').all() as unknown as LibraryActorRow[],
        actorAliases: conn.prepare('SELECT * FROM actor_aliases').all() as unknown as LibraryActorAliasRow[],
        actorSiteRefs: conn.prepare('SELECT * FROM actor_site_refs').all() as unknown as LibraryActorSiteRefRow[],
        workActors: conn.prepare('SELECT * FROM work_actors').all() as unknown as LibraryWorkActorRow[],
        scrapeHits: conn.prepare('SELECT * FROM scrape_hits').all() as unknown as LibraryScrapeHitRow[],
        workActorExclusions: conn
            .prepare('SELECT * FROM work_actor_exclusions')
            .all() as unknown as LibraryWorkActorExclusionRow[],
        actorMerges: conn.prepare('SELECT * FROM actor_merges').all() as unknown as LibraryActorMergeRow[],
        actorAvatarCandidates: conn
            .prepare('SELECT * FROM actor_avatar_candidates')
            .all() as unknown as LibraryActorAvatarCandidateRow[],
        actorProfileOverrides: conn
            .prepare('SELECT * FROM actor_profile_overrides')
            .all() as unknown as LibraryActorProfileOverrideRow[],
        ...(includeScrapeArchives
            ? {
                  scrapeArchives: conn
                      .prepare('SELECT * FROM scrape_archives')
                      .all() as unknown as LibraryScrapeArchiveRow[],
              }
            : {}),
    };
}

/** 合并结果计数（供备份/还原的返回体与日志使用） */
export interface LibraryMergeResult {
    works: number;
    actors: number;
    aliases: number;
    workActors: number;
    hits: number;
    exclusions: number;
    merges: number;
    avatarCandidates: number;
    scrapeArchives: number;
}

/**
 * 增量合并领域库快照（不删除本地数据，保留 manual 来源与较新时间戳，跨机器对齐 actor_id）。
 *
 * ⚠️ 列清单**一律从 `PRAGMA table_info` 取**，不手写。手写就等于把"以后新增字段"写死成"以后一定会丢"。
 */
export function mergeLibrarySnapshot(incoming: LibraryBackupSnapshot): Promise<LibraryMergeResult> {
    if (!incoming || typeof incoming !== 'object') {
        return Promise.resolve({
            works: 0,
            actors: 0,
            aliases: 0,
            workActors: 0,
            hits: 0,
            exclusions: 0,
            merges: 0,
            avatarCandidates: 0,
            scrapeArchives: 0,
        });
    }

    return withWriteTx((conn) => {
        let worksCount = 0;
        let actorsCount = 0;
        let aliasesCount = 0;
        let workActorsCount = 0;
        let hitsCount = 0;
        let exclusionsCount = 0;
        let mergesCount = 0;
        let candidatesCount = 0;
        let scrapeArchivesCount = 0;

        type Stmt = ReturnType<DatabaseSync['prepare']>;

        /** 真实列名。**schema 是唯一真相源** —— 手写列清单必然漏掉后来新增的字段（2026-12-04 实测） */
        const tableColumns = (table: string): string[] =>
            (conn.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name);

        /**
         * 按"这一行实际带了哪些列"生成 INSERT / UPDATE，列组合不同就重新预备（缓存住）。
         * 列名只从 `tableColumns()` 来，不接受外部输入 ⇒ 不存在拼接注入。
         */
        const rowWriters = new Map<string, { insert: Stmt; update: Stmt | null }>();
        const rowWriter = (table: string, pk: string, cols: string[]) => {
            const cacheKey = `${table}|${cols.join(',')}`;
            const cached = rowWriters.get(cacheKey);
            if (cached) return cached;
            const nonPk = cols.filter((c) => c !== pk);
            const made: { insert: Stmt; update: Stmt | null } = {
                insert: conn.prepare(
                    `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
                ),
                update: nonPk.length
                    ? conn.prepare(
                          `UPDATE ${table} SET ${nonPk.map((c) => `${c} = ?`).join(', ')} WHERE ${pk} = ?`,
                      )
                    : null,
            };
            rowWriters.set(cacheKey, made);
            return made;
        };

        /** 把快照里的任意值收窄成 SQLite 能绑的类型（JSON 里只会出现这几种） */
        const toSqlValue = (v: unknown): string | number | bigint | null => {
            if (v === undefined || v === null) return null;
            if (typeof v === 'string' || typeof v === 'number' || typeof v === 'bigint') return v;
            if (typeof v === 'boolean') return v ? 1 : 0;
            return JSON.stringify(v);
        };

        /**
         * `works` 的字段合并策略。默认"包里较新就用包里的、否则保留本地非空值"；
         * 只有两个字段有额外语义，单独列出 —— 新增字段会自动走默认，**不会再被漏掉**。
         */
        const mergeWorkColumn = (col: string, cur: unknown, inc: unknown, incomingNewer: boolean): unknown => {
            switch (col) {
                case 'created_at': {
                    // 谁先建的就按谁，别让一次恢复把作品年龄刷成今天
                    if (cur != null && inc != null) return Math.min(Number(cur), Number(inc));
                    return cur ?? inc;
                }
                case 'manual_fields_json':
                    // 两台机器各自手改过不同字段 ⇒ 取并集，谁改的都保住
                    return unionManualFields(cur as string | null, inc as string | null);
                default:
                    return incomingNewer ? (inc ?? cur) : (cur ?? inc);
            }
        };

        /**
         * `actors` 的字段合并策略。三列有专属语义：
         * - `gender`：**事实**。unknown 是"还没识别"，不是结论 ⇒ 已知值永远压过 unknown。
         * - `avatar_skip` / `wall_hidden`：**主人的裁定**，语义是累积（标过就是标过）⇒ 取并集。
         *   用本地值覆盖包里的值会丢掉换机前的标；反过来用包里的 0 抹掉本地的 1 更糟。
         * ⚠️ 以后再加"裁定类"布尔列，必须加到下面这两个 case 里，否则恢复时会被包里的 0 抹掉。
         */
        const mergeActorColumn = (
            col: string,
            cur: unknown,
            inc: unknown,
            incomingNewer: boolean,
            existingRow?: Record<string, unknown>,
        ): unknown => {
            switch (col) {
                case 'gender': {
                    const known = (v: unknown): boolean => typeof v === 'string' && v !== '' && v !== 'unknown';
                    if (known(inc) && !known(cur)) return inc;
                    if (known(cur) && !known(inc)) return cur;
                    return incomingNewer ? (inc ?? cur) : (cur ?? inc);
                }
                case 'avatar_skip':
                case 'wall_hidden':
                    return Math.max(Number(cur) || 0, Number(inc) || 0);
                case 'manual_fields_json':
                    return unionManualFields(cur as string | null, inc as string | null);
                case 'bio_json': {
                    if (!incomingNewer) return cur ?? inc;
                    if (!inc) return cur;
                    if (!cur) return inc;
                    const localLocked = parseManualFields(existingRow?.manual_fields_json as string | null | undefined);
                    if (localLocked.size === 0) return inc;
                    const curBio = (safeParseJson(cur as string) as Record<string, unknown> | null) ?? {};
                    const incBio = { ...((safeParseJson(inc as string) as Record<string, unknown> | null) ?? {}) };
                    for (const key of localLocked) {
                        if (key in curBio) incBio[key] = curBio[key];
                        else delete incBio[key];
                    }
                    if ([...ACTOR_SIZE_KEYS].some((k) => localLocked.has(k))) {
                        if ('sizeRaw' in curBio) incBio.sizeRaw = curBio.sizeRaw;
                        else delete incBio.sizeRaw;
                    }
                    return JSON.stringify(incBio);
                }
                case 'canonical_name':
                    return incomingNewer && inc ? inc : (cur ?? inc);
                default:
                    return incomingNewer ? (inc ?? cur) : (cur ?? inc);
            }
        };

        const workColumns = tableColumns('works');
        const actorColumns = tableColumns('actors');

        // 1. 合并 works
        const findWorkStmt = conn.prepare('SELECT * FROM works WHERE work_key = ?');
        const touchedWorks = new Set<string>();

        for (const w of Array.isArray(incoming.works) ? incoming.works : []) {
            if (!w?.work_key) continue;
            const row = w as unknown as Record<string, unknown>;
            const present = workColumns.filter((c) => row[c] !== undefined);
            const existing = findWorkStmt.get(w.work_key) as unknown as Record<string, unknown> | undefined;
            if (!existing) {
                const cols = present.includes('work_key') ? present : ['work_key', ...present];
                rowWriter('works', 'work_key', cols).insert.run(...cols.map((c) => toSqlValue(row[c])));
            } else {
                const incomingNewer = ((row.meta_updated_at as number) ?? 0) > ((existing.meta_updated_at as number) ?? 0);
                const cols = present.filter((c) => c !== 'work_key');
                const writer = rowWriter('works', 'work_key', present);
                if (writer.update && cols.length) {
                    writer.update.run(
                        ...cols.map((c) => toSqlValue(mergeWorkColumn(c, existing[c], row[c], incomingNewer))),
                        w.work_key,
                    );
                }
            }
            worksCount += 1;
            touchedWorks.add(w.work_key);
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

        // 2. `incoming.workLocations` **忽略**（2026-12-02）：位置从缓存派生，跨机器带位置的
        //    老快照在这里被丢弃，而不是写进一张已不存在的表。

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

        const actorIdMap = new Map<string, string>();
        /** 本次合并中新建出来的 localId，用于「名字兜底别命中自己刚插的那条」 */
        const insertedThisRun = new Set<string>();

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
                /**
                 * ⚠️ 名字兜底的**本意是认出本地早就存在的同一个人**（种子表、之前抓过的），
                 * 不是把"名字恰好相同的两条"并成一条 —— 库里有两条 `???`（抓取失败的占位名），
                 * 按名兜底会把两个不同的人合成一条，作品归属跟着错乱（2026-12-04 实测 476→475）。
                 * 判据：命中的那条如果是**本次刚插进来的**，说明它来自另一条快照记录，必须新建。
                 */
                if (localId && insertedThisRun.has(localId)) {
                    localId = undefined;
                }
            }

            const row = a as unknown as Record<string, unknown>;
            const present = actorColumns.filter((c) => row[c] !== undefined);

            if (localId) {
                actorIdMap.set(a.actor_id, localId);
                const existing = findActorByIdStmt.get(localId) as unknown as Record<string, unknown> | undefined;
                if (existing) {
                    const incomingNewer = ((row.updated_at as number) ?? 0) > ((existing.updated_at as number) ?? 0);
                    const cols = present.filter((c) => c !== 'actor_id');
                    const writer = rowWriter('actors', 'actor_id', present);
                    if (writer.update && cols.length) {
                        writer.update.run(
                            ...cols.map((c) => toSqlValue(mergeActorColumn(c, existing[c], row[c], incomingNewer, existing))),
                            localId,
                        );
                    }
                }
            } else {
                // `canonical_name` 是 NOT NULL 且无默认值：坏包缺这一列时兜一个占位，别让整次合并回滚
                const cols = present.includes('canonical_name') ? present : [...present, 'canonical_name'];
                rowWriter('actors', 'actor_id', cols).insert.run(
                    ...cols.map((c) => toSqlValue(c === 'canonical_name' ? row[c] || 'Unknown' : row[c])),
                );
                actorIdMap.set(a.actor_id, a.actor_id);
                insertedThisRun.add(a.actor_id);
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

        // 5. 合并 actor_site_refs（保证同一演员最多保留一条 minnano ref）
        const insertSiteRefRowStmt = conn.prepare(
            'INSERT OR IGNORE INTO actor_site_refs (site_id, external_key, actor_id) VALUES (?, ?, ?)',
        );
        const findMinnanoRefByActorStmt = conn.prepare(
            "SELECT 1 AS x FROM actor_site_refs WHERE site_id = 'minnano' AND actor_id = ?",
        );
        for (const ref of Array.isArray(incoming.actorSiteRefs) ? incoming.actorSiteRefs : []) {
            if (!ref?.site_id || !ref?.external_key || !ref?.actor_id) continue;
            const targetActorId = actorIdMap.get(ref.actor_id) ?? ref.actor_id;
            if (!findActorByIdStmt.get(targetActorId)) continue;
            if (ref.site_id === 'minnano' && findMinnanoRefByActorStmt.get(targetActorId)) continue;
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
            let targetKey = h.work_key;
            if (h.field_kind === 'actor_bio') {
                const mapped = actorIdMap.get(h.work_key);
                if (!mapped) continue;
                targetKey = mapped;
            }
            const existing = findHitStmt.get(targetKey, h.field_kind) as { updated_at: number | null } | undefined;
            if (!existing) {
                insertHitStmt.run(
                    targetKey,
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
                    targetKey,
                    h.field_kind,
                );
                hitsCount += 1;
            }
        }

        // 7.5 合并 actor_profile_overrides（按 actorIdMap 重映射，按 updated_at 取较新）
        const findOverrideStmt = conn.prepare(
            'SELECT updated_at FROM actor_profile_overrides WHERE actor_id = ? AND provider_id = ?',
        );
        const upsertOverrideStmt = conn.prepare(`
            INSERT INTO actor_profile_overrides (
                actor_id, provider_id, manual_url, selected_minnano_id, search_word, note, deprecated, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(actor_id, provider_id) DO UPDATE SET
                manual_url = excluded.manual_url,
                selected_minnano_id = excluded.selected_minnano_id,
                search_word = excluded.search_word,
                note = excluded.note,
                deprecated = excluded.deprecated,
                updated_at = excluded.updated_at
        `);
        for (const o of Array.isArray(incoming.actorProfileOverrides) ? incoming.actorProfileOverrides : []) {
            if (!o?.actor_id || !o?.provider_id) continue;
            const targetActorId = actorIdMap.get(o.actor_id) ?? o.actor_id;
            if (!findActorByIdStmt.get(targetActorId)) continue;
            const existing = findOverrideStmt.get(targetActorId, o.provider_id) as { updated_at: number } | undefined;
            if (!existing || Number(o.updated_at ?? 0) > Number(existing.updated_at ?? 0)) {
                upsertOverrideStmt.run(
                    targetActorId,
                    o.provider_id,
                    o.manual_url ?? null,
                    o.selected_minnano_id ?? null,
                    o.search_word ?? null,
                    o.note ?? null,
                    o.deprecated ? 1 : 0,
                    Number(o.updated_at ?? Date.now()),
                );
            }
        }

        // 8. 解绑账：主人的裁定（"这个人不该在这部片里"）。只增不删 —— 本地已有的解绑不被包里的绑定抹掉。
        const insertExclusionStmt = conn.prepare(
            'INSERT OR IGNORE INTO work_actor_exclusions (work_key, actor_id, created_at) VALUES (?, ?, ?)',
        );
        for (const ex of Array.isArray(incoming.workActorExclusions) ? incoming.workActorExclusions : []) {
            if (!ex?.work_key || !ex?.actor_id) continue;
            const targetActorId = actorIdMap.get(ex.actor_id) ?? ex.actor_id;
            if (!findActorByIdStmt.get(targetActorId)) continue;
            const res = insertExclusionStmt.run(ex.work_key, targetActorId, ex.created_at ?? Date.now());
            if (Number(res.changes) > 0) exclusionsCount += 1;
        }

        // 9. 合并账：拆出时唯一的依据。`merge_id` 是自增主键 ⇒ 不搬主键，按 (目标人, 来源别名, 时间) 查重。
        const findMergeStmt = conn.prepare(
            'SELECT 1 AS hit FROM actor_merges WHERE to_actor_id = ? AND from_alias_norm = ? AND created_at IS ?',
        );
        const insertMergeStmt = conn.prepare(`
            INSERT INTO actor_merges (to_actor_id, from_name, from_alias_norm, work_keys_json, alias_norms_json, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
        `);
        for (const m of Array.isArray(incoming.actorMerges) ? incoming.actorMerges : []) {
            if (!m?.to_actor_id || !m?.from_alias_norm) continue;
            const targetActorId = actorIdMap.get(m.to_actor_id) ?? m.to_actor_id;
            if (!findActorByIdStmt.get(targetActorId)) continue;
            if (findMergeStmt.get(targetActorId, m.from_alias_norm, m.created_at ?? null)) continue;
            insertMergeStmt.run(
                targetActorId,
                m.from_name || m.from_alias_norm,
                m.from_alias_norm,
                m.work_keys_json || '[]',
                m.alias_norms_json || '[]',
                m.created_at ?? null,
            );
            mergesCount += 1;
        }

        // 10. 旧头像线索：sig 已在包里带了字节（`collectActorAvatarCandidateSigs`），这里只补行。
        const insertCandidateStmt = conn.prepare(
            'INSERT OR IGNORE INTO actor_avatar_candidates (actor_id, sig, source, created_at) VALUES (?, ?, ?, ?)',
        );
        for (const c of Array.isArray(incoming.actorAvatarCandidates) ? incoming.actorAvatarCandidates : []) {
            if (!c?.actor_id || !c?.sig) continue;
            const targetActorId = actorIdMap.get(c.actor_id) ?? c.actor_id;
            if (!findActorByIdStmt.get(targetActorId)) continue;
            const res = insertCandidateStmt.run(targetActorId, c.sig, c.source ?? null, c.created_at ?? null);
            if (Number(res.changes) > 0) candidatesCount += 1;
        }

        // 11. 抓取原生归档：只要备份包带了 scrapeArchives 一律解析并按 updated_at 取较新；minnano 维度按 actorIdMap 重映射
        const findArchiveStmt = conn.prepare(
            'SELECT updated_at FROM scrape_archives WHERE work_key = ? AND provider_id = ?',
        );
        const upsertArchiveStmt = conn.prepare(`
            INSERT INTO scrape_archives (work_key, provider_id, raw_json, durations_json, updated_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(work_key, provider_id) DO UPDATE SET
                raw_json = excluded.raw_json,
                durations_json = excluded.durations_json,
                updated_at = excluded.updated_at
        `);
        for (const a of Array.isArray(incoming.scrapeArchives) ? incoming.scrapeArchives : []) {
            if (!a?.work_key || !a?.provider_id || typeof a.raw_json !== 'string') continue;
            let targetKey = a.work_key;
            if (a.provider_id === 'minnano') {
                targetKey = actorIdMap.get(a.work_key) ?? a.work_key;
                if (!findActorByIdStmt.get(targetKey)) continue;
            }
            const existing = findArchiveStmt.get(targetKey, a.provider_id) as { updated_at: number | null } | undefined;
            const incomingUpdatedAt = Number(a.updated_at ?? 0);
            if (!existing || incomingUpdatedAt > Number(existing.updated_at ?? 0)) {
                upsertArchiveStmt.run(
                    targetKey,
                    a.provider_id,
                    a.raw_json,
                    a.durations_json ?? null,
                    incomingUpdatedAt || Date.now(),
                );
                scrapeArchivesCount += 1;
            }
        }

        return {
            works: worksCount,
            actors: actorsCount,
            aliases: aliasesCount,
            workActors: workActorsCount,
            hits: hitsCount,
            exclusions: exclusionsCount,
            merges: mergesCount,
            avatarCandidates: candidatesCount,
            scrapeArchives: scrapeArchivesCount,
        };
    });
}
