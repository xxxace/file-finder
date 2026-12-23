/**
 * 预览层状态机：上一条 / 下一条 + 定位到网格 + 缩略图渐进升级 + 缩放。
 * ===========================================================================
 * 2026-11-27 Stage 4：**去 naive-ui 化**。
 *
 * 原来这里有一大半代码在跟 `n-image-group` 的内部实现搏斗（工具条 render 回调、
 * `imageContextKey` 注入、`.n-image-preview` 的 DOM 量尺寸、派发 ArrowUp/Down 借它的缩放、
 * 宽度 FLIP 与交叉淡出的幽灵节点……）。Stage 4 要往预览里塞"影片资料 + 演员分配"，
 * 那套结构的每一处都得再改一遍，所以整块换成自绘浮层（`WorkPreviewOverlay.vue`）。
 *
 * 换取的东西：布局变成一行 flex（图用 `max-width/height + object-fit` 自适应，
 * 盒子精确贴合图像，点图外照样能关），缩放变成自己的 `transform: scale`。
 * 保留的不变式（一条都没放松）：
 *
 *  1. **`previewKey` 是唯一真相**：索引 / 图 / 清晰版 / 缩放全从它派生，
 *     列表一变（刷新、重扫、拔盘）不会出现索引脱钩。
 *  2. **「开不开」是独立状态**：关闭时 `previewKey` **故意留着**，否则淡出期会拿到空 src。
 *  3. **`previewKey → cursorKey` 单向同步**，出口只有两处（打开 / 翻页）；
 *     关预览时无条件 `revealCursor()`（翻页只同步不滚动 ⇒ 高亮可能在视口外）。
 *  4. **停住 0.3 秒才升级大图**，且关闭时必须掐掉那个计时器 —— 它可能要去读移动硬盘。
 *
 * 2026-11-28 起这里有**两个展示面**共用同一条序列与同一个 `previewKey`：
 *   - `previewOpen`  = 放大看图（大图浮层）
 *   - `detailOpen`   = 看详情（详情浮层，单击卡片默认进这里）
 *   两者可以叠着（详情在下、大图在上），但**序列和当前条目只有一份**，
 *   所以「从详情点封面放大 → 关大图 → 还停在详情」是自然结果，不需要第二套状态。
 */
import { computed, ref, watch } from 'vue';
import type { WiredFileInfo } from '../../../shared/contracts';
import {
    SHARP_DELAY_BUILD_MS, SHARP_DELAY_READY_MS, useSharpLoader,
} from '@/components/WorkPreview/useSharpLoader';
import { useBurstStep } from '@/components/WorkPreview/useBurstStep';
import { useImagePreload } from '@/components/WorkPreview/useImagePreload';
import { useZoomScale } from '@/components/WorkPreview/useZoomScale';

type RefLike<T> = { value: T };
type ComputedRefLike<T> = { readonly value: T };

export function usePreview(deps: {
    /** 当前这一屏的条目（过滤后的视图） */
    fileList: ComputedRefLike<WiredFileInfo[]>;
    /** 条目身份，序列与网格的 `:key`/`:data-key` 同源 */
    keyOf: (item: WiredFileInfo) => string;
    /** 立刻显示的那张图（本地已有 ⇒ 打开瞬时、零读盘） */
    displaySrcOf: (item: WiredFileInfo) => string;
    /** 大图地址；空串 = 没有可升级的清晰版 */
    previewUrlOf: (item: WiredFileInfo) => string;
    /** 「换封面」模式进行中？那时单击格子是选中，不弹预览 */
    picking: RefLike<boolean>;
    /** 把 `previewKey` 同步给网格选择器（只同步，不滚动） */
    syncCursor: (key: string) => void;
    /** 把网格选择器滚回视口（关闭预览时必须调，见文件头不变式 3） */
    revealCursor: () => void;
}) {
    const { fileList, keyOf, displaySrcOf, previewUrlOf, picking, syncCursor, revealCursor } = deps;

    /** 正在看哪一条。空串 = 没在看。**唯一真相** */
    const previewKey = ref('');
    const {
        sharpKey,
        sharpUrl,
        sharpSrc,
        schedule: scheduleSharp,
        cancel: cancelSharpTimer,
        abort: abortSharp,
        reset: resetSharp,
        dispose: disposeSharp,
    } = useSharpLoader(() => previewKey.value);

    /** 预览序列：与网格同序、且**有图可显示**的条目（没有图的不进序列） */
    const previewEntries = computed(() =>
        fileList.value
            .map(file => ({ file, key: keyOf(file) }))
            .filter(e => !!displaySrcOf(e.file)),
    );

    const previewIndex = computed(() => previewEntries.value.findIndex(e => e.key === previewKey.value));
    const previewEntry = computed(() => previewEntries.value[previewIndex.value]);
    const previewFile = computed(() => previewEntry.value?.file);
    /** 当前条目的大图地址。刷新后同一条目的封面指纹会变 ⇒ 它变才需要换清晰版 */
    const previewBigUrl = computed(() => {
        const f = previewFile.value;
        return f ? previewUrlOf(f) : '';
    });
    const total = computed(() => previewEntries.value.length);
    const canStep = computed(() => total.value > 1);

    /**
     * 开不开。**独立状态，不是从 `previewKey` 派生**（见文件头不变式 2）。
     * 仍保留派生：条目真没了（换目录 / 搜索 / 盘拔了）⇒ 索引 -1 ⇒ 自动关。
     */
    const previewOpenState = ref(false);
    const previewOpen = computed(() => previewOpenState.value && previewIndex.value >= 0);

    /** 详情浮层开着（与 `previewOpen` 共用同一条序列，见文件头） */
    const detailOpenState = ref(false);
    const detailOpen = computed(() => detailOpenState.value && previewIndex.value >= 0);

    // ── 连翻判定 ────────────────────────────────────────────────────────────
    const {
        bursting, burstChain, burstDir, stepSeq,
        noteStep, resetBurst, clearTimer: clearBurstTimer,
    } = useBurstStep();
    const { warm: warmPreload, clear: clearPreload } = useImagePreload();
    let cursorDirty = false;

    function warmNeighbors(centerIdx: number, dir: -1 | 1) {
        const list = previewEntries.value;
        const n = list.length;
        if (n <= 1) return;
        const urls: string[] = [];
        for (const offset of [dir, dir * 2, dir * 3, -dir]) {
            const idx = ((centerIdx + offset) % n + n) % n;
            const entry = list[idx];
            if (entry) urls.push(displaySrcOf(entry.file));
        }
        warmPreload(urls);
    }

    function flushCursorSync() {
        if (!cursorDirty) return;
        cursorDirty = false;
        if (previewKey.value) syncCursor(previewKey.value);
    }

    // ── 图片地址 ────────────────────────────────────────────────────────────
    /**
     * 排高清升级。**判据是"在不在连翻"，不是"两张之间隔了多少毫秒"。**
     *
     * 原来只靠延迟闸门（`SHARP_DELAY_READY_MS = 120`）扛连翻，而浮层的按键锁是 100ms ——
     * 两者只差一帧：按住方向键时任何一帧抖动都会让某张图的闸门真的打开，
     * 于是连翻过程中"时不时插一个高清图请求"。判据换成 `bursting` 之后，
     * 连翻期间**一次都不排**，停手再由 `watch(bursting)` 补上当前这一张。
     */
    const scheduleSharpUpgrade = () => {
        /**
         * ⚠️ 没开着就别排：`closePreview()` 里的 `resetBurst()` 会让 `bursting` 变 false，
         * 从而触发下面那个 watch 反过来排一次升级 —— 那就成了"关掉之后还去拉一张大图"。
         * 这时也**不能** `resetSharp()`：淡出那 140ms 还要按 `sharpKey` 算图，
         * 清了会让图在淡出途中掉回缩略图。只掐在飞的那张。
         */
        if (!previewOpen.value && !detailOpen.value) {
            cancelSharpTimer();
            abortSharp();
            return;
        }
        if (bursting.value) {
            // 连翻中：不排，并且把上一张在飞的下载掐掉（它注定不会被显示）
            resetSharp();
            return;
        }
        const file = previewFile.value;
        const big = file ? previewUrlOf(file) : '';
        const delay = file?.previewReady ? SHARP_DELAY_READY_MS : SHARP_DELAY_BUILD_MS;
        scheduleSharp(previewKey.value, big, delay);
    };

    /**
     * 当前该显示的大图地址（没有清晰版就回落缩略图）。
     *
     * 高清版是加载器发的 `blob:` 地址，**不是** `previewUrlOf(f)`：
     * 那张图只该下一次，四个消费者（本浮层 / 详情 / 放大 / 氛围层纹理）共用同一个 blob。
     */
    const currentSrc = computed(() => {
        const f = previewFile.value;
        if (!f) return '';
        if (keyOf(f) === sharpKey.value && sharpUrl.value === previewBigUrl.value && sharpSrc.value) {
            return sharpSrc.value;
        }
        return displaySrcOf(f);
    });

    // 同一条目被刷新（换过封面 / 重扫）后大图地址变了：旧的 blob 必须作废重取，
    // 否则浮层会一直贴着旧图，直到翻页换 key 才更新。
    watch(previewBigUrl, () => {
        if (previewOpen.value || detailOpen.value) scheduleSharpUpgrade();
    });

    // ── 缩放 ────────────────────────────────────────────────────────────────
    const { zoomScale, setZoom, zoomIn, zoomOut, resetZoom } = useZoomScale();

    watch(bursting, (b) => {
        if (b) {
            // 连翻一开始就把还在路上的大图掐掉：它不会再被显示，只会白读移动盘
            resetSharp();
            return;
        }
        flushCursorSync();
        // 停手才补升级：连翻期间 `watch(previewKey)` 排的都被拦下了
        scheduleSharpUpgrade();
    });

    // ── 开关 ────────────────────────────────────────────────────────────────
    /**
     * 关预览。**只翻开关，不清 `previewKey`** —— 淡出那 140ms 里还要按它把图算出来。
     */
    const closePreview = () => {
        previewOpenState.value = false;
        cancelSharpTimer();
        resetBurst();
        flushCursorSync();
        revealCursor();
    };

    const locateInGrid = () => { closePreview(); };

    /** 关详情（点遮罩 / Esc / 定位）。与大图浮层互不牵连：它只关自己那一面 */
    const closeDetail = () => {
        detailOpenState.value = false;
        resetBurst();
        flushCursorSync();
        revealCursor();
    };

    /**
     * 打开详情。**不点亮 `previewOpen`** —— 大图是详情里再点封面才进的那一层。
     * 返回是否真的打开了（条目不在序列里时为 false，调用方据此决定降级到大图）。
     */
    const openDetail = (item: WiredFileInfo): boolean => {
        const idx = previewEntries.value.findIndex(x => x.key === keyOf(item));
        const e = previewEntries.value[idx];
        if (!e) return false;
        resetBurst();
        cursorDirty = false;
        previewKey.value = e.key;
        syncCursor(e.key);
        warmNeighbors(idx, 1);
        detailOpenState.value = true;
        // 与 openPreview 同理：关闭或连翻中止高清升级后重开同一条，`watch(previewKey)` 不会重跑
        scheduleSharpUpgrade();
        return true;
    };

    const openPreview = (item: WiredFileInfo) => {
        if (picking.value) return;
        const idx = previewEntries.value.findIndex(x => x.key === keyOf(item));
        const e = previewEntries.value[idx];
        if (!e) return;
        resetBurst();
        cursorDirty = false;
        previewKey.value = e.key;
        syncCursor(e.key);
        warmNeighbors(idx, 1);
        previewOpenState.value = true;
        resetZoom();
        // 同一条重开也要重新排升级：`watch(previewKey)` 只在 key 变化时跑
        scheduleSharpUpgrade();
    };

    /**
     * 翻页（`delta = ±1`）。首尾**环绕**（与改造前一致）。
     *
     * ⚠️ 节流**不在这里**：按键连发（OS key repeat 约 30Hz）由浮层在 keydown 里锁 100ms，
     * 工具条点按是人的手速、一次都不该丢 —— 两件事放在同一处必然有一头吃亏
     * （放在这里时，快速连点两下"下一条"会静默丢掉第二下）。
     */
    const goStep = (delta: number, holding = false) => {
        // 两个展示面都能翻：详情在翻，大图也在翻（叠着时翻的是同一条序列）
        if (!previewOpen.value && !detailOpen.value) return;
        const n = total.value;
        if (n <= 1) return;
        const i = previewIndex.value;
        const next = ((i + delta) % n + n) % n;
        const e = previewEntries.value[next];
        if (!e) return;
        previewKey.value = e.key;
        resetZoom();
        const dir: -1 | 1 = delta < 0 ? -1 : 1;
        // 唯一打点处：连翻判定只认这一步的节奏（见上方 `BURST_*`）
        noteStep(dir, holding);
        // 连翻进行中暂停同步底层网格选中态，等停手再一次性对齐，避免主线程抢帧率
        if (bursting.value || burstChain.value >= 1) {
            cursorDirty = true;
        } else {
            cursorDirty = false;
            syncCursor(e.key);
        }
        warmNeighbors(next, dir);
    };

    watch(previewKey, scheduleSharpUpgrade);

    /** 换条目/换屏时把缩放归位：留着上一张的 2.5 倍会让人以为"这图糊了" */
    watch(() => previewKey.value, resetZoom);

    const dispose = () => {
        // 只掐计时器，不复位状态：复位会触发 `watch(bursting)`，让页面在卸载后再补查一次
        clearBurstTimer();
        disposeSharp();
        clearPreload();
    };

    return {
        // 写入口
        openPreview, closePreview, locateInGrid, goStep,
        openDetail, closeDetail,
        // 状态
        previewKey, previewFile, previewIndex, previewOpen, previewEntries, total, canStep,
        detailOpen, bursting, burstChain, burstDir, stepSeq,
        currentSrc, zoomScale, setZoom, zoomIn, zoomOut, resetZoom,
        dispose,
    };
}
