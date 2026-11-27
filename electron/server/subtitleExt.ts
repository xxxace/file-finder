/**
 * 字幕扩展名「单一真相源」（single source of truth）。
 *
 * 用于字幕旁挂文件（sidecar）识别与过滤。
 */
export const SUBTITLE_EXT = ['srt', 'ass', 'ssa', 'vtt', 'sub', 'idx', 'sup'] as const;

const SUBTITLE_EXT_SET: ReadonlySet<string> = new Set(SUBTITLE_EXT);

/** 扩展名是不是字幕。空 / 无扩展名返回 false，大小写不敏感，兼容可选前导点号。 */
export function isSubtitle(ext: string): boolean {
    if (!ext) return false;
    const clean = ext.startsWith('.') ? ext.slice(1) : ext;
    return clean ? SUBTITLE_EXT_SET.has(clean.toLowerCase()) : false;
}

/** 文件名或路径是不是字幕文件（按最后一段基名提取扩展名，忽略无扩展名与仅点号文件）。 */
export function isSubtitleFile(filename: string): boolean {
    if (!filename) return false;
    const base = filename.slice(Math.max(filename.lastIndexOf('/'), filename.lastIndexOf('\\')) + 1);
    const dot = base.lastIndexOf('.');
    if (dot <= 0 || dot === base.length - 1) return false;
    return isSubtitle(base.slice(dot + 1));
}
