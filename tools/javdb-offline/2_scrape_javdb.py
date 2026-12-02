#!/usr/bin/env python3
"""
步骤 2：拟人化离线抓取 JavDB（纯匿名、不登录、只求稳）。
特性：
- URL 规范化（去掉多余斜杠）
- FC2 自动去除 -PPV 用于搜索（保留原始 work_key 入库）
- 严格精确匹配番号，绝不拿 hits[0] 兜底错配
- 镜像池 + 证书/TLS/403/429/CF 失败自动回退官网 (https://javdb.com)
- 触发错误立即停止，倒计时等待 2 分钟，清除缓存/Cookies/切换浏览器指纹后继续
- 单批上限控制 (--limit，默认 30)，默认间隔 12~20s
- JSONL 逐行追加写入，天然支持断点续传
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
from urllib.parse import quote

from bs4 import BeautifulSoup
from curl_cffi import requests

# 后台/管道运行时 stdout 是块缓冲 ⇒ 进度要等攒满 8KB 才吐，看起来像"卡住"。
# 这里改成逐行刷新，无论有没有 TTY 都能实时看到进度。
sys.stdout.reconfigure(line_buffering=True)

OFFICIAL_ORIGIN = "https://javdb.com"
IMPERSONATE_POOL = ["chrome120", "chrome124", "chrome131", "safari17_0", "edge101"]
LANG_POOL = [
    "en-US,en;q=0.9",
    "en-GB,en;q=0.9,zh-TW;q=0.7",
    "en-US,en;q=0.9,ja;q=0.7",
]


class LoginWall(RuntimeError):
    """站点要求登录（2026-11-30 起 javdb 搜索页/详情页均 302 到 /login）。

    ⚠️ 这一类**不是**风控风控可等可重试的问题：冷却换指纹都无效，
    必须整批中止并提示主人提供 Cookie，否则 900 部会挨个撞墙白跑。
    """


def looks_like_login_wall(resp) -> bool:
    url = str(getattr(resp, "url", "") or "")
    if "/login" in url:
        return True
    head = (resp.text or "")[:4000]
    return "Sign in | JavDB" in head


def norm_url(origin: str, path: str) -> str:
    return origin.rstrip("/") + "/" + path.lstrip("/")


def norm_code(s: str) -> str:
    return re.sub(r"[^A-Z0-9]", "", s.upper())


def to_search_query(work_key: str) -> str:
    """FC2 去除 -PPV（如 FC2-PPV-123456 -> FC2-123456）"""
    q = work_key.strip().upper()
    q = re.sub(r"^(FC2)[-_]?PPV[-_]?", r"\1-", q)
    return q


def create_fresh_session(prev_fp: str | None = None) -> tuple[requests.Session, str]:
    choices = [fp for fp in IMPERSONATE_POOL if fp != prev_fp] or IMPERSONATE_POOL
    fp = random.choice(choices)
    session = requests.Session(impersonate=fp)
    session.headers.update({"Accept-Language": random.choice(LANG_POOL)})
    return session, fp


def cooldown_and_reset(session: requests.Session | None, prev_fp: str, seconds: int = 120) -> tuple[requests.Session, str]:
    """立即停止，等待 2 分钟，清除缓存和身份/指纹，重建会话"""
    if session is not None:
        try:
            session.cookies.clear()
            session.close()
        except Exception:
            pass
    print(f"\n[冷却] 触发异常/风控，立即暂停 {seconds} 秒并重置身份与指纹...")
    for rem in range(seconds, 0, -10):
        print(f"  -> 冷却倒计时: {rem}s ...", flush=True)
        time.sleep(min(10, rem))
    new_session, new_fp = create_fresh_session(prev_fp)
    print(f"[恢复] 已清除缓存与 Cookies，切换指纹为 {new_fp}，继续任务。\n")
    return new_session, new_fp


DAILY_COUNT_FILE = Path(__file__).with_name("daily-count.json")


def load_daily_counter() -> dict:
    """每日计数器：{'date': 'YYYY-MM-DD', 'count': N}，跨天自动归零。"""
    today = time.strftime("%Y-%m-%d")
    try:
        data = json.loads(DAILY_COUNT_FILE.read_text(encoding="utf-8"))
        if data.get("date") == today:
            return {"date": today, "count": int(data.get("count") or 0)}
    except Exception:
        pass
    return {"date": today, "count": 0}


def bump_daily_counter() -> None:
    """每处理一部就 +1 落盘（崩溃/断电也不丢计数）。"""
    data = load_daily_counter()
    data["count"] += 1
    try:
        DAILY_COUNT_FILE.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    except Exception:
        pass


def load_seen(path: Path, only_not_found: bool = False) -> set[str]:
    seen: set[str] = set()
    if not path.exists():
        return seen
    with path.open("r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
                if only_not_found and obj.get("reason") != "not_found":
                    continue
                wk = str(obj.get("work_key") or "").strip().upper()
                if wk:
                    seen.add(wk)
            except json.JSONDecodeError:
                continue
    return seen


def parse_search_hits(html: str) -> list[dict]:
    soup = BeautifulSoup(html, "lxml")
    hits = []
    for item in soup.select(".movie-list .item"):
        a = item.select_one('a[href^="/v/"]')
        if not a:
            continue
        href = a.get("href", "")
        m = re.match(r"^/v/([A-Za-z0-9]{3,10})", href)
        if not m:
            continue
        code_el = item.select_one(".video-title strong")
        hits.append({
            "id": m.group(1),
            "code": code_el.get_text(strip=True) if code_el else "",
            "title": a.get("title", "") or "",
        })
    return hits


def parse_detail(html: str, work_key: str, javdb_id: str) -> dict:
    soup = BeautifulSoup(html, "lxml")
    h2 = soup.select_one("h2.title.is-4")
    title_el = h2.select_one("strong.current-title") if h2 else None
    code_el = h2.select_one("strong") if h2 else None

    # 优先从详情页提取真实封面 URL，提取不到再回退规则拼接
    og_img = soup.select_one('meta[property="og:image"]')
    cover_img = soup.select_one("img.video-cover")
    cover_url = (
        (og_img.get("content") if og_img else None)
        or (cover_img.get("src") if cover_img else None)
        or f"https://c0.jdbstatic.com/covers/{javdb_id[:2]}/{javdb_id}.jpg"
    )

    meta = {
        "work_key": work_key,
        "javdb_id": javdb_id,
        "code": code_el.get_text(strip=True) if code_el else work_key,
        "title": title_el.get_text(strip=True) if title_el else "",
        "cover_url": cover_url.strip(),        "release_date": "",
        "duration": "",
        "director": "",
        "studio": "",
        "publisher": "",
        "series": "",
        "tags": [],
        "actors": [],
    }

    for block in soup.select(".movie-panel-info .panel-block"):
        strong = block.select_one("strong")
        val_el = block.select_one(".value")
        if not strong or not val_el:
            continue
        key = strong.get_text(strip=True).rstrip(":：").lower()
        val_text = val_el.get_text(" ", strip=True)

        if key in ("released date", "日期", "發行日期", "发行日期"):
            meta["release_date"] = val_text
        elif key in ("duration", "時長", "时长"):
            meta["duration"] = val_text
        elif key in ("director", "導演", "导演"):
            meta["director"] = val_text
        elif key in ("maker", "片商", "製作商", "制作商"):
            meta["studio"] = val_text
        elif key in ("publisher", "發行", "发行"):
            meta["publisher"] = val_text
        elif key in ("series", "系列"):
            meta["series"] = val_text
        elif key in ("tags", "類別", "类别"):
            meta["tags"] = [a.get_text(strip=True) for a in val_el.select("a") if a.get_text(strip=True)]
        elif key in ("actor(s)", "演員", "演员"):
            actors = []
            for a in val_el.select('a[href*="/actors/"]'):
                name = a.get_text(strip=True)
                if not name:
                    continue
                # ⚠️ 性别在链接的 class 上：<a class="actor-female" ...>（2026-11-30 实测）
                #    旧写法看 a.next_sibling 的 ♀/♂ 文本节点 —— 站点早就改成 class 了，
                #    结果 228 个演员全是 unknown。
                cls = " ".join(a.get("class") or [])
                gender = "unknown"
                if "actor-female" in cls:
                    gender = "female"
                elif "actor-male" in cls:
                    gender = "male"
                else:
                    nxt = a.next_sibling
                    if nxt is not None:
                        txt = nxt if isinstance(nxt, str) else nxt.get_text(" ", strip=True)
                        if "♀" in txt:
                            gender = "female"
                        elif "♂" in txt:
                            gender = "male"
                actors.append({"name": name, "link": a.get("href", ""), "gender": gender})
            # javdb 只给**女演员**打 `actor-female` class，男演员是裸链接（无 class）。
            # ⇒ 同一演员块里若已有 female，其余未标注的按 male 处理（实测样本：裸链接，演员页 Male）。
            # 整块一个 female 都没有时保持 unknown，不猜。
            if any(x["gender"] == "female" for x in actors):
                for x in actors:
                    if x["gender"] == "unknown":
                        x["gender"] = "male"
            meta["actors"] = actors

    # ⚠️ 空标题 = 详情页不是真详情（登录墙/结构变了）。按「命中=真拿到数据」的判据
    #    不许当成功写盘 —— 否则 results.jsonl 全是空壳，导入后污染资料库。
    if not meta["title"]:
        raise ValueError("详情页无标题（未登录或被跳登录页），不记成功")

    return meta


def fetch_with_fallback(
    session: requests.Session,
    origins: list[str],
    path: str,
    proxy: str | None,
) -> tuple[str, str]:
    last_err: Exception | None = None
    proxies = {"http": proxy, "https": proxy} if proxy else None
    for origin in origins:
        url = norm_url(origin, path)
        try:
            resp = session.get(url, proxies=proxies, timeout=25, allow_redirects=True)
            if looks_like_login_wall(resp):
                raise LoginWall(f"站点要求登录，已跳 {resp.url}（需要 --cookie）")
            if resp.status_code in (403, 429):
                raise RuntimeError(f"HTTP {resp.status_code} 风控拦截 ({origin})")
            resp.raise_for_status()
            if "Just a moment..." in resp.text or "cf-browser-verification" in resp.text:
                raise RuntimeError(f"触发 Cloudflare 挑战 ({origin})")
            return resp.text, origin
        except Exception as e:
            last_err = e
            if origin != OFFICIAL_ORIGIN:
                print(f"  [回退] {origin} 失败 ({e})，切换下一节点...")
                continue
            raise
    raise RuntimeError(f"所有节点均失败: {last_err}")


def export_summary_csv(results_path: Path, csv_path: Path) -> None:
    if not results_path.exists():
        return
    with results_path.open("r", encoding="utf-8") as fin, csv_path.open("w", encoding="utf-8-sig", newline="") as fout:
        writer = csv.writer(fout)
        writer.writerow(["work_key", "javdb_id", "title", "release_date", "studio", "actors", "tags"])
        for line in fin:
            if not line.strip():
                continue
            try:
                r = json.loads(line)
                writer.writerow([
                    r.get("work_key", ""),
                    r.get("javdb_id", ""),
                    r.get("title", ""),
                    r.get("release_date", ""),
                    r.get("studio", ""),
                    "|".join(a["name"] for a in r.get("actors", [])),
                    "|".join(r.get("tags", [])),
                ])
            except Exception:
                continue


def fmt_eta(seconds: float) -> str:
    m, s = divmod(int(max(0, seconds)), 60)
    h, m = divmod(m, 60)
    return f"{h:02d}:{m:02d}:{s:02d}"


def human_pause(lo: float, hi: float) -> float:
    """拟人化间隔：对数正态长尾（中位数≈lo，尾巴拖到 hi）。

    ⚠️ 不用 uniform：均匀分布的间隔**太整齐**，站点做间隔方差检验一眼就能分出来；
       真人浏览是长尾（多数十几秒、偶尔几分钟）。sigma=0.5 ⇒ 约 16% 概率超过 2×lo。
    """
    g = random.lognormvariate(math.log(max(lo, 1.0)), 0.5)
    return max(lo, min(hi, g))


def main() -> None:
    parser = argparse.ArgumentParser(description="拟人化离线抓取 JavDB（纯匿名稳健模式）")
    parser.add_argument("--todo", type=Path, default=Path("todo.txt"), help="待补全名单")
    parser.add_argument("--results", type=Path, default=Path("results.jsonl"), help="成功结果 JSONL")
    parser.add_argument("--failed", type=Path, default=Path("failed.jsonl"), help="失败/未找到记录 JSONL")
    parser.add_argument("--csv", type=Path, default=Path("summary.csv"), help="顺手导出的预览 CSV")
    parser.add_argument("--proxy", type=str, default=None, help="本机代理，如 http://127.0.0.1:7890")
    parser.add_argument("--mirrors", type=str, default="", help="可选：逗号分隔镜像域名，失败自动回退官网")
    parser.add_argument("--min-delay", type=float, default=15.0, help="最小请求间隔(秒，长尾分布中位数)")
    parser.add_argument("--max-delay", type=float, default=45.0, help="最大请求间隔(秒，长尾上限)")
    parser.add_argument("--limit", type=int, default=40, help="单批最大抓取数量（默认40，0表示不限制）")
    parser.add_argument("--daily-limit", type=int, default=120,
                        help="每日总量硬闸（默认120 = 3批×40；跨天自动重置；0表示不限）")
    parser.add_argument("--cooldown", type=int, default=120, help="触发错误后的冷却秒数（默认120秒）")
    parser.add_argument("--retry-failed", action="store_true", help="重试之前 failed.jsonl 中记录为 not_found 的条目")
    parser.add_argument("--cookie", type=str, default="", help="登录 Cookie（留空则自动读 javdb-cookie.txt）")
    args = parser.parse_args()

    if not args.todo.exists():
        raise SystemExit(f"找不到待补全名单: {args.todo}")

    origins = [m.strip().rstrip("/") for m in args.mirrors.split(",") if m.strip()]
    if OFFICIAL_ORIGIN not in origins:
        origins.append(OFFICIAL_ORIGIN)

    done = load_seen(args.results)
    if not args.retry_failed:
        done |= load_seen(args.failed, only_not_found=True)

    todos = [line.strip().upper() for line in args.todo.read_text(encoding="utf-8").splitlines() if line.strip()]
    todos = [wk for wk in todos if wk not in done]

    # 每日总量硬闸：跨天自动重置。防的不是"手滑多跑一批"，是"连跑一整天把号跑死"
    # （11-30 主号 60 多部后被停用 24h）。计数覆盖"处理过的条目"（含查无/失败）。
    daily = load_daily_counter()
    if args.daily_limit > 0:
        remaining = args.daily_limit - daily["count"]
        if remaining <= 0:
            print(f"今日已处理 {daily['count']} 部，达到 --daily-limit {args.daily_limit} 上限，明天再来。")
            return
        print(f"今日已处理 {daily['count']}/{args.daily_limit} 部，本批最多 {remaining} 部")
    else:
        remaining = None

    cap = args.limit if args.limit > 0 else len(todos)
    if remaining is not None:
        cap = min(cap, remaining)
    if len(todos) > cap:
        print(f"待抓取共 {len(todos)} 部，本批只处理前 {cap} 部（稳健分批）。")
        todos = todos[:cap]

    total = len(todos)
    print(f"本批待抓取: {total} 部 (已跳过 {len(done)} 部) | 节点: {origins} | 冷却: {args.cooldown}s")
    if total == 0:
        return

    session, fp = create_fresh_session()
    cookie = args.cookie.strip()
    if not cookie:
        # 默认读 0_login.py 导出的登录态（javdb 已要求登录）
        cookie_file = Path(__file__).with_name("javdb-cookie.txt")
        if cookie_file.exists():
            cookie = cookie_file.read_text(encoding="utf-8").strip()
            print("[登录] 已载入 javdb-cookie.txt")
    if cookie:
        session.headers.update({"Cookie": cookie})
        print("[登录] 已注入登录 Cookie")
    else:
        print("[登录] ⚠️ 无 Cookie：javdb 现在免登录看不了，请先跑 0_login.py")
    start_ts = time.time()
    ok_cnt = 0
    miss_cnt = 0
    err_cnt = 0
    aborted = False

    try:
        for idx, wk in enumerate(todos, 1):
            query = to_search_query(wk)
            pct = idx / total * 100
            elapsed = time.time() - start_ts
            eta = (elapsed / idx) * (total - idx) if idx > 1 else 0
            q_hint = f" (搜索词: {query})" if query != wk else ""
            print(f"[{idx}/{total} {pct:5.1f}% | ETA {fmt_eta(eta)} | 成功:{ok_cnt} 查无:{miss_cnt} 错:{err_cnt}] {wk}{q_hint}")

            # 候选搜索词：原词 + 去前导 0 变体（2026-12-02 主人实测：站点常把
            # TST-0xx 收录为 TST-xx，带 0 搜不到、去 0 才搜得到）
            alt_query = re.sub(r"-0+(\d)", r"-\1", query)
            candidates = [query] + ([alt_query] if alt_query != query else [])

            for attempt in range(2):
                try:
                    target = None
                    used_origin = origins[0]
                    for ci, cq in enumerate(candidates):
                        search_html, used_origin = fetch_with_fallback(
                            session, origins, f"search?q={quote(cq)}&f=all&locale=en", args.proxy
                        )
                        hits = parse_search_hits(search_html)
                        # 严格精确匹配，绝不拿 hits[0] 兜底错配。
                        # 去 0 变体放宽一位：站点收录码可能保留原 0（TST-015），
                        # 归一时把「字母前缀后的前导 0」抹掉再比（TST060==TST60）。
                        def loose(s: str) -> str:
                            return re.sub(r"^([A-Z]+)0+", r"\1", norm_code(s))
                        if ci == 0:
                            target = next((h for h in hits if norm_code(h["code"]) == norm_code(cq)), None)
                        else:
                            target = next((h for h in hits if loose(h["code"]) == loose(cq)), None)
                        if target:
                            break
                        if ci < len(candidates) - 1:
                            time.sleep(random.uniform(5.0, 12.0))  # 两个候选之间也像人在翻页
                    if not target:
                        with args.failed.open("a", encoding="utf-8") as ff:
                            ff.write(json.dumps({"work_key": wk, "query": query, "reason": "not_found"}, ensure_ascii=False) + "\n")
                        miss_cnt += 1
                        print("  -> 查无此片（无精确匹配）")
                    else:
                        time.sleep(random.uniform(5.0, 12.0))
                        detail_html, _ = fetch_with_fallback(
                            session, [used_origin, OFFICIAL_ORIGIN], f"v/{target['id']}?locale=en", args.proxy
                        )
                        meta = parse_detail(detail_html, wk, target["id"])
                        with args.results.open("a", encoding="utf-8") as rf:
                            rf.write(json.dumps(meta, ensure_ascii=False) + "\n")
                        ok_cnt += 1
                        print(f"  -> 成功: {meta['title'][:45]}")
                    break
                except LoginWall as e:
                    # 登录墙：冷却换指纹无效，立刻中止整批（不空烧剩余条目）
                    print(f"  -> 登录墙，整批中止：{e}")
                    aborted = True
                    break
                except Exception as e:
                    print(f"  -> 异常: {e}")
                    if attempt == 0:
                        session, fp = cooldown_and_reset(session, fp, args.cooldown)
                    else:
                        err_cnt += 1
                        with args.failed.open("a", encoding="utf-8") as ff:
                            ff.write(json.dumps({"work_key": wk, "query": query, "reason": str(e)}, ensure_ascii=False) + "\n")
                        print("  -> 重试仍失败，记入 failed.jsonl 并继续下一部")

            if aborted:
                break

            bump_daily_counter()

            if idx % 10 == 0:
                export_summary_csv(args.results, args.csv)

            if idx < total:
                # 每 12 部一次长休息（模拟"看了一会儿"），其余走长尾短间隔；
                # 另有 12% 概率插一次 45~120s 的中等停顿，打散节奏。
                if idx % 12 == 0:
                    rest = random.uniform(60.0, 180.0)
                    print(f"[休息] 已处理 {idx} 部，模拟浏览停顿 {rest:.0f}s ...")
                    time.sleep(rest)
                else:
                    gap = human_pause(args.min_delay, args.max_delay)
                    if random.random() < 0.12:
                        gap += random.uniform(45.0, 120.0)
                    time.sleep(gap)
    finally:
        export_summary_csv(args.results, args.csv)
        print(f"\n本批结束！成功: {ok_cnt} | 查无: {miss_cnt} | 异常: {err_cnt} | 预览: {args.csv}")


if __name__ == "__main__":
    main()
