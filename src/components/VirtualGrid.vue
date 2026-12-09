<template>
    <div
        ref="innerHostRef"
        :class="externalScrollHost ? ['vg-embedded', hostClass] : ['vg-host', hostClass]"
        :style="hostStyle"
        v-bind="$attrs"
        @scroll.passive="onInnerScroll"
    >
        <div v-if="$slots.header" ref="headerRef" class="vg-header">
            <slot name="header" />
        </div>

        <div v-if="effectiveCount <= 0" ref="emptyMeasureRef" class="vg-empty-wrap">
            <slot name="empty" />
        </div>

        <div
            v-else
            ref="canvasRef"
            class="vg-canvas"
            :class="[gridClass, { 'is-fast-bg': isFastScrolling }]"
            :style="{
                height: `${metrics.totalHeight}px`,
                '--vg-cols': metrics.cols,
                '--vg-row-h': `${metrics.rowHeight}px`,
                '--vg-stride': `${metrics.rowStride}px`,
                '--vg-gap-x': `${gapX}px`,
            }"
        >
            <div
                v-for="row in renderedRows"
                :key="row.rowIndex"
                v-memo="[row, colWidth]"
                class="vg-row"
                :style="{
                    top: `${row.rowTop}px`,
                    height: `${metrics.rowHeight}px`,
                    gridTemplateColumns: `repeat(${metrics.cols}, minmax(0, 1fr))`,
                    columnGap: `${gapX}px`,
                }"
            >
                <template v-for="cell in row.cells" :key="cell.key">
                    <slot
                        v-if="cell.item !== undefined"
                        name="item"
                        :item="cell.item"
                        :index="cell.index"
                        :row-index="row.rowIndex"
                        :col-index="cell.colIndex"
                        :col-width="colWidth"
                        :lightweight="row.lightweight"
                    />
                    <slot
                        v-else
                        name="skeleton"
                        :index="cell.index"
                        :row-index="row.rowIndex"
                        :col-index="cell.colIndex"
                        :col-width="colWidth"
                    />
                </template>
            </div>
        </div>

        <slot name="overlay" />
    </div>
</template>

<script setup lang="ts" generic="T = unknown">
/**
 * 通用按行虚拟网格组件（无死节点池复用）。
 *
 * 性能与防闪屏纪律：
 * - 用户拖拽/滚轮走非取消式 rAF 合帧（每帧至多一次 Vue 更新，绝不因高频 scroll 事件丢帧或多次重排）；
 * - 行窗口（`renderWindow`）仅在跨行时变更，同行内 1px 滚动零 VDOM diff；
 * - 编程式定位（键盘/返回恢复）同步刷新窗口，保证 `await nextTick()` 当帧即可挂载目标节点；
 * - 行节点严禁设置 `overflow: hidden` 或 `transform` 独立层叠上下文，保证外圈焦点环零裁切。
 */
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch, type CSSProperties } from 'vue';
import {
    computeColWidth,
    computeGridCols,
    computeGridRowMetrics,
    computeScrollTargetForRow,
    rowTopOf,
    visibleRowRange,
    type VirtualRangePayload,
} from '@/utils/virtualGrid';

defineOptions({ inheritAttrs: false });

const props = withDefaults(defineProps<{
    items?: readonly T[];
    totalCount?: number;
    getItem?: (index: number) => T | undefined;
    getKey?: (item: T, index: number) => string;
    cols?: number;
    minColWidth?: number;
    maxCols?: number;
    rowHeight: number | ((ctx: { colWidth: number; cols: number }) => number);
    gapX?: number;
    gapY?: number;
    paddingTop?: number;
    paddingRight?: number;
    paddingBottom?: number;
    paddingLeft?: number;
    overscanRows?: number;
    /** 滞后卸载缓冲（默认在 overscan 基础上多保留 4 行，大幅减少来回拖拽时的 DOM 销毁/重建） */
    retainOverscanRows?: number;
    scrollMargin?: number;
    topInset?: number;
    bottomInset?: number;
    externalScrollHost?: HTMLElement | null;
    hostClass?: string | Record<string, boolean> | Array<string | Record<string, boolean>>;
    gridClass?: string;
    dataVersion?: number | string;
    fastScrollThreshold?: number;
    scrollIdleMs?: number;
    /** 极速拖拽时对新进入视口的已加载行传入 `lightweight=true`（保字延图），减速/停顿后无缝补全图片与按钮 */
    deferFastItems?: boolean;
}>(), {
    gapX: 12,
    gapY: 12,
    paddingTop: 16,
    paddingRight: 18,
    paddingBottom: 24,
    paddingLeft: 18,
    overscanRows: 6,
    retainOverscanRows: 10,
    scrollMargin: 0,
    topInset: 6,
    bottomInset: 6,
    externalScrollHost: null,
    fastScrollThreshold: 2200,
    scrollIdleMs: 60,
    deferFastItems: true,
});

const emit = defineEmits<{
    scroll: [scrollTop: number];
    'visible-range': [payload: VirtualRangePayload];
}>();

defineSlots<{
    header?: () => unknown;
    empty?: () => unknown;
    overlay?: () => unknown;
    item?: (props: { item: T; index: number; rowIndex: number; colIndex: number; colWidth: number; lightweight: boolean }) => unknown;
    skeleton?: (props: { index: number; rowIndex: number; colIndex: number; colWidth: number }) => unknown;
}>();

const innerHostRef = ref<HTMLElement | null>(null);
const headerRef = ref<HTMLElement | null>(null);
const canvasRef = ref<HTMLElement | null>(null);
const emptyMeasureRef = ref<HTMLElement | null>(null);

const scrollHost = computed<HTMLElement | null>(() => props.externalScrollHost ?? innerHostRef.value);

const hostStyle = computed<CSSProperties | undefined>(() => {
    if (props.externalScrollHost) return undefined;
    return {
        paddingTop: `${props.paddingTop}px`,
        paddingRight: `${props.paddingRight}px`,
        paddingBottom: `${props.paddingBottom}px`,
        paddingLeft: `${props.paddingLeft}px`,
    };
});

const contentWidth = ref(0);
const viewportHeight = ref(0);
const headerHeight = ref(0);
const scrollTop = ref(0);
const isFastScrolling = ref(false);

const effectiveCount = computed(() => {
    if (props.totalCount !== undefined) return Math.max(0, Math.floor(props.totalCount));
    return props.items?.length ?? 0;
});

const resolvedCols = computed(() =>
    computeGridCols(
        contentWidth.value,
        props.minColWidth ?? 360,
        props.gapX,
        props.cols,
        props.maxCols,
    ),
);

const colWidth = computed(() =>
    computeColWidth(contentWidth.value, resolvedCols.value, props.gapX),
);

const resolvedRowHeight = computed(() => {
    const h = typeof props.rowHeight === 'function'
        ? props.rowHeight({ colWidth: colWidth.value, cols: resolvedCols.value })
        : props.rowHeight;
    return Math.max(1, Math.round(Number.isFinite(h) ? h : 140));
});

const metrics = computed(() =>
    computeGridRowMetrics(effectiveCount.value, resolvedCols.value, resolvedRowHeight.value, props.gapY),
);

const effectiveScrollMargin = computed(() => {
    if (props.externalScrollHost) {
        return props.scrollMargin + headerHeight.value;
    }
    return props.paddingTop + headerHeight.value;
});

interface RenderWindowState {
    renderStartRow: number;
    renderEndRow: number;
    cols: number;
    count: number;
}

/** 仅在跨行或规模/列数变化时更新，避免行内 1px 滚动引发全表 VDOM 重算 */
const renderWindow = shallowRef<RenderWindowState>({
    renderStartRow: 0,
    renderEndRow: -1,
    cols: 1,
    count: 0,
});

/** 按列数缩放 overscan 行数，使 4/8/12 列宽屏下的总挂载卡片数与 2 列时同一量级，防止宽屏拖拽卡顿 */
const scaledOverscanRows = computed(() => {
    const cols = resolvedCols.value;
    return Math.max(2, Math.min(props.overscanRows, Math.ceil(18 / cols)));
});

const scaledRetainRows = computed(() => {
    const cols = resolvedCols.value;
    const base = scaledOverscanRows.value;
    return Math.max(base + 2, Math.min(props.retainOverscanRows, Math.ceil(28 / cols)));
});

function computeRangeNow() {
    return visibleRowRange(
        scrollTop.value,
        viewportHeight.value,
        metrics.value.totalRows,
        metrics.value.rowStride,
        scaledOverscanRows.value,
        effectiveScrollMargin.value,
        props.gapY,
        effectiveCount.value,
        metrics.value.cols,
    );
}

let lastEmittedKey = '';
function updateRenderWindowAndNotify(fast: boolean, forceEmit = false) {
    const r = computeRangeNow();
    const cur = renderWindow.value;
    const cols = metrics.value.cols;
    const count = effectiveCount.value;
    const totalRows = metrics.value.totalRows;
    const retain = scaledRetainRows.value;

    let nextStart = r.renderStartRow;
    let nextEnd = r.renderEndRow;
    // 滞后卸载：只要旧行仍在 retain 缓冲内且结构未变，仅向外扩张、不立即销毁，避免反复拖拽抖动重建 DOM
    if (
        cur.cols === cols
        && cur.count === count
        && cur.renderEndRow >= cur.renderStartRow
        && r.renderEndRow >= r.renderStartRow
        && totalRows > 0
    ) {
        const minKeep = Math.max(0, r.startRow - retain);
        const maxKeep = Math.min(totalRows - 1, (r.endRow >= r.startRow ? r.endRow : r.renderEndRow) + retain);
        if (cur.renderStartRow >= minKeep && cur.renderStartRow < nextStart) {
            nextStart = cur.renderStartRow;
        }
        if (cur.renderEndRow <= maxKeep && cur.renderEndRow > nextEnd) {
            nextEnd = cur.renderEndRow;
        }
    }

    if (
        cur.renderStartRow !== nextStart
        || cur.renderEndRow !== nextEnd
        || cur.cols !== cols
        || cur.count !== count
    ) {
        renderWindow.value = {
            renderStartRow: nextStart,
            renderEndRow: nextEnd,
            cols,
            count,
        };
    }

    const emitKey = `${r.startRow}:${r.endRow}:${r.renderStartRow}:${r.renderEndRow}:${r.startIndex}:${r.endIndex}:${cols}:${fast ? 1 : 0}:${props.dataVersion ?? ''}`;
    if (forceEmit || emitKey !== lastEmittedKey) {
        lastEmittedKey = emitKey;
        emit('visible-range', {
            ...r,
            cols,
            scrollTop: scrollTop.value,
            isFastScrolling: fast,
        });
    }
}

function readItemAt(index: number): T | undefined {
    if (props.getItem) return props.getItem(index);
    return props.items?.[index];
}

function keyForCell(item: T | undefined, index: number): string {
    if (item === undefined) return `__sk_${index}`;
    if (props.getKey) return props.getKey(item, index);
    return String(index);
}

interface RenderedCell<U> {
    index: number;
    colIndex: number;
    key: string;
    item: U | undefined;
}

interface RenderedRow<U> {
    rowIndex: number;
    rowTop: number;
    lightweight: boolean;
    cells: RenderedCell<U>[];
}

let rowCacheCols = 0;
let rowCacheStride = 0;
let rowCacheCount = 0;
let rowCache = new Map<number, RenderedRow<T>>();

const renderedRows = computed<RenderedRow<T>[]>(() => {
    void props.dataVersion;
    const w = renderWindow.value;
    if (w.renderEndRow < w.renderStartRow || w.count <= 0) {
        rowCache.clear();
        return [];
    }
    const cols = w.cols;
    const stride = metrics.value.rowStride;
    const count = w.count;
    if (rowCacheCols !== cols || rowCacheStride !== stride || rowCacheCount !== count) {
        rowCache.clear();
        rowCacheCols = cols;
        rowCacheStride = stride;
        rowCacheCount = count;
    }

    const fastNow = isFastScrolling.value && props.deferFastItems;
    const nextCache = new Map<number, RenderedRow<T>>();
    const out: RenderedRow<T>[] = [];
    for (let rowIndex = w.renderStartRow; rowIndex <= w.renderEndRow; rowIndex++) {
        const base = rowIndex * cols;
        const cached = rowCache.get(rowIndex);
        // 已挂载完整卡片的行在极速滚动期间保持原样（不降级不闪烁），仅新进入的行先出保字延图轻壳
        const lightweight = cached ? (cached.lightweight && fastNow) : fastNow;
        let sameAsCached = Boolean(cached && cached.lightweight === lightweight);
        const cells: RenderedCell<T>[] = [];
        for (let colIndex = 0; colIndex < cols; colIndex++) {
            const index = base + colIndex;
            if (index >= count) break;
            const item = readItemAt(index);
            const key = keyForCell(item, index);
            if (sameAsCached) {
                const prevCell = cached!.cells[colIndex];
                if (!prevCell || prevCell.item !== item || prevCell.key !== key) {
                    sameAsCached = false;
                }
            }
            cells.push({ index, colIndex, key, item });
        }
        if (sameAsCached && cached && cached.cells.length === cells.length) {
            nextCache.set(rowIndex, cached);
            out.push(cached);
        } else if (cells.length > 0) {
            const rowObj: RenderedRow<T> = {
                rowIndex,
                rowTop: rowTopOf(rowIndex, stride),
                lightweight,
                cells,
            };
            nextCache.set(rowIndex, rowObj);
            out.push(rowObj);
        }
    }
    rowCache = nextCache;
    return out;
});

// ── 尺寸观察与合帧滚动同步 ────────────────────────────────────────────────
let ro: ResizeObserver | null = null;
let scrollRaf = 0;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
let scrollingClassTimer: ReturnType<typeof setTimeout> | null = null;
let expectedScrollTop: number | null = null;
let lastSampleTop = 0;
let lastSampleTime = 0;
let emaVelocity = 0;

function clearIdleTimer() {
    if (idleTimer !== null) {
        clearTimeout(idleTimer);
        idleTimer = null;
    }
}

function clearScrollingClass() {
    if (scrollingClassTimer !== null) {
        clearTimeout(scrollingClassTimer);
        scrollingClassTimer = null;
    }
    scrollHost.value?.classList.remove('is-scrolling');
    boundExternalHost?.classList.remove('is-scrolling');
}

function markHostScrolling() {
    const host = scrollHost.value;
    if (!host) return;
    host.classList.add('is-scrolling');
    if (scrollingClassTimer !== null) clearTimeout(scrollingClassTimer);
    scrollingClassTimer = setTimeout(() => {
        scrollingClassTimer = null;
        scrollHost.value?.classList.remove('is-scrolling');
    }, 110);
}

function cancelScrollRaf() {
    if (scrollRaf) {
        cancelAnimationFrame(scrollRaf);
        scrollRaf = 0;
    }
}

function measureNow() {
    const host = scrollHost.value;
    if (host) {
        viewportHeight.value = host.clientHeight;
        if (props.externalScrollHost) {
            const embedded = innerHostRef.value;
            contentWidth.value = canvasRef.value?.clientWidth
                || emptyMeasureRef.value?.clientWidth
                || embedded?.clientWidth
                || host.clientWidth;
        } else {
            const avail = host.clientWidth - props.paddingLeft - props.paddingRight;
            contentWidth.value = Math.max(0, canvasRef.value?.clientWidth || avail);
        }
    }
    headerHeight.value = headerRef.value?.offsetHeight ?? 0;
}

function syncScrollNow(fast = false, forceEmit = false) {
    const host = scrollHost.value;
    const top = host?.scrollTop ?? 0;
    scrollTop.value = top;
    isFastScrolling.value = fast;
    if (!fast) emaVelocity = 0;
    lastSampleTop = top;
    lastSampleTime = performance.now();
    updateRenderWindowAndNotify(fast, forceEmit);
}

function flushHostScroll() {
    scrollRaf = 0;
    const host = scrollHost.value;
    if (!host) return;
    const top = host.scrollTop;
    const now = performance.now();
    const dt = now - lastSampleTime;
    const dist = Math.abs(top - lastSampleTop);
    if (lastSampleTime > 0 && dt > 0 && dt < 160) {
        const instV = (dist / dt) * 1000;
        emaVelocity = emaVelocity === 0 ? instV : emaVelocity * 0.45 + instV * 0.55;
    } else {
        // 起手首帧即跨越大半屏以上时直接进轻量壳，避免首帧误挂图片再被甩出造成闪烁
        emaVelocity = dist > viewportHeight.value * 0.65 ? props.fastScrollThreshold + 1 : 0;
    }
    lastSampleTop = top;
    lastSampleTime = now;

    // 迟滞施密特阈值：冲过 fastScrollThreshold 才进轻量模式，降到约 40% 阈值以下或停顿才恢复完整卡片，消除边界震荡
    const enterThreshold = props.fastScrollThreshold;
    const exitThreshold = Math.round(props.fastScrollThreshold * 0.4);
    const fast = isFastScrolling.value
        ? emaVelocity >= exitThreshold
        : emaVelocity > enterThreshold;

    scrollTop.value = top;
    isFastScrolling.value = fast;
    updateRenderWindowAndNotify(fast);
}

function handleHostScroll() {
    const host = scrollHost.value;
    if (!host) return;
    const top = host.scrollTop;
    emit('scroll', top);

    if (expectedScrollTop !== null && Math.abs(top - expectedScrollTop) < 2) {
        expectedScrollTop = null;
        return;
    }
    expectedScrollTop = null;
    markHostScrolling();

    // 若本次拖拽已跳出当前已挂载窗口，立刻同步补帧（消除等待下一帧 rAF 造成的露黑闪烁）；
    // 仍在缓冲区内的小幅滑动走非取消式 rAF 合帧，保持零多余重排。
    const curWin = renderWindow.value;
    const rawRange = visibleRowRange(
        top,
        viewportHeight.value,
        metrics.value.totalRows,
        metrics.value.rowStride,
        0,
        effectiveScrollMargin.value,
        props.gapY,
        effectiveCount.value,
        metrics.value.cols,
    );
    const escapedMounted = curWin.renderEndRow >= curWin.renderStartRow
        && rawRange.endRow >= rawRange.startRow
        && (rawRange.startRow < curWin.renderStartRow + 1 || rawRange.endRow > curWin.renderEndRow - 1);

    if (escapedMounted) {
        cancelScrollRaf();
        flushHostScroll();
    } else if (!scrollRaf) {
        scrollRaf = requestAnimationFrame(flushHostScroll);
    }

    clearIdleTimer();
    idleTimer = setTimeout(() => {
        idleTimer = null;
        emaVelocity = 0;
        if (isFastScrolling.value || Math.abs(scrollTop.value - host.scrollTop) >= 0.5) {
            scrollTop.value = host.scrollTop;
            isFastScrolling.value = false;
            updateRenderWindowAndNotify(false, true);
        }
    }, props.scrollIdleMs);
}

function onInnerScroll() {
    if (props.externalScrollHost) return;
    handleHostScroll();
}

let boundExternalHost: HTMLElement | null = null;
function bindObservers() {
    ro?.disconnect();
    ro = new ResizeObserver(() => {
        measureNow();
        updateRenderWindowAndNotify(false, true);
    });
    if (innerHostRef.value) ro.observe(innerHostRef.value);
    if (headerRef.value) ro.observe(headerRef.value);
    if (canvasRef.value) ro.observe(canvasRef.value);
    if (props.externalScrollHost) ro.observe(props.externalScrollHost);

    if (boundExternalHost) {
        boundExternalHost.classList.remove('is-scrolling');
        boundExternalHost.removeEventListener('scroll', handleHostScroll);
        boundExternalHost = null;
    }
    if (props.externalScrollHost) {
        boundExternalHost = props.externalScrollHost;
        boundExternalHost.addEventListener('scroll', handleHostScroll, { passive: true });
    }
    measureNow();
    syncScrollNow(false, true);
}

onMounted(() => {
    bindObservers();
});

watch(
    () => [props.externalScrollHost, effectiveCount.value > 0] as const,
    () => {
        bindObservers();
    },
    { flush: 'post' },
);

watch(
    () => [
        effectiveCount.value,
        metrics.value.cols,
        metrics.value.rowHeight,
        metrics.value.gapY,
        props.scrollMargin,
        props.dataVersion,
    ] as const,
    () => {
        updateRenderWindowAndNotify(false, true);
    },
    { flush: 'post' },
);

onBeforeUnmount(() => {
    clearIdleTimer();
    clearScrollingClass();
    cancelScrollRaf();
    ro?.disconnect();
    ro = null;
    if (boundExternalHost) {
        boundExternalHost.removeEventListener('scroll', handleHostScroll);
        boundExternalHost = null;
    }
});

// ── 外部控制 API ──────────────────────────────────────────────────────────
const prefersReducedMotion = () =>
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;

function scrollTo(y: number, opts?: { smooth?: boolean }) {
    const host = scrollHost.value;
    if (!host) return;
    const target = Math.max(0, y);
    if (opts?.smooth && !prefersReducedMotion()) {
        host.scrollTo({ top: target, behavior: 'smooth' });
        return;
    }
    cancelScrollRaf();
    host.scrollTop = target;
    expectedScrollTop = host.scrollTop;
    syncScrollNow(false, true);
}

function scrollToRow(
    rowIndex: number,
    opts?: { align?: 'nearest' | 'center' | 'start' | 'end'; smooth?: boolean; edgeAlign?: boolean },
) {
    const host = scrollHost.value;
    if (!host) return;
    const m = metrics.value;
    if (m.totalRows <= 0) return;
    const target = computeScrollTargetForRow(rowIndex, {
        scrollTop: host.scrollTop,
        viewportHeight: host.clientHeight,
        rowHeight: m.rowHeight,
        gapY: m.gapY,
        totalRows: m.totalRows,
        scrollHeight: host.scrollHeight,
        scrollMargin: effectiveScrollMargin.value,
        topInset: props.topInset,
        bottomInset: props.bottomInset,
        align: opts?.align ?? 'nearest',
        edgeAlign: opts?.edgeAlign ?? false,
    });
    if (Math.abs(target - host.scrollTop) < 0.5) return;
    scrollTo(target, { smooth: opts?.smooth });
}

function scrollToIndex(
    index: number,
    opts?: { align?: 'nearest' | 'center' | 'start' | 'end'; smooth?: boolean; edgeAlign?: boolean },
) {
    if (index < 0 || effectiveCount.value <= 0) return;
    const clamped = Math.min(effectiveCount.value - 1, index);
    const rowIndex = Math.floor(clamped / metrics.value.cols);
    scrollToRow(rowIndex, opts);
}

function getScrollTop(): number {
    return scrollHost.value?.scrollTop ?? 0;
}

function getCols(): number {
    return metrics.value.cols;
}

function getHostEl(): HTMLElement | null {
    return scrollHost.value;
}

function getFirstVisibleIndex(): number {
    if (effectiveCount.value <= 0) return -1;
    const r = computeRangeNow();
    return Math.min(effectiveCount.value - 1, r.startRow * metrics.value.cols);
}

function syncMeasure() {
    measureNow();
    syncScrollNow(false, true);
}

defineExpose({
    scrollTo,
    scrollToRow,
    scrollToIndex,
    getScrollTop,
    getCols,
    getHostEl,
    getFirstVisibleIndex,
    syncMeasure,
});
</script>

<style lang="less" scoped>
.vg-host {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    overflow-x: hidden;
    scrollbar-gutter: stable;
    overscroll-behavior-y: contain;
    overflow-anchor: none;
    box-sizing: border-box;
    position: relative;
}

.vg-embedded {
    min-width: 0;
    position: relative;
}

.vg-header {
    display: flow-root;
}

.vg-empty-wrap {
    width: 100%;
    min-width: 0;
}

.vg-canvas {
    position: relative;
    width: 100%;
    min-width: 0;
    contain: layout style;
    overflow-anchor: none;

    /* 极速甩动超过主线程挂载步幅时，由 GPU 合成器直接铺出等距卡位剪影，消除底色露黑闪屏 */
    &.is-fast-bg {
        background-color: color-mix(in srgb, var(--ff-panel) 62%, var(--ff-canvas));
        background-image:
            linear-gradient(
                to bottom,
                transparent 0,
                transparent var(--vg-row-h),
                var(--ff-canvas) var(--vg-row-h),
                var(--ff-canvas) var(--vg-stride)
            ),
            linear-gradient(
                to right,
                transparent calc(100% - var(--vg-gap-x)),
                var(--ff-canvas) calc(100% - var(--vg-gap-x))
            );
        background-size: 100% var(--vg-stride), calc((100% + var(--vg-gap-x)) / var(--vg-cols)) 100%;
        background-repeat: repeat-y, repeat-x;
    }
}

/* 绝不加 overflow: hidden 或 transform，防止焦点环 3px+2px 与 scale(1.012) 被裁切或被下层行遮盖；layout style 隔离单行重排 */
.vg-row {
    position: absolute;
    left: 0;
    right: 0;
    display: grid;
    align-items: stretch;
    contain: layout style;
}
</style>
