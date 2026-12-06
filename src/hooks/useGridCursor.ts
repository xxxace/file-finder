/**
 * 通用网格选择器：方向键移动 + 回车确认 + 空格预览 + 定位闪烁。
 *
 * 状态只有一个 `cursorKey`（不存行列坐标，行列结构靠 `offsetTop` 现算 + 缓存），
 * 高亮通过 `useCursorMark` 命令式打 `data-cursor` 属性，不触发整屏重渲染。
 */
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { isGridKeyBlocked } from '@/utils';
import { firstVisibleKey, groupRows, posOf, stepPos } from '@/utils/gridGeometry';
import type { CellBox, Dir, Pos } from '@/utils/gridGeometry';
import { useCursorMark } from './cursorMark';

type RefLike<T> = { value: T };
type ComputedRefLike<T> = { readonly value: T };

interface GridLayout {
    rows: string[][];
    rowTops: number[];
    rowFirstEls: (HTMLElement | null)[];
}

export function useGridCursor<T>(deps: {
    /** 当前这一屏的条目列表 */
    fileList: ComputedRefLike<T[]>;
    /** 条目身份，与网格节点 `:data-key` 同源 */
    keyOf: (item: T) => string;
    /** 网格滚动容器（需为 overflow-y 滚动宿主，且内部包含条目节点） */
    imageBox: RefLike<HTMLElement | null>;
    /** 预览层是否打开（必须是函数，避免 setup 声明顺序导致的快照/TDZ 问题） */
    isPreviewOpen: () => boolean;
    /** 本页/本组件是否在前台且未被弹窗遮挡 */
    isActive?: () => boolean;
    /** 回车确认 */
    onConfirm: (item: T) => void;
    /** 空格预览 */
    onPreview: (item: T) => void;
    /** 网格列数（密度档位变化时使布局缓存失效） */
    cols?: ComputedRefLike<number>;
    /** 条目节点选择器（默认 `[data-key]`） */
    itemSelector?: string;
    /**
     * 首行是否滚到容器顶部 / 末行是否滚到容器底部（默认 `true`）。
     * 容器顶部有其他区块（如演员资料卡）时可设为 `false`，仅用 `nearest` 保证卡片可见。
     */
    edgeAlign?: boolean;
}) {
    const {
        fileList,
        keyOf,
        imageBox,
        isPreviewOpen,
        isActive,
        onConfirm,
        onPreview,
        cols,
        itemSelector = '[data-key]',
        edgeAlign = true,
    } = deps;

    const cursorKey = ref('');
    const mark = useCursorMark(() => imageBox.value);

    watch(cursorKey, (k) => mark.apply(k), { flush: 'post' });

    const cursorItem = computed(() =>
        cursorKey.value ? fileList.value.find(f => keyOf(f) === cursorKey.value) : undefined,
    );

    const cursorIndex = computed(() =>
        cursorKey.value ? fileList.value.findIndex(f => keyOf(f) === cursorKey.value) : -1,
    );

    // ── 行列结构：一次 DOM 探测 + 缓存 ───────────────────────────────────
    let layoutCache: GridLayout | null = null;
    const invalidateLayout = () => { layoutCache = null; };
    const invalidateRowTops = () => { if (layoutCache) layoutCache.rowTops = []; };

    const probeLayout = (): GridLayout => {
        if (layoutCache && layoutCache.rowTops.length) return layoutCache;
        if (layoutCache && layoutCache.rows.length) {
            const tops: number[] = [];
            let alive = true;
            for (const el of layoutCache.rowFirstEls) {
                if (!el || !el.isConnected) { alive = false; break; }
                tops.push(el.getBoundingClientRect().top);
            }
            if (alive) { layoutCache.rowTops = tops; return layoutCache; }
        }
        const box = imageBox.value;
        if (!box) return { rows: [], rowTops: [], rowFirstEls: [] };

        const cells: CellBox[] = [];
        const elByKey = new Map<string, HTMLElement>();
        for (const el of Array.from(box.querySelectorAll<HTMLElement>(itemSelector))) {
            const key = el.dataset.key;
            if (!key) continue;
            cells.push({ key, rowTop: el.offsetTop });
            elByKey.set(key, el);
        }
        const rows = groupRows(cells);
        const rowFirstEls: (HTMLElement | null)[] = [];
        const rowTops: number[] = [];
        for (const r of rows) {
            const el = elByKey.get(r[0]!) ?? null;
            rowFirstEls.push(el);
            rowTops.push(el?.getBoundingClientRect().top ?? Number.NaN);
        }
        layoutCache = { rows, rowTops, rowFirstEls };
        return layoutCache;
    };

    const onWindowResize = () => {
        invalidateLayout();
        scheduleEnsureVisible();
    };

    let scrollHost: HTMLElement | null = null;

    // ── 移动与滚动 ────────────────────────────────────────────────────────
    const prefersReducedMotion = () =>
        window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;

    const findItemEl = (box: HTMLElement, key: string): HTMLElement | null => {
        const escaped = CSS.escape(key);
        return box.querySelector<HTMLElement>(`${itemSelector}[data-key="${escaped}"]`)
            ?? box.querySelector<HTMLElement>(`[data-key="${escaped}"]`);
    };

    const scrollIntoViewIfNeeded = (key: string, smooth = false) => {
        const box = imageBox.value;
        if (!box) return;
        const el = findItemEl(box, key);
        if (!el) return;

        const behavior: ScrollBehavior = smooth && !prefersReducedMotion() ? 'smooth' : 'auto';
        el.scrollIntoView({ block: 'nearest', behavior });

        if (!edgeAlign) return;
        const rows = probeLayout().rows;
        const at = posOf(rows, key);
        if (!at) return;
        if (at.r === 0) box.scrollTo({ top: 0, behavior });
        else if (at.r === rows.length - 1) box.scrollTo({ top: box.scrollHeight, behavior });
    };

    let ensureVisibleTimer = 0;
    const scheduleEnsureVisible = () => {
        window.clearTimeout(ensureVisibleTimer);
        ensureVisibleTimer = window.setTimeout(() => {
            const k = cursorKey.value;
            if (k) scrollIntoViewIfNeeded(k);
        }, 150);
    };

    const focusCursor = (key: string, opts: { scroll?: boolean; smooth?: boolean } = {}) => {
        if (!key) return;
        cursorKey.value = key;
        if (opts.scroll !== false) scrollIntoViewIfNeeded(key, opts.smooth === true);
    };

    let locateTimer = 0;
    /** 落焦点 + 滚进视口 + 600ms 容器 `.is-locating` 压暗其余格 */
    const revealCursor = (key: string) => {
        if (!key) return;
        noteIntent();
        focusCursor(key);
        const box = imageBox.value;
        if (!box) return;
        box.classList.add('is-locating');
        window.clearTimeout(locateTimer);
        locateTimer = window.setTimeout(() => box.classList.remove('is-locating'), 600);
    };

    const activateCursor = () => {
        const { rows, rowTops } = probeLayout();
        if (!rows.length) return;
        const box = imageBox.value;
        const r = box ? box.getBoundingClientRect() : null;
        const viewTop = r ? r.top : Number.NEGATIVE_INFINITY;
        const viewBottom = r ? r.bottom : Number.POSITIVE_INFINITY;
        focusCursor(firstVisibleKey(rows, rowTops, viewTop, viewBottom), { scroll: false });
    };

    const moveCursor = (dir: Dir, smooth = false) => {
        const { rows } = probeLayout();
        noteIntent();
        if (!rows.length) return;
        const at = posOf(rows, cursorKey.value);
        if (!at) {
            activateCursor();
            return;
        }
        const next: Pos = stepPos(rows, at, dir);
        if (next.r !== at.r || next.c !== at.c) focusCursor(rows[next.r]![next.c]!, { smooth });
    };

    // ── 键盘 ──────────────────────────────────────────────────────────────
    const DIR_KEYS: Record<string, Dir> = {
        ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
    };

    const MOVE_REPEAT_MIN_MS = 60;
    let lastMoveAt = 0;

    const onGridKeydown = (e: KeyboardEvent) => {
        if (isActive && !isActive()) return;
        if (e.key === 'Enter') {
            if (isPreviewOpen()) return;
            if (isGridKeyBlocked(e)) return;
            if (e.repeat) return;
            const item = cursorItem.value;
            if (!item) return;
            e.preventDefault();
            onConfirm(item);
            return;
        }
        if (e.key === ' ') {
            if (isPreviewOpen()) return;
            if (isGridKeyBlocked(e)) return;
            if (e.repeat) return;
            const item = cursorItem.value;
            if (!item) return;
            e.preventDefault();
            onPreview(item);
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
        }
        moveCursor(dir, !e.repeat);
    };

    // ── 生命周期 ──────────────────────────────────────────────────────────
    onMounted(() => {
        window.addEventListener('keydown', onGridKeydown);
        window.addEventListener('resize', onWindowResize);
        scrollHost = imageBox.value;
        scrollHost?.addEventListener('scroll', invalidateRowTops, { passive: true });
    });

    const dispose = () => {
        window.clearTimeout(ensureVisibleTimer);
        window.clearTimeout(locateTimer);
        scrollHost?.classList.remove('is-locating');
        window.removeEventListener('keydown', onGridKeydown);
        window.removeEventListener('resize', onWindowResize);
        scrollHost?.removeEventListener('scroll', invalidateRowTops);
        mark.dispose();
    };

    onUnmounted(dispose);

    watch(() => fileList.value, () => {
        invalidateLayout();
        void nextTick(() => mark.refresh(cursorKey.value));
    });

    if (cols) watch(cols, () => { invalidateLayout(); scheduleEnsureVisible(); });

    let armed = false;
    const noteIntent = () => { armed = true; };
    const takeIntent = () => { const had = armed; armed = false; return had; };

    const listFingerprint = () => {
        const l = fileList.value;
        return l.length ? `${l.length}:${keyOf(l[0]!)}` : '';
    };

    watch(listFingerprint, (fp) => {
        if (!fp || !takeIntent()) return;
        if (cursorItem.value) return;
        void nextTick(activateCursor);
    });

    return {
        cursorKey,
        cursorItem,
        cursorIndex,
        focusCursor: (key: string, opts?: { scroll?: boolean; smooth?: boolean }) => {
            noteIntent();
            focusCursor(key, opts);
        },
        revealCursor,
        setCursorKey: (key: string) => { cursorKey.value = key; },
        noteIntent,
        dispose,
    };
}
