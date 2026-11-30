# JavDB 离线拟人化补全工具

独立于 Electron 主进程的离线补全工具链，支持去重导出、拟人化抓取（含本机代理、URL 去多余斜杠、镜像证书失败回退官网、JSONL 断点续传）以及结果回导。

## 安装依赖

```bash
cd tools/javdb-offline
pip install -r requirements.txt
```

## 使用步骤

### 0. 登录（javdb 2026-11-30 起要求登录，含验证码）
```bash
python 0_login.py
```
- 弹出本机 Chrome 窗口，手动输账号密码 + 过验证码；
- 登录成功自动存 `javdb-cookie.txt`（已 gitignore，不入库），抓取脚本自动读取。

### 1. 导出待补全名单（来源=扫描缓存）
```bash
python 1_export_todo.py
# 默认缓存 ~/.file-finder/cache.sqlite、资料库 ~/.file-finder/library.sqlite，可覆盖：
# python 1_export_todo.py --cache "...cache.sqlite" --db "...library.sqlite"
```
- 番号来源 = 扫描缓存记录（与主应用同款 parseTitle 候选链抽取、去重）；
- 资料库只用来剔除已抓齐的，防止重复劳动；
- 不符合格式的剔除到 `ignored.txt`（每行 番号+原因），控制台按原因分组展示。

### 2. 离线拟人化抓取（走本机非日本节点代理）
```bash
python 2_scrape_javdb.py --proxy http://127.0.0.1:7890
```
- 默认节奏：长尾分布间隔（中位 15s、拖到 45s）+ 12% 概率额外停 45~120s + 每 12 部休息 1~3 分钟；`--limit` 单批上限默认 30 部。
- **每日建议 ≤3 批（90 部）**：11-30 主号 60 多部后被停用 24 小时，间隔调再大也顶不住总量猛冲。
- 支持 `--mirrors https://镜像1,https://镜像2`，镜像任何失败（含 403/429/Cloudflare 挑战）自动回退官网 `https://javdb.com`。
- 只精确匹配番号，搜不到记入 `failed.jsonl`（reason=not_found），重跑默认跳过；要重试加 `--retry-failed`。
- 结果逐行追加到 `results.jsonl`，中断后直接重跑即可断点续传；`summary.csv` 每 10 部增量刷新，中断也有预览。

### 3. 导入回应用数据库
> ⚠️ 请先关闭 FileFinder 应用，避免 SQLite 锁冲突。

```bash
python 3_import_results.py
```
