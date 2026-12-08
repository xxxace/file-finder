<template>
    <!--
      公共纯作品画布（领域库作品模型专用，绝不接入 FileFinder 异构文件网格）。

      ⚠️ 滚动容器常驻纪律：未传外置 `scrollHost` 时，`.wgc-scroll` **禁止使用 `v-if`**：
         `useGridCursor` 在 `onMounted` 时将 `scroll` 监听绑到该宿主上，若空态/加载态把容器销毁，
         后续切回有数据态时 `scroll` 监听将永久丢失。加载态与空态一律留在容器内部切换。
    -->
    <div
        ref="innerHostRef"
        :class="scrollHost ? 'wgc-embedded' : 'wgc-scroll'"
        @scroll.passive="onHostScroll"
    >
        <div v-if="loading && !items.length" class="wgc-grid" aria-busy="true">
            <div v-for="i in 8" :key="i" class="wgc-card wgc-sk-card">
                <div class="wgc-cover sk" />
                <div class="wgc-info">
                    <span class="sk wgc-sk-code" />
                    <span class="sk wgc-sk-title" />
                    <span class="sk wgc-sk-title wgc-sk-short" />
                </div>
            </div>
        </div>

        <div v-else-if="!items.length" class="wgc-empty">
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

        <template v-else>
            <div class="wgc-grid">
                <article
                    v-for="w in visibleItems"
                    :key="w.workKey"
                    :data-key="w.workKey"
                    class="wgc-card"
                >
                    <button type="button" class="wgc-cover clickable" :aria-label="`查看作品详情：${w.workKey}`" @click="onCoverClick(w)">
                        <img
                            v-if="w.coverThumb"
                            :src="thumbUrl(w.coverThumb)"
                            alt=""
                            loading="lazy"
                            decoding="async"
                        />
                        <div v-else class="wgc-cover-fallback">
                            <n-icon :component="FilmOutline" :size="22" />
                        </div>
                        <span v-if="w.releaseDate" class="wgc-date-badge">{{ w.releaseDate }}</span>
                    </button>

                    <div class="wgc-info">
                        <div class="wgc-code-row">
                            <span class="wgc-code-text mono">{{ w.workKey }}</span>
                            <span
                                v-if="!isWorkOnline(w)"
                                class="wgc-off-pill"
                                v-tip="primaryLoc(w) ? `#${primaryLoc(w)!.label || primaryLoc(w)!.serial}/${primaryLoc(w)!.relPath}` : '所在磁盘当前未连接'"
                            >离线</span>
                        </div>

                        <h3 v-if="w.title" class="wgc-title" :title="w.title">{{ w.title }}</h3>

                        <div v-if="w.actors?.length" class="wgc-actors">
                            <button
                                v-for="a in w.actors.slice(0, 3)"
                                :key="a.actorId"
                                type="button"
                                class="wgc-actor-chip"
                                @click.stop="emit('click-actor', a.actorId)"
                            >{{ a.canonicalName }}</button>
                            <span v-if="w.actors.length > 3" class="wgc-actor-more">+{{ w.actors.length - 3 }}</span>
                        </div>

                        <div class="wgc-acts">
                            <button
                                v-if="w.playPath || isWorkOnline(w)"
                                type="button"
                                class="wgc-act-ico"
                                v-tip="'播放影片'"
                                aria-label="播放影片"
                                @click.stop="playWork(w)"
                            >
                                <n-icon :component="PlayOutline" :size="15" />
                            </button>
                            <button
                                v-if="isWorkOnline(w)"
                                type="button"
                                class="wgc-act-ico"
                                v-tip="'打开所在文件夹'"
                                aria-label="打开所在文件夹"
                                @click.stop="openFolder(w)"
                            >
                                <n-icon :component="FolderOpenOutline" :size="15" />
                            </button>
                            <button
                                v-if="w.locations.length"
                                type="button"
                                class="wgc-act-ico"
                                v-tip="'在文件视图中定位'"
                                aria-label="在文件视图中定位"
                                @click.stop="locateWorkInFiles(w)"
                            >
                                <n-icon :component="LocateOutline" :size="15" />
                            </button>
                        </div>
                    </div>
                </article>
            </div>

            <div
                v-if="items.length > renderLimit"
                ref="progressiveSentinel"
                class="wgc-sentinel"
                aria-hidden="true"
            />
            <div
                v-if="canLoadMore"
                ref="loadMoreSentinel"
                class="wgc-load-more"
                aria-hidden="true"
            >
                <span v-if="loadingMore" class="wgc-loading-more">正在加载更多作品…</span>
            </div>
        </template>

        <!-- 底部胶囊条显示**作品编码**：标题在右侧资料卡里已有，编码才是这条栏的唯一标识；
             演员页的同一浮层也传 workKey，两处一致。 -->
        <WorkDetailOverlay
            :show="detailVisible"
            :src="detailSrc"
            :name="detailItem?.workKey ?? ''"
            :index="detailIndex"
            :total="items.length"
            :zoom="zoomScale"
            :work="detailWork"
            :loading="detailLoading"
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
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { ipcRenderer } from 'electron';
import { NIcon } from 'naive-ui';
import { FilmOutline, FolderOpenOutline, LocateOutline, PlayOutline } from '@vicons/ionicons5';
import type { ActorGender, WorkDetailRow, WorkLocationRow } from '../../../shared/contracts';
import { fetchWorkDetail } from '@/api/library';
import EmptyState from '@/components/EmptyState.vue';
import WorkDetailOverlay from './WorkDetailOverlay.vue';
import WorkEditModals from './WorkEditModals.vue';
import { useBurstStep } from './useBurstStep';
import { useSharpLoader } from './useSharpLoader';
import { useWorkDetailSession } from './useWorkDetailSession';
import { useZoomScale } from './useZoomScale';
import { useGridCursor } from '@/hooks/useGridCursor';
import useNotify from '@/hooks/useNotify';
import { useProgressiveList } from '@/hooks/useProgressiveList';
import { previewUrl, thumbUrl } from '@/utils/thumb';
import { locateInFiles } from './locationTarget';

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
    items: WorkGridItem[];
    total?: number;
    loading?: boolean;
    loadingMore?: boolean;
    scrollHost?: HTMLElement | null;
    active?: boolean;
    hasFilter?: boolean;
    emptyTitle?: string;
    emptyDesc?: string;
}>(), {
    loading: false,
    loadingMore: false,
    scrollHost: null,
    active: true,
    hasFilter: false,
});

const emit = defineEmits<{
    'load-more': [];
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
const innerHostRef = ref<HTMLElement | null>(null);
const effectiveHost = computed<HTMLElement | null>(() => props.scrollHost ?? innerHostRef.value);

const itemsRef = computed(() => props.items);
const { limit: renderLimit, sentinel: progressiveSentinel, ensureIndex } = useProgressiveList(
    computed(() => props.items.length),
);
const visibleItems = computed(() => props.items.slice(0, renderLimit.value));

const canLoadMore = computed(
    () => props.total !== undefined
        && props.items.length < props.total
        && props.items.length >= renderLimit.value - 24,
);
const loadMoreSentinel = ref<HTMLElement | null>(null);
let loadMoreIo: IntersectionObserver | null = null;

onMounted(() => {
    loadMoreIo = new IntersectionObserver(
        (entries) => {
            if (!entries.some((e) => e.isIntersecting)) return;
            if (props.loading || props.loadingMore) return;
            if (props.total !== undefined && props.items.length < props.total) {
                emit('load-more');
            }
        },
        { rootMargin: '480px' },
    );
});

watch(loadMoreSentinel, (el) => {
    loadMoreIo?.disconnect();
    if (el) loadMoreIo?.observe(el);
});

onBeforeUnmount(() => {
    loadMoreIo?.disconnect();
    loadMoreIo = null;
});

// ── 网格键盘导航 ──────────────────────────────────────────────────────────
const detailOpen = ref(false);
const detailKey = ref('');
const detailIndex = computed(() =>
    detailKey.value ? props.items.findIndex((w) => w.workKey === detailKey.value) : -1,
);
const detailItem = computed<WorkGridItem | null>(() =>
    detailIndex.value >= 0 ? props.items[detailIndex.value] : null,
);
const detailVisible = computed(() => detailOpen.value && detailIndex.value >= 0);

const {
    cursorKey,
    focusCursor,
    revealCursor,
    setCursorKey,
} = useGridCursor({
    fileList: itemsRef,
    keyOf: (w) => w.workKey,
    imageBox: effectiveHost,
    itemSelector: '.wgc-card',
    edgeAlign: !props.scrollHost,
    isPreviewOpen: () => detailVisible.value || keysPaused.value,
    isActive: () => props.active,
    onConfirm: (w) => openDetailByItem(w),
    onPreview: (w) => openDetailByItem(w),
});

watch(cursorKey, (k) => emit('cursor-change', k));

// ── 作品详情浮层 ──────────────────────────────────────────────────────────
const { zoomScale, resetZoom, stepZoom } = useZoomScale();
const { bursting, burstChain, burstDir, stepSeq, noteStep, resetBurst } = useBurstStep();
let burstWorkDirty = false;
const {
    sharpKey,
    sharpSrc,
    schedule: scheduleSharp,
    cancel: cancelSharp,
    reset: resetSharp,
} = useSharpLoader(() => detailKey.value);

function scheduleSharpUpgrade(item: WorkGridItem) {
    scheduleSharp(item.workKey, previewUrl(item.coverPreview ?? undefined));
}

const detailSrc = computed(() => {
    const item = detailItem.value;
    if (!item) return '';
    if (item.coverPreview && sharpKey.value === item.workKey && sharpSrc.value) return sharpSrc.value;
    return thumbUrl(item.coverThumb ?? undefined);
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

watch(bursting, (b) => {
    if (b || !detailVisible.value) return;
    if (burstWorkDirty) {
        burstWorkDirty = false;
        void loadDetailByKey(detailKey.value);
    }
    const item = detailItem.value;
    if (item && sharpKey.value !== item.workKey) scheduleSharpUpgrade(item);
});

function openDetailByItem(w: WorkGridItem) {
    resetBurst();
    burstWorkDirty = false;
    detailKey.value = w.workKey;
    detailOpen.value = true;
    resetZoom();
    scheduleSharpUpgrade(w);
    void loadDetailByKey(w.workKey);
}

function openDetail(workKey: string) {
    const hit = props.items.find((w) => w.workKey === workKey);
    if (hit) openDetailByItem(hit);
}

function closeWorkDetail() {
    detailOpen.value = false;
    cancelSharp();
    resetBurst();
    burstWorkDirty = false;
}

watch(() => props.active, (on) => {
    if (!on) closeWorkDetail();
});

function stepDetail(delta: -1 | 1, holding = false) {
    const list = props.items;
    if (list.length <= 1 || detailIndex.value < 0) return;
    noteStep(delta, holding);
    const next = list[(detailIndex.value + delta + list.length) % list.length];
    detailKey.value = next.workKey;
    setCursorKey(next.workKey);
    resetZoom();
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
    const item = detailItem.value;
    const idx = detailIndex.value;
    closeWorkDetail();
    if (!item) return;
    if (idx >= 0) {
        ensureIndex(idx);
        await nextTick();
    }
    revealCursor(item.workKey);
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
        scope: '片库',
        notify,
        navigate: (target) => emit('locate-in-files', { workKey, path: target.path, focusKey: target.focusKey }),
    });
}

function locateLocationInFiles(loc: WorkLocationRow) {
    const workKey = detailItem.value?.workKey ?? detailWork.value?.workKey;
    if (!workKey) return;
    closeWorkDetail();
    emitLocateLocation(workKey, loc);
}

function onCoverClick(w: WorkGridItem) {
    focusCursor(w.workKey, { scroll: false });
    openDetailByItem(w);
}

// ── 卡片辅助操作 ──────────────────────────────────────────────────────────
function primaryLoc(w: WorkGridItem): WorkLocationRow | undefined {
    return w.locations.find((l) => l.online) ?? w.locations[0];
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

function onHostScroll() {
    if (!props.scrollHost && innerHostRef.value) {
        emit('scroll', innerHostRef.value.scrollTop);
    }
}

function scrollTo(y: number) {
    const host = effectiveHost.value;
    if (host) host.scrollTo(0, y);
}

function getScrollTop(): number {
    return effectiveHost.value?.scrollTop ?? 0;
}

defineExpose({
    scrollTo,
    getScrollTop,
    focusCursor,
    revealCursor,
    setCursorKey,
    openDetail,
    closeDetail: closeWorkDetail,
    isDetailOpen: () => detailVisible.value || actorEditor.value || metaEditor.value,
});
</script>

<style lang="less" scoped>
.wgc-scroll {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    scrollbar-gutter: stable;
    padding: var(--ff-sp-4) var(--ff-content-inset) var(--ff-sp-6);
    box-sizing: border-box;
}

.wgc-embedded {
    min-width: 0;
}

.wgc-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(360px, 1fr));
    gap: var(--ff-sp-3);
}

.wgc-empty {
    width: 100%;
    max-width: var(--ff-w-empty);
    margin: 48px auto;
}

.wgc-sentinel {
    height: 1px;
}

.wgc-load-more {
    display: flex;
    justify-content: center;
    padding: var(--ff-sp-4) 0 var(--ff-sp-2);
    min-height: 24px;
}

.wgc-loading-more {
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
}

.wgc-card {
    position: relative;
    overflow: hidden;
    display: flex;
    gap: var(--ff-sp-3);
    padding: var(--ff-sp-2);
    border-radius: var(--ff-r-card);
    background: var(--ff-panel);
    content-visibility: auto;
    contain-intrinsic-size: auto 160px;
    scroll-margin-block: var(--ff-sp-3);
    transition: opacity 0.12s ease, transform 160ms var(--ff-ease-move), box-shadow 160ms var(--ff-ease-move);

    &:hover {
        transform: translateY(-1px);
        box-shadow: var(--ff-shadow-1);
    }

    &[data-cursor] {
        transform: scale(1.012);
        z-index: 1;
        outline: 2px solid var(--ff-highlight);
        outline-offset: 2px;
        box-shadow: var(--ff-shadow-lift);

        .wgc-code-text {
            color: var(--ff-highlight);
        }
    }

    &::after {
        content: '';
        position: absolute;
        inset: 0;
        z-index: 2;
        border-radius: inherit;
        box-shadow: inset 0 0 0 1px var(--ff-card-outline);
        pointer-events: none;
        transition: box-shadow 160ms var(--ff-ease-move);
    }

    &:hover::after {
        box-shadow: inset 0 0 0 1px var(--ff-highlight-line);
    }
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
    flex: 0 0 156px;
    aspect-ratio: 16 / 10;
    padding: 0;
    border: 0;
    border-radius: var(--ff-r-ctl);
    overflow: hidden;
    background: var(--ff-raised);
    display: flex;
    align-items: center;
    justify-content: center;

    &.clickable {
        cursor: pointer;
    }

    &:focus-visible {
        outline: 2px solid var(--ff-highlight);
        outline-offset: 2px;
    }

    img {
        width: 100%;
        height: 100%;
        object-fit: cover;
        display: block;
    }
}

.wgc-cover-fallback {
    color: var(--ff-text-2);
    opacity: 0.6;
}

.wgc-date-badge {
    position: absolute;
    left: 6px;
    bottom: 6px;
    padding: 1px 6px;
    border-radius: var(--ff-r-pill);
    background: var(--ff-badge-bg);
    backdrop-filter: var(--ff-badge-blur);
    color: var(--ff-on-highlight);
    font-size: 10px;
    font-variant-numeric: tabular-nums;
}

.wgc-info {
    flex: 1 1 auto;
    min-width: 0;
    padding: 2px 4px 2px 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
}

.wgc-code-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
}

.wgc-code-text {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--ff-fs-title);
    font-weight: 600;
    line-height: 1.25;
    color: var(--ff-text-1);
}

.wgc-off-pill {
    flex-shrink: 0;
    padding: 1px 6px;
    border-radius: 999px;
    background: var(--ff-tag-bg);
    color: var(--ff-tag-text);
    font-size: 10px;
}

.wgc-title {
    margin: 0;
    font-size: var(--ff-fs-meta);
    font-weight: 400;
    line-height: 1.4;
    color: var(--ff-text-2);
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
}

.wgc-actors {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px;
}

.wgc-actor-chip {
    border: 0;
    padding: 1px 6px;
    border-radius: 999px;
    background: var(--ff-tag-bg);
    color: var(--ff-tag-text);
    font-family: var(--ff-font);
    font-size: 10px;
    line-height: 1.5;
    cursor: pointer;
    transition: background-color var(--ff-dur-hover) ease;

    &:hover {
        background: var(--ff-ctl-on);
    }
}

.wgc-actor-more {
    font-size: 10px;
    color: var(--ff-text-2);
}

.wgc-acts {
    margin-top: auto;
    display: flex;
    align-items: center;
    gap: 4px;
}

.wgc-act-ico {
    width: 28px;
    height: 28px;
    padding: 0;
    border: 0;
    border-radius: var(--ff-r-ctl);
    background: var(--ff-field);
    color: var(--ff-text-1);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: background-color 140ms var(--ff-ease-move), transform 140ms var(--ff-ease-enter);

    &:hover {
        background: var(--ff-ctl-on);
    }

    &:active {
        transform: scale(0.94);
    }
}

.wgc-sk-card {
    pointer-events: none;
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
    border-radius: 4px;
}

.wgc-sk-short {
    width: 66%;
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
