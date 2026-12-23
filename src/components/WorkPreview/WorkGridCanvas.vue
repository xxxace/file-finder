<template>
    <!--
      公共纯作品画布（领域库作品模型专用，绝不接入 FileFinder 异构文件网格）。
      通过 VirtualGrid 常驻滚动宿主按行虚拟渲染，消除顺序 append 与 content-visibility 估算造成的滚动条漂移。
    -->
    <div :class="scrollHost ? 'wgc-root-embedded' : 'wgc-root'">
        <svg class="wgc-sprite" aria-hidden="true">
            <symbol id="wgc-ico-film" viewBox="0 0 512 512">
                <rect x="48" y="96" width="416" height="320" rx="28" ry="28" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="32" />
                <rect x="384" y="336" width="80" height="80" rx="28" ry="28" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="32" />
                <rect x="384" y="256" width="80" height="80" rx="28" ry="28" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="32" />
                <rect x="384" y="176" width="80" height="80" rx="28" ry="28" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="32" />
                <rect x="384" y="96" width="80" height="80" rx="28" ry="28" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="32" />
                <rect x="48" y="336" width="80" height="80" rx="28" ry="28" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="32" />
                <rect x="48" y="256" width="80" height="80" rx="28" ry="28" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="32" />
                <rect x="48" y="176" width="80" height="80" rx="28" ry="28" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="32" />
                <rect x="48" y="96" width="80" height="80" rx="28" ry="28" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="32" />
                <path d="M128 256h256" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="32" />
            </symbol>
            <symbol id="wgc-ico-play" viewBox="0 0 512 512">
                <path d="M112 111v290c0 17.44 17 28.52 31 20.16l247.9-148.37c12.12-7.25 12.12-26.33 0-33.58L143 90.84c-14-8.36-31 2.72-31 20.16z" fill="none" stroke="currentColor" stroke-miterlimit="10" stroke-width="32" />
            </symbol>
            <symbol id="wgc-ico-folder" viewBox="0 0 512 512">
                <path d="M64 192v-72a40 40 0 0 1 40-40h75.89a40 40 0 0 1 22.19 6.72l27.84 18.56a40 40 0 0 0 22.19 6.72H408a40 40 0 0 1 40 40v40" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="32" />
                <path d="M47.99 226.23L63.8 392.41A32 32 0 0 0 95.67 422h320.66a32 32 0 0 0 31.87-29.59l15.81-166.18A32 32 0 0 0 432.14 192H79.86a32 32 0 0 0-31.87 34.23z" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="32" />
            </symbol>
            <symbol id="wgc-ico-locate" viewBox="0 0 512 512">
                <path d="M256 96V56M256 456v-40M416 256h40M56 256h40" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="32" />
                <circle cx="256" cy="256" r="144" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="32" />
                <circle cx="256" cy="256" r="48" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="32" />
            </symbol>
        </svg>

        <VirtualGrid
            ref="gridRef"
            :items="items"
            :total-count="effectiveTotal"
            :get-item="resolveItem"
            :get-key="(w) => w.workKey"
            :min-col-width="380"
            :row-height="WORK_CARD_HEIGHT"
            :gap-x="12"
            :gap-y="12"
            :padding-top="16"
            :padding-right="18"
            :padding-bottom="24"
            :padding-left="18"
            :overscan-rows="6"
            :top-inset="12"
            :bottom-inset="12"
            :external-scroll-host="scrollHost"
            :host-class="scrollHost ? 'wgc-embedded' : 'wgc-scroll'"
            :data-version="dataVersion"
            @scroll="emit('scroll', $event)"
            @visible-range="onVisibleRange"
            @layout-change="onGridLayoutChange"
        >
            <template #empty>
                <div v-if="loading" class="wgc-grid" aria-busy="true">
                    <div v-for="i in 8" :key="i" class="wgc-card wgc-sk-card">
                        <div class="wgc-cover sk" />
                        <div class="wgc-info">
                            <span class="sk wgc-sk-code" />
                            <span class="sk wgc-sk-title" />
                            <span class="sk wgc-sk-title wgc-sk-short" />
                            <div class="wgc-sk-acts">
                                <span class="sk wgc-sk-btn" />
                                <span class="sk wgc-sk-btn" />
                            </div>
                        </div>
                    </div>
                </div>
                <div v-else class="wgc-empty">
                    <slot name="empty">
                        <EmptyState
                            :title="emptyTitle || (hasFilter ? '没有匹配的作品' : '暂无入库作品')"
                            :desc="emptyDesc || (hasFilter ? '试试放宽或清空筛选条件后再看看。' : '在「文件」浏览并补全作品资料后，作品会汇总到这里。')"
                        >
                            <template v-if="hasFilter" #actions>
                                <slot name="empty-actions" />
                            </template>
                        </EmptyState>
                    </slot>
                </div>
            </template>

            <template #skeleton>
                <div class="wgc-card wgc-sk-card" aria-hidden="true">
                    <div class="wgc-cover sk" />
                    <div class="wgc-info">
                        <span class="sk wgc-sk-code" />
                        <span class="sk wgc-sk-title" />
                        <span class="sk wgc-sk-title wgc-sk-short" />
                        <div class="wgc-sk-acts">
                            <span class="sk wgc-sk-btn" />
                            <span class="sk wgc-sk-btn" />
                        </div>
                    </div>
                </div>
            </template>

            <template #item="{ item: w, index, lightweight }">
                <article
                    v-memo="[w, index, lightweight]"
                    :data-key="w.workKey"
                    class="wgc-card"
                    @click="onCardClick(index)"
                >
                    <button type="button" class="wgc-cover clickable" :aria-label="`查看作品详情：${w.workKey}`" @click.stop="onCoverClick(w, index)">
                        <img
                            v-if="!lightweight && w.coverThumb"
                            :key="w.coverThumb"
                            :ref="mountThumbImg"
                            class="wgc-cover-img"
                            :src="thumbUrl(w.coverThumb)"
                            alt=""
                            decoding="async"
                            @load="handleThumbLoad"
                            @error="handleThumbError"
                        />
                        <div v-else-if="!lightweight" class="wgc-cover-fallback">
                            <svg width="22" height="22" aria-hidden="true"><use href="#wgc-ico-film" /></svg>
                        </div>
                        <span v-if="!lightweight && w.releaseDate" class="wgc-date-badge">{{ w.releaseDate }}</span>
                    </button>

                    <div class="wgc-info">
                        <div class="wgc-code-row">
                            <span class="wgc-code-wrap">
                                <span class="wgc-code-text mono" :title="w.workKey">{{ w.workKey }}</span>
                                <CopyButton v-if="w.workKey" class="wgc-copy" :text="originalWorkCode(w.workKey, w.locations)" label="复制番号" />
                            </span>
                            <span
                                v-if="!lightweight && !isWorkOnline(w)"
                                class="wgc-off-pill"
                                :title="primaryLoc(w) ? `#${primaryLoc(w)!.label || primaryLoc(w)!.serial}/${primaryLoc(w)!.relPath}` : '所在磁盘当前未连接'"
                            >离线</span>
                        </div>

                        <div v-if="w.title" class="wgc-title-row">
                            <h3 class="wgc-title" :title="w.title">{{ w.title }}</h3>
                            <CopyButton class="wgc-copy" :text="w.title" label="复制标题" />
                        </div>

                        <div v-if="!lightweight && visibleActors(w).length" class="wgc-actors">
                            <button
                                v-for="a in visibleActors(w).slice(0, 3)"
                                :key="a.actorId"
                                type="button"
                                class="wgc-actor-chip"
                                @click.stop="emit('click-actor', a.actorId)"
                            >{{ a.canonicalName }}</button>
                            <span v-if="visibleActors(w).length > 3" class="wgc-actor-more">+{{ visibleActors(w).length - 3 }}</span>
                        </div>

                        <div v-if="!lightweight" class="wgc-acts">
                            <button
                                v-if="w.playPath || isWorkOnline(w)"
                                type="button"
                                class="wgc-act-ico"
                                title="播放影片"
                                aria-label="播放影片"
                                @click.stop="playWork(w)"
                            >
                                <svg width="15" height="15" aria-hidden="true"><use href="#wgc-ico-play" /></svg>
                            </button>
                            <button
                                v-if="isWorkOnline(w)"
                                type="button"
                                class="wgc-act-ico"
                                title="打开所在文件夹"
                                aria-label="打开所在文件夹"
                                @click.stop="openFolder(w)"
                            >
                                <svg width="15" height="15" aria-hidden="true"><use href="#wgc-ico-folder" /></svg>
                            </button>
                            <button
                                v-if="w.locations.length"
                                type="button"
                                class="wgc-act-ico"
                                title="在文件视图中定位"
                                aria-label="在文件视图中定位"
                                @click.stop="locateWorkInFiles(w)"
                            >
                                <svg width="15" height="15" aria-hidden="true"><use href="#wgc-ico-locate" /></svg>
                            </button>
                        </div>
                    </div>
                </article>
            </template>
        </VirtualGrid>

        <!-- 底部胶囊条显示**作品编码**：标题在右侧资料卡里已有，编码才是这条栏的唯一标识；
             演员页的同一浮层也传 workKey，两处一致。 -->
        <WorkDetailOverlay
            :show="detailVisible"
            :src="detailSrc"
            :name="detailItem?.workKey ?? (detailKey || '正在加载…')"
            :index="detailIndex"
            :total="effectiveTotal"
            :zoom="zoomScale"
            :work="detailWork"
            :loading="detailLoading || !detailItem"
            :bursting="bursting"
            :burst-chain="burstChain"
            :burst-dir="burstDir"
            :step-seq="stepSeq"
            :keys-paused="keysPaused"
            @close="closeWorkDetail"
            @prev="(holding) => stepDetail(-1, holding)"
            @next="(holding) => stepDetail(1, holding)"
            @locate-grid="locateFromDetail"
            @zoom="stepZoom"
            @open-actor="onOverlayOpenActor"
            @click-tag="(v) => forwardMetaClick('click-tag', v)"
            @click-studio="(v) => forwardMetaClick('click-studio', v)"
            @click-series="(v) => forwardMetaClick('click-series', v)"
            @click-year="(v) => forwardMetaClick('click-year', v)"
            @click-director="(v) => forwardMetaClick('click-director', v)"
            @locate-in-files="locateLocationInFiles"
            @refresh-work="reloadDetail"
            @edit-actors="openActorEditor"
            @edit-meta="metaEditor = true"
        />

        <WorkEditModals
            :actor-editor="actorEditor"
            :meta-editor="metaEditor"
            :work="detailWork"
            @update:meta-editor="metaEditor = $event"
            @saved="reloadDetail"
        />
    </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { ipcRenderer } from 'electron';
import type { ActorGender, WorkDetailRow, WorkLocationRow } from '../../../shared/contracts';
import { fetchWorkDetail } from '@/api/library';
import EmptyState from '@/components/EmptyState.vue';
import CopyButton from '@/components/CopyButton.vue';
import VirtualGrid from '@/components/VirtualGrid.vue';
import WorkDetailOverlay from './WorkDetailOverlay.vue';
import WorkEditModals from './WorkEditModals.vue';
import { useBurstStep } from './useBurstStep';
import { useSharpLoader } from './useSharpLoader';
import { useWorkDetailSession } from './useWorkDetailSession';
import { useZoomScale } from './useZoomScale';
import { useVirtualGridCursor } from '@/hooks/useVirtualGridCursor';
import useNotify from '@/hooks/useNotify';
import { previewUrl, thumbUrl } from '@/utils/thumb';
import { originalWorkCode } from '@/utils/workCode';
import { clearThumbPrefetch, handleThumbError, handleThumbLoad, mountThumbImg, prefetchPayloadThumbs } from '@/utils/thumbPipeline';
import type { VirtualGridExpose, VirtualRangePayload } from '@/utils/virtualGrid';
import { locateInFiles } from './locationTarget';

/** 作品卡固定高度：12px 上下内边距 + 120px 内容区（左 180x120 3:2 封面，右 番号/标题/演员/操作栏，与演员页视觉统一） */
const WORK_CARD_HEIGHT = 144;

export interface WorkGridItem {
    workKey: string;
    title: string | null;
    releaseDate: string | null;
    coverThumb: string | null;
    coverPreview?: string | null;
    playPath: string | null;
    locations: WorkLocationRow[];
    online?: boolean;
    actors?: Array<{ actorId: string; canonicalName: string; gender?: ActorGender }>;
    tags?: string[];
    studio?: string | null;
    series?: string | null;
    director?: string | null;
}

const props = withDefaults(defineProps<{
    items?: WorkGridItem[];
    total?: number;
    getItem?: (index: number) => WorkGridItem | undefined;
    indexOfKey?: (workKey: string) => number;
    dataVersion?: number | string;
    ensureIndex?: (index: number) => Promise<void> | void;
    loading?: boolean;
    scrollHost?: HTMLElement | null;
    active?: boolean;
    hasFilter?: boolean;
    emptyTitle?: string;
    emptyDesc?: string;
}>(), {
    items: () => [],
    loading: false,
    scrollHost: null,
    active: true,
    hasFilter: false,
    dataVersion: 0,
});

const emit = defineEmits<{
    'visible-range': [payload: VirtualRangePayload];
    scroll: [scrollTop: number];
    'cursor-change': [workKey: string];
    updated: [work: WorkDetailRow];
    'click-actor': [actorId: string];
    'click-tag': [tag: string];
    'click-studio': [studio: string];
    'click-series': [series: string];
    'click-year': [year: string];
    'click-director': [director: string];
    'locate-in-files': [payload: { workKey: string; path: string; focusKey?: string }];
}>();

const notify = useNotify();
const gridRef = ref<VirtualGridExpose | null>(null);

const effectiveTotal = computed(() => props.total ?? props.items.length);
const resolveItem = (index: number): WorkGridItem | undefined => {
    if (props.getItem) return props.getItem(index);
    return props.items[index];
};
const resolveIndexByKey = (workKey: string): number => {
    if (!workKey) return -1;
    if (props.indexOfKey) return props.indexOfKey(workKey);
    return props.items.findIndex((w) => w.workKey === workKey);
};

// ── 网格键盘导航 ──────────────────────────────────────────────────────────
const detailOpen = ref(false);
const detailKey = ref('');
const detailIndex = ref(-1);

const detailItem = computed<WorkGridItem | null>(() => {
    void props.dataVersion;
    if (detailIndex.value >= 0 && detailIndex.value < effectiveTotal.value) {
        const atIdx = resolveItem(detailIndex.value);
        if (atIdx) return atIdx;
    }
    if (detailKey.value) {
        const idx = resolveIndexByKey(detailKey.value);
        if (idx >= 0) return resolveItem(idx) ?? null;
    }
    return null;
});
const detailVisible = computed(() => detailOpen.value && detailIndex.value >= 0 && detailIndex.value < effectiveTotal.value);

const {
    cursorKey,
    focusCursor,
    focusCursorByIndex,
    revealCursor,
    revealCursorByIndex,
    setCursorKey,
    setCursorByIndex,
    refreshMark,
    onGridLayoutChange,
    restoreView,
} = useVirtualGridCursor<WorkGridItem>({
    totalCount: effectiveTotal,
    getItem: resolveItem,
    keyOf: (w) => w.workKey,
    indexOfKey: resolveIndexByKey,
    gridRef,
    edgeAlign: !props.scrollHost,
    ensureIndexLoaded: props.ensureIndex,
    dataVersion: computed(() => props.dataVersion),
    isPreviewOpen: () => detailVisible.value || keysPaused.value,
    isActive: () => props.active,
    onConfirm: (w, idx) => openDetailByItem(w, idx),
    onPreview: (w, idx) => openDetailByItem(w, idx),
});

watch(cursorKey, (k) => emit('cursor-change', k));

function onVisibleRange(payload: VirtualRangePayload) {
    emit('visible-range', payload);
    prefetchPayloadThumbs('work-grid', payload, (idx) => {
        const item = resolveItem(idx);
        return item?.coverThumb ? thumbUrl(item.coverThumb) : undefined;
    });
    refreshMark();
}

// ── 作品详情浮层 ──────────────────────────────────────────────────────────
const { zoomScale, resetZoom, stepZoom } = useZoomScale();
const { bursting, burstChain, burstDir, stepSeq, noteStep, resetBurst } = useBurstStep();
let burstWorkDirty = false;
const {
    sharpKey,
    sharpUrl,
    sharpSrc,
    schedule: scheduleSharp,
    cancel: cancelSharp,
    reset: resetSharp,
} = useSharpLoader(() => detailKey.value);

/** 当前详情条目的大图地址；同一条目刷新后封面指纹变了，旧 blob 必须作废 */
const detailBigUrl = computed(() => {
    const item = detailItem.value;
    return item ? previewUrl(item.coverPreview ?? undefined) : '';
});

function scheduleSharpUpgrade(item: WorkGridItem) {
    scheduleSharp(item.workKey, previewUrl(item.coverPreview ?? undefined));
}

const detailSrc = computed(() => {
    const item = detailItem.value;
    if (!item) return '';
    if (item.coverPreview && sharpKey.value === item.workKey && sharpUrl.value === detailBigUrl.value && sharpSrc.value) {
        return sharpSrc.value;
    }
    return thumbUrl(item.coverThumb ?? undefined);
});

// 详情开着时同一条目被刷新（换封面 / updated 回写）：大图地址变了就重新取清晰版，
// 否则会一直显示旧 blob，直到左右切换换掉 workKey。
watch(detailBigUrl, () => {
    if (!detailVisible.value) return;
    const item = detailItem.value;
    if (item) scheduleSharpUpgrade(item);
    else resetSharp();
});

const {
    work: detailWork,
    loading: detailLoading,
    actorEditor,
    metaEditor,
    keysPaused,
    load: loadDetailByKey,
    openActorEditor,
    reloadDetail,
} = useWorkDetailSession({
    fetcher: fetchWorkDetail,
    onUpdated: (fresh) => emit('updated', fresh),
});

async function hydrateSparseDetailAt(index: number) {
    if (!props.ensureIndex) return;
    await props.ensureIndex(index);
    if (!detailOpen.value || detailIndex.value !== index) return;
    const loaded = resolveItem(index);
    if (!loaded) return;
    detailKey.value = loaded.workKey;
    setCursorKey(loaded.workKey, index);
    scheduleSharpUpgrade(loaded);
    void loadDetailByKey(loaded.workKey);
}

watch(bursting, (b) => {
    if (b || !detailVisible.value) return;
    const item = detailItem.value;
    if (!item) {
        void hydrateSparseDetailAt(detailIndex.value);
        return;
    }
    if (burstWorkDirty) {
        burstWorkDirty = false;
        void loadDetailByKey(item.workKey);
    }
    scheduleSharpUpgrade(item);
});

function openDetailByItem(w: WorkGridItem, indexHint?: number) {
    resetBurst();
    burstWorkDirty = false;
    detailKey.value = w.workKey;
    detailIndex.value = indexHint ?? resolveIndexByKey(w.workKey);
    detailOpen.value = true;
    resetZoom();
    scheduleSharpUpgrade(w);
    void loadDetailByKey(w.workKey);
}

function openDetail(workKey: string) {
    const idx = resolveIndexByKey(workKey);
    const hit = idx >= 0 ? resolveItem(idx) : undefined;
    if (hit) openDetailByItem(hit, idx);
}

function closeWorkDetail() {
    detailOpen.value = false;
    cancelSharp();
    resetBurst();
    burstWorkDirty = false;
}

watch(() => props.active, (on) => {
    if (!on) {
        closeWorkDetail();
        clearThumbPrefetch('work-grid');
    }
});

/** 详情浮层自己持有一份作品详情快照（locations[].online）；插拔盘后不重取就会一直显示旧在线状态 */
const onDisksChangedIpc = () => {
    if (detailOpen.value) void reloadDetail();
};
onMounted(() => ipcRenderer.on('ff-disks-changed', onDisksChangedIpc));
onBeforeUnmount(() => {
    ipcRenderer.off('ff-disks-changed', onDisksChangedIpc);
    clearThumbPrefetch('work-grid');
});

function stepDetail(delta: -1 | 1, holding = false) {
    const total = effectiveTotal.value;
    if (total <= 1 || detailIndex.value < 0) return;
    noteStep(delta, holding);
    const nextIdx = (detailIndex.value + delta + total) % total;
    // 连按翻页接近分页边界时提前静默预取下一段，避免跨页停顿
    if (props.ensureIndex && total > 200) {
        const ahead = (nextIdx + delta * 40 + total) % total;
        void props.ensureIndex(ahead);
    }
    detailIndex.value = nextIdx;
    const next = resolveItem(nextIdx);
    resetZoom();
    if (!next) {
        detailKey.value = '';
        setCursorByIndex(nextIdx);
        resetSharp();
        if (bursting.value) {
            burstWorkDirty = true;
            return;
        }
        burstWorkDirty = false;
        void hydrateSparseDetailAt(nextIdx);
        return;
    }
    detailKey.value = next.workKey;
    setCursorKey(next.workKey, nextIdx);
    if (bursting.value) {
        resetSharp();
        burstWorkDirty = true;
        return;
    }
    scheduleSharpUpgrade(next);
    burstWorkDirty = false;
    void loadDetailByKey(next.workKey);
}

async function locateFromDetail() {
    const idx = detailIndex.value;
    const key = detailItem.value?.workKey ?? detailKey.value;
    closeWorkDetail();
    if (idx >= 0) {
        await revealCursorByIndex(idx, 'center');
    } else if (key) {
        await revealCursor(key, 'center');
    }
}

function onOverlayOpenActor(actorId: string) {
    closeWorkDetail();
    if (actorId) emit('click-actor', actorId);
}

type MetaClickEvent = 'click-tag' | 'click-studio' | 'click-series' | 'click-year' | 'click-director';

function forwardMetaClick(event: MetaClickEvent, value: string) {
    if (!value) return;
    closeWorkDetail();
    if (event === 'click-tag') emit('click-tag', value);
    else if (event === 'click-studio') emit('click-studio', value);
    else if (event === 'click-series') emit('click-series', value);
    else if (event === 'click-year') emit('click-year', value);
    else emit('click-director', value);
}

function emitLocateLocation(workKey: string, loc: WorkLocationRow) {
    locateInFiles(loc, {
        navigate: (target) => emit('locate-in-files', { workKey, path: target.path, focusKey: target.focusKey }),
    });
}

function locateLocationInFiles(loc: WorkLocationRow) {
    const workKey = detailItem.value?.workKey ?? detailWork.value?.workKey;
    if (!workKey) return;
    closeWorkDetail();
    emitLocateLocation(workKey, loc);
}

/**
 * 单击卡片任意非交互区 = 把光标落到这一格 —— 与文件页 `onItemClick` 同一条判据。
 *
 * 封面自己负责开详情；演员胶囊与操作按钮各自 `.stop`（点动作不顺带改选中）。
 * ⚠️ 闭包用了 `index` ⇒ `v-memo` 必须把它列进去，否则复用旧闭包会落错格。
 */
function onCardClick(index: number) {
    focusCursorByIndex(index, { scroll: false });
}

function onCoverClick(w: WorkGridItem, index: number) {
    focusCursorByIndex(index, { scroll: false });
    openDetailByItem(w, index);
}

// ── 卡片辅助操作 ──────────────────────────────────────────────────────────
function primaryLoc(w: WorkGridItem): WorkLocationRow | undefined {
    return w.locations.find((l) => l.online) ?? w.locations[0];
}

const visibleActorsCache = new WeakMap<WorkGridItem, NonNullable<WorkGridItem['actors']>>();
function visibleActors(w: WorkGridItem) {
    const hit = visibleActorsCache.get(w);
    if (hit) return hit;
    const res = (w.actors ?? []).filter((a) => a.gender !== 'male');
    visibleActorsCache.set(w, res);
    return res;
}

function isWorkOnline(w: WorkGridItem): boolean {
    if (typeof w.online === 'boolean') return w.online;
    return w.locations.some((l) => l.online);
}

async function playWork(w: WorkGridItem) {
    const target = w.playPath ?? w.locations.find((l) => l.online)?.path;
    if (!target) {
        notify('info', '片库', '所在磁盘当前不在线，无法播放');
        return;
    }
    const err = await ipcRenderer.invoke('openFile', target);
    if (err) notify('error', '片库', String(err));
}

async function openFolder(w: WorkGridItem) {
    const loc = w.locations.find((l) => l.online);
    if (!loc) {
        notify('info', '片库', '所在磁盘当前不在线，无法打开文件夹');
        return;
    }
    const dir = loc.kind === 'bare-file'
        ? loc.path.replace(/[\\/][^\\/]+$/, '')
        : loc.path;
    const err = await ipcRenderer.invoke('openFile', dir);
    if (err) notify('error', '片库', String(err));
}

function locateWorkInFiles(w: WorkGridItem) {
    const loc = primaryLoc(w);
    if (!loc) return;
    emitLocateLocation(w.workKey, loc);
}

function scrollTo(y: number) {
    gridRef.value?.scrollTo(y);
}

function getScrollTop(): number {
    return gridRef.value?.getScrollTop() ?? 0;
}

function syncMeasure() {
    gridRef.value?.syncMeasure();
}

defineExpose({
    scrollTo,
    getScrollTop,
    syncMeasure,
    /** 还原整屏（滚动 + 光标环）：回页 / 后退时由页面统一调用 */
    restoreView,
    focusCursor,
    revealCursor,
    setCursorKey,
    openDetail,
    closeDetail: closeWorkDetail,
    // ⚠️ `actorEditor` 是 `{ show, workKey, title }` 对象，不是布尔 —— 直接写
    // `|| actorEditor.value` 恒为真（对象永远 truthy）⇒ `isDetailOpen()` 永远 true
    // ⇒ 父页把"前进/后退/刷新"全当成"有浮层"吃掉，表现为整页快捷键失灵。
    isDetailOpen: () => detailVisible.value || actorEditor.value.show || metaEditor.value,
});
</script>

<style lang="less" scoped>
.wgc-root {
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
    flex-direction: column;
}

.wgc-root-embedded {
    min-width: 0;
}

.wgc-sprite {
    position: absolute;
    width: 0;
    height: 0;
    overflow: hidden;
    pointer-events: none;
}

.wgc-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(380px, 1fr));
    gap: var(--ff-sp-3);
}

.wgc-empty {
    width: 100%;
    max-width: var(--ff-w-empty);
    margin: 48px auto;
}

.wgc-card {
    position: relative;
    height: 144px;
    box-sizing: border-box;
    display: flex;
    align-items: stretch;
    gap: var(--ff-sp-3);
    padding: var(--ff-sp-3);
    border-radius: var(--ff-r-card);
    background: var(--ff-glass-bg);
    box-shadow: var(--ff-glass-shadow);
    contain: layout style;
    /* 同 `.actor-card`：hover 只加深阴影与内边，不做位移 —— 卡内的角标是读数，不该跟着动。 */
    transition: box-shadow 160ms var(--ff-ease-move);

    &:hover {
        box-shadow: var(--ff-shadow-1), inset 0 0 0 1px var(--ff-highlight-line);
    }

    &[data-cursor] {
        will-change: transform;
        transform: scale(1.012);
        z-index: 1;
        outline: 2px solid var(--ff-focus-ring);
        outline-offset: 2px;
        box-shadow: var(--ff-shadow-lift);

        .wgc-code-text {
            color: var(--ff-highlight);
        }
    }

    &:hover .wgc-copy,
    &[data-cursor] .wgc-copy {
        opacity: 1;
    }
}

.wgc-scroll.is-key-repeat .wgc-card,
.wgc-embedded.is-key-repeat .wgc-card {
    transition: none;
}

.wgc-scroll.is-scrolling .wgc-card[data-cursor],
.wgc-embedded.is-scrolling .wgc-card[data-cursor] {
    transition: none;
}

/* 滚动时不给 hover 反馈：指针只是路过，不是要选中它（hover 已无位移）。 */
.wgc-scroll.is-scrolling .wgc-card:hover,
.wgc-embedded.is-scrolling .wgc-card:hover {
    box-shadow: var(--ff-glass-shadow);
}

.wgc-scroll.is-locating .wgc-card,
.wgc-embedded.is-locating .wgc-card {
    transition: opacity 0.12s ease, transform 60ms ease-out;
}

.wgc-scroll.is-locating .wgc-card:not([data-cursor]),
.wgc-embedded.is-locating .wgc-card:not([data-cursor]) {
    opacity: 0.3;
}

.wgc-cover,
.wgc-info {
    position: relative;
    z-index: 1;
}

.wgc-cover {
    flex: 0 0 auto;
    height: 100%;
    aspect-ratio: var(--ff-cover-ratio);
    padding: 0;
    border: 0;
    /* ⚠️ 必须显式声明：这是 `<button>`，按钮**不继承**父级 font-family，会退回浏览器
       默认的 Arial 系。角标里的 500 字重在全站字体（Geist / MiSans）上有字面，在默认
       字体上没有 ⇒ 回退或合成，比文件视图的角标明显细一档。 */
    font-family: var(--ff-font);
    border-radius: var(--ff-r-ctl);
    overflow: hidden;
    contain: layout style paint;
    background: var(--ff-raised);
    outline: 1px solid var(--ff-card-outline);
    outline-offset: -1px;
    display: flex;
    align-items: center;
    justify-content: center;

    &.clickable {
        cursor: pointer;
    }

    &:focus-visible {
        outline: 2px solid var(--ff-focus-ring);
        outline-offset: 2px;
    }

    .wgc-cover-img {
        width: 100%;
        height: 100%;
        object-fit: cover;
        display: block;
        opacity: 0;
        transition: opacity 180ms var(--ff-ease-size);

        &[data-loaded] {
            opacity: 1;
        }
    }
}

.wgc-info {
    flex: 1 1 auto;
    min-width: 0;
    height: 100%;
    box-sizing: border-box;
    padding: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    contain: layout style paint;
}

.wgc-date-badge,
.wgc-off-pill,
.wgc-actors,
.wgc-acts {
    animation: wgc-detail-in 160ms ease-out;
}

@keyframes wgc-detail-in {
    from { opacity: 0; }
    to { opacity: 1; }
}

@media (prefers-reduced-motion: reduce) {
    .wgc-cover .wgc-cover-img {
        opacity: 1;
        transition: none;
    }

    .wgc-date-badge,
    .wgc-off-pill,
    .wgc-actors,
    .wgc-acts {
        animation: none;
    }
}

.wgc-cover-fallback {
    color: var(--ff-text-2);
    opacity: 0.6;
}

/* 角标遮罩（值见 tokens 的 `--ff-badge-*`）。⚠️ 不要恢复 `backdrop-filter`：它每帧
   重采样背后封面，会把滚动从合成器位移打回主线程整屏重绘。 */
.wgc-date-badge {
    position: absolute;
    left: 6px;
    bottom: 6px;
    height: 18px;
    line-height: 18px;
    padding: 0 6px;
    border-radius: calc(18px * 0.42);
    background: var(--ff-badge-bg);
    backdrop-filter: var(--ff-badge-blur);
    box-shadow: var(--ff-badge-shadow);
    color: var(--ff-on-highlight);
    font-size: var(--ff-badge-fs);
    font-weight: 500;
    font-variant-numeric: tabular-nums;
    pointer-events: none;
}

.wgc-code-row {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--ff-sp-2);
    min-width: 0;
}

.wgc-code-wrap {
    flex: 0 1 auto;
    display: inline-flex;
    align-items: center;
    gap: 2px;
    min-width: 0;
}

.wgc-code-text {
    flex: 0 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--ff-fs-title);
    font-weight: 600;
    line-height: 1.15;
    color: var(--ff-text-1);
}

.wgc-off-pill {
    flex-shrink: 0;
    padding: 2px 7px;
    border-radius: 999px;
    background: var(--ff-tag-glass-bg);
    box-shadow: inset 0 0 0 1px var(--ff-tag-glass-line);
    color: var(--ff-text-1);
    font-size: var(--ff-fs-eyebrow);
    line-height: 1.1;
}

.wgc-title-row {
    margin: 4px 0 0;
    flex: 0 1 auto;
    display: flex;
    align-items: flex-start;
    gap: 2px;
    min-width: 0;
}

.wgc-title {
    margin: 0;
    flex: 1 1 auto;
    min-width: 0;
    font-size: var(--ff-fs-meta);
    font-weight: 400;
    line-height: 1.4;
    max-height: 34px;
    color: var(--ff-text-2);
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
}

.wgc-actors {
    flex: 0 0 auto;
    margin-top: 6px;
    display: flex;
    flex-wrap: nowrap;
    align-items: center;
    gap: var(--ff-sp-1);
    overflow: hidden;
}

.wgc-actor-chip {
    flex: 0 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    border: 0;
    padding: 1px 8px;
    border-radius: 999px;
    background: var(--ff-tag-glass-bg);
    box-shadow: inset 0 0 0 1px var(--ff-tag-glass-line);
    color: var(--ff-text-1);
    font-family: var(--ff-font);
    font-size: var(--ff-fs-eyebrow);
    line-height: 1.55;
    cursor: pointer;
    transition: background-color var(--ff-dur-hover) ease, box-shadow var(--ff-dur-hover) ease;

    &:hover {
        background: var(--ff-ctl-on);
        box-shadow: inset 0 0 0 1px var(--ff-line-strong);
    }

    &:focus-visible {
        outline: 2px solid var(--ff-focus-ring);
        outline-offset: 1px;
    }
}

.wgc-actor-more {
    flex: 0 0 auto;
    font-size: var(--ff-fs-eyebrow);
    font-variant-numeric: tabular-nums;
    color: var(--ff-text-2);
}

.wgc-acts {
    flex: 0 0 auto;
    margin-top: auto;
    display: flex;
    align-items: center;
    gap: var(--ff-sp-1);
}

.wgc-act-ico {
    width: var(--ff-h-ctl);
    height: var(--ff-h-ctl);
    padding: 0;
    border: 0;
    border-radius: var(--ff-r-ctl);
    background: var(--ff-tag-glass-bg);
    box-shadow: inset 0 0 0 1px var(--ff-tag-glass-line);
    color: var(--ff-text-1);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: background-color 140ms var(--ff-ease-move), box-shadow 140ms var(--ff-ease-move), transform 140ms var(--ff-ease-enter);

    &:hover {
        background: var(--ff-ctl-on);
        box-shadow: inset 0 0 0 1px var(--ff-line-strong);
    }

    &:active {
        transform: scale(0.94);
    }

    &:focus-visible {
        outline: 2px solid var(--ff-focus-ring);
        outline-offset: 1px;
    }
}

.wgc-sk-card {
    pointer-events: none;

    .sk {
        animation: none;
    }
}

.wgc-grid .wgc-sk-card .sk {
    animation: wgc-sk 1.2s ease-in-out infinite;
}

.wgc-sk-code {
    display: block;
    width: 96px;
    height: 16px;
    border-radius: 4px;
}

.wgc-sk-title {
    display: block;
    width: 100%;
    height: 12px;
    margin-top: 6px;
    border-radius: 4px;
}

.wgc-sk-short {
    width: 66%;
}

.wgc-sk-acts {
    margin-top: auto;
    display: flex;
    align-items: center;
    gap: var(--ff-sp-1);
}

.wgc-sk-btn {
    display: block;
    width: var(--ff-h-ctl);
    height: var(--ff-h-ctl);
    border-radius: var(--ff-r-ctl);
}

.sk {
    background: var(--ff-raised);
    animation: wgc-sk 1.2s ease-in-out infinite;
}

@keyframes wgc-sk {
    0%, 100% { opacity: 0.6; }
    50% { opacity: 0.95; }
}

.mono {
    font-family: ui-monospace, 'Cascadia Mono', Consolas, monospace;
}
</style>
