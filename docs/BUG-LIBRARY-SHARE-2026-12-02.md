# BUG：同一部片在多个盘时，只有一块盘能共享到资料（已修）

> 2026-12-02 · 业主反馈 → 已按最小切口实现。
> 脱敏：番号记作 `ABCD-123`，盘序列号记作 `<盘A>`/`<盘B>`/`<盘C>`，演员目录记作 `<女演员X>`。

## 一、结论

**"按编码共享"只实现了数据层，没实现寻址层。**

- 数据层是对的：`works.work_key` 就是归一化番号（`parseTitle` 产出，如 `ABCD-123`），天然全局唯一。
- 寻址层漏了：前端打开作品时传的是**路径**（`/library/work?path=`），而后端 `findWorkKeyByDiskPath()`
  **只翻 `work_locations` 表**，从不回落到"用文件名解析出的番号去 `works` 查"。
- 而 `work_locations` 是**懒登记**的：只有「扫过 / 写过」那块盘时才落行
  （`scan` 的 metadata 模式 `workRelOf`、`apply` 写盘成功后）。**切换盘时它不会补登记**。

于是：资料在库里明明只有一份、内容完整，但那块盘没有位置行 ⇒ 定位失败 ⇒ 资料栏空白。

## 二、证据（实测级）

1. `works` 里目标作品存在，资料完整（`meta_source`、`meta_updated_at` 均非空），
   **但 `work_locations` 只有 1 行**（`<盘A>`）。
2. `cache.sqlite` 里同番号条目**有 3 条**，分属 `<盘A>` / `<盘B>` / `<盘C>`
   （`<片库>/<女演员X>/ABCD-123`、`<临时库>/<女演员X>/ABCD-123`、`<新库>/<女演员X>/ABCD-123`）。
   说明盘上确实是同一部片的三份。
3. 全库 `locations / work_key` 分布：940 个作品 1 个位置、44 个 2 个、13 个 3 个
   ⇒ **多数作品从来没有第二个位置**，共享只对"当初扫过的那块盘"生效。

复现命令（只读本地 sqlite，零读盘）：

```bash
node -e "const{DatabaseSync}=require('node:sqlite');const d=new DatabaseSync(process.env.USERPROFILE+'/.file-finder/library.sqlite',{readOnly:true});
console.log(d.prepare('SELECT work_key,COUNT(*) n FROM work_locations GROUP BY work_key HAVING n>1').all().length)"
```

## 三、为什么"补全资料"也救不了

`scanMissingMetadata()` → `evaluateMetadataDocs()` 的跳过判据是
`if (known.get(workKey)) continue;`（`scan.ts:642`）——**按番号查全表状态，跨盘共享，判断本身完全正确**。

问题在副作用：**跳过时只跳过了抓取，没有顺手把"当前这个位置"挂到已有作品上**。
所以那条路既不会重复抓（对的），也不会补位置（漏的）。

结论：判据对、副作用漏。这是本 bug 的第二层成因，也是为什么"我在别的盘也点过补资料，还是空的"。

## 四、实际改动（`electron/server/libraryRoutes.ts`）

只改寻址判据，不新增机制、不新增表、不新增写路径。

1. **读侧兜底（主修）**：新增 `findWorkKeyByIdentity()` —— 位置表落空时，把这一层的名字交给
   `parseTitle()` 拿番号，`works` 里真有这条才返回。
   新增 `findWorkKeyUnderSerial()` 把"逐级 + 位置表 → 番号兜底"收敛成**唯一实现**，
   `?path=` 的每个候选层、锚点、`?serial&relPath` 三条入口全走它（原来 `?serial&relPath` 连逐级都没有）。
2. **兜底只读（自查出的副作用，必须堵）**：定位结果带 `fromTable` 标记，只有"位置表认出来"的
   才允许进入 `relocateStaleWorkLocations`。否则从盘 B 打开一次，就会把盘 A 的真实位置删掉、
   改写成盘 B —— 打开一下把库改坏。
3. **自愈索引补漏**：`buildWorkIndex()` 的 `type !== 'work'` 换成 `!isWorkEntry(it)`
   （`folderClassify.ts` 的现成判据：`work`，或旧缓存的 `image` + 非空 `files`）。
   只认 `work` 会让旧卡永远进不了索引，与消费侧判据一宽一窄。
4. **自愈判据与场景对齐**：`relocateStaleWorkLocations()` 从"全局唯一"改成
   "**同盘唯一**优先，其次全局唯一，都不成立不动"。多盘同名时"全局唯一"永远不成立，
   原判据等于让自愈对最常见的失配（盘内改名）失效。

**没做**：`evaluateMetadataDocs` 跳过时补登记位置。它只在用户主动点「补全资料」时生效，
且要改 `ScanResult` 契约 —— 属于"让位置表变全"的产品增量，不是本 bug 必需。
位置清单因此仍只显示**登记过的**位置（懒登记语义），见坑 3。

`?key=` 入口的既有自愈行为未动。

## 五、顺带查出的其它坑

| # | 坑 | 证据等级 | 处置 |
|---|---|---|---|
| 1 | `buildWorkIndex()` 只收 `type === 'work'`，但消费侧认 `work \| image` | 静态 + 实测（目标作品三条缓存全是 `image`） | **已修**：改用 `isWorkEntry()` |
| 2 | `relocateStaleWorkLocations()` 要求"全缓存唯一命中"，多盘同名必然放弃 | 静态 + 实测 | **已修**：同盘唯一优先 |
| 3 | 资料面板「位置」只显示已登记位置（修好寻址后仍是 1/3） | 实测 | **保留**。懒登记语义：位置是"经过我手的那些"，不是全盘事实。要变全得另做（见第四节"没做"） |
| 4 | 7 条孤儿 `work_locations`（`work_key` 在 `works` 里不存在） | 实测 | **不是 bug**。`clearWorkMeta()` 有意保留位置（`libraryRepo.ts:1126` 注释），等重新收集 |
| 5 | `workRelOf()` 对裸文件给的是"未来会建的番号夹"路径 | 推理，**未实测** | 未动。当前靠坑 2 的保守判据兜着 |

## 六、验证

- `npm run typecheck`：0 error。
- `npm test`：**89/89**（新增 2 个用例）。
- `tests/stage4-library-routes.test.ts` 新增：
  1. 三盘同番号、位置只在盘 A ⇒ 盘 B / 盘 C、以及"点封面图"路径都能拿到同一份资料；
     `?serial&relPath` 一样；演员目录 / 未入库番号仍按原行为不命中。
  2. **兜底只读**：打开盘 B 后盘 A 的位置记录必须原样；同盘改名仍能自愈。
     该用例做过反向验证（临时去掉 `allowRelocate` 守卫 ⇒ 立刻变红）。
- 真实库验证（只读脚本，零读盘）：目标作品三条路径分别位于三块盘，
  改前只有 1 条能命中位置表；改后三条都解析到同一 `work_key`。
- ⚠️ **未真机目视**：需在 app 里从重复盘点开同一部片，确认资料栏有内容。
