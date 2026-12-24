import path from 'node:path';
import * as fs from 'node:fs';
import * as fsasync from 'node:fs/promises';
import dayjs from 'dayjs';
import crypto from 'node:crypto';
import { imageRenditions, videoRenditions } from '../../utils/thumbnail';
import {
    hasBin, putBin, thumbNameOf, previewNameOf,
} from '../../utils/binStore';
import {
    findDriveByLetter, splitPath, toAnchorPath, toFullPath,
} from '../../utils/driveIdentity';
import { createKeyedQueue } from '../../utils/fileAtomic';
import {
    DIR_COVER_FILES,
    classifyDirCoverName,
    isDirCover,
} from './dirCover';
import { evaluateWorkDir } from './folderClassify';
import {
    CACHE_VERSION, findCache, insertCache, loadMeta, loadSubtreeBytes, removeCache, updateCacheDataQuiet,
} from '../repos/cacheRepo';
import { isVideo } from '../videoExt';
import type {
    FileInfo,
    FileInfoFiles,
    FileKind,
    FolderRole,
    OpenMode,
    SearchCache,
    WiredBase,
    WiredFileInfo,
} from '../../../shared/contracts';

export { evaluateWorkDir };

export interface ReadFolderOptions {
    /**
     * true = 图片/视频/作品封面不在扫描里现出，只写 `rendition:'pending'` 交给后台补图队列。
     * 只给 `/openFolder` 的交互路径用；兼容/异常路径保持默认 false（同步出图）。
     * ⚠️ 文件夹自己的脸（`makeDirCover`）不受它影响：补封面/补头像扫描靠 folder 条目的 `sig`
     *    判"有没有脸"，那些必须照旧同步生成，否则会被误报成缺封面。
     */
    lazyRenditions?: boolean;
    /**
     * 增量复核：上一轮会话记录的第一层子目录 mtimeMs（键为小写子目录名）。
     * 跳过以目录 mtime 未变为前提 ⇒ 只识别增删改名，不识别已有文件原地覆盖；显式 F5 / `deep` 不传。
     */
    prevSubDirMtimes?: Map<string, number>;
    /** 增量复核：上一轮会话记录的第一层目录封面文件名（键为小写子目录名） */
    prevDirCoverNames?: Map<string, string>;
    /** 输出本轮收集的第一层子目录 mtimeMs */
    outSubDirMtimes?: Map<string, number>;
    /** 输出本轮收集的第一层目录封面文件名 */
    outDirCoverNames?: Map<string, string>;
    /** true = 显式刷新（如 F5），失败过的媒体重新排入抽帧；false = 未改动文件保持 failed，避免切回反复重试坏片 */
    retryFailed?: boolean;
}

const IMAGE_EXT = ['jpg', 'jpeg', 'png', 'bmp', 'gif', 'svg', 'psd', 'webp'];
export const excludedFiles = ['System Volume Information', '$RECYCLE.BIN', 'Config.Msi', 'found.000', 'found.001'];

export function isImage(ext: string): boolean {
    return ext ? IMAGE_EXT.includes(ext.toLowerCase()) : false;
}

export function getExt(filename: string): string {
    const i = filename.lastIndexOf('.');
    return i === -1 ? '' : filename.substring(i + 1);
}

export function getFilename(filename: string): string {
    const i = filename.lastIndexOf('.');
    return i === -1 ? filename : filename.substring(0, i);
}

/** 仅用于非目录条目，是否目录由调用方 `stat.isDirectory()` 决定。 */
export function getFileType(ext = ''): FileKind {
    if (isVideo(ext)) return 'video';
    if (isImage(ext)) return 'image';
    return 'file';
}

/** 盘内路径拼接：父路径为空（盘根）时不拼前导斜杠。 */
export function joinRel(parent: string, name: string): string {
    return parent ? `${parent}/${name}` : name;
}

/**
 * 统一封面出口：图片/视频同一次解码出缩略图与预览大图两张。
 * 让出一次事件循环让同 tick 的 putBin 合批落盘，再等本条的落盘结果：
 * 任一写入失败都返回空串 —— 调用方与缓存文档不得记下没有图片的签名。
 */
export async function makeRenditions(filepath: string, ext: string): Promise<string> {
    let r: { thumb: Buffer | null; preview: Buffer | null } = { thumb: null, preview: null };

    if (isVideo(ext)) {
        r = await videoRenditions(filepath);
    } else if (isImage(ext)) {
        r = await imageRenditions(filepath);
    }

    // sig 锚在缩略图字节 sha1：保证 t- 与 p- 共用同指纹且与历史出库迁移兼容
    const anchor = r.thumb ?? r.preview;
    if (!anchor) return '';

    const sig = crypto.createHash('sha1').update(anchor).digest('hex');
    const writes: Promise<void>[] = [];
    if (r.thumb) writes.push(putBin(thumbNameOf(sig)!, r.thumb));
    if (r.preview) writes.push(putBin(previewNameOf(sig)!, r.preview));
    // 立即挂上结果处理，避免微任务里先拒绝、到 await 前被判 unhandled rejection
    const settled = writes.length > 0 ? Promise.allSettled(writes) : null;

    // nativeImage 解码是同步的，每张让出一次防窗口卡顿并让 libuv 线程池并行跑 IO
    await new Promise(resolve => setImmediate(resolve));

    if (settled) {
        const results = await settled;
        const failed = results.find((res): res is PromiseRejectedResult => res.status === 'rejected');
        if (failed) {
            console.error('[folderCache] 缩略图/预览图落盘失败（本条不记 sig）:', sig, failed.reason);
            return '';
        }
    }

    return sig;
}

/** 目录自己的脸的缩略图（avatar.jpg / cover.jpg 等固定文件名）。 */
export async function makeDirCover(
    dirPath: string,
    _serial: string,
    dirRel: string,
    prev: Map<string, FileInfo> | undefined,
): Promise<{ sig: string; mtime: number; bytes: number; role: FolderRole; fileName: string } | null> {
    for (const name of DIR_COVER_FILES) {
        const filepath = `${dirPath}/${name}`;
        let stat: fs.Stats;
        try {
            stat = await fsasync.stat(filepath);
        } catch {
            continue;
        }
        const role: FolderRole = classifyDirCoverName(name) ?? 'category';
        const hit = prev?.get(dirRel);
        if (hit?.sig && hit.srcMtime === stat.mtimeMs && hit.srcBytes === stat.size
            && hasBin(previewNameOf(hit.sig))) {
            return { sig: hit.sig, mtime: stat.mtimeMs, bytes: stat.size, role, fileName: name };
        }
        const sig = await makeRenditions(filepath, getExt(name));
        if (sig) return { sig, mtime: stat.mtimeMs, bytes: stat.size, role, fileName: name };
    }
    return null;
}

function childSegmentOf(item: FileInfo, storeDir: string): string | null {
    if (item.dir === storeDir) {
        return item.type === 'folder' ? diskNameOf(item).toLowerCase() : null;
    }
    const prefix = storeDir ? `${storeDir}/` : '';
    if (prefix && !item.dir.startsWith(prefix)) return null;
    const rest = item.dir.slice(prefix.length);
    if (!rest || rest.includes('/')) return null;
    return rest.toLowerCase();
}

function cloneFileInfo(item: FileInfo): FileInfo {
    return {
        ...item,
        ...(item.files ? { files: item.files.map((f) => ({ ...f })) } : {}),
    };
}

/**
 * 扫一层目录。mode === 'cover' 时子目录会被收敛成"一张封面 + 文件清单"。
 * ⚠️ 读目录失败绝不能 return []，否则会被当空目录写进缓存覆盖真实数据。
 */
export async function readFolder(
    diskDir: string,
    mode: string,
    serial: string,
    storeDir: string,
    prev?: FileInfo[],
    opts: ReadFolderOptions = {},
): Promise<FileInfo[]> {
    let files: string[];
    try {
        files = await fsasync.readdir(diskDir);
    } catch (e) {
        console.error('[readFolder] 读取目录失败:', diskDir, e);
        const code = (e as NodeJS.ErrnoException)?.code ?? 'UNKNOWN';
        const err = Object.assign(new Error(`读不到这个文件夹（${code}）`), { code, kind: 'unreadable' }) as Error & { kind?: string; code?: string };
        throw err;
    }

    const folder: FileInfo[] = [];

    const prevAt = new Map<string, FileInfo>();
    const prevByTopChild = new Map<string, FileInfo[]>();
    if (prev) {
        for (const it of prev) {
            prevAt.set(joinRel(it.dir, diskNameOf(it)), it);
            const seg = childSegmentOf(it, storeDir);
            if (seg) {
                const list = prevByTopChild.get(seg);
                if (list) list.push(it);
                else prevByTopChild.set(seg, [it]);
            }
        }
    }

    for (const file of files) {
        if (file.startsWith('.') || excludedFiles.includes(file)) continue;
        const filepath = `${diskDir}/${file}`;

        try {
            const stat = await fsasync.stat(filepath);

            if (stat.isDirectory()) {
                // 轻量增量捷径：子目录 mtime 未变 ⇒ 跳过 readdir/stat，复用上次收敛/封面结果。
                // ⚠️ 目录 mtime 不反映已有文件原地覆盖；F5 / deep 核对不传 prev 映射，走完整扫描。
                const lower = file.toLowerCase();
                opts.outSubDirMtimes?.set(lower, stat.mtimeMs);
                const prevMtime = opts.prevSubDirMtimes?.get(lower);
                const cachedGroup = prevMtime !== undefined && prevMtime === stat.mtimeMs
                    ? prevByTopChild.get(lower)
                    : undefined;

                if (cachedGroup && cachedGroup.length === 1) {
                    const only = cachedGroup[0];
                    if (mode === 'cover' && only.type === 'work' && only.dir === joinRel(storeDir, file)) {
                        const coverStat = await fsasync.stat(`${filepath}/${diskNameOf(only)}`).catch(() => null);
                        const coverMatch = Boolean(
                            coverStat && coverStat.mtimeMs === only.srcMtime && coverStat.size === only.srcBytes,
                        );
                        const renditionOk = only.sig
                            ? hasBin(previewNameOf(only.sig))
                            : (only.rendition === 'pending' || (!opts.retryFailed && only.rendition === 'failed'));
                        if (coverMatch && renditionOk) {
                            folder.push(cloneFileInfo(only));
                            continue;
                        }
                    } else if (only.type === 'folder' && only.dir === storeDir && diskNameOf(only) === file) {
                        const covName = opts.prevDirCoverNames?.get(lower);
                        if (only.sig && covName) {
                            const covStat = await fsasync.stat(`${filepath}/${covName}`).catch(() => null);
                            if (covStat && covStat.mtimeMs === only.srcMtime && covStat.size === only.srcBytes
                                && hasBin(previewNameOf(only.sig))) {
                                opts.outDirCoverNames?.set(lower, covName);
                                folder.push(cloneFileInfo(only));
                                continue;
                            }
                        } else if (!only.sig && !covName) {
                            folder.push(cloneFileInfo(only));
                            continue;
                        }
                    }
                }
            }

            if (mode === 'cover' && stat.isDirectory()) {
                const converged = await handleCover(filepath, serial, joinRel(storeDir, file), prevAt, opts);
                if (converged) {
                    folder.push(...converged);
                    continue;
                }
            }

            if (mode === 'cover' && isDirCover(file)) continue;

            const ext = getExt(file);
            const info: FileInfo = {
                dir: storeDir,
                name: getFilename(file),
                isDirectory: stat.isDirectory(),
                ext,
                type: stat.isDirectory() ? 'folder' : getFileType(ext),
                // ⚠️ 目录 size 在存储态留 0，只在唯一出口 wire() 补子树总量，避免双算
                size: stat.size,
            };

            if (info.type === 'folder') {
                const avatar = await makeDirCover(filepath, serial, joinRel(storeDir, file), prevAt);
                if (avatar) {
                    info.sig = avatar.sig;
                    info.srcMtime = avatar.mtime;
                    info.srcBytes = avatar.bytes;
                    info.folderRole = avatar.role;
                    opts.outDirCoverNames?.set(file.toLowerCase(), avatar.fileName);
                }
            } else if (info.type === 'image' || info.type === 'video') {
                const hit = prevAt.get(joinRel(storeDir, file));
                const metaSame = Boolean(
                    hit && hit.srcMtime === stat.mtimeMs && (hit.srcBytes ?? hit.size) === stat.size,
                );
                const reused = metaSame && hit?.sig && hasBin(previewNameOf(hit.sig)) ? hit : null;
                if (reused) {
                    info.sig = reused.sig;
                } else if (metaSame && !opts.retryFailed && hit?.rendition === 'failed') {
                    info.rendition = 'failed';
                } else if (opts.lazyRenditions) {
                    info.rendition = 'pending';
                } else {
                    const sig = await makeRenditions(filepath, ext);
                    if (sig) info.sig = sig;
                }
                info.srcMtime = stat.mtimeMs;
                info.srcBytes = stat.size;
            }

            folder.push(info);
        } catch (e) {
            console.log('[readFolder] 跳过无法读取的项:', filepath, e);
        }
    }

    return folder;
}

/** 把纯作品子目录收敛成单个 work 条目。 */
export async function handleCover(
    diskDir: string,
    _serial: string,
    storeDir: string,
    prev: Map<string, FileInfo> | undefined,
    opts: ReadFolderOptions = {},
): Promise<FileInfo[] | null> {
    let filenames: string[];
    try {
        filenames = await fsasync.readdir(diskDir);
    } catch (e) {
        console.error('[handleCover] 读取目录失败:', diskDir, e);
        return null;
    }

    const fileNames: string[] = [];
    const statMap = new Map<string, fs.Stats>();
    for (const name of filenames) {
        if (name.startsWith('.') || excludedFiles.includes(name)) continue;
        try {
            const st = await fsasync.stat(`${diskDir}/${name}`);
            if (st.isDirectory()) {
                return null;
            }
            fileNames.push(name);
            statMap.set(name, st);
        } catch {
            continue;
        }
    }

    const dirName = path.basename(diskDir);
    const evaluated = evaluateWorkDir(dirName, fileNames, false);
    if (!evaluated) return null;

    const file = evaluated.coverFile;
    const stat = statMap.get(file);
    if (!stat) return [];

    let size = 0;
    const files: FileInfoFiles[] = [];
    for (const other of evaluated.otherFiles) {
        const st = statMap.get(other);
        if (!st) continue;
        size += st.size;
        files.push({ name: other, size: st.size });
    }

    const filepath = `${diskDir}/${file}`;
    const ext = getExt(file);
    const info: FileInfo = {
        dir: storeDir,
        name: getFilename(file),
        isDirectory: false,
        ext,
        files,
        size: size + stat.size,
        type: 'work',
    };

    // ⚠️ 复用闸门比较源文件大小 srcBytes，不比整组 size
    const hit = prev?.get(joinRel(storeDir, file));
    const metaSame = Boolean(hit && hit.srcMtime === stat.mtimeMs && hit.srcBytes === stat.size);
    const reused = metaSame && hit?.sig && hasBin(previewNameOf(hit.sig)) ? hit : null;
    if (reused) {
        info.sig = reused.sig;
    } else if (metaSame && !opts.retryFailed && hit?.rendition === 'failed') {
        info.rendition = 'failed';
    } else if (opts.lazyRenditions) {
        info.rendition = 'pending';
    } else {
        const sig = await makeRenditions(filepath, ext);
        if (sig) info.sig = sig;
    }
    info.srcMtime = stat.mtimeMs;
    info.srcBytes = stat.size;

    return [info];
}

export function pickFileInfo(raw: FileInfo): WiredBase {
    const out: WiredBase = {
        dir: raw.dir,
        name: raw.name,
        isDirectory: raw.isDirectory,
        ext: raw.ext,
        files: raw.files?.map(f => ({ name: f.name, size: f.size })),
        type: raw.type,
        size: raw.size,
    };
    if (raw.folderRole) out.folderRole = raw.folderRole;
    return out;
}

/** 条目在磁盘上的真实段名（带点目录名也拼 `.ext`）。 */
export const diskNameOf = (item: FileInfo): string => (item.ext ? `${item.name}.${item.ext}` : item.name);

/** `loadSubtreeBytes` 的降级包装：缓存库不可用时返回空表。 */
export async function safeSubtreeBytes(serial: string, relPath: string): Promise<Map<string, number>> {
    if (!serial) return new Map();
    try {
        return await loadSubtreeBytes(serial, relPath);
    } catch (e) {
        console.log('[wire] 目录大小聚合跳过（缓存库不可用，size 保持原值）:', e);
        return new Map();
    }
}

/**
 * 下发的唯一出口：构造新对象、补齐目录子树 size 与 `thumb` / `preview` / `previewReady`。
 * ⚠️ 绝不原地改 `items[i].size`。
 */
export async function wire(items: FileInfo[], serial = '', relPath = '', live = true): Promise<WiredFileInfo[]> {
    const subBytes = items.some(it => it.type === 'folder')
        ? await safeSubtreeBytes(serial, relPath)
        : new Map<string, number>();
    const sized = subBytes.size
        ? items.map(it => (it.type === 'folder'
            ? { ...it, size: subBytes.get(diskNameOf(it)) ?? it.size }
            : it))
        : items;

    return sized.map(item => {
        const base = pickFileInfo(item);
        const name = thumbNameOf(item.sig);
        const exists = hasBin(name);
        const previewName = previewNameOf(item.sig);
        return {
            ...base,
            thumb: exists ? name : undefined,
            preview: (hasBin(previewName) || (live && (item.type === 'image' || item.type === 'work'))) ? previewName : undefined,
            previewReady: hasBin(previewName),
            ...(item.rendition === 'pending' ? { thumbPending: true } : {}),
        };
    });
}

/** 存储态 → 下发态：把 dir 从盘内相对路径补回当前盘符的完整路径。 */
export async function toWire(items: FileInfo[], drive: string, serial: string, relPath: string): Promise<WiredFileInfo[]> {
    return (await wire(items, serial, relPath)).map(item => ({ ...item, dir: toFullPath(drive, item.dir) }));
}

/** 存储态 → 只读下发态（`#serial/relPath` 锚点）。 */
export async function toAnchor(items: FileInfo[], serial: string, relPath: string): Promise<WiredFileInfo[]> {
    return (await wire(items, serial, relPath, false))
        .map(item => ({ ...item, dir: toAnchorPath(serial, item.dir) }));
}

const cacheWriteQueue = createKeyedQueue();

/** 同主键 `(serial, relPath.toLowerCase(), mode)` 串行写入队列，保证删旧+插新原子性。 */
export function queueCacheWrite<T>(serial: string, relPath: string, mode: OpenMode, task: () => Promise<T>): Promise<T> {
    const key = `${serial}\u0000${relPath.toLowerCase()}\u0000${mode}`;
    return cacheWriteQueue(key, task);
}

/** 清除已在磁盘上物理删除的目录（及其子目录）缓存，覆盖 cover/folder 两模式。 */
export async function evictDeletedCache(serial: string, relPath: string): Promise<void> {
    const norm = relPath.toLowerCase();
    const metas = await loadMeta({
        serial,
        ...(relPath ? { relPrefix: relPath } : {}),
    });
    const targets = metas.filter(m => {
        if (m.serial !== serial) return false;
        const mNorm = m.relPath.toLowerCase();
        return mNorm === norm || mNorm.startsWith(norm + '/');
    });

    for (const t of targets) {
        await queueCacheWrite(t.serial, t.relPath, t.mode, async () => {
            await removeCache(t.serial, t.relPath, t.mode);
        });
    }
}

/** 校验已命中缓存的目录在物理磁盘上是否仍存在，不存在或大小写变更则清缓存并抛 notFound/offline。 */
export async function verifyAndEvictIfDeleted(drive: string, serial: string, relPath: string): Promise<void> {
    if (!relPath) return;
    const fullPath = toFullPath(drive, relPath);
    try {
        const stat = await fsasync.stat(fullPath);
        if (!stat.isDirectory()) {
            throw Object.assign(new Error(`路径已不是文件夹: ${fullPath}`), { code: 'ENOTDIR' });
        }
        const real = await fsasync.realpath(fullPath);
        const parts = splitPath(real);
        if (parts && parts.drive.toUpperCase() === drive.toUpperCase()) {
            const normRel = relPath.replace(/\/+$/, '');
            const normRealRel = parts.relPath.replace(/\/+$/, '');
            if (normRealRel.toLowerCase() === normRel.toLowerCase() && normRealRel !== normRel) {
                await evictDeletedCache(serial, relPath);
                const err = new Error(`文件夹名称大小写已变更: ${relPath} -> ${parts.relPath}`) as Error & { kind?: string };
                err.kind = 'notFound';
                throw err;
            }
        }
    } catch (e: any) {
        if (e?.code === 'ENOENT' || e?.code === 'ENOTDIR' || String(e?.message).includes('ENOENT')) {
            const diskNow = await findDriveByLetter(drive);
            if (diskNow?.serial !== serial) {
                const err = new Error(`盘 ${drive}: 现在不在`) as Error & { kind?: string };
                err.kind = 'offline';
                throw err;
            }
            await evictDeletedCache(serial, relPath);
            const err = new Error(`文件夹已不存在（${e?.code || 'ENOENT'}）`) as Error & { kind?: string };
            err.kind = 'notFound';
            throw err;
        }
        throw e;
    }
}

export async function readFolderChecked(
    drive: string,
    serial: string,
    relPath: string,
    mode: OpenMode,
    prevData?: FileInfo[],
    opts: ReadFolderOptions = {},
): Promise<FileInfo[]> {
    try {
        return await readFolder(toFullPath(drive, relPath), mode, serial, relPath, prevData, opts);
    } catch (e: any) {
        if (relPath && (e?.code === 'ENOENT' || e?.code === 'ENOTDIR' || String(e?.message).includes('ENOENT'))) {
            const diskNow = await findDriveByLetter(drive);
            if (diskNow?.serial === serial) {
                await evictDeletedCache(serial, relPath);
                const notFoundErr = new Error(`文件夹已不存在（ENOENT）`) as Error & { kind?: string };
                notFoundErr.kind = 'notFound';
                throw notFoundErr;
            }
        }
        throw e;
    }
}

/** 唯一写缓存入口：读旧对账 → 读盘扫描 → 队列内先删后插。 */
export async function scanAndCache(
    serial: string,
    drive: string,
    relPath: string,
    mode: OpenMode,
    opts: ReadFolderOptions = {},
): Promise<SearchCache> {
    const fullPath = toFullPath(drive, relPath);
    let canonicalRelPath = relPath;
    if (relPath) {
        try {
            const real = await fsasync.realpath(fullPath);
            const realParts = splitPath(real);
            if (realParts && realParts.drive.toUpperCase() === drive.toUpperCase()) {
                const normReq = relPath.replace(/\/+$/, '').toLowerCase();
                const normReal = realParts.relPath.replace(/\/+$/, '').toLowerCase();
                if (normReq === normReal) {
                    canonicalRelPath = realParts.relPath.replace(/\/+$/, '');
                }
            }
        } catch {
            // realpath 出错会在下方的 readFolder 中被捕获并走 ENOENT 处理
        }
    }

    const prevDoc = await findCache(serial, canonicalRelPath, mode);
    const data = await readFolderChecked(drive, serial, canonicalRelPath, mode, prevDoc?.data, opts);

    const doc: SearchCache = {
        v: CACHE_VERSION,
        serial,
        relPath: canonicalRelPath,
        mode,
        count: data.length,
        data,
        create_at: dayjs().format('YYYY-MM-DD HH:mm:ss'),
        dirMtime: await fsasync.stat(fullPath).then(s => s.mtimeMs, () => undefined),
    };

    if (canonicalRelPath.toLowerCase() === relPath.toLowerCase() && canonicalRelPath !== relPath) {
        await removeCache(serial, relPath, mode);
    }

    await queueCacheWrite(serial, canonicalRelPath, mode, async () => {
        await removeCache(serial, canonicalRelPath, mode);
        await insertCache(doc);
    });

    return doc;
}

/**
 * 为刚写入盘上的单张封面立即生成缩略图/大图并静默回填缓存 doc 的 `sig`，
 * 避免父目录含其它待补视频时把整层拖进同步抽帧，也让片库/抓取页当场看到新封面。
 */
export async function refreshSingleCoverRendition(
    serial: string,
    targetDir: string,
    coverWriteRel: string,
    absPath: string,
): Promise<boolean> {
    const sig = await makeRenditions(absPath, getExt(absPath));
    if (!sig) return false;

    const norm = (p: string) => p.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').toLowerCase();
    const coverNorm = coverWriteRel.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    const cut = coverNorm.lastIndexOf('/');
    const coverDirNorm = cut === -1 ? '' : coverNorm.slice(0, cut).toLowerCase();
    const coverFileLower = (cut === -1 ? coverNorm : coverNorm.slice(cut + 1)).toLowerCase();

    let updated = false;
    await queueCacheWrite(serial, targetDir, 'cover', async () => {
        const doc = await findCache(serial, targetDir, 'cover');
        if (!doc?.data?.length) return;
        const hit = doc.data.find((it) => {
            if (it.type !== 'work' && it.type !== 'image') return false;
            const itemDir = norm(it.dir || doc.relPath || '');
            return itemDir === coverDirNorm && diskNameOf(it).toLowerCase() === coverFileLower;
        });
        if (!hit) return;
        hit.sig = sig;
        delete hit.rendition;
        await updateCacheDataQuiet(serial, targetDir, 'cover', doc.data);
        updated = true;
    });
    return updated;
}

/**
 * 已有缓存层的条目源文件/封面是否在盘上变了。
 * ⚠️ 覆盖同名文件不改父目录 mtime，只看目录 mtime 会把就地换封面/改文件永远判成"没变"；
 *    逐条 stat 才能让刷新、更新读取真正读到新文件（媒体/work/folder 比 srcMtime+srcBytes，
 *    普通 file 条目缓存里只有 size ⇒ 比 size）。
 */
export async function layerSourceChanged(drive: string, items: FileInfo[]): Promise<boolean> {
    for (const it of items) {
        if (it.type === 'folder') {
            // 没有封面的目录：目录 mtime 未变 ⇒ 不可能新增封面文件，无须逐个探测（4 次失败 stat）
            if (!it.sig) continue;
            const folderFull = toFullPath(drive, joinRel(it.dir, diskNameOf(it)));
            let found = false;
            for (const name of DIR_COVER_FILES) {
                const st = await fsasync.stat(`${folderFull}/${name}`).catch(() => null);
                if (!st) continue;
                found = true;
                if (it.srcMtime !== st.mtimeMs || it.srcBytes !== st.size) return true;
                break;
            }
            if (!found) return true;
            continue;
        }
        const sourceFull = `${toFullPath(drive, it.dir)}/${diskNameOf(it)}`;
        const st = await fsasync.stat(sourceFull).catch(() => null);
        if (!st) return true;
        if (it.srcMtime !== undefined && it.srcBytes !== undefined) {
            if (it.srcMtime !== st.mtimeMs || it.srcBytes !== st.size) return true;
        } else if (it.type === 'file') {
            // 普通文件（nfo/txt 等）在缓存里只有 size、没有 srcMtime ⇒ 只比大小，不能按"无源信息"恒判变了
            if (it.size !== st.size) return true;
        } else {
            return true;
        }
    }
    return false;
}

/**
 * 平铺视图 F5 / 显式重读：把子树内已缓存文档按盘上实况核对一遍，有变的才重扫。
 * 平铺把多份文档合成一屏，单重读根层覆盖不到子层里被就地覆盖的封面/文件。
 */
export async function refreshCachedSubtree(
    serial: string,
    drive: string,
    baseRel: string,
    mode: OpenMode,
): Promise<number> {
    const metas = await loadMeta({
        serial,
        ...(baseRel ? { relPrefix: baseRel } : {}),
    });
    const workDirs = new Set<string>();
    const worksDirOf = (relLower: string): boolean => {
        let cur = relLower;
        while (cur) {
            if (workDirs.has(cur)) return true;
            const cut = cur.lastIndexOf('/');
            if (cut === -1) break;
            cur = cur.slice(0, cut);
        }
        return false;
    };
    const sorted = [...metas].sort((a, b) => a.relPath.length - b.relPath.length);
    let rescanned = 0;
    for (const meta of sorted) {
        if (meta.serial !== serial || meta.mode !== mode || (meta.v !== undefined && meta.v !== CACHE_VERSION)) continue;
        const relLower = meta.relPath.toLowerCase().replace(/\/+$/, '');
        if (worksDirOf(relLower)) continue;
        const doc = await findCache(serial, meta.relPath, mode);
        if (!doc) continue;
        for (const it of doc.data) {
            if (it.type !== 'work' || !it.dir) continue;
            const workLower = it.dir.toLowerCase().replace(/\/+$/, '');
            if (workLower && workLower !== relLower) workDirs.add(workLower);
        }
        const st = await fsasync.stat(toFullPath(drive, meta.relPath)).catch(() => null);
        if (!st || !st.isDirectory()) continue;
        let changed = meta.dirMtime === undefined || meta.dirMtime !== st.mtimeMs;
        if (!changed) changed = await layerSourceChanged(drive, doc.data);
        if (!changed) continue;
        await scanAndCache(serial, drive, meta.relPath, mode, { lazyRenditions: true, retryFailed: true });
        rescanned += 1;
    }
    return rescanned;
}

const fileIdentityKey = (it: FileInfo) => `${it.type}\u0000${it.dir}\u0000${it.name}\u0000${it.ext || ''}`;

function filesEqual(a?: FileInfoFiles[], b?: FileInfoFiles[]): boolean {
    if (a === b) return true;
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
        if (a[i].name !== b[i].name || a[i].size !== b[i].size) return false;
    }
    return true;
}

/** 比较两次目录快照在条目的增删改、大小与封面指纹上是否有实质差异 */
export function haveFileItemsChanged(prev: FileInfo[], next: FileInfo[]): boolean {
    if (prev.length !== next.length) return true;
    const byKey = new Map<string, FileInfo>();
    for (const it of prev) byKey.set(fileIdentityKey(it), it);
    for (const it of next) {
        const old = byKey.get(fileIdentityKey(it));
        if (!old) return true;
        if (old.isDirectory !== it.isDirectory
            || old.size !== it.size
            || old.sig !== it.sig
            || old.rendition !== it.rendition
            || old.folderRole !== it.folderRole
            || old.srcMtime !== it.srcMtime
            || old.srcBytes !== it.srcBytes
            || !filesEqual(old.files, it.files)) {
            return true;
        }
    }
    return false;
}

/** 增量读取期间后台补图队列可能刚好落成新 sig，合并进新列表防倒退回 pending */
export function mergeFreshRenditions(freshItems: FileInfo[], latestItems: FileInfo[]): FileInfo[] {
    if (!latestItems.length) return freshItems;
    const latestByKey = new Map<string, FileInfo>();
    for (const it of latestItems) latestByKey.set(fileIdentityKey(it), it);
    return freshItems.map((it) => {
        if (it.rendition !== 'pending') return it;
        const latest = latestByKey.get(fileIdentityKey(it));
        if (!latest || latest.srcMtime !== it.srcMtime || latest.srcBytes !== it.srcBytes) return it;
        if (latest.sig && hasBin(previewNameOf(latest.sig))) {
            const copy = cloneFileInfo(it);
            copy.sig = latest.sig;
            delete copy.rendition;
            return copy;
        }
        if (latest.rendition === 'failed') {
            const copy = cloneFileInfo(it);
            copy.rendition = 'failed';
            return copy;
        }
        return it;
    });
}
