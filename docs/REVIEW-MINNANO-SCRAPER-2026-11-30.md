# 采集中间层评审：minnano 演员资料脚本（2026-11-30）

> 对象：`scripts/minnano_scrape.py`（578 行）+ 拟定的三表落库方案
> 结论一句话：**结构是干净的，但"证据链"没建立起来** —— 解析规则全是猜的，失败又统一伪装成
> `not_found`，于是"采到 / 没采到 / 被拦"三件事在产物里长得一模一样，产物无法自证。

## 〇、证据等级声明（先说清楚我验了什么、没验什么）

| 项 | 等级 | 说明 |
|---|---|---|
| 全部代码级问题 | **静态** | 逐行读 `scripts/minnano_scrape.py`，行号已核对 |
| 与项目既有归一化规则冲突 | **静态** | 对比 `electron/server/assistant/textNormalize.ts:106-111` |
| 脱敏风险 | **实测** | `git status --porcelain -uall` 三条未跟踪：脚本 / CSV / `__pycache__/*.pyc` |
| 站点真实 DOM（选择器对不对） | **未验证** | 见下方说明 |

**为什么 DOM 未验证**：本机当前到 `www.minnano-av.com` 的 TLS 握手被直接断开
（`curl_cffi` 用 chrome / chrome120 / chrome124 / safari17_0 四种指纹均 `SSL_ERROR_SYSCALL`；
同时 `example.com` 返回 200，说明出网本身通）。所以"选择器是否命中"我无法给出实测结论，
只能给出**结论性的判断依据**：脚本里的解析层本身就写满了"方案A / 方案B / 兜底"三套并行猜测，
作者自己也不确定 DOM —— 这不是罪，但它是本项目**唯一一条实测记录失败的合理嫌疑**。

## 一、P0：会静默污染数据、且不可逆

### P0-1 失败被伪装成「没这个人」，而 `--resume` 把 `not_found` 当"已完成"永久跳过

- 位置：`safe_get()` 133-155 · `search_minnano()` 244-246 · 调用方 481-487 / 511-513 ·
  `load_existing_csv()` 423
- 链条：
  1. 403 / Cloudflare 挑战 / 超时 → `raise_for_status()` 抛错 → 被 150 行 `except Exception` 吞掉
     → 重试 3 次 → 返回 `None`；
  2. `search_minnano` 见 `None` → 返回 `[]`；
  3. 调用方见 `[]` → `pick_best_candidate` 返回 `None` → `scrape_status = "not_found"`；
  4. `--resume` 判定 `not_found` 属于"已采集" → **此后永不重试**。
- 后果：一次下午的临时封锁，会在 CSV 里永久冻结成"这些演员站点上没有"。
  数量上等于整批静默缺失，且**没有任何字段能事后区分**。
- 现在 CSV 里唯一那条 `not_found / 候选 0 条` 就落在这个不可分辨区间。

### P0-2 `status = "ok"` 不校验字段是否为空 —— 解析全错也算成功

- 位置：525-543。只要详情页 GET 成功，无论 `profile_map` 是否命中任何一个键，
  一律写 `ok`，并把 8 个字段填成空串。
- 后果：`ok` 这个状态**不携带任何"抓到了"的信息**。181 人跑完，报表"ok 170"可能实际可用 0。
  且 `--resume` 同样会把这种 `ok` 当完成，不会重抓。
- 最小修法（不改架构）：`ok` 之前加一道闸 ——
  `filled = sum(1 for v in (birthday, height_cm, bust_cm, birthplace, ...) if v)`；
  `filled == 0 → status = "empty"`（新状态），`filled < 2 → "partial"`。
  `load_existing_csv` 的 done 集合只收 `ok`。

### P0-3 产物含真实姓名，且没有 gitignore —— 直接违反本仓脱敏铁律

- **实测**：`git status --porcelain -uall` →
  `?? scripts/actress_info.csv`、`?? scripts/__pycache__/minnano_scrape.cpython-310.pyc`、`?? scripts/minnano_scrape.py`
- `.gitignore` 里没有 `scripts/*.csv`、`__pycache__/`、`*.pyc` 中的任何一条。
- 铁律：入库文本不许出现真实演员名。**CSV 就是采集产物本身**，最典型、最容易漏的那一类。
- 修法：`.gitignore` 追加 `scripts/*.csv`、`__pycache__/`、`*.pyc`；
  若确实要入库一份样例，用 `示例演员A` 之类占位另存夹具。

## 二、P1：完整性与正确性

### P1-1 别名只在「零候选」时才用；有候选但匹配不上就直接放弃

- 位置：478-487 —— `for sname in search_names: candidates = search(sname); if candidates: break`
- 语义是"**有结果就停**"，不是"**有正确结果就停**"。一个常用读音名会返回一堆同音候选 →
  `pick_best_candidate` 返回 `None` → `not_found`；**此时它的某个别名本可以精确命中，但循环已退出**。
- 修法：对每个搜索词都取 best，取到"精确匹配"立刻收工；全部搜索词都拿不到精确匹配时，
  把候选数记进 `scrape_note` 并标 `ambiguous`（而不是 `not_found`）。

### P1-2 唯一候选 / 包含匹配被无条件接受 → 抓错人不会有任何提示

- 位置：398-411。包含匹配是**双向**的（`name_norm in cn or cn in name_norm`），且
  `len(candidates) == 1` 时直接采纳。搜索"例"字能返回任何人。
- 后果：别人的生日/三围被写进本库演员的 `bio_json`，比空着更糟 —— 空着你知道没采到，
  写错了你不知道。
- 修法：`exact` / `fallback` 两档写入不同状态，`fallback` 需人工确认。

### P1-3 缺一个天然的交叉校验器：站点的作品数

- 详情页自带作品列表（数量可数）。本地有 N 部、站点只有 2 部 ⇒ 大概率抓错人。
  这一列既是最便宜的"抓对了吗"判据，也能补齐"作品清单"这条更值钱的数据线。
- 现状：CSV 里的 `work_count` 是**本地**片数，名字却像站点的 —— 语义歧义，
  天然会被人误当"站点作品数"用来判断抓错没。

### P1-4 归一化规则与项目自己的不一致

| | 去空白 | 去标点/间隔号 | 全半角 | 简繁/日新字形 |
|---|---|---|---|---|
| 脚本 `normalize_name`（91-93） | ❌（stripped 只去首尾） | ❌ | ✅ NFKC | ❌ |
| 项目 `normalizeActorName`（textNormalize.ts:106-111） | ✅ | ✅ | ❌ | ❌（另有 `toKanjiVariant`） |

- 后果：`"示例 演员A"`（中间带空格）与 `"示例演员A"` 在脚本里是两个名字、在库里是同一个
  `alias_norm`。脚本据此判"新别名"、库里 `INSERT OR IGNORE` 静默丢弃 —— 两边对"是不是同一个人"
  的答案不同，冲突处理就会错位。
- 修法：把 `normalizeActorName` 的规则抄成 Python 一份（空格 / 标点 / 小写 / NFKC），
  在文件头注明"必须与 textNormalize.ts 保持同步"。

### P1-5 没有 CSV → 三表的入库路径

- 全仓 `grep actress_info|minnano` 只命中脚本自己；`bio_json` 目前只有备份还原路径会写。
- 风险：真正落库时很容易在外挂脚本里手写一遍 UPSERT，**等于把库的写入语义实现两次**，
  下次库改字段两边就不一致。正确做法是走 `libraryRepo` 已有的 upsert 入口（或给它加一个
  `applyActorProfile()`），而不是新开一条 SQL 路径。

## 三、P2：稳定性与工程细节

| # | 位置 | 问题 | 影响 |
|---|---|---|---|
| 1 | 61 | 固定 `REQUEST_DELAY = 2.0`，无抖动 | 节奏过于机械。它需要 `impersonate` 才 200，说明有 WAF；规律 2s 是典型的可识别模式 |
| 2 | 138-147 | 只处理 429/503，没处理 403 | 见 P0-1；应把 403/挑战页当**熔断**（退出并保留进度），而不是逐条退化成 not_found |
| 3 | 150 | `except Exception` 吞掉一切（含解析/编码错） | 真相不可回溯 |
| 4 | 188-193 | `alias_query` 死代码：`{}` 从未 `.format()`，随后被 205 行的 N+1 查询替代 | 干扰阅读；删掉并改成一次 `IN (...)` 批量取别名 |
| 5 | 336 | `.find_next_sibling(text=True) or get_parent().get_text()` | 兜底会把整块文本当字段值，日期/身高的正则可能在错文本里命中 |
| 6 | 103 | `([A-Z]{1,3})カップ` 只认半角大写 | 全角 `Ｆカップ` 直接漏掉 |
| 7 | 全流程 | 只有 stdout，无日志文件 | 中断后无法复盘失败原因（CSV 有 flush，这点做得对） |
| 8 | 456-459 | `--resume` 且文件存在但为空时不会写表头 | 边角，但会造出无表头 CSV，下次 `DictReader` 读空 |
| 9 | error 状态行 | `--resume` 跳过的只有 ok/not_found，`error` 行会**追加一行重复 actor_id** | CSV 里出现同一人两行，下游需去重 |

## 四、字段设计评审

### 4.1 复用三张表：方向对，两个小判据要改

| 表/字段 | 判定 | 理由 |
|---|---|---|
| `actors.bio_json` | **可接受，但不是零成本** | 现在 UI 只定义了 `bioJson` 类型、没有任何消费方（`src/views/Actors/libraryApi.ts:46`）⇒ 无查询需求，JSON 列符合奥卡姆。**但**一旦要「按身高/罩杯/年代筛选」，JSON 列就是错的方向，必须建 `actor_bio` 结构化表或生成列。判据：**两周内会不会出现筛选？会 → 现在就建表；不会 → 别加表。** |
| `actor_site_refs.external_key = 'actressNNNNNN'` | **改成纯 id** | 前缀是"快照形态"（URL 形态会变），数字 id 才是事实。`site_id='minnano'` 已表达来源，前缀是冗余且脆的 |
| `actor_aliases` + `source='minnano'` | **要定冲突策略再写** | `alias_norm` 是**全局主键**，同一 alias 只能属于一个演员。旧艺名被复用、或两人共用一名时，`INSERT OR IGNORE` 会**静默丢别名**。要么写明"已存在即跳过并记进 scrape_note"，要么按 source 优先级覆盖 —— 不能默认静默 |

### 4.2 缺的字段（按价值排序）

1. **`minnano_work_count`** —— 最便宜的"抓对人了吗"校验器（见 P1-3）。
2. **`fetched_at` / 来源标记** —— 现在 `bio_json` 没有来源也没有时间。不必加列，
   在 JSON 里加 `{"_src":"minnano","_at":<unix>}` 两个键即可，零表结构成本。
   不加的后果：将来接第二个站点时，两边的 bio 会互相覆盖且无法判断哪来的。
3. **`kana`（读音/假名）** —— 直接决定后续搜索命中率；`minnano` 详情页与搜索结果都带。
4. `local_work_count` 改个名（现在叫 `work_count`，天然被误读）。

## 五、建议的验收方式（不依赖我这边能连站点）

| 步骤 | 做法 | 判据 |
|---|---|---|
| ① 选择器自证 | 加 `--dump-html <url>`：落一份 HTML 到 `~/.file-finder/tmp/`，脚本对同一份 HTML 跑解析 | 8 个字段至少命中 5 个；不命中说明选择器错，不是站点没有 |
| ② 三态可分辨 | 先修 P0-1/P0-2 | 用 `--limit 3 --name <一个必然存在的名字>` 跑：状态必须是 `ok` 且字段非空；再人为断网跑一次，必须是 `error/fatal` 而不是 `not_found` |
| ③ 批量前先量空字段率 | 跑 20 人后统计：`ok` 里字段全空的比例 | **>10% 就必须停**，说明解析层还在猜 |

## 六、我明确不知道的事

- minnano 详情页现在到底是 `<table>` 还是 `<dl>` 还是 `<div>`（本机被 TLS 层断掉，未验证）。
- 那条唯一 CSV 记录的 `候选 0 条` 是"站点真没有"还是"请求就被拦了" —— 现有字段不可分辨（P0-1）。
- `--resume` 在这条记录上到底跳过了没有。

---

## 附：实测补记（2026-11-30 18:30-19:10，本条推翻上文"未验证"部分）

上文说"站点 DOM 不可验证"——那是**当时本机到站点的直连被掐**，不是站点问题。改用真 Chromium + 本机代理后全部验证完毕：

| 上文结论 | 实测结果 |
|---|---|
| 搜索端点 | **错**。`search_actress.php?search_name=` → **404 File not found**。真端点 = 首页表单 `<form class="form-search" action="search_result.php">`，即 `search_result.php?search_scope=actress&search_word=&search=+Go+` |
| "CF 拦截 / 频率" 假设 | **都不成立**。首页 200、`server=cloudflare`、`cf-mitigated` 空、正文是真实页面 ⇒ 站点从未发挑战。真正的墙是**直连被按 SNI 重置**（同一 CF IP：`www.cloudflare.com` 的 SNI 通，本站的 SNI 立刻 RST）；本机系统代理 `127.0.0.1:7897` 是通的 ⇒ `curl_cffi` 必须显式 `proxies=` |
| `impersonate="chrome"` 能绕 CF | **无用功**（没有挑战可绕）；但**限速是真的**：约 10 请求 / 30 秒就撞 429 |
| 详情页模板 | `<table><tr><td><span>键</span><p>值</p></td></tr>`。没有 th/td、没有 dl/dt/dd ⇒ 上文 P0-2 的"解析全空仍报 ok"是**必然发生**，非风险 |
| 搜索结果模板 | 演员行 = `<tr><td><a href=actressNNN.html><img alt=名></a></td><td class=details><h2 class=ttl>名</h2><p class=furi>かな / Romaji</p><div class=tagarea>`；`actress_box` 出现 **0 次** |
| 字段清单 | 实际有：生年月日 / 血液型 / サイズ（`T152 / B87( Dカップ ) / W59 / H89`）/ 出身地 / **所属事務所** / **趣味・特技** / **AV出演期間** / デビュー作品 / 別名（多行）/ ブログ·公式サイト。`スリーサイズ`、`デビュー年` 这两个键**不存在** |
| `minnano_work_count` 可用 | **不成立**。详情页没有任何作品链接（实测 0 个），这条交叉校验此路不通，已从设计里删掉 |
| 搜索是否精确 | **字面匹配且挑剔**：平假名整名 0 条，前两字能搜到（那边存片假名写法）⇒ 查询必须"整名 → 前缀"两级 + 假名折叠比对 |

实测产出（20 人抽样）：ok 15 / not_found 2 / ambiguous 3；ok 的字段填充 9~12/12，
其中 身長·三围·罩杯·出道年·出演期间 **100%**，生日 94%、所属 83%、出身地 66%、血液型 55%。
