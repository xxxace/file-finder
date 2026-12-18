/**
 * 任务列表的通用逻辑（补头像 / 演员资料共用）
 * ===========================================================================
 * 两个任务的行字段名不同（`hitSite` vs `source`、`query` vs `name`），但**状态语义相同**：
 * `ok` 成功 / `blocked` 被验证拦 / 其余一律是"没成"。
 * 所以归类与筛选只写这一份 —— 各写一套的下场是同一个"失败"在两个面板里口径不同。
 */

export type RowKind = 'ok' | 'fail' | 'blocked';
export type TaskFilter = 'all' | RowKind;

/**
 * 明细一次最多渲染多少行。
 * 600 部的任务收尾时全量挂 DOM 会明显卡一下，而用户真正要看的是失败项 ——
 * 超过就折叠，下面给一句"还有 N 行"。
 */
export const MAX_ROWS = 200;

/** 只要求有 status，其余字段由具体任务决定 */
export interface StatusRow {
    status?: string;
}

export function classifyRow(row: StatusRow): RowKind {
    if (row.status === 'ok') return 'ok';
    if (row.status === 'blocked') return 'blocked';
    // bad-cover / no-match / no-id / miss / error 全部归"没成"
    return 'fail';
}

export function filterRows<T extends StatusRow>(rows: T[] | undefined, filter: TaskFilter): T[] {
    const all = rows ?? [];
    if (filter === 'all') return all;
    return all.filter((r) => classifyRow(r) === filter);
}

export interface FilterChip {
    key: TaskFilter;
    label: string;
    /** 0 时界面不显示数字，避免一排「全部 30 · 成功 9 · 失败 0 · 被拦 0」的噪音 */
    count: number;
}

/** 筛选条的四颗胶囊，计数按当前 rows 现算 */
export function buildFilters(rows: StatusRow[] | undefined): FilterChip[] {
    const list = rows ?? [];
    let ok = 0;
    let fail = 0;
    let blocked = 0;
    for (const r of list) {
        const k = classifyRow(r);
        if (k === 'ok') ok += 1;
        else if (k === 'blocked') blocked += 1;
        else fail += 1;
    }
    return [
        { key: 'all', label: '全部', count: list.length },
        { key: 'ok', label: '成功', count: ok },
        { key: 'fail', label: '失败', count: fail },
        { key: 'blocked', label: '被拦', count: blocked },
    ];
}
