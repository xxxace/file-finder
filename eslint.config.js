/**
 * 最小护栏：只报**文件正在变大**，全部 warn，不阻断构建。
 * 不引 prettier、不加其他规则。
 *
 * ## 为什么去掉了 `max-lines-per-function`
 *
 * 2026-12-05 实测：它一次报 137 条（.ts 125 / .vue 12），超长函数的**中位数是 102 行**，
 * 超过 150 行的还有 52 个。这不是"几个漏网的"，而是这个项目的常态（画布渲染 / 播放器 /
 * 抓取状态机都是一段到底）。一条永远没人会修的告警只会训练人忽略 lint 输出 ——
 * 与其留着当墙纸，不如去掉。函数长度该不该看，等真要动那个函数时人眼一看就知道。
 *
 * ## 文件长度为什么用"每文件预算"而不是统一 800
 *
 * 存量 11 个文件按**当前代码行数 ×1.05** 各自封顶（`skipBlankLines`/`skipComments` 口径），
 * 它们不长大就不吭声；**新文件仍按 800 卡**。这就是棘轮：只拦增长，不逼人为了过 lint 去拆。
 * ⚠️ 真把某个文件改大了是合理的 ⇒ 把下面那一行的数字一起改掉（数字 = 当前 ×1.05，向上取整到 10）。
 */
const tsParser = require('@typescript-eslint/parser');
const vueParser = require('vue-eslint-parser');
const vue = require('eslint-plugin-vue');

/** 跳过空行与注释：算的是"真代码"长度 */
const maxLines = ['warn', { max: 800, skipBlankLines: true, skipComments: true }];
module.exports = [
    {
        files: ['src/**/*.ts', 'electron/**/*.ts'],
        languageOptions: {
            parser: tsParser,
            ecmaVersion: 'latest',
            sourceType: 'module',
        },
        rules: { 'max-lines': maxLines },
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
        rules: { 'max-lines': maxLines },
    },

    // ── 存量超限文件的"预算"（棘轮：只拦增长）────────────────────────────
    { files: ['electron/server/assistant/tagTaxonomyData.ts'], rules: { 'max-lines': ['warn', { max: 2720, skipBlankLines: true, skipComments: true }] } }, // 现 2590
    { files: ['electron/server/index.ts'], rules: { 'max-lines': ['warn', { max: 2110, skipBlankLines: true, skipComments: true }] } }, // 现 2010
    { files: ['electron/server/libraryRepo.ts'], rules: { 'max-lines': ['warn', { max: 1960, skipBlankLines: true, skipComments: true }] } }, // 现 1870
    { files: ['src/views/FileFinder/index.vue'], rules: { 'max-lines': ['warn', { max: 1990, skipBlankLines: true, skipComments: true }] } }, // 现 1900
    { files: ['src/views/Actors/ActorProfileView.vue'], rules: { 'max-lines': ['warn', { max: 1620, skipBlankLines: true, skipComments: true }] } }, // 现 1540
    { files: ['src/views/Lucky/index.vue'], rules: { 'max-lines': ['warn', { max: 1440, skipBlankLines: true, skipComments: true }] } }, // 现 1370
    { files: ['electron/server/nedb.ts'], rules: { 'max-lines': ['warn', { max: 1260, skipBlankLines: true, skipComments: true }] } }, // 现 1200
    { files: ['src/components/LuckyPack/index.vue'], rules: { 'max-lines': ['warn', { max: 1200, skipBlankLines: true, skipComments: true }] } }, // 现 1140
    { files: ['src/components/AlbumCoverTunnel/engine.ts'], rules: { 'max-lines': ['warn', { max: 1240, skipBlankLines: true, skipComments: true }] } }, // 现 1180
    { files: ['src/views/FileFinder/AssistantCoverModal.vue'], rules: { 'max-lines': ['warn', { max: 1140, skipBlankLines: true, skipComments: true }] } }, // 现 1090
    { files: ['src/views/Actors/index.vue'], rules: { 'max-lines': ['warn', { max: 1070, skipBlankLines: true, skipComments: true }] } }, // 现 1020
    { files: ['src/utils/sfx/engine.ts'], rules: { 'max-lines': ['warn', { max: 1060, skipBlankLines: true, skipComments: true }] } }, // 现 1010
    { files: ['electron/server/assistant/index.ts'], rules: { 'max-lines': ['warn', { max: 1000, skipBlankLines: true, skipComments: true }] } }, // 现 950
    { files: ['src/views/Settings/SiteRulesPanel.vue'], rules: { 'max-lines': ['warn', { max: 950, skipBlankLines: true, skipComments: true }] } }, // 现 900
    { files: ['src/views/Cache/index.vue'], rules: { 'max-lines': ['warn', { max: 940, skipBlankLines: true, skipComments: true }] } }, // 现 900
];
