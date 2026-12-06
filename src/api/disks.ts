/**
 * 盘列表的唯一取数点（`POST/GET /getDisks`）。
 *
 * 为什么要有这个文件：同一份盘列表响应曾散在多个页面各自解析与字段归一；
 * 统一收口到这里并用 `apiGet` 解包 `{ code: 200, data }` 后，**外面只看 `DiskRow`，不再看原始响应。**
 * 顺带把服务端两种历史写法（`letter` / `drive`、`name` / `label`）在入口处归一掉。
 */
import { apiGet, apiPost } from '@/utils/request';
import type { DiskRow, DiskStats, DiskTop, DisksResponse } from '../../shared/contracts';

export type { DiskRow, DiskStats, DiskTop, DisksResponse };

/** 服务端原始行：字段名有两套历史写法，只在这里认一次 */
interface RawDiskRow {
    serial?: string;
    drive?: string;
    letter?: string;
    label?: string;
    name?: string;
    online?: boolean;
    folders?: number;
    covers?: number;
    lastScanAt?: string;
    lastSeenAt?: string;
    tops?: DiskTop[];
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

function toDiskRow(raw: RawDiskRow): DiskRow {
    return {
        serial: str(raw.serial),
        drive: str(raw.drive || raw.letter),
        label: str(raw.label || raw.name),
        online: raw.online !== false,
        folders: num(raw.folders),
        covers: num(raw.covers),
        lastScanAt: str(raw.lastScanAt),
        lastSeenAt: str(raw.lastSeenAt),
        tops: Array.isArray(raw.tops) ? raw.tops : [],
    };
}

/**
 * 取盘列表。
 *
 * `refresh = true` 才让服务端真去重探一遍盘符（26 次 `stat`）；不带参数走的是主进程的
 * **进程内盘表缓存**，零读盘。插入/拔出盘之后主进程会自己重探并发 `ff-disks-changed`，
 * 所以页面**没有理由**在每次挂载时带 refresh。
 */
export async function fetchDisks(refresh = false): Promise<DisksResponse> {
    const res = await apiGet<{
        disks?: unknown;
        duplicated?: unknown;
        stats?: unknown;
    }>(`/getDisks${refresh ? '?refresh=true' : ''}`);

    const rawDisks = Array.isArray(res?.disks) ? (res.disks as RawDiskRow[]) : [];
    return {
        disks: rawDisks.filter((d) => d && typeof d === 'object').map(toDiskRow),
        duplicated: Array.isArray(res?.duplicated) ? (res.duplicated as string[]) : [],
        stats: (res?.stats ?? null) as DiskStats | null,
    };
}

export async function setDiskLabel(serial: string, label: string): Promise<{ serial: string; label: string }> {
    return apiPost('/setDiskLabel', { serial, label });
}
