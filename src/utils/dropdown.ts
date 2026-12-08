/**
 * naive-ui 下拉项的图标渲染器。
 *
 * `DropdownOption.icon` 只认**渲染函数**，不认组件对象 ⇒ 每个菜单都得包一层 `h()`。
 * 全仓 5 处下拉曾经各写一遍同样的 `() => h(NIcon, { size: 16 }, …)`：
 * 尺寸一旦有一处漏改，就是"某个菜单的图标比别的大一号"，肉眼很难定位。
 *
 * ⚠️ 新增下拉一律走这里，不要再手写；要改图标尺寸只改这一个常量。
 */
import { h, type Component } from 'vue';
import { NIcon } from 'naive-ui';

/** 下拉项图标统一 16px（与右键菜单、更多菜单同一格） */
const MENU_ICON_SIZE = 16;

export function menuIcon(comp: Component) {
    return () => h(NIcon, { size: MENU_ICON_SIZE }, { default: () => h(comp) });
}
