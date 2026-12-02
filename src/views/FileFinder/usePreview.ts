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
import type { WiredFileInfo } from '../../../electron/server/index';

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
    /** 已经升级成清晰版的那一条 */
    const sharpKey = ref('');
    /**
     * 「停住就升级」的待办计时器。声明在 `closePreview` 之前（顺序即依赖）：
     * 关闭时要掐它，而关闭是运行时事件。
     */
    let sharpTimer: number | undefined;

    const cancelSharpTimer = () => {
        window.clearTimeout(sharpTimer);
        sharpTimer = undefined;
    };

    /**
     * 升级延迟分两档（2026-11-30）。
     *
     * - **清晰版已在本地 bin 里**（`previewReady`，文件在 C 盘 `~/.file-finder/bin`）：
     *   取它只是本地一次小文件读取 + 解码，**不碰移动盘** ⇒ 120ms 就去拿。
     *   原先不分情况固定 300ms，等于每次都让用户先看 1/4 秒的糊图再跳清晰。
     *   为什么不是 0 / 60：浮层把连发按键锁在 100ms 一次（`KEY_MIN_MS`），
     *   延迟必须 **> 100** 才能让"长按方向键连翻"一张都不白发 —— 效率优先。
     * - **要现场生成**（`/preview?...&p=` 会去读移动盘上的源文件）：保持 300ms。
     *   连翻时绝大多数会被下一次翻页掐掉 —— 这是「减少移动盘读写」的闸，**不许调小**。
     */
    const SHARP_DELAY_READY_MS = 120;
    const SHARP_DELAY_BUILD_MS = 300;

    /** 预览序列：与网格同序、且**有图可显示**的条目（没有图的不进序列） */
    const previewEntries = computed(() =>
        fileList.value
            .map(file => ({ file, key: keyOf(file) }))
            .filter(e => !!displaySrcOf(e.file)),
    );

    const previewIndex = computed(() => previewEntries.value.findIndex(e => e.key === previewKey.value));
    const previewEntry = computed(() => previewEntries.value[previewIndex.value]);
    const previewFile = computed(() => previewEntry.value?.file);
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

    // ── 图片地址 ────────────────────────────────────────────────────────────
    /**
     * 升级用的大图加载器 —— **复用同一个 `Image`**。
     *
     * 为什么不能每次 `new Image()`：换 `src` 时浏览器会**中止**这个元素上一次的请求，
     * 所以复用之后"快速连翻"最多只有一张在飞；新建的话每张各飞各的，
     * 弃掉的那些白下载 + 白解码（2048 的位图一张十几 MB）。
     */
    const sharpLoader = new Image();
    // 解码放后台线程：2048 的位图解码 20~40ms，同步做会卡掉翻页那一拍
    sharpLoader.decoding = 'async';
    let sharpSeq = 0;

    const scheduleSharpUpgrade = () => {
        cancelSharpTimer();
        sharpKey.value = '';
        const file = previewFile.value;
        if (!file) return;
        const big = previewUrlOf(file);
        if (!big) return;
        const k = previewKey.value;
        // 两档延迟的依据见 `SHARP_DELAY_*`：已缓存的 120（本地、不碰移动盘），要生成的 300（读移动盘）
        const delay = file.previewReady ? SHARP_DELAY_READY_MS : SHARP_DELAY_BUILD_MS;
        sharpTimer = window.setTimeout(() => {
            const seq = ++sharpSeq;
            sharpLoader.onload = () => {
                // 换过条目、或又发过新请求 ⇒ 这张作废（守卫保持原样）
                if (seq !== sharpSeq || previewKey.value !== k) return;
                sharpKey.value = k;
            };
            // 同一元素换 src ⇒ 上一次请求自动中止，任何时刻最多一张在飞
            sharpLoader.src = big;
        }, delay);
    };

    /** 当前该显示的大图地址（没有清晰版就回落缩略图） */
    const currentSrc = computed(() => {
        const f = previewFile.value;
        if (!f) return '';
        if (keyOf(f) === sharpKey.value) return previewUrlOf(f) || displaySrcOf(f);
        return displaySrcOf(f);
    });

    // ── 缩放 ────────────────────────────────────────────────────────────────
    const ZOOM_MIN = 0.5;
    const ZOOM_MAX = 6;
    const zoomScale = ref(1);
    const setZoom = (v: number) => {
        zoomScale.value = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Number(v.toFixed(3))));
    };
    const zoomIn = () => setZoom(zoomScale.value * 1.25);
    const zoomOut = () => setZoom(zoomScale.value / 1.25);
    const resetZoom = () => { zoomScale.value = 1; };

    // ── 连翻判定 ────────────────────────────────────────────────────────────
    /**
     * 「正在连翻」。判据只有一处：`goStep` 是翻页的唯一出口（方向键 / 工具条 / 上一条下一条全走它）。
     *
     * 为什么需要它：连翻时每一步都会发一次资料查询（sqlite + 缓存目录文档 + 头像图 + 整块重绘），
     * 而这几百毫秒里根本没人读资料栏。跳过去，停稳后补一次就够 —— 消费方见
     * `index.vue` 的 `burstWorkDirty`。
     *
     * ⚠️ **两拍才算**（第 3 步起进入）：手点两下工具条不该把整张资料卡收掉。
     * ⚠️ `BURST_GAP_MS` 必须**大于**浮层的 `KEY_MIN_MS`(100)：按住时连发被节流成 100ms 一步，
     *    取小于 100 就永远判不进连翻。
     * ⚠️ 静默 `BURST_QUIET_MS` 必须够长，让"停稳"与"又按了一下"分得开；
     *    它也是资料卡收起→展开两段动画之间唯一的等待。
     */
    const BURST_GAP_MS = 180;
    const BURST_QUIET_MS = 240;
    const bursting = ref(false);
    let lastStepAt = 0;
    let burstChain = 0;
    let settleTimer: number | undefined;

    const resetBurst = () => {
        window.clearTimeout(settleTimer);
        settleTimer = undefined;
        lastStepAt = 0;
        burstChain = 0;
        bursting.value = false;
    };

    const noteStep = () => {
        const now = performance.now();
        burstChain = now - lastStepAt < BURST_GAP_MS ? burstChain + 1 : 0;
        lastStepAt = now;
        if (burstChain >= 2) bursting.value = true;
        window.clearTimeout(settleTimer);
        settleTimer = window.setTimeout(() => {
            settleTimer = undefined;
            lastStepAt = 0;
            burstChain = 0;
            bursting.value = false;
        }, BURST_QUIET_MS);
    };

    // ── 开关 ────────────────────────────────────────────────────────────────
    /**
     * 关预览。**只翻开关，不清 `previewKey`** —— 淡出那 140ms 里还要按它把图算出来。
     */
    const closePreview = () => {
        previewOpenState.value = false;
        cancelSharpTimer();
        resetBurst();
        revealCursor();
    };

    const locateInGrid = () => { closePreview(); };

    /** 关详情（点遮罩 / Esc / 定位）。与大图浮层互不牵连：它只关自己那一面 */
    const closeDetail = () => {
        detailOpenState.value = false;
        resetBurst();
        revealCursor();
    };

    /**
     * 打开详情。**不点亮 `previewOpen`** —— 大图是详情里再点封面才进的那一层。
     * 返回是否真的打开了（条目不在序列里时为 false，调用方据此决定降级到大图）。
     */
    const openDetail = (item: WiredFileInfo): boolean => {
        const e = previewEntries.value.find(x => x.key === keyOf(item));
        if (!e) return false;
        resetBurst();
        previewKey.value = e.key;
        syncCursor(e.key);
        detailOpenState.value = true;
        return true;
    };

    const openPreview = (item: WiredFileInfo) => {
        if (picking.value) return;
        const e = previewEntries.value.find(x => x.key === keyOf(item));
        if (!e) return;
        resetBurst();
        previewKey.value = e.key;
        syncCursor(e.key);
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
    const goStep = (delta: number) => {
        // 两个展示面都能翻：详情在翻，大图也在翻（叠着时翻的是同一条序列）
        if (!previewOpen.value && !detailOpen.value) return;
        const n = total.value;
        if (n <= 1) return;
        const i = previewIndex.value;
        const next = ((i + delta) % n + n) % n;
        const e = previewEntries.value[next];
        if (!e) return;
        previewKey.value = e.key;
        syncCursor(e.key);
        resetZoom();
        // 唯一打点处：连翻判定只认这一步的节奏（见上方 `BURST_*`）
        noteStep();
    };

    watch(previewKey, scheduleSharpUpgrade);

    /** 换条目/换屏时把缩放归位：留着上一张的 2.5 倍会让人以为"这图糊了" */
    watch(() => previewKey.value, resetZoom);

    const dispose = () => {
        cancelSharpTimer();
        // 只掐计时器，不复位状态：复位会触发 `watch(bursting)`，让页面在卸载后再补查一次
        window.clearTimeout(settleTimer);
        settleTimer = undefined;
        // 顺手掐掉在飞的那张：`data:,` 是中止 <img> 加载的标准写法（空串会被解析成页面地址）
        sharpLoader.onload = null;
        sharpLoader.src = 'data:,';
    };

    return {
        // 写入口
        openPreview, closePreview, locateInGrid, goStep,
        openDetail, closeDetail,
        // 状态
        previewKey, previewFile, previewIndex, previewOpen, previewEntries, total, canStep,
        detailOpen, bursting,
        currentSrc, zoomScale, setZoom, zoomIn, zoomOut, resetZoom,
        dispose,
    };
}
