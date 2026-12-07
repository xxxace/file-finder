/**
 * 下拉菜单（`n-dropdown`）的「移动一格响一声」。
 *
 * ⚠️ 为什么只能全局挂一次：naive 把 dropdown 菜单 teleport 到 body，页面模板里挂不到那个容器；
 *    而 `.ctx-item` 是我们自己渲染的，所以 `useMenuCursor` 能在容器上直接监听。
 * ⚠️ 为什么读 DOM 的 `--pending` 而不自己算方向：naive 的 pending = hover ?? keyboard，
 *    鼠标与键盘共用同一个标记 ⇒ 一处判断覆盖两种输入，也不用重写它的键盘逻辑。
 * ⚠️ 为什么必须 `requestAnimationFrame`：naive 在自己的 keydown 处理里改 pending，
 *    我们若同步读，读到的还是**上一项**（与右键菜单定位那条"抢在 DOM 更新之前"同一个坑）。
 * ⚠️ 判据是"序号变了"不是"元素变了"：Vue 重渲染会换元素引用却仍指向同一项，按元素比会误响。
 * ⚠️ 鼠标走 `mouseover` 门闩（只在菜单内才起 rAF），键盘不设门闩 ——
 *    按方向键时事件目标可能不在 `.n-dropdown` 里，设门闩就永远不响了。
 */

import { onScopeDispose } from 'vue';
import { playSfx } from '@/utils/sfx';

export default function useDropdownSfx(): void {
    /** 上一次指向的序号；-1 = 当前没有指向任何一项 */
    let lastIndex = -1;
    let raf = 0;

    const probe = () => {
        raf = 0;
        const menu = document.querySelector('.n-dropdown');
        const pending = menu?.querySelector('.n-dropdown-option-body--pending') ?? null;
        if (!menu || !pending) {
            lastIndex = -1;
            return;
        }
        const at = Array.from(menu.querySelectorAll('.n-dropdown-option-body')).indexOf(pending);
        if (at === lastIndex) return;
        lastIndex = at;
        playSfx('file-move');
    };

    const schedule = () => {
        if (!raf) raf = requestAnimationFrame(probe);
    };

    const onMouseOver = (e: Event) => {
        const target = e.target as Element | null;
        if (target instanceof Element && target.closest('.n-dropdown')) schedule();
    };

    const onKeyDown = () => schedule();

    document.addEventListener('mouseover', onMouseOver, true);
    document.addEventListener('keydown', onKeyDown, true);
    onScopeDispose(() => {
        document.removeEventListener('mouseover', onMouseOver, true);
        document.removeEventListener('keydown', onKeyDown, true);
        if (raf) cancelAnimationFrame(raf);
    });
}
