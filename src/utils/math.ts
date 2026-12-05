/**
 * 数值夹取 —— 全站只此一份。
 *
 * 2026-12-05 之前 `clamp` 在 8 个文件里各写了一遍（画布 / 卡片 / 抽帧 / 音效 / 轨道），
 * 语义完全一样。写着写着就会有一处写成 `Math.max(min, Math.min(max, v))` 的另一半顺序 ——
 * 结果一样，但读的人得每次重新验一遍。
 */
export function clamp(v: number, min: number, max: number): number {
    return Math.min(Math.max(v, min), max);
}
