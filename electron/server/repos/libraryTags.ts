/**
 * 领域库 · 类型（genre）落库
 * ===========================================================================
 * `works.tags_json` 存**站点原始串**（重算的输入，永不改写）；这里把它投影成
 * 可聚合的三张表：
 *
 *   tags        (tag_key, name)                  概念 → 显示名
 *   tag_aliases (alias_norm, alias_raw, tag_key) 原始串 → 概念（含来源站，便于将来追溯）
 *   work_tags   (work_key, tag_key, sort_order)  作品 ↔ 概念（保留站点给的展示顺序）
 *
 * 只有三个表，**没有 `tag_site_refs`**：那张表的用途是"站点自己的类型 id → 概念"，
 * 而抓取链路从头到尾只拿到类型**文字**、拿不到 id（`rules.ts` 的 tags 是 `multi` 文本）。
 * 没有生产者的表等于一个永远为空、将来会骗人的坑；真需要 id 时再加。
 *
 * 一切由 `tags_json` 派生 ⇒ 词表更新后删了重算即可，**不重抓**。
 */

import type { DatabaseSync } from 'node:sqlite';
import { getTagTaxonomy, normalizeTagName, TAG_TAXONOMY_VERSION } from '../assistant/lib/tagTaxonomy';

/** `library_meta` 中记录词表版本的键 */
export const TAG_TAXONOMY_META_KEY = 'tag_taxonomy_version';

/** 解析 `works.tags_json`（脏数据一律当空，不让一条坏行拖垮整个重建） */
export function parseTagsJson(raw: string | null): string[] {
    if (!raw) return [];
    try {
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
    } catch {
        return [];
    }
}

/**
 * 单部作品的类型同步（删旧插新，保留站点给的顺序）。
 * 调用方负责事务；这里不自起 BEGIN（可能在 upsert 的大事务里）。
 */
export function syncWorkTagsInConn(
    conn: DatabaseSync,
    workKey: string,
    rawTags: string[] | null | undefined,
    now: number,
): void {
    const taxonomy = getTagTaxonomy();
    conn.prepare('DELETE FROM work_tags WHERE work_key = ?').run(workKey);
    if (!rawTags || rawTags.length === 0) return;

    const upsertTag = conn.prepare(`
        INSERT INTO tags (tag_key, name, created_at)
        VALUES (?, ?, ?)
        ON CONFLICT(tag_key) DO UPDATE SET name = excluded.name
    `);
    const upsertAlias = conn.prepare(`
        INSERT INTO tag_aliases (alias_norm, alias_raw, tag_key, source, created_at)
        VALUES (?, ?, ?, 'taxonomy', ?)
        ON CONFLICT(alias_norm) DO UPDATE SET
            alias_raw = excluded.alias_raw,
            tag_key = excluded.tag_key
    `);
    const insertWorkTag = conn.prepare(`
        INSERT INTO work_tags (work_key, tag_key, sort_order)
        VALUES (?, ?, ?)
        ON CONFLICT(work_key, tag_key) DO NOTHING
    `);

    for (let i = 0; i < rawTags.length; i++) {
        const raw = rawTags[i].trim();
        if (!raw) continue;
        const key = taxonomy.keyOf(raw);
        if (!key) continue;

        upsertTag.run(key, taxonomy.nameOf(key), now);
        const norm = normalizeTagName(raw);
        if (norm) upsertAlias.run(norm, raw, key, now);
        // 同一部片里两个原始串落到同一概念（屁股/美臀）⇒ 只留一条
        insertWorkTag.run(workKey, key, i);
    }
}

export interface RebuildTagResult {
    skipped: boolean;
    works: number;
}

/**
 * 有 `tags_json` 却没有任何 `work_tags` 行的作品数。
 *
 * 为什么要这个：直连导入（抓取直接写 `works`）不经 `upsertWorkAndActors`，
 * 只写 `tags_json`，而 `work_tags` 只在 upsert / 快照合并里产生 ——
 * 版本号早已写住（当年库是空的），那批作品于是永远是空的。
 *
 * `'[]'` 不算"有 tags_json"：那是"有行、没抓到类型"，投影不出任何行；
 * 算进去会让这个差值恒大于 0 ⇒ 每次启动都整体重算。
 */
function countUnprojectedWorks(conn: DatabaseSync): number {
    const withTags = conn
        .prepare(`
            SELECT COUNT(*) AS n FROM works
            WHERE tags_json IS NOT NULL AND tags_json <> '' AND tags_json <> '[]'
        `)
        .get() as { n: number | bigint };
    const projected = conn
        .prepare('SELECT COUNT(DISTINCT work_key) AS n FROM work_tags')
        .get() as { n: number | bigint };
    return Number(withTags.n) - Number(projected.n);
}

/**
 * 词表版本变了（或首次启动 / 库里有没归一的旧记录）就按 `works.tags_json` 整体重算。
 * 三张表全部是派生数据 ⇒ 先清空再写，不留上一版词表的残渣。
 * 调用方负责事务。
 */
export function rebuildWorkTagsInConn(conn: DatabaseSync): RebuildTagResult {
    const stored = conn
        .prepare('SELECT value FROM library_meta WHERE key = ?')
        .get(TAG_TAXONOMY_META_KEY) as { value: string } | undefined;
    if (stored?.value === TAG_TAXONOMY_VERSION && countUnprojectedWorks(conn) <= 0) {
        return { skipped: true, works: 0 };
    }

    const works = conn
        .prepare('SELECT work_key, tags_json FROM works')
        .all() as Array<{ work_key: string; tags_json: string | null }>;

    conn.exec('DELETE FROM work_tags');
    conn.exec('DELETE FROM tag_aliases');
    conn.exec('DELETE FROM tags');

    const now = Date.now();
    for (const w of works) {
        syncWorkTagsInConn(conn, w.work_key, parseTagsJson(w.tags_json), now);
    }

    conn.prepare(`
        INSERT INTO library_meta (key, value) VALUES (?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(TAG_TAXONOMY_META_KEY, TAG_TAXONOMY_VERSION);

    return { skipped: false, works: works.length };
}
