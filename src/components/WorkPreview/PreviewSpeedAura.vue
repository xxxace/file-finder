<template>
    <!-- 连翻高速氛围：从封面背后向外炸开的水波环（纯 WebGL 2，零截图、零模糊 FBO）。
         画布在内容层之下（z-index 0），中间封面另有矩形保护 ⇒ 图本身绝不被染色。 -->
    <canvas ref="canvasRef" class="ps-aura" aria-hidden="true" />
</template>

<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useTheme } from '@/hooks/useTheme';
import {
    newFront, particleAt, rimLumps, waveFront,
    type Front, type Particle, type Palette, type Rect, type Spot, type WaveStyle,
} from '@/components/DistortionWaves/model';
import { createAuraGl, type AuraGl, type AuraRingFrame } from './speedAuraGl';
import { buildBurstStyle, measureCover, sourceRect } from './speedAuraStyle';

const props = withDefaults(defineProps<{
    /** 由宿主传 `show && !suspended`：下层被盖住时必须停渲染 */
    active: boolean;
    /** 连击链长：0 静止 / 1 预热 / >= 2 巡航 */
    chain?: number;
    dir?: -1 | 1;
    /** 每次翻页递增（与 `useBurstStep` 同源）—— 一次递进 = 从封面背后炸开一道波 */
    seq?: number;
    bursting?: boolean;
}>(), { chain: 0, dir: 1, seq: 0, bursting: false });

/** 预热（第 2 步）的能量：一道柔和、中速的波，别抢戏 */
const WARM_ENERGY = 0.3;
/** 巡航起点（第 3 步起），随链长继续爬升 */
const CRUISE_ENERGY = 0.74;
const RISE_RATE = 4.2;
const FALL_RATE = 3.5;
const IDLE = 0.002;
/** 同时存在的波环上限（多了会互相盖住，也白烧 GPU） */
const MAX_RINGS = 3;

interface Ring {
    front: Front;
    src: Rect;
    t0: number;
    dur: number;
    gain: number;
    swell: number;
    lumps: Float32Array;
}

const canvasRef = ref<HTMLCanvasElement | null>(null);
const { theme, isDark } = useTheme();

let aura: AuraGl | null = null;
let raf = 0;
let lastTs = 0;
let clock = 0;

let energy = 0;
let dirSmooth = 1;
let reduced = false;
let lastBeat = -1;

const boot = buildBurstStyle(true);
let style: WaveStyle = boot.style;
let palette: Palette = boot.palette;
let totalSec = boot.totalSec;
let particles: Particle[] = boot.particles;
let rings: Ring[] = [];

const size = { w: 1, h: 1 };
/** 中央保护矩形（中心 x/y + 半宽/半高）；半宽为 0 = 没量到封面，不保护 */
let guard: [number, number, number, number] = [0, 0, 0, 0];
const spot: Spot = { x: 0, y: 0, a: 0 };
const staticFront = newFront();
let dotBuf = new Float32Array(0);

/** 重建"长相"（主题切换 / 初次挂载）：调色板换新身份 ⇒ GL 那边会重算 Oklab */
function buildStyle() {
    const built = buildBurstStyle(isDark.value);
    style = built.style;
    palette = built.palette;
    totalSec = built.totalSec;
    particles = built.particles;
    const need = particles.length * 3 * MAX_RINGS;
    if (dotBuf.length < need) dotBuf = new Float32Array(need);
}

function refreshGuard() {
    guard = canvasRef.value ? measureCover(canvasRef.value) : [0, 0, 0, 0];
}

/** 从封面背后发一道波。`warm` = 预热那道（更弱、更慢） */
function emit(warm: boolean) {
    if (!aura) return;
    const base = sourceRect(guard, size.w, size.h);
    const bias = props.dir * 0.035 * Math.min(size.w, size.h);   // 波源圆心迎风偏移
    rings.push({
        front: newFront(),
        src: { x: base.x + bias, y: base.y, w: base.w, h: base.h },
        t0: clock,
        dur: totalSec * (warm ? 1.6 : 1),
        gain: warm ? 0.42 : Math.min(1, 0.62 + 0.45 * energy),
        swell: 10 + 26 * energy,
        lumps: new Float32Array(21),
    });
    if (rings.length > MAX_RINGS) rings.shift();
}

function targetEnergy(): number {
    if (!props.active || props.chain <= 0) return 0;
    if (props.chain === 1) return WARM_ENERGY;
    return Math.min(1, CRUISE_ENERGY + 0.055 * (props.chain - 2));
}

/** 减少动效：一个半径极大的合成波前 —— 只让边缘光环 + 发丝亮起来，不跑波 */
function staticRing(): AuraRingFrame {
    staticFront.ox = size.w / 2;
    staticFront.oy = size.h / 2;
    staticFront.radius = 1e6;
    staticFront.squash = 1;
    staticFront.swell = 0;
    staticFront.glow = 0;
    staticFront.rim = 0.6 * energy;
    staticFront.ring = true;
    staticFront.launched = true;
    staticFront.time = 0;
    const l = rimLumps(0, size.w, size.h, style.cornerRadius, style.rimPulse);
    return { front: staticFront, gain: 1, lumps: Float32Array.from(l) };
}

function render() {
    if (!aura) return;
    const list: AuraRingFrame[] = [];
    let count = 0;

    if (reduced) {
        if (energy > IDLE) list.push(staticRing());
    } else {
        for (const r of rings) {
            style.swell = r.swell;
            waveFront(Math.min((clock - r.t0) / r.dur, 1), r.src, size.w, size.h, style, null, r.front);
            r.lumps.set(rimLumps(r.front.time, size.w, size.h, style.cornerRadius, style.rimPulse));
            // 停手泄压：能量掉到 0 时波也一起熄，不留"没主的光"
            list.push({ front: r.front, gain: r.gain * Math.min(1, energy / 0.25), lumps: r.lumps });
            for (let i = 0; i < particles.length && count < dotBuf.length / 3; i++) {
                particleAt(particles[i], r.front, r.src, style, spot);
                if (spot.a <= 0.002) continue;
                dotBuf[count * 3] = spot.x;
                dotBuf[count * 3 + 1] = spot.y;
                dotBuf[count * 3 + 2] = Math.floor(particles[i].size * 10) + Math.min(spot.a, 0.999);
                count++;
            }
        }
    }

    aura.render({
        width: size.w, height: size.h, guard,
        wind: dirSmooth, staticMode: reduced,
        rings: list, dots: dotBuf, dotCount: count,
        style, palette,
    });
}

function frame(ts: number) {
    raf = 0;
    const dt = Math.min((ts - lastTs) / 1000, 0.05);
    lastTs = ts;

    const diff = targetEnergy() - energy;
    energy += Math.sign(diff) * Math.min(Math.abs(diff), (diff > 0 ? RISE_RATE : FALL_RATE) * dt);
    dirSmooth += (props.dir - dirSmooth) * Math.min(1, dt / 0.085);
    clock += dt;

    // 巡航节拍：能量够高时持续从中心往外发波（越猛越密）。`active` 一落就不再发新波
    if (!reduced && props.active && energy > 0.32 && clock - lastBeat > 0.46 - 0.2 * energy) {
        lastBeat = clock;
        emit(false);
    }
    rings = rings.filter(r => clock - r.t0 < r.dur);
    // 能量归零 ⇒ 环立刻收走：否则 rAF 会为了"增益已经是 0 的空环"再空转一整秒
    if (energy <= IDLE) rings.length = 0;

    render();
    if (energy > IDLE || rings.length) raf = requestAnimationFrame(frame);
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
    refreshGuard();
    if (energy > IDLE) ensureLoop();
    else aura.clear();
}

const mq = typeof window !== 'undefined' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
const onMotionPref = () => {
    reduced = mq?.matches === true;
    if (reduced) rings.length = 0;   // 切到减少动效：在飞的波立刻收走，只剩静态边缘微光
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
    buildStyle();
    resize();
    ro = new ResizeObserver(() => resize());
    ro.observe(el);
});

/** 每次翻页打一道波：预热那一下更柔和，连翻里则交给巡航节拍继续发 */
watch(() => props.seq, () => {
    if (!props.active || !aura) return;
    if (props.chain < 1 && !props.bursting) return;
    refreshGuard();
    emit(props.chain === 1 && !props.bursting);
    lastBeat = clock;
    ensureLoop();
}, { flush: 'post' });

watch(() => [props.active, props.chain, props.bursting, props.dir], () => ensureLoop());

watch(theme, async () => {
    await nextTick();
    buildStyle();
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
