/**
 * 补资料任务的专属逻辑（无 Vue、无请求依赖 ⇒ 可被测试直接跑）
 * ===========================================================================
 * 只管两件补资料才有的东西：
 *   ① 八字段填了几个
 *   ② 汇总成收尾报告（含「重试失败的 N 部」要用的番号清单）
 *
 * 行的归类/筛选在 `taskModel.ts` —— 那是与补头像共用的判据，不在这里重复。
 *
 * ⚠️ 八字段判据**不与后端 `metadataReady` 合并**：那是"够不够写库"的宽松口径
 *    （标题 + 任意一项即算齐），这里是"用户看着齐不齐"。两者用途不同，
 *    合并的后果是报告说"全部完整"、点进去演员还是空的。
 */
import { classifyRow } from './taskModel';
import type { GrabRowLike, MetadataFieldsLike } from './coverModel';

/** 八字段（封面不算：它在盘上是文件，不是站点资料） */
export const EIGHT_FIELDS = [
    'title', 'releaseDate', 'duration', 'director', 'studio', 'series', 'tags', 'actors',
] as const;

/** 这一行填了几个字段（0~8） */
export function fieldCount(meta?: MetadataFieldsLike | null): number {
    if (!meta) return 0;
    let n = 0;
    if (meta.title) n += 1;
    if (meta.releaseDate) n += 1;
    if (meta.duration) n += 1;
    if (meta.director) n += 1;
    if (meta.studio) n += 1;
    if (meta.series) n += 1;
    if (meta.tags?.length) n += 1;
    if (meta.actors?.length) n += 1;
    return n;
}

export type Completeness = 'full' | 'partial' | 'none';

export function completeness(meta?: MetadataFieldsLike | null): Completeness {
    const n = fieldCount(meta);
    if (n >= EIGHT_FIELDS.length) return 'full';
    return n > 0 ? 'partial' : 'none';
}

export interface TaskReport {
    total: number;
    ok: number;
    fail: number;
    blocked: number;
    /** 成功行里八字段齐的部数 */
    full: number;
    /** 成功行里只填了一部分的部数 */
    partial: number;
    /** 需要重试的番号（失败 + 被拦，去重、保持出现顺序） */
    failedQueries: string[];
    /** 收尾一句话，直接往界面放 */
    headline: string;
}

/**
 * 汇总成报告。
 * `total` 由调用方给**任务自己的** total（暂停/终止时 `rows` 少于 total，不能拿 rows.length 顶）。
 */
export function buildReport(rows: GrabRowLike[] | undefined, total: number): TaskReport {
    const list = rows ?? [];
    let ok = 0;
    let fail = 0;
    let blocked = 0;
    let full = 0;
    let partial = 0;
    const failedQueries: string[] = [];
    const seen = new Set<string>();

    for (const r of list) {
        const kind = classifyRow(r);
        if (kind === 'ok') {
            ok += 1;
            const c = completeness(r.metadata);
            if (c === 'full') full += 1;
            else if (c === 'partial') partial += 1;
            continue;
        }
        if (kind === 'blocked') blocked += 1;
        else fail += 1;
        // 番号为空（认不出番号）的行没法重试，不往清单里塞
        if (r.query && !seen.has(r.query)) {
            seen.add(r.query);
            failedQueries.push(r.query);
        }
    }

    const done = ok + fail + blocked;
    const untouched = Math.max(0, total - done);
    const parts: string[] = [`成功 ${ok}`];
    if (fail) parts.push(`失败 ${fail}`);
    if (blocked) parts.push(`被拦 ${blocked}`);
    if (untouched) parts.push(`未跑 ${untouched}`);

    const headline = total <= 0 ? '没有可执行的目标' : `${total} 部里${parts.join(' · ')}`;
    return { total, ok, fail, blocked, full, partial, failedQueries, headline };
}

/** 字段完整度的一句话（报告卡第二行用；全齐就明说） */
export function completenessNote(report: TaskReport): string {
    if (report.ok === 0) return '';
    if (report.full === report.ok) return '八字段全部齐全';
    return `八字段齐全 ${report.full} 部 · 部分字段 ${report.partial} 部`;
}
