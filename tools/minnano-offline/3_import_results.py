#!/usr/bin/env python3
"""
步骤 3：把 results.jsonl 写回 library.sqlite 的三张表（默认只预演，加 --apply 才落盘）

写哪些地方（不改表结构）：
    actors.bio_json      合并写入（保留别的来源已有的键），附 _src / _at
    actor_aliases        本站别名，source='minnano'
    actor_site_refs      site_id='minnano', external_key=<纯数字 ID>

⚠️ 先关掉 FileFinder 再 --apply：库是 WAL，主进程持有连接时写入会撞锁。
⚠️ alias_norm 必须用 textNormalize.ts 的口径（去空白/标点 + 小写）——
   它是**全局主键**，口径不一致会让同一个人分裂成两条。
"""
import argparse
import json
import shutil
import sqlite3
import sys
import time
from pathlib import Path

from minnano_parse import norm_name as norm_alias  # 同一份归一规则，别在导入步骤里重写一遍

sys.stdout.reconfigure(line_buffering=True)

DEFAULT_DB = Path.home() / ".file-finder" / "library.sqlite"


def read_results(path: Path) -> list[dict]:
    rows = []
    if not path.exists():
        return rows
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            rows.append(json.loads(line))
        except json.JSONDecodeError:
            continue
    return rows


def main() -> None:
    ap = argparse.ArgumentParser(description="导入 minnano 采集结果")
    ap.add_argument("--db", type=Path, default=DEFAULT_DB)
    ap.add_argument("--results", type=Path, default=Path("results.jsonl"))
    ap.add_argument("--apply", action="store_true", help="真的写库（不加则只预演）")
    args = ap.parse_args()

    if not args.db.exists():
        print(f"[ERROR] 找不到数据库: {args.db}", file=sys.stderr)
        sys.exit(1)

    rows = read_results(args.results)
    if not rows:
        print(f"[ERROR] {args.results} 里没有记录", file=sys.stderr)
        sys.exit(1)

    conn = sqlite3.connect(str(args.db), timeout=8)
    conn.execute("PRAGMA busy_timeout = 8000")

    existing_actors = {r[0] for r in conn.execute("SELECT actor_id FROM actors")}
    plan_actors, plan_refs, plan_aliases = [], [], []
    alias_owner = {r[0]: r[1] for r in conn.execute("SELECT alias_norm, actor_id FROM actor_aliases")}
    conflicts = 0

    for r in rows:
        aid = r.get("actor_id")
        if not aid or aid not in existing_actors:
            continue
        prof = dict(r.get("profile") or {})
        prof.pop("minnano_id", None)
        # 别名的读音（かな / Romaji）不塞进 actor_aliases（那是"别的名字"，kana 会跟别人撞主键），
        # 跟着 bio 一起存 —— 页面上当别名的小字注释用，也留给后续按读音匹配。
        # 读音可能在顶层（旧版重建时写过）或 profile 里（parse_detail 的产物）—— 两处都要认
        readings = r.get("aliasReadings") or (r.get("profile") or {}).get("aliasReadings")
        if readings:
            prof["aliasReadings"] = readings
        prof["_src"], prof["_at"] = "minnano", prof.get("_at") or int(time.time())
        plan_actors.append((aid, json.dumps(prof, ensure_ascii=False, sort_keys=True)))

        ext = str(r.get("minnano_id") or "").strip()
        if ext.isdigit():
            plan_refs.append(("minnano", ext, aid))

        names = list(r.get("aliases") or [])
        site_name = r.get("minnano_name") or ""
        if site_name and norm_alias(site_name) != norm_alias(r.get("canonical_name") or ""):
            names.append(site_name)
        for name in names:
            n = norm_alias(name)
            if not n or len(name) < 2:
                continue
            owner = alias_owner.get(n)
            if owner and owner != aid:
                conflicts += 1  # 全域主键被别的演员占着 —— 记下来，别偷偷丢
                continue
            plan_aliases.append((n, name.strip(), aid))

    print(f"结果 {len(rows)} 条 → 可关联演员 {len(plan_actors)} / 站点引用 {len(plan_refs)} / 别名 {len(plan_aliases)}")
    if conflicts:
        print(f"⚠️ 别名冲突 {conflicts} 条（已被别的演员占用，跳过；需要人工裁决）")

    if not args.apply:
        print("\n预演模式：没有写任何东西。确认无误后加 --apply。")
        for aid, bio in plan_actors[:3]:
            print(f"  {aid[:8]}…  {bio[:120]}{'…' if len(bio) > 120 else ''}")
        return

    backup = args.db.with_name(f"library-before-minnano-{time.strftime('%Y%m%d-%H%M%S')}.sqlite")
    shutil.copy2(args.db, backup)
    print(f"备份 → {backup}")

    now = int(time.time() * 1000)
    with conn:  # 单事务：要么全进，要么全不进
        for aid, bio_new in plan_actors:
            cur = conn.execute("SELECT bio_json FROM actors WHERE actor_id = ?", (aid,)).fetchone()
            merged = {}
            if cur and cur[0]:
                try:
                    merged = json.loads(cur[0])
                except json.JSONDecodeError:
                    merged = {}
            merged.update(json.loads(bio_new))
            conn.execute("UPDATE actors SET bio_json = ?, updated_at = ? WHERE actor_id = ?",
                         (json.dumps(merged, ensure_ascii=False, sort_keys=True), now, aid))
        conn.executemany(
            "INSERT OR IGNORE INTO actor_site_refs (site_id, external_key, actor_id) VALUES (?, ?, ?)", plan_refs)
        conn.executemany(
            "INSERT OR IGNORE INTO actor_aliases (alias_norm, alias_raw, actor_id, source, created_at) "
            "VALUES (?, ?, ?, 'minnano', ?)", [(n, raw, aid, now) for n, raw, aid in plan_aliases])

    ok = conn.execute("SELECT COUNT(*) FROM actor_site_refs WHERE site_id = 'minnano'").fetchone()[0]
    al = conn.execute("SELECT COUNT(*) FROM actor_aliases WHERE source = 'minnano'").fetchone()[0]
    print(f"已写入：actor_site_refs(minnano) {ok} 条 · actor_aliases(minnano) {al} 条")
    conn.close()


if __name__ == "__main__":
    main()
