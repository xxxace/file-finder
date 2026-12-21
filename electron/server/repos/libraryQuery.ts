/**
 * 领域库 · 多维聚合检索与字典（`POST /library/works/query` · `POST /library/actors/query` · `GET /library/facets`）
 *
 * 架构不变量：
 * 1. **严禁在 SQLite SQL 中调用 `json_extract(bio_json, ...)`**：任意一行脏 JSON 会导致整条 SQL 抛错，
 *    且老记录可能只有 `sizeRaw` 字符串而无结构化数值键。身材解析统一在服务端内存 via `parseActorBodyMetrics`。
 * 2. **两段式媒体水合**：Stage 1 只查有序 `work_key` 与标量列 + 按 `onlineOnly` 过滤得到 `total`；
 *    Stage 2 仅对 `[offset, offset + limit]` 当前切片批量加载演员、标签、位置并调 `resolveWorkMediaFromCache`。
 * 3. **单值与多值维度口径**：`tags` / `actors` 支持组内 `all (AND)` / `any (OR)`；
 *    `years` / `studios` / `series` / `directors` 组内固定 OR。
 */
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type {
    ActorBodyFilter,
    ActorSummaryRow,
    LibraryActorsQueryRequest,
    LibraryActorsQueryResponse,
    LibraryFacetActorOption,
    LibraryFacetsResponse,
    LibraryFilterState,
    LibraryFilterTagOption,
    LibraryFilterTextOption,
    LibraryNumericBounds,
    LibrarySortMode,
    LibraryWorkActorChip,
    LibraryWorkItem,
    LibraryWorksQueryRequest,
    LibraryWorksQueryResponse,
    NumericRange,
    WorkLocationRow,
} from '../../../shared/contracts';
import { getTagTaxonomy, normalizeTagName } from '../assistant/lib/tagTaxonomy';
import { locationsForMany } from '../services/locationIndex';
import { locationPath, resolveWorkMediaFromCache } from '../services/workMedia';
import { getLibraryDb } from './libraryDb';
import type { ActorGender, WorkLocationRecord } from './libraryRepo';

export interface ActorBodyMetrics {
    heightCm: number | null;
    bustCm: number | null;
    waistCm: number | null;
    hipCm: number | null;
    cup: string | null;
}

export type AvatarThumbResolver = (sig: string | null | undefined) => string | null;

function toHalfWidthAscii(raw: string): string {
    let out = '';
    for (let i = 0; i < raw.length; i++) {
        const code = raw.charCodeAt(i);
        if (code >= 0xff01 && code <= 0xff5e) {
            out += String.fromCharCode(code - 0xfee0);
        } else if (code === 0x3000) {
            out += ' ';
        } else {
            out += raw[i];
        }
    }
    return out;
}

function parsePositiveIntMetric(val: unknown): number | null {
    if (typeof val === 'number') {
        return Number.isFinite(val) && val > 0 ? Math.round(val) : null;
    }
    if (typeof val === 'string') {
        const norm = toHalfWidthAscii(val).trim();
        const m = /(\d+(?:\.\d+)?)/.exec(norm);
        if (!m) return null;
        const n = Number(m[1]);
        return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
    }
    return null;
}

function normalizeCup(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    const norm = toHalfWidthAscii(raw)
        .trim()
        .replace(/(?:カップ|罩杯|cup)$/i, '')
        .trim()
        .toUpperCase();
    return /^[A-Z]{1,3}$/.test(norm) ? norm : null;
}

function parseSizeRaw(raw: string): ActorBodyMetrics {
    const text = toHalfWidthAscii(raw);
    const heightMatch = /(?:^|[\s/|;,])T\s*[:：]?\s*(\d{2,3})\b|\b(\d{2,3})\s*cm\b/i.exec(text);
    const bustMatch = /(?:^|[\s/|;,])B\s*[:：]?\s*(\d{2,3})\b/i.exec(text);
    const waistMatch = /(?:^|[\s/|;,])W\s*[:：]?\s*(\d{2,3})\b/i.exec(text);
    const hipMatch = /(?:^|[\s/|;,])H\s*[:：]?\s*(\d{2,3})\b/i.exec(text);

    const cupMatch =
        /[(（]\s*([A-Za-z]{1,3})\s*(?:カップ|罩杯|cup)?\s*[)）]/i.exec(text)
        ?? /([A-Za-z]{1,3})\s*(?:カップ|罩杯)/i.exec(text)
        ?? /(?:cup|罩杯)\s*[:：]?\s*([A-Za-z]{1,3})\b/i.exec(text);

    return {
        heightCm: parsePositiveIntMetric(heightMatch?.[1] ?? heightMatch?.[2] ?? null),
        bustCm: parsePositiveIntMetric(bustMatch?.[1] ?? null),
        waistCm: parsePositiveIntMetric(waistMatch?.[1] ?? null),
        hipCm: parsePositiveIntMetric(hipMatch?.[1] ?? null),
        cup: cupMatch ? normalizeCup(cupMatch[1]) : null,
    };
}

/**
 * 纯内存解析 `actors.bio_json`（含 `sizeRaw` 正则兜底与全半角罩杯归一）。
 * 任意坏 JSON 或异常字段一律安全降级为 null，不抛出异常。
 */
export function parseActorBodyMetrics(bioJson: string | null): ActorBodyMetrics {
    const empty: ActorBodyMetrics = { heightCm: null, bustCm: null, waistCm: null, hipCm: null, cup: null };
    if (!bioJson || typeof bioJson !== 'string') return empty;
    let obj: Record<string, unknown>;
    try {
        const parsed = JSON.parse(bioJson);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return empty;
        obj = parsed as Record<string, unknown>;
    } catch {
        return empty;
    }

    const fallback = typeof obj.sizeRaw === 'string' && obj.sizeRaw.trim()
        ? parseSizeRaw(obj.sizeRaw)
        : empty;

    return {
        heightCm: parsePositiveIntMetric(obj.heightCm) ?? fallback.heightCm,
        bustCm: parsePositiveIntMetric(obj.bustCm) ?? fallback.bustCm,
        waistCm: parsePositiveIntMetric(obj.waistCm) ?? fallback.waistCm,
        hipCm: parsePositiveIntMetric(obj.hipCm) ?? fallback.hipCm,
        cup: normalizeCup(obj.cup) ?? fallback.cup,
    };
}

function hasRange(r?: NumericRange): boolean {
    return r !== undefined && (r.min !== undefined || r.max !== undefined);
}

function hasActiveActorBodyFilter(body?: ActorBodyFilter): boolean {
    if (!body) return false;
    return (
        (body.cups?.length ?? 0) > 0
        || hasRange(body.heightCm)
        || hasRange(body.bustCm)
        || hasRange(body.waistCm)
        || hasRange(body.hipCm)
    );
}

function matchesRange(val: number | null, r?: NumericRange): boolean {
    if (!hasRange(r)) return true;
    if (val === null) return false;
    if (r!.min !== undefined && val < r!.min) return false;
    if (r!.max !== undefined && val > r!.max) return false;
    return true;
}

export function matchesActorBody(metrics: ActorBodyMetrics, body?: ActorBodyFilter): boolean {
    if (!body) return true;
    if (body.cups && body.cups.length > 0) {
        const allowed = new Set(
            body.cups.map(normalizeCup).filter((c): c is string => c !== null),
        );
        if (allowed.size > 0 && (!metrics.cup || !allowed.has(metrics.cup))) return false;
    }
    return (
        matchesRange(metrics.heightCm, body.heightCm)
        && matchesRange(metrics.bustCm, body.bustCm)
        && matchesRange(metrics.waistCm, body.waistCm)
        && matchesRange(metrics.hipCm, body.hipCm)
    );
}

function uniqueStrings(list: string[] | undefined): string[] {
    if (!Array.isArray(list) || list.length === 0) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of list) {
        const s = typeof raw === 'string' ? raw.trim() : '';
        if (s && !seen.has(s)) {
            seen.add(s);
            out.push(s);
        }
    }
    return out;
}

function escapeSqlLike(input: string): string {
    return input.replace(/[\\%_]/g, (m) => `\\${m}`);
}

const MAX_SEARCH_TOKENS = 6;
const ALIAS_STAT_TAIL_RE = /(?:Male|Female|男優|女優)?[,\s]*\d+\s*(?:movie\(s\)|部影片)\s*$/i;
const ALIAS_PAREN_RE = /[（(]([^（）()]*)[）)]/g;
const ALIAS_NOISE_PAREN_RE = /(?:[A-Za-z0-9\s/]|動画|着エロ|本名|物産|東京熱|女優|男優|ソープ|デリヘル|退店|学園|店)/;
const ALIAS_NOISE_TEXT_RE = /[「」『』""“”！!？?…~〜]/;
const ALIAS_GENDER_ONLY_RE = /^(?:Male|Female|男優|女優)$/i;
const ALIAS_PUNCT_ONLY_RE = /^[\s?？!！.。,，\-_/]+$/;
const ASCII_ALPHA_ONLY_RE = /^[A-Za-z]+$/;
const COMPACT_CODE_RE = /^[A-Za-z0-9]+$/;

/**
 * 清洗并拆分用于检索的演员别名，剥离抓取残留的统计尾缀、风俗店注释与片名长句；
 * 形如 `Hitomi（田中瞳）` 的简短纯人名括号会被拆成独立别名保留。
 * ⚠️ 只用于检索索引与过滤脱敏，绝不改写数据库原表。
 */
function sanitizeAliasesForSearch(raw: string): string[] {
    let text = toHalfWidthAscii(raw).trim();
    if (!text) return [];

    text = text.replace(ALIAS_STAT_TAIL_RE, '').trim();
    const keptParens: string[] = [];

    // 跑两轮以覆盖嵌套括号（如 `（ホテルヘルス ...（退店） / ）`）
    for (let pass = 0; pass < 2; pass++) {
        text = text.replace(ALIAS_PAREN_RE, (_, inner: string) => {
            const candidate = inner.trim();
            if (
                candidate
                && candidate.length <= 10
                && !ALIAS_NOISE_PAREN_RE.test(candidate)
                && !ALIAS_NOISE_TEXT_RE.test(candidate)
                && !ALIAS_PUNCT_ONLY_RE.test(candidate)
            ) {
                keptParens.push(candidate);
            }
            return ' ';
        });
    }

    const rawParts = [...text.split(/[,，、/]+/), ...keptParens];
    const out: string[] = [];
    const seen = new Set<string>();

    const pushClean = (candidate: string) => {
        const s = candidate.trim();
        if (!s || s.length > 24) return;
        if (/\d/.test(s)) return;
        if (ALIAS_NOISE_TEXT_RE.test(s) || ALIAS_GENDER_ONLY_RE.test(s) || ALIAS_PUNCT_ONLY_RE.test(s)) return;
        const key = s.toLowerCase();
        if (!seen.has(key)) {
            seen.add(key);
            out.push(s);
        }
    };

    for (const rawPart of rawParts) {
        const part = rawPart.trim();
        if (!part || /\d/.test(part) || ALIAS_NOISE_TEXT_RE.test(part) || part.length > 24) continue;
        // 含非 ASCII 字符且带空白多为多名字拼接（如 `可愛まゆ かわいまゆ`），按空白拆成独立词条；
        // 纯 ASCII 罗马音（如 `Aina Nanjo`）保留完整词组。
        if (/[^\x00-\x7F]/.test(part) && /\s/.test(part)) {
            for (const sub of part.split(/\s+/)) {
                pushClean(sub);
            }
        } else {
            pushClean(part);
        }
    }

    return out;
}

function parseSearchTokens(rawQuery: string | undefined): string[] {
    const norm = toHalfWidthAscii(rawQuery ?? '').trim();
    if (!norm) return [];
    const out: string[] = [];
    const seen = new Set<string>();
    for (const part of norm.split(/\s+/)) {
        if (!part) continue;
        const key = part.toLowerCase();
        if (!seen.has(key)) {
            seen.add(key);
            out.push(part);
            if (out.length >= MAX_SEARCH_TOKENS) break;
        }
    }
    return out;
}

function readDbChanges(conn: DatabaseSync): number {
    const row = conn.prepare('SELECT total_changes() AS n').get() as { n?: number } | undefined;
    return typeof row?.n === 'number' ? row.n : -1;
}

interface ActorSearchEntry {
    actorId: string;
    nameLower: string;
    aliasesLower: string[];
}

interface ActorSearchCache {
    conn: DatabaseSync;
    changes: number;
    entries: ActorSearchEntry[];
    entryById: Map<string, ActorSearchEntry>;
    sanitizedAliasesByActor: Map<string, string[]>;
}

let actorSearchCache: ActorSearchCache | null = null;

function getActorSearchCache(conn: DatabaseSync): ActorSearchCache {
    const changes = readDbChanges(conn);
    if (actorSearchCache && actorSearchCache.conn === conn && actorSearchCache.changes === changes) {
        return actorSearchCache;
    }

    const actors = conn
        .prepare('SELECT actor_id, canonical_name FROM actors')
        .all() as Array<{ actor_id: string; canonical_name: string }>;
    const aliasRows = conn
        .prepare('SELECT actor_id, alias_raw FROM actor_aliases ORDER BY created_at ASC')
        .all() as Array<{ actor_id: string; alias_raw: string }>;

    const sanitizedAliasesByActor = new Map<string, string[]>();
    const seenByActor = new Map<string, Set<string>>();
    for (const ar of aliasRows) {
        const list = sanitizedAliasesByActor.get(ar.actor_id) ?? [];
        let seen = seenByActor.get(ar.actor_id);
        if (!seen) {
            seen = new Set<string>();
            seenByActor.set(ar.actor_id, seen);
        }
        for (const clean of sanitizeAliasesForSearch(ar.alias_raw)) {
            const key = clean.toLowerCase();
            if (!seen.has(key)) {
                seen.add(key);
                list.push(clean);
            }
        }
        sanitizedAliasesByActor.set(ar.actor_id, list);
    }

    const entries: ActorSearchEntry[] = [];
    const entryById = new Map<string, ActorSearchEntry>();
    for (const a of actors) {
        const aliases = sanitizedAliasesByActor.get(a.actor_id) ?? [];
        const entry: ActorSearchEntry = {
            actorId: a.actor_id,
            nameLower: toHalfWidthAscii(a.canonical_name).trim().toLowerCase(),
            aliasesLower: aliases.map((s) => s.toLowerCase()),
        };
        entries.push(entry);
        entryById.set(a.actor_id, entry);
    }

    actorSearchCache = { conn, changes, entries, entryById, sanitizedAliasesByActor };
    return actorSearchCache;
}

function matchesActorEntry(entry: ActorSearchEntry, tokenLower: string, skipAlias: boolean): boolean {
    if (entry.nameLower.includes(tokenLower)) return true;
    return !skipAlias && entry.aliasesLower.some((a) => a.includes(tokenLower));
}

function matchActorIdsForToken(
    entries: ActorSearchEntry[],
    token: string,
    extraPinyinIds: string[],
): string[] {
    const tokenLower = token.toLowerCase();
    const skipAlias = /\d/.test(token);
    const seen = new Set<string>();
    const out: string[] = [];
    for (const entry of entries) {
        if (matchesActorEntry(entry, tokenLower, skipAlias)) {
            seen.add(entry.actorId);
            out.push(entry.actorId);
        }
    }
    for (const id of extraPinyinIds) {
        if (!seen.has(id)) {
            seen.add(id);
            out.push(id);
        }
    }
    return out;
}

/**
 * 双口径解析标签：支持传 `tag_key`、展示 `tags.name`、或原始别名（经 `tag_aliases` 与 `tagTaxonomy` 归一）。
 */
function resolveTagKeys(conn: DatabaseSync, rawValues: string[]): string[] {
    const cleaned = uniqueStrings(rawValues);
    if (cleaned.length === 0) return [];
    const taxonomy = getTagTaxonomy();
    const findTagStmt = conn.prepare('SELECT tag_key FROM tags WHERE tag_key = ? OR name = ? LIMIT 1');
    const findAliasStmt = conn.prepare('SELECT tag_key FROM tag_aliases WHERE alias_norm = ? LIMIT 1');

    const seen = new Set<string>();
    const out: string[] = [];
    for (const v of cleaned) {
        const direct = findTagStmt.get(v, v) as { tag_key: string } | undefined;
        let resolved = direct?.tag_key;
        if (!resolved) {
            const norm = normalizeTagName(v);
            if (norm) {
                const aliasHit = findAliasStmt.get(norm) as { tag_key: string } | undefined;
                resolved = aliasHit?.tag_key;
            }
        }
        if (!resolved) {
            const taxKey = taxonomy.keyOf(v);
            resolved = taxKey || v;
        }
        if (resolved && !seen.has(resolved)) {
            seen.add(resolved);
            out.push(resolved);
        }
    }
    return out;
}

function normalizeGender(raw: string | null | undefined): ActorGender {
    return raw === 'female' || raw === 'male' ? raw : 'unknown';
}

function isOnWall(gender: string | null | undefined, wallHidden: number | null | undefined): boolean {
    return normalizeGender(gender) !== 'male' && Number(wallHidden) === 0;
}

function matchingActorIdsByBody(conn: DatabaseSync, body: ActorBodyFilter): string[] {
    const rows = conn.prepare('SELECT actor_id, bio_json FROM actors').all() as Array<{
        actor_id: string;
        bio_json: string | null;
    }>;
    const out: string[] = [];
    for (const r of rows) {
        if (matchesActorBody(parseActorBodyMetrics(r.bio_json), body)) {
            out.push(r.actor_id);
        }
    }
    return out;
}

interface WorkRowRaw {
    work_key: string;
    title: string | null;
    release_date: string | null;
    duration: string | null;
    director: string | null;
    studio: string | null;
    series: string | null;
    created_at: number | null;
}

function orderByClause(sort: LibrarySortMode = 'release_desc'): string {
    switch (sort) {
        case 'release_asc':
            return "ORDER BY (w.release_date IS NULL OR w.release_date = '') ASC, w.release_date ASC, w.work_key ASC";
        case 'created_desc':
            return 'ORDER BY (w.created_at IS NULL) ASC, w.created_at DESC, w.work_key ASC';
        case 'work_key_asc':
            return 'ORDER BY w.work_key ASC';
        case 'release_desc':
        default:
            return "ORDER BY (w.release_date IS NULL OR w.release_date = '') ASC, w.release_date DESC, w.work_key ASC";
    }
}

function buildWorkFilterWhere(
    conn: DatabaseSync,
    filter: LibraryFilterState | undefined,
    includeKeyword: boolean,
): { clauses: string[]; params: SQLInputValue[]; impossible: boolean } {
    const clauses: string[] = [];
    const params: SQLInputValue[] = [];
    if (!filter) return { clauses, params, impossible: false };

    if (includeKeyword) {
        const tokens = parseSearchTokens(filter.q);
        const rawPinyinIds = uniqueStrings(filter.pinyinActorIds);
        // 拼音首字母只可能是纯 ASCII 字母且仅针对单关键词生效，避免含数字或脏别名穿透
        const allowPinyin = tokens.length === 0 || (tokens.length === 1 && ASCII_ALPHA_ONLY_RE.test(tokens[0]));
        const allowedPinyinIds = allowPinyin ? rawPinyinIds : [];

        if (tokens.length > 0) {
            const { entries } = getActorSearchCache(conn);
            const usePinyin = tokens.length === 1 ? allowedPinyinIds : [];
            for (const token of tokens) {
                const orParts: string[] = [];
                const pattern = `%${escapeSqlLike(token)}%`;
                orParts.push("w.work_key LIKE ? ESCAPE '\\'");
                params.push(pattern);

                const compactToken = token.replace(/[-_]+/g, '');
                if (compactToken.length >= 2 && COMPACT_CODE_RE.test(compactToken)) {
                    orParts.push(
                        "REPLACE(REPLACE(REPLACE(UPPER(w.work_key), '-', ''), '_', ''), ' ', '') LIKE ? ESCAPE '\\'",
                    );
                    params.push(`%${escapeSqlLike(compactToken.toUpperCase())}%`);
                }

                orParts.push("w.title LIKE ? ESCAPE '\\'");
                params.push(pattern);

                const matchedActorIds = matchActorIdsForToken(entries, token, usePinyin);
                if (matchedActorIds.length > 0) {
                    orParts.push(`
                        EXISTS (
                            SELECT 1 FROM work_actors wa
                            WHERE wa.work_key = w.work_key
                              AND wa.actor_id IN (SELECT value FROM json_each(?))
                        )
                    `);
                    params.push(JSON.stringify(matchedActorIds));
                }

                clauses.push(`(${orParts.join(' OR ')})`);
            }
        } else if (allowedPinyinIds.length > 0) {
            clauses.push(`
                EXISTS (
                    SELECT 1 FROM work_actors wa
                    WHERE wa.work_key = w.work_key
                      AND wa.actor_id IN (SELECT value FROM json_each(?))
                )
            `);
            params.push(JSON.stringify(allowedPinyinIds));
        }
    }

    if (filter.tags && filter.tags.values.length > 0) {
        const tagKeys = resolveTagKeys(conn, filter.tags.values);
        if (tagKeys.length > 0) {
            if (filter.tags.mode === 'all') {
                clauses.push(`
                    w.work_key IN (
                        SELECT wt.work_key FROM work_tags wt
                        WHERE wt.tag_key IN (SELECT value FROM json_each(?))
                        GROUP BY wt.work_key
                        HAVING COUNT(DISTINCT wt.tag_key) = ?
                    )
                `);
                params.push(JSON.stringify(tagKeys), tagKeys.length);
            } else {
                clauses.push(`
                    EXISTS (
                        SELECT 1 FROM work_tags wt
                        WHERE wt.work_key = w.work_key
                          AND wt.tag_key IN (SELECT value FROM json_each(?))
                    )
                `);
                params.push(JSON.stringify(tagKeys));
            }
        }
    }

    if (filter.actors && filter.actors.values.length > 0) {
        const actorIds = uniqueStrings(filter.actors.values);
        if (actorIds.length > 0) {
            if (filter.actors.mode === 'all') {
                clauses.push(`
                    w.work_key IN (
                        SELECT wa.work_key FROM work_actors wa
                        WHERE wa.actor_id IN (SELECT value FROM json_each(?))
                        GROUP BY wa.work_key
                        HAVING COUNT(DISTINCT wa.actor_id) = ?
                    )
                `);
                params.push(JSON.stringify(actorIds), actorIds.length);
            } else {
                clauses.push(`
                    EXISTS (
                        SELECT 1 FROM work_actors wa
                        WHERE wa.work_key = w.work_key
                          AND wa.actor_id IN (SELECT value FROM json_each(?))
                    )
                `);
                params.push(JSON.stringify(actorIds));
            }
        }
    }

    const years = uniqueStrings(filter.years);
    if (years.length > 0) {
        const validYears = years.filter((y) => /^\d{4}$/.test(y));
        if (validYears.length === years.length) {
            // 范围谓词可直接命中 idx_works_release_date；端点取 YYYY..YYYY+1 以同时兼容 '2024' 与 '2024-01-01'
            const yearClauses = validYears.map(() => '(w.release_date >= ? AND w.release_date < ?)');
            clauses.push(`(${yearClauses.join(' OR ')})`);
            for (const y of validYears) {
                params.push(y, String(Number(y) + 1).padStart(4, '0'));
            }
        } else {
            clauses.push('substr(w.release_date, 1, 4) IN (SELECT value FROM json_each(?))');
            params.push(JSON.stringify(years));
        }
    }

    const studios = uniqueStrings(filter.studios);
    if (studios.length > 0) {
        clauses.push('w.studio IN (SELECT value FROM json_each(?))');
        params.push(JSON.stringify(studios));
    }

    const series = uniqueStrings(filter.series);
    if (series.length > 0) {
        clauses.push('w.series IN (SELECT value FROM json_each(?))');
        params.push(JSON.stringify(series));
    }

    const directors = uniqueStrings(filter.directors);
    if (directors.length > 0) {
        clauses.push('w.director IN (SELECT value FROM json_each(?))');
        params.push(JSON.stringify(directors));
    }

    if (hasActiveActorBodyFilter(filter.actorBody)) {
        const bodyActorIds = matchingActorIdsByBody(conn, filter.actorBody!);
        if (bodyActorIds.length === 0) return { clauses, params, impossible: true };
        clauses.push(`
            EXISTS (
                SELECT 1 FROM work_actors wa
                WHERE wa.work_key = w.work_key
                  AND wa.actor_id IN (SELECT value FROM json_each(?))
            )
        `);
        params.push(JSON.stringify(bodyActorIds));
    }

    if (filter.missingActorsOnly) {
        clauses.push('NOT EXISTS (SELECT 1 FROM work_actors wa WHERE wa.work_key = w.work_key)');
    }

    return { clauses, params, impossible: false };
}

function stage1MatchedWorks(
    conn: DatabaseSync,
    filter: LibraryFilterState | undefined,
    sort: LibrarySortMode,
    roots: Map<string, string>,
    includeKeyword: boolean,
): { rows: WorkRowRaw[]; cachedLocations: Map<string, WorkLocationRecord[]> | null } {
    const { clauses, params, impossible } = buildWorkFilterWhere(conn, filter, includeKeyword);
    if (impossible) return { rows: [], cachedLocations: null };

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const sql = `
        SELECT w.work_key, w.title, w.release_date, w.duration, w.director, w.studio, w.series, w.created_at
        FROM works w
        ${whereSql}
        ${orderByClause(sort)}
    `;
    const rows = conn.prepare(sql).all(...params) as unknown as WorkRowRaw[];
    if (!filter?.onlineOnly || rows.length === 0) {
        return { rows, cachedLocations: null };
    }

    const locs = locationsForMany(rows.map((r) => r.work_key));
    const filtered = rows.filter((r) => {
        const list = locs.get(r.work_key) ?? [];
        return list.some((l) => roots.has(l.serial.toUpperCase()));
    });
    return { rows: filtered, cachedLocations: locs };
}

interface Stage1CacheEntry {
    cacheKey: string;
    conn: DatabaseSync;
    changes: number;
    rootsKey: string;
    onlineOnly: boolean;
    cachedAt: number;
    result: { rows: WorkRowRaw[]; cachedLocations: Map<string, WorkLocationRecord[]> | null };
}

const STAGE1_CACHE_LIMIT = 6;
const ONLINE_STAGE1_TTL_MS = 2000;
const stage1Cache = new Map<string, Stage1CacheEntry>();

function getOrRunStage1(
    conn: DatabaseSync,
    filter: LibraryFilterState | undefined,
    sort: LibrarySortMode,
    roots: Map<string, string>,
): { rows: WorkRowRaw[]; cachedLocations: Map<string, WorkLocationRecord[]> | null } {
    const changes = readDbChanges(conn);
    const onlineOnly = Boolean(filter?.onlineOnly);
    const rootsKey = onlineOnly
        ? Array.from(roots.entries())
            .sort((a, b) => a[0].localeCompare(b[0]))
            .map(([k, v]) => `${k}=${v}`)
            .join('|')
        : '';
    const cacheKey = `${sort}::${JSON.stringify(filter ?? null)}`;

    const hit = stage1Cache.get(cacheKey);
    if (
        hit
        && hit.conn === conn
        && hit.changes === changes
        && (!onlineOnly || (hit.rootsKey === rootsKey && Date.now() - hit.cachedAt < ONLINE_STAGE1_TTL_MS))
    ) {
        stage1Cache.delete(cacheKey);
        stage1Cache.set(cacheKey, hit);
        return hit.result;
    }

    const result = stage1MatchedWorks(conn, filter, sort, roots, true);
    if (hit && hit.conn !== conn) {
        stage1Cache.clear();
    }
    stage1Cache.delete(cacheKey);
    stage1Cache.set(cacheKey, {
        cacheKey,
        conn,
        changes,
        rootsKey,
        onlineOnly,
        cachedAt: Date.now(),
        result,
    });
    if (stage1Cache.size > STAGE1_CACHE_LIMIT) {
        const oldest = stage1Cache.keys().next().value;
        if (oldest !== undefined) stage1Cache.delete(oldest);
    }
    return result;
}

/**
 * 作品多维查询：Stage 1 过滤排序算出全量 `total`（同库版本多页切片复用有序结果），
 * Stage 2 仅对分页切片水合封面、播放路径、演员与标签。
 */
export async function queryLibraryWorks(
    req: LibraryWorksQueryRequest,
    opts: {
        roots: Map<string, string>;
        labels: Map<string, string>;
        avatarThumbOf: AvatarThumbResolver;
    },
): Promise<LibraryWorksQueryResponse> {
    const conn = getLibraryDb();
    const sort: LibrarySortMode = req.sort ?? 'release_desc';
    const offset = Math.max(0, Math.floor(Number(req.offset) || 0));
    const limit = Math.min(500, Math.max(1, Math.floor(Number(req.limit) || 200)));

    const { rows: matched, cachedLocations } = getOrRunStage1(conn, req.filter, sort, opts.roots);
    const total = matched.length;
    const slice = matched.slice(offset, offset + limit);
    if (slice.length === 0) {
        return { items: [], total, offset, limit };
    }

    const sliceKeys = slice.map((r) => r.work_key);
    const sliceKeysJson = JSON.stringify(sliceKeys);

    const actorRows = conn
        .prepare(`
            SELECT wa.work_key, a.actor_id, a.canonical_name, a.gender, a.avatar_sig
            FROM work_actors wa
            JOIN actors a ON a.actor_id = wa.actor_id
            WHERE wa.work_key IN (SELECT value FROM json_each(?))
            ORDER BY wa.work_key ASC, wa.role_order ASC, a.canonical_name ASC
        `)
        .all(sliceKeysJson) as Array<{
        work_key: string;
        actor_id: string;
        canonical_name: string;
        gender: string | null;
        avatar_sig: string | null;
    }>;

    const actorsByWork = new Map<string, LibraryWorkActorChip[]>();
    for (const ar of actorRows) {
        const list = actorsByWork.get(ar.work_key) ?? [];
        list.push({
            actorId: ar.actor_id,
            canonicalName: ar.canonical_name,
            gender: normalizeGender(ar.gender),
            avatarThumb: opts.avatarThumbOf(ar.avatar_sig),
        });
        actorsByWork.set(ar.work_key, list);
    }

    const tagRows = conn
        .prepare(`
            SELECT wt.work_key, t.name
            FROM work_tags wt
            JOIN tags t ON t.tag_key = wt.tag_key
            WHERE wt.work_key IN (SELECT value FROM json_each(?))
            ORDER BY wt.work_key ASC, wt.sort_order ASC
        `)
        .all(sliceKeysJson) as Array<{ work_key: string; name: string }>;

    const tagsByWork = new Map<string, string[]>();
    for (const tr of tagRows) {
        const list = tagsByWork.get(tr.work_key) ?? [];
        list.push(tr.name);
        tagsByWork.set(tr.work_key, list);
    }

    const locations = cachedLocations ?? locationsForMany(sliceKeys);
    const mediaMap = await resolveWorkMediaFromCache(sliceKeys, locations, opts.roots);

    const items: LibraryWorkItem[] = slice.map((w) => {
        const rawLocs = locations.get(w.work_key) ?? [];
        const wiredLocs: WorkLocationRow[] = rawLocs.map((l) => {
            const locRes = locationPath(l, opts.roots);
            return {
                serial: l.serial,
                relPath: l.relPath,
                kind: l.kind,
                label: opts.labels.get(l.serial.toUpperCase()) ?? null,
                path: locRes.path,
                online: locRes.online,
            };
        });
        const media = mediaMap.get(w.work_key);
        return {
            workKey: w.work_key,
            title: w.title,
            releaseDate: w.release_date,
            duration: w.duration,
            director: w.director,
            studio: w.studio,
            series: w.series,
            tags: tagsByWork.get(w.work_key) ?? [],
            actors: actorsByWork.get(w.work_key) ?? [],
            coverThumb: media?.coverThumb ?? null,
            coverPreview: media?.coverPreview ?? null,
            playPath: media?.playPath ?? null,
            online: wiredLocs.some((l) => l.online),
            locations: wiredLocs,
        };
    });

    return { items, total, offset, limit };
}

function hasWorkDimensionFilter(filter?: LibraryFilterState): boolean {
    if (!filter) return false;
    return (
        (filter.tags?.values.length ?? 0) > 0
        || (filter.actors?.values.length ?? 0) > 0
        || (filter.years?.length ?? 0) > 0
        || (filter.studios?.length ?? 0) > 0
        || (filter.series?.length ?? 0) > 0
        || (filter.directors?.length ?? 0) > 0
        || Boolean(filter.onlineOnly)
        || Boolean(filter.missingActorsOnly)
    );
}

/**
 * 演员多维查询：支持 `scope`（墙/已移出）、`q` / `pinyinActorIds`、自身身材条件，以及作品维度反查。
 */
export function queryLibraryActors(
    req: LibraryActorsQueryRequest,
    opts: {
        roots: Map<string, string>;
        avatarThumbOf: AvatarThumbResolver;
    },
): LibraryActorsQueryResponse {
    const conn = getLibraryDb();
    const scope = req.scope === 'hidden' ? 'hidden' : 'wall';
    const filter = req.filter;

    let workMatchedActorSet: Set<string> | null = null;
    if (hasWorkDimensionFilter(filter)) {
        const { rows: matchedWorks } = stage1MatchedWorks(
            conn,
            filter,
            'work_key_asc',
            opts.roots,
            false,
        );
        if (matchedWorks.length === 0) {
            return { actors: [], total: 0 };
        }
        const workKeysJson = JSON.stringify(matchedWorks.map((w) => w.work_key));
        const waRows = conn
            .prepare('SELECT DISTINCT actor_id FROM work_actors WHERE work_key IN (SELECT value FROM json_each(?))')
            .all(workKeysJson) as Array<{ actor_id: string }>;
        workMatchedActorSet = new Set(waRows.map((r) => r.actor_id));
        if (workMatchedActorSet.size === 0) {
            return { actors: [], total: 0 };
        }
    }

    const actorRows = conn
        .prepare(`
            SELECT a.actor_id, a.canonical_name, a.gender, a.avatar_url, a.avatar_sig, a.avatar_source,
                   a.avatar_skip, a.wall_hidden, a.bio_json, a.updated_at,
                   COUNT(wa.work_key) AS work_count
            FROM actors a
            LEFT JOIN work_actors wa ON wa.actor_id = a.actor_id
            GROUP BY a.actor_id
            ORDER BY work_count DESC, a.canonical_name ASC
        `)
        .all() as Array<{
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
        work_count: number;
    }>;

    const { entryById, sanitizedAliasesByActor } = getActorSearchCache(conn);
    const tokens = parseSearchTokens(filter?.q);
    const rawPinyinIds = uniqueStrings(filter?.pinyinActorIds);
    const allowPinyin = tokens.length === 0 || (tokens.length === 1 && ASCII_ALPHA_ONLY_RE.test(tokens[0]));
    const pinyinSet = new Set(allowPinyin ? rawPinyinIds : []);
    const checkBody = hasActiveActorBodyFilter(filter?.actorBody);

    const out: ActorSummaryRow[] = [];
    for (const r of actorRows) {
        const onWall = isOnWall(r.gender, r.wall_hidden);
        if (scope === 'wall' ? !onWall : onWall) continue;
        if (workMatchedActorSet && !workMatchedActorSet.has(r.actor_id)) continue;

        const aliases = sanitizedAliasesByActor.get(r.actor_id) ?? [];
        if (tokens.length > 0) {
            const entry = entryById.get(r.actor_id) ?? {
                actorId: r.actor_id,
                nameLower: toHalfWidthAscii(r.canonical_name).trim().toLowerCase(),
                aliasesLower: aliases.map((s) => s.toLowerCase()),
            };
            const allMatched = tokens.every((token) => {
                const hit = matchesActorEntry(entry, token.toLowerCase(), /\d/.test(token));
                if (hit) return true;
                return tokens.length === 1 && pinyinSet.has(r.actor_id);
            });
            if (!allMatched) continue;
        } else if (pinyinSet.size > 0 && !pinyinSet.has(r.actor_id)) {
            continue;
        }

        if (checkBody && !matchesActorBody(parseActorBodyMetrics(r.bio_json), filter?.actorBody)) {
            continue;
        }

        out.push({
            actorId: r.actor_id,
            canonicalName: r.canonical_name,
            gender: normalizeGender(r.gender),
            avatarUrl: r.avatar_url,
            avatarSig: r.avatar_sig,
            avatarSource: r.avatar_source,
            avatarSkip: Number(r.avatar_skip) === 1,
            onWall,
            updatedAt: r.updated_at,
            workCount: Number(r.work_count ?? 0),
            aliasRaw: aliases,
            avatarThumb: opts.avatarThumbOf(r.avatar_sig),
        });
    }

    return { actors: out, total: out.length };
}

function updateNumericBounds(bounds: LibraryNumericBounds, value: number | null): void {
    if (value === null) return;
    if (bounds.min === null || value < bounds.min) bounds.min = value;
    if (bounds.max === null || value > bounds.max) bounds.max = value;
}

/**
 * 聚合侧栏筛选字典（演员、标签、年份、厂商、系列、导演、罩杯与身高/三围边界）。
 */
export function getLibraryFacets(avatarThumbOf: AvatarThumbResolver): LibraryFacetsResponse {
    const conn = getLibraryDb();

    const actorRows = conn
        .prepare(`
            SELECT a.actor_id, a.canonical_name, a.avatar_sig, a.bio_json, COUNT(wa.work_key) AS work_count
            FROM actors a
            LEFT JOIN work_actors wa ON wa.actor_id = a.actor_id
            GROUP BY a.actor_id
            ORDER BY work_count DESC, a.canonical_name ASC
        `)
        .all() as Array<{
        actor_id: string;
        canonical_name: string;
        avatar_sig: string | null;
        bio_json: string | null;
        work_count: number;
    }>;

    const { sanitizedAliasesByActor } = getActorSearchCache(conn);

    const cupCounts = new Map<string, number>();
    const ranges: LibraryFacetsResponse['ranges'] = {
        heightCm: { min: null, max: null },
        bustCm: { min: null, max: null },
        waistCm: { min: null, max: null },
        hipCm: { min: null, max: null },
    };

    const actors: LibraryFacetActorOption[] = actorRows.map((r) => {
        const m = parseActorBodyMetrics(r.bio_json);
        if (m.cup) cupCounts.set(m.cup, (cupCounts.get(m.cup) ?? 0) + 1);
        updateNumericBounds(ranges.heightCm, m.heightCm);
        updateNumericBounds(ranges.bustCm, m.bustCm);
        updateNumericBounds(ranges.waistCm, m.waistCm);
        updateNumericBounds(ranges.hipCm, m.hipCm);

        return {
            actorId: r.actor_id,
            canonicalName: r.canonical_name,
            aliasRaw: sanitizedAliasesByActor.get(r.actor_id) ?? [],
            workCount: Number(r.work_count ?? 0),
            avatarThumb: avatarThumbOf(r.avatar_sig),
        };
    });

    const tags = (
        conn
            .prepare(`
                SELECT t.tag_key, t.name, COUNT(DISTINCT wt.work_key) AS cnt
                FROM tags t
                JOIN work_tags wt ON wt.tag_key = t.tag_key
                GROUP BY t.tag_key
                ORDER BY cnt DESC, t.name ASC
            `)
            .all() as Array<{ tag_key: string; name: string; cnt: number }>
    ).map<LibraryFilterTagOption>((r) => ({
        key: r.tag_key,
        label: r.name,
        count: Number(r.cnt),
    }));

    const years = (
        conn
            .prepare(`
                SELECT substr(release_date, 1, 4) AS v, COUNT(*) AS cnt
                FROM works
                WHERE release_date IS NOT NULL
                  AND length(release_date) >= 4
                  AND substr(release_date, 1, 4) GLOB '[0-9][0-9][0-9][0-9]'
                GROUP BY v
                ORDER BY v DESC
            `)
            .all() as Array<{ v: string; cnt: number }>
    ).map<LibraryFilterTextOption>((r) => ({ value: r.v, count: Number(r.cnt) }));

    const queryColumnFacet = (col: 'studio' | 'series' | 'director'): LibraryFilterTextOption[] =>
        (
            conn
                .prepare(`
                    SELECT ${col} AS v, COUNT(*) AS cnt
                    FROM works
                    WHERE ${col} IS NOT NULL AND trim(${col}) <> ''
                    GROUP BY ${col}
                    ORDER BY cnt DESC, ${col} ASC
                `)
                .all() as Array<{ v: string; cnt: number }>
        ).map((r) => ({ value: r.v, count: Number(r.cnt) }));

    const cups: LibraryFilterTextOption[] = [...cupCounts.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([value, count]) => ({ value, count }));

    return {
        actors,
        tags,
        years,
        studios: queryColumnFacet('studio'),
        series: queryColumnFacet('series'),
        directors: queryColumnFacet('director'),
        cups,
        ranges,
    };
}
