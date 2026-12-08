/**
 * 左轨的页定义 —— 单独放一个 `.ts`，因为 `<script setup>` **不允许**有 ES 导出
 * （`export type` 也会报错），而 Shell 与 RailNav 都要用同一个联合类型。
 *
 * 上面三个是"内容目的地"；设置放底部（B 站也是把设置压在最下面）。
 */
import type { Component } from 'vue';
import { BookmarkOutline, HomeOutline, TimeOutline, CubeOutline, SparklesOutline, FilmOutline, SettingsOutline } from '@vicons/ionicons5';

export type RailKey = 'files' | 'library' | 'playlists' | 'cache' | 'tunnel' | 'lucky' | 'settings';

export const RAIL_ITEMS = [
    { key: 'files' as const, label: '文件', icon: HomeOutline },
    { key: 'library' as const, label: '片库', icon: FilmOutline },
    // 「缓存记录」= 按时间留下来的历史扫描清单（每行还带"什么时候扫的 / 在线还是离线"），
    // 用时钟比脚印贴切：这是"记录"，不是"足迹"。
    { key: 'cache' as const, label: '缓存记录', icon: TimeOutline },
    /**
     * 「收藏」2026-11-11 从 `AlbumsOutline`（相册）换成 `BookmarkOutline`。
     *
     * 为什么：相册那颗是一个"扁矩形 + 顶部两条细线"（384×256 的框画在 512 画布中间偏下），
     * 20px 下墨迹散成上下两处、视觉重量远小于旁边 Home / Time（它们都填得满），
     * 白底上读起来像没画完 —— 业主原话「不好看，且容易与背景融合」。
     * 书签是一个**纵向长条**（288×464），填满画布高度、轮廓独一无二，
     * 小尺寸下不会糊成一团；而且它与 Playlists 页空态用的是同一个符号。
     */
    { key: 'playlists' as const, label: '收藏', icon: BookmarkOutline },
    { key: 'tunnel' as const, label: '3D 漫游', icon: CubeOutline },
    // 「手气不错」= 随机抽一包。用 SparklesOutline（星芒）：避免 Shuffle 线条过细，
    // 也避开 DiceOutline 与上方 CubeOutline 同为六边形轮廓且 20px 下圆点偏挤的问题。
    { key: 'lucky' as const, label: '手气不错', icon: SparklesOutline },
];

export const RAIL_PATHS: Record<RailKey, string> = {
    files: '/',
    library: '/library',
    playlists: '/playlists',
    cache: '/cache',
    tunnel: '/tunnel',
    lucky: '/lucky',
    settings: '/settings',
};

/**
 * 顶栏默认标题（页面没有 `registerHeader` 时的兜底）。
 *
 * ⚠️ 与左轨 `label` 分开写、不派生：这两处各自演进（轨道要短，顶栏可以是全称），
 * 合成一份就会为了改一处文案去动另一个页面的导航。
 */
export const RAIL_TITLES: Record<RailKey, string> = {
    files: '文件',
    cache: '缓存记录',
    library: '片库',
    playlists: '收藏',
    tunnel: '3D 漫游',
    lucky: '手气不错',
    settings: '设置',
};

export const RAIL_ICONS: Record<RailKey, Component> = {
    files: HomeOutline,
    cache: TimeOutline,
    library: FilmOutline,
    playlists: BookmarkOutline,
    tunnel: CubeOutline,
    lucky: SparklesOutline,
    settings: SettingsOutline,
};
