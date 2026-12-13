/**
 * 纵向菜单的「键盘光标 + 移动音效」—— 手写 `.ctx-item` 菜单的**唯一**一份实现。
 *
 * 为什么不是组件：这三处菜单的**数据来源**根本不同 —— 主网格是模板里手写的 9 个 `v-if` 按钮、
 * 首页盘是 `v-for` 数组、收藏夹是 2 个固定项；抽成组件就得把它们改成 props 配置式，
 * 而每个按钮的动作（重命名要走确认框、加入收藏要读 store）各不相同。那是为复用而过度工程。
 * ⇒ 抽「行为」不抽「结构」：本 hook 只认容器 + `.ctx-item`，模板一个字都不用改结构。
 *
 * ⚠️ 光标状态存在 **DOM 类**上（`.is-cursor`），不进 Vue 响应式：菜单是瞬时 UI，
 *    花一份 ref + 每行一个 `:class` 只为了把同一个信息存两遍，没有收益。
 *    模板因此**不需要**给每一行编号 —— 这正是手写 `v-if` 菜单最怕的事。
 * ⚠️ 回车 = `cursorEl.click()`：动作本来就绑在按钮的 click 上，不必在这里再抄一遍
 *    每个菜单的 switch。disabled 的项会在 `items()` 里被 `:not(:disabled)` 排除。
 * ⚠️ **打开时不高亮任何一行**（业主 2026-11-11 裁决）：光标仍指向第 0 项，
 *    所以回车照样能直接开第一项 —— 看不见但可预期。鼠标移入 / 按方向键才亮。
 * ⚠️ 位置没变就不出声：鼠标在同一行里晃、或方向键顶到头，都不该再响一声。
 *    判据与多文件弹层 `moveTo()` 的 `if (i === fileCursor) return` 同一条。
 * ⚠️ 四个方向都收：这一层是纵向的，但用户手上的肌肉记忆来自网格（←→），
 *    只收 ↑↓ 等于让他在最熟的方向上按不动。到头**不环绕** —— 短列表环绕会点错。
 */

import type { Ref } from 'vue';
import { playSfx } from '@/utils/sfx';

export interface MenuCursorOptions {
    /** 菜单容器（`.ctx-menu` 那一层） */
    container: Ref<HTMLElement | null>;
    /** 行选择器，默认 `.ctx-item`；总会被追加 `:not(:disabled)` */
    itemSelector?: string;
    /** Esc 的处理（各菜单的关闭方式不同，由调用方给） */
    onEscape?: () => void;
}

export default function useMenuCursor({ container, itemSelector = '.ctx-item', onEscape }: MenuCursorOptions) {
    let cursorEl: HTMLElement | null = null;
    /** 是否已经"亮出来"过 —— 打开时保持 false，见文件头第三条判据 */
    let shown = false;

    const items = (): HTMLElement[] => {
        const box = container.value;
        if (!box) return [];
        return Array.from(box.querySelectorAll<HTMLElement>(`${itemSelector}:not(:disabled)`));
    };

    const paint = () => {
        for (const el of items()) el.classList.toggle('is-cursor', shown && el === cursorEl);
    };

    const moveTo = (el: HTMLElement | null, scrollIntoView = false) => {
        if (!el) return;
        if (el === cursorEl && shown) return;
        cursorEl = el;
        shown = true;
        paint();
        if (scrollIntoView) el.scrollIntoView({ block: 'nearest' });
        playSfx('file-move');
    };

    /** 打开 / 关闭时调用：光标回到第一项，但不亮 */
    const reset = () => {
        cursorEl = items()[0] ?? null;
        shown = false;
        paint();
    };

    const onHover = (e: MouseEvent) => {
        const el = (e.target as HTMLElement | null)?.closest<HTMLElement>(itemSelector);
        if (el && container.value?.contains(el)) moveTo(el);
    };

    const onKeydown = (e: KeyboardEvent) => {
        const list = items();
        if (!list.length) return;

        if (e.key === 'Enter') {
            // ⚠️ `e.repeat` 必须挡：长按回车会连触发同一个动作（多文件弹层实测 1 秒 33 次）。
            //    方向键相反，**要** repeat（长按连续选是想要的）。
            if (e.repeat) return;
            cursorEl?.click();
            e.preventDefault();
            return;
        }
        if (e.key === 'Escape') {
            onEscape?.();
            e.preventDefault();
            return;
        }

        const step =
            e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1
            : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1
            : 0;
        if (!step) return;
        e.preventDefault();
        const at = cursorEl ? list.indexOf(cursorEl) : -1;
        const next = at < 0
            ? (step > 0 ? 0 : list.length - 1)
            : Math.min(Math.max(at + step, 0), list.length - 1);
        moveTo(list[next], true);
    };

    return { reset, onHover, onKeydown };
}
