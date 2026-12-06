import { apiGet, apiPost } from '@/utils/request';
import type { OpenMode, WiredFileInfo } from '../../shared/contracts';

export interface ProbeLayerResult {
    rel: string;
    changed: boolean;
    missing: boolean;
    offline?: boolean;
    dirs?: string[];
    needsPreview?: boolean;
}

export async function openFolder(params: {
    path: string;
    mode: OpenMode;
    noCache?: boolean;
    noSave?: boolean;
    saveIfCached?: boolean;
    flat?: boolean;
}): Promise<WiredFileInfo[]> {
    const qs = new URLSearchParams({
        path: params.path,
        mode: params.mode,
    });
    if (params.noCache) qs.set('noCache', 'true');
    if (params.noSave) qs.set('noSave', 'true');
    if (params.saveIfCached) qs.set('saveIfCached', 'true');
    if (params.flat) qs.set('flat', 'true');
    return apiGet<WiredFileInfo[]>(`/openFolder?${qs.toString()}`);
}

export async function probeLayers(params: {
    serial: string;
    mode: OpenMode;
    rels: string[];
}): Promise<ProbeLayerResult[]> {
    return apiPost<ProbeLayerResult[]>('/probeLayers', params);
}

export async function isFolderCached(path: string, mode: OpenMode): Promise<{ cacheable: boolean; cached: boolean }> {
    const qs = new URLSearchParams({ path, mode });
    return apiGet<{ cacheable: boolean; cached: boolean }>(`/isFolderCached?${qs.toString()}`);
}

export async function unCacheFolder(path: string, mode: OpenMode): Promise<{ removed: boolean }> {
    return apiPost<{ removed: boolean }>('/unCacheFolder', { path, mode });
}

export async function resolveAnchor(anchor: string): Promise<{ path: string }> {
    return apiGet<{ path: string }>(`/resolveAnchor?path=${encodeURIComponent(anchor)}`);
}

export async function fetchAnchorOf(path: string): Promise<{ anchor: string }> {
    return apiGet<{ anchor: string }>(`/anchorOf?path=${encodeURIComponent(path)}`);
}
