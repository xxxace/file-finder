/**
 * P2-T5 · 筛选状态变换的纯函数单测。
 *
 * 覆盖三条最容易悄悄坏掉的契约：
 * 1. **不可变**：每次变换都返回新对象，且没动到的分支不与入参共享引用
 *    （共享引用会让页面"改动前后引用没变"⇒ 重查判断永远为假，症状是筛了不生效）；
 * 2. **清空即删字段**：留空数组/空区间会让上层「有没有条件」的判断多出一层特例；
 * 3. **区间端可单独删**：清一层（min 或 max）时另一端必须还在。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    buildActiveFilterChips,
    cloneFilter,
    isFilterActive,
    parseLibraryFilter,
    readMode,
    removeFilterChip,
    serializeLibraryFilter,
    setRange,
    toggleCup,
    toggleFlag,
    toggleMode,
    toggleText,
    toggleValue,
} from '../src/views/Library/filterState';
import type { LibraryFacetsResponse, LibraryFilterState } from '../shared/contracts';

test('toggleValue：加选 → 退选 → 最后一个退掉后整组消失', () => {
    const base: LibraryFilterState = { q: 'abc' };

    const one = toggleValue(base, 'tags', 'a');
    assert.deepEqual(one.tags, { values: ['a'], mode: 'all' });
    assert.equal(base.tags, undefined, '入参不能被就地修改');

    const two = toggleValue(one, 'tags', 'b');
    assert.deepEqual(two.tags, { values: ['a', 'b'], mode: 'all' });

    const backToOne = toggleValue(two, 'tags', 'a');
    assert.deepEqual(backToOne.tags, { values: ['b'], mode: 'all' });

    const none = toggleValue(backToOne, 'tags', 'b');
    assert.equal(none.tags, undefined);
    assert.equal(none.q, 'abc', '别的维度必须原样带过去');
});

test('toggleValue：换档后已选值保留', () => {
    const anyMode = toggleMode(toggleValue({}, 'actors', 'x'), 'actors');
    assert.deepEqual(anyMode.actors, { values: ['x'], mode: 'any' });
    assert.equal(readMode(anyMode, 'actors'), 'any');

    const next = toggleValue(anyMode, 'actors', 'y');
    assert.deepEqual(next.actors, { values: ['x', 'y'], mode: 'any' }, '加选不该把 OR 打回 AND');
});

test('toggleMode：没人选时也记住口径，且默认是 all (AND)', () => {
    assert.equal(readMode({}, 'tags'), 'all');
    const flipped = toggleMode({}, 'tags');
    assert.deepEqual(flipped.tags, { values: [], mode: 'any' });
    assert.equal(flipped.tags && flipped.tags.values.length, 0);
});

test('toggleText：年份/厂商/系列/导演是纯数组，末项退掉即删字段', () => {
    const one = toggleText({}, 'studios', 'S1');
    assert.deepEqual(one.studios, ['S1']);
    assert.equal(toggleText(one, 'studios', 'S1').studios, undefined);
});

test('setRange：写 min / max、单端可删、两端清空后连 actorBody 一起删', () => {
    const min = setRange({}, 'heightCm', 'min', 160);
    assert.deepEqual(min.actorBody?.heightCm, { min: 160 });

    const both = setRange(min, 'heightCm', 'max', 175);
    assert.deepEqual(both.actorBody?.heightCm, { min: 160, max: 175 });

    const maxOnly = setRange(both, 'heightCm', 'min', undefined);
    assert.deepEqual(maxOnly.actorBody?.heightCm, { max: 175 }, '清 min 不该连 max 一起带走');

    const cleared = setRange(maxOnly, 'heightCm', 'max', undefined);
    assert.equal(cleared.actorBody, undefined, '两端都空 ⇒ 整个 actorBody 字段消失');
});

test('setRange：区间与罩杯互不影响', () => {
    const withCup = toggleCup({}, 'D');
    const withRange = setRange(withCup, 'bustCm', 'min', 88);
    assert.deepEqual(withRange.actorBody, { cups: ['D'], bustCm: { min: 88 } });

    const noCup = toggleCup(withRange, 'D');
    assert.deepEqual(noCup.actorBody, { bustCm: { min: 88 } }, '退掉最后一枚罩杯不该删掉区间');
});

test('toggleFlag：开=true，关=false 即删字段', () => {
    const on = toggleFlag({}, 'missingActorsOnly', true);
    assert.equal(on.missingActorsOnly, true);
    assert.equal(toggleFlag(on, 'missingActorsOnly', false).missingActorsOnly, undefined);
});

test('cloneFilter：深拷所有数组与区间，改副本不影响原件', () => {
    const src: LibraryFilterState = {
        q: 'q',
        pinyinActorIds: ['p1'],
        tags: { values: ['t1'], mode: 'all' },
        actors: { values: ['a1'], mode: 'any' },
        years: ['2020'],
        studios: ['s'],
        series: ['se'],
        directors: ['d'],
        actorBody: { cups: ['C'], heightCm: { min: 150 }, hipCm: { max: 90 } },
    };
    const copy = cloneFilter(src);

    copy.tags?.values.push('t2');
    copy.pinyinActorIds?.push('p2');
    copy.actorBody?.cups?.push('E');
    if (copy.actorBody?.heightCm) copy.actorBody.heightCm.min = 999;

    assert.deepEqual(src.tags?.values, ['t1']);
    assert.deepEqual(src.pinyinActorIds, ['p1']);
    assert.deepEqual(src.actorBody?.cups, ['C']);
    assert.equal(src.actorBody?.heightCm?.min, 150);
    assert.deepEqual(copy.years, ['2020']);
});

test('isFilterActive：关键词也算条件，空区间/空数组不算', () => {
    assert.equal(isFilterActive({}), false);
    assert.equal(isFilterActive({ q: '  ' }), false);
    assert.equal(isFilterActive({ q: 'abc' }), true);
    assert.equal(isFilterActive({ tags: { values: [], mode: 'all' } }), false);
    assert.equal(isFilterActive({ actorBody: { heightCm: {} } }), false);
    assert.equal(isFilterActive({ actorBody: { heightCm: { min: 1 } } }), true);
    assert.equal(isFilterActive({ onlineOnly: true }), true);
});

test('serializeLibraryFilter / parseLibraryFilter：去噪归一化与坏 JSON 兜底', () => {
    const json = serializeLibraryFilter({
        q: '  ssy  ',
        tags: { values: ['t1', 't1', ' '], mode: 'all' },
        years: [],
        actorBody: { cups: ['f'], heightCm: { min: 160 } },
    });
    const parsed = parseLibraryFilter(json);
    assert.deepEqual(parsed, {
        q: 'ssy',
        tags: { values: ['t1'], mode: 'all' },
        actorBody: { cups: ['F'], heightCm: { min: 160 } },
    });
    assert.deepEqual(parseLibraryFilter('{invalid'), {});
});

test('buildActiveFilterChips / removeFilterChip：侧栏多维叠加映射与单胶囊精确移除', () => {
    const facets: LibraryFacetsResponse = {
        actors: [{ actorId: 'a1', canonicalName: '三上悠亚', aliasRaw: [], workCount: 5, avatarThumb: null }],
        tags: [{ key: 'k1', label: '巨乳', count: 10 }],
        years: [{ value: '2024', count: 3 }],
        studios: [{ value: 'S1', count: 8 }],
        series: [],
        directors: [],
        cups: [{ value: 'F', count: 4 }],
        ranges: {
            heightCm: { min: 150, max: 175 },
            bustCm: { min: null, max: null },
            waistCm: { min: null, max: null },
            hipCm: { min: null, max: null },
        },
    };
    const filter: LibraryFilterState = {
        q: 'ssy',
        pinyinActorIds: ['a1'],
        onlineOnly: true,
        tags: { values: ['k1'], mode: 'all' },
        actors: { values: ['a1'], mode: 'any' },
        studios: ['S1'],
        actorBody: { cups: ['F'], heightCm: { min: 160, max: 170 } },
    };

    const chips = buildActiveFilterChips(filter, facets);
    assert.deepEqual(
        chips.map((c) => `${c.id}:${c.group}=${c.label}`),
        [
            'q:搜索=ssy',
            'flag:onlineOnly:状态=仅在线硬盘',
            'tag:k1:标签·全=巨乳',
            'actor:a1:演员·任=三上悠亚',
            'studio:S1:厂商=S1',
            'cup:F:罩杯=F杯',
            'range:heightCm:身高=160–170cm',
        ],
    );

    const afterRemoveQ = removeFilterChip(filter, 'q');
    assert.equal(afterRemoveQ.q, undefined);
    assert.equal(afterRemoveQ.pinyinActorIds, undefined);
    assert.deepEqual(afterRemoveQ.studios, ['S1']);

    const afterRemoveRange = removeFilterChip(afterRemoveQ, 'range:heightCm');
    assert.equal(afterRemoveRange.actorBody?.heightCm, undefined);
    assert.deepEqual(afterRemoveRange.actorBody?.cups, ['F']);
});
