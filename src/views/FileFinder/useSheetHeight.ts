/**
 * 资料卡"贴合内容 + 高度平滑变化"的唯一实现（详情浮层与放大浮层共用）。
 * ===========================================================================
 * 为什么要在 JS 里量：`height: auto` 的变化**不触发** transition —— 计算值始终是 `auto`，
 * 没有"从哪个值到哪个值"这回事。想让高度跟着内容走，只能量出像素再写回去。
 *
 * 两条判据（都是踩过才知道的）：
 *  1. **加载中不更新高度**：换片会先置空、渲染骨架（约 110px），
 *     如果照它量，卡片就会"缩下去再长回来"地咳一下 —— 比直接跳更难看。
 *     所以骨架期间保持上一次高度；第一次打开（还没量过）除外，否则卡片会从 0 开始。
 *  2. **第一次量到的高度不带过渡**：打开时卡片本来就在从右边推进来，
 *     再叠一个"从 0 长高"会打架。`anim` 由第一帧之后才置真。
 *
 * ⚠️ 只观察内层（`inner`）—— 外层的高度是我们写进去的，观察它会自激。
 * ⚠️ `hold()` 由调用方给（"此刻该不该冻结高度"），本文件不猜业务状态。
 */
import { onBeforeUnmount, ref, watch } from 'vue';

export function useSheetHeight(hold: () => boolean) {
    const inner = ref<HTMLElement | null>(null);
    /** 写回外层的高度（0 = 还没量到，模板里不写 style） */
    const height = ref(0);
    /** 是否允许高度过渡（第一次量到之后才开） */
    const anim = ref(false);
    let ro: ResizeObserver | null = null;
    let raf = 0;

    const apply = () => {
        const el = inner.value;
        if (!el) return;
        // 已经量过才允许冻结；否则卡片会一直是 0 高
        if (hold() && height.value > 0) return;
        const next = el.offsetHeight;
        if (!next) return;
        const first = height.value === 0;
        height.value = next;
        if (first) {
            cancelAnimationFrame(raf);
            raf = requestAnimationFrame(() => { anim.value = true; });
        }
    };

    const stop = () => {
        ro?.disconnect();
        ro = null;
        cancelAnimationFrame(raf);
    };

    /**
     * 用 watch 而不是 onMounted 挂观察器：浮层是 `v-if` 开合的，
     * `onMounted` 那一刻内层还没进 DOM（ref 是 null），会永远挂不上。
     */
    watch(inner, (el) => {
        stop();
        if (!el) {
            // 整层卸载了：高度归零，下次打开重新量（这样打开时不会带着上一次的过渡）
            height.value = 0;
            anim.value = false;
            return;
        }
        ro = new ResizeObserver(apply);
        ro.observe(el);
        apply();
    });

    onBeforeUnmount(stop);

    return { inner, height, anim };
}
