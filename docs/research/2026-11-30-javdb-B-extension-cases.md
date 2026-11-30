# JavDB 抓取层案例调研（B 组：扩展 / 服务端 / 客户端生态）

- 调研时间：2026-11-30
- 目的：只研究**抓取实现**（载体、节奏、CF 应对、字段来源、去重、失败分类），为 `file-finder` 的 Electron 隐藏 BrowserWindow 方案提供依据。
- 方法：先用 GitHub Trees API 列全量文件，再读 `manifest` / 入口脚本 / 抓取模块源码；对编译型插件（Nuitka `.so`）用二进制符号与常量字符串交叉验证，文中明确标注"二进制推断"。
- 结论先行：**这三个项目里没有一个在抓 JavDB 网页详情页**。javranking 只读用户当前页文本；JAVClub 抓的是 javbus；sakuramedia 的 JavDB 能力走 **App API**（`jdforrepam.com`），且只做榜单/评论，不做影片元数据。因此"JavDB 网页 DOM 选择器 / `__NEXT_DATA__` 路径"在这三个仓库中**未找到**——这本身是最重要的情报：凡是要稳定拿 JavDB 数据的实现，都在绕开网页。

---

## 1. javranking/javranking-extension

仓库形态：WXT + React 的浏览器侧边栏扩展（`entrypoints/sidepanel`），配套站点 `javranking.cc`。

### 1.1 载体（a）

**不是抓取器，是"当前页番号提取器 + 自家站点搜索入口"。**

`wxt.config.ts:20-27` 的 manifest 里只有 `activeTab/scripting/sidePanel/tabs` 权限，**没有 `content_scripts`**：

```ts
// wxt.config.ts:20-27
permissions: ["activeTab", "scripting", "sidePanel", "tabs"],
host_permissions: [
  "https://javranking.cc/*",
  "https://api.javranking.cc/*",
  "*://*/*"
],
```

抓取动作发生在侧边栏里，对**用户当前激活的标签页**注入一次性函数：

```ts
// entrypoints/sidepanel/App.tsx:141-146
const results = await browser.scripting.executeScript({
    target: { tabId: activeTab.id },
    func: extractCandidatesInTab,
    args: [settings.customRegex || DEFAULT_CODE_REGEX],
});
```

注入函数只读 `document.body.innerText`，不选择任何 DOM 节点：

```ts
// src/lib/extract-codes.ts:102-110
export function extractCandidatesInTab(customRegexPattern?: string): ExtractionResult {
    try {
        const bodyText = document.body ? document.body.innerText : "";
        const MAX_SCAN_CHARS = 2 * 1024 * 1024;
        ...
```

- 不新开后台标签，不发站内请求，不登录 JavDB。
- 设计前提就是"**人已经把页面打开**"；没有人工页面就没有数据（`unsupported_page` / `no_candidates`）。
- 抓到番号后，结果卡片链接指向 `javranking.cc`（`buildJavRankingUrl`，`App.tsx:357/406`），不是 JavDB 详情页。

### 1.2 请求节奏（b）

**对 JavDB 零请求**，所以没有站点节奏。唯一的网络请求是拉自家静态索引：

```ts
// src/lib/index-cache.ts:148-153
const manifestUrl = `${this.baseUrl}/${locale}/search-index-manifest.json`;
const indexUrl = `${this.baseUrl}/${locale}/search-index.json`;
const [manifestRes, indexRes] = await Promise.all([
    fetch(manifestUrl).catch(() => null),
    fetch(indexUrl),
]);
```

- 两次并发 `fetch`，无重试、无间隔。
- 缓存策略：12 小时软过期后台重验 + 30 天硬 TTL（`SOFT_REVALIDATE_WINDOW_MS` / `HARD_TTL_MS`，`index-cache.ts:9-10`），localStorage 存储。
- 索引是 `SearchVideo { code, title, rank, rankingAppearances }`（`src/lib/types.ts:18-28`），不含 JavDB 页面字段。

### 1.3 Cloudflare 应对（c）

**完全不面对 CF**，因为不请求 JavDB。

- 页面若被 CF 挑战，`document.body.innerText` 是挑战页文本，正则提不出番号 → 返回空候选 → UI 显示 `no_candidates`（`App.tsx:187-188`）。
- 没有任何 `cf_clearance` 读取、复用、等待挑战通过的逻辑；也不区分"被拦"和"页面本来就没番号"。
- 这对我们是一个反面参考：**"读当前页 DOM"只有在页面已经加载成功时才有意义**，不能解决"批量导航中途被拦"。

### 1.4 字段来源（d）

- **无 JavDB 字段抽取**。只从可见文本正则提取番号，默认正则：
  ```ts
  // src/lib/extract-codes.ts:8-9
  export const DEFAULT_CODE_REGEX = "\\b[A-Za-z]{3,6}[-—–\\s]+\\d{3,6}\\b";
  export const CODE_REGEX = new RegExp(DEFAULT_CODE_REGEX, "gi");
  ```
- 不做标题/日期/演员等字段；匹配到的只是索引里的 `{code,title,rank}`。
- 没有使用 `window.__NUXT__` / `__NEXT_DATA__` / JSON-LD。

### 1.5 去重（e）

两层，均为**单次会话内**去重，不落库：

1. 页内候选：`seen: Set<string>` 以大写番号为键（`extract-codes.ts:118-139`）。
2. 索引匹配：`codeMap` + `seenVideoIds`；键由 `toComparisonKey` 生成（NFKC、转大写、去掉 `- _ 空格 — –`，FC2 归一）：

```ts
// src/lib/normalize-code.ts:27-35
export function toComparisonKey(raw: string | null | undefined): string {
    if (!raw) return "";
    return raw.normalize("NFKC").trim().toUpperCase()
        .replace(/\bFC2[-_\s]*PPV[-_\s]*/gi, "FC2-")
        .replace(/[\s_—–-]+/g, "");
}
```

### 1.6 失败分类（f）

UI 状态机区分了 5 种，但**没有网络失败这一类**：

| 状态 | 触发 | 含义 |
|---|---|---|
| `excluded_site` | `isHostExcluded(url)` | 用户配置的排除站点 |
| `unsupported_page` | `chrome://` 等受限页 / 注入异常 | 无法注入 |
| `no_candidates` | 候选为空 | 页面无番号**或已被 CF 拦**（混在一起） |
| `no_confirmed_matches` | 有候选但索引无匹配 | 站内无此片 |
| `error` | 其他异常 | 未细分 |

依据：`App.tsx:175-188`、`230-237`。

### 1.7 该项目可借鉴/不可借鉴

- 可借鉴：**NFKC + 去分隔符的比较键**，非常适合我们的番号去重与搜索页精确匹配。
- 不可借鉴：它把"页面被拦"与"没有番号"合并为 `no_candidates`，无法指导批量任务中止。
- 关键事实：它拿数据靠的是**用户已加载的页面**，不是自己发请求。

---

## 2. JAVClub/core

仓库形态：Node.js + Express + MySQL 的媒体库服务端；抓取发生在导入影片时。

### 2.1 载体（a）

**服务端 `node-fetch` 直连，不用浏览器、不用 Cookie、不登录。**

```js
// src/module/metadata.js:207-220
async fetchNew (JAVID) {
    logger.debug('Request URL', 'https://www.javbus.com/ja/' + JAVID)
    const result = await pRetry(async () => {
      const res = await fetch('https://www.javbus.com/ja/' + JAVID, {
        headers: {
          'Cache-Control': 'max-age=0',
          Host: 'www.javbus.com',
          Referer: 'https://www.javbus.com',
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_13_6) ... Chrome/80.0.3987.122 Safari/537.36'
        },
        timeout: 7000
      }).then((res) => res.text())
```

- 目标是 **javbus.com，不是 javdb.com**（注释与 URL 都写死）。
- 由 `video.js:112` 的 `metadata.getMetadataId(info.JAVID, ...)` 在导入流程中触发，无人工打开页面。
- 单一固定 UA（Chrome 80 / macOS），无 UA 池、无代理、无 Cookie。

### 2.2 请求节奏（b）

```js
// src/module/metadata.js:224-232
}, {
  onFailedAttempt: async (error) => {
    ...
    return new Promise((resolve) => {
      setTimeout(() => { resolve() }, 20000)
    })
  },
  retries: 5
})
```

- 单请求超时 **7s**；失败重试 **5 次**；每次重试**固定等 20s**，无抖动、无指数退避。
- 源码中**未找到并发控制**：`package.json` 声明了 `p-queue`，但 `metadata.js` / `video.js` / `app.js` / `import/init.js` 均无调用；`pRetry` 只做单请求重试。
- 也没有"每 N 条歇一下"的节流。

### 2.3 Cloudflare 应对（c）

**没有应对，而且实现有硬伤：不检查 HTTP 状态。**

- `fetch(...).then(res => res.text())` 直接读 body；403/503 的挑战页也会当正常 HTML 去解析。
- `pRetry` 只在**抛异常**（网络错误/超时）时重试；HTTP 403 不抛异常，所以**不会重试**。
- 没有 Cookie/`cf_clearance` 概念；服务端 IP 直连，遇到 CF 必死。
- 后果：挑战页解析不出 `.info`，`fetchNew` 返回 `undefined`，上层把它当"无此片"：

```js
// src/module/metadata.js:121-126
if (!JAVinfo || !JAVinfo.tags.length) {
  logger.info('Invalid info', JAVinfo)
  await ignore.addIgnore(JAVID)
  return 0
}
```

`ignore.addIgnore` 往 `ignore` 表插入一条 JSON 记录（`src/module/ignore.js`），之后 `checkIgnoreStatus` 精确匹配命中就永久跳过。**"被 CF 拦"会被永久记成"无此片"。**

### 2.4 字段来源（d）

**详情页 DOM，`dom-parser` 类名选择器，没有内嵌 JSON。**

```js
// src/module/metadata.js:248-258
if (!dom.getElementsByClassName('info')[0]) {
  logger.debug('JAV not found')
  return
}
const a = dom.getElementsByClassName('info')[0].getElementsByTagName('a')
for (const i in a) {
  ...
  if (attr.name === 'href') {
    const v = attr.value
    if (!data.studio && v.indexOf('/ja/studio/') !== -1) { data.studio = item.textContent }
    else if (!data.series && v.indexOf('/ja/series/') !== -1) { data.series = item.textContent }
    else if (v.indexOf('/ja/genre/') !== -1) { data.tags.push(item.textContent) }
```

```js
// src/module/metadata.js:275-286（封面/演员，按 img src 判断）
const imgs = dom.getElementsByClassName('movie')[0].getElementsByTagName('img')
...
if (attrs[0].value.indexOf('/actress/') !== -1 || attrs[0].value.indexOf('nowprinting') !== -1) {
  data.stars.push({ name: attrs[1].value.trim(), img: attrs[0].value.trim() })
} else if (attrs[0].value.indexOf('/cover/') !== -1 || attrs[0].value.indexOf('digital/video') !== -1) {
  data.title = attrs[1].value
  data.cover = attrs[0].value
}
```

```js
// src/module/metadata.js:293-300（发行日，靠中文标签文本）
const p = dom.getElementsByClassName('info')[0].getElementsByTagName('p')
...
if (item.firstChild && item.firstChild.textContent.indexOf('発売日:') !== -1) {
  data.releaseDate = item.lastChild.textContent.trim()
}
```

- 拿到：`title / cover / studio / series / tags / stars / releaseDate`。
- **缺**：时长、导演、番号规范化（番号由 `JAVID` 参数传入）。
- 不用 JSON-LD、不用 `__NEXT_DATA__`；抗结构变化能力弱（全部依赖 javbus 的 class 结构）。

### 2.5 去重（e）

**数据库主键式去重，值得直接借鉴。**

```js
// src/module/metadata.js:112-120
const metadataId = await db('metadatas')
  .where('companyName', JAVID.split('-')[0])
  .where('companyId', JAVID.split('-')[1])
  .first()
if (metadataId && metadataId.id) return metadataId.id
```

- 先用 `厂牌 + 番号数字` 查 `metadatas`，命中直接复用，不发请求。
- 再按 `title` 兜底查一次（`metadata.js:136-139`），防止同片不同番号。
- 文件级去重：`videos.videoMetadata` 上建了 UNIQUE 索引（`migrations/20200725133104-index.js`），并用文件 hash `like` 查询（`video.js:152`）。
- 负缓存：`ignore` 表（见 2.3），**粒度是番号、永久有效、不区分原因**。

### 2.6 失败分类（f）

只有两类，且混在一起：

| 真实情况 | 代码判定 | 结果 |
|---|---|---|
| 网络错误/超时 | `pRetry` 抛错 | 重试 5 次 × 20s |
| HTTP 403 / CF 挑战 | 不抛错，解析失败 | 当作"无此片"→ `ignore` 永久跳过 |
| 页面 404 / 真无此片 | 解析失败 | 同上 |
| DOM 结构变化 | 解析失败 | 同上 |

**这是最需要避免的设计**：把"被拦"写进永久负缓存，批量任务会静默丢数据。

### 2.7 该项目可借鉴/不可借鉴

- 可借鉴：请求前先查库（番号 + 标题双查）、固定退避 20s、超时 7s、`ignore` 负缓存概念。
- 不可借鉴：无状态码判断、无 CF 识别、固定 UA、失败即永久忽略。
- 数据源是 javbus（对 CF 友好），不能证明 JavDB 网页也能这样抓。

---

## 3. tinypinglite/sakuramedia

仓库形态：Flutter 客户端（`lib/`）+ Python 后端插件体系（后端在 `tinypinglite/sakuramediabe`，JavDB 插件以 Nuitka 编译的 `.so` 在插件市场分发）。

### 3.1 载体（a）

**客户端零抓取；抓取全部在后端 Python 插件里，且 JavDB 走 App API，不走网页。**

- 客户端只列元数据源、调后端接口；`MetadataSourceDto` 只有 `plugin_id / display_name / supports_actor_movies`（`lib/features/settings/data/config_api.dart:243-265`），没有任何抓取逻辑。
- 后端插件契约是"给番号，返回结构化元数据"：

```python
# sakuramediabe: plugin-sdk/stubs/src/plugins/extensions/metadata.pyi:67-69
class PluginMetadataSource(BaseModel):
    fetch_movie: Callable[[str], PluginMovieMetadata | None] = ...
    fetch_actor_movies: Callable[[PluginActorMovieQuery], PluginActorMoviePage | None] | None = ...
```

- JavDB 相关插件（`sakuramedia_javdb_ranking`、`sakuramedia_javdb_comment`、`sakuramedia_actor_metadata`）均为 Nuitka 编译产物；从符号可确认使用 `httpx.Client`，**不是浏览器**，没有 content script / WebView。
- 有"必须配置 JavDB 账号"的设计：`username` / `password` → `/api/v1/sessions` 登录换 Bearer token；未配置则抛 `JavdbAuthRequiredError`，提示去插件设置填账号。

**关键：它连的是 JavDB 的 App API，不是 `javdb.com` 网页。** 二进制常量含：

- 主机 `https://jdforrepam.com`
- `/api/v1/sessions`、`/api/v2/search`、`/api/v1/movies/{javdb_id}/reviews`、`/api/v1/rankings`、`/api/v1/rankings/playback`、`/api/v1/movies/top`
- 登录后 token 缓存于 `data/javdb/session.json`（`0600`，跨进程文件锁），请求头 `Authorization`，并带 `jdsignature`、`timestamp`、`device_name/device_model/app_version_number/uuid` 等设备指纹参数，签名由 `_sign` / `SIGN_PREFIX` 生成。

> 说明：以上为编译产物中的符号/字符串证据，无法看到签名算法原文；不复制其密钥常量。

### 3.2 请求节奏（b）

二进制的 `rate_limit.py` 有 `RateLimiter.__init__ / wait`、`interval`、`delay`、`_sleep`；`client.py` 有 `request_interval_seconds`、`max_retries`、`timeout_seconds`。插件 README 标注的默认值（与二进制字段一一对应）：

| 插件 | 间隔 | 重试 | 超时 | 其他 |
|---|---|---|---|---|
| `sakuramedia_javdb_ranking` | **60s/请求** | 2 次（仅网络错误与 429/5xx） | 30s | TOP250 每榜 5 页、最多 250 条（`TOP250_PAGE_LIMIT` 推断 50/页） |
| `sakuramedia_javdb_comment` | 复用同一 RateLimiter | 1 次 | 60s | 分页拉评论 |
| `sakuramedia_actor_metadata` | **1s/请求** | `attempt_limit` + `retry_days`，失败进 SQLite 重试队列 | — | 403/429 本轮跳过 AVMOO；JavBus 遇人机验证**中止本轮** |

- 全部是**串行**（单个 `httpx.Client` + 单个 limiter），没有并发池。
- 登录本身也串行化：token 缓存 + 跨进程锁，避免两个插件同时登录。

### 3.3 Cloudflare 应对（c）

**不是"绕过 CF"，而是"根本不进 CF 保护的网页"：改用 App API。**

- 网页侧没有 `cf_clearance` 复用逻辑；插件直接 `https://jdforrepam.com/api/...`，CF 不参与。
- 登录态处理：
  - `Authorization` 失效 / 返回 auth-required → `_ensure_logged_in` 重新登录；
  - 登录失败有 `LOGIN_FAILURE_COOLDOWN_SECONDS`，冷却期内"temporarily skipped"；
  - token 按 `host + username + password` 指纹隔离，跨进程共享。
- 重试白名单：`RETRYABLE_STATUS_CODES`（429/5xx）；403 不计入无限重试。
- 代价：需要 JavDB 账号，且插件 README 明确提示"会影响同账号其他设备登录状态，建议用小号"。

### 3.4 字段来源（d）—— 本项目最关心的部分

**JavDB 侧全部是 App API 的 JSON，没有 DOM，也没有 `__NEXT_DATA__`。**

从二进制常量/局部变量可确认的 JSON 结构（置信度标注）：

| 接口 | JSON 路径 | 字段 | 置信度 |
|---|---|---|---|
| `/api/v2/search` | `data.movies[]` | `id`（JavDB 影片 ID）、`number`（番号） | 高（`data.movies` 有错误文案 "JavDB response is missing data.movies"；`id`/`number` 为显式局部变量） |
| `/api/v1/movies/{javdb_id}/reviews` | `reviews[]` | `score`、`content` | 高（`reviews.py: _build_review` 的 `score`/`content` 参数名） |
| `/api/v1/rankings`、`/rankings/playback`、`/movies/top` | `data.movies[]` | `number` | 高（`get_top250_numbers.<locals>.<genexpr>` 取 `number`） |
| 静态 `top250.json` | 顶层数组 | 番号 | 高（插件包内文件） |

**没有** JavDB 影片详情字段（标题/发行日/时长/导演/厂牌/系列/演员/标签）。这不是遗漏，而是产品选择：

- 影片元数据由 `sakuramedia_javbus_metadata` / `avmoo` / `dmm` / `javlibrary` 插件提供；
- 后端契约 `PluginMovieMetadata` 定义了完整字段（`movie_number / title / release_date / duration_minutes / maker_name / director_name / series_name / actors / tags / source_url`，`metadata.pyi:16-29`），但 **JavDB 插件没有实现这个扩展点**，只实现了榜单/评论/演员资料。
- 结论：即便在"专业做 JavDB"的生态里，**也没有人用网页 DOM 抓 JavDB 影片详情**；他们用 javbus/avmoo 补元数据，用 App API 补榜单/评论。

### 3.5 去重（e）

- 番号 → JavDB ID 的持久缓存：`id_cache.py` + `ids.json`，`get_movie_id / invalidate_movie_id`；避免每条都走 `/api/v2/search`。
- 评论按 `javdb_id` 取，番号先经 `normalize_movie_number` 归一。
- 演员补全用 SQLite 队列：`actors(actor_id, javdb_id, attempts, last_attempt_at, next_attempt_at, missing_fields, reason)`；已无缺失字段的演员不再请求，失败按 `retry_days` 延后，`attempt_limit` 封顶。
- 榜单同步按 board/period 覆盖写，静态 TOP250 直接读包内 JSON，零请求。

### 3.6 失败分类（f）

分得最细，值得抄：

| 异常/字段 | 含义 | 动作 |
|---|---|---|
| `JavdbAuthRequiredError` | 401 / auth-required payload | 刷新 token，失败则提示"去配置账号" |
| `JavdbRequestError` + `RETRYABLE_STATUS_CODES` | 429/5xx/网络错误 | 有限重试（1–2 次） |
| `errors.response_missing_movies` | 200 但 `data.movies` 缺失 | 视为结构/接口异常，不重试 |
| `missing reviews javdb_id=` | 该片无评论 | 返回空，不报错 |
| 演员 `RETRY_REASONS` / `missing_fields` | 无资料/身份不一致/字段缺失 | 进重试队列或停止重试 |

客户端侧再用 `MetadataSourceErrorDto { source, source_name, reason, detail }`（`lib/core/metadata/metadata_source_error_dto.dart:4-31`）把"哪个源、什么原因"传给 UI，界面只展示来源名，细节留诊断。

### 3.7 该项目可借鉴/不可借鉴

- 可借鉴：**先问"有没有非网页入口"**；串行 + 可配置间隔；429/5xx 才重试；auth 失败与结构失败分开；`番号→ID` 持久缓存；演员任务的 `attempts/next_attempt_at` 重试队列。
- 不可借鉴：App API 需要账号 + 客户端签名，Electron 侧复刻成本高且脆弱；其 JavDB 插件**不提供影片元数据**，无法直接满足我们 8 个字段。
- 重要情报：JavDB 网页之外确实存在 App API，但它不是"公开 REST"，而是带设备指纹与签名的私有接口。

---

## 4. 横向对比

| 维度 | javranking-extension | JAVClub/core | sakuramedia（含生态插件） |
|---|---|---|---|
| 抓取载体 | 浏览器扩展，`scripting.executeScript` 注入**当前标签页** | Node 服务端 `node-fetch` 直连 | Flutter 客户端 + Python 后端；JavDB 用 `httpx` 调 **App API** |
| 目标站点 | 不抓 JavDB；只读当前页文本 + 自家 `javranking.cc` 索引 | **javbus.com** 详情页 | `jdforrepam.com` App API |
| 是否要人工/登录 | 要人工打开页面；不登录 | 不需要 | 必须配置 JavDB 账号（App 登录） |
| 并发 | 无（单次注入） | 未见并发控制（单请求重试） | 串行，单 limiter |
| 间隔/退避 | 无 | 超时 7s；重试 5 次 × 固定 20s | JavDB 60s/请求；重试 2 次；超时 30s；演员 1s |
| CF 策略 | 不面对 | 无，且不判状态码 | 绕开网页，走 App API + token 刷新 + 登录冷却 |
| 字段来源 | 仅正则提番号 | 详情页 DOM class（`.info` / `.movie` / `発売日:`） | JSON：`data.movies[].number/id`、`reviews[].score/content` |
| 内嵌 JSON | 无 | 无 | App API JSON（非页面内嵌） |
| 去重 | 会话内 `Set` + 比较键 | DB 番号+标题双查；`ignore` 永久负缓存 | `ids.json` 番号→ID；SQLite 重试队列；静态 TOP250 |
| 失败分类 | 5 种 UI 状态，但"被拦"混入 `no_candidates` | 基本两类，"被拦/404/结构变"全归 `Invalid info` | auth / retryable / missing-data / no-review 四类 |
| 对隐藏窗口的参考价值 | 高（同形态：真实浏览器上下文） | 中（重试与去重） | 高（节奏数值与失败分类），但载体不可直接复用 |

---

## 5. 对 Electron 隐藏窗口方案最值得借鉴的 3 条

### 借鉴 1：把"每部新建/导航"改成"单窗口原地复用 + 页面上下文内取数"

依据：
- javranking 证明**在已加载页面的上下文里取数不需要任何新请求**（`App.tsx:141` + `extract-codes.ts:106`）。
- sakuramedia 证明**凡是能避开网页的实现都在避开网页**（App API）；我们无法复刻其签名，但可以复刻"减少受 CF 保护的导航"这一原则。

落地判断：
- 全局只保留 **1 个** `persist:assistant` 隐藏窗口（当前是 2 个），搜索页加载成功后**不销毁、不换窗口**。
- 详情页优先在同一 `webContents` 里执行：

```js
await wc.executeJavaScript(`
  fetch(${JSON.stringify(detailUrl)}, { credentials: 'include' })
    .then(r => r.text())
    .then(html => {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      return { title: doc.title, html }; // 再在 Node 侧解析
    })
`);
```

- 只有在 `fetch` 返回 403/503 或页面出现挑战标记时，才回退到 `loadURL` 整页导航。
- 收益：Cookie/`cf_clearance`/TLS 会话/HTTP2 连接全部复用，导航次数从"每部 1 次"降到"每批 1 次 + 同源 fetch"，CF 看到的指纹波动显著变小。

### 借鉴 2：JavDB 侧并发 1、间隔 6–10s + 抖动；403 后 60s 冷却只探 1 次

依据：
- 当前 1200ms + 2 窗口 ≈ 平均 0.6s/请求；而 sakuramedia 对 **JavDB** 的默认值是 **60s/请求、重试 2 次、30s 超时**（`request_interval_seconds` / `max_retries` / `timeout_seconds`），对 javbus/avmoo 才用 1s。
- JAVClub 的退避是固定 **20s**，且只对网络错误；没有抖动。

落地判断：
- 并发固定 **1**；`同主机下次请求 = 上次完成 + 6~10s × (1 ± 0.3)` 随机抖动。
- 只对 `timeout / 429 / 5xx` 重试，最多 **2 次**，退避 **20s**；403 不重试。
- 一旦识别到 CF 挑战：**立即停止整批**，冷却 **60s** 后只发 **1 个探针**；探针仍失败则终止本轮并提示用户，不做"重试到成功"。
- 102 部建议分 **20 部/批**，批间休 2–5 分钟；这比继续压 1.2s 更能保证跑完。

### 借鉴 3：失败三态 + "被拦绝不写负缓存"

依据：
- JAVClub 的反面教材：任何解析失败（含 CF 403）都 `ignore.addIgnore(JAVID)`，永久跳过（`metadata.js:121-126` + `ignore.js`）。
- sakuramedia 正面做法：`JavdbAuthRequiredError` / `RETRYABLE_STATUS_CODES` / `missing data` / `no review` 分开，且 auth 失败只刷新 token 或提示配置，不把条目判死。

落地判断（建议落成枚举）：

| 判定 | 依据 | 动作 | 是否写负缓存 |
|---|---|---|---|
| `blocked` | HTTP 403/503；`document.title` 含 `Just a moment`；HTML 含 `cf-chl` / `challenge-platform` | 停批 + 60s 冷却 + 单探针 | **否** |
| `not_found` | 搜索页 0 结果，或详情页 200 且明确"404/不存在" | 记入负缓存，TTL 7 天 | 是 |
| `structure_changed` | 200 且无挑战标记，但关键选择器连续 2 次为空 | 全局熔断，提示"站点结构变更" | 否 |

配套去重：
- 本地 SQLite 以**规范化番号**为唯一键（采用 javranking 的 NFKC + 去分隔符比较键，`normalize-code.ts:27-35`）。
- 命中已抓记录直接跳过，**不打开详情页**（JAVClub 的查库前置）。
- 额外缓存 `番号 → 详情 URL / javdb_id`（sakuramedia 的 `ids.json` 思路），避免重复搜索。

---

## 6. 明确的"未找到"与局限

1. **三个仓库都没有 JavDB 网页详情页的 DOM 选择器**，也没有 `window.__NUXT__` / `__NEXT_DATA__` / JSON-LD 的字段路径。理由是：javranking 不抓 JavDB；JAVClub 抓 javbus；sakuramedia 走 App API 且只做榜单/评论。
2. **没有找到 JavDB App API 的签名算法源码**：插件是 Nuitka 编译的 `.so`，只能确认存在 `_sign / SIGN_PREFIX / jdsignature / device_*`，无法给出可直接复刻的实现。
3. **没有找到"每 N 条歇一下"的批量节流实现**：三个项目都是单请求级重试/限速，没有批处理调度器（sakuramedia 的同步任务是串行循环 + RateLimiter）。
4. javranking 的索引 JSON 字段来自 `src/lib/types.ts:18-28`，不是 JavDB 页面数据。
5. 二进制推断部分（字段路径、默认值）已标注置信度；默认值以插件 README 与二进制字段名互证，不排除版本差异。

---

## 附：关键源码位置索引

| 项目 | 文件 | 作用 |
|---|---|---|
| javranking | `wxt.config.ts:20-27` | manifest 权限，无 content_scripts |
| javranking | `entrypoints/sidepanel/App.tsx:141-146` | 对当前标签页 executeScript |
| javranking | `src/lib/extract-codes.ts:102-139` | 读 `innerText` + 正则 + Set 去重 |
| javranking | `src/lib/index-cache.ts:148-153` | 拉 `search-index.json` |
| javranking | `src/lib/normalize-code.ts:27-35` | 比较键归一 |
| JAVClub | `src/module/metadata.js:207-232` | javbus fetch + pRetry 5×20s |
| JAVClub | `src/module/metadata.js:248-300` | DOM 字段解析 |
| JAVClub | `src/module/metadata.js:112-126` | 番号查库 + 失败即 ignore |
| JAVClub | `src/module/ignore.js` | 永久负缓存 |
| JAVClub | `src/module/video.js:112` | 导入时触发抓取 |
| sakuramedia | `lib/features/settings/data/config_api.dart:243-280` | 客户端只列元数据源 |
| sakuramedia | `lib/core/metadata/metadata_source_error_dto.dart:4-31` | 失败原因 DTO |
| sakuramediabe | `plugin-sdk/stubs/src/plugins/extensions/metadata.pyi:16-29,67-69` | 元数据插件契约 |
| 插件市场 | `sakuramedia_javdb_comment-0.1.1/*.so` | `/api/v2/search`、`/reviews`、`id_cache` |
| 插件市场 | `sakuramedia_javdb_ranking-0.1.9/*.so` | `/api/v1/rankings`、`RateLimiter`、`request_interval_seconds` |
| 插件市场 | `sakuramedia_actor_metadata-0.2.1/*.so` | `attempts/next_attempt_at`、403/429 跳过、验证码中止 |
