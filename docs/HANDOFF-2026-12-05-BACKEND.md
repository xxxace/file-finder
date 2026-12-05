# 交接 · 后端体检（`electron/`）

> 2026-12-05 22:45 · 前端那一轮已收口（`docs/AUDIT-FRONTEND-2026-12-05.md`），本篇是**后端开工包**。
> 给"下一个会话 / 另一个 Agent"看：照着做就行，不需要再问一遍规矩。

## 零、任务一句话

对 `electron/` 做**同一套体检**：重复实现 / 规范 / 目录结构 / 会不会误导 Agent。**只读先行，报告先出，改动分批。**

## 一、流程（前端验证过的四步，别自创）

1. **只读扫描**：写一次性脚本（放系统临时目录，用完删）量化四件事：
   - 同名函数 / 同名常量 / 同形状响应 在几个文件里各写一遍；
   - 逐字相同的函数体、逐字相同的样式块、逐字相同的常量表；
   - 目录体量（文件数 × 行数）与同名文件（`index.ts` 这类）；
   - `console` / `any` / 裸 `fetch` 的分布。
2. **出报告**：`docs/AUDIT-BACKEND-YYYY-MM-DD.md`，每条必须带**文件:行号 + 判据**，并标证据等级（静态 / 推理 / 实测）。
3. **排序**：按「复用次数 × 改动风险」排，写清每条的**收益**与**不做的话会怎样**。
4. **分批改**：一批一提交；每批 `npm run typecheck` + `npm test` 全绿再下一批。
   ⚠️ `npm run lint` 现在**一条规则都没有**（只验语法能不能解析），它永远"绿"，**别把它当质量门**（见 `eslint.config.js` 文件头）。

## 二、判据（这几条是这两年被反复打回来的，照抄）

- **护栏必须规定"报出来之后的正确动作"**。答不出正确动作的告警不要加（见 `eslint.config.js` 文件头）。
- **零引用 ≠ 该删**。删之前先问"当初为什么留着"。
  例：`readExternalCache`（`nedb.ts`）全仓零调用，但据 `.workbuddy/memory/MEMORY.md` 记，它是主人那份根目录 `searchCache.db` **主动备份**的读取入口 —— 这条**未实测**，删前必须实证它确实没用。
- **同一件事有多条路径时必须共用一份实现**；但**不搬目录**（搬家的 diff 大、收益只是"看着整齐"）。
- **判据落在事实上，不落在快照上**（曾因 `path.startsWith('#')` 判离线，盘插回来也打不开）。
- **不许为凑指标删判据**；压不下去就如实报。
- **注释只描述当前状态**：判据 / 陷阱留，日期 + 变更史走（AGENTS §7）。
- **数据不可再生**：抓取有 24h 封禁风险、封面删了要重抓。

## 三、硬边界（违反就是事故）

- **不读移动盘**（除明确的只读探针，且要附读盘清单）；`~/.file-finder` 只读。
- **不动**：`bin.sqlite` 内容、`library-backup-*.sqlite` / `*-before-*.sqlite` 快照、`CACHE_KEY` / `CACHE_IV` / `CACHE_VERSION`。
- **不加 git hook、不装 prettier、不批量格式化、不批量改注释、不动 `docs/` 历史文档**。
- 删除只走既有通道（`/storage/purge`，带防误删闸门），不自写删除脚本。
- **备份只走 SQLite 在线备份**（`backup()` / `VACUUM INTO`），**禁止 `cp` 数据库文件** —— WAL 模式下复制会丢最近写入。
- **写库只有一个入口**：`withWriteTx` / `runInTransaction`；事务里不要 `await` 与这次写入无关的东西（会长时间持锁，界面表现为卡住）。
- 改主进程 ⇒ 必须重启 dev 才生效；改渲染层 ⇒ 刷新即可。

### 怎么手工验一个接口（改完控制器基本都要用）
- 端口：`~/.file-finder/server-port.json`（不是固定的 3060）。
- 口令：URL 上必须带 `?t=<LOCAL_TOKEN>`，否则一律 403；token 是进程启动时生成的，渲染层通过 IPC `ff-token` 拿。
- 姿势：`curl -s -D - -H "Origin: http://localhost:5173" "http://127.0.0.1:<port>/preview?k=...&t=..."` —— 带 `Origin` 才能同时看到 CORS 头（图片口现在固定 `ACAO: *` 且不带 `Vary`，别改回去）。

## 三·B、后端专用审视维度（七条，逐条给结论，不许合并成"整体还行"）

> 背景：这一版后端是第一版手写、后来被几个 Agent 接手改过的。所以**不能只问"能不能跑"**，
> 要问"结构上还有几条路通向同一件事"。每条都要给出**量化证据 + 一两个反例**，不能只写"符合规范"。

### 1. 分层：谁负责 HTTP、谁负责数据
判据（一眼可查）：**控制器里出现 `conn.prepare` ⇒ 越层；仓储里出现 `res.` ⇒ 越层。**
已知（12-05 实测）：`libraryRepo.ts` **128** 处 `prepare`（✓ 数据访问集中）、`libraryRoutes.ts` 只有 **2** 处（要核实为什么越出来）、**`server/index.ts` 是 0 处**（✓ 那个 3084 行的文件里没有 SQL，全是 HTTP/编排）。
待查：`assistant/` 那一批（`grab.ts` / `rules.ts` / `index.ts`）与 `nedb.ts` 的调用方是否也守这条线。

### 2. 响应契约：成功与失败各长什么样
已知：`sendJson` 用了 180 次，裸 `res.writeHead(200)` 只剩 5 处（都在 `server/index.ts`）⇒ 方向是对的。
但**形状本身还没统一**：`/getAllCovers` 包了 `{code,data}`、`/getDisks` 是平铺 —— 前端为此踩过两次（一次盘下拉全空、一次全部卡判离线）。
待查：把所有接口按"平铺 / 包 code·data / 包 ok"分类列表；**同一类必须一种形状**。

### 3. 错误边界：一个 handler 抛错，会发生什么
已知：分发器是 EventEmitter（`event.emit(route, req, res)`），**外面没有 try/catch**；`server/index.ts` 里有 38 处各自兜底的 `catch`。
这意味着：**任何一条漏写 try/catch 的 handler 抛出 ⇒ 主进程级未捕获**（请求悬挂或进程异常）。
判据：错误处理要么在分发器统一兜（推荐），要么每条 handler 都有；**"靠每个人记得"就是没有边界**。

### 4. 输入校验：谁能把脏数据塞进来
范例（正面）：`/preview` 用 `/^p-[0-9a-f]{40}\.enc$/` 校验 key，还挡了 `..` —— 这就是标准做法。
待查：其余接口是否有"直接信任 `req.body.xxx`"、没有类型/范围校验的地方；失败时应统一 400，而不是 500 或静默。

### 5. 重复实现：同一件事有几条路
要找的不是"同名函数"，而是**同一件语义**：分页参数解析、排序白名单、路径规范化、磁盘读取闸门、超时/重试、时间戳格式化。
量化手法：同名函数跨文件清单（`prepare` 那类会在 `scripts/` 里，注意排除）；同一段 `try/catch` 形状出现次数；同一正则出现次数。

### 6. 单一职责 / 内聚：`server/index.ts` 3,084 行、60 个函数、32 条路由
**判据不是行数**，是一句话题：它同时是"路由表"和"全部控制器"两个东西。

⚠️ **先分清"拆"和"搬"**（本文两处说法看似矛盾，其实是两件事）：
- **禁止"拆/重写"**：不许重排 API 边界、不许重写控制器逻辑、不许改接口路径 —— 这条是 §四 表格里"不要拆"的意思。
- **允许"整块搬运"**：把某个 controller 连同它私有的小工具**原样剪到** `server/controllers/<域>.ts`，只加 export / import，逻辑一个字不改。搬完用同一组 curl 前后对比，行为必须完全一致。

判断先做哪个：**哪些 controller 只被一条路由用？** 那些边界最干净、搬运风险最低；被多条路由共用的先别动。

### 7. 能不能被"下一个 Agent / 前端调用方"读懂
- 命名一致：`xxxController` / `getXxx` 是否统一；同义不同名（`getDisks` vs `listDisks`）要收成一种。
- 每个接口有没有**一句话契约**（入参、成功形状、失败码）—— 这就是前端 `api/` 层的依据。
- 同名文件：`index.ts` 在 4 个目录里（`server/`、`server/assistant/`、`src/utils/`、`src/router/`），说"改 index.ts"必须带路径。
- **类型是不是被前端直接 import**：`src/` 里有 `import type { WiredFileInfo } from '../../../electron/server/index'` 这类跨层引用。
  这意味着 `server/index.ts` 里改一个导出类型会**直接改到渲染层的编译**。改接口返回结构时先 `grep` 前端有没有在 import 这个类型。

### 附：怎么识别"形式优化"（假清理）
后来接手的 Agent 很容易做这几件事，看起来像重构、实际一条路也没少：

| 假动作 | 为什么不算 |
|---|---|
| 把一个长函数拆成 3 个只被调一次的私有函数 | 总行数没降、路径没少，只是摊开 |
| 加一层 `xxxService`，里面还是直接 `conn.prepare` | 分层是名字，越层照旧 |
| 把 `if/else` 改成提前 return / `switch` | 可读性微升，重复路径一条没动 |
| 抽了常量但没抽判据 | 下次改规则照样要改 N 处 |

**唯一硬判据：改完之后「同一件事还有几条路径」必须变少。路径数没变 = 形式优化。**

## 四、后端已知线索（**待核实，不许直接采信**）

| 线索 | 出处 | 怎么用 |
|---|---|---|
| `electron/server/index.ts` **3,084 行** / 60 个函数 / 32 条路由（路由表 + 控制器集合，**0 处 SQL**） | 实测 12-05 22:50 | 只登记：**不许重写/重排/改路径**；见 §三·B.6 的"可整块搬运" |
| `libraryRepo.ts` 2,349 / `nedb.ts` 1,447 / `assistant/index.ts` 1,311 | 实测 | 同上，先看职责是否单一，别急着拆 |
| **零调用导出 8 个**，其中 **6 个在这轮范围里（`electron/`）**：`appendTombstone`(assistant/hits) `javdbCoverUrl` `toJavdbWorkInput`(assistant/sources/javdb) `migrateLegacyThumbs` `exportSnapshotPlain` `readExternalCache`(nedb) | 全仓静态扫描 12-05 | 全是历史迁移/映射入口，**逐个问"为什么留着"，别一刀删**。真删前跑一遍 `npm test` |
| 另外 2 个**不在后端**：`setActorGenderApi` / `clearAllActorAvatarsApi` 在 `src/views/Actors/libraryApi.ts`（渲染层 wrapper），是"服务端端点有实现、界面没有入口"。**别去 `electron/` 里找它们** | 同上 | 本轮只登记，不动前端 |
| `console.*` 全仓 72 处（**其中 `electron/` 55 = server 39 + utils 16**，其余 17 在 `src/`）/ `any` 19 处 | 实测 12-05 | 只登记分布，不修。主进程里的 console 多为抓取/落库诊断，删之前先确认不是排障唯一线索 |
| `/getDisks` 的响应形状已收口到 `src/api/disks.ts` | 12-05 `74b8150` | 但**其它接口是否统一包 `code/data`** 值得查（`/getAllCovers` 包了、`/getDisks` 没包，前端为此踩过两次） |
| `videoExt` 服务端真相源 + 渲染层副本 | `tests/videoExt-parity.test.ts` | 已有漂移测试，别再造第三份 |

**最容易出成果的方向**（按经验排序，仍需实测确认）：

1. **响应形状 / 错误处理**：每个 controller 自己决定包不包 `code/data`、自己判不判 `ok` —— 这是前端踩坑的源头，后端应该是同一份 `sendJson`。
2. **磁盘读取闸门**：「什么情况下允许读移动盘」如果散在多个 controller 里，就是下一个 bug 温床。
3. **抓取链路的重复**：`assistant/` 下多站点适配（javdb / javbus / onejav…）是否各写了一套分页、等待、错误重试。

## 五、验收闸

顺序：`npm run typecheck` 0 error → `npm test` **全过**（12-05 基线 **112/112**，以实际输出为准，数字会随新增测试变）→ `npm run lint`（0 规则，只验语法，不构成质量门）→ `npm run doctor` 正常输出。

**改了后端就先跑相关的这几个**（`tests/` 下 import 了 `electron/server` 的 12 个）：
`stage4-library-routes` · `stage2-library-repo` · `stage3-grab-pipeline` · `stage3-rules-extract` · `stage2-backup-and-cleanup` · `stage5-tag-normalize` · `stage6-task-model` · `stage1-*` 三支 · `videoExt-parity`。

UI 验证纪律：**先让主人 30 秒目视**，探针只在「静态全对、症状仍在」时用一次。

## 六、已拍板（2026-12-05 22:52，主人授权本人代拍）

1. **允许「整块搬运」controller，但有四条约束**：一次只搬一个域；只剪不改（逻辑/路径/返回形状一个字不动）；搬完用同一组 curl 前后对比；每搬一次单独提交。
2. **6 个零调用导出：本轮只登记，不删。** 删除要单独立项、并先实证（其中 `readExternalCache` 可能是根目录 `searchCache.db` 备份的唯一读取入口）。

## 七、给下一个会话的 prompt（原样粘，已含上面两条拍板）

```text
接手 file-finder 的后端体检。范围：只改 electron/，不碰 src/。

开工先读三样（按顺序）：
1) docs/HANDOFF-2026-12-05-BACKEND.md  ← 规矩、边界、七条维度、已拍板的两条，全在这
2) docs/AUDIT-FRONTEND-2026-12-05.md   ← 前端那一轮怎么做出来的，照它的形状
3) .workbuddy/memory/MEMORY.md         ← 项目长期约束

这一轮只要报告，不要改代码。报告写到 docs/AUDIT-BACKEND-2026-12-06.md。

报告按 HANDOFF §三·B 的七条维度逐条给结论，不许合并成"整体还行"：
1 分层（控制器里出现 conn.prepare = 越层；仓储里出现 res. = 越层）
2 响应契约（平铺 / 包 code·data / 包 ok 各有哪些，同类必须一种）
3 错误边界（分发器是 EventEmitter、外面没有统一 try/catch）
4 输入校验（能不能把脏数据塞进来）
5 重复实现（同一件语义有几条路：分页、排序白名单、路径规范化、磁盘闸门、超时重试）
6 单一职责（server/index.ts 3084 行；只被一条路由用的 controller 列出来）
7 可读性（命名、每个接口的一句话契约、类型被前端跨层 import 的情况）
每条必须带 文件:行号 + 判据 + 证据等级（静态/推理/实测），并给 1~2 个反例。

每条再写三列：收益 / 不做的后果 / 风险等级。最后按「复用次数 × 改动风险」排个序给我拍。

禁止：读移动盘、动 bin.sqlite 或任何 *-backup-* / *-before-* 快照、改 CACHE_KEY/IV/VERSION、用 cp 备份数据库、
加 git hook、装 prettier、批量格式化、批量改注释、搬目录、删那 6 个零调用导出。
报完等我点头再动手；动手时一批一提交，每批 typecheck 0 + npm test 全过。

判断"改得到底有没有用"的唯一标准：改完之后「同一件事还有几条路」必须变少。路数没变 = 形式优化，不算干活。
```

---

**交接完毕。** 前端那一轮的完整账目在 `docs/AUDIT-FRONTEND-2026-12-05.md`；本轮的规矩若与之冲突，以 AGENTS.md 为准。
