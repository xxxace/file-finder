/**
 * 虚拟网格索引版键盘选择器：基于 `cols` 与数组索引纯数学步进，配合命令式 `[data-cursor]` 零重渲染高亮。
 *
 * 与已删除的 `useGridCursor.ts`（按 DOM `offsetTop` 分行的那一版）的差异：
 * - 不扫描 DOM `offsetTop` 分行，行外被卸载的条目也能精确步进与定位；
 * - 支持稀疏分页数据源（`totalCount` + `getItem` + `indexOfKey`）；
 * - 滚动/数据刷新导致视口行重新挂载时自动重刷 `[data-cursor]` 标记。
 */
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
// ⚠️ 必须显式 `/index`：测试用 esbuild 解析目录导入会在 Windows 上失败（Cannot read file "src/utils"）
import { isGridKeyBlocked } from '@/utils/index';
import {
    computeRowViewportRatio,
    stepGridIndex,
    type GridDir,
    type GridLayoutChangePayload,
    type ScrollAlign,
} from '@/utils/virtualGrid';
import { useCursorMark } from './cursorMark';

type RefLike<T> = { value: T };
type ComputedRefLike<T> = { readonly value: T };

export interface VirtualGridHostHandle {
    scrollToIndex: (
        index: number,
        opts?: { align?: ScrollAlign; anchorRatio?: number; smooth?: boolean; edgeAlign?: boolean },
    ) => void;
    /** 还原整屏状态用（`VirtualGrid` 已 expose；外部宿主模式同样可用） */
    scrollTo?: (y: number, opts?: { smooth?: boolean }) => void;
    getScrollTop?: () => number;
    getMaxScrollTop?: () => number;
    getCols: () => number;
    getHostEl: () => HTMLElement | null;
    getFirstVisibleIndex?: () => number;
}

/** `restoreView` 的等待上限（帧）。40 帧 ≈ 0.66s，覆盖一次分页 IPC 往返 + 卡片重建。 */
const RESTORE_FRAMES = 40;
/**
 * `restoreView` 的总时间预算（ms）。
 * ⚠️ 光有帧数不够：窗口隐藏时 rAF 停摆、`setTimeout` 也被钳到 1s/次 —— 没有总预算的话
 * 40 帧能拖到几十秒，期间 `restoring` 一直为 true，调用方的 `onActivated` 收不了尾。
 */
const RESTORE_BUDGET_MS = 700;

export function useVirtualGridCursor<T>(deps: {
    /** 全量条目数组（密集数组模式） */
    fileList?: ComputedRefLike<readonly T[]>;
    /** 稀疏列表总长度（稀疏分页模式） */
    totalCount?: ComputedRefLike<number>;
    /** 稀疏读取指定索引条目（缺省读 `fileList.value[index]`） */
    getItem?: (index: number) => T | undefined;
    /** 条目唯一标识，须与节点 `:data-key` 一致 */
    keyOf: (item: T) => string;
    /** 根据 key 反查索引（稀疏模式建议传入，缺省遍历 `fileList`） */
    indexOfKey?: (key: string) => number;
    /** `VirtualGrid` 组件实例 ref */
    gridRef: RefLike<VirtualGridHostHandle | null>;
    /** 预览/详情浮层是否打开（必须传函数以避免 TDZ） */
    isPreviewOpen: () => boolean;
    /** 当前页/组件是否激活且未被遮挡 */
    isActive?: () => boolean;
    /** 回车确认 */
    onConfirm: (item: T, index: number) => void;
    /** 空格预览 */
    onPreview: (item: T, index: number) => void;
    /** 上下文菜单键（Shift+F10 / ContextMenu）：由页面决定定位与回退；未传时该键不接管 */
    onContextMenu?: (item: T | undefined, index: number, e: KeyboardEvent) => void;
    /** 首行滚到容器顶 / 末行滚到容器底（默认 `true`；顶部有 Hero 区块时设 `false`） */
    edgeAlign?: boolean;
    /** 若步进落到未加载索引时的可选预加载回调 */
    ensureIndexLoaded?: (index: number) => Promise<void> | void;
    /** 稀疏分页版本号变化时自动重刷 DOM `[data-cursor]` 标记 */
    dataVersion?: ComputedRefLike<number | string>;
}) {
    const {
        fileList,
        totalCount,
        getItem,
        keyOf,
        indexOfKey,
        gridRef,
        isPreviewOpen,
        isActive,
        onConfirm,
        onPreview,
        onContextMenu,
        edgeAlign = true,
        ensureIndexLoaded,
        dataVersion,
    } = deps;

    const cursorKey = ref('');
    const cursorIdx = ref(-1);
    const mark = useCursorMark(() => gridRef.value?.getHostEl() ?? null);
    /**
     * 正在按快照还原整屏（`restoreView` 期间）。
     * 期间**不许任何"自动落光标"的逻辑插手** —— 典型是数据从 0 变回 N 时，
     * 计数监听会把光标落到首个可见格（`activateCursor`），正好把刚还原的 key 冲掉。
     */
    let restoring = false;
    /** 还原代次：并发的第二次 restoreView 顶掉第一次（第一次的 finally 不得清掉第二次的闸门） */
    let restoreRun = 0;

    const effectiveCount = computed(() => {
        if (totalCount) return Math.max(0, totalCount.value);
        return fileList?.value.length ?? 0;
    });

    const readItem = (index: number): T | undefined => {
        if (index < 0 || index >= effectiveCount.value) return undefined;
        if (getItem) return getItem(index);
        return fileList?.value[index];
    };

    const findIndexByKey = (key: string): number => {
        if (!key) return -1;
        if (indexOfKey) return indexOfKey(key);
        const list = fileList?.value;
        if (!list) return -1;
        return list.findIndex((item) => keyOf(item) === key);
    };

    const resolveCursorIndex = (): number => {
        if (cursorKey.value) {
            const byKey = findIndexByKey(cursorKey.value);
            if (byKey >= 0) return byKey;
        }
        const idx = cursorIdx.value;
        if (idx >= 0 && idx < effectiveCount.value) {
            const item = readItem(idx);
            if (item === undefined) return idx;
            if (!cursorKey.value || keyOf(item) === cursorKey.value) return idx;
        }
        return -1;
    };

    const cursorIndex = computed(() => resolveCursorIndex());
    const cursorItem = computed<T | undefined>(() => {
        const idx = cursorIndex.value;
        return idx >= 0 ? readItem(idx) : undefined;
    });

    let syncedKey = '';
    /**
     * 缩放会话内的视口相对位置锚点（类似文本编辑器的 Sticky Column）。
     * 首次缩放时从缩放前快照采样并锁存，连续拖拽或“缩小→放大”往返始终复用同一比例；
     * 仅在用户主动移动光标、主动滚动或数据变化时清除。
     */
    let pinnedRatio: number | null = null;
    let pinnedForKey = '';
    let anchoredScrollTop: number | null = null;
    const clearPinnedRatio = () => {
        pinnedRatio = null;
        pinnedForKey = '';
        anchoredScrollTop = null;
    };

    const syncMark = () => {
        const key = cursorKey.value;
        if (!key) {
            mark.dispose();
            syncedKey = '';
            return;
        }
        // apply 内部已经查过一次 DOM，把命中结果带出来 —— 别再为了"确认节点在不在"
        // 全宿主 querySelector 第二遍（一次按键 4~6 次扫描，38 张卡就是上千次节点比较）。
        const hit = mark.apply(key);
        syncedKey = key;
        // 仅当目标节点尚未在 DOM 中时（如大跨度跳页后）再等 nextTick 补刷
        if (!hit) {
            void nextTick(() => {
                if (cursorKey.value) mark.refresh(cursorKey.value);
            });
        }
    };

    const hydrateKeyFromIdx = () => {
        if (cursorKey.value || cursorIdx.value < 0) return;
        const item = readItem(cursorIdx.value);
        if (item) cursorKey.value = keyOf(item);
    };

    const refreshMark = () => {
        hydrateKeyFromIdx();
        void nextTick(() => {
            hydrateKeyFromIdx();
            if (cursorKey.value) mark.refresh(cursorKey.value);
            else mark.dispose();
        });
    };

    watch(cursorKey, (k) => {
        if (k !== pinnedForKey) clearPinnedRatio();
        // focusCursorByIndex 结尾已经同步 syncMark 过同一个 key ⇒ 这次 post 回调直接跳过。
        // 不加这道判断就是每次按键多扫一遍宿主 DOM（38 张卡 ≈ 300+ 节点）。
        if (syncedKey === cursorKey.value) return;
        syncMark();
    }, { flush: 'post' });

    let locateTimer = 0;
    let repeatTimer = 0;
    const clearRepeatClass = () => {
        window.clearTimeout(repeatTimer);
        repeatTimer = 0;
        gridRef.value?.getHostEl()?.classList.remove('is-key-repeat');
    };
    const markKeyRepeat = () => {
        const box = gridRef.value?.getHostEl();
        if (!box) return;
        box.classList.add('is-key-repeat');
        window.clearTimeout(repeatTimer);
        repeatTimer = window.setTimeout(() => box.classList.remove('is-key-repeat'), 120);
    };
    const clearLocating = () => {
        window.clearTimeout(locateTimer);
        locateTimer = 0;
        clearRepeatClass();
        gridRef.value?.getHostEl()?.classList.remove('is-locating');
    };

    const scrollToIdx = (
        index: number,
        opts: { align?: ScrollAlign; anchorRatio?: number; smooth?: boolean } = {},
    ) => {
        gridRef.value?.scrollToIndex(index, {
            align: opts.align ?? 'nearest',
            anchorRatio: opts.anchorRatio,
            smooth: opts.smooth === true,
            edgeAlign,
        });
    };

    const focusCursorByIndex = (
        index: number,
        opts: { scroll?: boolean; smooth?: boolean; align?: 'nearest' | 'center' | 'start' | 'end' } = {},
    ) => {
        if (index < 0 || index >= effectiveCount.value) return;
        clearPinnedRatio();
        const item = readItem(index);
        cursorIdx.value = index;
        cursorKey.value = item ? keyOf(item) : '';
        if (!item) void ensureIndexLoaded?.(index);
        if (opts.scroll !== false) {
            scrollToIdx(index, { align: opts.align ?? 'nearest', smooth: opts.smooth });
        }
        syncMark();
    };

    const focusCursor = (
        key: string,
        opts: { scroll?: boolean; smooth?: boolean; align?: 'nearest' | 'center' | 'start' | 'end' } = {},
    ) => {
        if (!key) return;
        clearPinnedRatio();
        const idx = findIndexByKey(key);
        cursorKey.value = key;
        if (idx >= 0) {
            cursorIdx.value = idx;
            if (opts.scroll !== false) {
                scrollToIdx(idx, { align: opts.align ?? 'nearest', smooth: opts.smooth });
            }
        }
        syncMark();
    };

    /**
     * 网格几何变化（窗口缩放 / 侧栏折叠）后的光标复位。
     *
     * 有 `payload.prev` 时按缩放前光标所在行的可用视口相对比例 `pinnedRatio` 锚定复位，
     * 保证连续缩放或“缩小→放大”往返后光标停在视口原位；若期间因触底/触顶被钳制，
     * 仍保留同一 `pinnedRatio` 供恢复尺寸时还原，直到用户主动滚动或移动光标才清除。
     * 缩放前已在视口外（或无前置快照）时退回 `nearest` 保持现有带回逻辑。
     */
    const onGridLayoutChange = (payload?: GridLayoutChangePayload) => {
        if (restoring) return;
        hydrateKeyFromIdx();
        const key = cursorKey.value;
        const idx = resolveCursorIndex();
        if (!key || idx < 0) return;

        if (pinnedForKey && pinnedForKey !== key) {
            clearPinnedRatio();
        }

        const prev = payload?.prev ?? null;
        const current = payload?.current ?? null;

        // 兜底识别无用户输入事件的程序化滚动（如外部调用 scrollTo(0) 回到顶部），
        // 但允许浏览器因容器变高而把原本触底的 scrollTop 钳制到新的 maxScrollTop。
        if (pinnedRatio !== null && anchoredScrollTop !== null && prev) {
            const drifted = Math.abs(prev.scrollTop - anchoredScrollTop) > 2;
            const clampedAtPrevMax = anchoredScrollTop > prev.maxScrollTop - 2
                && Math.abs(prev.scrollTop - prev.maxScrollTop) <= 2;
            const clampedAtCurMax = current !== null
                && anchoredScrollTop > current.maxScrollTop - 2
                && Math.abs(prev.scrollTop - current.maxScrollTop) <= 2;
            if (drifted && !clampedAtPrevMax && !clampedAtCurMax) {
                clearPinnedRatio();
            }
        }

        if (pinnedRatio === null && prev && prev.cols > 0 && prev.viewportHeight > 0) {
            const prevRow = Math.floor(idx / prev.cols);
            const sampled = computeRowViewportRatio(prevRow, {
                scrollTop: prev.scrollTop,
                viewportHeight: prev.viewportHeight,
                rowHeight: prev.rowHeight,
                gapY: prev.gapY,
                totalRows: prev.totalRows,
                scrollMargin: prev.scrollMargin,
                topInset: prev.topInset,
                bottomInset: prev.bottomInset,
            });
            if (sampled !== null) {
                pinnedRatio = sampled;
                pinnedForKey = key;
            }
        }

        if (pinnedRatio !== null) {
            scrollToIdx(idx, { align: 'ratio', anchorRatio: pinnedRatio });
            anchoredScrollTop = gridRef.value?.getScrollTop?.() ?? null;
        } else {
            scrollToIdx(idx, { align: 'nearest' });
        }
        refreshMark();
    };

    const startLocatingFlash = () => {
        const box = gridRef.value?.getHostEl();
        if (!box) return;
        box.classList.add('is-locating');
        window.clearTimeout(locateTimer);
        locateTimer = window.setTimeout(() => box.classList.remove('is-locating'), 600);
    };

    /** 落焦点 + 滚进视口 + 600ms 容器 `.is-locating` 压暗其余格 */
    const revealCursor = async (key: string, align: 'nearest' | 'center' = 'nearest') => {
        if (!key) return;
        noteIntent();
        focusCursor(key, { scroll: true, smooth: false, align });
        await nextTick();
        mark.refresh(key);
        startLocatingFlash();
    };

    /** 按索引落焦点 + 滚进视口 + 600ms 压暗闪烁（稀疏分页友好） */
    const revealCursorByIndex = async (index: number, align: 'nearest' | 'center' = 'center') => {
        if (index < 0 || index >= effectiveCount.value) return;
        noteIntent();
        await ensureIndexLoaded?.(index);
        focusCursorByIndex(index, { scroll: true, smooth: false, align });
        await nextTick();
        if (cursorKey.value) mark.refresh(cursorKey.value);
        startLocatingFlash();
    };

    const activateCursor = () => {
        if (restoring) return;
        if (effectiveCount.value <= 0) return;
        const firstIdx = gridRef.value?.getFirstVisibleIndex?.() ?? 0;
        const safeIdx = Math.max(0, Math.min(effectiveCount.value - 1, firstIdx));
        // 数据还没到（稀疏分页）就别动光标：`focusCursorByIndex` 会因为读不到条目把 key 清空，
        // 等于把"页切回来还记得的那一格"直接抹掉。等数据到了，计数监听会再叫一次。
        if (!readItem(safeIdx)) return;
        focusCursorByIndex(safeIdx, { scroll: false });
    };

    const moveCursor = (dir: GridDir, smooth = false) => {
        noteIntent();
        const total = effectiveCount.value;
        if (total <= 0) return;
        const idx = resolveCursorIndex();
        if (idx < 0) {
            activateCursor();
            return;
        }
        const cols = Math.max(1, gridRef.value?.getCols() ?? 1);
        const nextIdx = stepGridIndex(idx, dir, total, cols);
        if (nextIdx !== idx && nextIdx >= 0) {
            focusCursorByIndex(nextIdx, { scroll: true, smooth });
        }
    };

    // ── 键盘处理 ──────────────────────────────────────────────────────────
    const DIR_KEYS: Record<string, GridDir> = {
        ArrowUp: 'up',
        ArrowDown: 'down',
        ArrowLeft: 'left',
        ArrowRight: 'right',
    };

    // 50ms 低于 Windows 2×33.3ms 连发间隔，避免定时器抖动偶发跳过一拍造成节奏卡顿
    const MOVE_REPEAT_MIN_MS = 50;
    let lastMoveAt = 0;

    const onGridKeydown = (e: KeyboardEvent) => {
        if (isActive && !isActive()) return;
        if (e.key === 'Enter') {
            if (isPreviewOpen()) return;
            if (isGridKeyBlocked(e)) return;
            if (e.repeat) return;
            const idx = resolveCursorIndex();
            const item = idx >= 0 ? readItem(idx) : undefined;
            if (!item) return;
            e.preventDefault();
            onConfirm(item, idx);
            return;
        }
        if (e.key === ' ') {
            if (isPreviewOpen()) return;
            if (isGridKeyBlocked(e)) return;
            if (e.repeat) return;
            const idx = resolveCursorIndex();
            const item = idx >= 0 ? readItem(idx) : undefined;
            if (!item) return;
            e.preventDefault();
            onPreview(item, idx);
            return;
        }
        // Shift+F10 / 菜单键与鼠标右键同一入口：屏幕键盘用户没有右键可点
        if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10' && !e.altKey && !e.ctrlKey && !e.metaKey)) {
            if (!onContextMenu || isPreviewOpen() || isGridKeyBlocked(e) || e.repeat) return;
            const idx = resolveCursorIndex();
            const item = idx >= 0 ? readItem(idx) : undefined;
            e.preventDefault();
            onContextMenu(item, idx, e);
            return;
        }
        const dir = DIR_KEYS[e.key];
        if (!dir) {
            if (
                (e.key === 'PageUp' || e.key === 'PageDown' || e.key === 'Home' || e.key === 'End')
                && !e.altKey
                && !isPreviewOpen()
                && !isGridKeyBlocked(e)
            ) {
                clearPinnedRatio();
            }
            return;
        }
        if (e.altKey) return;
        if (isGridKeyBlocked(e)) return;
        if (isPreviewOpen()) return;
        e.preventDefault();
        // ⚠️ 顺序要紧：**先移动（内部要读 scrollTop / clientHeight），再改 class**。
        // 反过来就是"改完 class 立刻读几何" —— class 落在祖先上会让整棵子树样式失效，
        // 紧接着的几何读取就被迫跑一次完整布局。长按连发 30+/s，每拍一次。
        const repeat = e.repeat;
        if (repeat) {
            const now = performance.now();
            if (now - lastMoveAt < MOVE_REPEAT_MIN_MS) return;
            lastMoveAt = now;
        }
        // 长按连发走同步同帧滚动，保证蓝框锁定在视口边缘同一位置不滞后抽搐；单击保留平滑过渡
        moveCursor(dir, !repeat);
        if (repeat) markKeyRepeat();
        else clearRepeatClass();
    };

    const onGridKeyup = (e: KeyboardEvent) => {
        if (DIR_KEYS[e.key]) clearRepeatClass();
    };

    const onHostPointerDown = (e: PointerEvent) => {
        const host = gridRef.value?.getHostEl();
        if (!host || e.target !== host || typeof host.getBoundingClientRect !== 'function') return;
        const rect = host.getBoundingClientRect();
        if (e.clientX - rect.left >= host.clientWidth || e.clientY - rect.top >= host.clientHeight) {
            clearPinnedRatio();
        }
    };

    watch(
        () => gridRef.value?.getHostEl() ?? null,
        (host, _prev, onCleanup) => {
            if (!host || typeof host.addEventListener !== 'function') return;
            host.addEventListener('wheel', clearPinnedRatio, { passive: true });
            host.addEventListener('touchmove', clearPinnedRatio, { passive: true });
            host.addEventListener('pointerdown', onHostPointerDown, { passive: true });
            onCleanup(() => {
                host.removeEventListener('wheel', clearPinnedRatio);
                host.removeEventListener('touchmove', clearPinnedRatio);
                host.removeEventListener('pointerdown', onHostPointerDown);
            });
        },
        { immediate: true, flush: 'post' },
    );

    onMounted(() => {
        window.addEventListener('keydown', onGridKeydown);
        window.addEventListener('keyup', onGridKeyup);
    });

    const dispose = () => {
        restoreRun += 1;
        clearPinnedRatio();
        clearLocating();
        window.removeEventListener('keydown', onGridKeydown);
        window.removeEventListener('keyup', onGridKeyup);
        mark.dispose();
    };

    onUnmounted(dispose);

    let armed = false;
    const noteIntent = () => { armed = true; };
    const takeIntent = () => { const had = armed; armed = false; return had; };

    watch(
        effectiveCount,
        (n) => {
            if (n <= 0) {
                clearPinnedRatio();
                cursorIdx.value = -1;
                mark.dispose();
                return;
            }
            if (takeIntent() && resolveCursorIndex() < 0) {
                void nextTick(activateCursor);
            } else {
                refreshMark();
            }
        },
    );

    if (dataVersion) {
        watch(
            () => dataVersion.value,
            () => {
                clearPinnedRatio();
                refreshMark();
            },
            { flush: 'post' },
        );
    }

    const setCursorKey = (key: string, indexHint?: number) => {
        clearPinnedRatio();
        cursorKey.value = key;
        if (indexHint !== undefined) {
            cursorIdx.value = indexHint;
        } else {
            cursorIdx.value = key ? findIndexByKey(key) : -1;
        }
        refreshMark();
    };

    const setCursorByIndex = (index: number) => {
        clearPinnedRatio();
        if (index < 0 || index >= effectiveCount.value) {
            cursorIdx.value = -1;
            cursorKey.value = '';
            mark.dispose();
            return;
        }
        const item = readItem(index);
        cursorIdx.value = index;
        cursorKey.value = item ? keyOf(item) : '';
        refreshMark();
    };

    /**
     * 还原"离开这一屏时的样子"：滚动位置精确回到 `scrollY`，环回到原来那一格。
     *
     * ⚠️ 与 `revealCursor` 的语义差别：这里**不把光标滚进视口**。判据是"还原当时状态"——
     * 离开前它在视口外，回来也该在视口外（环照打，视图不动）。所以全程只写 `scrollY`。
     *
     * 为什么要按帧轮询、不能写一次 scrollTop 就完事 —— 三个异步源：
     * 1. 稀疏分页：`indexOfKey` 只认**已加载的页**，光标那格的数据可能还没回来；
     * 2. 卡片重建：数据到达 / 缓存失效会让行节点重建，命令式 `[data-cursor]` 跟着消失；
     * 3. 高度会被钳：条数或查询桶变了，同一个 scrollY 指向的位置也会变。
     *
     * 用户在这期间自己动了（换了光标 / 滚动偏离我们写的值）⇒ 立刻让位，绝不跟人抢。
     */
    const restoreView = async (state: {
        scrollY: number;
        cursorKey: string;
    }): Promise<{ scrollY: number; after: number; frames: number; marked: boolean }> => {
        const key = state.cursorKey;
        const targetY = Math.max(0, state.scrollY);
        const my = ++restoreRun;
        let frames = 0;
        let marked = false;
        restoring = true;
        clearPinnedRatio();
        // 还原就是"用户要回到那一格"，之前攒下的"落光标"意图作废 —— 否则数据从 0 变回 N 时
        // 计数监听会把光标落到首个可见格，正好冲掉刚还原的 key。
        armed = false;
        /** 让出一帧；⚠️ 窗口隐藏/最小化时 rAF **不回调**，裸等会永远卡住（`finally` 也跑不到，
         *  `restoring` 永久 true、调用方的 `await` 永不返回）⇒ 必须带超时兜底。 */
        const yieldFrame = () => new Promise<void>((resolve) => {
            let done = false;
            const finish = () => {
                if (done) return;
                done = true;
                resolve();
            };
            requestAnimationFrame(finish);
            window.setTimeout(finish, 48);
        });
        const deadline = performance.now() + RESTORE_BUDGET_MS;
        try {
            setCursorKey(key);
            gridRef.value?.scrollTo?.(targetY);
            let written = gridRef.value?.getScrollTop?.() ?? targetY;
            let writes = 0;
            for (let i = 0; i < RESTORE_FRAMES && performance.now() < deadline; i++) {
                frames = i + 1;
                await nextTick();
                if (my !== restoreRun) {
                    return { scrollY: targetY, after: gridRef.value?.getScrollTop?.() ?? 0, frames, marked };
                }
                if (key && cursorKey.value !== key) {
                    return { scrollY: targetY, after: gridRef.value?.getScrollTop?.() ?? 0, frames, marked };
                }
                const now = gridRef.value?.getScrollTop?.() ?? targetY;
                const positionOk = Math.abs(now - targetY) <= 2;
                marked = !key || mark.apply(key);
                if (positionOk && marked) {
                    return { scrollY: targetY, after: now, frames, marked };
                }
                if (!positionOk) {
                    // 优先用 VirtualGrid 解析算出的逻辑 maxScroll（零 DOM 回流且兼容超大规模缩放模式），缺省才读宿主
                    const maxScroll = gridRef.value?.getMaxScrollTop?.()
                        ?? (() => {
                            const host = gridRef.value?.getHostEl?.() ?? null;
                            return host ? Math.max(0, host.scrollHeight - host.clientHeight) : targetY;
                        })();
                    // 偏离我们写入的值 = 有人接管了滚动。唯一例外是内容变短被浏览器钳到底 —— 那不是人干的。
                    if (Math.abs(now - written) > 8 && Math.abs(now - maxScroll) > 2) {
                        return { scrollY: targetY, after: now, frames, marked };
                    }
                    // 内容还不够长时写了也会被钳回去，白跑一次布局；等分页把它撑起来再写
                    if (maxScroll >= targetY - 2 && writes < 8) {
                        writes += 1;
                        gridRef.value?.scrollTo?.(targetY);
                        written = gridRef.value?.getScrollTop?.() ?? targetY;
                    }
                }
                // 分页请求是 IPC / 网络往返 ⇒ 必须让出真正的宏任务时间，只等微任务会空转
                await yieldFrame();
                if (my !== restoreRun) {
                    return { scrollY: targetY, after: gridRef.value?.getScrollTop?.() ?? 0, frames, marked };
                }
            }
            refreshMark();
            return { scrollY: targetY, after: gridRef.value?.getScrollTop?.() ?? 0, frames, marked };
        } finally {
            if (my === restoreRun) restoring = false;
        }
    };

    return {
        cursorKey,
        cursorItem,
        cursorIndex,
        focusCursor: (key: string, opts?: { scroll?: boolean; smooth?: boolean }) => {
            noteIntent();
            focusCursor(key, opts);
        },
        focusCursorByIndex: (index: number, opts?: { scroll?: boolean; smooth?: boolean }) => {
            noteIntent();
            focusCursorByIndex(index, opts);
        },
        revealCursor,
        revealCursorByIndex,
        setCursorKey,
        setCursorByIndex,
        restoreView,
        refreshMark,
        onGridLayoutChange,
        noteIntent,
        dispose,
    };
}
