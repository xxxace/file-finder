/**
 * 「演员」页 / 预览资料卡 共用的领域库访问层
 * ---------------------------------------------------------------------------
 * 三个页面（演员页、演员详情抽屉、预览浮层）都要读同一批端点，
 * 把它们收在这里：**地址口径与字段形状只有一份**，页面只负责画。
 */
import { API_BASE, deletAction, getAction, postAction } from '@/utils/request';

export type ActorGender = 'female' | 'male' | 'unknown';

export interface WorkLocationRow {
    serial: string;
    relPath: string;
    kind: string;
    /** 盘别名（主人手录的）；离线时用它替代 serial 显示，没录过就是 null */
    label?: string | null;
    /** 在线盘的真实路径 / 离线盘的只读锚点 `#<serial>/...`（服务端算好，前端不再推） */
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
    /** 用户标记「抓不到，别再自动补」：全量补排除 + 显示内置占位图 */
    avatarSkip?: boolean;
    /**
     * 是否在演员墙上 —— **服务端算好的**（男演员 / 手动移出 都算不在墙上）。
     * 前端不要再自己拼 `gender === 'male'`，判据只有服务端一份。
     */
    onWall?: boolean;
    updatedAt: number | null;
    workCount: number;
    /**
     * 别名原文。**随列表下发**是为了让搜索在本地做（拼音 + 别名 + 主名一条判据）；
     * 不传关键词给服务端 —— 那一趟 SQL 里没有拼音，`ssy` 搜不到「三上悠亚」。
     */
    aliasRaw?: string[];
    /** bin 里的缩略图键（`t-<sig>.enc`）；离线也有图。null = 还没头像 */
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
    /** 主人手改过、因而不被重抓覆盖的字段名（`title` / `director` / `studio` / `series` / `summary` / `tags`） */
    manualFields?: string[];
    locations: WorkLocationRow[];
    actors: WorkActorRow[];
}

export interface MissingActorWorkRow {
    workKey: string;
    title: string | null;
    metaSource: string | null;
    createdAt: number | null;
    /** bin 缩略图键；null = 缓存没封面。服务端零读盘解析（cache/bin sqlite） */
    coverThumb: string | null;
    locations: WorkLocationRow[];
}

/**
 * 演员墙全量（0 部作品的也在里面 —— 恢复一位 0 部演员时，两个清单必须都能看见她）。
 *
 * **不带关键词**：搜索在渲染层做（`actorSearch.ts`），一次拿全、之后逐键本地过滤。
 */
export async function fetchActors(): Promise<ActorSummaryRow[]> {
    const res = await getAction(`${API_BASE}/library/actors`);
    return (res?.actors ?? []) as ActorSummaryRow[];
}

/**
 * 「已移出」清单 = 抓来的男演员 + 主人手动移出的（含女演员）。
 * 与墙上那份**互斥且互补**：判据只在服务端写一次（listActors 的 scope）。
 * 这里不要 works 门槛 —— 0 部作品的也得能看见、能恢复。
 */
export async function fetchHiddenActors(): Promise<ActorSummaryRow[]> {
    const res = await getAction(`${API_BASE}/library/actors?scope=hidden`);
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
): Promise<{ actorIds: string[]; actors: WorkActorRow[] }> {
    const res = await postAction(`${API_BASE}/library/work/actors`, { workKey, actorIds, newActorNames });
    return {
        // actorIds = 本次实际绑定的 id（含新建解析出来的）——批量撤销按它循环 unlink
        actorIds: (res?.actorIds ?? []) as string[],
        actors: (res?.work?.actors ?? []) as WorkActorRow[],
    };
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

/**
 * 批量补头像。
 * - 传 `actorIds` = 只补这几位（显式单人 / 重试失败）。
 * - 不传 = 补**当前页签**那份名单里没头像的（`scope`），由服务端生成，前端不猜。
 */
export async function fillActorAvatars(
    actorIds?: string[],
    includeExisting = false,
    scope?: 'wall' | 'hidden',
): Promise<{ jobId: string | null; total: number; message?: string }> {
    return await postAction(`${API_BASE}/library/actors/avatars/fill`, {
        actorIds,
        includeExisting,
        scope,
    });
}

export async function fetchAvatarFillJob(jobId: string): Promise<AvatarFillJobSnapshot | null> {
    const res = await getAction(`${API_BASE}/assistant/jobs?id=${encodeURIComponent(jobId)}`);
    return (res?.job ?? null) as AvatarFillJobSnapshot | null;
}

/**
 * 清除一部作品的资料（不动盘上文件）。
 * 返回各表实际删掉的行数 —— 界面拿它说"清了几项"，而不是一句"已完成"。
 */
export async function clearWorkMetaApi(workKey: string): Promise<{
    works: number; actors: number; tags: number; hits: number;
}> {
    const res = await postAction(`${API_BASE}/library/work/meta/clear`, { workKey });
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
    await postAction(`${API_BASE}/library/actor/gender`, { actorId, gender });
}

/**
 * 移出 / 恢复到演员墙。
 * 移出时可带 `gender`：界面上的「标为男/女演员并移出墙外」是一个动作，落库也是一次事务。
 * 恢复不用带 gender —— 当初按男演员移出的那条，服务端会一并撤掉标记。
 */
export async function setActorWallHiddenApi(
    actorId: string,
    hidden: boolean,
    gender?: ActorGender,
): Promise<void> {
    await postAction(`${API_BASE}/library/actor/wall-hidden`, { actorId, hidden, gender });
}

export async function setActorAvatarApi(actorId: string, payload: { filePath?: string; url?: string; sig?: string; clear?: boolean }): Promise<{ sig: string | null; avatarThumb: string | null }> {
    return await postAction(`${API_BASE}/library/actor/avatar`, { actorId, ...payload });
}

export interface AvatarCandidateRow {
    sig: string;
    source: string | null;
    createdAt: number | null;
    /** bin 里的缩略图键（`t-<sig>.enc`） */
    avatarThumb: string | null;
}

/** 这人用过的头像（合并带过来的也在里面）——「更换头像」里那排缩略图 */
export async function fetchAvatarCandidates(actorId: string): Promise<AvatarCandidateRow[]> {
    const res = await getAction(`${API_BASE}/library/actor/avatar/candidates?actorId=${encodeURIComponent(actorId)}`);
    return (res?.candidates ?? []) as AvatarCandidateRow[];
}

/** 标记 / 撤销「抓不到头像」：全量补不再带上她，墙上显示内置占位图 */
export async function setActorAvatarSkipApi(actorId: string, skip: boolean): Promise<void> {
    await postAction(`${API_BASE}/library/actor/avatar-skip`, { actorId, skip });
}

export async function clearAllActorAvatarsApi(): Promise<{ cleared: number }> {
    return await postAction(`${API_BASE}/library/actors/avatars/clear`, {});
}

export async function unlinkWorkActorApi(workKey: string, actorId: string): Promise<void> {
    await postAction(`${API_BASE}/library/work/actors/unlink`, { workKey, actorId });
}

export async function removeActorAliasApi(actorId: string, aliasNorm: string): Promise<void> {
    await postAction(`${API_BASE}/library/actor/alias/remove`, { actorId, aliasNorm });
}

/** 加一个别名。写法已被别人占用时后端回 409（抛出），提示里会点名那位演员。 */
export async function addActorAliasApi(actorId: string, alias: string): Promise<void> {
    await postAction(`${API_BASE}/library/actor/alias/add`, { actorId, alias });
}

/** 合并的逆操作：把一条 `merge` 来源的别名拆回独立演员（账上那些作品一起还回去）。 */
export async function splitActorAliasApi(actorId: string, aliasNorm: string): Promise<{ actorId: string; movedWorks: number }> {
    const res = await postAction(`${API_BASE}/library/actor/alias/split`, { actorId, aliasNorm });
    return { actorId: res?.actorId, movedWorks: res?.movedWorks ?? 0 };
}

/** 可手改的作品字段（与服务端 `MANUAL_WORK_FIELDS` 同一份白名单） */
export type WorkMetaField = 'title' | 'releaseDate' | 'duration' | 'director' | 'studio' | 'series' | 'summary' | 'tags';

/**
 * 手改作品资料：只传改过的字段，其余不动。
 * `unlock` 只解除"重抓不覆盖"的保护、不改变值。
 */
export async function updateWorkMetaApi(
    workKey: string,
    patch: Partial<Record<WorkMetaField, string | string[] | null>>,
    unlock: string[] = [],
): Promise<{ manualFields: string[] }> {
    const res = await postAction(`${API_BASE}/library/work/meta`, { workKey, patch, unlock });
    return { manualFields: (res?.manualFields ?? []) as string[] };
}

/**
 * 从零补：优先传已知番号，缺失时把卡片路径递上去让服务端用番号解析器推。
 */
export async function createWorkMetaApi(
    target: string | { workKey?: string; fromPath?: string },
    patch: Partial<Record<WorkMetaField, string | string[] | null>>,
): Promise<{ workKey: string; manualFields: string[] }> {
    const payload = typeof target === 'string'
        ? { fromPath: target, patch }
        : { workKey: target.workKey, fromPath: target.fromPath, patch };
    const res = await postAction(`${API_BASE}/library/work/meta`, payload);
    return {
        workKey: String(res?.workKey ?? ''),
        manualFields: (res?.manualFields ?? []) as string[],
    };
}

/**
 * 演员资料的**唯一表单入口**（新建与编辑同一件事）。
 * 新建撞到别人的写法 ⇒ 后端 409（该去合并），这里照常抛出。
 */
export async function upsertActorProfileApi(input: {
    actorId?: string | null;
    canonicalName: string;
    gender?: 'female' | 'male' | 'unknown';
    bio?: Record<string, string | string[]>;
    /** 别名列表（新建写入；编辑传了才同步，保护 merge 别名） */
    aliases?: string[];
    /** 头像网址：新建时可直接给；本地图片创建后在主页「更换头像」上传 */
    avatarUrl?: string;
}): Promise<{ actorId: string; canonicalName: string; created: boolean; avatarFailed?: boolean }> {
    const res = await postAction(`${API_BASE}/library/actor/profile`, input);
    return {
        actorId: String(res?.actorId ?? ''),
        canonicalName: String(res?.canonicalName ?? input.canonicalName),
        created: Boolean(res?.created),
        avatarFailed: Boolean(res?.avatarFailed),
    };
}

/** 「未入库」清单的一行：缓存里认得出番号、但 `works` 表里还没有的目录 */
export interface NotInLibraryRow {
    workKey: string;
    /** 缩略图名（`t-<sig>.enc`，走 /thumb 出口）—— 与演员作品页的 coverThumb 同一套 */
    coverThumb?: string | null;
    locations: WorkLocationRow[];
}

/** 缓存里认得出番号、但还没入库的目录（从零补的候选清单） */
export async function fetchWorksNotInLibrary(): Promise<NotInLibraryRow[]> {
    const res = await getAction(`${API_BASE}/library/works/not-in-library`);
    return (res?.works ?? []) as NotInLibraryRow[];
}
