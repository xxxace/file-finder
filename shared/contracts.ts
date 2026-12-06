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
