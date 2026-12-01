/**
 * 待分配队列的勾选状态。
 * selected 按 workKey 记（**Set 整体替换**保证响应式），reload / 绑定成功都不丢；
 * currentKey = 「正在看这部」的单选精修位（面板跟着它走）。
 * Shift 范围选的锚 anchorIndex 只在普通 / Ctrl 点击时更新。
 */
import { ref } from 'vue';

export interface RowClickMods {
    ctrl: boolean;
    shift: boolean;
}

export function useAssignSelection() {
    const selected = ref<ReadonlySet<string>>(new Set());
    const currentKey = ref('');
    let anchorIndex = -1;

    /** 普通点击 = 单选（面板跟着走）；Ctrl+点击 = 加选/减选；Shift+点击 = 锚到当前范围 */
    function click(key: string, index: number, mods: RowClickMods, ordered: string[]) {
        if (mods.shift && anchorIndex >= 0 && anchorIndex < ordered.length) {
            const next = new Set(mods.ctrl ? selected.value : new Set<string>());
            for (let i = Math.min(anchorIndex, index); i <= Math.max(anchorIndex, index); i++) next.add(ordered[i]);
            selected.value = next;
            currentKey.value = key;
            return;
        }
        if (!mods.shift) anchorIndex = index;
        const next = new Set(selected.value);
        if (mods.ctrl) {
            if (next.has(key)) next.delete(key);
            else next.add(key);
        } else {
            next.clear();
            next.add(key);
        }
        selected.value = next;
        currentKey.value = key;
    }

    function selectAll(ordered: string[]) {
        selected.value = new Set(ordered);
        anchorIndex = ordered.length - 1;
    }

    function clear() {
        selected.value = new Set();
        anchorIndex = -1;
    }

    function unselect(key: string) {
        const next = new Set(selected.value);
        next.delete(key);
        selected.value = next;
    }

    /** 绑定成功后把处理完的从选择里拿掉（失败项留在队里） */
    function drop(keys: string[]) {
        const next = new Set(selected.value);
        for (const k of keys) next.delete(k);
        selected.value = next;
    }

    function move(delta: number, ordered: string[]) {
        if (!ordered.length) return;
        const at = ordered.indexOf(currentKey.value);
        const to = at === -1 ? (delta > 0 ? 0 : ordered.length - 1) : Math.min(ordered.length - 1, Math.max(0, at + delta));
        currentKey.value = ordered[to];
    }

    /** reload 后当前行可能已被处理掉 ⇒ 落回队首 */
    function ensureCurrent(ordered: string[]) {
        if (!ordered.includes(currentKey.value)) currentKey.value = ordered[0] ?? '';
    }

    return { selected, currentKey, click, selectAll, clear, unselect, drop, move, ensureCurrent };
}
