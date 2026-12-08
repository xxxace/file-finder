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
}

export type WiredBase = Omit<FileInfo, 'sig' | 'srcMtime' | 'srcBytes'>;

export type WiredFileInfo = WiredBase & {
    /** 网格图片名（`t-<sig>.enc`）。为空表示无图 */
    thumb?: string;
    folderRole?: FolderRole;
    /** 预览大图名（`p-<sig>.enc`） */
    preview?: string;
    /** 预览大图此刻是否已存在于本地 */
    previewReady?: boolean;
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

export type LibraryTab = 'works' | 'actors';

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
