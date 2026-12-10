/**
 * 光标标记：把"哪一格是光标"从模板状态改成命令式 DOM 属性标记 `data-cursor`。
 *
 * 1. 不在模板里读 `cursorKey`，避免每次方向键触发整屏 `v-for` 重渲染。
 * 2. 用 `data-*` 而非 `classList`：Vue patch 时会覆盖 `class`，`data-*` 不会丢失。
 */

const ATTR = 'data-cursor';
const KEY_ATTR = 'data-key';

export interface CursorMark {
    /** 把标记移到 `key` 那一格。幂等：目标没变时不写 DOM。返回目标是否在 DOM 里。 */
    apply(key: string): boolean;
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

    const apply = (key: string): boolean => {
        const next = find(key);
        if (next !== last) {
            last?.removeAttribute(ATTR);
            next?.setAttribute(ATTR, '');
            last = next;
        }
        // 把"有没有找到"交给调用方：它本来还要再 querySelector 一遍确认，
        // 一次按键就是一次全宿主扫描，能省则省。
        return next !== null;
    };

    const refresh = (key: string): void => {
        if (!key) {
            last?.removeAttribute(ATTR);
            last = null;
            return;
        }
        // 已命中且节点仍在 DOM 中 ⇒ 原地校验标记，跳过全宿主 querySelector 扫描
        if (last && last.isConnected) {
            if (last.getAttribute(KEY_ATTR) === key) {
                if (!last.hasAttribute(ATTR)) last.setAttribute(ATTR, '');
                return;
            }
            // 槽位池复用场景：节点已被重分配给另一行条目时立即剥离旧环，绝不串格
            last.removeAttribute(ATTR);
        }
        last = null;
        apply(key);
    };

    return {
        apply,
        refresh,
        dispose: () => { last?.removeAttribute(ATTR); last = null; },
    };
}
