<template>
    <!-- 沉浸式作品详情浮层：封面在左（尽可能大且缩略图/高清图等比例撑满舞台、零跳变），
         详情在右（克制精简），底部还原 48px 全 icon 磨砂大胶囊工具条。 -->
    <teleport to="body">
        <transition name="wd">
        <div v-if="show" class="wd" role="dialog" aria-modal="true" @click.self="onBackdropClick"
            @wheel.prevent="onWheel">
            <!-- 氛围背景层：当前海报柔化铺底，营造影院沉浸景深 -->
            <div class="wd-ambient" aria-hidden="true">
                <img v-if="src" :key="src" class="wd-ambient-img" :src="src" alt="" />
                <div class="wd-ambient-scrim" />
            </div>

            <!-- 主体：左大画幅封面 + 右侧详情栏 -->
            <div class="wd-layout" @click.self="onBackdropClick">
                <!-- 放大后可拖动看边缘（`useImagePan`，与放大大图共用一份实现） -->
                <div ref="stageRef" class="wd-stage" :class="{ 'can-pan': zoom > 1.02, 'is-panning': panning }"
                    @click.self="onBackdropClick" @dblclick.prevent="emit('zoom', 0)"
                    @pointerdown="onPointerDown" @pointermove="onPointerMove"
                    @pointerup="onPointerUp" @pointercancel="onPointerUp">
                    <!-- 换图（缩略图→清晰版 / 翻页）不硬切：旧图留在**上面**淡出，见 `.img-swap-*` -->
                    <!-- ⚠️ 点封面**不退出**（11-30 主人："点封面渲染的区域也触发取消，不对"）。
                         但 `.wd-poster` 的盒子铺满舞台、竖图两侧黑边也在它身上 ⇒ 交给 `hitContent` 分：
                         落在画面里 = 看（不做事），落在黑边上 = 空白（退出） -->
                    <transition name="img-swap">
                        <img v-if="src" :key="src" ref="imgRef" class="wd-poster" :src="src" :alt="name" draggable="false"
                            :style="{ transform: `translate(${tx}px, ${ty}px) scale(${zoom})` }"
                            @click="onPosterClick" />
                    </transition>
                </div>

                <!-- 资料栏：**不用 v-if、用宽度过渡**（原因见样式里那段注释）。
                     换片时它一直挂着，内容就地换；真没资料了才整条收起。
                     `@click.self`：槽的上下空白（资料卡垂直居中留出来的）也算舞台外，点了照样退出。 -->
                <div class="wd-info-slot" :class="{ on: showInfo }" @click.self="onBackdropClick">
                    <aside class="wd-info-sheet" @click.stop @wheel.stop>
                        <WorkMetaPanel :work="work" :loading="loading"
                            @open-actor="(id) => emit('open-actor', id)" @refresh-work="emit('refresh-work')" />
                    </aside>
                </div>
            </div>

            <!-- 底部还原版 48px 全 icon 磨砂大胶囊工具条 -->
            <PreviewCapsuleBar :name="name" :index="index" :total="total" :zoom="zoom"
                :show-info-toggle="true" :info-visible="infoVisible"
                @close="close" @prev="emit('prev')" @next="emit('next')"
                @locate-grid="emit('locate-grid')" @zoom="(d) => emit('zoom', d)"
                @toggle-info="toggleInfo" />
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
    suspended: boolean;
    src: string;
    name: string;
    index: number;
    total: number;
    zoom: number;
    work: WorkDetailRow | null;
    loading: boolean;
}>();

const emit = defineEmits<{
    close: [];
    prev: [];
    next: [];
    'locate-grid': [];
    zoom: [number];
    'open-actor': [string];
    'refresh-work': [];
}>();

const infoVisible = ref(true);
/** 用户手动点过那个按钮没有 —— 点过之后就以他的意思为准，不再自动收 */
const infoUserSet = ref(false);
/**
 * 「这一层曾经有资料栏」的粘性标记。
 *
 * 为什么需要它：换片时父级会先把 `work` 置空再重新查（那是防"串台"的既有裁决，不动它），
 * 单看 `!!work` 就会**每翻一页都收起再展开一次**。有了这个标记，翻页期间资料栏原地挂着
 * （里面显示骨架），只有"查完了确实没资料"才真的收起。
 */
const everShown = ref(false);
watch(() => props.work, (w) => { if (w) everShown.value = true; });
watch(() => props.loading, (l) => { if (!l && !props.work) everShown.value = false; });

/**
 * 资料栏要不要占位。
 *
 * 判据：**有资料就一定显示**；没有资料时只在两种情况下显示：
 * ① 用户自己点开过（那时是空态）；② 正在换片、而上一条有资料（原地等，别收）。
 * 这样纯图片目录翻页时完全不出资料栏，而作品之间翻页是"内容原地换"。
 */
const showInfo = computed(() => infoVisible.value
    && (infoUserSet.value || !!props.work || (props.loading && everShown.value)));

const toggleInfo = () => {
    infoUserSet.value = true;
    infoVisible.value = !infoVisible.value;
};

const close = () => emit('close');

// ── 放大后拖动（含"以指针为锚"的缩放） ─────────────────────────────────
const stageRef = ref<HTMLElement | null>(null);
const imgRef = ref<HTMLImageElement | null>(null);
const { tx, ty, panning, reset: resetPan, noteWheel, hitContent, onPointerDown, onPointerMove, onPointerUp } =
    useImagePan({ zoom: () => props.zoom, stage: stageRef, img: imgRef });

/** 换图就把平移归零：上一张拖到角落，新的一张必须回中心 */
watch(() => props.src, resetPan);
/** 关闭时归零，重开是干净的中心位 */
watch(() => props.show, (v) => { if (!v) resetPan(); });

function onBackdropClick() {
    if (props.zoom > 1.02) return;
    close();
}

/** 点封面：落在画面里什么都不做（图是内容），落在 contain 的黑边上按"点空白"处理 */
function onPosterClick(e: MouseEvent) {
    if (hitContent(e.clientX, e.clientY)) return;
    onBackdropClick();
}

function onWheel(e: WheelEvent) {
    noteWheel(e);
    emit('zoom', e.deltaY < 0 ? 1 : -1);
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
    if (!props.show || props.suspended) return;
    const stop = () => { e.preventDefault(); e.stopPropagation(); };
    if (e.key === 'Escape') { stop(); close(); return; }
    if (e.key === 'Enter') { stop(); emit('locate-grid'); return; }
    if (e.key === 'ArrowLeft') { stop(); navByKey(-1); return; }
    if (e.key === 'ArrowRight') { stop(); navByKey(1); return; }
    if (e.key === 'ArrowUp') { stop(); emit('zoom', 1); return; }
    if (e.key === 'ArrowDown') { stop(); emit('zoom', -1); return; }
    if (e.key === 'i' || e.key === 'I') { stop(); infoVisible.value = !infoVisible.value; }
};

window.addEventListener('keydown', onKeydown, true);
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown, true));
</script>

<style lang="less" scoped>
.wd {
    position: fixed;
    inset: 0;
    z-index: 3900;
    overflow: hidden;
    background: var(--ff-lightbox-scrim);
}

/**
 * 开合：进场 220ms 淡入、退场 140ms 只淡出（退出永远比进入短）。
 *
 * ⚠️ 两个方向都用 `<transition>` 一套机制，**不要**再给 `.wd` 挂 `animation` 做进场：
 *    两套并存时，220ms 内按 Esc 关掉，正在跑的 animation 会压住 leave 的 transition ⇒ 直接"啪"一下消失。
 * ⚠️ 退场必须是 `<transition>`（元素延后 140ms 卸载），不能靠 CSS 自己淡到 0：
 *    `v-if` 一撤元素就没了，后面的 keyframes 根本没机会播 —— 那正是"关闭是瞬时的"的成因。
 */
.wd-enter-active { transition: opacity 220ms var(--ff-ease-enter); }
.wd-leave-active { transition: opacity 140ms ease-out; }
.wd-enter-from,
.wd-leave-to { opacity: 0; }

.wd-ambient {
    position: absolute;
    inset: 0;
    pointer-events: none;
    overflow: hidden;
}

.wd-ambient-img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    filter: blur(56px) saturate(1.25);
    transform: scale(1.14);
    opacity: 0.36;
}

.wd-ambient-scrim {
    position: absolute;
    inset: 0;
    background: var(--ff-lightbox-scrim);
    opacity: 0.6;
}

.wd-layout {
    position: relative;
    z-index: 1;
    width: 100%;
    height: 100%;
    padding: 16px 20px 68px;
    box-sizing: border-box;
    display: flex;
    align-items: stretch;
    /* 间距由资料栏槽的 padding-left 给，不在这里写 gap：槽收起时要连间距一起消失 */
}

.wd-stage {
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

/* 缩略图与高清大图统一以舞台全尺寸 contain 铺开，0.3s 升级时比例尺寸完全一致、零跳变 */
.wd-poster {
    width: 100%;
    height: 100%;
    object-fit: contain;
    transform-origin: center center;
    transition: transform 140ms var(--ff-ease-move);
    user-select: none;
}

/* 拖动中必须掐掉过渡：140ms 的追赶在跟手拖动里就是"拖影/发飘"。
   ⚠️ 全路径写，不用 `.is-panning &` 嵌套（Less 化后代选择器在本项目踩过静默失效） */
.wd-stage.is-panning .wd-poster {
    transition: none;
}

/**
 * 资料栏的"槽"：只做一件事 —— 把宽度从 0 过渡到 360+16。
 *
 * ⚠️ 为什么不能用 `<transition>` + `v-if`（原来就是）：
 *   ① 首次出现能淡入，但**每次翻页也重来一遍**（父级换片时先把 work 置空）；
 *   ② 收起的瞬间元素一移除，旁边的舞台立刻变宽 ⇒ 海报"啪"地跳 360px，那不是过渡。
 *   ⇒ 槽动画 `width` + `padding-left`，海报那边是连续的（`object-fit: contain` 跟着舞台缩），
 *     资料栏从右缘滑入/滑出，与原来 `translateX(16px)` 同一个方向。
 * ⚠️ 槽上**不要加 opacity 过渡**：opacity < 1 会给 `backdrop-filter` 造出新的 backdrop root，
 *   玻璃在淡入那 200ms 里会"没有东西可透"，看着像先变实心再变玻璃。
 */
.wd-info-slot {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    width: 0;
    padding-left: 0;
    overflow: hidden;
    transition: width 220ms var(--ff-ease-enter), padding-left 220ms var(--ff-ease-enter);

    &.on {
        width: 360px;
        padding-left: var(--ff-sp-4);
    }
}

.wd-info-sheet {
    flex: 0 0 auto;
    /* 贴右缘：槽变宽时露出来的是它的左侧 ⇒ 视觉上是"从右边推进来" */
    margin-left: auto;
    width: 360px;
    max-height: 100%;
    overflow-y: auto;
    padding: var(--ff-sp-4);
    box-sizing: border-box;
    border-radius: var(--ff-radius-card);
    background: var(--ff-tip-bg);
    backdrop-filter: var(--ff-tip-backdrop);
    box-shadow: var(--ff-tip-shadow);
    color: var(--ff-text-1);
    transform: translateX(14px);
    transition: transform 220ms var(--ff-ease-enter);

    .wd-info-slot.on & { transform: none; }
}

/**
 * 换图交叉淡入（2026-11-30 主人："模糊转高清跨度太大" → "尽可能让人眼看得舒服"）。
 * 只让**离场**那张做动画：它 absolute 叠在新图**上面**，淡出 + **同时虚化**；进场那张不动、直接完整显示。
 *
 * 三个数各有依据：
 * - **300ms**（= `--ff-dur-enter`，主人 2026-11-30 要求 140 → 200 → 300 逐档试）：越长"对焦"的感觉越慢、
 *   越像电影，但糊的那层停留也越久 —— 觉得"先糊后清"明显就往回调
 *   （`var(--ff-dur-move)` = 200 / `calc(var(--ff-dur-move) * 0.7)` = 140）。
 * - **`--ff-ease-exit`**：前 1/3 时间就消失一半，尾巴缓 —— 起步不闪、收尾不拖。
 *   （`--ff-ease-move` 是给位置迁移的，前 20ms 掉一半，用在这里会像闪一下。）
 * - **虚化到 10px**：这是最关键的一条。纯 opacity 时有几十毫秒能同时看见"清晰图的一条边 +
 *   半透明糊图的同一条边"，人眼对**同一条边出现两次**极敏感。离场层边淡边糊，它的细节先没了，
 *   看到的就是"画面在对焦"，而不是"两张图叠在一起"。
 * ⚠️ 两张都做 opacity 会叠出"发暗"的谷（两张各半透明叠在深底上）—— 那正是最丑的一帧。
 * ⚠️ 进场不闪白的前提：`src` 只在图加载完之后才换（`usePreview` 先拉进缓存再换），所以新图即刻可画。
 * GPU：离场层只在这 140ms 内存在，`will-change` 也只挂在这个类上，不留常驻层。
 */
.img-swap-leave-active {
    position: absolute;
    inset: 0;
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

/* 减少动效：直接切，不留任何过渡 */
@media (prefers-reduced-motion: reduce) {
    .img-swap-leave-active { transition: none; }
}
</style>
