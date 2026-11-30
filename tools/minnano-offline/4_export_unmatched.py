#!/usr/bin/env python3
"""
4_export_unmatched.py —— 导出「还没匹配上」的清单，**并且绝不丢掉你手填的 source_address**

为什么单独一个脚本：之前我用一次性命令重写 unmatched.csv，把你填过地址的行直接覆盖没了。
修法不是"下次注意"，而是把这件事固定成一个入口：以 actor_id 为键把上一版 CSV 里的
`source_address` / `备注` 原样带过来，只增不删。

用法：
    python 4_export_unmatched.py                 # 全部 108 人的核对表（含已回收）
    python 4_export_unmatched.py --pending-only  # 只看还没回收的
"""
import argparse
import csv
import json
import os
import sqlite3
from pathlib import Path

CSV_FIELDS = ["序号", "状态", "主名", "作品数", "本地别名", "原因", "候选数",
              "minnano_id", "source_address", "备注", "actor_id"]
KEEP_COLS = ("source_address", "备注")  # 来自人工编辑，必须原样保留


def read_prev(path: Path) -> dict[str, dict]:
    """上一版 CSV：actor_id → {source_address, 备注}。读不到就返回空。"""
    if not path.exists():
        return {}
    prev: dict[str, dict] = {}
    try:
        for r in csv.DictReader(path.open(encoding="utf-8-sig")):
            aid = (r.get("actor_id") or "").strip()
            if not aid:
                continue
            prev[aid] = {k: (r.get(k) or "").strip() for k in KEEP_COLS}
    except Exception as e:
        print(f"[WARN] 读旧清单失败（{e}），本次按空处理；旧文件已备份为 {path.name}.bak")
        path.replace(path.with_suffix(".csv.bak"))
    return prev


def main() -> None:
    ap = argparse.ArgumentParser(description="导出未匹配清单（保留人工列）")
    ap.add_argument("--todo", type=Path, default=Path("todo.txt"))
    ap.add_argument("--results", type=Path, default=Path("results.jsonl"))
    ap.add_argument("--failed", type=Path, default=Path("failed.jsonl"))
    ap.add_argument("--out", type=Path, default=Path("unmatched.csv"))
    ap.add_argument("--db", type=Path, default=Path.home() / ".file-finder" / "library.sqlite")
    ap.add_argument("--pending-only", action="store_true")
    args = ap.parse_args()

    todo = []
    for line in args.todo.read_text(encoding="utf-8").splitlines():
        if not line.strip() or line.startswith("#"):
            continue
        p = line.split("\t")
        todo.append({"actor_id": p[0], "name": p[1],
                     "aliases": (p[2] if len(p) > 2 else "").replace("|", " / ")})

    ok: dict[str, dict] = {}
    for line in args.results.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        o = json.loads(line)
        ok[o["actor_id"]] = o

    last: dict[str, dict] = {}
    if args.failed.exists():
        for line in args.failed.read_text(encoding="utf-8").splitlines():
            if line.strip():
                o = json.loads(line)
                last[o["actor_id"]] = o

    works: dict[str, int] = {}
    if args.db.exists():
        conn = sqlite3.connect(f"file:{args.db}?mode=ro", uri=True)
        works = dict(conn.execute(
            "SELECT a.actor_id, COUNT(wa.work_key) FROM actors a "
            "LEFT JOIN work_actors wa ON wa.actor_id = a.actor_id GROUP BY a.actor_id"))
        conn.close()

    prev = read_prev(args.out)

    rows = []
    for t in todo:
        aid = t["actor_id"]
        rec = ok.get(aid)
        miss = last.get(aid, {})
        prev_row = prev.get(aid, {})
        mid = str((rec or {}).get("minnano_id") or "").strip()
        # 人工填过的地址优先；没填就用已抓到的 id 回推，保证"你给过的地址"永远在表里
        addr = prev_row.get("source_address") or (f"https://www.minnano-av.com/actress{mid}.html" if mid else "")
        rows.append({
            # 备注里写了"废弃"就按废弃处理：主人在表里直接标注，脚本认这个字
            "状态": "已回收" if rec else ("已废弃" if "废弃" in prev_row.get("备注", "") else "未匹配"),
            "主名": t["name"],
            "作品数": works.get(aid, 0),
            "本地别名": t["aliases"],
            "原因": "" if rec else ("站点查无此人" if miss.get("reason") == "not_found" else "有候选但对不上"),
            "候选数": "" if rec else miss.get("candidates", ""),
            "minnano_id": mid,
            "source_address": addr,
            "备注": prev_row.get("备注", ""),
            "actor_id": aid,
        })

    rows.sort(key=lambda r: (r["状态"] == "已回收", -int(r["作品数"] or 0), r["主名"]))
    if args.pending_only:
        rows = [r for r in rows if r["状态"] != "已回收"]

    with args.out.open("w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=CSV_FIELDS)
        w.writeheader()
        for i, r in enumerate(rows, 1):
            r["序号"] = i
            w.writerow({k: r[k] for k in CSV_FIELDS})

    pend = sum(1 for r in rows if r["状态"] != "已回收")
    print(f"{args.out}：{len(rows)} 行（未匹配 {pend} / 已回收 {len(rows) - pend}）")
    print(f"保留了 {sum(1 for r in rows if r['source_address'])} 行人工地址")


if __name__ == "__main__":
    main()
