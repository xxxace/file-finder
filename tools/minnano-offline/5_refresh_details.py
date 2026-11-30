#!/usr/bin/env python3
"""
5_refresh_details.py —— 按 results.jsonl 里的 minnano_id **重抓详情页**，把新增字段补进已有记录

什么时候用：解析器加了字段（如 `sizeRaw` / `shoeSize` / 别名读音），旧记录里没有，
又不想把整份名单重搜一遍 —— 直接按 id 抓一次详情页即可（1 人 1 请求）。

用法：
    python 5_refresh_details.py --only-missing sizeRaw
    python 5_refresh_details.py                       # 全量重抓
"""
import argparse
import json
import shutil
import sys
import time
from pathlib import Path

from minnano_parse import BIO_KEYS, parse_detail

from importlib.util import module_from_spec, spec_from_file_location


def load_scraper():
    """复用 2_scrape 的 session / 限速 / 拦截判定 —— 不另写一套网络层。"""
    spec = spec_from_file_location("scraper", Path(__file__).with_name("2_scrape_minnano.py"))
    mod = module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def main() -> None:
    ap = argparse.ArgumentParser(description="按 id 重抓详情页，补新增字段")
    ap.add_argument("--results", type=Path, default=Path("results.jsonl"))
    ap.add_argument("--proxy", default="http://127.0.0.1:7897")
    ap.add_argument("--gap", type=float, default=8.0)
    ap.add_argument("--only-missing", default="", help="只处理缺这个字段的记录（如 sizeRaw）")
    ap.add_argument("--limit", type=int, default=0, help="最多处理几条（0=全部）")
    args = ap.parse_args()

    scraper = load_scraper()
    rows = [json.loads(l) for l in args.results.read_text(encoding="utf-8").splitlines() if l.strip()]
    targets = [
        r for r in rows
        if str(r.get("minnano_id") or "").isdigit()
        and (not args.only_missing or not (r.get("profile") or {}).get(args.only_missing))
    ]
    if args.limit:
        targets = targets[: args.limit]
    print(f"待刷新 {len(targets)} / {len(rows)} 条（缺 {args.only_missing or '全部'}）")
    if not targets:
        return

    shutil.copy2(args.results, args.results.with_suffix(".jsonl.before-refresh"))
    session = scraper.make_session(args.proxy or None)
    by_id = {r["actor_id"]: r for r in rows}
    ok = fail = 0

    for i, t in enumerate(targets, 1):
        mid = str(t["minnano_id"])
        try:
            scraper.human_pause(args.gap * 0.5, args.gap * 1.6)
            prof = parse_detail(scraper.get_soup(session, scraper.DETAIL_PATH.format(aid=mid)), mid)
            old = by_id[t["actor_id"]].get("profile") or {}
            # 新值优先，新抓不到的沿用旧的（网络抖动不该让已有资料变少）
            merged = dict(prof)
            for k in BIO_KEYS:
                if not merged.get(k) and old.get(k):
                    merged[k] = old[k]
            merged["_src"], merged["_at"] = "minnano", int(time.time())
            by_id[t["actor_id"]]["profile"] = merged
            if prof.get("aliases"):
                by_id[t["actor_id"]]["aliases"] = prof["aliases"]
                by_id[t["actor_id"]]["aliasReadings"] = prof.get("aliasReadings") or []
            if prof.get("minnano_name"):
                by_id[t["actor_id"]]["minnano_name"] = prof["minnano_name"]
            ok += 1
            filled = sum(1 for k in BIO_KEYS if merged.get(k))
            print(f"[{i}/{len(targets)}] ok  id={mid}  字段 {filled}/{len(BIO_KEYS)}")
        except scraper.SiteBlocked as e:
            fail += 1
            print(f"[{i}/{len(targets)}] 被拦：{e} —— 已停下，稍后重跑")
            break
        except Exception as e:
            fail += 1
            print(f"[{i}/{len(targets)}] error id={mid}  {type(e).__name__}: {e}")
        if i % 15 == 0:  # 中途落盘：被打断也不丢已抓的
            args.results.write_text(
                "".join(json.dumps(by_id[r["actor_id"]], ensure_ascii=False) + "\n" for r in rows),
                encoding="utf-8")

    args.results.write_text(
        "".join(json.dumps(by_id[r["actor_id"]], ensure_ascii=False) + "\n" for r in rows),
        encoding="utf-8")
    print(f"\n完成：ok {ok} · 失败 {fail} → {args.results}")
    if fail:
        sys.exit(1)


if __name__ == "__main__":
    main()
