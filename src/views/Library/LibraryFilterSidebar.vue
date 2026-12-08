<!--
  片库左侧多维筛选栏（236px 悬浮工具面板、可整体折叠）。

  ⚠️ 本组件**不碰** `props.filter`：每次交互都经 `filterState.ts` 的纯函数生成新对象再 emit。
     原因是页面把同一个 filter 同时用作「请求参数」和「胶囊条比对基准」——就地改会让
     "改过了"永远判断不出来（引用没变）。
  ⚠️ 折叠由外层 `v-show` 或本组件的 `.is-collapsed` 控制，**两处都支持**。
  ⚠️ 高基数维度（标签 / 演员 / 年份 / 厂商 / 系列 / 导演 / 罩杯）不在窄侧栏里塞小滚动框，
     点击触发右侧弹出浮层 `FilterDimensionOverlay` 进行搜索、多列勾选与确认。
  ⚠️ 已选项小胶囊 `.lf-tag` **整颗就是移除按钮**，不放 × 图标 —— 一颗胶囊只有一个动作，
     放叉会让人以为必须点叉（顶栏 `ActiveFilterBar` 同一条规则）。
-->
<template>
    <aside ref="sidebarRef" class="lf" :class="{ 'is-collapsed': collapsed }">
        <div class="lf-head">
            <div class="lf-head-left">
                <span class="lf-head-title">筛选</span>
                <span v-if="activeDimCount > 0" class="lf-head-count">{{ activeDimCount }} 项生效</span>
            </div>
            <button type="button" class="lf-reset" :disabled="!isFilterActive(filter)" @click="onReset">重置</button>
        </div>

        <div class="lf-body" @scroll.passive="onViewportResize">
            <div class="lf-group">
                <p class="lf-eyebrow">快捷状态</p>

                <div
                    class="lf-flag"
                    :class="{ 'is-on': !!filter.onlineOnly }"
                    role="switch"
                    :aria-checked="!!filter.onlineOnly"
                    tabindex="0"
                    @click="setFlag('onlineOnly', !filter.onlineOnly)"
                    @keydown.enter.prevent="setFlag('onlineOnly', !filter.onlineOnly)"
                    @keydown.space.prevent="setFlag('onlineOnly', !filter.onlineOnly)"
                >
                    <span class="lf-flag-text">仅看当前在线硬盘</span>
                    <n-switch size="small" :value="!!filter.onlineOnly" :tabindex="-1" @click.stop
                        @update:value="(v: boolean) => setFlag('onlineOnly', v)" />
                </div>

                <div
                    v-if="showMissing"
                    class="lf-flag"
                    :class="{ 'is-on': !!filter.missingActorsOnly }"
                    role="switch"
                    :aria-checked="!!filter.missingActorsOnly"
                    tabindex="0"
                    @click="setFlag('missingActorsOnly', !filter.missingActorsOnly)"
                    @keydown.enter.prevent="setFlag('missingActorsOnly', !filter.missingActorsOnly)"
                    @keydown.space.prevent="setFlag('missingActorsOnly', !filter.missingActorsOnly)"
                >
                    <span class="lf-flag-text">待分配（缺演员）</span>
                    <n-switch size="small" :value="!!filter.missingActorsOnly" :tabindex="-1" @click.stop
                        @update:value="(v: boolean) => setFlag('missingActorsOnly', v)" />
                </div>
            </div>

            <div class="lf-group">
                <p class="lf-eyebrow">作品维度</p>

                <div v-for="dim in workDimensions" :key="dim.key" class="lf-dim-wrap">
                    <div class="lf-dim" :class="{ 'is-open': activeDim === dim.key, 'has-val': dim.selected.length > 0 }">
                        <button
                            type="button"
                            class="lf-dim-main"
                            :aria-expanded="activeDim === dim.key"
                            @click="openDimension(dim.key, $event)"
                        >
                            <span class="lf-dim-title">{{ dim.title }}</span>
                            <span v-if="dim.selected.length" class="lf-dim-badge is-on">已选 {{ dim.selected.length }}</span>
                            <span v-else class="lf-dim-badge">{{ dim.totalCount }}</span>
                            <n-icon class="lf-dim-arrow" :component="ChevronForwardOutline" :size="12" />
                        </button>

                        <button
                            v-if="dim.supportsMode"
                            type="button"
                            class="lf-mode"
                            v-tip="MODE_TIP"
                            @click="onToggleMode(dim.key as MultiFilterGroup)"
                        >
                            {{ modeLabel(dim.key as MultiFilterGroup) }}
                        </button>
                    </div>

                    <div v-if="dim.selectedItems.length" class="lf-tags">
                        <button
                            v-for="item in dim.selectedItems.slice(0, MAX_SIDEBAR_CHIPS)"
                            :key="item.value"
                            type="button"
                            class="lf-tag"
                            :title="`移除「${item.label}」`"
                            :aria-label="`移除筛选：${item.label}`"
                            @click="onRemoveItem(dim.key, item.value)"
                        >
                            <span class="lf-tag-label">{{ item.label }}</span>
                        </button>
                        <button
                            v-if="dim.selectedItems.length > MAX_SIDEBAR_CHIPS"
                            type="button"
                            class="lf-tag lf-tag--more"
                            :title="`查看全部 ${dim.selectedItems.length} 个已选项`"
                            @click="openDimension(dim.key, $event)"
                        >
                            +{{ dim.selectedItems.length - MAX_SIDEBAR_CHIPS }}
                        </button>
                    </div>
                </div>
            </div>

            <div v-if="facets.cups.length || rangeDims.length" class="lf-group">
                <p class="lf-eyebrow">演员身材维度</p>

                <div v-if="facets.cups.length" class="lf-dim-wrap">
                    <div class="lf-dim" :class="{ 'is-open': activeDim === 'cups', 'has-val': cupSelected.length > 0 }">
                        <button
                            type="button"
                            class="lf-dim-main"
                            :aria-expanded="activeDim === 'cups'"
                            @click="openDimension('cups', $event)"
                        >
                            <span class="lf-dim-title">罩杯</span>
                            <span v-if="cupSelected.length" class="lf-dim-badge is-on">已选 {{ cupSelected.length }}</span>
                            <span v-else class="lf-dim-badge">{{ facets.cups.length }}</span>
                            <n-icon class="lf-dim-arrow" :component="ChevronForwardOutline" :size="12" />
                        </button>
                    </div>
                    <div v-if="cupSelected.length" class="lf-tags">
                        <button
                            v-for="cup in cupSelected.slice(0, MAX_SIDEBAR_CHIPS)"
                            :key="cup"
                            type="button"
                            class="lf-tag"
                            :title="`移除「${cup} 罩杯」`"
                            :aria-label="`移除筛选：${cup} 罩杯`"
                            @click="onRemoveItem('cups', cup)"
                        >
                            <span class="lf-tag-label">{{ cup }} 罩杯</span>
                        </button>
                        <button
                            v-if="cupSelected.length > MAX_SIDEBAR_CHIPS"
                            type="button"
                            class="lf-tag lf-tag--more"
                            :title="`查看全部 ${cupSelected.length} 个已选罩杯`"
                            @click="openDimension('cups', $event)"
                        >
                            +{{ cupSelected.length - MAX_SIDEBAR_CHIPS }}
                        </button>
                    </div>
                </div>

                <!-- 四围合成一组：每维只有一行 min/max，直接在侧栏输入区间更顺手 -->
                <FilterSection v-if="rangeDims.length" title="身高 / 三围 (cm)" :note="rangeNote" :default-open="false">
                    <RangeField v-for="d in rangeDims" :key="d.dim" :label="d.label" :bounds="facets.ranges[d.dim]"
                        :range="filter.actorBody?.[d.dim]"
                        @update:range="(min, max) => applyRange(d.dim, min, max)" />
                </FilterSection>
            </div>
        </div>

        <FilterDimensionOverlay
            v-if="currentOverlay"
            ref="overlayRef"
            :open="!!activeDim"
            :dimension-key="currentOverlay.key"
            :title="currentOverlay.title"
            :total-count="currentOverlay.totalCount"
            :options="currentOverlay.options"
            :all-options="currentOverlay.allOptions"
            :selected="currentOverlay.selected"
            :query="overlayQuery"
            :searchable="currentOverlay.searchable"
            :placeholder="currentOverlay.placeholder"
            :columns="currentOverlay.columns"
            :supports-mode="currentOverlay.supportsMode"
            :mode="currentOverlay.mode"
            :anchor-rect="anchorRect"
            :sidebar-el="sidebarRef"
            @update:query="overlayQuery = $event"
            @apply="onApplyOverlay"
            @close="closeOverlay"
        />
    </aside>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { NIcon, NSwitch } from 'naive-ui';
import { ChevronForwardOutline } from '@vicons/ionicons5';
import type {
    FilterMatchMode,
    LibraryFacetsResponse,
    LibraryFilterState,
    LibraryFilterTextOption,
} from '../../../shared/contracts';
import { buildIndex, matchIndex } from '@/views/Actors/actorSearch';
import FilterDimensionOverlay, { type AnchorRect } from './FilterDimensionOverlay.vue';
import FilterSection from './FilterSection.vue';
import RangeField from './RangeField.vue';
import {
    RANGE_META,
    TEXT_DIM_META,
    TEXT_DIMS,
    countActiveDimensions,
    isFilterActive,
    readMode,
    setCupsFilter,
    setMultiFilter,
    setRange,
    setTextFilter,
    toggleCup,
    toggleFlag,
    toggleMode,
    toggleText,
    toggleValue,
    type BodyRangeKey,
    type FilterListOption,
    type MultiFilterGroup,
    type TextFilterGroup,
} from './filterState';

type DimensionKey = 'tags' | 'actors' | 'years' | 'studios' | 'series' | 'directors' | 'cups';

interface SelectedTagItem {
    value: string;
    label: string;
}

interface DimensionConfig {
    key: DimensionKey;
    title: string;
    totalCount: number;
    selected: string[];
    selectedItems: SelectedTagItem[];
    supportsMode: boolean;
    searchable: boolean;
    placeholder: string;
    columns: 2 | 3;
    allOptions: FilterListOption[];
    filteredOptions: FilterListOption[];
    mode?: FilterMatchMode;
}

const props = defineProps<{
    filter: LibraryFilterState;
    facets: LibraryFacetsResponse;
    collapsed?: boolean;
    showMissingFlag?: boolean;
}>();

const emit = defineEmits<{
    (e: 'update:filter', next: LibraryFilterState): void;
    (e: 'reset'): void;
}>();

const MODE_TIP = '组内逻辑：全部 = 同时具备（AND）；任一 = 满足其一（OR）';
const MAX_SIDEBAR_CHIPS = 8;

/** 文本维度在侧栏的排版差异（标题与胶囊分组名统一取 filterState 的 TEXT_DIM_META） */
const TEXT_DIM_UI: Record<TextFilterGroup, { columns: 2 | 3; placeholder: string; searchableAt: number }> = {
    years: { columns: 3, placeholder: '搜索年份…', searchableAt: 15 },
    studios: { columns: 2, placeholder: '搜索厂商名称…', searchableAt: 0 },
    series: { columns: 2, placeholder: '搜索系列名称…', searchableAt: 0 },
    directors: { columns: 2, placeholder: '搜索导演名称…', searchableAt: 0 },
};

const sidebarRef = ref<HTMLElement | null>(null);
const activeDim = ref<DimensionKey | null>(null);
const overlayQuery = ref('');
const anchorRect = ref<AnchorRect | null>(null);
/** 当前打开浮层的那一行 —— 窗口缩放后靠它重新量锚点（浮层是 fixed，不会自己跟着动） */
const activeRowEl = ref<HTMLElement | null>(null);

watch(() => props.collapsed, (isCollapsed) => {
    if (isCollapsed) closeOverlay();
});

const showMissing = computed(() => props.showMissingFlag ?? true);

const emitFilter = (next: LibraryFilterState) => emit('update:filter', next);

const setFlag = (key: 'onlineOnly' | 'missingActorsOnly', on: boolean) =>
    emitFilter(toggleFlag(props.filter, key, on));

const modeLabel = (group: MultiFilterGroup) => (readMode(props.filter, group) === 'all' ? '全部 AND' : '任一 OR');
const onToggleMode = (group: MultiFilterGroup) => emitFilter(toggleMode(props.filter, group));

const applyRange = (dim: BodyRangeKey, min: number | undefined, max: number | undefined) => {
    const withMin = setRange(props.filter, dim, 'min', min);
    emitFilter(setRange(withMin, dim, 'max', max));
};

const cupSelected = computed(() => props.filter.actorBody?.cups ?? []);

function rowsOf(list: LibraryFilterTextOption[], query: string): FilterListOption[] {
    const kw = query.trim().toLowerCase();
    return list
        .filter((o) => !kw || o.value.toLowerCase().includes(kw))
        .map((o) => ({ value: o.value, label: o.value, count: o.count }));
}

const tagAllRows = computed<FilterListOption[]>(() =>
    props.facets.tags.map((t) => ({ value: t.key, label: t.label, count: t.count })),
);

const tagFilteredRows = computed<FilterListOption[]>(() => {
    const kw = activeDim.value === 'tags' ? overlayQuery.value.trim().toLowerCase() : '';
    if (!kw) return tagAllRows.value;
    return props.facets.tags
        .filter((t) => t.label.toLowerCase().includes(kw) || t.key.toLowerCase().includes(kw))
        .map((t) => ({ value: t.key, label: t.label, count: t.count }));
});

/** 拼音索引按列表建一次，避免每次敲键重新计算 */
const actorIndex = computed(() => buildIndex(props.facets.actors));

const actorAllRows = computed<FilterListOption[]>(() =>
    props.facets.actors.map((a) => ({
        value: a.actorId,
        label: a.canonicalName,
        count: a.workCount,
    })),
);

const actorFilteredRows = computed<FilterListOption[]>(() => {
    const kw = activeDim.value === 'actors' ? overlayQuery.value : '';
    return matchIndex(actorIndex.value, kw).map((a) => ({
        value: a.actorId,
        label: a.canonicalName,
        count: a.workCount,
    }));
});

const cupAllRows = computed<FilterListOption[]>(() =>
    props.facets.cups.map((c) => ({ value: c.value, label: `${c.value} 罩杯`, count: c.count })),
);

const tagLabelMap = computed(() => new Map(props.facets.tags.map((t) => [t.key, t.label])));
const actorLabelMap = computed(() => new Map(props.facets.actors.map((a) => [a.actorId, a.canonicalName])));

function itemsOf(values: string[], map?: Map<string, string>): SelectedTagItem[] {
    return values.map((v) => ({ value: v, label: map?.get(v) ?? v }));
}

function onRemoveItem(key: DimensionKey, value: string) {
    if (key === 'tags' || key === 'actors') {
        emitFilter(toggleValue(props.filter, key, value));
    } else if (key === 'cups') {
        emitFilter(toggleCup(props.filter, value));
    } else {
        emitFilter(toggleText(props.filter, key as TextFilterGroup, value));
    }
}

const workDimensions = computed<DimensionConfig[]>(() => {
    const dims: DimensionConfig[] = [];
    if (props.facets.tags.length) {
        const selected = props.filter.tags?.values ?? [];
        dims.push({
            key: 'tags',
            title: '标签',
            totalCount: props.facets.tags.length,
            selected,
            selectedItems: itemsOf(selected, tagLabelMap.value),
            supportsMode: true,
            mode: readMode(props.filter, 'tags'),
            searchable: true,
            placeholder: '搜索标签关键词…',
            columns: 3,
            allOptions: tagAllRows.value,
            filteredOptions: tagFilteredRows.value,
        });
    }
    if (props.facets.actors.length) {
        const selected = props.filter.actors?.values ?? [];
        dims.push({
            key: 'actors',
            title: '演员',
            totalCount: props.facets.actors.length,
            selected,
            selectedItems: itemsOf(selected, actorLabelMap.value),
            supportsMode: true,
            mode: readMode(props.filter, 'actors'),
            searchable: true,
            placeholder: '搜索名字、别名或拼音 (如 ssy)…',
            columns: 2,
            allOptions: actorAllRows.value,
            filteredOptions: actorFilteredRows.value,
        });
    }
    for (const key of TEXT_DIMS) {
        const list = props.facets[key];
        if (!list.length) continue;
        const ui = TEXT_DIM_UI[key];
        const selected = props.filter[key] ?? [];
        const allRows = rowsOf(list, '');
        dims.push({
            key,
            title: TEXT_DIM_META[key].label,
            totalCount: list.length,
            selected,
            selectedItems: itemsOf(selected),
            supportsMode: false,
            searchable: list.length > ui.searchableAt,
            placeholder: ui.placeholder,
            columns: ui.columns,
            allOptions: allRows,
            filteredOptions: activeDim.value === key ? rowsOf(list, overlayQuery.value) : allRows,
        });
    }
    return dims;
});

const currentOverlay = computed(() => {
    if (!activeDim.value) return null;
    if (activeDim.value === 'cups') {
        return {
            key: 'cups',
            title: '罩杯',
            totalCount: props.facets.cups.length,
            options: cupAllRows.value,
            allOptions: cupAllRows.value,
            selected: cupSelected.value,
            searchable: false,
            placeholder: '',
            columns: 3 as const,
            supportsMode: false,
            mode: 'all' as FilterMatchMode,
        };
    }
    const dim = workDimensions.value.find((d) => d.key === activeDim.value);
    if (!dim) return null;
    return {
        key: dim.key,
        title: dim.title,
        totalCount: dim.totalCount,
        options: dim.filteredOptions,
        allOptions: dim.allOptions,
        selected: dim.selected,
        searchable: dim.searchable,
        placeholder: dim.placeholder,
        columns: dim.columns,
        supportsMode: dim.supportsMode,
        mode: dim.mode ?? 'all',
    };
});

/** 锚点几何只在这里算一次 —— 打开时与窗口缩放时共用 */
function measureAnchor(rowEl: HTMLElement): AnchorRect {
    const sideRect = sidebarRef.value?.getBoundingClientRect();
    const rowRect = rowEl.getBoundingClientRect();
    return {
        top: rowRect.top,
        bottom: rowRect.bottom,
        right: sideRect ? sideRect.right : rowRect.right,
    };
}

function openDimension(key: DimensionKey, event: MouseEvent) {
    if (activeDim.value === key) {
        closeOverlay();
        return;
    }
    if (activeDim.value) {
        // 切换维度前先提交上一个浮层的未保存草稿，避免静默丢失已勾选条件
        overlayRef.value?.commitIfDirty();
    }
    const rowEl = event.currentTarget as HTMLElement;
    activeRowEl.value = rowEl;
    anchorRect.value = measureAnchor(rowEl);
    overlayQuery.value = '';
    activeDim.value = key;
}

function closeOverlay() {
    activeDim.value = null;
    activeRowEl.value = null;
    overlayQuery.value = '';
}

/** 浮层是 `position: fixed` 且按像素定位 ⇒ 窗口变化后必须重新量，否则停在旧位置被裁 */
function onViewportResize() {
    if (!activeDim.value || !activeRowEl.value) return;
    anchorRect.value = measureAnchor(activeRowEl.value);
}

onMounted(() => window.addEventListener('resize', onViewportResize));
onBeforeUnmount(() => window.removeEventListener('resize', onViewportResize));

function onApplyOverlay(payload: { values: string[]; mode?: FilterMatchMode }) {
    const key = activeDim.value;
    if (!key) return;
    if (key === 'tags' || key === 'actors') {
        emitFilter(setMultiFilter(props.filter, key, payload.values, payload.mode ?? readMode(props.filter, key)));
    } else if (key === 'cups') {
        emitFilter(setCupsFilter(props.filter, payload.values));
    } else {
        emitFilter(setTextFilter(props.filter, key as TextFilterGroup, payload.values));
    }
    closeOverlay();
}

const rangeDims = computed(() =>
    RANGE_META.filter((d) => {
        const b = props.facets.ranges[d.dim];
        return b.min !== null || b.max !== null;
    }),
);

const rangeNote = computed(() =>
    rangeDims.value
        .map((d) => {
            const r = props.filter.actorBody?.[d.dim];
            if (!r) return '';
            const text = r.min !== undefined && r.max !== undefined
                ? `${r.min}–${r.max}`
                : r.min !== undefined ? `≥${r.min}` : `≤${r.max}`;
            return `${d.label} ${text}`;
        })
        .filter(Boolean)
        .join(' · '),
);

/** 标题上的「N 项生效」—— 与重置按钮的可用态共用 `filterState` 那一份枚举，别在这里重数 */
const activeDimCount = computed(() => countActiveDimensions(props.filter));

const onReset = () => {
    closeOverlay();
    emit('reset');
};

const overlayRef = ref<InstanceType<typeof FilterDimensionOverlay> | null>(null);

defineExpose({
    isOverlayOpen: () => Boolean(activeDim.value),
    closeOverlay,
});
</script>

<style lang="less" scoped src="./styles/sidebar.less"></style>
