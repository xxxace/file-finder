/**
 * 「演员」页 / 预览资料卡 共用的领域库访问层
 */
import { API_BASE, apiGet, apiPost, deletAction, getAction, postAction } from '@/utils/request';

export type ActorGender = 'female' | 'male' | 'unknown';

export interface WorkLocationRow {
    serial: string;
    relPath: string;
    kind: string;
    label?: string | null;
    path: string;
    online: boolean;
}

export interface ActorSummaryRow {
    actorId: string;
    canonicalName: string;
    gender?: ActorGender;
    avatarUrl: string | null;
    avatarSig: string | null;
    avatarSource: string | null;
    avatarSkip?: boolean;
    onWall?: boolean;
    updatedAt: number | null;
    workCount: number;
    aliasRaw?: string[];
    avatarThumb: string | null;
}

export interface ActorWorkRow {
    workKey: string;
    title: string | null;
    releaseDate: string | null;
    roleOrder: number;
    source: string;
    coverThumb: string | null;
    coverPreview?: string | null;
    playPath: string | null;
    locations: WorkLocationRow[];
}

export interface ActorDetailRow extends ActorSummaryRow {
    bioJson: string | null;
    aliases: Array<{ aliasNorm: string; aliasRaw: string; source: string; createdAt: number | null }>;
    siteRefs: Array<{ siteId: string; externalKey: string }>;
    works: ActorWorkRow[];
}

export interface WorkActorRow {
    actorId: string;
    canonicalName: string;
    gender?: ActorGender;
    avatarUrl: string | null;
    roleOrder: number;
    source: string;
    avatarThumb?: string | null;
}

export interface WorkDetailRow {
    workKey: string;
    title: string | null;
    releaseDate: string | null;
    duration: string | null;
    director: string | null;
    studio: string | null;
    series: string | null;
    tags: string[];
    summary: string | null;
    metaSource: string | null;
    metaUpdatedAt: number | null;
    manualFields?: string[];
    locations: WorkLocationRow[];
    actors: WorkActorRow[];
}

export interface MissingActorWorkRow {
    workKey: string;
    title: string | null;
    metaSource: string | null;
    createdAt: number | null;
    coverThumb: string | null;
    locations: WorkLocationRow[];
}

export async function fetchActors(): Promise<ActorSummaryRow[]> {
    const res = await apiGet<{ actors?: ActorSummaryRow[] }>('/library/actors');
    return res?.actors ?? [];
}

export async function fetchHiddenActors(): Promise<ActorSummaryRow[]> {
    const res = await apiGet<{ actors?: ActorSummaryRow[] }>('/library/actors?scope=hidden');
    return res?.actors ?? [];
}

export async function fetchActor(id: string): Promise<ActorDetailRow | null> {
    const res = await apiGet<{ actor?: ActorDetailRow | null }>(`/library/actor?id=${encodeURIComponent(id)}`);
    return res?.actor ?? null;
}

export async function mergeActorsApi(fromActorId: string, toActorId: string): Promise<ActorDetailRow | null> {
    const res = await apiPost<{ actor?: ActorDetailRow | null }>('/library/actors/merge', { fromActorId, toActorId });
    return res?.actor ?? null;
}

export async function fetchMissingActorWorks(): Promise<MissingActorWorkRow[]> {
    const res = await apiGet<{ works?: MissingActorWorkRow[] }>('/library/works/missing-actors');
    return res?.works ?? [];
}

export async function assignWorkActors(
    workKey: string,
    actorIds: string[],
    newActorNames: string[],
): Promise<{ actorIds: string[]; actors: WorkActorRow[] }> {
    const res = await apiPost<{ actorIds?: string[]; work?: { actors?: WorkActorRow[] } | null }>(
        '/library/work/actors',
        { workKey, actorIds, newActorNames },
    );
    return {
        actorIds: res?.actorIds ?? [],
        actors: res?.work?.actors ?? [],
    };
}

export async function fetchWorkDetail(key: string): Promise<WorkDetailRow | null> {
    if (!key) return null;
    const res = await apiGet<{ work?: WorkDetailRow | null }>(`/library/work?key=${encodeURIComponent(key)}`);
    return res?.work ?? null;
}

export async function fetchWorkByPath(diskPath: string): Promise<WorkDetailRow | null> {
    if (!diskPath) return null;
    const res = await apiGet<{ work?: WorkDetailRow | null }>(`/library/work?path=${encodeURIComponent(diskPath)}`);
    return res?.work ?? null;
}

export interface AvatarFillRowItem {
    actorId: string;
    name: string;
    ok: boolean;
    status: 'ok' | 'miss' | 'blocked' | 'error';
    source?: string;
    blockedUrl?: string;
    message: string;
}

export interface AvatarFillJobSnapshot {
    id: string;
    status: 'running' | 'paused' | 'done' | 'cancelled' | 'error';
    message: string;
    rows: AvatarFillRowItem[];
    progress: {
        total: number;
        processed: number;
        hits: number;
        misses?: number;
        blocked?: number;
        current: string;
    };
}

export async function fillActorAvatars(
    actorIds?: string[],
    includeExisting = false,
    scope?: 'wall' | 'hidden',
): Promise<{ jobId: string | null; total: number; message?: string }> {
    return apiPost('/library/actors/avatars/fill', {
        actorIds,
        includeExisting,
        scope,
    });
}

export async function fetchAvatarFillJob(jobId: string): Promise<AvatarFillJobSnapshot | null> {
    const res = await getAction(`${API_BASE}/assistant/jobs?id=${encodeURIComponent(jobId)}`);
    return (res?.job ?? null) as AvatarFillJobSnapshot | null;
}

export async function clearWorkMetaApi(workKey: string): Promise<{
    works: number; actors: number; tags: number; hits: number;
}> {
    const res = await apiPost<{ removed?: { works: number; actors: number; tags: number; hits: number } }>(
        '/library/work/meta/clear',
        { workKey },
    );
    return res?.removed ?? { works: 0, actors: 0, tags: 0, hits: 0 };
}

export async function controlAvatarFillJob(jobId: string, act: 'pause' | 'resume' | 'cancel'): Promise<void> {
    if (act === 'cancel') {
        await deletAction(`${API_BASE}/assistant/jobs?id=${encodeURIComponent(jobId)}`);
        return;
    }
    await postAction(`${API_BASE}/assistant/jobs?id=${encodeURIComponent(jobId)}&act=${act}`, {});
}

export async function startAvatarChallenge(url: string): Promise<void> {
    await postAction(`${API_BASE}/assistant/jobs`, { kind: 'challenge', url });
}

export async function setActorGenderApi(actorId: string, gender: ActorGender): Promise<void> {
    await apiPost('/library/actor/gender', { actorId, gender });
}

export async function setActorWallHiddenApi(
    actorId: string,
    hidden: boolean,
    gender?: ActorGender,
): Promise<void> {
    await apiPost('/library/actor/wall-hidden', { actorId, hidden, gender });
}

export async function setActorAvatarApi(
    actorId: string,
    payload: { filePath?: string; url?: string; sig?: string; clear?: boolean },
): Promise<{ sig: string | null; avatarThumb: string | null }> {
    return apiPost('/library/actor/avatar', { actorId, ...payload });
}

export interface AvatarCandidateRow {
    sig: string;
    source: string | null;
    createdAt: number | null;
    avatarThumb: string | null;
}

export async function fetchAvatarCandidates(actorId: string): Promise<AvatarCandidateRow[]> {
    const res = await apiGet<{ candidates?: AvatarCandidateRow[] }>(
        `/library/actor/avatar/candidates?actorId=${encodeURIComponent(actorId)}`,
    );
    return res?.candidates ?? [];
}

export async function setActorAvatarSkipApi(actorId: string, skip: boolean): Promise<void> {
    await apiPost('/library/actor/avatar-skip', { actorId, skip });
}

export async function clearAllActorAvatarsApi(): Promise<{ cleared: number }> {
    return apiPost('/library/actors/avatars/clear', {});
}

export async function unlinkWorkActorApi(workKey: string, actorId: string): Promise<void> {
    await apiPost('/library/work/actors/unlink', { workKey, actorId });
}

export async function removeActorAliasApi(actorId: string, aliasNorm: string): Promise<void> {
    await apiPost('/library/actor/alias/remove', { actorId, aliasNorm });
}

export async function addActorAliasApi(actorId: string, alias: string): Promise<void> {
    await apiPost('/library/actor/alias/add', { actorId, alias });
}

export async function splitActorAliasApi(actorId: string, aliasNorm: string): Promise<{ actorId: string; movedWorks: number }> {
    const res = await apiPost<{ actorId?: string; movedWorks?: number }>('/library/actor/alias/split', { actorId, aliasNorm });
    return { actorId: String(res?.actorId ?? ''), movedWorks: res?.movedWorks ?? 0 };
}

export type WorkMetaField = 'title' | 'releaseDate' | 'duration' | 'director' | 'studio' | 'series' | 'summary' | 'tags';

export async function updateWorkMetaApi(
    workKey: string,
    patch: Partial<Record<WorkMetaField, string | string[] | null>>,
    unlock: string[] = [],
): Promise<{ manualFields: string[] }> {
    const res = await apiPost<{ manualFields?: string[] }>('/library/work/meta', { workKey, patch, unlock });
    return { manualFields: res?.manualFields ?? [] };
}

export async function createWorkMetaApi(
    target: string | { workKey?: string; fromPath?: string },
    patch: Partial<Record<WorkMetaField, string | string[] | null>>,
): Promise<{ workKey: string; manualFields: string[] }> {
    const payload = typeof target === 'string'
        ? { fromPath: target, patch }
        : { workKey: target.workKey, fromPath: target.fromPath, patch };
    const res = await apiPost<{ workKey?: string; manualFields?: string[] }>('/library/work/meta', payload);
    return {
        workKey: String(res?.workKey ?? ''),
        manualFields: res?.manualFields ?? [],
    };
}

export async function upsertActorProfileApi(input: {
    actorId?: string | null;
    canonicalName: string;
    gender?: 'female' | 'male' | 'unknown';
    bio?: Record<string, string | string[]>;
    aliases?: string[];
    avatarUrl?: string;
}): Promise<{ actorId: string; canonicalName: string; created: boolean; avatarFailed?: boolean }> {
    const res = await apiPost<{
        actorId?: string;
        canonicalName?: string;
        created?: boolean;
        avatarFailed?: boolean;
    }>('/library/actor/profile', input);
    return {
        actorId: String(res?.actorId ?? ''),
        canonicalName: String(res?.canonicalName ?? input.canonicalName),
        created: Boolean(res?.created),
        avatarFailed: Boolean(res?.avatarFailed),
    };
}

export interface NotInLibraryRow {
    workKey: string;
    coverThumb?: string | null;
    locations: WorkLocationRow[];
}

export async function fetchWorksNotInLibrary(): Promise<NotInLibraryRow[]> {
    const res = await apiGet<{ works?: NotInLibraryRow[] }>('/library/works/not-in-library');
    return res?.works ?? [];
}
