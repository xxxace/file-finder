import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import events from 'node:events';
import * as fs from 'node:fs';
import * as fsasync from 'node:fs/promises';
import { imageRenditions } from '../utils/thumbnail';
import {
    hasBin, getBin, putBin, whenBinReady,
    thumbNameOf, previewNameOf, detectImageFmt,
} from '../utils/binStore';
import {
    findDriveByLetter, findDriveBySerial, getDrives,
    parseAnchor, readRegistry, serialOfDrive, splitPath,
    toAnchorPath, toFullPath,
} from '../utils/driveIdentity';
import { atomicWrite } from '../utils/fileAtomic';
import {
    GENERIC_COVER_NAMES,
    isDirCover,
} from './services/dirCover';
import {
    excludedFiles,
    getExt,
    getFilename,
    isImage,
    joinRel,
    pickFileInfo,
    queueCacheWrite,
    readFolder,
    readFolderChecked,
    scanAndCache,
    toAnchor,
    toWire,
    verifyAndEvictIfDeleted,
    wire,
} from './services/folderCache';
import {
    getImportProgress,
    runBackupToFile,
    runMergeCache,
    runRestoreFromFile,
} from './services/backupService';
import type {
    CacheMeta,
    FileInfo,
    GlobalSearchSort,
    OpenMode,
    SearchCache,
    SortOrder,
    WiredFileInfo,
} from '../../shared/contracts';
export type { FileInfo, WiredFileInfo };
import {
    cacheBackup,
    exportCompactSnapshot, findAllCachedCovers, findCache,
    findSubtreeLeafItems, loadMeta,
    removeCache, renameCacheEntries, searchAllCachedItems,
} from './repos/cacheRepo';
import { createDiskRoutes } from './controllers/disks';
import { createDataDirRoutes } from './controllers/dataDir';
import { LOCAL_TOKEN } from './token';
import config from '../config';
import { createAssistantRoutes } from './assistant';
import { createPlaylistRoutes } from './playlist';
import { createLibraryRoutes } from './libraryRoutes';
import { initLocationIndex } from './services/locationIndex';
import { reconcileItemSnapshots } from './repos/playlistStore';
import { inventoryRedundantStorage, purgeRedundantStorage, readCleanupAsset } from './services/storageCleanup';
import { isVideo, VIDEO_MIME } from './videoExt';

/**
 * /preview 现场生成大图时的**源文件上限**（8 MB）。
 * 超过就不另存（那种是异常大图，压一压不划算），但仍然当场给它一份能看的，
 * 只是**不带长缓存**（见 previewController 的注释）。
 */
const PREVIEW_SOURCE_MAX = 8 * 1024 * 1024;
const event = new events.EventEmitter();

/** /raw 返回原图时要带的 Content-Type。只列会出现在这个程序里的类型 */
const MIME: Record<string, string> = {
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', bmp: 'image/bmp',
    gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
    ...VIDEO_MIME,
};

type Req<T = any> = http.IncomingMessage & { params?: URLSearchParams; body?: T };

/**
 * 递归导出整棵目录树（异步逐层让出防主进程假死）。
 */
async function collectCodeList(root: string, level = 0): Promise<Record<string, any>[]> {
    let names: string[];
    try {
        names = await fsasync.readdir(root);
    } catch (e) {
        console.error('[collectCodeList] 读取目录失败:', root, e);
        return [];
    }

    const result: Record<string, any>[] = [];

    for (const name of names) {
        const sub: Record<string, any> = { name, level };

        try {
            if ((await fsasync.stat(`${root}/${name}`)).isDirectory()) {
                sub.children = await collectCodeList(`${root}/${name}`, level + 1);
            }
        } catch {
            // 单项读不到不影响整棵树
        }

        result.push(sub);
    }

    return result;
}

async function getFileTree(req: Req, res: http.ServerResponse) {
    const p = req.params?.get('path');
    if (!p) return sendJson(res, []);
    sendJson(res, await collectCodeList(p));
}

function anchorOfController(req: Req, res: http.ServerResponse) {
    const raw = req.params?.get('path') || '';
    const parts = splitPath(raw);
    if (!parts) return sendJson(res, { anchor: '' });
    const serial = serialOfDrive(parts.drive);
    if (!serial) return sendJson(res, { anchor: '' });
    sendJson(res, { anchor: toAnchorPath(serial, parts.relPath) });
}

function sendJson(res: http.ServerResponse, body: unknown, status?: number) {
    const inferred = (
        status === undefined
        && body !== null
        && typeof body === 'object'
        && typeof (body as { code?: unknown }).code === 'number'
        && Number.isInteger((body as { code: number }).code)
        && (body as { code: number }).code >= 200
        && (body as { code: number }).code < 600
    )
        ? (body as { code: number }).code
        : 200;
    const text = JSON.stringify(body);
    res.writeHead(status ?? inferred, {
        'Content-Type': 'application/json;charset=utf-8',
        'Content-Length': Buffer.byteLength(text),
    });
    res.end(text);
}

/**
 * 批量陈旧探测（「更新读取」用）：**每层只 `stat` 一次目录**，回答"这层要不要重读"。
 *
 * 为什么值得单独一个端点：`openFolder` 是"给我这一层的全部条目"，它必然 `readdir` + 逐条 `stat`
 * + 可能抽帧。而"这一层变了没"只需要一个目录 mtime —— 拿不到它，整片扫描就只能盲读。
 * NTFS 上同一目录内增 / 删 / 改名 / 加一层文件夹都会更新目录 mtime，所以这一条信号覆盖了
 * 绝大多数真实改动，代价是每层 1 次 stat。
 *
 * 没变的层顺便把**子目录名单**带回去（来自缓存，零读盘）—— 调用方还要靠它继续往下走，
 * 否则"跳过这一层"就等于"跳过整棵子树"，那几层永远补不到。
 *
 * @returns `[{ rel, changed, missing, dirs? }]`
 */
async function probeLayersController(req: Req, res: http.ServerResponse) {
    const body = (req.body || {}) as { serial?: string; mode?: OpenMode; rels?: string[] };
    const serial = body.serial || '';
    const mode = (body.mode || 'cover') as OpenMode;
    const rels = (body.rels ?? []).filter(r => typeof r === 'string');
    if (!serial || !rels.length) return sendJson(res, []);

    // serial → 当前盘符：盘符不是身份（拔了再插会变），所以每次现查，不缓存映射
    const drive = (await getDrives()).find(d => d.serial === serial);
    // 盘不在 ≠ 目录被删。分开报：前者要中止并叫用户插盘，后者是正常的"清掉了"
    if (!drive) return sendJson(res, rels.map(rel => ({ rel, changed: false, missing: true, offline: true })));

    const out: { rel: string; changed: boolean; missing: boolean; dirs?: string[]; needsPreview?: boolean }[] = [];
    for (const rel of rels) {
        // 纯内存查询：nedb 启动时整库已载入，这里不碰盘
        const doc = await findCache(serial, rel, mode);
        const st = await fsasync.stat(toFullPath(drive.drive, rel)).catch(() => null);
        if (!st) {
            // 目录已经不在了（或盘刚拔）—— 不当成"变了"，让调用方别再往下钻
            out.push({ rel, changed: false, missing: true });
            continue;
        }
        // 老缓存没有 dirMtime ⇒ 判"不知道，当它变了"，重读一次就把字段补上（不需要升版本）
        const changed = !doc || doc.dirMtime === undefined || doc.dirMtime !== st.mtimeMs;
        out.push({
            rel, changed, missing: false,
            dirs: changed ? undefined : doc!.data.filter(i => i.isDirectory).map(i => i.name),
            // 没变的层里若有"有图但没大图"的条目，调用方要补一手 —— 这个判断在内存里做，零读盘。
            // 不补的话，2026-10-04 图片出库留下的那批旧层，大图永远补不齐（旧「补全」就是干这个的）。
            // 判据与 `wire()` 里那个 `previewReady` **同源**：`hasBin` 查的是内存索引（零读盘），
            // 而 `previewReady` 本身只是下发时算出来的，缓存里并不存它 —— 存的是 `sig`。
            needsPreview: !changed && doc!.data.some(i => i.sig && !hasBin(previewNameOf(i.sig))),
        });
    }
    return sendJson(res, out);
}

/**
 * 轻量探测某个文件夹地址是否已缓存（纯内存查 NeDB，不读目录内容）。
 * 只读锚点 / UNC / 离线盘返回 `cacheable: false`，交由正常打开流程处理。
 */
async function isFolderCachedController(req: Req, res: http.ServerResponse) {
    const raw = req.params?.get('path') || '';
    const mode = (req.params?.get('mode') || 'cover') as OpenMode;
    if (!raw || parseAnchor(raw)) {
        return sendJson(res, { cacheable: false, cached: false });
    }
    const parts = splitPath(raw);
    if (!parts) {
        return sendJson(res, { cacheable: false, cached: false });
    }
    const disk = await findDriveByLetter(parts.drive);
    if (!disk) {
        return sendJson(res, { cacheable: false, cached: false });
    }
    const cached = Boolean(await findCache(disk.serial, parts.relPath, mode));
    return sendJson(res, { cacheable: true, cached });
}

/**
 * 撤销单层目录缓存（浏览器式"撤销"toast 调用）。
 * 通过 `queueCacheWrite` 与 `scanAndCache` 串行在同一主键队列上，避免并发写完又留下一条记录。
 */
async function unCacheFolderController(req: Req, res: http.ServerResponse) {
    const body = (req.body || {}) as { path?: string; mode?: OpenMode };
    const raw = body.path || '';
    const mode = (body.mode || 'cover') as OpenMode;
    const parts = splitPath(raw);
    if (!parts) return sendJson(res, { removed: false });
    const disk = await findDriveByLetter(parts.drive);
    if (!disk) return sendJson(res, { removed: false });

    const { serial } = disk;
    const relPath = parts.relPath;
    await queueCacheWrite(serial, relPath, mode, async () => {
        await removeCache(serial, relPath, mode);
    });
    return sendJson(res, { removed: true });
}

async function openFolderController(req: Req, res: http.ServerResponse) {
    const raw = req.params?.get('path');
    const mode = (req.params?.get('mode') || 'folder') as OpenMode;
    const noCache = req.params?.get('noCache') === 'true';
    const noSave = req.params?.get('noSave') === 'true';
    const saveIfCached = req.params?.get('saveIfCached') === 'true';
    const verifyRequested = req.params?.get('verify') === 'true';
    const flat = req.params?.get('flat') === 'true';

    if (!raw) return sendJson(res, []);

    // ⓪ 只读锚点（`#序列号/盘内路径`）—— 拔盘之后看缓存走这条。
    //    必须放在最前面：锚点不是路径，`splitPath` 拆不开它，
    //    更不能让它流到下面任何一支去（那支会拿它当 UNC 去真读盘）。
    const anchor = parseAnchor(raw);
    if (anchor) {
        /**
         * Flat 视图：**任意层级都能开**（2026-11-10 业主裁决）。
         * `findSubtreeLeafItems` 本来就是"从传入路径向下合并**已缓存**的子树叶子"，
         * 纯内存、零读盘 ⇒ 原来那道"必须是采集源头"的闸门只是限制，不是保护。
         * ⚠️ 平铺只摊**缓存里已经有的**：没扫过的深层会是空的 —— 那是缓存态，不是 bug。
         */
        if (flat) {
            const items = await findSubtreeLeafItems(anchor.serial, anchor.relPath, mode);
            return sendJson(res, await toAnchor(items, anchor.serial, anchor.relPath));
        }

        // `noCache` 在这里没有意义：只读视图的"源"就是缓存，没有第二种读法。
        // 忽略它（而不是报错），前端的「刷新」在只读层上因此是个安全的空动作。
        const cached = await findCache(anchor.serial, anchor.relPath, mode);
        // 抛而不是 return：`route()` 那个咽喉点会把它变成 `500 + kind`，
        // 和 `readFolder` 抛错走同一条路（这也是当初做咽喉点的原因）。
        if (!cached) {
            const err = new Error('这一层没缓存过，只读视图读不到它') as Error & { kind?: string };
            err.kind = 'notCached';
            throw err;
        }
        return sendJson(res, await toAnchor(cached.data, anchor.serial, anchor.relPath));
    }

    // 路径 → 盘身份。拿不到序列号（UNC、网络位置、虚拟盘）就退化成"每次真读、不缓存"：
    // 这类路径不存在"拔了再插盘符会变"的问题，也就没有归属问题
    const parts = splitPath(raw);
    const disk = parts ? await findDriveByLetter(parts.drive) : null;

    // ① 路径压根不是盘符开头（UNC / 网络位置 / 虚拟盘）→ **合法路径**，只是没法缓存。
    //    这类路径不存在"拔了再插盘符会变"的问题，也就没有归属问题。
    //    不缓存，但**必须过 wire()** —— 缩略图是在这一步才登记进内存索引的，漏了它
    //    前端拿到的 key 请求 /thumb 全是 404。dir 原样保留完整路径。
    if (!parts) {
        console.warn('[openFolder] 路径不是盘符开头，本次跳过缓存:', raw);
        return sendJson(res, await wire(await readFolder(raw, mode, '', raw)));
    }

    // ② 是盘符，但**这个盘现在不在**（拔了 / 光驱空仓 / 还没就绪）。
    //    必须**报错**，不能读一把、返回一个空数组 ——
    //    空数组到了前端就是"这个目录是空的"：用户对着空网格拿不到任何解释，
    //    只会以为资料丢了；而缓存其实好端端躺在库里（按路径取不到 serial，
    //    但**从「缓存记录」进来看仍然能看到它** —— 那条入口给的是锚点，见 ⓪）。
    //    `findDriveByLetter` 是**实时 stat** 盘符，所以"盘在不在"这个判断是准的。
    if (!disk) {
        return sendJson(res, { code: 500, error: `盘 ${parts.drive}: 现在不在`, kind: 'offline' }, 500);
    }

    const { serial, drive } = disk;
    const relPath = parts.relPath;

    // Flat 视图：任意层级都能开，理由与 ⓪ 那一段同一句（纯内存合并已缓存子树）
    if (flat) {
        const items = await findSubtreeLeafItems(serial, relPath, mode);
        return sendJson(res, await toWire(items, drive, serial, relPath));
    }

    // 这里原来还有一句 `if (noCache) await removeCache(...)` —— 已删。
    // 它是多余的：noCache 时 cached 必为 null，下面必然走 scanAndCache，
    // 而 scanAndCache 自己就会 removeCache + insertCache。留着它等于在队列之外
    // 又开一个写同一主键的口，那两步就不再是一个整体了（见 queueCacheWrite）。
    // 顺带修掉一个更隐蔽的形态：原来那句会在**真读盘之前**就把旧缓存删掉，
    // 读盘期间并发进来的读者会看到"这个目录没缓存"。
    const existing = await findCache(serial, relPath, mode);
    const cached = noCache ? null : existing;
    // noSave：用户明确选择"仅打开不缓存"；
    // saveIfCached：F5 刷新专用，已缓存目录才更新缓存，未缓存目录刷新不偷偷建缓存。
    const shouldWriteCache = !noSave && (!saveIfCached || Boolean(existing));

    let data: FileInfo[];
    if (cached) {
        data = cached.data;
        if (verifyRequested) {
            await verifyAndEvictIfDeleted(drive, serial, relPath);
        }
    } else if (shouldWriteCache) {
        const doc = await scanAndCache(serial, drive, relPath, mode);
        data = doc.data;
    } else {
        data = await readFolderChecked(drive, serial, relPath, mode, existing?.data);
    }

    sendJson(res, await toWire(data, drive, serial, relPath));
}

/**
 * 缩略图出口。前端只拿到 key，真正的 base64 一直待在主进程内存里，
 * 这样 /openFolder 的响应体可以小到几十 KB。
 */
async function thumbController(req: Req, res: http.ServerResponse) {
    const name = req.params?.get('k') || '';
    // ⚠️ 名字必须**按形状校验**：它是拼进文件路径的，`../` 之类绝不能过
    if (!/^t-[0-9a-f]{40}\.enc$/.test(name)) {
        res.writeHead(400, { 'Content-Type': 'text/plain' });
        return res.end('bad key');
    }
    const entry = getBin(name);
    if (!entry) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        return res.end('thumb not found');
    }

    imageCors(res);
    res.writeHead(200, {
        'Content-Type': entry.contentType,
        'Content-Length': entry.buf.length,
        // 名字里带**内容指纹** ⇒ 同名必同内容 ⇒ 可以永久缓存。
        // 图换了就有新指纹、新 URL，**不会**出现"改了文件还显示旧图"。
        'Cache-Control': 'private, max-age=31536000, immutable',
    });
    res.end(entry.buf);
}

/**
 * 图片出口专用 CORS：`ACAO: *`，且**不留 `Vary: Origin`**。
 *
 * 为什么必须单独处理（2026-12-05 实测）：同一张图有两类消费者 ——
 * 界面 `<img>`（no-cors，不带 Origin）和 WebGL 纹理 `crossOrigin='anonymous'`（cors，带 Origin）。
 * 通用 `cors()` 按 Origin 回显又带 `Vary: Origin` ⇒ 两类请求落在**两个缓存条目**里，
 * 浏览器永远合并不了：实测同一张缩略图发两次、同一张高清发三次。
 *
 * 图片本体靠 URL 上的 `?t=` 口令保护（口令才是凭证，Origin 谁都能伪造），
 * 所以这里把 ACAO 固定成 `*` 并删掉 Vary：两种模式共用一条缓存，一次请求就够。
 */
function imageCors(res: http.ServerResponse) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.removeHeader('Vary');
}

/**
 * 预览大图出口 —— 点开看的那一张。
 *
 * 三种情形（这是它能同时做到"少读盘"和"离线也清晰"的原因）：
 *   ① 本地已有 → 直接给（**0 读盘**，且带 immutable ⇒ 重复打开连请求都不发）；
 *   ② 本地没有、但给了 `p`（源文件的完整路径，只有在线时前端才给）→ **读一次原图、
 *      生成大图、落盘**，然后给。**只此一次**，之后走 ①。老缓存就是这样一条条自我升级的；
 *   ③ 都没有 → 404。前端收到 404 就继续显示缩略图（静默降级，不报错）。
 *
 * ⚠️ **视频永远不会走 ②**：前端对视频不给 `p`（那些片子 5–7GB，绝不能因为"想看大图"
 * 就去读它）；视频的大图在扫描抽帧那一刻就已经生成好了。
 */
async function previewController(req: Req, res: http.ServerResponse) {
    const name = req.params?.get('k') || '';
    if (!/^p-[0-9a-f]{40}\.enc$/.test(name)) {
        res.writeHead(400, { 'Content-Type': 'text/plain' });
        return res.end('bad key');
    }

    const cached = getBin(name);
    if (cached) {
        imageCors(res);
        res.writeHead(200, {
            'Content-Type': cached.contentType,
            'Content-Length': cached.buf.length,
            'Cache-Control': 'private, max-age=31536000, immutable',
        });
        return res.end(cached.buf);
    }

    const filepath = req.params?.get('p') || '';
    // 与 /raw 同一道闸：只服务"盘符:盘内路径"、且挡住 `..`
    if (!filepath || !splitPath(filepath) || filepath.includes('..')) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        return res.end('preview not ready');
    }

    let stat: fs.Stats;
    try {
        stat = await fsasync.stat(filepath);
    } catch {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        return res.end('source missing');
    }
    if (!stat.isFile() || !isImage(getExt(filepath))) {
        res.writeHead(400, { 'Content-Type': 'text/plain' });
        return res.end('not a cached image');
    }
    // 异常大的图不另存（那种是异常文件）；但仍然给它一份能看的（不留 404）
    const tooBig = stat.size > PREVIEW_SOURCE_MAX;

    const buf = (await imageRenditions(filepath)).preview;
    if (!buf) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        return res.end('cannot build preview');
    }

    // 按**请求的那个名字**存下来 —— 不要在这里改写成"内容指纹"的名字。
    //
    // 为什么（这里曾出过两个错，都是我自己写的）：
    //   ① 早期版本要求"内容指纹 == 请求名字"才落盘 ⇒ 对不上就只给一次、不存
    //      ⇒ **每次点开都重读一遍源**（2026-10-04 主人实测撞上：离线看完还是糊）。
    //   ② 改成"另存成内容指纹的名字 + 302 重定向" ⇒ 记录里那个名字**永远不会被填上**
    //      ⇒ 前端下一屏还是请求它、还是 404、还是再读一遍源。**302 解决不了这个问题**，
    //      因为发起请求的名字来自库、不会因为一次重定向而改变。
    //
    // 现在的语义是「**缓存槽位**」：`p-<sig>` = "记录 sig 所指那张源图的大图版本"。
    // 与 t 一样，`sig` 取自**缩略图内容**，所以这两个名字是**同一源的两个尺寸**、
    // 完全对称（见 makeRenditions 的注释）。由此：
    //   · **懒生成是幂等的** —— 存完之后 `hasBin` 命中 ⇒ 这一张此后 0 读盘；
    //   · 源文件在扫描之后被换掉时，存进去的是新内容、名字仍是旧标识 ——
    //     这与"缩略图也还是旧的"是一致的（**没重扫就没发现变化**，本该如此）；
    //     等哪次真扫到这一层，闸门按 mtime/字节数判出"变了" ⇒ 重出 ⇒ 新 sig ⇒ 新 URL。
    //   · 已知的边界（可接受、极罕见）：两张不同的封面若缩略图字节**恰好完全相同**，
    //     会共用同一个 `p-` 文件 ⇒ 看到同一张大图。384px JPEG 撞到全等的概率极低，
    //     而用"两个字段分别锚两个尺寸"去彻底消除它，要为一个几乎不会发生的情况
    //     多付一个持久化字段 + 一处迁移 —— 不划算（这一条是知情取舍，不是没看见）。
    if (!tooBig) await putBin(name, buf);

    imageCors(res);
    res.writeHead(200, {
        'Content-Type': detectImageFmt(buf) === 2 ? 'image/webp' : 'image/jpeg',
        'Content-Length': buf.length,
        // 落了盘才敢长缓存；没落盘（源变了/图太大）就只用这一次，别让浏览器把它钉住
        'Cache-Control': tooBig ? 'no-store' : 'private, max-age=31536000, immutable',
    });
    res.end(buf);
}

async function rawController(req: Req, res: http.ServerResponse) {
    const filepath = req.params?.get('p') || '';

    // 只服务"盘符:盘内路径"这一种形态。用户本来就能浏览整块盘，所以不做白名单，
    // 但要挡住带 .. 的穿越写法
    if (!splitPath(filepath) || filepath.includes('..')) {
        res.writeHead(400, { 'Content-Type': 'text/plain' });
        return res.end('bad path');
    }

    let stat: fs.Stats;
    try {
        stat = await fsasync.stat(filepath);
    } catch {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        return res.end('not found');
    }

    if (!stat.isFile()) {
        res.writeHead(400, { 'Content-Type': 'text/plain' });
        return res.end('not a file');
    }

    res.writeHead(200, {
        'Content-Type': MIME[getExt(filepath).toLowerCase()] || 'application/octet-stream',
        'Content-Length': stat.size,
    });

    // 流式读，不把整张图的 Buffer 攒在内存里
    const stream = fs.createReadStream(filepath);
    stream.on('error', () => res.end());
    stream.pipe(res);
}

interface HistoryRow extends CacheMeta {
    /**
     * 这条记录**这一层的内容字节总量**（= `data[].size` 求和）。
     *
     * 语义要说准（面板上也要这么写）：它是"**上次扫到的那一刻**，这一层里所有文件加起来多大"，
     * 不是"硬盘上此刻有多少"。之后删/移文件不会更新它 —— 缓存本来就是一快照。
     * 实测（真库）：213 条里 210 条 > 0；单层最大 492.55 GB；全库合计 3.35 TB。
     * 算法在 nedb 的 `loadMeta({ withBytes: true })` 里，**唯一聚合点**，纯内存、零读盘。
     */
    bytes?: number;
    /**
     * 打开这一行用的地址。
     *
     * 盘在线 → 完整路径（`H:/x`，实时视图）；盘不在 → **只读锚点**（`#序列号/x`）。
     * 以前这里盘不在时给 `null`，前端据此置灰（"不给一个点不开的路径"）——
     * 现在锚点是点得开的（读缓存、不碰盘），所以两种盘都有地址，前端不再需要按
     * `online` 决定能不能点。**注意它已经不等于"磁盘上的路径"了**，
     * 展示上别拿它当盘符用（面板里那枚盘符标签用的是 `online ? path.slice(0,2) : '离线'`）。
     */
    path: string;
    online: boolean;
}

async function getHistory(req: Req, res: http.ServerResponse) {
    const serial = req.params?.get('serial') || '';
    const keyword = (req.params?.get('path') || '').trim().toLowerCase();
    const rawPage = Number(req.params?.get('pageNo'));
    const pageNo = Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1;
    const rawSize = Number(req.params?.get('pageSize'));
    const pageSize = Number.isFinite(rawSize) && rawSize >= 1 ? Math.min(Math.floor(rawSize), 1000) : 10;
    // 排序。不传 = 老行为（create_at 倒序），这样老调用方语义不变。
    // 面板默认传 sort=path：那是"黄页"该有的顺序 —— 同盘相邻，
    // 而且老盘的记录**不会因为扫得早就被时间冲到底部**（那会直接伤"盘不在也能看有哪些"）。
    const rawSort = req.params?.get('sort') || 'create_at';
    const sortBy: 'path' | 'count' | 'bytes' | 'create_at' = (
        rawSort === 'path' || rawSort === 'count' || rawSort === 'bytes' || rawSort === 'create_at'
    ) ? rawSort : 'create_at';
    const dir: 1 | -1 = req.params?.get('dir') === 'asc' ? 1 : -1;

    const drives = await getDrives();
    const letterOf = new Map<string, string>(drives.map(d => [d.serial, d.drive]));

    // withBytes：每行多一个 bytes（这一层的字节和）。纯内存，**不读盘**。
    let metas = await loadMeta({ withBytes: true, sortBy, dir });
    if (serial) metas = metas.filter(m => m.serial === serial);
    // 关键词过滤。除了路径，**也允许直接按盘符搜**：`f` / `f:` = "那块盘上的全部记录"。
    // 但要求**整词相等**、不做子串匹配 —— 否则搜一个含字母的词会把某块盘的记录整片捞进来，
    // 用户看到一堆"路径里明明没有那个字母"的行，只会以为程序坏了。
    // （只认盘符不认卷标：卷标至今全空，见 driveIdentity.ts 的 probe()。）
    if (keyword) {
        const diskHit = new Set(
            [...letterOf.entries()]
                .filter(([, letter]) => {
                    const l = letter.toLowerCase();
                    return l === keyword || `${l}:` === keyword;
                })
                .map(([s]) => s),
        );
        metas = metas.filter(m => m.relPath.toLowerCase().includes(keyword) || diskHit.has(m.serial));
    }

    const records: HistoryRow[] = metas
        .slice((pageNo - 1) * pageSize, pageNo * pageSize)
        .map(m => {
            const drive = letterOf.get(m.serial);
            return {
                ...m,
                // 盘在线 → 实时路径；盘不在 → 只读锚点（`#serial/relPath`）。
                // 托盘符没有意义：`H:` 现在可能是另一块盘，拿它当地址等于在编造身份。
                // 锚点是 `(serial, relPath)`，正是这条缓存记录的主键 —— 唯一准确的地址。
                path: drive ? toFullPath(drive, m.relPath) : toAnchorPath(m.serial, m.relPath),
                online: !!drive,
            };
        });

    sendJson(res, { records, total: metas.length, current: pageNo, size: pageSize });
}

async function removeHistoryBatch(req: Req, res: http.ServerResponse) {
    // POST + body（原来是 DELETE + 查询串：拿 DELETE 去"带参数查询"是语义错位，
    // 而且 ids 一多查询串会越来越长）。查询串里给了也认 —— 老调用方不至于一下子断掉。
    const raw = (req.body as { ids?: unknown } | undefined)?.ids ?? req.params?.get('ids');
    const idList = (Array.isArray(raw) ? raw.map(String) : String(raw ?? '').split(','))
        .map(s => s.trim())
        .filter(Boolean);
    if (!idList.length) {
        return sendJson(res, { code: 400, error: '参数 ids 不能为空' }, 400);
    }

    // 用户手里拿到的是 `_id`（表格行键），但**删除必须按主键 (serial, relPath, mode) 进各自的串行链**：
    // `_id` 只是"这一份库内部的身份"，不是数据的身份；而链的键就是主键。
    // 所以先只读地查一次元数据，把 _id 翻译成主键。
    const metas = await loadMeta();
    const byId = new Map(metas.map(m => [m._id ?? '', m]));

    let numRemoved = 0;
    for (const id of idList) {
        const m = byId.get(id);
        if (!m) continue;   // 已经被别处删掉了（比如上一次删除、或还原/合并）—— 跳过，不算失败
        await queueCacheWrite(m.serial, m.relPath, m.mode, async () => {
            numRemoved += await removeCache(m.serial, m.relPath, m.mode);
        });
    }

    sendJson(res, { code: 200, message: `${numRemoved} 条数据已删除` });
}

async function backup(_req: Req, res: http.ServerResponse) {
    await cacheBackup();
    sendJson(res, { code: 200, message: 'backup success' });
}

/** POST body 里取一个非空路径。取不到就抛 400 —— 由 route() 兜住返回 400 */
function bodyPath(req: Req): string {
    const p = (req.body as { path?: unknown } | undefined)?.path;
    if (typeof p !== 'string' || !p.trim()) {
        const err = new Error('参数 path 不能为空') as Error & { status?: number };
        err.status = 400;
        throw err;
    }
    return p;
}

/**
 * 「备份到文件…」—— 把整份数据打成 `.ffbak` 单文件交到用户挑的位置。
 */
async function backupToFile(req: Req, res: http.ServerResponse) {
    const target = bodyPath(req);
    const includePreviews = (req.body as { includePreviews?: unknown } | undefined)?.includePreviews !== false;
    const result = await runBackupToFile(config.userBasePath, target, includePreviews);
    sendJson(res, result);
}

async function restoreFromFile(req: Req, res: http.ServerResponse) {
    const source = bodyPath(req);
    const result = await runRestoreFromFile(config.userBasePath, source);
    sendJson(res, result);
}

async function mergeCache(req: Req, res: http.ServerResponse) {
    const source = bodyPath(req);
    const result = await runMergeCache(config.userBasePath, source);
    sendJson(res, result);
}

/**
 * 把「只读锚点」解析成此刻可用的完整路径。⚠️ 不能用地址形态（`target.startsWith('#')`）判只读：那是扫描当时盘在不在的历史快照，盘插回地址不变会被永久判成只读；正确判据是这块盘此刻在不在。
 * `serial → 盘符` 映射只有服务端知道，故与 `toAnchorPath`/`parseAnchor` 同模块解析。先查进程内缓存（零扫盘），查不到才强制扫一次，且紧随的文件打开本就要读这块盘 ⇒ 不是净新增读盘。
 */
async function resolveAnchorController(req: Req, res: http.ServerResponse) {
    const anchor = req.params?.get('path') || '';
    const parsed = parseAnchor(anchor);
    if (!parsed) {
        return sendJson(res, { code: 400, error: '不是一条可解析的只读地址' }, 400);
    }

    // 先查进程内缓存（不扫盘）；查不到再强制扫一次 —— 覆盖"启动之后才把盘插上"这个场景
    const drive = (await findDriveBySerial(parsed.serial))?.drive;
    if (!drive) {
        // 盘确实不在。`kind` 让前端能把它和"这个文件本身有问题"分开（不要靠 match 文案）
        return sendJson(res, { code: 404, kind: 'offline', error: '这块盘现在不在（没插或还没就绪）' }, 404);
    }

    sendJson(res, { code: 200, path: toFullPath(drive, parsed.relPath) });
}

/**
 * 路由注册的**唯一入口** —— 顺带把所有 async handler 的抛错兜住。
 *
 * 为什么必须有它：`event.emit(route, req, res)` 是**同步**调用，而下面这些 handler
 * 全是 `async` —— 它们返回的 Promise 一旦 reject，**没有任何人接**：
 * 不会变成 500、也不会关连接，而是变成 unhandledRejection，**请求永久不响应**
 * （前端 `fetch` 一直挂着、`loading` 永远 true，界面卡死）。
 *
 * 以前每个 handler 各写各的 try/catch —— `getHistory` / `removeHistoryBatch` / `backup`
 * 写了，而 `openFolderController` / `getFileTree` / `rawController` / `listDisksController`
 * **没写**，它们抛错就是一个个"请求黑洞"。收成一个咽喉点之后，以后新增 handler
 * **不可能再漏**。和 `wire()` 是唯一下发出口、`apiUrl()` 是唯一 URL 出口、
 * 口令校验挂在唯一请求入口，是同一个思路。
 *
 * 顺带解决了"前端怎么知道失败了"：`sendJson` 带出的 `error` 字段会被
 * `src/utils/request.ts` 的 `assertOk` 直接 `throw` 出去，
 * `fetchFolder` 的 catch 里本来就有 `notify('error', …, String(err))`。
 *
 * `kind` 是**机器可读的失败分类**（handler 在 Error 上挂的，见 `readFolder`）。
 * 前端要分成「盘不在 → 插上再来」和「读不到 → 稍后再试」两种提示，
 * 靠文案匹配会随文案失效，所以让分类跟着错误对象一路走到前端。
 * 没挂的分类一律是 `unknown`，前端按"其他失败"处理。
 */
function route(path: string, handler: (req: Req, res: http.ServerResponse) => unknown) {
    event.on(path, (req: Req, res: http.ServerResponse) => {
        Promise.resolve().then(() => handler(req, res)).catch((e: unknown) => {
            console.error(`[route] ${path} 处理失败:`, e);
            if (res.headersSent) {
                if (!res.writableEnded) res.end();
                return;
            }
            const rawStatus = (e as { status?: unknown })?.status;
            const status = typeof rawStatus === 'number' && rawStatus >= 400 && rawStatus < 600 ? rawStatus : 500;
            sendJson(res, {
                code: status,
                error: e instanceof Error ? e.message : String(e),
                kind: (e as { kind?: string })?.kind ?? 'unknown',
            }, status);
        });
    });
}

async function searchAllController(req: Req, res: http.ServerResponse) {
    const q = (req.params?.get('q') || '').trim();
    const rawLimit = Number(req.params?.get('limit') || 200);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.floor(rawLimit), 1000) : 200;
    const rawSort = req.params?.get('sort') || 'relevance';
    const sort: GlobalSearchSort = (rawSort === 'name' || rawSort === 'disk' || rawSort === 'size') ? rawSort : 'relevance';
    const rawOrder = req.params?.get('order');
    const order: SortOrder = (rawOrder === 'asc' || rawOrder === 'desc') ? rawOrder : (sort === 'size' ? 'desc' : 'asc');
    if (!q) {
        return sendJson(res, { code: 200, items: [], total: 0, truncated: false });
    }

    const [drives, registry] = await Promise.all([getDrives(), readRegistry()]);
    const driveMap = new Map<string, string>();
    for (const d of drives) {
        if (d.serial && d.drive) {
            driveMap.set(d.serial.toUpperCase(), d.drive);
        }
    }
    const labelMap = new Map<string, string>();
    for (const [serial, rec] of Object.entries(registry)) {
        const alias = typeof rec?.label === 'string' ? rec.label.trim() : '';
        if (alias) {
            labelMap.set(serial.toUpperCase(), alias);
        }
    }

    const { hits, total, truncated } = await searchAllCachedItems(q, limit, driveMap, sort, order);

    const items: WiredFileInfo[] = hits.map(({ serial, docRelPath, item }) => {
        const key = serial.toUpperCase();
        const drive = driveMap.get(key);
        const alias = labelMap.get(key) || '';
        const live = !!drive;
        const base = pickFileInfo(item);
        const thumbName = thumbNameOf(item.sig);
        const exists = hasBin(thumbName);
        const previewName = previewNameOf(item.sig);
        const dir = live ? toFullPath(drive, item.dir) : toAnchorPath(serial, item.dir);
        const diskLabel = live
            ? (alias ? `${alias} (${drive}:)` : `${drive}:`)
            : (alias ? `离线 · ${alias}` : `离线 · ${serial.slice(-4)}`);
        return {
            ...base,
            dir,
            thumb: exists ? thumbName : undefined,
            preview: (hasBin(previewName) || (live && (item.type === 'image' || item.type === 'work'))) ? previewName : undefined,
            previewReady: hasBin(previewName),
            diskLabel,
            cacheRelPath: docRelPath,
        };
    });

    sendJson(res, { code: 200, items, total, truncated });
}

const ILLEGAL_FILENAME_RE = /[<>:"/\\|?*\x00-\x1f]/;
const GENERIC_COVER_STEMS = new Set(GENERIC_COVER_NAMES);
const BUNDLE_SEP_RE = /^[-_. \[(]/;

function replaceStemWithFolder(stem: string, oldFolderName: string, newFolderName: string): string | null {
    const stemLower = stem.toLowerCase();
    const oldLower = oldFolderName.toLowerCase();
    if (stemLower === oldLower) return newFolderName;
    if (stemLower.startsWith(oldLower)) {
        const rest = stem.slice(oldFolderName.length);
        if (BUNDLE_SEP_RE.test(rest)) return `${newFolderName}${rest}`;
    }
    return null;
}

/**
 * 规划合体文件夹内部文件的联动重命名（只改匹配旧目录名或唯一非封面文件，绝不把多集视频改成同名），
 * 并预先校验目标目录下是否存在任何同名冲突。
 */
async function planBundleInnerRenames(
    dirPath: string,
    oldFolderName: string,
    newFolderName: string,
    coverDiskName: string,
): Promise<{ pairs: { oldName: string; newName: string }[]; conflict?: string }> {
    const entries = await fsasync.readdir(dirPath);
    const nonCoverFiles: string[] = [];
    let hasCover = false;

    for (const entry of entries) {
        if (entry.startsWith('.') || excludedFiles.includes(entry) || isDirCover(entry)) continue;
        const st = await fsasync.stat(`${dirPath}/${entry}`).catch(() => null);
        if (!st || st.isDirectory()) continue;
        if (coverDiskName && entry.toLowerCase() === coverDiskName.toLowerCase()) {
            hasCover = true;
        } else {
            nonCoverFiles.push(entry);
        }
    }

    const planned = new Map<string, string>();

    if (hasCover && coverDiskName) {
        const cStem = getFilename(coverDiskName);
        const cExt = getExt(coverDiskName);
        if (!GENERIC_COVER_STEMS.has(cStem.toLowerCase())) {
            const nextStem = replaceStemWithFolder(cStem, oldFolderName, newFolderName);
            if (nextStem) {
                const nextName = cExt ? `${nextStem}.${cExt}` : nextStem;
                if (nextName !== coverDiskName) planned.set(coverDiskName, nextName);
            }
        }
    }

    const videoFiles = nonCoverFiles.filter(f => isVideo(getExt(f)));
    for (const file of nonCoverFiles) {
        const fStem = getFilename(file);
        const fExt = getExt(file);
        let nextStem = replaceStemWithFolder(fStem, oldFolderName, newFolderName);
        if (!nextStem && isVideo(fExt) && videoFiles.length === 1) {
            nextStem = newFolderName;
        }
        if (nextStem) {
            const nextName = fExt ? `${nextStem}.${fExt}` : nextStem;
            if (nextName !== file) planned.set(file, nextName);
        }
    }

    // 冲突预检：未改名文件 + 所有目标新名不能发生任何碰撞
    const untouchedLower = new Set<string>();
    for (const entry of entries) {
        if (!planned.has(entry)) untouchedLower.add(entry.toLowerCase());
    }
    const claimedLower = new Set<string>();
    const pairs: { oldName: string; newName: string }[] = [];

    for (const [oldName, newName] of planned.entries()) {
        const targetLower = newName.toLowerCase();
        const isCaseOnly = oldName.toLowerCase() === targetLower;
        if (!isCaseOnly && untouchedLower.has(targetLower)) {
            return { pairs: [], conflict: `目录内已存在「${newName}」，无法同步重命名` };
        }
        if (claimedLower.has(targetLower)) {
            return { pairs: [], conflict: `多个内部文件将重命名为相同的「${newName}」，已中止` };
        }
        claimedLower.add(targetLower);
        pairs.push({ oldName, newName });
    }

    return { pairs };
}

/**
 * 重命名在线盘上的单文件 / 文件夹 / 合体文件目录，并同步更新 `cache_entries` 与 `playlists.json`。
 * 离线 `#serial/...` 锚点及未连接磁盘一律拒绝。
 */
async function renameItemController(req: Req, res: http.ServerResponse) {
    const body = (req.body ?? {}) as {
        path?: unknown;
        newName?: unknown;
        kind?: unknown;
        syncInner?: unknown;
        coverName?: unknown;
    };
    const rawPath = typeof body.path === 'string' ? body.path.trim() : '';
    const newName = typeof body.newName === 'string' ? body.newName.trim() : '';
    const kind = body.kind === 'bundle' || body.kind === 'folder' ? body.kind : 'file';
    const syncInner = body.syncInner !== false;
    const coverDiskName = typeof body.coverName === 'string' ? body.coverName.trim() : '';

    if (!rawPath) {
        return sendJson(res, { code: 400, error: '缺少目标路径' }, 400);
    }
    if (parseAnchor(rawPath)) {
        return sendJson(res, { code: 400, error: '离线盘条目不可重命名' }, 400);
    }
    if (!newName || newName === '.' || newName === '..' || ILLEGAL_FILENAME_RE.test(newName) || /[ .]$/.test(newName)) {
        return sendJson(res, { code: 400, error: '名称不合法（不能包含 \\ / : * ? " < > | 或以空格/点结尾）' }, 400);
    }

    const parts = splitPath(rawPath);
    if (!parts || !parts.relPath) {
        return sendJson(res, { code: 400, error: '无法重命名磁盘根目录或无效路径' }, 400);
    }

    const disk = await findDriveByLetter(parts.drive);
    if (!disk) {
        return sendJson(res, { code: 400, error: '目标磁盘未连接，无法重命名' }, 400);
    }

    const slashIdx = parts.relPath.lastIndexOf('/');
    const parentRelPath = slashIdx === -1 ? '' : parts.relPath.slice(0, slashIdx);
    const oldDiskName = slashIdx === -1 ? parts.relPath : parts.relPath.slice(slashIdx + 1);
    const newRelPath = joinRel(parentRelPath, newName);

    const oldFullPath = toFullPath(disk.drive, parts.relPath);
    const newFullPath = toFullPath(disk.drive, newRelPath);

    const oldStat = await fsasync.stat(oldFullPath).catch(() => null);
    if (!oldStat) {
        return sendJson(res, { code: 404, error: '原文件或文件夹不存在' }, 404);
    }

    const isDirectory = oldStat.isDirectory();
    if (kind === 'bundle' && !isDirectory) {
        return sendJson(res, { code: 400, error: '合体目标不是有效目录' }, 400);
    }

    const folderChanged = oldDiskName !== newName;
    if (folderChanged && oldFullPath.toLowerCase() !== newFullPath.toLowerCase()) {
        const targetExists = await fsasync.access(newFullPath).then(() => true).catch(() => false);
        if (targetExists) {
            return sendJson(res, { code: 409, error: `「${newName}」已存在` }, 409);
        }
    }

    // 若为合体目录且开启内部同步：先做冲突预检，零写盘风险
    let innerPairs: { oldName: string; newName: string }[] = [];
    if (kind === 'bundle' && syncInner) {
        const plan = await planBundleInnerRenames(oldFullPath, oldDiskName, newName, coverDiskName);
        if (plan.conflict) {
            return sendJson(res, { code: 409, error: plan.conflict }, 409);
        }
        innerPairs = plan.pairs;
    }

    if (!folderChanged && innerPairs.length === 0) {
        return sendJson(res, {
            code: 200,
            unchanged: true,
            kind,
            dir: toFullPath(disk.drive, parentRelPath),
            name: getFilename(newName),
            ext: getExt(newName),
            newName,
        });
    }

    // 1) 重命名外层目录或单文件
    if (folderChanged) {
        await fsasync.rename(oldFullPath, newFullPath);
    }

    // 2) 合体内部文件联动重命名（失败时完整回滚已改文件及外层目录）
    const doneInner: { oldName: string; newName: string }[] = [];
    try {
        for (const pair of innerPairs) {
            await fsasync.rename(`${newFullPath}/${pair.oldName}`, `${newFullPath}/${pair.newName}`);
            doneInner.push(pair);
        }
    } catch (err) {
        for (let i = doneInner.length - 1; i >= 0; i--) {
            const p = doneInner[i];
            await fsasync.rename(`${newFullPath}/${p.newName}`, `${newFullPath}/${p.oldName}`).catch(() => undefined);
        }
        if (folderChanged) {
            await fsasync.rename(newFullPath, oldFullPath).catch(() => undefined);
        }
        throw err;
    }

    const innerRenames = new Map<string, string>();
    for (const p of doneInner) {
        innerRenames.set(p.oldName.toLowerCase(), p.newName);
    }

    const parentFullPath = toFullPath(disk.drive, parentRelPath);
    const parentStat = await fsasync.stat(parentFullPath).catch(() => null);

    await renameCacheEntries({
        serial: disk.serial,
        parentRelPath,
        oldDiskName,
        newDiskName: newName,
        isDirectory,
        parentDirMtime: parentStat?.mtimeMs,
        innerRenames,
    });

    const parentLower = parentRelPath.toLowerCase();
    const oldDiskLower = oldDiskName.toLowerCase();
    const newStem = getFilename(newName);
    const newExt = getExt(newName);
    const oldChildLower = parts.relPath.toLowerCase();

    await reconcileItemSnapshots(config.userBasePath, (plItem) => {
        if (plItem.serial.toUpperCase() !== disk.serial.toUpperCase()) {
            return { changed: false, item: plItem };
        }
        const curDiskName = (plItem.ext ? `${plItem.name}.${plItem.ext}` : plItem.name).toLowerCase();
        if (plItem.relPath.toLowerCase() === parentLower && curDiskName === oldDiskLower) {
            return {
                changed: true,
                item: {
                    ...plItem,
                    name: newStem,
                    ...(newExt ? { ext: newExt } : { ext: undefined }),
                },
            };
        }
        if (isDirectory) {
            const relLower = plItem.relPath.toLowerCase();
            if (relLower === oldChildLower || relLower.startsWith(`${oldChildLower}/`)) {
                let nextItem = {
                    ...plItem,
                    relPath: `${newRelPath}${plItem.relPath.slice(parts.relPath.length)}`,
                };
                if (relLower === oldChildLower && innerRenames.size > 0) {
                    const coverNew = innerRenames.get(curDiskName);
                    if (coverNew) {
                        const cExt = getExt(coverNew);
                        nextItem = {
                            ...nextItem,
                            name: getFilename(coverNew),
                            ...(cExt ? { ext: cExt } : { ext: undefined }),
                        };
                    }
                    if (Array.isArray(nextItem.files)) {
                        nextItem = {
                            ...nextItem,
                            files: nextItem.files.map((f) => {
                                const fNew = innerRenames.get(f.name.toLowerCase());
                                return fNew ? { ...f, name: fNew } : f;
                            }),
                        };
                    }
                }
                return { changed: true, item: nextItem };
            }
        }
        return { changed: false, item: plItem };
    });

    // 位置不再需要同步（2026-12-02）：它从缓存派生，而上面已经用 `renameCacheEntries`
    // 把缓存里的路径改好了 ⇒ 派生结果自然就是新路径。

    const renamedMapObj: Record<string, string> = {};
    for (const p of doneInner) {
        renamedMapObj[p.oldName] = p.newName;
    }

    return sendJson(res, {
        code: 200,
        unchanged: false,
        kind,
        dir: kind === 'bundle' ? newFullPath : parentFullPath,
        name: newStem,
        ext: newExt,
        newName,
        isDirectory,
        innerRenames: renamedMapObj,
    });
}

// ── 主服务路由表（每条附一句话契约：方法 · 入参 → 成功形状 / 失败码）────────
//   GET  /getHistory          (?serial&path&pageNo&pageSize&sort&dir) → { records, total, current, size } / 500
//   GET  /searchAll           (?q&limit&sort&order)                   → { code:200, items, total, truncated }
//   POST /renameItem          ({ path, newName, kind, ... })          → { code:200, unchanged, ... } / 400|404|409
//   GET  /isFolderCached      (?path&mode)                            → { cacheable, cached }
//   POST /unCacheFolder       ({ path, mode })                        → { removed }
//   GET  /openFolder          (?path&mode&noCache&noSave&flat...)     → WiredFileInfo[] / 500(+kind)
//   POST /probeLayers         ({ serial, mode, rels })                → [{ rel, changed, missing, ... }]
//   GET  /thumb               (?k=t-<sha1>.enc)                       → 二进制图片 / 400|404
//   GET  /preview             (?k=p-<sha1>.enc&p?)                    → 二进制图片（按需懒生成）/ 400|404
//   GET  /raw                 (?p=完整路径)                           → 原始文件流 / 400|404
//   GET  /getDisks            (?refresh=true)                         → { disks, duplicated, stats }
//   POST /setDiskLabel        ({ serial, label })                     → { code:200, serial, label } / 400
//   GET|POST /serverPort      ({ port? })                             → { code:200, configuredPort, activePort, ... } / 400
//   GET  /dataDir             ()                                      → { code:200, currentDir, defaultDir, isDefault }
//   POST /migrateDataDir      ({ path })                              → { code:200, targetDir, cleanupWarnings } / 400|409|500
//   GET  /getFileTree         (?path)                                 → CodeTree[]
//   POST /removeHistoryBatch  ({ ids })                               → { code:200, message } / 400|500
//   GET  /backup              ()                                      → { code:200, message } / 500
//   POST /backupToFile        ({ path, includePreviews? })            → { code:200, message, bytes, images, manifest } / 400|500
//   POST /restoreFromFile     ({ path })                              → { code:200, message, images, ... } / 400|409|500
//   POST /mergeCache          ({ path })                              → { code:200, added, replaced, skipped, ... } / 400|409|500
//   GET  /importProgress      ()                                      → { code:200, progress } / 405
//   GET|POST /storage/inventory ()                                    → { code:200, orphanBins, coverBackups, leftovers, binTotal }
//   GET  /storage/asset       (?cat=bin|backup&k)                     → 二进制图片 / 400|404
//   POST /storage/purge       ({ orphanBins?, coverBackups?, leftovers? }) → { code:200, removed, freed }
//   GET  /getAllCovers        (?serial)                               → { code:200, data:{ items, total } }
//   GET  /resolveAnchor       (?path=#serial/rel)                     → { code:200, path } / 400|404(offline)
//   GET  /anchorOf            (?path=H:/rel)                          → { anchor }
route('/getHistory', getHistory);
route('/searchAll', searchAllController);
route('/renameItem', renameItemController);
route('/isFolderCached', isFolderCachedController);
route('/unCacheFolder', unCacheFolderController);
route('/openFolder', openFolderController);
route('/probeLayers', probeLayersController);
route('/thumb', thumbController);
route('/preview', previewController);
route('/raw', rawController);
for (const [diskPath, diskHandler] of createDiskRoutes({ sendJson })) {
    route(diskPath, diskHandler);
}
route('/serverPort', serverPortController);
for (const [dataDirPath, dataDirHandler] of createDataDirRoutes({ sendJson })) {
    route(dataDirPath, dataDirHandler);
}
route('/getFileTree', getFileTree);
route('/removeHistoryBatch', removeHistoryBatch);
route('/backup', backup);
route('/backupToFile', backupToFile);
route('/restoreFromFile', restoreFromFile);
route('/mergeCache', mergeCache);
// 导入进度：界面在导入期间轮询它（`active` 同时充当并发锁）
route('/importProgress', (req: Req, res: http.ServerResponse) => {
    if (req.method?.toUpperCase() !== 'GET') return sendJson(res, { code: 405, error: 'method not allowed' }, 405);
    return sendJson(res, { code: 200, progress: getImportProgress() });
});
route('/storage/inventory', async (_req: Req, res: http.ServerResponse) => {
    const inv = await inventoryRedundantStorage(config.userBasePath);
    sendJson(res, { code: 200, ...inv });
});
route('/storage/asset', async (req: Req, res: http.ServerResponse) => {
    const cat = req.params?.get('cat');
    const key = req.params?.get('k') || '';
    if (cat !== 'bin' && cat !== 'backup') {
        res.writeHead(400, { 'Content-Type': 'text/plain' });
        return res.end('bad category');
    }
    const asset = await readCleanupAsset(config.userBasePath, cat, key);
    if (!asset) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        return res.end('not found');
    }
    res.writeHead(200, {
        'Content-Type': asset.contentType,
        'Content-Length': asset.buf.length,
        'Cache-Control': 'no-store',
    });
    res.end(asset.buf);
});
route('/storage/purge', async (req: Req, res: http.ServerResponse) => {
    const body = (req.body || {}) as { orphanBins?: string[]; coverBackups?: string[]; leftovers?: string[] };
    const result = await purgeRedundantStorage(config.userBasePath, body);
    sendJson(res, { code: 200, ...result });
});
route('/getAllCovers', async (req: Req, res: http.ServerResponse) => {
    const serial = req.params?.get('serial') || undefined;
    const items = await findAllCachedCovers(serial);
    sendJson(res, { code: 200, data: { items, total: items.length } });
});
// 把只读锚点解析成"此刻"的完整路径 —— 只读层双击打开原文件时走它。
// 见 resolveAnchorController 的注释：修的是"用地址形态当判据"这个设计缺陷。
route('/resolveAnchor', resolveAnchorController);
// 反方向：实时路径 → 只读锚点。拔盘时把当前屏降级成只读用（见 anchorOfController）。
route('/anchorOf', anchorOfController);
// 判断是否为缓存采集源头（顶层根目录）

// 管理助手（Phase 1：规则 CRUD + 单站试跑，暂无写盘）。经同一 route() 咽喉点注册，
// 自动受 token 校验与统一错误兜底；sendJson/dataDir 以依赖注入传入，避免循环引用。
// 深度重扫走 assistant 自己的实时清单（纯 readdir+stat，零抽帧、不写缓存），
// 不需要从这儿注入 scanAndCache —— 缓存的写入入口保持唯一。
for (const [assistantPath, assistantHandler] of createAssistantRoutes({ sendJson, dataDir: config.userBasePath, scanAndCache })) {
    route(assistantPath, assistantHandler);
}

// 清单（收藏分类）。与助手同一模式：经 route() 咽喉点注册（自动受 token 校验与统一兜底），
// sendJson/dataDir 依赖注入（不 import 本文件，避免循环引用）。所有路由零读盘。
for (const [playlistPath, playlistHandler] of createPlaylistRoutes({ sendJson, dataDir: config.userBasePath })) {
    route(playlistPath, playlistHandler);
}

// 领域库（演员 / 作品资料 / 手动分配）。同一模式：依赖注入 + 经 route() 咽喉点。
// ⚠️ 这里只读 `library.sqlite` 与内存盘表，**零读盘**（跨盘作品列表拔盘也能列）。
/**
 * 位置索引：订阅缓存的写通知 + 先建一份。
 * ⚠️ 不要在这里再 `initCacheDb` —— 缓存库自己在模块加载时就初始化了（nedb.ts 末尾），
 *    再调一次会把库关掉重开。`exportAllCacheDocs()` 内部会 `await ensureReady()`，等着就行。
 */
initLocationIndex();

for (const [libraryPath, libraryHandler] of createLibraryRoutes({
    sendJson, dataDir: config.userBasePath,
    drives: async () => (await getDrives()).filter(d => d.root).map(d => ({ serial: d.serial, root: d.root })),
})) {
    route(libraryPath, libraryHandler);
}

route('/', function (_req, res) {
    res.end('hi! i`m ace.');
});

/**
 * 只放行本机来源。
 *
 * 原来是 `Access-Control-Allow-Origin: *` 配 `Allow-Credentials: true` —— 浏览器本来就
 * 拒绝这个组合，等于白写；而 `*` 意味着用户随便打开一个网页，那个网页里的脚本就能
 * fetch 127.0.0.1:3060，把他硬盘上的目录结构整个读走。
 */
function cors(req: Req, res: http.ServerResponse) {
    const origin = req.headers.origin;
    // 开发时是 Vite 的 http://localhost:5173；
    // 打包后 Electron 加载 file://，Origin 头是字面量 'null'
    const allowed = !origin || origin === 'null' || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);

    if (allowed) {
        res.setHeader('Access-Control-Allow-Origin', origin || '*');
        res.setHeader('Vary', 'Origin');
    }
    res.setHeader('Access-Control-Allow-Methods', 'OPTIONS, GET, POST, DELETE');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, token');
}

const MAX_JSON_BODY_BYTES = 16 * 1024 * 1024;

const app = http.createServer((req: Req, res) => {
    const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const method = req.method?.toUpperCase();
    const route = parsedUrl.pathname;
    req.params = parsedUrl.searchParams;

    cors(req, res);

    if (method === 'OPTIONS') {
        res.writeHead(204);
        return res.end();
    }

    /**
     * 口令校验 —— 放在这里是因为这个回调是**所有请求的唯一入口**。
     *
     * 为什么需要：这是个裸 HTTP 服务，**任何网页**都能朝 127.0.0.1:3060 发请求。
     * 浏览器确实会拦掉"跨域读响应"，但**请求本身照样会打进来并被执行** ——
     * 光 `/getFileTree` 一条就能让主进程递归 stat 整块盘（界面卡住、硬盘狂响）。
     *
     * 为什么不能用 `Origin` 名单代替：打包后应用自己就跑在 `file://`，
     * 它的 Origin 是字面量 `'null'` —— 和任意一个恶意 `file://` / `data:` 页面
     * **完全无法区分**。拿一个自己都伪造得出的东西当凭证，等于没校验。
     *
     * 为什么口令放在 URL 里（`?t=`）而不是请求头：缩略图是靠 `<img src>` 取的，
     * **浏览器不会给 `<img>` 加自定义请求头**。放 URL 里才能让所有出口用同一个机制。
     * 代价是口令会出现在 URL 上 —— 本地服务、没有任何对外跳转，这个暴露面是零。
     */
    if (req.params.get('t') !== LOCAL_TOKEN) {
        return sendJson(res, { code: 403, error: 'forbidden' }, 403);
    }

    const next = () => {
        if (events.getEventListeners(event, route).length) {
            event.emit(route, req, res);
        } else {
            sendJson(res, { code: 404, error: 'Not Found' }, 404);
        }
    };

    if (method === 'POST') {
        const chunks: Buffer[] = [];
        let totalBytes = 0;
        let tooLarge = false;
        let errored = false;

        req.on('error', () => {
            errored = true;
            if (!res.writableEnded) {
                if (res.headersSent) res.end();
                else sendJson(res, { code: 400, error: '读取请求体失败' }, 400);
            }
        });
        req.on('data', (chunk: Buffer | string) => {
            if (tooLarge || errored) return;
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            totalBytes += buf.length;
            if (totalBytes > MAX_JSON_BODY_BYTES) {
                tooLarge = true;
                chunks.length = 0;
                return;
            }
            chunks.push(buf);
        });
        req.on('end', () => {
            if (errored) return;
            if (tooLarge) {
                return sendJson(res, { code: 413, error: '请求体过大' }, 413);
            }
            const raw = Buffer.concat(chunks).toString('utf8').trim();
            if (!raw) {
                req.body = {};
                return next();
            }
            try {
                const parsed: unknown = JSON.parse(raw);
                if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
                    return sendJson(res, { code: 400, error: '请求体必须是 JSON 对象' }, 400);
                }
                req.body = parsed;
            } catch {
                return sendJson(res, { code: 400, error: '请求体不是有效的 JSON' }, 400);
            }
            next();
        });
        return;
    }

    if (method === 'GET' || method === 'DELETE') return next();

    sendJson(res, { code: 405, error: 'method not allowed' }, 405);
});

const SERVER_PORT_FILE = path.join(config.userBasePath, 'server-port.json');
let activePort = 3060;
let configuredPort: number | null = null;
let fallbackFromPort: number | null = null;
let serverReadyPromise: Promise<number> | null = null;

function normalizePort(raw: unknown): number | null {
    if (raw === null || raw === undefined || raw === '' || raw === 0) return null;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1024 || n > 65535) return null;
    return n;
}

async function readConfiguredPort(): Promise<number | null> {
    try {
        const text = await fsasync.readFile(SERVER_PORT_FILE, 'utf8');
        const parsed = JSON.parse(text) as { port?: unknown };
        return normalizePort(parsed?.port);
    } catch {
        return null;
    }
}

async function writeConfiguredPort(port: number | null): Promise<void> {
    await atomicWrite(SERVER_PORT_FILE, JSON.stringify({ port }, null, 2));
}

async function serverPortController(req: Req, res: http.ServerResponse) {
    if (req.method?.toUpperCase() === 'POST') {
        const raw = (req.body as { port?: unknown } | undefined)?.port;
        const isAuto = raw === null || raw === undefined || raw === '' || raw === 0;
        const nextPort = normalizePort(raw);
        if (!isAuto && nextPort === null) {
            return sendJson(res, { code: 400, error: '端口号必须是 1024 ~ 65535 之间的整数，或留空自动分配' }, 400);
        }
        await writeConfiguredPort(nextPort);
        configuredPort = nextPort;
        return sendJson(res, {
            code: 200,
            configuredPort,
            activePort,
            fallbackFrom: fallbackFromPort,
            restartRequired: nextPort !== null ? nextPort !== activePort : false,
        });
    }

    return sendJson(res, {
        code: 200,
        configuredPort,
        activePort,
        fallbackFrom: fallbackFromPort,
    });
}

function listenOnPort(port: number): Promise<number> {
    return new Promise((resolve, reject) => {
        const onError = (err: NodeJS.ErrnoException) => {
            app.off('error', onError);
            reject(err);
        };
        app.once('error', onError);
        app.listen(port, '127.0.0.1', () => {
            app.off('error', onError);
            const addr = app.address() as AddressInfo | null;
            resolve(addr?.port || port);
        });
    });
}

export function getServerPort(): number {
    return activePort;
}

export function whenServerReady(): Promise<number> {
    if (process.env.FF_NO_AUTO_LISTEN === '1') return Promise.resolve(0);
    if (serverReadyPromise) return serverReadyPromise;
    serverReadyPromise = (async () => {
        await whenBinReady();
        configuredPort = await readConfiguredPort();
        fallbackFromPort = null;

        if (configuredPort !== null) {
            try {
                activePort = await listenOnPort(configuredPort);
                console.log(`Local Server: http://127.0.0.1:${activePort}/`);
                return activePort;
            } catch (err) {
                const code = (err as NodeJS.ErrnoException)?.code;
                console.warn(`[server] 配置端口 ${configuredPort} 启动失败 (${code || err})，自动回退到空闲端口`);
                fallbackFromPort = configuredPort;
            }
        }

        activePort = await listenOnPort(0);
        console.log(`Local Server (auto): http://127.0.0.1:${activePort}/`);
        return activePort;
    })();
    return serverReadyPromise;
}

/**
 * 必须显式绑 127.0.0.1。
 * `app.listen(...)` 不写 host 会绑到所有网卡上 —— 同一个 Wi-Fi 下别人直接就能
 * 访问这个服务，而它能读你任何路径的目录列表。
 *
 * ⚠️ 还要等**图片仓就绪**再 listen（2026-10-04 补）：`initBinStore()` 是模块加载时
 * 发起的异步动作（mkdir + readdir），而本文件是 **import 即 listen**（渲染层 bundle
 * 一加载就起服务）。原先直接 listen 的后果：端口可能先就绪、`names` 还是空集 ⇒
 * 那零点几秒内进来的请求，`wire()` 会判定"这一层没有图" ⇒ **首屏一排白格子**（刷新才恢复）。
 */
app.on('error', function (err: NodeJS.ErrnoException) {
    console.error('[server] 本地服务异常:', err);
});
if (process.env.NODE_ENV !== 'test') {
    void whenServerReady().catch((err) => {
        console.error('[server] 本地服务启动失败:', err);
    });
}

// 这里原来有一句「启动时清理旧格式缓存」（dropLegacyRecords）—— 已删除。
// 它的判据是 `{ v: { $ne: 2 } }`，而 nedb 的 `$ne` 连"字段不存在"也匹配，
// 于是一次误删掉了"格式正确、只是没打版本号"的记录；而删除本身就意味着要碰盘。
// 现在版本不符的记录**不会被删**，只在 findCache 里被当作未命中，
// 下次浏览那个目录时被新记录自然覆盖（见 electron/server/nedb.ts）。
