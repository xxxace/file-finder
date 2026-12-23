<template>
    <div class="shell">
        <RailNav :active="active" :is-dark="isDark" @select="go" @toggle-theme="toggleTheme" />
        <div class="shell-body">
            <ShellHeader />
            <!-- 内容画布：左上角圆角压在左轨 + 顶栏交汇处（露出 .shell 的 chrome 底）。
                 ⚠️ 必须是 flex 列容器且 min-height:0 —— 各页根节点都靠 flex:1 1 auto
                   撑满，直接包一层普通 div 会切断高度链、压扁页内滚动区。 -->
            <div class="shell-content">
                <!-- KeepAlive：切页不销毁页面 ⇒ 文件页的导航栈 / 滚动位置 / 搜索词 / 焦点
                     在「去清单看一眼再回来」之后原样还在（这是本次改造的硬要求）。 -->
                <RouterView v-slot="{ Component }">
                    <KeepAlive>
                        <component :is="Component" />
                    </KeepAlive>
                </RouterView>
            </div>
        </div>
    </div>
</template>

<script setup lang="ts">
/**
 * 外壳：左轨 + 路由出口。
 *
 * 页级切换交给 vue-router（hash 模式，file:// 下也能刷新）；
 * **页内**的位置（目录、滚动、焦点）仍由各页自己记 —— 两者不互相接管。
 */
import { computed, onMounted, watch } from 'vue';
import { RouterView, useRoute, useRouter } from 'vue-router';
import RailNav from './RailNav.vue';
import ShellHeader from './ShellHeader.vue';
import { RAIL_PATHS, RAIL_TITLES } from './nav';
import type { RailKey } from './nav';
import { provideGlobalHistory } from './useGlobalHistory';
import { provideShellHeader } from './useShellHeader';
import { prefetchPage } from '@/router';
import { useTheme } from '@/hooks/useTheme';
import { playSfx } from '@/utils/sfx';

const route = useRoute();
const router = useRouter();
const { isDark, toggleTheme } = useTheme();

/**
 * 高亮哪一项 = **顶层**路由名。
 *
 * ⚠️ 2026-11-15：原来是写死的 `name === 'playlists' || 'cache' || 'tunnel' || 'settings'`
 * 一条长条件 —— 加「手气不错」时**必须记得回来改**，忘了就是"左轨亮的是文件页、
 * 点的却是抽卡页"这种静默错位。改成从 `RAIL_PATHS` 反查（它覆盖全部 `RailKey`，
 * 包含底部的 `settings`，而 `RAIL_ITEMS` 只有上组）：新增一项自动生效。
 *
 * ⚠️ 2026-12-10：取 `route.matched[0].name` 而不是 `route.name` —— 设置页拆成子路由后，
 * `route.name` 是叶子名（`settings-cache`），不在 `RAIL_PATHS` 里。高亮跟的应该是
 * **目的地**（顶层的 `settings`），不是它内部的某个面板；这样加子面板不用回来改这里。
 */
const RAIL_KEYS = new Set<string>(Object.keys(RAIL_PATHS));

const active = computed<RailKey>(() => {
    const name = String(route.matched[0]?.name ?? route.name ?? 'files');
    return RAIL_KEYS.has(name) ? (name as RailKey) : 'files';
});

/**
 * 全局历史 + 顶栏上下文。两者都以 `active` 为唯一的路由真相源：
 * 页面自己不需要知道"我现在在哪条路由上"，注入即可。
 */
const globalHistory = provideGlobalHistory(active.value, {
    resolveDefaultTarget: (routeName) => ({
        kind: 'route',
        payload: {
            routeName,
            path: RAIL_PATHS[routeName],
            title: RAIL_TITLES[routeName],
        },
    }),
});
provideShellHeader({ activeRoute: active, defaultTitles: RAIL_TITLES });

/**
 * 路由变更同步 `activeRoute`；左轨切换走 `go()` 记录跨页往返边，
 * 而直接改路由或前进/后退时仅同步轨标而不重复压栈。
 */
watch(active, (next) => globalHistory.switchRoute(next), { flush: 'sync' });

// 路由切换同步窗口标题；否则所有页面都只叫 File Finder（WCAG 2.4.2）。
watch(active, (next) => {
    document.title = `${RAIL_TITLES[next]} · File Finder`;
}, { immediate: true });

const go = (key: RailKey) => {
    // 已在当前页 = 空点击，不响（路由也不推）。这里是全部菜单点击的唯一出口。
    if (active.value === key) return;
    playSfx('menu-click');
    // ⚠️ 地址必须在 `pushRailPortal` **之前**取：它可能直接 `step(1)` 复用已有节点，
    // 那个节点的 path 就是"上次离开时停的那一屏"（设置就会落回上次的面板，
    // 而不是被固定的 `/settings` redirect 拉回第一个子页）。
    const path = globalHistory.entryPathOf(key) ?? RAIL_PATHS[key];
    globalHistory.pushRailPortal(active.value, key);
    void router.push(path);
};

/**
 * 启动落定后空闲预热片库的代码包。
 *
 * 懒加载的代价全压在**第一次点击**上：那会儿路由还没切完，用户看到的是"点了没反应"
 * （片库实测 65 个模块 / 2MB / 407ms 冷编译）。预热把它挪到启动后没人等的那几秒。
 *
 * ⚠️ 必须等入场动画（`shell-enter` 420ms）与 preload 溶屏走完再开始，
 * 否则预热会和首屏动画抢主线程 —— 那会把"启动顺滑"换成"点击快"，得不偿失。
 */
onMounted(() => {
    const warm = () => prefetchPage('library');
    window.setTimeout(() => {
        if (typeof window.requestIdleCallback === 'function') {
            window.requestIdleCallback(warm, { timeout: 2000 });
        } else {
            warm();
        }
    }, 1500);
});
</script>

<style scoped lang="less">
.shell {
    display: flex;
    /* ⚠️ 用 100vh 而不是 100%：百分比要一路从 html→body→#app 都有定高才成立，
       实际截图里这条链断了一环 ⇒ 左轨只画到内容高度（约 216px），
       下面一截是页底色，看起来像"左轨断了"。100vh 与父链无关，一次解决。 */
    height: 100vh;
    overflow: hidden;
    /* chrome 底而不是画布底：内容画布左上角的圆角缺口要露出与左轨/顶栏同色的 chrome */
    background: var(--ff-chrome-bg);
    color: var(--ff-text-1);
    /* 启动入场：与 preload 覆盖层的淡出（320ms）交叉成一次溶解。
       .shell 是 App 根、只挂载一次 ⇒ 天然只跑一次，KeepAlive 切页不触发。
       ⚠️ transform 只在动画期间存在，结束帧是 none —— 不给子元素留下
       fixed 定位的 containing block（浮层都 teleport 到 body，本就够不着，双保险）。 */
    animation: shell-enter 420ms cubic-bezier(0.19, 1, 0.22, 1) both;
}

@keyframes shell-enter {
    /* ⚠️ 只能从上方落下（-8px）：transform 后的元素仍参与可滚动溢出计算，
       且溢出只向正方向（下/右）累积 —— .shell 恰好 100vh，向下位移 8px
       会让 body 短暂多出可滚区 ⇒ 载入时滚动条一闪而过。向上不算溢出。 */
    from {
        opacity: 0;
        transform: translateY(-8px) scale(0.985);
    }
    to {
        opacity: 1;
        transform: none;
    }
}

@media (prefers-reduced-motion: reduce) {
    .shell {
        animation: none;
    }
}

.shell-body {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
}

/* 内容画布：只圆左上角（左轨/顶栏/画布的交汇处），半径用大面外框档；
   overflow: hidden 只裁这 14px 角，各页真正的滚动容器仍在内部，
   预览/提示浮层都是 Teleport 到 body 或 fixed，不受影响。 */
.shell-content {
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
    flex-direction: column;
    background: var(--ff-bg);
    border-top-left-radius: var(--ff-r-panel);
    overflow: hidden;
}
</style>
