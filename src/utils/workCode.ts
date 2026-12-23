/**
 * 从缓存派生的实际名称里取回「原样番号」用于复制。
 *
 * 只解析缓存里的目录名/文件名（`locations[].relPath` 或抓取目标的 `name`），
 * 不读盘、不按规则把横杠替换成下划线；原始分隔符与大小写原样保留。
 * 取不到时回退到规范 `workKey`（如手动录入或没有缓存位置的作品）。
 */
const CODE_PATTERNS: readonly RegExp[] = [
    /\bFC2[-_ ]?PPV[-_ ]?(\d{3,8})(?![0-9A-Za-z])/i,
    /\b(\d{0,3}[A-Za-z][A-Za-z0-9]{1,7})[-_](\d{2,6})(?![0-9A-Za-z])/,
    /\b([A-Za-z][A-Za-z0-9]{1,7})[-_]([A-Za-z]\d{1,5})(?![0-9A-Za-z])/,
    /\b(\d{6})[-_](\d{2,4})(?![0-9A-Za-z])/,
];

export function originalCodeFromName(rawName: string | null | undefined): string {
    const s = (rawName || '').trim();
    if (!s) return '';
    for (const re of CODE_PATTERNS) {
        const m = s.match(re);
        if (m) return m[0];
    }
    return '';
}

function leafNameOf(relPath: string | null | undefined): string {
    const p = (relPath || '').replace(/\\/g, '/').replace(/\/+$/, '');
    const i = p.lastIndexOf('/');
    return (i === -1 ? p : p.slice(i + 1)).trim();
}

export function originalWorkCode(
    workKey: string,
    locations?: ReadonlyArray<{ relPath?: string | null }> | null,
    extraNames?: ReadonlyArray<string | null | undefined>,
): string {
    for (const loc of locations ?? []) {
        const hit = originalCodeFromName(leafNameOf(loc.relPath));
        if (hit) return hit;
    }
    for (const name of extraNames ?? []) {
        const hit = originalCodeFromName(name);
        if (hit) return hit;
    }
    return workKey;
}
