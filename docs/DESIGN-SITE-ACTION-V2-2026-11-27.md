# 站内动作 v2 · 卡口特征库 + 接管兜底（2026-11-27）

> ⚠️ 本文是同日讨论稿。**实施口径以 `PLAN-SITE-ACTION-V2-2026-11-27.md` 为准**（§0 决议表 / §3 重构边界 / §4 分阶段）。两文冲突时，以 PLAN 为准。

> 一句话：把「一串死动作」换成「沿途逐卡口问一句：我认识这一页吗」。认识则执行库里那条动作；不认识就叫人，**并顺手把这次认出来的东西存进库**。
>
> 目标不是"覆盖所有站点"，而是**让第一次失败很便宜**（人点一下就过），第二次起自动。

---

## 一、五条问题 → 各自由哪个机制接住

| # | 现象 | 归属机制 | 现在的代码为什么接不住 |
|---|---|---|---|
| 1 | 年龄验证弹窗 | 卡口库（`on:'auto'`） | 五种动作里没有"条件"，关卡被当普通动作，撞上就整链失败 |
| 2 | 要求登录 | 卡口库（`on:'human'`） | 同上；且失败被报成 `timeout`，看不出是被墙挡了 |
| 3 | 关窗还在转圈 | 接管窗出口 + 前端 abort | `pick`/`record` 调用没传 `signal`，也没有取消按钮 |
| 4 | 封面在下一页 | 接管窗（允许导航） | 点选模式 `preventDefault` 掉了 click，走不到下一页 |
| 5 | 反爬/页面千变万化 | 卡口库 + 候选流程 | 字段有候选链，流程只有一条；改版只能手改 JSON |

---

## 二、两条判据（整套设计只靠这个，别再加规则）

### 判据 1：特征锚在**容器**，动作落在**容器内**

特征就是 CSS（class / id / 属性），这点成立。但**必须两级**：

- `when`：定位**这一页的脸** —— `#age-verify`、`.modal--login`、`body[data-gate]`
- `do`：定位**要点的东西** —— `.btn-confirm`

执行时用 `q(when).q(do)` 取，天然保证"目标在这页里面"。

> ⚠️ 只写一级（"页面上有 `.btn-confirm`"）是这类功能最经典的死法：正常详情页里也有个 class 相近的按钮，于是每次都被误点。**一条容器路径同时编码了"哪一页"和"点哪里"，不需要第二套字段。**

### 判据 2：扫描发生在**每一步执行前**，且必须能认出"点了没用"

扫描不是"进入页面时扫一次"，而是**每一个 step 执行前都扫一遍**：年龄弹窗常常在点进搜索结果之后才弹，入口处根本看不见。

⚠️ 扫描只在**页面稳定时**做（`!isLoading()` 且 `readyState === 'complete'`）。页面还在渲染时命中的那个 gate，很可能是个马上被移除的骨架/占位元素，照它点一下就把流程带跑偏了。

- 封顶口径是 **(step, gate) 对**，不是全局：同一对最多自动过 **3 次**。
- 同一 `(step, gate)` 连续命中、且页面指纹没变 ⇒ 判定这个按钮无效（隐藏/装饰元素）⇒ 立刻停手叫人，不再点第三次。
- 每次自动过完都回到**同一个 step 的前置扫描**重看一遍，**不假设点完就到了目标页**。

---

## 三、数据模型

`rules.json` 里每个站新增 `gates`（卡口库）与 `flows`（候选流程）；老字段 `steps` 保留兼容。

```json
{
  "id": "javbus",
  "name": "javbus",
  "detailUrl": "https://www.javbus.com/{q}",
  "gates": [
    {
      "id": "age",
      "name": "年龄验证",
      "when": [{ "css": "#age-verify" }, { "css": "body.is-adult-gate" }],
      "act": "click",
      "do": ".btn-yes",
      "on": "auto"
    },
    {
      "id": "login",
      "name": "需要登录",
      "when": [{ "css": "form[action*=\"login\"]" }, { "css": "#login-modal" }],
      "on": "human",
      "hint": "登录一次即可，cookie 会留在分区里"
    }
  ],
  "flows": [
    { "id": "search", "steps": [
        { "act": "goto", "url": "https://www.javbus.com" },
        { "act": "type", "selector": "input#search", "value": "{q}" },
        { "act": "press", "selector": "input#search", "key": "Enter" },
        { "act": "click", "selector": ".movie-box:first-child a" }
      ] },
    { "id": "direct", "steps": [] }
  ],
  "fields": { "cover": { "candidates": [] } }
}
```

| 字段 | 取值 | 说明 |
|---|---|---|
| `when[]` | CSS / URL 正则 / meta | **任一命中**即算"这一页是它"。多个候选 = 同一关卡的多种长相 |
| `act` | `click` / `type` / `press` / `wait` | 复用现有 `ActionStep`，不新造动作类型 |
| `do` | CSS 选择器，作用域被 `when` 兜住 | `type` 时配 `value`（支持 `{q}`） |
| `on` | `auto` / `human` | **维护者标注**：`human` = 命中就交给人（登录、验证码） |
| `hits` / `miss` | 数字 | 自愈统计，仅用于排序与判断特征是否在腐烂 |

> 「人工与否」是**特征的属性**，不是步骤的属性 —— 不设 `step.human`。口径见 `PLAN §2.4`。

**兼容**：老规则的 `steps` 读入时包装成 `flows:[{id:'default', steps}]`；`detailUrl` 仍可用，它只是 `direct` flow 的开头。不写 `gates` = 行为与今天完全一致。

---

## 四、运行循环

```
for flow of flows:                       # 候选流程按顺序试
  for step of flow.steps:
      gate(step):                        # ← 每一步执行前都过这道闸
          if 页面不稳定:   等稳定再扫（见判据 2）
          hits ← 一次 executeJavaScript 判完全部 gate
          if 命中 on:'human': 接管窗 → 回到 gate(step)
          if 命中 on:'auto':  执行 do → 等导航稳定 → 回到 gate(step)
          if 同一 (step,gate) 指纹未变: 停手叫人（判据 2）
      执行 step
  抽出封面
  if 有效: 成功
  if 未知拦截（没封面、也没命中任何 gate）: 接管窗（同 §五），顺手存一条 gate
全流程试完仍无封面 → 报失败，并说明停在哪一条 flow 的哪一步
```

⚠️ **一次 `executeJavaScript` 判完全部 gate**（在页面内 `querySelectorAll` 批量比），不要"每个 gate 一个 IPC 往返" —— 6 个站 × 8 个 gate × 每步一次会把预算吃光。
⚠️ 扫描本身**不读盘**（全在内存里的 `rules.json`），符合"零盘"前提。

---

## 五、接管窗（全系统唯一的人工入口）

同一个窗口同时承担：**过不了的卡口**、**要看一眼封面在哪**、**要改规则**。三个出口，缺一个就会变成今天那个转圈：

| 出口 | 行为 |
|---|---|
| 「弄好了，继续」 | 回 §四 重看一遍 |
| 「放弃这次」 | 立即 `abort`，前端**必须**显示为已取消，而不是失败 |
| 直接关窗 | 等同放弃（`win.on('closed')`） |
| 5 分钟无人操作 | 超时收工，报"没人管，已放弃" |

同时修掉现有三处硬伤：
1. `pick` / `record` 前端加 `AbortController` + 取消按钮（`request.ts` 注释早就写了"点选/录制要能取消"，调用方漏了）
2. 点选模式下**允许导航**：普通点击照常走，`Alt+点击`（或切到"点选模式"）才拾取 —— 两件事合一个窗，解决第 4 条
3. 接管结束时，把「这一页的 `when` 候选（命中的容器 + 标题 + 域名）」和「你点的那个元素」一起存成一条 gate

---

## 六、候选流程：哈希 URL 的解法

目标页地址不可推导时，`direct` 永远失效，只有 `search` 能走。所以：

- **主形态是流程序列，不是地址模板**。`{q}` 模板降级成"能一步到位时的快捷流程"。
- 多套长相 = 多条 flow 并列，按顺序试，第一条抽出有效封面即胜。旧的不删（站点可能分时段/分镜像返回不同版本）。
- 现在编辑器以 `{q}` 为中心（入口模板、变体插值、URL 预览）⇒ 重心要挪到"流程"上，这块是最大的 UI 改动。

---

## 七、要改的落点

| 文件 | 改什么 |
|---|---|
| `assistant/rules.ts` | 加 `Gate` / `Flow` 类型；`buildExtractScript` 加"一次判完全部 gate"的探测脚本 |
| `assistant/pageScripts.ts` | 接管脚本：允许导航 + 拾取并存特征候选 |
| `assistant/siteRecord.ts` | 接管窗三出口、超时、把结果落成 gate |
| `assistant/siteActions.ts` | 主循环换成 §四（有界 + 指纹去重） |
| `assistant/index.ts` | `pick`/`record` 的取消语义收敛成同一个"接管会话" |
| `Settings/SiteRulesPanel.vue` | 增加"卡口"区（列表 + 试跑单条）；`{q}` 模板降级到流程内 |
| `FileFinder/rules/ruleDraft.ts` | 加 `Gate`/`Flow` 草稿类型与 `cloneRule` 归一化；卡口行带「自动 / 人工」 |
| `utils/request.ts` 调用方 | 补 `signal` |

---

## 八、非目标

- 不做 RPA：不模拟鼠标轨迹、不破验证码、不自动输账号密码。**人能做的交给人。**
- 不做云端特征库（本地可导入导出，先把本地闭环跑通）。
- 不为"认出某站"做任何站点硬编码。

## 九、必须真机验的假设（未实测）

1. 合成 `click`（`el.click()`）能穿过遮罩层 —— 若能，年龄弹窗大多可自动过；若不能，需改成 `webContents.sendInputEvent`。
2. 接管窗里导航后脚本能否可靠重注入（现在靠 400ms 轮询重注入，理论上可以）。
3. `q(when).q(do)` 的命中率：容器选择器是否稳定（有的站点容器是随机 class）。
