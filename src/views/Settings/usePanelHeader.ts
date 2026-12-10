/**
 * 设置子面板 → 全局顶栏的窄口（`provide/inject`）。
 *
 * 为什么不给子面板发 `registerHeader` 的权限：
 * `registerHeader(key)` 是按**路由名**认领顶栏的，而壳层只认顶层目的地 `settings`；
 * 子面板的路由名是 `settings-cache` 这类叶子名，`isOwner()` 恒为 false ——
 * 它根本没有顶栏所有权，硬塞只会多出一条永不被激活的 spec。
 *
 * 所以规则只有一条：**顶栏由设置页注册一份，子面板往上交能力**。
 * 设置页只做合成，不写任何业务；子面板不知道顶栏长什么样，也碰不到壳层。
 */
import { inject, onActivated, onDeactivated, onUnmounted, shallowReactive, toValue, type InjectionKey, type MaybeRefOrGetter } from 'vue';

export interface PanelHeaderPatch {
    /** 顶栏副标题；不给则回落路由 `meta.settingsPanel.desc` */
    subtitle?: MaybeRefOrGetter<string | undefined>;
    /** 给了才有刷新按钮 / F5；不给 = 这个面板没有"重取一遍"这件事 */
    refresh?: () => void;
    /** 刷新按钮的忙碌态（与 `refresh` 配套） */
    refreshing?: MaybeRefOrGetter<boolean>;
}

export interface PanelHeaderApi {
    set: (patch: PanelHeaderPatch) => void;
    clear: () => void;
}

export const SETTINGS_PANEL_HEADER_KEY: InjectionKey<PanelHeaderApi> = Symbol('ff-settings-panel-header');

/** 父级持有一份可被覆盖的合成态 —— 子面板挂载时交、卸载时撤，面板之间不会串味 */
export function createPanelHeaderState(): {
    state: PanelHeaderPatch;
    api: PanelHeaderApi;
} {
    const state = shallowReactive<PanelHeaderPatch>({});

    const wipe = () => {
        for (const key of Object.keys(state)) delete (state as Record<string, unknown>)[key];
    };

    return {
        state,
        api: {
            // 先清后写：任何面板交上来的都是**完整**的一份，不做增量合并 ——
            // 增量合并会让上一个面板的 `refresh` 残留，表现成"通用面板也有刷新按钮"。
            set: (patch) => { wipe(); Object.assign(state, patch); },
            clear: wipe,
        },
    };
}

/**
 * 子面板侧的唯一用法（放在 `<script setup>` 顶层）。
 *
 * ⚠️ 面板**会被 `Settings` 的 RouterView 缓存（KeepAlive）**，所以清理不能只写 `onUnmounted`
 * —— 被缓存的组件切走时只触发 `onDeactivated`，卸载那一刻可能永远不来；
 * 只留 `onUnmounted` 的话，切到通用面板后顶栏还挂着缓存面板的副标题和刷新按钮。
 * 三件都写：setup 时先上（非缓存场景），激活时重上，失活/卸载时撤。
 */
export function usePanelHeader(patch: PanelHeaderPatch): void {
    const api = inject(SETTINGS_PANEL_HEADER_KEY, null);
    if (!api) return;
    api.set(patch);
    onActivated(() => api.set(patch));
    onDeactivated(() => api.clear());
    onUnmounted(() => api.clear());
}

/** 供父级读合成态：ref 与字面量都能读，且保持响应性 */
export function resolveMaybe<T>(value: MaybeRefOrGetter<T> | undefined): T | undefined {
    return value === undefined ? undefined : toValue(value);
}
