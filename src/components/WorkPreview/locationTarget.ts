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

export interface LocateInFilesOptions {
    /** 跳转前收起自己这一层 */
    beforeNavigate?: () => void;
    navigate: (target: LocateInFilesTarget) => void;
}

/**
 * 「位置行 → 文件页定位」的唯一实现：只做地址换算，**不判盘在不在线**。
 *
 * ⚠️ 离线时 `loc.path` 本身已是只读锚点（`#序列号/盘内路径`），而文件页就是对锚点
 * 读缓存（零读盘）并自带「只读视图 / 这一层没缓存过」横幅；盘插回来之后
 * `openHistory` 的 `resolveLivePath` 会当场把它升成实时路径。
 * 这里再加一道"不在线就拒绝"的守卫，等于把目的页已经支持的场景挡死。
 *
 * 差异只剩两项（先收哪层 / 怎么跳），由调用方传参。
 */
export function locateInFiles(loc: WorkLocationRow, options: LocateInFilesOptions): void {
    const target = resolveLocationTarget(loc);
    options.beforeNavigate?.();
    options.navigate(target);
}
