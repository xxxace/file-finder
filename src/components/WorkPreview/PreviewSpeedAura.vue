<template>
    <!-- 连翻高速氛围：暗房破风空间场（纯 WebGL 2，零截图、零模糊 FBO）。
         压在最顶层但只画外圈 ⇒ 中间封面清晰干净，四周向后高速掠过。 -->
    <canvas ref="canvasRef" class="ps-aura" aria-hidden="true" />
</template>

<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useTheme } from '@/hooks/useTheme';
import { cssColorToRgb } from '@/components/DistortionWaves/theme';
import type { RGB } from '@/components/DistortionWaves/model';
import { createAuraGl, type AuraGl } from './speedAuraGl';

const props = withDefaults(defineProps<{
    /** 由宿主传 `show && !suspended`：下层被盖住时必须停渲染 */
    active: boolean;
    /** 连击链长：0 静止 / 1 预热 / >= 2 巡航 */
    chain?: number;
    dir?: -1 | 1;
    /** 每次翻页递增（与 `useBurstStep` 同源） */
    seq?: number;
    bursting?: boolean;
}>(), { chain: 0, dir: 1, seq: 0, bursting: false });

/** 预热（第 2 步）：刚踩下油门，破风刚起来 */
const WARM_ENERGY = 0.24;
/** 巡航起点（第 3 步起），随链长继续爬升 */
const CRUISE_ENERGY = 0.78;
const RISE_RATE = 4.4;
/** 停手后 ~280ms 归零 */
const FALL_RATE = 3.6;
const IDLE = 0.002;
/** 柱壳粒子数 */
const FLAKES = 72;
/** 尾迹长度（透视空间里的 z 差）：越快拉得越长 */
const TRAIL_MIN = 0.015;
const TRAIL_MAX = 0.15;

interface Flake {
    ang: number;
    r: number;
    z: number;
    /** 闪烁相位 / 亮度扰动 */
    seed: number;
}

const canvasRef = ref<HTMLCanvasElement | null>(null);
const { theme, isDark } = useTheme();

let aura: AuraGl | null = null;
let raf = 0;
let lastTs = 0;
/** 推进量：只增不减 ⇒ 速度只可能越来越快，不会因为能量抖动而倒退 */
let travel = 0;
let energy = 0;
let dirSmooth = 1;
let reduced = false;

const size = { w: 1, h: 1 };
let core: RGB = [255, 255, 255];
let haze: RGB = [236, 244, 255];
const trailBuf = new Float32Array(FLAKES * 6 * 5);

const flakes: Flake[] = Array.from({ length: FLAKES }, (_, i) => ({
    ang: ((i * 2.399963) % (Math.PI * 2)),
    r: 0.32 + ((i * 0.6180339887) % 1) * 0.83,
    z: 0.06 + ((i * 0.7548776662) % 1) * 0.94,
    seed: (i * 0.37) % 1,
}));

const mix = (a: RGB, b: RGB, t: number): RGB => [
    a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t,
];

/**
 * 配色：冷银白为主，雾与尾迹只掺 15~22% 品牌冰蓝。
 * ⚠️ 必须先 `getPropertyValue` 把 token 解析成具体色值 —— canvas 的 `fillStyle` 不认 `var()`，
 *    直接把 `var(--ff-…)` 塞进去会静默变成黑色（`cssColorToRgb` 只能解析真实颜色字符串）。
 * 两层底色都是极暗的 `--ff-lightbox-scrim` ⇒ 深浅主题下都是同一套通透冷调。
 */
function readColors() {
    const cs = getComputedStyle(document.documentElement);
    const readVar = (name: string) => cs.getPropertyValue(name).trim();
    core = cssColorToRgb(readVar('--ff-on-highlight'));      // 缺省回落 [255,255,255]
    const brand = cssColorToRgb(readVar('--ff-highlight'));
    haze = mix(core, brand, isDark.value ? 0.18 : 0.22);
}

function targetEnergy(): number {
    if (!props.active || props.chain <= 0) return 0;
    if (props.chain === 1) return WARM_ENERGY;
    return Math.min(1, CRUISE_ENERGY + 0.05 * (props.chain - 2));
}

/** 透视投影：z 越小越近 ⇒ 偏移越大（冲出屏幕） */
function project(f: Flake, z: number, out: { x: number; y: number }) {
    const minDim = Math.min(size.w, size.h);
    const k = (0.42 * minDim) / Math.max(z, 0.02);
    const aspect = size.w / Math.max(size.h, 1);
    out.x = size.w / 2 + Math.cos(f.ang) * f.r * k * aspect;
    out.y = size.h / 2 + Math.sin(f.ang) * f.r * k;
}

const head = { x: 0, y: 0 };
const tail = { x: 0, y: 0 };

/** 推进 + 投影成细长四边形；中心安全区内自动淡出，绝不在封面上划线 */
function buildTrails(dt: number) {
    const minDim = Math.min(size.w, size.h);
    const speed = 0.35 + 2.4 * energy;
    const trailLen = TRAIL_MIN + (TRAIL_MAX - TRAIL_MIN) * energy;
    const halfW = 0.85 + 0.6 * energy;
    let verts = 0;

    for (const f of flakes) {
        f.z -= speed * dt;
        if (f.z <= 0.04) {
            f.z = 1;
            f.ang = (f.ang + 2.399963 + f.seed * 3.1) % (Math.PI * 2);
            f.r = 0.32 + ((f.seed + f.z * 0.37) % 1) * 0.83;
        }

        project(f, f.z, head);
        project(f, Math.min(1, f.z + trailLen), tail);

        // 中心裁剪必须和 shader 的椭圆遮罩同一条曲线（0.34 / 0.50）；头尾都算 ——
        // 尾端在**内侧**（更远的 z 投影更靠消失点），只算头会让尾巴尖扎进封面
        const mn = (x: number, y: number) => Math.hypot(
            (x - size.w / 2) / (0.34 * minDim), (y - size.h / 2) / (0.50 * minDim));
        const focal = Math.min(
            Math.min(Math.max((mn(head.x, head.y) - 0.82) / 0.5, 0), 1),
            Math.min(Math.max((mn(tail.x, tail.y) - 0.82) / 0.5, 0), 1),
        );
        const dist = Math.hypot(head.x - size.w / 2, head.y - size.h / 2);
        const spawn = Math.min(Math.max((1 - f.z) / 0.12, 0), 1);
        const edge = 0.55 + 0.45 * Math.min(dist / (minDim * 0.5), 1);
        // 0.72：头部最亮也不到纯白饱和，避免把线条画成"电焊"
        const a = energy * focal * spawn * edge * (0.55 + 0.45 * f.seed) * 0.72;
        if (a <= 0.01) continue;

        const vx = tail.x - head.x;
        const vy = tail.y - head.y;
        const len = Math.hypot(vx, vy);
        if (len < 0.5) continue;
        const nx = (-vy / len) * halfW;
        const ny = (vx / len) * halfW;

        const o = verts * 5;
        const put = (i: number, x: number, y: number, u: number, v: number) => {
            const b = o + i * 5;
            trailBuf[b] = x; trailBuf[b + 1] = y; trailBuf[b + 2] = u; trailBuf[b + 3] = v; trailBuf[b + 4] = a;
        };
        put(0, head.x + nx, head.y + ny, 0, -1);
        put(1, head.x - nx, head.y - ny, 0, 1);
        put(2, tail.x + nx, tail.y + ny, 1, -1);
        put(3, head.x - nx, head.y - ny, 0, 1);
        put(4, tail.x - nx, tail.y - ny, 1, 1);
        put(5, tail.x + nx, tail.y + ny, 1, -1);
        verts += 6;
    }
    return verts;
}

function render(dt: number) {
    if (!aura) return;
    const verts = reduced ? 0 : buildTrails(dt);
    aura.render({
        width: size.w, height: size.h,
        energy, travel,
        dir: dirSmooth,
        staticMode: reduced,
        core, haze,
        trail: trailBuf, trailVerts: verts,
    });
}

function frame(ts: number) {
    raf = 0;
    const dt = Math.min((ts - lastTs) / 1000, 0.05);
    lastTs = ts;

    const diff = targetEnergy() - energy;
    energy += Math.sign(diff) * Math.min(Math.abs(diff), (diff > 0 ? RISE_RATE : FALL_RATE) * dt);
    dirSmooth += (props.dir - dirSmooth) * Math.min(1, dt / 0.12);
    if (!reduced) travel += (0.35 + 2.1 * energy) * dt;

    render(dt);
    if (energy > IDLE) raf = requestAnimationFrame(frame);
    else { energy = 0; aura?.clear(); }
}

function ensureLoop() {
    if (raf || !aura) return;
    lastTs = performance.now();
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
    aura = createAuraGl(el);   // 不支持 WebGL 2 ⇒ null，画布留空（功能不受影响）
    if (!aura) return;
    reduced = mq?.matches === true;
    readColors();
    resize();
    ro = new ResizeObserver(() => resize());
    ro.observe(el);
});

/** 翻页打点只是一个"继续跑"的信号：能量由链长决定，推进量按能量积分（不跳变） */
watch(() => props.seq, () => {
    if (!props.active || !aura) return;
    ensureLoop();
}, { flush: 'post' });

watch(() => [props.active, props.chain, props.bursting, props.dir], () => ensureLoop());

watch(theme, async () => {
    await nextTick();
    readColors();
    ensureLoop();
});

onBeforeUnmount(() => {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    ro?.disconnect();
    ro = null;
    mq?.removeEventListener('change', onMotionPref);
    aura?.dispose();
    aura = null;
});
</script>

<style lang="less" scoped>
.ps-aura {
    position: absolute;
    inset: 0;
    /* 压在 .wd-layout(1) / 资料栏 / 胶囊条(20) 之上，且让所有点击与拖动穿透 */
    z-index: 30;
    width: 100%;
    height: 100%;
    display: block;
    pointer-events: none;
}
</style>
