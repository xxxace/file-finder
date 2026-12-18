import { apiGet, apiPost } from '@/utils/request';
import type { AuxiliaryMergeError, ScrapeProxyConfig, ScrapeProxyTestResult } from '../../shared/contracts';
export type { AuxiliaryMergeError };

export interface ImportProgressSnapshot {
    active: boolean;
    phase: 'idle' | 'reading' | 'cache' | 'images' | 'library' | 'done' | 'error';
    done: number;
    total: number;
    message?: string;
}

export interface BackupToFileResult {
    bytes: number;
    images: number;
    manifest?: { warnings?: string[] };
}

export interface RestoreFromFileResult {
    images: number;
    playlists?: number;
    playlistItems?: number;
    hitsAdded?: number;
    hitsUpdated?: number;
    siteRules?: number;
    library?: { works: number; actors: number; scrapeArchives?: number };
    libraryError?: string;
    auxiliaryErrors?: AuxiliaryMergeError[];
}

export interface MergeCacheResult {
    added: number;
    replaced: number;
    skipped: number;
    total: number;
    images: number;
    siteRules?: number;
    library?: { works: number; actors: number; scrapeArchives?: number };
    libraryError?: string;
    auxiliaryErrors?: AuxiliaryMergeError[];
}

export interface RenameItemResult {
    dir: string;
    name: string;
    ext: string;
    newName: string;
    unchanged?: boolean;
    innerRenames?: Record<string, string>;
    warning?: string;
}

export interface StorageInventoryResult {
    orphanBins?: Array<{ kind: 't' | 'p'; sig: string; name: string; bytes: number; createdAt: number; fmt: number }>;
    coverBackups?: Array<{ key: string; label: string; bytes: number; mtime: number }>;
    leftovers?: Array<{ name: string; bytes: number; mtime: number; kind: 'file' | 'dir' }>;
    binTotal?: { count: number; bytes: number };
    blockedReason?: string;
}

export function fetchImportProgress(): Promise<{ progress?: ImportProgressSnapshot }> {
    return apiGet('/importProgress');
}

export function backupToFile(
    path: string,
    includePreviews: boolean,
    includeScrapeArchives = true,
): Promise<BackupToFileResult> {
    return apiPost('/backupToFile', { path, includePreviews, includeScrapeArchives });
}

export function restoreFromFile(path: string): Promise<RestoreFromFileResult> {
    return apiPost('/restoreFromFile', { path });
}

export function mergeCacheFromFile(path: string): Promise<MergeCacheResult> {
    return apiPost('/mergeCache', { path });
}

export function renameItem(payload: {
    path: string;
    newName: string;
    kind: 'file' | 'folder' | 'bundle';
    syncInner: boolean;
    coverName: string;
}): Promise<RenameItemResult> {
    return apiPost('/renameItem', payload);
}

export function fetchStorageInventory(): Promise<StorageInventoryResult> {
    return apiPost('/storage/inventory', {});
}

export function purgeStorage(payload: {
    orphanBins?: string[];
    coverBackups?: string[];
    leftovers?: string[];
}): Promise<{ removed?: number; freed?: number }> {
    return apiPost('/storage/purge', payload);
}

export function fetchDataDir(): Promise<{
    currentDir?: string;
    defaultDir?: string;
    isDefault?: boolean;
}> {
    return apiGet('/dataDir');
}

export function migrateDataDir(path: string): Promise<{
    targetDir?: string;
    cleanupWarnings?: number;
}> {
    return apiPost('/migrateDataDir', { path });
}

export function fetchServerPort(): Promise<{
    configuredPort?: number | null;
    activePort?: number;
    fallbackFrom?: number | null;
}> {
    return apiGet('/serverPort');
}

export function saveServerPort(port: number | null): Promise<{
    configuredPort?: number | null;
    activePort?: number;
    fallbackFrom?: number | null;
    restartRequired?: boolean;
}> {
    return apiPost('/serverPort', { port });
}

export function fetchProxyConfig(): Promise<ScrapeProxyConfig> {
    return apiGet('/proxyConfig');
}

export function saveProxyConfig(payload: ScrapeProxyConfig): Promise<ScrapeProxyConfig> {
    return apiPost('/proxyConfig', payload);
}

export function testProxyConfig(payload: ScrapeProxyConfig): Promise<ScrapeProxyTestResult> {
    return apiPost('/proxyConfig/test', payload);
}
