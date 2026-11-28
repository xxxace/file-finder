/**
 * 领域库 HTTP 端点（`/library/*`）—— 「演员」页与预览资料卡的唯一数据来源
 * ===========================================================================
 * 与 `assistant/index.ts` 同一个模式：`sendJson` 以依赖注入传入，避免与
 * `server/index.ts` 形成运行时循环引用；路由经 `route()` 咽喉点注册（自动受
 * token 校验与统一错误兜底）。
 *
 * ⚠️ `route()` 是**精确匹配 pathname** ⇒ 所有参数走 query（`?id=` / `?key=`），
 * 不要再往下加路径段。
 *
 * 地址口径（唯一判据，和 FileFinder 一致）：
 *   · 盘**在线** ⇒ 返回真实路径 `H:/影片/SSIS-001`（可以直接播 / 直接定位）
 *   · 盘**离线** ⇒ 返回只读锚点 `#<serial>/影片/SSIS-001`（跨盘浏览不能依赖盘插着）
 * 转换只在这一处做，前端拿到什么就展示什么 —— 两边各算一次必然漂。
 */
import type http from 'node:http';
import { getDrives } from '../utils/driveIdentity';
import { hasBin, thumbNameOf } from '../utils/binStore';
import {
    listActors, getActorDetail, mergeActors, importActorAliases, getWorkDetail,
    assignManualActors, listWorksMissingActors, listLocationsFor,
} from './libraryRepo';
import type { WorkLocationRecord } from './libraryRepo';
import { getLibraryDb } from './libraryDb';
import { startAvatarFillJob } from './assistant/actorMatch';
import { relOfPath } from './assistant/textNormalize';

type ReqLike = http.IncomingMessage & { params?: URLSearchParams; body?: any };
type SendJson = (res: http.ServerResponse, body: unknown, status?: number) => void;

export interface LibraryDeps {
    sendJson: SendJson;
    /**
     * 当前在线盘列表。可注入（单测不碰真盘）。
     * 只用于把 `(serial, relPath)` 翻成前端可用的地址。
     */
    drives?: () => Promise<Array<{ serial: string; root: string }>>;
    /** 数据目录（补头像任务要用它读站点规则） */
    dataDir: string;
}

export type LibraryRoute = [string, (req: ReqLike, res: http.ServerResponse) => unknown];

/** 盘根补上分隔符（`H:` → `H:/`） */
function withSlash(root: string): string {
    return root.endsWith('/') || root.endsWith('\\') ? root : `${root}/`;
}

/** 位置 → 前端地址（在线给真实路径，离线给只读锚点） */
export function locationPath(
    loc: WorkLocationRecord,
    roots: Map<string, string>,
): { path: string; online: boolean } {
    const root = roots.get(loc.serial.toUpperCase());
    if (root) return { path: `${withSlash(root)}${loc.relPath}`, online: true };
    return { path: `#${loc.serial}/${loc.relPath}`, online: false };
}

/** 头像缩略图的 bin 键（离线可见的那张）；没有就 null，前端回落首字占位 */
export function avatarThumbOf(sig: string | null | undefined): string | null {
    const name = thumbNameOf(sig ?? undefined);
    return name && hasBin(name) ? name : null;
}

export function createLibraryRoutes(deps: LibraryDeps): LibraryRoute[] {
    const { sendJson } = deps;

    /** 一次性取盘根表：一次请求只扫一遍盘表，不要每个位置查一次 */
    const readRoots = async (): Promise<Map<string, string>> => {
        const map = new Map<string, string>();
        try {
            const drives = deps.drives
                ? await deps.drives()
                : (await getDrives()).filter(d => d.root).map(d => ({ serial: d.serial, root: d.root }));
            for (const d of drives) map.set(String(d.serial).toUpperCase(), d.root);
        } catch {
            // 盘表拿不到 ⇒ 全部按离线处理（给锚点，点开时再解析）
        }
        return map;
    };

    async function actors(req: ReqLike, res: http.ServerResponse) {
        const q = req.params?.get('q') || '';
        const rows = listActors({ q });
        sendJson(res, {
            code: 200,
            actors: rows.map(a => ({ ...a, avatarThumb: avatarThumbOf(a.avatarSig) })),
        });
    }

    async function actor(req: ReqLike, res: http.ServerResponse) {
        const id = req.params?.get('id') || '';
        if (!id) {
            sendJson(res, { code: 400, error: '缺少 id' });
            return;
        }
        const detail = getActorDetail(id);
        if (!detail) {
            sendJson(res, { code: 404, error: '演员不存在' }, 404);
            return;
        }
        const roots = await readRoots();
        const locations = listLocationsFor(detail.works.map(w => w.workKey));
        sendJson(res, {
            code: 200,
            actor: {
                ...detail,
                avatarThumb: avatarThumbOf(detail.avatarSig),
                works: detail.works.map(w => ({
                    ...w,
                    locations: (locations.get(w.workKey) ?? []).map(l => ({ ...l, ...locationPath(l, roots) })),
                })),
            },
        });
    }

    async function merge(req: ReqLike, res: http.ServerResponse) {
        const body = (req.body || {}) as { fromActorId?: string; toActorId?: string };
        if (!body.fromActorId || !body.toActorId) {
            sendJson(res, { code: 400, error: '缺少 fromActorId / toActorId' });
            return;
        }
        if (body.fromActorId === body.toActorId) {
            sendJson(res, { code: 400, error: '不能把演员并进自己' });
            return;
        }
        const result = await mergeActors(body.fromActorId, body.toActorId);
        sendJson(res, { code: 200, ...result, actor: getActorDetail(body.toActorId) });
    }

    async function importAliases(req: ReqLike, res: http.ServerResponse) {
        const body = (req.body || {}) as { pairs?: Array<{ canonical: string; alias: string }> };
        if (!Array.isArray(body.pairs) || !body.pairs.length) {
            sendJson(res, { code: 400, error: '缺少 pairs 数组' });
            return;
        }
        sendJson(res, { code: 200, ...(await importActorAliases(body.pairs)) });
    }

    /**
     * 批量补头像：本模块**不联网**，只把演员名单交给助手起任务
     * （与「补封面」共用同一套 job/进度/暂停语义）。
     */
    async function fillAvatars(req: ReqLike, res: http.ServerResponse) {
        const body = (req.body || {}) as { actorIds?: string[] };
        const ids = Array.isArray(body.actorIds) && body.actorIds.length
            ? body.actorIds
            : listActors({}).filter(a => !a.avatarSig).map(a => a.actorId);
        if (!ids.length) {
            sendJson(res, { code: 200, jobId: null, total: 0, message: '没有需要补头像的演员' });
            return;
        }
        sendJson(res, { code: 200, ...(await startAvatarFillJob(ids, deps.dataDir)) });
    }

    async function work(req: ReqLike, res: http.ServerResponse) {
        const key = req.params?.get('key') || '';
        const serial = req.params?.get('serial') || '';
        const relPath = req.params?.get('relPath') || '';
        const diskPath = req.params?.get('path') || '';

        // 支持"只知道物理位置"的调用方（预览层手上是完整路径 / 只读锚点）
        let workKey = key;
        if (!workKey && diskPath) workKey = await findWorkKeyByDiskPath(diskPath, readRoots);
        if (!workKey && serial && relPath) workKey = findWorkKeyByLocation(serial, relPath);
        if (!workKey) {
            sendJson(res, { code: 400, error: '缺少 key，或 path / serial + relPath 定位不到作品' });
            return;
        }
        const detail = getWorkDetail(workKey);
        if (!detail) {
            // 没入库不是错误：预览层据此走"纯图片"那条干净路径
            sendJson(res, { code: 200, work: null });
            return;
        }
        const roots = await readRoots();
        sendJson(res, {
            code: 200,
            work: {
                ...detail,
                actors: detail.actors.map(a => ({ ...a, avatarThumb: avatarThumbOf(getActorAvatarSig(a.actorId)) })),
                locations: detail.locations.map(l => ({ ...l, ...locationPath(l, roots) })),
            },
        });
    }

    async function missingActors(_req: ReqLike, res: http.ServerResponse) {
        const roots = await readRoots();
        const rows = listWorksMissingActors();
        const locations = listLocationsFor(rows.map(r => r.workKey));
        sendJson(res, {
            code: 200,
            works: rows.map(r => ({
                ...r,
                locations: (locations.get(r.workKey) ?? []).map(l => ({ ...l, ...locationPath(l, roots) })),
            })),
        });
    }

    async function bindActors(req: ReqLike, res: http.ServerResponse) {
        const body = (req.body || {}) as { workKey?: string; actorIds?: string[]; newActorNames?: string[] };
        if (!body.workKey) {
            sendJson(res, { code: 400, error: '缺少 workKey' });
            return;
        }
        const ids = await assignManualActors(body.workKey, body.actorIds ?? [], body.newActorNames ?? []);
        sendJson(res, { code: 200, actorIds: ids, work: getWorkDetail(body.workKey) });
    }

    return [
        ['/library/actors', (req, res) => {
            if (req.method?.toUpperCase() !== 'GET') return sendJson(res, { code: 405, error: 'method not allowed' }, 405);
            return actors(req, res);
        }],
        ['/library/actor', (req, res) => {
            if (req.method?.toUpperCase() !== 'GET') return sendJson(res, { code: 405, error: 'method not allowed' }, 405);
            return actor(req, res);
        }],
        ['/library/actors/merge', (req, res) => {
            if (req.method?.toUpperCase() !== 'POST') return sendJson(res, { code: 405, error: 'method not allowed' }, 405);
            return merge(req, res);
        }],
        ['/library/actors/aliases/import', (req, res) => {
            if (req.method?.toUpperCase() !== 'POST') return sendJson(res, { code: 405, error: 'method not allowed' }, 405);
            return importAliases(req, res);
        }],
        ['/library/actors/avatars/fill', (req, res) => {
            if (req.method?.toUpperCase() !== 'POST') return sendJson(res, { code: 405, error: 'method not allowed' }, 405);
            return fillAvatars(req, res);
        }],
        ['/library/work', (req, res) => {
            if (req.method?.toUpperCase() !== 'GET') return sendJson(res, { code: 405, error: 'method not allowed' }, 405);
            return work(req, res);
        }],
        ['/library/works/missing-actors', (req, res) => {
            if (req.method?.toUpperCase() !== 'GET') return sendJson(res, { code: 405, error: 'method not allowed' }, 405);
            return missingActors(req, res);
        }],
        ['/library/work/actors', (req, res) => {
            if (req.method?.toUpperCase() !== 'POST') return sendJson(res, { code: 405, error: 'method not allowed' }, 405);
            return bindActors(req, res);
        }],
    ];
}

// ── 两个小查询：只在「按位置找作品」与「演员头像指纹」用得到 ────────────────────

/**
 * 按物理位置找作品。
 *
 * ⚠️ 调用方（渲染层）手上的路径是**绝对路径**（`H:/影片/SSIS-001`）或**只读锚点**
 * （`#<serial>/影片/SSIS-001`），而库里 `work_locations.rel_path` 存的是**盘内相对路径**
 * （`影片/SSIS-001`）。2026-11-28 之前这里直接拿原串比对 ⇒ 永远查不到、`/library/work`
 * 一律 400（预览资料栏一直是空的，只在 API 手测时"能用"）。
 * 归一只有一份实现（`relOfPath`），放服务端而不是渲染层：界面上任何位置都能传原样路径。
 */
function findWorkKeyByLocation(serial: string, relPath: string): string {
    try {
        const rel = relOfPath(relPath);
        if (!rel) return '';
        const row = getLibraryDb()
            .prepare('SELECT work_key FROM work_locations WHERE serial = ? AND rel_path = ?')
            .get(serial, rel) as { work_key: string } | undefined;
        return row?.work_key ?? '';
    } catch {
        return '';
    }
}

/**
 * 完整位置 → 作品。盘符换 serial 这一步只有服务端做得了（盘表在主进程），
 * 所以渲染层直接传 `?path=` 原样路径，别自己猜 serial。
 */
async function findWorkKeyByDiskPath(
    diskPath: string,
    readRoots: () => Promise<Map<string, string>>,
): Promise<string> {
    const p = diskPath.replace(/\\/g, '/').trim();
    if (!p) return '';
    if (p.startsWith('#')) {
        const cut = p.indexOf('/', 1);
        const serial = (cut === -1 ? p.slice(1) : p.slice(1, cut)).toUpperCase();
        const rest = cut === -1 ? '' : p.slice(cut + 1);
        return serial ? findWorkKeyByLocation(serial, rest) : '';
    }

    const lower = p.toLowerCase();
    for (const [serial, root] of await readRoots()) {
        const norm = String(root || '').replace(/\\/g, '/');
        if (!norm) continue;
        const prefix = norm.endsWith('/') ? norm : `${norm}/`;
        if (lower.startsWith(prefix.toLowerCase())) {
            return findWorkKeyByLocation(serial.toUpperCase(), p.slice(prefix.length));
        }
    }
    return '';
}

function getActorAvatarSig(actorId: string): string | null {
    try {
        const row = getLibraryDb()
            .prepare('SELECT avatar_sig FROM actors WHERE actor_id = ?')
            .get(actorId) as { avatar_sig: string | null } | undefined;
        return row?.avatar_sig ?? null;
    } catch {
        return null;
    }
}
