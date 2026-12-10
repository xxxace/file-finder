/**
 * 全局顶栏同步上下文（`provide/inject`）。
 *
 * 为什么必须靠 `route.name` 同步门控 `isOwner(routeName)`：
 * 外层使用 `<KeepAlive>` 缓存页面；若各页用 `onActivated / onDeactivated` 开关 `<Teleport>`，
 * 路由切换的同一渲染批次里旧页尚未失活、新页已激活，导致 `#ff-header-*` 瞬间出现双份按钮。
 * 基于 `route.name` 的同步 ComputedRef 保证在同一渲染批次内严格互斥。
 */
import {
    computed,
    getCurrentScope,
    inject,
    onScopeDispose,
    provide,
    shallowReactive,
    toValue,
    type ComputedRef,
    type InjectionKey,
    type MaybeRefOrGetter,
    type Ref,
} from 'vue';
import { useRoute } from 'vue-router';
import type { HistoryRouteKey } from './useGlobalHistory';

export const SHELL_HEADER_SLOTS = {
    left: '#ff-header-left-slot',
    center: '#ff-header-center-slot',
    omniboxSuffix: '#ff-header-omnibox-suffix-slot',
    actions: '#ff-header-actions-slot',
} as const;

export type HeaderMode = 'standard' | 'immersive';

export interface ShellHeaderSpec {
    title: MaybeRefOrGetter<string>;
    subtitle?: MaybeRefOrGetter<string | undefined>;
    headerMode?: MaybeRefOrGetter<HeaderMode>;
    onRefresh?: () => void;
    refreshing?: MaybeRefOrGetter<boolean>;
    canRefresh?: MaybeRefOrGetter<boolean>;
    /**
     * 激活页拦截 Backspace / Alt+←，返回 true 表示**这一步已接管**。
     *
     * ⚠️ `true` 必须伴随一次实际动作：返回值传出去之后壳层就不会再走历史。
     * 页面里"明明有浮层却什么都不关"的 `true` 会表现成全局快捷键失灵。
     */
    onBackShortcut?: () => boolean;
    /**
     * 激活页拦截 Alt+→，返回 true 表示**明确阻止**这次前进。
     *
     * 与后退相反，前进没有"内层优先"的直觉（浮层不是"下一步"），所以页面在浮层里
     * 应返回 true 而不是替它关浮层：前进会连着浮层一起换屏，刷新会重建数据把选择冲掉。
     */
    onForwardShortcut?: () => boolean;
    /** 激活页拦截 F5，返回 true 表示已消费 */
    onRefreshShortcut?: () => boolean;
}

export interface ShellHeaderContext {
    activeRoute: ComputedRef<HistoryRouteKey>;
    isOwner: (routeName: HistoryRouteKey) => ComputedRef<boolean>;
    registerHeader: (routeName: HistoryRouteKey, spec: ShellHeaderSpec) => () => void;
    title: ComputedRef<string>;
    subtitle: ComputedRef<string>;
    headerMode: ComputedRef<HeaderMode>;
    isImmersive: ComputedRef<boolean>;
    hasRefresh: ComputedRef<boolean>;
    /** 当前页/视图在业务上是否允许刷新（不含瞬时 refreshing，供 UI 避免短请求按钮闪烁与提示误判） */
    refreshAllowed: ComputedRef<boolean>;
    canRefresh: ComputedRef<boolean>;
    refreshing: ComputedRef<boolean>;
    triggerRefresh: () => void;
    consumeBackShortcut: () => boolean;
    consumeForwardShortcut: () => boolean;
    consumeRefreshShortcut: () => boolean;
}

const SHELL_HEADER_KEY: InjectionKey<ShellHeaderContext> = Symbol('ff-shell-header');

export function createShellHeaderContext(
    activeRouteSource: Ref<HistoryRouteKey> | ComputedRef<HistoryRouteKey>,
    defaultTitles: Partial<Record<HistoryRouteKey, string>> = {},
): ShellHeaderContext {
    const specs = shallowReactive<Partial<Record<HistoryRouteKey, ShellHeaderSpec>>>({});

    const activeRoute = computed(() => activeRouteSource.value);
    const activeSpec = computed(() => specs[activeRoute.value]);

    const isOwner = (routeName: HistoryRouteKey): ComputedRef<boolean> =>
        computed(() => activeRoute.value === routeName);

    const registerHeader = (routeName: HistoryRouteKey, spec: ShellHeaderSpec): (() => void) => {
        specs[routeName] = spec;
        const unregister = () => {
            if (specs[routeName] === spec) delete specs[routeName];
        };
        if (getCurrentScope()) {
            onScopeDispose(unregister);
        }
        return unregister;
    };

    const title = computed(() => {
        const spec = activeSpec.value;
        const explicit = spec ? toValue(spec.title) : '';
        return explicit || defaultTitles[activeRoute.value] || '';
    });

    const subtitle = computed(() => {
        const spec = activeSpec.value;
        return (spec?.subtitle !== undefined ? toValue(spec.subtitle) : undefined) ?? '';
    });

    const headerMode = computed<HeaderMode>(() => {
        const spec = activeSpec.value;
        return (spec?.headerMode !== undefined ? toValue(spec.headerMode) : undefined) ?? 'standard';
    });

    const isImmersive = computed(() => headerMode.value === 'immersive');

    const refreshing = computed(() => {
        const spec = activeSpec.value;
        return Boolean(spec?.refreshing !== undefined ? toValue(spec.refreshing) : false);
    });

    const hasRefresh = computed(() => typeof activeSpec.value?.onRefresh === 'function');

    const refreshAllowed = computed(() => {
        const spec = activeSpec.value;
        if (!spec || typeof spec.onRefresh !== 'function') return false;
        return spec.canRefresh !== undefined ? Boolean(toValue(spec.canRefresh)) : true;
    });

    const canRefresh = computed(() => refreshAllowed.value && !refreshing.value);

    const triggerRefresh = () => {
        const spec = activeSpec.value;
        if (!spec || typeof spec.onRefresh !== 'function' || !canRefresh.value) return;
        spec.onRefresh();
    };

    const consumeBackShortcut = (): boolean => activeSpec.value?.onBackShortcut?.() ?? false;
    const consumeForwardShortcut = (): boolean => activeSpec.value?.onForwardShortcut?.() ?? false;
    const consumeRefreshShortcut = (): boolean => activeSpec.value?.onRefreshShortcut?.() ?? false;

    return {
        activeRoute,
        isOwner,
        registerHeader,
        title,
        subtitle,
        headerMode,
        isImmersive,
        hasRefresh,
        refreshAllowed,
        canRefresh,
        refreshing,
        triggerRefresh,
        consumeBackShortcut,
        consumeForwardShortcut,
        consumeRefreshShortcut,
    };
}

export function provideShellHeader(options?: {
    activeRoute?: Ref<HistoryRouteKey> | ComputedRef<HistoryRouteKey>;
    defaultTitles?: Partial<Record<HistoryRouteKey, string>>;
}): ShellHeaderContext {
    const activeRoute =
        options?.activeRoute ??
        (() => {
            const route = useRoute();
            // 与 `Shell/index.vue` 同一条判据：跟**顶层目的地**，叶子子路由（`settings-cache`）
            // 不是所有权单位。两处各算一次，判据必须一致，否则将来谁用了兜底路径就拿到叶子名。
            return computed(() => String(route.matched[0]?.name ?? route.name ?? 'files') as HistoryRouteKey);
        })();
    const ctx = createShellHeaderContext(activeRoute, options?.defaultTitles);
    provide(SHELL_HEADER_KEY, ctx);
    return ctx;
}

export function useShellHeader(): ShellHeaderContext {
    const ctx = inject(SHELL_HEADER_KEY, null);
    if (!ctx) {
        throw new Error('useShellHeader() called without provideShellHeader() in Shell.');
    }
    return ctx;
}
