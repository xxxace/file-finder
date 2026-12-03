/**
 * 预览氛围的 WebGL 2 管线（只负责"上下文 + 程序 + 画一帧"）。
 *
 * 拆出来是为了让组件只管生命周期与能量曲线：这里不碰 Vue、不碰主题、不碰 rAF。
 * 三条纪律：
 *  1. 拿不到 WebGL 2 ⇒ 返回 null（静默降级，调用方留一块空画布）。
 *  2. 编译/链接失败 ⇒ `console.warn`（那不是降级，是代码 bug，必须能看见）。
 *  3. `dispose()` 必须把 VAO/Program 删掉并主动 `loseContext()`：
 *     反复开关预览会攒上下文（Chromium 上限约 16 个，超了最老的直接被回收）。
 */
import { AURA_FRAG, AURA_VERT } from './speedAuraShader';

/** 每帧要喂给着色器的东西（都是标量/小数组，没有纹理、没有 FBO） */
export interface AuraFrame {
    /** 动画时钟（秒）；减少动效时由调用方冻结成一个常数 */
    time: number;
    energy: number;
    kick: number;
    /** -1..1 平滑后的翻页方向 */
    dir: number;
    reduced: boolean;
    /** devicePixelRatio：发丝/拉丝按 CSS px 定宽 */
    px: number;
    colA: Float32Array;
    colB: Float32Array;
    colC: Float32Array;
    /** 7 组 (centre, length, amp) */
    lumps: Float32Array;
}

export interface AuraGl {
    paint: (f: AuraFrame) => void;
    clear: () => void;
    /** 按 CSS 尺寸 × dpr 重建 backing store，返回实际 devicePixelRatio（已按像素上限收缩） */
    resize: (cssWidth: number, cssHeight: number) => number;
    dispose: () => void;
}

/** 4K 屏也不至于画 2000 万像素：超过就按比例缩 backing store（视觉无差，功耗差一倍） */
const MAX_PIXELS = 2_200_000;

export function createAuraGl(canvas: HTMLCanvasElement): AuraGl | null {
    const ctx = canvas.getContext('webgl2', {
        alpha: true, premultipliedAlpha: true, antialias: false,
        depth: false, stencil: false, powerPreference: 'low-power',
    });
    if (!ctx) return null;

    const compile = (type: number, src: string) => {
        const sh = ctx.createShader(type);
        if (!sh) return null;
        ctx.shaderSource(sh, src);
        ctx.compileShader(sh);
        if (ctx.getShaderParameter(sh, ctx.COMPILE_STATUS)) return sh;
        console.warn('[PreviewSpeedAura] 着色器编译失败', ctx.getShaderInfoLog(sh));
        return null;
    };
    const vs = compile(ctx.VERTEX_SHADER, AURA_VERT);
    const fs = compile(ctx.FRAGMENT_SHADER, AURA_FRAG);
    if (!vs || !fs) return null;
    const prog = ctx.createProgram();
    ctx.attachShader(prog, vs);
    ctx.attachShader(prog, fs);
    ctx.linkProgram(prog);
    ctx.deleteShader(vs);
    ctx.deleteShader(fs);
    if (!ctx.getProgramParameter(prog, ctx.LINK_STATUS)) {
        console.warn('[PreviewSpeedAura] program 链接失败', ctx.getProgramInfoLog(prog));
        return null;
    }

    const loc = (name: string) => ctx.getUniformLocation(prog, name) as WebGLUniformLocation;
    const u = {
        res: loc('uRes'), time: loc('uTime'), energy: loc('uEnergy'), kick: loc('uKick'),
        dir: loc('uDir'), reduced: loc('uReduced'), px: loc('uPx'),
        c1: loc('uC1'), c2: loc('uC2'), c3: loc('uC3'), lumps: loc('uLumps'),
    };
    const vao = ctx.createVertexArray();
    ctx.bindVertexArray(vao);
    ctx.enable(ctx.BLEND);
    // 预乘 alpha：只加光，永远不会让底下的东西变暗
    ctx.blendFuncSeparate(ctx.ONE, ctx.ONE_MINUS_SRC_ALPHA, ctx.ONE, ctx.ONE_MINUS_SRC_ALPHA);

    return {
        paint(f) {
            ctx.viewport(0, 0, ctx.drawingBufferWidth, ctx.drawingBufferHeight);
            ctx.useProgram(prog);
            ctx.uniform2f(u.res, ctx.drawingBufferWidth, ctx.drawingBufferHeight);
            ctx.uniform1f(u.time, f.time);
            ctx.uniform1f(u.energy, f.energy);
            ctx.uniform1f(u.kick, f.kick);
            ctx.uniform1f(u.dir, f.dir);
            ctx.uniform1f(u.reduced, f.reduced ? 1 : 0);
            ctx.uniform1f(u.px, f.px);
            ctx.uniform3fv(u.c1, f.colA);
            ctx.uniform3fv(u.c2, f.colB);
            ctx.uniform3fv(u.c3, f.colC);
            ctx.uniform1fv(u.lumps, f.lumps);
            ctx.drawArrays(ctx.TRIANGLES, 0, 3);
        },
        clear() {
            ctx.clearColor(0, 0, 0, 0);
            ctx.clear(ctx.COLOR_BUFFER_BIT);
        },
        resize(w, h) {
            const dpr = window.devicePixelRatio || 1;
            const scale = Math.max(Math.min(dpr, Math.sqrt(MAX_PIXELS / Math.max(w * h, 1))), 0.5);
            const pw = Math.max(1, Math.round(w * scale));
            const ph = Math.max(1, Math.round(h * scale));
            if (canvas.width !== pw || canvas.height !== ph) {
                canvas.width = pw;
                canvas.height = ph;
            }
            return scale;
        },
        dispose() {
            ctx.bindVertexArray(null);
            ctx.deleteVertexArray(vao);
            ctx.deleteProgram(prog);
            ctx.getExtension('WEBGL_lose_context')?.loseContext();
        },
    };
}
