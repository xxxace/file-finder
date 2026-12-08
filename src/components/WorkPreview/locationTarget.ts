import type { WorkLocationRow } from '../../../shared/contracts';

export interface LocateInFilesTarget {
    path: string;
    focusKey: string;
}

/** 从作品位置记录提取所在父目录与文件页定位键 */
export function resolveLocationTarget(loc: WorkLocationRow): LocateInFilesTarget {
    const norm = loc.path.replace(/\\/g, '/').replace(/\/+$/, '');
    const cut = norm.lastIndexOf('/');
    let parentDir = cut > 0 ? norm.slice(0, cut) : norm;
    if (/^[A-Za-z]:$/.test(parentDir)) parentDir += '/';
    return { path: parentDir, focusKey: norm };
}
