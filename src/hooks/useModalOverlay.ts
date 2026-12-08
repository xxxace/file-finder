import { nextTick, onBeforeUnmount, onMounted, watch, type Ref } from 'vue';
import { isGridKeyBlocked } from '@/utils';

const FOCUSABLE_SELECTOR = [
    'button:not(:disabled)',
    '[href]',
    'input:not(:disabled)',
    'select:not(:disabled)',
    'textarea:not(:disabled)',
    '[tabindex]:not([tabindex="-1"])',
].join(', ');

export interface ModalOverlayOptions {
    open: () => boolean;
    containerRef: Ref<HTMLElement | null>;
    paused?: () => boolean;
    /** 弹窗打开时若焦点不在容器内，自动移入容器本身（默认 true，避免自动聚焦首颗带 tooltip 的按钮） */
    autoFocus?: boolean;
    /** 非输入状态下按 Backspace 的处理；不传时仍会吞掉事件避免冒泡到全局历史返回 */
    onBackspace?: () => void;
}

function listFocusable(container: HTMLElement): HTMLElement[] {
    return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
        .filter((el) => el.offsetParent !== null || el.getClientRects().length > 0);
}

/**
 * 模态浮层的焦点陷阱与 Backspace 隔离（Tab 循环 + 关后还焦点 + 阻断 keyup 退页）。
 *
 * `ShellHeader` 在 `window` `keyup` 监听 `Backspace` 触发历史后退；
 * 仅拦截 `keydown` 无法阻止随后的 `keyup` 冒泡到 `window`，因此两阶段均需捕获守卫。
 */
export function useModalOverlay(options: ModalOverlayOptions) {
    let previousFocus: HTMLElement | null = null;
    let skipNextRestore = false;

    function restoreFocus() {
        const target = previousFocus;
        previousFocus = null;
        if (skipNextRestore) {
            skipNextRestore = false;
            return;
        }
        if (target && target.isConnected && typeof target.focus === 'function') {
            target.focus({ preventScroll: true });
        }
    }

    function onPointerDownCapture(e: PointerEvent) {
        if (!options.open()) return;
        const container = options.containerRef.value;
        const target = e.target as Node | null;
        // 用户主动点击浮层外部（如顶栏搜索框）触发关闭时，不抢回焦点
        if (container && target && !container.contains(target)) {
            skipNextRestore = true;
        }
    }

    watch(
        options.open,
        async (isOpen, wasOpen) => {
            if (isOpen && !wasOpen) {
                skipNextRestore = false;
                previousFocus = document.activeElement as HTMLElement | null;
                if (options.autoFocus === false) return;
                await nextTick();
                const el = options.containerRef.value;
                if (!el || !options.open() || options.paused?.()) return;
                if (!el.contains(document.activeElement)) {
                    el.focus({ preventScroll: true });
                }
            } else if (!isOpen && wasOpen) {
                restoreFocus();
            }
        },
        { immediate: true },
    );

    function onKeydownCapture(e: KeyboardEvent) {
        if (!options.open() || options.paused?.()) return;
        const container = options.containerRef.value;
        if (!container) return;

        if (e.key === 'Tab') {
            const items = listFocusable(container);
            if (!items.length) {
                e.preventDefault();
                container.focus({ preventScroll: true });
                return;
            }
            const first = items[0];
            const last = items[items.length - 1];
            const active = document.activeElement as HTMLElement | null;
            if (e.shiftKey) {
                if (!active || active === first || !container.contains(active)) {
                    e.preventDefault();
                    last.focus();
                }
            } else if (!active || active === last || !container.contains(active)) {
                e.preventDefault();
                first.focus();
            }
            return;
        }

        if (e.key === 'Backspace' && !e.altKey && !e.ctrlKey && !e.metaKey && !isGridKeyBlocked(e)) {
            e.preventDefault();
            e.stopPropagation();
        }
    }

    function onKeyupCapture(e: KeyboardEvent) {
        if (!options.open()) return;
        if (e.key !== 'Backspace' || e.altKey || e.ctrlKey || e.metaKey) return;
        if (isGridKeyBlocked(e)) return;
        // 即使上层临时暂停键盘（如子编辑弹窗打开），仍要截住 Backspace 避免穿透到 ShellHeader
        e.preventDefault();
        e.stopPropagation();
        if (!options.paused?.()) {
            options.onBackspace?.();
        }
    }

    onMounted(() => {
        window.addEventListener('pointerdown', onPointerDownCapture, true);
        window.addEventListener('keydown', onKeydownCapture, true);
        window.addEventListener('keyup', onKeyupCapture, true);
    });

    onBeforeUnmount(() => {
        window.removeEventListener('pointerdown', onPointerDownCapture, true);
        window.removeEventListener('keydown', onKeydownCapture, true);
        window.removeEventListener('keyup', onKeyupCapture, true);
        if (previousFocus) restoreFocus();
    });
}
