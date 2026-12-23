<template>
    <div class="cover-stack" :class="{ 'is-panning': panning }">
        <img v-for="(layer, i) in layers" :key="i" :ref="(el) => setEl(i, el)" class="cover-layer"
            :class="{ 'is-shown': layer.shown, 'is-top': i === topIdx }"
            :src="layer.src || undefined" draggable="false" :style="layerStyle(layer)"
            :alt="i === topIdx && layer.shown ? alt : ''"
            :aria-hidden="i === topIdx && layer.shown ? undefined : 'true'"
            @load="onLoad(i)" @error="onError(i)" @click="onClick($event, i)" />
    </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, reactive, ref, watch } from 'vue';

/**
 * 封面单图置换（详情浮层 / 放大预览共用）：两个常驻 `<img>` 槽位，不重建 DOM。
 * 新图先加载 + decode 完成，再在同一帧让旧图让位、新图直接上屏（不叠影、不淡入）；
 * 缩放/平移的 transform 同时作用于两层；未显示的层 `visibility: hidden`，不会露出浏览器原生裂图占位。
 */
interface Layer { src: string; shown: boolean; z: number; gen: number }

const props = withDefaults(defineProps<{
    src: string; alt?: string; tx?: number; ty?: number; zoom?: number; panning?: boolean;
}>(), { alt: '', tx: 0, ty: 0, zoom: 1, panning: false });

const emit = defineEmits<{ active: [HTMLImageElement]; load: [HTMLImageElement]; click: [MouseEvent] }>();

const layers = reactive<[Layer, Layer]>([
    { src: '', shown: false, z: 0, gen: 0 },
    { src: '', shown: false, z: 0, gen: 0 },
]);
const els: [HTMLImageElement | null, HTMLImageElement | null] = [null, null];
const topIdx = ref(-1);

let pendingIdx = -1;
let zSeq = 0;
let seq = 0;
let blankTimer: number | undefined;

const layerStyle = (layer: Layer) => ({
    transform: `translate(${props.tx}px, ${props.ty}px) scale(${props.zoom})`,
    zIndex: layer.z,
});

function setEl(i: number, el: unknown) { els[i] = el instanceof HTMLImageElement ? el : null; }

function clearBlankTimer() {
    if (blankTimer !== undefined) { window.clearTimeout(blankTimer); blankTimer = undefined; }
}

function hideLayer(i: number) {
    const layer = layers[i];
    layer.shown = false;
    layer.src = '';
    layer.gen = 0;
    layer.z = 0;
}

function clearPending() {
    if (pendingIdx < 0) return;
    const p = pendingIdx;
    pendingIdx = -1;
    hideLayer(p);
}

function hideNow() {
    clearBlankTimer();
    pendingIdx = -1;
    topIdx.value = -1;
    hideLayer(0);
    hideLayer(1);
}

function activate(next: string) {
    if (!next) {
        clearPending();
        if (topIdx.value < 0) {
            hideNow();
            return;
        }
        // 宿主切封面时可能先把 src 置空一拍：旧图先留着等下一个非空 src；超时仍空才隐藏。
        if (blankTimer === undefined) {
            blankTimer = window.setTimeout(() => {
                blankTimer = undefined;
                hideNow();
            }, 160);
        }
        return;
    }
    clearBlankTimer();

    const curTop = topIdx.value;
    if (curTop >= 0 && layers[curTop].src === next && layers[curTop].shown) {
        if (pendingIdx >= 0 && pendingIdx !== curTop) clearPending();
        return;
    }
    if (pendingIdx >= 0 && layers[pendingIdx].src === next) return;

    clearPending();
    const slot = (curTop === 0 ? 1 : 0);
    const gen = ++seq;
    const layer = layers[slot];
    layer.gen = gen;
    layer.src = next;
    layer.shown = false;
    layer.z = 0;
    pendingIdx = slot;
}

async function onLoad(i: number) {
    if (pendingIdx !== i || !layers[i].src) return;
    const layer = layers[i];
    const el = els[i];
    if (!el || el.getAttribute('src') !== layer.src) return;
    const gen = layer.gen;
    try {
        await el.decode?.();
    } catch {
        // 解码失败仍可能已拿到可画帧；下面用 naturalWidth 兜底
    }
    if (pendingIdx !== i || layer.gen !== gen || !layer.src) return;
    if (!el.complete || el.naturalWidth === 0) {
        clearPending();
        return;
    }

    const old = topIdx.value;
    if (old >= 0 && old !== i) hideLayer(old);
    layer.z = ++zSeq;
    layer.shown = true;
    topIdx.value = i;
    pendingIdx = -1;

    emit('active', el);
    emit('load', el);
}

function onError(i: number) {
    if (pendingIdx !== i) return;
    pendingIdx = -1;
    hideLayer(i);
}

function onClick(e: MouseEvent, i: number) { if (i === topIdx.value) emit('click', e); }

watch(() => props.src, activate, { immediate: true });

onBeforeUnmount(() => {
    clearBlankTimer();
    seq += 1;
});
</script>

<style scoped>
.cover-stack {
    position: absolute;
    inset: 0;
    pointer-events: none;
}

.cover-layer {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: contain;
    object-position: center;
    opacity: 0;
    /* 没有 src / 加载中 / 已隐藏的层一律不画：Chrome 会给无 src 的 img 画原生边框与裂图图标 */
    visibility: hidden;
    pointer-events: none;
    user-select: none;
    transform-origin: center center;
    transition: transform 140ms var(--ff-ease-move);
}

.cover-layer.is-shown {
    opacity: 1;
    visibility: visible;
}

.cover-layer.is-top {
    pointer-events: auto;
}

.cover-stack.is-panning .cover-layer {
    transition: none;
}

@media (prefers-reduced-motion: reduce) {
    .cover-layer { transition: none; }
}
</style>
