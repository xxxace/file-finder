#!/usr/bin/env python3
"""
步骤 2：拟人化抓取 minnano-av 女優资料 → results.jsonl

三条铁律（2026-11-30 实测得出，别回退）：
1. 搜索必须走 `search_result.php?search_scope=actress&search_word=…`；
   `search_actress.php` 是 **404**，旧脚本把它当"查无此人"写进了 CSV。
2. 直连会被按 SNI 重置（同一 IP 换 SNI 就通）⇒ 必须走本机代理，默认 http://127.0.0.1:7897。
3. 该站搜索是模糊的（一个名字返回几十个不相干的人）⇒ 只认**精确相等**，
   `hits[0]` 兜底等于把别人的三围写进你的库。

状态只有四种：ok / not_found / ambiguous / blocked|error。
**ok 的判据是至少 2 个资料字段非空** —— 详情页模板一改，解析全空时必须报错，不能报成功。
"""
import argparse
import csv
import json
import math
import random
import re
import sys
import time
from pathlib import Path
from urllib.parse import urlencode

from bs4 import BeautifulSoup
from curl_cffi import requests

from minnano_parse import BIO_KEYS, find_exact, name_tokens, parse_detail, parse_search

sys.stdout.reconfigure(line_buffering=True)

BASE = "https://www.minnano-av.com"
SEARCH_PATH = "/search_result.php"
DETAIL_PATH = "/actress{aid}.html"
DEFAULT_PROXY = "http://127.0.0.1:7897"
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36")
CHALLENGE_MARKS = ("just a moment", "cf-chl", "attention required", "人机验证", "access denied")


class SiteBlocked(RuntimeError):
    """403 / 挑战页 / 429 反复 —— 必须整批停下，绝不可降级成 not_found：
    `--resume` 会把 not_found 当"已完成"永久跳过，一次封锁就冻成永久缺失。"""


def human_pause(lo: float, hi: float) -> None:
    """对数正态长尾（中位≈lo）：均匀间隔太整齐，一眼可辨。"""
    g = random.lognormvariate(math.log(max(lo, 1.0)), 0.5)
    time.sleep(max(lo, min(hi, g)))


def make_session(proxy: str | None):
    s = requests.Session(impersonate="chrome")
    s.headers.update({"User-Agent": UA, "Accept-Language": "ja", "Referer": BASE + "/"})
    if proxy:
        s.proxies = {"http": proxy, "https": proxy}
    return s


def get_soup(session, path: str, params: dict | None = None) -> BeautifulSoup:
    url = BASE + path + ("?" + urlencode(params) if params else "")
    last = None
    for attempt in range(3):
        try:
            r = session.get(url, timeout=30, allow_redirects=True)
        except Exception as e:  # 网络层（含直连被按 SNI 重置）
            last = f"{type(e).__name__}: {e}"
            time.sleep(5 + attempt * 5)
            continue
        low = (r.text or "")[:6000].lower()
        if r.status_code == 429:
            # 实测：约 10 个请求 / 30 秒就撞 429。这是限速不是封禁 ⇒ 长冷却再试一次。
            if attempt == 0:
                print("    [429] 限速，冷却 75s 后重试（别去调小 --gap）")
                time.sleep(75)
                continue
            raise SiteBlocked("429 连续两次：节奏太快，今天先停")
        if r.status_code in (403, 503) or any(m in low for m in CHALLENGE_MARKS):
            raise SiteBlocked(f"HTTP {r.status_code} cf-ray={r.headers.get('cf-ray', '-')}")
        if r.status_code >= 400:
            raise SiteBlocked(f"HTTP {r.status_code}（端点不存在/被拒，先怀疑 URL 而不是站点）")
        return BeautifulSoup(r.text, "lxml")
    raise SiteBlocked(f"连续 3 次网络失败：{last}")


def export_summary(results: Path, out: Path) -> None:
    if not results.exists():
        return
    with results.open(encoding="utf-8") as fin, out.open("w", encoding="utf-8-sig", newline="") as fout:
        w = csv.writer(fout)
        w.writerow(["actor_id", "canonical_name", "minnano_id", "minnano_name", "birthday", "height_cm",
                    "bust_cm", "waist_cm", "hip_cm", "cup", "birthplace", "agency", "filled", "scraped_at"])
        for line in fin:
            try:
                r = json.loads(line)
            except Exception:
                continue
            p = r.get("profile") or {}
            w.writerow([r.get("actor_id"), r.get("canonical_name"), r.get("minnano_id"), r.get("minnano_name"),
                        p.get("birthday"), p.get("heightCm"), p.get("bustCm"), p.get("waistCm"),
                        p.get("hipCm"), p.get("cup"), p.get("birthplace"), p.get("agency"),
                        sum(1 for k in BIO_KEYS if p.get(k)), r.get("scraped_at")])


def read_jsonl_ids(path: Path, reasons: set[str] | None = None) -> set[str]:
    ids = set()
    if not path.exists():
        return ids
    for line in path.read_text(encoding="utf-8").splitlines():
        try:
            o = json.loads(line)
        except Exception:
            continue
        if reasons is not None and o.get("reason") not in reasons:
            continue
        if o.get("actor_id"):
            ids.add(str(o["actor_id"]))
    return ids


def build_queries(name: str, aliases: list[str]) -> list[str]:
    """查询阶梯。本站实测：**整名搜汉字基本搜不到**（4 字汉字名→0 行，前两字→21 行且含她；
    罗马字整串同样 21 行）。所以汉字名从"去掉末字"开始逐级缩短到 2 字。

    ⚠️ 前缀列表有上限（一页 ~20-30 行），两字前缀会漏掉同姓的更长名，多带一字的前缀才准 ⇒
       必须从长到短逐级试，不能一上来就用 2 字。
    """
    qs: list[str] = []

    def add(x: str) -> None:
        if len(x) >= 2 and x not in qs:
            qs.append(x)

    for src in [name] + aliases[:2]:
        for t in name_tokens(src):
            if len(t) < 2 or any(ch in t for ch in "（(【["):
                continue
            if t.isascii():
                add(t)  # 罗马字：整串可搜
            elif len(t) <= 2:
                add(t)
            else:
                for n in range(len(t) - 1, 1, -1):  # 4 字名 → 3 字 → 2 字
                    add(t[:n])
    return qs[:4]


def run_manual(args) -> None:
    """人工指路模式：直接用 source_address 抓详情页，**跳过搜索**。

    为什么需要它：本站的演员搜索**对名字变体极不友好**（繁体/旧名/罗马字都可能 0 条），
    人眼一搜就有、代码怎么排阶梯都排不到。既然有人给了确切的 actress 页，就别再猜。
    """
    import csv as _csv

    rows = list(_csv.DictReader(args.manual.open(encoding="utf-8-sig")))
    todo = {t.split("\t")[0]: t.split("\t")[1] for t in
            args.todo.read_text(encoding="utf-8").splitlines() if t.strip() and not t.startswith("#")}
    done = read_jsonl_ids(args.results)

    jobs = []
    for r in rows:
        url = (r.get("source_address") or "").strip()
        aid = (r.get("actor_id") or "").strip()
        m = re.search(r"actress(\d+)\.html", url)
        if not aid or not m or aid in done:
            continue
        jobs.append({"actor_id": aid, "name": todo.get(aid, r.get("主名") or ""), "mid": m.group(1)})

    print(f"人工指路 {len(jobs)} 人（已有 {len(rows)} 行，跳过已 ok / 没填地址的）")
    if not jobs:
        print("没有要跑的了。")
        return

    session = make_session(args.proxy or None)
    ok = 0
    with args.results.open("a", encoding="utf-8") as rf, args.failed.open("a", encoding="utf-8") as ff:
        for i, j in enumerate(jobs, 1):
            try:
                human_pause(args.gap * 0.5, args.gap * 1.6)
                prof = parse_detail(get_soup(session, DETAIL_PATH.format(aid=j["mid"])), j["mid"])
                filled = sum(1 for k in BIO_KEYS if prof.get(k))
                if filled < 2:
                    raise LookupError("empty_parse")
                prof["_src"], prof["_at"] = "minnano", int(time.time())
                rf.write(json.dumps({
                    "actor_id": j["actor_id"], "canonical_name": j["name"],
                    "minnano_id": j["mid"], "minnano_name": prof.get("minnano_name") or "",
                    "aliases": prof.get("aliases") or [], "profile": prof,
                    "dup_ids": [], "manual": True,
                    "scraped_at": time.strftime("%Y-%m-%dT%H:%M:%S"),
                }, ensure_ascii=False) + "\n")
                rf.flush()
                ok += 1
                print(f"[{i}/{len(jobs)}] ok  {j['name']}  id={j['mid']}  字段 {filled}/{len(BIO_KEYS)}")
            except SiteBlocked as e:
                ff.write(json.dumps({"actor_id": j["actor_id"], "name": j["name"],
                                     "reason": "blocked", "detail": str(e)}, ensure_ascii=False) + "\n")
                ff.flush()
                print(f"[{i}/{len(jobs)}] ！！被拦：{e}  已停下")
                break
            except Exception as e:
                ff.write(json.dumps({"actor_id": j["actor_id"], "name": j["name"], "reason": "error",
                                     "detail": f"{type(e).__name__}: {e}"}, ensure_ascii=False) + "\n")
                ff.flush()
                print(f"[{i}/{len(jobs)}] error {j['name']}  {type(e).__name__}: {e}")

    export_summary(args.results, args.summary)
    print(f"\n人工指路完成：ok {ok}/{len(jobs)}")


def main() -> None:
    ap = argparse.ArgumentParser(description="拟人化抓取 minnano 女優资料")
    ap.add_argument("--todo", type=Path, default=Path("todo.txt"))
    ap.add_argument("--results", type=Path, default=Path("results.jsonl"))
    ap.add_argument("--failed", type=Path, default=Path("failed.jsonl"))
    ap.add_argument("--summary", type=Path, default=Path("summary.csv"))
    ap.add_argument("--proxy", default=DEFAULT_PROXY, help="本机代理（默认 7897；传 '' 表示直连）")
    ap.add_argument("--limit", type=int, default=30, help="单批上限")
    ap.add_argument("--name", default="", help="只跑名字含此串的")
    ap.add_argument("--retry-failed", action="store_true", help="重试 not_found / ambiguous")
    ap.add_argument("--gap", type=float, default=9.0, help="相邻请求基准间隔（秒；实测 4s 必撞 429）")
    ap.add_argument("--manual", type=Path, default=None,
                    help="人工指路的 CSV（含 actor_id 与 source_address 列）：跳过搜索，直接抓那一页")
    args = ap.parse_args()

    if args.manual:
        run_manual(args)
        return

    todo = []
    for line in args.todo.read_text(encoding="utf-8").splitlines():
        if not line.strip() or line.startswith("#"):
            continue
        parts = line.split("\t")
        if len(parts) < 2:
            continue
        todo.append({"actor_id": parts[0], "name": parts[1],
                     "aliases": [a for a in (parts[2] if len(parts) > 2 else "").split("|") if a]})
    if args.name:
        todo = [t for t in todo if args.name.lower() in t["name"].lower()]

    ok_ids = read_jsonl_ids(args.results)
    # 与 javdb 工具同口径：没命中的默认**跳过**（重跑不再白撞一遍），要重试显式加 --retry-failed。
    # blocked / error 是临时状态，不进跳过集合，下次自动重试。
    skip_miss = set() if args.retry_failed else read_jsonl_ids(
        args.failed, {"not_found", "ambiguous"}) - ok_ids
    done = ok_ids | skip_miss

    queue = [t for t in todo if t["actor_id"] not in done][: args.limit]
    print(f"名单 {len(todo)} 人 · 已 ok {len(ok_ids)} · 跳过未命中 {len(skip_miss)} → 本批 {len(queue)} 人")
    if not queue:
        print("没有要跑的了。")
        return

    session = make_session(args.proxy or None)
    ok = miss = amb = err = 0
    t0 = time.time()

    with args.results.open("a", encoding="utf-8") as rf, args.failed.open("a", encoding="utf-8") as ff:
        for i, a in enumerate(queue, 1):
            queries = build_queries(a["name"], a["aliases"])
            # 比对基准是本地的**完整名**（含别名 token），不能拿前缀去比：
            # 前缀永远不等于候选完整名 —— 那样搜到了也会判成 ambiguous。
            targets: list[str] = []
            for src in [a["name"]] + a["aliases"][:2]:
                for t in name_tokens(src):
                    if t not in targets:
                        targets.append(t)
            cands, exact = [], []
            try:
                for q in queries:
                    human_pause(args.gap * 0.5, args.gap * 1.6)
                    cands += parse_search(get_soup(session, SEARCH_PATH, {
                        "search_scope": "actress", "search_word": q, "search": "+Go+"}))
                    exact = find_exact(cands, targets)
                    if exact:
                        break
                if not exact:
                    raise LookupError("ambiguous" if cands else "not_found")
                if len(exact) > 2:
                    raise LookupError("ambiguous")  # 同名条目太多：交人工，不猜

                # 同一人常有两条目（主条目 + 别名分立条目）：都抓，取字段多的那个，另一个记进 dup_ids
                best_prof, best_extra = None, {}
                for c in exact:
                    human_pause(args.gap * 0.5, args.gap * 1.6)
                    prof = parse_detail(get_soup(session, DETAIL_PATH.format(aid=c["id"])), c["id"])
                    filled = sum(1 for k in BIO_KEYS if prof.get(k))
                    if best_prof is None or filled > sum(1 for k in BIO_KEYS if best_prof.get(k)):
                        if best_prof is not None:
                            best_extra = {"dup_ids": [best_prof["minnano_id"]]}
                        best_prof = prof
                    else:
                        best_extra.setdefault("dup_ids", []).append(c["id"])
                prof = best_prof
                filled = sum(1 for k in BIO_KEYS if prof.get(k))
                if filled < 2:
                    raise LookupError("empty_parse")  # 模板变了：报错，不许报成功
                prof["_src"], prof["_at"] = "minnano", int(time.time())
                rf.write(json.dumps({
                    "actor_id": a["actor_id"], "canonical_name": a["name"],
                    "minnano_id": prof.get("minnano_id"), "minnano_name": prof.get("minnano_name") or "",
                    "aliases": prof.get("aliases") or [], "profile": prof,
                    "dup_ids": best_extra.get("dup_ids") or [],
                    "scraped_at": time.strftime("%Y-%m-%dT%H:%M:%S"),
                }, ensure_ascii=False) + "\n")
                rf.flush()
                ok += 1
                print(f"[{i}/{len(queue)}] ok  {a['name']}  id={prof.get('minnano_id')}  "
                      f"字段 {filled}/{len(BIO_KEYS)}  候选 {len(exact)}")
            except SiteBlocked as e:
                err += 1
                ff.write(json.dumps({"actor_id": a["actor_id"], "name": a["name"],
                                     "reason": "blocked", "detail": str(e)}, ensure_ascii=False) + "\n")
                ff.flush()
                print(f"[{i}/{len(queue)}] ！！被拦：{e}\n  已停下。处置见 README「被拦怎么办」。")
                break
            except LookupError as e:
                r = str(e)
                amb += r == "ambiguous"
                miss += r != "ambiguous"
                ff.write(json.dumps({"actor_id": a["actor_id"], "name": a["name"], "reason": r,
                                     "candidates": len(cands)}, ensure_ascii=False) + "\n")
                ff.flush()
                print(f"[{i}/{len(queue)}] {r:11} {a['name']}  候选 {len(cands)}")
            except Exception as e:
                err += 1
                ff.write(json.dumps({"actor_id": a["actor_id"], "name": a["name"], "reason": "error",
                                     "detail": f"{type(e).__name__}: {e}"}, ensure_ascii=False) + "\n")
                ff.flush()
                print(f"[{i}/{len(queue)}] error {a['name']}  {type(e).__name__}: {e}")
            if i % 10 == 0:
                export_summary(args.results, args.summary)
                print(f"    —— 已刷新 {args.summary}（中断也有预览）用时 {int(time.time() - t0)}s")

    export_summary(args.results, args.summary)
    print(f"\n完成：ok {ok} · not_found {miss} · ambiguous {amb} · error {err} → {args.results}")


if __name__ == "__main__":
    main()
