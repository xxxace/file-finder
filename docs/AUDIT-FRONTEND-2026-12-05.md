# 前端体检 · 重复实现 / 规范 / 目录结构 / 是否会误导 Agent

> 2026-12-05 21:40 · 范围 `src/`（167 个 `.ts/.vue`）· 全部静态扫描，未运行、未读移动盘
> 配套：`docs/SWEEP-PLAN-2026-12-04.md`（后端/整体清扫）、`docs/INDEX.md`

## 零、结论先说

1. **规范这一项基本达标**：0 个 Options API、0 处业务 `.vue` 里硬编码颜色、请求封装只有 `utils/request.ts` 一份、`v-for` 缺 key 经核为 0（key 写在下一行）。
2. **真正的问题是"同一件事多处手写"**，按复用次数排：`clamp` ×9、`/getDisks` 取数 **×8**、弹窗壳 ×4、`splitTags` ×2。
   （`oklabToSRGB`/`paletteAt` 那两条初判**错了**：它们是 GLSL 着色器片段，不是 TS 函数，见 §1.4。）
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

### 1.2 `/getDisks` 取数 —— **8 处**各写一遍（初版只数到 4，是 `head` 截断漏的）

`Cache/index.vue` · `Tunnel/index.vue` · `views/FileFinder/useHomeDisks.ts` · `views/FileFinder/AssistantCoverModal.vue`
· `views/FileFinder/assistant/driveContext.ts` · `views/FileFinder/useScanFlow.ts` · `views/Lucky/usePool.ts` · `views/Settings/FrameCacheBlock.vue`

同一套：拼 URL（含 `?refresh=true` 分支）→ 记住"响应是平铺的、没有 code/data" → 映射成各自形状 → loading / 出错处理。

⚠️ **这个重复已经生过两次 bug**：`Tunnel` 照抄时读了 `res.data?.disks`（盘下拉一直是空的）；`usePool` 的注释记着同一坑让"全部卡被判离线"。

✅ **已归一**（`74b8150`）：`src/api/disks.ts`（唯一知道响应形状、并在入口把 `letter`/`drive`、`name`/`label` 两套写法归一）+ `src/hooks/useDisks.ts`（状态 + 连点只认最后一次）。8 处全部改为只看 `DiskRow`。
   插拔订阅**故意不放进钩子**：缓存页要"盘条 + 表格"一起刷、抽卡页要重排卡片，做成统一钩子只会逼各页再补一遍。

### 1.3 弹窗壳 —— 4 个 modal 的骨架各写一遍

`Actors/ActorAliasModal.vue` · `Actors/ActorAssignModal.vue` · `Actors/ActorEditModal.vue` · `WorkPreview/WorkMetaEditModal.vue`
各自实现：打开时重置状态、`onShow`、关闭、保存中禁用、ESC 处理。（模板无逐字重复，属"同构未抽"。）

### 1.4 颜色工具 —— **初判错误，撤回**

初版把 `oklabToSRGB` / `paletteAt` 当成"两个逐字相同的 TS 函数"。实际它们出现在
`components/DistortionWaves/renderer.ts` 与 `components/WorkPreview/speedAuraShader.ts` 里，
**是 GLSL 着色器源码字符串**（`vec3 oklabToSRGB(vec3 c)`），我的归一化脚本把模板字面量里的着色器代码也当函数体比了。

⇒ **不做**：抽公共 GLSL 片段要改着色器拼装，且唯一验证手段是看画面 —— 本轮已裁决不做真机目视，改了等于赌。

### 1.5 `splitTags` —— 两个弹窗各写一遍

`components/WorkPreview/WorkMetaEditModal.vue` == `views/Actors/ActorEditModal.vue`（8 行，去空去重、保留顺序）
✅ **已归一**：`src/utils/tags.ts`。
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
| 1 | `clamp` 归一到一个 `utils/math.ts` | 极低 | ✅ 已做，`434011d` |
| 2 | `/getDisks` 取数抽 `api/disks.ts` + `hooks/useDisks.ts` | 中（8 个消费者形状不同） | ✅ 已做，`74b8150`；响应形状与两套字段名只在入口认一次 |
| 3 | GLSL 片段（原判"颜色工具"） | 高（只能靠目视验证） | ❌ **撤回，不做** |
| 4 | 弹窗壳抽 `useModalShell` | 中高（4 个交互细节不同，无组件测试） | ❌ 先记不做 |
| 5 | `AGENTS.md` 写清前端分层 | 零 | ✅ 已做（§6：api/hooks/utils/components 三层/views 归属） |
| 6 | `splitTags` 归一 | 极低 | ✅ 已做，`utils/tags.ts` |

**不做的**：`utils/index.ts` 三个零调用导出 —— 上一轮已判"零引用 ≠ 该删"，留。

## 五、组件层重复（12-05 22:20 第二轮扫描）

函数级扫描看不出这一类 —— 它们"长得一样，但各自重写了一遍"。

| # | 重复的东西 | 谁在重复 | 处置 |
|---|---|---|---|
| 1 | 空态卡（面板 + 48px 圆底图标 + 标题 + 说明 + 动作） | `Actors/index`×2 · `ActorProfileView`×3 · `Tunnel`，`.empty-card/.empty-ico/.empty-title/.empty-desc` 逐字相同 | ✅ `components/EmptyState.vue`（`34695de`） |
| 2 | 搜索框（220×30 + 放大镜 + 清除钮） | `Actors/index` · `ActorProfileView`，四段样式逐字相同 | ✅ `views/Actors/SearchBox.vue`（`d060bc0` / 归位 `1962c40`）——只这两页用，按 §三 的分层规则留在域内 |
| 3 | 规则行样式（`.step-row/.in-lbl/.row-btns/.del-btn`） | `RuleStepList` · `RuleCoverList`（`RuleSiteList` 注释里也提"同它"） | ✅ `rules/ruleRow.less`（`3bbe98a`）——共用的是样式，不是组件（行内控件天然不同） |
| 4 | 批量选择逻辑（`sel.size === list.length ? 清空 : 全选映射`） | `MissingAssign`（已有 `useAssignSelection`）· `FrameCacheBlock`×2 · `AssistantCoverModal` · `AssistantAvatarModal` | ❌ **不做**。重复只是 1 行表达式，而 `FrameCacheBlock` 那两处全选按钮**下面就是删文件的按钮** —— 抽象收益（约 5 行/文件）与"改错就删错东西"的风险不对等 |
| 5 | 弹窗壳 ×4 | `WorkMetaEditModal` · `ActorAliasModal` · `ActorAssignModal` · `ActorEditModal` | ❌ 先记：4 个交互细节不同，且 `.vue` 零组件测试 |

**分层判据（落实 AGENTS §6）**：`EmptyState` 被演员域与 3D 漫游共用 ⇒ `components/`；`SearchBox` 只服务演员域两个页面 ⇒ 留在 `views/Actors/`。
