/**
 * 分配面板的演员选择器：一个输入框同时管「搜已有」和「新建」。
 * 选项 value 口径：库里的演员 = `id:<actorId>`；tag 新建的 = 裸名字 ——
 * 保存时按前缀拆成 (actorIds, newActorNames)，与后端 assignManualActors 的入参对齐。
 *
 * **全量取一次，之后本地过滤**（`actorSearch.ts`）：主名 / 别名 / 拼音首字母一条判据。
 * 原来每敲一个键发一次 `/library/actors?q=`，既慢又搜不到拼音 —— 而这份名单只有几百人，
 * 一次全量几十 KB。没有并发请求了，请求序号那套也不需要了。
 */
import { computed, h, ref } from 'vue';
import { thumbUrl } from '@/utils/thumb';
import { fetchActors, type ActorSummaryRow } from '@/api/library';
import { buildIndex, matchIndex, type IndexedActor } from './actorSearch';

export interface AssignOption {
    label: string;
    value: string;
    /** renderLabel 画头像用 */
    row?: ActorSummaryRow;
}

const ID_PREFIX = 'id:';
/** 下拉一次最多画这么多：千级选项会把 popup 卡住，而人只会看前缀几条 */
const INITIAL_RENDER = 50;

export function useActorPicker() {
    const picked = ref<string[]>([]);
    const options = ref<AssignOption[]>([]);
    const loading = ref(false);
    /** 全量 + 索引：拿到就不再丢，搜索只是内存过滤 */
    let index: IndexedActor<ActorSummaryRow>[] = [];
    let loaded = false;
    let inflight: Promise<void> | null = null;

    async function ensureLoaded(): Promise<void> {
        if (loaded) return;
        if (inflight) return inflight;
        inflight = (async () => {
            loading.value = true;
            try {
                index = buildIndex(await fetchActors());
                loaded = true;
            } catch {
                index = [];
            } finally {
                loading.value = false;
                inflight = null;
            }
        })();
        return inflight;
    }

    function apply(text: string) {
        options.value = matchIndex(index, text).slice(0, INITIAL_RENDER).map(r => ({
            label: r.workCount > 0 ? `${r.canonicalName}（${r.workCount}）` : r.canonicalName,
            value: `${ID_PREFIX}${r.actorId}`,
            row: r,
        }));
    }

    async function search(q: string): Promise<void> {
        await ensureLoaded();
        apply(q);
    }

    const pickedIds = computed(() =>
        picked.value.filter(v => v.startsWith(ID_PREFIX)).map(v => v.slice(ID_PREFIX.length)));
    const pickedNewNames = computed(() =>
        picked.value.filter(v => !v.startsWith(ID_PREFIX)).map(s => s.trim()).filter(Boolean));
    const hasPicked = computed(() => picked.value.length > 0);

    /** 撤销提示用：把 picked 还原成可读名字（从全量 index 查，不被最新一次搜索截断丢掉） */
    function displayLabel(value: string): string {
        if (!value.startsWith(ID_PREFIX)) return value;
        const id = value.slice(ID_PREFIX.length);
        const hit = index.find(e => e.row.actorId === id);
        return hit?.row.canonicalName ?? id;
    }

    function reset() {
        picked.value = [];
        options.value = [];
        // 重置后下次搜索重新拉取，确保新建/改名/合并过的演员立即可见
        loaded = false;
    }

    return { picked, options, loading, search, pickedIds, pickedNewNames, hasPicked, displayLabel, reset };
}

/**
 * 下拉项 = 头像 + 名字（**唯一实现**：待分配的分配面板与本片演员弹窗共用）。
 *
 * ⚠️ naive 的菜单是 teleport 出去的（不在本组件 scoped 范围内）⇒ 样式必须**内联**，
 *    且只准用 `var(--ff-*)`（业务样式禁写色值）。
 * ⚠️ 没有头像就回落首字圆点，不要在这里用 `actorFaceUrl`：那张 "Now Printing" 占位图
 *    在 20px 的下拉行里认不出是占位，反而更像加载失败。
 */
export function renderActorOption(o: { label?: unknown; row?: ActorSummaryRow }): ReturnType<typeof h> {
    const row = o.row;
    const text = String(o.label ?? '');
    if (!row) return h('span', text);
    const face = row.avatarThumb
        ? h('img', {
            src: thumbUrl(row.avatarThumb),
            alt: '',
            style: 'width:20px;height:20px;border-radius:50%;object-fit:cover;flex:0 0 20px;background:var(--ff-raised);',
        })
        : h('span', {
            style: 'width:20px;height:20px;border-radius:50%;flex:0 0 20px;display:inline-flex;align-items:center;justify-content:center;font-size:11px;background:var(--ff-raised);color:var(--ff-text-2);',
        }, row.canonicalName.slice(0, 1));
    return h('span', { style: 'display:inline-flex;align-items:center;gap:8px;min-width:0;' }, [
        face,
        h('span', { style: 'overflow:hidden;text-overflow:ellipsis;' }, text),
    ]);
}
