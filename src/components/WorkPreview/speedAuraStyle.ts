/**
 * 连翻水波环的"长相"：WaveStyle 常量、主题调色、封面框测量。
 *
 * 纯函数 / 纯数据，不碰 Vue 也不碰 GL —— 组件只管"什么时候发波"，
 * 这里只管"这一波长什么样、从哪儿起"。
 */
import {
    defaultStyle, duration, makeParticles,
    type Particle, type Palette, type Rect, type WaveStyle,
} from '@/components/DistortionWaves/model';
import { readThemeWavePalette } from '@/components/DistortionWaves/theme';

export interface BurstStyle {
    style: WaveStyle;
    palette: Palette;
    /** 一圈波走完的时间（秒） */
    totalSec: number;
    particles: Particle[];
}

const TOKENS = ['--ff-glow-1', '--ff-glow-2', '--ff-glow-3'] as const;

/**
 * 主题调色：复用波纹组件同一份 token 读取。
 * 浅色主题下 glow 明度偏低，而预览底层恒为极暗的 `--ff-lightbox-scrim`
 * ⇒ 往白里提一档，保证两种主题下彩浪都通透。
 */
function readPalette(dark: boolean): Palette {
    const p = readThemeWavePalette(TOKENS);
    if (dark) return p;
    const lift = (c: [number, number, number]): [number, number, number] =>
        [c[0] + (255 - c[0]) * 0.22, c[1] + (255 - c[1]) * 0.22, c[2] + (255 - c[2]) * 0.22];
    return { colors: p.colors.map(lift), ahead: lift(p.ahead), behind: lift(p.behind) };
}

/**
 * 以扫描光的 `center` 档为底（环形 bend / lobes / 白热核心全在 shader 里），
 * 只把节奏改成连翻节奏：膨胀更快、余晖更短，一圈约 0.95s。
 */
export function buildBurstStyle(dark: boolean): BurstStyle {
    const palette = readPalette(dark);
    const s = defaultStyle('center', palette);
    s.pull = 0;              // 没有"按下"这个物理源，不要向心吸附
    s.anticipation = 0.1;
    s.travel = 0.6;          // 半径从封面边缘冲到屏幕外
    s.linger = -0.2;
    s.rimFade = 0.8;
    s.hairlineLinger = 0.06;
    s.hairlineFade = 0.9;
    s.particleLife = 0.85;
    s.lead = 70;             // 前缘锐利短线
    s.tail = 150;            // 后缘（带 lobes 起伏）
    s.strength = 1;
    s.rimStrength = 0.9;
    s.rimWidth = 16;         // 紧致边缘光环（不是 100px 糊雾）
    s.rimSoftness = 260;
    s.cornerRadius = 0;      // 满窗矩形（宿主是 fixed inset:0）
    s.rimPulse = 0.45;
    s.hairlineWidth = 1.5;
    s.hairlineOpacity = 0.95;
    s.hairlineWhite = 0.95;
    s.particleCount = 84;
    s.particleSize = 1.9;
    s.particleReach = 170;
    s.particleFlight = 36;
    s.gatherDots = 0;        // 不要"待机时游走的碎点"
    return { style: s, palette, totalSec: duration(s), particles: makeParticles(s) };
}

/**
 * 量封面框（相对画布，CSS px）。波从它背后起、也在它里面留白。
 * 找不到封面图（还在加载）就返回半宽 0 = 不保护。
 */
export function measureCover(canvas: HTMLCanvasElement): [number, number, number, number] {
    const root = canvas.parentElement;
    if (!root) return [0, 0, 0, 0];
    const img = root.querySelector<HTMLElement>('.wd-poster, .wp-img');
    if (!img) return [0, 0, 0, 0];
    const r = img.getBoundingClientRect();
    const c = canvas.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return [0, 0, 0, 0];
    return [r.left - c.left + r.width / 2, r.top - c.top + r.height / 2, r.width / 2, r.height / 2];
}

/** 波源矩形 = 封面本身；没量到就退化成画面中心一小块 */
export function sourceRect(guard: [number, number, number, number], w: number, h: number): Rect {
    if (guard[2] > 0) return { x: guard[0] - guard[2], y: guard[1] - guard[3], w: guard[2] * 2, h: guard[3] * 2 };
    const side = Math.min(w, h) * 0.22;
    return { x: w / 2 - side / 2, y: h / 2 - side / 2, w: side, h: side };
}
