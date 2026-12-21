<template>
    <!-- 设置页：左侧分类导航 + 右侧单列面板（Microsoft 应用设置准则 / macOS HIG 同一骨架）。
         ⚠️ 身份纪律：这里只放「偏好 + 本地数据的维护动作」（低频、影响行为）；
         工作流命令留在工具现场 —— 规则编辑器整体住在 SiteRulesPanel。
         ⚠️ 2026-12-10：面板从「一个 ref 状态」改成**子路由** ——
         URL 是真相（深链、刷新、从别处跳进来都落在同一个面板），左菜单由路由表派生。 -->
    <div class="page">
        <div class="settings-wrap">
            <nav class="settings-nav" aria-label="设置分类">
                <RouterLink v-for="p in panels" :key="p.to" :to="p.to" class="nav-row"
                    active-class="is-active" exact-active-class="is-active" v-tip="p.meta.tip || p.meta.name">
                    <span class="nav-name">{{ p.meta.name }}</span>
                    <span class="nav-desc">{{ p.meta.desc }}</span>
                </RouterLink>
            </nav>

            <section class="settings-main">
                <!-- ⚠️ 内层也必须 KeepAlive。外层 Shell 缓存的是「设置」这一层；
                     而这里的 RouterView 是响应式的 —— 切到文件页时路由变了，它会当场把子面板
                     卸载（表现就是"面板名记住了、里面的分页和搜索词却重置"）。
                     缓存后三个面板各自的状态跨面板、跨页都留得住；
                     需要丢弃的（勾选）由面板自己在 `onDeactivated` 里清，见 CachePanel。 -->
                <RouterView v-slot="{ Component }">
                    <KeepAlive>
                        <component :is="Component" />
                    </KeepAlive>
                </RouterView>
            </section>
        </div>
    </div>
</template>

<script setup lang="ts">
import { computed, onActivated, onMounted, provide, ref, watch } from 'vue';
import { RouterLink, RouterView, useRoute, useRouter } from 'vue-router';
import { useShellHeader } from '@/views/Shell/useShellHeader';
import { useGlobalHistory } from '@/views/Shell/useGlobalHistory';
import { createPanelHeaderState, resolveMaybe, SETTINGS_PANEL_HEADER_KEY } from './usePanelHeader';

const route = useRoute();
const router = useRouter();

interface PanelEntry {
    to: string;
    meta: { name: string; desc: string; tip?: string };
}

/**
 * 左菜单 = 路由表的派生，只收带 `meta.settingsPanel` 的子路由。
 *
 * 顺序取**声明顺序**：`router.options.routes` 是原始配置（顺序稳定），
 * 而 `getRoutes()` 的返回顺序没有保证 —— 拿它生成菜单，换一次路由注册方式菜单就乱。
 * 加一个面板只改路由表一处，这里与顶栏都不用回来改。
 */
const panels = computed<PanelEntry[]>(() => {
    const parent = router.options.routes.find((r) => r.path === '/settings');
    return (parent?.children ?? [])
        .filter((r) => r.path && r.meta?.settingsPanel)
        .map((r) => ({ to: `/settings/${r.path}`, meta: r.meta!.settingsPanel! }));
});

/** 当前面板的静态描述 —— 顶栏副标题的兜底（子面板没上报时才用它） */
const current = computed(() => route.meta.settingsPanel);

/**
 * 顶栏合成：设置页注册**唯一**一份 `settings` 顶栏，子面板通过 `usePanelHeader` 上交能力。
 * 判据：壳层只认顶层目的地，顶栏所有权只能在这一层；面板之间的差异全部从这里合流。
 */
const { state: panelHeader, api } = createPanelHeaderState();
provide(SETTINGS_PANEL_HEADER_KEY, api);

const { registerHeader } = useShellHeader();
const globalHistory = useGlobalHistory();

/**
 * 只记「这一屏的地址」，不记面板状态 —— 两者不能混。
 *
 * 判据：面板切换**不进后退历史**（2026-12-10 裁决），所以不需要页内节点；
 * 但「点左轨设置回来要落在上次那个面板」是**目的地自身的当前位置**，必须留一条 path。
 * 这条 path 由 `Shell` 的 `go()` 通过 `entryPathOf('settings')` 读走，
 * 于是 URL 仍是唯一真相，没有第二份 panel 状态。
 *
 * ⚠️ 不能直接拿 `route.fullPath`：`snapshot` 有时是在**已经离开之后**才被调的
 * （文件页 `enterScreen → pushPortal` 那条路，`router.push('/')` 已经先跑了），
 * 那时读到的是 `/` —— 会把设置的位置写成首页。所以只在路由仍属于设置时更新这一份。
 */
const lastPath = ref(route.fullPath);
watch(
    () => route.fullPath,
    (p) => {
        if (route.matched[0]?.name === 'settings') lastPath.value = p;
    },
);

globalHistory.registerTrack('settings', {
    // ⚠️ `snapshot` 只在 `track.shown === true` 时被调 ⇒ 下面的 `markShown` 不是可选项；
    // 少了它，离开设置时这次快照压根不执行，永远落回第一个面板。
    snapshot: () => ({ path: lastPath.value }),
});
/**
 * 冷启动直接打开 `/settings/xxx`（深链）时，这一轨还没有"当前节点" ——
 * `active` 的初始值就是 settings，`switchRoute` 不会触发，于是离开时拍不了快照。
 * 这里补一个，只补"确实没有"的情况；正常从左轨进来时节点已由 `pushRailPortal` 建好。
 */
onActivated(() => {
    if (!globalHistory.currentOf('settings')) {
        globalHistory.pushInPage('settings', {
            kind: 'route',
            payload: { routeName: 'settings', path: route.fullPath, title: '设置' },
        });
    }
    globalHistory.markShown('settings');
});

registerHeader('settings', {
    title: '设置',
    subtitle: computed(() => resolveMaybe(panelHeader.subtitle) || current.value?.desc),
    // `refresh` 要**取用时再读**：注册只有一次，而面板会换 —— 不能把函数拷进来
    onRefresh: () => panelHeader.refresh?.(),
    canRefresh: computed(() => Boolean(panelHeader.refresh)),
    refreshing: computed(() => resolveMaybe(panelHeader.refreshing) ?? false),
});

/**
 * 空闲预热「缓存记录」面板。
 *
 * 判据同 Shell 预热片库：子路由的 `import()` 把这一页拆成独立 chunk，
 * 代价全压在**第一次点它**的那一刻（1244 行 + 500 行表格样式），表现成"点了没反应"。
 * 放在空闲里做，既不推后首屏，也保住"点开即有"。
 */
onMounted(() => {
    const warm = () => void import('./CachePanel.vue').catch(() => {});
    window.setTimeout(() => {
        if (typeof window.requestIdleCallback === 'function') {
            window.requestIdleCallback(warm, { timeout: 2000 });
        } else {
            warm();
        }
    }, 1200);
});
</script>

<style lang="less" scoped>
.page {
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
    flex-direction: column;
    /* 顶部/右侧不留白：左导航与各面板自己留 12px 顶部间距；
       留白交给面板内 padding 承担，滚动条才能贴到窗口最右缘
       （给 .page 加右内边距会把滚动条一起往里推）。 */
    padding: 0 0 0 var(--ff-content-inset);
    box-sizing: border-box;
}

.settings-wrap {
    display: flex;
    flex: 1 1 auto;
    min-height: 0;
    gap: 20px;
}

/* 左导航：与左轨同族的「圆角 8 灰底激活态」；行 = 名称 + 说明两层 */
.settings-nav {
    flex: 0 0 190px;
    width: 190px;
    display: flex;
    flex-direction: column;
    gap: 4px;
    /* 与 .page 左侧缩进同值（--ff-content-inset = 页边距 + 焦点环让位），顶部和左侧对齐 */
    padding-top: var(--ff-content-inset);
}

.nav-row {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 2px;
    padding: 8px 12px;
    border: 0;
    border-radius: var(--ff-r-ctl);
    background: transparent;
    color: var(--ff-text-1);
    font: inherit;
    text-align: left;
    text-decoration: none;
    cursor: pointer;
    transition: background-color var(--ff-dur-hover) ease;

    &:hover { background: var(--ff-ctl-hover); }

    /* 选中块走玻璃高亮片（同一套材质、同一明度）：原来是实心 `--ff-ctl-on`，
       在纯色画布上跟旁边的玻璃卡片是两种质感。 */
    &.is-active {
        background: var(--ff-nav-active-bg);
        box-shadow: var(--ff-nav-active-shadow);
    }

    &:focus-visible {
        outline: 2px solid var(--ff-focus-ring);
        outline-offset: 1px;
    }
}

.nav-name {
    font-size: 13px;
    font-weight: 500;
}

.nav-desc {
    font-size: 12px;
    color: var(--ff-text-2);
}

/* 内容区：统一「填满 + 可收缩」的容器契约。
   滚动由各面板自理（通用/规则自己 overflow-y:auto，缓存面板让表格自己滚）——
   加面板不用回来改这里，也不会出现两层滚动条。 */
.settings-main {
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
}
</style>
