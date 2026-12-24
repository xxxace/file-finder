/**
 * 前后端共享 API 契约与核心领域类型（纯类型定义，零运行时依赖）
 * ===========================================================================
 * 约束：本文件只允许 `export type` / `export interface`，严禁引入 `node:*` 或 DOM。
 * 渲染层（`src/`）与服务端（`electron/`）统一从这里取类型，禁止 `src/` 直接
 * `import type ... electron/server/*`。
 */

// ── 统一 HTTP JSON 响应信封 ────────────────────────────────────────────────

export interface ApiSuccess<T = unknown> {
    code: 200;
    data: T;
}

export interface ApiErrorBody {
    code: number;
    error: string;
    kind?: string;
    jobId?: string;
    detail?: unknown;
    [key: string]: unknown;
}

export type ApiResponse<T = unknown> = ApiSuccess<T> | ApiErrorBody;

// ── 浏览 / 缓存条目 ────────────────────────────────────────────────────────

export type OpenMode = 'cover' | 'folder';

export type FileKind = 'folder' | 'work' | 'image' | 'video' | 'file';

export type FolderRole = 'person' | 'category';

export interface FileInfoFiles {
    name: string;
    size: number;
}

export interface FileInfo {
    /** 盘内相对路径（存储态不含盘符；下发态才会拼盘符或只读锚点） */
    dir: string;
    /** 显示名。封面条目取封面图文件名（不含扩展名），目录取目录名 */
    name: string;
    isDirectory: boolean;
    ext?: string;
    /** 封面文件夹里的其它文件（含视频）。只有 cover 收敛出来的条目才有 */
    files?: FileInfoFiles[];
    type: FileKind;
    folderRole?: FolderRole;
    /** 字节数。封面条目是目录内所有文件之和 */
    size: number;
    /** 缩略图内容指纹（sha1），仅供服务端内部拼键与判重，不下发 */
    sig?: string;
    /** 封面源图自身字节数 */
    srcBytes?: number;
    /** 封面源图 mtimeMs */
    srcMtime?: number;
    /**
     * 缩略图生成状态（只对 image / video / work 条目有意义）：
     * - 'pending'：等后台补图队列生成（快速扫描留下的占位，下次打开会续补）
     * - 'failed'：试过但生成不出（坏文件等），不再自动重试；重新扫描会再当 pending 试一次
     * - 无值：已处理（有 sig 或本就不需要图）
     */
    rendition?: 'pending' | 'failed';
}

export type WiredBase = Omit<FileInfo, 'sig' | 'srcMtime' | 'srcBytes' | 'rendition'>;

/** `/folderThumbs` 增量补图：一张卡对回网格（key = `dir/name`）所需的最小状态 */
export interface FolderThumbState {
    dir: string;
    name: string;
    ext?: string;
    type: FileKind;
    thumb?: string;
    preview?: string;
    previewReady?: boolean;
    thumbPending?: boolean;
}

export interface FolderThumbsResult {
    /** 还差几张没出图（0 = 前端停止轮询） */
    pending: number;
    items: FolderThumbState[];
    /** 写回缓存失败等导致补图停摆 ⇒ 前端本轮停止轮询，下次打开再续 */
    stalled?: boolean;
}

export type WiredFileInfo = WiredBase & {
    /** 网格图片名（`t-<sig>.enc`）。为空表示无图 */
    thumb?: string;
    folderRole?: FolderRole;
    /** 预览大图名（`p-<sig>.enc`） */
    preview?: string;
    /** 预览大图此刻是否已存在于本地 */
    previewReady?: boolean;
    /** 缩略图还在后台补（前端据此轮询 `/folderThumbs`，出图后原地替换） */
    thumbPending?: boolean;
    /** 收藏夹条目专属：所属移动硬盘在线，但缓存与磁盘中已确认不存在 */
    missing?: boolean;
    /** 跨盘全局搜索结果专属：所属盘标签 */
    diskLabel?: string;
    /** 跨盘全局搜索结果专属：所在缓存文档的盘内相对路径 */
    cacheRelPath?: string;
};

// ── 缓存元数据 / 历史 / 漫游 / 全局搜索 ─────────────────────────────────────

export interface SearchCache {
    _id?: string;
    v: number;
    serial: string;
    relPath: string;
    mode: OpenMode;
    count: number;
    data: FileInfo[];
    create_at: string;
    dirMtime?: number;
}

export type CacheMeta = Omit<SearchCache, 'data'>;

export interface Pagination {
    total: number;
    current: number;
    size: number;
}

export interface BrowseHistoryRow extends CacheMeta {
    bytes?: number;
    path: string;
    online: boolean;
}

export interface BrowseHistory {
    records: BrowseHistoryRow[];
}

export type BrowseHistoryWithPagination = Pagination & BrowseHistory;

export interface TunnelCoverItem {
    id: string;
    name: string;
    dir: string;
    relPath: string;
    key: string;
    serial: string;
    sig: string;
    type: string;
    ext?: string;
    size?: number;
    files?: FileInfo['files'];
}

export type GlobalSearchSort = 'relevance' | 'name' | 'disk' | 'size';

export type SortOrder = 'asc' | 'desc';

// ── 清单（收藏夹） ────────────────────────────────────────────────────────

export interface CardSnapshot {
    dir: string;
    name: string;
    ext?: string;
    type: FileKind;
    folderRole?: FolderRole;
    size: number;
    /** 卡片图片名（`t-<sig>.enc`） */
    thumb?: string;
    files?: { name: string; size: number }[];
}

export const GENERIC_COVER_NAMES: readonly string[] = [
    'cover', 'folder', 'front', 'avatar', 'thumb', 'thumbnail',
    'poster', 'default', 'preview', 'fanart', 'back', 'cd', 'disc',
];

// ── 磁盘列表（/getDisks） ───────────────────────────────────────────────────

export interface DiskTop {
    relPath: string;
    name: string;
    path: string;
    count: number;
}

export interface DiskRow {
    serial: string;
    drive: string;
    label: string;
    online: boolean;
    folders: number;
    covers: number;
    lastScanAt: string;
    lastSeenAt: string;
    tops: DiskTop[];
}

export interface DiskStats {
    disks: number;
    folders: number;
    entries: number;
    bytes: number;
    dbBytes?: number;
    binCount?: number;
    binBytes?: number;
    lastScanAt: string;
}

export interface DisksResponse {
    disks: DiskRow[];
    duplicated: string[];
    stats: DiskStats | null;
}

// ── 领域库（/library/*） ───────────────────────────────────────────────────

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

export interface ActorProfileOverride {
    actorId: string;
    providerId: string;
    manualUrl: string | null;
    selectedMinnanoId: string | null;
    searchWord: string | null;
    note: string | null;
    deprecated: boolean;
    updatedAt: number;
}

export interface ActorDetailRow extends ActorSummaryRow {
    bioJson: string | null;
    manualFields?: string[];
    override?: ActorProfileOverride | null;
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

// ── 领域库 · Phase 2 归一化片库（作品 | 演员）跨层契约 ─────────────────────
//
// 筛选状态走 wire（请求体）而不是前端私有 UI 状态：后端检索、状态引擎与
// 侧栏/胶囊条共用同一份定义，改字段名必须先改这里。

export type FilterMatchMode = 'all' | 'any';

export interface NumericRange {
    min?: number;
    max?: number;
}

export type LibrarySortMode = 'release_desc' | 'release_asc' | 'created_desc' | 'work_key_asc';

export type LibraryTab = 'works' | 'actors' | 'scrape';

export interface LibraryMultiValueFilter {
    values: string[];
    /** 组内逻辑：`all` = AND，`any` = OR */
    mode: FilterMatchMode;
}

/**
 * 演员身材筛选。**不含年龄** —— 年龄不是身材字段。
 * 三围/身高用区间而非枚举：facets 只下发 min/max 边界。
 */
export interface ActorBodyFilter {
    cups?: string[];
    heightCm?: NumericRange;
    bustCm?: NumericRange;
    waistCm?: NumericRange;
    hipCm?: NumericRange;
}

/**
 * 作品/演员检索的多维筛选状态（`q` 与各维度之间恒为 AND）。
 * 判据：只有 `tags` / `actors` 带组内 `mode`；`years` / `studios` / `series` /
 * `directors` 是纯字符串数组、**组内固定 OR** —— 四者都是作品上的单值字段，
 * 组内 AND 必然恒空。
 */
export interface LibraryFilterState {
    q?: string;
    /** 前端根据 actorSearch 拼音首字母命中后附带的演员 ID 列表，协同 q 查片 */
    pinyinActorIds?: string[];
    tags?: LibraryMultiValueFilter;
    actors?: LibraryMultiValueFilter;
    years?: string[];
    studios?: string[];
    series?: string[];
    directors?: string[];
    actorBody?: ActorBodyFilter;
    onlineOnly?: boolean;
    missingActorsOnly?: boolean;
}

// ── GET /library/facets ────────────────────────────────────────────────────

export interface LibraryFilterTagOption {
    key: string;
    label: string;
    count: number;
}

export interface LibraryFilterTextOption {
    value: string;
    count: number;
}

export interface LibraryFacetActorOption {
    actorId: string;
    canonicalName: string;
    aliasRaw: string[];
    workCount: number;
    avatarThumb: string | null;
}

export interface LibraryNumericBounds {
    min: number | null;
    max: number | null;
}

export interface LibraryFacetsResponse {
    actors: LibraryFacetActorOption[];
    tags: LibraryFilterTagOption[];
    years: LibraryFilterTextOption[];
    studios: LibraryFilterTextOption[];
    series: LibraryFilterTextOption[];
    directors: LibraryFilterTextOption[];
    cups: LibraryFilterTextOption[];
    /** 缺省维度（该库无数据）两端同为 `null`；UI 据 null 隐藏区间滑杆 */
    ranges: {
        heightCm: LibraryNumericBounds;
        bustCm: LibraryNumericBounds;
        waistCm: LibraryNumericBounds;
        hipCm: LibraryNumericBounds;
    };
}

// ── POST /library/works/query · POST /library/actors/query ──────────────────

export interface LibraryWorkActorChip {
    actorId: string;
    canonicalName: string;
    gender?: ActorGender;
    avatarThumb?: string | null;
}

export interface LibraryWorkItem {
    workKey: string;
    title: string | null;
    releaseDate: string | null;
    duration: string | null;
    director: string | null;
    studio: string | null;
    series: string | null;
    tags: string[];
    actors: LibraryWorkActorChip[];
    coverThumb: string | null;
    coverPreview: string | null;
    playPath: string | null;
    online: boolean;
    locations: WorkLocationRow[];
}

export interface LibraryWorksQueryRequest {
    filter?: LibraryFilterState;
    sort?: LibrarySortMode;
    offset?: number;
    limit?: number;
}

export interface LibraryWorksQueryResponse {
    items: LibraryWorkItem[];
    total: number;
    offset: number;
    limit: number;
}

export interface LibraryActorsQueryRequest {
    filter?: LibraryFilterState;
    scope?: 'wall' | 'hidden';
}

export interface LibraryActorsQueryResponse {
    actors: ActorSummaryRow[];
    total: number;
}

// ── 已激活筛选胶囊（UI 侧复用） ─────────────────────────────────────────────

export type ActiveFilterChipKind =
    | 'q'
    | 'tag'
    | 'actor'
    | 'year'
    | 'studio'
    | 'series'
    | 'director'
    | 'cup'
    | 'range'
    | 'flag';

export interface ActiveFilterChip {
    id: string;
    group: string;
    label: string;
    kind: ActiveFilterChipKind;
    value?: string;
}

// ── 管理助手 · 元数据抓取与任务状态（纯类型契约） ────────────────────────────

export interface ExtractedActor {
    name: string;
    link?: string;
    gender?: ActorGender;
}

/**
 * 从页面抽出的原始字段值（试跑面板、HTTP 抓取、scrape_hits 共用）。
 * `imgCount` / `sampleSrcs` 用于排查「页面取到没 / 选择器对不对」。
 */
export interface ExtractedFields {
    cover?: string;
    title?: string;
    actors?: ExtractedActor[];
    releaseDate?: string;
    duration?: string;
    director?: string;
    studio?: string;
    series?: string;
    tags?: string[];
    summary?: string;
    imgCount: number;
    sampleSrcs: string[];
}

export type AssistantJobKind =
    | 'grab'
    | 'challenge'
    | 'apply'
    | 'avatar'
    | 'avatar-fill'
    | 'frame'
    | 'metadata-http'
    | 'actor-profile-http';

export type AssistantJobStatus = 'running' | 'paused' | 'done' | 'cancelled' | 'error';

export type ScrapeJobStatus = AssistantJobStatus | 'interrupted';

export type ScrapeJobItemStatus = 'queued' | 'running' | 'ok' | 'no-id' | 'no-match' | 'blocked' | 'bad-cover' | 'error';

export type ScrapeFailureReason = 'ok' | 'not_found' | 'ambiguous' | 'blocked' | 'error' | 'parse' | 'quality';

export type ScrapeBlockedKind = 'login' | 'cf' | '403' | '429' | '5xx' | 'tls' | '4xx';

export type ScrapeEventLevel = 'info' | 'warn' | 'error';

export type ScrapeEventScope = 'job' | 'work' | 'http' | 'parse' | 'retry' | 'cookie' | 'db' | 'merge';

export interface ScrapeEvent {
    ts: number;
    level: ScrapeEventLevel;
    scope: ScrapeEventScope;
    action: string;
    workKey?: string;
    data?: Record<string, unknown>;
}

export interface ScrapeEventRecord extends ScrapeEvent {
    eventId: number;
    jobId: string;
}

export type MetadataCoverAction = 'replaced' | 'filled' | 'offline' | 'failed';

export interface MetadataHttpRow {
    writeRel: string;
    name?: string;
    kind?: 'dir' | 'file' | 'cover';
    query: string;
    workKey: string;
    status: 'ok' | 'no-id' | 'no-match' | 'blocked' | 'bad-cover' | 'error';
    hitSite: string | null;
    route: 'javdb-http';
    coverUrl: string | null;
    coverAction?: MetadataCoverAction;
    coverMessage?: string;
    title: string | null;
    publisher?: string | null;
    metadata?: ExtractedFields;
    blockedSite?: string;
    blockedUrl?: string;
    message?: string;
    persistedAt: number | null;
    cacheWrittenAt: number | null;
    reason: ScrapeFailureReason;
    blockedKind?: ScrapeBlockedKind | null;
    durations: { searchMs: number; detailMs: number | null; totalMs: number };
    hitCache: boolean;
    errorDetail?: string;
}

export interface MetadataHttpTarget {
    kind: 'file' | 'dir' | 'cover' | 'person';
    dir: string;
    name: string;
    writeRel: string;
    workRel?: string;
    srcRel?: string;
    hasVideo?: boolean;
    query?: string;
    serial?: string;
}

export interface MetadataHttpOptions {
    retryFailed?: boolean;
    retryTombstones?: boolean;
    includePartial?: boolean;
    resumeJobId?: string;
    providers?: string[];
}

export interface MetadataScanTarget extends MetadataHttpTarget {
    serial?: string;
    inLibrary?: boolean;
    hasMetadata?: boolean;
    isPartial?: boolean;
    isTombstone?: boolean;
    missingFieldCount?: number;
    missingFields?: string[];
}

export type ScrapePaceKind = 'pace' | 'long-tail' | 'long-break' | 'cooldown';

/** 每 N 个实际出网的 work 触发一次长休（对齐 Python 离线脚本 `idx % 12`）。 */
export const SCRAPE_LONG_BREAK_EVERY = 12;

/** ETA 粗估用的默认单部耗时（含节拍等待的提示值）。 */
export const SCRAPE_ETA_WORK_HINT_MS = 35_000;

export interface MetadataHttpJobSnapshot {
    id: string;
    kind: AssistantJobKind;
    status: AssistantJobStatus;
    progress: {
        total: number;
        processed: number;
        hits: number;
        misses: number;
        blocked: number;
        current: string;
    };
    rows: MetadataHttpRow[];
    events?: ScrapeEvent[];
    inflight: string[];
    message: string;
    startedAt: number;
    endedAt: number | null;
    cooldownUntil?: number | null;
    nextPaceAt?: number | null;
    paceKind?: ScrapePaceKind | null;
    consecutiveBlocks?: number;
}

export interface ScrapeArchiveRecord {
    workKey: string;
    providerId: string;
    raw: unknown;
    durations: unknown;
    updatedAt: number;
}

export interface StartMetadataHttpBody extends MetadataHttpOptions {
    kind?: AssistantJobKind;
    serial: string;
    relPath?: string;
    targets?: MetadataHttpTarget[];
}

export interface ScrapeJobRecord<TOptions = MetadataHttpOptions> {
    jobId: string;
    kind: AssistantJobKind;
    status: ScrapeJobStatus;
    serial: string | null;
    scope: string | null;
    total: number;
    processed: number;
    hits: number;
    misses: number;
    blocked: number;
    cooldownUntil: number | null;
    nextPaceAt: number | null;
    /** 已完成且确实出网过的 work 组数（断点续跑恢复长休节拍用） */
    netIdx?: number;
    /** 连续站点拦截组数（断点续跑恢复熔断计数用） */
    consecutiveBlocks?: number;
    /** 连续短期网络异常组数（断点续跑恢复退避计数用） */
    consecutiveTransient?: number;
    options: TOptions | null;
    message: string | null;
    startedAt: number;
    updatedAt: number;
    endedAt: number | null;
}

export interface ScrapeJobItemRow<TTarget = MetadataHttpTarget, TRow = MetadataHttpRow> {
    jobId: string;
    seq: number;
    workKey: string;
    writeRel: string;
    target: TTarget;
    status: ScrapeJobItemStatus;
    reason: ScrapeFailureReason | null;
    hitSite: string | null;
    blockedKind: ScrapeBlockedKind | null;
    errorDetail: string | null;
    attempts: number;
    row: TRow | null;
    updatedAt: number;
    /** 仅查询返回时由缓存索引零读盘补全，供任务列表缩略图与大图预览复用 */
    coverThumb?: string | null;
    coverPreview?: string | null;
}

// ── minnano 演员资料抓取与人工裁定契约 ───────────────────────────────────────

export interface ActorProfileCandidate {
    id: string;
    name: string;
    kana: string;
    romaji: string;
    url: string;
    note?: string;
}

export type ActorProfileMatchSubtype =
    | 'equal'
    | 'contains'
    | 'override_id'
    | 'refresh'
    | 'zero_candidates'
    | 'no_name_match'
    | 'multiple_equal'
    | 'multiple_contains'
    | 'short_query'
    | 'truncated'
    | 'empty_query'
    | 'ref_conflict';

export interface ActorProfileTarget {
    actorId: string;
    writeRel: string;
    canonicalName: string;
    searchWord?: string;
}

export interface ActorProfileRow {
    writeRel: string;
    actorId: string;
    canonicalName: string;
    query: string;
    searchWord: string;
    workKey: string;
    status: ScrapeJobItemStatus;
    hitSite: string | null;
    route: 'minnano-http';
    minnanoId: string | null;
    minnanoName: string | null;
    filledCount: number;
    matchedBy?: 'equal' | 'contains' | 'override_id' | 'refresh' | null;
    matchSubtype?: ActorProfileMatchSubtype | string | null;
    candidates?: ActorProfileCandidate[];
    equalNames?: string[];
    containsNames?: string[];
    aliasConflicts?: string[];
    dupIds?: string[];
    blockedSite?: string;
    blockedUrl?: string;
    message?: string;
    persistedAt: number | null;
    reason: ScrapeFailureReason;
    blockedKind?: ScrapeBlockedKind | null;
    durations: { searchMs: number; detailMs: number | null; totalMs: number };
    hitCache: boolean;
    errorDetail?: string;
}

export interface ActorProfileOptions {
    actorIds?: string[];
    retryFailed?: boolean;
    /** retryFailed 时只重跑该类墓碑；缺省为全部 not_found/ambiguous */
    retrySubtype?: 'not_found' | 'ambiguous';
    refresh?: boolean;
    missingFields?: string[];
    limit?: number;
    resumeJobId?: string;
    searchWord?: string;
    searchWords?: Record<string, string>;
}

export interface ActorProfileJobSnapshot {
    id: string;
    kind: AssistantJobKind;
    status: AssistantJobStatus;
    progress: {
        total: number;
        processed: number;
        hits: number;
        misses: number;
        blocked: number;
        current: string;
    };
    rows: ActorProfileRow[];
    events?: ScrapeEvent[];
    inflight: string[];
    message: string;
    startedAt: number;
    endedAt: number | null;
    cooldownUntil?: number | null;
    nextPaceAt?: number | null;
    paceKind?: ScrapePaceKind | null;
    consecutiveBlocks?: number;
}

export interface ActorProfileScanCounts {
    pending: number;
    done: number;
    tombstone: number;
    refConflict: number;
    deprecated: number;
    hidden: number;
    male: number;
    noWork: number;
}

export type ActorProfileBucket = keyof ActorProfileScanCounts;

export interface ActorProfileScanCandidate {
    actorId: string;
    canonicalName: string;
    aliases: string[];
    workCount: number;
    onWall: boolean;
    minnanoId: string | null;
    bucket: ActorProfileBucket;
    override: ActorProfileOverride | null;
    /** tombstone 桶对应原因（供 retrySubtype 分组重试过滤） */
    tombstoneReason?: 'not_found' | 'ambiguous' | null;
    missingFields?: string[];
}

export interface ActorProfileScanResponse {
    candidates: ActorProfileScanCandidate[];
    counts: ActorProfileScanCounts;
}

export interface ActorProfilePendingItem {
    actorId: string;
    canonicalName: string;
    reason: 'not_found' | 'ambiguous' | 'ref_conflict' | 'override';
    subtype: string | null;
    searchWord: string | null;
    candidates: ActorProfileCandidate[];
    override: ActorProfileOverride | null;
}

export interface ActorProfilePendingResponse {
    items: ActorProfilePendingItem[];
}

export interface ActorProfileOverrideRequest {
    actorId: string;
    providerId?: string;
    selectedMinnanoId?: string | null;
    manualUrl?: string | null;
    searchWord?: string | null;
    note?: string | null;
    deprecated?: boolean;
    clear?: boolean;
}

export type ScrapeProxyMode = 'system' | 'custom' | 'direct';
export type ScrapeProxyProtocol = 'http' | 'socks5';

export interface ScrapeProxyConfig {
    mode: ScrapeProxyMode;
    protocol: ScrapeProxyProtocol;
    host: string;
    port: number | null;
}

export interface ScrapeProxyTestResult {
    ok: boolean;
    latencyMs: number;
    message: string;
}

/** 备份还原/合并时某一块附属数据并入失败（不静默吞成 0 计数，由界面如实提示） */
export interface AuxiliaryMergeError {
    part: 'disks' | 'playlists' | 'hits' | 'siteRules';
    message: string;
}

// ── 会话临时目录复核 / 实时监听 / 地址栏转正缓存 ─────────────────────────────

export interface FolderRevalidateResult {
    changed: boolean;
    missing?: boolean;
    offline?: boolean;
    cached?: boolean;
    items?: WiredFileInfo[];
}

export interface FolderCachePromotionResult {
    cached: boolean;
    count: number;
}

export interface FolderWatchDirtyEvent {
    path: string;
    serial: string;
    relPath: string;
    mode: OpenMode;
}
