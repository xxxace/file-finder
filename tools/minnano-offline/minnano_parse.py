#!/usr/bin/env python3
"""
minnano-av 解析与匹配（纯函数，无网络、无 IO）

结构与口径都来自 2026-11-30 的实测页面，别再按"猜测的选择器"改写：
  搜索行   <tr><td><a href=actressNNN.html><img alt=名></a></td>
           <td class=details><h2 class=ttl>名</h2><p class=furi>かな / Romaji</p><div class=tagarea>…</div></td></tr>
  详情页   <table><tr><td><span>键</span><p>值</p></td></tr></table>   ← 没有 th/td、没有 dl/dt/dd
"""
import re

BIO_KEYS = [
    "birthday", "bloodType", "heightCm", "bustCm", "waistCm", "hipCm",
    "cup", "birthplace", "debutYear", "agency", "hobby", "activeYears",
    "sizeRaw", "shoeSize",
]


def norm_name(s: str) -> str:
    """与 electron/server/assistant/textNormalize.ts 的 normalizeActorName 逐字对齐。

    ⚠️ 不能用 NFKC+strip 了事：那边会去掉内空格与间隔号，判"同一个人"的口径必须一致。
    """
    s = re.sub(r"[\s\u3000]+", "", s or "")
    s = re.sub(r"[·・.,，。!！?？~～\-—–_/\\()（）]", "", s)
    return s.lower()


def fold_kana(s: str) -> str:
    """片假名 → 平假名（只用于"找人"时的比对，不改写入库的原文）。

    ⚠️ 实测：本地同一个名字（平假名写法）在本站存的是片假名写法，整名搜直接 0 条；
       不折假名就永远找不到 —— 但别名仍按原样落库，别把折过的写进去。
    """
    return "".join(
        chr(ord(ch) - 0x60) if "\u30a1" <= ch <= "\u30f6" else ch for ch in (s or "")
    )


def match_key(s: str) -> str:
    return fold_kana(norm_name(s))


def name_tokens(s: str) -> list[str]:
    """对齐 textNormalize.actorNameTokens：原文 + 去括号外壳 + 括号内 + 分隔符切分。

    ⚠️ 本地主名常是罗马字，本站用汉字+假名；别名 `罗马字（汉字名）` 整串拿去搜永远搜不到，
       必须把括号里的汉字名单独当查询词。
    """
    out: list[str] = []

    def add(x: str) -> None:
        x = (x or "").strip()
        if x and x not in out:
            out.append(x)

    add(s)
    add(re.sub(r"[（(\[【][^）)\]】]*[）)\]】]", " ", s or ""))
    for inner in re.findall(r"[（(\[【]([^）)\]】]+)[）)\]】]", s or ""):
        add(inner)
    for part in list(out):
        for sub in re.split(r"[/、|,，]+", part):
            add(sub)
    return out


def parse_search(soup) -> list[dict]:
    """只认演员行：必须带 h2.ttl（作品行是 td.t9 + 标题，没有 ttl/furi）。

    ⚠️ 搜索无演员命中时，页面会回落成**作品**结果，那些行里也有 actress 链接
       （演职员列）。不加这道闸，作品标题会被当成"候选演员名"，把 not_found 误报成 ambiguous。
    """
    out, seen = [], set()
    for tr in soup.select("tr"):
        h2 = tr.select_one("h2.ttl")
        if not h2:
            continue
        a = h2.select_one('a[href*="actress"]') or tr.select_one('a[href*="actress"]')
        if not a:
            continue
        m = re.search(r"actress(\d+)\.html", a.get("href", ""))
        if not m or m.group(1) in seen:
            continue
        seen.add(m.group(1))
        furi = tr.select_one("p.furi")
        out.append({
            "id": m.group(1),
            "name": h2.get_text(strip=True),
            "kana": furi.get_text(strip=True) if furi else "",
            "tags": [t.get_text(strip=True) for t in tr.select(".tagarea a")],
        })
    return [c for c in out if c["name"]]


def cand_keys(c: dict) -> list[str]:
    """候选的可用写法：名字（含括号内外）、假名、罗马字。

    ⚠️ 本站条目名常带括号后缀（`汉字名（罗马字）`），直接整串比对永远不等；
       本地主名却可能正是括号里那半截 ⇒ 必须把 name_tokens 的结果一起纳入比对。
    """
    keys: list[str] = []
    for k in name_tokens(c.get("name", "")):
        keys.append(k)
    for part in re.split(r"[/／]", c.get("kana") or ""):
        for k in name_tokens(part):
            keys.append(k)
    return [k for k in keys if len(k) >= 2]


def find_exact(cands: list[dict], queries: list[str]) -> list[dict]:
    """返回所有精确相等的候选（可能是 0 / 1 / 多个）。

    该站搜索是模糊的（一个名字返回几十个不相干的人），`hits[0]` 兜底 = 把别人的三围写进你的库。
    但也要接住"同一人两条目"（主条目 + 别名分立条目），所以返回列表而不是单个。
    """
    want = {match_key(q) for q in queries if q.strip()}
    return [c for c in cands if any(match_key(k) in want for k in cand_keys(c))]


def split_alias(raw: str) -> list[dict]:
    """`名字 （かな / Romaji）` → [{"name","kana","romaji"}]，三段全都留着。

    ⚠️ 不能按 `/` 直接切字符串：`/` 同时是"名字 <-> 读音"的分隔符，切完必然出现半截括号。
    ⚠️ 也不能只留名字：かな 是**搜索命中的关键**（本站按读音也能搜到人），罗马字是第三种写法，
       丢掉任何一个，下次匹配别人就得靠猜。半角括号（`示例名(后缀)`）属于名字本体，保留。
    """
    v = (raw or "").strip()
    if not v:
        return []
    m = re.match(r"^(?P<name>.*?)\s*（(?P<inside>[^）]*)）\s*$", v)
    if not m:
        return [{"name": v, "kana": "", "romaji": ""}]
    parts = [p.strip() for p in re.split(r"[/／]", m.group("inside"))]
    return [{
        "name": m.group("name").strip(),
        "kana": parts[0] if parts and len(parts[0]) >= 2 else "",
        "romaji": parts[1] if len(parts) > 1 and len(parts[1]) >= 2 else "",
    }]


def parse_size(val: str, info: dict) -> None:
    """`T156 / B116(O) / W59 / H83 / S23.5` —— 按字母锚定，别用 findall(数字)。

    官网这一整行本身就是**最准确的三围表达**（含 T 身高、括号里的罩杯、S 鞋码），
    所以原文另存 `sizeRaw`：页面上照原样显示，比拆成四格再拼回去更可信。
    """
    info["sizeRaw"] = (val or "").strip()
    m = re.search(r"S\s*(\d{2}(?:\.\d)?)", val)
    if m:
        info["shoeSize"] = m.group(1)
    for key, pat in (("heightCm", r"T\s*(\d{2,3})"), ("bustCm", r"B\s*(\d{2,3})"),
                     ("waistCm", r"W\s*(\d{2,3})"), ("hipCm", r"H\s*(\d{2,3})")):
        m = re.search(pat, val)
        if m:
            info[key] = m.group(1)
    m = re.search(r"([A-Z]{1,3})\s*カップ", val)
    if not m:
        m = re.search(r"[(（]\s*([A-Z]{1,3})\s*[)）]", val)   # 官网写法：B116(O)
    if m:
        info["cup"] = m.group(1)


def parse_detail(soup, aid: str) -> dict:
    info = {k: "" for k in BIO_KEYS}
    info.update({"minnano_id": aid, "minnano_name": "", "kana": "", "romaji": "",
                 "aliases": [], "aliasReadings": [], "tags": []})

    head = soup.select_one("table tr h2") or soup.select_one("h2")
    if head:
        raw = head.get_text(" ", strip=True)
        info["minnano_name"] = re.split(r"[\s（(]", raw, 1)[0].strip()
        m = re.search(r"[（(]([^/）)]*)/\s*([^）)]*)[）)]", raw)
        if m:
            info["kana"], info["romaji"] = m.group(1).strip(), m.group(2).strip()

    kv: dict[str, list[str]] = {}
    for tr in soup.select("table tr"):
        sp, p = tr.select_one("span"), tr.select_one("p")
        if sp and p:
            kv.setdefault(sp.get_text(strip=True), []).append(p.get_text(" ", strip=True))

    def one(key: str) -> str:
        vals = kv.get(key) or []
        return vals[0].strip() if vals else ""

    m = re.search(r"(\d{4})年\s*(\d{1,2})月\s*(\d{1,2})日", one("生年月日"))
    if m:
        info["birthday"] = f"{m.group(1)}-{int(m.group(2)):02d}-{int(m.group(3)):02d}"
    info["bloodType"] = one("血液型").replace("型", "").strip()
    info["birthplace"] = one("出身地")
    info["agency"] = one("所属事務所")
    info["hobby"] = one("趣味・特技")
    info["activeYears"] = one("AV出演期間")
    parse_size(one("サイズ"), info)
    m = re.search(r"(\d{4})", one("AV出演期間"))
    if m:
        info["debutYear"] = m.group(1)

    for v in kv.get("別名") or []:
        # 站点一条别名的真实形态：`名字 （かな / Romaji）`，整段算**一个**别名。
        # ⚠️ 曾按 `/` 切整段 ⇒ `示例名 （かな / Romaji）` 被劈成
        #    "示例名 （かな" + "Romaji）" 两截（括号只剩一半）。
        #    正确做法：先按全角括号剥壳，壳里第二段（Romaji）单独当别名，两段都收。
        for rd in split_alias(v):
            name = rd["name"]
            if not name or len(name) < 2:
                continue
            if norm_name(name) == norm_name(info["minnano_name"]):
                continue
            if rd not in info["aliasReadings"]:
                info["aliasReadings"].append(rd)
            for v2 in (name, rd["romaji"]):
                if len(v2) >= 2 and v2 not in info["aliases"]:
                    info["aliases"].append(v2)
    info["tags"] = [t.get_text(strip=True) for t in soup.select(".tagarea a")]
    return info
