/**
 * 「演员」页 / 预览资料卡 共用的领域库访问层
 * ---------------------------------------------------------------------------
 * 三个页面（演员页、演员详情抽屉、预览浮层）都要读同一批端点，
 * 把它们收在这里：**地址口径与字段形状只有一份**，页面只负责画。
 */
import { API_BASE, getAction, postAction } from '@/utils/request';

export interface WorkLocationRow {
    serial: string;
    relPath: string;
    kind: string;
    lastSeenAt: number | null;
    /** 在线盘的真实路径 / 离线盘的只读锚点 `#<serial>/...`（服务端算好，前端不再推） */
    path: string;
    online: boolean;
}

export interface ActorSummaryRow {
    actorId: string;
    canonicalName: string;
    avatarUrl: string | null;
    avatarSig: string | null;
    avatarSource: string | null;
    updatedAt: number | null;
    workCount: number;
    /** bin 里的缩略图键（`t-<sig>.enc`）；离线也有图。null = 还没头像 */
    avatarThumb: string | null;
}

export interface ActorWorkRow {
    workKey: string;
    title: string | null;
    releaseDate: string | null;
    roleOrder: number;
    source: string;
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
    locations: WorkLocationRow[];
    actors: WorkActorRow[];
}

export interface MissingActorWorkRow {
    workKey: string;
    title: string | null;
    metaSource: string | null;
    createdAt: number | null;
    locations: WorkLocationRow[];
}

export async function fetchActors(q = ''): Promise<ActorSummaryRow[]> {
    const res = await getAction(`${API_BASE}/library/actors?q=${encodeURIComponent(q)}`);
    return (res?.actors ?? []) as ActorSummaryRow[];
}

export async function fetchActor(id: string): Promise<ActorDetailRow | null> {
    const res = await getAction(`${API_BASE}/library/actor?id=${encodeURIComponent(id)}`);
    return (res?.actor ?? null) as ActorDetailRow | null;
}

export async function mergeActorsApi(fromActorId: string, toActorId: string): Promise<ActorDetailRow | null> {
    const res = await postAction(`${API_BASE}/library/actors/merge`, { fromActorId, toActorId });
    return (res?.actor ?? null) as ActorDetailRow | null;
}

export async function fetchMissingActorWorks(): Promise<MissingActorWorkRow[]> {
    const res = await getAction(`${API_BASE}/library/works/missing-actors`);
    return (res?.works ?? []) as MissingActorWorkRow[];
}

export async function assignWorkActors(
    workKey: string,
    actorIds: string[],
    newActorNames: string[],
): Promise<WorkActorRow[]> {
    const res = await postAction(`${API_BASE}/library/work/actors`, { workKey, actorIds, newActorNames });
    return (res?.work?.actors ?? []) as WorkActorRow[];
}

/** 按番号（或盘内位置）取作品资料；没入库返回 null（不是错误） */
export async function fetchWorkDetail(key: string): Promise<WorkDetailRow | null> {
    if (!key) return null;
    const res = await getAction(`${API_BASE}/library/work?key=${encodeURIComponent(key)}`);
    return (res?.work ?? null) as WorkDetailRow | null;
}

/**
 * 按**盘上位置**取作品资料（点卡片时手上只有路径，没有番号）。
 * 传的是该条目在盘上的完整位置：在线盘是绝对路径 `H:/影片/SSIS-001`，
 * 离线盘是只读锚点 `#<serial>/影片/SSIS-001` —— 换算成 serial + 盘内相对路径由服务端做
 * （盘表只有它认识；前端自己猜 serial 会静默猜错）。
 * 没入库返回 null —— 调用方据此决定"进详情"还是"直接看图"。
 */
export async function fetchWorkByPath(diskPath: string): Promise<WorkDetailRow | null> {
    if (!diskPath) return null;
    const res = await getAction(`${API_BASE}/library/work?path=${encodeURIComponent(diskPath)}`);
    return (res?.work ?? null) as WorkDetailRow | null;
}

export async function fillActorAvatars(actorIds?: string[]): Promise<{ jobId: string | null; total: number; message?: string }> {
    return await postAction(`${API_BASE}/library/actors/avatars/fill`, { actorIds });
}
