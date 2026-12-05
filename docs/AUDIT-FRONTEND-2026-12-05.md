# 前端体检 · 重复实现 / 规范 / 目录结构 / 是否会误导 Agent

> 2026-12-05 21:40 · 范围 `src/`（167 个 `.ts/.vue`）· 全部静态扫描，未运行、未读移动盘
> 配套：`docs/SWEEP-PLAN-2026-12-04.md`（后端/整体清扫）、`docs/INDEX.md`

## 零、结论先说

1. **规范这一项基本达标**：0 个 Options API、0 处业务 `.vue` 里硬编码颜色、请求封装只有 `utils/request.ts` 一份、`v-for` 缺 key 经核为 0（key 写在下一行）。
2. **真正的问题是"同一件事多处手写"**，按复用次数排：`clamp` ×9、盘列表 + `ff-disks-changed` ×4、弹窗壳 ×4、`oklabToSRGB`/`paletteAt` ×2。
3. **目录的主要误导点**：`src/components/` 12 个目录里只有 4 个是跨页通用件，其余 8 个是页面私有 —— 但目录名让 Agent（和人）以为"放进 components 就是公共组件，改它安全"。

## 一、重复实现（实测清单）

### 1.1 `clamp` —— 9 处各写一遍

| 位置 | 形态 |
|---|---|
| `components/DistortionWaves/useWaveOverlay.ts:50` | `(v, lo, hi)` |
| `components/GalaxyLoadingBar/draw.ts:70` | `(v, min, max)` |
| `components/LuckyPack/index.vue:293` | `(v, a, b)` |
| `utils/sfx/engine.ts:152` | `(v, min, max)` |
| `views/Lucky/cardStage.ts:20` | `(v, a, b)`，且 `export` |
| `views/Lucky/flow.ts:90` | `(v, a, b)` |
| `views/Lucky/tearPath.ts:115` | `(v, a, b)` |
| `components/SelectionFlower/draw.ts:9` | `(v)` 固定 0~1 |
| `components/WorkPreview/useImagePan.ts:67` | 闭包版，**语义不同，不动** |

判据：前 7 个逐字同义（`Math.min/max` 顺序不影响结果），第 8 个是"固定 0~1"的特例。

### 1.2 盘列表 + `ff-disks-changed` —— 4 个页面各写一遍

`Cache/index.vue:481` · `Tunnel/index.vue:125` · `FileFinder/AssistantCoverModal.vue:1069` · `FileFinder/index.vue`

四处都是同一套：`getAction('/getDisks')` → 映射成各自的形状 → loading 标志 → 出错 notify；订阅也是各自 `ipcRenderer.on('ff-disks-changed')` + `off`。

⚠️ **这个重复已经生过 bug**：`Tunnel/index.vue:128` 那段注释记的就是"照抄时读成 `res.data?.disks`，而响应是平铺的 ⇒ 盘下拉一直是空的"。

### 1.3 弹窗壳 —— 4 个 modal 的骨架各写一遍

`Actors/ActorAliasModal.vue` · `Actors/ActorAssignModal.vue` · `Actors/ActorEditModal.vue` · `WorkPreview/WorkMetaEditModal.vue`
各自实现：打开时重置状态、`onShow`、关闭、保存中禁用、ESC 处理。（模板无逐字重复，属"同构未抽"。）

### 1.4 颜色工具 —— 两处逐字相同

`components/DistortionWaves/renderer.ts:oklabToSRGB` / `paletteAt` == `components/WorkPreview/speedAuraShader.ts:oklabToSRGB` / `paletteAt`
（10 行 + 6 行，逐字相同，判据：函数体归一化后完全相等。）

### 1.5 其它

- `splitTags`：`WorkPreview/WorkMetaEditModal.vue` == `Actors/ActorEditModal.vue`（6 行）
- 请求层**没有**重复：只有 `utils/request.ts` 的 `getAction` / `postAction`，`Cache/index.vue:485` 的注释记着它曾绕过封装、已改回。

## 二、前端规范

| 项 | 实测 | 结论 |
|---|---|---|
| Options API | 0 个文件 | ✅ 全 `script setup` |
| 业务 `.vue` / `.ts` 里的 `#hex` | 0 处（4 处命中全在注释里；`styles/naive-theme.ts`、canvas 绘制色属约定允许） | ✅ 符合 AGENTS §1 |
| 请求封装 | 唯一出口 `utils/request.ts` | ✅ |
| `v-for` 缺 key | 0（12 处命中都是 key 写在下一行） | ✅ |
| `console.*` | 17 处 | 按裁决不修 |
| `any` | 5 处 | 按裁决不修 |
| 组件命名/目录 | 14 个 `index.vue` 同名 | ⚠ 见 §三 |

## 三、目录结构与"会不会误导 Agent"

### 3.1 `components/` 名义通用、实际混放（最值钱的一条）

按"谁 import 它"实测（2026-12-05）：

| 目录 | 消费者 | 性质 |
|---|---|---|
| `Overlay` | 8 | 通用 |
| `FluidTip` | 5 | 通用 |
| `DistortionWaves` | 3（跨 components/views） | 通用 |
| `SelectionFlower` | 2（App + Settings） | 通用 |
| `WorkPreview` | 4（Actors ×2、FileFinder、Shell） | **域组件**（跨页但只服务"片子预览"这件事） |
| `AlbumCoverTunnel` | 1（Tunnel） | 页面私有 |
| `LuckyPack` / `LuckyDiscCard` | 1 / 1（Lucky） | 页面私有 |
| `DotField` | 2（FileFinder/assistant） | 页面私有 |
| `GalaxyLoadingBar` / `FolderSelector` / `icons` | 1 / 1 / 3（均 FileFinder） | 页面私有 |

⇒ **12 个目录里只有 4 个真通用**。改造建议（零搬家，只加声明）：在 `AGENTS.md` 写明"三层"，让后续 Agent 知道改哪个层要跑哪一页。

### 3.2 同名文件

`index.vue` **14 个**（`grep index.vue` 出来一屏，必须靠目录分辨）；`index.ts` 4 个（含 `utils/index.ts` 这个垃圾桶）。

### 3.3 `views/FileFinder` 的体量

31 文件 / 9,839 行（其中 `index.vue` 3,049 行），子目录已有 `assistant/` `rules/` `styles/` —— 分层是有的，缺的是"入口文件为什么还这么大"的边界（计划 §九 已裁定本轮不拆）。

### 3.4 `utils/` 垃圾桶

`utils/index.ts` 里 `parseSize` / `printTree` / `offlineLabel` 三个导出全仓零调用 —— 名字又很通用，最容易被后来者（尤其 Agent）接着往里塞新工具。

## 四、建议的执行顺序（按 复用次数 × 风险）

| # | 做什么 | 风险 | 判据 |
|---|---|---|---|
| 1 | `clamp` 归一到一个 `utils/math.ts` | 极低（纯函数、无状态） | typecheck 0 + 测试全过；8 个文件各删一行 |
| 2 | 盘列表 + `ff-disks-changed` 抽 `hooks/useDisks.ts` | 中（4 个消费者形状不同，需逐个对） | 四处行为逐项对齐；Tunnel 那个 bug 的判据（平铺响应）写进 hook |
| 3 | 颜色工具抽 `utils/color.ts` | 低（逐字相同） | WebGL 两处调用后画面不变（需目视，本轮不做） |
| 4 | 弹窗壳抽 `useModalShell` | 中高（4 个交互细节不同） | 不做，先记 |
| 5 | 在 `AGENTS.md` 写清 components 三层 | 零 | 只加文字，不动代码 |

**不做的**：`utils/index.ts` 三个零调用导出 —— 上一轮已判"零引用 ≠ 该删"，留。
