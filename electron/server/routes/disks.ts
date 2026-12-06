/**
 * 磁盘列表与标签控制器（`/getDisks` · `/setDiskLabel`）
 * ===========================================================================
 * 与 `playlist.ts` / `libraryRoutes.ts` 同一依赖注入模式（`{ sendJson }`），
 * 经 `server/index.ts` 的 `route()` 咽喉点注册。
 */
import type http from 'node:http';
import dayjs from 'dayjs';
import { binStats } from '../../utils/binStore';
import {
    findDuplicatedSerials,
    getDrives,
    offlineSerials,
    readRegistry,
    setDiskLabel,
    syncRegistry,
    toAnchorPath,
    toFullPath,
} from '../../utils/driveIdentity';
import { diskTops } from '../services/diskTops';
import { getCacheDbBytes, loadMeta } from '../repos/cacheRepo';

type ReqLike = http.IncomingMessage & { params?: URLSearchParams; body?: unknown };
type SendJson = (res: http.ServerResponse, body: unknown, status?: number) => void;

export interface DiskRouteDeps {
    sendJson: SendJson;
}

export type DiskRoute = [string, (req: ReqLike, res: http.ServerResponse) => unknown];

export function createDiskRoutes(deps: DiskRouteDeps): DiskRoute[] {
    const { sendJson } = deps;

    /**
     * 列出所有盘 + 各自的缓存概况。
     * 缓存界面的第一屏就是它：先选盘，再看那块盘缓存过哪些目录。
     */
    async function listDisksController(req: ReqLike, res: http.ServerResponse) {
        /**
         * ⚠️ **默认不再强制重扫盘符**（`?refresh=true` 才扫）。
         *
         * 原来这里写死 `getDrives(true)`，而它挂在**每次打开面板**这条高频路径上：
         * `scanDrives()` 会对 C–Z 每一个盘符做一次 `stat('X:/')`，并顺带无条件写一次 `disks.json`。
         * 用户的第一优先级是"减少对移动硬盘的读写"，而每次都去 stat 一遍盘根，
         * **会不会唤醒一块插着但已休眠的移动硬盘，我没有实测过** —— 不确定的事就不该每天做几十遍。
         *
         * 现在：打开面板走 `getDrives()`（**进程内缓存，一次盘都不扫**）；
         * 只有用户点「刷新」（前端传 `?refresh=true`）才真正重探一次。
         * 代价说清楚：**启动之后新插的盘不会自动出现在列表里**，要按一下「刷新」——
         * 这个取舍用户已经接受（他原话："插上盘不能更新就算了"）。
         */
        const refresh = req.params?.get('refresh') === 'true';
        const drives = await getDrives(refresh);
        // 只有**真探测过**才登记。用缓存列表重复登记，只是把同一份数据再写一遍 `disks.json`
        // —— 那是本地小文件、不是"读盘"问题，但**没有新信息的写就不该做**。
        // 顺带一个语义更正：拿陈旧列表 sync 会把 lastSeenAt 刷成"刚刚见过"，
        // 而那块盘可能早就拔了（这个字段目前只写不读，但错的数据不该主动制造）。
        const registry = refresh
            ? await syncRegistry(drives, dayjs().format('YYYY-MM-DD HH:mm:ss'))
            : await readRegistry();
        // withBytes：顺带算出全库字节合计。纯内存求和（实测 0.07 ms），**不读盘**。
        const metas = await loadMeta({ withBytes: true });

        const stats = new Map<string, { folders: number; covers: number; lastScanAt: string }>();
        for (const m of metas) {
            const s = stats.get(m.serial) || { folders: 0, covers: 0, lastScanAt: '' };
            s.folders += 1;
            s.covers += m.count || 0;
            if (m.create_at > s.lastScanAt) s.lastScanAt = m.create_at;
            stats.set(m.serial, s);
        }

        const empty = { folders: 0, covers: 0, lastScanAt: '' };

        /**
         * ⚠️ 已知盘全集 = 注册表 ∪ **缓存库里出现过的 serial**。
         *
         * 只取注册表的键会漏盘：注册表仅在 `?refresh=true`（用户点「刷新」）时才登记
         * （见上面那个 `syncRegistry` 调用点），于是"插过 / 扫过 / 但从没点过刷新"的盘
         * 不在里面 —— 它的缓存记录还在库里，下拉框里却**没有任何选项**能过滤它。
         *
         * 实测（2026-10-03 真库）：命中 1 块盘 / 3 条记录；同一个原因让顶部「总览」的
         * 目录数（216）与下拉框「全部盘」的目录数（213）对不上，差额正好是这部分。
         * 全集改与缓存库同源后，**只要库里有记录就一定有选项**，结构上不可能再漏。
         */
        const known = new Set([...Object.keys(registry), ...metas.map(m => m.serial)]);
        const offline = offlineSerials(known, drives);

        // 库文件大小：读的是**本地数据文件**的 metadata（`~/.file-finder/cache.sqlite`），
        // **不碰任何移动硬盘**。拿不到就不显示（前端按 undefined 处理），不因此报错。
        const dbBytes = await getCacheDbBytes();

        const bin = await binStats();

        sendJson(res, {
            code: 200,
            data: {
                disks: [
                    ...drives.map(d => ({
                        ...d,
                        label: registry[d.serial.toUpperCase()]?.label ?? registry[d.serial]?.label ?? d.label ?? '',
                        online: true,
                        lastSeenAt: registry[d.serial]?.lastSeenAt || '',
                        tops: diskTops(metas.filter(m => m.serial === d.serial), {
                            path: rel => toFullPath(d.drive, rel),
                        }),
                        ...(stats.get(d.serial) || empty),
                    })),
                    ...offline.map(serial => ({
                        serial,
                        drive: '',
                        root: '',
                        // ⚠️ 必须是 `registry[serial]?.label`：`offline` 含仅在缓存库出现过的盘
                        label: registry[serial.toUpperCase()]?.label ?? registry[serial]?.label ?? '',
                        online: false,
                        lastSeenAt: registry[serial]?.lastSeenAt || '',
                        tops: diskTops(metas.filter(m => m.serial === serial), {
                            path: rel => toAnchorPath(serial, rel),
                        }),
                        ...(stats.get(serial) || empty),
                    })),
                ],
                duplicated: findDuplicatedSerials(drives),
                stats: {
                    disks: new Set(metas.map(m => m.serial)).size,
                    folders: metas.length,
                    entries: metas.reduce((n, m) => n + (m.count || 0), 0),
                    bytes: metas.reduce((n, m) => n + (m.bytes || 0), 0),
                    dbBytes,
                    binCount: bin.count,
                    binBytes: bin.bytes,
                    lastScanAt: metas.reduce((a, m) => (m.create_at > a ? m.create_at : a), ''),
                },
            },
        });
    }

    async function setDiskLabelController(req: ReqLike, res: http.ServerResponse) {
        const body = (req.body ?? {}) as { serial?: unknown; label?: unknown };
        const serial = typeof body.serial === 'string' ? body.serial.trim().toUpperCase() : '';
        if (!serial) {
            return sendJson(res, { code: 400, error: '参数 serial 不能为空' }, 400);
        }
        const label = typeof body.label === 'string' ? body.label : '';
        const saved = await setDiskLabel(serial, label);
        sendJson(res, { code: 200, data: saved });
    }

    return [
        ['/getDisks', listDisksController],
        ['/setDiskLabel', setDiskLabelController],
    ];
}
