<template>
    <!-- 放大预览浮层（自绘）：纯图片条目保持干净的居中大图；已入 `library.sqlite` 的作品可同时查看资料。 -->
    <teleport to="body">
        <transition name="wp">
        <div v-if="show" class="wp" role="dialog" aria-modal="true"
            :class="{ 'with-info': showMeta, 'is-bursting': bursting, 'is-burst-peak': (burstChain ?? 0) >= 3 }" @click.self="close">
            <!-- 高速氛围：置顶径向纵深穿越场，中心保持清晰可辨（见 `PreviewSpeedAura`） -->
            <PreviewSpeedAura :active="show" :chain="burstChain" :dir="burstDir"
                :seq="stepSeq" :poster-src="src" />
            <!-- 放大后可拖动看边缘（`useImagePan`，与详情浮层共用一份实现） -->
            <div ref="stageRef" class="wp-stage"
                :class="{ 'can-pan': zoom > 1.02, 'is-panning': panning, 'is-sized': posterAr > 0 }"
                :style="posterAr ? { aspectRatio: String(posterAr) } : undefined"
                @click.self="onStageClick" @wheel.prevent="onWheel" @dblclick.prevent
                @pointerdown="onPointerDown" @pointermove="onPointerMove"
                @pointerup="onPointerUp" @pointercancel="onPointerUp">
                <!-- 换图不硬切：旧图留在上面淡出（同详情浮层，理由见那里的 `.img-swap-*`）
                     ⚠️ 图上**不挂** `@click.self`（11-30 主人："点封面也触发取消，不对"）：
                     图是内容，点它是"看"，不是"退出"；退出只认舞台空白 / 工具条 / Esc
                     ⚠️ `:key` 必须是 `src`（**不是**条目 key）：同一元素换 `src` 时浏览器会先清帧，
                     换的那一帧没有图可画、又没有任何旧图盖着 ⇒ 裸闪。换成"新元素入场 + 旧图
                     淡出兜底"就不会露空 —— 前提是新元素挂上时位图已解好，见 `useSharpLoader`
                     的 `decode()`。
                     ⚠️ **不要加 `decoding="async"`**：它允许浏览器跳过还没解好的图直接绘制。 -->
                <transition name="img-swap">
                    <img :key="src" ref="imgRef" class="wp-img" :src="src" :alt="name" draggable="false"
                        :style="{ transform: `translate(${tx}px, ${ty}px) scale(${zoom})` }"
                        @load="onPosterLoad" />
                </transition>
            </div>

            <!-- `@click.self`：槽的上下空白（资料卡垂直居中留出来的）也算外面，点了照样退出。
                 这里用 `close` 而不是 `onStageClick`：跟 `.wp` 的外圈 padding 同一性质（都是遮罩空白），
                 而且槽里没有拖动手势 ⇒ 不存在"放大后误关"的顾虑 -->
            <div class="wp-meta-slot" :class="{ on: showMeta, 'no-anim': bursting }" @click.self="close">
                <aside class="wp-meta" :class="{ 'is-anim': sheetAnim }"
                    :style="sheetHeight ? { height: `${sheetHeight}px` } : undefined" @click.stop>
                    <!-- `loading` 必须传：换片期间 work 是空的，不传就会把"暂无入库资料"闪一下 -->
                    <div ref="sheetInner" class="wp-meta-inner">
                        <div :key="bodyKey" class="wp-meta-body">
                            <WorkMetaPanel :work="work" :loading="loading" :active-actor-id="activeActorId"
                                @open-actor="openActor"
                                @click-tag="(v) => emit('click-tag', v)"
                                @click-studio="(v) => emit('click-studio', v)"
                                @click-series="(v) => emit('click-series', v)"
                                @click-year="(v) => emit('click-year', v)"
                                @click-director="(v) => emit('click-director', v)"
                                @locate-in-files="(loc) => emit('locate-in-files', loc)"
                                @refresh-work="emit('refresh-work')"
                                @edit-actors="emit('edit-actors')" @edit-meta="emit('edit-meta')" />
                        </div>
                    </div>
                </aside>
            </div>

            <PreviewCapsuleBar :name="name" :index="index" :total="total" :zoom="zoom"
                @close="close" @prev="emit('prev')" @next="emit('next')"
                @locate-grid="emit('locate-grid')" @zoom="(d) => emit('zoom', d)" />
        </div>
        </transition>
    </teleport>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import type { WorkDetailRow, WorkLocationRow } from '@/api/library';
import PreviewCapsuleBar from './PreviewCapsuleBar.vue';
import PreviewSpeedAura from './PreviewSpeedAura.vue';
import WorkMetaPanel from './WorkMetaPanel.vue';
import { useImagePan } from './useImagePan';
import { usePosterAspect } from './usePosterAspect';
import { useSheetHeight } from './useSheetHeight';

const props = defineProps<{
    show: boolean;
    src: string;
    name: string;
    index: number;
    total: number;
    zoom: number;
    work: WorkDetailRow | null;
    loading?: boolean;
    /** 正在连翻（`usePreview` 的 `bursting`）：资料卡错拍收起，停稳后带过渡弹出 */
    bursting?: boolean;
    /** 连击链长 / 方向 / 步进序号：供 `PreviewSpeedAura` 驱动（与详情浮层同一份来源） */
    burstChain?: number;
    burstDir?: -1 | 1;
    stepSeq?: number;
    /** 本层之上还开着弹窗（演员/资料编辑）⇒ 捕获阶段键盘让位 */
    keysPaused?: boolean;
    /** 当前正在查看的演员 ID（传入时禁用对应演员 chip 点击） */
    activeActorId?: string;
}>();

/**
 * 资料栏是否占位 —— 与详情浮层同一套判据（见 `WorkDetailOverlay.vue`）：
 * 有资料就占；换片期间（上一条有资料、新的一条还没查回来）继续占着，别收起再展开；
 * 真查不到才收。槽的宽度过渡负责"出现/收起"的动画，这里只决定状态。
 *
 * ⚠️ 连翻时**必须一起收掉内容**（不是只把槽宽打到 0）：`<aside>` 常驻、`WorkMetaPanel`
 *    照渲染，光收槽一点资源都不省。真正省的是 `index.vue` 那边不查、这里不换内容。
 */
const everShown = ref(false);
watch(() => props.work, (w) => { if (w) everShown.value = true; });
watch(() => props.loading, (l) => { if (!l && !props.work) everShown.value = false; });
const showMeta = computed(() => !props.bursting
    && (!!props.work || (props.loading === true && everShown.value)));

// ── 资料卡：贴合内容 + 高度过渡（与详情浮层同一份实现） ────────────────
const { inner: sheetInner, height: sheetHeight, anim: sheetAnim } = useSheetHeight(
    // 骨架期间冻住高度，别让卡片"缩下去再长回来"
    () => props.loading === true && !props.work,
);

/** 内容版本键：换片即换 DOM ⇒ 新内容淡入；骨架与空态各算一版 */
const bodyKey = computed(() => props.work?.workKey ?? (props.loading ? '@loading' : '@empty'));


const emit = defineEmits<{
    close: [];
    prev: [repeat?: boolean];
    next: [repeat?: boolean];
    'locate-grid': [];
    zoom: [number];
    'open-actor': [string];
    'click-tag': [string];
    'click-studio': [string];
    'click-series': [string];
    'click-year': [string];
    'click-director': [string];
    'locate-in-files': [WorkLocationRow];
    'refresh-work': [];
    'edit-actors': [];
    'edit-meta': [];
}>();

const close = () => emit('close');

// ── 放大后拖动（含"以指针为锚"的缩放） ─────────────────────────────────
const stageRef = ref<HTMLElement | null>(null);
const imgRef = ref<HTMLImageElement | null>(null);
const { tx, ty, panning, reset: resetPan, noteWheel, onPointerDown, onPointerMove, onPointerUp } =
    useImagePan({ zoom: () => props.zoom, stage: stageRef, img: imgRef });

/**
 * 海报宽高比 —— 舞台收成图片大小，让"图 + 间距 + 卡片"成为一组（与详情浮层共用一份实现）。
 * 放大层本来 `max-width/height` 就贴合图像，但舞台仍吃满整行 ⇒ 卡片被推到最右。
 */
const { aspect: posterAr, onLoad: onPosterLoad } = usePosterAspect(imgRef);

/** 换图就把平移归零：上一张拖到右下角，新的一张必须回中心，否则一打开就是半张脸 */
watch(() => props.src, resetPan);
/** 关闭时归零，重开是干净的中心位 */
watch(() => props.show, (v) => { if (!v) resetPan(); });

function onStageClick() {
    if (props.zoom > 1.02) return;
    close();
}

function onWheel(e: WheelEvent) {
    noteWheel(e);
    emit('zoom', e.deltaY < 0 ? 1 : -1);
}

function openActor(actorId: string) {
    close();
    emit('open-actor', actorId);
}

const KEY_MIN_MS = 100;
let lastKeyNav = 0;
const navByKey = (delta: -1 | 1, repeat = false) => {
    const now = performance.now();
    if (now - lastKeyNav < KEY_MIN_MS) return;
    lastKeyNav = now;
    if (delta < 0) emit('prev', repeat);
    else emit('next', repeat);
};

const onKeydown = (e: KeyboardEvent) => {
    if (!props.show || props.keysPaused) return;
    const stop = () => { e.preventDefault(); e.stopPropagation(); };
    if (e.key === 'Escape') { stop(); close(); return; }
    if (e.key === 'Enter') { stop(); emit('locate-grid'); return; }
    if (e.key === 'ArrowLeft') { stop(); navByKey(-1, e.repeat); return; }
    if (e.key === 'ArrowRight') { stop(); navByKey(1, e.repeat); return; }
    if (e.key === 'ArrowUp') { stop(); emit('zoom', 1); return; }
    if (e.key === 'ArrowDown') { stop(); emit('zoom', -1); }
};

window.addEventListener('keydown', onKeydown, true);
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown, true));
</script>

<style lang="less" scoped>
.wp {
    position: fixed;
    inset: 0;
    z-index: 4000;
    display: flex;
    /* 图 + 间距 + 资料卡作为一组居中（图已收成自身大小，见 `.wp-stage.is-sized`） */
    justify-content: center;
    /* 间距交给资料栏槽的 padding-left —— 收起时要连间距一起收回（见 `.wp-meta-slot`） */
    padding: 16px 16px 68px;
    transition: padding-bottom 260ms var(--ff-ease-enter);
    box-sizing: border-box;
    background: var(--ff-lightbox-scrim);
}

/* 连翻时底部操作栏先收起，释放底部 52px 给封面顺势放大 */
.wp.is-bursting {
    padding-bottom: 16px;
    transition: padding-bottom 200ms var(--ff-ease-enter) 40ms;
}

/* 开合与详情浮层同一套（同一件事只有一条路径）：进场 220ms、退场 140ms 只淡出。
   为什么不能靠 animation 做退场：`v-if` 一撤元素就没了，keyframes 没机会播 ⇒ 关闭是瞬时的。 */
.wp-enter-active { transition: opacity 220ms var(--ff-ease-enter); }
.wp-leave-active { transition: opacity 140ms ease-out; }
.wp-enter-from,
.wp-leave-to { opacity: 0; }

.wp-stage {
    position: relative;   /* 离场的那张要 absolute 叠在原位 */
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    /* 触屏上让 pointermove 归我们，否则浏览器先接管成滚动/下拉刷新 */
    touch-action: none;

    /* 放大后才可拖：光标是唯一的"这里能拖"提示 */
    &.can-pan { cursor: grab; }
    &.is-panning { cursor: grabbing; }
}

.wp-img {
    max-width: 100%;
    max-height: 100%;
    object-fit: contain;
    transform-origin: center center;
    transition: transform 140ms var(--ff-ease-move);
    user-select: none;
}

/* 已知比例后舞台收成图片大小：卡片才贴得上来，中间不会空出一大块 */
.wp-stage.is-sized {
    /* `flex: 0 1 auto` 而不是 `0 0 auto`：横图时高度吃满会算出超宽的宽度，
       必须允许收缩，否则「舞台 + 卡片」整组溢出、卡片被裁掉（已用 Electron 实测：
       竖图 606×816 居中，横图收到 1192 宽，两种情况卡片都紧贴 16px）。 */
    flex: 0 1 auto;
    min-width: 0;
    max-width: 100%;
    max-height: 100%;
}

/* 拖动中必须掐掉过渡：140ms 的追赶在跟手拖动里就是"拖影/发飘"。
   ⚠️ 全路径写，不用 `.is-panning &` 嵌套（Less 化后代选择器在本项目踩过静默失效） */
.wp-stage.is-panning .wp-img {
    transition: none;
}

/* 换图交叉淡入：只有离场那张做动画（叠在新图上面，淡出 + 同时虚化），进场不动。
   时长/曲线/虚化的依据与 `.wd-*` 那份完全相同（300ms · ease-exit · blur 10px），别只改一处。
   `margin: auto` + `inset: 0`：这张图是按自身尺寸居中的，absolute 后要保持同一几何。 */
.img-swap-leave-active {
    position: absolute;
    inset: 0;
    margin: auto;
    max-width: 100%;
    max-height: 100%;
    z-index: 1;
    pointer-events: none;
    will-change: opacity, filter;
    transition:
        opacity var(--ff-dur-enter) var(--ff-ease-exit),
        filter var(--ff-dur-enter) var(--ff-ease-exit);
}

.img-swap-leave-to {
    opacity: 0;
    filter: blur(10px);
}

/* 连翻期间关闭离场模糊层并缩短淡出，避免合成器每 100ms 分配离屏高斯模糊 */
/* 仅在连翻进入第三阶段（chain >= 3）时才降级掉离场模糊，兼顾前两阶段柔和过渡与极限连翻性能 */
.wp.is-burst-peak .img-swap-leave-active {
    will-change: opacity;
    transition: opacity 60ms ease-out;
}

.wp.is-burst-peak .img-swap-leave-to {
    filter: none;
}

@media (prefers-reduced-motion: reduce) {
    .img-swap-leave-active { transition: none; }
}

/* 资料栏的槽：只动画宽度（0 ↔ 360+16）。理由与详情浮层同一份，见 `WorkDetailOverlay.vue` ——
   `<transition>` + `v-if` 会让"翻页"和"收起"都变成整块重进重出，且收起瞬间舞台跳宽。
   ⚠️ 槽上不加 opacity 过渡：opacity < 1 会造出新的 backdrop root，玻璃会先"变实心"再变玻璃。 */
.wp-meta-slot {
    flex: 0 0 auto;
    display: flex;
    /* 卡片贴着内容、竖直居中（不拉满：拉满会把资料少的片变成一根空玻璃柱子） */
    align-items: center;
    width: 0;
    padding-left: 0;
    overflow: hidden;
    transition:
        width 260ms var(--ff-ease-enter),
        padding-left 260ms var(--ff-ease-enter);

    &.on {
        width: 360px;
        padding-left: var(--ff-sp-4);
    }
}

/**
 * 连翻中收起：**与操作栏错拍**（栏 0ms 先缩出，卡片 70ms 后带微蓄力曲率弹性收出）。
 *
 * 槽是 flex 兄弟，宽度一变，舞台就每帧重排；舞台里的图是 `max-width/height: 100%`
 * ⇒ 每帧改尺寸、可能每帧重新栅格化。所以这里只给 180ms（不是展开的 260ms）——
 * 连翻里这段动画的收益是"别硬切"，成本必须压在最短窗口内。
 * 展开那边保留 260ms：那时已经停稳，一次动画换"卡片推出来"的观感，值得。
 *
 * ⚠️ `no-anim` 与 `on` 在同一拍切换：收起是 70ms 后才开始跑，弹出时过渡从这一刻的 0 起算。
 */
/* 连翻收起：操作栏先收（0ms），资料卡紧随其后带微蓄力曲率弹性收出（70ms） */
.wp-meta-slot.no-anim {
    transition:
        width 180ms var(--ff-ease-exit) 70ms,
        padding-left 180ms var(--ff-ease-exit) 70ms;
}

.wp-meta-slot.no-anim .wp-meta {
    transform: translateX(40px) scale(0.92);
    opacity: 0;
    transition:
        transform 180ms var(--ff-ease-anticipate) 70ms,
        opacity 150ms var(--ff-ease-exit) 70ms;
}

.wp-meta {
    flex: 0 0 auto;
    /* 贴右缘：槽变宽时露出的是左侧 ⇒ 视觉上从右边推进来 */
    margin-left: auto;
    width: 360px;
    /* 高度由 `useSheetHeight` 量出来写进 style（贴合内容）；这里只兜上限与滚动 */
    max-height: 100%;
    overflow-y: auto;
    /* 滚动条不显示、但照样能滚：高度过渡那十几帧里"溢出/不溢出"每帧切换，
       条会跟着一闪一闪，而且一出现内容区就窄 8px、整块文字重排（详见详情浮层同一段） */
    scrollbar-width: none;
    padding: 0;
    box-sizing: border-box;
    border-radius: var(--ff-radius-card);
    /* 与详情浮层的侧栏**同一块玻璃**：同一个东西（`WorkMetaPanel`）只有一份实现，
       材质也只能有一种 —— 否则"放大看"和"看详情"是两套观感。
       ⚠️ 原来是实心 `--ff-panel`，而里面的 tag/位置行已按"玻璃底"取值（2026-11-30 统一）。 */
    background: var(--ff-tip-bg);
    backdrop-filter: var(--ff-tip-backdrop);
    box-shadow: var(--ff-tip-shadow);
    color: var(--ff-text-1);
    transform: translateX(40px) scale(0.92);
    opacity: 0;
    transition:
        transform 300ms var(--ff-ease-spring),
        opacity 200ms var(--ff-ease-enter);

    .wp-meta-slot.on & {
        transform: translateX(0) scale(1);
        opacity: 1;
    }

    /* 全局 `::-webkit-scrollbar` 是 8px，这里归零（`scrollbar-width` 之外的双保险） */
    &::-webkit-scrollbar {
        width: 0;
        height: 0;
    }
}

/* 高度过渡：量到第一版之后才开（否则打开时从 0 长高，与"推进来"打架） */
.wp-meta.is-anim {
    transition:
        transform 300ms var(--ff-ease-spring),
        opacity 200ms var(--ff-ease-enter),
        height 200ms var(--ff-ease-enter);
}

.wp-meta-inner { padding: var(--ff-sp-4); }

/* 换片：新内容淡入 160ms，配合高度过渡 ⇒ 像"换了一页"，不是"文字闪一下" */
.wp-meta-body {
    animation: wp-body-in 160ms var(--ff-ease-enter) both;
}

@keyframes wp-body-in {
    from { opacity: 0; }
    to { opacity: 1; }
}

@media (prefers-reduced-motion: reduce) {
    .wp-meta.is-anim { transition: transform 220ms var(--ff-ease-enter); }
    .wp-meta-body { animation: none; }
}

/**
 * 底部栏跟着资料卡开合平移 —— 封面、卡片、栏共用一条中轴（与详情浮层同一套）。
 * 栏是整屏居中的，卡片一开，封面中心左移 (卡片宽 + 间距) / 2，栏不跟就会落在两者的缝上。
 * 位移量与槽的 260ms 同拍，看起来是"整块布局在呼吸"，不是两个东西各动各的。
 * ⚠️ 连翻时槽是 70ms 延迟 + 180ms 收起，栏必须**先**收（0ms），否则一个先一个后，露馅。
 */
.wp .ptb-bar {
    translate: 0 0;
    scale: 1;
    opacity: 1;
    transition:
        transform 260ms var(--ff-ease-enter),
        translate 300ms var(--ff-ease-spring) 95ms,
        scale 300ms var(--ff-ease-spring) 95ms,
        opacity 200ms var(--ff-ease-enter) 95ms;
}

.wp.with-info .ptb-bar {
    transform: translateX(calc(-50% - (360px + var(--ff-sp-4)) / 2));
}

/* 连翻期间操作栏先于资料卡（0ms）带微蓄力曲率向下缩出，停手后再在资料卡弹出之后（95ms）由下向上 Q 弹冒出 */
.wp.is-bursting .ptb-bar {
    translate: 0 76px;
    scale: 0.9;
    opacity: 0;
    pointer-events: none;
    transition:
        transform 180ms var(--ff-ease-exit) 70ms,
        translate 170ms var(--ff-ease-anticipate),
        scale 170ms var(--ff-ease-anticipate),
        opacity 140ms var(--ff-ease-exit);
}

@media (prefers-reduced-motion: reduce) {
    .wp .ptb-bar,
    .wp.is-bursting .ptb-bar,
    .wp,
    .wp.is-bursting { transition: none; }
}
</style>
