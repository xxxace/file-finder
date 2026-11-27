# FileFinder 产品定位拍板与架构清障设计方案

> 日期：2026-11-27
> 状态：已通过实现视角评审，待确认定稿

---

## 1. 设计意图与拍板背景

FileFinder 当前在**核心引擎层**已经具备较好的通用基础（冷盘缓存索引、离线只读锚点、Chromium 隐藏窗抓取、动作录制、有界并发队列与长任务状态机），但在**产品默认值、目录语义模型、以及管理助手业务层**之间长期存在“通用盘浏览器 vs 私人垂直影音工具”的定位撕裂，以及多处会直接卡死未来演进（影片详细信息、以片推人、未来外挂字幕）的结构性耦合。

本次设计拍板的核心目标：
1. **停止内耗于“全品类通用插件平台”包袱**：正式确立 FileFinder 当前阶段的垂直定位，并把 4 项遗留开关/规则一次性拍板收口。
2. **在不推翻冷盘物理约定、不强制迁盘的前提下，肃清内部模型与管道分裂**：修掉会破坏未来字幕/资料扩展的“假 `image` 目录折叠”和“单柱死锁”，把两套平行的助手烟囱收编成清晰的四层架构。
3. **落成统一 SQLite 领域库与融合视图**：用独立 SQLite 领域库承载匹配成功的影片详情、演员实体、别名映射与抓取命中缓存；在前端新开「演员」一级页承接人物聚合与别名治理，同时将影片资料展示与手动分配演员能力直接融入「预览图」体验整改，不单开冗余的影片库页面。

---

## 2. 产品定位与四项决策拍板

### 2.1 产品定位
- **当前阶段定位**：**面向个人使用的垂直离线影音整理与收藏工作台**（强主张、小众精品化路线）。
- **演进策略**：先按垂直方案落地（方案 A），同时通过严守四层职责边界保持代码洁净，使未来若需扩展普通电影/剧集整理或切换整理策略（方案 B）时只需替换识别器或切换落盘策略开关，无需推倒重做底座。

### 2.2 四项具体处理结论
| 决策项 | 涉及位置 | 拍板结论 | 处理说明 |
|---|---|---|---|
| `PRESET_RULES` 成人站点 | `electron/server/assistant/rules.ts` | **保留** | 保留现有 5 个预置成人站点（`javbus` 默认启用，其余 4 个保持 `enabled: false` 待按站校准后启用），不剥离、不洗白。 |
| 番号匹配 | `electron/server/assistant/match.ts` | **保留为主力** | 保留 `parseTitle` 的 4 条高精度番号正则（FC2 / 通用字母-数字 / 带单字母前缀 / 6 位日期型），坚持“宁可漏不错抓”；在架构上将其封装为默认识别策略，为未来扩展普通电影留口。 |
| 主名全大写与建夹包裹 | `electron/server/assistant/apply.ts` | **保留** | 裸视频写入封面时保持新建 `<规范名>` 目录、全部分卷 rename 移入、视频主名英文转大写、写 `<目录名>.jpg` 的强整理规则；在架构上收拢为“整理策略配置”而非写死在写盘流里。 |
| `SelectionFlower` 彩蛋开关 | `src/components/SelectionFlower/pref.ts` | **保持默认开启** | `bloomPrefs.on` 默认维持 `true`，通用设置页继续保留“文字选区开花”即时开关。 |

---

## 3. 目标、非目标与反目标

### 目标（Goals）
1. **磁盘约定自洽且零迁盘**：保留并明确硬盘上的 `avatar.*`、`cover.*`、`<片名>.*` 物理命名语义；存量移动硬盘无需重整理，插上即正确识别。
2. **消除目录折叠的模型伪装**：作品包不再以 `type: 'image'` 伪装，确保未来向作品目录内加入同目录 `.srt/.ass` 外挂字幕时不破坏直接播放、也不打散作品卡片。
3. **清掉平行烟囱**：废除绕开规则引擎与统一队列的独立头像爬虫及独立下载/备份链路，让所有资产获取与写盘共享统一底座。
4. **结构化资料统一入独立 SQLite**：仅将识别出番号且成功匹配信息的影片及由其反推的演员实体、别名映射与抓取记录存入 `library.sqlite`，并与 `.ffbak` 备份恢复体系打通。
5. **以片推人 + 预览融合**：新设「演员」一级页；将影片资料查看、编辑与缺失演员手动分配融入现有的预览图体验整改。

### 非目标（Non-Goals）
- **不建造跨品类通用插件平台**：本阶段不为音乐、文档、漫画等非视频/非媒体场景抽象通用插件生态或插件安装规范。
- **暂不实现字幕抓取与下载流水线**：字幕数据源与匹配下载流程留待后续独立确认；本次只保证扫盘与播放模型提前兼容同目录下的外挂字幕文件（不设 `subs/` 子目录隔离）。
- **不做“封面/头像仅存本机数据库、不落视频目录”**：物理封面与头像图继续随硬盘目录落盘，避免产生“库内图 vs 盘上图”的双真相源分裂及脱离本机库后硬盘无脸的问题。
- **不实时爬取第三方女优别名百科站**：不把稳定性绑在外部 wiki/百科站的反爬与改版上。
- **不将未匹配或无番号文件自动写入资料库**：常规扫盘不向 `library.sqlite` 写入；无番号或站点未匹配到信息的影片一律不入 `library.sqlite`。
- **不单独新建“影视资料库”一级导航页**：影视资料依托现有预览图组件整改承接。

### 反目标（Anti-Goals）
- 禁止继续用 `files.length === 1` 赌一个文件夹是否只有一部可播视频。
- 禁止以抓取到的演员人名字符串直接作为数据库演员主键。
- 禁止“换封面”动作触发或覆盖影片文字资料的重新抓取。
- 禁止在采集运行时层（`siteFetch` / `siteActions` / `queue` / `jobs`）中引入番号、封面、演员等业务语义。

---

## 4. 关键架构抉择与权衡记录

### 4.1 为什么不把“资料库数据”塞进现有的 `cache.sqlite`？
- 现有 `electron/server/nedb.ts` 使用 Node 内置 `node:sqlite` 维护 `cache.sqlite`（仅含 `cache_entries` 扫盘缓存，具备“可清空重建、可用 `.ffbak` 整库覆盖还原”的易失缓存属性）。
- 影片资料、演员档案、手动合并的别名映射与手动分配的演员关系属于**长期高价值的用户策展资产**（同 `playlists.json` / `rules.json` 一类），不能因用户重建某块盘的目录扫描缓存而丢失。
- **结论**：沿用同款零依赖的 `node:sqlite` 驱动，在数据目录下新建独立的 **`library.sqlite`** 承载全部领域表，并将其纳入 `.ffbak` 备份与增量合并范围。常规扫盘与 `cache.sqlite` 保持零耦合。

### 4.2 为什么坚持“物理封面落盘 + 结构化资料入库”？
- **物理封面/头像落盘**：移动硬盘在脱离本机数据库、重装系统、或直接在系统资源管理器中查看时，依然能靠自身文件夹里的封面/头像图保持结构完整自洽。
- **结构化资料入 `library.sqlite`**：避免在移动硬盘各目录散落 `.nfo` 文件造成频繁写盘与跨盘检索困难；拔盘离线时也可毫秒级按演员跨盘聚合浏览。

---

## 5. 架构设计正文

### 5.1 磁盘物理约定与目录分类模型

移动硬盘上的物理文件名约定**保持并进一步明确边界**，读写分工如下：

| 目录角色 | 磁盘物理依据（读时兼容） | 新写入规范 | 内部节点模型 | 交互行为 |
|---|---|---|---|---|
| **作品包** (`work`) | 目录内**不含任何下级子目录**，且含主视频（`VIDEO_EXT`），同时满足：<br>1. 有 `<目录名>.{jpg,jpeg,png,webp}`；或<br>2. 有非 `avatar.*` 的图片（含历史单视频下的 `cover.*` 或首图） | `<作品目录>/<目录名>.jpg` + 主视频文件（主名英文大写）+ 同目录字幕（如有） | `type: 'work'`<br>`isDirectory: false` | 网格渲染作品封面；主视频数为 1 时回车/双击直接播放主视频；主视频数 `> 1` 时弹视频选择列表；单击封面开预览（含影片资料）。 |
| **人物 / 演员目录** (`person`) | 目录内存在 `avatar.{jpg,webp}`，且未折叠为单部作品包 | `<演员目录>/avatar.jpg` | `type: 'folder'`<br>`folderRole: 'person'` | 网格渲染头像样式；回车/双击下钻进入查看作品。 |
| **普通分类 / 合集目录** (`category`) | 含 `cover.{jpg,webp}` 或含多部不同作品/子目录/纯图套图的常规目录 | 保留原有 `cover.jpg`（若有） | `type: 'folder'`<br>`folderRole: 'category'` | 网格渲染普通目录（可带封面）；回车/双击下钻。 |

**核心修复与边界规则（解决现有 `handleCover` 与 `openDecision` 隐患）**：
1. **消除纯图片目录误折叠 Bug**：扫盘收敛为 `type: 'work'` 的必要条件是**目录内必须至少有 1 个主视频文件（`VIDEO_EXT`）**。例如 `H:/写真/某套图/` 内只有 `001.jpg, 002.jpg, 003.jpg` 时，**不再**折叠为假图片卡片，保持正常 `type: 'folder'` 可下钻看图。
2. **`[设计决策]` 子目录检查顺序与 `cover.*` / 多视频歧义消解**：
   - **子目录闸门永远排在最前（零例外）**：无论目录内是否存在 `<目录名>.jpg`，只要包含**任何下级子目录**，一律保持 `type: 'folder'`，防止 `合集/合集.jpg` + 下级子目录被错误折叠而吞掉全部子文件夹。
   - **字幕与视频同目录放置**：外挂字幕直接与视频放在同一目录层级（不建 `subs/` 子文件夹，确保 PotPlayer / MPV 等播放器双击播片时自动加载同目录同名/匹配字幕）。
   - **多视频与 `cover.*` 判据**：当目录不含子目录、包含 `cover.{jpg,webp}`（或任意非 `<目录名>` 图片）且存在多个主视频时，仅当**仅 1 个主视频**或**全部主视频经 `WorkIdentityResolver` 归并到同一 `workKey`**（如 `SSIS-001-CD1.mp4` + `SSIS-001-CD2.mp4`）时才折叠为 `work`；若存在多部不同作品的散片（如 `精选集/cover.jpg` + `SSIS-001.mp4` + `IPX-002.mp4`），保持 `folder` (`category`)，不吞并多部作品。
3. **兼容同目录字幕文件与主视频播放判定**：
   - 将文件扩展名按职能划分为：`VIDEO_EXT`（主媒体）、`SUBTITLE_EXT`（`.srt/.ass/.ssa/.vtt/.sub/.idx/.sup`）、`IMAGE_EXT`、`OTHER`；
   - **`openDecision` 改判主视频数量而非 `files.length`**：从 `files` 中按 `VIDEO_EXT` 过滤主视频列表 `videos`。`videos.length <= 1` 时直接打开主视频（无视频则回退原兜底），`videos.length > 1` 才触发 `pick-from-list`（弹出选集列表中也优先展示视频文件，排除 `.srt/.ass` 等字幕附属文件干扰）。
4. **`[设计决策]` 折叠后 `FileInfo.name` 与统一 `thumb` 字段**：
   - `FileInfo` 与 `WiredFileInfo` 统一只下发单一视觉图片字段 **`thumb`**（目录不再另起别名字段 `avatar`），由 `type`（`'work' | 'folder' | 'image' | 'video' | 'file'`）与 `folderRole`（`'person' | 'category'`）决定前端卡片与预览的展示形态。
   - 折叠为 `work` 时，`FileInfo.name` 与 `ext` **保留封面图片自己的文件名**（以维持 `fileNameOf` / `fullPathOf` 指向真实图片源供 `/preview` 升级与重命名使用）；若封面为 `cover.*` 或数字首图等通用名，界面层可优先显示关联的 `works.title` 或目录末段名。
   - **存量数据向后兼容**：读取历史 `cache.sqlite` BLOB 与旧 `playlists.json` 时，若遇到旧记录 `type === 'image' && files?.length > 0`，兼容函数将其等价视作 `work`（且按 `VIDEO_EXT` 计数主视频）；`cacheCodec.ts` 保持对 `SlimFileInfo` 可选新字段 `r`（`folderRole`）的向后兼容解码；目录重扫后自动写回新结构。
   - **跨模块同源字典收口**：将 `dirCover.ts` 的保留名与 `nedb.ts` 中的 `GENERIC_COVER_NAMES` 统一口径导出引用；`collectTunnelCovers`（3D 漫游 / 手气不错）改为显式收集 `type === 'work' || type === 'image'`，不再依赖 `!isDirectory && type !== 'folder'` 的间接排除。

---

### 5.2 四层助手架构重划（防止业务分裂与演进卡死）

将 `electron/server/assistant/` 收口为职责严格单向依赖的四层：

```text
[ 界面 / API 路由 ]
        ↓
[ L4 · 本地扫描与整理策略层 ]   scan / apply / organizePolicy / backup / cache & playlist sync
        ↓
[ L3 · 资产数据源与规则引擎层 ] rules / grab / sourceProviders (SiteRule + GfriendsAdapter) / frameProvider
        ↓
[ L2 · 身份识别与文本归一层 ]   identity (parseTitle + 未来策略槽) / textNormalize (唯一汉字映射与清洗)
        ↓
[ L1 · 采集运行时与任务调度层 ] siteFetch / siteActions / queue / jobs / mediaVerify (零业务词)
```

各层职责与清理动作：
1. **L1 · 采集运行时与任务调度层（零业务词）**
   - `siteFetch.ts`、`siteActions.ts`、`queue.ts`、`jobs.ts`、`coverImage.ts` 保持并收紧为纯通道能力；
   - **删除重复通道**：废除 `javbus.ts` 私有 `fetchJavBusHtml`（自调 `net.request`）与 `avatarApply.ts` 私有 `downloadBuffer` / `CONCURRENCY=8` 下载循环，所有联网抓页、图片下载、JPEG 转码验证统一经 `siteFetch` / `queue` / `coverImage` 出网。
2. **L2 · 身份识别与文本归一层**
   - 保留 `match.ts` 的 `parseTitle` 作为默认严格番号识别器，但收敛为可插拔的 `WorkIdentityResolver` 契约（输入文件名/目录名，输出 `{ workKey, displayQuery, part?, confident }`）；未来向方案 B 演进时只需新增“通用影视文件名清洗识别器”，无需触碰上层。
   - 新增唯一共享的 **`textNormalize.ts`**：合并并删掉 `gfriends.ts` 与 `javbus.ts` 内两份重复的 `KANJI_MAP`，收口 `normalizeActorName`、`cleanActorFolderName`、`toKanjiVariants`，并合并 `scan.ts` 与 `avatarScan.ts` 中复制粘贴的 `relOfPath`。
3. **L3 · 资产数据源与规则引擎层**
   - **升级 `SiteRule.fields` 与成功判据（锁定采集字段清单）**：
     本次明确锁定采集与落库的 **10 项标准影片字段契约**，规则编辑器、抽取脚本、`library.sqlite` 与预览详情卡统一对齐这 10 项（外加 `work_key` 由 L2 识别器生成）：
     | 字段名 | 类型 | 含义 | 是否必填 / 停止判据 |
     |---|---|---|---|
     | `cover` | `string` (URL) | 影片封面图 | `cover` 模式必填；命中且通过真图解码即满足 |
     | `title` | `string` | 影片完整标题 | `metadata` 模式核心字段（需 `title` + 至少 1 项以下详情） |
     | `actors` | `Array<{ name: string; link?: string }>` | 演员表（成对抓取名字与站内链接） | 可选（素人物/FC2 允许为空）；`[设计决策]` 同节点配 `attr: 'text'` + `linkAttr: 'href'`，兼容旧 `actress` / `actressLink` |
     | `releaseDate` | `string` | 发行日期（归一化 `YYYY-MM-DD`） | 可选 |
     | `duration` | `string` | 片长（如 `120分钟`） | 可选 |
     | `director` | `string` | 导演 | 可选 |
     | `studio` | `string` | 制作商 / 发行片商 | 可选 |
     | `series` | `string` | 所属系列 | 可选 |
     | `tags` | `string[]` | 类别 / 标签列表 | 可选 |
     | `summary` | `string` | 影片简介 / 剧情梗概 | 可选（部分站点无此项允许留空） |
     - `[设计决策]` **按任务能力定义完成与停止判据（解除 `!!f.cover` 单柱死锁）**：为 `SiteRule` 增加 `capabilities: Array<'cover' | 'metadata' | 'actor-avatar'>`（缺省向后兼容为 `['cover', 'metadata']`）：
       - `cover` 模式：`isReady` 与命中判据为“抓到有效封面”；
       - `metadata` 模式：`isReady` 与命中判据为“抓到 `title` 且至少 1 项有效详情字段（`actors` / `releaseDate` / `duration` / `director` / `studio` / `series` / `tags` / `summary`）”，避免素人物/FC2 因页面天然无 `actors` 或 `series` 而把全部备用站点轮询耗尽；
       - 联合模式（补封面顺带采集资料）：命中有效封面即满足主目标，同时顺带落库本次页内已抓到的全套 10 项字段；若封面已命中但详情为空，支持后续由主动「补全影片资料」按 `meta_updated_at IS NULL` 补抓。
   - **`[设计决策]` 把“人物头像源”收编进数据源体系（取代 `javbus.ts`）**：
     - Gfriends 离线 `.zst` 索引保留为内置 `GfriendsSourceAdapter`（本地高频字典源，多镜像回退）；
     - 废除 `javbus.ts` 硬编码正则爬虫。为支持演员头像检索，`SiteRule` 针对 `actor-avatar` 能力支持两种模式：① 当已有明确 `actor_site_refs` 链接时直接请求演员主页提取头像；② 搜索列表匹配模式（配置搜索地址 `{q}` 模板、列表项容器选择器及项内 `name` / `avatar` / `link` 子选择器，并用 `textNormalize` 按日文汉字变体做精确/包含匹配）；并在 `PRESET_RULES` 中内置预置 `javbus` 演员头像规则，保证重构后 `AssistantAvatarModal` 能力不退化。
   - **明确分离 `FrameProvider` 与 `GrabRow`**：本地抽帧仍作为封面降级来源进入写盘队列，但用明确的封面来源联合类型（`source: { kind: 'remote'; url: string } | { kind: 'frame'; frameFile: string }`）替代原来硬贴在 `GrabRow` 上的布尔补丁。
4. **L4 · 本地扫描与整理策略层**
   - **严格划分扫描与写入触发边界**：
     - **补封面**（扫缺封面且识别出番号的目标）：抓取命中后写盘落封面，并**顺带将本次命中站点的影片资料与演员关系写入 `library.sqlite`**；
     - **主动补录影片资料**（由用户显式触发）：扫描**已识别出番号**的本地作品包/视频，筛出在 `library.sqlite` 中尚未录入或 `meta_updated_at IS NULL` 的条目，抓站并落库（不改动盘上已有封面与文件名）；
     - **换封面**（`collectFaces`）：**绝不触发资料抓取或覆盖 `library.sqlite` 里的影片文字资料/演员关系**，只负责替换物理封面图与更新 `cache.sqlite` 的图片 `sig`。
   - **整理动作策略化（为未来向 B 演进留接口）**：将 `apply.ts` 的落盘动作显式收口到 `OrganizePolicy` 配置结构（`wrapFolder: boolean`、`uppercaseBasename: boolean`、`coverNaming: 'match-folder'`），当前阶段默认全按个人整理规则开启；未来演进方案 B 时只改配置来源即可，不拆主流程。
   - **收编写盘与备份**：`avatarApply.ts` 停止独立维护 `backups/<serial>/` 和独立写盘；目录头像（`avatar.jpg`）与作品封面（`<目录名>.jpg`）统一经同一套原子写、统一备份目录（`assistant/cover-backup/<serial>/`）、统一日志、统一缓存失效与 `syncPlaylistsAfterApply` 收藏夹同步逻辑落盘；若作品已在 `work_locations` 中建档，后续重命名或建夹移入时同步更新其 `work_locations.rel_path`。

---

### 5.3 统一 SQLite 领域库设计（`library.sqlite`）

使用 `node:sqlite` 在数据目录创建 `library.sqlite`（WAL 模式 + 串行事务封装），替代分散的 `assistant-hits.jsonl` 与 `javbus-actresses.json`：

```text
works (作品主表 —— 严格准入：仅识别出番号且成功匹配数据源信息的作品入库)
  ├── work_key TEXT PRIMARY KEY        -- 规范化作品标识（如 SSIS-001 / FC2-PPV-123456）
  ├── title TEXT                       -- 标题
  ├── release_date TEXT                -- 发行日期（YYYY-MM-DD）
  ├── duration TEXT                    -- 片长
  ├── director TEXT                    -- 导演
  ├── studio TEXT                      -- 制作商 / 片商
  ├── series TEXT                      -- 系列
  ├── tags_json TEXT                   -- 标签数组 JSON
  ├── summary TEXT                     -- 简介
  ├── meta_source TEXT                 -- 最后抓取来源站点 id
  ├── meta_updated_at INTEGER          -- 完整资料更新时间（旧封面命中迁移或仅抓封面缺详情时可为 NULL）
  └── created_at INTEGER

work_locations (跨盘物理位置映射，支持一作多盘/离线定位；仅记录已入 works 的作品)
  ├── serial TEXT NOT NULL             -- 盘序列号
  ├── rel_path TEXT NOT NULL           -- 作品目录相对路径；若为未建夹裸文件则存含文件名的完整相对路径
  ├── work_key TEXT NOT NULL           -- 关联 works.work_key
  ├── kind TEXT NOT NULL               -- 'work' | 'bare-file'
  ├── last_seen_at INTEGER
  └── PRIMARY KEY (serial, rel_path)

actors (演员实体表 —— 严禁用人名字符串当主键)
  ├── actor_id TEXT PRIMARY KEY        -- 稳定内部 UUID/ID
  ├── canonical_name TEXT NOT NULL     -- 主展示名（如 "河北彩花"）
  ├── avatar_url TEXT                  -- 最近确认的远端头像 URL（若有）
  ├── avatar_sig TEXT                  -- [设计决策] 缓存在 bin.sqlite 中的离线头像缩略图指纹
  ├── avatar_source TEXT               -- 'javbus' | 'gfriends' | 'manual' | 'disk'
  ├── bio_json TEXT                    -- 预留演员档案扩展字段（生日/身高/备注等）
  └── updated_at INTEGER

actor_aliases (别名归一与历史艺名映射表)
  ├── alias_norm TEXT PRIMARY KEY      -- 经 textNormalize 归一后的名字键
  ├── alias_raw TEXT NOT NULL          -- 原始展示写法（如 "河北彩伽"）
  ├── actor_id TEXT NOT NULL           -- 指向 actors.actor_id
  ├── source TEXT NOT NULL             -- 'seed' | 'scraped' | 'import' | 'manual'
  └── created_at INTEGER

actor_site_refs (站点演员外键锚点 —— 解决改名但站内主页 ID 不变)
  ├── site_id TEXT NOT NULL            -- 如 'javbus'
  ├── external_key TEXT NOT NULL       -- 归一化站内路径/ID，如 '/star/ok8'
  ├── actor_id TEXT NOT NULL
  └── PRIMARY KEY (site_id, external_key)

work_actors (作品 ↔ 演员多对多关联)
  ├── work_key TEXT NOT NULL
  ├── actor_id TEXT NOT NULL
  ├── role_order INTEGER NOT NULL DEFAULT 0
  ├── source TEXT NOT NULL             -- 'scraped' | 'folder' | 'manual'
  └── PRIMARY KEY (work_key, actor_id)

scrape_hits (原 assistant-hits.jsonl 收编，支持按资源类型与墓碑记录)
  ├── work_key TEXT NOT NULL
  ├── field_kind TEXT NOT NULL DEFAULT 'cover'  -- 'cover' | 'metadata'
  ├── hit_site TEXT NOT NULL
  ├── cover_url TEXT
  ├── payload_json TEXT                -- 完整抓回的字段快照
  ├── tombstone INTEGER NOT NULL DEFAULT 0
  ├── updated_at INTEGER
  └── PRIMARY KEY (work_key, field_kind)
```

**迁移、图片引用与备份集成**：
- **一次性平滑迁移（`[设计决策]`）**：
  - 启动初始化 `library.sqlite` 时，若检测到旧的 `assistant-hits.jsonl` 或 `javbus-actresses.json` 且尚未迁移，自动将其分别导入 `scrape_hits (field_kind = 'cover')` 与 `actors` / `actor_site_refs`，原文件重命名为 `.migrated` 保留兜底。
  - 旧 `assistant-hits.jsonl` 仅含 `coverUrl`、`title` 与单个演员名，迁移时**不视为完整结构化详情**（不写 `works.meta_updated_at`），确保后续主动「补全影片资料」仍会为这些老片补全片商、标签、简介与完整演员表；同时将 `gfriends.ts` 内硬编码的 `ALIAS_MAP` 写入 `actor_aliases (source = 'seed')`。
- **演员头像本地离线缓存与清理防误删（`[设计决策]`）**：
  - 通过“以片推人”发现的演员在硬盘上未必存在 `person` 文件夹，因此拉取到的演员头像除写 `avatar_url` 外，统一转码写入 `bin.sqlite` 并记录 `actors.avatar_sig`，保证离线浏览「演员」页时依然秒开有图；
  - 将 `actors.avatar_sig` 接入 `storageCleanup.ts`（`inventoryRedundantStorage` 引用集合检查）及 `runBackupToFile` 的图片流导出，防止被孤儿清理误删。
- **`.ffbak` 备份与恢复口径（`[设计决策]`）**：
  - `runBackupToFile` 将 `library.sqlite` 内的领域表纳入导出清单；
  - **无论是「合并缓存」还是「从文件还原」**，对 `library.sqlite` 均对齐 `playlists.json` / `rules.json` 采用**增量合并（只增不删，冲突时保留本地 `manual` 人工编辑及时间戳较新记录）**，防止用历史备份误删近期手工整理的演员合并与手动分配记录；执行还原前先生成一份 `library-before-restore.sqlite` 快照供兜底。

---

### 5.4 “以片推人”、无演员分配与前端视图闭环

1. **主流程：以影片信息反推演员表（仅限匹配成功的作品）**
   - 在「补封面」或「主动补录资料」成功抓取到影片信息后，入库 `works` 与 `work_locations`，并遍历抓到的 `actors: [{ name, link }]`：
     1. 若 `link` 非空，先提取站内归一化键查 `actor_site_refs(site_id, external_key)`；
     2. 未命中则对 `name` 跑 `textNormalize` 生成 `alias_norm`，查 `actor_aliases`；
     3. 仍未命中则新建一个 `actors` 实体，并同步写入 `actor_aliases` 与 `actor_site_refs`；
     4. 写入 `work_actors(work_key, actor_id, source = 'scraped')`（重抓更新资料时不删除/覆盖已有 `source = 'manual'` 的记录）。
   - **严守准入闸门**：未识别出番号的视频（`confident: false`）及数据源全部未命中的影片，**绝不写入 `works` 与 `work_locations`**。
2. **无演员影片的处理与一次手动分配机会**
   - 识别出番号且成功匹配了封面/基础信息、但站点未提供演员名的影片（如素人片、FC2 等）**正常进入 `works`**（`work_actors` 为 0 条）。
   - **可选目录线索**：若该作品物理位于已确认为 `folderRole === 'person'`（含 `avatar.*`）的目录下，支持提示或生成低权重 `folder` 关联。
   - **手动分配入口**：在下面的“预览图整合面板”及演员页“待分配演员影片”筛选项中，提供**选择已有演员或新建演员并绑定**的动作，写入 `work_actors(source = 'manual')`。
3. **多名称合并与永久沉淀**
   - 除内置种子别名与支持导入 JSON 别名字典外，在「演员」页提供**“合并演员 / 设为别名”**：将源演员 `B` 并入目标演员 `A` 时，在一个 SQLite 事务内把 `B` 的全部 `work_actors`、`actor_aliases`、`actor_site_refs` 迁往 `A`，将 `B.canonical_name` 记入 `A` 的 `actor_aliases(source = 'manual')`，并删除 `B`。从此之后跨盘再遇到别名新片自动归并。
4. **演员头像回收定位调整**
   - **主力方式**：在「演员」页基于 `library.sqlite` 中已归纳的演员实体列表，优先走 `actor_site_refs` / Gfriends 索引 / 启用站点规则补齐头像（写 `avatar_url` + `avatar_sig`）。
   - **显式目录模式保留**：不再在通用目录盲扫非番号文件夹；保留用户在选定目录上显式发起“按子文件夹匹配写入 `avatar.jpg`”的入口，写盘统一走 L4 管道（标定目录为 `person`），并同步在 `library.sqlite` 创建/绑定对应 `actors` 记录。
5. **前端界面落位（两处明确边界）**
   - **「演员」独立一级页**：在左侧导航轨（`src/views/Shell/nav.ts`）与路由（`src/router/index.ts`）新增一级页「演员」，承接：全库演员头像网格/列表、别名搜索与合并、补齐头像、查看该演员跨盘全部入库作品（支持点击定位到文件视图/离线锚点或直接播片）、以及筛选“已入库但尚未关联演员的影片”进行批量/逐条分配。
   - **影视资料与「点击封面放大预览」融合整改（不单开影片库页）**：
     - 改造 `FileFinder/index.vue` 中点击卡片封面（`onPreviewClick` / `usePreview.ts`）弹出的放大预览浮层（当前载体为 `n-image-group`）：当预览普通纯图片（`type: 'image'`）或无库资料的条目时保持原有清爽的大图缩放、左右翻页、滚轮缩放与定位到网格体验；
     - 当预览的对象是**已录入 `library.sqlite` 的作品（`work` 或带匹配 `work_key` 封面）**时，将该放大预览弹窗升级为“左侧渐进清晰大图 + 右侧/抽屉影片资料卡”（保留翻页与定位，展示上面锁定的全套字段：`title`、番号、发行日、片长、导演、片商、系列、标签、简介、演员列表、盘上路径与播片入口），并列出可点击跳转至「演员」页的演员列表；
     - 若该作品当前无演员或需人工补充，直接在该预览资料区提供**“分配 / 添加演员”**内联操作，形成“点击封面放大看图即看片况、缺人当场补录”的闭环。

---

## 6. 数据源现状与需用户协助的空白点

| 类别 | 当前代码已具备 | 缺口 / 后续校准与协助项 |
|---|---|---|
| **影片封面 & 基础字段（主源）** | `javbus`（`PRESET_RULES` 默认启用，含封面/标题/单演员/演员链接） | 1. 除 `javbus` 外，`freejavbt` / `javwine` / `javdock` / `onejav` 目前因选择器过期或 CF 验证处于禁用状态；<br>2. Stage 3 落地 `javbus` 完整扩展详情（发行日、片长、导演、片商、系列、标签、简介、多演员）及演员搜索页规则时，若遇到页面结构差异或新站点，需要你协助用内置录制/点选工具或提供页面示例进行选择器校准。 |
| **演员头像源** | Gfriends 开源索引（多镜像）+ JavBus 演员页 | 若有其他专精女优头像或资料的稳定站/API，后续按需添加为 `SiteRule` 即可接入。 |
| **演员别名字典包** | 仅 `gfriends.ts` 内约 10 组常见硬编码别名 | 当前依靠 `starId` + 种子表 + 界面手动合并已可闭环；如果你手头有整理好的常用女优多时期别名表（JSON/CSV），可随时作为导入包喂给 `actor_aliases`。 |
| **字幕数据源（延后）** | 仅规划好同目录字幕兼容与扩展点 | 待后续确定使用哪些字幕站（如 SubHD / Zimuku / 专业外挂站）后，再专门对齐搜索、选版、解包和同目录命名方案。 |

---

## 7. 演进与分期落地顺序

本设计按由底向上、互不打断的 4 个可验证里程碑推进（每期结束均保持软件可运行与 `typecheck` 通过）：
1. **阶段 1 · 模型与清障奠基**：修正 `handleCover` / `dirCover` / `openDecision` / `FileInfo`（新增 `work` 与 `folderRole`、统一 `thumb`、解决纯图目录误折叠、同目录字幕识别与主视频播放判定，兼容历史缓存），抽离 `textNormalize.ts` 与 `WorkIdentityResolver` 接口。
2. **阶段 2 · `library.sqlite` 落库与迁移**：引入 `library.sqlite` 全部表结构，完成 `assistant-hits.jsonl` 与 `javbus-actresses.json` 的一次性平滑迁移、种子别名写入、`storageCleanup.ts` 引用接入及 `.ffbak` 增量合并对接。
3. **阶段 3 · 助手管道收编与规则扩展**：升级 `SiteRule`（锁定 10 项字段、`actors` 成对多值提取、按能力判定的完成与停止条件、演员搜索列表规则），废弃 `javbus.ts` 与 `avatarApply.ts` 独立烟囱并收编进 L1–L4 统一管道；接入“补封面顺带入库 + 主动补录详情 + 换封面不触及资料 + 以片推人”（并在此阶段完成 `javbus` 扩展字段与演员搜索规则校准）。
4. **阶段 4 · UI 闭环与预览整改**：左侧导航新增「演员」一级页（头像展示、别名合并、跨盘作品聚合、缺失演员列表与分配）；改造 `usePreview` 预览浮层，将影片详情展示与内联手动分配演员融合进预览图体验；按需暴露 `OrganizePolicy` 配置。
