import { CATEGORY_COVER_FILES, classifyDirCoverName } from './dirCover';
import { resolveWorkIdentity } from '../assistant/lib/match';
import { isVideo } from '../videoExt';

const IMAGE_EXT = ['jpg', 'jpeg', 'png', 'bmp', 'gif', 'svg', 'psd', 'webp'];

function isImageExt(ext: string): boolean {
    return ext ? IMAGE_EXT.includes(ext.toLowerCase()) : false;
}

function getExt(filename: string): string {
    const i = filename.lastIndexOf('.');
    return i === -1 ? '' : filename.substring(i + 1);
}

function getFilename(filename: string): string {
    const i = filename.lastIndexOf('.');
    return i === -1 ? filename : filename.substring(0, i);
}

/**
 * 纯函数：判断一个文件夹是否应收敛为单一作品 (`work`)，以及选用哪张封面图。
 * 规则：
 * 1. 存在任何子目录 → 返回 null（保持 folder）。
 * 2. 必须至少有 1 个视频（photo-only 目录不收敛）。
 * 3. `avatar.*` 永远不作为作品封面。
 * 4. 封面优先级：`<dirName>.*` > 首个非保留图片 > `cover.*`。
 * 5. 多视频目录且封面不是 `<dirName>.*` 时，所有视频必须解析为同一个 confident workKey。
 */
export function evaluateWorkDir(
    dirName: string,
    fileNames: string[],
    hasSubdir: boolean,
): { coverFile: string; otherFiles: string[] } | null {
    if (hasSubdir) return null;

    const videos: string[] = [];
    const nonReservedImages: string[] = [];
    const categoryCovers: string[] = [];

    for (const file of fileNames) {
        const role = classifyDirCoverName(file);
        if (role === 'person') continue;
        if (role === 'category') {
            categoryCovers.push(file);
            continue;
        }
        const ext = getExt(file);
        if (isVideo(ext)) {
            videos.push(file);
        } else if (isImageExt(ext)) {
            nonReservedImages.push(file);
        }
    }

    if (videos.length === 0) return null;

    const dirNameLower = dirName.toLowerCase();
    const dirNameMatch = nonReservedImages.find(f => getFilename(f).toLowerCase() === dirNameLower);
    const firstNonReserved = nonReservedImages[0];
    const categoryCover = CATEGORY_COVER_FILES
        .map(c => categoryCovers.find(f => f.toLowerCase() === c))
        .find(Boolean);

    const chosenCover = dirNameMatch ?? firstNonReserved ?? categoryCover;
    if (!chosenCover) return null;

    if (videos.length > 1 && !dirNameMatch) {
        const identities = videos.map(v => resolveWorkIdentity(getFilename(v)));
        if (identities.some(id => !id.confident)) return null;
        const keys = new Set(identities.map(id => id.workKey));
        if (keys.size !== 1) return null;
    }

    const otherFiles = fileNames.filter(
        f => f !== chosenCover && classifyDirCoverName(f) !== 'person',
    );
    return { coverFile: chosenCover, otherFiles };
}

/**
 * 判断条目是否为作品（新模型 `type === 'work'`，或旧缓存遗留 `type === 'image'` 且带非空 `files`）。
 */
export function isWorkEntry(item: { type: string; files?: unknown[] }): boolean {
    if (item.type === 'work') return true;
    return item.type === 'image' && Array.isArray(item.files) && item.files.length > 0;
}
