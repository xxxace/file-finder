import dayjs from 'dayjs';
import {
    hasBin, putBinsBatch, binStoreFailed, deleteBinsBatch,
    thumbNameOf, previewNameOf, readBinEntryForBackup,
} from '../../utils/binStore';
import type { BinKey } from '../../utils/binStore';
import {
    FFBAK_VERSION, detectBackupFormat, writeFfbak, readFfbakMetaAndVerify, streamFfbakImages,
} from '../../utils/ffbak';
import type { FfbakImageInput } from '../../utils/ffbak';
import { readRegistry, writeRegistry } from '../../utils/driveIdentity';
import type { DiskRegistry } from '../../utils/driveIdentity';
import {
    BEFORE_RESTORE_PATH, CACHE_DB_PATH, CACHE_VERSION,
    collectReferencedSigsFromCache, exportAllCacheDocs, findCache,
    insertCache, removeCache, replaceAllCacheDocs, restoreCacheFromSnapshot, snapshotCacheTo,
    withCacheRestoreGate,
} from '../repos/cacheRepo';
import { BEFORE_RESTORE_LIBRARY_PATH, snapshotLibraryTo } from '../repos/libraryDb';
import {
    collectActorAvatarCandidateSigs,
    collectActorAvatarSigs,
    exportLibrarySnapshot,
    mergeLibrarySnapshot,
    type LibraryBackupSnapshot,
} from '../repos/libraryRepo';
import { loadPlaylists, mergePlaylists } from '../repos/playlistStore';
import type { Playlist } from '../repos/playlistStore';
import { exportActiveHits, mergeHits } from '../assistant/stores/hits';
import type { HitRecord } from '../assistant/stores/hits';
import { loadRules, mergeRules } from '../assistant/stores/rules';
import type { SiteRule } from '../assistant/stores/rules';
import { queueCacheWrite } from './folderCache';
import type { AuxiliaryMergeError, SearchCache } from '../../../shared/contracts';
import {
    currentDataExclusiveOp,
    dataExclusiveLabel,
    endDataExclusive,
    jobConflictError,
    listActiveJobs,
    tryBeginDataExclusive,
} from '../assistant/stores/jobs';

const BIN_IMPORT_BATCH_SIZE = 80;

export type ImportPhase = 'idle' | 'reading' | 'cache' | 'images' | 'library' | 'done' | 'error';

export interface ImportProgress {
    active: boolean;
    phase: ImportPhase;
    /** 当前阶段已处理数（`images` 阶段 = 已读过的帧数，不是新增数） */
    done: number;
    total: number;
    message?: string;
}

let importProgress: ImportProgress = { active: false, phase: 'idle', done: 0, total: 0 };

export function getImportProgress(): ImportProgress {
    return { ...importProgress };
}

function setImportProgress(patch: Partial<ImportProgress>): void {
    importProgress = { ...importProgress, ...patch };
}

function assertCanStartImport(op: 'restore' | 'merge'): void {
    if (importProgress.active) {
        throw jobConflictError('已经有一份备份正在导入，等它结束再试（进度见备份面板）');
    }
    const exclusive = currentDataExclusiveOp();
    if (exclusive) {
        if (exclusive === 'restore' || exclusive === 'merge') {
            throw jobConflictError('已经有一份备份正在导入，等它结束再试（进度见备份面板）');
        }
        throw jobConflictError(`正在${dataExclusiveLabel(exclusive)}，请等它结束再试`);
    }
    const activeJob = listActiveJobs()[0];
    if (activeJob) {
        const action = op === 'restore' ? '还原' : '合并';
        throw jobConflictError(
            `还有后台任务（${activeJob.kind}）正在运行或暂停中，请先等它结束或终止后再${action}备份`,
        );
    }
}

async function withImportProgress<T>(
    op: 'restore' | 'merge',
    fn: () => Promise<T>,
): Promise<T> {
    assertCanStartImport(op);
    if (!tryBeginDataExclusive(op)) {
        throw jobConflictError('已经有其他数据操作正在进行，请稍后再试');
    }
    setImportProgress({ active: true, phase: 'reading', done: 0, total: 0, message: undefined });
    try {
        const result = await fn();
        setImportProgress({ active: false, phase: 'done' });
        return result;
    } catch (e) {
        setImportProgress({ active: false, phase: 'error', message: e instanceof Error ? e.message : String(e) });
        throw e;
    } finally {
        endDataExclusive(op);
    }
}

/**
 * 备份到 `.ffbak` 流式单文件容器（纯逻辑，供路由与测试复用）。
 * - 只导出被 `cache_entries` / `playlists` / `library` 引用的活跃图片，跳过孤儿图；
 * - `includePreviews = false` 时跳过 `p-` 大图以减小体积。
 */
export async function runBackupToFile(
    dataDir: string,
    target: string,
    includePreviews = true,
    includeScrapeArchives = true,
): Promise<{
    code: number;
    message: string;
    bytes: number;
    images: number;
    manifest: {
        format: number;
        app: 'file-finder';
        createdAt: string;
        cacheVersion: number;
        includePreviews: boolean;
        includeScrapeArchives: boolean;
        dbEntries: number;
        images: number;
        playlists: number;
        hits: number;
        siteRules: number;
        libraryWorks?: number;
        libraryActors?: number;
        libraryScrapeArchives?: number;
        warnings?: string[];
    };
}> {
    if (binStoreFailed()) {
        throw new Error('图片仓（bin 目录）读不出来，拒绝打包：否则会导出一个不含任何图片的备份。先重启应用再试。');
    }

    const cacheRefs = await collectReferencedSigsFromCache();
    if (!cacheRefs.ok) {
        throw new Error('收集缓存图片引用失败，拒绝打包：请先确认缓存库状态正常。');
    }

    const cacheEntries = await exportAllCacheDocs();

    const warnings: string[] = [];
    const softFail = (what: string, e: unknown) => {
        warnings.push(`${what}未能导出（${e instanceof Error ? e.message : String(e)}）`);
    };

    let disks: Record<string, unknown> = {};
    try {
        disks = await readRegistry();
    } catch (e) {
        softFail('盘注册表', e);
    }

    let playlists: Playlist[] = [];
    try {
        playlists = await loadPlaylists(dataDir);
    } catch (e) {
        softFail('收藏夹', e);
    }

    let hits: HitRecord[] = [];
    try {
        hits = await exportActiveHits(dataDir);
    } catch (e) {
        softFail('命中记录', e);
    }

    let siteRules: SiteRule[] = [];
    try {
        siteRules = await loadRules(dataDir);
    } catch (e) {
        softFail('站点规则', e);
    }

    let librarySnapshot: LibraryBackupSnapshot | undefined;
    try {
        librarySnapshot = exportLibrarySnapshot({ includeScrapeArchives });
    } catch (e) {
        throw new Error(
            `领域库快照失败，拒绝打包：否则会导出一个不含作品/演员/类型的备份。${e instanceof Error ? e.message : String(e)}`,
        );
    }

    const activeSigs = new Set<string>(cacheRefs.sigs);
    for (const pl of playlists) {
        for (const it of pl.items || []) {
            if (it?.sig) activeSigs.add(it.sig);
        }
    }
    for (const sig of collectActorAvatarSigs()) {
        activeSigs.add(sig);
    }
    for (const sig of collectActorAvatarCandidateSigs()) {
        activeSigs.add(sig);
    }

    let expectedImages = 0;
    for (const sig of activeSigs) {
        const tName = thumbNameOf(sig);
        if (tName && hasBin(tName)) expectedImages += 1;
        if (includePreviews) {
            const pName = previewNameOf(sig);
            if (pName && hasBin(pName)) expectedImages += 1;
        }
    }

    const manifest = {
        format: FFBAK_VERSION,
        app: 'file-finder' as const,
        createdAt: dayjs().format('YYYY-MM-DD HH:mm:ss'),
        cacheVersion: CACHE_VERSION,
        includePreviews,
        includeScrapeArchives,
        dbEntries: cacheEntries.length,
        images: expectedImages,
        playlists: playlists.length,
        hits: hits.length,
        siteRules: siteRules.length,
        libraryWorks: librarySnapshot?.works.length ?? 0,
        libraryActors: librarySnapshot?.actors.length ?? 0,
        libraryScrapeArchives: librarySnapshot?.scrapeArchives?.length ?? 0,
        ...(warnings.length ? { warnings: [...warnings] } : {}),
    };

    async function* streamActiveImages(): AsyncGenerator<FfbakImageInput> {
        for (const sig of activeSigs) {
            const thumb = readBinEntryForBackup('t', sig);
            if (thumb) {
                yield { kind: 't', fmt: thumb.fmt === 2 ? 2 : 1, sigHex: sig, data: thumb.data };
            }
            if (includePreviews) {
                const prev = readBinEntryForBackup('p', sig);
                if (prev) {
                    yield { kind: 'p', fmt: prev.fmt === 2 ? 2 : 1, sigHex: sig, data: prev.data };
                }
            }
        }
    }

    const { bytes, imageCount } = await writeFfbak(target, {
        includePreviews,
        meta: {
            manifest,
            cacheEntries,
            disks,
            playlists,
            hits,
            siteRules,
            ...(librarySnapshot ? { library: librarySnapshot } : {}),
        },
        images: streamActiveImages(),
    });
    manifest.images = imageCount;

    return { code: 200, message: 'ok', bytes, images: imageCount, manifest };
}

/**
 * 从 `.ffbak` 流式导入缺失图片到 `bin.sqlite`（批量事务写入，已有的跳过）。
 * `keys` 只记**已提交批次**新写入的图片；写失败直接抛出（由还原/合并按各自语义后处理）。
 */
async function importFfbakBins(
    filePath: string,
    imagesOffset: number,
    binCount: number,
    onProgress?: (seen: number) => void,
): Promise<{ added: number; keys: BinKey[] }> {
    let seen = 0;
    let batch: { name: string; buf: Buffer }[] = [];
    let batchKeys: BinKey[] = [];
    const committedKeys: BinKey[] = [];

    const flushBatch = async () => {
        if (batch.length === 0) return;
        const payload = batch;
        const keys = batchKeys;
        batch = [];
        batchKeys = [];
        await putBinsBatch(payload);
        committedKeys.push(...keys);
        onProgress?.(seen);
    };

    await streamFfbakImages(filePath, imagesOffset, binCount, async (entry) => {
        seen += 1;
        const name = entry.kind === 't' ? thumbNameOf(entry.sigHex) : previewNameOf(entry.sigHex);
        if (!name || hasBin(name)) return;
        batch.push({ name, buf: entry.data });
        batchKeys.push({ kind: entry.kind, sig: entry.sigHex });
        if (batch.length >= BIN_IMPORT_BATCH_SIZE) {
            await flushBatch();
        }
    });
    await flushBatch();
    onProgress?.(seen);
    return { added: committedKeys.length, keys: committedKeys };
}

/** 把包里的盘注册表只补缺地并进本地 `disks.json`。失败向上抛，由调用方记入 auxiliaryErrors。 */
async function mergeRegistryMissing(fromPkg: DiskRegistry): Promise<void> {
    const local = await readRegistry();
    let changed = false;
    for (const [serial, rec] of Object.entries(fromPkg)) {
        if (local[serial]) {
            if (!local[serial].label && rec?.label) {
                local[serial].label = rec.label;
                changed = true;
            }
            continue;
        }
        local[serial] = rec;
        changed = true;
    }
    if (changed) await writeRegistry(local);
}

/**
 * 并入附属元数据：盘注册表、收藏夹、命中记录、站点规则（只增不删）与领域库（增量合并）。
 * 各附属块失败不静默吞掉计数：逐块记入 `auxiliaryErrors` 回传（界面据此警告）；
 * 领域库失败保持既有契约，单独走 `libraryError`。
 */
export async function mergeAuxiliaryBackupData(
    dataDir: string,
    opts: {
        disks: DiskRegistry | null;
        playlists: unknown;
        hits: unknown;
        siteRules: unknown;
        library?: unknown;
        snapshotBeforeLibraryMerge?: boolean;
    },
): Promise<{
    playlists: number;
    playlistItems: number;
    hitsAdded: number;
    hitsUpdated: number;
    siteRules: number;
    library?: {
        works: number;
        actors: number;
        exclusions: number;
        merges: number;
        avatarCandidates: number;
        scrapeArchives: number;
    };
    libraryError?: string;
    /** 某块附属数据并入失败（成功块照常写入；失败块原封不动） */
    auxiliaryErrors?: AuxiliaryMergeError[];
}> {
    const auxiliaryErrors: AuxiliaryMergeError[] = [];
    const recordFailure = (part: AuxiliaryMergeError['part'], label: string, e: unknown) => {
        const message = e instanceof Error ? e.message : String(e);
        console.error(`[backup] ${label}并入失败:`, e);
        auxiliaryErrors.push({ part, message });
    };

    if (opts.disks) {
        try {
            await mergeRegistryMissing(opts.disks);
        } catch (e) {
            recordFailure('disks', '盘注册表', e);
        }
    }

    let playlistMerge = { playlists: 0, items: 0 };
    if (Array.isArray(opts.playlists)) {
        try {
            playlistMerge = await mergePlaylists(dataDir, opts.playlists as Playlist[]);
        } catch (e) {
            recordFailure('playlists', '收藏夹', e);
        }
    }

    let hitMerge = { added: 0, updated: 0 };
    if (Array.isArray(opts.hits)) {
        try {
            hitMerge = await mergeHits(dataDir, opts.hits as HitRecord[]);
        } catch (e) {
            recordFailure('hits', '命中记录', e);
        }
    }

    let siteRulesAdded = 0;
    if (Array.isArray(opts.siteRules)) {
        try {
            siteRulesAdded = await mergeRules(dataDir, opts.siteRules);
        } catch (e) {
            recordFailure('siteRules', '站点规则', e);
        }
    }

    let libraryResult:
        | {
              works: number;
              actors: number;
              exclusions: number;
              merges: number;
              avatarCandidates: number;
              scrapeArchives: number;
          }
        | undefined;
    let libraryError: string | undefined;
    if (opts.library && typeof opts.library === 'object') {
        if (opts.snapshotBeforeLibraryMerge) {
            try {
                await snapshotLibraryTo(BEFORE_RESTORE_LIBRARY_PATH);
            } catch (e) {
                console.error('[restore] 领域库快照失败（继续增量合并）:', e);
            }
        }
        try {
            const merged = await mergeLibrarySnapshot(opts.library as LibraryBackupSnapshot);
            libraryResult = {
                works: merged.works,
                actors: merged.actors,
                exclusions: merged.exclusions,
                merges: merged.merges,
                avatarCandidates: merged.avatarCandidates,
                scrapeArchives: merged.scrapeArchives,
            };
        } catch (e) {
            libraryError = e instanceof Error ? e.message : String(e);
            console.error('[backup] 领域库增量合并失败（缓存库已处理）:', e);
        }
    }

    return {
        playlists: playlistMerge.playlists,
        playlistItems: playlistMerge.items,
        hitsAdded: hitMerge.added,
        hitsUpdated: hitMerge.updated,
        siteRules: siteRulesAdded,
        ...(libraryResult ? { library: libraryResult } : {}),
        ...(libraryError ? { libraryError } : {}),
        ...(auxiliaryErrors.length ? { auxiliaryErrors } : {}),
    };
}

/** 合并缓存条目列表（按 `(serial, relPath, mode)` 取 `create_at` 较新者）。 */
async function mergeCacheDocList(incoming: SearchCache[]): Promise<{ added: number; replaced: number; skipped: number }> {
    let added = 0;
    let replaced = 0;
    let skipped = 0;

    for (const doc of incoming) {
        if (doc.v !== CACHE_VERSION) {
            skipped += 1;
            continue;
        }

        const current = await findCache(doc.serial, doc.relPath, doc.mode);
        if (current && current.create_at >= doc.create_at) {
            skipped += 1;
            continue;
        }

        const payload: SearchCache = { ...doc };
        delete payload._id;

        await queueCacheWrite(doc.serial, doc.relPath, doc.mode, async () => {
            await removeCache(doc.serial, doc.relPath, doc.mode);
            await insertCache(payload);
        });

        current ? (replaced += 1) : (added += 1);
    }

    return { added, replaced, skipped };
}

/** 「从文件还原…」核心逻辑（仅支持 `.ffbak`）。 */
export async function runRestoreFromFile(dataDir: string, source: string) {
    return withImportProgress('restore', () => runRestoreFromFileInner(dataDir, source));
}

/**
 * 还原失败的后处理：把缓存库回滚到 `BEFORE_RESTORE_PATH`，并如实描述已发生的副作用。
 * 仅在图片阶段失败时清理本次新写入的 bin（此时附属数据尚未并入，没人引用它们）；
 * 附属阶段失败时保留 bin，因为已并入的只增附属可能引用它们。
 */
async function rollbackFailedRestore(
    stage: 'cache' | 'images' | 'library',
    error: unknown,
    importedKeys: BinKey[],
): Promise<never> {
    const errMsg = error instanceof Error ? error.message : String(error);
    let rollbackNote: string;
    try {
        await restoreCacheFromSnapshot(BEFORE_RESTORE_PATH);
        rollbackNote = '已回滚缓存到还原前的状态。';
    } catch (e2) {
        rollbackNote = `回滚也失败了（${e2 instanceof Error ? e2.message : String(e2)}）。请手动把 ${BEFORE_RESTORE_PATH} 复制成 ${CACHE_DB_PATH}`;
    }

    let binNote = '';
    if (importedKeys.length > 0) {
        if (stage === 'images') {
            try {
                await deleteBinsBatch(importedKeys);
                binNote = `本次已写入的 ${importedKeys.length} 张图片已清理。`;
            } catch (e3) {
                binNote = `本次已写入的 ${importedKeys.length} 张图片清理失败（${e3 instanceof Error ? e3.message : String(e3)}），它们是无引用的孤儿图片，可在存储清理中回收。`;
            }
        } else {
            binNote = `已导入的 ${importedKeys.length} 张图片保留（内容寻址缓存，不影响回滚后的缓存库；未被引用的可在存储清理中回收）。`;
        }
    }

    const auxNote = stage === 'library'
        ? '已并入的收藏夹/命中记录/站点规则是只增合并且各自原子落盘，不会回滚（重复还原可补齐）；领域库合并在其自身事务内，失败则保持合并前状态。'
        : '';
    const stageLabel = stage === 'cache' ? '替换缓存库' : stage === 'images' ? '导入图片' : '并入附属数据';
    const detail = stage === 'cache' ? `选中的文件不是一份可用的缓存库（${errMsg}）` : errMsg;
    throw new Error(`还原失败（${stageLabel}阶段：${detail}）。${rollbackNote}${binNote}${auxNote}`);
}

async function runRestoreFromFileInner(dataDir: string, source: string) {
    const format = await detectBackupFormat(source);
    if (format !== 'ffbak') {
        throw new Error('不是一份可用的备份包：仅支持 .ffbak 格式');
    }

    const ffbakVerified = await readFfbakMetaAndVerify(source);
    const cacheEntries: SearchCache[] = Array.isArray(ffbakVerified.meta.cacheEntries)
        ? (ffbakVerified.meta.cacheEntries as SearchCache[])
        : [];
    const disks: DiskRegistry | null =
        ffbakVerified.meta.disks && typeof ffbakVerified.meta.disks === 'object'
            ? (ffbakVerified.meta.disks as DiskRegistry)
            : null;
    const playlistsInPkg = ffbakVerified.meta.playlists;
    const hitsInPkg = ffbakVerified.meta.hits;
    const siteRulesInPkg = ffbakVerified.meta.siteRules;

    return withCacheRestoreGate(async () => {
        try {
            await snapshotCacheTo(BEFORE_RESTORE_PATH);
        } catch (e) {
            throw new Error(`还原未开始：快照失败（${e}）。主库未被改动。`);
        }

        let stage: 'cache' | 'images' | 'library' = 'cache';
        let importedKeys: BinKey[] = [];
        try {
            setImportProgress({ phase: 'cache', done: 0, total: cacheEntries.length });
            await replaceAllCacheDocs(cacheEntries);

            stage = 'images';
            setImportProgress({ phase: 'images', done: 0, total: ffbakVerified.binCount });
            const imported = await importFfbakBins(
                source,
                ffbakVerified.imagesOffset,
                ffbakVerified.binCount,
                (seen) => setImportProgress({ done: seen }),
            );
            importedKeys = imported.keys;

            stage = 'library';
            setImportProgress({ phase: 'library' });
            const aux = await mergeAuxiliaryBackupData(dataDir, {
                disks,
                playlists: playlistsInPkg,
                hits: hitsInPkg,
                siteRules: siteRulesInPkg,
                library: ffbakVerified.meta.library,
                snapshotBeforeLibraryMerge: true,
            });

            return {
                code: 200,
                message: 'ok',
                images: imported.added,
                playlists: aux.playlists,
                playlistItems: aux.playlistItems,
                hitsAdded: aux.hitsAdded,
                hitsUpdated: aux.hitsUpdated,
                siteRules: aux.siteRules,
                library: aux.library,
                libraryError: aux.libraryError,
                ...(aux.auxiliaryErrors ? { auxiliaryErrors: aux.auxiliaryErrors } : {}),
            };
        } catch (e) {
            return rollbackFailedRestore(stage, e, importedKeys);
        }
    });
}

/** 「合并缓存…」核心逻辑（仅支持 `.ffbak`）。 */
export async function runMergeCache(dataDir: string, source: string) {
    return withImportProgress('merge', () => runMergeCacheInner(dataDir, source));
}

async function runMergeCacheInner(dataDir: string, source: string) {
    const format = await detectBackupFormat(source);
    if (format !== 'ffbak') {
        throw new Error('不是一份可用的备份包：仅支持 .ffbak 格式');
    }

    const ffbakVerified = await readFfbakMetaAndVerify(source);
    const incoming: SearchCache[] = Array.isArray(ffbakVerified.meta.cacheEntries)
        ? (ffbakVerified.meta.cacheEntries as SearchCache[])
        : [];
    const disks: DiskRegistry | null =
        ffbakVerified.meta.disks && typeof ffbakVerified.meta.disks === 'object'
            ? (ffbakVerified.meta.disks as DiskRegistry)
            : null;
    const playlistsInPkg = ffbakVerified.meta.playlists;
    const hitsInPkg = ffbakVerified.meta.hits;
    const siteRulesInPkg = ffbakVerified.meta.siteRules;

    return withCacheRestoreGate(async () => {
        setImportProgress({ phase: 'cache', done: 0, total: incoming.length });
        const { added, replaced, skipped } = await mergeCacheDocList(incoming);

        setImportProgress({ phase: 'images', done: 0, total: ffbakVerified.binCount });
        let imported;
        try {
            imported = await importFfbakBins(
                source,
                ffbakVerified.imagesOffset,
                ffbakVerified.binCount,
                (seen) => setImportProgress({ done: seen }),
            );
        } catch (e) {
            throw new Error(
                `合并中断（导入图片阶段：${e instanceof Error ? e.message : String(e)}）。已合并的缓存条目与已导入的图片保留（均为增量，无破坏）；重新执行同一份合并可继续补齐。`,
            );
        }
        const images = imported.added;

        setImportProgress({ phase: 'library' });
        let aux;
        try {
            aux = await mergeAuxiliaryBackupData(dataDir, {
                disks,
                playlists: playlistsInPkg,
                hits: hitsInPkg,
                siteRules: siteRulesInPkg,
                library: ffbakVerified.meta.library,
            });
        } catch (e) {
            throw new Error(
                `合并中断（并入附属数据阶段：${e instanceof Error ? e.message : String(e)}）。缓存条目与图片已合并；收藏夹/命中/规则为只增合并、领域库在自身事务内，重新执行同一份合并可补齐。`,
            );
        }

        return {
            code: 200,
            added,
            replaced,
            skipped,
            total: incoming.length,
            images,
            playlists: aux.playlists,
            playlistItems: aux.playlistItems,
            hitsAdded: aux.hitsAdded,
            hitsUpdated: aux.hitsUpdated,
            siteRules: aux.siteRules,
            library: aux.library,
            libraryError: aux.libraryError,
            ...(aux.auxiliaryErrors ? { auxiliaryErrors: aux.auxiliaryErrors } : {}),
        };
    });
}
