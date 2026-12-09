<template>
    <div
        ref="innerHostRef"
        :class="externalScrollHost ? ['vg-embedded', hostClass] : ['vg-host', hostClass, { 'is-snap': snapRows }]"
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
            :class="[gridClass, { 'is-fast-bg': isFastScrolling && !isFullyMounted }]"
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
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch, type CSSProperties } from 'vue';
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
    fastScrollThreshold: 2200,
    scrollIdleMs: 60,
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
     */
    'layout-change': [];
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
/** 只由 `window.setTimeout` 赋值（返回 number）；写成 `ReturnType<typeof setTimeout>`
 *  在装了 @types/node 的工程里会解析成 `Timeout`，与 number 互不兼容。 */
let scrollingClassTimer: number | null = null;
let expectedScrollTop: number | null = null;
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
    const host = scrollHost.value;
    if (!host) return;
    if (!host.classList.contains('is-scrolling')) host.classList.add('is-scrolling');
    if (boundExternalHost && !boundExternalHost.classList.contains('is-scrolling')) {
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
    // ⚠️ 吸附模式下**永远不降级**：位移由合成器完成，主线程没有压力，测出来的"瞬时速度"
    // 只是浏览器动画的速率，不代表需要降级。放它进来会误触发 is-fast-bg 条纹底与
    // lightweight 骨架 —— 刚修掉的"发灰 + 骨架闪"就会原地复活。
    const fast = snapMode.value
        ? false
        : (isFastScrolling.value ? emaVelocity >= exitThreshold : emaVelocity > enterThreshold);

    scrollTop.value = top;
    isFastScrolling.value = fast;
    updateRenderWindowAndNotify(fast);
}

function handleHostScroll() {
    const host = scrollHost.value;
    if (!host) return;
    const top = host.scrollTop;

    if (smoothActive) {
        // 自控动画每帧都会产生 scroll 事件：位移是我们自己写的、窗口已预挂载，直接放过。
        // ⚠️ 早退要放在 emit('scroll') **之前**：否则一次 380ms 翻页会让父组件收 20+ 次回调。
        // 动画结束时 startSmoothScroll 会补发一次，父组件拿到的终值不会丢。
        // 一旦 scrollTop 偏离最后一次写入值，说明滚轮 / 拖滚动条 / 其它输入接管了，
        // 立刻撤销动画并落回下面的常规路径，绝不和用户抢方向。
        if (smoothLastWritten >= 0 && Math.abs(top - smoothLastWritten) > 3) {
            cancelSmoothScroll();
        } else {
            return;
        }
    }

    emit('scroll', top);

    if (expectedScrollTop !== null && Math.abs(top - expectedScrollTop) < 2) {
        expectedScrollTop = null;
        return;
    }
    expectedScrollTop = null;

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
    // ⚠️ 判据必须拿"严格视口"直接和"已挂载窗口"比，不能带 ±1 偏置：
    // 渲染窗口在首行/末行会被钳到 0 / totalRows-1，贴边后 rawRange 与 renderWindow 取到
    // 同一个行号，`renderEndRow - 1` 这类带偏置的比较必然成立 ⇒ 每个滚动帧都 cancel rAF
    // 并同步 flush，把浏览器的 smooth 滚动拖成掉帧（表现为只有贴顶/贴底翻页时卡、中间顺，
    // 且长按连发因 expectedScrollTop 短路反而正常）。判据本意只有一条：视口真的越出窗口才补帧。
    const escapedMounted = curWin.renderEndRow >= curWin.renderStartRow
        && rawRange.endRow >= rawRange.startRow
        && (rawRange.startRow < curWin.renderStartRow || rawRange.endRow > curWin.renderEndRow);

    if (escapedMounted) {
        cancelScrollRaf();
        flushHostScroll();
    } else if (!scrollRaf) {
        scrollRaf = requestAnimationFrame(flushHostScroll);
    }

    // ⚠️ 改 class 放在最后：`is-scrolling` 挂在祖先上，一改就让整棵子树样式失效，
    // 而上面两条分支都要读几何（flushHostScroll / 下一帧的 rAF）。先写 class 再读几何
    // 就是"写后读"，浏览器被迫当场跑完整布局 —— 每个跨行滚动帧都会中一次。
    markHostScrolling();

    clearIdleTimer();
    idleTimer = setTimeout(() => {
        idleTimer = null;
        emaVelocity = 0;
        // 滚动静默 ⇒ 一并收掉滚动态 class（原来由 markHostScrolling 每帧重置的独立定时器负责，
        // 现在合并到这里：每帧只维护 1 个定时器，且撤 class 的时机与"真的停了"严格一致）。
        clearScrollingClass();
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

/**
 * 滚动宿主尺寸变化（窗口缩放 / 侧栏折叠）→ `layout-change`。
 *
 * ⚠️ 判据是"**量到的尺寸变了**"，不是"几何签名变了"：密度切档、数据变化同样会改列数与行高，
 * 但那是内容变化，不该把视线拽回光标。只有宿主自己被重新测量过才说明视口变了。
 * ⚠️ 事件放 `nextTick`：新列数 / 行高要等这一帧 patch 完才落到 DOM，
 * 那时的 `clientHeight` 与行顶才是真值，上层据此复位才不会算错位置。
 */
function handleHostResize() {
    const prevWidth = contentWidth.value;
    const prevHeight = viewportHeight.value;
    measureNow();
    const hostResized = contentWidth.value !== prevWidth || viewportHeight.value !== prevHeight;
    // 不 forceEmit：尺寸变化时窗口若真变了，emitKey 自然会变；
    // 强制发只会在 canvas 高度回灌引发的第二次 RO 回调里再白叫一次父组件。
    updateRenderWindowAndNotify(false);
    if (hostResized) void nextTick(() => emit('layout-change'));
}

let boundExternalHost: HTMLElement | null = null;
function bindObservers() {
    // 换宿主/重建观察器时先掐掉待执行的 idle 定时器：
    // 它的闭包捕获的是**旧宿主**，60ms 后到点会用旧 scrollTop 覆盖新状态。
    clearIdleTimer();
    ro?.disconnect();
    ro = new ResizeObserver(handleHostResize);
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
    cancelSmoothScroll();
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
    const target = Math.max(0, y);
    if (opts?.smooth && !prefersReducedMotion()) {
        if (props.snapRows && !props.externalScrollHost) {
            // 吸附模式：只报目标位置，动画由合成器完成（scroll-snap + behavior:smooth）。
            // 这条路径上主线程一帧都不参与位移，所以不可能出现"某帧没跟上"的抖动。
            cancelSmoothScroll();
            cancelScrollRaf();
            host.scrollTo({ top: target, behavior: 'smooth' });
            return;
        }
        startSmoothScroll(host, target);
        return;
    }
    cancelSmoothScroll();
    cancelScrollRaf();
    host.scrollTop = target;
    // ⚠️ 写完不要再读回来：`expectedScrollTop = host.scrollTop` 是"写几何后立刻读几何"，
    // 浏览器必须当场把布局跑一遍才敢给值 —— 长按连发 30+/s，等于每拍一次强制重排。
    // target 本身已是钳位后的值；万一被浏览器再钳一次，也只是这次短路失效、走常规路径。
    expectedScrollTop = target;
    // forceEmit 同理去掉：有变化 emitKey 自然会变，没变化就不用白叫父组件扫一遍 DOM。
    syncScrollNow(false);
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
function startSmoothScroll(host: HTMLElement, target: number) {
    const from = host.scrollTop;
    const dist = Math.abs(target - from);
    if (dist < 0.5) return;
    cancelSmoothScroll();
    cancelScrollRaf();
    // 曲线与时长由主人在 demo 里实测选定（2026-12-09）：**快起缓收 + 380ms**。
    // 那套 demo 是按 6 列 38 张、且位移占行高的百分比与这里一致做的，所以选出来的手感
    // 搬进来是同一条。基准改为 380ms（主人对比后要求）。
    // 时长仍随距离轻微加长（大跨度不拖沓），一行 216px 约 380ms、约每帧 4.4% 行高。
    const duration = Math.min(400, 220 + dist * 0.28);
    const t0 = performance.now();
    smoothActive = true;
    // 曲线：**快起 + 长收尾**（cubic-bezier(0.2, 0.72, 0.9, 1)）。
    // 主人 2026-12-09 要的是"回弹的收尾手感、但不要真的过冲"：easeOutBack 的收尾之所以
    // 那么"贴"，是因为它先冲过目标再慢慢压回来；不过冲就只能用**长尾**等价实现 ——
    // 前 60% 时间冲掉 90%+ 的距离，剩下 40% 时间只走最后那几个百分点。
    // 数据（216px 行、280ms）：28ms 26% / 84ms 57% / 154ms 80% / 210ms 92% / 252ms 98% / 280ms 100%。
    // ⚠️ 想更"贴"把 P2.x 往 0.9 推；还嫌拖就把 duration 基准从 220 往下压。
    const ease = cubicBezier(0.2, 0.72, 0.82, 1);
    // 滚动态 class 只在首尾各动一次：原实现每帧调 markHostScrolling()，等于每帧
    // clearTimeout + setTimeout + classList 检查，21 帧就是 21 次 timer 分配 ——
    // 全部落在动画帧里，正是"卡卡的那一下"的来源之一。开始接管待移除的定时器，
    // 结束时再交给 markHostScrolling 走原来的 110ms 收尾。
    if (scrollingClassTimer !== null) {
        clearTimeout(scrollingClassTimer);
        scrollingClassTimer = null;
    }
    host.classList.add('is-scrolling');
    const step = (now: number) => {
        const p = Math.min(1, (now - t0) / duration);
        const nextY = from + (target - from) * ease(p);
        // ⚠️ 写完 scrollTop 绝不再读回来：`smoothLastWritten = host.scrollTop` 是一次
        // 强制同步布局（往 DOM 写位置后立刻读几何 ⇒ 立刻 flush layout）。
        // 21 帧就是 21 次强制重排，落在动画帧里会让帧间隔忽长忽短 —— 肉眼就是"抖动、晃眼"。
        // target 已由 computeScrollTargetForRow 钳在 [0, maxScroll]，不需要读回来校正。
        const y = p >= 1 ? target : nextY;
        // 亚像素级无变化的帧直接不写：赋值本身会失效滚动区域
        if (p >= 1 || Math.abs(y - (smoothLastWritten < 0 ? from : smoothLastWritten)) >= 0.4) {
            host.scrollTop = y;
            smoothLastWritten = y;
        }
        if (p < 1) {
            smoothRaf = requestAnimationFrame(step);
        } else {
            smoothRaf = 0;
            smoothActive = false;
            smoothLastWritten = -1;
            // ⚠️ 顺序要紧：**先同步状态（内部要读 scrollTop），再动 class**。
            // 反过来就是"改完 class 立刻读几何" ⇒ 浏览器被迫在这一帧跑完整样式计算 + 布局，
            // 而这一帧正是"刚停下"的那一帧 —— 用户感到的"某一刻卡一下"就在这里。
            // ⚠️ 也不要 forceEmit：38 张全挂载时渲染窗口整段动画没变，强制 emit 会白叫一次
            // 父组件的 `@visible-range`（它再进 nextTick 做全宿主 DOM 扫描）。有变化自然会发。
            syncScrollNow(false);
            markHostScrolling();
            // 动画期间 handleHostScroll 早退、不再发 scroll 事件 ⇒ 这里必须补发一次终值。
            // 父组件靠它记"返回时回到哪"（FileFinder 的 lastScrollY），缺了会停在动画起点。
            emit('scroll', target);
            // 自控动画不走滚动事件的 idle 路径 ⇒ 这里显式安排撤 class
            scheduleClearScrolling();
        }
    };
    smoothRaf = requestAnimationFrame(step);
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
        // ⚠️ 不要传 host.scrollHeight：读它要等浏览器把**整个网格**布局一遍（38 张卡就是
        // 38 次布局），是按键那一帧里最贵的一次强制同步布局 —— 手感上就是"按下去先顿一下"。
        // 缺省公式 scrollMargin + 网格总高 + bottomInset 与真实 scrollHeight 逐项相同
        // （paddingTop + header + totalHeight + paddingBottom，见下方 computeScrollTargetForRow 的推算），
        // 所以不需要读 DOM。
        scrollMargin: effectiveScrollMargin.value,
        topInset: props.topInset,
        bottomInset: props.bottomInset,
        align: opts?.align ?? 'nearest',
        edgeAlign: opts?.edgeAlign ?? false,
    });
    if (Math.abs(target - host.scrollTop) < 0.5) return;

    // 预挂载（smooth 滚动专用）：先把目标位置要用的行纳入渲染窗口，让 patch 落在动画开始之前。
    // 道理很硬：无虚拟化的列表滚起来之所以丝滑，是因为滚动全程主线程一次 patch 都没有。
    // 键盘翻页的目标行是已知的，滚动前先把窗口并集扩到目标，动画帧里就只剩合成器在动。
    if (opts?.smooth) {
        const pre = visibleRowRange(
            target,
            host.clientHeight,
            m.totalRows,
            m.rowStride,
            scaledOverscanRows.value,
            effectiveScrollMargin.value,
            props.gapY,
            effectiveCount.value,
            m.cols,
        );
        const cur = renderWindow.value;
        if (
            pre.renderEndRow >= pre.renderStartRow
            && cur.cols === m.cols
            && cur.count === effectiveCount.value
        ) {
            const mergedStart = Math.min(cur.renderStartRow, pre.renderStartRow);
            const mergedEnd = Math.max(cur.renderEndRow, pre.renderEndRow);
            // 提前把"即将进入的视口"报给上层：跨页时数据能在动画期间到达，不会在滑行途中露骨架。
            emit('visible-range', {
                ...pre,
                cols: m.cols,
                scrollTop: target,
                isFastScrolling: false,
            });
            if (mergedStart !== cur.renderStartRow || mergedEnd !== cur.renderEndRow) {
                renderWindow.value = {
                    renderStartRow: mergedStart,
                    renderEndRow: mergedEnd,
                    cols: m.cols,
                    count: effectiveCount.value,
                };
            }
        }
    }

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
