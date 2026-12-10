import assert from 'node:assert/strict';
import test from 'node:test';
import {
    MAX_VIRTUAL_CANVAS_HEIGHT,
    computeColWidth,
    computeGridCols,
    computeGridRowMetrics,
    computeScaleAnchorRow,
    computeScrollScale,
    computeScrollTargetForRow,
    logicalToPhysicalScrollTop,
    physicalToLogicalScrollTop,
    rowTopOf,
    stepGridIndex,
    visibleRowRange,
} from '@/utils/virtualGrid';
import { clearThumbPrefetch, markThumbReady, mountThumbImg, prefetchPayloadThumbs } from '@/utils/thumbPipeline';

test('computeGridCols：固定列数、自适应列数与 maxCols 上限', () => {
    assert.equal(computeGridCols(1200, 360, 12, 8), 8);
    assert.equal(computeGridCols(1200, 360, 12, 12), 12);
    // 自适应：floor((1200 + 12) / (360 + 12)) = 3
    assert.equal(computeGridCols(1200, 360, 12), 3);
    // 演员墙：min 120, gap 12, maxCols 8 -> 宽屏锁定 8 列，窄屏降档到 6 列
    assert.equal(computeGridCols(1400, 120, 12, undefined, 8), 8);
    assert.equal(computeGridCols(900, 120, 12, undefined, 8), 6);
    // 极窄或未测量宽度安全兜底为 1 列
    assert.equal(computeGridCols(100, 360, 12), 1);
    assert.equal(computeGridCols(0, 360, 12), 1);
});

test('computeColWidth 与 computeGridRowMetrics：精确列宽、总行数与末行无尾隙总高度', () => {
    // 8 列、gap=12、宽=1044 -> (1044 - 7*12)/8 = 960/8 = 120
    assert.equal(computeColWidth(1044, 8, 12), 120);

    const empty = computeGridRowMetrics(0, 6, 140, 12);
    assert.deepEqual(empty, {
        cols: 6,
        totalRows: 0,
        rowHeight: 140,
        gapY: 12,
        rowStride: 152,
        totalHeight: 0,
    });

    // 13 项、6 列 -> 3 行，高 3*140 + 2*12 = 444
    const m = computeGridRowMetrics(13, 6, 140, 12);
    assert.equal(m.totalRows, 3);
    assert.equal(m.rowStride, 152);
    assert.equal(m.totalHeight, 444);
    assert.equal(rowTopOf(0, m.rowStride), 0);
    assert.equal(rowTopOf(2, m.rowStride), 304);

    // 行高随窗宽变化时 rowTop 与 totalHeight 同步精准更新
    const m2 = computeGridRowMetrics(13, 6, 180, 12);
    assert.equal(rowTopOf(2, m2.rowStride), 384);
    assert.equal(m2.totalHeight, 3 * 180 + 2 * 12);
});

test('stepGridIndex：左右行内停驻、上下跨行、残行自动钳位', () => {
    // 10 项、4 列：
    // [0, 1, 2, 3]
    // [4, 5, 6, 7]
    // [8, 9]
    const n = 10;
    const cols = 4;

    // 左右越界停在当前行
    assert.equal(stepGridIndex(0, 'left', n, cols), 0);
    assert.equal(stepGridIndex(3, 'right', n, cols), 3);
    assert.equal(stepGridIndex(4, 'left', n, cols), 4);
    assert.equal(stepGridIndex(9, 'right', n, cols), 9);
    assert.equal(stepGridIndex(5, 'right', n, cols), 6);
    assert.equal(stepGridIndex(5, 'left', n, cols), 4);

    // 上下越界停住
    assert.equal(stepGridIndex(2, 'up', n, cols), 2);
    assert.equal(stepGridIndex(8, 'down', n, cols), 8);

    // 第 2 行 col=3 (idx=7) 往下落到残行末项 9
    assert.equal(stepGridIndex(7, 'down', n, cols), 9);
    // 第 2 行 col=2 (idx=6) 往下落到残行末项 9
    assert.equal(stepGridIndex(6, 'down', n, cols), 9);
    // 第 2 行 col=1 (idx=5) 往下落到 9，再往上回到 5
    assert.equal(stepGridIndex(5, 'down', n, cols), 9);
    assert.equal(stepGridIndex(9, 'up', n, cols), 5);

    // 空列表与越界索引返回 -1
    assert.equal(stepGridIndex(0, 'down', 0, cols), -1);
    assert.equal(stepGridIndex(-1, 'right', n, cols), -1);
});

test('visibleRowRange：常规滚动、overscan 与 Hero scrollMargin 偏移', () => {
    // 100 行，rowHeight=100, gapY=12 -> rowStride=112，cols=4 -> totalItems=400
    const totalRows = 100;
    const stride = 112;
    const gapY = 12;

    // 1) scrollTop = 0, viewport = 350, overscan = 2
    // 行 0: [0,100], 行 1: [112,212], 行 2: [224,324], 行 3: [336,436] -> 0..3 可见，render 0..5
    const r0 = visibleRowRange(0, 350, totalRows, stride, 2, 0, gapY, 400, 4);
    assert.equal(r0.startRow, 0);
    assert.equal(r0.endRow, 3);
    assert.equal(r0.renderStartRow, 0);
    assert.equal(r0.renderEndRow, 5);
    assert.equal(r0.startIndex, 0);
    assert.equal(r0.endIndex, 23);

    // 2) 带 Hero scrollMargin = 400：scrollTop = 0, viewport = 500
    // localTop = -400, localBottom = 100 -> 行 0 可见，render 0..2
    const rHeroTop = visibleRowRange(0, 500, totalRows, stride, 2, 400, gapY, 400, 4);
    assert.equal(rHeroTop.startRow, 0);
    assert.equal(rHeroTop.endRow, 0);
    assert.equal(rHeroTop.renderStartRow, 0);
    assert.equal(rHeroTop.renderEndRow, 2);

    // 3) 大 Hero scrollMargin = 900：scrollTop = 0, viewport = 800
    // localBottom = -100（网格尚在视口下方 100px），但 overscan=3 仍应预挂载前几行避免瞬间滚出白屏
    const rHeroTall = visibleRowRange(0, 800, totalRows, stride, 3, 900, gapY, 400, 4);
    assert.equal(rHeroTall.endRow, -1);
    assert.equal(rHeroTall.renderStartRow, 0);
    assert.equal(rHeroTall.renderEndRow, 2);

    // 4) 中段滚动：scrollTop = 1000, scrollMargin = 400 -> localTop = 600, localBottom = 1100
    // 行 5: [560,660], 行 9: [1008,1108]
    const rMid = visibleRowRange(1000, 500, totalRows, stride, 2, 400, gapY, 400, 4);
    assert.equal(rMid.startRow, 5);
    assert.equal(rMid.endRow, 9);
    assert.equal(rMid.renderStartRow, 3);
    assert.equal(rMid.renderEndRow, 11);

    // 5) 末行索引截断：末行仅有 1 个条目（397 项，cols=4 -> 行 99 只有 idx=396）
    // 网格底部的合法 scrollTop = 400 + (100 * 100 + 99 * 12) - 500 = 11088
    const rEnd = visibleRowRange(11088, 500, totalRows, stride, 2, 400, gapY, 397, 4);
    assert.equal(rEnd.renderEndRow, 99);
    assert.equal(rEnd.endIndex, 396);
});

test('computeScrollTargetForRow：edgeAlign、吸顶避让 topInset 与居中对齐', () => {
    // 20 行, rowHeight=100, gapY=12 -> gridHeight = 20*100 + 19*12 = 2228
    // scrollMargin=18, bottomInset=6, viewport=500, scrollHeight=2252 (maxScroll=1752)
    const base = {
        scrollTop: 400,
        viewportHeight: 500,
        rowHeight: 100,
        gapY: 12,
        totalRows: 20,
        scrollHeight: 2252,
        scrollMargin: 18,
        topInset: 6,
        bottomInset: 6,
    };

    // edgeAlign: 首行直达 0，末行直达 maxScroll
    assert.equal(computeScrollTargetForRow(0, { ...base, edgeAlign: true }), 0);
    assert.equal(computeScrollTargetForRow(19, { ...base, edgeAlign: true }), 1752);

    // 非 edgeAlign（如演员主页顶部有吸顶 .works-bar 避让 topInset=68）：
    // 行 0 在 scrollMargin=360 处，若当前 scrollTop=330，应向上回滚到 360-68=292，而不是回 0
    assert.equal(
        computeScrollTargetForRow(0, {
            scrollTop: 330,
            viewportHeight: 600,
            rowHeight: 140,
            gapY: 12,
            totalRows: 20,
            scrollHeight: 3400,
            scrollMargin: 360,
            topInset: 68,
            bottomInset: 12,
            edgeAlign: false,
        }),
        292,
    );

    // center 对齐：第 10 行中心 = 18 + 10*112 + 50 = 1188；可用视口中心 = 6 + (500-12)/2 = 250 -> 938
    assert.equal(computeScrollTargetForRow(10, { ...base, align: 'center' }), 938);
});

test('computeScrollScale 与物理/逻辑坐标双向换算：1:1 零开销与 20 万行超限压缩', () => {
    // 1) 未超限：1:1 直出
    const sNormal = computeScrollScale(500_000, 800);
    assert.equal(sNormal.isScaled, false);
    assert.equal(sNormal.scale, 1);
    assert.equal(sNormal.canvasHeight, 500_000);
    assert.equal(physicalToLogicalScrollTop(12345, 200, sNormal), 12345);
    assert.equal(logicalToPhysicalScrollTop(12345, 200, sNormal), 12345);

    // 2) 20 万行 × 156px ≈ 31,200,000px（超出 Chromium 安全上限）
    const m = computeGridRowMetrics(200_000 * 6, 6, 144, 12);
    const viewport = 800;
    const scrollMargin = 100;
    const sScaled = computeScrollScale(m.totalHeight, viewport);
    assert.equal(sScaled.isScaled, true);
    assert.equal(sScaled.canvasHeight, MAX_VIRTUAL_CANVAS_HEIGHT);

    // header 区保持 1:1
    assert.equal(physicalToLogicalScrollTop(50, scrollMargin, sScaled), 50);
    assert.equal(logicalToPhysicalScrollTop(50, scrollMargin, sScaled), 50);

    // 底部边界对齐：物理最大滚动精确映射到逻辑最大滚动
    const maxPhys = scrollMargin + MAX_VIRTUAL_CANVAS_HEIGHT - viewport;
    const maxLog = scrollMargin + m.totalHeight - viewport;
    assert.ok(Math.abs(physicalToLogicalScrollTop(maxPhys, scrollMargin, sScaled) - maxLog) < 1e-6);
    assert.ok(Math.abs(logicalToPhysicalScrollTop(maxLog, scrollMargin, sScaled) - maxPhys) < 1e-6);

    // 锚定行在区间内保持稳定不重锚，大跨度才推进
    const a1 = computeScaleAnchorRow(120_000, m.rowStride, 0, true);
    assert.ok(a1 > 0 && a1 <= 120_000);
    assert.equal(computeScaleAnchorRow(120_100, m.rowStride, a1, true), a1);
});

test('thumbPipeline：无 DOM 环境安全降级与快速滚动零请求', () => {
    assert.doesNotThrow(() => {
        markThumbReady('');
        markThumbReady(undefined);
        markThumbReady('http://127.0.0.1:3060/thumb?k=demo-1');
        mountThumbImg(null);
        mountThumbImg(undefined);
        clearThumbPrefetch('test-scope');
    });

    let queried = 0;
    prefetchPayloadThumbs(
        'test-scope',
        { startRow: 0, endRow: 2, startIndex: 0, endIndex: 17, cols: 6, isFastScrolling: true },
        () => {
            queried += 1;
            return 'http://127.0.0.1:3060/thumb?k=should-skip';
        },
    );
    assert.equal(queried, 0);
});
