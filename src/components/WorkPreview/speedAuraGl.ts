/**
 * 预览氛围的 WebGL 2 管线：一次全屏"贴边水波"pass + 一次发光粒子 pass。
 *
 * 拆出来是为了让组件只管能量曲线与粒子位置：这里不碰 Vue、不碰 rAF。
 * 三条纪律：
 *  1. 拿不到 WebGL 2 ⇒ 返回 null（静默降级，调用方留一块空画布）。
 *  2. 编译/链接失败 ⇒ `console.warn`（那不是降级，是代码 bug，必须能看见）。
 *  3. `dispose()` 删掉 buffer/program 并主动 `loseContext()`：反复开关预览会攒上下文
 *     （Chromium 上限约 16 个，超了最老的直接被回收）。
 */
import { oklab, type Palette } from '@/components/DistortionWaves/model';
import { AURA_FRAG, AURA_VERT, DOT_FRAG, DOT_VERT } from './speedAuraShader';

export interface AuraFrame {
    /** 逻辑尺寸（CSS px，y 向下） */
    width: number;
    height: number;
    /** 行进相位（CPU 累加，反向不跳变） */
    phase: number;
    energy: number;
    /** -1..1 迎风方向 */
    wind: number;
    /** 边缘基础带宽（CSS px） */
    baseW: number;
    /** 减少动效：冻结流动，只留静态边缘微光 */
    staticMode: boolean;
    palette: Palette;
    /** 7 组 (centre, length, amp) */
    lumps: Float32Array;
    /** x, y, 打包(尺寸 + 透明度) */
    dots: Float32Array | null;
    dotCount: number;
    /** 粒子直径（CSS px） */
    dotSize: number;
}

export interface AuraGl {
    render: (f: AuraFrame) => void;
    clear: () => void;
    /** 按 CSS 尺寸 × dpr 重建 backing store，返回实际 devicePixelRatio（已按像素上限收缩） */
    resize: (cssWidth: number, cssHeight: number) => number;
    dispose: () => void;
}

/** 4K 屏也不至于画 2000 万像素：超过就按比例缩 backing store（视觉无差，功耗差一倍） */
const MAX_PIXELS = 2_200_000;

function compile(gl: WebGL2RenderingContext, type: number, src: string) {
    const sh = gl.createShader(type);
    if (!sh) return null;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (gl.getShaderParameter(sh, gl.COMPILE_STATUS)) return sh;
    console.warn('[PreviewSpeedAura] 着色器编译失败', gl.getShaderInfoLog(sh));
    return null;
}

function link(gl: WebGL2RenderingContext, vsSrc: string, fsSrc: string) {
    const vs = compile(gl, gl.VERTEX_SHADER, vsSrc);
    const fs = compile(gl, gl.FRAGMENT_SHADER, fsSrc);
    if (!vs || !fs) return null;
    const p = gl.createProgram();
    gl.attachShader(p, vs);
    gl.attachShader(p, fs);
    gl.linkProgram(p);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
        console.warn('[PreviewSpeedAura] program 链接失败', gl.getProgramInfoLog(p));
        return null;
    }
    return p;
}

export function createAuraGl(canvas: HTMLCanvasElement): AuraGl | null {
    const ctx = canvas.getContext('webgl2', {
        alpha: true, premultipliedAlpha: true, antialias: false,
        depth: false, stencil: false, powerPreference: 'low-power',
    });
    if (!ctx) return null;

    const waveProg = link(ctx, AURA_VERT, AURA_FRAG);
    const dotProg = link(ctx, DOT_VERT, DOT_FRAG);
    if (!waveProg || !dotProg) return null;

    const waveU = new Map<string, WebGLUniformLocation>();
    const dotU = new Map<string, WebGLUniformLocation>();
    const cache = (map: Map<string, WebGLUniformLocation>, prog: WebGLProgram, name: string) => {
        let l = map.get(name);
        if (!l) {
            l = ctx.getUniformLocation(prog, name) as WebGLUniformLocation;
            map.set(name, l);
        }
        return l;
    };
    const wU = (name: string) => cache(waveU, waveProg, name);
    const dU = (name: string) => cache(dotU, dotProg, name);

    const quad = ctx.createBuffer();
    ctx.bindBuffer(ctx.ARRAY_BUFFER, quad);
    ctx.bufferData(ctx.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), ctx.STATIC_DRAW);
    const dotBuf = ctx.createBuffer();

    const pal = new Float32Array(27);
    const ahead = new Float32Array(3);
    const behind = new Float32Array(3);
    let palKey: Palette | null = null;
    let palCount = 1;
    let dotCapacity = 0;

    /** 调色板只在对象换身份时重算（主题切换会新建一个） */
    const setPalette = (p: Palette) => {
        if (palKey === p) return;
        palKey = p;
        const n = Math.min(p.colors.length, 9);
        for (let i = 0; i < n; i++) pal.set(oklab(p.colors[i]), i * 3);
        ahead.set(oklab(p.ahead));
        behind.set(oklab(p.behind));
        palCount = Math.max(n, 1);
    };

    return {
        render(f) {
            const W = Math.max(f.width, 1);
            const H = Math.max(f.height, 1);
            ctx.bindFramebuffer(ctx.FRAMEBUFFER, null);
            ctx.viewport(0, 0, ctx.drawingBufferWidth, ctx.drawingBufferHeight);
            ctx.clearColor(0, 0, 0, 0);
            ctx.clear(ctx.COLOR_BUFFER_BIT);
            ctx.enable(ctx.BLEND);
            // 预乘 alpha：只加光，永远不会让底下的东西变暗
            ctx.blendFuncSeparate(ctx.ONE, ctx.ONE_MINUS_SRC_ALPHA, ctx.ONE, ctx.ONE_MINUS_SRC_ALPHA);

            setPalette(f.palette);

            ctx.useProgram(waveProg);
            ctx.uniform2f(wU('uSize'), W, H);
            ctx.uniform2f(wU('uPx'), ctx.drawingBufferWidth, ctx.drawingBufferHeight);
            ctx.uniform1f(wU('uPhase'), f.phase);
            ctx.uniform1f(wU('uEnergy'), f.energy);
            ctx.uniform1f(wU('uWind'), f.wind);
            ctx.uniform1f(wU('uBaseW'), f.baseW);
            ctx.uniform1f(wU('uStatic'), f.staticMode ? 1 : 0);
            ctx.uniform3fv(wU('uPal'), pal);
            ctx.uniform1i(wU('uPalCount'), palCount);
            ctx.uniform3fv(wU('uAhead'), ahead);
            ctx.uniform3fv(wU('uBehind'), behind);
            ctx.uniform3fv(wU('uLumps'), f.lumps);
            ctx.bindBuffer(ctx.ARRAY_BUFFER, quad);
            ctx.enableVertexAttribArray(0);
            ctx.vertexAttribPointer(0, 2, ctx.FLOAT, false, 0, 0);
            ctx.drawArrays(ctx.TRIANGLE_STRIP, 0, 4);

            if (f.dots && f.dotCount > 0) {
                ctx.useProgram(dotProg);
                ctx.uniform2f(dU('uSize'), W, H);
                const scale = ctx.drawingBufferWidth / W;
                ctx.uniform1f(dU('uScale'), scale);
                ctx.uniform1f(dU('uPoint'), Math.ceil((f.dotSize + 1) * scale) + 2);
                ctx.bindBuffer(ctx.ARRAY_BUFFER, dotBuf);
                if (dotCapacity < f.dots.length) {
                    ctx.bufferData(ctx.ARRAY_BUFFER, f.dots.byteLength, ctx.DYNAMIC_DRAW);
                    dotCapacity = f.dots.length;
                }
                ctx.bufferSubData(ctx.ARRAY_BUFFER, 0, f.dots, 0, f.dotCount * 3);
                ctx.enableVertexAttribArray(0);
                ctx.vertexAttribPointer(0, 3, ctx.FLOAT, false, 0, 0);
                ctx.drawArrays(ctx.POINTS, 0, f.dotCount);
            }
            ctx.disable(ctx.BLEND);
        },
        clear() {
            ctx.bindFramebuffer(ctx.FRAMEBUFFER, null);
            ctx.viewport(0, 0, ctx.drawingBufferWidth, ctx.drawingBufferHeight);
            ctx.clearColor(0, 0, 0, 0);
            ctx.clear(ctx.COLOR_BUFFER_BIT);
        },
        resize(cssWidth, cssHeight) {
            const dpr = window.devicePixelRatio || 1;
            const scale = Math.max(Math.min(dpr, Math.sqrt(MAX_PIXELS / Math.max(cssWidth * cssHeight, 1))), 0.5);
            const pw = Math.max(1, Math.round(cssWidth * scale));
            const ph = Math.max(1, Math.round(cssHeight * scale));
            if (canvas.width !== pw || canvas.height !== ph) {
                canvas.width = pw;
                canvas.height = ph;
            }
            return scale;
        },
        dispose() {
            ctx.deleteBuffer(quad);
            ctx.deleteBuffer(dotBuf);
            ctx.deleteProgram(waveProg);
            ctx.deleteProgram(dotProg);
            ctx.getExtension('WEBGL_lose_context')?.loseContext();
        },
    };
}
