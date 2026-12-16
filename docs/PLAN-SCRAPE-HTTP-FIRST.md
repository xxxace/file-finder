# 抓取支线重构总纲：DB-First · 可扩展 HTTP 引擎（v2.0）

> 状态：**架构定稿（2026-12-15 v2.0）· 1.1 gate 已通过，已消除阻塞项，可进入实施**。
> 本文件只回答 **why / what / 架构决策 / 边界与白名单 / 阶段与验收**；实现契约看 [SPEC-SCRAPE-HTTP-JAVDB.md](SPEC-SCRAPE-HTTP-JAVDB.md)，历史追溯看 [ARCHIVE-SCRAPE-HTTP-FIRST-HISTORY.md](ARCHIVE-SCRAPE-HTTP-FIRST-HISTORY.md)。

## 0. v2.0 核心架构裁决（2026-12-15 升级）

| 编号 | 裁决 | 边界 / 落地原则 |
|---|---|---|
| **D1** | **DB-First，独立新表，彻底消灭外置粘性文件**：待补筛选依托 `cache.sqlite` + `works`，任务记录、断点、原生归档与日志全部写入**独立新表**，与业务主表和导入导出彻底解耦。 | **严禁**生成 Python 时代 `todo.txt`/`results.jsonl`/`failed.jsonl`/`summary.csv`/`success.jsonl`/`event.log.jsonl`/`meta.json`。主数据复用 `works`/`actors`/`scrape_hits`；新增 4 张独立运行表 `scrape_jobs`/`scrape_job_items`/`scrape_events`/`scrape_archives`（零外键耦合、不进 `.ffbak` 导入导出）。**唯一明确例外**：`~/.file-finder/scrape-pacing.json` 仅保存节拍令牌桶跨任务状态（`tokens`/`updatedAt`/`lastResponseAt`，只加不减），其余运行态仍全部进 SQLite；迁 SQLite 另开任务处理。 |
| **D2** | **可扩展 Provider + 字段 Merge 引擎**：将站点抓取消耦为 `ScrapeProvider` 接口 + `merge.ts` 字段聚合器；一期主落地 `JavdbHttpProvider`（默认源），架构原生支持后续增源与“匿名源优先、登录源补缺”策略。 | 不在 `routes.ts`/调度器硬编码单一站点规则；多源合并后**单次原子写库**，防止 `work_actors` 互相覆盖；严格尊重 `manual_fields_json` 与解绑账。 |
| **D3** | **通用队列调度重构与安全底线**：抽取通用 `scrape/runner.ts`（`runScrapeQueue`）收口 Gate 暂停、取消、绝对时钟节拍/冷却（`cooldownUntil`/`nextPaceAt`）与 DB 断点恢复；默认节拍采用后续裁决版本，并保留风控自适应退避与熔断。 | 不设每日硬闸，默认节拍：并发 1、候选/详情 `4–10s`、部间 `humanPause(10–21s)` + 12% 长尾 `45–120s`、每 12 部 `60–180s`，令牌桶容量 4 / 每 15s 回 1；错误分流：解析/质量直接记错不重试，超时/连接/TLS 首次 `2–5s` 短退避（连续 3 部升 `120s`），仅站点拦截保留 `120s→240s` 与连续 3 组熔断。旧 `grab.ts` 一期保留不破坏，后续通过薄 adapter 迁入同款 runner。 |
| **D4** | **HTTP-First 传输与浏览器安全闭环**：沿用 Gate 1.1 实测通过的 Electron `session.fetch`（`persist:assistant` + 动态 `CHROME_UA` + 独立 25s 超时 `AbortController`）。 | `cooldown` **绝不清整分区 Cookie**；`LoginWall` 仅精确处理失效的 `javdb.com` 会话 Cookie 并防死循环；`loginWindow` 存活时禁止 `resume`。 |
| **D5** | **前端无缝复用与断点接管**：复用现有 `MetadataStage`/`MetadataRow`/`buildReport`/`useAssistantJob`，打通 `retryFailed` 绕过负缓存、跳过数提示、弹窗重开回挂及崩溃任务恢复；片库新增「抓取」工作台承接候选预检、任务明细、对照与结构化日志。 | 前后端跨层类型统一收口于 `shared/contracts.ts`（遵循 `AGENTS.md` §6）。 |

**字段完整度两套口径**：**核心 6 字段**（`title`/`releaseDate`/`duration`/`studio`/`tags`/`actors`，不含导演/系列）用于待补扫描与 UI 完整度；**八字段 `isFullWork`**（另含 `director`/`series`）用于多源合并判齐（当前 `includePartial` 缓存快路径也以它作为可直接复用的门槛）。

## 1. 背景与为什么升级 v2.0

- **原 v1.5 痛点**：① 仍沿用 Python 思路写 `success.jsonl`/`failed.jsonl`/`event.log.jsonl` 外置粘性文件，与 `library.sqlite` 形成双账本；② 写死单源硬编码，后续扩展免登录站优先/多源补缺需推倒重来；③ 评审发现登录窗死循环、`useMetadataTask.retryFailed` 断开、Step 2 重试/暂停状态机漏洞及文件白名单遗漏。
- **v2.0 目标**：以 `library.sqlite`（WAL 模式）为唯一状态与审计核心，构建 **“通用调度器 + 可插拔 Provider + 字段级 Merge + 自适应风控退避 + SQLite 断点恢复”** 的高性能可扩展抓取内核；与旧 BrowserWindow 封面抓取并行稳定共存。
- **非目标**：本批不删除 `tools/`、不强行替换旧 `grab.ts` 封面管线、不做独立日志可视化大面板（先保证 SQLite 契约与查询接口就绪）、不做代理池 UI。

## 2. 模块与允许触达文件清单

**新增**
- `electron/server/repos/scrapeRepo.ts`：`scrape_jobs` / `scrape_job_items` / `scrape_events` / `scrape_archives` 的纯 SQLite WAL 读写、启动恢复与滚动清理（仅此层写 SQL）。
- `electron/server/assistant/scrape/`：
  - `types.ts`：`ScrapeProvider` / `RatePolicy` / `ScrapeContext` / `WorkFetchDraft` 内部契约
  - `httpClient.ts`：`session.fetch` 封装、动态 UA、独立超时与 `reqSignal` 隔离、响应错误分类
  - `pacing.ts`：拟人长尾节拍、绝对时钟等待、自适应冷却倍率与连续拦截熔断
  - `loginWindow.ts`：单例可见登录窗、旧 Cookie 快照/精确清理、防死循环关窗判定
  - `normalize.ts`：`normDuration`、`normalizeReleaseDate`、绝对封面 URL、`ExtractedFields` 纯净映射
  - `merge.ts`：多 Provider 候选聚合与字段级合并（含完整度分级：`ready` vs `full`）
  - `runner.ts`：通用可中断队列执行器（`runScrapeQueue`：Gate、暂停归队、重试闭环、DB 断点同步、批量事件落库）
  - `providers/javdb.ts` + `providers/index.ts`：`JavdbHttpProvider`（cheerio 解析）与 Provider 注册表
  - `pipeline.ts`：补资料任务装配入口（扫描/过滤/DB 建单/恢复/触发 `runner`）

**新增前端（片库抓取工作台）**
- `src/views/Library/scrape/`：`ScrapeWorkbench.vue` / `ScrapeHistoryRail.vue` / `ScrapePickPane.vue` / `ScrapeJobPane.vue` / `ScrapeInspector.vue` / `scrapeModel.ts` / `useScrapeWorkbench.ts` / `scrape.less`。

**允许修改的既有文件**
- `shared/contracts.ts`：新增跨层 `AssistantJobKind` / `ScrapeEvent` / `ScrapeJobItemRow` / `MetadataHttpJobSnapshot` / `StartMetadataHttpBody` 等类型，`LibraryTab` 增加 `'scrape'`。
- `electron/server/repos/libraryDb.ts`：建 4 张独立表及 `net_idx`/`consecutive_blocks`/`consecutive_transient` 迁移（零耦合业务主表，不入 `.ffbak` 快照）。
- `electron/server/repos/libraryRepo.ts`：`listWorkMissingFieldsMap`（核心 6 字段待补判据）/`listPartialWorkKeys`/`listMetadataTombstones`。
- `electron/server/assistant/pipelines/scan.ts`：待补扫描增加库状态标注、`includePartial`/`includeFull`/`includeBareVideo`、`__all__` 与 `manual` 清单。
- `electron/server/assistant/stores/rules.ts`：`ExtractedFields` 等类型改为从 `shared/contracts.ts` 复用再导出。
- `electron/server/assistant/stores/jobs.ts`：`JobKind` 加 `'metadata-http'`、`Job.events?: ScrapeEvent[]`（内存 500 条滚动）、`createJob` 支持可选 `id`/恢复初始进度与行、`snapshotJob` 仅对应字段存在时下发。
- `electron/server/assistant/routes.ts`：`startJob` 分发与原子单飞互斥（`running || paused`）；未知 `providers` 返回 400；`controlJob` 登录窗存活拒 `resume`（409 + 置顶）；新增 `GET /assistant/scrape/jobs|items|events|archive` 只读接口与启动维护触发。
- `package.json` / `package-lock.json`：仅增 `cheerio`（走主进程 `notBundle()` 外置依赖）。
- `src/api/assistant.ts`、`src/views/FileFinder/assistant/useMetadataTask.ts`、`src/views/FileFinder/AssistantCoverModal.vue`、`src/views/FileFinder/assistant/MetadataStage.vue`（恢复/跳过提示与 HTTP 引擎入口）。
- `src/views/Library/index.vue`、`useLibraryState.ts`、`styles/library.less`、`src/views/Shell/useGlobalHistory.ts`、`src/components/FfSegment/index.vue`（抓取 Tab、历史载荷 `scrapeJobId` 与状态点）。
- `tests/`：新增纯函数、状态机控制流、SQLite 仓储、Provider/路由与抓取工作台模型单测。

**只读复用（不改既有行为）**：`pipelines/grab.ts`、`browser/siteFetch.ts`（仅参考 UA 公式）、`browser/queue.ts`（`sleep`/`combineSignals`/`trackWindow`/`untrackWindow`）、`browser/sources/javdb.ts`（类型/常量/映射函数复用）、`lib/textNormalize.ts`。

## 3. 1.1 Gate 实测基线（2026-12-15 已通过）

1. **SSR 验证通过**：`session.fromPartition('persist:assistant').fetch` 搜索 `JUQ-439` 返回 200 及完整 `.movie-list`（91 `.item`、20 条 `/v/` 链接）；`Response.url` 可能为空串，判定必须以响应体/标题为准。
2. **Cookie 方案选 A**：`session.fetch` 自动携带 `persist:assistant` 下 `_jdb_session`、`remember_me_token`、`cf_clearance`、`over18`，不手动拼 `Cookie` header；`DFDM-031` 亦命中。
3. **Abort/超时分离通过**：独立 `timeoutController` + `reqSignal` 经 `combineSignals` 组合，用户 abort 在 0ms reject 且可精确区分 `timeout` 与暂停。

## 4. 实施阶段与验收总标准

| 阶段 | 交付内容 | 说明 |
|---|---|---|
| **Stage A（DB + 引擎底座）** | `libraryDb.ts` 新表 + `scrapeRepo.ts` + `httpClient`/`pacing`/`loginWindow`/`normalize`/`merge`/`runner` | 全纯内存/SQLite 闭环，零外置 JSONL/CSV（仅 `scrape-pacing.json` 令牌桶例外）；单测全绿 |
| **Stage B（JavDB Provider + 路由 + 前端）** | `providers/javdb.ts` + `pipeline.ts` + `routes.ts` + `useMetadataTask` + `AssistantCoverModal` | 接入 HTTP 补资料入口、断点续跑与 `retryFailed` |
| **Stage C（验证与演进预留）** | `typecheck` + 单测 + `npm run build` 打包带 `cheerio` + 真机 3–10 部对拍 | 验证后可在 Backlog 接入匿名源优先（JavBus/DMM）与旧 `grab.ts` 迁入 `runner` |

**验收红线**：`npm run typecheck`、`npm test`、`npm run lint` 全绿；`npm run build` 打包产物正常运行 `cheerio`；运行全程**零 `scrape-logs`/JSONL/CSV 生成**（仅允许 `scrape-pacing.json` 节拍令牌桶跨任务状态例外）；`library.sqlite` 实时落盘每部结果与事件，重启可恢复中断任务；`LoginWall` 不死循环；`retryFailed` 绕过墓碑生效；暂停/恢复严格补足剩余冷却与节拍；并发单飞互斥无竞态。

## 5. Backlog（演进路线，按需立项）

1. 新增免登录匿名 Provider（如 JavBus / DMM），在 `merge.ts` 启用“匿名源高频打底 + JavDB 补缺”组合策略，彻底降低登录号风控暴露。
2. 将 `grab.ts` / `actorMatch.ts` 迁入通用 `scrape/runner.ts` + `httpClient`，统一双管线队列底座。
3. 在前端增加结构化事件查看器与 `ambiguous` 多候选交互选片弹窗、`.nfo` 元数据导出能力。
