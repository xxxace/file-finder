/**
 * 浮层「任何滚动 ⇒ 收起」的**唯一实现**（右键菜单 / 多文件弹层共用一份判据）。
 *
 * ⚠️ 为什么 naive 帮不上：给 `n-popover` 传了 `x/y` 就是「手定位」模式，此时它**不渲染 VTarget**
 *    （`Popover.mjs` 里 `positionManually ? null : h(VTarget…)`）；而 vueuc 的 Binder 是靠 target
 *    向上找滚动祖先来挂 scroll 监听的 —— target 为 null，一个监听都不绑，于是
 *    `syncTrigger: ['scroll']` 形同虚设。就算绑上也没用：它读的是打开那一刻的**常量视口坐标**。
 * ⚠️ 为什么不做「跟随锚点」：网格是**虚拟**的（超预算瓦片不渲染），滚远后锚点元素已不在 DOM，
 *    浮层只能飘出视口，还得再补一条「出视口即关」。Windows 资源管理器 / Finder / VS Code /
 *    Chrome 都选了「滚动即关」，同一个理由。
 * ⚠️ 监听 `scroll` 而不是 `wheel`：`scroll` 只在**真的滚起来了**才来（滚到顶再滚不触发），
 *    而那就是判据 —— 内容没动，锚点就没动，浮层仍然指得准。
 * ⚠️ 必须 capture：`scroll` 不冒泡，只有 capture 才能在 document 上收到**任意容器**的滚动
 *    （网格 / 列表 / 清单页各有各的滚动区），不必提前知道是谁在滚。
 */

export interface ScrollDismissOptions {
    /** 浮层根选择器：事件落在这里面就放行（浮层自身可能带 `overflow-y:auto`） */
    inside: string;
    /** 还开着吗 —— 关掉之后的残余 scroll 不该再回调一次 close */
    active: () => boolean;
    close: () => void;
}

/** 挂上监听，返回解除函数。调用方负责只在浮层打开期间持有它。 */
export function bindScrollDismiss({ inside, active, close }: ScrollDismissOptions): () => void {
    const handler = (e: Event) => {
        if (!active()) return;
        const target = e.target;
        if (target instanceof Element && target.closest(inside)) return;
        close();
    };
    document.addEventListener('scroll', handler, true);
    return () => document.removeEventListener('scroll', handler, true);
}
