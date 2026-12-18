/**
 * 任务判定（`taskModel`）—— 补头像 / 演员资料共用的那一份
 *
 * 三条判据：
 *  1. 归类只有一处口径：`ok` / `blocked` / 其余全是"没成"（`miss`、`bad-cover` 一视同仁）；
 *  2. 明细上限是一个常量，不随数据变。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFilters, classifyRow, filterRows, MAX_ROWS } from '../src/views/FileFinder/assistant/taskModel';
import type { GrabRowLike } from '../src/views/FileFinder/assistant/coverModel';

const row = (o: Partial<GrabRowLike> & { status: GrabRowLike['status'] }): GrabRowLike => ({
    writeRel: 'x/y.jpg',
    coverUrl: null,
    message: '',
    ...o,
});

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

test('明细上限是一个常量，不随数据变', () => {
    assert.equal(MAX_ROWS, 200);
    const many = Array.from({ length: MAX_ROWS + 5 }, () => row({ status: 'ok' }));
    assert.equal(filterRows(many, 'all').length, MAX_ROWS + 5);
});
