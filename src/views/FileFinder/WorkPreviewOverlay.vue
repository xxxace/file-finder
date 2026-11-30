<template>
    <!-- 放大预览浮层（自绘）：纯图片条目保持干净的居中大图；已入 `library.sqlite` 的作品可同时查看资料。 -->
    <teleport to="body">
        <transition name="wp">
        <div v-if="show" class="wp" role="dialog" aria-modal="true" @click.self="close">
            <!-- 放大后可拖动看边缘（`useImagePan`，与详情浮层共用一份实现） -->
            <div ref="stageRef" class="wp-stage" :class="{ 'can-pan': zoom > 1.02, 'is-panning': panning }"
                @click.self="onStageClick" @wheel.prevent="onWheel" @dblclick.prevent
                @pointerdown="onPointerDown" @pointermove="onPointerMove"
                @pointerup="onPointerUp" @pointercancel="onPointerUp">
                <!-- 换图不硬切：旧图留在上面淡出（同详情浮层，理由见那里的 `.img-swap-*`）
                     ⚠️ 图上**不挂** `@click.self`（11-30 主人："点封面也触发取消，不对"）：
                     图是内容，点它是"看"，不是"退出"；退出只认舞台空白 / 工具条 / Esc -->
                <transition name="img-swap">
                    <img :key="src" ref="imgRef" class="wp-img" :src="src" :alt="name" draggable="false"
                        :style="{ transform: `translate(${tx}px, ${ty}px) scale(${zoom})` }" />
                </transition>
            </div>

            <!-- `@click.self`：槽的上下空白（资料卡垂直居中留出来的）也算外面，点了照样退出。
                 这里用 `close` 而不是 `onStageClick`：跟 `.wp` 的外圈 padding 同一性质（都是遮罩空白），
                 而且槽里没有拖动手势 ⇒ 不存在"放大后误关"的顾虑 -->
            <div class="wp-meta-slot" :class="{ on: showMeta }" @click.self="close">
                <aside class="wp-meta" @click.stop>
                    <!-- `loading` 必须传：换片期间 work 是空的，不传就会把"暂无入库资料"闪一下 -->
                    <WorkMetaPanel :work="work" :loading="loading"
                        @open-actor="openActor" @refresh-work="emit('refresh-work')" />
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
import type { WorkDetailRow } from '@/views/Actors/libraryApi';
import PreviewCapsuleBar from './PreviewCapsuleBar.vue';
import WorkMetaPanel from './WorkMetaPanel.vue';
import { useImagePan } from './useImagePan';

const props = defineProps<{
    show: boolean;
    src: string;
    name: string;
    index: number;
    total: number;
    zoom: number;
    work: WorkDetailRow | null;
    loading?: boolean;
}>();

/**
 * 资料栏是否占位 —— 与详情浮层同一套判据（见 `WorkDetailOverlay.vue`）：
 * 有资料就占；换片期间（上一条有资料、新的一条还没查回来）继续占着，别收起再展开；
 * 真查不到才收。槽的宽度过渡负责"出现/收起"的动画，这里只决定状态。
 */
const everShown = ref(false);
watch(() => props.work, (w) => { if (w) everShown.value = true; });
watch(() => props.loading, (l) => { if (!l && !props.work) everShown.value = false; });
const showMeta = computed(() => !!props.work || (props.loading && everShown.value));

const emit = defineEmits<{
    close: [];
    prev: [];
    next: [];
    'locate-grid': [];
    zoom: [number];
    'open-actor': [string];
    'refresh-work': [];
}>();

const close = () => emit('close');

// ── 放大后拖动（含"以指针为锚"的缩放） ─────────────────────────────────
const stageRef = ref<HTMLElement | null>(null);
const imgRef = ref<HTMLImageElement | null>(null);
const { tx, ty, panning, reset: resetPan, noteWheel, onPointerDown, onPointerMove, onPointerUp } =
    useImagePan({ zoom: () => props.zoom, stage: stageRef, img: imgRef });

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
const navByKey = (delta: -1 | 1) => {
    const now = performance.now();
    if (now - lastKeyNav < KEY_MIN_MS) return;
    lastKeyNav = now;
    if (delta < 0) emit('prev');
    else emit('next');
};

const onKeydown = (e: KeyboardEvent) => {
    if (!props.show) return;
    const stop = () => { e.preventDefault(); e.stopPropagation(); };
    if (e.key === 'Escape') { stop(); close(); return; }
    if (e.key === 'Enter') { stop(); emit('locate-grid'); return; }
    if (e.key === 'ArrowLeft') { stop(); navByKey(-1); return; }
    if (e.key === 'ArrowRight') { stop(); navByKey(1); return; }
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
    /* 间距交给资料栏槽的 padding-left —— 收起时要连间距一起收回（见 `.wp-meta-slot`） */
    padding: 16px 16px 68px;
    box-sizing: border-box;
    background: var(--ff-lightbox-scrim);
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

@media (prefers-reduced-motion: reduce) {
    .img-swap-leave-active { transition: none; }
}

/* 资料栏的槽：只动画宽度（0 ↔ 340+16）。理由与详情浮层同一份，见 `WorkDetailOverlay.vue` ——
   `<transition>` + `v-if` 会让"翻页"和"收起"都变成整块重进重出，且收起瞬间舞台跳宽。
   ⚠️ 槽上不加 opacity 过渡：opacity < 1 会造出新的 backdrop root，玻璃会先"变实心"再变玻璃。 */
.wp-meta-slot {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    width: 0;
    padding-left: 0;
    overflow: hidden;
    transition: width 220ms var(--ff-ease-enter), padding-left 220ms var(--ff-ease-enter);

    &.on {
        width: 340px;
        padding-left: var(--ff-sp-4);
    }
}

.wp-meta {
    flex: 0 0 auto;
    /* 贴右缘：槽变宽时露出的是左侧 ⇒ 视觉上从右边推进来 */
    margin-left: auto;
    width: 340px;
    max-height: 100%;
    overflow-y: auto;
    padding: var(--ff-sp-4);
    box-sizing: border-box;
    border-radius: var(--ff-radius-card);
    /* 与详情浮层的侧栏**同一块玻璃**：同一个东西（`WorkMetaPanel`）只有一份实现，
       材质也只能有一种 —— 否则"放大看"和"看详情"是两套观感。
       ⚠️ 原来是实心 `--ff-panel`，而里面的 tag/位置行已按"玻璃底"取值（2026-11-30 统一）。 */
    background: var(--ff-tip-bg);
    backdrop-filter: var(--ff-tip-backdrop);
    box-shadow: var(--ff-tip-shadow);
    color: var(--ff-text-1);
    transform: translateX(14px);
    transition: transform 220ms var(--ff-ease-enter);

    .wp-meta-slot.on & { transform: none; }
}
</style>
