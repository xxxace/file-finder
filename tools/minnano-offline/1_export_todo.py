#!/usr/bin/env python3
"""
步骤 1：从 library.sqlite 导出「待补资料的演员」名单 → todo.txt
口径与演员墙一致（libraryRepo.listActors）：性别非 male、有头像、至少 1 部作品。
只读打开数据库（uri mode=ro），不会在库目录留下 -wal/-shm，也不碰任何扫描缓存。

用法:
    python 1_export_todo.py
    python 1_export_todo.py --db "C:/path/library.sqlite" --min-works 2
"""
import argparse
import sqlite3
import sys
from pathlib import Path

# 后台/管道运行时 stdout 是块缓冲 ⇒ 进度看起来像卡住
sys.stdout.reconfigure(line_buffering=True)

DEFAULT_DB = Path.home() / ".file-finder" / "library.sqlite"


def load_targets(db: Path, min_works: int):
    """返回 (入选, 淘汰原因统计)。只读连接，不产生写入。"""
    conn = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row

    # 淘汰原因：先全量统计，再筛。一次查询比三次省事，也避免口径漂移。
    rows = conn.execute(
        """
        SELECT a.actor_id, a.canonical_name, a.gender, a.avatar_sig,
               COUNT(wa.work_key) AS work_count
        FROM actors a
        LEFT JOIN work_actors wa ON wa.actor_id = a.actor_id
        GROUP BY a.actor_id
        ORDER BY work_count DESC, a.canonical_name ASC
        """
    ).fetchall()

    alias_rows = conn.execute(
        "SELECT actor_id, alias_raw FROM actor_aliases ORDER BY created_at ASC"
    ).fetchall()
    conn.close()

    aliases: dict[str, list[str]] = {}
    for r in alias_rows:
        aliases.setdefault(r["actor_id"], []).append(r["alias_raw"] or "")

    picked, dropped = [], {"male": 0, "no_avatar": 0, "no_work": 0}
    for r in rows:
        if (r["gender"] or "") == "male":
            dropped["male"] += 1
            continue
        if not (r["avatar_sig"] or "").strip():
            dropped["no_avatar"] += 1
            continue
        if int(r["work_count"] or 0) < min_works:
            dropped["no_work"] += 1
            continue
        raw_aliases = [a.strip() for a in aliases.get(r["actor_id"], []) if a.strip()]
        # 去掉与主名重复的别名，保持顺序
        seen, uniq = set(), []
        for a in raw_aliases:
            if a in seen or a == r["canonical_name"]:
                continue
            seen.add(a)
            uniq.append(a)
        picked.append(
            {
                "actor_id": r["actor_id"],
                "canonical_name": r["canonical_name"] or "",
                "aliases": uniq,
                "work_count": int(r["work_count"] or 0),
            }
        )
    return picked, dropped


def main() -> None:
    ap = argparse.ArgumentParser(description="导出待补资料的演员名单（minnano）")
    ap.add_argument("--db", type=Path, default=DEFAULT_DB, help=f"库路径（默认 {DEFAULT_DB}）")
    ap.add_argument("--out", type=Path, default=Path("todo.txt"), help="输出名单")
    ap.add_argument("--ignored", type=Path, default=Path("ignored.txt"), help="淘汰清单")
    ap.add_argument("--min-works", type=int, default=1, help="最少作品数（默认 1）")
    args = ap.parse_args()

    if not args.db.exists():
        print(f"[ERROR] 找不到数据库: {args.db}", file=sys.stderr)
        sys.exit(1)

    picked, dropped = load_targets(args.db, args.min_works)

    with args.out.open("w", encoding="utf-8", newline="\n") as f:
        for p in picked:
            f.write(f"{p['actor_id']}\t{p['canonical_name']}\t{'|'.join(p['aliases'])}\n")

    with args.ignored.open("w", encoding="utf-8", newline="\n") as f:
        for k, v in dropped.items():
            f.write(f"# {k}: {v}\n")

    print(f"入选 {len(picked)} 人 → {args.out}")
    print(f"淘汰 男 {dropped['male']} / 无头像 {dropped['no_avatar']} / 无作品 {dropped['no_work']}")
    if not picked:
        print("[WARN] 名单为空：先确认主应用的演员墙是不是也是空的（口径一致才谈得上补）")


if __name__ == "__main__":
    main()
