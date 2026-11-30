# minnano-av 离线补资料工具

给资料库里的演员补「生日 / 三围 / 出身地 / 所属 / 出道年」等资料，站点只有 **minnano-av**。
形态与 `tools/javdb-offline/` 一致：导出名单 → 抓 → 导回库，全程可中断续跑。

## 安装

```bash
cd tools/minnano-offline
pip install -r requirements.txt
```

## 使用步骤

### 0.（可选）诊断窗 —— 只在这个站"打不开/抓不到"时用

```bash
cd tools/minnano-offline
env -u ELECTRON_RUN_AS_NODE ./../../node_modules/electron/dist/electron.exe 0_probe.cjs --name "示例演员A"
```

- 真 Chromium 弹窗，F5 重载、Ctrl+S 存 HTML、Esc 关窗；产物落 `~/.file-finder/tmp/minnano-probe/`（仓库外）。
- 它就是"到底卡在第几步"的判据：DNS/TLS 断 ⇒ errorCode；CF 挑战 ⇒ 200 但正文是人机验证；端点错 ⇒ 404。
- ⚠️ 必须用 `env -u ELECTRON_RUN_AS_NODE` 直接调 `electron.exe`；`npx electron` 会退化成纯 node。

### 1. 导出待补名单

```bash
python 1_export_todo.py
```

- 只读打开 `~/.file-finder/library.sqlite`（`mode=ro`，不在库目录留 `-wal/-shm`）。
- 口径与演员墙一致：性别非 male、有头像、作品数 ≥1 → `todo.txt`（actor_id / 主名 / 本地别名）。
- 淘汰原因计数写 `ignored.txt`。

### 2. 抓取

```bash
python 2_scrape_minnano.py                  # 默认单批 30 人
python 2_scrape_minnano.py --limit 3        # 小批量验证
python 2_scrape_minnano.py --name "示例"     # 只跑名字含此串的
python 2_scrape_minnano.py --retry-failed   # 重试 not_found / ambiguous
python 2_scrape_minnano.py --limit 0        # 只看队列（已 ok / 跳过 / 待跑），不发请求
```

- **必须走本机代理**（默认 `http://127.0.0.1:7897`，用 `--proxy ''` 关掉）。直连会被按 SNI 重置。
- 节奏：默认 `--gap 9`（对数正态 4.5~14s）+ 每 10 人刷新一次 `summary.csv`。
  **实测 `--gap 4` 约 10 个请求就撞 429**，别再往小调。
- 结果逐行追加 `results.jsonl`（中断直接重跑，自动跳过已 ok 的）。
- `failed.jsonl` 记四种原因：`not_found` / `ambiguous` / `blocked` / `error`。**不会把"被拦"写成"没这人"。**

### 3. 导回资料库

```bash
python 3_import_results.py            # 预演，不写
python 3_import_results.py --apply    # 真写（先关掉 FileFinder）
```

- 写三处：`actors.bio_json`（合并，保留别的来源的键，附 `_src/_at`）、`actor_aliases`（`source='minnano'`）、
  `actor_site_refs`（`site_id='minnano'`，`external_key` 是**纯数字 ID**）。
- 写前自动备份 `library-before-minnano-<时间>.sqlite`；单事务提交。
- `alias_norm` 与 `textNormalize.ts: normalizeActorName` 逐字一致（它是全局主键，口径不一致会让人分裂）。
  别名已被别的演员占用时**不覆盖**，只在控制台报数，留人工裁决。

## 被拦怎么办

1. `blocked` 出现就说明整批已停（不会继续硬撞）。**先别重跑**。
2. 等 30~60 分钟；要看现场就跑步骤 0 的诊断窗。
3. 确认能打开后，把 `--gap` 调大（例如 15）再跑；连续两天被拦就降到每批 10 人。

## 三条教训（写在这儿，防止有人"优化"回去）

| 坑 | 现象 | 判据 |
|---|---|---|
| 搜索端点是 `search_result.php?search_scope=actress&search_word=` | `search_actress.php` 返回 **404**，脚本当成"查无此人" | 首页 `<form class="form-search" action="search_result.php">` |
| 搜索是模糊的 | 搜一个名返回几十个不相干的人 | 只认**精确相等**（名字/假名/罗马字，含括号内外拆分）；同名条目 >2 交人工 |
| 详情页是 `<span>键</span><p>值</p>` | th/td、dl/dt/dd 一个都没有 | 解析后**字段 < 2 个非空就报 `empty_parse`**，不许报 ok |

## 产物

| 文件 | 内容 | 入库 |
|---|---|---|
| `todo.txt` | 待补名单 | ❌ gitignore（含真名） |
| `results.jsonl` | 每人一行 JSON（profile + 别名 + minnano_id + dup_ids） | ❌ gitignore |
| `failed.jsonl` | 失败原因 | ❌ gitignore |
| `summary.csv` | 人类可读预览，每 10 人刷新 | ❌ gitignore |
