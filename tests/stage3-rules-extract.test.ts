/**
 * Stage 3 · Task 1：10 字段抽取脚本 / 成对演员 / 能力判据
 *
 * 没有 DOM 依赖（项目里也没有 jsdom）⇒ 这里自带一个**够用的**最小 DOM：
 * 只实现被测脚本真正用到的那些 API（querySelectorAll / querySelector / images /
 * evaluate / textContent / getAttribute）。CSS 只支持「后代 + tag + .class + [attr]」，
 * XPath 只支持本测试与预置规则用到的那三种尾巴 —— 刻意不写通用引擎，
 * 那会变成第二个待维护的 DOM 实现。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as vm from 'node:vm';
import {
    buildExtractScript,
    buildActorListExtractScript,
    isExtractReady,
    metadataReady,
    normalizeReleaseDate,
    hasCapability,
    PRESET_RULES,
} from '../electron/server/assistant/stores/rules';
import type { ExtractedFields, SiteFields } from '../electron/server/assistant/stores/rules';

// ── 最小 DOM ────────────────────────────────────────────────────────────────

interface RawEl {
    tag: string;
    attrs: Record<string, string>;
    children: (RawEl | string)[];
}
const el = (tag: string, attrs: Record<string, string> = {}, children: (RawEl | string)[] = []): RawEl =>
    ({ tag, attrs, children });

class DomNode {
    constructor(public raw: RawEl | string, public parent: DomNode | null) {}

    get nodeType(): number { return typeof this.raw === 'string' ? 3 : 1; }
    get textContent(): string {
        if (typeof this.raw === 'string') return this.raw;
        return this.raw.children.map(c => new DomNode(c, this).textContent).join('');
    }
    get tagName(): string { return typeof this.raw === 'string' ? '' : this.raw.tag.toUpperCase(); }
    get style(): Record<string, string> { return {}; }
    get innerHTML(): string { return ''; }
    getAttribute(name: string): string | null {
        if (typeof this.raw === 'string') return null;
        const v = this.raw.attrs[name];
        return v === undefined ? null : v;
    }
    get children(): DomNode[] {
        if (typeof this.raw === 'string') return [];
        return this.raw.children.map(c => new DomNode(c, this));
    }
    querySelectorAll(sel: string): DomNode[] { return selectAll(this, sel); }
    querySelector(sel: string): DomNode | null { return selectAll(this, sel)[0] ?? null; }
}

/** `tag.class[attr*="v"]` 单个复合选择器（词法逐段吃掉，不做通用 CSS 解析） */
function matchesCompound(node: DomNode, compound: string): boolean {
    if (node.nodeType !== 1) return false;
    const raw = node.raw as RawEl;
    let rest = compound;
    let ok = true;

    const tag = /^([a-zA-Z0-9_*-]+)/.exec(rest);
    if (tag) {
        rest = rest.slice(tag[1].length);
        if (tag[1] !== '*' && raw.tag.toLowerCase() !== tag[1].toLowerCase()) ok = false;
    }

    while (rest.length) {
        const cls = /^\.([a-zA-Z0-9_-]+)/.exec(rest);
        if (cls) {
            rest = rest.slice(cls[0].length);
            if (!(raw.attrs.class ?? '').split(/\s+/).includes(cls[1])) ok = false;
            continue;
        }
        const attr = /^\[([a-zA-Z0-9_-]+)(?:([*^$]?=)"([^"]*)")?\]/.exec(rest);
        if (attr) {
            rest = rest.slice(attr[0].length);
            const val = raw.attrs[attr[1]];
            if (val === undefined) ok = false;
            else if (attr[2] === '*=' && !val.includes(attr[3])) ok = false;
            else if (attr[2] === '=' && val !== attr[3]) ok = false;
            continue;
        }
        return false; // 有认不出的片段就别假装匹配上了
    }
    return ok;
}

/** 后代选择器（只支持空格分隔 + 逗号并列，够用） */
function selectAll(root: DomNode, sel: string): DomNode[] {
    const groups = sel.split(',').map(s => s.trim()).filter(Boolean);
    if (groups.length > 1) return groups.flatMap(g => selectAll(root, g));
    const parts = sel.trim().split(/\s+/);
    const last = parts[parts.length - 1];
    const out: DomNode[] = [];
    const walk = (node: DomNode) => {
        for (const child of node.children) {
            if (matchesCompound(child, last)) {
                // 祖先链必须依次匹配（从右往左）
                let cur: DomNode | null = child.parent;
                let k = parts.length - 2;
                while (k >= 0 && cur) {
                    if (matchesCompound(cur, parts[k])) k -= 1;
                    cur = cur.parent;
                }
                if (k < 0) out.push(child);
            }
            walk(child);
        }
    };
    walk(root);
    return out;
}

/** 只实现本测试与预置规则用到的 XPath 尾巴 */
function evaluateXPath(expr: string, root: DomNode): DomNode[] {
    const head = /^\/\/([a-zA-Z0-9_-]*)\[contains\(\.\s*,\s*"([^"]*)"\)\]\/(.+)$/.exec(expr.trim());
    if (!head) throw new Error(`mini-xpath 不支持：${expr}`);
    const [, tag, needle, tail] = head;
    const anchors = selectAll(root, tag || '*').filter(n => n.textContent.includes(needle));
    const out: DomNode[] = [];
    for (const a of anchors) {
        const parent = a.parent;
        if (!parent) continue;
        const siblings = parent.children;
        const idx = siblings.findIndex(n => n.raw === a.raw);
        const after = siblings.slice(idx + 1);
        if (tail.startsWith('following-sibling::text()')) {
            const t = after.find(n => n.nodeType === 3);
            if (t) out.push(t);
        } else if (tail.startsWith('following-sibling::')) {
            const want = tail.slice('following-sibling::'.length).split('[')[0];
            const hit = after.find(n => n.nodeType === 1 && (n.raw as RawEl).tag === want);
            if (hit) out.push(hit);
        } else if (tail.startsWith('following::')) {
            const want = tail.slice('following::'.length).split('[')[0];
            const hit = after.find(n => n.nodeType === 1 && (n.raw as RawEl).tag === want);
            if (hit) out.push(hit);
        }
    }
    return out;
}

function makeDocument(body: RawEl) {
    const rootNode = new DomNode(body, null);
    const doc = {
        baseURI: 'https://ex.test/detail',
        documentElement: rootNode,
        images: selectAll(rootNode, 'img'),
        querySelectorAll: (sel: string) => selectAll(rootNode, sel),
        querySelector: (sel: string) => selectAll(rootNode, sel)[0] ?? null,
        evaluate: (expr: string) => {
            const nodes = evaluateXPath(expr, rootNode);
            return { snapshotLength: nodes.length, snapshotItem: (i: number) => nodes[i] };
        },
    };
    return { doc, rootNode };
}

function runScript(script: string, body: RawEl): Record<string, any> {
    const { doc } = makeDocument(body);
    const sandbox: Record<string, unknown> = {
        document: doc,
        window: {},
        URL,
        XPathResult: { ORDERED_NODE_SNAPSHOT_TYPE: 7 },
        getComputedStyle: () => ({ backgroundImage: '' }),
        console,
    };
    // ⚠️ 跨 realm（vm 里造的对象有自己的 Array/Object 原型）⇒ deepStrictEqual 会
    // 报"结构相同但不是同一个引用"。走一次 JSON 把它搬回本 realm。
    return JSON.parse(JSON.stringify(vm.runInNewContext(script, sandbox))) as Record<string, any>;
}

/** 一份"javbus 风格"的作品页 */
const javbusPage = el('html', {}, [
    el('div', { class: 'movie' }, [
        el('div', { class: 'photo-frame' }, [el('img', { src: '/pics/cover/abc_b.jpg' })]),
    ]),
    el('div', { class: 'movie-information' }, [
        el('div', { class: 'col-md-3 info' }, [
            el('p', {}, [el('span', { class: 'header' }, ['發行日期:']), ' 2020-05-01']),
            el('p', {}, [el('span', { class: 'header' }, ['長度:']), ' 120分鐘']),
            el('p', {}, [
                el('span', { class: 'header' }, ['導演:']),
                ' ',
                el('a', { href: '/director/d1' }, ['監督太郎']),
            ]),
            el('p', {}, [
                el('span', { class: 'header' }, ['製作商:']),
                ' ',
                el('a', { href: '/studio/s1' }, ['片商甲']),
            ]),
            el('p', {}, [
                el('span', { class: 'header' }, ['系列:']),
                ' ',
                el('a', { href: '/series/x1' }, ['系列乙']),
            ]),
            el('p', {}, [
                el('span', { class: 'header' }, ['類別:']),
                el('span', { class: 'genre' }, [el('label', {}, [el('a', { href: '/genre/g1' }, ['巨乳'])])]),
                el('span', { class: 'genre' }, [el('label', {}, [el('a', { href: '/genre/g2' }, ['單體'])])]),
            ]),
        ]),
        el('div', { class: 'col-md-9 info' }, [
            el('p', {}, [
                el('span', { class: 'header' }, ['演員:']),
                el('span', { class: 'genre' }, [el('a', { href: '/star/aa1' }, ['愛花'])]),
                el('span', { class: 'genre' }, [el('a', { href: '/star/ab1' }, ['演员乙'])]),
            ]),
        ]),
    ]),
    el('h3', {}, ['TST-901 完整标题']),
    el('meta', { name: 'description', content: '这里是简介' }),
]);

const JAVBUS_FIELDS = PRESET_RULES.find(r => r.id === 'javbus')!.fields;

test('javbus 预置规则：10 字段一次抽出，演员成对且不错位', () => {
    const out = runScript(buildExtractScript(JAVBUS_FIELDS), javbusPage) as ExtractedFields;

    assert.equal(out.cover, 'https://ex.test/pics/cover/abc_b.jpg');
    assert.equal(out.title, 'TST-901 完整标题');
    assert.equal(out.releaseDate, '2020-05-01');
    assert.equal(out.duration, '120分鐘');
    assert.equal(out.director, '監督太郎');
    assert.equal(out.studio, '片商甲');
    assert.equal(out.series, '系列乙');
    assert.deepEqual(out.tags, ['巨乳', '單體']);
    assert.equal(out.summary, '这里是简介');
    assert.deepEqual(out.actors, [
        { name: '愛花', link: 'https://ex.test/star/aa1' },
        { name: '演员乙', link: 'https://ex.test/star/ab1' },
    ]);
    assert.ok(metadataReady(out));
    assert.equal(isExtractReady(out, 'cover'), true);
    assert.equal(isExtractReady(out, 'metadata'), true);
});

test('成对抽取：某项缺 <a> 链接时名字仍落在原位，不会与下一个演员错位', () => {
    const page = el('html', {}, [
        el('div', { class: 'movie-information' }, [
            el('div', { class: 'col-md-9 info' }, [
                // 第一项是裸文本（没有 a），第二项才带链接
                el('span', { class: 'star-name' }, ['无链接演员']),
                el('span', { class: 'star-name' }, [el('a', { href: '/star/aa2' }, ['有链接演员'])]),
            ]),
        ]),
    ]);
    const fields: SiteFields = {
        actors: { candidates: [
            { kind: 'css', selector: '.movie-information .star-name', attr: 'text', linkAttr: 'href' },
        ] },
    };
    const out = runScript(buildExtractScript(fields), page) as ExtractedFields;
    assert.equal(out.actors?.length, 2);
    assert.equal(out.actors![0].name, '无链接演员');
    assert.equal(out.actors![0].link, undefined);
    assert.equal(out.actors![1].name, '有链接演员');
    assert.equal(out.actors![1].link, 'https://ex.test/star/aa2');
});

test('旧 4 字段规则（actress / actressLink）照样合成一条 actors', () => {
    const page = el('html', {}, [
        el('div', { class: 'star-name' }, [el('a', { href: '/star/legacy' }, ['老规则演员'])]),
    ]);
    const out = runScript(buildExtractScript({
        actress: { candidates: [{ kind: 'css', selector: '.star-name a', attr: 'text' }] },
        actressLink: { candidates: [{ kind: 'css', selector: '.star-name a', attr: 'href' }] },
    }), page) as ExtractedFields;
    assert.deepEqual(out.actors, [{ name: '老规则演员', link: 'https://ex.test/star/legacy' }]);
    assert.deepEqual(out.tags, []);
});

test('tags 候选不带 multi 时保持"只取第一个"的老语义', () => {
    const page = el('html', {}, [
        el('div', { class: 'tags' }, [
            el('a', { class: 'genre' }, ['A']),
            el('a', { class: 'genre' }, ['B']),
        ]),
    ]);
    const single = runScript(buildExtractScript({
        tags: { candidates: [{ kind: 'css', selector: 'a.genre', attr: 'text' }] },
    }), page) as ExtractedFields;
    const multi = runScript(buildExtractScript({
        tags: { candidates: [{ kind: 'css', selector: 'a.genre', attr: 'text', multi: true }] },
    }), page) as ExtractedFields;
    assert.deepEqual(single.tags, ['A']);
    assert.deepEqual(multi.tags, ['A', 'B']);
});

test('isExtractReady：metadata 模式要有 title + 至少一项详情，cover+metadata 只要封面', () => {
    const onlyTitle = { title: 'X', imgCount: 0, sampleSrcs: [] } as ExtractedFields;
    const titleStudio = { title: 'X', studio: 'S', imgCount: 0, sampleSrcs: [] } as ExtractedFields;
    const amateur = {
        title: 'FC2 素人', cover: 'https://ex.test/c.jpg', actors: [],
        releaseDate: '2020-01-01', imgCount: 0, sampleSrcs: [],
    } as ExtractedFields;
    const coverOnly = { cover: 'https://ex.test/c.jpg', imgCount: 0, sampleSrcs: [] } as ExtractedFields;

    assert.equal(isExtractReady(onlyTitle, 'metadata'), false, '只有标题不算资料完整');
    assert.equal(isExtractReady(titleStudio, 'metadata'), true);
    assert.equal(isExtractReady(amateur, 'metadata'), true, '素人片 0 演员也必须算命中');
    assert.equal(isExtractReady(coverOnly, 'cover'), true);
    assert.equal(isExtractReady(coverOnly, 'metadata'), false);
    assert.equal(isExtractReady(coverOnly, 'cover+metadata'), true);
    assert.equal(isExtractReady(null, 'cover'), false);
});

test('normalizeReleaseDate 归一化 YYYY-MM-DD', () => {
    assert.equal(normalizeReleaseDate('2020/5/1'), '2020-05-01');
    assert.equal(normalizeReleaseDate('2020年1月8日'), '2020-01-08');
    assert.equal(normalizeReleaseDate('2020.12.31'), '2020-12-31');
    assert.equal(normalizeReleaseDate('2020-05-01'), '2020-05-01');
    assert.equal(normalizeReleaseDate(''), undefined);
});

test('hasCapability：老规则缺省按 cover + metadata 看待', () => {
    const legacy = { id: 'x', name: 'x', enabled: true, transport: 'browser' as const, detailUrl: '', fields: {} };
    assert.equal(hasCapability(legacy, 'cover'), true);
    assert.equal(hasCapability(legacy, 'metadata'), true);
    assert.equal(hasCapability(legacy, 'actor-avatar'), false);
    const star = PRESET_RULES.find(r => r.id === 'javbus-star')!;
    assert.equal(hasCapability(star, 'actor-avatar'), true);
    assert.equal(hasCapability(star, 'cover'), false);
});

test('演员搜索列表脚本：一次抽回 名字 / 头像 / 站内链接', () => {
    const page = el('html', {}, [
        el('div', { class: 'avatar-box' }, [
            el('a', { href: '/star/aa1' }, [el('img', { src: '/pics/actress/ok8_a.jpg' }), el('span', {}, ['愛花'])]),
        ]),
        el('div', { class: 'avatar-box' }, [
            el('a', { href: '/star/aa3' }, [el('img', { src: '//cdn.example/x.jpg' }), el('span', {}, ['别的演员'])]),
        ]),
    ]);
    const spec = PRESET_RULES.find(r => r.id === 'javbus-star')!.actorSearch!;
    const out = runScript(buildActorListExtractScript(spec), page) as {
        items: { name: string; avatarUrl: string; link: string }[];
    };
    assert.equal(out.items.length, 2);
    assert.deepEqual(out.items[0], {
        name: '愛花',
        avatarUrl: 'https://ex.test/pics/actress/ok8_a.jpg',
        link: 'https://ex.test/star/aa1',
    });
    assert.equal(out.items[1].avatarUrl, 'https://cdn.example/x.jpg');
});

test('runActors：去重同名演员且保留顺序与带 link 项', () => {
    const page = el('html', {}, [
        el('div', { class: 'stars' }, [
            el('a', {}, ['愛花']),
            el('a', { href: '/star/aa2' }, ['B子']),
            el('a', { href: '/star/aa1' }, ['愛花']),
            el('a', { href: '/star/aa2-dup' }, ['B子']),
        ]),
    ]);
    const fields: SiteFields = {
        actors: { candidates: [{ kind: 'css', selector: '.stars a', attr: 'text', linkAttr: 'href', multi: true }] },
    };
    const out = runScript(buildExtractScript(fields), page) as ExtractedFields;
    assert.deepEqual(out.actors, [
        { name: '愛花', link: 'https://ex.test/star/aa1' },
        { name: 'B子', link: 'https://ex.test/star/aa2' },
    ]);
});
