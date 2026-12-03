/**
 * 预览高速氛围的 GLSL（纯程序化，无纹理、无离屏 FBO）。
 *
 * 分工：本文件只有着色器源码；生命周期 / 能量曲线 / 尺寸在 `PreviewSpeedAura.vue`。
 * 所有"形状"都由 CPU 侧算好传进来的均匀量驱动（lump 起伏来自 `model.ts` 的 `rimLumps`）。
 *
 * 三条硬约束（改之前先想清楚）：
 *  1. **中心恒透明**：`dEdge > band` 直接返回 0 ⇒ 视口中心 ~77% 一个像素都不画，
 *     绝不压暗/染色正在看的封面（早退比"把 alpha 乘到 0"更省，也不可能被浮点误差漏出来）。
 *  2. **只加光、不压暗**：输出预乘 alpha，混合用 `ONE, ONE_MINUS_SRC_ALPHA`，
 *     所以它永远不会让底下的东西变暗（那是 `img-swap` 叠暗问题的同类红线）。
 *  3. **降级时不动**：`uReduced = 1` 时时间冻结、拉丝微尘整段跳过，只剩低频微光跟着能量走。
 */

export const AURA_VERT = `#version 300 es
void main() {
    // 一次画满全屏：不需要顶点缓冲，靠 gl_VertexID 生成大三角
    vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
    gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

export const AURA_FRAG = `#version 300 es
precision highp float;

out vec4 fragColor;

uniform vec2  uRes;       // 画布设备像素尺寸
uniform float uTime;      // 秒（降级时被冻结）
uniform float uEnergy;    // 0..1 连翻能量
uniform float uKick;      // 0..1 单步脉冲（每次翻页 1 → 0）
uniform float uDir;       // -1..1 平滑后的翻页方向（+1 = next）
uniform float uReduced;   // 1 = prefers-reduced-motion
uniform float uPx;        // devicePixelRatio（发丝按 CSS px 定宽）
uniform vec3  uC1;
uniform vec3  uC2;
uniform vec3  uC3;
uniform float uLumps[21]; // 7 组 (centre, length, amp)，均已归一化到 0..1 边坐标

/** 边带厚度（占短边比例）：0.115 ⇒ 中心 77% 恒透明 */
const float BAND = 0.115;

float hash11(float n) { return fract(sin(n * 127.1 + 11.7) * 43758.5453); }

/** 三色沿边循环（Oklab 三色流光的廉价等价：分段线性混合，视觉够用且不额外开销） */
vec3 palette(float t) {
    t = fract(t);
    float k = t * 3.0;
    if (k < 1.0) return mix(uC1, uC2, k);
    if (k < 2.0) return mix(uC2, uC3, k - 1.0);
    return mix(uC3, uC1, k - 2.0);
}

/** 沿一条边 0..1 的有机起伏（7 组 lump 游走，决定边缘光晕的厚薄） */
float lumps(float u) {
    float s = 0.0;
    for (int i = 0; i < 7; i++) {
        float c = uLumps[i * 3];
        float ln = max(uLumps[i * 3 + 1], 0.02);
        float amp = uLumps[i * 3 + 2];
        float d = abs(u - c);
        d = min(d, 1.0 - d);
        s += amp * exp(-(d * d) / (ln * ln));
    }
    return clamp(s * 0.5, 0.0, 1.5);
}

void main() {
    vec2 p = gl_FragCoord.xy;
    vec2 n = p / uRes;

    float dL = p.x;
    float dR = uRes.x - p.x;
    float dB = p.y;
    float dT = uRes.y - p.y;
    float dEdge = min(min(dL, dR), min(dT, dB));

    float band = min(uRes.x, uRes.y) * BAND;
    if (dEdge > band) { fragColor = vec4(0.0); return; }

    // 能量闸门：低于它整段光晕一起淡到 0（否则"泄压熄灭"会停在一条 0.2 的硬边上）
    float gate = smoothstep(0.0, 0.12, uEnergy);

    // 哪条边？迎风的那一侧更亮（→ 时右侧涌动、← 时左侧）
    bool vertical = (dL <= dT && dL <= dB) || (dR <= dT && dR <= dB);
    float along = vertical ? n.y : n.x;
    float w = 0.92;
    if (vertical) {
        w = dL <= dR ? 0.92 + max(-uDir, 0.0) * 0.95 : 0.92 + max(uDir, 0.0) * 1.15;
    }

    // 水波**逆着翻页方向**流淌
    float flow = -uDir;
    float speed = 0.3 + 2.4 * uEnergy + 1.6 * uKick;
    float t = uTime;

    float prof = lumps(fract(along + flow * t * speed * 0.16));
    float reach = band * (0.26 + 0.36 * prof);
    float glow = pow(clamp(1.0 - dEdge / max(reach, 1.0), 0.0, 1.0), 2.0);

    vec3 col = palette(fract(along * 0.7 + flow * t * 0.14 + uEnergy * 0.4));
    float body = glow * (0.22 + 0.55 * uEnergy) * w * (0.78 + 0.22 * prof) * gate;

    // 1.5px 游走发丝：贴边一条极细高光，亮点沿边跑
    float hairD = dEdge - uPx * 1.6;
    float hairW = max(uPx * 0.9, 0.7);
    float hair = exp(-(hairD * hairD) / (hairW * hairW));
    float run = pow(0.5 + 0.5 * sin(6.28318 * fract(along - flow * t * 0.75) + uDir), 10.0);
    hair *= (0.18 + 0.82 * run) * (0.35 + 0.65 * prof);
    float hairA = hair * (0.04 + 0.55 * uEnergy) * w * gate * (1.0 - uReduced * 0.7);

    // 拉丝微尘：沿边高速掠过（长条、稀疏，只在暗带内侧）
    float streakA = 0.0;
    if (uReduced < 0.5) {
        float bandT = clamp(dEdge / band, 0.0, 1.0);
        // 8 条"跑道"：跑道内的**像素级**细线（~1.4px），拉丝才说得上是"拉"而不是"点"
        float lanes = 8.0;
        float laneF = bandT * lanes;
        float lane = floor(laneF);
        float lf = fract(laneF);
        float laneH = band / lanes;
        float lw = max(1.4 * uPx, 0.8);
        float dpx = (lf - 0.5) * laneH;
        float laneSoft = exp(-(dpx * dpx) / (lw * lw));
        float jit = hash11(lane * 7.3 + 1.7);
        float sp = (1.1 + 2.4 * jit) * speed;
        float x = along * (7.0 + 7.0 * jit) - flow * t * sp + jit * 6.0;
        float cell = floor(x);
        float f = fract(x);
        float seed = hash11(cell * 1.77 + lane * 13.1);
        float len = 0.2 + 0.4 * seed;
        float shape = smoothstep(0.0, len, f) * (1.0 - smoothstep(len * 0.55, len, f));
        shape *= step(0.5, seed);
        float laneMask = smoothstep(0.05, 0.18, bandT) * (1.0 - smoothstep(0.35, 0.85, bandT));
        streakA = shape * laneSoft * laneMask * (0.05 + 0.22 * uEnergy) * w * gate;
    }

    float alpha = clamp(body * 0.6 + hairA + streakA, 0.0, 1.0);
    vec3 rgb = col * (body * 0.6) + mix(col, vec3(1.0), 0.6) * hairA + col * streakA;
    fragColor = vec4(min(rgb, vec3(alpha)), alpha);
}`;
