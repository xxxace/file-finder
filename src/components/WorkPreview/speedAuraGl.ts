/**
 * 预览氛围的 WebGL 2 管线：**置顶 4-Edge 液态玻璃折射 + 扫描光同款 Oklab 离子波**。
 *
 * 管线结构（对齐 `DistortionWaves/renderer.ts`，但零截屏 IPC）：
 *   1. `uploadPoster(img)`：直接把已解码的 `HTMLImageElement` 传给 GPU 纹理（换图时仅 ~0.15ms）；
 *   2. `Backdrop → sharpTgt`（0.5×）：把暗箱底色 + 真实位置尺寸的封面画进离屏纹理；
 *   3. `Blur → nearTgt / farTgt`（0.5× / 0.25×）：两级可分离高斯模糊构造液态毛玻璃金字塔；
 *   4. `GLASS_WAVE_FRAG`：5 光谱棱镜色散 `lensed` + Oklab 离子波晕。
 */
import { oklab, type Palette, type RGB } from '@/components/DistortionWaves/model';
import {
    BACKDROP_FRAG, BLUR_FRAG, GLASS_WAVE_FRAG, QUAD_VERT,
} from './speedAuraShader';

export interface AuraFrame {
    width: number;
    height: number;
    energy: number;
    travel: number;
    dir: number;
    staticMode: boolean;
    /** 封面实际绘制区域（CSS 归一化 0..1: left, top, width, height） */
    posterRect: [number, number, number, number];
    scrim: RGB;
    palette: Palette;
}

export interface AuraGl {
    setPoster: (img: HTMLImageElement | ImageBitmap | null) => void;
    render: (f: AuraFrame) => void;
    clear: () => void;
    resize: (cssWidth: number, cssHeight: number) => number;
    dispose: () => void;
}

const MAX_PIXELS = 1_100_000;
const SHARP_SCALE = 0.4;
const FAR_SCALE = 0.2;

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

function makeTarget(gl: WebGL2RenderingContext) {
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fb = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { tex, fb, w: 0, h: 0 };
}

export function createAuraGl(canvas: HTMLCanvasElement): AuraGl | null {
    const ctx = canvas.getContext('webgl2', {
        alpha: true, premultipliedAlpha: true, antialias: false,
        depth: false, stencil: false,
    });
    if (!ctx) return null;

    const backProg = link(ctx, QUAD_VERT, BACKDROP_FRAG);
    const blurProg = link(ctx, QUAD_VERT, BLUR_FRAG);
    const waveProg = link(ctx, QUAD_VERT, GLASS_WAVE_FRAG);
    if (!backProg || !blurProg || !waveProg) return null;

    const locCache = new Map<WebGLProgram, Map<string, WebGLUniformLocation>>();
    const U = (prog: WebGLProgram, name: string) => {
        let m = locCache.get(prog);
        if (!m) { m = new Map(); locCache.set(prog, m); }
        let l = m.get(name);
        if (!l) {
            l = ctx.getUniformLocation(prog, name) as WebGLUniformLocation;
            m.set(name, l);
        }
        return l;
    };

    const quad = ctx.createBuffer();
    const quadVao = ctx.createVertexArray();
    ctx.bindVertexArray(quadVao);
    ctx.bindBuffer(ctx.ARRAY_BUFFER, quad);
    ctx.bufferData(ctx.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), ctx.STATIC_DRAW);
    ctx.enableVertexAttribArray(0);
    ctx.vertexAttribPointer(0, 2, ctx.FLOAT, false, 0, 0);
    ctx.bindVertexArray(null);

    const posterTex = ctx.createTexture()!;
    ctx.bindTexture(ctx.TEXTURE_2D, posterTex);
    ctx.texParameteri(ctx.TEXTURE_2D, glParam('TEXTURE_MIN_FILTER'), ctx.LINEAR);
    ctx.texParameteri(ctx.TEXTURE_2D, glParam('TEXTURE_MAG_FILTER'), ctx.LINEAR);
    ctx.texParameteri(ctx.TEXTURE_2D, glParam('TEXTURE_WRAP_S'), ctx.CLAMP_TO_EDGE);
    ctx.texParameteri(ctx.TEXTURE_2D, glParam('TEXTURE_WRAP_T'), ctx.CLAMP_TO_EDGE);
    function glParam(k: 'TEXTURE_MIN_FILTER' | 'TEXTURE_MAG_FILTER' | 'TEXTURE_WRAP_S' | 'TEXTURE_WRAP_T') {
        return ctx![k];
    }

    const sharpTgt = makeTarget(ctx);
    const nearTmp = makeTarget(ctx);
    const nearTgt = makeTarget(ctx);
    const farTmp = makeTarget(ctx);
    const farTgt = makeTarget(ctx);

    let hasPoster = false;
    let posterVer = 0;
    let cachedVer = -1;
    let cachedSw = 0;
    let cachedSh = 0;
    const cachedRect = [0, 0, 0, 0];
    const cachedScrim = [-1, -1, -1];

    const palBuf = new Float32Array(27);
    const aheadBuf = new Float32Array(3);
    const behindBuf = new Float32Array(3);
    let palKey: unknown = null;

    function allocTarget(t: { tex: WebGLTexture; w: number; h: number }, tw: number, th: number) {
        if (t.w === tw && t.h === th) return;
        t.w = tw;
        t.h = th;
        ctx!.bindTexture(ctx!.TEXTURE_2D, t.tex);
        ctx!.texImage2D(ctx!.TEXTURE_2D, 0, ctx!.RGBA, tw, th, 0, ctx!.RGBA, ctx!.UNSIGNED_BYTE, null);
    }

    function drawQuad() {
        ctx!.bindVertexArray(quadVao);
        ctx!.drawArrays(ctx!.TRIANGLE_STRIP, 0, 4);
    }

    return {
        setPoster(img) {
            const valid = img instanceof HTMLImageElement
                ? (img.complete && img.naturalWidth > 0)
                : Boolean(img && img.width > 0);
            if (!img || !valid) {
                hasPoster = false;
                posterVer += 1;
                return;
            }
            try {
                ctx.bindTexture(ctx.TEXTURE_2D, posterTex);
                ctx.pixelStorei(ctx.UNPACK_FLIP_Y_WEBGL, 0);
                ctx.pixelStorei(ctx.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
                ctx.texImage2D(ctx.TEXTURE_2D, 0, ctx.RGBA, ctx.RGBA, ctx.UNSIGNED_BYTE, img);
                hasPoster = true;
                posterVer += 1;
            } catch {
                hasPoster = false;
                posterVer += 1;
            }
        },
        render(f) {
            const W = Math.max(f.width, 1);
            const H = Math.max(f.height, 1);
            const pw = ctx.drawingBufferWidth;
            const ph = ctx.drawingBufferHeight;

            const sw = Math.max(1, Math.round(pw * SHARP_SCALE));
            const sh = Math.max(1, Math.round(ph * SHARP_SCALE));
            const fw = Math.max(1, Math.round(pw * FAR_SCALE));
            const fh = Math.max(1, Math.round(ph * FAR_SCALE));
            allocTarget(sharpTgt, sw, sh);
            allocTarget(nearTmp, sw, sh);
            allocTarget(nearTgt, sw, sh);
            allocTarget(farTmp, fw, fh);
            allocTarget(farTgt, fw, fh);

            const pyramidDirty = cachedVer !== posterVer
                || cachedSw !== sw || cachedSh !== sh
                || Math.abs(cachedRect[0] - f.posterRect[0]) > 1e-4
                || Math.abs(cachedRect[1] - f.posterRect[1]) > 1e-4
                || Math.abs(cachedRect[2] - f.posterRect[2]) > 1e-4
                || Math.abs(cachedRect[3] - f.posterRect[3]) > 1e-4
                || cachedScrim[0] !== f.scrim[0]
                || cachedScrim[1] !== f.scrim[1]
                || cachedScrim[2] !== f.scrim[2];

            if (!f.staticMode && hasPoster && pyramidDirty) {
                cachedVer = posterVer;
                cachedSw = sw;
                cachedSh = sh;
                cachedRect[0] = f.posterRect[0];
                cachedRect[1] = f.posterRect[1];
                cachedRect[2] = f.posterRect[2];
                cachedRect[3] = f.posterRect[3];
                cachedScrim[0] = f.scrim[0];
                cachedScrim[1] = f.scrim[1];
                cachedScrim[2] = f.scrim[2];

                ctx.disable(ctx.BLEND);

                // ── Pass 1：合成当前背景与封面 → sharpTgt ──────────────────
                ctx.bindFramebuffer(ctx.FRAMEBUFFER, sharpTgt.fb);
                ctx.viewport(0, 0, sw, sh);
                ctx.useProgram(backProg);
                ctx.activeTexture(ctx.TEXTURE0);
                ctx.bindTexture(ctx.TEXTURE_2D, posterTex);
                ctx.uniform1i(U(backProg, 'uPoster'), 0);
                ctx.uniform1i(U(backProg, 'uHasPoster'), 1);
                ctx.uniform4fv(U(backProg, 'uPosterRect'), f.posterRect);
                ctx.uniform3f(U(backProg, 'uScrim'), f.scrim[0] / 255, f.scrim[1] / 255, f.scrim[2] / 255);
                drawQuad();

                // ── Pass 2：三级毛玻璃金字塔（仅换图/缩放时重算，纯动画帧零开销） ──
                ctx.useProgram(blurProg);
                ctx.uniform1i(U(blurProg, 'uTex'), 0);

                // Near blur
                ctx.bindFramebuffer(ctx.FRAMEBUFFER, nearTmp.fb);
                ctx.viewport(0, 0, sw, sh);
                ctx.bindTexture(ctx.TEXTURE_2D, sharpTgt.tex);
                ctx.uniform2f(U(blurProg, 'uStep'), 1.8 / sw, 0);
                drawQuad();

                ctx.bindFramebuffer(ctx.FRAMEBUFFER, nearTgt.fb);
                ctx.bindTexture(ctx.TEXTURE_2D, nearTmp.tex);
                ctx.uniform2f(U(blurProg, 'uStep'), 0, 1.8 / sh);
                drawQuad();

                // Far blur
                ctx.bindFramebuffer(ctx.FRAMEBUFFER, farTmp.fb);
                ctx.viewport(0, 0, fw, fh);
                ctx.bindTexture(ctx.TEXTURE_2D, nearTgt.tex);
                ctx.uniform2f(U(blurProg, 'uStep'), 1.6 / fw, 0);
                drawQuad();

                ctx.bindFramebuffer(ctx.FRAMEBUFFER, farTgt.fb);
                ctx.bindTexture(ctx.TEXTURE_2D, farTmp.tex);
                ctx.uniform2f(U(blurProg, 'uStep'), 0, 1.6 / fh);
                drawQuad();

                ctx.bindFramebuffer(ctx.FRAMEBUFFER, farTmp.fb);
                ctx.bindTexture(ctx.TEXTURE_2D, farTgt.tex);
                ctx.uniform2f(U(blurProg, 'uStep'), 2.4 / fw, 0);
                drawQuad();

                ctx.bindFramebuffer(ctx.FRAMEBUFFER, farTgt.fb);
                ctx.bindTexture(ctx.TEXTURE_2D, farTmp.tex);
                ctx.uniform2f(U(blurProg, 'uStep'), 0, 2.4 / fh);
                drawQuad();
            }

            // ── Pass 3：4-Edge 液态玻璃折射 + Oklab 离子波晕 ─────────────
            ctx.bindFramebuffer(ctx.FRAMEBUFFER, null);
            ctx.viewport(0, 0, pw, ph);
            ctx.clearColor(0, 0, 0, 0);
            ctx.clear(ctx.COLOR_BUFFER_BIT);
            ctx.enable(ctx.BLEND);
            ctx.blendFuncSeparate(ctx.ONE, ctx.ONE_MINUS_SRC_ALPHA, ctx.ONE, ctx.ONE_MINUS_SRC_ALPHA);

            ctx.useProgram(waveProg);
            ctx.activeTexture(ctx.TEXTURE0);
            ctx.bindTexture(ctx.TEXTURE_2D, sharpTgt.tex);
            ctx.uniform1i(U(waveProg, 'uSharp'), 0);
            ctx.activeTexture(ctx.TEXTURE1);
            ctx.bindTexture(ctx.TEXTURE_2D, nearTgt.tex);
            ctx.uniform1i(U(waveProg, 'uNear'), 1);
            ctx.activeTexture(ctx.TEXTURE2);
            ctx.bindTexture(ctx.TEXTURE_2D, farTgt.tex);
            ctx.uniform1i(U(waveProg, 'uFar'), 2);
            ctx.uniform1i(U(waveProg, 'uHasPoster'), hasPoster ? 1 : 0);
            ctx.uniform2f(U(waveProg, 'uSize'), W, H);
            ctx.uniform2f(U(waveProg, 'uPx'), pw, ph);
            ctx.uniform1f(U(waveProg, 'uEnergy'), f.energy);
            ctx.uniform1f(U(waveProg, 'uTravel'), f.travel);
            ctx.uniform1f(U(waveProg, 'uDir'), f.dir);
            ctx.uniform1f(U(waveProg, 'uStatic'), f.staticMode ? 1 : 0);

            const colors = Math.min(f.palette.colors.length, 9);
            if (palKey !== f.palette) {
                palKey = f.palette;
                for (let i = 0; i < colors; i++) palBuf.set(oklab(f.palette.colors[i]), i * 3);
                aheadBuf.set(oklab(f.palette.ahead));
                behindBuf.set(oklab(f.palette.behind));
            }
            ctx.uniform3fv(U(waveProg, 'uPal'), palBuf);
            ctx.uniform1i(U(waveProg, 'uPalCount'), Math.max(colors, 1));
            ctx.uniform3fv(U(waveProg, 'uAhead'), aheadBuf);
            ctx.uniform3fv(U(waveProg, 'uBehind'), behindBuf);

            drawQuad();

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
            ctx.deleteTexture(posterTex);
            for (const t of [sharpTgt, nearTmp, nearTgt, farTmp, farTgt]) {
                ctx.deleteTexture(t.tex);
                ctx.deleteFramebuffer(t.fb);
            }
            ctx.deleteBuffer(quad);
            ctx.deleteVertexArray(quadVao);
            ctx.deleteProgram(backProg);
            ctx.deleteProgram(blurProg);
            ctx.deleteProgram(waveProg);
            ctx.getExtension('WEBGL_lose_context')?.loseContext();
        },
    };
}
