/**
 * 「浮层打开期间，任何滚动都收起它」的生命周期壳。
 *
 * 判据（为什么 naive 帮不上、为什么不做跟随、为什么是 scroll 不是 wheel）在
 * `utils/dismissOnScroll.ts`，本体只有一份；这里只负责**按开关挂/卸**。
 *
 * ⚠️ 为什么要收成一个 hook：右键菜单 / 多文件弹层 / 首页盘菜单 / 收藏夹菜单四处
 *    原本各写一遍 `let unbind + watch + onDispose`，逐字相同；少写一处 `onScopeDispose`
 *    就是一条在下层页面常驻的 document 监听。
 */
import { onScopeDispose, watch } from 'vue';
import { bindScrollDismiss } from '@/utils/dismissOnScroll';

export interface ScrollDismissOptions {
    /** 浮层是否开着 —— 只在开着的这段时间持有监听 */
    isOpen: () => boolean;
    /** 收起它（可以顺带关同级浮层） */
    close: () => void;
    /** 浮层根选择器：事件落在这里面就放行（浮层自身可能带 `overflow-y: auto`） */
    inside: string;
}

export default function useScrollDismiss({ isOpen, close, inside }: ScrollDismissOptions): void {
    let unbind: (() => void) | null = null;
    watch(isOpen, (open) => {
        if (open && !unbind) {
            unbind = bindScrollDismiss({ inside, active: isOpen, close });
        } else if (!open && unbind) {
            unbind();
            unbind = null;
        }
    });
    onScopeDispose(() => {
        unbind?.();
        unbind = null;
    });
}
