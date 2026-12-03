/**
 * 预览氛围的 WebGL 2 管线：全屏"破风空间"pass + 一条三角形流光丝 pass。
 *
 * 拆出来是为了让组件只管能量曲线与 3D 粒子的推进：这里不碰 Vue、不碰 rAF。
 * 三条纪律：
 *  1. 拿不到 WebGL 2 ⇒ 返回 null（静默降级，调用方留一块空画布）。
 *  2. 编译/链接失败 ⇒ `console.warn`（那不是降级，是代码 bug，必须能看见）。
 *  3. `dispose()` 删掉全部 buffer/program 并主动 `loseContext()`：反复开关预览会攒上下文
 *     （Chromium 上限约 16 个，超了最老的直接被回收）。
 */
import type { RGB } from '@/components/DistortionWaves/model';
import { BG_FRAG, BG_VERT, TRAIL_FRAG, TRAIL_VERT } from './speedAuraShader';

export interface AuraFrame {
    /** 逻辑尺寸（CSS px，y 向下） */
    width: number;
    height: number;
    energy: number;
    /** CPU 积分的推进量（只增） */
    travel: number;
    /** -1..1 平滑后的翻页方向 */
    dir: number;
    /** 减少动效：不跑线、不推进 */
    staticMode: boolean;
    /** 冷银白核心 / 混了冰蓝的雾 */
    core: RGB;
    haze: RGB;
    /** 流光丝顶点：x, y, u, v, alpha（每颗 6 顶点） */
    trail: Float32Array;
    trailVerts: number;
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

    const bgProg = link(ctx, BG_VERT, BG_FRAG);
    const trailProg = link(ctx, TRAIL_VERT, TRAIL_FRAG);
    if (!bgProg || !trailProg) return null;

    const bgU = new Map<string, WebGLUniformLocation>();
    const trU = new Map<string, WebGLUniformLocation>();
    const cache = (map: Map<string, WebGLUniformLocation>, prog: WebGLProgram, name: string) => {
        let l = map.get(name);
        if (!l) {
            l = ctx.getUniformLocation(prog, name) as WebGLUniformLocation;
            map.set(name, l);
        }
        return l;
    };
    const bU = (name: string) => cache(bgU, bgProg, name);
    const tU = (name: string) => cache(trU, trailProg, name);

    const quad = ctx.createBuffer();
    ctx.bindBuffer(ctx.ARRAY_BUFFER, quad);
    ctx.bufferData(ctx.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), ctx.STATIC_DRAW);

    const trail = ctx.createBuffer();
    const bgVao = ctx.createVertexArray();
    const trailVao = ctx.createVertexArray();
    let trailCapacity = 0;

    return {
        render(f) {
            const W = Math.max(f.width, 1);
            const H = Math.max(f.height, 1);
            ctx.bindFramebuffer(ctx.FRAMEBUFFER, null);
            ctx.viewport(0, 0, ctx.drawingBufferWidth, ctx.drawingBufferHeight);
            ctx.clearColor(0, 0, 0, 0);
            ctx.clear(ctx.COLOR_BUFFER_BIT);
            ctx.enable(ctx.BLEND);
            // 预乘 alpha：加光 + 暗角（输出黑色带 alpha 就是压暗）用同一套混合
            ctx.blendFuncSeparate(ctx.ONE, ctx.ONE_MINUS_SRC_ALPHA, ctx.ONE, ctx.ONE_MINUS_SRC_ALPHA);

            // ── Pass 1：隧道暗角 + 放射速度线 + 空气尾流 ─────────────
            ctx.useProgram(bgProg);
            ctx.uniform2f(bU('uRes'), ctx.drawingBufferWidth, ctx.drawingBufferHeight);
            ctx.uniform1f(bU('uEnergy'), f.energy);
            ctx.uniform1f(bU('uTravel'), f.travel);
            ctx.uniform1f(bU('uDir'), f.dir);
            ctx.uniform1f(bU('uStatic'), f.staticMode ? 1 : 0);
            ctx.uniform3f(bU('uCore'), f.core[0] / 255, f.core[1] / 255, f.core[2] / 255);
            ctx.uniform3f(bU('uHaze'), f.haze[0] / 255, f.haze[1] / 255, f.haze[2] / 255);
            ctx.bindVertexArray(bgVao);
            ctx.bindBuffer(ctx.ARRAY_BUFFER, quad);
            ctx.enableVertexAttribArray(0);
            ctx.vertexAttribPointer(0, 2, ctx.FLOAT, false, 0, 0);
            ctx.drawArrays(ctx.TRIANGLE_STRIP, 0, 4);

            // ── Pass 2：3D 流光丝 ──────────────────────────────────
            if (f.trailVerts > 0) {
                ctx.useProgram(trailProg);
                ctx.uniform2f(tU('uRes'), W, H);
                ctx.uniform3f(tU('uCore'), f.core[0] / 255, f.core[1] / 255, f.core[2] / 255);
                ctx.bindVertexArray(trailVao);
                ctx.bindBuffer(ctx.ARRAY_BUFFER, trail);
                const need = f.trail.byteLength;
                if (trailCapacity < need) {
                    ctx.bufferData(ctx.ARRAY_BUFFER, need, ctx.DYNAMIC_DRAW);
                    trailCapacity = need;
                }
                ctx.bufferSubData(ctx.ARRAY_BUFFER, 0, f.trail, 0, f.trailVerts * 5);
                const stride = 5 * 4;
                ctx.enableVertexAttribArray(0);
                ctx.vertexAttribPointer(0, 2, ctx.FLOAT, false, stride, 0);
                ctx.enableVertexAttribArray(1);
                ctx.vertexAttribPointer(1, 2, ctx.FLOAT, false, stride, 8);
                ctx.enableVertexAttribArray(2);
                ctx.vertexAttribPointer(2, 1, ctx.FLOAT, false, stride, 16);
                ctx.drawArrays(ctx.TRIANGLES, 0, f.trailVerts);
            }
            ctx.bindVertexArray(null);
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
            ctx.deleteBuffer(trail);
            ctx.deleteVertexArray(bgVao);
            ctx.deleteVertexArray(trailVao);
            ctx.deleteProgram(bgProg);
            ctx.deleteProgram(trailProg);
            ctx.getExtension('WEBGL_lose_context')?.loseContext();
        },
    };
}
