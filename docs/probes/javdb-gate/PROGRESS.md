# 补资料「48 秒超时」排查进度（可续）

> 用途：会话可能被截断 / 记忆丢失时，靠这份文件接上。
> 规则：**每跑完一次探测就更新一次**。只写实测与结论，不写猜测（猜测标「推理」）。
> 最后更新：2026-11-30 00:22

## 现象
补资料（metadata）每张卡都报「超时：48 秒内没拿到资料」，全批如此，主人手动暂停。
app 为 `feat/vertical-workbench` 分支，主进程改动未提交。

## 已确认的实测事实（按时间）

| # | 时间 | 做了什么 | 结果 |
|---|---|---|---|
| 1 | 23:33 | 直连探针，**Electron 默认 UA**（含 `Electron/44.4.5`）打首页/搜索/登录 | **403** `Sorry, you have been blocked`（假象来源，见下） |
| 2 | 23:52 | 同一分区换 **应用同款 UA**（无 Electron 标记） | **200**，搜索页 40 条结果链接 |
| 3 | 23:58 | 详情页 + 规则 xpath（rules.json 那份） | title 60 字符、actress 命中 |
| 4 | 00:02 | 复刻规则里 `click img:nth-of-type(1)` | 点击后 URL/标题不变，不打断抽取 |
| 5 | 00:10 | 用 **esbuild 编译内置 javdb 规则**，跑搜索 → 详情 | 搜索 8 条；详情 `code/title/日期/时长/导演/厂牌/tags:6/actors:2`，`isJavdbComplete=true` |
| 6 | 00:12 | 用**应用真实 `runExtract`** 打搜索页 | `httpStatus 200`，跑满 **48065ms** 返回 `err:timeout`、`items:null`；当时页面标题 **`Sign in \| JavDB`**，`.movie-list` 不存在，`isReady` 调用 0 次 |
| 7 | 00:24 | **主人登录 javdb 后**，同一条 `runExtract` 路径复测 | **2453ms、`ok:true`、`items:8`** |
| 8 | 00:41 | 加完"登录页"判据后，拿 `https://javdb.com/login` 跑 `runExtract`（脚本恒返回 null） | **2476ms 返回 `err:'login'`**（改前同一路径是 48 秒 `timeout`） |

## 结论（第 7 条落定）
**根因 = javdb 登录态失效。** 未登录时站点把搜索请求导向 `Sign in` 页，页面里没有 `.movie-list`，
搜索脚本每次 `return null` ⇒ 轮询到站点预算耗尽 ⇒ 界面报「48 秒内没拿到资料」。
登录后同一条路径 2.4 秒出结果 —— 一步之差。

**为什么表现成"超时"而不是"请登录"（真正的产品缺陷）**：
`runExtract` 的失败判据里没有"落到登录页"这一条，登录页被当成"页面还没渲染完"，于是一直等。
判据应补：主框架 URL 含 `/login`、或标题含 `Sign in`、或出现密码框 ⇒ 立刻返回 `err:'login'`，
由上层提示「javdb 登录已失效，点这里去过验证/登录」，而不是耗满 48 秒。

## 由此修正的判断
- ❌ ~~「出口 IP 被 Cloudflare 封」~~ —— 探针 UA 泄漏造成的假象。
- ❌ ~~「降并发能救」~~、❌ ~~「排队吃预算」~~、❌ ~~「规则选择器失效」~~ —— 均被单卡实测与全字段实测排除。
- ✅ 「是不是没登录」—— **主人最早的直觉是对的**，我前两次都判错了。教训：探针的请求路径必须与应用**完全一致**
  （UA、分区、注入脚本、**以及登录态**），少一样就会验成"另一个客户端"。

## 当前代码改动（未提交，`git status` 可见）
1. `queue.ts`：`MAX_ACTIVE_PER_HOST['javdb.com']` 一度降到 1（实验），**已回滚为 2**
   —— 实测证明与并发无关（单卡同样超时）。
2. `siteFetch.ts`：`WAF_DETECT` 增加 `login` 判据（URL 含 `/login|/signin`，或标题命中
   `sign in / log in / 登入 / 登录`）；`FetchResult.err` 增加 `'login'`；
   `runExtract` 在**抽不到之后**若判定为登录页 ⇒ 立即返回 `err:'login'`（不再耗预算）。
3. `siteActions.ts`：`StepsResult.err` 增加 `'login'`；"等脱离挑战"结束后若落在登录页 ⇒ 直接返回。
4. `grab.ts`：`err:'login'` 归入 `blocked` 并记日志「需要登录（站点把请求导向登录页）」；
   卡级失败提示追加 `（实耗 Ns｜<最后两条站点日志>）`，日志数组改为按卡传入。
5. `npm run typecheck` 0 error。

## 下一步（主人实测）
1. **重启 dev**（改的是主进程）。
2. 跑 1 张卡：已登录 ⇒ 应 2~3 秒出结果，不再是 48 秒。
3. 想验证"登录失效"那条路：清掉该站会话后跑 1 张 ⇒ 应 2~3 秒报「需要登录」，而不是白等 48 秒。

## 复跑命令（在仓库根目录）
```
# 直连对照（应用同款 UA）
env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe docs/probes/javdb-gate/peek4.cjs "<url>"

# 内置规则整链路（先生成 bundle，生成物不入库）
./node_modules/.bin/esbuild electron/server/assistant/sources/javdb.ts --bundle \
  --platform=node --format=cjs --outfile=docs/probes/javdb-gate/javdb.bundle.cjs
env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe docs/probes/javdb-gate/peek9.cjs
```
⚠️ 跑探针前确认 app 没在重启（同 userData 会抢锁，表现为进程秒退、`NO_FILE`）。

## 第 9 条（00:32 主人实测数据）
102 部：**成功 21 · 失败 1 · 被拦 8 · 未跑 72**；八字段齐 8 部、部分字段 13 部。
错误显示 **`javdb:blocked cloudflare`** —— 注意**不是** `login`，说明登录已生效，
但跑到中途开始被 Cloudflare 拦（前 21 成、后 8 拦 = 典型速率触发形态，**推理未实测**）。
方位调整：从"登录态"转向"**请求节奏与退避**"。已派子代理研究 5 个现成实现的做法
（JavSP / AVDC / javranking-extension / JAVClub-core / sakuramedia），产出落 `docs/research/`。

## 第 10 条（00:47 · B 组调研结论：扩展/JAVClub/sakuramedia）
详见 `docs/research/2026-11-30-javdb-B-extension-cases.md`（491 行）。三条要点：
1. **这 5 个项目里没有一个是靠网页 DOM 抓 javdb 详情的。** javranking 只读用户当前页 innerText
   （不联网、无 CF 逻辑）；JAVClub/core 抓的是 **javbus**；sakuramedia 走 **javdb App API**
   （`/api/v2/search`、`/reviews`、`/rankings`，只给榜单/评论，**不给影片元数据**）。
2. 节奏参考（sakuramedia 的 javdb 插件）：**60 秒/请求**、重试 2 次、超时 30 秒；JAVClub 是
   固定 Chrome80 UA + 7 秒超时 + pRetry 5 次每次固定等 20 秒（且不判 HTTP 状态、失败永久 ignore —— 反面教材）。
3. 值得抄的三条：单窗口原地复用（同 webContents 内 fetch+DOMParser，复用 cf_clearance）、
   节奏收紧（并发1、间隔 6~10 秒 + ±30% 抖动、遇挑战停批冷却 60 秒）、
   **失败三态 + 被拦绝不写负缓存**（blocked 停批不计数 / not_found 负缓存 7 天 / structure_changed 熔断）。

### 由此得到的关键方向（待 A 组数据补齐后定案）
我们历史上 118 部里 **106 部来自 javbus**；而 11-29 的 `metadataSources()` 改成**只返回 javdb**，
等于把主路关了 —— 现在 21 成 / 8 拦 的代价就是在两步导航 + CF 的 javdb 上硬跑。
方向：**补资料恢复 javbus 优先（10 字段、不吃 CF），javdb 降为兜底**，并把节奏/退避按上面第 3 条收紧。

## 第 11 条（00:47 · A 组调研结论：JavSP / AVDC）
详见 `docs/research/2026-11-30-javdb-A-javsp-avdc.md`。
1. **JavSP 是唯一正面解 javdb 的项目**：认证靠**解密本机 Chrome 的 cookie** 取 `_jdb_session`；
   每次启动先访问 `users/profile`，若 302 转到 `/login`（或没拿到会话 cookie）⇒ 打印"登录失效"并退出整批；
   抓取成功形成"html 与 cookie 双缓存"，后续全靠命中。
2. **节奏**：同站**并发恒 1**、每片 `sleep(1)`、单次超时 10s（偏短，不是主战场）；
   被拦抛 `SiteBlocked` 后**直接 break，不重试、不换 UA、不换 IP**。
3. **AVDC 是反面教材**：零 cookie、每部 `sleep(3)`、串行；被拦后误标"未找到"并继续打 —— 没有失败三态。
4. 最值得抄：① 并发 2→1 + 间隔 3000ms（+0~1200 抖动）+ 搜索→详情间 800~1500ms + 每 30 部休 20~40s；
   ② **被拦不重试、连续 2 次整站熔断 10 分钟**（20/40 分钟封顶），剩余标 `skipped:blocked` 不算失败；
   ③ **批次前置探针**：先查登录态，不通过就整批中止并保留断点，别让 100 部白跑。

## 第 12 条（00:50 · 主人实测 9 张：8 成 1 败）
失败那条的提示是 **「48 秒内没拿到资料（实耗 48s｜一个站点都还没开始（卡在预解析/排队））」**。
⇒ 新诊断生效，直接指认：**卡在排队，一个站点都没进**，不是站点也没被拦。
病因：`GRAB_PARALLEL=5` 个 worker 抢 `MAX_ACTIVE_PER_HOST['javdb.com']=1` 一个槽位，
而 48 秒预算在**排队之前**就开始计时 ⇒ 排到队尾那张还没开抓就被判超时。
（`grab.ts` 原注释就写着"改 GRAB_PARALLEL 必须同步 queue 的 MAX_ACTIVE_PER_HOST，它必须 ≥ 这里"，
是我 00:40 把 host 降到 1 时漏了这一条 —— 记下。）

### 已改（00:52，`typecheck` 0 error）
- `grab.ts`：补资料 `parallel = 1`（只走单源，多 worker 只会排队）；补封面仍用 `GRAB_PARALLEL`。
  注释写明"要提并发必须先改预算起点，否则以'最后几张总超时'复发"。
- `queue.ts`：`javdb.com` 并发 1、发起间隔 3000ms + ±30% 抖动（`HOST_GAP_OVERRIDE` + `reserveSlot`）。
- 未做（下一批，按 A/B 组结论）：被拦熔断、批次前置登录探针、`skipped:blocked` 不算失败、
  被拦时留快照（现在 `captureSnapshot: false`）。

## 第 13 条（01:15 · 账号被站点临时停用 24 小时）
主人实测：**成功 60 多部后被制裁**，日志 `javdb:error login`，站点原文：
> Your account has been temporarily suspended: it was browsing far faster than a normal user,
> which was identified as abnormal data scraping. It will be restored automatically at
> 12/01/2026 01:10 (UTC+08:00).

判读：
- **登录页/异常页判据生效了** —— 它没再白等 48 秒，而是立刻报 `login`。方向是对的。
- 但**速度被打成抓取特征**：3000ms 间隔 + 并发 1 ≈ 10 秒/部 ≈ 每分钟 6 部，
  站点判定"远超真人"。sakuramedia 的 javdb 插件是 60s/请求，我们连它 1/4 都没做到。

### 已改（01:18，`typecheck` 0 error）
- `queue.ts`：`javdb.com` 发起间隔 **3000 → 15000ms**（两步 ≈ 30s/部），抖动仍 ±30%。
- `grab.ts`：补资料**每部结束再停 8 秒**（可被暂停打断），合计 ≈ 40 秒/部，102 部约 70 分钟。
- 注释写明"别再为跑快往回调，封一次就是 24 小时"。

### 待办（恢复前做完）
1. **熔断**：连续 2 次 `login`/`blocked` ⇒ 停批并提示恢复时间，别让 worker 继续打。
2. **`blocked` 不计入失败**、剩余标 `skipped:blocked`（JavSP 做法）。
3. **被拦时留快照**（现在 `captureSnapshot: false`，现场没证据）。
4. 恢复后建议单批 ≤ 30 部，分次跑。
