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
