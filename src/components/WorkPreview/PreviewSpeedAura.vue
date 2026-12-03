<template>
    <!-- 连翻高速氛围：贴着视口四周流动的液态水波带（纯 WebGL 2，零截图、零模糊 FBO）。
         压在最顶层（z-index 30），但只画外圈 14~38px ⇒ 中间封面一个像素都不碰。 -->
    <canvas ref="canvasRef" class="ps-aura" aria-hidden="true" />
</template>

<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useTheme } from '@/hooks/useTheme';
import { rimLumps } from '@/components/DistortionWaves/model';
import { readThemeWavePalette } from '@/components/DistortionWaves/theme';
import { createAuraGl, type AuraGl } from './speedAuraGl';

const props = withDefaults(defineProps<{
    /** 由宿主传 `show && !suspended`：下层被盖住时必须停渲染 */
    active: boolean;
    /** 连击链长：0 静止 / 1 预热 / >= 2 巡航 */
    chain?: number;
    dir?: -1 | 1;
    /** 每次翻页递增（与 `useBurstStep` 同源）—— 只用来"这一下再给点速度" */
    seq?: number;
    bursting?: boolean;
}>(), { chain: 0, dir: 1, seq: 0, bursting: false });

/** 预热（第 2 步）能量：极细发丝微亮 + 轻轻流动，别抢戏 */
const WARM_ENERGY = 0.25;
/** 巡航起点（第 3 步起），随链长继续爬升 */
const CRUISE_ENERGY = 0.7;
const RISE_RATE = 4.2;
/** 停手 240ms 后约 290ms 内归零 */
const FALL_RATE = 3.5;
const IDLE = 0.002;
/** 边缘基础带宽（CSS px）：波峰外扩上限由 shader 的 MAX_W=38 兜住 */
const BASE_W = 15;
/** 贴边光尘数量（沿四周切线方向稀疏飞掠） */
const MOTES = 44;
const MOTE_MIN = 4;
const MOTE_MAX = 36;

interface Mote {
    /** 0 上 / 1 下 / 2 左 / 3 右 */
    edge: number;
    /** 沿该边 0..1 的位置 */
    u: number;
    /** 离边距离（4~36px） */
    lane: number;
    speed: number;
    size: number;
    phase: number;
    twinkle: number;
}

const canvasRef = ref<HTMLCanvasElement | null>(null);
const { theme, isDark } = useTheme();

let aura: AuraGl | null = null;
let raf = 0;
let lastTs = 0;
/** 行进相位：CPU 累加而不是 time×方向 —— 突然反向时图案不会瞬移 */
let phase = 0;
/** 慢时钟：LUMPS 游走 / 光尘呼吸用它，别跟着波峰一起飙（否则碎成频闪） */
let slow = 0;
let energy = 0;
let reduced = false;

const size = { w: 1, h: 1 };
const lumps = new Float32Array(21);
const dots = new Float32Array(MOTES * 3);
let palette = readPalette(true);

const motes: Mote[] = Array.from({ length: MOTES }, (_, i) => {
    const r = (k: number) => ((i * k) % 1 + 1) % 1;
    return {
        edge: i % 4,
        u: r(0.6180339887),
        lane: MOTE_MIN + r(0.37) * (MOTE_MAX - MOTE_MIN),
        speed: 0.1 + r(0.71) * 0.26,
        size: 1 + r(0.53) * 1.2,
        phase: i * 1.7,
        twinkle: 3 + r(0.29) * 6,
    };
});

/**
 * 主题调色：复用波纹组件同一份 token 读取（`--ff-glow-1/2/3`）。
 * 浅色主题下 glow 明度偏低，而预览底层恒为极暗的 `--ff-lightbox-scrim`
 * ⇒ 往白里提一档，保证两种主题下彩浪都通透。
 */
function readPalette(dark: boolean) {
    const p = readThemeWavePalette(['--ff-glow-1', '--ff-glow-2', '--ff-glow-3']);
    if (dark) return p;
    const lift = (c: [number, number, number]): [number, number, number] =>
        [c[0] + (255 - c[0]) * 0.22, c[1] + (255 - c[1]) * 0.22, c[2] + (255 - c[2]) * 0.22];
    return { colors: p.colors.map(lift), ahead: lift(p.ahead), behind: lift(p.behind) };
}

function targetEnergy(): number {
    if (!props.active || props.chain <= 0) return 0;
    if (props.chain === 1) return WARM_ENERGY;
    return Math.min(1, CRUISE_ENERGY + 0.06 * (props.chain - 2));
}

/** 贴边光尘：沿边框切线方向、随翻页反向飞掠，中心一个都不会有 */
function packMotes(dt: number) {
    let count = 0;
    const { w, h } = size;
    const kick = 1 + 2.2 * energy;
    for (const m of motes) {
        m.u -= props.dir * m.speed * kick * dt;   // 与波峰同向
        m.u -= Math.floor(m.u);
        const breathe = 0.55 + 0.45 * Math.sin(slow * 2.4 + m.phase * m.twinkle);
        const a = energy * breathe * 0.85;
        if (a <= 0.02) continue;
        if (m.edge === 0) { dots[count * 3] = m.u * w; dots[count * 3 + 1] = m.lane; }
        else if (m.edge === 1) { dots[count * 3] = m.u * w; dots[count * 3 + 1] = h - m.lane; }
        else if (m.edge === 2) { dots[count * 3] = m.lane; dots[count * 3 + 1] = m.u * h; }
        else { dots[count * 3] = w - m.lane; dots[count * 3 + 1] = m.u * h; }
        dots[count * 3 + 2] = Math.floor(m.size * 10) + Math.min(a, 0.999);
        count++;
    }
    return count;
}

function render(dt: number) {
    if (!aura) return;
    // 7 组 LUMPS：能量越高，边缘厚薄的游走越快（"拍岸"的有机起伏）
    lumps.set(rimLumps(slow * 0.9, size.w, size.h, 0, 0.15 + 0.5 * energy));
    const count = reduced ? 0 : packMotes(dt);
    aura.render({
        width: size.w, height: size.h,
        phase, energy,
        wind: props.dir,
        baseW: BASE_W,
        staticMode: reduced,
        palette, lumps,
        dots, dotCount: count,
        dotSize: 2.1,
    });
}

function frame(ts: number) {
    raf = 0;
    const dt = Math.min((ts - lastTs) / 1000, 0.05);
    lastTs = ts;

    const diff = targetEnergy() - energy;
    energy += Math.sign(diff) * Math.min(Math.abs(diff), (diff > 0 ? RISE_RATE : FALL_RATE) * dt);
    // 波峰速度随能量抬升（e=1 时约 4~5 次/秒掠过）；相位只往前推 ⇒ 反向是"减速再倒流"，不会闪
    if (!reduced) {
        phase += props.dir * (2.0 + 26.0 * energy) * dt;
        slow += (0.35 + 0.65 * energy) * dt;
    }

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
    palette = readPalette(isDark.value);
    resize();
    ro = new ResizeObserver(() => resize());
    ro.observe(el);
});

/**
 * 翻页打点：不发射任何环，只把速度"再顶一下"（能量由链长决定，见 `targetEnergy`）。
 * `flush: 'post'`：等属性落定再读 `dir`，避免这一下打到上一张的方向上。
 */
watch(() => props.seq, () => {
    if (!props.active || reduced || !aura) return;
    if (props.chain < 1 && !props.bursting) return;
    phase += props.dir * 0.8;
    ensureLoop();
}, { flush: 'post' });

watch(() => [props.active, props.chain, props.bursting, props.dir], () => ensureLoop());

watch(theme, async () => {
    await nextTick();
    palette = readPalette(isDark.value);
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
