/**
 * ESLint 在这个仓库里的定位：**只做语法与解析层体检，不产出一条"逼人动手"的告警。**
 *
 * ## 为什么一条规则都不留（2026-12-05 两次调整的结论）
 *
 * 1. `max-lines-per-function: 60` → 一次报 137 条；超长函数中位数 102 行、>150 的还有 52 个。
 *    这是这个项目的常态（画布 / 播放器 / 抓取状态机都是一段到底），**没有一条会被修**。
 * 2. 退回"每文件预算 + max-lines"确实安静了（151 → 0），却埋了个更隐蔽的坑：
 *    Agent 一旦多写 100 行撞到预算，就会撞上一个**没有标准答案的选择** ——
 *    要么去拆一个本来不打算拆的大文件（风险极高，且没有测试能兜），要么自己发明办法消警告。
 *    **护栏一旦不规定"报出来之后该做什么"，就等于在诱发各自发明的解法。**
 * 3. 所以这条信号从 lint 里撤掉，改由 `npm run doctor` 以**情报**形式给（>800 行几个、最大三个是谁）。
 *    doctor 是"想了解现状时"才跑的，永远不会在开发循环里逼人做动作。
 *
 * ## 加新规则的门槛（写死，免得将来又滑回去）
 *
 * 加任何规则前先回答一句：**它报出来之后，正确动作是什么？** 答不出来就别加；
 * 答得出来、但当前存量会大面积违规 ⇒ 那不是护栏，是先要做一次大重构 —— 先重构，再加规则。
 *
 * 现状：两个块只负责让 `.ts` / `.vue` 能被正确解析（模板里的 TS、SFC 的 `<script setup>`），
 * 语法写坏了会直接报 error —— 这是它现在还留着的唯一理由。
 */
const tsParser = require('@typescript-eslint/parser');
const vueParser = require('vue-eslint-parser');
const vue = require('eslint-plugin-vue');

module.exports = [
    {
        files: ['src/**/*.ts', 'electron/**/*.ts', 'shared/**/*.ts'],
        languageOptions: {
            parser: tsParser,
            ecmaVersion: 'latest',
            sourceType: 'module',
        },
        rules: {},
    },
    {
        files: ['src/**/*.vue'],
        plugins: { vue },
        languageOptions: {
            parser: vueParser,
            ecmaVersion: 'latest',
            sourceType: 'module',
            parserOptions: { parser: tsParser },
        },
        rules: {},
    },
];
