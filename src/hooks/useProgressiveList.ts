/**
 * 大卡片网格的渐进渲染：只 slice 前 `limit` 条，哨兵接近视口再追加 `step` 条。
 *
 * 取舍（2026-12-01）：不做虚拟滚动 —— 它要测行高、处理跳变，复杂度远超收益；
 * 这里 DOM 总量 = "滚到过的位置"，配合 `content-visibility: auto`（视口外跳过布局/绘制）
 * 与 `loading="lazy" / decoding="async"`，几百到几千张卡都够用，万级再谈虚拟化。
 *
 * 用法：列表 `v-for="x in list.slice(0, limit)"`，网格末尾放
 * `<div v-if="list.length > limit" ref="sentinel" />`（v-if 消失/重现由内部 watch 重新接管观察）。
 * 数据收缩（搜索过滤 / 换人）时 limit 自动回退到 step 的整数倍。
 */
import { onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue';

export function useProgressiveList(total: Ref<number>, step = 120, rootMargin = '720px') {
    const limit = ref(step);
    const sentinel = ref<HTMLElement | null>(null);
    let io: IntersectionObserver | null = null;

    // 数据变少（过滤/换人）⇒ limit 回退，别让上一次的大数字一直挂着
    watch(total, (n) => {
        if (limit.value > n) limit.value = Math.max(step, Math.ceil(n / step) * step);
    });

    onMounted(() => {
        io = new IntersectionObserver((entries) => {
            if (!entries.some(e => e.isIntersecting)) return;
            if (limit.value < total.value) limit.value += step;
        }, { rootMargin });
    });

    // 哨兵会随 v-if 消失/重现（空态、翻数据）⇒ 谁出现就观察谁
    watch(sentinel, (el) => {
        io?.disconnect();
        if (el) io?.observe(el);
    });

    onBeforeUnmount(() => {
        io?.disconnect();
        io = null;
    });

    /** 确保 `index`（0-based）对应的条目已被纳入切片 */
    const ensureIndex = (index: number) => {
        if (index < 0) return;
        const needed = Math.ceil((index + 1) / step) * step;
        if (limit.value < needed) limit.value = needed;
    };

    return { limit, sentinel, ensureIndex };
}

export default useProgressiveList;
