import type { OpenMode } from '../../../shared/contracts';

/** 统一盘符路径大小写与斜杠形态，保证同一目录从任何入口进出都能命中同一会话键 */
export function normalizeSessionFolderPath(rawPath: string): string {
    const unified = (rawPath || '').trim().replace(/\\/g, '/');
    if (!unified) return '';
    const rootMatch = /^([A-Za-z]):\/*$/.exec(unified);
    if (rootMatch) return `${rootMatch[1].toLowerCase()}:/`;
    return unified.replace(/\/+$/, '').toLowerCase();
}

export function sessionFolderKey(rawPath: string, mode: OpenMode): string {
    return `${normalizeSessionFolderPath(rawPath)}\u0000${mode}`;
}

export function isCacheableDrivePath(rawPath: string): boolean {
    return Boolean(
        rawPath && /^[A-Za-z]:(?:[\\/]|$)/.test(rawPath) && !rawPath.startsWith('#') && !rawPath.startsWith('@'),
    );
}
