/**
 * Stage 4 · Task 4：规则草稿的 10 字段往返与旧规则兼容
 *
 * 判据只有两条：
 *  1. `cloneRule → toPayload` 不能丢掉任何一项（含 actors.linkAttr / 能力 / 演员搜索）；
 *  2. 旧版 4 字段 JSON 进得来、且**候选一个都不丢**（演员那对会被合并成成对候选）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    blankRule, canSave, cloneRule, fieldRows, toPayload, FIELD_ORDER,
} from '../src/views/FileFinder/rules/ruleDraft';

const FULL_RULE = {
    id: 'demo',
    name: 'Demo',
    enabled: true,
    detailUrl: 'https://ex.test/{q}',
    transport: 'browser' as const,
    queryTransform: 'none' as const,
    capabilities: ['cover', 'metadata', 'actor-avatar'] as const,
    steps: [],
    fields: {
        cover: { candidates: [{ kind: 'css' as const, selector: '.cover img', attr: 'src|data-src' }] },
        title: { candidates: [{ kind: 'css' as const, selector: 'h3', attr: 'text' }] },
        actors: { candidates: [{ kind: 'css' as const, selector: '.star a', attr: 'text', linkAttr: 'href' }] },
        releaseDate: { candidates: [{ kind: 'xpath' as const, selector: '//span[contains(.,"發行日期")]/following-sibling::text()[1]', attr: 'text' }] },
        duration: { candidates: [{ kind: 'xpath' as const, selector: '//span[contains(.,"長度")]/following-sibling::text()[1]', attr: 'text' }] },
        director: { candidates: [{ kind: 'css' as const, selector: '.director a', attr: 'text' }] },
        studio: { candidates: [{ kind: 'css' as const, selector: '.studio a', attr: 'text' }] },
        series: { candidates: [{ kind: 'css' as const, selector: '.series a', attr: 'text' }] },
        tags: { candidates: [{ kind: 'css' as const, selector: 'a.genre', attr: 'text', multi: true }] },
        summary: { candidates: [{ kind: 'meta' as const, selector: 'description' }] },
    },
    actorSearch: {
        listSelector: '.avatar-box',
        nameSelector: 'span',
        nameAttr: '',
        avatarSelector: 'img',
        avatarAttr: 'src|data-src',
        linkSelector: '',
        linkAttr: 'href',
        profileAvatar: { candidates: [{ kind: 'css' as const, selector: '.avatar img', attr: 'src|data-src' }] },
    },
};

test('cloneRule → toPayload 往返保住全部 10 字段、能力与成对演员', () => {
    const draft = cloneRule(FULL_RULE);
    for (const key of FIELD_ORDER) {
        assert.equal(draft.fields[key].candidates.length, 1, `字段 ${key} 的候选丢了`);
    }
    assert.equal(draft.fields.actors.candidates[0].linkAttr, 'href');
    assert.equal(draft.fields.tags.candidates[0].multi, true);
    assert.deepEqual(draft.capabilities, ['cover', 'metadata', 'actor-avatar']);

    const wire = toPayload(draft) as any;
    assert.equal(wire.fields.actors.candidates[0].linkAttr, 'href');
    assert.equal(wire.fields.tags.candidates[0].multi, true);
    assert.deepEqual(wire.capabilities, ['cover', 'metadata', 'actor-avatar']);
    assert.equal(wire.actorSearch.listSelector, '.avatar-box');
    assert.equal(wire.actorSearch.avatarAttr, 'src|data-src');
    assert.equal(wire.actorSearch.linkAttr, 'href');
    assert.equal(wire.actorSearch.profileAvatar.candidates.length, 1);
});

test('旧版 4 字段规则（cover/title/actress/actressLink）进得来，候选一个不丢', () => {
    const legacy = {
        id: 'old', name: 'Old', enabled: true, detailUrl: 'https://old.test/{q}',
        transport: 'browser', queryTransform: 'none', steps: [],
        fields: {
            cover: { candidates: [{ kind: 'css', selector: '.movie img', attr: 'src' }] },
            title: { candidates: [{ kind: 'css', selector: 'h3', attr: 'text' }] },
            actress: { candidates: [{ kind: 'css', selector: '.star-name a', attr: 'text' }] },
            actressLink: { candidates: [{ kind: 'css', selector: '.star-name a', attr: 'href' }] },
        },
    };
    const draft = cloneRule(legacy);
    // 演员那一对被合并成「成对候选」，选择器还是原来那条
    assert.equal(draft.fields.actors.candidates.length, 1);
    assert.equal(draft.fields.actors.candidates[0].selector, '.star-name a');
    assert.equal(draft.fields.actors.candidates[0].attr, 'text');
    assert.equal(draft.fields.actors.candidates[0].linkAttr, 'href');

    // 没写 capabilities 的旧规则按 cover + metadata 看待（与后端缺省一致）
    assert.deepEqual(draft.capabilities, ['cover', 'metadata']);
    // 其余 8 个字段是空数组，不是 undefined（模板里不判空）
    assert.deepEqual(draft.fields.summary.candidates, []);

    const wire = toPayload(draft) as any;
    assert.equal(wire.fields.actors.candidates.length, 1);
    assert.equal(wire.fields.actress, undefined, '旧键不再下发');
    assert.equal(wire.actorSearch, undefined, '没勾 actor-avatar 就不下发演员搜索规格');
});

test('空规则可编辑可保存；缺 id / 非法地址时不放行', () => {
    const d = blankRule();
    assert.equal(canSave(null, d), false);
    d.id = 'newsite';
    d.detailUrl = 'https://new.test/{q}';
    assert.equal(canSave(null, d), true);
    d.detailUrl = 'ftp://nope';
    assert.equal(canSave(null, d), false);
});

test('toPayload 丢掉空候选，且不因为字段为空就塞一个空壳', () => {
    const d = blankRule();
    d.id = 'x'; d.detailUrl = 'https://x.test/{q}';
    d.fields.title.candidates.push({ kind: 'css', selector: '   ', attr: 'text' });
    const wire = toPayload(d);
    assert.equal(wire.fields.title, undefined, '全空白的候选不算一条规则');
    // 封面这一项**永远下发**（后端/试跑以它为锚），但占位候选的选择器是空的 ⇒ 被清掉
    assert.ok(wire.fields.cover, '封面字段永远在');
    assert.equal(wire.fields.cover?.candidates.length, 0);
});

test('fieldRows：试跑回显按字段顺序列出有值的项，空值不列', () => {
    const rows = fieldRows({
        kind: 'ok', ok: true, cf: false, httpStatus: 200, pageTitle: '', cover: '', title: 'T',
        actors: [{ name: '甲', link: '/star/a' }, { name: '乙' }],
        releaseDate: '2020-01-01', duration: '', director: 'D', studio: '', series: '',
        tags: ['tag1', 'tag2'], summary: '',
        steps: [], imgCount: 1, sampleSrcs: [],
    });
    assert.deepEqual(rows.map(r => r.label), ['标题', '演员', '发行日期', '导演', '标签']);
    assert.equal(rows[1].value, '甲（/star/a）、乙');
    assert.equal(rows[4].value, 'tag1、tag2');
    assert.deepEqual(fieldRows(null), []);
});
