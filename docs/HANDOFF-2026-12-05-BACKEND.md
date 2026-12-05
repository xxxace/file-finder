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
4. **分批改**：一批一提交；每批 `npm run typecheck` + `npm test` + `npm run lint` 全绿再下一批。

## 二、判据（这几条是这两年被反复打回来的，照抄）

- **护栏必须规定"报出来之后的正确动作"**。答不出正确动作的告警不要加（见 `eslint.config.js` 文件头）。
- **零引用 ≠ 该删**。删之前先问"当初为什么留着"（例：`readExternalCache` 是主人那份 `searchCache.db` 备份的唯一读取路径）。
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
- 改主进程 ⇒ 必须重启 dev 才生效；改渲染层 ⇒ 刷新即可。

## 四、后端已知线索（**待核实，不许直接采信**）

| 线索 | 出处 | 怎么用 |
|---|---|---|
| `electron/server/index.ts` **3,065 行**（路由表 + 控制器集合） | 实测 12-05 | 只登记，**不要拆**（拆它等于重排全部 API 边界） |
| `libraryRepo.ts` 2,349 / `nedb.ts` 1,447 / `assistant/index.ts` 1,311 | 实测 | 同上，先看职责是否单一，别急着拆 |
| **8 个零调用导出**：`setActorGenderApi` `clearAllActorAvatarsApi` `appendTombstone` `javdbCoverUrl` `toJavdbWorkInput` `migrateLegacyThumbs` `exportSnapshotPlain` `readExternalCache` | 前端扫尾时扫出 | 头两个是"端点有实现、界面无入口"；其余是历史迁移入口。**逐个问"为什么留着"，别一刀删** |
| `console.*` 72 处 / `any` 19 处 | 实测 | 只登记分布，不修 |
| `/getDisks` 的响应形状已收口到 `src/api/disks.ts` | 12-05 `74b8150` | 但**其它接口是否统一包 `code/data`** 值得查（`/getAllCovers` 包了、`/getDisks` 没包，前端为此踩过两次） |
| `videoExt` 服务端真相源 + 渲染层副本 | `tests/videoExt-parity.test.ts` | 已有漂移测试，别再造第三份 |

**最容易出成果的方向**（按经验排序，仍需实测确认）：

1. **响应形状 / 错误处理**：每个 controller 自己决定包不包 `code/data`、自己判不判 `ok` —— 这是前端踩坑的源头，后端应该是同一份 `sendJson`。
2. **磁盘读取闸门**：「什么情况下允许读移动盘」如果散在多个 controller 里，就是下一个 bug 温床。
3. **抓取链路的重复**：`assistant/` 下多站点适配（javdb / javbus / onejav…）是否各写了一套分页、等待、错误重试。

## 五、验收闸

`npm run typecheck` 0 error → `npm test` **112/112** → `npm run lint`（现在是 0 规则，只验语法）→ `npm run doctor` 正常输出。

UI 验证纪律：**先让主人 30 秒目视**，探针只在「静态全对、症状仍在」时用一次。

## 六、给下一个会话的 prompt（原样粘）

```text
接手 file-finder 的后端体检（只做 electron/，不碰 src/）。

开工先读三样，按顺序：
1) docs/HANDOFF-2026-12-05-BACKEND.md（本文件，规矩与边界都在这）
2) docs/AUDIT-FRONTEND-2026-12-05.md（前端那一轮怎么做的，照它的形状来）
3) .workbuddy/memory/MEMORY.md（项目长期约束）

任务：找出 electron/ 里「同一件事在多个文件各写一遍、又没封装好」的地方，以及会误导 Agent 的结构问题。
流程：只读扫描 → 出 docs/AUDIT-BACKEND-2026-12-06.md（每条带文件:行号 + 判据 + 证据等级）→ 按风险×收益排序 → 我点头后一批一提交。
禁止：读移动盘、动 bin.sqlite/快照/CACHE_KEY、加 git hook、装 prettier、批量格式化、批量改注释、搬目录。
每批改完必须：typecheck 0 + npm test 112 全过 + lint 干净。

先只给报告，不要改代码。报告用表格，重点写「收益 / 不做的后果 / 风险等级」三列。
```

---

**交接完毕。** 前端那一轮的完整账目在 `docs/AUDIT-FRONTEND-2026-12-05.md`；本轮的规矩若与之冲突，以 AGENTS.md 为准。
