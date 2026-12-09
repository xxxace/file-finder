/**
 * 虚拟网格索引版键盘选择器：基于 `cols` 与数组索引纯数学步进，配合命令式 `[data-cursor]` 零重渲染高亮。
 *
 * 与旧 `useGridCursor.ts` 的差异：
 * - 不扫描 DOM `offsetTop` 分行，行外被卸载的条目也能精确步进与定位；
 * - 支持稀疏分页数据源（`totalCount` + `getItem` + `indexOfKey`）；
 * - 滚动/数据刷新导致视口行重新挂载时自动重刷 `[data-cursor]` 标记。
 */
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { isGridKeyBlocked } from '@/utils';
import { stepGridIndex, type GridDir } from '@/utils/virtualGrid';
import { useCursorMark } from './cursorMark';

type RefLike<T> = { value: T };
type ComputedRefLike<T> = { readonly value: T };

export interface VirtualGridHostHandle {
    scrollToIndex: (
        index: number,
        opts?: { align?: 'nearest' | 'center' | 'start' | 'end'; smooth?: boolean; edgeAlign?: boolean },
    ) => void;
    getCols: () => number;
    getHostEl: () => HTMLElement | null;
    getFirstVisibleIndex?: () => number;
}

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
        edgeAlign = true,
        ensureIndexLoaded,
        dataVersion,
    } = deps;

    const cursorKey = ref('');
    const cursorIdx = ref(-1);
    const mark = useCursorMark(() => gridRef.value?.getHostEl() ?? null);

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

    const syncMark = () => {
        if (!cursorKey.value) {
            mark.dispose();
            return;
        }
        mark.apply(cursorKey.value);
        // 仅当目标节点尚未在 DOM 中时（如大跨度跳页后）再等 nextTick 补刷，避免重复拆装属性
        const box = gridRef.value?.getHostEl();
        if (!box?.querySelector(`[data-key="${CSS.escape(cursorKey.value)}"]`)) {
            void nextTick(() => {
                if (cursorKey.value) mark.refresh(cursorKey.value);
            });
        }
    };

    const refreshMark = () => {
        void nextTick(() => {
            if (cursorKey.value) mark.refresh(cursorKey.value);
            else mark.dispose();
        });
    };

    watch(cursorKey, () => {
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
        opts: { align?: 'nearest' | 'center' | 'start' | 'end'; smooth?: boolean } = {},
    ) => {
        gridRef.value?.scrollToIndex(index, {
            align: opts.align ?? 'nearest',
            smooth: opts.smooth === true,
            edgeAlign,
        });
    };

    const focusCursorByIndex = (
        index: number,
        opts: { scroll?: boolean; smooth?: boolean; align?: 'nearest' | 'center' | 'start' | 'end' } = {},
    ) => {
        if (index < 0 || index >= effectiveCount.value) return;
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
        if (effectiveCount.value <= 0) return;
        const firstIdx = gridRef.value?.getFirstVisibleIndex?.() ?? 0;
        const safeIdx = Math.max(0, Math.min(effectiveCount.value - 1, firstIdx));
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
        const dir = DIR_KEYS[e.key];
        if (!dir) return;
        if (e.altKey) return;
        if (isGridKeyBlocked(e)) return;
        if (isPreviewOpen()) return;
        e.preventDefault();
        if (e.repeat) {
            const now = performance.now();
            if (now - lastMoveAt < MOVE_REPEAT_MIN_MS) return;
            lastMoveAt = now;
            markKeyRepeat();
        } else {
            clearRepeatClass();
        }
        // 长按连发走同步同帧滚动，保证蓝框锁定在视口边缘同一位置不滞后抽搐；单击保留平滑过渡
        moveCursor(dir, !e.repeat);
    };

    const onGridKeyup = (e: KeyboardEvent) => {
        if (DIR_KEYS[e.key]) clearRepeatClass();
    };

    onMounted(() => {
        window.addEventListener('keydown', onGridKeydown);
        window.addEventListener('keyup', onGridKeyup);
    });

    const dispose = () => {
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
                refreshMark();
            },
            { flush: 'post' },
        );
    }

    const setCursorKey = (key: string, indexHint?: number) => {
        cursorKey.value = key;
        if (indexHint !== undefined) {
            cursorIdx.value = indexHint;
        } else {
            cursorIdx.value = key ? findIndexByKey(key) : -1;
        }
        refreshMark();
    };

    const setCursorByIndex = (index: number) => {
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
        refreshMark,
        noteIntent,
        dispose,
    };
}
