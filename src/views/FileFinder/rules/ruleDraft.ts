/**
 * 站点规则编辑器 · 纯逻辑层（无 Vue 依赖）
 * ---------------------------------------------------------------------------
 * 为什么单独成文件：草稿的克隆 / 提交整理 / 保存闸门都是**纯函数** ——
 * 混在 .vue 里既没法被探针直接 bundle 测，也把组件撑大。
 *
 * 2026-11-27 Stage 3：字段从 4 项扩到**锁定的 10 项**，并引入三项能力
 * （`cover` / `metadata` / `actor-avatar`）与演员搜索列表规格。
 * 旧规则（cover/title/actress/actressLink 四字段、没有 capabilities）**原样能进来**：
 * `actress`+`actressLink` 会被合成一条成对 `actors` 候选，候选一个都不丢。
 */

export type Transform = 'none' | 'strip-dash' | 'lower';
export type ActKind = 'type' | 'click' | 'press' | 'goto' | 'wait';
export type CandKind = 'css' | 'xpath' | 'meta' | 'regex' | 'script';
/** 采集能力（与后端 `RuleCapability` 同名字面量） */
export type RuleCapability = 'cover' | 'metadata' | 'actor-avatar';

export interface FieldCandidate {
    kind: CandKind;
    selector: string;
    attr?: string;
    /** actors：同一节点上取站内链接的属性（如 href） */
    linkAttr?: string;
    /** tags：收全部命中值（否则只取第一个，保持老语义） */
    multi?: boolean;
    group?: number;
}

/** 草稿态：`ms` 一律是字符串 —— 它直接绑在 `n-input` 上（`n-input` 只吃 string） */
export interface ActionStep { act: ActKind; selector?: string; value?: string; key?: string; url?: string; ms?: string }

export interface FieldGroup { candidates: FieldCandidate[] }

/** 演员搜索列表规格（`actor-avatar` 能力用） */
export interface ActorSearchDraft {
    listSelector: string;
    nameSelector: string;
    nameAttr: string;
    avatarSelector: string;
    avatarAttr: string;
    linkSelector: string;
    linkAttr: string;
    /** 已知 `/star/xxx` 时直接抓主页头像 */
    profileAvatar: FieldGroup;
}

/** 10 项标准字段 + 提交时的形状 */
export type FieldKey =
    | 'cover' | 'title' | 'actors' | 'releaseDate' | 'duration'
    | 'director' | 'studio' | 'series' | 'tags' | 'summary';

/** 面板上按这个顺序摆（封面 → 标题 → 人 → 日期/时长 → 制作 → 集合 → 文本） */
export const FIELD_ORDER: FieldKey[] = [
    'cover', 'title', 'actors', 'releaseDate', 'duration',
    'director', 'studio', 'series', 'tags', 'summary',
];

export const FIELD_LABELS: Record<FieldKey, string> = {
    cover: '封面',
    title: '标题',
    actors: '演员',
    releaseDate: '发行日期',
    duration: '片长',
    director: '导演',
    studio: '片商',
    series: '系列',
    tags: '标签',
    summary: '简介',
};

/** 每个字段的「点选」形态：决定默认属性与提示 */
export const FIELD_MODES: Record<FieldKey, 'cover' | 'text' | 'link' | 'multi'> = {
    cover: 'cover',
    title: 'text',
    actors: 'multi',
    releaseDate: 'text',
    duration: 'text',
    director: 'text',
    studio: 'text',
    series: 'text',
    tags: 'multi',
    summary: 'text',
};


export type GateOn = 'auto' | 'human';
export type GateAct = 'click' | 'type' | 'press' | 'wait';
export type GateWhenDraft = { css?: string; url?: string; text?: string };

/**
 * 卡口草稿（与后端 `Gate` 同形）。
 * `when` 写**容器**（这一页的脸），`do` 写容器内目标 —— 只有一层会在正常页误点。
 */
export interface GateDraft {
    id: string;
    name: string;
    when: GateWhenDraft[];
    on: GateOn;
    act?: GateAct;
    do?: string;
    value?: string;
    key?: string;
    hint?: string;
}

export interface SiteRuleDraft {
    id: string;
    name: string;
    enabled: boolean;
    detailUrl: string;
    transport: 'browser';
    queryTransform: Transform;
    capabilities: RuleCapability[];
    /** 只有勾了 `actor-avatar` 才会有意义（但草稿里一直存在，省掉到处判空） */
    actorSearch: ActorSearchDraft;
    verified?: boolean;
    verifiedAt?: string;
    /** 草稿内**一律是数组**（`cloneRule()` 兜底），免得模板里到处判空 */
    steps: ActionStep[];
    /** 卡口库：撞过的墙。每条 = 一条「特征 → 动作」，`on` 由人标 */
    gates: GateDraft[];
    fields: Record<FieldKey, FieldGroup>;
}

/** 提交态：`ms` 是数字（后端 `buildStepScript` 读它） */
export interface ActionStepWire { act: ActKind; selector?: string; value?: string; key?: string; url?: string; ms?: number }
/** 演员搜索规格的提交态：空字符串一律不下发（省得后端拿到 `''` 选择器） */
export interface ActorSearchWire {
    listSelector: string;
    nameSelector: string;
    nameAttr?: string;
    avatarSelector: string;
    avatarAttr: string;
    linkSelector?: string;
    linkAttr: string;
    profileAvatar?: FieldGroup;
}

export interface SiteRuleWire extends Omit<SiteRuleDraft, 'steps' | 'fields' | 'capabilities' | 'actorSearch'> {
    steps: ActionStepWire[];
    capabilities?: RuleCapability[];
    /** 只有勾了 `actor-avatar` 才下发（没勾就整段不写，别给后端塞空壳） */
    actorSearch?: ActorSearchWire;
    fields: Partial<Record<FieldKey, FieldGroup>>;
}

export interface StepOutcome { index: number; act: string; ok: boolean; why?: string }

/** 一次试跑的结果（三段式回显的数据源） */
export interface TestRun {
    kind: 'ok' | 'error';
    /** 只有 kind==='error' 时有值（本地错误 / 后端 4xx-5xx） */
    message?: string;
    ok: boolean;
    cf: boolean;
    httpStatus: number;
    pageTitle: string;
    cover: string;
    title: string;
    /** 10 字段全量回显（不在这里逐个列字段名，见 `fieldRows`） */
    actors?: Array<{ name: string; link?: string }>;
    releaseDate?: string;
    duration?: string;
    director?: string;
    studio?: string;
    series?: string;
    tags?: string[];
    summary?: string;
    steps: StepOutcome[];
    /** 页面上 <img> 的数量 —— 0 说明页面根本没到（被拦/走错页），不是选择器问题 */
    imgCount: number;
    /** 前几张图的真实地址（src/data-src/…），用来判断"真图在哪个属性里" */
    sampleSrcs: string[];
    /** 抓不到时，当时那份页面 HTML 存到了哪（数据目录里的绝对路径）—— 自己打开看真相 */
    snapFile?: string;
    /** 抓不到时页面实际停在哪个地址 */
    snapUrl?: string;
    /** 撞上的门槛：`human` = 这条特征标了交给人；`stuck` = 点了没用/反复命中 */
    gate?: { id: string; name?: string; hint?: string; reason?: 'human' | 'stuck' } | null;
    /** 这次自动过掉的门槛（按顺序） */
    gateLog?: string[];
}

export const TRANSFORM_OPTIONS = [
    { label: '不处理', value: 'none' },
    { label: '去掉横杠', value: 'strip-dash' },
    { label: '转小写', value: 'lower' },
];

export const ACT_OPTIONS = [
    { label: '输入', value: 'type' },
    { label: '点击', value: 'click' },
    { label: '按键', value: 'press' },
    { label: '跳转', value: 'goto' },
    { label: '等待', value: 'wait' },
];

export const KIND_OPTIONS = [
    { label: 'CSS', value: 'css' },
    { label: 'XPath', value: 'xpath' },
    { label: 'meta', value: 'meta' },
    { label: '正则', value: 'regex' },
    { label: '脚本', value: 'script' },
];

/** 能力开关的说明文案（UI 直接用） */
export const CAPABILITY_OPTIONS: Array<{ value: RuleCapability; label: string; hint: string }> = [
    { value: 'cover', label: '抓封面', hint: '补封面 / 换封面只问这个能力' },
    { value: 'metadata', label: '抓资料', hint: '补全影片资料只问这个能力（title + 至少一项详情）' },
    { value: 'actor-avatar', label: '演员头像', hint: '「演员」页补头像时用来搜索列表或抓主页' },
];

const defaultAttrOf = (mode: 'cover' | 'text' | 'link' | 'multi'): string =>
    mode === 'text' ? 'text' : mode === 'link' ? 'href' : 'src|data-src|data-original';

const newChain = (mode: 'cover' | 'text' | 'link' | 'multi'): FieldCandidate[] => {
    if (mode === 'multi') {
        // 多值字段（演员 / 标签）默认按"同节点取文本 + 链接"配，正好覆盖两家常见写法
        return [{ kind: 'css', selector: '', attr: 'text', linkAttr: 'href' }];
    }
    return [{ kind: 'css', selector: '', attr: defaultAttrOf(mode) }];
};

const emptyActorSearch = (): ActorSearchDraft => ({
    listSelector: '',
    nameSelector: '',
    nameAttr: '',
    avatarSelector: '',
    avatarAttr: 'src|data-src',
    linkSelector: '',
    linkAttr: 'href',
    profileAvatar: { candidates: [{ kind: 'css', selector: '', attr: 'src|data-src' }] },
});

export const blankRule = (): SiteRuleDraft => ({
    id: '',
    name: '',
    enabled: true,
    detailUrl: '',
    transport: 'browser',
    queryTransform: 'none',
    capabilities: ['cover', 'metadata'],
    actorSearch: emptyActorSearch(),
    verified: false,
    steps: [],
    gates: [],
    fields: {
        cover: { candidates: newChain('cover') },
        title: { candidates: [] },
        actors: { candidates: [] },
        releaseDate: { candidates: [] },
        duration: { candidates: [] },
        director: { candidates: [] },
        studio: { candidates: [] },
        series: { candidates: [] },
        tags: { candidates: [] },
        summary: { candidates: [] },
    },
});

interface LegacyFields {
    actress?: FieldGroup;
    actressLink?: FieldGroup;
}

/**
 * 把**任何来源**的规则（后端 JSON / 编辑器草稿 / 旧版 4 字段）变成完整可编辑的草稿。
 *
 * ⚠️ 旧规则兼容的判据：`actors` 为空且存在 `actress` / `actressLink` ⇒ 用演员名候选
 * 合成一条成对候选（`attr: 'text'` + `linkAttr: 'href'`）。候选**一个都不丢**，
 * 只是换了存放位置 —— 这样用户改都不用改就能继续用。
 */
export function cloneRule(raw: unknown): SiteRuleDraft {
    const base = blankRule();
    const r = (raw ?? {}) as Partial<SiteRuleDraft> & { fields?: Partial<Record<FieldKey, FieldGroup>> & LegacyFields };
    const c = JSON.parse(JSON.stringify(r)) as typeof r;

    const steps = Array.isArray(c.steps)
        ? (c.steps as Array<Partial<ActionStep> & { ms?: number | string }>).map((s) => ({
            ...s,
            act: (s.act ?? 'click') as ActKind,
            ms: s.ms !== undefined && s.ms !== null ? String(s.ms) : undefined,
        }))
        : [];

    const fields = {} as Record<FieldKey, FieldGroup>;
    for (const key of FIELD_ORDER) {
        fields[key] = { candidates: c.fields?.[key]?.candidates ?? [] };
    }
    if (!fields.cover.candidates.length) fields.cover.candidates = newChain('cover');

    // 旧规则：actress / actressLink → 一条成对 actors 候选
    if (!fields.actors.candidates.length) {
        const legacyName = c.fields?.actress?.candidates ?? [];
        const legacyLink = c.fields?.actressLink?.candidates ?? [];
        if (legacyName.length) {
            fields.actors.candidates = legacyName.map(cand => ({ ...cand, linkAttr: 'href' }));
        } else if (legacyLink.length) {
            fields.actors.candidates = legacyLink.map(cand => ({ ...cand, attr: 'text', linkAttr: cand.attr || 'href' }));
        }
    }

    const caps = Array.isArray(c.capabilities) && c.capabilities.length
        ? (c.capabilities as RuleCapability[])
        : (['cover', 'metadata'] as RuleCapability[]);

    return {
        ...base,
        ...c,
        capabilities: caps,
        transport: 'browser',
        queryTransform: (c.queryTransform ?? 'none') as Transform,
        steps,
        gates: Array.isArray(c.gates)
            ? (c.gates as GateDraft[]).map((g) => ({ ...g, when: Array.isArray(g.when) ? g.when : [] }))
            : [],
        actorSearch: {
            ...emptyActorSearch(),
            ...(c.actorSearch ?? {}),
            profileAvatar: {
                candidates: c.actorSearch?.profileAvatar?.candidates?.length
                    ? c.actorSearch.profileAvatar.candidates
                    : emptyActorSearch().profileAvatar.candidates,
            },
        },
        fields,
    };
}

/** 草稿 → 提交给后端的形状：丢掉空候选、`wait` 的空 `ms` 去掉、`ms` 转数字 */
export function toPayload(d: SiteRuleDraft): SiteRuleWire {
    const clean = (list: FieldCandidate[] = []) => list.filter((c) => !!c.selector.trim());

    const fields: SiteRuleWire['fields'] = {};
    for (const key of FIELD_ORDER) {
        const list = clean(d.fields[key]?.candidates);
        // 封面**永远下发**（哪怕是空候选）：它是主字段，后端/试跑都以它为锚；
        // 其余 9 项为空就不写 —— 塞一堆 `{candidates: []}` 只会让规则文本读不出重点。
        if (list.length || key === 'cover') fields[key] = { candidates: list };
    }

    const caps = d.capabilities.filter(Boolean);
    const needsActorSearch = caps.includes('actor-avatar');
    const profile = clean(d.actorSearch.profileAvatar.candidates);

    return {
        ...d,
        id: d.id.trim(),
        name: d.name.trim(),
        detailUrl: d.detailUrl.trim(),
        capabilities: caps,
        actorSearch: needsActorSearch
            ? {
                listSelector: d.actorSearch.listSelector.trim(),
                nameSelector: d.actorSearch.nameSelector.trim(),
                nameAttr: d.actorSearch.nameAttr.trim() || undefined,
                avatarSelector: d.actorSearch.avatarSelector.trim(),
                avatarAttr: d.actorSearch.avatarAttr.trim() || 'src|data-src',
                linkSelector: d.actorSearch.linkSelector.trim() || undefined,
                linkAttr: d.actorSearch.linkAttr.trim() || 'href',
                ...(profile.length ? { profileAvatar: { candidates: profile } } : {}),
            }
            : undefined,
        steps: d.steps.map((s) => {
            const o: ActionStepWire = { act: s.act };
            if (s.selector) o.selector = s.selector;
            if (s.act === 'type') o.value = s.value || '{q}';
            if (s.act === 'press') o.key = s.key || 'Enter';
            if (s.act === 'goto') o.url = s.url || '';
            if (s.act === 'wait') {
                const n = Number(s.ms);
                if (n > 0) o.ms = n;
            }
            return o;
        }),
        // 空特征丢掉；`auto` 没有目标（do）等于点了没反应，也丢掉；`human` 只认不做，允许无 do
        gates: d.gates
            .map((g) => ({ ...g, when: g.when.filter((w) => !!(w.css || w.url || w.text || '').trim()) }))
            .filter((g) => g.when.length > 0 && (g.on === 'human' || !!g.do)),
        fields,
    };
}

/**
 * 随时保存草稿：只需填写合法的站点 ID 与 http(s) 入口地址。
 *
 * ⚠️ **不**因为"字段全空"或"能力换了"而挡保存：规则可以先存再慢慢校准
 * （这正是 `verified` 只作展示、不作闸门的原因）。
 */
export function canSave(_last: TestRun | null, d: SiteRuleDraft): boolean {
    return !!d.id.trim() && /^https?:\/\//i.test(d.detailUrl.trim());
}

/** 根据网址反推一个默认的站点 ID（如 https://www.javbus.com/{q} -> javbus） */
export function suggestRuleId(url: string): string {
    try {
        const host = new URL(url).hostname.replace(/^www\./i, '');
        const seg = host.split('.')[0] || host;
        return seg.toLowerCase().replace(/[^a-z0-9_-]/g, '');
    } catch {
        return '';
    }
}

/** 实时预览展开后的访问地址（与后端 urlTemplate.ts 口径一致） */
export function previewUrl(template: string, query: string, transform: Transform): string {
    if (!template || !query) return template;
    const applyPipe = (v: string, fn: string) => {
        if (fn === 'noDash') return v.replace(/-/g, '');
        if (fn === 'lower') return v.toLowerCase();
        if (fn === 'upper') return v.toUpperCase();
        if (fn === 'num') {
            const runs = v.match(/\d+/g) || [];
            return runs.reduce((a, b) => (b.length >= a.length ? b : a), '');
        }
        if (fn === 'alpha') return v.replace(/[^A-Za-z]/g, '');
        return v;
    };
    return template.replace(/\{q((?:\|[A-Za-z]+)*)\}/g, (_m, suffix: string) => {
        const fns = String(suffix).split('|').filter(Boolean);
        if (!fns.length) {
            const v = transform === 'strip-dash' ? query.replace(/-/g, '')
                : transform === 'lower' ? query.toLowerCase() : query;
            return encodeURIComponent(v);
        }
        let v = query;
        for (const f of fns) v = applyPipe(v, f);
        return fns.includes('raw') ? v : encodeURIComponent(v);
    });
}

/** 列表里显示站点主机名（地址写错时不至于整行空白） */
export function hostOf(url: string): string {
    try {
        return new URL(url).host;
    } catch {
        return url;
    }
}

/** 试跑结果 → 面板上逐行回显的字段（顺序与 FIELD_ORDER 一致，空值不列） */
export function fieldRows(last: TestRun | null): Array<{ key: FieldKey; label: string; value: string }> {
    if (!last || last.kind === 'error') return [];
    const out: Array<{ key: FieldKey; label: string; value: string }> = [];
    const push = (key: FieldKey, value: string) => {
        if (value) out.push({ key, label: FIELD_LABELS[key], value });
    };
    push('title', last.title || '');
    push('actors', (last.actors ?? []).map(a => (a.link ? `${a.name}（${a.link}）` : a.name)).join('、'));
    push('releaseDate', last.releaseDate || '');
    push('duration', last.duration || '');
    push('director', last.director || '');
    push('studio', last.studio || '');
    push('series', last.series || '');
    push('tags', (last.tags ?? []).join('、'));
    push('summary', last.summary || '');
    return out;
}
