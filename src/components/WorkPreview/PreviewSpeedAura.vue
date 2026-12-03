<template>
    <!-- 预览浮层四周的高速氛围（纯 WebGL 2，无截图、无离屏模糊）。
         只画**外围安全边带**，中心 ~77% 一个像素都不画 ⇒ 绝不压暗正在看的封面。 -->
    <canvas ref="canvasRef" class="ps-aura" aria-hidden="true" />
</template>

<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useTheme } from '@/hooks/useTheme';
import { rimLumps } from '@/components/DistortionWaves/model';
import { readThemeWavePalette } from '@/components/DistortionWaves/theme';
import { createAuraGl, type AuraGl } from './speedAuraGl';

type RGB = [number, number, number];

const props = withDefaults(defineProps<{
    /** 由宿主传 `show && !suspended`：下层被盖住时必须停渲染 */
    active: boolean;
    /** 连击链长：0 静止 / 1 预热 / >= 2 巡航 */
    chain?: number;
    dir?: -1 | 1;
    /** 每次翻页递增（与 `useBurstStep` 同源），只用来"打一个脉冲" */
    seq?: number;
    bursting?: boolean;
}>(), { chain: 0, dir: 1, seq: 0, bursting: false });

/** 预热能量（第 2 步）：看得见"在提速"，但不至于像正式连翻 */
const WARM_ENERGY = 0.3;
/** 巡航起点（第 3 步），之后随链长继续爬升，封顶 1 */
const CRUISE_ENERGY = 0.74;
/** 升 / 降速率（1/s）：1 → 0 约 290ms，与资料卡弹回衔接 */
const RISE_RATE = 4.2;
const FALL_RATE = 3.5;
/** 归零阈值：低于它直接停帧（静止态零空闲功耗） */
const IDLE = 0.002;
/** 单步脉冲衰减时长（秒） */
const KICK_DECAY = 0.26;

const canvasRef = ref<HTMLCanvasElement | null>(null);
const { theme, isDark } = useTheme();

let aura: AuraGl | null = null;
let raf = 0;
let lastTs = 0;
let pxScale = 1;
/** 自己累计的动画时钟（秒）：停帧再启动不会"跳一下"，也不受 `performance.now()` 起点影响 */
let clock = 0;

let energy = 0;
let kick = 0;
let dirSmooth = 1;
let reduced = false;

const lumpBuf = new Float32Array(21);
const colA = new Float32Array(3);
const colB = new Float32Array(3);
const colC = new Float32Array(3);

/** `rimLumps` 用 1×1 归一化盒子调用 ⇒ 它的输出落在 0..perimeter，除以周长即得边坐标 */
const LUMP_CR = 0.12;
const LUMP_PERIMETER = 4 * (1 - 2 * LUMP_CR + 0.5 * Math.PI * LUMP_CR);

const mixWhite = (c: RGB, t: number): RGB => [
    c[0] + (255 - c[0]) * t, c[1] + (255 - c[1]) * t, c[2] + (255 - c[2]) * t,
];

/**
 * 主题调色：复用波纹组件同一份 token 读取（`--ff-glow-1/2/3`）。
 * 浅色主题下 glow 明度偏低，而预览底层恒为极暗的 `--ff-lightbox-scrim`
 * ⇒ 往白里提一档，两种主题下流光都通透（不是"深色亮、浅色糊"）。
 */
function refreshPalette() {
    const pal = readThemeWavePalette(['--ff-glow-1', '--ff-glow-2', '--ff-glow-3']);
    const lift = isDark.value ? 0.06 : 0.22;
    colA.set(mixWhite(pal.colors[0], lift).map(v => v / 255));
    colB.set(mixWhite(pal.colors[2], lift).map(v => v / 255));
    colC.set(mixWhite(pal.colors[4], lift).map(v => v / 255));
}

/** 目标能量：只认链长（曲线在 `frame()` 里做） */
function targetEnergy(): number {
    if (!props.active || props.chain <= 0) return 0;
    if (props.chain === 1) return WARM_ENERGY;
    return Math.min(1, CRUISE_ENERGY + 0.055 * (props.chain - 2));
}

/** 每帧更新 7 组 lump（游走 + 呼吸）：能量越高，边缘水波的幅频越大 */
function stepLumps() {
    const pulse = 0.15 + 0.55 * energy;
    const raw = rimLumps(clock * 0.22, 1, 1, LUMP_CR, pulse);
    for (let i = 0; i < 7; i++) {
        const centre = raw[i * 3] / LUMP_PERIMETER;
        lumpBuf[i * 3] = centre - Math.floor(centre);
        lumpBuf[i * 3 + 1] = Math.min(Math.max((raw[i * 3 + 1] / LUMP_PERIMETER) * 3, 0.03), 0.5);
        lumpBuf[i * 3 + 2] = Math.min(Math.max(raw[i * 3 + 2] * 0.35, 0), 1.2);
    }
}

function paint() {
    if (!aura) return;
    stepLumps();
    aura.paint({
        time: reduced ? 0.7 : clock,
        energy, kick, dir: dirSmooth, reduced, px: pxScale,
        colA, colB, colC, lumps: lumpBuf,
    });
}

function frame(ts: number) {
    raf = 0;
    const dt = Math.min((ts - lastTs) / 1000, 0.05);
    lastTs = ts;

    const target = targetEnergy();
    const diff = target - energy;
    const stepv = (diff > 0 ? RISE_RATE : FALL_RATE) * dt;
    energy += Math.sign(diff) * Math.min(Math.abs(diff), stepv);
    kick = Math.max(0, kick - dt / KICK_DECAY);
    // 突然反向时不闪：方向本身也做一次低通（迎风侧与光尘流向一起过渡）
    dirSmooth += (props.dir - dirSmooth) * Math.min(1, dt / 0.085);
    clock += dt;

    paint();
    if (energy > IDLE || kick > 0.004) {
        raf = requestAnimationFrame(frame);
    } else {
        energy = 0;
        aura?.clear();
    }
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
    pxScale = aura.resize(w, h);
    if (energy > IDLE) paint();
    else aura.clear();
}

const mq = typeof window !== 'undefined' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
const onMotionPref = () => {
    reduced = mq?.matches === true;
    ensureLoop();
};
mq?.addEventListener('change', onMotionPref);

let ro: ResizeObserver | null = null;

onMounted(() => {
    const el = canvasRef.value;
    if (!el) return;
    aura = createAuraGl(el);   // 不支持 WebGL 2 ⇒ null，画布留空（功能不受影响）
    if (!aura) return;
    reduced = mq?.matches === true;
    dirSmooth = props.dir;
    refreshPalette();
    resize();
    ro = new ResizeObserver(() => resize());
    ro.observe(el);
    ensureLoop();
});

/**
 * 步进脉冲：只在预热/连翻中打（慢速单步必须完全安静）。
 * `flush: 'post'`：等属性都落定再打，避免这一下打到上一张的节奏上。
 */
watch(() => props.seq, () => {
    if (!props.active) return;
    if (props.chain < 1 && !props.bursting) return;
    kick = 1;
    dirSmooth = props.dir;
    ensureLoop();
}, { flush: 'post' });

watch(() => [props.active, props.chain, props.bursting, props.dir], () => ensureLoop());

watch(theme, async () => {
    await nextTick();
    refreshPalette();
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
    z-index: 0;
    width: 100%;
    height: 100%;
    display: block;
    pointer-events: none;
}
</style>
