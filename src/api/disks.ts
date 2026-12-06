/**
 * 盘列表的唯一取数点（`POST/GET /getDisks`）。
 *
 * 为什么要有这个文件：同一份响应在 5 个地方各写了一遍取数 + 形状判断 ——
 *   `views/Cache/index.vue` · `views/Tunnel/index.vue` · `views/FileFinder/useHomeDisks.ts`
 *   · `views/FileFinder/AssistantCoverModal.vue` · `views/FileFinder/assistant/driveContext.ts`
 * 而 `/getDisks` 的响应是**平铺**的 `{ disks, duplicated, stats }`（没有 `code`/`data` 包装）。
 * 每处都要自己记住这件事 ⇒ 已经栽过一次：Tunnel 照抄时读了 `res.data?.disks`，条件恒假，
 * 页首盘下拉一直是空的（`Tunnel/index.vue` 的注释里留着这段）。
 *
 * 所以形状知识收在这里：**外面只看 `DiskRow`，不再看原始响应。**
 * 顺带把服务端两种历史写法（`letter` / `drive`、`name` / `label`）在入口处归一掉。
 */
import { apiGet, apiPost } from '@/utils/request';

/** 一块盘在缓存里的"最上层落点"之一（`tops`，首页卡片与提示用） */
export interface DiskTop {
    relPath: string;
    name: string;
    /** 可直接进屏的地址：在线 = 实时路径，离线 = 只读锚点 */
    path: string;
    count: number;
}

/** 盘列表里的一行（**已归一**：盘符一定有值、卷标一定存在、数字一定是数字） */
export interface DiskRow {
    serial: string;
    /** 在线盘符，如 `'H'`；离线为空串 */
    drive: string;
    /** 用户自定义的硬盘别名；没设过为空串 */
    label: string;
    online: boolean;
    /** 缓存过的目录条数 */
    folders: number;
    /** ⚠️ 历史包袱名：它是**条目数**（服务端把每条记录的 count 累加），不是"封面数" */
    covers: number;
    lastScanAt: string;
    /** 上次真的探到这块盘的时间；从没点过「刷新」时为空串 */
    lastSeenAt: string;
    tops: DiskTop[];
}

/** `/getDisks` 的只读汇总（缓存记录页顶部「总览」用；全是服务端内存里算的） */
export interface DiskStats {
    disks: number;
    folders: number;
    entries: number;
    /** 「缓存里记录到的字节之和」——是**扫描快照**，不是硬盘上的实时占用 */
    bytes: number;
    /** 库文件大小（本地文件）；拿不到就是 undefined */
    dbBytes?: number;
    binCount?: number;
    binBytes?: number;
    lastScanAt: string;
}

export interface DisksResponse {
    disks: DiskRow[];
    /** 卷序列号完全相同的盘组（整盘 Ghost 克隆会这样） */
    duplicated: string[];
    stats: DiskStats | null;
}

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
