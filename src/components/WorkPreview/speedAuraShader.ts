/**
 * 预览高速氛围的 GLSL —— 把 `DistortionWaves`（扫描光）的水波材质**贴到视口四周极窄边带**上。
 *
 * 移植自 `renderer.ts` 的 `MAIN_FRAG`（Jakubantalik/Libraries.dev，MIT），只留材质、去掉一切截图相关：
 *   保留：edgeSDF / perimeterAt / rimThickness（7 组 LUMPS 有机起伏）、paletteAt + oklabToSRGB
 *         （1.22 彩度增益）、uAhead / uBehind 润色、1.5px 发丝（hairA）、dither。
 *   去掉：六张贴图、透镜（lensed）、渐进模糊（uBlur*）、cover/own 合成、中心环形波前（fieldAt）。
 *
 * 三条硬约束：
 *  1. **只贴边**：`inset > 44px` 直接返回 0 ⇒ 视口中心 85%+ 一个像素都不画，也不挖洞
 *     （画布压在最顶层，靠"只画外圈"避开封面，而不是靠矩形遮挡）。
 *  2. **只加光**：预乘 alpha + `ONE, ONE_MINUS_SRC_ALPHA`，永远不会让底下变暗。
 *  3. **波浪形内缘**：带宽 = 基础宽 × LUMPS 起伏 ×(1 + 双正弦行进波)，像液态隔着边框拍打；
 *     波峰沿边**朝翻页反方向**流动，越快越密。
 */
import { LUMPS } from '@/components/DistortionWaves/model';

export const AURA_VERT = `#version 300 es
in vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }`;

export const AURA_FRAG = `#version 300 es
precision highp float;

uniform vec2 uSize;        // 逻辑尺寸（CSS px，y 向下）
uniform vec2 uPx;          // 画布设备像素
uniform float uPhase;      // 行进相位（CPU 累加：反向不跳变，减少动效时冻结）
uniform float uEnergy;     // 0..1
uniform float uWind;       // -1..1 平滑后的迎风方向（左右亮度倾斜）
uniform float uBaseW;      // 边缘基础带宽（CSS px）
uniform float uStatic;     // 1 = 减少动效：冻结流动，只留静态边缘微光
uniform vec3 uPal[9];
uniform int uPalCount;
uniform vec3 uAhead;
uniform vec3 uBehind;
uniform vec3 uLumps[${LUMPS}];
out vec4 outColor;

const float PI = 3.14159265;
const float MAX_W = 38.0;   // 波峰外扩上限（CSS px）

float continuousRectSDF(vec2 p, vec2 halfSize, float radius) {
  float a = min(radius * 1.528665, min(halfSize.x, halfSize.y));
  vec2 q = abs(p) - (halfSize - a);
  if (q.x <= 0.0 || q.y <= 0.0) return max(abs(p.x) - halfSize.x, abs(p.y) - halfSize.y);
  const float n = 3.26;
  vec2 u = q / a;
  float norm = pow(pow(u.x, n) + pow(u.y, n), 1.0 / n);
  vec2 gg = pow(u / max(norm, 1e-4), vec2(n - 1.0));
  return (norm - 1.0) * a / max(length(gg), 1e-3);
}

float edgeSDF(vec2 p, vec2 halfSize, float radius) {
  if (radius <= 0.001) {
    vec2 q0 = abs(p) - halfSize;
    return length(max(q0, 0.0)) + min(max(q0.x, q0.y), 0.0);
  }
  return continuousRectSDF(p, halfSize, radius);
}

vec2 perimeterAt(vec2 p, vec2 halfSize, float r) {
  float ex = max(halfSize.x - r, 0.0);
  float ey = max(halfSize.y - r, 0.0);
  float arc = 0.5 * PI * r;
  float P = 4.0 * (ex + ey + arc);
  float ax = abs(p.x), ay = abs(p.y);
  if (ax > ex && ay > ey) {
    vec2 v = p - vec2(sign(p.x) * ex, sign(p.y) * ey);
    float a, base;
    if (p.x >= 0.0 && p.y < 0.0) { a = atan(v.x, -v.y); base = ex; }
    else if (p.x >= 0.0) { a = atan(v.y, v.x); base = ex + arc + 2.0 * ey; }
    else if (p.y >= 0.0) { a = atan(-v.x, v.y); base = 3.0 * ex + 2.0 * arc + 2.0 * ey; }
    else { a = atan(-v.y, -v.x); base = 3.0 * ex + 3.0 * arc + 4.0 * ey; }
    return vec2(base + r * clamp(a, 0.0, 0.5 * PI), P);
  }
  bool sideHit = ax > ex ? true : (ay > ey ? false : (halfSize.x - ax) < (halfSize.y - ay));
  if (sideHit) return vec2(p.x >= 0.0 ? ex + arc + (p.y + ey) : 3.0 * ex + 3.0 * arc + 2.0 * ey + (ey - p.y), P);
  return vec2(p.y < 0.0 ? (p.x >= 0.0 ? p.x : P + p.x) : ex + 2.0 * arc + 2.0 * ey + (ex - p.x), P);
}

/** 7 组 LUMPS ⇒ 0.5~2.5 的带宽倍数（原样移植：有机游走的"拍岸"厚薄） */
float rimThickness(float s, float P) {
  float t = 0.08;
  for (int i = 0; i < ${LUMPS}; i++) {
    float ds = s - uLumps[i].x;
    ds -= P * floor(ds / P + 0.5);
    float k = ds / uLumps[i].y;
    t += uLumps[i].z * exp(-k * k);
  }
  return t / 1.0498;
}

float dither(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))) - 0.5; }

vec3 paletteAt(float u) {
  float x = fract(u) * float(uPalCount);
  int i = min(int(x), uPalCount - 1);
  int j = i + 1 == uPalCount ? 0 : i + 1;
  float m = fract(x);
  m = m * m * (3.0 - 2.0 * m);
  return mix(uPal[i], uPal[j], m);
}

vec3 oklabToSRGB(vec3 c) {
  float l = c.x + 0.3963377774 * c.y + 0.2158037573 * c.z;
  float m = c.x - 0.1055613458 * c.y - 0.0638541728 * c.z;
  float s = c.x - 0.0894841775 * c.y - 1.2914855480 * c.z;
  l = l * l * l; m = m * m * m; s = s * s * s;
  vec3 lin = clamp(vec3(
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
  ), 0.0, 1.0);
  return mix(12.92 * lin, 1.055 * pow(lin, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), lin));
}

void main() {
  vec2 p = vec2(gl_FragCoord.x, uPx.y - gl_FragCoord.y) * (uSize.x / uPx.x);
  vec2 halfSize = uSize * 0.5;
  vec2 c = p - halfSize;

  float dT = p.y, dB = uSize.y - p.y, dL = p.x, dR = uSize.x - p.x;
  float inset = min(min(dT, dB), min(dL, dR));
  if (inset > MAX_W + 6.0) { outColor = vec4(0.0); return; }   // 中心一个像素都不画

  float energy = clamp(uEnergy, 0.0, 1.0);
  float px = uPx.x / max(uSize.x, 1.0);   // device px per CSS px

  // 哪条边：上下用 x、左右用 y 作"沿边坐标" ⇒ 所有横边的波峰都朝同一侧跑（方向感）
  bool horiz = min(dT, dB) <= min(dL, dR);
  float along = horiz ? p.x / max(uSize.x, 1.0) : p.y / max(uSize.y, 1.0);

  // LUMPS 有机起伏（沿真实周长分布，自己也在游走）
  vec2 edge = perimeterAt(c, halfSize, 0.0);
  float thick = clamp(rimThickness(edge.x, edge.y), 0.35, 2.4);
  float lump = 0.62 + 0.45 * thick;

  // 双正弦行进波 ⇒ 内缘弯曲、波峰沿边流动（下一张时整体向左驰过）
  float phase = along * 2.0 * PI * 2.0 + uPhase;
  float bend = 0.62 * sin(phase) + 0.38 * sin(phase * 1.7 + 1.7);

  float width = clamp(uBaseW * lump * (1.0 + 0.5 * bend) * (0.75 + 0.5 * energy), 9.0, MAX_W);
  float hk = inset / width;
  float halo = exp(-hk * hk);

  // 迎风侧略强（next 右缘更亮，prev 左缘更亮）
  float windW = 1.0 + uWind * 0.30 * clamp(c.x / max(halfSize.x, 1.0), -1.0, 1.0);

  float peak = min((0.30 + 0.20 * energy) * windW, 0.55);   // 通透区间，封顶 0.55
  float rimA = halo * peak;

  // 波峰最前缘：贴着"波浪内缘"走的一条窄亮线 —— 带宽起伏靠它才看得出来
  float crest = exp(-pow((inset - width) / 3.0, 2.0)) * (0.10 + 0.16 * energy) * windW * (1.0 - uStatic);

  // 1.5px 液态发丝：贴边一条纯白混色细线，亮斑沿边跑
  float hairLine = 1.0 - smoothstep(0.55 * px, 1.55 * px, inset);
  float shimmer = 0.5 + 0.5 * sin(edge.x / max(edge.y, 1.0) * 2.0 * PI * 9.0 + uPhase * 0.9);
  shimmer = mix(shimmer, 0.65, uStatic);
  float hairA = min(hairLine * (0.55 + 0.20 * energy) * (0.62 + 0.38 * shimmer) * windW, 0.9);

  float a = 1.0 - (1.0 - clamp(rimA + crest, 0.0, 1.0)) * (1.0 - hairA);
  if (a <= 0.0015) { outColor = vec4(0.0); return; }

  float flow = along * 0.9 + uPhase * 0.02 + 0.18;
  vec3 lab = paletteAt(flow);
  lab = mix(lab, uAhead, 0.45 * exp(-pow(inset / 9.0, 2.0)));                            // 贴边更亮
  lab = mix(lab, uBehind, 0.42 * exp(-pow((inset - width * 0.7) / max(width * 0.36, 4.0), 2.0)));
  lab.yz *= 1.22;
  vec3 rgb = oklabToSRGB(lab);
  // 发丝：向白里混（原扫描光的 hairlineWhite），但只在那一像素上
  rgb = mix(rgb, mix(rgb, vec3(1.0), 0.88), hairA / max(a, 1e-4));

  float noise = dither(gl_FragCoord.xy) * 2.0 / 255.0;
  float over = clamp(a + noise, 0.0, 1.0);
  outColor = vec4(clamp(rgb + noise, 0.0, 1.0) * over, over);
}`;

/** 粒子（原样移植自 `renderer.ts`：aDot = x, y, 打包(尺寸 + 透明度)） */
export const DOT_VERT = `#version 300 es
in vec3 aDot;
uniform vec2 uSize;
uniform float uPoint;
out float vA;
void main() {
  vec2 clip = vec2(aDot.x / uSize.x * 2.0 - 1.0, 1.0 - aDot.y / uSize.y * 2.0);
  gl_Position = vec4(clip, 0.0, 1.0);
  gl_PointSize = uPoint;
  vA = aDot.z;
}`;

export const DOT_FRAG = `#version 300 es
precision highp float;
in float vA;
uniform float uScale;
uniform float uPoint;
out vec4 outColor;
void main() {
  float a = fract(vA);
  float size = floor(vA) / 10.0;
  float r = length(gl_PointCoord - 0.5) * uPoint;
  float edge = size * uScale * 0.5;
  float cov = clamp(edge - r + 0.5, 0.0, 1.0);
  outColor = vec4(vec3(1.0) * a * cov, a * cov);
}`;
