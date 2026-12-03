/**
 * 大图平移：放大之后能把画面拖到边缘看（2026-11-30 主人："放大看某一部分区域不方便"）。
 * ===========================================================================
 * 两个展示面共用这一份实现（铁律：同一件事只有一条路径）：
 *   - `WorkPreviewOverlay`（放大大图）
 *   - `WorkDetailOverlay`（详情里的封面）
 *
 * 为什么不是 `overflow: auto` + 滚动条：图是靠 `transform: scale()` 缩放的，
 * 缩放后的溢出量在**布局**里并不存在（transform 不改变 layout），滚动容器根本没有东西可滚。
 * 所以只有一条路：自己维护平移量，写进同一个 `transform`。
 *
 * 三件事必须一起对，否则拖起来会"飘"：
 *  1. **平移写在 scale 左边**（`translate(t) scale(z)`）—— CSS 从右往左算，
 *     这样 t 是屏幕像素，不会被缩放放大；
 *  2. **边界用"内容真实尺寸"算**，不是元素盒子：两种图元素的尺寸策略不同
 *     （`.wp-img` 用 `max-width/height` 贴合图像；`.wd-poster` 是 `width/height:100%` + `contain`，
 *     盒子等于整个舞台）⇒ 统一用 `naturalWidth/Height` 乘 contain 因子反推实际画出来的那块。
 *  3. **缩放时以指针为锚**：对着哪儿放大就放大哪儿，否则放大后还得再找一遍位置。
 */
import { ref, watch } from 'vue';
import type { Ref } from 'vue';

/** 与两个浮层的 `onBackdropClick` 同一阈值：放大状态下点击不关闭（防拖完手滑关掉） */
const PAN_MIN_ZOOM = 1.02;

export function useImagePan(deps: {
    /** 当前缩放（真相源在 `usePreview`，这里只读） */
    zoom: () => number;
    /** 裁切舞台：拖动只能在这个盒子里 */
    stage: Ref<HTMLElement | null>;
    /** 正在显示的那张图（`<transition>` + `:key` 换图 ⇒ ref 每次指向新元素） */
    img: Ref<HTMLImageElement | null>;
}) {
    const tx = ref(0);
    const ty = ref(0);
    const panning = ref(false);

    /**
     * 图像**实际画出来**的尺寸（未缩放）。两种元素都能算对，理由见文件头第 2 条。
     * `naturalWidth` 为 0 时（还没解码完）退回盒子尺寸，避免除零。
     */
    const contentSize = () => {
        const im = deps.img.value;
        if (!im) return null;
        const ow = im.offsetWidth;
        const oh = im.offsetHeight;
        const nw = im.naturalWidth || ow;
        const nh = im.naturalHeight || oh;
        if (!ow || !oh || !nw || !nh) return null;
        const k = Math.min(ow / nw, oh / nh);
        return { w: nw * k, h: nh * k };
    };

    /** 相对舞台中心的可拖范围：图比舞台大的那一半才可拖，小了就锁死居中 */
    const limits = () => {
        const s = deps.stage.value;
        const c = contentSize();
        if (!s || !c) return { x: 0, y: 0 };
        const z = deps.zoom();
        return {
            x: Math.max(0, (c.w * z - s.clientWidth) / 2),
            y: Math.max(0, (c.h * z - s.clientHeight) / 2),
        };
    };

    /** 拖动中实时夹住（松手不回弹：看到的就是最终位置） */
    const clamp = () => {
        const l = limits();
        tx.value = Math.min(l.x, Math.max(-l.x, tx.value));
        ty.value = Math.min(l.y, Math.max(-l.y, ty.value));
    };

    const reset = () => {
        tx.value = 0;
        ty.value = 0;
    };

    // ── 缩放锚点 ────────────────────────────────────────────────────────────
    /** 滚轮那一刻的指针位置（相对舞台中心）。只在一次缩放里有效 */
    let anchor: { x: number; y: number } | null = null;

    /** 滚轮缩放前调一次（组件的 `onWheel` 里）。不调则退化成"居中缩放" */
    const noteWheel = (e: WheelEvent) => {
        const s = deps.stage.value;
        if (!s) return;
        const r = s.getBoundingClientRect();
        anchor = { x: e.clientX - (r.left + r.width / 2), y: e.clientY - (r.top + r.height / 2) };
    };

    watch(deps.zoom, (n, o) => {
        const k = o > 0 ? n / o : 1;
        const a = anchor;
        anchor = null;
        if (a) {
            // 锚点下的那个像素保持不动：t' = a - (a - t) * k
            tx.value = a.x - (a.x - tx.value) * k;
            ty.value = a.y - (a.y - ty.value) * k;
        } else {
            tx.value *= k;
            ty.value *= k;
        }
        // ⚠️ `offsetWidth` 是布局尺寸，不受 transform 影响 ⇒ 这里读到的仍是缩放前的值，
        //    所以必须在函数内部乘新 zoom，不能指望 DOM 已经更新。
        clamp();
    });

    // ── 拖动 ────────────────────────────────────────────────────────────────
    let active = false;
    let startX = 0;
    let startY = 0;
    let baseX = 0;
    let baseY = 0;

    const onPointerDown = (e: PointerEvent) => {
        // 只在放大后接管左键：没放大时这一段仍归"点击关闭"，一个都不抢
        if (e.button !== 0 || deps.zoom() < PAN_MIN_ZOOM) return;
        const s = deps.stage.value;
        if (!s) return;
        anchor = null;
        active = true;
        panning.value = true;
        startX = e.clientX;
        startY = e.clientY;
        baseX = tx.value;
        baseY = ty.value;
        // 捕获：拖出舞台边界（甚至拖出窗口）也不丢 move
        s.setPointerCapture(e.pointerId);
    };

    const onPointerMove = (e: PointerEvent) => {
        if (!active) return;
        tx.value = baseX + (e.clientX - startX);
        ty.value = baseY + (e.clientY - startY);
        clamp();
    };

    const onPointerUp = (e: PointerEvent) => {
        if (!active) return;
        active = false;
        panning.value = false;
        try { deps.stage.value?.releasePointerCapture(e.pointerId); } catch { /* 已经自动释放 */ }
    };

    /**
     * 屏幕坐标是否落在这张图**真正画出来的那块**里（含当前缩放与平移）。
     *
     * 为什么需要它：`.wd-poster` 是 `width/height:100% + contain`，盒子铺满整个舞台，
     * 竖图两侧的黑边**也在 img 上** ⇒ 只靠 `@click.self` 分不开"点在图上"和"点在黑边上"。
     * 详情浮层拿它决定：点图不退出，点黑边（= 空白）退出。
     */
    const hitContent = (clientX: number, clientY: number) => {
        const im = deps.img.value;
        const c = contentSize();
        if (!im || !c) return false;
        const r = im.getBoundingClientRect();   // 已含 transform（中心为原点 ⇒ 中心不变）
        const z = deps.zoom();
        const hw = (c.w * z) / 2;
        const hh = (c.h * z) / 2;
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        return clientX >= cx - hw && clientX <= cx + hw && clientY >= cy - hh && clientY <= cy + hh;
    };

    return {
        tx, ty, panning, reset, noteWheel, hitContent,
        onPointerDown, onPointerMove, onPointerUp,
    };
}
