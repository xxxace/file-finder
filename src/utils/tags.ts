/**
 * 标签输入框 → 数组。
 *
 * 两个编辑弹窗（作品元数据、演员编辑）各写过一遍同样的 8 行：
 * 中文逗号 / 顿号 / 英文逗号都是分隔符，去空、去重、保留首次出现的顺序。
 */
export function splitTags(raw: string): string[] {
    const out: string[] = [];
    for (const part of raw.split(/[,，、]/)) {
        const t = part.trim();
        if (t && !out.includes(t)) out.push(t);
    }
    return out;
}
