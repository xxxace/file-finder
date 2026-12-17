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

/**
 * 设置页子面板的声明 —— 左菜单**从路由表生成**，不再维护一份平行的 `PANELS` 常量。
 * 判据：加一个面板只改路由表一处；URL、菜单、顶栏副标题三处都由它派生。
 */
declare module 'vue-router' {
    interface RouteMeta {
        /** 只有 `/settings/*` 的子路由带这个字段；无此字段的子路由不进左菜单 */
        settingsPanel?: { name: string; desc: string; tip?: string };
    }
}
// 非首屏页懒加载：首屏不必解析 Settings / Playlists / Tunnel / Lucky 四页。
// 首屏页保持静态导入 —— 它是进入应用就要用的那一个。
// 设置页内部再分包一次：三个面板各自一个 chunk，只有「通用」跟着预热一起拉（见 `prefetchPage`）。
//
// ⚠️ 懒加载的代价在**第一次点击**：那个页的整张模块图要从零下载 + 编译
// （片库实测 65 个模块 / 2MB / 407ms），这段期间路由还没切完 ⇒ 表现成"点了没反应"。
// 所以加载器单独抽出来给预热复用（见 `prefetchPage`），不要内联成匿名函数。
export const PAGE_LOADERS = {
    library: () => import('@/views/Library/index.vue'),
    playlists: () => import('@/views/Playlists/index.vue'),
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
    /**
     * 设置是唯一"目的地 + 子面板各自分包"的页：预热只拉父壳时，
     * 点进去还要再等一次「通用」那一块，仍然是"点了没反应"。
     * 默认面板几乎必看，顺手一起预热；`rules` / `cache` 不预（各按需要）。
     */
    if (name === 'settings') void import('@/views/Settings/GeneralPanel.vue').catch(() => {});
}

export const router = createRouter({
    history: createWebHashHistory(),
    routes: [
        { path: '/', name: 'files', component: FilePage },
        { path: '/library', alias: '/actors', name: 'library', component: PAGE_LOADERS.library },
        { path: '/playlists', name: 'playlists', component: PAGE_LOADERS.playlists },
        { path: '/tunnel', name: 'tunnel', component: PAGE_LOADERS.tunnel },
        { path: '/lucky', name: 'lucky', component: PAGE_LOADERS.lucky },
        /**
         * 设置 = 一个父目的地 + 若干子面板。
         *
         * ⚠️ 子面板**各有 name**，于是 `route.name` 是叶子名 —— 壳层的高亮必须看
         * `route.matched[0].name`（父那条），否则左轨会亮错项（见 `Shell/index.vue`）。
         * 父路由的 `redirect` 给「点左轨设置」一个确定落点，深链和菜单都从同一张表来。
         */
        {
            path: '/settings',
            name: 'settings',
            component: PAGE_LOADERS.settings,
            redirect: '/settings/general',
            children: [
                {
                    path: 'general',
                    name: 'settings-general',
                    component: () => import('@/views/Settings/GeneralPanel.vue'),
                    meta: { settingsPanel: { name: '通用', desc: '音效 · 彩蛋 · 代理 · 端口 · 备份与迁移', tip: '通用偏好' } },
                },
                {
                    path: 'rules',
                    name: 'settings-rules',
                    component: () => import('@/views/Settings/SiteRulesPanel.vue'),
                    meta: { settingsPanel: { name: '站点规则', desc: '封面抓取站点配置', tip: '抓取站点' } },
                },
                {
                    path: 'cache',
                    name: 'settings-cache',
                    component: () => import('@/views/Settings/CachePanel.vue'),
                    meta: { settingsPanel: { name: '缓存记录', desc: '扫描过的目录与缓存占用', tip: '缓存与目录' } },
                },
            ],
        },
        /** 旧地址：缓存记录曾是左轨一级页，留一条 redirect 让书签/旧深链继续可用 */
        { path: '/cache', redirect: '/settings/cache' },
        { path: '/:pathMatch(.*)*', redirect: '/' },
    ],
});
