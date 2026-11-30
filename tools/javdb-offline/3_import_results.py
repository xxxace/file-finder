#!/usr/bin/env python3
"""
步骤 3：将 results.jsonl 导入回 FileFinder 的 SQLite 数据库 (library.db)。
⚠️ 运行前请先关闭 FileFinder 应用，避免 SQLite 写入锁冲突。
"""
import argparse
import hashlib
import json
import os
import re
import sqlite3
import time
from pathlib import Path


def default_db_path() -> Path:
    # 真实库在 ~/.file-finder/library.sqlite（与主应用一致），--db 可覆盖
    return Path.home() / ".file-finder" / "library.sqlite"


def norm_duration(val: str) -> str:
    """'71 minute(s)' / '120 min' / '86分' → '71 分钟'；认不出就原样保留。"""
    v = (val or "").strip()
    m = re.match(r"^(\d{1,4})\s*(?:minute|min|分钟|分)", v, re.I)
    return f"{m.group(1)} 分钟" if m else v


def norm_alias(name: str) -> str:
    return re.sub(r"\s+", "", name).lower()


def build_locations(cache_db: Path, only_keys: set[str]) -> dict[str, list[tuple[str, str, str]]]:
    """从扫描缓存推出 work_key → [(serial, rel_path, kind)]。

    ⚠️ **必须写 work_locations**：主应用的封面与「定位」全靠它
    （libraryRoutes 的 resolveWorkMediaFromCache = work_key → work_locations → 缓存条目 sig → 缩略图；
      `scrape_hits.cover_url` 完全不参与显示）。漏写 = 有资料但没封面、点定位无处可去。
    口径与 grab.ts 一致：目录型 `kind='work'`（relPath = 作品目录），裸文件 `kind='bare-file'`（relPath = 文件）。
    """
    import importlib.util as _u
    spec = _u.spec_from_file_location("exporter", Path(__file__).with_name("1_export_todo.py"))
    ex = _u.module_from_spec(spec)
    spec.loader.exec_module(ex)

    conn = sqlite3.connect(f"file:{cache_db}?mode=ro", uri=True)
    rows = conn.execute("SELECT serial, rel_path, data_zstd FROM cache_entries").fetchall()
    conn.close()

    out: dict[str, list[tuple[str, str, str]]] = {}
    for serial, rel_path, blob in rows:
        rel_path = (rel_path or "").replace("\\", "/").strip("/")
        for e in ex.decode_entries(rel_path, blob):
            at_dir = (e["dir"] or rel_path).replace("\\", "/").strip("/")
            wk = ex.query_of(e["name"], at_dir)
            if not wk or wk not in only_keys:
                continue
            if e["type"] == "video":
                fname = e["name"] + (f".{e['ext']}" if e["ext"] else "")
                loc = (serial, f"{at_dir}/{fname}" if at_dir else fname, "bare-file")
            else:
                if not at_dir:
                    continue
                loc = (serial, at_dir, "work")
            bucket = out.setdefault(wk, [])
            if loc not in bucket:
                bucket.append(loc)
    return out


def extract_actor_key(link: str) -> str | None:
    m = re.search(r"/actors/([A-Za-z0-9_-]+)", link or "")
    return m.group(1) if m else None


def resolve_or_create_actor(cur: sqlite3.Cursor, actor: dict, now_ms: int) -> str:
    name = (actor.get("name") or "").strip()
    link = (actor.get("link") or "").strip()
    gender = actor.get("gender") or "unknown"
    ext_key = extract_actor_key(link)

    if ext_key:
        row = cur.execute(
            "SELECT actor_id FROM actor_site_refs WHERE site_id = 'javdb' AND external_key = ?",
            (ext_key,),
        ).fetchone()
        if row:
            # ⚠️ 不能在这里 return —— 会跳过下面的补性别（2026-11-30 踩过：
            #    第二次导入时全部走了这个分支，性别一个都没更新）
            actor_id = row[0]
            if gender in ("female", "male"):
                cur.execute(
                    """
                    UPDATE actors SET gender = ?, updated_at = ?
                    WHERE actor_id = ? AND (gender IS NULL OR gender = '' OR gender = 'unknown')
                    """,
                    (gender, now_ms, actor_id),
                )
            return actor_id

    anorm = norm_alias(name)
    row = cur.execute(
        "SELECT actor_id FROM actor_aliases WHERE alias_norm = ?",
        (anorm,),
    ).fetchone()
    if row:
        actor_id = row[0]
    else:
        actor_id = "act_" + hashlib.sha1(f"{name}:{now_ms}".encode("utf-8")).hexdigest()[:12]
        cur.execute(
            """
            INSERT INTO actors (actor_id, canonical_name, gender, updated_at)
            VALUES (?, ?, ?, ?)
            """,
            (actor_id, name, gender, now_ms),
        )
        cur.execute(
            """
            INSERT OR IGNORE INTO actor_aliases (alias_norm, alias_raw, actor_id, source, created_at)
            VALUES (?, ?, ?, 'javdb', ?)
            """,
            (anorm, name, actor_id, now_ms),
        )

    if ext_key:
        cur.execute(
            """
            INSERT OR IGNORE INTO actor_site_refs (site_id, external_key, actor_id)
            VALUES ('javdb', ?, ?)
            """,
            (ext_key, actor_id),
        )

    # 补性别：老记录是 unknown 且这次拿到了真性别才更新（不覆盖别人手工设的值）
    if gender in ("female", "male"):
        cur.execute(
            """
            UPDATE actors SET gender = ?, updated_at = ?
            WHERE actor_id = ? AND (gender IS NULL OR gender = '' OR gender = 'unknown')
            """,
            (gender, now_ms, actor_id),
        )
    return actor_id


def main() -> None:
    parser = argparse.ArgumentParser(description="将 results.jsonl 导入回 library.db")
    parser.add_argument("--results", type=Path, default=Path("results.jsonl"), help="抓取结果 JSONL")
    parser.add_argument("--db", type=Path, default=default_db_path(), help="library.db 路径")
    parser.add_argument("--cache", type=Path, default=Path.home() / ".file-finder" / "cache.sqlite",
                        help="扫描缓存（用于补写 work_locations，封面/定位靠它）")
    args = parser.parse_args()

    if not args.results.exists():
        raise SystemExit(f"找不到结果文件: {args.results}")
    if not args.db.exists():
        raise SystemExit(f"找不到数据库文件: {args.db}")

    # 先把位置映射从缓存算出来（只读缓存），再写库
    result_keys = set()
    with args.results.open("r", encoding="utf-8") as f:
        for line in f:
            if not line.strip():
                continue
            try:
                result_keys.add((json.loads(line).get("work_key") or "").strip().upper())
            except json.JSONDecodeError:
                pass
    result_keys.discard("")
    locations = build_locations(args.cache, result_keys) if args.cache.exists() else {}
    if not args.cache.exists():
        print(f"⚠️ 找不到扫描缓存 {args.cache}，跳过 work_locations 补写（封面/定位会缺失）")

    conn = sqlite3.connect(str(args.db), timeout=10.0)
    cur = conn.cursor()
    now_ms = int(time.time() * 1000)
    imported = 0
    bad_lines = 0
    loc_cnt = 0

    with args.results.open("r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                item = json.loads(line)
            except json.JSONDecodeError:
                bad_lines += 1
                continue
            wk = (item.get("work_key") or "").strip().upper()
            if not wk:
                continue

            tags_json = json.dumps(item.get("tags") or [], ensure_ascii=False)
            cur.execute(
                """
                INSERT INTO works (
                    work_key, title, release_date, duration, director, studio, series,
                    tags_json, meta_source, meta_updated_at, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'javdb', ?, ?)
                ON CONFLICT(work_key) DO UPDATE SET
                    title = CASE WHEN COALESCE(excluded.title, '') != '' THEN excluded.title ELSE works.title END,
                    release_date = CASE WHEN COALESCE(excluded.release_date, '') != '' THEN excluded.release_date ELSE works.release_date END,
                    duration = CASE WHEN COALESCE(excluded.duration, '') != '' THEN excluded.duration ELSE works.duration END,
                    director = CASE WHEN COALESCE(excluded.director, '') != '' THEN excluded.director ELSE works.director END,
                    studio = CASE WHEN COALESCE(excluded.studio, '') != '' THEN excluded.studio ELSE works.studio END,
                    series = CASE WHEN COALESCE(excluded.series, '') != '' THEN excluded.series ELSE works.series END,
                    tags_json = CASE WHEN excluded.tags_json != '[]' THEN excluded.tags_json ELSE works.tags_json END,
                    meta_source = 'javdb',
                    meta_updated_at = excluded.meta_updated_at
                """,
                (
                    wk,
                    item.get("title") or "",
                    item.get("release_date") or "",
                    norm_duration(item.get("duration") or ""),
                    item.get("director") or "",
                    item.get("studio") or "",
                    item.get("series") or "",
                    tags_json,
                    now_ms,
                    now_ms,
                ),
            )

            # 位置：主应用的封面与「定位」都靠这张表（缺失 = 有资料但没封面、定位无处可去）
            for serial, rel_path, kind in locations.get(wk, []):
                cur.execute(
                    """
                    INSERT INTO work_locations (serial, rel_path, work_key, kind, last_seen_at)
                    VALUES (?, ?, ?, ?, ?)
                    ON CONFLICT(serial, rel_path) DO UPDATE SET
                        work_key = excluded.work_key,
                        kind = excluded.kind,
                        last_seen_at = excluded.last_seen_at
                    """,
                    (serial, rel_path, wk, kind, now_ms),
                )
                loc_cnt += 1

            cover_url = item.get("cover_url") or ""
            if cover_url:                cur.execute(
                    """
                    INSERT INTO scrape_hits (work_key, field_kind, hit_site, cover_url, payload_json, tombstone, updated_at)
                    VALUES (?, 'meta', 'javdb', ?, ?, 0, ?)
                    ON CONFLICT(work_key, field_kind) DO UPDATE SET
                        hit_site = 'javdb',
                        cover_url = excluded.cover_url,
                        payload_json = excluded.payload_json,
                        tombstone = 0,
                        updated_at = excluded.updated_at
                    """,
                    (wk, cover_url, json.dumps(item, ensure_ascii=False), now_ms),
                )

            for order, actor in enumerate(item.get("actors") or []):
                if not (actor.get("name") or "").strip():
                    continue
                actor_id = resolve_or_create_actor(cur, actor, now_ms)
                cur.execute(
                    """
                    INSERT OR IGNORE INTO work_actors (work_key, actor_id, role_order, source)
                    VALUES (?, ?, ?, 'javdb')
                    """,
                    (wk, actor_id, order),
                )

            imported += 1

    conn.commit()
    conn.close()
    print(f"导入完成！共处理 {imported} 部作品（跳过坏行 {bad_lines}，写入位置 {loc_cnt} 条） -> {args.db}")


if __name__ == "__main__":
    main()
