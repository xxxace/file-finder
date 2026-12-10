<template>
    <div
        ref="innerHostRef"
        :class="externalScrollHost ? ['vg-embedded', hostClass] : ['vg-host', hostClass, { 'is-snap': snapRows }]"
        :style="hostStyle"
        v-bind="$attrs"
        @scroll.passive="onInnerScroll"
        @scrollend.passive="onInnerScrollEnd"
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
            :class="[gridClass, { 'is-fast-bg': isFastScrolling && !isFullyMounted }]"
            :style="{
                height: `${scrollScale.canvasHeight}px`,
                '--vg-cols': metrics.cols,
                '--vg-row-h': `${metrics.rowHeight}px`,
                '--vg-stride': `${metrics.rowStride}px`,
                '--vg-gap-x': `${gapX}px`,
            }"
        >
            <div ref="stageRef" class="vg-rows-stage" :style="stageStyle">
                <div
                    v-for="slot in renderedSlots"
                    :key="slot.slotKey"
                    v-memo="[slot, colWidth, slotVersion]"
                    v-show="slot.rowIndex >= 0"
                    class="vg-row"
                    :style="slot.rowIndex >= 0 ? {
                        top: `${slot.rowTop}px`,
                        height: `${metrics.rowHeight}px`,
                        gridTemplateColumns: `repeat(${metrics.cols}, minmax(0, 1fr))`,
                        columnGap: `${gapX}px`,
                    } : undefined"
                >
                    <template v-for="cell in slot.cells" :key="cell.key">
                        <slot
                            v-if="cell.item !== undefined"
                            name="item"
                            :item="cell.item"
                            :index="cell.index"
                            :row-index="slot.rowIndex"
                            :col-index="cell.colIndex"
                            :col-width="colWidth"
                            :lightweight="slot.lightweight"
                        />
                        <slot
                            v-else
                            name="skeleton"
                            :index="cell.index"
                            :row-index="slot.rowIndex"
                            :col-index="cell.colIndex"
                            :col-width="colWidth"
                        />
                    </template>
                </div>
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
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch, type CSSProperties } from 'vue';
import {
    computeColWidth,
    computeGridCols,
    computeGridRowMetrics,
    computeScaleAnchorRow,
    computeScrollScale,
    computeScrollTargetForRow,
    logicalToPhysicalScrollTop,
    physicalToLogicalScrollTop,
    rowTopOf,
    visibleRowRange,
    type GridLayoutChangePayload,
    type GridLayoutSnapshot,
    type ScrollAlign,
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
    /** 仅驱动行级 v-memo 重算（用于父组件交互状态变化如 editing/picking，不触发 visible-range 与滚动刷新） */
    slotVersion?: number | string;
    fastScrollThreshold?: number;
    scrollIdleMs?: number;
    /** 极速拖拽时对新进入视口的已加载行传入 `lightweight=true`（保字延图），减速/停顿后无缝补全图片与按钮 */
    deferFastItems?: boolean;
    /**
     * 行级滚动吸附：把翻页动画交给浏览器的合成器（scroll-snap），主线程零参与。
     * 这是"原生级丝滑"的唯一来源 —— JS 逐帧推 scrollTop 永远在主线程，主线程忙一帧就慢半拍。
     * ⚠️ 只对**内嵌**滚动宿主（本组件自己就是滚动容器）有效；外部宿主由调用方自己加 snap 样式。
     */
    snapRows?: boolean;
}>(), {
    gapX: 12,
    gapY: 12,
    paddingTop: 16,
    paddingRight: 18,
    paddingBottom: 24,
    paddingLeft: 18,
    overscanRows: 8,
    retainOverscanRows: 10,
    scrollMargin: 0,
    topInset: 6,
    bottomInset: 6,
    externalScrollHost: null,
    fastScrollThreshold: 5200,
    scrollIdleMs: 90,
    deferFastItems: true,
    snapRows: false,
});

const emit = defineEmits<{
    scroll: [scrollTop: number];
    'visible-range': [payload: VirtualRangePayload];
    /**
     * 滚动宿主的**尺寸**变了：窗口缩放 / 侧栏折叠 / 筛选栏展开。
     * 它不产生"数据变了"或"滚动变了"的事件，却会让卡片相对视口整体位移
     * （列数重排、行高按比例缩放、光标行被回收）⇒ 上层在这里把光标带回视口。
     * 附带缩放前后的几何快照，供上层计算视口比例锚点（`measureNow` 会先覆盖旧值）。
     */
    'layout-change': [payload?: GridLayoutChangePayload];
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
const stageRef = ref<HTMLElement | null>(null);
const emptyMeasureRef = ref<HTMLElement | null>(null);

const scrollHost = computed<HTMLElement | null>(() => props.externalScrollHost ?? innerHostRef.value);

/** 吸附模式：仅内嵌滚动宿主可用（外部宿主的 snap 样式由调用方自己加） */
const snapMode = computed(() => props.snapRows === true && !props.externalScrollHost);

/**
 * 所有行都已挂载（没有"还没渲染的空位"）。
 * ⚠️ 这种时候绝不能挂 `is-fast-bg`：它存在的唯一目的是给**尚未挂载的行**垫出卡位剪影，
 * 防止快速滚动时露底色；全挂载时根本没有空位，挂上去只是让整块画布（几万 px）换一次
 * 双层渐变背景再重绘一次 —— 这正是"快速滚一下、画面灰一下又复原"的那一笔。
 * 38 张卡（6 列 7 行）在任何滚动位置都满足这个条件。
 */
const isFullyMounted = computed(() => {
    const w = renderWindow.value;
    return w.count > 0 && w.renderStartRow <= 0 && w.renderEndRow >= metrics.value.totalRows - 1;
});

const hostStyle = computed<CSSProperties | undefined>(() => {
    if (props.externalScrollHost) return undefined;
    return {
        paddingTop: `${props.paddingTop}px`,
        paddingRight: `${props.paddingRight}px`,
        paddingBottom: `${props.paddingBottom}px`,
        paddingLeft: `${props.paddingLeft}px`,
        // 吸附点要对齐到网格行顶（行顶在 padding 之内），否则每次会多吸掉 paddingTop 那一截
        '--vg-snap-pad': `${props.paddingTop}px`,
    } as CSSProperties;
});

const contentWidth = ref(0);
const viewportHeight = ref(0);
const headerHeight = ref(0);
const scrollTop = ref(0);
const physicalScrollTop = ref(0);
const isFastScrolling = ref(false);
const scaleAnchorRow = ref(0);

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

const scrollScale = computed(() =>
    computeScrollScale(metrics.value.totalHeight, viewportHeight.value),
);

const stageStyle = computed<CSSProperties | undefined>(() => {
    const scale = scrollScale.value;
    if (!scale.isScaled) return undefined;
    const margin = effectiveScrollMargin.value;
    const physLocal = Math.max(0, physicalScrollTop.value - margin);
    const logLocal = Math.max(0, scrollTop.value - margin);
    const anchorTop = rowTopOf(scaleAnchorRow.value, metrics.value.rowStride);
    const shiftY = physLocal - (logLocal - anchorTop);
    return { transform: `translate3d(0, ${shiftY}px, 0)` };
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
    const byCards = Math.ceil(18 / cols);
    // ⚠️ 缓冲不能只按"每侧 18 张卡"算：视口行数随窗口高度变化（5~10 行都有），
    // 固定 3 行在 10 行视口下只等于 30% 屏，一次甩动就跨出去、露底靠 is-fast-bg 兜。
    // 所以再取一个"至少半屏"的下限 —— 甩半屏之内不需要补帧。
    const viewportRows = Math.ceil(viewportHeight.value / Math.max(1, metrics.value.rowStride));
    const byViewport = Math.ceil(viewportRows / 2);
    return Math.max(2, Math.min(props.overscanRows, Math.max(byCards, byViewport)));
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
    // 滞后卸载：保留 retain 缓冲防来回抖动，且滑出 retain 后按 minKeep/maxKeep 逐行渐进回收，
    // 绝不跳崖一次性卸载 (retain - overscan + 1) 行（否则每按 ~10 下出现一次周期性卡顿/GC 抖动）。
    if (
        cur.cols === cols
        && cur.count === count
        && cur.renderEndRow >= cur.renderStartRow
        && r.renderEndRow >= r.renderStartRow
        && totalRows > 0
    ) {
        const minKeep = Math.max(0, r.startRow - retain);
        const maxKeep = Math.min(totalRows - 1, (r.endRow >= r.startRow ? r.endRow : r.renderEndRow) + retain);
        if (cur.renderStartRow < nextStart) {
            nextStart = cur.renderStartRow >= minKeep ? cur.renderStartRow : Math.min(nextStart, minKeep);
        }
        if (cur.renderEndRow > nextEnd) {
            nextEnd = cur.renderEndRow <= maxKeep ? cur.renderEndRow : Math.max(nextEnd, maxKeep);
        }
    }

    if (
        cur.renderStartRow !== nextStart
        || cur.renderEndRow !== nextEnd
        || cur.cols !== cols
        || cur.count !== count
    ) {
        if (scrollScale.value.isScaled) {
            const nextAnchor = computeScaleAnchorRow(
                nextStart,
                metrics.value.rowStride,
                scaleAnchorRow.value,
                true,
            );
            if (nextAnchor !== scaleAnchorRow.value) {
                scaleAnchorRow.value = nextAnchor;
            }
        } else if (scaleAnchorRow.value !== 0) {
            scaleAnchorRow.value = 0;
        }
        renderWindow.value = {
            renderStartRow: nextStart,
            renderEndRow: nextEnd,
            cols,
            count,
        };
    }

    const emitKey = `${r.startRow}:${r.endRow}:${r.renderStartRow}:${r.renderEndRow}:${nextStart}:${nextEnd}:${r.startIndex}:${r.endIndex}:${cols}:${fast ? 1 : 0}:${props.dataVersion ?? ''}`;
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

interface PooledRowSlot<U> {
    slotKey: number;
    rowIndex: number;
    rowTop: number;
    lightweight: boolean;
    cells: RenderedCell<U>[];
}

const EMPTY_CELLS: RenderedCell<never>[] = [];
const parkedSlots: PooledRowSlot<never>[] = [];
function getParkedSlot(slotKey: number): PooledRowSlot<T> {
    let parked = parkedSlots[slotKey];
    if (!parked) {
        parked = {
            slotKey,
            rowIndex: -1,
            rowTop: 0,
            lightweight: false,
            cells: EMPTY_CELLS,
        };
        parkedSlots[slotKey] = parked;
    }
    return parked as PooledRowSlot<T>;
}

let rowCacheCols = 0;
let rowCacheStride = 0;
let rowCacheAnchor = 0;
let rowPoolSize = 0;
let prevSlots: PooledRowSlot<T>[] = [];

/**
 * 固定行槽位池（Zero DOM-Churn）：
 * - 稳态滚动时槽位总数与配列顺序恒定，Vue 不做任何 `createElement / removeChild / insertBefore`；
 * - 对仍在窗口内的槽位，先原地比对 `item / key` 引用再决定是否新建，命中率 >90% 且零多余堆分配。
 */
const renderedSlots = computed<PooledRowSlot<T>[]>(() => {
    void props.dataVersion;
    const w = renderWindow.value;
    const totalRows = metrics.value.totalRows;
    if (w.renderEndRow < w.renderStartRow || w.count <= 0 || totalRows <= 0) {
        rowPoolSize = 0;
        prevSlots = [];
        return [];
    }

    const cols = w.cols;
    const stride = metrics.value.rowStride;
    const count = w.count;
    const anchorRow = scrollScale.value.isScaled ? scaleAnchorRow.value : 0;
    const anchorTop = rowTopOf(anchorRow, stride);
    if (rowCacheCols !== cols || rowCacheStride !== stride || rowCacheAnchor !== anchorRow) {
        prevSlots = [];
        rowPoolSize = 0;
        rowCacheCols = cols;
        rowCacheStride = stride;
        rowCacheAnchor = anchorRow;
    }

    const activeSpan = w.renderEndRow - w.renderStartRow + 1;
    const vh = viewportHeight.value || 900;
    const viewportRows = Math.max(1, Math.ceil(vh / Math.max(1, stride)));
    const desiredBase = Math.min(totalRows, Math.max(8, viewportRows + scaledRetainRows.value * 2 + 2));
    const nextPoolSize = Math.min(
        totalRows,
        Math.max(activeSpan, desiredBase, Math.min(totalRows, rowPoolSize)),
    );
    rowPoolSize = nextPoolSize;

    const out: PooledRowSlot<T>[] = new Array(nextPoolSize);
    for (let s = 0; s < nextPoolSize; s++) {
        out[s] = getParkedSlot(s);
    }

    const fastNow = isFastScrolling.value && props.deferFastItems;
    for (let rowIndex = w.renderStartRow; rowIndex <= w.renderEndRow; rowIndex++) {
        const s = rowIndex % nextPoolSize;
        const base = rowIndex * cols;
        const expectedCells = Math.min(cols, count - base);
        if (expectedCells <= 0) continue;

        const prev = prevSlots[s];
        const sameRowPrev = prev && prev.rowIndex === rowIndex ? prev : undefined;
        // 已挂载完整卡片的行在极速滚动期间保持原样（不降级不闪烁），仅新进入的行先出保字延图轻壳
        const lightweight = sameRowPrev ? (sameRowPrev.lightweight && fastNow) : fastNow;
        const rowTop = rowTopOf(rowIndex, stride) - anchorTop;

        let reused = Boolean(
            sameRowPrev
            && sameRowPrev.rowTop === rowTop
            && sameRowPrev.lightweight === lightweight
            && sameRowPrev.cells.length === expectedCells,
        );
        if (reused) {
            for (let colIndex = 0; colIndex < expectedCells; colIndex++) {
                const index = base + colIndex;
                const item = readItemAt(index);
                const key = keyForCell(item, index);
                const prevCell = sameRowPrev!.cells[colIndex]!;
                if (prevCell.item !== item || prevCell.key !== key) {
                    reused = false;
                    break;
                }
            }
        }

        if (reused) {
            out[s] = sameRowPrev!;
        } else {
            const cells: RenderedCell<T>[] = new Array(expectedCells);
            for (let colIndex = 0; colIndex < expectedCells; colIndex++) {
                const index = base + colIndex;
                const item = readItemAt(index);
                const key = keyForCell(item, index);
                cells[colIndex] = { index, colIndex, key, item };
            }
            out[s] = {
                slotKey: s,
                rowIndex,
                rowTop,
                lightweight,
                cells,
            };
        }
    }

    prevSlots = out;
    return out;
});

// ── 尺寸观察与合帧滚动同步 ────────────────────────────────────────────────
let ro: ResizeObserver | null = null;
let scrollRaf = 0;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
/** 只由 `window.setTimeout` 赋值（返回 number）；写成 `ReturnType<typeof setTimeout>`
 *  在装了 @types/node 的工程里会解析成 `Timeout`，与 number 互不兼容。 */
let scrollingClassTimer: number | null = null;
const SUPPORTS_SCROLLEND = typeof window !== 'undefined' && 'onscrollend' in window;
let pendingSelfWrite: { targetPhysical: number; maxPhysical: number; writtenAt: number } | null = null;
let lastSampleTop = 0;
let lastSampleTime = 0;
let emaVelocity = 0;

// 自控平滑滚动状态（见 startSmoothScroll）：smoothActive 期间 handleHostScroll 直接放过，
// 不跑任何窗口计算 —— 目标区域已在 scrollToRow 里预挂载。
let smoothRaf = 0;
let smoothActive = false;
let smoothLastWritten = -1;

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
    innerHostRef.value?.classList.remove('is-scrolling');
    scrollHost.value?.classList.remove('is-scrolling');
    boundExternalHost?.classList.remove('is-scrolling');
}

/**
 * 标记"正在滚动"。
 * ⚠️ 这里**不设定时器**（2026-12-09）：原来每帧 clearTimeout + setTimeout 各一次，
 * 加上 idleTimer 就是每帧 4 次定时器 API —— 一次手势下来几百次分配，全落在动画帧里。
 * 现在只做幂等的 class 加，撤 class 统一交给"滚动静默"那条定时器（见 handleHostScroll 的 idleTimer）。
 */
function markHostScrolling() {
    const inner = innerHostRef.value;
    if (inner && !inner.classList.contains('is-scrolling')) inner.classList.add('is-scrolling');
    const host = scrollHost.value;
    if (host && host !== inner && !host.classList.contains('is-scrolling')) host.classList.add('is-scrolling');
    if (boundExternalHost && boundExternalHost !== host && !boundExternalHost.classList.contains('is-scrolling')) {
        boundExternalHost.classList.add('is-scrolling');
    }
}

/** 给"非滚动事件驱动"的路径（自控平滑动画收尾）留一个显式的撤 class 定时器 */
function scheduleClearScrolling() {
    if (scrollingClassTimer !== null) clearTimeout(scrollingClassTimer);
    scrollingClassTimer = window.setTimeout(() => {
        scrollingClassTimer = null;
        clearScrollingClass();
    }, 110);
}

function cancelScrollRaf() {
    if (scrollRaf) {
        cancelAnimationFrame(scrollRaf);
        scrollRaf = 0;
    }
}

function measureNow(entries?: ResizeObserverEntry[]) {
    const host = scrollHost.value;
    const embedded = innerHostRef.value;
    const header = headerRef.value;
    let nextViewportH = viewportHeight.value;
    let nextContentW = contentWidth.value;
    let nextHeaderH = headerHeight.value;

    let gotViewportFromRo = false;
    let gotWidthFromRo = false;
    let gotHeaderFromRo = false;

    if (entries && entries.length > 0) {
        for (const entry of entries) {
            if (host && entry.target === host) {
                // ⚠️ 必须读 host.clientHeight（含 paddingTop/Bottom 的滚动视口高），
                // 不能用 contentRect.height（它会扣掉容器上下内边距，导致视口高度少算 40px）。
                nextViewportH = host.clientHeight;
                gotViewportFromRo = true;
                if (!props.externalScrollHost) {
                    nextContentW = Math.max(0, entry.contentRect.width);
                    gotWidthFromRo = true;
                }
            } else if (props.externalScrollHost && embedded && entry.target === embedded) {
                nextContentW = Math.max(0, entry.contentRect.width);
                gotWidthFromRo = true;
            }
            if (header && entry.target === header) {
                const boxH = entry.borderBoxSize?.[0]?.blockSize;
                nextHeaderH = Math.round(boxH ?? entry.contentRect.height);
                gotHeaderFromRo = true;
            }
        }
    }

    if (host) {
        if (!gotViewportFromRo) {
            nextViewportH = host.clientHeight;
        }
        if (!gotWidthFromRo) {
            if (props.externalScrollHost) {
                nextContentW = canvasRef.value?.clientWidth
                    || emptyMeasureRef.value?.clientWidth
                    || embedded?.clientWidth
                    || host.clientWidth;
            } else {
                const avail = host.clientWidth - props.paddingLeft - props.paddingRight;
                nextContentW = Math.max(0, canvasRef.value?.clientWidth || avail);
            }
        }
    }
    if (!gotHeaderFromRo) {
        nextHeaderH = header?.offsetHeight ?? 0;
    }

    viewportHeight.value = nextViewportH;
    contentWidth.value = nextContentW;
    headerHeight.value = nextHeaderH;
}

function readLogicalScrollTop(host: HTMLElement | null): number {
    if (!host) return 0;
    const raw = host.scrollTop;
    return physicalToLogicalScrollTop(raw, effectiveScrollMargin.value, scrollScale.value);
}

function applySyncedScroll(raw: number, top: number, fast = false, forceEmit = false) {
    physicalScrollTop.value = raw;
    scrollTop.value = top;
    isFastScrolling.value = fast;
    if (!fast) emaVelocity = 0;
    lastSampleTop = top;
    lastSampleTime = performance.now();
    updateRenderWindowAndNotify(fast, forceEmit);
}

function syncScrollNow(fast = false, forceEmit = false) {
    const host = scrollHost.value;
    const raw = host?.scrollTop ?? 0;
    const top = physicalToLogicalScrollTop(raw, effectiveScrollMargin.value, scrollScale.value);
    applySyncedScroll(raw, top, fast, forceEmit);
}

function settleHostScroll() {
    clearIdleTimer();
    pendingSelfWrite = null;
    emaVelocity = 0;
    clearScrollingClass();
    const host = scrollHost.value;
    if (!host) return;
    const raw = host.scrollTop;
    const top = physicalToLogicalScrollTop(raw, effectiveScrollMargin.value, scrollScale.value);
    if (isFastScrolling.value || Math.abs(scrollTop.value - top) >= 0.5 || Math.abs(physicalScrollTop.value - raw) >= 0.5) {
        physicalScrollTop.value = raw;
        scrollTop.value = top;
        isFastScrolling.value = false;
        updateRenderWindowAndNotify(false, true);
    }
}

function armIdleFallbackTimer() {
    clearIdleTimer();
    const delay = SUPPORTS_SCROLLEND ? Math.max(props.scrollIdleMs, 140) : props.scrollIdleMs;
    idleTimer = setTimeout(() => {
        idleTimer = null;
        settleHostScroll();
    }, delay);
}

function flushHostScroll(emitScroll = true) {
    scrollRaf = 0;
    const host = scrollHost.value;
    if (!host) return;
    const raw = host.scrollTop;
    const top = physicalToLogicalScrollTop(raw, effectiveScrollMargin.value, scrollScale.value);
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
    // ⚠️ 吸附模式下**永远不降级**：位移由合成器完成，主线程没有压力，测出来的"瞬时速度"
    // 只是浏览器动画的速率，不代表需要降级。放它进来会误触发 is-fast-bg 条纹底与
    // lightweight 骨架 —— 刚修掉的"发灰 + 骨架闪"就会原地复活。
    const fast = snapMode.value
        ? false
        : (isFastScrolling.value ? emaVelocity >= exitThreshold : emaVelocity > enterThreshold);

    physicalScrollTop.value = raw;
    scrollTop.value = top;
    isFastScrolling.value = fast;
    updateRenderWindowAndNotify(fast);
    if (emitScroll) emit('scroll', top);
    armIdleFallbackTimer();
}

function handleHostScroll() {
    const host = scrollHost.value;
    if (!host) return;
    const rawTop = host.scrollTop;

    if (smoothActive) {
        // 自控动画每帧都会产生 scroll 事件：位移是我们自己写的、窗口已预挂载，直接放过。
        // ⚠️ 早退要放在 emit('scroll') **之前**：否则一次 380ms 翻页会让父组件收 20+ 次回调。
        // 动画结束时 startSmoothScroll 会补发一次，父组件拿到的终值不会丢。
        // 一旦 scrollTop 偏离最后一次写入值，说明滚轮 / 拖滚动条 / 其它输入接管了，
        // 立刻撤销动画并落回下面的常规路径，绝不和用户抢方向。
        if (smoothLastWritten >= 0 && Math.abs(rawTop - smoothLastWritten) > 3) {
            cancelSmoothScroll();
        } else {
            return;
        }
    }

    if (pendingSelfWrite !== null) {
        const sw = pendingSelfWrite;
        pendingSelfWrite = null;
        if (
            performance.now() - sw.writtenAt <= 120
            && (
                Math.abs(rawTop - sw.targetPhysical) < 2
                || (sw.targetPhysical >= sw.maxPhysical - 1 && Math.abs(rawTop - sw.maxPhysical) < 2)
            )
        ) {
            return;
        }
    }

    const logicalTop = physicalToLogicalScrollTop(rawTop, effectiveScrollMargin.value, scrollScale.value);

    // 若本次拖拽已跳出当前已挂载窗口，立刻同步补帧（消除等待下一帧 rAF 造成的露黑闪烁）；
    // 仍在缓冲区内的小幅滑动走非取消式 rAF 合帧，保持零多余重排与零原始事件定时器分配。
    const curWin = renderWindow.value;
    const rawRange = visibleRowRange(
        logicalTop,
        viewportHeight.value,
        metrics.value.totalRows,
        metrics.value.rowStride,
        0,
        effectiveScrollMargin.value,
        props.gapY,
        effectiveCount.value,
        metrics.value.cols,
    );
    // ⚠️ 判据必须拿"严格视口"直接和"已挂载窗口"比，不能带 ±1 偏置：
    // 渲染窗口在首行/末行会被钳到 0 / totalRows-1，贴边后 rawRange 与 renderWindow 取到
    // 同一个行号，`renderEndRow - 1` 这类带偏置的比较必然成立 ⇒ 每个滚动帧都 cancel rAF
    // 并同步 flush，把浏览器的 smooth 滚动拖成掉帧（表现为只有贴顶/贴底翻页时卡、中间顺，
    // 且长按连发因 pendingSelfWrite 短路反而正常）。判据本意只有一条：视口真的越出窗口才补帧。
    const escapedMounted = curWin.renderEndRow >= curWin.renderStartRow
        && rawRange.endRow >= rawRange.startRow
        && (rawRange.startRow < curWin.renderStartRow || rawRange.endRow > curWin.renderEndRow);

    if (escapedMounted) {
        cancelScrollRaf();
        flushHostScroll(true);
    } else if (!scrollRaf) {
        scrollRaf = requestAnimationFrame(() => flushHostScroll(true));
    }

    // ⚠️ 改 class 放在最后：`is-scrolling` 挂在祖先上，一改就让整棵子树样式失效，
    // 而上面两条分支都要读几何（flushHostScroll / 下一帧的 rAF）。先写 class 再读几何
    // 就是"写后读"，浏览器被迫当场跑完整布局 —— 每个跨行滚动帧都会中一次。
    markHostScrolling();
}

function handleHostScrollEnd() {
    if (smoothActive) return;
    settleHostScroll();
}

function onInnerScroll() {
    if (props.externalScrollHost) return;
    handleHostScroll();
}

function onInnerScrollEnd() {
    if (props.externalScrollHost) return;
    handleHostScrollEnd();
}

let pendingPrevLayout: GridLayoutSnapshot | null = null;
let layoutChangeQueued = false;

function captureLayoutSnapshot(): GridLayoutSnapshot {
    const tailPad = props.externalScrollHost ? 0 : props.paddingBottom;
    const margin = effectiveScrollMargin.value;
    const vh = viewportHeight.value;
    const m = metrics.value;
    const snapScrollTop = scrollRaf !== 0 ? readLogicalScrollTop(scrollHost.value) : scrollTop.value;
    return {
        scrollTop: snapScrollTop,
        viewportHeight: vh,
        contentWidth: contentWidth.value,
        cols: m.cols,
        rowHeight: m.rowHeight,
        gapY: m.gapY,
        totalRows: m.totalRows,
        scrollMargin: margin,
        topInset: props.topInset,
        bottomInset: props.bottomInset,
        maxScrollTop: Math.max(0, margin + m.totalHeight + tailPad - vh),
    };
}

/**
 * 滚动宿主尺寸变化（窗口缩放 / 侧栏折叠）→ `layout-change`。
 *
 * ⚠️ 判据是"**量到的尺寸变了**"，不是"几何签名变了"：密度切档、数据变化同样会改列数与行高，
 * 但那是内容变化，不该把视线拽回光标。只有宿主自己被重新测量过才说明视口变了。
 * ⚠️ 必须先在 `measureNow` 覆盖旧尺寸**之前**截取 `pendingPrevLayout`，再把事件放到 `nextTick`：
 * 新列数 / 行高与画布总高要等这一帧 patch 完才落到 DOM，那时写 `scrollTop` 才不会被旧 `scrollHeight` 钳住。
 */
function handleHostResize(entries?: ResizeObserverEntry[]) {
    const prevWidth = contentWidth.value;
    const prevHeight = viewportHeight.value;
    if (!pendingPrevLayout && prevWidth > 0 && prevHeight > 0) {
        pendingPrevLayout = captureLayoutSnapshot();
    }
    measureNow(entries);
    const hostResized = contentWidth.value !== prevWidth || viewportHeight.value !== prevHeight;
    // 不 forceEmit：尺寸变化时窗口若真变了，emitKey 自然会变；
    // 强制发只会在重复 RO 回调里白叫一次父组件。
    updateRenderWindowAndNotify(false);
    if (hostResized) {
        if (!layoutChangeQueued) {
            layoutChangeQueued = true;
            void nextTick(() => {
                layoutChangeQueued = false;
                const prev = pendingPrevLayout;
                pendingPrevLayout = null;
                if (!scrollHost.value || viewportHeight.value <= 0 || contentWidth.value <= 0) return;
                emit('layout-change', {
                    prev,
                    current: captureLayoutSnapshot(),
                });
            });
        }
    } else if (!layoutChangeQueued) {
        pendingPrevLayout = null;
    }
}

let boundExternalHost: HTMLElement | null = null;
function bindObservers() {
    // 换宿主/重建观察器时先掐掉待执行的 idle 定时器：
    // 它的闭包捕获的是**旧宿主**，到点会用旧 scrollTop 覆盖新状态。
    clearIdleTimer();
    pendingSelfWrite = null;
    pendingPrevLayout = null;
    ro?.disconnect();
    ro = new ResizeObserver((entries) => handleHostResize(entries));
    if (innerHostRef.value) ro.observe(innerHostRef.value);
    if (headerRef.value) ro.observe(headerRef.value);
    if (props.externalScrollHost && props.externalScrollHost !== innerHostRef.value) {
        ro.observe(props.externalScrollHost);
    }

    if (boundExternalHost) {
        boundExternalHost.classList.remove('is-scrolling');
        boundExternalHost.removeEventListener('scroll', handleHostScroll);
        if (SUPPORTS_SCROLLEND) boundExternalHost.removeEventListener('scrollend', handleHostScrollEnd);
        boundExternalHost = null;
    }
    if (props.externalScrollHost) {
        boundExternalHost = props.externalScrollHost;
        boundExternalHost.addEventListener('scroll', handleHostScroll, { passive: true });
        if (SUPPORTS_SCROLLEND) boundExternalHost.addEventListener('scrollend', handleHostScrollEnd, { passive: true });
    }
    measureNow();
    syncScrollNow(false, true);
}

onMounted(() => {
    bindObservers();
});

watch(
    () => props.externalScrollHost,
    () => {
        bindObservers();
    },
    { flush: 'post' },
);

watch(
    () => effectiveCount.value > 0,
    () => {
        measureNow();
        syncScrollNow(false, true);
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
        /**
         * ⚠️ 先从 DOM 重建镜像，再算窗口 —— 不能直接用内部 `scrollTop`。
         * 内容骤然变短时浏览器把 `host.scrollTop` 钳到新 max 且不派发 scroll 事件
         * ⇒ 内部值仍是上一屏的深位置 ⇒ `renderEndRow` 被钳到 0、`renderStartRow` 巨大 ⇒
         * 空窗口（整片空白，而面包屑角标照旧显示条目数，它读数组长度）。
         * 读 `scrollTop` 强制的那次 layout 正是想拿的：钳制发生在 layout 里。
         */
        syncScrollNow(isFastScrolling.value, true);
    },
    { flush: 'post' },
);

onBeforeUnmount(() => {
    clearIdleTimer();
    clearScrollingClass();
    cancelScrollRaf();
    cancelSmoothScroll();
    pendingPrevLayout = null;
    ro?.disconnect();
    ro = null;
    if (boundExternalHost) {
        boundExternalHost.removeEventListener('scroll', handleHostScroll);
        if (SUPPORTS_SCROLLEND) boundExternalHost.removeEventListener('scrollend', handleHostScrollEnd);
        boundExternalHost = null;
    }
});

// ── 外部控制 API ──────────────────────────────────────────────────────────
const prefersReducedMotion = () =>
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;

/**
 * cubic-bezier(x1, y1, x2, y2) → 缓动求值函数。
 * 用贝塞尔而不是手写多项式：滚动曲线要精确表达"缓起、加速、末段不撞墙"，
 * 多项式很难同时控住两端斜率，写歪了就会在段与段之间"顿一下"。
 * 牛顿迭代 6 次解 x，足够精确且比查表便宜。
 */
function cubicBezier(x1: number, y1: number, x2: number, y2: number): (t: number) => number {
    const cx = 3 * x1;
    const bx = 3 * (x2 - x1) - cx;
    const ax = 1 - cx - bx;
    const cy = 3 * y1;
    const by = 3 * (y2 - y1) - cy;
    const ay = 1 - cy - by;
    const sampleX = (t: number) => ((ax * t + bx) * t + cx) * t;
    const sampleY = (t: number) => ((ay * t + by) * t + cy) * t;
    const sampleDx = (t: number) => (3 * ax * t + 2 * bx) * t + cx;
    const solveT = (x: number) => {
        let t = x;
        for (let i = 0; i < 6; i++) {
            const d = sampleDx(t);
            if (Math.abs(d) < 1e-6) break;
            const err = sampleX(t) - x;
            if (Math.abs(err) < 1e-6) break;
            t -= err / d;
        }
        return Math.min(1, Math.max(0, t));
    };
    return (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : sampleY(solveT(t)));
}

const DEFAULT_SMOOTH_EASE = cubicBezier(0.2, 0.72, 0.82, 1);

function getLogicalMaxScroll(): number {
    const tailPad = props.externalScrollHost ? 0 : props.paddingBottom;
    return Math.max(0, effectiveScrollMargin.value + metrics.value.totalHeight + tailPad - viewportHeight.value);
}

function getPhysicalMaxScroll(): number {
    const tailPad = props.externalScrollHost ? 0 : props.paddingBottom;
    return Math.max(0, effectiveScrollMargin.value + scrollScale.value.canvasHeight + tailPad - viewportHeight.value);
}

function cancelSmoothScroll() {
    if (smoothRaf) cancelAnimationFrame(smoothRaf);
    smoothRaf = 0;
    if (smoothActive) clearScrollingClass();
    smoothActive = false;
    smoothLastWritten = -1;
}

function scrollTo(y: number, opts?: { smooth?: boolean }) {
    const host = scrollHost.value;
    if (!host) return;
    const logicalTarget = Math.min(getLogicalMaxScroll(), Math.max(0, y));
    const physicalTarget = Math.min(
        getPhysicalMaxScroll(),
        Math.max(0, logicalToPhysicalScrollTop(logicalTarget, effectiveScrollMargin.value, scrollScale.value)),
    );
    if (opts?.smooth && !prefersReducedMotion()) {
        if (props.snapRows && !props.externalScrollHost) {
            // 吸附模式：只报目标位置，动画由合成器完成（scroll-snap + behavior:smooth）。
            // 这条路径上主线程一帧都不参与位移，所以不可能出现"某帧没跟上"的抖动。
            cancelSmoothScroll();
            cancelScrollRaf();
            host.scrollTo({ top: physicalTarget, behavior: 'smooth' });
            return;
        }
        startSmoothScroll(host, physicalTarget, logicalTarget);
        return;
    }
    const prevPhysical = physicalScrollTop.value;
    const prevLogical = scrollTop.value;
    cancelSmoothScroll();
    cancelScrollRaf();
    if (Math.abs(physicalTarget - prevPhysical) >= 0.5) {
        pendingSelfWrite = {
            targetPhysical: physicalTarget,
            maxPhysical: getPhysicalMaxScroll(),
            writtenAt: performance.now(),
        };
        host.scrollTop = physicalTarget;
    } else {
        pendingSelfWrite = null;
    }
    // ⚠️ 写完绝不再读回 host.scrollTop：target 已按解析总高钳位，直接用已知坐标同步窗口，
    // 消除长按方向键（30+/s）时每次的写后强制布局。
    applySyncedScroll(physicalTarget, logicalTarget, false);
    if (Math.abs(logicalTarget - prevLogical) >= 0.5) {
        emit('scroll', logicalTarget);
    }
}

/**
 * 自控平滑滚动，取代浏览器 `behavior:'smooth'`。
 *
 * 为什么不用原生：浏览器对短距离 smooth 只给 ~200ms（一行 156px 看着像"闪上去"），
 * 时长与曲线都拿不到。这里自己定速：快起缓收 + 300ms（主人在按真实 6 列 38 张做的 demo 里选定）——
 * 起步蓄力、中段冲、末端收住（主人 2026-12-09 在 A「先快后慢」与 B「先慢后急」之间
 * 选的平衡版：纯 easeOut 像走马灯，纯 easeIn 末端像硬撞墙）。
 *
 * 三条边界必须守：
 * 1. 新的一次定位直接接管旧动画，绝不叠加（cancelSmoothScroll 先执行）；
 * 2. 滚轮 / 拖滚动条 / 其它输入让 scrollTop 偏离写入值 ⇒ handleHostScroll 里立刻让位；
 * 3. 尊重"减少动画"偏好：该偏好下调用方走瞬时跳转，根本不进这里。
 *
 * 动画帧里只写 scrollTop 与滚动态 class，不跑窗口计算 —— 主线程全程空转。
 */
function startSmoothScroll(host: HTMLElement, physicalTarget: number, logicalTarget: number) {
    const from = host.scrollTop;
    const dist = Math.abs(physicalTarget - from);
    if (dist < 0.5) return;
    cancelSmoothScroll();
    cancelScrollRaf();
    const duration = Math.min(400, 220 + dist * 0.28);
    // 首帧在 rAF 回调里锚定固定起步偏置，消除 keydown 落在 16.6ms 刷新周期不同相位导致的首帧步长抖动
    let t0 = 0;
    smoothActive = true;
    const ease = DEFAULT_SMOOTH_EASE;
    if (scrollingClassTimer !== null) {
        clearTimeout(scrollingClassTimer);
        scrollingClassTimer = null;
    }
    host.classList.add('is-scrolling');
    const step = (now: number) => {
        if (t0 === 0) t0 = now - 12;
        const p = Math.min(1, Math.max(0, (now - t0) / duration));
        const nextY = from + (physicalTarget - from) * ease(p);
        // ⚠️ 写完 scrollTop 绝不再读回来：读 host.scrollTop 会强制同步布局
        const y = p >= 1 ? physicalTarget : nextY;
        if (p >= 1 || Math.abs(y - (smoothLastWritten < 0 ? from : smoothLastWritten)) >= 0.4) {
            host.scrollTop = y;
            smoothLastWritten = y;
            if (scrollScale.value.isScaled && stageRef.value) {
                const margin = effectiveScrollMargin.value;
                const scale = scrollScale.value;
                const physLocal = Math.max(0, y - margin);
                const logLocal = Math.max(0, physicalToLogicalScrollTop(y, margin, scale) - margin);
                const anchorTop = rowTopOf(scaleAnchorRow.value, metrics.value.rowStride);
                const shiftY = physLocal - (logLocal - anchorTop);
                stageRef.value.style.transform = `translate3d(0, ${shiftY}px, 0)`;
            }
        }
        if (p < 1) {
            smoothRaf = requestAnimationFrame(step);
        } else {
            smoothRaf = 0;
            // 在关闭 smoothActive 前登记终点写回：吃掉最后一次 host.scrollTop 赋值触发的异步 scroll 事件，
            // 防止停稳后 1 帧又白跑一轮 handleHostScroll → rAF → flushHostScroll。
            pendingSelfWrite = {
                targetPhysical: physicalTarget,
                maxPhysical: getPhysicalMaxScroll(),
                writtenAt: performance.now(),
            };
            smoothActive = false;
            smoothLastWritten = -1;
            // 直接用已知终点同步窗口（不读回 host.scrollTop，零强制布局），再补发终值给父组件。
            applySyncedScroll(physicalTarget, logicalTarget, false);
            markHostScrolling();
            emit('scroll', logicalTarget);
            scheduleClearScrolling();
        }
    };
    smoothRaf = requestAnimationFrame(step);
}

function scrollToRow(
    rowIndex: number,
    opts?: { align?: ScrollAlign; anchorRatio?: number; smooth?: boolean; edgeAlign?: boolean },
) {
    const host = scrollHost.value;
    if (!host) return;
    const m = metrics.value;
    if (m.totalRows <= 0) return;
    const currentLogical = readLogicalScrollTop(host);
    const target = computeScrollTargetForRow(rowIndex, {
        scrollTop: currentLogical,
        viewportHeight: viewportHeight.value || host.clientHeight,
        rowHeight: m.rowHeight,
        gapY: m.gapY,
        totalRows: m.totalRows,
        scrollMargin: effectiveScrollMargin.value,
        topInset: props.topInset,
        bottomInset: props.bottomInset,
        align: opts?.align ?? 'nearest',
        anchorRatio: opts?.anchorRatio,
        edgeAlign: opts?.edgeAlign ?? false,
    });
    if (Math.abs(target - currentLogical) < 0.5) {
        // 不用滚，但镜像可能落后于 DOM（钳制不派发事件）。定位路径只有这一处收尾，
        // 带着脏值 return 渲染窗口就会按旧位置算成空。
        if (Math.abs(host.scrollTop - physicalScrollTop.value) >= 0.5) {
            applySyncedScroll(host.scrollTop, currentLogical, false);
        }
        return;
    }

    // 预挂载（smooth 滚动专用）：目标可视行若已被当前窗口覆盖（正常边缘按 1 下都在 overscan 内），
    // 动画前不动 renderWindow，让平滑帧内保持 0 DOM/Vue 变更；只有快连击冲出当前挂载区时才扩窗，并同步渐进裁剪另一端。
    if (opts?.smooth) {
        const vh = viewportHeight.value || host.clientHeight;
        const pre = visibleRowRange(
            target,
            vh,
            m.totalRows,
            m.rowStride,
            scaledOverscanRows.value,
            effectiveScrollMargin.value,
            props.gapY,
            effectiveCount.value,
            m.cols,
        );
        const cur = renderWindow.value;
        const viewportRows = Math.max(1, Math.ceil(vh / Math.max(1, m.rowStride)));
        const targetOutOfMounted = pre.endRow >= pre.startRow
            && (pre.startRow < cur.renderStartRow || pre.endRow > cur.renderEndRow);
        if (
            targetOutOfMounted
            && pre.renderEndRow >= pre.renderStartRow
            && cur.cols === m.cols
            && cur.count === effectiveCount.value
        ) {
            const retain = scaledRetainRows.value;
            const minKeep = Math.max(0, pre.startRow - retain);
            const maxKeep = Math.min(m.totalRows - 1, (pre.endRow >= pre.startRow ? pre.endRow : pre.renderEndRow) + retain);
            // 快连击冲出缓冲时只小步向前推（至多比目标多 2 行），不在半途瞬间扩满一整片 overscan
            const stepEnd = Math.min(pre.renderEndRow, pre.endRow + 2);
            const stepStart = Math.max(pre.renderStartRow, pre.startRow - 2);
            const rawMergedStart = cur.renderStartRow < stepStart
                ? (cur.renderStartRow >= minKeep ? cur.renderStartRow : Math.min(stepStart, minKeep))
                : stepStart;
            const rawMergedEnd = cur.renderEndRow > stepEnd
                ? (cur.renderEndRow <= maxKeep ? cur.renderEndRow : Math.max(stepEnd, maxKeep))
                : stepEnd;
            if (rawMergedEnd - rawMergedStart <= Math.max(24, viewportRows * 3)) {
                lastEmittedKey = `${pre.startRow}:${pre.endRow}:${pre.renderStartRow}:${pre.renderEndRow}:${rawMergedStart}:${rawMergedEnd}:${pre.startIndex}:${pre.endIndex}:${m.cols}:0:${props.dataVersion ?? ''}`;
                emit('visible-range', {
                    ...pre,
                    cols: m.cols,
                    scrollTop: target,
                    isFastScrolling: false,
                });
                if (rawMergedStart !== cur.renderStartRow || rawMergedEnd !== cur.renderEndRow) {
                    renderWindow.value = {
                        renderStartRow: rawMergedStart,
                        renderEndRow: rawMergedEnd,
                        cols: m.cols,
                        count: effectiveCount.value,
                    };
                }
            }
        }
    }

    scrollTo(target, { smooth: opts?.smooth });
}

function scrollToIndex(
    index: number,
    opts?: { align?: ScrollAlign; anchorRatio?: number; smooth?: boolean; edgeAlign?: boolean },
) {
    if (index < 0 || effectiveCount.value <= 0) return;
    const clamped = Math.min(effectiveCount.value - 1, index);
    const rowIndex = Math.floor(clamped / metrics.value.cols);
    scrollToRow(rowIndex, opts);
}

function getScrollTop(): number {
    return readLogicalScrollTop(scrollHost.value);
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
    getMaxScrollTop: getLogicalMaxScroll,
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

    /* 行级吸附：翻页动画交给合成器（见 snapRows 说明）。
       `proximity` 而不是 `mandatory` —— 平时拖滚动条/滚轮仍是连续自由滚动，
       只在快对齐到某一行时被轻轻吸住，不会把用户的手感切成"一格格"。
       scroll-padding-top 把吸附点从容器顶挪到网格行顶（行顶在 paddingTop 之内）。 */
    &.is-snap {
        scroll-snap-type: y proximity;
        scroll-padding-top: var(--vg-snap-pad, 0px);

        /* 吸附点双保险：行本身 + 行内每一格都标一次。
           行是绝对定位元素，个别 Chromium 版本对绝对定位框的 snap area 判定不稳定；
           行内格子是 grid 项、同一行顶部齐平，两个都标不会有第二个吸附位置，
           但能保证"至少有一个被认"。 */
        .vg-row,
        .vg-row > * {
            scroll-snap-align: start;
        }
    }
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
    /* ⚠️ 这一条是**滚动性能的命门**，不要删：不提升为合成层时，`overflow-y:auto` 的
       父级拿不到合成器滚动，每次滚动都回退主线程整屏重绘（实测 Paint flashing 整屏泛绿、
       方向键每按一次绿一次）。`translate3d(0,0,0)` 只建层、不改几何。
       缩放模式（scaled）的位移写在 `.vg-rows-stage` 的内联 transform 上，与这里不冲突。 */
    transform: translate3d(0, 0, 0);

    /* 极速甩动超过主线程挂载步幅时，由 GPU 合成器直接铺出等距卡位剪影，消除底色露黑闪屏 */
    &.is-fast-bg {
        /* ⚠️ 整块底色必须与静止态严格同色（页面底 --ff-canvas）：
           卡片是 alpha 0.04~0.075 的玻璃，底下垫任何比 --ff-canvas 亮/暗的色都会透出来，
           表现为"滚动时整卡发灰变亮、停 60ms 又复原"（2026-12-09 三段对照已锁定：
           连发走同步滚动强制 fast=false 故永不发灰，单点/拖拽走测速会短暂进入 fast）。
           卡位剪影只由下面的间缝条纹负责，不靠底色差。 */
        background-color: var(--ff-canvas);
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

.vg-rows-stage {
    position: relative;
    width: 100%;
    min-width: 0;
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
