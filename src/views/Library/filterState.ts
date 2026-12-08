/**
 * 片库侧栏筛选状态的**纯函数**变换层（零 Vue 依赖）。
 *
 * 唯一不变量：**永不原地改**。侧栏每次交互都从 `cloneFilter` 起一份新对象再 `emit`，
 * 原因是 `library` 页把同一个 filter 既喂给请求、又用做胶囊条的比对基准 ——
 * 就地改会让「改动」和「已发出去的请求」共用一份引用，重查判断就永远为假。
 *
 * 删除口径：某个维度被清空 ⇒ **删掉这个字段**（而不是留空数组）。
 * 服务端两种写法等价（都判 `length > 0`），但留空数组会让上层「有没有筛选」的判断
 * 多出一层"非空才算"的特例，胶囊条也就无从知道该不该出条件。
 */
import type {
    ActiveFilterChip,
    ActorBodyFilter,
    FilterMatchMode,
    LibraryFacetsResponse,
    LibraryFilterState,
    LibraryMultiValueFilter,
    NumericRange,
} from '../../../shared/contracts';

/** 侧栏下拉列表的统一行（标签用 tag_key、演员用 actorId、其余用原文当值） */
export interface FilterListOption {
    value: string;
    label: string;
    count?: number;
}

export type MultiFilterGroup = 'tags' | 'actors';
export type TextFilterGroup = 'years' | 'studios' | 'series' | 'directors';
export type BodyRangeKey = 'heightCm' | 'bustCm' | 'waistCm' | 'hipCm';

const RANGE_KEYS: BodyRangeKey[] = ['heightCm', 'bustCm', 'waistCm', 'hipCm'];

function cloneMulti(src?: LibraryMultiValueFilter): LibraryMultiValueFilter | undefined {
    return src ? { values: [...src.values], mode: src.mode } : undefined;
}

function cloneRange(src?: NumericRange): NumericRange | undefined {
    if (!src) return undefined;
    const out: NumericRange = {};
    if (src.min !== undefined) out.min = src.min;
    if (src.max !== undefined) out.max = src.max;
    return out;
}

function cloneBody(src?: ActorBodyFilter): ActorBodyFilter | undefined {
    if (!src) return undefined;
    const out: ActorBodyFilter = {};
    if (src.cups?.length) out.cups = [...src.cups];
    for (const key of RANGE_KEYS) {
        const range = cloneRange(src[key]);
        if (range) out[key] = range;
    }
    return out;
}

export function cloneFilter(filter: LibraryFilterState): LibraryFilterState {
    return {
        ...filter,
        pinyinActorIds: filter.pinyinActorIds ? [...filter.pinyinActorIds] : undefined,
        tags: cloneMulti(filter.tags),
        actors: cloneMulti(filter.actors),
        years: filter.years ? [...filter.years] : undefined,
        studios: filter.studios ? [...filter.studios] : undefined,
        series: filter.series ? [...filter.series] : undefined,
        directors: filter.directors ? [...filter.directors] : undefined,
        actorBody: cloneBody(filter.actorBody),
    };
}

export function readMode(filter: LibraryFilterState, group: MultiFilterGroup): FilterMatchMode {
    return filter[group]?.mode ?? 'all';
}

/** 组内逻辑换档。没人选时也照样记下来 —— 它是"下一次点选时"的口径 */
export function toggleMode(filter: LibraryFilterState, group: MultiFilterGroup): LibraryFilterState {
    const next = cloneFilter(filter);
    const cur = next[group];
    next[group] = { values: cur ? [...cur.values] : [], mode: readMode(filter, group) === 'all' ? 'any' : 'all' };
    return next;
}

export function toggleValue(
    filter: LibraryFilterState,
    group: MultiFilterGroup,
    value: string,
): LibraryFilterState {
    const next = cloneFilter(filter);
    const cur = next[group];
    const values = cur?.values ?? [];
    const picked = values.includes(value) ? values.filter((v) => v !== value) : [...values, value];
    if (picked.length === 0) delete next[group];
    else next[group] = { values: picked, mode: readMode(filter, group) };
    return next;
}

/** 批量写入标签 / 演员的已选项与组内逻辑（浮层点「确定」时一次提交，避免勾选过程反复重查） */
export function setMultiFilter(
    filter: LibraryFilterState,
    group: MultiFilterGroup,
    values: string[],
    mode: FilterMatchMode,
): LibraryFilterState {
    const next = cloneFilter(filter);
    const deduped = [...new Set(values)];
    if (deduped.length === 0) {
        if (mode === 'all') delete next[group];
        else next[group] = { values: [], mode };
    } else {
        next[group] = { values: deduped, mode };
    }
    return next;
}

/** 年份 / 厂商 / 系列 / 导演：组内固定 OR，只读写字符串数组 */
export function toggleText(filter: LibraryFilterState, group: TextFilterGroup, value: string): LibraryFilterState {
    const next = cloneFilter(filter);
    const values = next[group] ?? [];
    const picked = values.includes(value) ? values.filter((v) => v !== value) : [...values, value];
    if (picked.length === 0) delete next[group];
    else next[group] = picked;
    return next;
}

export function setTextFilter(
    filter: LibraryFilterState,
    group: TextFilterGroup,
    values: string[],
): LibraryFilterState {
    const next = cloneFilter(filter);
    const deduped = [...new Set(values)];
    if (deduped.length === 0) delete next[group];
    else next[group] = deduped;
    return next;
}

/**
 * 生效的**维度**数（不含关键词 `q` / 拼音演员 —— 那是顶栏搜索带进来的条件，不是侧栏维度）。
 *
 * ⚠️ 侧栏「N 项生效」与 `isFilterActive` 共用这一份枚举：新增维度只改这里。
 *    两处各写一遍的后果是"一处记得加、一处忘"，而这两处一个决定按钮亮不亮、
 *    一个决定标题上的数字 —— 漂了之后没人能一眼看出哪个才是对的。
 */
export function countActiveDimensions(filter: LibraryFilterState): number {
    const body = filter.actorBody;
    let n = 0;
    if (filter.tags?.values.length) n++;
    if (filter.actors?.values.length) n++;
    if (filter.years?.length) n++;
    if (filter.studios?.length) n++;
    if (filter.series?.length) n++;
    if (filter.directors?.length) n++;
    if (body?.cups?.length) n++;
    if (RANGE_KEYS.some((key) => body !== undefined && body[key] !== undefined && !rangeIsEmpty(body[key]))) n++;
    if (filter.onlineOnly) n++;
    if (filter.missingActorsOnly) n++;
    return n;
}

/**
 * 是否"有条件生效"。`q` / `pinyinActorIds` 也算 —— 重置按钮要能清掉顶栏搜索带进来的条件，
 * 只数侧栏自己的维度会让按钮在"只有关键词"时表现为不可点。
 */
export function isFilterActive(filter: LibraryFilterState): boolean {
    return Boolean(filter.q?.trim() || filter.pinyinActorIds?.length) || countActiveDimensions(filter) > 0;
}

export function toggleFlag(
    filter: LibraryFilterState,
    key: 'onlineOnly' | 'missingActorsOnly',
    on: boolean,
): LibraryFilterState {
    const next = cloneFilter(filter);
    if (on) next[key] = true;
    else delete next[key];
    return next;
}

function rangeIsEmpty(range?: NumericRange): boolean {
    return !range || (range.min === undefined && range.max === undefined);
}

function bodyIsEmpty(body: ActorBodyFilter): boolean {
    return !body.cups?.length && RANGE_KEYS.every((key) => rangeIsEmpty(body[key]));
}

function assignBody(next: LibraryFilterState, body: ActorBodyFilter): LibraryFilterState {
    if (bodyIsEmpty(body)) delete next.actorBody;
    else next.actorBody = body;
    return next;
}

export function toggleCup(filter: LibraryFilterState, cup: string): LibraryFilterState {
    const next = cloneFilter(filter);
    const body: ActorBodyFilter = next.actorBody ?? {};
    const cups = body.cups ?? [];
    const picked = cups.includes(cup) ? cups.filter((c) => c !== cup) : [...cups, cup];
    if (picked.length === 0) delete body.cups;
    else body.cups = picked;
    return assignBody(next, body);
}

export function setCupsFilter(filter: LibraryFilterState, cups: string[]): LibraryFilterState {
    const next = cloneFilter(filter);
    const body: ActorBodyFilter = next.actorBody ?? {};
    const deduped = [...new Set(cups)];
    if (deduped.length === 0) delete body.cups;
    else body.cups = deduped;
    return assignBody(next, body);
}

/** `undefined` = 这个端被清空（不是"改成 0"）。两端都没了 ⇒ 整个维度连字段一起删 */
export function setRange(
    filter: LibraryFilterState,
    dim: BodyRangeKey,
    end: 'min' | 'max',
    value: number | undefined,
): LibraryFilterState {
    const next = cloneFilter(filter);
    const body: ActorBodyFilter = next.actorBody ?? {};
    const range: NumericRange = { ...(body[dim] ?? {}) };
    if (value === undefined) delete range[end];
    else range[end] = value;
    if (rangeIsEmpty(range)) delete body[dim];
    else body[dim] = range;
    return assignBody(next, body);
}

const RANGE_META: Array<{ dim: BodyRangeKey; label: string }> = [
    { dim: 'heightCm', label: '身高' },
    { dim: 'bustCm', label: '胸围' },
    { dim: 'waistCm', label: '腰围' },
    { dim: 'hipCm', label: '臀围' },
];

export function emptyFacets(): LibraryFacetsResponse {
    return {
        actors: [],
        tags: [],
        years: [],
        studios: [],
        series: [],
        directors: [],
        cups: [],
        ranges: {
            heightCm: { min: null, max: null },
            bustCm: { min: null, max: null },
            waistCm: { min: null, max: null },
            hipCm: { min: null, max: null },
        },
    };
}

function cleanRange(r?: NumericRange): NumericRange | undefined {
    if (!r) return undefined;
    const out: NumericRange = {};
    if (typeof r.min === 'number' && Number.isFinite(r.min)) out.min = r.min;
    if (typeof r.max === 'number' && Number.isFinite(r.max)) out.max = r.max;
    return out.min !== undefined || out.max !== undefined ? out : undefined;
}

/** 归一化筛选状态，去除空串、空数组与无效区间，用于稳定序列化与请求提交。 */
export function normalizeLibraryFilter(filter: LibraryFilterState): LibraryFilterState {
    const out: LibraryFilterState = {};
    const q = filter.q?.trim();
    if (q) out.q = q;

    if (filter.pinyinActorIds?.length) {
        const ids = [...new Set(filter.pinyinActorIds.map((x) => x.trim()).filter(Boolean))];
        if (ids.length) out.pinyinActorIds = ids;
    }

    if (filter.tags?.values.length) {
        const values = [...new Set(filter.tags.values.map((x) => x.trim()).filter(Boolean))];
        if (values.length) out.tags = { values, mode: filter.tags.mode };
    }
    if (filter.actors?.values.length) {
        const values = [...new Set(filter.actors.values.map((x) => x.trim()).filter(Boolean))];
        if (values.length) out.actors = { values, mode: filter.actors.mode };
    }

    for (const key of ['years', 'studios', 'series', 'directors'] as const) {
        const arr = filter[key];
        if (arr?.length) {
            const values = [...new Set(arr.map((x) => x.trim()).filter(Boolean))];
            if (values.length) out[key] = values;
        }
    }

    if (filter.actorBody) {
        const body: ActorBodyFilter = {};
        if (filter.actorBody.cups?.length) {
            const cups = [...new Set(filter.actorBody.cups.map((x) => x.trim().toUpperCase()).filter(Boolean))];
            if (cups.length) body.cups = cups;
        }
        for (const { dim } of RANGE_META) {
            const r = cleanRange(filter.actorBody[dim]);
            if (r) body[dim] = r;
        }
        if (body.cups?.length || body.heightCm || body.bustCm || body.waistCm || body.hipCm) {
            out.actorBody = body;
        }
    }

    if (filter.onlineOnly) out.onlineOnly = true;
    if (filter.missingActorsOnly) out.missingActorsOnly = true;
    return out;
}

export function serializeLibraryFilter(filter: LibraryFilterState): string {
    return JSON.stringify(normalizeLibraryFilter(filter));
}

export function parseLibraryFilter(json: string | null | undefined): LibraryFilterState {
    if (!json || typeof json !== 'string') return {};
    try {
        const parsed = JSON.parse(json);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
        return normalizeLibraryFilter(parsed as LibraryFilterState);
    } catch {
        return {};
    }
}

function formatRangeChipLabel(r: NumericRange): string {
    if (r.min !== undefined && r.max !== undefined) return `${r.min}–${r.max}cm`;
    if (r.min !== undefined) return `≥${r.min}cm`;
    return `≤${r.max}cm`;
}

/** 将当前 `LibraryFilterState` 映射为顶栏单行胶囊列表（纯函数）。 */
export function buildActiveFilterChips(
    filter: LibraryFilterState,
    facets?: LibraryFacetsResponse | null,
): ActiveFilterChip[] {
    const chips: ActiveFilterChip[] = [];

    const q = filter.q?.trim();
    if (q) {
        chips.push({ id: 'q', group: '搜索', label: q, kind: 'q', value: q });
    }
    if (filter.onlineOnly) {
        chips.push({ id: 'flag:onlineOnly', group: '状态', label: '仅在线硬盘', kind: 'flag', value: 'onlineOnly' });
    }
    if (filter.missingActorsOnly) {
        chips.push({ id: 'flag:missingActorsOnly', group: '状态', label: '待分配（缺演员）', kind: 'flag', value: 'missingActorsOnly' });
    }

    if (filter.tags?.values.length) {
        const tagLabelMap = new Map(facets?.tags.map((t) => [t.key, t.label]) ?? []);
        const group = filter.tags.mode === 'all' ? '标签·全' : '标签·任';
        for (const key of filter.tags.values) {
            chips.push({
                id: `tag:${key}`,
                group,
                label: tagLabelMap.get(key) ?? key,
                kind: 'tag',
                value: key,
            });
        }
    }

    if (filter.actors?.values.length) {
        const actorNameMap = new Map(facets?.actors.map((a) => [a.actorId, a.canonicalName]) ?? []);
        const group = filter.actors.mode === 'all' ? '演员·全' : '演员·任';
        for (const id of filter.actors.values) {
            chips.push({
                id: `actor:${id}`,
                group,
                label: actorNameMap.get(id) ?? id,
                kind: 'actor',
                value: id,
            });
        }
    }

    for (const y of filter.years ?? []) {
        chips.push({ id: `year:${y}`, group: '年份', label: y, kind: 'year', value: y });
    }
    for (const s of filter.studios ?? []) {
        chips.push({ id: `studio:${s}`, group: '厂商', label: s, kind: 'studio', value: s });
    }
    for (const s of filter.series ?? []) {
        chips.push({ id: `series:${s}`, group: '系列', label: s, kind: 'series', value: s });
    }
    for (const d of filter.directors ?? []) {
        chips.push({ id: `director:${d}`, group: '导演', label: d, kind: 'director', value: d });
    }

    for (const c of filter.actorBody?.cups ?? []) {
        chips.push({ id: `cup:${c}`, group: '罩杯', label: `${c}杯`, kind: 'cup', value: c });
    }

    for (const { dim, label } of RANGE_META) {
        const r = cleanRange(filter.actorBody?.[dim]);
        if (r) {
            chips.push({
                id: `range:${dim}`,
                group: label,
                label: formatRangeChipLabel(r),
                kind: 'range',
                value: dim,
            });
        }
    }

    return chips;
}

/** 移除指定 ID 的胶囊，不可变返回新 `LibraryFilterState`。 */
export function removeFilterChip(filter: LibraryFilterState, chipId: string): LibraryFilterState {
    if (chipId === 'q') {
        const next = cloneFilter(filter);
        delete next.q;
        delete next.pinyinActorIds;
        return next;
    }
    if (chipId === 'flag:onlineOnly') return toggleFlag(filter, 'onlineOnly', false);
    if (chipId === 'flag:missingActorsOnly') return toggleFlag(filter, 'missingActorsOnly', false);

    const colon = chipId.indexOf(':');
    if (colon <= 0) return cloneFilter(filter);
    const prefix = chipId.slice(0, colon);
    const value = chipId.slice(colon + 1);

    switch (prefix) {
        case 'tag':
            return filter.tags?.values.includes(value) ? toggleValue(filter, 'tags', value) : cloneFilter(filter);
        case 'actor':
            return filter.actors?.values.includes(value) ? toggleValue(filter, 'actors', value) : cloneFilter(filter);
        case 'year':
            return filter.years?.includes(value) ? toggleText(filter, 'years', value) : cloneFilter(filter);
        case 'studio':
            return filter.studios?.includes(value) ? toggleText(filter, 'studios', value) : cloneFilter(filter);
        case 'series':
            return filter.series?.includes(value) ? toggleText(filter, 'series', value) : cloneFilter(filter);
        case 'director':
            return filter.directors?.includes(value) ? toggleText(filter, 'directors', value) : cloneFilter(filter);
        case 'cup':
            return filter.actorBody?.cups?.includes(value) ? toggleCup(filter, value) : cloneFilter(filter);
        case 'range': {
            const dim = value as BodyRangeKey;
            const afterMin = setRange(filter, dim, 'min', undefined);
            return setRange(afterMin, dim, 'max', undefined);
        }
        default:
            return cloneFilter(filter);
    }
}
