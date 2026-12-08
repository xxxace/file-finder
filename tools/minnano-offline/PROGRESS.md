# minnano-offline 进度记录

> 任何中断（被拦／断电／上下文丢失）后，**先读这一页**再决定跑什么。详细结论见
> `docs/REVIEW-MINNANO-SCRAPER-2026-11-30.md`。

## 现在到哪一步了（2026-11-30 18:5x）

| 步骤 | 状态 | 判据 |
|---|---|---|
| `1_export_todo.py` | ✅ 可跑 | 入选 108 人（男 88 / 无头像 14 / 无作品 127 被淘汰） |
| `2_scrape_minnano.py` | ✅ 可跑 | 抽样 3 人字段 12/12 · 10/12 · 11/12 |
| `3_import_results.py` | ✅ 已 --apply ×3 | site_refs 105 / aliases 426；备份 `library-before-minnano-20261130-205306.sqlite` |
| 全量 108 人 | ✅ **收口：106 回收 / 2 废弃** | **106 / 108 回收（98%）**，另 2 人主人指定废弃（`unmatched.csv` 状态=已废弃）。剩 1 处库内重名待裁决：库内两个条目（2 部 / 1 部）是同一站点 id（纯数字，略），site_ref 只能挂一个。字段：罩杯 100%、身高/出道年/出演期 97~98%、生日 96%、所属 81%、趣味 63%、出身地 55%、血型 47% |
| 12-07 人工裁决 | ✅ 已导入 | 主人补齐 17 条 `source_address` → `--manual` 全 ok；另 3 人「更正」（示例演员A / 示例演员B / 示例演员C，站点 id 略）：先删旧 minnano ref+别名+旧 bio 键再导入，旧记录的 20 条别名已清。`results.jsonl` 250 条（顺带删掉 2 条指向已删演员的孤儿）；`unmatched.csv` 267 = 已回收 250 / 已废弃 11 / 未匹配 6。备份 `library-before-minnano-fix-20261207-152700.sqlite` |
| 12-02 增量 | ✅ 已导入 | 库涨到 263 人名单：已 ok 175 → 三批（30/30/18，`--gap 10`）新增 **56 回收**，累计 **231 / 263（88%）**；本篇无 blocked。剩 32 未回收（ambiguous 19 / not_found 13）→ `unmatched.csv` 手填地址走 `--manual`。本次 231 refs / 817 aliases，别名冲突 13 条跳过待裁决。备份 `library-before-minnano-20261202-164611.sqlite` |

## 清单怎么导出（别再手写一次性命令）

```bash
python 4_export_unmatched.py              # 108 人核对表：未匹配在前，已回收在后
python 4_export_unmatched.py --pending-only
```

⚠️ **它按 actor_id 保留你手填的 `source_address` / `备注`，只增不删。**
   （20:4x 我用一次性命令重写过一次 unmatched.csv，把那两列冲掉了 —— 所以固定成这个入口。）

## 人工指路（搜索救不回来的那些）

`unmatched.csv` 里填上 `source_address`（actress 页 URL），然后：

```bash
python 2_scrape_minnano.py --manual unmatched.csv
python 3_import_results.py --apply
```

跳过搜索、直接抓那一页 —— 本站对繁体/旧名/罗马字的名字搜索极不友好，人眼一次就有，代码怎么排阶梯都排不到。

## 下一步就两条命令

```bash
cd tools/minnano-offline
python 2_scrape_minnano.py --limit 30 --gap 10     # 分 4 批跑完 108 人
python 3_import_results.py --apply                 # 先关掉 FileFinder！
```

中途被打断：直接重跑同一条命令（已 ok 的会自动跳过）。
想重试没命中的：加 `--retry-failed`（只重试 not_found/ambiguous，不重试 blocked）。

## 已经踩平的三件事（别再"优化"回去）

1. **搜索端点**：`search_result.php?search_scope=actress&search_word=`。
   `search_actress.php` 是 404（旧脚本死在这里，还把 404 记成"查无此人"）。
2. **必须走代理**：直连被按 SNI 重置（同一 IP 换 SNI 就通）。默认 `--proxy http://127.0.0.1:7897`。
3. **本站搜索是字面匹配**：平假名整名搜不到，前两字能搜到（那边存的是片假名写法）。
   ⇒ 查询阶梯 = 主名/别名 token → 再退回**前两个字**；命中后仍必须精确比对。

## 已知未解决

- **本地主名是纯罗马字**（无汉字/假名线索可折）的：网站条目名与假名都没对上，落在 `ambiguous`（候选 87 条）。
  需要人工在本站确认一次，或补一个有汉字的别名进 `actor_aliases`。
- 同一人可能有两个条目（实测撞到 2 条）：脚本会两条都抓、取字段多的，另一条记在 `dup_ids`。
  真出现分歧要人工看一眼。
- `minnano_work_count` 这类"交叉校验"没做：该站详情页没有作品数（实测 0 个作品链接），
  只能在导入后用「演员作品数」间接看。
