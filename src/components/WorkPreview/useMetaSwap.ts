/**
 * 「资料卡换页」的显示状态（详情浮层与放大浮层共用）。
 *
 * 为什么不能在加载中把 `work` 置空给面板：
 *   换片请求期间若把内容切成骨架，DOM 会经历「旧内容 → 骨架 → 新内容」两次重建，
 *   每次重挂都从 opacity: 0 淡入 ⇒ 眼睛看到的是连闪两下。这里保留上一份内容，
 *   等新资料回来一次性换页；新内容挂上时旧内容仍垫在下面淡出，全程没有空白帧。
 *
 * 真没资料（加载结束且 work 为空）才清空 ⇒ 资料栏按原判据收起。
 * 关闭浮层也清空，下次打开是干净的第一版（不把上次的作品带进来）。
 */
import { computed, ref, watch } from 'vue';
import type { WorkDetailRow } from '@/api/library';

export function useMetaSwap(options: {
    work: () => WorkDetailRow | null;
    loading: () => boolean;
    active: () => boolean;
}) {
    const shown = ref<WorkDetailRow | null>(null);
    /** 本次换页是否走交叉淡化（首次出现/清空后的第一份资料不走，避免和栏展开打架） */
    const swapping = ref(false);

    watch(options.work, (w) => {
        if (!w) return;
        const prev = shown.value;
        swapping.value = !!prev && prev.workKey !== w.workKey;
        if (options.active()) shown.value = w;
    }, { immediate: true });

    watch([options.work, options.loading], ([w, l]) => {
        if (!l && !w) {
            shown.value = null;
            swapping.value = false;
        }
    });

    watch(options.active, (on) => {
        if (!on) {
            shown.value = null;
            swapping.value = false;
            return;
        }
        const w = options.work();
        if (w) shown.value = w;
    });

    return {
        displayWork: shown,
        bodyKey: computed(() => shown.value?.workKey ?? '@empty'),
        hasInfo: computed(() => shown.value !== null),
        swapping,
    };
}

export default useMetaSwap;
