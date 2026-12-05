# 后端体检报告（`electron/`）

> 2026-12-05 · 范围：`electron/`（56 个 `.ts/.d.ts` 文件，共 25,884 行）· 全部静态扫描与源码核查，未运行服务、未读移动盘、未改代码。
> 配套基线：[HANDOFF-2026-12-05-BACKEND.md](./HANDOFF-2026-12-05-BACKEND.md) · [AUDIT-FRONTEND-2026-12-05.md](./AUDIT-FRONTEND-2026-12-05.md)

---

## 零、先向指挥官/交接方把关：线索核查与不同意见清单

对照 [HANDOFF-2026-12-05-BACKEND.md](./HANDOFF-2026-12-05-BACKEND.md) 与本轮任务要求，核查源码后发现 **6 条需要纠正或对齐的前提**（实测结论，建议先拍板再动手）：

| # | 原交接线索 / 任务假设 | 源码实测事实 | 建议裁决（把关意见） |
|---|---|---|---|
| 1 | **HANDOFF §三·B.3**：「分发器是 `EventEmitter`，外面没有 `try/catch`；`server/index.ts` 有 38 处各自兜底 `catch`，漏写即主进程未捕获」 | `electron/server/index.ts:2287-2302` **已存在** `route()` 唯一咽喉点，内部用 `Promise.resolve(handler(req, res)).catch(...)` 返回 `500 + kind`。全仓 84 条路由已全部经 `route()` 注册；`server/index.ts` 实测 58 处 `catch` 多为 `stat().catch(() => null)` 等局部降级。 | **真正漏洞变了**：① `Promise.resolve(handler(req, res))` 在**同步 handler** 抛错时会先于 `Promise.resolve` 同步抛出（`event.emit` 外仍无 `try/catch`）；② 仍有少数 handler 手写全包 `catch` 返回 HTTP 200 `{code:500}` 并吞掉 `kind`。只需补这两处，无需新建分发器。 |
| 2 | **HANDOFF §三·B.2 ＆ 提示词第 2 条**：「平铺 / 包 `code·data` / 包 `ok` 同类必须一种」＋「范围只改 `electron/`，不碰 `src/`」 | 全后端 84 条路由实测有 **4 种** JSON 成功形状：主流是 **`{ code: 200, ...fields }`**（70+ 条），老缓存接口为**纯平铺无 `code`**（8 条），**仅 `/getAllCovers` 一条**包 `{ code: 200, data }`，另有 14 条混入 `ok: boolean`。`src/` 的 `api/disks.ts` 与各视图已按现有形状写死消费。 | **约束冲突**：在「不碰 `src/`」前提下，**绝不能改成功体形状**（否则渲染层直接崩）。本轮只改 `electron/` 时，只能统一**错误分支**（HTTP status 与 `body.code` 对齐，且 `src/utils/request.ts:75-80` 已按 `!response.ok \|\| code!==200` 统一兼容）；成功体归一必须留到允许联动改 `src/` 的下一轮。 |
| 3 | **HANDOFF §四.3**：「`assistant/` 下多站点适配（javdb / javbus / onejav…）是否各写了一套分页、等待、错误重试」 | `electron/server/assistant/sources/` 下**只有 `javdb.ts` 1 个适配器**，其余站点全收口在 `assistant/rules.ts` 声明式规则 + `siteFetch.ts` / `siteActions.ts` 通用执行器。 | 不存在"多站点适配器各自写重"。**真重复**在 **4 个 BrowserWindow 驱动模块**（`siteFetch` / `siteActions` / `siteRecord` / `takeover`）各自手写建窗 + `Promise.race([loadURL, sleep])` + 轮询，以及 2 套 HTTP 图片下载（`coverImage.ts` vs `gfriends.ts`）。 |
| 4 | **HANDOFF §三·B.6 ＆ 附表**：「把只被一条路由用的 controller 整块搬运到 `server/controllers/<域>.ts`」 vs 「路数没变 = 形式优化，不算干活」 | 单纯把只被 1 条路由用的 controller 原样剪切搬走，**逻辑路径一条也不会少**；且 `openFolderController` 等重度依赖 `server/index.ts` 内部 `wire/readFolder/scanAndCache`，先搬反增跨文件导出与循环依赖风险。 | 建议仅对**域内自洽且本身就要抽公共设施**的组（如端口/数据目录设置、历史记录、备份还原）在收口重复逻辑时**顺带**搬出；**不要**为了压 3,084 行做纯剪切搬运。 |
| 5 | **HANDOFF §三·B.7 / §五 计数偏差**：「`index.ts` 在 4 个目录」「`res.writeHead(200)` 只剩 5 处都在 `server/index.ts`」「`console` 55 处」 | 实测：同名 `index.ts` 全仓 **9** 处（`electron/` 5 + `src/` 4）；`res.writeHead(200)` 二进制口有 **8** 处（`server/index.ts` 5 + `assistant/index.ts` 3）；`electron/` 内 `console.*` **56** 处、`any` **14** 处；`route(...)` 注册 32 次（29 字面量路径 + 3 组子路由循环 = **84** 条端点）。 | 已全部按实测数字更正写入下文，供后续验收口径对齐。 |
| 6 | **潜在边界漏洞**（交接未提）：请求体大小上限、非法 JSON 静默吞并、方法头不一致 | `server/index.ts:2828-2846`：`POST` 无限缓冲 `body += chunk`；`JSON.parse` 失败静默置为 `{}` 而非 400；`cors()` 声明允许 `PUT`（`:2782`）但分发器对 `PUT` 直接回 `405`（`:2843`）；`req.on('error')` 未监听。 | 建议纳入维度 3/4 一并修掉（`400 Bad JSON`、移除或处理 `PUT`、加体上限），风险低、收益实。 |

---

## 一、七条维度逐条结论

> 证据等级说明：**静态** = 源码搜索/语法/类型检查直接看到；**推理** = 由控制流/调用链推出运行时后果；**实测** = 本轮实际运行统计脚本/命令核验。

### 维度 1：分层（HTTP 控制器 vs 数据仓储）

- **判据**：控制器/路由层出现 `conn.prepare`（直查 SQL）⇒ 越层；仓储层（`libraryRepo` / `libraryDb` / `nedb` / `playlistStore` / `binStore`）出现 `res.` / `sendJson`（耦合 HTTP）⇒ 越层。
- **证据等级**：静态 ＋ 实测（全 `electron/` `.prepare(` 与 `res.`/`sendJson` 分布扫描）。
- **结论**：**仓储层守住了零 HTTP 耦合（0 处 `res.` / `sendJson`），但路由层 `libraryRoutes.ts` 存在 2 处直连 SQL 越层，且混合了业务编排逻辑。**
  - `.prepare(` 全仓分布：`libraryRepo.ts` **128** 处、`nedb.ts` **24** 处、`libraryDb.ts` **13** 处、`libraryTags.ts` **9** 处、`binStore.ts` **7** 处、`server/index.ts` **0** 处、`libraryRoutes.ts` **2** 处。
  - `res.` / `sendJson` 分布：只出现在 `server/index.ts`、`libraryRoutes.ts`、`assistant/index.ts`、`playlist.ts` 四个 HTTP 模块（`assistant/coverImage.ts:219` 的 `res.statusCode` 为 Electron `net.request` 响应对象，`assistant/jobs.ts:246` 为注释文字，均非越层）。
- **反例**：
  1. `electron/server/libraryRoutes.ts:639-642`（`/library/works/not-in-library` 路由内直接 `getLibraryDb().prepare('SELECT work_key FROM works').all()`，并为此专门 `import { getLibraryDb } from './libraryDb'` `:33`）。
  2. `electron/server/libraryRoutes.ts:753-764`（`findWorkKeyByIdentity` 在路由文件内直接 `getLibraryDb().prepare('SELECT 1 AS x FROM works WHERE work_key = ?').get(id)`；同文件 `:865-932` 的 `resolveWorkMediaFromCache` 也把跨库聚合拼装留在路由文件里）。

| 收益 | 不做的后果 | 风险等级 |
|---|---|---|
| 把 2 处 SQL 收回 `libraryRepo.ts`、切断 `libraryRoutes.ts` 对 `libraryDb` 的直接依赖，保证 schema 或事务规则只改仓储层。 | 后续 Agent 会在 `libraryRoutes.ts` 照抄 `getLibraryDb().prepare(...)`，绕开 `libraryRepo.ts` 的唯一判据与写锁队列。 | **低**（只搬 2 个只读查询函数，不改接口返回）。 |

---

### 维度 2：响应契约（成功体 / 错误体 / HTTP 状态码）

- **判据**：同一类语义接口只能有一种响应结构；HTTP 状态码与 JSON `code` 不应自相矛盾；错误必须带统一 `error`（及机器可读 `kind`）。
- **证据等级**：静态 ＋ 实测（逐一核验全仓 84 条路由的 `sendJson` 与 `res.writeHead` 调用）。
- **结论**：**存在 4 种不统一的 JSON 成功形状，以及严重的「HTTP 200 承载 400/404/409/500 业务错误」分裂。**
  1. **成功响应 4 种形状统计（共 84 条路由）**：
     - **二进制 / 纯文本（9 条）**：`/thumb` (`server/index.ts:1247`)、`/preview` (`:1295,:1353`)、`/raw` (`:1385`)、`/storage/asset` (`:2707`)、`/` (`:2762`)、`/assistant/frame` (`assistant/index.ts:718`)、`/assistant/preview` (`:1063,:1080`)。
     - **纯平铺无 `code`（8 条）**：`/getDisks` (`server/index.ts:1457`)、`/getHistory` (`:1611`)、`/openFolder` (`:1152` 等)、`/probeLayers` (`:1082`)、`/isFolderCached` (`:1104`)、`/unCacheFolder` (`:1125`)、`/getFileTree` (`:613`)、`/anchorOf` (`:808`)。
     - **包 `{ code: 200, data }`（仅 1 条）**：`/getAllCovers` (`server/index.ts:2722`)。
     - **包 `{ code: 200, ...fields }`（66 条）**：`/searchAll` (`server/index.ts:2357`)、`/setDiskLabel` (`:2368`)、`/renameItem` (`:2652`)、`/removeHistoryBatch` (`:1645`)、`/backup` (`:1654`)、`/backupToFile` (`:1842`)、`/restoreFromFile` (`:2096`)、`/mergeCache` (`:2217`)、`/importProgress` (`:2689`)、`/storage/inventory` (`:2693`)、`/storage/purge` (`:2717`)、`/resolveAnchor` (`:2261`)、`/serverPort` (`:2889`)、`/dataDir` (`:2922`)、`/migrateDataDir` (`:3007`)、全部 `libraryRoutes.ts`（22 条）、全部 `playlist.ts`（7 条）、`assistant/index.ts` 其余 24 条。
       - 其中混有 **`{ code: 200, ok: boolean, ... }` 子变体（13 处）**：`libraryRoutes.ts:288,307,367,382,392,415`、`playlist.ts:392,406,447,470,474`、`assistant/index.ts:303,362,1017`（而 `playlist.ts:470` 用 `{ code: 200, ok: false, message }` 表达业务未命中，其余地方都用 `code: 404/400` + `error`）。
  2. **错误状态码分裂**：`sendJson(res, body, status = 200)` 默认 HTTP status 为 `200`。全仓大量 `400`/`404`/`409`/`500` 错误未传第 3 参数，导致 **HTTP 状态码是 200、JSON body 却是 `{ code: 400/404/500 }`**；而 `renameItemController` (`server/index.ts:2482-2532`)、405 守卫、`route()` 500 兜底又传了第 3 参数。
- **反例**：
  1. `electron/server/index.ts:2722`（`/getAllCovers` 返回 `{ code: 200, data: { items, total } }`）vs 同文件 `electron/server/index.ts:2357`（`/searchAll` 返回 `{ code: 200, items, total, truncated }`）vs `electron/server/index.ts:1457`（`/getDisks` 平铺 `{ disks, duplicated, stats }`，无 `code`）。
  2. `electron/server/index.ts:1626`（`removeHistoryBatch` 缺参返回 `sendJson(res, { code: 500, error: '参数 ids 不能为空' })`，HTTP 状态码 200 且错用 500）与 `electron/server/libraryRoutes.ts:133,169,183,233,274...`（均省略 HTTP status，回 HTTP 200 `{ code: 400, error }`）。

| 收益 | 不做的后果 | 风险等级 |
|---|---|---|
| 统一错误响应的 HTTP status 与 `body.code`（及 `error` 键名），消除 "200 里藏 500" 的认知陷阱；后续与前端联动收口成功体形状。 | 前端新接入接口时继续靠猜或翻源码才知道取 `res`、`res.data` 还是 `res.items`，类似 `/getDisks` 踩过两次的事故会继续重演。 | **低**（仅修错误分支 status 对齐，因 `src/utils/request.ts:75-80` 兼容）；**高**（若在不动 `src/` 前提下强改成功体包装，会直接破坏前端）。 |

---

### 维度 3：错误边界（分发器、`async/sync` 异常、手动 `try/catch`）

- **判据**：分发器必须统一兜住同步抛出与异步 reject，并确保连接必有响应结束；handler 不应各自重复全包 `try/catch` 导致状态码与 `kind` 口径漂移。
- **证据等级**：静态 ＋ 推理。
- **结论**：**已有 `route()` 异步兜底，但存在「同步抛出漏网」「请求体解析吞错」「局部全包 `try/catch` 覆盖掉 `kind`」三处实缺陷。**
  1. `electron/server/index.ts:2287-2302` 的 `route()` 写法为 `Promise.resolve(handler(req, res)).catch(...)`。由于 `handler(req, res)` 在进入 `Promise.resolve` **之前**同步求值，任何非 `async` 的同步 handler（例如 `dataDirController` `:2919`、`route('/', ...)` `:2761`，以及 `assistant/index.ts`、`libraryRoutes.ts`、`playlist.ts` 中外层同步包装函数 `(req, res) => ...`）若在返回 Promise 前同步 throw，会直接穿过 `event.emit(route, req, res)` (`:2821`) 成为未捕获异常。
  2. `electron/server/index.ts:2828-2840` 的 `POST` body 读取：`try { req.body = body ? JSON.parse(body) : {}; } catch { req.body = {}; }` 既无长度限制也未监听 `req.on('error')`，还会把损坏 JSON 静默变 `{}` 放进业务层。
  3. 仍残留 **7 处**与 `route()` 职责重叠的手写全包 `try/catch`（吞掉 `kind` 且回 HTTP 200 `{ code: 500 }`）：`server/index.ts` 3 处（`getHistory` `:1574-1615`、`removeHistoryBatch` `:1629-1648`、`backup` `:1652-1657`）、`assistant/index.ts` 4 处（`avatarIndexStatus` `:1090-1099`、`avatarIndexUpdate` `:1103-1112`、`avatarScan` `:1121-1126`、`avatarMatch` `:1142-1165`）。
- **反例**：
  1. `electron/server/index.ts:2288-2289`（`Promise.resolve(handler(req, res)).catch(...)` 对同步抛错无效）＋ `electron/server/index.ts:2821`（`event.emit(route, req, res)` 外无 `try/catch`）。
  2. `electron/server/index.ts:1574-1615`（`getHistory` 手写 `try/catch` 回 HTTP 200 `{ code: 500, error }`，绕过 `route()` 的 HTTP 500 + `kind` 契约）。

| 收益 | 不做的后果 | 风险等级 |
|---|---|---|
| 把 `route()` 改为真正兜住同步+异步（`Promise.try` / `async` 包装），删掉 7 处重复全包 `catch`，错误结构（HTTP 500 + `error` + `kind`）只留一条路。 | 同步异常会挂起请求或崩主进程；手动 `catch` 里的接口报错丢失 `kind`，前端无法区分离线盘与普通错误。 | **极低**（改 `route()` 1 处 + 清理 7 处冗余 `try/catch`）。 |

---

### 维度 4：输入校验（脏数据、类型越界、路径注入与静默降级）

- **判据**：入参必须做运行期类型、范围、格式与数组元素校验；非法输入统一返回 `400`（带可读 `error`），不允许类型强转后裸奔或静默变默认值/500。
- **证据等级**：静态 ＋ 推理。
- **结论**：**`/preview`、`/raw`、`/assistant/frame`、`/renameItem` 做了白名单校验，但多数 JSON POST 与查询接口缺少类型/范围/路径校验，脏数据可直接进入业务层或触发 500。**
  - 正面范例：`/thumb` (`server/index.ts:1236`)、`/preview` (`:1287,:1305`)、`/raw` (`:1367`)、`/assistant/frame` (`assistant/index.ts:704,712`)。
- **反例（典型脏数据通道）**：
  1. **分页/排序裸转与无界切片**：`electron/server/index.ts:1566-1572`（`getHistory`：`Number(pageNo) || 1`、`Number(pageSize) || 10` 未校验正整数与上限，`pageNo=-1` 返回空页、`pageSize=1e9` 无限制；`sortBy` 直接 `as 'path' | 'count' | 'bytes' | 'create_at'` 强转，未像 `searchAllController` `:2307-2311` 那样校验白名单和上限）。
  2. **未校验 `Array.isArray` 与任意路径读取**：
     - `electron/server/libraryRoutes.ts:271-277`（`bindActors` 直接把 `body.actorIds ?? []` / `body.newActorNames ?? []` 传入 `assignManualActors`，传字符串会按字符迭代或抛 `500`）。
     - `electron/server/libraryRoutes.ts:333-345`（`setManualAvatar` 对 `body.filePath` 直接 `fsp.readFile(body.filePath)`，缺少 `splitPath` / `..` 校验；`:346-348` 与 `:527-528` 对 `body.url` / `avatarUrl` 也未先过 `http(s)` 校验）。
     - `electron/server/assistant/index.ts:458-465`（`faces` 对 `body.picks` 只判 `.length` 未判 `Array.isArray`）；`electron/server/index.ts:2833-2837`（损坏 JSON body 被吞成 `{}` 而非 400）。

| 收益 | 不做的后果 | 风险等级 |
|---|---|---|
| 坏参数统一拦在入口回 `400`，杜绝类型错误打进仓储层变 `500`、限制任意路径文件读取和超大请求体。 | 调用方或异常脚本传非数组/越界分页/非法 JSON 时表现成莫名 `500` 或静默空结果，排障极难定位。 | **低**（按契约拦非法输入，正常合法请求行为不变）。 |

---

### 维度 5：重复实现（同一件语义有几条路）

- **判据**：统计同一语义在 `electron/` 内的独立实现路径数（排除注释和单处调用包装）。
- **证据等级**：静态 ＋ 实测（跨文件模式扫描）。
- **结论**：**存在 8 类明显的多路径重复实现**，逐项量化如下：

| 语义 | 现有路数 | 具体位置（`文件:行号`） | 反例说明 |
|---|---|---|---|
| **HTTP Method 守卫（405 检查）** | **56 处内联 + 31 条裸放行** | `assistant/index.ts:1185-1307` (26 处)、`libraryRoutes.ts:612-714` (22 处)、`playlist.ts:480-504` (7 处)、`server/index.ts:2688` (1 处) | 同在 `server/index.ts:2665-2728` 的另 28 条路由完全不校验 method，导致 GET 接口可被 POST 调通，子路由却手写 55 遍 `if (req.method?.toUpperCase() !== ...) return sendJson(..., 405)`。 |
| **串行写队列 + 原子写（`.tmp` + `rename`）** | **2 套完全同构的 `WRITE_CHAINS` + 7 处各自 `tmp+rename`** | 队列同构：`assistant/rules.ts:827-846` vs `playlistStore.ts:53-75`；另 `server/index.ts:858-873` (`queueCacheWrite`)、`libraryDb.ts:264-267` (`enqueueLibraryWrite`)；独立原子写：`server/index.ts:2874-2876`、`:2984-2986`、`assistant/apply.ts:363-371`、`assistant/frame.ts:314-316`、`assistant/gfriends.ts:213-215`、`assistant/hits.ts:95-97` | `playlistStore.ts:62` 注释直接写着「`rules.ts 同款`」，两份逐字同义的 `WRITE_CHAINS + queueWrite + atomicWrite`。 |
| **只读锚点（`#serial/relPath`）拼装与解析** | **4 处各写一遍** | `server/index.ts:811-824` (`ANCHOR_PREFIX`, `parseAnchor`, `toAnchorPath`)、`playlist.ts:39,75,265`、`libraryRoutes.ts:67,806-812`、`assistant/index.ts:425-430` | `server/index.ts` 用 `toAnchorPath` 处理根目录不带尾斜杠，而 `playlist.ts:75` / `libraryRoutes.ts:67` 直接字符串拼接 `` `#${serial}/${relPath}` ``，根目录会多出尾斜杠。 |
| **盘在线闸门 / 盘符解析** | **3 套策略（缓存 vs 强制重扫 vs 先缓存后回退）** | 只查缓存：`server/index.ts:1056,1415,1575`、`playlist.ts:338,361,466`、`libraryRoutes.ts:110`、`assistant/scan.ts:429`；无条件 `getDrives(true)` 扫 C–Z：`assistant/index.ts:532` (`onlineRoot`)、`assistant/apply.ts:267`、`assistant/frame.ts:184,483`；先缓存命中失败再扫：`server/index.ts:2252-2255` (`resolveAnchorController`)、`utils/driveIdentity.ts:143-155` | `assistant/apply.ts:267` 与 `assistant/frame.ts:184` 在进入时各调一次 `getDrives(true)`，而 `assistant/index.ts:540` 的注释刚吐槽过"抽帧再扫一次会扫两趟 24 个盘根"。 |
| **路径斜杠/首尾规范化** | **>12 处散落正则** | `assistant/textNormalize.ts:189` (`relOfPath`)、`assistant/avatarScan.ts:36` (`normRel` 同义副本)、`diskTops.ts:73`、`libraryRoutes.ts:843,895`、`nedb.ts:160,937,945...`、`storageCleanup.ts:129`、`assistant/actorMatch.ts:283,346` | `assistant/avatarScan.ts:36` 自己重写了 `normRel`，与 `assistant/textNormalize.ts:189` 的 `relOfPath` 逐字等价（`replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '')`）。 |
| **BrowserWindow 建窗 + 超时竞速 + 轮询** | **4 处同类驱动** | `assistant/siteFetch.ts:377-550`、`siteActions.ts:94-354,451-479`、`siteRecord.ts:45-122`、`takeover.ts:59-135` | 4 个文件均各自 `new BrowserWindow` + `Promise.race([win.loadURL, sleep(NAV_TIMEOUT)])` + `while` + `sleep(POLL_INTERVAL/POLL_MS)`（`siteFetch/siteActions` 500ms、`siteRecord/takeover` 400ms）。 |
| **分页参数 & 排序白名单** | **2 套分页 + 2 套排序校验** | 分页：`server/index.ts:1566-1567`（无边界）vs `:2306-2307`（有 `Number.isFinite` + `[1,1000]` 钳位）；排序：`server/index.ts:1571`（无白名单裸强转）vs `:2308-2311`（显式白名单）vs `libraryRepo.ts:815,828`（SQL 常量） | `getHistory` 缺边界与排序白名单，`searchAll` 有完整校验。 |
| **时间戳格式化 & HTTP 下载超时** | **2 套时间格式 + 3 处各自超时下载** | 时间：`dayjs().format('YYYY-MM-DD HH:mm:ss')` (`server/index.ts:1002,1421,1799`) vs `new Date().toISOString()` (`assistant/apply.ts:289`, `hits.ts:194`)；下载：`coverImage.ts:197-228` (`net.request`+`setTimeout`)、`gfriends.ts:283-286` (`fetch`+`AbortController`+`8000ms`)、`libraryRoutes.ts:347,527` (`fetchAvatarToBin`) | — |

- **反例**：
  1. `electron/server/assistant/rules.ts:827-846` vs `electron/server/playlistStore.ts:53-75`（两套逐字相同的 `WRITE_CHAINS`、`queueWrite`、`atomicWrite`）。
  2. `electron/server/assistant/avatarScan.ts:35-37` vs `electron/server/assistant/textNormalize.ts:188-190`（两个完全同义的相对路径归一化函数）。

| 收益 | 不做的后果 | 风险等级 |
|---|---|---|
| 把锚点收发、原子写+串行队列、路径规范化、Method 校验、磁盘在线解析收成唯一工具函数，直接减少逻辑路径数。 | 新功能继续复制粘贴 `WRITE_CHAINS` / `#serial` 拼接 / `getDrives(true)`，一旦改规格（如锚点编码或防唤醒闸门）就会漏改一处。 | **低~中**（纯工具/原子写/锚点合并风险极低；动 BrowserWindow 轮询封装风险中等，需保留现有取消/超时语义）。 |

---

### 维度 6：单一职责 / 内聚（`server/index.ts` 与大文件盘点）

- **判据**：是否把「HTTP 路由分发」「多域业务控制器」「底层基础设施（端口/迁移/备份包）」混在同一文件；列出仅被单一路由使用的 controller 以便评估整块搬运边界。
- **证据等级**：静态 ＋ 实测（函数引用图扫描）。
- **结论**：**`electron/server/index.ts`（3,084 行、66 个顶层函数 + 6 个内联路由、29 条字面量路由 + 3 组子路由注册）承担了 HTTP 入口、CORS/鉴权、文件夹扫描缓存、图片出口、历史管理、`.ffbak` 备份还原合并、重命名、锚点、存储清理、端口/数据目录设置等全部职责。**
  - 同族超大文件一并登记：`libraryRepo.ts` 2,349 行（单库仓储）、`nedb.ts` 1,447 行（缓存库）、`assistant/index.ts` 1,311 行（助手路由集，内部含 26 条路由 + 业务胶水）。
- **只被一条路由使用的 controller 清单（`server/index.ts`）**：

| 域 | Controller 函数名（`行号`） | 对应路由 | 是否被外部测试 / 其他函数直接调用 | 整块搬运可行性 |
|---|---|---|---|---|
| **端口设置** | `serverPortController` (`:2879`) + 私有 `normalizePort/readConfiguredPort/writeConfiguredPort` | `/serverPort` | 仅路由表调用（0 测试直引） | **极干净，可整块搬** |
| **数据目录** | `dataDirController` (`:2919`)、`migrateDataDirController` (`:2930`) + `sameFsPath/isNestedPath` | `/dataDir`、`/migrateDataDir` | 仅路由表调用（0 测试直引） | **极干净，可整块搬** |
| **重命名** | `renameItemController` (`:2467`，197 行) + `replaceStemWithFolder/planBundleInnerRenames` | `/renameItem` | 仅路由表调用（0 测试直引） | **较干净**（仅用 `splitPath/findDriveByLetter/renameCacheEntries/reconcileItemSnapshots`） |
| **盘列表 / 改名** | `listDisksController` (`:1400`，163 行)、`setDiskLabelController` (`:2360`) | `/getDisks`、`/setDiskLabel` | 仅路由表调用 | **干净**（无内部耦合） |
| **历史记录** | `getHistory` (`:1563`)、`removeHistoryBatch` (`:1618`)、`backup` (`:1651`) | `/getHistory`、`/removeHistoryBatch`、`/backup` | 仅路由表调用 | **干净**（仅用 `queueCacheWrite`） |
| **全局搜索** | `searchAllController` (`:2304`) | `/searchAll` | 仅路由表调用 | **干净**（仅用 `pickFileInfo`） |
| **备份/还原/合并** | `backupToFile` (`:1848`)、`restoreFromFile` (`:2110`)、`mergeCache` (`:2234`) + 各自 `run*` | `/backupToFile`、`/restoreFromFile`、`/mergeCache`、`/importProgress` | **注意**：`runBackupToFile` / `runRestoreFromFile` / `runMergeCache` / `mergeAuxiliaryBackupData` 被 `tests/ffbak.test.mjs` 与 `tests/stage2-backup-and-cleanup.test.ts` **直接 import** | **中**（搬运须留 re-export 否则破测试） |
| **图片出口** | `thumbController` (`:1233`)、`previewController` (`:1285`)、`rawController` (`:1362`) + `imageCors` | `/thumb`、`/preview`、`/raw` | 仅路由表调用（共用模块级 `isImage/getExt`） | **中**（耦合 `server/index.ts` 小工具） |
| **浏览/缓存核心** | `openFolderController` (`:1128`)、`probeLayersController` (`:1048`)、`isFolderCachedController` (`:1089`)、`unCacheFolderController` (`:1111`)、`getFileTree` (`:610`)、`resolveAnchorController` (`:2244`)、`anchorOfController` (`:802`) | 各自 1 条路由 | 重度依赖 `readFolder/wire/toWire/toAnchor/scanAndCache/queueCacheWrite` | **不建议先搬**（搬运会导出过多内部函数或形成循环依赖） |
- **反例**：
  1. `electron/server/index.ts:2467-2663`（`renameItemController` 单个函数 197 行 + 私有辅助 `2375-2466` 共 92 行，纯属「文件/目录改名与合体同步」域，与 HTTP 启动/浏览缓存无关却嵌在 `server/index.ts`）。
  2. `electron/server/index.ts:2849-3012`（端口配置文件持久化与跨盘数据目录迁移整块逻辑直接写在路由入口文件底部）。

| 收益 | 不做的后果 | 风险等级 |
|---|---|---|
| 按域整块迁出端口/数据目录/重命名/盘信息/历史等自洽控制器，将 `server/index.ts` 聚焦到「服务器启动 + 核心浏览缓存编排」，后续改动互不干扰。 | 3,084 行单文件继续膨胀，任何小改动都要加载全部上下文；但**单独搬运不减少重复路径，须配合维度 2/4/5 一起做才有实质收益**。 | **低**（对无外部 import 的独立控制器整块剪切不改逻辑；需避开 `ffbak` 测试直接 import 的 `run*` 或保留 re-export）。 |

---

### 维度 7：可读性（命名、接口契约、跨层类型引用、同名文件）

- **判据**：控制器与接口命名风格一致；每个路由能一句话读出「方法 + 入参 + 成功返回 + 错误码」；渲染层不应直接跨层相对路径 import 后端内部模块类型；无高混淆同名文件。
- **证据等级**：静态 ＋ 实测。
- **结论**：**命名与接口契约风格割裂明显，且前端有 15 个文件直接跨层 `import type` 后端内部实现文件。**
  1. **命名不统一**：
     - 控制器后缀混用：`*Controller`（`probeLayersController`, `listDisksController`, `searchAllController` 等 13 个）vs 无后缀动词/名词（`getHistory`, `removeHistoryBatch`, `backup`, `backupToFile`, `restoreFromFile`, `mergeCache`, `getFileTree`），且路由名 `/getDisks` 对应函数 `listDisksController`（`get` vs `list` 混用）。
     - 路由命名体系三套并存：`server/index.ts` 用 camelCase 动词（`/getHistory`, `/openFolder`, `/unCacheFolder`, `/setDiskLabel`），`playlist.ts` 用无斜杠拼接（`/playlistItems`, `/playlistCreate`, `/playlistAdd`），`libraryRoutes.ts` 与 `assistant/index.ts` 用 RESTful 分段（`/library/actors`, `/assistant/rules`）。
  2. **接口契约缺失**：`playlist.ts:11-18` 与 `libraryRoutes.ts:610-715` 给出了路径清单，但 `server/index.ts:2665-2728` 29 条路由、以及多数具体 handler（如 `/searchAll`、`/renameItem`、`/getHistory`）缺少「入参 + 成功 JSON 形状 + 失败码」一句话契约注释。
  3. **类型被前端跨层 import（实测 15 个文件、22 条 `import type` 语句）**：
     - 引 `electron/server/index`（`WiredFileInfo`, `FileInfoFiles`）：`src/views/FileFinder/` 下 11 个文件（如 `index.vue:624`、`file-meta.ts:10`、`useScanFlow.ts:14`、`useFileListPopover.ts:16` 等），均用 `'../../../electron/server/index'`。
     - 引 `electron/server/nedb`（`BrowseHistoryWithPagination`, `GlobalSearchSort`, `OpenMode`, `SortOrder`, `TunnelCoverItem`）：`src/views/Cache/index.vue:172`、`src/views/FileFinder/index.vue:625`、`useNavStack.ts:17`、`useScanFlow.ts:15`、`useScreenData.ts:17`、`src/views/Lucky/drawModel.ts:11`、`usePool.ts:13` —— 且同一批类型在 `src/` 里混用 `'electron/server/nedb'`（别名）和 `'../../../electron/server/nedb'`（相对路径）两种写法！
     - 引 `electron/server/playlist`（`CardSnapshot`）：`src/views/FileFinder/PlaylistPicker.vue:25`、`index.vue:579`、`playlist.ts:15`、`useContextMenu.ts:13`。
     - **约束影响**：改动 `electron/server/index.ts` / `nedb.ts` / `playlist.ts` 的导出名或搬移文件，**会直接打断 `src/` 编译**（哪怕不动业务逻辑）。
  4. **同名文件碰撞**：全仓 `index.ts` 共 **9 个**（`electron/` 内 5 个：`config/index.ts`、`main/index.ts`、`preload/index.ts`、`server/index.ts`、`server/assistant/index.ts`；`src/` 内 4 个：`components/DistortionWaves/index.ts`、`router/index.ts`、`utils/index.ts`、`utils/sfx/index.ts`）。
- **反例**：
  1. `src/views/FileFinder/index.vue:624-625`（同一文件相邻两行，一行写 `'../../../electron/server/index'`、下一行写 `'electron/server/nedb'` 直接耦合后端实现模块）。
  2. `electron/server/index.ts:2676` vs `1400`（路由叫 `/getDisks`，控制器叫 `listDisksController`；`server/index.ts:2687` 之后对导出类型 `WiredFileInfo` 改字段会同时牵动前端 11 个文件）。

| 收益 | 不做的后果 | 风险等级 |
|---|---|---|
| 在 `electron/server/` 补齐接口契约注释、收口后端内部导出的无用 `export`（7 个仅本文件内用的函数却被 `export` 了，见 §二），后续改动前可直接按契约核对前端影响。 | Agent 每次改字段都得全局 grep 前端 15 个跨层 `import type`；且 7 个挂着 `export` 的内部控制器（如 `openFolderController`）误导人以为外部在调。 | **极低**（补契约注释与收口内部无调用 `export` 零行为变更；**不可**在本轮改名公开路由或删跨层被 `src/` 引用的类型）。 |

---

## 二、交接线索专项核查（仅登记，本轮不动）

1. **6 个后端零调用导出（实测均全仓仅 1 次命中 = 定义本身，严禁本轮删除）**：
   - `appendTombstone` (`electron/server/assistant/hits.ts:191`) —— 墓碑写入通道（历史兼容留存）
   - `javdbCoverUrl` (`electron/server/assistant/sources/javdb.ts:43`) —— javdb 确定性封面地址拼装
   - `toJavdbWorkInput` (`electron/server/assistant/sources/javdb.ts:237`) —— javdb 元数据落库映射
   - `migrateLegacyThumbs` (`electron/server/nedb.ts:530`) —— 老缩略图迁移入口
   - `exportSnapshotPlain` (`electron/server/nedb.ts:693`) —— 明文快照导出
   - `readExternalCache` (`electron/server/nedb.ts:707`) —— 外部缓存/根目录 `searchCache.db` 备份读取入口
   - 另发现 `electron/server/index.ts` 中有 **7 个未在文件外被任何代码或测试引用**的 `export`：`pickFileInfo` (`:657`)、`probeLayersController` (`:1048`)、`isFolderCachedController` (`:1089`)、`unCacheFolderController` (`:1111`)、`openFolderController` (`:1128`)、`ImportPhase` (`:1985`)、`getImportProgress` (`:1998`)。
2. **`console.*` 分布（`electron/` 共 56 处，本轮按裁决不删）**：
   - `server/index.ts` 19、`utils/binStore.ts` 11、`server/nedb.ts` 8、`assistant/apply.ts` 4、`utils/thumbnail.ts` 4、`assistant/grab.ts` 3、`assistant/gfriends.ts` 2、`assistant/hits.ts` 2、`main/index.ts` 1、`server/libraryDb.ts` 1、`utils/driveIdentity.ts` 1。
3. **`any` 分布（`electron/` 共 14 处，本轮按裁决不批改）**：
   - `server/index.ts` 3、`assistant/apply.ts` 3、`assistant/actorMatch.ts` 2、`server/playlist.ts` 2、`assistant/gfriends.ts` 1、`assistant/index.ts` 1、`server/libraryRoutes.ts` 1、`server/playlistStore.ts` 1。
4. **`videoExt` 一致性**：已有 `tests/videoExt-parity.test.ts` 守护 `electron/server/videoExt.ts` 与 `src/utils/videoExt.ts`。

---

## 三、整改优先级排序与已拍板执行顺序（2026-12-05 复核定稿）

> **核心验收准绳**：改完之后「同一件事还有几条路」必须变少；路径数没变 = 形式优化，不算干活。
> **已拍板顺序**：**`1a → 1b → 3 → 2 → 4 → 5`**（每批一提交，每批 `npm run typecheck` 0 error + `npm test` 全过）。
> **撤销项（1c）**：55+1 处内联 405 Method 守卫**不动**（`event.on(path)` 同 path 多方法注册会双触发，且各端点判据不同，合并只改形态不减路径）。

| 批次 | 对应维度 | 改动内容（聚焦「减少路径数」） | 复用次数 / 影响面 | 改动风险 | 专项验收红线 |
|---|---|---|---|---|---|
| **Batch 1a** | **维度 3（入口边界）** | 修复 `route()` 对同步 throw 漏网；`app` 分发器 403/404/405 纯文本改 JSON（防止 `request.ts` 抛 `SyntaxError`）；`POST` body 损坏 JSON 回 `400`、加体上限与 `req.on('error')`、清理 CORS 假 `PUT`。 | 全仓 **84** 条路由唯一入口 | **低** | curl 验 403 / 404 / 405 / 坏 JSON 返回合法 JSON |
| **Batch 1b** | **维度 3（错误口径）** | 删掉 7 处手写全包 `try/catch`（`getHistory`/`removeHistoryBatch`/`backup`/`avatarIndex*`/`avatarScan`/`avatarMatch`），统一交由 `route()` 返回 HTTP 500 + `e.message` + `kind`。 | **7** 条接口与 `route()` 并轨 | **低** | 文案由 `String(e)` 变为 `e.message`，curl 实测 `getHistory` / `removeHistoryBatch` / `backup` |
| **Batch 3** | **维度 4、2 ＆ 1** | 收口 `getHistory` 分页/排序白名单、`bindActors` / `faces` 数组校验、`setManualAvatar` 路径/URL 校验；错误分支统一传真实 HTTP status；将 `libraryRoutes.ts:640,758` 2 处 `.prepare(` 移入 `libraryRepo.ts`。**成功体形状本轮不动**。 | **10+ 个高频入口 + 2 处越层 SQL** | **低** | `stage4-library-routes` 等全绿；不改任何 200 成功体形状 |
| **Batch 2** | **维度 5（落盘与锚点）** | 合并 `rules.ts` 与 `playlistStore.ts` 同构 `WRITE_CHAINS` + 7 处 `.tmp/rename` 原子写；收口 `#serial/relPath` 锚点工具与相对路径归一化。 | **2 套写链 + 7 处原子写 + 4 处锚点** | **中**（属落盘序列化区） | 单独提交，必跑 `ffbak` / `stage2-backup-and-cleanup` |
| **Batch 4** | **维度 5（磁盘在线闸门）** | 收敛 `assistant/*` 与 `server/index.ts` 判在线口径。 | **6+ 处门禁** | **中** | **读盘红线：只准「先缓存、未命中再探」，严禁任何路径改成强制重扫** |
| **Batch 5** | **维度 6 ＆ 7** | 顺带搬出独立域控制器（`serverPort` / `dataDir` / `renameItem` / `history`）并补接口一句话契约；4 个 BrowserWindow 驱动暂缓。 | **4 个控制器域** | **低** | 保留测试直接 import 的导出，curl 前后对比一致 |
