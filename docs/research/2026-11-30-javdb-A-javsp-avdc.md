# javdb 抓取实现研究：JavSP / AVDC（源码级）

- 研究日期：2026-11-30
- 目的：解释「单发 2.4s 成功、批量 102 部中途被 Cloudflare 判可疑」的机制，并给出可落地的参数/判定改造。
- 方法：直接读 GitHub 源码（raw.githubusercontent.com），不看 README 当依据。两个仓库均为 Python + 静态 HTML 解析，**都不是** Electron/真实浏览器方案，这一点先记住，免得误抄。
- 读取情况：全部关键文件读取成功（见文末清单），无「读取失败」。

---

## 1. Yuukiy/JavSP

**一句话定位**：命令行批量刮削器，每部影片对多个站点**并发**发起一次抓取，单站内部**严格串行**；靠 `cloudscraper` + 从本机 Chrome 系浏览器解密出的 Cookie 过 Cloudflare。

### 1.1 怎么抓 javdb（完整链路）

目录习惯：`javsp/web/` = 站点抓取器（每站一个文件），`javsp/web/base.py` = 请求出口，`javsp/chromium.py` = 浏览器 Cookie 提取，`javsp/__main__.py` = 调度/重试。

链路：**搜索页 → 用搜索结果的 `video-title` 精确匹配番号 → 取对应 `a.box` 的 href → 请求详情页 → 全量 xpath 解析**，没有任何站内 API / JSON-LD / RSS。

`javsp/web/javdb.py:105-134`（搜索与精确匹配）：

```python
html = get_html_wrapper(f'{base_url}/search?q={movie.dvdid}')
ids = list(map(str.lower, html.xpath("//div[@class='video-title']/strong/text()")))
movie_urls = html.xpath("//a[@class='box']/@href")
match_count = len([i for i in ids if i == movie.dvdid.lower()])
if match_count == 0:
    raise MovieNotFoundError(__name__, movie.dvdid, ids)
elif match_count == 1:
    index = ids.index(movie.dvdid.lower())
    new_url = movie_urls[index]
    html2 = get_html_wrapper(new_url)
else:
    raise MovieDuplicateError(__name__, movie.dvdid, match_count)
```

注意：它**不校验搜索页第一条**，而是遍历标题做精确匹配；0 条=`MovieNotFoundError`，>1 条=`MovieDuplicateError`，这就把「番号不存在」和「页面结构变了」在语义上分开了（结构变了会变成 xpath IndexError/空列表，落到通用异常）。

字段来自详情页 DOM（`javsp/web/javdb.py:136-200`）：`h2/strong.current-title`、`img.video-cover`、`//div/strong[text()='日期:']` 的 `getnext()`、`時長`、`導演`、`片商`（FC2 用 `賣家`）、`發行`、`系列`、`類別`、`演員`（用 `♀` 符号过滤女优）、磁力链接。也就是**我们那 8 个字段全部能从详情页一次拿全**，不需要第二次请求。

### 1.2 a. 认证

需要登录态，但**不做账号密码登录**，而是**直接读本机浏览器的 Cookie 数据库**：

- `javsp/chromium.py:33-69` 扫描 Chrome/Edge/Vivaldi 等 `User Data/*/Cookies`，用 DPAPI（Windows）/AES-GCM（Linux）解密；
- `javsp/chromium.py:110-133` 只取 `javdb%.com` 域、未过期、且**必须含 `_jdb_session`** 的 Cookie：

```python
cursor.execute(f'SELECT host_key, name, encrypted_value, expires_utc FROM cookies WHERE host_key LIKE "{host_pattern}"')
...
expires = convert_chrome_utc(expires_utc)
if expires > now:
    d[name] = decrypter.decrypt(encrypted_value)
# Cookies的核心字段是'_jdb_session'
valid_records = {k: v for k, v in records.items() if '_jdb_session' in v}
```

- **登录页检测**在 `javsp/web/javdb.py:28-54`：`get` 用 `delay_raise=True`，然后自己判 `r.history and '/login' in r.url`。命中就 lazy 加载 cookie 池，`pop()` 换一份 Cookie 并**递归重试**；池空则 `CredentialError('所有浏览器Cookies均已过期')`。

```python
r = request.get(url, delay_raise=True)
if r.status_code == 200:
    if r.history and '/login' in r.url:
        ...
        item = cookies_pool.pop()
        request = Request(use_scraper=True)   # 必须新建实例，否则 cloudscraper 缓存旧 Cookie
        request.cookies = item['cookies']
        return get_html_wrapper(url)
    else:
        raise CredentialError('JavDB: 所有浏览器Cookies均已过期')
```

### 1.3 b. 请求节奏

- **调度粒度**：`javsp/__main__.py:125-140` 对同一部影片的每个站点起一个 `threading.Thread`，`th.join(timeout = retry * timeout)`。所以是「影片串行、站点并行」，**单个站点同一时刻只有 1 个请求在飞**，天然没有同站并发。
- **片间隔**：`javsp/__main__.py:523-524` + `config.yml:60`，每部影片抓完后 `sleep_after_scraping: PT1S`（1 秒）。
- **剧照间隔**：`config.yml:148` 的 `scrap_interval: PT1.5S`，仅用于额外剧照下载。
- **超时**：`config.yml:38` `timeout: PT10S`。
- **无随机抖动**：全仓库未发现 `random` 用于请求间隔（只有 `collect_actress_alias` 里 `random.random()` 造 1-10s，属一次性工具函数，不在主抓取链路）。
- **镜像域名切换**：`javsp/web/proxyfree.py:20-56`，`base_url` 失败时去 `jav524.app` 的 JS 里正则抓 `$officialUrl`，换一个免代理域名再试——这是「换域名」而非「换 UA/IP」。

### 1.4 c. Cloudflare

- `javsp/web/base.py:55-71`：javdb 专用 `cloudscraper.create_scraper()`，并包了一层 `_scraper_monitor`——**cloudscraper 抛异常时静默退回普通 `requests`**（不是 flaresolverr，不是真实浏览器）。
- `javsp/web/base.py:124-125`：明确的挑战页特征检测（仅模块级 `request_get` 用）：

```python
if r.status_code == 403 and b'>Just a moment...<' in r.content:
    raise SiteBlocked(f"403 Forbidden: 无法通过CloudFlare检测: {url}")
```

- javdb 走的是 `Request.get`（不走上面那个 403 检测），而是 `javdb.py:60-71` 自己看 403/503，还解析 `span.code-label` 识别 **error code 1020 = 日本 IP 被屏蔽**。
- **被拦后的动作：直接放弃，不等待、不换 UA、不重试。** `javsp/__main__.py:103-106`：

```python
except (SiteBlocked, SitePermissionError, CredentialError) as e:
    logger.error(e)
    break          # 不重试
```

- **没有站点级熔断**：下一部影片仍会照常打 javdb；只有「本片该站」被跳过。

### 1.5 d. 失败分类

`javsp/web/exceptions.py:1-48` 定义 6 类，处理动作由 `__main__.py:84-110` 决定：

| 异常 | 含义 | 动作 |
|---|---|---|
| `MovieNotFoundError` | 0 条精确匹配 | `break`，不重试 |
| `MovieDuplicateError` | 多条精确匹配 | `break` |
| `SiteBlocked` | 403/503/CF/地区封锁 | `break`（本片本站放弃） |
| `SitePermissionError` | 跳 `pay`，VIP 限定 | `break`；搜索页有兜底，能榨出标题/封面/评分 |
| `CredentialError` | Cookie 全过期 | `break` |
| `requests.exceptions.RequestException` | 网络错误 | `retry` 3 次 |
| 其它 `Exception` | 结构变化等 | `logger.exception`，**不重试** |

关键点：**只有网络异常重试，且 retry 循环体内没有 sleep**（`__main__.py:88-107`），所以 3 次是「瞬时重试」，不是指数退避。

### 1.6 e/f. 字段来源与增量

- 字段：**100% 详情页 DOM xpath**，无 API。
- 增量：`javsp/file.py:38-43` + `config.yml:22` `skip_nfo_dir: yes`——扫描时**整个文件夹里有任意 `.nfo` 就 `dirnames.remove(name)`**，直接不进入该目录。没有本地数据库，靠文件系统产物去重。

```python
if Cfg().scanner.skip_nfo_dir:
    if any(file.lower().endswith(".nfo") for file in os.listdir(os.path.join(dirpath, name)) if isinstance(file, str)):
        print(f"skip file {name}")
        dirnames.remove(name)
```

---

## 2. moyy996/AVDC

**一句话定位**：PyQt 桌面批量刮削器，**完全匿名、零 Cookie**，整批单线程串行；javdb 每个文件前硬等 3 秒，靠 `cloudscraper` 单次请求赌过盾。

### 2.1 怎么抓 javdb（完整链路）

目录习惯：`Getter/` = 站点抓取器，`Function/getHtml.py` = 请求出口，`Function/Function.py` = 站点路由/fallback，`AVDC_Main.py` = UI + 批量循环 + 失败处理。

链路：**搜索页 `https://javdb.com/search?q={番号}&f=all` → 遍历 `div.grid-item.column` 用 `div.uid` 文本精确匹配 → 拼 `https://javdb.com` + href → 详情页加 `?locale=zh` → DOM 解析**。

`Getter/javdb.py:161-190`：

```python
htmlcode = get_html_javdb('https://javdb.com/search?q=' + number + '&f=all')
counts = len(html.xpath('//div[@id="videos"]/div[@class="grid columns"]/div[@class="grid-item column"]'))
if counts == 0:
    raise Exception('Movie Data not found in javdb.main!')
for count in range(1, counts + 1):
    number_get = html.xpath(... + '/a[@class="box"]/div[@class="uid"]/text()')[0]
    if number_get.upper() == number.upper():
        movie_found = 1
        break
result_url = 'https://javdb.com' + html.xpath('//*[@id="videos"]/div/div/a/@href')[count - 1]
html_info = get_html_javdb(result_url + '?locale=zh')
```

字段全部来自详情页 DOM（`Getter/javdb.py:9-142`）：`h2/strong`、`img.video-cover`、`strong[text()="演員:"]`、`"片商:"/"Maker:"`、`"發行:"`、`"時長"`、`"系列:"`、`"類別:"`、`"導演:"`、`"番號:"`。**注意：简介和评分不来自 javdb**，而是每个番号额外 POST 一次 jav321：

`Getter/javdb.py:144-158, 200-202`：

```python
response = post_html("https://www.jav321.com/search", query={"sn": number})
...
else:  # 其他，收集评分、简介
    outline, score = getOutlineScore(number)
```

→ 即 **AVDC 每部片对 javdb 是 2 个请求，另外对 jav321 至少 1 个 POST**（简介为空还会再打 dmm）。这解释了为什么「请求数」很容易翻倍。

### 2.2 a. 认证

**没有认证。** 全仓库 `grep cookie` 只有 `get_html(url, cookies=None)` 一个形参，实际调用处（javdb/javbus）从不传。`Getter/javdb.py` 用 `get_html_javdb(url)`：

```python
def get_html_javdb(url):
    scraper = cloudscraper.create_scraper()
    response = scraper.get(url)      # 无 headers、无 timeout、无 retry、无 cookie
    html = response.text
    return html
```

→ 每次请求**新建一个 scraper 实例**，不保存/复用任何会话，更没有「登录页检测」。这也是它不需要处理 Cookie 失效的原因——它根本没登录，被拦了也识别不出来。

### 2.3 b. 请求节奏

- **整批串行**：`AVDC_Main.py:1627` `for movie in movie_list:` → `Core_Main` → `get_json_data`，单线程一条一条。
- **javdb 专属固定等待**：`AVDC_Main.py:1421-1425`：

```python
def get_json_data(self, mode, number, config, appoint_url):
    if mode == 5:  # javdb模式
        self.add_text_main('[!]Please Wait Three Seconds！')
        time.sleep(3)
    json_data = getDataFromJSON(number, config, mode, appoint_url)
```

→ **3 秒固定间隔，无抖动、不区分搜索/详情**；其它站点无此等待。
- **超时/重试**：`config.ini` `timeout = 7`、`retry = 3`；`Function/getHtml.py:58-71` 是 `while i < retry_count` 的**无间隔立即重试**。
- 无按站点限速表，无并发池。

### 2.4 c. Cloudflare

- 唯一手段是 `cloudscraper`（`Function/getHtml.py:38`），**没有挑战页检测、没有 403 分支、没有退避、没有换 UA、没有 flaresolverr**。
- 被拦的后果非常隐晦：CF 返回的 HTML 里没有视频格子 → `counts == 0` → 抛 `Exception('Movie Data not found...')` → 上层把 `title` 置空 → **被归类为「未找到」，文件被移进 failed 文件夹**。也就是说 AVDC 会**把「被拦」误判成「番号不存在」**，然后继续打下一个——这恰好是我们这次批量「越跑越黑」的加速器。
- 唯一的熔断在更外层，而且是「一刀切」：`AVDC_Main.py:1645-1646`

```python
elif result == 'error':
    break        # 直接终止整批（剩余文件不再处理）
```

`result == 'error'` 只在 `json_data['website'] == 'timeout'` 时产生（`AVDC_Main.py:1523-1526`），即**网络层失败才停，被 CF 拦（伪装成 not found）反而不会停**。

### 2.5 d. 失败分类

只有三档，且靠字符串哨兵：

`Getter/javdb.py:231-241`：

```python
except TimeoutError:
    dic = {'title': '', 'website': 'timeout'}
except Exception as error_info:
    print('Error in javdb.main : ' + str(error_info))
    dic = {'title': '', 'website': ''}
```

`AVDC_Main.py:1522-1534`：

| 条件 | 判定 | 动作 |
|---|---|---|
| `website == 'timeout'` | 网络/代理失败 | 返回 `'error'` → **外层 break 整批** |
| `title == ''` | 未找到（含被拦、结构变化） | 移入 failed 目录，`return 'not found'`，继续 |
| `cover` 非 http | 封面缺失 | 抛异常 → except → 移 failed |

→ **没有「被拦」这个类别**，也没有「结构变化」这个类别；三种完全不同的故障被压成同一个 `title=''`。

### 2.6 e/f. 字段来源与增量

- 字段：详情页 DOM；简介/评分走 jav321 POST（见 2.1），封面兜底可走 avsox（`Getter/javbus.py:135-155`）。**无 javdb API/JSON**。
- 多站 fallback：`Function/Function.py:139-212`，`mode==1` 时按站点链逐个试，前一个 `title==''` 才换下一个（例如 `javbus → jav321 → xcity → javdb → avsox`）。这会让「被拦」触发更多站点请求。
- 增量/去重：
  - 成功 → 文件被 `shutil.move` 到 `JAV_output/`；失败 → 移到 `failed/`。**靠移动源文件实现「已处理」**，重跑时 `movie_lists()` 扫不到就不再做。
  - `AVDC_Main.py:1136-1139` 另外做了 `.nfo` 幂等：目标目录已有同名 nfo 就 `return`，不重复写。

---

## 3. 横向对比

| 维度 | JavSP | AVDC | 我们（现状） |
|---|---|---|---|
| 认证 | 读本机浏览器 Cookie（解密 DB），`_jdb_session` 必须在且未过期；跳 `/login` 即换 cookie 重试 | 无认证、零 Cookie、每次新建 scraper | 持久化分区 cookie，单份 |
| 登录页检测 | 有（302→`/login`），池空抛 `CredentialError` | 无 | 无（猜测式） |
| 并发 | 影片串行；同片多站并行；**同站并发=1** | 全局串行 | 同主机 2 窗口 |
| 间隔 | 每片 1s + 每站串行；无抖动 | javdb 固定 3s；无抖动；其它站 0s | 发起间隔 1200ms；无抖动 |
| 超时 | 10s | 7s（javdb 那条路径甚至没设 timeout） | 16s×3 |
| 重试 | 3 次，仅网络异常，**无退避** | 3 次，**无退避**；javdb 抓取无重试 | 有预算式重试 |
| 被拦动作 | 立即放弃该片该站，不换 UA，无站点熔断 | 识别不出，当成「未找到」继续打；网络错误才 `break` 整批 | 记 blocked 后继续（8 次） |
| CF 手段 | cloudscraper + 失败回退 requests；403/503 + code 1020 + `Just a moment` 判定 | 仅 cloudscraper；无判定 | 隐藏 BrowserWindow（真浏览器） |
| 熔断 | 无 | 有（仅 timeout → 停整批） | 无 |
| 字段来源 | 详情页 DOM 全字段 | 详情页 DOM + jav321 简介/评分 + avsox 封面兜底 | 详情页内置脚本 |
| 增量 | 目录含任意 `.nfo` 即整目录跳过 | 移动文件到成功/失败目录 + nfo 已存在则跳过 | 本地库 |
| 换域名 | 有（proxyfree 抓 `$officialUrl`） | 无 | 无 |

**结论**：两个仓库都不比我们「技术先进」——它们同样被 Cloudflare 折磨，只是**用更慢的节奏和更保守的放弃策略换稳定**。真正值得抄的是它们的「节奏数值」和「被拦后的止损纪律」，不是抓取技术。

---

## 4. 对我们最值得抄的 3 条

### ① 把 javdb 的单站节奏从 1200ms 提到 3000ms，并降并发到 1

- 依据：AVDC 在 javdb 模式**每个文件前固定 `sleep(3)`**（`AVDC_Main.py:1423-1424`），且整批串行；JavSP 同站并发恒为 1、每片再 1s（`config.yml:60`）。两者都**没有**「2 个窗口同时飞同一站点」。
- 具体改法（`electron/server/assistant/queue.ts`）：
  - `MAX_ACTIVE_PER_HOST['javdb.com']`: `2` → `1`；
  - 同主机「发起间隔」`1200` → `3000`，再加 `0~1200ms` 随机抖动（`3000 + Math.random()*1200`）；
  - 搜索页→详情页这两步之间额外插 `800~1500ms`（模拟点击，而不是连发）；
  - 每完成 30 部插入一次 `20~40s` 长休。102 部从 ~6 分钟拉长到 ~9 分钟，但按 JavSP/AVDC 的经验这是「能跑完」的量级。

### ② 把 `blocked` 变成硬止损：不重试当前番号 + 连续 2 次整站熔断 10 分钟

- 依据：JavSP 收到 `SiteBlocked` 直接 `break`，绝不重试（`__main__.py:103-106`）；AVDC 在 `error` 时直接 `break` 整批（`AVDC_Main.py:1645`）。两者都**没有**「被拦后立刻再发一次」的行为。
- 具体改法：
  - `javdb:blocked cloudflare` → 当前番号**不重试、不换 UA**，标记 `skipped:blocked`（区别于 `failed`，避免污染失败率）；
  - 维护站点级计数器：**连续 2 次 blocked → 暂停 javdb 10 分钟**；再次触发则 20 分钟、40 分钟封顶；
  - 暂停期间队列**继续跑其他站点**，javdb 任务挂起而不是失败；熔断解除后从断点续跑；
  - 只有 `timeout`/`ECONNRESET` 才允许重试（对齐 JavSP「仅网络异常重试」）。

### ③ 批次开跑前做一次「登录态探针」，失效就直接中止而不是批量失败

- 依据：JavSP 不靠猜——先看是否 302 到 `/login`（`javdb.py:34`），再看 Cookie 里有没有 `_jdb_session` 且未过期（`chromium.py:129-130`）。
- 具体改法：
  - 批量开始前 `GET https://javdb.com/users/profile`（用现有 `persist:assistant` 分区），判定成功条件：`status===200 && !redirectedToLogin && 页面含 user-profile 节点`；
  - 同时校验 cookie 中存在 `_jdb_session` 且 `expires` 未来时间；
  - 任一不满足 → **整批不启动**，UI 提示「javdb 登录态已失效，请重新登录」，并保留断点；
  - 抓到第 N 部时若详情页被重定向到 `/login`，按 ② 熔断 + 提示重登，而不是把剩下 80 部全刷成失败。

> 备注（不占三条名额）：JavSP 的 `proxyfree` 换镜像域名（`web/proxyfree.py:48-56`）值得留作后手——如果 3000ms+熔断后仍被拦，换域名比换 UA 更接近它们验证过的路径；但会引入「数据源域名漂移」，需要额外校验页面指纹，暂不做。

---

## 附：读取清单

| 仓库 | 文件 | 状态 |
|---|---|---|
| JavSP | `javsp/web/javdb.py`（333 行） | 已读 |
| JavSP | `javsp/web/base.py`（271 行） | 已读 |
| JavSP | `javsp/web/javbus.py`、`javsp/web/exceptions.py` | 已读 |
| JavSP | `javsp/chromium.py`（141 行） | 已读 |
| JavSP | `javsp/__main__.py`（节选 70-160 / 380-560） | 已读 |
| JavSP | `javsp/config.py`、`config.yml`、`javsp/file.py`、`javsp/web/proxyfree.py` | 已读 |
| AVDC | `Getter/javdb.py`（367 行） | 已读 |
| AVDC | `Function/getHtml.py`（96 行）、`Function/Function.py` | 已读 |
| AVDC | `AVDC_Main.py`（节选 1100-1685） | 已读 |
| AVDC | `Getter/javbus.py`、`config.ini` | 已读 |

未找到 / 无法确认：
- JavSP 是否有「站点级连续失败熔断」：**未找到**（`__main__.py` 无站点级计数器）。
- AVDC 是否支持 javdb 登录 Cookie：**未找到**（`get_html_javdb` 无 cookies 形参）。
- 两仓库是否使用 javdb 站内 JSON/API 取字段：**均未找到**，全部 DOM xpath。
- 两仓库是否有随机抖动：主抓取链路**均未找到**（仅 JavSP 一次性女优别名工具有 `random`）。
