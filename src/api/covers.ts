import { apiGet } from '@/utils/request';
import type { TunnelCoverItem } from '../../shared/contracts';

export interface CoversResponse {
    items: TunnelCoverItem[];
    total: number;
}

/** 查询全库或单盘已缓存作品封面列表（零读盘，仅查 cache.sqlite 内存索引） */
export async function fetchAllCovers(serial?: string): Promise<CoversResponse> {
    const qs = serial ? `?serial=${encodeURIComponent(serial)}` : '';
    const res = await apiGet<{ items?: unknown; total?: unknown }>(`/getAllCovers${qs}`);
    const items = Array.isArray(res?.items) ? (res.items as TunnelCoverItem[]) : [];
    const total = typeof res?.total === 'number' ? res.total : items.length;
    return { items, total };
}
