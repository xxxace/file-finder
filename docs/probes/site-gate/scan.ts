/**
 * 只读探针：验证「卡口扫描 / 容器作用域 / v1 兼容」这三条纯逻辑。
 *
 * 它证明不了"真能过年龄弹窗"（那要真机），只证明**判据本身写对了**：
 *   ① 老规则（只有 steps）仍是一条 direct 流程，行为不变
 *   ② 没有 gates ⇒ 一次都不扫（调用方契约：plan.gates 为空数组）
 *   ③ css / url / text 三种特征都能命中，且任一命中即算
 *   ④ 卡口动作被**容器**兜住：root = when 的 css 列表，目标在 root 里找
 *   ⑤ 普通步骤不带 scope，仍是 document.querySelector
 *
 * 用法（先 bundle，再跑）：
 *   node_modules/.bin/esbuild docs/probes/site-gate/scan.ts --bundle --format=esm \
 *     --platform=node --outfile=node_modules/.cache/ff-probe/gate.mjs
 *   node node_modules/.cache/ff-probe/gate.mjs
 */
import { prepareRun, buildScanScript, buildGateScript, type PlannedGate } from '../../../electron/server/assistant/gateScan';
import { buildStepScript, type SiteRule } from '../../../electron/server/assistant/rules';
import { blankRule, toPayload } from '../../../src/views/FileFinder/rules/ruleDraft';

let pass = 0;
let fail = 0;
function ok(name: string, cond: boolean, extra = '') {
    if (cond) { pass++; console.log(`  PASS  ${name}`); }
    else { fail++; console.log(`  FAIL  ${name}${extra ? '  ← ' + extra : ''}`); }
}

/** 在一个假的 document 上跑扫描脚本（脚本只用到 querySelector / body.innerText / location.href） */
function runScan(script: string, els: Record<string, unknown>, url: string, text: string) {
    const doc = {
        querySelector: (s: string) => (Object.prototype.hasOwnProperty.call(els, s) ? els[s] : null),
        body: { innerText: text },
    };
    const fn = new Function('document', 'location', `return ${script}`) as (
        d: unknown, l: unknown,
    ) => { hit: string[]; url: string };
    return fn(doc, { href: url });
}

// ---------------------------------------------------------------- ① v1 兼容
const v1: SiteRule = {
    id: 'legacy', name: 'legacy', enabled: true, transport: 'browser',
    detailUrl: 'https://x.test/{q}',
    steps: [{ act: 'goto', url: 'https://x.test' }, { act: 'type', selector: 'input#q', value: '{q}' }],
    fields: { cover: { candidates: [] } },
};
const p1 = prepareRun(v1, 'ABC-001');
ok('老规则 → 只有一条 direct 流程', p1.flows.length === 1 && p1.flows[0].id === 'direct');
ok('老规则两步都保留', p1.flows[0].steps.length === 2);

// ---------------------------------------------------------------- ② 无卡口 = 零扫描
ok('没有 gates ⇒ plan.gates 为空（调用方据此一次都不扫）', p1.gates.length === 0);

// ---------------------------------------------------------------- ③ 三种特征都能命中
const gates: PlannedGate[] = [
    { id: 'age', name: '年龄验证', on: 'auto', when: [{ css: '#age-gate' }], script: 'x' },
    { id: 'byurl', name: '按地址', on: 'auto', when: [{ url: '/age' }], script: 'x' },
    { id: 'bytext', name: '按文案', on: 'auto', when: [{ text: '已满 18' }], script: 'x' },
    { id: 'none', name: '不该命中', on: 'auto', when: [{ css: '#nope' }], script: 'x' },
];
const scan = buildScanScript(gates);
const r1 = runScan(scan, { '#age-gate': {} }, 'https://x.test/age/check', '本站需要您确认已满 18 岁');
ok('css 命中', r1.hit.includes('age'));
ok('url 正则命中', r1.hit.includes('byurl'));
ok('text 命中（抗随机类名的最后一道）', r1.hit.includes('bytext'));
ok('不存在的特征不命中', !r1.hit.includes('none'));

const r2 = runScan(scan, {}, 'https://x.test/v/abc', '普通详情页');
ok('什么都没命中时返回空数组', r2.hit.length === 0);

// ---------------------------------------------------------------- ④ 容器作用域
const gateScript = buildGateScript(
    { id: 'age', name: '年龄验证', on: 'auto', when: [{ css: '#age-gate' }, { css: '.modal--age' }], act: 'click', do: '.btn-ok' },
    'ABC-001',
);
ok('动作的 root 是 when 的容器列表', gateScript.includes('document.querySelector("#age-gate, .modal--age")'));
ok('目标在容器内找', gateScript.includes('root.querySelector(".btn-ok")'));

// ⑤ 普通步骤不受影响
const stepScript = buildStepScript({ act: 'click', selector: '.cover' }, 'ABC-001');
ok('普通步骤仍是 document 作用域', stepScript.includes('var root = document;'));
ok('普通步骤仍查原选择器', stepScript.includes('root.querySelector(".cover")'));

// ---------------------------------------------------------------- ⑥ 提交时过滤（前端口径）
// 空特征 = 永远不会命中；auto 没有 do = 点了没反应。这两类必须在保存前丢掉，
// 否则库里会堆一批"看着有、其实没用"的卡口。
const d = blankRule();
d.id = 'x'; d.detailUrl = 'https://x.test/{q}';
d.gates = [
    { id: 'a', name: '正常', when: [{ css: '#age' }], on: 'auto', act: 'click', do: '.ok' },
    { id: 'b', name: '自动但没目标', when: [{ css: '#x' }], on: 'auto', act: 'click' },
    { id: 'c', name: '人工只认不做', when: [{ css: '#login' }], on: 'human' },
    { id: 'e', name: '空特征', when: [{ css: '  ' }], on: 'human' },
];
const wire = toPayload(d);
const ids = (wire.gates ?? []).map((g) => g.id);
ok('auto 且有目标 ⇒ 保留', ids.includes('a'));
ok('auto 没目标 ⇒ 丢掉', !ids.includes('b'));
ok('human 没目标 ⇒ 保留（只认不做是有意义的）', ids.includes('c'));
ok('空特征 ⇒ 丢掉', !ids.includes('e'));

// ---------------------------------------------------------------- 汇总
console.log('');
console.log(`结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
