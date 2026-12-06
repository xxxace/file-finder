import { apiGet, apiPost } from '@/utils/request';
import type { CardSnapshot, WiredFileInfo } from '../../shared/contracts';

export interface PlaylistSummary {
    id: string;
    name: string;
    system: boolean;
    count: number;
    covers: string[];
    keys: string[];
}

export interface PlaylistDetail {
    playlist: { id: string; name: string; system: boolean; count: number };
    items: WiredFileInfo[];
}

export async function fetchPlaylists(): Promise<{ playlists: PlaylistSummary[] }> {
    return apiGet<{ playlists: PlaylistSummary[] }>('/playlists');
}

export async function fetchPlaylistItems(id: string): Promise<PlaylistDetail> {
    return apiGet<PlaylistDetail>(`/playlistItems?id=${encodeURIComponent(id)}`);
}

export async function createPlaylistRequest(name: string): Promise<{ playlist: { id: string } }> {
    return apiPost('/playlistCreate', { name });
}

export async function renamePlaylistRequest(id: string, name: string): Promise<{ renamed: boolean }> {
    return apiPost('/playlistRename', { id, name });
}

export async function deletePlaylistRequest(id: string): Promise<{ deleted: boolean }> {
    return apiPost('/playlistDelete', { id });
}

export async function addPlaylistItemsRequest(id: string, entries: CardSnapshot[]): Promise<{ count: number }> {
    return apiPost('/playlistAdd', { id, entries });
}

export async function removePlaylistItemRequest(
    id: string,
    key: string,
): Promise<{ removed: boolean; message?: string }> {
    return apiPost('/playlistRemove', { id, key });
}
