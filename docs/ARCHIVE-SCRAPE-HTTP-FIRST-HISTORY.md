# ARCHIVE · 抓取支线 HTTP-First 历史与误判台账（只做追溯，不参与实现）

> ⚠️ **历史档案，不得当现状执行**。现行决策看 `PLAN-SCRAPE-HTTP-FIRST.md` §0，实现契约看对应 `SPEC-*.md`。
> 用途：保留为什么这么定、哪些假设被推翻过，避免后来 Agent 重新踩坑。

## 1. 版本演进

| 版本 | 主要变化 |
|---|---|
| v0.1（2026-12-14） | 初稿：HTTP-First 替代 BrowserWindow，核心是 TLS 指纹 + cheerio + 外部脚本迁入 |
| v0.2 | 新增「单源任务、不静默降级」；登录态细化；分批边界改为新增优先 |
| v0.3–v0.4 | 审查推翻自适应节奏：节奏不因任务量变；补数据结构 Row/Event/JobKind 为可视化打底 |
| v0.5–v0.8 | EventLog 落盘；补 ExportTodo、原始存档 success.jsonl/failed.jsonl；ArchiveWriter 内存 Set 去重 |
| v0.9 | 补 Step 4 写库幂等：`meta_updated_at` 前置检查 + `scrape_hits` 主键天然幂等 |
| v0.10 | 对照 Python 源码修正 Cookie/暂停/候选词/命中缓存；仍错把 `normalizeCode` 当合法性校验 |
| v0.11–v0.12 | 推翻了 got-scraping 选型：改 Electron `session.fetch()`；补 Electron 细节（主进程、冷却、locale cookie、错误处理、cheerio 差异等） |
| **v1.1（2026-12-15）** | 主人裁决 + 审查报告大修：新增 §0 已拍板（单源 Phase 0、只新增自身、不设每日硬闸、站点源语义、gate）；冷却不清 Cookie；待补名单回到扫描缓存；节奏按 Python 分段；修字段/接口/日志/校验/E5 文本拼接等误判 |
| **v1.2（2026-12-15）** | 文档重排：拆为总纲 `PLAN-...` + Phase 0 spec + HTTP javdb spec + 本历史档案；实施按阶段只读对应文档；通用底座候选只进 backlog |
| **v1.3（2026-12-15）** | 主人明确补资料抓取源唯一且后续只有 **JAVDB**：删除 Phase 0「用户选源」spec 与 `sourceId`/源选择整套设计；minnano 等其它站点移出范围；HTTP spec 改为复用现有 `scanMissingMetadata`/`evaluateMetadataDocs` 待补清单与 `GrabRowLike` UI 行模型，不再新写 `exportTodo`/`validCode` |
| **v1.4（2026-12-15）** | 主人澄清：① **结构化日志保留**（后续可视化/排障需要；改批量写+内存 500 滚动+不逐条 fsync，不是砍掉）；② 单次任务典型 **3–10 部**，删除 900 部长跑假设与增量写库等重机制；③ 按三路独立审计修复契约：cheerio 进依赖/白名单、Gate 判据改响应体/真实样本/AB 都测、超时与暂停异常分离、登录 Cookie 用 `SESSION_HINTS`、首请求前写 locale、取消也 flush+Step4、tombstone 负缓存 TTL 7 天 + 可重跑、新旧路线 javdb 全局单飞、行/进度/inflight 协议对齐、缓存 payload 用扁平 ExtractedFields、补 normalizeReleaseDate |
| **v1.5（2026-12-15）** | 主人纠正：**不能因为 3–10 部就删安全/保险机制**；节奏完全依照 Python 脚本；持久化要像 Python 一样逐条落、重跑按完成集跳过。修正：删掉“小批量不需要增量/断点”的借口；改为**每部成功即时写库+存档、失败即时写 failed（not_found 永久负缓存、其它可重试）**，取消/崩溃不丢已 successes；tombstone 去掉 7 天 TTL（对齐 Python `--retry-failed` 语义）；§0 明确列出 Python 精确节奏与失败语义作为不可压快基线 |
| **v2.0（2026-12-15）** | **DB-First + 可扩展引擎定稿**：① 彻底废除 Python 式外置 JSONL/CSV/TXT 粘性文件（`resultsArchive.ts`/`success.jsonl`/`failed.jsonl`/`event.log.jsonl`），全部运行态、断点与事件收口进 `library.sqlite`（新增 `scrape_jobs`/`scrape_job_items`/`scrape_events`，不入 `.ffbak` 快照）并最大化复用现有 `works`/`scrape_hits`；② 抽象 `ScrapeProvider` + 字段级 `merge.ts` + 通用 `runner.ts`，支持后续匿名源优先/多源补缺，消除旧 `grab.ts` 重复状态机；③ 解决独立审查全部阻塞项：防死循环登录窗（旧会话清理+离页变更判据+连续熔断+409 禁 resume）、`useMetadataTask.retryFailed` 绕过墓碑、`runner` 单层循环内 `LoginWall`/暂停/绝对时钟恢复控制流闭环、完整白名单与 `AssistantCoverModal` 回挂 |
| **v2.1（2026-12-16）** | 按审查共识同步当前实现：节拍改为候选/详情 `4–10s`、部间 `humanPause(10–21s)`、每 12 部长休 `60–180s`；允许 `~/.file-finder/scrape-pacing.json` 作为唯一跨任务节拍令牌桶例外（其余运行态仍进 SQLite）；错误分流改为解析/质量直接终态、仅拦截走 `120→240s` 熔断、短期网络异常 `2–5s` 退避；字段口径拆为核心 6 字段（待补扫描/UI）与八字段 `isFullWork`（多源合并判齐）；补齐片库抓取工作台、`/assistant/scrape/*` 只读接口与白名单；同步 `types.ts` 过时注释 |

## 2. 已纠正的误判台账（后来者不要再犯）

| 旧说法（错/过时） | 事实/修正 |
|---|---|
| 现有 BrowserWindow 是 5 并发 + 1.2s 间隔 | 实际 javdb 已调为 `MAX_ACTIVE_PER_HOST['javdb.com']=1`、`HOST_GAP_OVERRIDE=15000ms(±30%)`、每部后再停 8s（`queue.ts`/`grab.ts`） |
| 老路线用了 Electron 默认 UA 所以返 CSR | 现有 `siteFetch` 早已用 `process.versions.chrome` 拼 Chrome UA；2026-11-30 根因是登录态失效 + 速度过快被停 24h。HTTP 的 UA 也必须动态拼，不能写死 Chrome/131 |
| Python 已实测超 120 不触发风控，所以可删每日硬闸 | 仓库无此证据；`2_scrape_javdb.py` 实际默认 `--daily-limit 120`，README 记录 60+ 部被停 24h、建议 ≤90/天。2026-12-15 主人明确裁决撤掉每日硬闸：这是**产品决策**，不是“实测超 120 安全” |
| 待补名单扫描 `works` 表 `WHERE meta_updated_at IS NULL OR title='' AND ...` | 1) `works` 行只由 `upsertWorkAndActors`/手补创建，会漏“有卡无记录”⇒ 来源应为 `cache.sqlite` + `parseTitle`；2) SQL 优先级 `A OR B AND C` 实际是 `A OR (B AND C)`，条件必须加括号 |
| 合法性校验用 `!!normalizeCode(code)` | `normalizeCode` 只是归一（`HELLO` 也非空）；须用唯一 `isValidWorkCode`（对齐 Python VALID_CODE_RE / DATE_CODE_RE） |
| 冷却时清 `persist:assistant` Cookie、换 TLS 指纹、重建 session | `persist:assistant` 与老路线共用，清 Cookie 会连登录态一起丢；Chromium 网络栈固定无指纹可换；冷却只等待 120s（可清缓存）+ 写回 `locale=en`，不清 Cookie、不换源 |
| 登录窗复用 `passChallenge` | `passChallenge` 检测 CF 消失即自动关窗，不适合等用户手动登录；用独立 `loginWindow.ts` 等待用户关窗/出现登录 Cookie |
| 暂停后直接 resume；当前 work 丢失没关系 | `pauseJob` 会 abort 并替换 controller；被暂停打断的当前 work 必须 `unshift` 回队首，且每个请求前现取 `job.controller.signal` |
| `humanPause` 适用于所有间隔 | Python 只在相邻两部之间用 `human_pause`；候选词之间、搜索→详情用 `uniform(5,12)`；每 12 部休息用 `uniform(60,180)`；12% 额外停顿 `uniform(45,120)` |
| javdb 候选词 3 个（含 FC2-PPV），间隔 1–2s | 实际只有 2 个候选（预处理后的 query + 去前导 0 变体）；FC2-PPV 在 `to_search_query` 预处理；候选间隔 5–12s；候选①精确、候选② loose；绝不 hits[0] 兜底 |
| 清洗函数 `normDuration` 输出 HH:MM:SS、`normAlias` 做括号转换、`extractActorKey` 取 `/actress/` | Python 实际：`norm_duration` → `N 分钟`；`norm_alias` → 去空白+小写；`extract_actor_key` → `/actors/<key>`。Electron 里演员 alias/site key 交给 repos 现有 `normalizeActorName`/`extractSiteActorKey`，不另写第二套 |
| `metadataReady(row)` 可直接收 `MetadataHttpRow`；`upsertWorkAndActors(workKey, {...})` | `metadataReady` 接受 `ExtractedFields` 形（需 director 等）；`upsertWorkAndActors` 是单对象入参；应映射并经现有 `toJavdbWorkInput(workKey, meta)` 写入，`metaSource='javdb'`（不是 `'javdb-http'`，否则 `actor_site_refs.site_id` 分叉） |
| `scrape_hits.hit_site='javdb-http'`，缓存按路线隔离 | 缓存不隔离：读写只用 `work_key + field_kind='metadata'`，`hit_site` 用站点身份 `'javdb'`；路线标签只留在 Row/EventLog |
| `bs4GetText = $el.text().replace(/\s+/g,' ')` 能等价 BS4 | 不能：`<a>A</a><a>B</a>` 的 `.text()` 是 `AB`，没有空白可压；要递归文本节点 `join(' ')` |
| EventLog 纯内存 / 路径 `{jobId}.jsonl` / 内存 events 无限增长 | 统一为 job 目录 `{jobId}/event.log.jsonl`；`job.events` 内存滚动 500 条（防 snapshot 轮询 MB 级）；文件 5MB/20000 行停止追加；按 `meta.json.endedAt` 7 天清理 |
| 第一阶段「全量并列，再做第二三批替换」 | 主人 2026-12-15 定：HTTP 方案只新增自身；替换旧路线/清理 scripts/定时后台移出本方案，后续另拍板 |
| Phase 0 单源用户选择、默认源规则、`sourceId` 契约、源选择 UI | **v1.3 作废**：补资料抓取源唯一恒为 JAVDB，无需选择（`metadataSources()` 现状已是固定 javdb）；不预埋未来多源，不做源选择器 |
| 新建 `exportTodo.ts` / `validCode.ts` 扫 cache 并抽番号 | **v1.3 作废**：已有 `scanMissingMetadata`/`evaluateMetadataDocs`（唯一待补判据）与 `queryOf`/`parseTitle`；复用即可，减少重复实现与性能开销 |
| 另建独立 `MetadataHttpRow` 让 UI 新增一套报告模型 | **v1.3 修正**：行结构兼容现有 `GrabRowLike`（`writeRel/status/query/title/metadata` 等），复用 `MetadataStage`/`buildReport`；执行明细放附加字段 |
| “日志/EventLog 没有消费方就砍掉” | **v1.4 拒绝**：日志是后续可视化与用户排障的基础（主人明确要保留）；改为优化实现（批量写、内存滚动 500、不逐条 fsync、安全清理），不砍功能 |
| 900 部长跑 / 11–13h / 必须增量写库断点恢复 | **v1.4 修正**：实际单批典型 3–10 部；不建重型续跑机制，但取消/异常也要 flush+Step4 保存已成功结果与日志 |

## 3. 旧审查记录摘要（仅追溯）

- **A 类（自适应）**：用户明确拒绝「小批量就快」；节奏不因任务量调整。
- **B 类（简化）**：Cookie 读取不是桥接；镜像池与限速分离；初版大架构图已废弃（避免实施者误以为要一次搭全套）。
- **C 类（缺口）**：session.fetch 前置 gate（SSR / Cookie / Abort）；locale=en 固定；候选词与封面优先级按实际 Python 规则；缓存不隔离；暂停=abort。
- **D/E 类（Electron 专属）**：HTTP pipeline 必须在主进程；`session.fetch` 错误分类；cheerio 与 BS4 差异；代理留到第二批；登录窗/首启 persist 分区自动建。现行细节已并入 `SPEC-SCRAPE-HTTP-JAVDB.md`。

## 4. 设计底座的历史提醒

- 现有 `stores/jobs.ts` 与 `browser/queue.ts` 是跨功能共享底座（状态/暂停/取消/限速/重试）；新路线只消费原语，不重造状态机。
- 真正重复的是各 pipeline 里的 worker 循环（`grab.ts`/`apply.ts`/`frame.ts`/`actorMatch.ts`）；`runJobQueue` 抽取仅记在总纲 §6 backlog，**等旧路线与 HTTP 路线两个真实消费者都跑通后另行决定**，不得在本次改动里顺手重构。
