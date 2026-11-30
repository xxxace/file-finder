# javdb-offline 工具链审查（2026-11-30）

> 范围：`tools/javdb-offline/{1_export_todo,2_scrape_javdb,3_import_results}.py`
> 已核验：三个脚本的 SQL 与 `electron/server/libraryDb.ts` 的 schema **逐列比对全部一致**
> （works / scrape_hits / actors / actor_aliases / actor_site_refs / work_actors），字段名、主键、
> `ON CONFLICT` 目标均正确。断点续传、只读打开 DB（`mode=ro`）、COALESCE 防空覆盖写法都成立。

## P0 —— 会出事的，建议先改

### 1. 节奏与 11-30 被停用的教训直接冲突
- `2_scrape_javdb.py` 默认 `--min-delay 4.0 / --max-delay 8.5`，比主应用被封时的
  「15s/请求 + 每部停 8s」**还快一倍以上**。匿名流量在 Cloudflare 眼里不比登录账号更安全。
- 没有单批上限。纪律是「单批 ≤30 部」，这个工具默认一口气跑完整份 todo.txt。
- 建议：默认间隔提到 12~20s；加 `--limit N`（默认建议 30）；todo.txt 若超上限直接退出提醒分批。

### 2. 镜像回退对最常见的失败类型失效
- `fetch_with_fallback()` 里回退判定只认关键词
  `ssl / cert / tls / connect / timeout / resolve`。
- 但镜像返回 **403/429**（风控拦截）或 **Cloudflare 挑战页**时抛的是
  `RuntimeError("HTTP 403 风控拦截")` / `RuntimeError("触发 Cloudflare 挑战")`，
  消息不含上述关键词 → **直接 raise，不回退官网**。README 承诺的「自动回退」在
  实际最容易发生的场景上落空。
- 修法：403/429/CF 挑战三类错误在 `origin != OFFICIAL_ORIGIN` 时也应 `continue` 下一节点。

### 3. 搜索兜底 `hits[0]` 会静默错配
- `target = next((...精确匹配...), hits[0] if hits else None)`：
  精确番号匹配不上时**默认取第一条搜索结果**。
- JavDB 搜索对模糊番号会返回一堆相近片（如 `FC2-123` 匹配 `FC2-1234`），
  错配的 title/演员/封面会以 `meta_source='javdb'` 正式入库，后续不会再被步骤 1 判为待补。
- 这违背项目「命中判据要真」的既有裁决（`getVerifiedCover` 教训：空链接/错页不算命中）。
- 建议：精确匹配不上就记 `not_found`，或最多放宽到 `norm_code 前缀相等`，绝不取 hits[0]。

### 4. 产物没有 .gitignore，违反脱敏铁律
- `todo.txt / ignored.txt / results.jsonl / summary.csv / failed.jsonl` 全是**真实番号+演员名+作品名**，
  `git check-ignore` 确认当前零覆盖，`git status` 可见，极易被连带提交（铁律 7）。
- 建议：在 `tools/javdb-offline/` 加 `.gitignore`（列上述五个文件名）。

## P1 —— 值得改

5. **cover_url 是猜的，不是抓的**：`https://c0.jdbstatic.com/covers/{id[:2]}/{id}.jpg` 是拼出来的，
   详情页里有真实地址（og:image 或封面 img）。主应用对封面判据是「能下载且能解码」，
   猜错 URL 会变成入库的坏 cover_url。建议从详情页解析真实封面 URL。
6. **not_found 永远重试**：步骤 1 去重只看 results.jsonl，failed.jsonl 里的 not_found
   每轮重跑都重新发请求 → 白耗请求 + 加大风控暴露。建议默认跳过 not_found，
   需要重试时用 `--retry-failed`。
7. **步骤 3 一行坏 JSON 中断全批**：循环里 `json.loads` 无 try，导入中途崩则整批回滚
   （未 commit，数据不脏，但要重跑）。加 try + 跳过 + 计数即可。
8. **err_cnt 重复计数**：同一部重试失败会 +2，统计口径不准（纯观感问题）。

## P2 —— 顺手

9. `requirements.txt` 写 `curl_cffi>=0.7.0`，但 `IMPERSONATE_POOL` 用了 `chrome131`
   （需要 curl_cffi ≥ 0.9 才支持），旧装会 KeyError/静默异常。建议升到 `>=0.9.0`。
10. `summary.csv` 只在全部跑完才生成，中途 Ctrl+C 就没有预览。可改为每 N 部增量导出。

## 结论
结构是对的：三步分工清晰、schema 对齐无误、断点续传成立。
风险集中在**节奏**（P0-1，直接对着 11-30 的封号教训）和**回退/命中判据**（P0-2/3），
三处都是几行的小改。
