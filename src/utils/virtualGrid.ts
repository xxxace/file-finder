/**
 * 虚拟网格纯数学与布局计算（零 Vue / DOM 依赖）。
 *
 * 为 `VirtualGrid.vue`、`useVirtualGridCursor.ts` 及单元测试提供唯一布局真相源。
 */

export type GridDir = 'up' | 'down' | 'left' | 'right';

export interface GridRowMetrics {
    cols: number;
    totalRows: number;
    rowHeight: number;
    gapY: number;
    rowStride: number;
    totalHeight: number;
}

export interface VisibleRowRange {
    /** 严格与视口相交的首行；无相交行时为 0 */
    startRow: number;
    /** 严格与视口相交的末行；无相交行时为 -1 */
    endRow: number;
    /** 含 overscan 缓冲区的渲染首行；无渲染行时为 0 */
    renderStartRow: number;
    /** 含 overscan 缓冲区的渲染末行；无渲染行时为 -1 */
    renderEndRow: number;
    /** 含 overscan 的首个条目索引；无条目时为 0 */
    startIndex: number;
    /** 含 overscan 的末个条目索引；无条目时为 -1 */
    endIndex: number;
}

export interface VirtualRangePayload extends VisibleRowRange {
    cols: number;
    scrollTop: number;
    isFastScrolling: boolean;
}

export type ScrollAlign = 'nearest' | 'center' | 'start' | 'end' | 'ratio';

export interface GridLayoutSnapshot {
    scrollTop: number;
    viewportHeight: number;
    contentWidth: number;
    cols: number;
    rowHeight: number;
    gapY: number;
    totalRows: number;
    scrollMargin: number;
    topInset: number;
    bottomInset: number;
    maxScrollTop: number;
}

export interface GridLayoutChangePayload {
    prev: GridLayoutSnapshot | null;
    current: GridLayoutSnapshot;
}

export interface VirtualGridExpose {
    scrollTo: (y: number, opts?: { smooth?: boolean }) => void;
    scrollToRow: (
        rowIndex: number,
        opts?: { align?: ScrollAlign; anchorRatio?: number; smooth?: boolean; edgeAlign?: boolean },
    ) => void;
    scrollToIndex: (
        index: number,
        opts?: { align?: ScrollAlign; anchorRatio?: number; smooth?: boolean; edgeAlign?: boolean },
    ) => void;
    getScrollTop: () => number;
    getMaxScrollTop?: () => number;
    getCols: () => number;
    getHostEl: () => HTMLElement | null;
    getFirstVisibleIndex: () => number;
    syncMeasure: () => void;
}

export interface ScrollTargetOptions {
    scrollTop: number;
    viewportHeight: number;
    rowHeight: number;
    gapY: number;
    totalRows: number;
    /** 滚动宿主内容总高度（用于 maxScroll 钳位；缺省按 scrollMargin + totalHeight 估算） */
    scrollHeight?: number;
    /** 从滚动容器顶部到网格第 0 行顶部的偏移（含容器内边距与上方 Header/Hero 高度） */
    scrollMargin?: number;
    /** 视口顶部避让区（如吸顶工具栏高度或 6px 焦点环留缝） */
    topInset?: number;
    /** 视口底部避让区（如底部状态条高度或 6px 焦点环留缝） */
    bottomInset?: number;
    align?: ScrollAlign;
    /** `align === 'ratio'` 时行中心在可用视口内的目标归一化位置 `[0, 1]` */
    anchorRatio?: number;
    /** 为 true 时，首行对齐容器顶部 0、末行对齐容器底部 maxScroll */
    edgeAlign?: boolean;
}

/**
 * 计算网格列数：
 * - 传入 `fixedCols` 时锁定列数（如文件视图 6/8/12 档）；
 * - 否则按 `minItemWidth + gap` 自适应，并受可选 `maxCols` 上限约束（如演员墙上限 8 列）。
 */
export function computeGridCols(
    containerWidth: number,
    minItemWidth: number,
    gap: number,
    fixedCols?: number,
    maxCols?: number,
): number {
    if (fixedCols !== undefined && Number.isFinite(fixedCols) && fixedCols > 0) {
        return Math.max(1, Math.floor(fixedCols));
    }
    if (!Number.isFinite(containerWidth) || containerWidth <= 0 || !Number.isFinite(minItemWidth) || minItemWidth <= 0) {
        return 1;
    }
    const safeGap = Math.max(0, Number.isFinite(gap) ? gap : 0);
    const raw = Math.max(1, Math.floor((containerWidth + safeGap) / (minItemWidth + safeGap)));
    if (maxCols !== undefined && Number.isFinite(maxCols) && maxCols > 0) {
        return Math.min(Math.floor(maxCols), raw);
    }
    return raw;
}

/** 根据内容区宽度、列数与横向间距精确计算单列宽度（px）。 */
export function computeColWidth(containerWidth: number, cols: number, gapX: number): number {
    if (!Number.isFinite(containerWidth) || containerWidth <= 0 || cols <= 0) return 0;
    const safeCols = Math.max(1, Math.floor(cols));
    const safeGap = Math.max(0, Number.isFinite(gapX) ? gapX : 0);
    return Math.max(0, (containerWidth - (safeCols - 1) * safeGap) / safeCols);
}

/** 计算网格总行数、行步进与画布总高度（末行后不附加多余 gapY）。 */
export function computeGridRowMetrics(
    itemCount: number,
    cols: number,
    rowHeight: number,
    gapY: number,
): GridRowMetrics {
    const safeCols = Math.max(1, Math.floor(cols));
    const safeCount = Math.max(0, Math.floor(itemCount));
    const safeRowHeight = Math.max(0, Number.isFinite(rowHeight) ? rowHeight : 0);
    const safeGapY = Math.max(0, Number.isFinite(gapY) ? gapY : 0);
    const totalRows = safeCount === 0 ? 0 : Math.ceil(safeCount / safeCols);
    const rowStride = safeRowHeight + safeGapY;
    const totalHeight = totalRows === 0 ? 0 : totalRows * safeRowHeight + (totalRows - 1) * safeGapY;
    return {
        cols: safeCols,
        totalRows,
        rowHeight: safeRowHeight,
        gapY: safeGapY,
        rowStride,
        totalHeight,
    };
}

export const MAX_VIRTUAL_CANVAS_HEIGHT = 8_000_000;

export interface ScrollScaleMetrics {
    canvasHeight: number;
    logicalHeight: number;
    scale: number;
    isScaled: boolean;
}

/**
 * 超大规模列表比例映射：当逻辑画布高度不超过安全上限时 1:1 直出（零缩放开销）；
 * 超出后将物理 CSS 高度封顶在 `maxCanvasHeight`，避免触及 Chromium 布局高度上限截断。
 */
export function computeScrollScale(
    logicalHeight: number,
    viewportHeight: number,
    maxCanvasHeight = MAX_VIRTUAL_CANVAS_HEIGHT,
): ScrollScaleMetrics {
    const safeLogical = Math.max(0, Number.isFinite(logicalHeight) ? logicalHeight : 0);
    if (safeLogical <= maxCanvasHeight || viewportHeight <= 0 || maxCanvasHeight <= viewportHeight) {
        return {
            canvasHeight: safeLogical,
            logicalHeight: safeLogical,
            scale: 1,
            isScaled: false,
        };
    }
    const maxLogical = Math.max(1, safeLogical - viewportHeight);
    const maxPhysical = Math.max(1, maxCanvasHeight - viewportHeight);
    return {
        canvasHeight: maxCanvasHeight,
        logicalHeight: safeLogical,
        scale: maxLogical / maxPhysical,
        isScaled: true,
    };
}

/** 将 DOM 物理 `scrollTop` 换算为逻辑 `scrollTop`（1:1 模式下原值返回）。 */
export function physicalToLogicalScrollTop(
    physicalScrollTop: number,
    scrollMargin: number,
    scale: ScrollScaleMetrics,
): number {
    if (!scale.isScaled || physicalScrollTop <= scrollMargin) return physicalScrollTop;
    return scrollMargin + (physicalScrollTop - scrollMargin) * scale.scale;
}

/** 将逻辑 `scrollTop` 换算为 DOM 物理 `scrollTop`（1:1 模式下原值返回）。 */
export function logicalToPhysicalScrollTop(
    logicalScrollTop: number,
    scrollMargin: number,
    scale: ScrollScaleMetrics,
): number {
    if (!scale.isScaled || logicalScrollTop <= scrollMargin) return logicalScrollTop;
    return scrollMargin + (logicalScrollTop - scrollMargin) / scale.scale;
}

/** 为缩放模式选择稳定锚定行，使行内 `top` 始终落在低坐标区间且跨度很大时才重锚。 */
export function computeScaleAnchorRow(
    startRow: number,
    rowStride: number,
    prevAnchorRow: number,
    isScaled: boolean,
): number {
    if (!isScaled || rowStride <= 0 || startRow <= 0) return 0;
    if (startRow >= prevAnchorRow && (startRow - prevAnchorRow) * rowStride <= 2_000_000) {
        return prevAnchorRow;
    }
    const chunkRows = Math.max(512, Math.floor(2_000_000 / rowStride));
    return Math.max(0, startRow - Math.floor(chunkRows / 4));
}

/** 计算第 `rowIndex` 行的绝对顶部偏移（px）。 */
export function rowTopOf(rowIndex: number, rowStride: number): number {
    return Math.max(0, rowIndex) * Math.max(0, rowStride);
}

/**
 * 纯索引方向键步进：
 * - 左右：限制在当前行内移动（越界停住）；
 * - 上下：跨行移动并在末行残行时自动钳位到最后一个有效条目。
 */
export function stepGridIndex(
    currentIndex: number,
    dir: GridDir,
    itemCount: number,
    cols: number,
): number {
    if (itemCount <= 0 || currentIndex < 0 || currentIndex >= itemCount) return -1;
    const safeCols = Math.max(1, Math.floor(cols));
    const row = Math.floor(currentIndex / safeCols);
    const col = currentIndex % safeCols;
    const totalRows = Math.ceil(itemCount / safeCols);

    if (dir === 'left') {
        return col > 0 ? currentIndex - 1 : currentIndex;
    }
    if (dir === 'right') {
        return col + 1 < safeCols && currentIndex + 1 < itemCount ? currentIndex + 1 : currentIndex;
    }
    const nextRow = row + (dir === 'down' ? 1 : -1);
    if (nextRow < 0 || nextRow >= totalRows) return currentIndex;
    return Math.min(nextRow * safeCols + col, itemCount - 1);
}

/**
 * 计算当前视口及 overscan 缓冲区需要挂载的行/条目范围。
 * `scrollMargin` 为网格起点相对滚动宿主的顶部偏移（含顶部 padding / Hero 高度）。
 */
export function visibleRowRange(
    scrollTop: number,
    viewportHeight: number,
    totalRows: number,
    rowStride: number,
    overscan = 4,
    scrollMargin = 0,
    gapY = 0,
    itemCount?: number,
    cols = 1,
): VisibleRowRange {
    const empty: VisibleRowRange = {
        startRow: 0,
        endRow: -1,
        renderStartRow: 0,
        renderEndRow: -1,
        startIndex: 0,
        endIndex: -1,
    };
    if (totalRows <= 0 || viewportHeight <= 0 || rowStride <= 0) return empty;

    const stride = Math.max(1, rowStride);
    const safeGap = Math.max(0, Math.min(gapY, stride - 1));
    const safeOverscan = Math.max(0, Math.floor(overscan));
    const localTop = scrollTop - scrollMargin;
    const localBottom = scrollTop + viewportHeight - scrollMargin;

    // 严格视口相交区间：行 r 占据 [r * stride, r * stride + rowHeight)
    const rawStart = Math.floor((localTop + safeGap) / stride);
    const rawEnd = Math.ceil(localBottom / stride) - 1;

    const hasVisible = rawEnd >= 0 && rawStart < totalRows && localBottom > 0;
    const startRow = hasVisible ? Math.max(0, rawStart) : 0;
    const endRow = hasVisible ? Math.min(totalRows - 1, rawEnd) : -1;

    const renderStartRow = Math.max(0, rawStart - safeOverscan);
    const renderEndRow = Math.min(totalRows - 1, rawEnd + safeOverscan);
    if (renderEndRow < renderStartRow) return empty;

    const safeCols = Math.max(1, Math.floor(cols));
    const maxItem = itemCount !== undefined ? itemCount - 1 : totalRows * safeCols - 1;
    const startIndex = Math.max(0, renderStartRow * safeCols);
    const endIndex = Math.min(maxItem, (renderEndRow + 1) * safeCols - 1);

    return {
        startRow,
        endRow,
        renderStartRow,
        renderEndRow,
        startIndex,
        endIndex: endIndex >= startIndex ? endIndex : -1,
    };
}

/**
 * 计算指定行中心在可用视口内的归一化比例 `[0, 1]`。
 * 行完全落在可用视口之外时返回 `null`，避免把用户已经滚走的光标硬拽回来。
 */
export function computeRowViewportRatio(
    rowIndex: number,
    opts: Pick<
        ScrollTargetOptions,
        'scrollTop' | 'viewportHeight' | 'rowHeight' | 'gapY' | 'totalRows' | 'scrollMargin' | 'topInset' | 'bottomInset'
    >,
): number | null {
    const {
        scrollTop,
        viewportHeight,
        rowHeight,
        gapY,
        totalRows,
        scrollMargin = 0,
        topInset = 0,
        bottomInset = 0,
    } = opts;
    if (totalRows <= 0 || viewportHeight <= 0 || rowIndex < 0 || rowIndex >= totalRows) {
        return null;
    }

    const rowStride = rowHeight + gapY;
    const rowTop = scrollMargin + rowIndex * rowStride;
    const rowBottom = rowTop + rowHeight;
    const viewTop = scrollTop + topInset;
    const viewBottom = scrollTop + viewportHeight - bottomInset;
    if (rowBottom <= viewTop || rowTop >= viewBottom) {
        return null;
    }

    const usableHeight = Math.max(1, viewportHeight - topInset - bottomInset);
    const ratio = (rowTop + rowHeight / 2 - viewTop) / usableHeight;
    return Math.max(0, Math.min(1, ratio));
}

/** 计算将指定行滚动到可见/居中/比例锚定位置时的目标 `scrollTop`。 */
export function computeScrollTargetForRow(rowIndex: number, opts: ScrollTargetOptions): number {
    const {
        scrollTop,
        viewportHeight,
        rowHeight,
        gapY,
        totalRows,
        scrollMargin = 0,
        topInset = 0,
        bottomInset = 0,
        align = 'nearest',
        anchorRatio = 0.5,
        edgeAlign = false,
    } = opts;
    if (totalRows <= 0 || viewportHeight <= 0) return 0;

    const clampedRow = Math.max(0, Math.min(totalRows - 1, rowIndex));
    const rowStride = rowHeight + gapY;
    const totalGridHeight = totalRows * rowHeight + Math.max(0, totalRows - 1) * gapY;
    const contentHeight = opts.scrollHeight ?? (scrollMargin + totalGridHeight + bottomInset);
    const maxScroll = Math.max(0, contentHeight - viewportHeight);

    if (edgeAlign && align !== 'ratio') {
        if (clampedRow === 0) return 0;
        if (clampedRow === totalRows - 1) return maxScroll;
    }

    const rowTop = scrollMargin + clampedRow * rowStride;
    const rowBottom = rowTop + rowHeight;

    let target = scrollTop;
    if (align === 'ratio') {
        const usableHeight = Math.max(1, viewportHeight - topInset - bottomInset);
        const safeRatio = Number.isFinite(anchorRatio) ? Math.max(0, Math.min(1, anchorRatio)) : 0.5;
        target = rowTop + rowHeight / 2 - (topInset + safeRatio * usableHeight);
    } else if (align === 'center') {
        const usableHeight = Math.max(1, viewportHeight - topInset - bottomInset);
        target = rowTop + rowHeight / 2 - (topInset + usableHeight / 2);
    } else if (align === 'start') {
        target = rowTop - topInset;
    } else if (align === 'end') {
        target = rowBottom - (viewportHeight - bottomInset);
    } else {
        const viewTop = scrollTop + topInset;
        const viewBottom = scrollTop + viewportHeight - bottomInset;
        if (rowTop < viewTop) {
            target = rowTop - topInset;
        } else if (rowBottom > viewBottom) {
            target = rowBottom - (viewportHeight - bottomInset);
        }
    }

    return Math.max(0, Math.min(maxScroll, target));
}
