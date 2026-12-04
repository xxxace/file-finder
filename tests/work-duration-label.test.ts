/**
 * 时长显示归一化（2026-12-04）
 *
 * 判据：同一个字段的三种真实来路都要在卡片上读成「N 分钟」，认不出的写法**原样返回**
 * （宁可保留原文，也不把「2時間」猜成 2 分钟）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { durationLabel } from '../src/components/WorkPreview/durationLabel';

test('三种真实来路都归一成「N 分钟」', () => {
    assert.equal(durationLabel('29'), '29 分钟');            // 主人手填
    assert.equal(durationLabel('150 分鍾'), '150 分钟');      // javdb 繁体
    assert.equal(durationLabel('120 minute(s)'), '120 分钟'); // javbus 英文
});

test('已有单位/空格/大小写不重复加单位', () => {
    assert.equal(durationLabel('120分钟'), '120 分钟');
    assert.equal(durationLabel(' 90 分鐘 '), '90 分钟');
    assert.equal(durationLabel('75 MINUTES'), '75 分钟');
    assert.equal(durationLabel('100 min'), '100 分钟');
});

test('认不出的写法原样返回，空值给空串', () => {
    assert.equal(durationLabel('2時間'), '2時間');
    assert.equal(durationLabel('1 小时 30 分'), '1 小时 30 分');
    assert.equal(durationLabel(''), '');
    assert.equal(durationLabel(null), '');
    assert.equal(durationLabel(undefined), '');
});
