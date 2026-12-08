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
    /** 提示胶囊的标题（'预览' / '片库'） */
    scope: string;
    notify: (type: 'info', title: string, message: string) => void;
    /** 跳转前收起自己这一层（离线时不执行） */
    beforeNavigate?: () => void;
    navigate: (target: LocateInFilesTarget) => void;
}

/**
 * 「位置行 → 文件页定位」的唯一实现。
 *
 * 判据：片库网格 / 演员主页 / 文件页三处浮层做的是同一件事——盘不在线就提示，
 * 在线就收起本层并带 `path` + `focusKey` 跳过去。之前三处各写一遍，
 * 连"不在线"的文案都有三种说法；改判据或改文案要改三处、且必然漏一处。
 *
 * 差异只有三项（提示标题 / 先收哪层 / 怎么跳），由调用方传参；判定与文案只在这里改。
 */
export function locateInFiles(loc: WorkLocationRow, options: LocateInFilesOptions): void {
    if (!loc.online) {
        options.notify('info', options.scope, `所在磁盘当前不在线，无法在文件页定位：${loc.path}`);
        return;
    }
    const target = resolveLocationTarget(loc);
    options.beforeNavigate?.();
    options.navigate(target);
}
