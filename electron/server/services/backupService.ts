import dayjs from 'dayjs';
import {
    hasBin, putBinsBatch, binStoreFailed,
    thumbNameOf, previewNameOf, readBinEntryForBackup,
} from '../../utils/binStore';
import {
    FFBAK_VERSION, detectBackupFormat, writeFfbak, readFfbakMetaAndVerify, streamFfbakImages,
} from '../../utils/ffbak';
import type { FfbakImageInput } from '../../utils/ffbak';
import { readRegistry, writeRegistry } from '../../utils/driveIdentity';
import type { DiskRegistry } from '../../utils/driveIdentity';
import {
    BEFORE_RESTORE_PATH, CACHE_DB_PATH, CACHE_VERSION, beginRestore, endRestore,
    collectReferencedSigsFromCache, exportAllCacheDocs, findCache,
    insertCache, removeCache, replaceAllCacheDocs, restoreCacheFromSnapshot, snapshotCacheTo,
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
import type { SearchCache } from '../../../shared/contracts';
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

/** 从 `.ffbak` 流式导入缺失图片到 `bin.sqlite`（批量事务写入，已有的跳过） */
async function importFfbakBins(
    filePath: string,
    imagesOffset: number,
    binCount: number,
    onProgress?: (seen: number) => void,
): Promise<number> {
    let added = 0;
    let seen = 0;
    let batch: { name: string; buf: Buffer }[] = [];
    await streamFfbakImages(filePath, imagesOffset, binCount, async (entry) => {
        seen += 1;
        const name = entry.kind === 't' ? thumbNameOf(entry.sigHex) : previewNameOf(entry.sigHex);
        if (!name || hasBin(name)) return;
        batch.push({ name, buf: entry.data });
        added += 1;
        if (batch.length >= BIN_IMPORT_BATCH_SIZE) {
            await putBinsBatch(batch);
            batch = [];
            onProgress?.(seen);
        }
    });
    if (batch.length > 0) {
        await putBinsBatch(batch);
    }
    onProgress?.(seen);
    return added;
}

/** 把包里的盘注册表只补缺地并进本地 `disks.json`。 */
async function mergeRegistryMissing(fromPkg: DiskRegistry): Promise<void> {
    try {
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
    } catch (e) {
        console.error('[restore] 盘注册表并入失败（不影响库）:', e);
    }
}

/**
 * 并入附属元数据：盘注册表、收藏夹、命中记录、站点规则（只增不删）与领域库（增量合并）。
 * 领域库失败不抛，把 libraryError 回传给界面。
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
}> {
    if (opts.disks) {
        await mergeRegistryMissing(opts.disks);
    }

    let playlistMerge = { playlists: 0, items: 0 };
    if (Array.isArray(opts.playlists)) {
        try {
            playlistMerge = await mergePlaylists(dataDir, opts.playlists as Playlist[]);
        } catch (e) {
            console.error('[backup] 收藏夹并入失败（缓存库已处理）:', e);
        }
    }

    let hitMerge = { added: 0, updated: 0 };
    if (Array.isArray(opts.hits)) {
        try {
            hitMerge = await mergeHits(dataDir, opts.hits as HitRecord[]);
        } catch (e) {
            console.error('[backup] 命中记录并入失败（缓存库已处理）:', e);
        }
    }

    let siteRulesAdded = 0;
    if (Array.isArray(opts.siteRules)) {
        try {
            siteRulesAdded = await mergeRules(dataDir, opts.siteRules);
        } catch (e) {
            console.error('[backup] 站点规则并入失败（缓存库已处理）:', e);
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

    try {
        await snapshotCacheTo(BEFORE_RESTORE_PATH);
    } catch (e) {
        throw new Error(`还原未开始：快照失败（${e}）。主库未被改动。`);
    }

    setImportProgress({ phase: 'cache', done: 0, total: cacheEntries.length });
    try {
        await replaceAllCacheDocs(cacheEntries);
    } catch (e) {
        beginRestore();
        let note: string;
        try {
            await restoreCacheFromSnapshot(BEFORE_RESTORE_PATH);
            note = '已回滚到还原前的状态。';
        } catch (e2) {
            note = `回滚也失败了（${e2}）。请手动把 ${BEFORE_RESTORE_PATH} 复制成 ${CACHE_DB_PATH}`;
        } finally {
            endRestore();
        }
        throw new Error(`还原失败，选中的文件不是一份可用的缓存库。${note}`);
    }

    setImportProgress({ phase: 'images', done: 0, total: ffbakVerified.binCount });
    const addedImages = await importFfbakBins(
        source,
        ffbakVerified.imagesOffset,
        ffbakVerified.binCount,
        (seen) => setImportProgress({ done: seen }),
    );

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
        images: addedImages,
        playlists: aux.playlists,
        playlistItems: aux.playlistItems,
        hitsAdded: aux.hitsAdded,
        hitsUpdated: aux.hitsUpdated,
        siteRules: aux.siteRules,
        library: aux.library,
        libraryError: aux.libraryError,
    };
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

    setImportProgress({ phase: 'cache', done: 0, total: incoming.length });
    const { added, replaced, skipped } = await mergeCacheDocList(incoming);

    setImportProgress({ phase: 'images', done: 0, total: ffbakVerified.binCount });
    const images = await importFfbakBins(
        source,
        ffbakVerified.imagesOffset,
        ffbakVerified.binCount,
        (seen) => setImportProgress({ done: seen }),
    );

    setImportProgress({ phase: 'library' });
    const aux = await mergeAuxiliaryBackupData(dataDir, {
        disks,
        playlists: playlistsInPkg,
        hits: hitsInPkg,
        siteRules: siteRulesInPkg,
        library: ffbakVerified.meta.library,
    });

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
    };
}
