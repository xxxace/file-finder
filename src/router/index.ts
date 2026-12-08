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
const LibraryPage = () => import('@/views/Library/index.vue');
const PlaylistsPage = () => import('@/views/Playlists/index.vue');
const CachePage = () => import('@/views/Cache/index.vue');
const SettingsPage = () => import('@/views/Settings/index.vue');
const TunnelPage = () => import('@/views/Tunnel/index.vue');
const LuckyPage = () => import('@/views/Lucky/index.vue');

export const router = createRouter({
    history: createWebHashHistory(),
    routes: [
        { path: '/', name: 'files', component: FilePage },
        { path: '/library', alias: '/actors', name: 'library', component: LibraryPage },
        { path: '/playlists', name: 'playlists', component: PlaylistsPage },
        { path: '/cache', name: 'cache', component: CachePage },
        { path: '/tunnel', name: 'tunnel', component: TunnelPage },
        { path: '/lucky', name: 'lucky', component: LuckyPage },
        { path: '/settings', name: 'settings', component: SettingsPage },
        { path: '/:pathMatch(.*)*', redirect: '/' },
    ],
});
