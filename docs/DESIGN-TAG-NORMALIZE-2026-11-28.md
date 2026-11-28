# 类型归一（阶段 1）· 实现与裁决（2026-11-28）

> 交接文档的三阶段里第 1 步。零出网、只读真库副本验证。

## 结果

| 项 | 数 |
|---|---|
| 作品 | 116（八字段齐） |
| 原始类型串 | 118 |
| 归一后类型 | **117**（118 → 117） |
| `work_tags` 行 | 845 |
| 归并组 | 1（屁股 ← 美臀 / 屁股） |
| 改名 | 2（成熟的女人 → 熟女 · 辣妹 → 女生） |
| 首次重建耗时 | 7~8ms |

证据：`docs/probes/tag-normalize/report.txt`（探针在真库副本上跑，不写 `~/.file-finder`）。

## 三张表，不是四张

交接里写的 `tags / tag_aliases / tag_site_refs / work_tags`，实现**去掉了 `tag_site_refs`**：

- 那张表的语义是「站点自己的类型 id → 概念」（对标 `actor_site_refs`）。
- 但抓取链路从头到尾只拿到类型**文字**：`rules.ts` 的 `tags` 是 `multi` 文本收集，
  站点的 genre id 一个都没进来。词表里有 id，运行时的原始串里没有。
- 没有生产者的表 = 永远为空、将来会骗人的坑（想查「按站 id 归并」会发现查不出东西）。
  真到了要落 id 那天再加，一行 `CREATE TABLE` 的事。

站点维度没丢：`tag_aliases.source` 记录原始串来自哪套词表，要追溯照样能追。

## 身份与显示名分开

同一条原始串在两站可能落到**不同概念**（实测 987 个名字里 42 个），
同一个概念在两站也可能有**不同写法**。所以两个函数各管一件事：

- `keyOf(raw)` = 概念 key（= 词表 `translate` 列）。只用于聚合/筛选，不显示。
- `nameOf(key)` = 显示名。组内择优：**javbus 优先 → 更短 → 码位序**。

名字冲突（`美臀` 在 javbus 属「美臀」组、在 javdb 属「屁股」组）的裁决：
**收编名字更多的组优先** → 屁股组（2 个名字）胜，于是 `美臀` 和 `屁股` 合成一个类型。

为什么显示名不用 `translate` 本身：`translate` 是简体且个别有脏字符
（如 `淫乱?真实` 里那个问号），直接把库里的繁体名字全改一遍是 57/118 个，
而且会出现 `角色扮演 → Cosplay` 这种。显示名优先 javbus 原文后，改名只剩 2 个，
库里看到的仍是原来的措辞。规则只依赖词表、不依赖数据顺序 ⇒ 换机器/重建库结果一样。

## 重算不重抓

- `works.tags_json` 永远存站点原始串，是**唯一输入**。
- `library_meta.tag_taxonomy_version` = 词表内容 sha1 前 16 位。启动时对不上就
  清空三张派生表、按 `tags_json` 整体重算（7ms）。词表更新 ⇒ 下次启动自动生效。
- `work_tags` 只有一个写入点 `syncWorkTagsInConn`：刮削落库、快照合并、整体重建都走它。

## 词表来源

`electron/server/assistant/tagTaxonomyData.ts` —— JavSP（GPL-3.0）的
`data/genre_javbus.csv`(726) + `data/genre_javdb.csv`(667)，只留 `site/name/translate`，
去重 1253 行、33KB。打包成 `.ts` 字面量而不是 `.csv` 文件：`.csv` 进 asar 后
运行时按相对路径读会 ENOENT（ffmpeg 踩过同一个坑）。更新方法与解析约定写在文件头。

## 已知取舍

- `辣妹 → 女生` 是词表把两者并进一组（javbus 侧 `辣妹` 的 translate 就是 `女生`），
  显示名按码位序选中了 `女生`。不喜欢的话加一张覆盖表即可，不必改结构。
- 词表外的名字（站点自家活动标签）原样独立成类型，不猜、不丢。
- `getWorkDetail.tags` 现在给的是归一后的显示名；`works.tags_json` 仍是原始串。
