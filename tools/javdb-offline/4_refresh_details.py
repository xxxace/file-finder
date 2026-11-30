#!/usr/bin/env python3
"""
步骤 4：按 results.jsonl 里已有的 javdb_id 重抓详情页（跳过搜索那一半请求）。

用途：修字段而不重跑搜索。当前场景 —— 早期 117 部的演员性别是 unknown
（旧解析看 ♀/♂ 文本节点，站点其实用 `a.actor-female` class），重抓一遍补正。

成本：1 次请求/部（正常抓取是 2 次），117 部 ≈ 40 分钟，占每日配额。
⚠️ 结果原地回写 results.jsonl（先写临时文件再替换），并走同一套拟人化节奏。
"""
import argparse
import json
import math
import random
import sys
import time
from pathlib import Path

from curl_cffi import requests

sys.stdout.reconfigure(line_buffering=True)

import importlib.util as _u

_spec = _u.spec_from_file_location("scraper", Path(__file__).with_name("2_scrape_javdb.py"))
_sc = _u.module_from_spec(_spec)
_spec.loader.exec_module(_sc)

OFFICIAL_ORIGIN = _sc.OFFICIAL_ORIGIN
COOKIE_FILE = Path(__file__).with_name("javdb-cookie.txt")


def human_pause(lo: float, hi: float) -> float:
    return max(lo, min(hi, random.lognormvariate(math.log(max(lo, 1.0)), 0.5)))


def main() -> None:
    ap = argparse.ArgumentParser(description="按已有 javdb_id 重抓详情页补字段")
    ap.add_argument("--results", type=Path, default=Path("results.jsonl"))
    ap.add_argument("--proxy", type=str, default=None)
    ap.add_argument("--limit", type=int, default=40)
    ap.add_argument("--min-delay", type=float, default=15.0)
    ap.add_argument("--max-delay", type=float, default=45.0)
    ap.add_argument("--all", action="store_true",
                    help="不筛性别，所有有 javdb_id 的都重抓（默认只抓还有 unknown 的）")
    args = ap.parse_args()

    rows = [json.loads(l) for l in args.results.read_text(encoding="utf-8").splitlines() if l.strip()]

    def needs(rec: dict) -> bool:
        actors = rec.get("actors") or []
        if not actors:
            return True
        return any((a.get("gender") or "unknown") == "unknown" for a in actors)

    targets = [r for r in rows if r.get("javdb_id")] if args.all else [
        r for r in rows if r.get("javdb_id") and needs(r)
    ]
    total = len(targets)
    if args.limit > 0:
        targets = targets[: args.limit]
    print(f"待补字段 {total} 部，本批处理 {len(targets)} 部（1 请求/部）")
    if not targets:
        return

    cookie = COOKIE_FILE.read_text(encoding="utf-8").strip() if COOKIE_FILE.exists() else ""
    if not cookie:
        raise SystemExit("缺 javdb-cookie.txt，先跑 0_login.py")
    session, _fp = _sc.create_fresh_session()
    session.headers.update({"Cookie": cookie})

    ok = err = 0
    for idx, rec in enumerate(targets, 1):
        wk, jid = rec["work_key"], rec["javdb_id"]
        print(f"[{idx}/{len(targets)}] {wk} ({jid})")
        try:
            html, _ = _sc.fetch_with_fallback(session, [OFFICIAL_ORIGIN], f"v/{jid}?locale=en", args.proxy)
            meta = _sc.parse_detail(html, wk, jid)
            meta["work_key"] = wk
            # ⚠️ 必须**原地更新 rows 里的那条记录**：`rows` 才是最后写回的内容。
            #    旧写法维护 `by_key[wk] = meta` 只是给索引字典换个 value，rows 里还是旧对象
            #    ⇒ 抓了 40 分钟，写回的还是老数据（而且打印全是 ok）。
            rec.update(meta)
            ok += 1
            genders = [a.get("gender") for a in meta.get("actors") or []]
            print(f"  -> ok: {meta['title'][:38]} | 演员性别 {genders}")
        except _sc.LoginWall as e:
            print(f"  -> 登录墙，中止：{e}")
            break
        except Exception as e:
            err += 1
            print(f"  -> 失败（保留旧记录）: {e}")
        if idx < len(targets):
            time.sleep(human_pause(args.min_delay, args.max_delay))

    tmp = args.results.with_suffix(".jsonl.tmp")
    tmp.write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows), encoding="utf-8")
    tmp.replace(args.results)
    print(f"\n完成：成功 {ok} / 失败 {err}；results.jsonl 已回写（{len(rows)} 行）")
    print("下一步：python 3_import_results.py 把性别写进库")


if __name__ == "__main__":
    main()
