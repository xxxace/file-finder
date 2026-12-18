import type http from 'node:http';
import * as fsasync from 'node:fs/promises';
import config from '../../config';
import { findDriveByLetter, parseAnchor, splitPath, toFullPath } from '../../utils/driveIdentity';
import { renameCacheEntries } from '../repos/cacheRepo';
import { reconcileItemSnapshots } from '../repos/playlistStore';
import { GENERIC_COVER_NAMES, isDirCover } from '../services/dirCover';
import { excludedFiles, getExt, getFilename, joinRel } from '../services/folderCache';
import { isVideo } from '../videoExt';
import type { ReqLike, RouteDeps, RouteEntry } from './types';

const ILLEGAL_FILENAME_RE = /[<>:"/\\|?*\x00-\x1f]/;
const GENERIC_COVER_STEMS = new Set(GENERIC_COVER_NAMES);
const BUNDLE_SEP_RE = /^[-_. \[(]/;

function replaceStemWithFolder(stem: string, oldFolderName: string, newFolderName: string): string | null {
    const stemLower = stem.toLowerCase();
    const oldLower = oldFolderName.toLowerCase();
    if (stemLower === oldLower) return newFolderName;
    if (stemLower.startsWith(oldLower)) {
        const rest = stem.slice(oldFolderName.length);
        if (BUNDLE_SEP_RE.test(rest)) return `${newFolderName}${rest}`;
    }
    return null;
}

/**
 * 规划合体文件夹内部文件的联动重命名（只改匹配旧目录名或唯一非封面文件，绝不把多集视频改成同名），
 * 并预先校验目标目录下是否存在任何同名冲突。
 */
async function planBundleInnerRenames(
    dirPath: string,
    oldFolderName: string,
    newFolderName: string,
    coverDiskName: string,
): Promise<{ pairs: { oldName: string; newName: string }[]; conflict?: string }> {
    const entries = await fsasync.readdir(dirPath);
    const nonCoverFiles: string[] = [];
    let hasCover = false;

    for (const entry of entries) {
        if (entry.startsWith('.') || excludedFiles.includes(entry) || isDirCover(entry)) continue;
        const st = await fsasync.stat(`${dirPath}/${entry}`).catch(() => null);
        if (!st || st.isDirectory()) continue;
        if (coverDiskName && entry.toLowerCase() === coverDiskName.toLowerCase()) {
            hasCover = true;
        } else {
            nonCoverFiles.push(entry);
        }
    }

    const planned = new Map<string, string>();

    if (hasCover && coverDiskName) {
        const cStem = getFilename(coverDiskName);
        const cExt = getExt(coverDiskName);
        if (!GENERIC_COVER_STEMS.has(cStem.toLowerCase())) {
            const nextStem = replaceStemWithFolder(cStem, oldFolderName, newFolderName);
            if (nextStem) {
                const nextName = cExt ? `${nextStem}.${cExt}` : nextStem;
                if (nextName !== coverDiskName) planned.set(coverDiskName, nextName);
            }
        }
    }

    const videoFiles = nonCoverFiles.filter(f => isVideo(getExt(f)));
    for (const file of nonCoverFiles) {
        const fStem = getFilename(file);
        const fExt = getExt(file);
        let nextStem = replaceStemWithFolder(fStem, oldFolderName, newFolderName);
        if (!nextStem && isVideo(fExt) && videoFiles.length === 1) {
            nextStem = newFolderName;
        }
        if (nextStem) {
            const nextName = fExt ? `${nextStem}.${fExt}` : nextStem;
            if (nextName !== file) planned.set(file, nextName);
        }
    }

    const untouchedLower = new Set<string>();
    for (const entry of entries) {
        if (!planned.has(entry)) untouchedLower.add(entry.toLowerCase());
    }
    const claimedLower = new Set<string>();
    const pairs: { oldName: string; newName: string }[] = [];

    for (const [oldName, newName] of planned.entries()) {
        const targetLower = newName.toLowerCase();
        const isCaseOnly = oldName.toLowerCase() === targetLower;
        if (!isCaseOnly && untouchedLower.has(targetLower)) {
            return { pairs: [], conflict: `目录内已存在「${newName}」，无法同步重命名` };
        }
        if (claimedLower.has(targetLower)) {
            return { pairs: [], conflict: `多个内部文件将重命名为相同的「${newName}」，已中止` };
        }
        claimedLower.add(targetLower);
        pairs.push({ oldName, newName });
    }

    return { pairs };
}

export function createRenameRoutes(deps: RouteDeps): RouteEntry[] {
    const { sendJson } = deps;

    /**
     * 重命名在线盘上的单文件 / 文件夹 / 合体文件目录，并同步更新 `cache_entries` 与 `playlists.json`。
     * 离线 `#serial/...` 锚点及未连接磁盘一律拒绝。
     */
    async function renameItemController(req: ReqLike, res: http.ServerResponse) {
        const body = (req.body ?? {}) as {
            path?: unknown;
            newName?: unknown;
            kind?: unknown;
            syncInner?: unknown;
            coverName?: unknown;
        };
        const rawPath = typeof body.path === 'string' ? body.path.trim() : '';
        const newName = typeof body.newName === 'string' ? body.newName.trim() : '';
        const kind = body.kind === 'bundle' || body.kind === 'folder' ? body.kind : 'file';
        const syncInner = body.syncInner !== false;
        const coverDiskName = typeof body.coverName === 'string' ? body.coverName.trim() : '';

        if (!rawPath) {
            return sendJson(res, { code: 400, error: '缺少目标路径' }, 400);
        }
        if (parseAnchor(rawPath)) {
            return sendJson(res, { code: 400, error: '离线盘条目不可重命名' }, 400);
        }
        if (!newName || newName === '.' || newName === '..' || ILLEGAL_FILENAME_RE.test(newName) || /[ .]$/.test(newName)) {
            return sendJson(res, { code: 400, error: '名称不合法（不能包含 \\ / : * ? " < > | 或以空格/点结尾）' }, 400);
        }

        const parts = splitPath(rawPath);
        if (!parts || !parts.relPath) {
            return sendJson(res, { code: 400, error: '无法重命名磁盘根目录或无效路径' }, 400);
        }

        const disk = await findDriveByLetter(parts.drive);
        if (!disk) {
            return sendJson(res, { code: 400, error: '目标磁盘未连接，无法重命名' }, 400);
        }

        const slashIdx = parts.relPath.lastIndexOf('/');
        const parentRelPath = slashIdx === -1 ? '' : parts.relPath.slice(0, slashIdx);
        const oldDiskName = slashIdx === -1 ? parts.relPath : parts.relPath.slice(slashIdx + 1);
        const newRelPath = joinRel(parentRelPath, newName);

        const oldFullPath = toFullPath(disk.drive, parts.relPath);
        const newFullPath = toFullPath(disk.drive, newRelPath);

        const oldStat = await fsasync.stat(oldFullPath).catch(() => null);
        if (!oldStat) {
            return sendJson(res, { code: 404, error: '原文件或文件夹不存在' }, 404);
        }

        const isDirectory = oldStat.isDirectory();
        if (kind === 'bundle' && !isDirectory) {
            return sendJson(res, { code: 400, error: '合体目标不是有效目录' }, 400);
        }

        const folderChanged = oldDiskName !== newName;
        if (folderChanged && oldFullPath.toLowerCase() !== newFullPath.toLowerCase()) {
            const targetExists = await fsasync.access(newFullPath).then(() => true).catch(() => false);
            if (targetExists) {
                return sendJson(res, { code: 409, error: `「${newName}」已存在` }, 409);
            }
        }

        let innerPairs: { oldName: string; newName: string }[] = [];
        if (kind === 'bundle' && syncInner) {
            const plan = await planBundleInnerRenames(oldFullPath, oldDiskName, newName, coverDiskName);
            if (plan.conflict) {
                return sendJson(res, { code: 409, error: plan.conflict }, 409);
            }
            innerPairs = plan.pairs;
        }

        if (!folderChanged && innerPairs.length === 0) {
            return sendJson(res, {
                code: 200,
                data: {
                    unchanged: true,
                    kind,
                    dir: toFullPath(disk.drive, parentRelPath),
                    name: getFilename(newName),
                    ext: getExt(newName),
                    newName,
                },
            });
        }

        if (folderChanged) {
            await fsasync.rename(oldFullPath, newFullPath);
        }

        const doneInner: { oldName: string; newName: string }[] = [];
        try {
            for (const pair of innerPairs) {
                await fsasync.rename(`${newFullPath}/${pair.oldName}`, `${newFullPath}/${pair.newName}`);
                doneInner.push(pair);
            }
        } catch (err) {
            for (let i = doneInner.length - 1; i >= 0; i--) {
                const p = doneInner[i];
                await fsasync.rename(`${newFullPath}/${p.newName}`, `${newFullPath}/${p.oldName}`).catch(() => undefined);
            }
            if (folderChanged) {
                await fsasync.rename(newFullPath, oldFullPath).catch(() => undefined);
            }
            throw err;
        }

        const innerRenames = new Map<string, string>();
        for (const p of doneInner) {
            innerRenames.set(p.oldName.toLowerCase(), p.newName);
        }

        const parentFullPath = toFullPath(disk.drive, parentRelPath);
        const parentStat = await fsasync.stat(parentFullPath).catch(() => null);
        const postSyncWarnings: string[] = [];

        try {
            await renameCacheEntries({
                serial: disk.serial,
                parentRelPath,
                oldDiskName,
                newDiskName: newName,
                isDirectory,
                parentDirMtime: parentStat?.mtimeMs,
                innerRenames,
            });
        } catch (err) {
            console.error('[rename] 目录缓存同步失败:', err);
            postSyncWarnings.push('目录缓存同步失败，重扫目录即可恢复');
        }

        const parentLower = parentRelPath.toLowerCase();
        const oldDiskLower = oldDiskName.toLowerCase();
        const newStem = getFilename(newName);
        const newExt = getExt(newName);
        const oldChildLower = parts.relPath.toLowerCase();

        try {
            await reconcileItemSnapshots(config.userBasePath, (plItem) => {
                if (plItem.serial.toUpperCase() !== disk.serial.toUpperCase()) {
                    return { changed: false, item: plItem };
                }
                const curDiskName = (plItem.ext ? `${plItem.name}.${plItem.ext}` : plItem.name).toLowerCase();
                if (plItem.relPath.toLowerCase() === parentLower && curDiskName === oldDiskLower) {
                    return {
                        changed: true,
                        item: {
                            ...plItem,
                            name: newStem,
                            ...(newExt ? { ext: newExt } : { ext: undefined }),
                        },
                    };
                }
                if (isDirectory) {
                    const relLower = plItem.relPath.toLowerCase();
                    if (relLower === oldChildLower || relLower.startsWith(`${oldChildLower}/`)) {
                        let nextItem = {
                            ...plItem,
                            relPath: `${newRelPath}${plItem.relPath.slice(parts.relPath.length)}`,
                        };
                        if (relLower === oldChildLower && innerRenames.size > 0) {
                            const coverNew = innerRenames.get(curDiskName);
                            if (coverNew) {
                                const cExt = getExt(coverNew);
                                nextItem = {
                                    ...nextItem,
                                    name: getFilename(coverNew),
                                    ...(cExt ? { ext: cExt } : { ext: undefined }),
                                };
                            }
                            if (Array.isArray(nextItem.files)) {
                                nextItem = {
                                    ...nextItem,
                                    files: nextItem.files.map((f) => {
                                        const fNew = innerRenames.get(f.name.toLowerCase());
                                        return fNew ? { ...f, name: fNew } : f;
                                    }),
                                };
                            }
                        }
                        return { changed: true, item: nextItem };
                    }
                }
                return { changed: false, item: plItem };
            });
        } catch (err) {
            console.error('[rename] 收藏夹快照同步失败:', err);
            postSyncWarnings.push('收藏夹快照同步失败');
        }

        const renamedMapObj: Record<string, string> = {};
        for (const p of doneInner) {
            renamedMapObj[p.oldName] = p.newName;
        }

        return sendJson(res, {
            code: 200,
            data: {
                unchanged: false,
                kind,
                dir: kind === 'bundle' ? newFullPath : parentFullPath,
                name: newStem,
                ext: newExt,
                newName,
                isDirectory,
                innerRenames: renamedMapObj,
                ...(postSyncWarnings.length ? { warning: postSyncWarnings.join('；') } : {}),
            },
        });
    }

    return [['POST', '/renameItem', renameItemController]];
}
