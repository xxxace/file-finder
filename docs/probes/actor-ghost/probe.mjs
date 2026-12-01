/**
 * 演员"空壳"（0 部作品）诊断探针 —— 只读，不改库、不读盘。
 *
 * 目的：复现「演员墙搜不到 / 待分配下拉框能搜到」的口径差异。
 * 墙：GET /library/actors?onlyWithWorks=1 → listActors({ q, minWorks: 1 }) → HAVING COUNT>=1
 * 下拉框：GET /library/actors?q=            → listActors({ q })                  → 无 HAVING
 *
 * 输出里的名字一律打码（仓库脱敏铁律；probe 输出文件最易漏）。
 * 跑法：node --experimental-sqlite docs/probes/actor-ghost/probe.mjs > result.txt
 */
import { DatabaseSync } from 'node:sqlite';
import { homedir } from 'node:os';

const db = new DatabaseSync(`${homedir()}/.file-finder/library.sqlite`, { readOnly: true });

/** 输出里一律用占位，不留真名的任何片段（仓库脱敏铁律；探针输出文件最易漏） */
const placeholder = (i) => `示例演员${i + 1}`;
const num = (sql, ...a) => db.prepare(sql).get(...a).c;

const all = num('SELECT COUNT(*) c FROM actors');
const withWorks = num(`SELECT COUNT(*) c FROM actors a
    WHERE EXISTS(SELECT 1 FROM work_actors w WHERE w.actor_id = a.actor_id)`);
const ghost = all - withWorks;

console.log('=== 规模 ===');
console.log(`actors_all=${all} with_works=${withWorks} ghost=${ghost} ghost_pct=${((ghost / all) * 100).toFixed(1)}%`);
console.log(`ghost_with_avatar=${num(`SELECT COUNT(*) c FROM actors a
    WHERE a.avatar_sig IS NOT NULL AND NOT EXISTS(SELECT 1 FROM work_actors w WHERE w.actor_id=a.actor_id)`)}`);
console.log(`ghost_with_manual_alias=${num(`SELECT COUNT(*) c FROM actors a
    WHERE NOT EXISTS(SELECT 1 FROM work_actors w WHERE w.actor_id=a.actor_id)
      AND EXISTS(SELECT 1 FROM actor_aliases al WHERE al.actor_id=a.actor_id AND al.source='manual')`)}`);

console.log('\n=== 空壳演员按创建时段（本地时） ===');
for (const r of db.prepare(`SELECT strftime('%m-%d %H', a.updated_at/1000,'unixepoch','localtime') h, COUNT(*) c
    FROM actors a WHERE NOT EXISTS(SELECT 1 FROM work_actors w WHERE w.actor_id=a.actor_id)
    GROUP BY h ORDER BY h`).all()) console.log(`${r.h}  ${r.c}`);

console.log('\n=== 同名搜索两种口径（示例取前 5 个空壳，名字用占位） ===');
const samples = db.prepare(`SELECT a.canonical_name n FROM actors a
    WHERE NOT EXISTS(SELECT 1 FROM work_actors w WHERE w.actor_id=a.actor_id) LIMIT 5`).all();
/** 与 listActors 同形：`havingWorks` = 墙（onlyWithWorks=1），否则 = 选择器 */
const countMatches = (q, havingWorks) =>
    db
        .prepare(
            `SELECT COUNT(*) c FROM (
                SELECT a.actor_id FROM actors a LEFT JOIN work_actors wa ON wa.actor_id = a.actor_id
                WHERE a.canonical_name LIKE ? OR a.actor_id IN (
                    SELECT actor_id FROM actor_aliases WHERE alias_raw LIKE ? OR alias_norm LIKE ?)
                GROUP BY a.actor_id
                ${havingWorks ? 'HAVING COUNT(wa.work_key) >= 1' : ''})`,
        )
        .get(q, q, q).c;

for (const [i, s] of samples.entries()) {
    const like = `%${s.n}%`;
    console.log(`${placeholder(i)}  墙=${countMatches(like, true)}  下拉框=${countMatches(like, false)}`);
}

console.log('\n=== 另外两类缺口（顺带量的，不是本次症状） ===');
console.log(`works_no_actor=${num(`SELECT COUNT(*) c FROM works w
    WHERE NOT EXISTS(SELECT 1 FROM work_actors wa WHERE wa.work_key = w.work_key)`)}`);
console.log(`dangling_work_actors=${num(`SELECT COUNT(*) c FROM work_actors wa
    WHERE NOT EXISTS(SELECT 1 FROM works w WHERE w.work_key = wa.work_key)`)}`);
