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
    args = parser.parse_args()

    if not args.results.exists():
        raise SystemExit(f"找不到结果文件: {args.results}")
    if not args.db.exists():
        raise SystemExit(f"找不到数据库文件: {args.db}")

    # 位置不再导入（2026-12-03）：work_locations 表已删（0ddf863 位置索引化），
    # 位置由主进程 locationIndex 从扫描缓存实时派生 —— 盘上怎么摆，界面就怎么认。
    # 封面同理走缓存条目 sig → bin 缩略图；裸 mp4 想要站点封面 = 包装成文件夹后重扫该层。

    conn = sqlite3.connect(str(args.db), timeout=10.0)
    cur = conn.cursor()
    now_ms = int(time.time() * 1000)
    imported = 0
    bad_lines = 0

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
    print(f"导入完成！共处理 {imported} 部作品（跳过坏行 {bad_lines}） -> {args.db}")


if __name__ == "__main__":
    main()
