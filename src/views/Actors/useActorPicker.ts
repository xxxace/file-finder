/**
 * 分配面板的演员选择器：一个输入框同时管「搜已有」和「新建」。
 * 选项 value 口径：库里的演员 = `id:<actorId>`；tag 新建的 = 裸名字 ——
 * 保存时按前缀拆成 (actorIds, newActorNames)，与后端 assignManualActors 的入参对齐。
 * 并发用请求序号（铁律：不用 if(loading)）；初始全量只渲染前 50，防千级下拉卡死。
 */
import { computed, ref } from 'vue';
import { fetchActors, type ActorSummaryRow } from './libraryApi';

export interface AssignOption {
    label: string;
    value: string;
    /** renderLabel 画头像用 */
    row?: ActorSummaryRow;
}

const ID_PREFIX = 'id:';
const INITIAL_RENDER = 50;

export function useActorPicker() {
    const picked = ref<string[]>([]);
    const options = ref<AssignOption[]>([]);
    const loading = ref(false);
    let seq = 0;

    async function search(q: string) {
        const my = ++seq;
        loading.value = true;
        try {
            const rows = await fetchActors(q);
            if (my !== seq) return;
            options.value = rows.slice(0, INITIAL_RENDER).map(r => ({
                label: r.workCount > 0 ? `${r.canonicalName}（${r.workCount}）` : r.canonicalName,
                value: `${ID_PREFIX}${r.actorId}`,
                row: r,
            }));
        } catch {
            if (my === seq) options.value = [];
        } finally {
            if (my === seq) loading.value = false;
        }
    }

    const pickedIds = computed(() =>
        picked.value.filter(v => v.startsWith(ID_PREFIX)).map(v => v.slice(ID_PREFIX.length)));
    const pickedNewNames = computed(() =>
        picked.value.filter(v => !v.startsWith(ID_PREFIX)).map(s => s.trim()).filter(Boolean));
    const hasPicked = computed(() => picked.value.length > 0);

    /** 撤销提示用：把 picked 还原成可读名字（找不到 row 的 id 兜底显示原值） */
    function displayLabel(value: string): string {
        if (!value.startsWith(ID_PREFIX)) return value;
        const hit = options.value.find(o => o.value === value);
        return hit?.row?.canonicalName ?? value.slice(ID_PREFIX.length);
    }

    function reset() {
        picked.value = [];
        options.value = [];
    }

    return { picked, options, loading, search, pickedIds, pickedNewNames, hasPicked, displayLabel, reset };
}
