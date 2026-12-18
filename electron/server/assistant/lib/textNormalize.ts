/**
 * 管理助手 · 共享文本与路径归一化纯函数
 * ===========================================================================
 * 统一简繁日汉字映射、演员名归一化、演员目录名清洗与盘内相对路径归一化。
 */

/** 简繁日汉字常见差异映射（合并 gfriends 与 javbus 全量映射表，统一到常用日文/繁体写法） */
export const KANJI_MAP: Record<string, string> = {
    '亚': '亜',
    '爱': '愛',
    '绘': '絵',
    '泷': '滝',
    '滨': '浜',
    '泽': '沢',
    '广': '広',
    '濑': '瀬',
    '织': '織',
    '桥': '橋',
    '铃': '鈴',
    '枫': '楓',
    '莲': '蓮',
    '优': '優',
    '结': '結',
    '岛': '島',
    '园': '園',
    '黑': '黒',
    '叶': '葉',
    '桦': '樺',
    '樱': '桜',
    '饭': '飯',
    '仓': '倉',
    '实': '実',
    '涩': '渋',
    '浅': '淺',
    '户': '戸',
    '门': '門',
    '馆': '館',
    '鸟': '鳥',
    '鸡': '鷄',
    '条': '條',
    '关': '関',
    '宝': '寶',
    '咲': '咲',
    '步': '歩',
    '圣': '聖',
    '梦': '夢',
    '纱': '紗',
    '华': '華',
    '阳': '陽',
    '树': '樹',
    '遥': '遙',
    // 繁体 <-> 日文新字体统一（确保 安斎らら / 安齋らら / 安斋らら 等三方一致）
    '斋': '斎',
    '齋': '斎',
    '亞': '亜',
    '繪': '絵',
    '瀧': '滝',
    '濱': '浜',
    '澤': '沢',
    '廣': '広',
    '瀨': '瀬',
    '實': '実',
    '澀': '渋',
    '關': '関',
    '櫻': '桜',
    '鷄': '鶏',
    '惠': '恵',
    '穗': '穂',
    '眞': '真',
    '靜': '静',
    '龍': '竜',
    '龙': '竜',
    '邊': '辺',
    '边': '辺',
    '邉': '辺',
    '齊': '斉',
    '齐': '斉',
    '國': '国',
    '學': '学',
    '藝': '芸',
    '榮': '栄',
    '氣': '気',
    '壽': '寿',
    '兒': '児',
    '圓': '円',
    '來': '来',
    '樂': '楽',
    '會': '会',
    '體': '体',
    '聲': '声',
    '點': '点',
    '鐵': '鉄',
    '鹽': '塩',
};

/** 将简体中文字形转换为对应的日文/繁体汉字变体 */
export function toKanjiVariant(name: string): string {
    let res = '';
    for (const ch of name) {
        res += KANJI_MAP[ch] ?? ch;
    }
    return res;
}

/** 演员名归一化：去空白/间隔号/标点并小写，用于"同名聚合" */
export function normalizeActorName(name: string): string {
    return name
        .replace(/[\s\u3000]+/g, '')
        .replace(/[·・.,，。!！?？~～\-—–_/\\()（）]/g, '')
        .toLowerCase();
}

/**
 * 拆解演员名里的主名、括号别名与分隔符片段，用于本地缓存宽松匹配：
 * 例如 `示例演员A（示例演员B）` → `["示例演员A示例演员B", "示例演员A", "示例演员B"]`。
 */
export function actorNameTokens(name: string): string[] {
    if (!name) return [];
    const rawParts = new Set<string>();
    const trimmed = name.trim();
    if (trimmed) rawParts.add(trimmed);

    const outer = trimmed.replace(/[（(\[【][^）)\]】]*[）)\]】]/g, ' ').trim();
    if (outer) rawParts.add(outer);

    for (const m of trimmed.matchAll(/[（(\[【]([^）)\]】]+)[）)\]】]/g)) {
        const inner = m[1]?.trim();
        if (inner) rawParts.add(inner);
    }

    for (const part of [...rawParts]) {
        for (const sub of part.split(/[/、|,，]+/)) {
            const s = sub.trim();
            if (s) rawParts.add(s);
        }
    }

    const out: string[] = [];
    const seen = new Set<string>();
    for (const p of rawParts) {
        for (const v of [p, toKanjiVariant(p)]) {
            const norm = normalizeActorName(v);
            if (norm.length >= 2 && !seen.has(norm)) {
                seen.add(norm);
                out.push(norm);
            }
        }
    }
    return out;
}

/**
 * 清洗原始目录名，提取潜在演员姓名。
 * 若目录名自身或清洗后是影片番号（由 `isWorkId` 判定）或纯数字，则返回空字符串。
 */
export function cleanActorFolderName(raw: string, isWorkId: (s: string) => boolean): string {
    if (!raw) return '';
    const trimmed = raw.trim();

    if (isWorkId(trimmed)) {
        return '';
    }

    const clean = trimmed
        .replace(/(\[.*?\]|【.*?】|\(.*?\)|（.*?）)/g, ' ')
        .replace(/\b(4k|1080p|720p|hd|fhd|uhd)\b/gi, ' ')
        .replace(/\b(19|20)\d{2}\b/g, ' ')
        .replace(/[\[\]\(\)【】（）]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

    if (!clean || /^\d+$/.test(clean) || isWorkId(clean)) {
        return '';
    }

    return clean;
}

/** 归一化盘内相对路径（支持在线盘符路径、只读锚点 `#<serial>/...` 与已是相对路径的幂等输入） */
export function relOfPath(dir: string): string {
    let s = dir;
    if (s.startsWith('#')) {
        const rest = s.slice(1);
        const cut = rest.indexOf('/');
        s = cut === -1 ? '' : rest.slice(cut + 1);
    } else {
        s = s.replace(/^[A-Za-z]:[\\/]?/, '');
    }
    return s.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
}

/** 校验盘内相对子路径是否安全：非空、无 NUL/盘符、无 `.` / `..` 逃逸段 */
export function isSafeSubRelPath(rel: string): boolean {
    if (!rel || rel.includes('\0') || /^[A-Za-z]:/.test(rel)) return false;
    const segments = rel.replace(/\\/g, '/').split('/').filter(Boolean);
    if (!segments.length) return false;
    return segments.every((seg) => seg !== '.' && seg !== '..');
}

/**
 * 番号归一化 —— 判断"这两个写法是不是同一部片"的唯一口径。
 *
 * 三个来源的写法不一样：文件名里常是 `ABC123`、站点上是 `ABC-123`、大小写也各异。
 * 去分隔符 + 转大写后比较，才能避免"同一部片被当成两部"。
 *
 * ⚠️ **只用于比较，不用于存储**。写进 `works.work_key` 的必须是当时给出的原样写法，
 * 否则同一部片换一个来源再抓时主键对不上，库会分裂成两条。
 * ⚠️ 不认识的输入返回空串，调用方据此"退出、不猜"，不要拿空串去匹配。
 */
export function normalizeCode(code: string): string {
    return (code || '')
        .toUpperCase()
        .replace(/[\s_.]+/g, '')
        .replace(/[-–—_]+/g, '');
}
