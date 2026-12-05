# file-finder 备忘（索引）

> 本文件是**索引**：细节一律写 `docs/`。**上限 ~9KB**（曾 18.7KB 被截断两次），新增内容先问「能不能只加一行」。
> 附录：`MEMORY-APPENDIX-2026-{10-03,10-04,10-05}.md`（§九/§十一/§十二 · §十三 · 探针细则/脱敏清单/长清单）。

## 一、最高优先级
**减少移动盘读写**，冲突时以此为准；涉及扫盘的方案必须附**读盘清单**。
「零读盘」= 读盘有代价（寻道/耗电/寿命）⇒ 尽可能少读，**不是"绝对禁止写盘"**。

## 二、协作（他 ADHD + 阅读障碍）
- 正文 **≤10 行** + 优先**一张图** + 需他的动作一行；过程/根因/数据落 `docs/`
- 问「还有哪些没做」→ **只给剩余清单**，不复盘
- 问「X 能不能/有没有/怎么用」= **认知需求**（讲机制 + 给可自跑实验），结尾**不许**加"要我执行吗"
- ⚠️ **不许拿"确认"当严谨**：他**转述的事实**与**做出的裁决**直接采信；**只有我自己的技术主张才需探针证明**
- 有**成本梯度**先摆**成本阶梯**让他选
- 改主进程 ⇒ 重启 dev；改扫描逻辑 ⇒ 按 ↻ 重建缓存
- ⚠️ **UI 验证先让他 30 秒目视**，别动不动搭无头探针（10-21 被叫停）。探针只在「静态全对、症状仍在」时用一次

## 三、铁律
0. **subagent 的「结论」不采信，只采信它指出的位置**；压缩/二进制格式**先看真实结构**
0.1 **「零引用」≠「该删」**：先问「当初为什么留着」；**判据必须用对字段**；**`文件:行号` 一律实测核过**
0.2 **不许说"这版是终版"**；说"已穷尽"前先问：是我设计的验证，还是只复现了别人的命令？
1. **特性默认神圣**：他声明过的便捷设计不动；真有问题才**提交讨论**，通过才改
2. 其余问题：多视角交叉验证 + 确认没理解错 → **用正确的方式修，不许打补丁**（判据=同类场景会不会复发），**必须标证据等级**（静态/推理/实测）
3. `grep` 计数不能证"运行时渲染出一份"；反向也成立（`import.meta.glob`）⇒ 查死代码看**入口有没有人调**
4. ⚠️ 判「某机制有没有用」必须**同查生产者 + 消费者**。11-07 已删 `flexible.ts`（前提消失、`rem` 零消费）
5. 不在 `n-space` 放**会增减**的子元素 ⇒ 用裸 flex `.hstack`
6. 缓存层**永不自动删**；`wire()` 唯一出口；`CACHE_VERSION=2` 非必要不升；`CACHE_KEY`/`CACHE_IV` **永不可改**
7. **脱敏仓库**：入库文本不许出现真实番号/演员名/作品名/真机目录名/盘序列号/用户名。⚠️ 最易漏**探针输出文件** ⇒ 改探针别打绝对路径。提交前扫三样 + `git status --porcelain -uall`

## 四、文档索引
- ⚠️ **`docs/` 结论可能是错的**（含标"真根因"的）⇒ 引用前问「有没有被后来的实测推翻过」。**权威 = `VERDICT-2026-10-03.md`（第四版）**
- **开工先读**：`PROJECT-MEMO-2026-09-24.md` · `DESIGN-CONVERGED-2026-09-24.md` §六 · `UX-DESIGN-INPUT-2026-09-24.md`（**§二事实不许推翻／§四神圣清单**）
- **没有 UI 组件测试**（`tests/` 有 **22 文件 / 110 用例**，全是纯逻辑；`src/` 下测试文件 0 个，`.vue` 零覆盖） ⇒ 验证三件套：`typecheck` 0 error + `docs/probes/` 只读探针 + 真机目视（**别写 TDD 式假测试**）；证据**必须 `.txt`**；`@media (max-width)` 看 viewport ⇒ 须 `win.setSize()`

## 五、当前状态

### ⚠️ 11-30 抓取节奏：**像人 > 跑完**
补资料（javdb）跑 60 多部后**账号被站点停用 24 小时**，原文「browsing far faster than a normal user,
identified as abnormal data scraping」。现约 15s/请求 + 每部再停 8s + ±30% 抖动（`queue.ts` 的
`HOST_GAP_OVERRIDE`、`grab.ts` 每部停顿）。**别再为跑快往回调**：封一次 = 24 小时，比慢十倍都亏。
恢复后单批 ≤30 部。全过程与待办（熔断/`skipped:blocked`/被拦留快照）→ `docs/probes/javdb-gate/PROGRESS.md`。

### ⚠️ 11-28 接手必读 → `docs/HANDOFF-2026-11-28.md`
库 116 部八字段齐（javbus 106 + javdb 10）。下一步：类型归一 → 详情浮层 → 筛选条。**javbus 规则曾是 4 字段老版本（PRESET 已 10 字段）**、`a.genre` 与 `.movie-information` 双失效 —— 别再把"抓不全"当站的问题。

### ⚠️ 11-30 分支收口：**只剩 master**
`feat/vertical-workbench` 与 `feat/site-action-v2` 已合进 master（`941df00`，双亲合并），两条分支已删、本地只有 master。合并要点：`grab.ts` 主路径接的是 `prepareRun + runFlows`（卡口生效），javdb 两步解析保留并覆盖计划起点；`prepareRun.extractScript` **必须**走 `buildRuleScript`（否则 javdb 的 `rule.script` 被字段选择器顶掉、字段全空）。验证：typecheck 0 / 单测 83 / 卡口探针 16。⚠️ 同步状态以 `git rev-list origin/master..master` 为准（12-04 实测 **0**；旧记的「落后 40 提交」已失效）。

### ⚠️ 11-27 产品转向（已拍，最高优先）
- **界面中心 = 库 + 待补清单**；规则编辑器沉「高级设置 → 数据源」（gates 保、flows 只留数据结构、接管窗保）
- **库的故乡 = 原 `feat/vertical-workbench`（现已在 master）**：`library.sqlite` 有 `works` / `work_locations` / `actors`（含 gender）/ `actor_aliases` / `work_tags`，外加演员页、详情浮层、library REST
- **v2 已并入**（卡口 + 接管窗），见上面「11-30 分支收口」；不要再按"两条分支"找代码
- **唯一增量 = 待补清单**（有卡无记录 / 有记录无封面 / 演员未归并）
- 转库**不解决**"站点改版要改脚本"；只让抓取失败不再致命。`library.sqlite` 在 `~/.file-finder/`（C 盘）⇒ 零新增读盘
- 参照拆解 `docs/ANALYSIS-REFERENCE-PRODUCTS-2026-11-27.md` · 讨论交接 `docs/HANDOFF-2026-11-27.md`

### ⚠️ 11-27 站内动作 v2（已合入 master，`941df00`）
P0–P3 落地（`e7749da`/`809e697`/`2401a21`），typecheck 0、探针 16/16；**P0 已真机验，P2/P3 未验**（合并后仍未真机验过撞墙自动/人工过闸）。

### 其余（按时间倒序，细节见 docs）
- **12-02 演员墙移出/恢复双向**：判据只一份 `ON_WALL_SQL`（`gender!='male' AND wall_hidden=0`），已移出 = 它的 `NOT()`；`onWall` 由服务端算，前端禁止自拼。恢复男演员会一并退回 gender='unknown'（否则白点）。第三页签「已移出」+ 女/男过滤。`DESIGN-ACTOR-WALL-HIDE-2026-12-02.md`
- **11-10 扫描三入口**：刷新（当前层真读＝↻/F5）· 更新读取（原补全）· 重新读取（原重读）。信号＝目录自己 mtime；**当前层永远逐条比对**（mtime 探不到「copy 覆盖同名」）；深层才近似，没变的层靠 `probeLayers.dirs` 带回子目录名单。⚠️ `getDisks` 默认读启动缓存 ⇒ 拔插后静默盲读；`missing` 与 `offline` 分开。`DESIGN-SCAN-MODES-2026-11-10.md`
- **11-10 抽帧当封面**（`feat/cover-frame`）：`FrameRow extends GrabRow` 同走 `/assistant/apply`；卡键唯一真相源 `assistant/cardKey.ts`；阶梯 `assistant/frameMath.ts`；帧缓存 `~/.file-finder/frames/<serial>/<key16>_..{nonce}.jpg`（**nonce 必变**）。⚠️ 盘点必须 `maxDocs:Infinity`（默认 3000 截断会误删）；`kind:'cover'` ⇒ `ORPHAN_MIN_AGE=24h` 挡。`DESIGN-COVER-FRAME-2026-11-10.md`
- **11-10 双向导航**（已并 master）：数组+游标 `useNavStack.ts`，`goStep(±1)`。⚠️ 模板不解包 `nav.canBack` ⇒ 只读顶层 ref；⚠️ 快照要 `shown` 守卫。`DESIGN-NAV-FORWARD-2026-11-10.md`
- **11-10 启动画面**：preload 覆盖层 = 桌面 logo 组装，点缀色 `#049EFF`。判据：**纯色底+居中 logo+动效只作用在 logo 本身**。⚠️ 画布色 `#0e0e0e`/`#f1f2f3` 共 **5 个落点**（useTheme/tokens/preload/index.html/main）一起改；⚠️ 全屏入场只向上/左位移（向下溢出 ⇒ 滚动条闪）
- **11-10 换屏过滤闪一下已修**：词与数据**同拍写**，唯一落点 `useScreenData.commit()`。`FIX-FILTER-FLASH-ON-NAV-2026-11-10.md`
- **galaxy 进度层**（铺满 `.nav-zone`；顶部 `n-loading-bar` 只加 `visibility:hidden`，⚠️ **不能 display:none／height:0**，rect 归零读不到进度）：每帧读 naive rect.width，**不接管进度**。判据：**空格 + 明暗不一 + 左稀右密**；光晕三层且亮心偏白。`FIX-LOADING-BAR-GALAXY-2026-11-08.md`
- **面包屑换层零位移**（`FIX-CRUMB-MOTION-2026-11-08.md`，**改头部件必读**）：角标槽 `.nav-zone` 常驻 48px；退场抄 rect 钉 absolute 线性淡出；`.scan-bar` 用 `grid-template-rows: minmax(0,1fr)↔minmax(0,0fr)`；一拍 **2026-12-01 起 10ms（近即时；曲线仍是 cubic-bezier(0.19,1,0.22,1)，派生拍 exit/fade-in 按比例自动跟缩）**；目录脸 `transform: scale(.7↔1)`；网格换内容只动 opacity（`gridDissolve.ts`）；帧级探针用 `nextTick` 读 computed（rAF 丢帧）；**禁止 CSS `scroll-behavior:smooth`**。⚠️ 11-10 取消段数折叠 ⇒ 全显 + CSS 逐段省略（`DESIGN-CRUMB-NO-FOLD-2026-11-10.md`）
- **11-08 顶栏**：44px 单行三段，全 28×28；搜索 28 图标⇄220 输入。⚠️ **Less `.is-open &` 编译成祖先顺序反、静默失效**，修饰类另起全路径规则；⚠️ 槽上 hover 只用 `--ff-ctl-on`。`DESIGN-HEADER-UPGRADE-2026-11-08.md`
- **10-29 网格密度三档**（6/8/12）：唯一真相源 `FileFinder/density.ts` → `--ff-grid-cols`；列数精确 = N；切档**必须**失效 `useGridCursor` 行缓存。`DESIGN-GRID-DENSITY-2026-10-29.md`
- **10-22 补/换封面暂停·终止**：`jobs.ts` Gate + pause/resume/reopen。`FIX-COVER-PAUSE-2026-10-22.md`
- **10-22 webp/视频裂图**：打包版 `@ffmpeg-installer` 在 asar 内 ⇒ ENOENT；`thumbnail.ts` 加 `realBin()` + `asarUnpack`。旧失败条目要按 ↻ 才重扫。`FIX-WEBP-VIDEO-COVER-2026-10-22.md`
- **Q1 增量对账**：`server/index.ts` 9 处 ~25 行，闸门只在 `readFolder`
- **唯一真缺口 = 全局搜索**：`data[].name` 全在内存 ⇒ 纯前端可搜、零读盘（**只下发投影**）
- 根目录 `searchCache.db` = 主人主动备份 ⇒ 保留；真库 `%USERPROFILE%\.file-finder\`。基线 `5 盘 · 218 记录 · 1471 条目`。视频扩展名唯一真相源 `server/videoExt.ts`（改要同步 `index.vue` 的 `VIDEO_EXT_RE` + 重启 dev）
- **10-05 规则编辑器**：三段式 + 占位符管道 `urlTemplate.ts` + 点选 + 录一遍。`IMPLEMENT-RULE-BUILDER-P3.2-2026-10-05.md`
- **待重启 dev 目视**：底部状态条挂卸 · 网格密度切档 · 文件夹 size · 预览抢点击 · 盘条 chip · 预览层排版 · 离线看大图 · zip 还原 · exe 图标
- `.toolbar{flex-wrap:nowrap}` + `.header-bar .n-input{width:200px}` **两条不许删**

## 六、待他动作
真机回归导航 · PRD §15/§16 真机自测 · 目视验收离线只读层 · **拍板是否今天合线**。
**打包**：关掉运行中的 app 再 `npm run build`（旧 exe 里 ffmpeg 起不来），再对没封面的目录按 **↻**。❌ 不再待办 `npm install`。

## 七、暂缓
视觉去重/以图搜图**砍掉**；盘舰队看板、常驻增量索引**短期不做**；avbook 式全站爬取、自写映射表**不做**（转向后走「导入现成表」）。

## 八、管理助手（active，只做 JAV）
- **11-23 补封面四修**：卡级 **45s 超时 = abort + `Promise.race` 双保险**（⚠️ 只写 deadline 数字 = 检查点式，一次长 await 就撑到 70s）· **暂停 = 立刻中断在飞**（⚠️ 别再被 11-08「在飞的不掐断」旧裁决带偏；被打断条目归还队首，终止才不归还）· WAF 4s 快放弃（⚠️ **不做整站熔断**）· `did-fail-load` 致命码立即返回 · ffmpeg/ffprobe/转码全接 signal · `toJpeg` 移进并发槽。`FIX-COVER-BUDGET-PAUSE-2026-11-23.md`
- **11-10 两铁律**：「命中」= 能下载且能解码成真 JPEG（`coverImage.ts` 的 `getVerifiedCover()` 唯一判据）；`runApply` **封面落盘成功后才搬视频**。`FIX-COVER-FALSE-HIT-2026-11-10.md`
- 隐藏 BrowserWindow 抓取（不引 puppeteer/cheerio）；规则=JSON 候选链；接口 `/assistant/*`；UI=全屏 `n-modal`；apply 后**必须 `removeCache`**；`tmp→rename` 原子写 + `apply.log`
- `cf_clearance` 绑 IP+UA+TLS ⇒ **不能**走 Node `fetch`，全程 Chromium 网络栈
- `avatar.jpg`/`cover.jpg` 是**保留名，助手永不写**。降级链：番号→站点封面；认不出→视频抽帧；都不行→手动 URL。**禁止**对"认不出"自动乱搜
- `parseTitle` = 有序候选链（FC2 排前；连写无分隔**不识别**；空格不算分隔符）：`FIX-PARSE-TITLE-COVERAGE-2026-10-22.md`
- ⚠️ `route()` 精确匹配 pathname ⇒ 任务 id 走 `?id=`；⚠️ 隐藏窗使 `window-all-closed` 永不触发 ⇒ 加 `win.on('closed')`
- 站点：freejavbt / javwine / javbus / javdock / onejav / javtext.net，均无账号
- 数据 `~/.file-finder/`：`assistant/rules.json`（明文真相源，删了回落 PRESET）、`cover-backup/<serial>/`（无自动回滚入口）、`assistant-hits.jsonl`、`apply.log`、`library.sqlite`

## 九、实测事实（错了会误导）· 全文 → appendix-10-03 §九
**图片**：缩略图 384/q78、大图长边 2048/q82；`t-<sig>`/`p-<sig>` 同源两尺寸（`sig` 锚在缩略图字节），`/preview` 懒生成幂等 ⇒ 点一次后 0 读盘；加密于 `~/.file-finder/bin/`；**离线/视频大图 = 有没有 `p-*`**。
**常被引用**：**Windows 目录 size 恒 0** ⇒ 唯一不读盘路 = 缓存子树求和 · 本机无 SVG 光栅化器 ⇒ 用无头 Electron。（「网格一行 6 个」已过期，见密度三档）

## 十、五条硬约束（他原话）
1. **不加「操作」列** —— 打开固定为**双击**
2. **不要读盘** —— 统计必须纯内存汇总
3. **尽量不加扫盘功能**，若有**必须主动告诉他**（每轮附读盘清单）
4. 交付前自查：**自洽／有没有误解／有没有把握**（未实测必须标出）
5. **不允许手动输入/编辑路径**（2026-09-30）—— 路径只能由"点击/选择"产生

## 十一、已验证写法 · 全文 → appendix-10-03 §十一
`render()` 节点 `<style scoped>` 匹配不到 ⇒ 不带 scoped + 外层前缀 · 并发用**请求序号**不用 `if(loading)` · 改下发逻辑先找**唯一出口** · ⚠️ **同一件事有多条路径时必须共用一份实现** · **覆盖 naive-ui 主题变量必须 `!important`** · **自绘元素别用 `--color-*`（项目根本没定义）**：用 `#a1a1a1`/`#dbdbdb`/`#f6f7f9` 或继承 `--n-*` · 改 naive-ui 定位属性连带清 `transform` · teleport 出的 DOM 非 scoped + 多一层祖先前缀 · 布局坑见 `docs/LAYOUT-GOTCHAS.md`

## 十二、两条自检问句 · 全文 → appendix-10-03 §十二
1. **判据落在"事实"还是"快照"上？**（`path.startsWith('#')` 曾导致盘插回也打不开）
2. **尺寸/行数是常量还是用户数据的函数？** 无界内容包 `flex-wrap` ⇒ 高度成数据函数 ⇒ `nowrap`+`min-width:0`+折叠

## 十三、注释与文件规模纪律 · 全文 → appendix-10-04
只留**判据/陷阱**（1~3 行）；实测数据表搬 `docs/`；推理过程删。
⚠️ `index.vue` 曾 2304 行、注释 37.5% ⇒ **改完自己量**，超 30% 自己提。
⚠️ **模块化**（他明确要求）：纯逻辑抽 `.ts`，UI 按职责拆子组件；**单个新文件 ≤ ~250 行**；别过度拆，**职责单一**才是目的。
