# 复制番号 / 标题 · 交互与落点设计（2026-12-16）

> 状态：设计方案，**未改代码**。所有 `文件:行号` 均为 2026-12-16 静态检索结果（证据等级：静态）。

## 一、意图

不是"凡出现番号/标题都挂一个复制图标"，而是：

> **在用户产生"我要把这串字拿出去"念头的那一刻，复制零成本；同时不破坏本仓"静息克制、一进来看见的只有片子本身"的界面气质。**

两条真实主路径：

1. **浏览发现**：片库网格 / 演员页 → 看到一部片 → 复制**番号**去站内/外搜索，或复制**标题**去搜索 / 记录。
2. **停留细看**：详情资料栏 → 可能同时想复制番号与标题。

判断"该不该加"的三问：

1. 这个界面是不是**取用场景**（我会在这里把字拿出去）？任务型列表 / 展示型页面通常不是。
2. 附近是否**已有等价复制入口**（右键复制文件名、资料栏）？有就不重复。
3. 加图标会不会**破坏该处的主交互**（勾选、选行、点卡片）或抢占内容呼吸？

## 二、参照与设计原则

成熟参照：

- **GitHub** 文件列表 / 代码块、**VS Code** 资源管理器的 hover 复制：图标只在该行 hover 时出现在右侧，点击原地图标变 ✓，不弹全局提示；布局预留位置，不位移。
- **Notion / Linear** 标题旁操作：静息不可见，hover / 键盘 focus 才出现。
- 本仓已有同款先例：`WorkMetaPanel` 的 `.panel-act`（编辑铅笔 / 演员区 ＋）—— 2026-11-29 主人裁决「静息不可见，hover 或 focus 才现」。

落地六原则：

1. **就近**：按钮贴着要复制的文本（同一行尾 / 标题行右侧），不放进全局菜单或胶囊工具条。
2. **静息不可见，hover / 键盘 focus 可见**；网格卡片还要在**键盘游标 `[data-cursor]`** 时可见（本应用是键盘驱动网格）。
   - ⚠️ 不能用 `display:none` 隐藏，否则键盘永远 tab 不到。
3. **零布局位移**：按钮始终占位（只切 `opacity`），hover 不许把文字挤动。
4. **番号、标题是两个独立按钮**，不做"复制全部"：粘贴目标通常只需要其中一个。
5. **唯一实现**：新建一个 `CopyButton.vue`，统一 IPC、图标、反馈时长、错误处理；宿主只负责摆放与显隐。
6. **失败才打扰**：成功反馈只在按钮本身（图标变 ✓）；只有 IPC 报错才走 `useNotify`。只复制真实值，**不回退占位文本**（标题为空就不显示标题复制，不把番号当标题复制）。

## 三、落点总表

### P0 · 本轮就加（高频取用面）

| 位置 | 文件:行号 | 番号 | 标题 |
|---|---|---|---|
| 详情资料栏（详情浮层 / 放大浮层共用同一份，覆盖片库、演员页、抓取页、文件页的详情） | `src/components/WorkPreview/WorkMetaPanel.vue:22,24` | 加 | 加 |
| 片库 · 作品网格卡片 | `src/components/WorkPreview/WorkGridCanvas.vue:129,137` | 加 | 加 |
| 演员主页 · 作品卡片（另一份同类卡片实现） | `src/views/Actors/ActorProfileView.vue:338,344` | 加 | 加 |

理由：这三处是"看到一部作品 → 想复制"的正面场景；`WorkMetaPanel` 是唯一实现，改一处覆盖全部详情入口（`WorkDetailOverlay` / `WorkPreviewOverlay`）。演员页卡片与片库卡片视觉相同，不一起加会出现"同样的卡，有的能复制有的不能"。

### P1 · 一并加（单条上下文，噪声成本低）

| 位置 | 文件:行号 | 番号 | 标题 |
|---|---|---|---|
| 待分配工作台 · 右栏当前作品头 | `src/views/Actors/MissingAssign.vue:63,64-66` | 加 | 加（仅 `current.title` 非空时） |
| 抓取工作台 · 明细检查器头部 | `src/views/Library/scrape/ScrapeInspector.vue:5` | 加 | — |

理由：待分配时经常要拿番号去外部查演员是谁；右栏是当前单条的放大上下文，加两个 hover 按钮不吵。检查器头部的番号是单条详情标题，加一个即可；字段对照区不加（见下）。

### 明确不加（含理由）

| 位置 | 文件:行号 | 为什么不该加 |
|---|---|---|
| 详情浮层底部胶囊栏的 `name`（显示番号） | `src/components/WorkPreview/PreviewCapsuleBar.vue:6` | 旁边资料栏已有复制，同屏两个入口重复；该组件还被 `WorkPreviewOverlay` 复用，彼时 `name` 是文件名不是番号，复制语义会混。胶囊栏只做导航/缩放。 |
| 抓取工作台任务明细表（行内番号 + 片名） | `src/views/Library/scrape/ScrapeJobPane.vue:212,216` | 密集表，行点击 = 打开检查器、还有勾选/操作列；加图标抢点击区且噪声大。需要复制时点行 → 检查器头部复制。 |
| 抓取工作台预检选择表 | `src/views/Library/scrape/ScrapePickPane.vue:225` | 这是"选哪些去抓"的勾选面，不是取用面；番号只是识别标签。 |
| 检查器字段对照的每个值（站点识别码 / 片名等） | `src/views/Library/scrape/ScrapeInspector.vue:84-92` | 2 列 × 多字段，逐个加图标会变成一整片复制按钮；值文本本身可选中，头部已有番号复制。 |
| 检查器日志行的 `ev.workKey` | `src/views/Library/scrape/ScrapeInspector.vue:172` | 日志是只读证据流，逐行挂图标只会制造噪声。 |
| 补资料的待选列表 | `src/views/FileFinder/assistant/MetadataPickRow.vue:13` | 任务流勾选面；主操作是勾选与开跑。 |
| 补资料的结果明细（番号 + 标题 + 原因） | `src/views/FileFinder/assistant/MetadataRow.vue:7-8` | 结果日志密集；主操作是看结果与"重试失败"。若日后确有需要，复用同一个 `CopyButton` 即可加，属 P2 候补。 |
| 补封面卡片 | `src/views/FileFinder/assistant/CoverCard.vue:59` | 这里的 `title` 实际是 `query/name`（目标名 / 目录名），不是作品标题；语义不同，不混用。 |
| 3D 封面漫游底部卡片 | `src/components/AlbumCoverTunnel/AlbumCoverTunnel.vue:94,96` | `card-title` 来自缓存条目的 `name`（封面/目录名），不是库内作品标题；`raw.serial` 是**磁盘序列号**（`cacheRepo.ts:1073`），不是番号——复制它反而错。 |
| 幸运转盘 · 卡面名 / 抽中详情标题 | `src/components/LuckyDiscCard/index.vue:41`、`src/views/Lucky/index.vue:99` | `card.title` = 封面条目的 `name`（`drawModel.ts:212`），不是库内标题；且详情里已有「复制地址」（`Lucky/index.vue:567`）。 |
| 待分配左列表行 / 批量 chips | `src/views/Actors/MissingAssign.vue:36-37,98` | 左列表是键盘多选面（↑↓ / Enter / Shift），行内加图标与选择热区打架；同一番号/标题右栏已可复制，一屏一个复制入口就够。 |
| 入库治理 · 未入库卡片 | `src/views/Library/index.vue:509` | 低频治理抽屉；番号只是定位标签，主操作是「填写资料」。 |
| 编辑资料 / 演员分配弹窗标题 | `WorkMetaEditModal.vue:7`、`ActorAssignModal.vue:8` | 弹窗标题栏是上下文说明，不是内容区；输入框文本可直接选择复制。 |
| 文件视图的网格/列表文件名 | `src/views/FileFinder/index.vue:332-350`、`useContextMenu.ts:109-126` | 番号混在文件名里，不是独立字段；右键菜单已有「复制文件名（去后缀）」「复制文件地址」，再挂图标是重复机制。 |

## 三点五、二次复核（2026-12-16 晚）

复核方法：全仓 `.vue` 模板检索 `workKey` / `work.title` / `w.title` / `current.title` / `row.title` / `query` 等全部插值点（静态证据，可复算），逐条对照本表。

- **补齐遗漏 1 处**：幸运转盘 `LuckyDiscCard` 卡面名与 `Lucky` 抽中详情标题（`LuckyDiscCard/index.vue:41`、`Lucky/index.vue:99`）上一版没列。其来源是封面条目 `name`（封面/目录名），不是库内标题；`Lucky` 详情已有「复制地址」入口 → **仍不加**。
- **复核加项，结论不变**：P0 三处 + P1 两处按"取用场景 / 有无等价入口 / 是否抢主交互"三问逐条压力测试，全部保留。`WorkPreviewOverlay` 与文件页 `WorkDetailOverlay` 都挂 `WorkMetaPanel`，所以改 `WorkMetaPanel` 一处即可覆盖（静态证据：`FileFinder/index.vue:417-428`）。
- **唯一 P2 候补**：补资料结果行 `MetadataRow.vue:7-8`。它是只读结果日志，失败排查时偶发想复制番号去站外核对；但主流程是勾选 / 重试，暂不加。若日后确实需要，复用同一个 `CopyButton` 加一行即可，不另起实现。
- **两处实现注意**：
  1. `CopyButton` 需在 `text` 变化时重置 `copied`（检查器切换选中作品时会换 `workKey`，否则 ✓ 会闪留在新番号上）；定时器要在卸载 / 重触发时清掉。
  2. 卡片标题行改为 flex 行后，标题仍是 `-webkit-line-clamp: 2`；需实现后目视确认两行截断仍生效（静态不能保证浏览器 blockify 行为），且图标始终占位避免 hover 抖动。

## 四、CopyButton 组件契约（唯一实现）

新文件：`src/components/CopyButton.vue`（约 60~80 行，单一职责）。

```
<CopyButton :text="w.workKey" label="复制番号" class="wgc-copy" />
```

- **Props**：`text: string`（要写的原文）、`label: string`（如 `复制番号` / `复制标题`）。
- **点击行为**：
  - 自身 `@click.stop`（卡片、行、面板的点击不能被连带触发）；
  - `ipcRenderer.invoke('copyText', text)`（复用 `electron/main/index.ts:227` 的既有契约：成功返回 `''`，失败返回错误串；禁止另走 `navigator.clipboard`）；
  - 成功：`copied = true` → `CopyOutline` 切 `CheckmarkOutline`，约 1200ms 后复位；卸载/文字变更时清定时器；
  - 失败：`useNotify()('error', '复制失败', err)`；空 `text` 不执行（宿主也应保证空标题不渲染按钮）。
- **提示**：动作提示按仓内约定用 `v-tip`（不是原生 title）；`v-tip="copied ? '已复制' : label"`，`aria-label` 同步；复制成功不弹 toast。
- **外形**：18×18 命中区、4px 圆角、12~13px 图标；用现有 `--ff-*` 令牌（静息隐藏；hover 用 `--ff-text-1` + `--ff-ctl-hover`；**不用彩色高亮**——AGENTS 规定高亮只给选中/悬浮/焦点三处，状态变化靠图标变 ✓ 表达）。
- **显隐由宿主控制**：组件自身不带 hover 规则，宿主在 scoped 样式里写 `.xxx:hover .copy-btn, .xxx:focus-within .copy-btn, .xxx[data-cursor] .copy-btn { opacity: 1 }`。
- **不用 `display:none`**；`focus-visible` 必须可见；`prefers-reduced-motion` 去掉过渡。

## 五、各处要调整的地方

### 1) `WorkMetaPanel.vue`（P0，覆盖所有详情）

- 模板 `:16-29`：
  - `.mp-head` 右上角现在是单枚铅笔 `.head-act` → 改成 **动作组 `.head-acts`**（绝对定位 `top:-1px; right:0`，flex，gap 2px），内含「复制标题 + 编辑」两枚 `.panel-act`；标题 `padding-right: 22px` → **约 42px**，防止长标题压到两枚按钮。
  - `.mp-sub` 内的番号 `:24` 包一层 `.code-wrap`（inline-flex、align-items center、gap 2px），番号文本后紧跟「复制番号」。
- 显隐沿用现有 `.mp:hover .panel-act` → 加 `.mp:focus-within` 版本。
- 边界：`work.title` 为空时 h2 显示的是 `work.workKey`，此时**不渲染复制标题**；标题复制始终复制 `work.title` 全文（非截断显示）。

### 2) `WorkGridCanvas.vue`（P0，片库网格）

- `:128-130` 番号行：`wgc-code-text` 外包 `.wgc-code-wrap`，文本后紧跟复制按钮；与右侧「离线」胶囊的分居两端关系不变（`justify-content: space-between` 保留在 `.wgc-code-row`）。
- `:137` 标题：`h3` 外层加 `.wgc-title-row`（flex、align-items flex-start、gap 2px），标题 `flex: 1 1 auto; min-width: 0`，复制按钮 `flex: none` 顶对齐第一行；`v-if="w.title"` 保留，空标题整行（含按钮）不渲染。
- 布局：按钮始终占位、只切 opacity ⇒ hover 不抖动；代价是标题可用宽度少约 20px（卡片 144px 高不变）。
- 显隐：`.wgc-card:hover`、`.wgc-card[data-cursor]`、`.wgc-card:focus-within` 三态显示。
  - 若真机目视觉得"卡片 hover 同时冒出两枚图标"偏吵：降级为**所在行 hover 才显示该行图标**（`.wgc-code-row:hover` / `.wgc-title-row:hover`），不改变复制能力与零位移。
- 交互：按钮 `@click.stop`；卡片 `@click` 选光标、封面 `@click` 开详情的既有行为不变。`v-memo` 数组不用改（复制反馈状态在子组件内部）。

### 3) `ActorProfileView.vue`（P0，演员页卡片）

- `:337-344` 与片库卡片同样两处改造（`.work-code-row` 内包 `.work-code-wrap`；`.work-title` 外包 `.work-title-row`）。
- 显隐三态：`.work-card:hover`、`.work-card[data-cursor]`（注意本页是 `.profile-body.is-scrolling` 时禁 hover 动画，但复制按钮显隐只跟 hover/cursor 无位移，不影响）、`:focus-within`。
- 不复用 `WorkGridCanvas` 的卡片（两份模板本就独立），只共用 `CopyButton`，行为/外观保持一致。

### 4) `MissingAssign.vue`（P1，只动右栏头）

- `:62-67`：`.mq-panel-title` 里番号 `:63` 包 inline-flex 并挂「复制番号」；副标题 `:64-66` 包 `.mq-title-row`（flex）挂「复制标题」，仅 `current.title` 非空时渲染。
- 显隐：`.mq-panel-head:hover` / `:focus-within` 即可（不用整块 `.mq` hover，避免鼠标停左列表时右栏按钮也亮）。
- 左列表 `:36-37` 与批量 chips `:98` 不动。

### 5) `ScrapeInspector.vue` + `scrape.less`（P1，只动检查器头）

- `:4-6` `.scrape-insp-title` 改 inline-flex（align-items center、gap 4px），番号后挂「复制番号」；`workKey` 为空时不渲染按钮。
- 样式补在 `scrape.less` 的 `.insp-key` 附近；该文件是 `<style scoped src>`，父组件 scoped 规则可命中子组件根节点。
- 字段对照区 `:84-92` 与日志不设按钮。

### 6) 新增

- `src/components/CopyButton.vue`：见第四节。

## 六、验收（未实测，待实现后验证）

- `npm run typecheck` 0 error（`vue-tsc` + electron tsc）。
- 真机目视（本仓无 UI 组件测试，按既有约定用真机目视，不造 TDD 假测试）：
  1. 片库网格 / 演员页 / 详情资料栏 / 待分配右栏 / 检查器头：hover 与键盘游标下按钮出现，**文字不位移**；
  2. 点复制 → 图标变 ✓ 约 1.2s 恢复；剪贴板内容分别为番号原文 / 标题全文（含被截断/折行的长标题）；
  3. 点卡片上的复制**不会**选中卡片或打开详情；点资料栏复制不会触发编辑；`v-memo` 刷新无异常；
  4. 键盘 Tab 可聚焦到按钮并显示；`focus-visible` 可见；
  5. 无标题的卡片/作品不出现「复制标题」；
  6. 标题为空时复制按钮数量与文案正确；IPC 失败路径只弹错误提示。
