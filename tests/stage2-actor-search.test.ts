/**
 * 演员搜索（`src/views/Actors/actorSearch.ts`）的三条判据。
 *
 * 为什么值得单测：这三条都是"错了不会报错、只会搜不到人"的类型 ——
 * 拼音首字母算错、别名没进索引、多音字只取一个读音，界面上看起来完全正常。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildIndex, matchIndex } from '../src/views/Actors/actorSearch';

const rows = [
    { canonicalName: '三上悠亚', aliasRaw: ['三上悠亜', 'Yua Mikami'] },
    { canonicalName: '明日花キララ', aliasRaw: [] },
    { canonicalName: '重田', aliasRaw: [] },
];
const index = buildIndex(rows);
const hit = (q: string): string[] => matchIndex(index, q).map((r) => r.canonicalName);

test('拼音首字母命中主名（汉字名）', () => {
    assert.deepEqual(hit('ssy'), ['三上悠亚']);
});

test('汉字 + 假名混排：只打汉字部分的首字母也能中', () => {
    assert.deepEqual(hit('mrh'), ['明日花キララ']);
});

test('别名原文也进索引（罗马字写法）', () => {
    assert.deepEqual(hit('mikami'), ['三上悠亚']);
});

test('空格 / 标点不影响匹配（归一写法）', () => {
    // 库里存的是「三上悠亜」，输入带空格和异体字
    assert.deepEqual(hit('三上 悠亜'), ['三上悠亚']);
    assert.deepEqual(hit('三上・悠亜'), ['三上悠亚']);
});

test('多音字每个读音都收：重 = zhong / chong', () => {
    assert.deepEqual(hit('zt'), ['重田']);
    assert.deepEqual(hit('ct'), ['重田']);
});

test('空关键词返回全部；没命中返回空', () => {
    assert.equal(hit('').length, rows.length);
    assert.equal(hit('   ').length, rows.length);
    assert.deepEqual(hit('zzzzz'), []);
});

test('人名之间不串味：一个人名的两段拼不起来', () => {
    // 「三上悠亚」的 hay 里 SSY 与 YUA 相邻，用分隔符隔开 ⇒「SSYYUA」不该命中
    assert.deepEqual(hit('ssyyua'), []);
});
