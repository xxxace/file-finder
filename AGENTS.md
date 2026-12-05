# FileFinder Agent 协作规范与架构路标

## 1. 样式与视觉规范（唯一真相源）
- **唯一准则**：UI 样式、色彩、圆角、阴影看且只看 `src/styles/tokens.css`。
- **色彩纪律**：业务 `.vue` / `.ts` 严禁出现 `#hex` 或 `rgba(...)` 字面量，一律使用 `var(--ff-*)`。
- **高亮唯一性**：彩色高亮仅限 `var(--ff-highlight)` / `var(--ff-highlight-weak)` / `var(--ff-highlight-line)`（用于选中、悬浮、输入框焦点三处），其余均为中性灰。

## 2. 搜索与排查范围（防发散纪律）
- **代码检索必须指定路径**：使用 `git grep -n ... src/ electron/`，**严禁无路径全局 grep**。
- **文档性质声明**：`docs/` 下的 100+ 篇文档为历史演进与技术依据归档。代码实现以当前 `src/` 与 `electron/` 源码为准，**日常排查严禁主动通读 `docs/` 历史文档**。
- **要找某篇文档 → 先看 `docs/INDEX.md`**（自动生成：在用 / 历史 / 已失效三档）。新增或删除文档后跑一次 `npm run docs:index`。

## 3. 任务分级与最小切口原则
- **局部组件微调（事件/交互/文案/局部修复）**：
  - 严格就近在目标单文件（SFC）内部闭环，严禁跨模块发散。
  - **重要边界注意**：`src/views/FileFinder/HomeDisks.vue`（首页盘卡片）拥有独立的 scoped 样式，**完全不受 `grid.less` 控制**，修改首页盘卡片严禁调研 `grid.less`。
- **编辑效率**：
  - 单组件修改应通盘理解后在 1~2 次内完成模板、脚本与样式的整合交付，杜绝碎片化试探。

## 4. 验证基准
- 修改代码后，必须通过 `npm run typecheck`（`vue-tsc --noEmit && tsc -p tsconfig.electron.json`）。

## 5. 仓库整洁与防文件膨胀纪律
- **禁止留存冗余文档与调试垃圾**：严禁在 `docs/`、根目录或业务目录下新建并提交一次性设计稿、评审稿、交接稿、调试探针（`probes/`）、临时日志或 `.bak` 备份；临时验证脚本与日志应放系统临时目录或验证完毕立即删除。
- **及时清理死文件**：重构、合并或下线功能时，必须同步删除不再被引用的文件、样式和导出，禁止保留无人调用的死代码。
- **提交前盘点**：`git commit` 前必须检查 `git status` 的修改与未跟踪文件，确保仅提交有实际作用的代码、测试与必要配置。

## 6. 前端分层与文件归属（2026-12-05 立，判据来自代码实测）

- **`src/api/`** —— **唯一知道服务端响应形状的地方**。例：`api/disks.ts` 把 `/getDisks` 的平铺响应、两套历史字段名（`letter`/`drive`、`name`/`label`）在入口归一。
  页面里**不许**再自己拼 `${API_BASE}/xxx` 去解析 body——同一份响应的形状知识散出去一次，就漏一次（`Tunnel` 曾因照抄读成 `res.data.disks`，盘下拉一直是空的）。
- **`src/hooks/`** —— 跨组件、带 Vue 生命周期的状态逻辑（`useDisks` / `useNotify` / `useConfirm`）。一个页面一份实例，**不做全局单例**。
- **`src/utils/`** —— 纯函数，不依赖 Vue。**不要往 `utils/index.ts` 加新东西**：那是历史垃圾桶（里面仍有零调用导出），新工具按主题开新文件（`math.ts` / `tags.ts`）。
- **`src/components/`** —— 里面混着三层，改之前先分清：
  - **通用件**（被 App 或多页用）：`Overlay` / `FluidTip` / `DistortionWaves` / `SelectionFlower`
  - **域组件**（跨页但只服务一件事）：`WorkPreview`
  - **页面私有**（只服务一个页面）：`LuckyPack` / `LuckyDiscCard` / `AlbumCoverTunnel` / `DotField` / `GalaxyLoadingBar` / `FolderSelector` / `icons`
    ⇒ 改这类只需跑那一页；**不要**因为它在 `components/` 就当成公共契约去改。
- **`src/views/<域>/`** —— 一页一个目录。页面私有的子组件、composable 留在本目录（例：`views/FileFinder/assistant/`），**不要**提到 `components/` 去。
- **同名文件**：全仓 14 个 `index.vue`。说"改 `index.vue`"必须带目录，否则等于没说。
