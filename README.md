<p align="center">
  <img src=".github/assets/cover.png" alt="File Finder — 本地移动硬盘文件浏览器" width="100%" />
</p>

<p align="center">
  <a href="https://github.com/xxxace/file-finder/releases/latest"><img src="https://img.shields.io/github/v/release/xxxace/file-finder?style=flat-square" alt="GitHub Release" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/xxxace/file-finder?style=flat-square" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/Electron-44-2B2E3A?style=flat-square&logo=electron&logoColor=white" alt="Electron" />
  <img src="https://img.shields.io/badge/Vue-3-42B883?style=flat-square&logo=vue.js&logoColor=white" alt="Vue 3" />
  <img src="https://img.shields.io/badge/TypeScript-5-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" />
</p>

**本地移动硬盘文件浏览器** —— Electron + Vue 3 + TypeScript + naive-ui。

设计目标只有一条：**尽可能少读盘**（移动硬盘的机械寻道 / 耗电 / 寿命是真实成本）。
目录清单与缩略图全部落本地**加密缓存**，统计 / 过滤 / 聚合一律**纯内存**完成 —— 盘拔了也能继续浏览。

## 下载

前往 [Releases](https://github.com/xxxace/file-finder/releases/latest) 下载最新安装包。

| 平台 | 安装包 | 说明 |
|---|---|---|
| Windows x64 | `file-finder_<版本>.exe` | NSIS 安装程序，可自选安装目录 |

> 首次运行会在 `%USERPROFILE%\.file-finder\` 下创建本地数据目录。

## 能力

- **网格浏览**移动硬盘上的媒体目录（图片 / 视频），双击打开；面包屑 + 返回 + 刷新。
- **零读盘统计**：一层目录 = 一条缓存记录，启动时**全库载入内存** ⇒ 目录大小、条目数等在内存里汇总。
  （Windows 上目录的 `stat.size` 恒为 0，拿不到系统级目录大小，只能靠**缓存子树求和**。）
- **图片缓存**：网格用 **384px** 缩略图、点开放大用**长边 2048** 的大图，两者由**同一次解码**产出（视频则是同一抽帧）⇒ 零额外读盘。全部逐文件加密落盘。
  看过的清晰版会**存下来**，所以**盘拔了也能看清晰封面**（不是只有缩略图的模糊版）。
- **离线只读浏览**：盘不在时用 `#序列号/盘内路径` 锚点读缓存；"能不能打开"在**动作那一刻**问服务端，而不是看地址形态。
- **封面管理助手**：在缓存上"零读盘"列出待补条目 → 按作品编号到站点抓封面 → `tmp → rename` 原子写入（带 `apply.log`，可回滚）。抓取走持久化会话的 `session.fetch`（复用站点登录态）与拟人化节拍控制，失败不静默降级、不自动换源。
- **缓存库加密备份 / 还原**。

## 开发

| 命令 | 作用 |
|---|---|
| `npm install` | 安装依赖 |
| `npm run dev` | 启动开发（**改主进程后需重启**） |
| `npm run typecheck` | 类型检查（应为 0 error） |
| `npm test` | 运行 `tests/` 下的测试 |
| `npm run lint` | ESLint 检查 |
| `npm run build` | 类型检查 + 打包（产物在 `release/<版本>/`） |

开发验证固定三件套：`typecheck` 0 error + `tests/` 测试通过 + 真机目视。
（`docs/probes/` 里的只读探针用于定位特定 UI / 交互问题，探针证据输出已脱敏。）

## 结构

- `electron/` —— 主进程 + 本地 HTTP 服务（`127.0.0.1:3060`，`?t=` 口令校验）
- `src/` —— 渲染层（Vue 3 + naive-ui）
- `shared/` —— 前后端共享的跨层 DTO 契约
- `docs/` —— 设计与决策记录、只读探针。**每条结论都标了证据等级**（静态 / 推理 / 实测）；`docs/` 里的结论**可能已被后来的实测推翻**，引用前先看 `docs/VERDICT-*.md`。
- 数据真身位于 `%USERPROFILE%\.file-finder\`：`cache.sqlite`（目录与缩略图缓存，逐行 AES-256-CBC 加密）
  + `bin.sqlite`（图片仓，逐文件加密、按内容指纹寻址）+ `library.sqlite`（作品 / 演员封面库）等。
- 备份 / 还原 / 合并都收在**一个 `.ffbak` 单文件容器**里。

## 注意

- 缓存密钥 `CACHE_KEY` **写死且不可更改** —— 改了等于所有已有缓存库全部作废（密文对不上 → 整库被判损坏）。
- 仓库内示例一律使用**占位名**（`TST-xxx`、`示例演员A…H`、`示例作品标题`、`D:/sample/videos/…`），不含真实作品编号 / 目录名 / 盘序列号 / 用户名。

## 许可

[MIT](LICENSE)
