import { computed, ref } from 'vue';
import { fetchWorkDetail, type WorkDetailRow } from '@/views/Actors/libraryApi';

/**
 * 作品详情浮层的会话状态（文件视图与演员详情共用）：
 * - `workSeq` 防止快速翻页时旧请求覆盖新结果；
 * - 换片先置空 `work` 避免短时间串台；
 * - 弹窗编辑保存后就地重取 `fetchWorkDetail(workKey)`，不清空列表防骨架闪烁。
 */
export function useWorkDetailSession(options: {
    fetcher: (target: string) => Promise<WorkDetailRow | null>;
    onUpdated?: (fresh: WorkDetailRow) => void;
}) {
    const work = ref<WorkDetailRow | null>(null);
    const loading = ref(false);
    const actorEditor = ref({ show: false, workKey: '', title: '' });
    const metaEditor = ref(false);
    const keysPaused = computed(() => actorEditor.value.show || metaEditor.value);

    let seq = 0;

    async function load(target: string | null) {
        const mySeq = ++seq;
        work.value = null;
        if (!target) {
            loading.value = false;
            return;
        }
        loading.value = true;
        try {
            const res = await options.fetcher(target);
            if (mySeq === seq) work.value = res ?? null;
        } catch {
            if (mySeq === seq) work.value = null;
        } finally {
            if (mySeq === seq) loading.value = false;
        }
    }

    /** 静默预取（点击卡片先查，不先置空也不闪骨架）；返回 true 表示序号仍有效且已写回。 */
    async function preload(target: string | null): Promise<boolean> {
        const mySeq = ++seq;
        if (!target) {
            work.value = null;
            loading.value = false;
            return true;
        }
        try {
            const res = await options.fetcher(target);
            if (mySeq !== seq) return false;
            work.value = res ?? null;
            loading.value = false;
            return true;
        } catch {
            if (mySeq !== seq) return false;
            work.value = null;
            loading.value = false;
            return true;
        }
    }

    function clear() {
        seq += 1;
        work.value = null;
        loading.value = false;
    }

    function openActorEditor() {
        const w = work.value;
        if (!w) return;
        actorEditor.value = { show: true, workKey: w.workKey, title: w.title || w.workKey };
    }

    async function reloadDetail() {
        const key = work.value?.workKey;
        if (!key) return;
        try {
            const fresh = await fetchWorkDetail(key);
            if (fresh) {
                work.value = fresh;
                options.onUpdated?.(fresh);
            }
        } catch {
            // 静默：下次开浮层还会重查，不打扰浏览
        }
    }

    return {
        work,
        loading,
        actorEditor,
        metaEditor,
        keysPaused,
        load,
        preload,
        clear,
        openActorEditor,
        reloadDetail,
    };
}

export default useWorkDetailSession;
