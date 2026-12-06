/**
 * 网格几何：纯函数，不碰 DOM。
 *
 * 不假设列数：行结构由实测的布局坐标 `offsetTop` 推出，
 * 从而天然兼容不同密度档位、响应式网格以及搜索过滤后的残行。
 */

/**
 * 单个格子在这批里的位置。
 * ⚠️ `rowTop` 必须是布局坐标 `offsetTop`，不能用 `getBoundingClientRect().top`：
 * 焦点格 `transform: scale(1.012)` 会抬高 `rect.top` 超过 `ROW_EPS` ⇒ 被判成单独一行 ⇒ 方向键错位。
 */
export interface CellBox {
    key: string;
    rowTop: number;
}

/** 同行判定容差（px）：吸收亚像素误差，但远小于 `scale` 带来的 `rect.top` 偏移。 */
const ROW_EPS = 1;

/** 视口边界容差（px）：吸收 `getBoundingClientRect` 浮点误差，贴边行也算可见。 */
const ROW_H_EPS = 1;

/**
 * 把一屏格子按 `rowTop`（布局坐标 `offsetTop`）分成有序的行。
 * 输入顺序即 DOM 顺序，输出的 `rows[r][c]` 为从上到下、从左到右的视觉位置。
 */
export function groupRows(cells: CellBox[]): string[][] {
    const rows: string[][] = [];
    let base = Number.NaN;
    for (const cell of cells) {
        if (rows.length === 0 || Math.abs(cell.rowTop - base) > ROW_EPS) {
            rows.push([cell.key]);
            base = cell.rowTop;
        } else {
            rows[rows.length - 1]!.push(cell.key);
        }
    }
    return rows;
}

export type Dir = 'up' | 'down' | 'left' | 'right';

export interface Pos {
    r: number;
    c: number;
}

const outOfRange = (rows: string[][], p: Pos) =>
    p.r < 0 || p.r >= rows.length || p.c < 0 || p.c >= rows[p.r]!.length;

/**
 * 在 `rows` 里按方向走一格：
 * - 左右：越界即停住（保持"在当前行内移动"的直觉）。
 * - 上下：目标行存在时列号 clamp 到该行长度（残行也能往下走）。
 */
export function stepPos(rows: string[][], from: Pos, dir: Dir): Pos {
    if (dir === 'left' || dir === 'right') {
        const next: Pos = { r: from.r, c: from.c + (dir === 'right' ? 1 : -1) };
        return outOfRange(rows, next) ? from : next;
    }
    const nr = from.r + (dir === 'down' ? 1 : -1);
    if (nr < 0 || nr >= rows.length) return from;
    return { r: nr, c: Math.min(from.c, rows[nr]!.length - 1) };
}

/** 在 `rows` 里找 `key` 的坐标，找不到返回 `null`。 */
export function posOf(rows: string[][], key: string): Pos | null {
    for (let r = 0; r < rows.length; r++) {
        const c = rows[r]!.indexOf(key);
        if (c >= 0) return { r, c };
    }
    return null;
}

/**
 * 首次激活的落点：视口里最靠上那一行的第一格。
 * `rowTops` 与 `viewTop/viewBottom` 同为视口坐标（`getBoundingClientRect`），不可与 `offsetTop` 混用。
 */
export function firstVisibleKey(
    rows: string[][],
    rowTops: number[],
    viewTop: number,
    viewBottom: number,
): string {
    for (let r = 0; r < rows.length; r++) {
        const top = rowTops[r]!;
        if (top < viewBottom - ROW_EPS && top + ROW_H_EPS > viewTop) return rows[r]![0]!;
    }
    return rows[0]?.[0] ?? '';
}
