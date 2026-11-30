#!/usr/bin/env python3
"""
步骤 1：从 FileFinder 本地数据（零移动盘读）只读导出待补全 JavDB 资料的番号名单。

口径（与主应用一致，2026-11-30 与主人对齐）：
- **主来源 = 扫描缓存记录**（~/.file-finder/cache.sqlite，cache_entries.data_zstd）
  解压后逐条目按主应用同款 parseTitle 候选链抽番号（不认识的条目不报）；
- **资料库（library.sqlite）只用来剔除已抓齐的**（meta_updated_at 非空且标题非空），
  防止重复劳动；
- 缓存去重 + 格式兜底过滤后写 todo.txt；
- 剔除的按原因写 ignored.txt（每行 番号+原因），控制台分组展示。
"""
import argparse
import json
import re
import sqlite3
from pathlib import Path

import zstandard as zstd

# ===========================================================================
# 番号解析：逐字复刻 electron/server/assistant/match.ts 的 parseTitle 候选链。
# ⚠️ 两边必须同源 —— 主应用按什么口径抽，这里就按什么口径抽。
# ===========================================================================

ID_PATTERNS = [
    # ① FC2 系列（必须先于通用模式）：FC2-PPV-1234567 / FC2PPV-1234567
    (re.compile(r"FC2[-_ ]?PPV[-_ ]?(\d{3,8})(?![0-9A-Za-z])", re.I), lambda m: f"FC2-PPV-{m.group(1)}"),
    # ② 通用：字母段(首字符字母，允许混数字) + 分隔符 + 纯数字段
    (re.compile(r"(?<![A-Za-z0-9_])(\d{0,3}[A-Za-z][A-Za-z0-9]{1,7})[-_](\d{2,6})(?![0-9A-Za-z])"),
     lambda m: f"{m.group(1).upper()}-{m.group(2)}"),
    # ③ 数字段带单个字母前缀（TSK-S51），必须排在 ② 之后
    (re.compile(r"(?<![A-Za-z0-9_])([A-Za-z][A-Za-z0-9]{1,7})[-_]([A-Za-z]\d{1,5})(?![0-9A-Za-z])"),
     lambda m: f"{m.group(1).upper()}-{m.group(2).upper()}"),
    # ④ 日期型：6 位数字 + 2~4 位序号（Caribbean 的 MMDDYY-NNN）；左段必须 6 位
    (re.compile(r"(?<![A-Za-z0-9_])(\d{6})[-_](\d{2,4})(?![0-9A-Za-z])"),
     lambda m: f"{m.group(1)}-{m.group(2)}"),
]

PART_TAIL_RE = re.compile(r"[-_ ]?(?:cd|part|disc|disk)\s*([0-9]{1,2})$", re.I)
PART_NUM_RE = re.compile(r"[-_ ]([0-9])$")


def extract_id(s: str) -> str:
    for pat, build in ID_PATTERNS:
        m = pat.search(s)
        if m:
            return build(m)
    return ""


def parse_title(file_base: str) -> str:
    """返回番号 id（抽不到为空串）。与 match.ts parseTitle 同源。"""
    s = file_base.strip()
    s = re.sub(r"[\[\]()【】]", " ", s)
    s = re.sub(r"\s+", " ", s).strip()
    m = PART_TAIL_RE.search(s) or PART_NUM_RE.search(s)
    if m:
        s = s[: m.start()].strip()
    return extract_id(s)


def base_name(p: str) -> str:
    p = (p or "").replace("\\", "/").rstrip("/")
    return p.rsplit("/", 1)[-1] if p else ""


def query_of(name: str, at_dir: str) -> str:
    """与 scan.ts queryOf 同源：先看条目名，抽不到再看目录叶名；都抽不到 = 不报。"""
    by_self = parse_title(name)
    if by_self:
        return by_self
    return parse_title(base_name(at_dir))


# ===========================================================================
# 格式兜底过滤（在 parseTitle 之后再过一遍，做「原因」可视化）
# ===========================================================================

VALID_CODE_RE = re.compile(r"^(?=.*[A-Z])(?=.*\d)[A-Z0-9][A-Z0-9\-_]{2,30}$")
# 日期型（Caribbean MMDDYY-NNN）：主应用 parseTitle ④ 认它，这里必须同源放行
DATE_CODE_RE = re.compile(r"^\d{6}-\d{2,4}$")


def why_invalid(code: str) -> str:
    if not code:
        return "空值"
    if not code.isascii():
        return "非ASCII(含中文/日文等)"
    if not any(c.isdigit() for c in code):
        return "无数字(纯字母)"
    if DATE_CODE_RE.match(code):
        return "日期型外的纯数字(无字母)"  # 6位-2~4位已是合法番号，走不到这
    return "格式不符(长度/字符集)"


def is_valid_code(code: str) -> bool:
    if not code or not code.isascii():
        return False
    return bool(VALID_CODE_RE.match(code) or DATE_CODE_RE.match(code))


# ===========================================================================
# 缓存解包：cache_entries.data_zstd = zstd(JSON SlimFileInfo[])
# 结构复刻 electron/server/cacheCodec.ts（n=名, t=类型, d=目录缺省=文档路径）
# ===========================================================================

_DCTX = zstd.ZstdDecompressor()


def decode_entries(rel_path: str, blob: bytes) -> list[dict]:
    plain = _DCTX.decompress(blob)
    slim = json.loads(plain.decode("utf-8"))
    if not isinstance(slim, list):
        return []
    out = []
    for raw in slim:
        out.append({
            "dir": raw.get("d", rel_path) or rel_path,
            "name": raw.get("n", ""),
            "type": raw.get("t", ""),
            "ext": raw.get("e", ""),
        })
    return out


def load_work_keys_from_cache(cache_db: Path) -> tuple[set[str], list[tuple[str, str]], int]:
    """扫描缓存 → 去重后的 work_key 集合。

    ⚠️ 与主人对齐（2026-11-30）：**全部类型条目都收**（work/image/video/folder/file），
    不照抄 scan.ts 的 work/image 限制 —— 那会吞掉 300+ 条 video 垃圾名，
    违反"没进 todo 的一律进 ignored"的对账裁决。
    返回 (keys, unmatched(名称,类型), entries_total)。
    """
    conn = sqlite3.connect(f"file:{cache_db}?mode=ro", uri=True)
    cur = conn.cursor()
    rows = cur.execute(
        "SELECT rel_path, data_zstd FROM cache_entries"
    ).fetchall()
    conn.close()

    keys: set[str] = set()
    unmatched: list[tuple[str, str]] = []
    seen_unmatched: set[str] = set()
    entries_total = 0
    for rel_path, blob in rows:
        rel_path = (rel_path or "").replace("\\", "/")
        for e in decode_entries(rel_path, blob):
            entries_total += 1
            at_dir = e["dir"] or rel_path
            wk = query_of(e["name"], at_dir)
            if wk:
                keys.add(wk)
            else:
                label = e["name"].strip() or base_name(at_dir) or rel_path
                if label not in seen_unmatched:
                    seen_unmatched.add(label)
                    unmatched.append((label[:80], e["type"]))
    return keys, unmatched, entries_total


def load_completed_keys(db: Path) -> set[str]:
    """资料库只做剔除用：已抓齐（meta_updated_at 非空且标题非空）的不再抓。"""
    conn = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    cur = conn.cursor()
    rows = cur.execute("""
        SELECT DISTINCT work_key FROM works
        WHERE meta_updated_at IS NOT NULL AND TRIM(COALESCE(title, '')) != ''
    """).fetchall()
    conn.close()
    return {str(r[0]).strip().upper() for r in rows if r[0]}


def load_done_keys(jsonl_path: Path) -> set[str]:
    done: set[str] = set()
    if not jsonl_path.exists():
        return done
    with jsonl_path.open("r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
                wk = str(obj.get("work_key") or obj.get("code") or "").strip().upper()
                if wk:
                    done.add(wk)
            except json.JSONDecodeError:
                continue
    return done


def default_path(name: str) -> Path:
    return Path.home() / ".file-finder" / name


def main() -> None:
    parser = argparse.ArgumentParser(description="导出待补全 JavDB 资料的番号名单（来源=扫描缓存）")
    parser.add_argument("--cache", type=Path, default=default_path("cache.sqlite"), help="扫描缓存 cache.sqlite")
    parser.add_argument("--db", type=Path, default=default_path("library.sqlite"), help="library.sqlite（仅用于剔除已抓齐）")
    parser.add_argument("--out", type=Path, default=Path("todo.txt"), help="待补全名单输出路径")
    parser.add_argument("--ignored", type=Path, default=Path("ignored.txt"), help="剔除名单输出路径（番号+原因）")
    parser.add_argument("--results", type=Path, default=Path("results.jsonl"), help="已抓取结果文件（用于去重）")
    args = parser.parse_args()

    for p, label, flag in ((args.cache, "扫描缓存", "--cache"), (args.db, "资料库", "--db")):
        if not p.exists():
            raise SystemExit(f"找不到{label}: {p}\n请通过 {flag} 指定正确路径")

    print(f"[1/4] 正在读扫描缓存: {args.cache}")
    cache_keys, unmatched_names, entries_total = load_work_keys_from_cache(args.cache)
    print(f"      缓存条目 {entries_total} 条（全类型）：抽出番号（去重）{len(cache_keys)} 个，抽不出 {len(unmatched_names)} 条")

    print("[2/4] 剔除资料库里已抓齐的...")
    completed = load_completed_keys(args.db)
    print(f"      已抓齐 {len(completed)} 部")

    print("[3/4] 分拣：进 todo / 进 ignored（没进 todo 的一律记原因）...")
    done = load_done_keys(args.results)
    todo: list[str] = []
    ignored: list[tuple[str, str]] = []
    for wk in sorted(cache_keys):
        if wk in completed:
            ignored.append((wk, "资料库已抓齐"))
        elif wk in done:
            ignored.append((wk, "已在 results.jsonl"))
        elif not is_valid_code(wk):
            ignored.append((wk, why_invalid(wk)))
        else:
            todo.append(wk)
    for name, etype in unmatched_names:
        ignored.append((name, f"抽不出番号[{etype}]"))

    args.out.write_text("\n".join(todo) + ("\n" if todo else ""), encoding="utf-8")
    args.ignored.write_text(
        "".join(f"{wk}\t{why}\n" for wk, why in ignored), encoding="utf-8"
    )

    print("[4/4] 导出完成：")
    by_reason: dict[str, list[str]] = {}
    for wk, why in ignored:
        by_reason.setdefault(why, []).append(wk)
    for why, items in by_reason.items():
        sample = ", ".join(items[:5]) + (f" ...等{len(items)}条" if len(items) > 5 else "")
        print(f"  - 剔除[{why}] {len(items)} 条: {sample}")
    if ignored:
        print(f"  - 剔除明细全表: {args.ignored}")
    print(f"  - 待补全名单 : {len(todo)} 条 -> {args.out}")


if __name__ == "__main__":
    main()
