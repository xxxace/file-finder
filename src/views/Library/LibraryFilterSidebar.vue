<!--
  片库左侧多维筛选栏（236px 固定宽、可整体折叠）。

  ⚠️ 本组件**不碰** `props.filter`：每次交互都经 `filterState.ts` 的纯函数生成新对象再 emit。
     原因是页面把同一个 filter 同时用作「请求参数」和「胶囊条比对基准」——就地改会让
     "改过了"永远判断不出来（引用没变）。
  ⚠️ 折叠由外层 `v-show` 或本组件的 `.is-collapsed` 控制，**两处都支持**：
     外层想做成 236px 宽度动画就自己 v-show；直接传 `collapsed` 则 `display: none` 不占位。
  ⚠️ 只有内层列表滚动（`.lf-body`），头部的「筛选 / 重置」常驻 —— 否则 9 个分组滚到下面就找不到重置。
  ⚠️ 分组默认只开「标签」：其余分组一开始全展开的话，一屏塞不下，用户得先滚过 200 个演员
     才看见"年份"，而侧栏的常态用法是"先扫一眼有哪几个维度"。
-->
<template>
    <aside class="lf" :class="{ 'is-collapsed': collapsed }">
        <div class="lf-head">
            <span class="lf-head-title">筛选</span>
            <button type="button" class="lf-reset" :disabled="!isFilterActive(filter)" @click="onReset">重置</button>
        </div>

        <div class="lf-body">
            <p class="lf-eyebrow">快捷状态</p>

            <div class="lf-flag">
                <span class="lf-flag-text" @click="setFlag('onlineOnly', !filter.onlineOnly)">仅看当前在线硬盘</span>
                <n-switch size="small" :value="!!filter.onlineOnly"
                    @update:value="(v: boolean) => setFlag('onlineOnly', v)" />
            </div>

            <div v-if="showMissing" class="lf-flag">
                <span class="lf-flag-text" @click="setFlag('missingActorsOnly', !filter.missingActorsOnly)">待分配（缺演员）</span>
                <n-switch size="small" :value="!!filter.missingActorsOnly"
                    @update:value="(v: boolean) => setFlag('missingActorsOnly', v)" />
            </div>

            <p class="lf-eyebrow">作品维度</p>

            <FilterSection v-if="facets.tags.length" title="标签" :count="facets.tags.length"
                :active-count="filter.tags?.values.length ?? 0">
                <template #action>
                    <button type="button" class="lf-mode" v-tip="MODE_TIP" @click="onToggleMode('tags')">
                        {{ modeLabel('tags') }}
                    </button>
                </template>
                <FilterOptionList searchable :options="tagRows" :selected="filter.tags?.values ?? []"
                    :query="tagQuery" placeholder="过滤标签" @update:query="tagQuery = $event"
                    @toggle="onToggleTag" />
            </FilterSection>

            <FilterSection v-if="facets.actors.length" title="演员" :count="facets.actors.length"
                :active-count="filter.actors?.values.length ?? 0" :default-open="false">
                <template #action>
                    <button type="button" class="lf-mode" v-tip="MODE_TIP" @click="onToggleMode('actors')">
                        {{ modeLabel('actors') }}
                    </button>
                </template>
                <!-- 拼音：`ssy` ⇒ 三上悠亚。索引按 facets 建一次（computed），不在过滤函数里现算 -->
                <FilterOptionList searchable :options="actorRows" :selected="filter.actors?.values ?? []"
                    :query="actorQuery" placeholder="名字、别名或拼音" @update:query="actorQuery = $event"
                    @toggle="onToggleActor" />
            </FilterSection>

            <FilterSection v-if="facets.years.length" title="年份" :count="facets.years.length"
                :active-count="filter.years?.length ?? 0" :default-open="false">
                <FilterOptionList :options="yearRows" :selected="filter.years ?? []" @toggle="onToggleYear" />
            </FilterSection>

            <FilterSection v-if="facets.studios.length" title="厂商" :count="facets.studios.length"
                :active-count="filter.studios?.length ?? 0" :default-open="false">
                <FilterOptionList :searchable="facets.studios.length > SEARCH_MIN" :options="studioRows"
                    :selected="filter.studios ?? []" :query="studioQuery" placeholder="搜索厂商"
                    @update:query="studioQuery = $event" @toggle="onToggleStudio" />
            </FilterSection>

            <FilterSection v-if="facets.series.length" title="系列" :count="facets.series.length"
                :active-count="filter.series?.length ?? 0" :default-open="false">
                <FilterOptionList :searchable="facets.series.length > SEARCH_MIN" :options="seriesRows"
                    :selected="filter.series ?? []" :query="seriesQuery" placeholder="搜索系列"
                    @update:query="seriesQuery = $event" @toggle="onToggleSeries" />
            </FilterSection>

            <FilterSection v-if="facets.directors.length" title="导演" :count="facets.directors.length"
                :active-count="filter.directors?.length ?? 0" :default-open="false">
                <FilterOptionList :searchable="facets.directors.length > SEARCH_MIN" :options="directorRows"
                    :selected="filter.directors ?? []" :query="directorQuery" placeholder="搜索导演"
                    @update:query="directorQuery = $event" @toggle="onToggleDirector" />
            </FilterSection>

            <p class="lf-eyebrow">演员身材维度</p>

            <FilterSection v-if="facets.cups.length" title="罩杯" :count="facets.cups.length"
                :active-count="filter.actorBody?.cups?.length ?? 0" :default-open="false">
                <div class="lf-cups">
                    <button v-for="cup in facets.cups" :key="cup.value" type="button" class="lf-cup"
                        :class="{ 'is-on': cupSet.has(cup.value) }" :aria-pressed="cupSet.has(cup.value)"
                        @click="onToggleCup(cup.value)">
                        <span>{{ cup.value }}</span>
                        <span class="lf-cup-n">{{ cup.count }}</span>
                    </button>
                </div>
            </FilterSection>

            <!-- 四围合成一组：每维只有一行 min/max，拆成四个手风琴头就变成"一个头管一个输入框"。
                 单维两端都为 null（该库没这维数据）时**该行**整条隐藏；四维全空则整组不渲染。 -->
            <FilterSection v-if="rangeDims.length" title="身高 / 三围 (cm)" :note="rangeNote"
                :default-open="false">
                <RangeField v-for="d in rangeDims" :key="d.dim" :label="d.label" :bounds="facets.ranges[d.dim]"
                    :range="filter.actorBody?.[d.dim]" @update:min="(v?: number) => applyRange(d.dim, 'min', v)"
                    @update:max="(v?: number) => applyRange(d.dim, 'max', v)" />
            </FilterSection>
        </div>
    </aside>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { NSwitch } from 'naive-ui';
import type {
    LibraryFacetsResponse,
    LibraryFilterState,
    LibraryFilterTextOption,
} from '../../../shared/contracts';
import { buildIndex, matchIndex } from '@/views/Actors/actorSearch';
import FilterOptionList from './FilterOptionList.vue';
import FilterSection from './FilterSection.vue';
import RangeField from './RangeField.vue';
import {
    isFilterActive,
    readMode,
    setRange,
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

/** 选项超过这个数才出组内搜索框（少于它，搜索框比列表本身还占地方） */
const SEARCH_MIN = 20;

const RANGE_DIMS: Array<{ dim: BodyRangeKey; label: string }> = [
    { dim: 'heightCm', label: '身高' },
    { dim: 'bustCm', label: '胸围' },
    { dim: 'waistCm', label: '腰围' },
    { dim: 'hipCm', label: '臀围' },
];

const tagQuery = ref('');
const actorQuery = ref('');
const studioQuery = ref('');
const seriesQuery = ref('');
const directorQuery = ref('');

const showMissing = computed(() => props.showMissingFlag ?? true);

const emitFilter = (next: LibraryFilterState) => emit('update:filter', next);

const setFlag = (key: 'onlineOnly' | 'missingActorsOnly', on: boolean) =>
    emitFilter(toggleFlag(props.filter, key, on));

const modeLabel = (group: MultiFilterGroup) => (readMode(props.filter, group) === 'all' ? '全部 AND' : '任一 OR');
const onToggleMode = (group: MultiFilterGroup) => emitFilter(toggleMode(props.filter, group));

const onToggleTag = (v: string) => emitFilter(toggleValue(props.filter, 'tags', v));
const onToggleActor = (v: string) => emitFilter(toggleValue(props.filter, 'actors', v));
const onToggleYear = (v: string) => emitFilter(toggleText(props.filter, 'years', v));
const onToggleStudio = (v: string) => emitFilter(toggleText(props.filter, 'studios', v));
const onToggleSeries = (v: string) => emitFilter(toggleText(props.filter, 'series', v));
const onToggleDirector = (v: string) => emitFilter(toggleText(props.filter, 'directors', v));
const onToggleCup = (v: string) => emitFilter(toggleCup(props.filter, v));
const applyRange = (dim: BodyRangeKey, end: 'min' | 'max', v: number | undefined) =>
    emitFilter(setRange(props.filter, dim, end, v));

const cupSet = computed(() => new Set(props.filter.actorBody?.cups ?? []));

function rowsOf(list: LibraryFilterTextOption[], query: string): FilterListOption[] {
    const kw = query.trim().toLowerCase();
    return list
        .filter((o) => !kw || o.value.toLowerCase().includes(kw))
        .map((o) => ({ value: o.value, label: o.value, count: o.count }));
}

const tagRows = computed<FilterListOption[]>(() => {
    const kw = tagQuery.value.trim().toLowerCase();
    return props.facets.tags
        .filter((t) => !kw || t.label.toLowerCase().includes(kw) || t.key.toLowerCase().includes(kw))
        .map((t) => ({ value: t.key, label: t.label, count: t.count }));
});

/** 拼音索引必须按列表建一次：476 位 × 每人多个写法 × 每敲一个键现算 = 白扔 `usePinYin` 的缓存 */
const actorIndex = computed(() => buildIndex(props.facets.actors));

const actorRows = computed<FilterListOption[]>(() =>
    matchIndex(actorIndex.value, actorQuery.value).map((a) => ({
        value: a.actorId,
        label: a.canonicalName,
        count: a.workCount,
    })),
);

const yearRows = computed(() => rowsOf(props.facets.years, ''));
const studioRows = computed(() => rowsOf(props.facets.studios, studioQuery.value));
const seriesRows = computed(() => rowsOf(props.facets.series, seriesQuery.value));
const directorRows = computed(() => rowsOf(props.facets.directors, directorQuery.value));

const rangeDims = computed(() =>
    RANGE_DIMS.filter((d) => {
        const b = props.facets.ranges[d.dim];
        return b.min !== null || b.max !== null;
    }),
);

/** 折叠头右侧的区间摘要：这一组没有"选项数"可数，收起来以后靠它显示"现在卡的是哪一档" */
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

/** 收起再展开不该保留上一次的搜索词 —— 重置按钮一次性清掉五个组内搜索 */
const onReset = () => {
    tagQuery.value = '';
    actorQuery.value = '';
    studioQuery.value = '';
    seriesQuery.value = '';
    directorQuery.value = '';
    emit('reset');
};
</script>

<style lang="less" scoped src="./styles/sidebar.less"></style>
