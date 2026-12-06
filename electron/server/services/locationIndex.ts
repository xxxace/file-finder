/**
 * 作品位置索引 —— **从扫描缓存派生，不落库**（2026-12-02 主人拍的）。
 *
 * 背景：以前 `work_locations` 是一张被四处手写的表（抓取 / 搬文件 / 改名 / 读时自愈），
 * 结果必然漏（实测：缓存里 127 个名字出现在多处，表里只记了 57 个）。位置本来就是**派生值**：
 * 盘上有什么由扫描决定，缓存是那次扫描的快照，其余都只是它的拷贝。
 *
 * 现在只剩一条链：**扫描缓存 → 本索引 → 界面**。没有第二份要同步的东西。
 *
 * ⚠️ 为什么是"进程内索引"而不是"每次查询现算"：全量解压 231 篇文档 + 解析 16ms，
 *    每开一张卡都算一遍就是纯浪费。这里在**缓存写入后**（去抖 400ms）重建一次，查询是 O(1)。
 * ⚠️ **缓存为空时不推翻现有索引**：将来若加"清空缓存"，位置也不该瞬间全丢。
 * ⚠️ 重建失败保留旧索引：宁可位置旧一点（点开打不开 → 用户刷新），也不要突然一片空白。
 */
import { exportAllCacheDocs, onCacheChanged } from '../repos/cacheRepo';
import { parseTitle } from '../assistant/lib/match';
import { relOfPath } from '../assistant/lib/textNormalize';

export type LocationKind = 'work' | 'bare-file';

export interface DerivedLocation {
    serial: string;
    relPath: string;
    kind: LocationKind;
}

/** 缓存条目解码后的**我们需要的**那几个字段（不用整个 FileInfo，避免主进程内部循环依赖） */
interface CacheItem {
    name?: string;
    type?: string;
    dir?: string;
    ext?: string;
    files?: Array<{ name: string }>;
}

let byWork = new Map<string, DerivedLocation[]>();
let byPath = new Map<string, string>();
/** 不带盘号的路径 → 作品集合（只在"路径里没有盘符"的兜底分支用） */
let byRelOnly = new Map<string, Set<string>>();
let ready = false;
let dirty = false;
let dirtyEpoch = 0;
let building: Promise<void> | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;

/** 缓存写入通常是成批的（一次扫描几百篇）⇒ 等它静下来再重建一次，别每篇都算 */
const REBUILD_DELAY_MS = 400;

/**
 * @param allowEmpty 换了一个库时传 true：哪怕新库是空的，也要把旧索引丢掉
 *                   （否则换数据目录后，上一份目录的位置会"粘"在界面上）。
 */
export async function refreshLocationIndex(allowEmpty = false): Promise<void> {
    if (building) return building;
    const startEpoch = dirtyEpoch;
    building = (async () => {
        try {
            const docs = await exportAllCacheDocs();
            if (!docs.length && !allowEmpty) {
                // 普通情形（缓存被清空）：不动现有索引，见文件头第三条
                if (dirtyEpoch === startEpoch) dirty = false;
                ready = true;
                return;
            }

            const nextWork = new Map<string, DerivedLocation[]>();
            const nextPath = new Map<string, string>();
            const nextRelOnly = new Map<string, Set<string>>();

            for (const doc of docs) {
                const serial = String(doc.serial);
                const items = (Array.isArray(doc.data) ? doc.data : []) as unknown as CacheItem[];
                for (const it of items) {
                    const name = String(it.name ?? '');
                    if (!name) continue;
                    const id = parseTitle(name).id;
                    if (!id) continue;

                    /**
                     * 两种形态（实测 231 篇缓存里就这两种）：
                     *   · `files` 有内容 = 作品目录（封面在目录里，视频在 `files`，含老库的 type:'image'）
                     *   · `type:'video'` 且没有 files = 散在目录里的单个视频 ⇒ bare-file 作品
                     * 其余（folder / 单张图）不是作品，直接跳过。
                     */
                    const isWorkDir = Boolean(it.files && it.files.length) || it.type === 'work';
                    const isBareFile = !isWorkDir && it.type === 'video';
                    if (!isWorkDir && !isBareFile) continue;

                    const dir = it.dir || doc.relPath;
                    const rel = relOfPath(isBareFile ? `${dir}/${name}${it.ext ? `.${it.ext}` : ''}` : dir);
                    if (!rel) continue;

                    const loc: DerivedLocation = { serial, relPath: rel, kind: isWorkDir ? 'work' : 'bare-file' };
                    const list = nextWork.get(id) ?? [];
                    // 同一位置只留一条：一份文件被两条缓存记录命中时不该显示两行
                    if (!list.some((l) => l.serial === loc.serial && l.relPath === loc.relPath)) list.push(loc);
                    nextWork.set(id, list);
                    // 反查：物理位置 → 作品。大小写不敏感，与缓存的 rel_path_lower 口径一致
                    const relLower = rel.toLowerCase();
                    nextPath.set(`${serial.toUpperCase()}|${relLower}`, id);
                    const only = nextRelOnly.get(relLower) ?? new Set<string>();
                    only.add(id);
                    nextRelOnly.set(relLower, only);
                }
            }

            for (const list of nextWork.values()) list.sort((a, b) => a.serial.localeCompare(b.serial) || a.relPath.localeCompare(b.relPath));
            byWork = nextWork;
            byPath = nextPath;
            byRelOnly = nextRelOnly;
            if (dirtyEpoch === startEpoch) dirty = false;
        } catch (err) {
            // 保留上一份（见文件头第四条）
            console.warn('[locationIndex] 位置索引重建失败:', err);
        } finally {
            ready = true;
            building = null;
        }
    })();
    return building;
}

/** 一部作品的所有位置（已按 盘号 + 路径 排好） */
export function locationsOf(workKey: string): DerivedLocation[] {
    return byWork.get(workKey) ?? [];
}

/** 批量取（演员页一次列上百部） */
export function locationsForMany(workKeys: string[]): Map<string, DerivedLocation[]> {
    const out = new Map<string, DerivedLocation[]>();
    for (const key of workKeys) {
        const list = byWork.get(key);
        if (list && list.length) out.set(key, list);
    }
    return out;
}

/** 物理位置 → 作品（按路径找作品的那条路用它） */
export function workKeyAt(serial: string, relPath: string): string | undefined {
    const rel = relOfPath(relPath);
    if (!rel) return undefined;
    return byPath.get(`${String(serial).toUpperCase()}|${rel.toLowerCase()}`);
}

/**
 * 不带盘号的路径 → 作品（**只认唯一命中**）。
 * 两块盘放着同一条相对路径时宁可查不到，也不要张冠李戴 —— 与旧实现同一条判据。
 */
export function workKeysAtPath(relPath: string): string[] {
    const rel = relOfPath(relPath);
    if (!rel) return [];
    return [...(byRelOnly.get(rel.toLowerCase()) ?? [])];
}

/** 派生索引里的**全部**番号 —— "未入库"清单 = 这份 − works 表里已有的 */
export function allDerivedWorkKeys(): string[] {
    return [...byWork.keys()];
}

/** 异步入口（路由里 await 一次）：没建过、或者刚被标脏就重建 */
export async function ensureLocationsReady(): Promise<void> {
    let attempts = 0;
    while ((!ready || dirty) && attempts < 3) {
        if (building) {
            await building;
            continue;
        }
        attempts += 1;
        if (timer) {
            clearTimeout(timer);
            timer = null;
        }
        const allow = allowEmptyNext;
        allowEmptyNext = false;
        await refreshLocationIndex(allow);
    }
}

let allowEmptyNext = false;

function markDirty(reset = false): void {
    dirtyEpoch += 1;
    dirty = true;
    if (reset) allowEmptyNext = true;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
        timer = null;
        if (!dirty) return;
        if (building) {
            // 构建尚未结束时不提前消费 allowEmptyNext，等当前轮落定后如仍脏再补刷
            void building.then(() => {
                if (dirty && !timer) markDirty(allowEmptyNext);
            });
            return;
        }
        const allow = allowEmptyNext;
        allowEmptyNext = false;
        void refreshLocationIndex(allow);
    }, REBUILD_DELAY_MS);
}

/**
 * 启动时调一次：订阅缓存的写通知 + 先建一份。
 * ⚠️ 订阅在 `nedb` 的**写**入口上（insert/remove/rename/replace/restore），读不触发。
 */
/** 模块加载即订阅：连测试里换临时缓存库也会把索引标脏（否则会用上一份派生结果） */
onCacheChanged(markDirty);

export function initLocationIndex(): void {
    void refreshLocationIndex();
}
