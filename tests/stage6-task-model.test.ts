/**
 * 任务判定（`taskModel` + `metadataModel`）—— 补资料与补头像共用的那一份
 *
 * 三条判据：
 *  1. 归类只有一处口径：`ok` / `blocked` / 其余全是"没成"（`miss`、`bad-cover` 一视同仁）；
 *  2. 报告的 total 必须用**任务自己的** total —— 暂停时 `rows.length < total`，
 *     拿 rows 顶会报出"30 部里成功 12"这种自相矛盾的话；
 *  3. 「重试失败的 N 部」拿到的番号不重复、不含空番号（空番号后端认不出，重试必败）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFilters, classifyRow, filterRows, MAX_ROWS } from '../src/views/FileFinder/assistant/taskModel';
import { buildReport, completeness, completenessNote, fieldCount } from '../src/views/FileFinder/assistant/metadataModel';
import type { GrabRowLike, MetadataFieldsLike } from '../src/views/FileFinder/assistant/coverModel';

const row = (o: Partial<GrabRowLike> & { status: GrabRowLike['status'] }): GrabRowLike => ({
    writeRel: 'x/y.jpg',
    coverUrl: null,
    message: '',
    ...o,
});

const FULL: MetadataFieldsLike = {
    title: 't',
    releaseDate: '2020-01-01',
    duration: '120',
    director: 'd',
    studio: 's',
    series: 'sr',
    tags: ['a'],
    actors: [{ name: 'n' }],
};

test('归类：ok / blocked / 其余一律没成', () => {
    assert.equal(classifyRow({ status: 'ok' }), 'ok');
    assert.equal(classifyRow({ status: 'blocked' }), 'blocked');
    for (const s of ['no-match', 'no-id', 'bad-cover', 'error', 'miss', '', undefined]) {
        assert.equal(classifyRow({ status: s }), 'fail', `status=${String(s)} 应归 fail`);
    }
});

test('筛选条计数：四颗胶囊按当前行数现算', () => {
    const rows = [
        row({ status: 'ok' }),
        row({ status: 'ok' }),
        row({ status: 'no-match' }),
        row({ status: 'blocked' }),
    ];
    const f = buildFilters(rows);
    assert.deepEqual(f.map(x => [x.key, x.count]), [['all', 4], ['ok', 2], ['fail', 1], ['blocked', 1]]);
    assert.equal(filterRows(rows, 'ok').length, 2);
    assert.equal(filterRows(rows, 'fail').length, 1);
    assert.equal(filterRows(undefined, 'all').length, 0);
});

test('八字段：齐 / 部分 / 空', () => {
    assert.equal(fieldCount(FULL), 8);
    assert.equal(completeness(FULL), 'full');
    assert.equal(completeness({ title: 't' }), 'partial');
    assert.equal(completeness({}), 'none');
    assert.equal(completeness(null), 'none');
});

test('报告：全成功且字段全齐', () => {
    const rows = [row({ status: 'ok', query: 'A-1', metadata: FULL }), row({ status: 'ok', query: 'A-2', metadata: FULL })];
    const r = buildReport(rows, 2);
    assert.equal(r.ok, 2);
    assert.equal(r.full, 2);
    assert.deepEqual(r.failedQueries, []);
    assert.equal(r.headline, '2 部里成功 2');
    assert.equal(completenessNote(r), '八字段全部齐全');
});

test('报告：失败与被拦都要可重试，番号去重、空番号不入清单', () => {
    const rows = [
        row({ status: 'ok', query: 'A-1', metadata: { title: 't' } }),
        row({ status: 'no-match', query: 'A-2', message: 'javbus: HTTP 404' }),
        row({ status: 'bad-cover', query: 'A-2', message: '封面不可用' }),
        row({ status: 'blocked', query: 'A-3', message: '验证拦截' }),
        row({ status: 'no-id', query: '', message: '认不出番号' }),
    ];
    const r = buildReport(rows, 5);
    assert.equal(r.ok, 1);
    assert.equal(r.fail, 3);
    assert.equal(r.blocked, 1);
    assert.deepEqual(r.failedQueries, ['A-2', 'A-3']);
    assert.equal(r.headline, '5 部里成功 1 · 失败 3 · 被拦 1');
    // 成功但只有标题 ⇒ 报"部分字段"，不能混进"全部齐全"
    assert.equal(completenessNote(r), '八字段齐全 0 部 · 部分字段 1 部');
});

test('报告：暂停时 rows 少于 total，必须显示未跑', () => {
    const r = buildReport([row({ status: 'ok', query: 'A-1', metadata: FULL })], 30);
    assert.equal(r.total, 30);
    assert.equal(r.headline, '30 部里成功 1 · 未跑 29');
});

test('明细上限是一个常量，不随数据变', () => {
    assert.equal(MAX_ROWS, 200);
    const many = Array.from({ length: MAX_ROWS + 5 }, () => row({ status: 'ok' }));
    assert.equal(filterRows(many, 'all').length, MAX_ROWS + 5);
});
