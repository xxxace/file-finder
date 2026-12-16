# 方案（第六版）· minnano 演员资料补全接入程序（2026-12-16）

> 状态：已实施（2026-12-16）；网络请求层实际以本机 Chrome/Edge CDP 会话替代 `fetchHtml`（妥协方案）。
> 第五版补 6 处实现接口；**第六版**补齐源码对账发现的 9 处真缺口（override 消费判据防无限重抓、
> `manual_fields_json` 全链路 `unlock`、`pruneExpiredScrapeJobs` 按 kind 分组防挤掉影片历史、`merge/split/快照` 精细化、
> Stage A 第 0 步实机样本锁 4 组 DOM 选择器、传输层错误兜底、`scan` SQL 与计数对齐、`searchWord` 命名统一、纯 ASCII `contains` 安全边界）。
> 目标：把 minnano 演员资料补全收进程序，形态与 `javdb-offline` 接入的 HTTP-First 引擎一致：
> 演员页发起 → 任务落库 → 结果直接写库 → 可暂停/继续/终止/断点续跑 → 全程不生成 txt/jsonl/csv。
> 边界：只做演员资料域，不改作品抓取工作台，不做头像、不做全站爬。

## 1. 已拍板的三条

1. **一套控制流程，不另造引擎。** 队列/暂停/恢复/取消/事件批/运行态表复用现有
   `electron/server/assistant/scrape/`；其中等待/冷却/节拍落库在 Stage B 先抽成共享工具（JavDB 行为不变）再让两个任务共用（见 §3）。
   演员这边只写 minnano 的解析、抓取适配和写库适配；节拍复用 `PaceState` + 按站点传 `RatePolicy`，不新建 `minnanoPacing.ts`。
2. **名单口径 = 演员墙上、有作品、没被标废弃的人。** 不要求“已有头像”（脚本当时那么写只是脚本口径），
   不看 `avatar_skip`（那是头像补全的裁定）。墙上 = `gender != 'male' AND wall_hidden = 0`（`ON_WALL_SQL`）。
3. **写库合并规则 = 新抓到的非空值覆盖旧值，抓不到/为空保留旧值；人工改过的字段锁定保护。**
   修正 Python 导入的坑：`3_import` 用空串覆盖旧值；`5_refresh` 的“新非空覆盖、空沿用旧”作为统一规则（旧方案说它矛盾是记错）。
   人工保护沿用 `works.manual_fields_json` 的先例：新增 `actors.manual_fields_json`。

现状（只读实测库）：演员 469、非男性且有作品 275、已挂 minnano ref 250、`actor_aliases(source='minnano')` 837、
bio 带 `_src=minnano` 250、`scrape_hits(actor_bio)` 为 0 条。未挂 minnano ref 的 25 人 = 墙上 15（其中 5 条已废弃 → **真正待补 10 人**）
+ 移出墙 10（其中 6 条已废弃）；已废弃合计 11。存量一批就能收尾；本方案的价值是**以后新演员进来能一键补、裁定进库、不用关程序**。

## 2. 源站判据（脚本已验证，必须保留）

- 搜索端点固定 `search_result.php?search_scope=actress&search_word=<q>&search=+Go+`；
  旧 `search_actress.php` 是 404（实测），404/401/403/503/5xx/CF 挑战一律是**站点硬阻断**，不得降级成 `not_found`。
- ⚠️ **Stage A 第 0 步（实机验选择器）**：旧 `minnano_parse.py` 只扫全页 `tr`、对 `h2` 按空白 `split`、且无翻页。
  开工写 `minnanoParser.ts` 前，先用 `tools/minnano-offline/0_probe.cjs` / 本机代理抓 3 份匿名化 HTML 样本
  （多结果分页页、0 候选回落作品页、带空格罗马字详情页，夹具绝不提交真实演员名），锁定以下 4 组真实选择器：
  ① 搜索演员结果区容器（不扫全页同结构行，防止推荐/侧栏混进候选）；
  ② 翻页下一页链接选择器与 query 参数；
  ③ 搜索页表单/结果区结构门禁；
  ④ 详情页标题与读音（`minnano_name/kana/romaji`）结构化节点（**不要按空白 split 原始标题文本**，会把带空格的罗马字名截断）。
- 候选行内名字读 `h2.ttl` 里演员链接的文本、读音读 `p.furi`，不要把整个 h2 的文本当名字；空结果会回落成作品行（也带 actress 链接），必须忽略。
- 详情页模板：`<table><tr><td><span>键</span><p>值</p></td></tr></table>`（没有 th/td、dl/dt/dd）。
- 质量闸 `ok` 判据 = `BIO_KEYS` 14 个字段（`birthday, bloodType, heightCm, bustCm, waistCm, hipCm, cup,
  birthplace, debutYear, agency, hobby, activeYears, sizeRaw, shoeSize`）里**至少 2 个非空**；
  不满足 → `quality`（error_detail 保留 `empty_parse`），不写墓碑、不报 ok。
  `minnano_name/kana/romaji/aliases/aliasReadings/tags` 是附加字段，**不参与** filled 计数。
- 详情解析（升级点）：
  - `minnano_name/kana/romaji` 用结构化节点（标题 + 读音节点）解析（选择器由第 0 步实机样本锁定，**不要按空白 split 原始标题文本**）；
  - 所有字段先做 NFKC 再解析（全角罩杯字母/全角数字/半角假名都不能漏）；`sizeRaw` 保留页面原文（NFKC 只用于拆数值，不改写原文）；
  - 值里的占位符（不明 / 非公開 / 非公开 / なし / 無し / `-` / `—` / `－` / `?` / 无数字的空尺寸行 / 空白）按空处理（不参与 quality 计数、不覆盖旧值）；
  - 别名支持全角与半角括号两种 `名字（かな / Romaji）` / `名字 (かな / Romaji)`（半角括号只有在里面像读音时——如含 `/` 分隔的假名/罗马字，或纯假名/中点——才当读音，否则属于名字）；
  - 模板结构缺失（找不到键值表/标题节点）→ `parse` 失败，不写墓碑、不报 ok；详情刷新也必须过同一道质量闸与结构闸（旧 `5_refresh_details.py` 没有，坏页会被当成功）。
- 别名：`名字 （かな / Romaji）` 整段一条 `aliasReadings` 记录（`{name,kana,romaji}` 对象数组），
  只随 bio 存，不进 `actor_aliases`（会撞全局主键）；aliases 取 `名字` 与 `romaji`。
  站点别名只作为资料保存，**不参与搜索与匹配**。
- 站点参数：`--gap 9` → 每次请求前 `humanPause(4.5, 14.4)`（对数正态 σ=0.5，中位 4.5，clamp），**首请求也等**；
  429：冷却 75s 重试同一请求一次（不区分它是第几次尝试前遇到的 429），再 429 停批；
  401/403/404/503/CF（含 `minnanoProvider` 自检的 `just a moment`/`cf-chl`/`attention required`/`人机验证`/`access denied`，禁判 `challenge-platform`）：立刻停批；
  超时/TLS/代理或连接异常：同一请求**共试 3 次**（第 1、2 次失败后分别等 5s、10s；第 3 次仍失败直接停批，不再白等 15s；所有等待可被暂停/取消打断）。
- 详情刷新（原 `5_refresh_details.py`）：按 `minnano_id` 直接抓详情，跳过搜索；新非空优先、缺失沿用旧值。
- 人工地址：站内搜不到/歧义时由人工在候选里点选，或填 actress URL/搜索词（见 §2.1 与 §5）。

### 2.1 搜索与匹配：直接用现有名字搜，不加规则（本版重点）

用户实测（2026-12-16）：演员名字本身干净，直接把库里的名字输进站点搜索就能搜到；
不需要别名（基础情况下也没有别名），不需要前缀、假名折叠、全半角、符号或变体之类的变换。

旧脚本的问题就是把这件事想复杂了（代码级）：

1. **非 ASCII 名字长度 >2 时从不拿全名搜**：`build_queries` 只生成 `len-1 … 2` 的前缀，
   完整名字永远不在查询词里。现存 13 条 ambiguous 全是 3 字以上日文名；只搜前缀（如只搜「美咲」）返回一堆人、
   还可能只取到前几十行，正主不在里面 → 误报 ambiguous。
2. **硬限 4 个查询词**，并把别名（前 2 个）硬塞进查询与比对；用户不需要别名，很多演员本来也没有别名。
3. 因为不搜全名，才需要 `fold_kana`/括号/分词规则去“凑匹配”；这些不是站点要求，是自己加的复杂度。
4. ambiguous 只记候选总数（还是多词累加的），不留名单、不分“无精确/精确过多”，错了没法复盘。

升级后的流程（按“名照原名搜、别太死也别太松”重定）：

- **查询词 = 演员现有主名**（`canonical_name` 去首尾空白，原样）。一次请求就搜这个名字；
  不搜别名、不做前缀阶梯、不做假名折叠/全半角/符号/词序变换。只有 override 的 `search_word` 或单次人工指定传入的 `searchWord` 才改用人工词。
- **匹配只用 `h2` 显示名**（不拿 `p.furi` 参与判等）：两边去掉所有空白（含全角空格 `\u3000`）；仅 ASCII 字母忽略大小写；其余字符原样；长度按去空白后的码点（`[...str].length`）算。
  1. **完全相等优先**：候选显示名与查询去空白后完全相同 → 只看它（不被更长的名字抢走）。
     - 相等 1 个 → 抓详情；
     - **相等 ≥2 个（同名不同人 / 同一人两条目都有可能）→ 不自动写库**，候选（带 かな/ローマ字 便于分辨）交人工点选；
       不再瞎猜“两个里取字段多的”；
  2. **没有完全相等时看“包含”**：候选显示名包含整段查询（如查 4 个字，候选名里有这连续 4 个字）。
     - 非纯 ASCII 查询长度 ≥3 码点、或纯 ASCII 查询长度 ≥4 且不截断英文词边界时，**恰好 1 个**候选包含它 → 认定为匹配（行里记 `matchedBy:'contains'`，可追溯），抓详情；
     - 包含的候选 ≥2 个，或短名（非纯 ASCII ≤2 字 / 纯 ASCII ≤3 字如 `Rio` 易被 `Mario` 误含）→ 不自动认，交人工点选；
     - 一个都不包含 → **未匹配**，不自动写成功。
  3. 候选按站点 id 去重（同一次结果内重复也去重）。
- **判定必须基于完整候选集**：站点结果有分页就按节拍翻完再判；设单演员搜索翻页上限 `MAX_SEARCH_PAGES = 5`（超过仍有下一页或翻不完 → 记 `truncated`，**不自动认**，转待人工，防短词无限翻页耗尽限额）。
- **先验结构再判 0 候选**：搜索页先验 `minnanoProvider` 自带 CF 挑战标记，再验搜索表单/结果区结构存在——结构不符是 `parse`/硬阻断，不是 `not_found`；
  结构正常但 0 候选才可判未匹配。
- **未匹配/歧义不是死局，交给人处理**：
  - 状态记“未匹配（待处理）”，把这次搜到的候选（站点 id、显示名、かな/ローマ字、链接）、搜索词、失败子类一并留下；
  - 用户可选：点一个候选（存 `selected_minnano_id`，之后直接按 id 抓详情）、填一个链接（`manual_url`，仅接受本站
    `actress<数字>.html`，能认出 id 就直接用 id）、填一个搜索词重搜（`search_word`）、或勾“放弃”（`deprecated=1`，以后不再自动补）；
  - 处理前默认批次不反复重抓（记待处理墓碑），用户处理后或点“重新匹配”再跑；
  - 不许把“有候选但没对上”写成 `not_found`（要区分并记清楚候选数、相等名单、包含名单）。
- 日志写清：搜索词、候选数、相等名单、包含名单、结果子类（相等/包含命中/待人工/截断）。
- 结果区：只认演员结果区里带 `h2.ttl` 的行，不扫全页同结构行。

### 2.2 旧脚本其余要升级的点（顺带修）

- 搜索请求头要按站点要求显式传 `Accept-Language: ja` 与 `Referer`（`fetchHtml` 默认 `en-US`、无 Referer，用 `headers` 覆盖）；
  `search` 参数保持表单原编码不动（不是 bug，别乱改）。
- `get_soup`：429 只在 `attempt == 0` 才冷却 75s（先网络失败一次、下一次才 429 就直接停批）；重试/睡眠不可被中断（程序内要可暂停）。
- 详情页解析太死：标题按空白截断（带空格的罗马字名会被截短）；`[A-Z]` 漏全角罩杯字母；生日只认 `YYYY年M月D日`；
  别名的括号只认全角；键名未做空白归一；模板结构坏了和字段少分不清。
- `5_refresh_details.py` 没有质量闸/结构闸：模板坏页也会被记成功并刷 `_at`。
- `3_import_results.py`：`merged.update` 用空串覆盖旧值；同一 `actor_id` 多行不按时间取最新；同一批内别名冲突不互查；
  别名没生成 `toKanjiVariant` 变体（与项目其它写别名路径不一致）。
- `--manual` 只能吃 CSV 的 `source_address`；搜不到时没有“候选点选/换词重搜”的出路。
- 旧的 `failed.jsonl` 只记 `candidates` 一个数字，无法复盘；升级后 `scrape_events` 记搜索词、候选、相等名单、待人工子类。

## 3. 架构与改动清单

```text
演员页 / 演员主页
   │ POST /assistant/actors/profile/scan   候选 + 各状态计数
   │ GET  /assistant/actors/profile/pending 待处理（含候选）
   │ POST /assistant/actors/profile/override 人工裁定
   │ POST /assistant/jobs {kind:'actor-profile-http'} / GET /assistant/jobs?id=
   ▼
actorScrape（新，薄）
   ├─ minnanoParser.ts   纯函数：parse_search / parse_detail / split_alias / parse_size / 判等（去空白、相等/包含）
   ├─ minnanoProvider.ts 用主名搜一次 → 候选去重 → 相等/包含判定 → 详情 → 分类（用现成 fetchHtml）
   └─ actorJob.ts        逐演员薄循环（用现成 Job/gate、EventBatcher、PaceState、共享等待/冷却工具、scrapeRepo）
          │
          ├─ PaceState + RatePolicy（扩展策略字段，按站点传参；不另写节拍器）
          ├─ scrape_jobs / scrape_job_items / scrape_events / scrape_archives（kind='actor-profile-http'）
          ├─ scrape_hits（field_kind='actor_bio', work_key=actor_id, hit_site='minnano'）
          └─ libraryRepo.applyActorProfile()（唯一写库入口，每演员一事务）
```

⚠️ 复用边界（评审发现）：`runner.ts` 的 `waitUntil / waitCooldown / waitNextRequest / syncJobCounters` 现在是 `runScrapeQueue`
里的闭包、`EventBatcher` 绑定 `Job<MetadataHttpRow>`；直接说“薄 actorJob 复用现有控制流”落不了地。Stage B 先把这套等待/冷却/节拍落库工具
抽成共享模块 `scrapeControl.ts`（并将 `EventBatcher<Row>` 泛型化；JavDB 行为不变、现有测试 + 新单测锁定），作品 runner 与 actorJob 共用；仍不新建第二套 runner/pacing。

网络：沿用 `fetchHtml` 与现有生效会话/代理（本机 7897 已开；代理配置项由另一个任务统一提供）。
**不新建持久化 session 分区、不改 JavDB 的 `prepareSession`/登录墙/cookie 判定**；minnano 不传
`hasExpectedContainer`，模板异常由自己的结构闸判错。`fetchHtml` 无需改签名。

`PaceState`/`RatePolicy` 需补的站点策略（默认值保持 JavDB 现状）：
- 可关闭令牌桶（`bucketCapacity<=0` 时 `prepareNextRequest` 与 `completeRequestWait` 均跳过令牌桶欠账/扣减分支，避免现在 `bucketCapacity=0` 反而每请求欠账 refillMs）、可关长尾/长休；
- `perRequestLognormalGapMs`：minnano **每次请求前**（无论 `work` 边界还是 `step` 翻页/详情边界，且 `lastResponseAt===0` 首请求也等，以 `now` 为基准）都套 `humanPauseMs(4500, 14400)`；
- 429 冷却一次（75s）后重试同一请求、二连 429 停批；401/403/404/5xx/CF 首见即停批；
- 单请求超时/TLS/代理或连接异常（注意：`fetchHtml` 在 `ERR_PROXY_CONNECTION_FAILED`、`ERR_CONNECTION_RESET`、`fetch failed` 时会抛普通 `Error` 而非 `HttpBlockedError('tls')`，`actorJob`/`minnanoProvider` 必须把所有非 `ParseError`/`QualityError`/`UserCancelledError` 传输错误一并接进 3 次试跑：第 1/2 次失败后等 5s/10s，第 3 次失败直接停批）；若意外触发 `LoginWallError`，`actorJob` 直接归 `blocked('login')` 停批，绝不调 JavDB `handleLoginWall`；
- 演员任务不用文件节拍器（不读写 `scrape-pacing.json`，避免与并行的作品任务共用同一文件互相扣令牌/覆盖；现 `pipeline.ts` 固定用它）；
  节拍与冷却目标时刻写 `scrape_jobs.cooldown_until / next_pace_at`（通过 `persistAllPaceWaits` 开关只对演员任务开启所有等待落库，JavDB 仍只在 `long-break` 落库，保持写库频次不变），
  恢复时回填并补足剩余绝对时间；重试次数不跨恢复保留（恢复后同一演员重新计）。
  ⚠️ 错误分派归属：429/硬阻断/瞬态重试的**判定与循环在 `actorJob`/`minnanoProvider`**（按错误类型分派、按请求重试），`PaceState` 只给等待/冷却时长与开关；
  **别套 `onErrorAndComputeCooldown` 的连续拦截计数**（默认连续 3 组才熔断，与「首见即停」冲突）。401 认 `HttpBlockedError.status===401`（现在 `blockedKind` 记成 `'403'`）；
  404 别靠 message 字符串——`ParseError` 加可选 `httpStatus`（`httpClient.ts:100` 构造 `HTTP >= 400` 时带，签名不变、JavDB 无感）。

存量文件需改：
- `repos/libraryRepo.ts`：`applyActorProfile`、`listActorProfileCandidates`（复用同一份 `ON_WALL_SQL`，不手抄）、`ScrapeFieldKind` 加 `'actor_bio'`
  （连带 `runner.ts` 里硬编码 `'cover'|'metadata'` 的签名）、`markScrapeTombstone` 支持 `{hitSite, payload}` 且 `ON CONFLICT` 要更新
  `hit_site/payload_json`（现只清 cover_url/tombstone）、快照合并对 `actor_bio` 按 `actorIdMap` 重映射、带入 `actor_profile_overrides`
  并同样映射（按 `updated_at` 较新为准）、`actor_site_refs` 合并保证同演员最多保留一条 `minnano` ref、`actors.manual_fields_json` 快照合并取并集
  （`mergeActorColumn` 对在本地锁里的 bio 键予以保护）、`mergeActors/splitMergedActor` 按 §4.4 规则处理 refs/overrides/hits/bio、
  `upsertActorProfile` 支持 `unlock?: string[]` 并写锁；`PROVENANCE_RANK` 加 `minnano: 1`（否则快照合并当 0 级）；`getActorDetail` 返回 `manualFields` 与 `override`。
- `repos/libraryDb.ts`：建 `actor_profile_overrides`（actor_id, provider_id, manual_url, selected_minnano_id, search_word, note, deprecated, updated_at；
  PK (actor_id, provider_id)）；`actors` 加 `manual_fields_json`（老库 ALTER 兼容）。
- `repos/scrapeRepo.ts`：`listScrapeJobs` 支持 `kind` 过滤；`listScrapeJobItems(jobId)` 先查 `scrape_jobs.kind`（或 JOIN）因为 `scrape_job_items` 表无 `kind` 列，
  使 `mapJobRow/mapJobItemRow` 按 kind 取 options/target/row 类型（不把作品类型改成松散 union）；`pruneExpiredScrapeJobs` **按 `kind` 各自保留最近 50 条**
  （否则单演员点选 50 次就会把影片历史全清掉）；`prepareResume*` 增加演员任务恢复。
- `routes/library.ts`：`POST /library/actor/profile`（`actorProfileRoute`）接收 `unlock?: unknown[]` 并透传 `upsertActorProfile`；`GET /library/actor` 返回 `manualFields` 与 `override`。
- `assistant/routes.ts`：`POST /assistant/jobs` 分发 `actor-profile-http`；新增 `/assistant/actors/profile/scan`、
  `/assistant/actors/profile/pending`、`/assistant/actors/profile/override`；现有读接口（`/assistant/scrape/jobs`）加 `kind` 参数；
  `controlJob`/`removeJob` 写库分支覆盖两个 scrape kind 并同步用 `pushJobEvent` + `appendScrapeEventsBatch` 补暂停/恢复/终止事件
  （与 worker 退出的 `job_cancelled` 去重不重复）；`recoverInterruptedScrapeJobs` 已全 kind 无需改。
- `shared/contracts.ts`：`AssistantJobKind` 加 `actor-profile-http`；`ScrapeBlockedKind` 加 `'4xx'`（同步补 `scrapeModel.ts#blockedKindLabel`）；
  `ApiErrorBody` 允许 `jobId` 等扩展字段；`ActorDetailRow` 补 `manualFields?: string[]` 与 `override?`；
  新增 `ActorProfileTarget/Row/Options/Snapshot/Override/Candidate`（统一用 `searchWord`/`searchWords?: Record<string, string>`、`candidates`、`matchedBy`、`matchSubtype`）。
  ⚠️ `scrape_job_items` 主键 `(job_id, write_rel)`、批更新按 `job_id + write_rel` 定位（`libraryDb.ts:215-226`、`scrapeRepo.ts:310`）⇒
  `ActorProfileTarget` 必带稳定唯一 `writeRel`（取 `actorId`），item 的 `workKey` 也写 `actorId`；`createScrapeJob.items[].target` 与 `mapJobItemRow`
  现硬编码 `MetadataHttpTarget`（`scrapeRepo.ts:159-200,116-138`），要按 kind 放宽。
- 前端：见 §5。

⚠️ 不混工作台：作品侧要改的不止 3 处——`listScrapeJobs`/`readScrapeJobs` 支持 kind 过滤；`fetchScrapeJobs/Items` 加 `kind`；
两处调用都要显式传作品 kind：`useScrapeWorkbench.loadHistory`（现在取全量）与 `useMetadataTask.checkInterrupted`
（现在 `fetchScrapeJobs(['interrupted'],10)` 且按 `!j.serial` 兜底、恢复硬编码 metadata-http）。演员任务 `serial=null`、`scope` 写范围标识，
避免串进片库的“中断恢复”条；演员面板只取演员 kind。

## 4. 数据与任务行为

### 4.1 候选扫描 `listActorProfileCandidates`

```sql
SELECT a.actor_id, a.canonical_name, a.gender, a.avatar_sig, a.avatar_skip, a.wall_hidden,
       COUNT(wa.work_key) AS work_count
FROM actors a LEFT JOIN work_actors wa ON wa.actor_id = a.actor_id
GROUP BY a.actor_id
ORDER BY work_count DESC, a.canonical_name ASC
```
- **SQL 不得预先丢掉 `male`/`hidden`/`no_work`**：否则算不出这三档的互斥计数，也支持不了 `includeHidden` / `minWorks`；在 JS 里先按互斥桶统计再按参数过滤返回的 `candidates`。
- 别名按 `created_at ASC` 取、去空、去重、去掉与主名相同的别名。
- **已回收的判据必须认存量**：有成功 `scrape_hits(actor_bio)` **或**已有 `actor_site_refs(minnano)`（存量 250 人没有 hits，只有 ref/bio；
  只认 hits 会把 250 人全算成待补）。待处理墓碑默认跳过，`retryFailed` 只重试 not_found/ambiguous；`ref_conflict` 不进自动重试。
- 排除项与计数互斥、按优先级取第一个：`male` → `hidden`（`wall_hidden=1`）→ `no_work`（`< minWorks`，默认 1）→ `deprecated` → `refConflict`（`tombstone=1` 且 `reason='ref_conflict'`）→ `tombstone`（`not_found`/`ambiguous`）→ `done`（已回收且无未消费的 override 新线索）→ `pending`（待补，含**未消费的 override**）。
  返回各档计数（不要重复计），`includeHidden`、`includeDone`、`minWorks` 为显式可选参数。
- **不按 `avatar_sig` 过滤**；`avatar_skip` 不影响补资料。

### 4.2 任务模式（一个任务 = 一个演员队列，`target.actorId` 为主键）

- 普通批量：跳过已成功（ref/hit）与待处理墓碑；每个演员用主名搜一次 → 候选按 id 去重 → 按 §2.1 判定 → 详情 → 质量闸 → 写库。
- 人工线索优先级：`selected_minnano_id` > `manual_url` 解析出的数字 id > override.`search_word` > 请求里的 `searchWord` > `canonical_name`。
  ⚠️ **防无限重抓（第六版修正）**：override 线索只有**尚未被成功兑现**时才绕过“已回收/墓碑”强制入队
  （判定：尚无成功 `hit`/`ref`，或 id 线索 ≠ 当前 `actor_site_refs(minnano)`，或 `override.updated_at > lastSuccessHit.updated_at`）；
  一旦按该线索抓成功落库，override 留作记录但普通批量不再重复强抓她（单人点「补资料」或 `refresh` 仍可使用该线索）。
- `retryFailed`：**只**把墓碑（not_found/ambiguous）重新入队，已成功的仍跳过；`ref_conflict` 不进自动重试。
- `refresh`：按 `actor_site_refs(minnano)` 的纯数字 id 只抓详情（跳过搜索），绕过成功缓存；新非空覆盖旧值。
  没有 ref 的（例如刚点选候选）走普通模式按 override id 抓详情，不是 refresh。
- `missingFields`：只处理缺指定字段的演员（与 refresh 或普通模式配合）。
- `force` 不再单列：刷新即 `refresh`；不存在“重抓把人工修改抹掉”的路径（见 4.3）。
- 默认 `limit=30`（延续脚本保守批量），`limit=0` 不限；完成后可再点下一批。

### 4.3 写库 `libraryRepo.applyActorProfile(input)`

唯一写库入口：**每个 actor 一次独立事务**（`withWriteTx` + `enqueueLibraryWrite` 串行）；批量任务逐演员调用，
单条失败回滚只影响该 actor（任务行/事件在事务外写）。对每个 actor：

1. **bio 合并**（`actors.bio_json`）：
   - 读旧 bio；本次抓到的 profile 里**非空值**写入（`_src='minnano'`，`_at` 用 **Unix 秒**，与存量 250 条一致）；本次为空/缺/占位符的键保留旧值
     （空串、空数组都算空）；
   - 跳过 `actors.manual_fields_json` 里列出的字段（人工改过的，自动抓取一律不覆盖）；任一尺寸键（`heightCm/bustCm/waistCm/hipCm/cup/shoeSize`）
     在锁里时，不重写 `sizeRaw`（参考 `applyActorBioPatch` 的 `sizeEdited` 逻辑）；
   - 保留 bio 里其他来源的键；`minnano_id` 不进 bio；`minnano_name/kana/romaji/aliases/aliasReadings/tags/sizeRaw` 保留供页面展示。
   - 更新 `updated_at`，页面/墙据此刷新。
   - 人工编辑（`upsertActorProfile`）：改过的 key（含 `tags` 等数组键）记入 `manual_fields_json`；**清空字段仍算人工并保留锁**
     （与 works `updateWorkMeta` 实际行为一致）；接收 `unlock?: string[]`（白名单过滤 `MANUAL_ACTOR_FIELDS`），仅在显式传 `unlock` 时移除锁。
2. **actor_site_refs**：只接受 `/^\d+$/` 的 minnano id；`INSERT OR IGNORE ('minnano', id, actor_id)`。
   - 写前查 `(minnano, id)` 是否已属于别的演员（PROGRESS 记过 1 处重名条目待合并；现库 refs 唯一）：
     冲突则 bio/aliases/ref 都不写，行记 `error` + `error_detail='ref_conflict'`、发事件，并写**待人工标记**
     （`scrape_hits(actor_bio, tombstone=1, payload={reason:'ref_conflict'})`）；不被 `retryFailed` 重试；
     面板显示“站点 id 被另一演员占用，待合并”，人工合并/指定 id 后清除。
   - 本人已有**不同**的 minnano ref 时替换旧 ref（删旧插新）；`PK(site_id, external_key)` 不限制一演员一条，`INSERT OR IGNORE` 直插会挂两条、refresh 双抓、bio 互相覆盖。
3. **actor_aliases**：写 `source='minnano'`；用 `recordActorAliases`（实际写的变体 = norm + `toKanjiVariant` 两个，就按这两个查）；
   写前查这两个变体 + `actors.canonical_name` 归一后是否被别的演员占用（排除本人；因 `actors` 无 `canonical_name_norm` 列，事务内在内存建 `actors`+`actor_aliases` 归一占用表），
   被占则跳过并计入 `aliasConflicts`（单条串行写库天然满足批内后续可见）；站点主名归一后与本地主名不同也要写为别名；
   `kana`/`romaji` 读音不进 `actor_aliases`（只进 bio.aliasReadings）。
4. 返回 `{ok, filledCount, minnanoId, dupIds, aliasConflicts, conflicts}`；任何单条写失败 → 该 actor 事务回滚，行记 error，不影响其它演员。

### 4.4 缓存与墓碑（`scrape_hits`）

- 成功：`field_kind='actor_bio'`, `work_key=actor_id`, `hit_site='minnano'`，payload 存 profile 摘要（或整体）；
  `saveScrapeHit` 自动清墓碑。普通批量再次扫描直接判“已回收”，不再出网（存量无 hit 但有 ref 的同样算已回收，见 §4.1）。
- not_found / ambiguous：写墓碑（`tombstone=1`, `hit_site='minnano'`, payload=`{reason, subtype, searchWord, candidates}`，
  候选含 `{id,name,kana,romaji,url}`）；默认跳过，`retryFailed` 重试。
- ref_conflict：写墓碑式待人工标记（payload.reason=`ref_conflict`），默认跳过且不被 `retryFailed` 重试，人工合并/指定后清除。
- blocked / error / quality / parse：**不写墓碑**，下次自动再带上。
- ⚠️ `markScrapeTombstone` 现在 `ON CONFLICT` 只更新 `cover_url/tombstone/updated_at`，不更新 `hit_site/payload_json`——
  必须补上，否则原因和候选名单丢失。
- 快照与合并/拆出精细规则：
  - `mergeLibrarySnapshot`：对 `field_kind='actor_bio'` 的 hits 用 `actorIdMap` 重映射 `work_key`（映射不到就跳过）；
    `actor_profile_overrides` 一并入 `.ffbak` 并同样映射，按 `(targetActorId, provider_id)` 以 `updated_at` 较新为准（旧包缺此字段按空处理）；
    `actor_site_refs` 合并确保同一演员最多保留一条 `minnano` ref；`mergeActorColumn` 对 `manual_fields_json` 取并集，若本地某字段在锁内而包里整块 `bio_json` 更新更晚，保留本地锁定键的值。
  - `mergeActors(fromActorId, toActorId)`：
    ① 若 `toActorId` 已有 `minnano` ref，删掉 `fromActorId` 的 `minnano` ref（不并入第二条 `minnano` ref）；若继承了 `fromActorId` 的 `minnano` ref 且 `toActorId` 缺少对应 `bio_json` 键，用 `fromActorId` 非空值补齐并合入对应 `manual_fields_json`；
    ② `actor_profile_overrides` 与 `scrape_hits(actor_bio)`：仅当 `toActorId` 缺少时迁入非废弃/非冲突记录（**绝不把 `fromActorId` 的 `deprecated=1` 自动继承给正常的 `toActorId`**），并清理 `fromActorId` 名下残留及 `scrape_archives`；
  - `splitMergedActor(toActorId, fromAliasNorm)`：`toActorId` 是留存演员、新拆出的是随机 UUID（无孤儿）；**严禁清空 `toActorId` 的有效 overrides 与成功 `actor_bio` hit**，仅清理 `toActorId` 名下的 `tombstone=1` 标记（`ref_conflict`/未匹配）。

### 4.5 任务循环（`actorJob.ts`）

- 暂停/取消可打断一切等待（`Job.gate` + `job.controller.signal`），与现有 runner 同一套；
  被暂停/终止时当前演员**未落库就回到队首**并置 item `queued`（已落库的不重复）；终止时 job `cancelled`，不被启动自愈成 `interrupted`。
- 冷却/节拍的目标时刻写进 `scrape_jobs.cooldown_until / next_pace_at`（及 options/状态），恢复任务时回填；
  暂停恢复后补足剩余绝对等待，不重新抽随机数。
- 状态映射（不新增 `ScrapeFailureReason` 枚举）：
  - ok → item `ok`；
  - not_found / ambiguous → `no-match`，reason 同名；行里带 `candidates` / `matchedBy` / 失败子类；
  - quality → `error`，reason `quality`，error_detail `empty_parse`；
  - 模板/结构坏页 → `error`，reason `parse`；
  - ref_conflict/写库失败 → `error`，reason `error`，error_detail 带原因；
  - 401/404 → `blocked`，`blockedKind='4xx'`（`httpClient` 现把 401 归 `'403'`、404 抛 `ParseError`；`actorJob` 识别 `HttpBlockedError.status===401` 与 `ParseError.httpStatus>=400` 回来；若人工 `manual_url` 拼错致 404 停批，`job.message` 必须写明出错 URL 便于定位）；
    403 → `'403'`；CF → `'cf'`；5xx → `'5xx'`；429 冷却重试后仍 429 → `'429'`；意外 `LoginWallError` → `'login'`；
    TLS/连接/代理/超时三次失败 → `blocked`（TLS/连接记 `'tls'`，超时或代理断连按实际 message 提示检查代理）；
    这些硬阻断 → 当前演员回队 `queued`、**整批 `paused`**、job message 提示检查代理/出错 URL 或稍后继续。
- 事件写 `scrape_events`（`work_key=actor_id`）：搜索词、候选数、相等/包含名单、待人工子类、dup_ids、filledCount、别名/ref 冲突、429 冷却、阻断原因、暂停/恢复/终止。
  （暂停/恢复/终止事件在 `controlJob`/`removeJob` 里同步通过 `pushJobEvent` + `appendScrapeEventsBatch` 写入，避免与 worker 退出事件重复。）
- 归档写 `scrape_archives(work_key=actor_id, provider_id='minnano')` 原始详情 profile。
- 任务单飞：同一时刻只允许一个 `actor-profile-http` 任务 `running/paused`（`findLiveJobByKinds(['actor-profile-http'])`）；
  与作品 `metadata-http`、`avatar-fill` **允许并行**（不同站点、独立节拍；写库由 `enqueueLibraryWrite` 串行；不改作品互斥列表，UI 各自只看自己的 kind）。

## 5. 接口与 UI

- `POST /assistant/actors/profile/scan` → `{candidates, counts:{pending, done, tombstone, refConflict, deprecated, hidden, male, noWork}}`（互斥计数，见 §4.1）。
- `GET /assistant/actors/profile/pending` → `{items:[{actorId, canonicalName, reason, subtype, searchWord,
  candidates:[{id,name,kana,romaji,url}], override}]}`（来自墓碑 payload + 未消费 overrides；刷新/重启后仍在）。
- `POST /assistant/actors/profile/override` body：`{actorId, providerId?, selectedMinnanoId?, manualUrl?, searchWord?, note?, deprecated?, clear?}`；
  采用**局部补丁语义**（只更新本次显式传入的字段，如单独切换 `deprecated` 不抹掉 `selectedMinnanoId`/`manualUrl`/`searchWord`/`note`；仅 `clear:true` 整条删除）；
  `selectedMinnanoId` 只收纯数字、`manualUrl` 只收本站 `actress<数字>.html`；写后清该 actor 待处理墓碑（含 `ref_conflict`）。
- `POST /assistant/jobs` body：`{kind:'actor-profile-http', actorIds?, retryFailed?, refresh?, missingFields?, limit?, resumeJobId?, searchWord?, searchWords?}`；
  单演员 `actorIds:[id]` 同接口（`searchWord` 对应单演员，`searchWords?: Record<string, string>` 对应多演员映射）；与活任务冲突返回 409 `{kind:'job-conflict', jobId}`（前端直接打开那个 job）。
- 读：`GET /assistant/jobs?id=`（运行中快照，内存）；历史/明细/事件/归档沿用 `/assistant/scrape/*` 加 `kind` 过滤（重启恢复历史/中断明细走 `/assistant/scrape/items`）；
  暂停/继续 `POST /assistant/jobs?id=&act=`、终止 `DELETE /assistant/jobs?id=` 复用（含事件）。
- 前端：
  1. 演员页顶部（`src/views/Library/index.vue` 的 actors tab 头部动作区）新增「补资料」按钮（头部现在没有“补头像”按钮，
     补头像在「更多」菜单/隐藏名单卡片里），带待处理/待补计数 → 打开抽屉；**新建 `ActorProfilePanel.vue`**（不强套 `TaskPanel.vue` 的 4 档筛选与 `AvatarFillPanel.vue` 的头像语义），
     自建 `all / ok / no-match / blocked / error` 筛选（与 `scrapeModel.ts` 同口径）及 `not_found`/`ambiguous` 分组重试、冷却/节拍倒计时条、批量 `limit` / 可选 `refresh` 触发（`missingFields` 保持接口就绪，面板不加复杂表单）；
     抽屉里常驻「待处理」分组（不只在活着时有），展开显示候选：`名字 · かな/ローマ字`（可点站点页），操作为
     点候选「就是他」→ 存 `selected_minnano_id` 并起单演员普通任务（不是 refresh）；填链接；填搜索词重搜；「放弃」；
     每条都走 override 接口。人工只要搜到一次就把线索固化进库。
  2. `Library/index.vue` 里头像补全任务与本任务各一套 `activeJob`/胶囊/状态 prop（`:filling` 专供头像，本任务另传 `:profile-filling`），互不阻塞；
     `ActorProfilePanel` 同步接入 `hasBlockingOverlay()` 与 `onBackShortcut`；挂载/激活时同步运行中 job 与 `interrupted` 的演员任务（有续跑入口），409 冲突直接吸附打开对应 job；hits 递增与收尾时同步 `invalidateAllCaches()`、`loadFacets()`、`refreshCurrentTab({ force: true })` 与 `profileRefreshTick`。
  3. 演员主页（`ActorProfileView.vue` 顶栏 Teleport 动作槽）加「补资料」单人口：emit 给 `Library/index.vue` 统一发起（有 ref 走 refresh，否则普通搜索或按 override），与抽屉共用同一份任务态和 409 吸附；
     主页展示 override 并可切换「不再自动补资料 / 恢复」（`ActorDetailRow` 带 `override` 与 `manualFields`）。
     `ActorEditModal.vue` 同步按 `WorkMetaEditModal.vue` 模式显示锁定图标并支持显式 `unlock` 提交。
  4. 统一走 `src/api/assistant.ts` / `library.ts` 封装；轮询可基于 `useAssistantJob`（先提到 `src/hooks/`，并给 `JobSnapshot` 补 `cooldownUntil/nextPaceAt/paceKind/startedAt/endedAt/events` 与 404 止损保护，再配 250ms 倒计时 + `/assistant/scrape/*` 历史兜底）；样式只用 `tokens.css`。
     ⚠️ 409 `job-conflict` 的 `jobId` 现被 `src/utils/request.ts` 的 `assertOk` 丢掉（只抛 `ApiError(message, kind)`）⇒ 先让 `ApiError` 带上 `status` 与响应体扩展字段（`jobId` / `detail`），否则“409 直接打开那个 job”拿不到 id。
  5. 作品侧调用点同步改 kind（`useScrapeWorkbench.loadHistory`、`useMetadataTask.checkInterrupted` 等，见 §3），
     演员任务不串进片库历史/中断恢复条。

## 6. 历史数据迁移

只搬真正的人工裁定，**不搬脚本回推的地址**：
- `unmatched.csv` 里 `状态=已废弃` 的 11 条 → `actor_profile_overrides(deprecated=1, note=原备注)`；校验 actor_id 存在、不覆盖已有。
  迁移用一次性脚本（临时执行、跑完即删、不入库）：先查 override 是否已存在再插（可重入），跑完核对 override 11 条且 `deprecated=1`。
- `unmatched.csv` 的 `source_address`（250 条非空）**全部在“已回收”行里**，是 `4_export_unmatched.py` 用 `minnano_id`
  回推拼的，不是人工输入 → **不迁移为 manual_url**（迁移会把 250 个已回收演员误标成“人工指路”）。
- `状态=未匹配` 的 6 行无地址，不迁移；“备注含废弃”不作为判据，废弃只看 `状态=已废弃` / override 表。
- `results.jsonl` 250 条已由 `3_import_results.py --apply` 写入库（实测 bio `_src=minnano` 250、refs 250、别名 837），
  之后以库为唯一真相；`unmatched.csv` 的 3 条“更正”已在 12-07 手动处理并导入，无需再搬。
- 存量 250 人只有 ref/bio、没有 `scrape_hits(actor_bio)`：扫描以 ref 认“已回收”，**不需要回填** hits（想回填也行，非必需）。
- 旧 `failed.jsonl` 的 `not_found/ambiguous` **不迁墓碑**：旧搜索匹配本身有缺陷（见 §2.1），升级后重跑为准。
- `tools/minnano-offline/` 迁移核对完成后保留为历史工具，不删本地数据（与 `javdb-offline` 同处置）。

## 7. 分期与验收

| 阶段 | 内容 | 验收 |
|---|---|---|
| A 解析与数据层 | **第 0 步：抓 3 份匿名化样本 HTML 锁定 4 组真实选择器与分页**；`minnanoParser.ts` + 单测；contracts + `ApiError`；`libraryDb` 新表/新列；`applyActorProfile`、`upsertActorProfile`（含 `unlock`）、`listActorProfileCandidates`、墓碑（含 ON CONFLICT 更新）/快照合并（`manual_fields_json` 并集、overrides、`merge`/`split` 细则） | `npm run typecheck` + 单测全绿：匹配（含纯 ASCII 边界）/质量闸/合并/锁定解锁/冲突/墓碑/remap |
| B 抓取与任务 | **前置：抽共享 `scrapeControl.ts` + 泛型 `EventBatcher<Row>`（JavDB 行为不变）**；`minnanoProvider.ts`、`actorJob.ts`；PaceState policy 扩展；`scrapeRepo` 按 kind 分组清理 + item kind 解析；路由（含 pending/override/unlock）、kind 过滤、恢复入口、控制流（含传输错误/401/404/LoginWallError 兜底） | 单测：节拍/429/硬停/401-404/三次重试/暂停恢复/取消/断点/按 kind 清理不误删；typecheck |
| C 前端与迁移 | 新建 `ActorProfilePanel.vue` + 演员主页入口/废弃切换 + `ActorEditModal.vue` 锁图标与解锁 + `Library/index.vue` 浮层与返回键接入；候选点选/填链接/重搜/放弃闭环；11 条废弃迁移 | 界面可用；全程无 txt/jsonl/csv；作品工作台历史与中断恢复不串台；typecheck & lint 通过 |
| D 收尾对拍 | 用程序跑完剩余 10 人；抽 1 人 refresh 对拍字段；强杀重启/暂停恢复/429 停批 | 验收清单通过 |

验收清单（关键条）：
- 候选数 = 墙上且有作品且非废弃（当前库应约 10 个未抓）；判“已回收”认 ref（存量 250 只认 hits 会全变待补）；
  已回收（含已消费的 override）不重抓，仅未消费 override 强制入队；`retryFailed` 只动 not_found/ambiguous；`ref_conflict` 不自动重试。
- 搜索：每个演员只用现有主名（原样）搜一次；不搜别名、不做前缀/折叠/全半角/符号/词序变换；请求头带 ja + Referer；
  事件里记搜索词、候选数、相等/包含名单、结果子类（相等/包含命中/待人工/截断）。
- 匹配：只用 `h2` 显示名去空白比，ASCII 忽略大小写。完全相等 1 个→自动抓；相等 ≥2 → **不自动写库**，候选交人工；
  无相等时非纯 ASCII ≥3 码点或纯 ASCII ≥4 字符且不截断词边界、恰好 1 个候选包含→认（记 `matchedBy:'contains'`）；多包含/短名/无包含→待处理并带候选；
  判定前翻完分页（≤5 页），超限截断记 `truncated` 不自动认；结构不符/CF 不当 0 候选写 not_found。
- 待处理闭环：`GET .../pending` 可读（重启后仍在）；`selected_minnano_id` / `manual_url`（仅本站 actress 链接）/
  `search_word` / `deprecated` 的局部补丁保存与 `clear` 齐全；未消费线索强制入队并绕过 done/墓碑；点候选走普通单演员任务。
- 每次请求（含首个与翻页/详情 step）前等待落在 4500~14400ms；429 冷却一次后重试（可被暂停打断、恢复补足）、二连/403/404/CF 停批；
  401/404 记 blocked(4xx) 而不是 parse；网络/代理/超时异常共试 3 次（5/10s 间隔）停批；停批时当前演员回队、等待目标写 `scrape_jobs`；
  演员任务不用共享节拍文件，与作品任务并行互不影响；`pruneExpiredScrapeJobs` 按 kind 分组清理，不挤掉影片任务历史。
- ok 必须有 ≥2 个 BIO_KEYS 非空（占位符算空）；字段 <2 或模板坏页不写墓碑；not_found/ambiguous 写墓碑且带候选；
  `markScrapeTombstone` ON CONFLICT 更新 `hit_site/payload_json`。
- `applyActorProfile`：每演员一事务；空值不覆盖、非空覆盖（`sizeRaw` 原文保留、`_at` 秒）；锁定字段不动、清空仍锁、
  前端可显式解锁；尺寸锁住不重写 `sizeRaw`；别名冲突跳过并上报（含 `toKanjiVariant` 变体与 `canonical_name` 归一表）；ref 冲突整条不写、记待人工、可见。
- 快照：`actor_bio` hits/overrides 按 `actorIdMap` 重映射（overrides 按 `updated_at` 较新）；`manual_fields_json` 取并集（不丢锁）；`actor_site_refs` 不留双 `minnano` ref；`merge`/`split` 不留孤儿且 `split` 不误删有效资料/裁定。
- 作品侧：所有 `fetchScrapeJobs/Items` 调用点显式传 kind；`/assistant/scrape/jobs` 与中断恢复条不出现演员任务；头像任务不受阻。
- 暂停/恢复/终止都会写 `scrape_events`；`GET /assistant/jobs` 快照与 `interrupted` 续跑入口可用；409 携带 `jobId` 可直接吸附打开。
- 全流程零 `todo.txt/results.jsonl/failed.jsonl/summary.csv` 生成；不关程序、不锁库。

## 8. 明确不做（本版）

- 不新建 `minnanoPacing.ts` / `actorPipeline.ts`；`actorJob.ts` 只留极薄的逐演员循环；等待/冷却/节拍落库先抽共享（Stage B 前置）后共用，
  不再复制第二套控制流。
- 不新建持久化 session 分区、不改共享 `httpClient` 的 JavDB 登录墙/分类器；不在此方案里做代理设置项。
- 不做“候选勾选 + 行内编辑人工列”的复杂面板；人工裁定只保留待处理行的候选点选/填链接/重搜词/放弃与演员主页的“不再自动补资料 / 恢复”，
  不恢复 CSV 列编辑。
- 不改作品抓取工作台、不处理头像、不做全站爬、不做以图搜图。
