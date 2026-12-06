/**
 * 管理助手 · 卡口（门槛）扫描与执行计划
 * ===========================================================================
 * 纯逻辑层：只生成要注入页面的脚本，不碰窗口、不碰 IO —— 所以能被探针直接单测。
 *
 * 判据（2026-11-27 与主人定死，别再加规则）：
 *   1. 特征锚在**容器**，动作落在容器内 ⇒ 用 `when` 的 css 列表拼成 scope，交给
 *      `buildStepScript(..., scope)`，天然保证"要点的东西在这一页里"。
 *   2. 扫描在每个 step 执行前跑（由 `runSteps` 调），`gates` 为空时一次都不跑。
 */
import {
    buildRuleScript, buildStepScript, flowsOf,
    type ActionStep, type Gate, type QueryTransform, type SiteRule,
} from '../stores/rules';
import { expandUrl } from '../lib/urlTemplate';

/** 一步动作（脚本已生成，执行时只跑一次） */
export interface PlannedStep { act: string; script: string; waitSelector?: string }

/** 一条卡口：带着 `when` 与预生成的脚本（`on:'human'` 没有脚本，命中即停） */
export interface PlannedGate {
    id: string;
    name: string;
    on: 'auto' | 'human';
    hint?: string;
    when: Gate['when'];
    script?: string;
}

/**
 * 一次扫描判完全部卡口。
 * ⚠️ 必须在**页面稳定后**调用（半渲染时的骨架元素会把流程带偏，见 PLAN 判据 2）。
 */
export function buildScanScript(gates: PlannedGate[]): string {
    const list = gates.map((g) => ({
        id: g.id,
        css: g.when.map((w) => w.css).filter(Boolean),
        url: g.when.map((w) => w.url).filter(Boolean),
        text: g.when.map((w) => w.text).filter(Boolean),
    }));
    return `(function(){
  var G = ${JSON.stringify(list)};
  var href = location.href, txt = null, out = [], i, j;
  function bodyText(){
    if (txt === null) { try { txt = (document.body && document.body.innerText) || ''; } catch (e) { txt = ''; } }
    return txt;
  }
  for (i = 0; i < G.length; i++) {
    var g = G[i], hit = false;
    for (j = 0; j < g.css.length && !hit; j++) { try { if (document.querySelector(g.css[j])) hit = true; } catch (e) {} }
    for (j = 0; j < g.url.length && !hit; j++) { try { if (new RegExp(g.url[j], 'i').test(href)) hit = true; } catch (e) {} }
    for (j = 0; j < g.text.length && !hit; j++) { if (bodyText().indexOf(g.text[j]) >= 0) hit = true; }
    if (hit) out.push(g.id);
  }
  return { hit: out, url: href };
})()`;
}

/** 卡口动作的脚本：作用域 = `when` 里所有 css 拼成的选择器列表（任一命中即容器） */
export function buildGateScript(g: Gate, query: string, transform?: QueryTransform): string {
    const scope = g.when.map((w) => w.css).filter(Boolean).join(', ');
    const step = {
        act: g.act || 'click',
        selector: g.do || '',
        value: g.value || '',
        key: g.key || 'Enter',
    } as unknown as ActionStep;
    return buildStepScript(step, query, transform, scope);
}

export interface PreparedRun {
    /** 起点地址（流程自己带 goto 时仍从这儿进） */
    url: string;
    flows: { id: string; steps: PlannedStep[] }[];
    gates: PlannedGate[];
    extractScript: string;
}

/**
 * 规则 → 可执行计划。试跑与批量补封面**共用这一份**，保证两边拼法永不漂移。
 */
export function prepareRun(rule: SiteRule, query: string): PreparedRun {
    const gates: PlannedGate[] = (rule.gates ?? []).map(g => ({
        id: g.id,
        name: g.name || g.id,
        on: g.on,
        hint: g.hint,
        when: g.when,
        script: g.on === 'auto' ? buildGateScript(g, query, rule.queryTransform) : undefined,
    }));
    const flows = flowsOf(rule).map(f => ({
        id: f.id,
        steps: f.steps.map(s => ({
            act: s.act,
            script: buildStepScript(s, query, rule.queryTransform),
            waitSelector: (s.act === 'type' || s.act === 'click' || s.act === 'press')
                ? (s as { selector?: string }).selector
                : undefined,
        })),
    }));
    return {
        url: expandUrl(rule.detailUrl, query, rule.queryTransform),
        flows,
        gates,
        /**
         * ⚠️ 必须走 `buildRuleScript`（= 优先 `rule.script`，其次字段选择器），
         *    不能只 `buildExtractScript(rule.fields)` —— javdb 这种用自定义脚本抽
         *    `<strong>键:</strong>` 的站，字段选择器是空的，计划路径会把字段全抽丢。
         */
        extractScript: buildRuleScript(rule),
    };
}
