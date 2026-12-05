<template>
    <!-- 连翻高速氛围：置顶（z-index 30）径向纵深穿越场。
         通过 DistortionWaves 同源三级模糊金字塔与 5 光谱径向色散拉丝，把封面外缘与四周暗箱化作
         向消失点汇聚的超光速流场，中心主体始终保持清晰可辨，停手即丝滑收敛。 -->
    <canvas ref="canvasRef" class="ps-aura" aria-hidden="true" />
</template>

<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useTheme } from '@/hooks/useTheme';
import type { Palette, RGB } from '@/components/DistortionWaves/model';
import { cssColorToRgb, readThemeWavePalette } from '@/components/DistortionWaves/theme';
import { createAuraGl, type AuraGl } from './speedAuraGl';

const props = withDefaults(defineProps<{
    /** 由宿主传 `show && !suspended`：下层被盖住时必须停渲染 */
    active: boolean;
    /** 连击链长：0 静止 / 1 预热 / >= 2 巡航 */
    chain?: number;
    dir?: -1 | 1;
    /** 每次翻页递增（与 `useBurstStep` 同源） */
    seq?: number;
    /** 当前预览封面地址：供离屏纹理做径向曲率色散取样，不干扰 DOM 原图缓存 */
    posterSrc?: string;
}>(), { chain: 0, dir: 1, seq: 0, posterSrc: '' });

const WARM_ENERGY = 0.36;
const CRUISE_ENERGY = 0.86;
const RISE_RATE = 7.5;
const FALL_RATE = 3.6;
const IDLE = 0.002;

const canvasRef = ref<HTMLCanvasElement | null>(null);
const { theme, isDark } = useTheme();

let aura: AuraGl | null = null;
let raf = 0;
let lastTs = 0;
let travel = 0;
let energy = 0;
let dirSmooth = 1;
let reduced = false;

const size = { w: 1, h: 1 };
const posterRect: [number, number, number, number] = [0.25, 0.05, 0.5, 0.85];
let scrim: RGB = [6, 7, 9];
let palette: Palette = readThemeWavePalette(['--ff-glow-1', '--ff-glow-2', '--ff-glow-3']);

/**
 * 独立离屏 Image，用来把海报图抠成 WebGL 纹理。
 *
 * ⚠️ `crossOrigin` **只在 http(s) 地址上设**：2026-12-05 起海报可能是一个 `blob:` 地址
 * （高清图由 `useSharpLoader` 只下一次、四个消费者共用同一个 blob）。对 `blob:` 设
 * `crossOrigin` 会让请求走 CORS 模式，而 blob 本身已是同源，多这一步只有坏处。
 */
const texImg = new Image();
texImg.decoding = 'async';
const isHttpUrl = (s: string) => /^https?:/i.test(s);
let loadedSrc = '';
let texSeq = 0;
let rectDirty = true;

function readThemeColors() {
    const cs = getComputedStyle(document.documentElement);
    scrim = cssColorToRgb(cs.getPropertyValue('--ff-lightbox-scrim').trim(), [6, 7, 9]);
    const p = readThemeWavePalette(['--ff-glow-1', '--ff-glow-2', '--ff-glow-3']);
    if (isDark.value) {
        palette = p;
        return;
    }
    const lift = (c: RGB): RGB => [
        Math.round(c[0] + (255 - c[0]) * 0.22),
        Math.round(c[1] + (255 - c[1]) * 0.22),
        Math.round(c[2] + (255 - c[2]) * 0.22),
    ];
    palette = { colors: p.colors.map(lift), ahead: lift(p.ahead), behind: lift(p.behind) };
}

const MAX_TEX_DIM = 512;

function uploadTexImg(src: string, seq: number) {
    if (!aura) return;
    const nw = texImg.naturalWidth;
    const nh = texImg.naturalHeight;
    if (nw <= 0 || nh <= 0) return;
    if (typeof createImageBitmap === 'function' && (nw > MAX_TEX_DIM || nh > MAX_TEX_DIM)) {
        const scale = MAX_TEX_DIM / Math.max(nw, nh);
        const resizeWidth = Math.max(1, Math.round(nw * scale));
        const resizeHeight = Math.max(1, Math.round(nh * scale));
        // 后台线程完成降采样，避免 2K/4K 大图同步缩放与纹理上传卡住主线程
        createImageBitmap(texImg, { resizeWidth, resizeHeight, resizeQuality: 'low' })
            .then((bmp) => {
                if (seq !== texSeq || !aura) {
                    bmp.close();
                    return;
                }
                loadedSrc = src;
                aura.setPoster(bmp);
                bmp.close();
                rectDirty = true;
            })
            .catch(() => {
                if (seq !== texSeq || !aura) return;
                loadedSrc = src;
                aura.setPoster(texImg);
                rectDirty = true;
            });
        return;
    }
    loadedSrc = src;
    aura.setPoster(texImg);
    rectDirty = true;
}

function syncPosterTexture(src: string) {
    if (!aura) return;
    if (!src || !props.active) {
        loadedSrc = '';
        aura.setPoster(null);
        return;
    }
    if (src === loadedSrc && texImg.complete && texImg.naturalWidth > 0) return;
    // 换地址前把 CORS 模式调对（blob 走默认，http 走 anonymous）—— 只在真正要换源时做
    const wishCross = isHttpUrl(src) ? 'anonymous' : '';
    if ((texImg.getAttribute('crossorigin') ?? '') !== wishCross) {
        texImg.removeAttribute('src');
        if (wishCross) texImg.setAttribute('crossorigin', wishCross);
        else texImg.removeAttribute('crossorigin');
    }
    const seq = ++texSeq;
    texImg.onload = () => {
        if (seq !== texSeq || !aura) return;
        uploadTexImg(src, seq);
    };
    texImg.onerror = () => {
        if (seq !== texSeq || !aura) return;
        loadedSrc = '';
        aura.setPoster(null);
    };
    texImg.src = src;
    if (texImg.complete && texImg.naturalWidth > 0) {
        texImg.onload = null;
        texImg.onerror = null;
        uploadTexImg(src, seq);
    }
}

/** 精确测量当前封面实际绘制区域（含 object-fit: contain 黑边与放大拖动变换），对齐像素级折射 */
function refreshPosterRect() {
    const el = canvasRef.value;
    const root = el?.parentElement;
    if (!el || !root || size.w <= 1 || size.h <= 1) return;
    const img = root.querySelector<HTMLImageElement>(
        '.wd-poster:not(.img-swap-leave-active), .wp-img:not(.img-swap-leave-active)',
    );
    if (!img) return;
    const cr = el.getBoundingClientRect();
    const ir = img.getBoundingClientRect();
    if (ir.width < 4 || ir.height < 4) return;

    let drawW = ir.width;
    let drawH = ir.height;
    let drawL = ir.left - cr.left;
    let drawT = ir.top - cr.top;
    const nw = img.naturalWidth || texImg.naturalWidth;
    const nh = img.naturalHeight || texImg.naturalHeight;
    if (nw > 0 && nh > 0) {
        const boxAr = ir.width / ir.height;
        const imgAr = nw / nh;
        if (imgAr > boxAr) {
            drawH = ir.width / imgAr;
            drawT += (ir.height - drawH) * 0.5;
        } else {
            drawW = ir.height * imgAr;
            drawL += (ir.width - drawW) * 0.5;
        }
    }

    posterRect[0] = drawL / size.w;
    posterRect[1] = drawT / size.h;
    posterRect[2] = drawW / size.w;
    posterRect[3] = drawH / size.h;
}

function targetEnergy(): number {
    if (!props.active || props.chain <= 0) return 0;
    if (props.chain === 1) return WARM_ENERGY;
    return Math.min(1, CRUISE_ENERGY + 0.05 * (props.chain - 2));
}

function frame(ts: number) {
    raf = 0;
    if (!aura) return;
    // ts 来自 vsync 时间轴，可能略早于上一帧时间戳；钳位 >= 0 防止负 dt 掐死动画循环
    const dt = lastTs > 0 ? Math.max(0, Math.min((ts - lastTs) / 1000, 0.05)) : 1 / 60;
    lastTs = ts;

    const target = targetEnergy();
    const diff = target - energy;
    energy = Math.max(0, energy + Math.sign(diff) * Math.min(Math.abs(diff), (diff > 0 ? RISE_RATE : FALL_RATE) * dt));
    dirSmooth += (props.dir - dirSmooth) * Math.min(1, dt / 0.12);
    if (!reduced) travel += (0.28 + 0.95 * energy) * dt;

    if (rectDirty) {
        rectDirty = false;
        refreshPosterRect();
    }

    aura.render({
        width: size.w, height: size.h,
        energy, travel, dir: dirSmooth,
        staticMode: reduced,
        posterRect,
        scrim,
        palette,
    });

    if (energy > IDLE || target > IDLE) raf = requestAnimationFrame(frame);
    else { energy = 0; aura.clear(); }
}

function ensureLoop() {
    if (raf || !aura) return;
    lastTs = 0;
    raf = requestAnimationFrame(frame);
}

function resize() {
    const el = canvasRef.value;
    if (!el || !aura) return;
    const w = el.clientWidth;
    const h = el.clientHeight;
    if (w <= 0 || h <= 0) return;
    size.w = w;
    size.h = h;
    aura.resize(w, h);
    rectDirty = false;
    refreshPosterRect();
    if (energy > IDLE) ensureLoop();
    else aura.clear();
}

const mq = typeof window !== 'undefined' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
const onMotionPref = () => { reduced = mq?.matches === true; ensureLoop(); };
mq?.addEventListener('change', onMotionPref);

let ro: ResizeObserver | null = null;

onMounted(() => {
    const el = canvasRef.value;
    if (!el) return;
    aura = createAuraGl(el);
    if (!aura) return;
    reduced = mq?.matches === true;
    readThemeColors();
    syncPosterTexture(props.posterSrc);
    resize();
    ro = new ResizeObserver(() => resize());
    ro.observe(el);
});

watch(() => props.posterSrc, (s) => {
    rectDirty = true;
    // 静止停稳后高清图升级无需重拉纹理；只有正在播放或待机准备起势时才同步
    if (energy <= IDLE && props.chain <= 0) return;
    syncPosterTexture(s);
});

watch(() => props.seq, () => {
    if (!props.active || !aura) return;
    rectDirty = true;
    ensureLoop();
}, { flush: 'post' });

watch(() => [props.active, props.chain, props.dir], () => {
    if (props.active && props.posterSrc && props.posterSrc !== loadedSrc) {
        syncPosterTexture(props.posterSrc);
    }
    rectDirty = true;
    ensureLoop();
});

watch(theme, async () => {
    await nextTick();
    readThemeColors();
    ensureLoop();
});

onBeforeUnmount(() => {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    ro?.disconnect();
    ro = null;
    mq?.removeEventListener('change', onMotionPref);
    texSeq += 1;
    texImg.onload = null;
    texImg.onerror = null;
    texImg.src = 'data:,';
    aura?.dispose();
    aura = null;
});
</script>

<style lang="less" scoped>
.ps-aura {
    position: absolute;
    inset: 0;
    z-index: 30;
    width: 100%;
    height: 100%;
    display: block;
    pointer-events: none;
}
</style>
