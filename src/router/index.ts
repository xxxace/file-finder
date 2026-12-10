/**
 * 一级页路由 —— 只有四个「目的地」：文件 / 清单 / 缓存 / 设置。
 *
 * ⚠️ **目录下钻不进路由**（`D:/videos/xxx` 不变成地址）。
 * 理由：文件页的「返回」有一套自己的语义 —— 返回要恢复**滚动位置 + 焦点格 + 搜索词**
 * （见 `index.vue` 的 `NavEntry`）。把它交给浏览器/路由历史，两个栈会互相抢：
 * 按 Backspace 到底退到哪一层、刷新后停在哪，都说不清。
 * 路由只管「我在哪个页」，页内的位置由页自己记。
 *
 * ⚠️ `createWebHashHistory`：打包后是 `file://` 协议，HTML5 history 模式在 file:// 下
 * 刷新会 404。hash 模式在两种环境下都一样。
 */
import { createRouter, createWebHashHistory } from 'vue-router';
import FilePage from '@/views/FileFinder/index.vue';
// 非首屏页懒加载：首屏不必解析 Cache(1460) / Settings(405) / Playlists(336) 三页。
// 首屏页保持静态导入 —— 它是进入应用就要用的那一个。
//
// ⚠️ 懒加载的代价在**第一次点击**：那个页的整张模块图要从零下载 + 编译
// （片库实测 65 个模块 / 2MB / 407ms），这段期间路由还没切完 ⇒ 表现成"点了没反应"。
// 所以加载器单独抽出来给预热复用（见 `prefetchPage`），不要内联成匿名函数。
export const PAGE_LOADERS = {
    library: () => import('@/views/Library/index.vue'),
    playlists: () => import('@/views/Playlists/index.vue'),
    cache: () => import('@/views/Cache/index.vue'),
    settings: () => import('@/views/Settings/index.vue'),
    tunnel: () => import('@/views/Tunnel/index.vue'),
    lucky: () => import('@/views/Lucky/index.vue'),
} as const;

/**
 * 预热某页的代码包。重复调用零成本（`import()` 自带模块缓存）。
 *
 * 失败静默：预热只是把成本提前，真正的加载仍走路由 —— 预热失败不该弹错，
 * 也不该让调用方误以为"这页坏了"。
 */
export function prefetchPage(name: string): void {
    const load = (PAGE_LOADERS as Record<string, () => Promise<unknown>>)[name];
    if (load) void load().catch(() => {});
}

export const router = createRouter({
    history: createWebHashHistory(),
    routes: [
        { path: '/', name: 'files', component: FilePage },
        { path: '/library', alias: '/actors', name: 'library', component: PAGE_LOADERS.library },
        { path: '/playlists', name: 'playlists', component: PAGE_LOADERS.playlists },
        { path: '/cache', name: 'cache', component: PAGE_LOADERS.cache },
        { path: '/tunnel', name: 'tunnel', component: PAGE_LOADERS.tunnel },
        { path: '/lucky', name: 'lucky', component: PAGE_LOADERS.lucky },
        { path: '/settings', name: 'settings', component: PAGE_LOADERS.settings },
        { path: '/:pathMatch(.*)*', redirect: '/' },
    ],
});
