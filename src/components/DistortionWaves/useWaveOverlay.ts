import { onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue';
import { AuroraWaiting } from './aurora';
import {
    defaultStyle,
    duration,
    makeParticles,
    newFront,
    particleAt,
    rimLumps,
    smooth,
    waveFront,
    type Front,
    type Particle,
    type Rect,
    type Spot,
    type WaveStyle,
    type WaveType,
} from './model';
import { WaveRenderer, type DotBuffer } from './renderer';
import { readThemeWavePalette } from './theme';

export interface UseWaveOverlayOptions {
    rootEl: Ref<HTMLElement | null>;
    canvasEl: Ref<HTMLCanvasElement | null>;
    waitingCanvasEl?: Ref<HTMLCanvasElement | null>;
    /**
     * 透镜素材：合成器已画好的页面截图（dataURL，通常经 `ff-capture-page` 在动效层
     * 挂载**之前**取得）。⚠️ 不再做渲染层 DOM 序列化 —— foreignObject 重栅格只成功
     * 一部分（其余是背景色）、几百张封面二次解码还有显存尖峰，都是黑屏来源
     * （2026-11-30 三轮实测）。null ⇒ 优雅降级为无透镜彩浪。
     */
    snapshot?: Ref<string | null>;
    /** Whether the async operation is still running (holds wave in breathing anticipation). */
    running: Ref<boolean>;
    type?: WaveType;
    /** Minimum display time in ms so fast cache hits don't flicker. */
    minDurationMs?: number;
    /** Lead time in ms before the wave front clears the top edge to trigger `onSwept`. */
    sweptLeadMs?: number;
    onSwept?: () => void;
    onClosed?: () => void;
}

const ENTER_MS = 260;
const EXIT_MS = 280;
const LENS_IN_MS = 180;
const PHONE_AREA = 393 * 852;
const MAX_PIXELS = 9_000_000;

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

function findClearAt(src: Rect, vw: number, vh: number, style: WaveStyle, launchAt: number): number {
    const probe = newFront();
    const cleared = (p: number) => waveFront(p, src, vw, vh, style, null, probe).hasCleared;
    if (!cleared(1)) return 1;
    let lo = launchAt;
    let hi = 1;
    for (let i = 0; i < 20; i++) {
        const mid = (lo + hi) / 2;
        if (cleared(mid)) hi = mid;
        else lo = mid;
    }
    return hi;
}

function defaultSourceFor(type: WaveType, vw: number, vh: number): Rect {
    if (type === 'center') {
        return { x: vw / 2 - 29, y: vh / 2 - 29, w: 58, h: 58 };
    }
    if (type === 'horizontal') {
        const len = Math.min(vh * 0.5, 240);
        return { x: -20, y: (vh - len) / 2, w: 40, h: len };
    }
    const len = Math.min(vw - 48, 345);
    return { x: (vw - len) / 2, y: vh - 62, w: len, h: 58 };
}

/**
 * Drives a WebGL 2 DistortionWave overlay with a two-phase timeline:
 *   1. Waiting (`running === true` or `< minDurationMs`): gentle breathing anticipation + rim pulse + gathering dots
 *   2. Sweeping (`running === false` and `>= minDurationMs`): full distortion wave sweep-out, then `onSwept` & `onClosed`.
 */
export function useWaveOverlay(opts: UseWaveOverlayOptions) {
    const veilOpacity = ref(0);
    const lightsOpacity = ref(0);
    const waitingOpacity = ref(0);
    const elapsedSec = ref(0);
    const isSweeping = ref(false);
    /** 中央文本面板的不透明度：完成音之后随波浪谢幕（详见 tick 里的尾声段） */
    const contentOpacity = ref(1);

    let raf = 0;
    let observer: ResizeObserver | null = null;
    let renderer: WaveRenderer | null = null;
    const aurora = new AuroraWaiting();
    let destroyed = false;
    let done = false;
    let swept = false;

    let mountedAt = 0;
    let sweepStartedAt = 0;
    let lensArrivedAt = 0;
    let hasLens = false;
    /** 完成音触发（前缘即将扫出顶部）的时刻 —— 文本面板与画布的谢幕都从这拍起算 */
    let sweptAt = 0;

    let vw = 1;
    let vh = 1;
    let k = 1;
    let cornerRadius = 0;
    let style: WaveStyle = defaultStyle(opts.type ?? 'vertical', readThemeWavePalette());
    let totalSec = duration(style);
    let launchAt = style.anticipation / totalSec;
    let clearAt = 1;
    let sourceRect: Rect = { x: 0, y: 0, w: 58, h: 58 };

    let particles: Particle[] = [];
    const dots: DotBuffer = { data: new Float32Array(0), count: 0 };
    const front: Front = newFront();
    const spot: Spot = { x: 0, y: 0, a: 0 };
    const frameOpts = { floor: 0, gain: 0, round: true, same: true };

    function applySnapshot(src: string) {
        if (!renderer || renderer.lost || destroyed) return;
        const img = new Image();
        img.onload = () => {
            if (destroyed || !renderer || renderer.lost) return;
            renderer.setScreen(img, vw, vh, style.blur, 'content');
            hasLens = true;
            lensArrivedAt = performance.now();
        };
        img.src = src;
    }

    const minMs = opts.minDurationMs ?? 2000;
    const sweptLeadMs = opts.sweptLeadMs ?? 350;
    const waveType = opts.type ?? 'vertical';
    const isReduced = () =>
        typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    function rebuildStyleAndGeometry() {
        const root = opts.rootEl.value;
        const canvas = opts.canvasEl.value;
        if (!root || !canvas) return;

        const rect = root.getBoundingClientRect();
        const w = Math.max(rect.width, 1);
        const h = Math.max(rect.height, 1);

        const cs = getComputedStyle(root);
        const rad = parseFloat(cs.borderTopLeftRadius) || 0;
        k = clamp(Math.sqrt((w * h) / PHONE_AREA), 0.6, 2.2);
        vw = w / k;
        vh = h / k;
        cornerRadius = rad / k;

        const dpr = window.devicePixelRatio || 1;
        const maxTex = renderer?.maxTextureSize || 4096;
        const bs = Math.min(dpr, Math.sqrt(MAX_PIXELS / (w * h)), maxTex / w, maxTex / h);
        const pw = Math.max(1, Math.round(w * bs));
        const ph = Math.max(1, Math.round(h * bs));
        if (canvas.width !== pw || canvas.height !== ph) {
            canvas.width = pw;
            canvas.height = ph;
        }

        const palette = readThemeWavePalette();
        style = defaultStyle(waveType, palette);
        style.cornerRadius = cornerRadius;
        // Disable static center-pinch suction since there is no physical button press source
        style.pull = 0;
        const thin = Math.sqrt(k);
        style.hairlineWidth /= thin;
        style.particleSize /= thin;

        if (opts.waitingCanvasEl?.value) {
            aurora.refreshColors();
            aurora.resize(opts.waitingCanvasEl.value);
        }

        totalSec = duration(style);
        launchAt = style.anticipation / totalSec;
        sourceRect = defaultSourceFor(waveType, vw, vh);
        clearAt = findClearAt(sourceRect, vw, vh, style, launchAt);

        particles = makeParticles(style);
        if (dots.data.length < particles.length * 3) {
            dots.data = new Float32Array(particles.length * 3);
        }
    }

    function finish() {
        if (done) return;
        done = true;
        if (raf) cancelAnimationFrame(raf);
        raf = 0;
        renderer?.clear();
        opts.onClosed?.();
    }

    function tick(now: number) {
        if (done || destroyed) return;
        raf = requestAnimationFrame(tick);

        const ms = now - mountedAt;
        const sec = ms / 1000;
        elapsedSec.value = sec;
        const fadeIn = smooth(0, ENTER_MS, ms);

        // Transition from waiting to sweeping once task stops and minMs is satisfied
        if (!sweepStartedAt && !opts.running.value && ms >= minMs) {
            sweepStartedAt = now;
            isSweeping.value = true;
        }

        if (!sweepStartedAt) {
            // Phase 1: Waiting — calm flowing aurora & rising motes (no frozen lens pinch)
            veilOpacity.value = fadeIn * 0.62;
            waitingOpacity.value = fadeIn;
            lightsOpacity.value = 0;
            const wCanvas = opts.waitingCanvasEl?.value;
            if (wCanvas) aurora.draw(wCanvas, sec, fadeIn);
            return;
        }

        // Phase 2: Sweeping — fade out waiting aurora smoothly and launch DistortionWave
        const sweepDurMs = Math.max((1 - launchAt) * totalSec * 1000, 1);
        const raw = (now - sweepStartedAt) / sweepDurMs;
        const p = launchAt + (1 - launchAt) * clamp(raw, 0, 1);
        waveFront(p, sourceRect, vw, vh, style, null, front);

        const auroraFadeOut = smooth(0, 220, now - sweepStartedAt);
        waitingOpacity.value = 1 - auroraFadeOut;
        const wCanvas = opts.waitingCanvasEl?.value;
        if (wCanvas && auroraFadeOut < 0.99) {
            aurora.draw(wCanvas, sec, 1 - auroraFadeOut);
        }

        const veilFadeOut = smooth(launchAt, Math.max(clearAt, launchAt + 0.05), p);
        veilOpacity.value = fadeIn * (1 - veilFadeOut) * 0.62;

        // ⚠️ 尾声：完成音（swept）一响就开始谢幕，别等整条时间线走完 ——
        //    rimFade/hairlineFade 的余晖还有 ~1s，而中央文本面板没有自己的退场，
        //    会挂着"完成"呆到最后一帧才瞬间消失（2026-11-30 主人报的"延迟消失"）。
        //    节拍：文本 250ms 先走 → 画布余晖 600ms 淡掉 → 700ms 收尾关闭。
        const tail = swept ? smooth(0, 600, now - sweptAt) : 0;
        lightsOpacity.value = fadeIn * (1 - tail);
        contentOpacity.value = 1 - (swept ? smooth(0, 250, now - sweptAt) : 0);

        // Trigger completion sound right before the wave crest reaches the top edge
        const remainingToClearMs = (clearAt - p) * totalSec * 1000;
        if (!swept && remainingToClearMs <= sweptLeadMs) {
            swept = true;
            sweptAt = now;
            opts.onSwept?.();
        }

        if (raw >= 1 || (swept && now - sweptAt >= 700)) {
            finish();
            return;
        }

        if (!renderer || renderer.lost) return;

        // Pack active particles
        let count = 0;
        if (front.time > 0) {
            for (let i = 0; i < particles.length; i++) {
                const part = particles[i];
                particleAt(part, front, sourceRect, style, spot);
                if (spot.a <= 0.002) continue;
                dots.data[count * 3] = spot.x;
                dots.data[count * 3 + 1] = spot.y;
                dots.data[count * 3 + 2] = Math.floor(part.size * 10) + Math.min(spot.a, 0.999);
                count++;
            }
        }
        dots.count = count;

        renderer.setSize(vw, vh);
        renderer.setBlur(style.blur);
        frameOpts.gain = hasLens ? smooth(0, LENS_IN_MS, now - lensArrivedAt) : 0;
        const lumps = rimLumps(front.time, vw, vh, style.cornerRadius, style.rimPulse);
        renderer.render(front, style, lumps, dots, frameOpts);
    }

    onMounted(() => {
        mountedAt = performance.now();
        const canvas = opts.canvasEl.value;
        const root = opts.rootEl.value;
        if (!root || !canvas) return;

        if (isReduced()) {
            veilOpacity.value = 0.58;
            lightsOpacity.value = 1;
            const triggerReducedExit = () => {
                const wait = Math.max(0, mountedAt + minMs - performance.now());
                setTimeout(() => {
                    if (destroyed) return;
                    if (!swept) {
                        swept = true;
                        opts.onSwept?.();
                    }
                    veilOpacity.value = 0;
                    lightsOpacity.value = 0;
                    setTimeout(() => finish(), EXIT_MS);
                }, wait);
            };
            if (!opts.running.value) triggerReducedExit();
            else {
                const stop = watch(opts.running, (on) => {
                    if (!on) {
                        stop();
                        triggerReducedExit();
                    }
                });
            }
            return;
        }

        renderer = new WaveRenderer(canvas, { alpha: true });
        if (!renderer.ok) {
            renderer = null;
        }

        rebuildStyleAndGeometry();

        // 透镜素材：挂在 opts.snapshot 上。素材在动效层挂载**之前**就应取得
        // （capturePage 在 glow 置位前调用，拍到的画面才是干净的网格）
        if (opts.snapshot) {
            watch(
                opts.snapshot,
                (s) => {
                    if (s) applySnapshot(s);
                },
                { immediate: true },
            );
        }

        observer = new ResizeObserver(() => rebuildStyleAndGeometry());
        observer.observe(root);

        raf = requestAnimationFrame(tick);
    });

    onBeforeUnmount(() => {
        destroyed = true;
        done = true;
        if (raf) cancelAnimationFrame(raf);
        raf = 0;
        observer?.disconnect();
        observer = null;
        if (renderer && !renderer.lost) {
            renderer.dispose();
            opts.canvasEl.value?.getContext('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext();
        }
        renderer = null;
    });

    return {
        veilOpacity,
        lightsOpacity,
        waitingOpacity,
        contentOpacity,
        elapsedSec,
        isSweeping,
    };
}
