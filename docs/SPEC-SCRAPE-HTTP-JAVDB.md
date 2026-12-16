# SPEC · 抓取支线：DB-First 可扩展 HTTP 引擎与 JavDB 实现（v2.0）

> 状态：**v2.0 架构定稿（2026-12-15）· Gate 1.1 已通过，阻塞项已闭环，可直接实施**。
> 先读总纲 [PLAN-SCRAPE-HTTP-FIRST.md](PLAN-SCRAPE-HTTP-FIRST.md)。本契约彻底取代 v1.5 的外置 JSONL/CSV 方案，全部运行态、持久化与审计计算收口至 `library.sqlite`（WAL），唯一例外是 §0 的 `scrape-pacing.json` 节拍令牌桶跨任务状态。

## 0. 安全与节拍基线（对标 Python 并升级为策略引擎）

默认节拍采用 2026-12-15 后续裁决版本（低于早期 Python 离线脚本基线）作为 `JavdbHttpProvider.ratePolicy` / `DEFAULT_JAVDB_RATE_POLICY` 默认配置，并由测试锁定：

| 时点 | 默认公式 | 策略参数名 |
|---|---|---|
| 候选①未中 → 候选②前 | `uniform(4_000, 10_000)` ms | `candidateGapMs: [4000, 10000]` |
| 搜索命中 → 详情请求前 | `uniform(4_000, 10_000)` ms | `detailGapMs: [4000, 10000]` |
| 一部出网处理完 → 下一部（还有下一部） | `humanPause(10_000, 21_000)` + 12% 概率 `uniform(45_000, 120_000)` | `workGapMs` + `longTailChance: 0.12` |
| 每出网处理 12 部（`netIdx % 12 === 0` 且还有下一部） | `uniform(60_000, 180_000)` ms（替代上一行，不叠加） | `longBreakEvery: 12` |
| 站点拦截（401/403/429/5xx/CF）冷却 | `baseCooldownMs = 120_000`（连续拦截指数放大：`120s → 240s`，连续 3 组拦截自动熔断 `pause` 保号） | `cooldownMs` + `maxConsecutiveBlocks` |
| 短期网络异常（超时/连接/TLS） | 首次 `uniform(2_000, 5_000)` ms 短退避重试 1 次；连续 3 部才升级 `baseCooldownMs = 120_000` | `onTransientError` |
| 解析/质量失败（`ParseError`/`QualityError`） | 直接记 `parse`/`quality` 终态失败，不冷却重试、绝不写墓碑 | `persistWorkFailure` |
| 令牌桶兜底 | 容量 4、每 15s 回 1 个；跨任务持久化到 `~/.file-finder/scrape-pacing.json`（**唯一外置节拍状态例外**，只加不减，不缩短基础间隔） | `bucketCapacity` / `bucketRefillMs` |

- `humanPause(lo, hi)`：`max(lo, min(hi, exp(log(max(lo, 1)) + 0.5 * Z)))`（Box-Muller 正态 `Z` 等价实现）。
- **重要计数规则**：`netIdx` **只计实际发出过 HTTP 请求的 work 组**；`scrape_hits` 缓存命中不发请求、不睡眠、不计入 `netIdx % 12`。
- **错误分流**：只有站点拦截计入 `consecutiveBlocks` 指数冷却与 3 组熔断；超时/TLS/连接异常走短期退避；解析/质量/写库失败落终态 error/parse/quality 行。

## 1. 数据库扩展与纯 DB-First 仓储（`libraryDb.ts` + `repos/scrapeRepo.ts`）

### 1.1 复用现有库表（零重复账本）
- **待补扫描**：只读复用 `scanMissingMetadata`（`cache.sqlite` + `works.meta_updated_at`）；可选支持 `includePartial: true` 时通过 `libraryRepo.listWorkMissingFieldsMap` 追加扫描 `works` 中**核心 6 字段**（`title`/`releaseDate`/`duration`/`studio`/`tags`/`actors`，不含导演/系列）缺失、对应字段未手工锁定、且站点缓存未声明天然无该字段的记录。**八字段 `isFullWork`**（另含 `director`/`series`）用于多源合并判齐与 `includePartial` 缓存快路径门槛。
- **作品/演员/标签写入**：全部经 `libraryRepo.upsertWorkAndActors`（WAL 单事务，`metaSource` 传站点 ID `'javdb'`，绝不传 `'javdb-http'`），自动保护 `manual_fields_json` 与 `work_actor_exclusions`。
- **跨任务缓存与墓碑**：全部复用 `scrape_hits`（`field_kind = 'metadata'`）：
  - 命中写入纯 `ExtractedFields`（含 `cover`，不含 `publisher`/`code`），`ON CONFLICT` 自动清 `tombstone = 0`；
  - **仅正常空搜索 `not_found`**（见 §3.1）调 `markScrapeTombstone(workKey, 'metadata')` 写 `tombstone = 1`；`ambiguous`/`blocked`/`error`/`parse`/`quality` **绝不写墓碑**。

### 1.2 新增 4 张独立运行/归档表（`libraryDb.ts`，零外键耦合，不进 `.ffbak` 导入导出）
1. **`scrape_jobs`**：
   - `job_id TEXT PRIMARY KEY`、`kind TEXT NOT NULL`、`status TEXT NOT NULL`（`running|paused|done|cancelled|error|interrupted`）
   - `serial TEXT`、`scope TEXT`、`total INTEGER`、`processed INTEGER`、`hits INTEGER`、`misses INTEGER`、`blocked INTEGER`
   - `cooldown_until INTEGER`、`next_pace_at INTEGER`、`net_idx INTEGER NOT NULL DEFAULT 0`、`consecutive_blocks INTEGER NOT NULL DEFAULT 0`、`consecutive_transient INTEGER NOT NULL DEFAULT 0`、`options_json TEXT`、`message TEXT`
   - `started_at INTEGER NOT NULL`、`updated_at INTEGER NOT NULL`、`ended_at INTEGER`
2. **`scrape_job_items`**：
   - `job_id TEXT NOT NULL`、`seq INTEGER NOT NULL`、`work_key TEXT NOT NULL`、`write_rel TEXT NOT NULL`、`target_json TEXT NOT NULL`
   - `status TEXT NOT NULL`（`queued|running|ok|no-id|no-match|blocked|bad-cover|error`）、`reason TEXT`（`ok|not_found|ambiguous|blocked|error|parse|quality`）
   - `hit_site TEXT`、`blocked_kind TEXT`、`error_detail TEXT`、`attempts INTEGER NOT NULL DEFAULT 0`、`row_json TEXT`、`updated_at INTEGER NOT NULL`
   - `PRIMARY KEY (job_id, write_rel)`；建索引 `idx_scrape_items_job_seq (job_id, seq)`。
3. **`scrape_events`**：
   - `event_id INTEGER PRIMARY KEY AUTOINCREMENT`、`job_id TEXT NOT NULL`、`ts INTEGER NOT NULL`、`level TEXT NOT NULL`、`scope TEXT NOT NULL`、`action TEXT NOT NULL`、`work_key TEXT`、`data_json TEXT`
   - 建索引 `idx_scrape_events_job_id (job_id, event_id)`。
4. **`scrape_archives`**（站点原生归档独立存储，不污染 `works` 与 `scrape_hits`）：
   - `work_key TEXT NOT NULL`、`provider_id TEXT NOT NULL`、`raw_json TEXT NOT NULL`、`durations_json TEXT`、`updated_at INTEGER NOT NULL`
   - `PRIMARY KEY (work_key, provider_id)`；保存站点原始未裁字段（如 `publisher`、`code`、原始时长/日期、抓取耗时），完全独立于 `.ffbak` 导出/导入与 `works` 表。

### 1.3 `scrapeRepo.ts` 职责与性能约束
- **全走 `enqueueLibraryWrite`**：与 `libraryRepo` 共用串行写队列与 WAL 连接，避免 `SQLITE_BUSY`。
- **批量写事件**：`appendScrapeEventsBatch(events)` 在单事务内批量 `INSERT`，`runner` 每 `1s` 或满 `50` 条刷一次，暂停/收尾/出错立即 `flush`。
- **子项更新契约**：`updateScrapeJobItemsBatch` 在调用方未传 `row` 时保留已有 `row_json`（仅显式传 `row: null` 才清空），避免状态变更抹掉审计行。
- **原生归档独立写**：`upsertScrapeArchive({ workKey, providerId, raw, durations })` 只写 `scrape_archives`，可独立清理，不影响 `works`/`actors`/`scrape_hits`。
- **启动自愈与自动清理**（仅在 `process.env.NODE_ENV !== 'test'` 且由 `routes.ts` 初始化触发，不在模块顶层副作用执行）：
  - 启动时将遗留 `status IN ('running', 'paused')` 的历史 `scrape_jobs` 标为 `'interrupted'`、`scrape_job_items` 中 `'running'` 重置为 `'queued'`，供用户一键续跑或审计；
  - 自动清理 `ended_at < now - 30 天`（且最多保留最近 50 个已结束 job）及其关联 `scrape_job_items` / `scrape_events`，零文件目录遍历风险。

## 2. 可扩展核心架构（`electron/server/assistant/scrape/`）

### 2.1 `ScrapeProvider` 接口与多源可扩展性（`types.ts` + `merge.ts`）
```ts
export interface ScrapeProvider {
  readonly id: string;                 // 如 'javdb'，用于 metaSource / actor_site_refs / scrape_hits
  readonly name: string;
  readonly capabilities: readonly ('metadata' | 'cover')[];
  readonly requiresAuth: boolean;
  readonly origin: string;
  readonly ratePolicy: RatePolicy;
  prepareSession?(ses: Session): Promise<void>; // 如写 locale=en Cookie
  buildCandidates(workKey: string): string[];   // JavDB: [query, altQuery]
  fetchWork(workKey: string, ctx: ScrapeContext): Promise<ProviderFetchOutcome>;
}
```
- **字段级聚合（`merge.ts`）**：
  - 定义 `WorkDraft`（`ExtractedFields` + `publisher?` + `fieldSources` + `primarySite`）。
  - 一期默认单源 `providers = ['javdb']`：单源命中直接过 `metadataReady(draft.fields)`。
  - **多源扩展契约（预留即用）**：当任务传入多个 `providers`（如未来 `[anonymousProvider, javdbProvider]`）时，`runner` 按优先级依次抓取直到 `isFullWork(merged)`（八字段全齐）或队列用尽；`mergeDrafts` 按站点权重逐字段补空、聚合 `tags` 与 `actors`（演员记录保留来源 `siteId` 供 `actor_site_refs` 对齐），**合并完成后仅单次调用 `upsertWorkAndActors`**，避免多次写入相互删除 `work_actors(source='scraped')`。

### 2.2 传输层与错误分类（`httpClient.ts`）
- **请求构造**：固定 `session.fromPartition('persist:assistant')`；动态 UA `Chrome/${process.versions.chrome}`；**独立 `timeoutController`（25s）** 与 **请求发起瞬间捕获的 `reqSignal`（`job.controller.signal` 快照）** 通过 `combineSignals` 合成；**请求返回/抛错后禁止重读 `job.controller.signal`**（`pauseJob` 会先 abort 再替换新 controller）。
- **严格分类顺序（消除 403/无 Cookie 误判）**：
  1. **中断/超时分离**：若 `job.cancelled || job.status === 'paused' || reqSignal.aborted` → 抛 `UserCancelledError`（控制流）；仅 `timeoutController.signal.aborted` → 抛 `RequestTimeoutError`（走短期退避重试，**严禁归队紧循环**）。
  2. **HTTP 状态与 WAF 拦截**：`401/403/429/5xx` → `HttpBlocked`；响应含 `Just a moment...` / `cf-browser-verification` / `#challenge-form` → `CloudflareChallenge`（注意 Gate 1.1 已证实正常页自带 `challenge-platform` 脚本，**禁止**拿 `challenge-platform` 字符串判 CF）。
  3. **HTML 登录墙检测**：响应前 4KB 含 `Sign in | JavDB` 或存在登录表单（`form[action*="/sessions"]` / `input[name="password"]`）→ 抛 `LoginWallError`。
  4. **正常空页 vs 异常页（防误墓碑）**：若已解析出有效搜索容器 `.movie-list` 且无匹配项 → 正常 `not_found`；若既无 `.movie-list`（或详情页无标题 `title`）又无登录墙标记，再查 `cookies.get({ url: origin })` 是否缺失有效 `session`/`_jdb` Cookie → 缺失则归 `LoginWallError`，否则归 `ParseError`（直接终态 parse 失败，**绝不写墓碑**）。

### 2.3 防死循环登录恢复（`loginWindow.ts`）
1. **触发与精准清脏会话**：首次 `LoginWallError` 时，记录当前 `javdb.com` 上所有 `session`/`_jdb` Cookie 的名值快照 `prevSessionCookies`；若本来存在旧会话 Cookie 却被站点拒收（服务端已过期），**仅 `ses.cookies.remove(origin, name)` 移除这几个失效会话 Cookie**（**严禁**动 `cf_clearance`、`locale` 或清整分区），避免关窗检查把旧失效 Cookie 当成“已登录”。
2. **连续撞墙熔断**：维护本轮任务 `consecutiveLoginWalls`（任一 work 成功解析出非登录页时归零）。若 `resume` 后首步未取得正常响应再次撞 `LoginWallError` 且 `>= 2`，**不再弹窗**，直接保留 `paused` 并将 `job.message` 设为“登录态未生效，请手动登录后再点继续”。
3. **单例可见窗与关窗判据**：开窗（`persist:assistant`，`https://javdb.com/login`），绑定暂停后的新 `job.controller.signal`（`cancelJob` 立即销毁窗口），`trackWindow`/`untrackWindow` 成对，10 分钟超时，**不用 `passChallenge`**。每 `1s` 轮询检查窗口与会话状态，**自动关窗唯一判据**：当前 URL 非 `/login` 且存在非空 `session`/`_jdb` Cookie 且值不同于 `prevSessionCookies`（或用户手动关闭窗口）。
4. **关窗后流转**：
   - 未取消且存在新的有效 `session`/`_jdb` Cookie → 调 `resumeJob(job.id)`；
   - 否则（用户未登录直接关窗或超时）→ 显式保持 `job.status === 'paused'` 与 `gate` 挂起（不放行、不开第二个窗）。
5. **路由防重入**：`loginWindow` 存活期间，`POST /assistant/jobs?id=...&act=resume` 由 `routes.ts` 的 `controlJob` 拦截，置顶登录窗（`win.focus()`）并返回 `409` `{ code: 409, error: '请先在弹出的登录窗口完成 JavDB 登录', kind: 'login-window-open' }`。用户显式通过 `controlJob` 点击继续时重置本轮连续登录墙计数并清空遗留提示文案（`loginWindow.ts` 内部自动恢复路径不经过该重置，仍保留连续撞墙熔断）。

### 2.4 通用队列执行器与状态机闭环（`runner.ts`）
用单层循环 + 外层 `try/catch/finally` 彻底消除 v1.5 Step 2 控制流漏洞：

```ts
// 1. 请求前统一等待（合并 Gate 暂停 + 绝对时钟冷却/节拍），解决暂停恢复跳过剩余等待
async function waitBeforeNetwork(job, state, signal): Promise<void> {
  for (;;) {
    await job.gate.wait();
    if (job.cancelled) throw new CancelledError();
    const waitUntil = Math.max(state.cooldownUntil, state.nextPaceAt);
    const rem = waitUntil - Date.now();
    if (rem <= 0) return;
    await sleep(rem, job.controller.signal); // 被 pause 中断抛 CancelledError -> 外层 unshift 并再进 gate.wait
  }
}

// 2. 主循环（每组按 workKey 聚合，共享一次抓取与一次节拍；组内全部 writeRel 进 inflight）
try {
  while (queue.length) {
    await job.gate.wait();
    if (job.cancelled) break;
    const group = queue.shift()!;
    job.inflight.push(...group.writeRels);
    try {
      // A. 缓存快路径（!force 时先读 scrape_hits(workKey, 'metadata')，非墓碑且满足当前完整度：includePartial 需 isFullWork，否则 metadataReady）
      if (!force && await tryHitFromCache(group, includePartial)) { /* 幂等补写库+批量更新组内 scrape_job_items+按 target fan-out pushRow+progress(hitCache=true) */ continue; }

      // B. 出网路径：单层尝试循环（attempt = 0..1），LoginWall/CancelledError 对两次尝试均生效！
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          await waitBeforeNetwork(job, paceState);
          const outcome = await fetchGroupWithProviders(group, job, paceState); // 内部每次 fetch 前现取 job.controller.signal
          if (outcome.ok) { persistWorkSuccess(group, outcome); break; }
          if (outcome.terminalReason === 'not_found' || outcome.terminalReason === 'ambiguous') {
            persistWorkFailure(group, outcome); break; // 终态不冷却重试；仅 not_found 写墓碑
          }
          throw outcome.retryableError;
        } catch (err) {
          if (err instanceof LoginWallError) {
            queue.unshift(group);
            pauseJob(job.id);
            await handleLoginWall(job, err); // 内含防死循环检查 + 窗口恢复
            break; // 跳出 attempt，回 while 顶部 await gate.wait()
          }
          if (isUserInterrupt(err, job)) {
            if (job.cancelled) {
              await markGroupQueued(group); // 取消也要复位在飞子项，避免历史明细永久挂在 running
              throw new CancelledError();
            }
            queue.unshift(group); // 仅未落库的当前组归队
            await markGroupQueued(group);
            break;
          }
          if (attempt === 0 && (err instanceof ParseError || err instanceof QualityError)) {
            await persistWorkFailure(group, classifyFinalFailure(err)); // 解析/质量直接记错，不冷却重试
            break;
          }
          // 可重试错误（Timeout / HttpBlocked / CF / Other）
          if (attempt === 0) {
            const cdMs = paceState.onErrorAndComputeCooldown(err, group.workKey); // 拦截 120→240；短期异常 2–5s；连续 3 组拦截熔断
            paceState.cooldownUntil = Date.now() + cdMs;
            // 若连续拦截触发熔断：queue.unshift(group); pauseJob(job.id); break;
            continue;
          }
          persistWorkFailure(group, classifyFinalFailure(err));
        }
      }

      // C. 仅本组真的处理完（成功或终态失败）且还有下一组时，安排组间节拍（不按行数翻倍）
      if (group.didNetwork && !job.cancelled && job.status === 'running' && queue.length > 0) {
        paceState.netIdx += 1;
        paceState.nextPaceAt = Date.now() + paceState.computeInterWorkDelayMs();
        await waitBeforeNetwork(job, paceState).catch((e) => {
          // ⚠️ 已落库组后的停顿被暂停：不 unshift 重抓，只回顶部等 gate.wait()
          if (job.cancelled) throw new CancelledError();
          if (!isUserInterrupt(e, job)) throw e;
        });
      }
    } finally {
      removeInflight(job, group.writeRels);
    }
  }
  const finalStatus = job.cancelled ? 'cancelled' : 'done';
  await finalizeJob(job, finalStatus, buildSummaryMessage(job));
} catch (err) {
  if (job.cancelled || err instanceof CancelledError) {
    await finalizeJob(job, 'cancelled', buildSummaryMessage(job));
  } else {
    await finalizeJob(job, 'error', err instanceof Error ? err.message : String(err));
  }
} finally {
  await eventBatcher.flush();
}
```
- **彻底解决的坑**：
  - `attempt === 1` 触发 `LoginWall` 或用户暂停时，在同一个 `for` 的 `catch` 内被准确接住；
  - 冷却中被暂停再恢复，因 `group` 已 `unshift` 回队首，且 `waitBeforeNetwork` 在每次请求前校验 `cooldownUntil`，绝不跳等；
  - 组间停顿中被暂停，因在 `C` 块单独 `catch`，**不回队重抓**，而下次进 `attempt 0` 时 `waitBeforeNetwork` 会强制等待剩余的 `nextPaceAt`；
  - 任何未捕获异常落入外层 `catch`，正确标 `finishJob(job, 'error')` 并同步写库 `scrape_jobs`。

## 3. JavDB Provider 解析与清洗（`providers/javdb.ts` + `normalize.ts`）

- **URL**：搜索 `https://javdb.com/search?q=${encodeURIComponent(q)}&f=all&locale=en`；详情 `https://javdb.com/v/${id}?locale=en`。Job 首次出网前与冷却后调用 `prepareSession` 写入 `locale=en` Cookie。
- **候选词（最多 2 个）**：`query = toSearchQuery(workKey)`（大写 trim，`^(FC2)[-_]?PPV[-_]?` → `$1-`）；`altQuery = query.replace(/-0+(\d)/g, '-$1')`，仅当 `altQuery !== query` 时加入候选②。
- **搜索解析与匹配（修复 `pickJavdbHit` 与去重缺口）**：
  - 遍历 `.movie-list .item`，提取 `a[href^="/v/"]` 的 `^/v/([A-Za-z0-9]{3,10})` ID、`.video-title strong` 文本与 `a[title]`，**按 `id` 严格去重**（同片重复卡片不误判 `ambiguous`）。
  - **候选①**：精确比较 `normalizeCode(hit.code) === normalizeCode(query)`（仅取匹配数 `=== 1`；`> 1` **立即短路**返回 `ambiguous`，不拖到候选②也不写墓碑；`=== 0` 且有候选②时等待 `candidateGapMs` 后查候选②）。
  - **候选②**：`loose(s) = normalizeCode(s).replace(/^([A-Z]+)0+/, '$1')`，比较 `loose(hit.code) === loose(altQuery)`（独立实现于 `scrape/javdb.ts`，**不直接复用**仅支持精确匹配的 `browser/sources/javdb.ts#pickJavdbHit`）。`=== 1` 命中；`> 1` 记 `ambiguous`；`=== 0` 记 `not_found`（且仅当 `.movie-list` 存在无异常时成立）。**绝不 `hits[0]` 兜底**。
- **详情解析与清洗**：
  - `h2.title.is-4`：`title = h2 strong.current-title`；`code` 取首个**不含 `.current-title`** 的 `strong`（对齐 `browser/sources/javdb.ts#L134`，防止无独立番号节点时把标题塞进 `code`）。`title` 为空则抛 `ParseError`。
  - `.movie-panel-info .panel-block` 按中英双语键匹配 `releaseDate / duration / director / studio / publisher / series / tags / actors`；混合文本用 `bs4GetText` 递归文本节点 `join(' ')`（避免 `<a>A</a><a>B</a>` 粘连成 `AB`）。
  - 演员性别：保留 `/actors/<key>`；`a.actor-female`→`female`、`a.actor-male`→`male`，否则查 sibling `♀/♂`；块内存在至少 1 个 `female` 时其余 `unknown` 归 `male`，否则保留 `unknown`。
  - 封面：`meta[property="og:image"]` → `img.video-cover` → `https://c0.jdbstatic.com/covers/${id.slice(0,2)}/${id}.jpg`；若是 `//...` 或 `/...` 相对路径，统一转为 `https://...` 绝对地址，保证通过 `isUsableCoverUrl`。
  - **规范化**：`normDuration` 兼容 `71 minute(s)`/`100 min`/`150 分鍾`/`90 分钟` → `N 分钟`，认不出保留原值；`normalizeReleaseDate` 复用 `stores/rules.ts` 统一 `YYYY-MM-DD`。
  - **字段隔离**：严格拆分出纯 `ExtractedFields`（含 `cover`、`imgCount: 0`、`sampleSrcs: []`）写入 `row.metadata` 与 `scrape_hits.payload_json`；原生未裁数据（含 `publisher`、`code`、原始时长/日期与 `durations`）写入独立表 `scrape_archives`，`publisher` 同步回填 `MetadataHttpRow.publisher?` 供展示，绝不污染 `works` 与 `ExtractedFields`。**缓存命中分支同样过一遍 `normDuration`/`normalizeReleaseDate`**（兼容旧 `grab.ts` 写入的未归一缓存）。
- **幂等写库前检查**：`persistOk` 先 `try { getWorkDetail(workKey) } catch { null }` 检查是否已有 `metaUpdatedAt`：已有且未开启 `includePartial` 强制补缺时跳过 `upsertWorkAndActors`（**但仍执行 `saveScrapeHit` 清理潜在墓碑并更新 `scrape_job_items`**）；缺失时调 `upsertWorkAndActors(toJavdbWorkInput(workKey, normalizedFields))`。**缓存快路径（`tryHitFromCache`）异常语义**：`getWorkDetail` 读取异常或 `upsertWorkAndActors` 写库异常均落 `status:'error'` 行（`hitCache:false`、`reason:'error'`），计入 misses/processed，不触发网络重试、不写墓碑、不调用 `saveScrapeHit`。

## 4. 共享契约、前后端接口与断点接管（`shared/contracts.ts` · `routes.ts` · 前端）

### 4.1 `shared/contracts.ts` 跨层契约（兼容现有 `GrabRowLike` / `JobSnapshot`）
```ts
export interface ScrapeEvent {
  ts: number;
  level: 'info' | 'warn' | 'error';
  scope: 'job' | 'work' | 'http' | 'parse' | 'retry' | 'cookie' | 'db' | 'merge';
  action: string;
  workKey?: string;
  data?: Record<string, unknown>;
}

export interface MetadataHttpRow {
  writeRel: string;
  name?: string;
  kind?: 'dir' | 'file' | 'cover';
  query: string;                 // 原始 workKey（对齐 ScanTarget.query 与 retryFailed 反选）
  workKey: string;
  status: 'ok' | 'no-id' | 'no-match' | 'blocked' | 'bad-cover' | 'error';
  hitSite: string | null;        // 站点身份（如 'javdb'）
  route: 'javdb-http';           // 路线标签
  coverUrl: string | null;
  title: string | null;
  publisher?: string | null;     // 仅展示/审计，不进 ExtractedFields 与 works 表
  metadata?: ExtractedFields;    // 纯净字段快照（UI 完整度按核心 6 字段统计；多源合并判齐用八字段 isFullWork）
  blockedSite?: string;
  blockedUrl?: string;
  message?: string;
  persistedAt: number | null;
  cacheWrittenAt: number | null;
  reason: 'ok' | 'not_found' | 'ambiguous' | 'blocked' | 'error' | 'parse' | 'quality';
  blockedKind?: 'login' | 'cf' | '403' | '429' | '5xx' | 'tls' | null;
  durations: { searchMs: number; detailMs: number | null; totalMs: number };
  hitCache: boolean;
  errorDetail?: string;
}
```
- `ScrapeEvent`、`ExtractedActor`/`ExtractedFields` 与 `MetadataHttpRow` 纯类型收口于 `shared/contracts.ts`（`stores/rules.ts` 复用不反引），且 `MetadataHttpRow` 结构化兼容前端 `GrabRowLike`；映射规则：`ok→ok`、`not_found/ambiguous→no-match`、`blocked→blocked`、`error/parse/quality→error`。
- 同 `workKey` 多目标 fan-out：DB 主数据与 `scrape_hits` 按 `workKey` 写一次，组内每个 `target.writeRel` 各更新对应 `scrape_job_items` 行、各 `pushRow` 并累计 `progress`。

### 4.2 路由守卫、单飞互斥与断点恢复
- **单飞互斥与 `routes.ts`**：
  - `startJob` `body` 扩展 `{ serial, relPath?, targets?, retryFailed?, includePartial?, resumeJobId?, providers? }`。
  - **全局 javdb 单飞检查（所有 `await` 之后、同步 `createJob` 之前原子执行）**：启动 `metadata-http` 时若已有 `metadata | metadata-http | grab | challenge` 处于 `running || paused` → `409`；反之只要存在 `metadata-http` 处于 **`running || paused`**，`startMetadata` / `startGrab` / `startChallenge` 均拒绝 `409`。
  - **负缓存过滤**：非 `retryFailed` 时跳过 `getScrapeHit(wk, 'metadata')?.tombstone === true` 的目标；在响应 `data.message`（如 `"已跳过 N 部已确认无结果的作品"`）及 `skippedCount` 告知前端；若全被过滤则直接返回 `200 { jobId: null, total: 0, skippedCount, message }`（不写 `scrape_jobs`）。
  - **断点续跑**：`createJob` 支持可选 `{ id, rows, progress }`；传 `resumeJobId` 且 DB 中 `scrape_jobs` 为 `interrupted` 时，从 `scrape_job_items` 恢复已完成 `row_json` 与进度、`net_idx`/连续拦截与短期异常计数，仅将未完成项入队并沿用原 `jobId` 续跑。新增只读路由 `GET /assistant/scrape/jobs`、`GET /assistant/scrape/items?jobId=`、`GET /assistant/scrape/events?jobId=`（支持 `tail` 最近 N 条）与 `GET /assistant/scrape/archive?workKey=`。
  - **入参校验**：`providers` 若传入必须是已知 Provider id 的字符串数组，未知或空 id 返回 `400`（不静默回落）。
  - **缓存写失败/无番号计数**：缓存命中但 `getWorkDetail` 读取异常或 `upsertWorkAndActors` 写库失败时与网络成功路径一样落 error 行（`hitCache:false`）、不重试网络、不写墓碑；`no-id` 目标处理完同样同步 job 计数到 DB。
  - **取消复位**：在飞请求被取消时当前组 `scrape_job_items` 复位为 `queued`（与暂停一致），`scrape_jobs.status='cancelled'`；`recoverInterruptedScrapeJobs` 仅把 `running/paused` 转 `interrupted`，不会把已取消任务转成可续跑，`resumeJobId` 恢复接口对它返回 `404`。
  - **只读接口清单**：`GET /assistant/scrape/jobs?status=&limit=`（最近历史/可恢复任务）、`GET /assistant/scrape/items?jobId=`（DB 任务子项明细）、`GET /assistant/scrape/events?jobId=&after=&limit=&tail=`（结构化事件分页）、`GET /assistant/scrape/archive?workKey=`（站点原生归档）。
- **前端改造（`useMetadataTask.ts` + `AssistantCoverModal.vue` + `MetadataStage.vue`）**：
  - `useMetadataTask` 新增 `kind?: 'metadata' | 'metadata-http'`，拆分 `submit(targets, { retryFailed?: boolean; includePartial?: boolean; resumeJobId?: string })`：`start()` 固定 `retryFailed: false`，**`retryFailed()` 显式传 `retryFailed: true`**；非空 `jobId` 时若 `res.message` 有跳过提示，触发提示通知而不是静默吞掉。
  - `AssistantCoverModal.vue`（已进白名单）：提供切换/触发 HTTP 补资料入口（默认推荐新引擎或保留旧入口并存），将 `metadata-http` 纳入 `busy` 与 `runScan` 锁保护；`setShowModal` 重开弹窗回挂逻辑（L1413）增加 `'metadata' | 'metadata-http'` 自动重连，并检测是否存在可继续的 `interrupted` 任务。
  - **片库抓取工作台**：`LibraryTab` 增加 `'scrape'`，复用 `scrapeModel.ts` 核心 6 字段完整度、候选排序（未入库→未抓→齐全→不全→墓碑）、实时快照与 DB 明文合并、节拍/冷却/登录/熔断条幅、ETA、对照归档/片库与结构化日志面板；历史载荷携带 `scrapeJobId` 支持跨页回退重挂。

## 5. 测试与验收清单

- **纯函数与引擎单测（`tests/`）**：候选词生成、ID 去重、`ambiguous` 短路与 `loose` 匹配、`bs4GetText`、演员性别推断、相对封面 URL、`normDuration` 多格式、`ExtractedFields` 与 `publisher` 隔离、字段 Merge 引擎、`humanPause` 分布、错误分类（`Timeout` vs `UserCancelled` vs `LoginWall` vs `HttpBlocked` vs `not_found`）、`attempt 1` 遇 `LoginWall`/暂停控制流、暂停恢复补足剩余 `cooldownUntil`/`nextPaceAt`。
- **DB 单测**：`scrapeRepo` 建表/批量事件写/重启 `'interrupted'` 转换/断点恢复/30 天过期清理/状态更新保留 `row_json`（`row === undefined` 保留、`row === null` 显式清空）；与 `libraryRepo.upsertWorkAndActors`（手改锁/解绑账）及 `scrape_hits`（缓存互读 + 墓碑过滤 + `retryFailed` 清除）集成验证；路由未知 provider 返回 400、缓存快路径写库/读取异常落 error（不写墓碑不重试不出网）、取消在飞请求后 DB 无 `running` 子项且 `cancelled` 不被自愈成 `interrupted`、无番号目标计数同步。
- **构建与真机验证**：`npm run typecheck` 0 error；`npm test` 全绿；`npm run build` 验证 `cheerio` 外置进 asar 正常运行；真机 3–10 部对拍（命中率/完整度 ≥ Python、耗时与内存显著低于 BrowserWindow、全程无任何 `.jsonl`/`.csv`/`.txt` 文件产生、登录墙关窗无死循环、强杀重启恢复无缝续跑、并发单飞返回 409）。
