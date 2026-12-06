/**
 * 光标标记：把"哪一格是光标"从模板状态改成命令式 DOM 属性标记 `data-cursor`。
 *
 * 1. 不在模板里读 `cursorKey`，避免每次方向键触发整屏 `v-for` 重渲染。
 * 2. 用 `data-*` 而非 `classList`：Vue patch 时会覆盖 `class`，`data-*` 不会丢失。
 */

const ATTR = 'data-cursor';
const KEY_ATTR = 'data-key';

export interface CursorMark {
    /** 把标记移到 `key` 那一格。幂等：目标没变时不写 DOM。 */
    apply(key: string): void;
    /** 元素可能被整批重建过 ⇒ 丢掉上一格记忆并重打一次。 */
    refresh(key: string): void;
    /** 卸载时摘掉标记（防止 KeepAlive 保留旧环）。 */
    dispose(): void;
}

export function useCursorMark(root: () => HTMLElement | null): CursorMark {
    let last: HTMLElement | null = null;

    const find = (key: string): HTMLElement | null => {
        if (!key) return null;
        const box = root();
        if (!box) return null;
        return box.querySelector<HTMLElement>(`[${KEY_ATTR}="${CSS.escape(key)}"]`);
    };

    const apply = (key: string) => {
        const next = find(key);
        if (next === last) return;
        last?.removeAttribute(ATTR);
        next?.setAttribute(ATTR, '');
        last = next;
    };

    return {
        apply,
        refresh: (key: string) => { last = null; apply(key); },
        dispose: () => { last?.removeAttribute(ATTR); last = null; },
    };
}
