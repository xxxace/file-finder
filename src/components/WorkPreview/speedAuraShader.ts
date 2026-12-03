/**
 * 预览高速氛围 GLSL：**置顶 4-Edge 曲率径向折射 × 柔和 Oklab 流光场**。
 *
 * 1. **Backdrop → Near / Far 三级模糊金字塔**：把封面与暗箱合成到 offscreen `sharp` FBO，
 *    生成 `near` / `far` 两档高斯模糊源，零截屏 IPC；
 * 2. **5 光谱径向运动模糊色散（`lensedWarp` + `spectrum[5]`）**：沿消失点向外放射方向对封面外缘做
 *    柔和径向拉伸与棱镜色散，营造向四周高速掠过的曲率空间纵深感；
 * 3. **低频宽幅 Oklab 流光晕**：仅用 `--ff-glow-1/2/3` 宽柔光带衬托速度方向，
 *    无锐利射线/线条，节奏舒缓沉稳，中央 ~60% 保持绝对清晰。
 */
export const QUAD_VERT = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

/** Pass 1：把当前封面与暗箱背景合成到离屏 sharp FBO，供后续毛玻璃模糊与液态折射取样 */
export const BACKDROP_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uPoster;
uniform int uHasPoster;
uniform vec4 uPosterRect; // CSS 归一化 (left, top, width, height)
uniform vec3 uScrim;
out vec4 outColor;
void main() {
  vec2 cssUv = vec2(vUv.x, 1.0 - vUv.y);
  vec3 col = uScrim;
  if (uHasPoster == 1 && uPosterRect.z > 0.001 && uPosterRect.w > 0.001) {
    vec2 pUv = (cssUv - uPosterRect.xy) / uPosterRect.zw;
    if (pUv.x >= 0.0 && pUv.x <= 1.0 && pUv.y >= 0.0 && pUv.y <= 1.0) {
      vec4 tex = texture(uPoster, pUv);
      // 柔和羽化 0.8% 边缘供径向色散取样，消除矩形边界突跳导致的蓝色框线
      float edgeMask = smoothstep(0.0, 0.012, min(pUv.x, 1.0 - pUv.x))
                     * smoothstep(0.0, 0.012, min(pUv.y, 1.0 - pUv.y));
      col = mix(col, tex.rgb, tex.a * edgeMask);
    }
  }
  outColor = vec4(col, 1.0);
}`;

/** Pass 2：9-tap 可分离高斯模糊（构造 near & far 两级液态毛玻璃采样源） */
export const BLUR_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uTex;
uniform vec2 uStep;
out vec4 outColor;
void main() {
  vec4 acc = texture(uTex, vUv) * 0.204;
  acc += (texture(uTex, vUv + uStep * 1.38) + texture(uTex, vUv - uStep * 1.38)) * 0.304;
  acc += (texture(uTex, vUv + uStep * 3.23) + texture(uTex, vUv - uStep * 3.23)) * 0.094;
  outColor = acc;
}`;

/** Pass 3：4-Edge 径向曲率色散拉丝 + Oklab 闪电侠/星舰超光速离子射束 */
export const GLASS_WAVE_FRAG = `#version 300 es
precision highp float;

uniform sampler2D uSharp;
uniform sampler2D uNear;
uniform sampler2D uFar;
uniform int   uHasPoster;
uniform vec2  uSize;       // 逻辑 CSS px
uniform vec2  uPx;         // 画布设备像素
uniform float uEnergy;     // 0..1 连翻能量
uniform float uTravel;     // 只增不减的向前穿越相位
uniform float uDir;        // -1..1 翻页方向
uniform float uStatic;     // 1 = prefers-reduced-motion
uniform vec3  uPal[9];     // Oklab 调色板（来自 --ff-glow-1/2/3）
uniform int   uPalCount;
uniform vec3  uAhead;
uniform vec3  uBehind;
out vec4 outColor;

const float PI = 3.14159265;
const float TWO_PI = 6.28318530718;

const vec3 spectrum[5] = vec3[5](
  vec3(0.571, 0.0, 0.0),
  vec3(0.343, 0.206, 0.0),
  vec3(0.086, 0.588, 0.086),
  vec3(0.0, 0.206, 0.343),
  vec3(0.0, 0.0, 0.571)
);

float hash21(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}

float periodicNoise(vec2 p, float periodX) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float ix0 = mod(i.x, periodX);
  float ix1 = mod(i.x + 1.0, periodX);
  return mix(
    mix(hash21(vec2(ix0, i.y)), hash21(vec2(ix1, i.y)), u.x),
    mix(hash21(vec2(ix0, i.y + 1.0)), hash21(vec2(ix1, i.y + 1.0)), u.x),
    u.y
  );
}

float edgeSDF(vec2 p, vec2 halfSize, float radius) {
  float r = min(radius, min(halfSize.x, halfSize.y));
  vec2 q = abs(p) - (halfSize - r);
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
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

vec3 samplePyramid(vec2 s, float tn, float tf) {
  vec2 uv = clamp(vec2(s.x / uSize.x, 1.0 - s.y / uSize.y), vec2(0.001), vec2(0.999));
  vec3 col = texture(uSharp, uv).rgb;
  if (tn > 0.0) col = mix(col, texture(uNear, uv).rgb, tn);
  if (tf > 0.0) col = mix(col, texture(uFar, uv).rgb, tf);
  return col;
}

// 径向运动拖尾 + 5 光谱色散采样：在 5 次纹理采样中同时制造向四边拉伸的速度拖尾与棱镜色散
vec3 lensedWarp(vec2 s, vec2 nOut, float stretchLen, float tnBase, float tfBase) {
  if (stretchLen < 0.5) return samplePyramid(s, tnBase * 0.25, 0.0);
  vec3 o = vec3(0.0);
  for (int i = 0; i < 5; i++) {
    float along = float(i) / 4.0;
    vec2 tap = s - nOut * (stretchLen * along);
    o += samplePyramid(tap, tnBase * (0.25 + 0.75 * along), tfBase * along) * spectrum[i];
  }
  return o;
}

void main() {
  vec2 p = vec2(gl_FragCoord.x, uPx.y - gl_FragCoord.y) * (uSize.x / uPx.x);
  vec2 halfS = uSize * 0.5;
  vec2 c = p - halfS;
  float minDim = max(min(uSize.x, uSize.y), 1.0);
  float e = clamp(uEnergy, 0.0, 1.0);
  if (e <= 0.001) { outColor = vec4(0.0); return; }

  // 消失点随翻页方向轻微偏置，强化向前穿越/侧移冲量
  vec2 vp = c - vec2(uDir * minDim * 0.032, 0.0);
  float rEllip = length(vp / halfS);
  float portalStart = mix(0.78, 0.60, e);
  float warpU = clamp((rEllip - portalStart) / max(1.16 - portalStart, 0.25), 0.0, 1.0);
  float insetHair = max(-edgeSDF(c, halfS, 0.0), 0.0);

  // 早退置顶：中央清晰区域直接跳过全部极坐标/LUMPS/噪声/5光谱采样
  if (uStatic > 0.5) {
    float sr = minDim * 0.07 * e;
    if (insetHair > sr * 1.6) { outColor = vec4(0.0); return; }
    float turnS = atan(vp.y, vp.x);
    float anS = fract((turnS + PI) / TWO_PI);
    float sa = exp(-pow(insetHair / max(sr, 1.0), 2.0)) * 0.35 * e;
    vec3 sCol = oklabToSRGB(paletteAt(anS + 0.25));
    outColor = vec4(sCol * sa, sa);
    return;
  }

  if (warpU <= 0.001) { outColor = vec4(0.0); return; }

  vec2 nOut = normalize(vp + vec2(0.0001));
  float turn = atan(vp.y, vp.x);
  float an = fract((turn + PI) / TWO_PI);

  // ── 1. 柔和放射穿越场（中心清晰，向四边自然拉开纵深速度感）─────────────
  float distNorm = length(vp / minDim);
  float depth = 0.80 / max(distNorm, 0.09);

  // ── 2. 宽幅舒缓的曲率霓虹雾流（去掉高频锐利线条，仅保留柔和光场流动）────
  float fCorrA = periodicNoise(vec2(an * 7.0, depth * 0.36 + uTravel * 1.1), 7.0);
  float fCorrB = periodicNoise(vec2(an * 12.0 + 3.7, depth * 0.52 + uTravel * 1.6), 12.0);
  float tunnelMist = smoothstep(0.18, 0.88, clamp(fCorrA * 0.62 + fCorrB * 0.38, 0.0, 1.0));

  // ── 3. 径向光学拖尾色散 + 润泽毛玻璃模糊 ────────────────────────────
  float warpField = smoothstep(0.0, 0.88, warpU);
  float tailMask = pow(warpField, 1.25) * smoothstep(0.04, 0.30, e);
  float stretchLen = (12.0 + 40.0 * e) * tailMask * (0.68 + 0.32 * tunnelMist);

  float blurScale = warpField * (0.65 + 0.35 * tunnelMist);
  float tnBase = clamp(blurScale * (0.48 + 0.52 * e), 0.0, 1.0);
  float tfBase = clamp((warpField - 0.25) * 1.05 * (0.35 + 0.65 * e), 0.0, 0.70);

  vec3 refracted = uHasPoster == 1 ? lensedWarp(p, nOut, stretchLen, tnBase, tfBase) : vec3(0.0);

  // ── 4. Oklab 霓虹色带 + 7 组 LUMPS 柔边晕与发丝 ─────────────────────
  float windBias = 1.0 + uDir * 0.24 * clamp(c.x / max(halfS.x, 1.0), -1.0, 1.0);
  float flow = 0.56 + an + uTravel * 0.10 * uDir + (fCorrA - 0.5) * 0.28;
  vec3 lab = paletteAt(flow);
  lab = mix(lab, uAhead, 0.38 * tunnelMist * warpField);
  lab = mix(lab, uBehind, 0.34 * (1.0 - tunnelMist) * warpField);
  lab.yz *= 1.22;
  // 极外缘略带清透微白光泽（不拉出刺眼白线）
  vec3 tintLab = mix(lab, vec3(0.95, 0.0, 0.0), 0.22 * warpField * tunnelMist);
  vec3 auroraCol = oklabToSRGB(tintLab);

  // 宽柔光场与真实封面径向色散叠加：彻底去掉四周边框感，纯空间场包裹四边
  float eCruise = pow(e, 1.18);
  float tunnelA = clamp(warpField * (0.14 + 0.36 * eCruise) * (0.45 + 0.55 * tunnelMist) * windBias, 0.0, 0.76);

  float refractA = smoothstep(0.05, 0.82, warpU) * (0.52 + 0.34 * e) * (uHasPoster == 1 ? 1.0 : 0.0);
  float baseA = clamp(max(refractA, tunnelA), 0.0, 0.94);

  vec3 glassCol = refracted * (1.0 + 0.10 * tunnelMist * e);
  float tintMix = clamp(tunnelA * 0.78, 0.0, 0.82);
  vec3 col = uHasPoster == 1
    ? mix(glassCol, auroraCol, tintMix) + auroraCol * (0.14 * tunnelMist * warpField * eCruise)
    : auroraCol * clamp(tunnelA * 1.15, 0.0, 1.0);

  float finalA = clamp(baseA + dither(gl_FragCoord.xy) / 255.0, 0.0, 1.0);
  outColor = vec4(clamp(col, 0.0, 1.0) * finalA, finalA);
}`;
