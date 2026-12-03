/**
 * 预览高速氛围的 GLSL：**暗房破风空间场**（零贴图、零离屏 FBO）。
 *
 * Pass 1（全屏片元）：隧道暗角 + 极坐标放射速度线 + 空气尾流。
 *   - 消失点随 `uDir` 轻微偏移；中心 55% 用椭圆遮罩**直接返回 0**（封面一个像素都不碰）；
 *   - 径向坐标用透视拉伸 `1/dist - uTravel`：越靠外越"近"，`uTravel` 只增 ⇒ 只会向外冲；
 *   - 两档线：`haze`（峰值 ≤0.14 的柔散气流）+ `lineA`（稀疏锐利细丝，0.18~0.42）。
 * Pass 2（几何）：3D 柱壳粒子投影成**朝向速度矢量的细长四边形**，头亮尾淡。
 *   ⚠️ 不用 `gl.POINTS`（圆点像雪花）也不用 `gl.LINES`（Windows 锁 1px、无法做渐变尾迹）。
 *
 * 配色纪律：只从 token 读 `--ff-on-highlight`（冷银白核心）与 `--ff-highlight`（冰蓝），
 * 雾/尾迹只混 15~22% 冰蓝 —— 不做 RGB 霓虹，免得跟海报打架。
 */
export const BG_VERT = `#version 300 es
in vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }`;

export const BG_FRAG = `#version 300 es
precision highp float;

uniform vec2 uRes;      // 画布设备像素
uniform float uEnergy;  // 0..1
uniform float uTravel;  // CPU 积分的推进量（只增）
uniform float uDir;     // -1..1 平滑后的翻页方向
uniform float uStatic;  // 1 = 减少动效：不跑线、不推进
uniform vec3 uCore;     // 冷银白
uniform vec3 uHaze;     // 混 18% 冰蓝的雾
out vec4 outColor;

float hash11(float n) { return fract(sin(n * 127.1 + 311.7) * 43758.5453); }

void main() {
  vec2 frag = gl_FragCoord.xy;
  float minDim = min(uRes.x, uRes.y);
  vec2 p = (frag - 0.5 * uRes) / minDim;
  // 消失点轻微迎风偏移：只给方向牵引感，别让人察觉画面在歪
  vec2 q = p - vec2(-uDir * 0.035, 0.0);
  float dist = max(length(q), 0.008);
  float ang = atan(q.y, q.x);
  float an = (ang + 3.14159265) / 6.28318;

  // 中心保护：竖椭圆（封面是竖的），内部一个像素都不画
  float mask = smoothstep(0.82, 1.32, length(p / vec2(0.34, 0.50)));
  if (mask <= 0.0) { outColor = vec4(0.0); return; }

  float energy = clamp(uEnergy, 0.0, 1.0);
  float persp = 1.0 / dist;          // 1（边缘）.. 10+（中心）
  float rn = length(p);

  // ── 锐利速度细丝：按极角分 240 格，稀疏取格，径向上冲 ──
  float cellId = floor(an * 240.0);
  float ac = fract(an * 240.0) - 0.5;
  float thin = exp(-pow(ac / 0.22, 2.0));
  float h1 = hash11(cellId * 1.37 + 0.5);
  float h2 = hash11(cellId * 2.71 + 7.3);
  // 越低能量越稀疏：预热时只有零星几根
  float keep = step(0.80 - 0.16 * energy, h1);
  // persp 随时间减小 ⇒ 等值线向外扩：细丝向外飞逝（不是向内收）
  float s = fract(persp * 0.30 + uTravel * (0.55 + 0.9 * h2) + h1 * 11.0);
  float len = 0.10 + 0.34 * h2;
  float dash = smoothstep(0.0, 0.07, s) * (1.0 - smoothstep(len * 0.45, len, s));
  // 非线性门控：预热几乎看不见线，巡航才拉满（0.20~0.42）
  float lineA = thin * dash * keep * 0.42 * smoothstep(0.16, 0.76, energy);

  // ── 柔散空气尾流：低透明度、低频、被径向拉伸 ──
  float hazeWave = 0.5 + 0.5 * sin(an * 12.57 + sin(an * 31.4 + uTravel * 0.5) * 1.1 + persp * 0.45 - uTravel * 1.2);
  float haze = pow(hazeWave, 3.0) * 0.13 * (0.30 + 0.70 * energy) * smoothstep(0.04, 0.42, energy);

  // ── 隧道暗角：只压外圈（乘 mask，绝不压到封面） ──
  float vig = mask * smoothstep(0.78, 1.25, rn) * (0.03 + 0.27 * energy);

  float a = mask * (haze + lineA);
  if (uStatic > 0.5) { a = mask * haze * 0.7; }

  vec3 col = mix(uHaze, uCore, clamp(lineA * 6.0, 0.0, 1.0));
  float alpha = 1.0 - (1.0 - a) * (1.0 - vig);
  outColor = vec4(col * a * (1.0 - vig), alpha);
}`;

/** 3D 破风流光丝：每个粒子 6 顶点（两个三角形拼成一条细长四边形） */
export const TRAIL_VERT = `#version 300 es
in vec2 aPos;    // CSS px
in vec2 aUV;     // x: 0 头 → 1 尾；y: -1..1 横向
in float aA;     // 亮度
uniform vec2 uRes;
out vec2 vUv;
out float vA;
void main() {
  gl_Position = vec4(aPos.x / uRes.x * 2.0 - 1.0, 1.0 - aPos.y / uRes.y * 2.0, 0.0, 1.0);
  vUv = aUV;
  vA = aA;
}`;

export const TRAIL_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
in float vA;
uniform vec3 uCore;
out vec4 outColor;
void main() {
  float across = 1.0 - abs(vUv.y);
  across = across * across;
  float along = 1.0 - vUv.x;                 // 头 1 → 尾 0
  float a = pow(along, 2.2) * across * vA;
  // 头部一小段锐利冷银高光
  a = max(a, exp(-vUv.x * 34.0) * across * vA * 0.95);
  if (a <= 0.002) discard;
  outColor = vec4(uCore * a, a);
}`;
