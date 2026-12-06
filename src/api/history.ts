import { apiGet, apiPost } from '@/utils/request';
import type {
    BrowseHistoryWithPagination,
    GlobalSearchSort,
    SortOrder,
    WiredFileInfo,
} from '../../shared/contracts';

export interface HistoryQueryParams {
    serial?: string;
    path?: string;
    pageNo?: number;
    pageSize?: number;
    sort?: string;
    dir?: string;
}

export interface SearchAllResult {
    items: WiredFileInfo[];
    total: number;
    truncated: boolean;
}

export async function fetchHistory(params: HistoryQueryParams = {}): Promise<BrowseHistoryWithPagination> {
    const qs = new URLSearchParams();
    if (params.serial) qs.set('serial', params.serial);
    if (params.path) qs.set('path', params.path);
    if (params.pageNo !== undefined) qs.set('pageNo', String(params.pageNo));
    if (params.pageSize !== undefined) qs.set('pageSize', String(params.pageSize));
    if (params.sort) qs.set('sort', params.sort);
    if (params.dir) qs.set('dir', params.dir);
    qs.set('_t', String(Date.now()));
    return apiGet<BrowseHistoryWithPagination>(`/getHistory?${qs.toString()}`);
}

export async function removeHistoryBatch(ids: string[]): Promise<{ removed: number; message: string }> {
    return apiPost('/removeHistoryBatch', { ids });
}

export async function searchAll(params: {
    q: string;
    limit?: number;
    sort?: GlobalSearchSort;
    order?: SortOrder;
}): Promise<SearchAllResult> {
    const qs = new URLSearchParams({ q: params.q });
    if (params.limit !== undefined) qs.set('limit', String(params.limit));
    if (params.sort) qs.set('sort', params.sort);
    if (params.order) qs.set('order', params.order);
    return apiGet<SearchAllResult>(`/searchAll?${qs.toString()}`);
}
