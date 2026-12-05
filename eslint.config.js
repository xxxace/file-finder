/**
 * 最小护栏：只报文件/函数过长，全部 warn，不阻断构建。
 * 不引 prettier、不加其他规则 —— 这里只回答"哪里正在变大"。
 */
const tsParser = require('@typescript-eslint/parser');
const vueParser = require('vue-eslint-parser');
const vue = require('eslint-plugin-vue');

/** 跳过空行与注释：算的是"真代码"长度 */
const maxLines = ['warn', { max: 800, skipBlankLines: true, skipComments: true }];
/** 60 行：能一屏读完的函数长度 */
const maxLinesPerFunction = ['warn', 60];

module.exports = [
    {
        files: ['src/**/*.ts', 'electron/**/*.ts'],
        languageOptions: {
            parser: tsParser,
            ecmaVersion: 'latest',
            sourceType: 'module',
        },
        rules: {
            'max-lines': maxLines,
            'max-lines-per-function': maxLinesPerFunction,
        },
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
        rules: {
            'max-lines': maxLines,
            'max-lines-per-function': maxLinesPerFunction,
        },
    },
];
