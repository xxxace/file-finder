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
import * as fsp from 'node:fs/promises';
import { getDrives, readRegistry, splitPath } from '../utils/driveIdentity';
import { hasBin, previewNameOf, thumbNameOf } from '../utils/binStore';
import { findCache } from './nedb';
import { isSubtitleFile } from './subtitleExt';
import type { FileInfo } from './index';
import {
    listActors, getActorDetail, mergeActors, importActorAliases, getWorkDetail,
    assignManualActors, listWorksMissingActors, listKnownWorkKeys, hasWorkKey, listLocationsFor,
    clearAllActorAvatars, removeActorAlias, addActorAlias, splitMergedActor, setActorGender, setActorAvatarSkip, unlinkWorkActor, updateActorAvatar,
    setActorWallHidden,
    listAvatarCandidates, useAvatarCandidate,
    clearWorkMeta,
    MANUAL_WORK_FIELDS, updateWorkMeta, upsertActorProfile,
} from './libraryRepo';
import type { ActorGender, ManualWorkField, WorkLocationRecord, WorkMetaPatch } from './libraryRepo';
import { allDerivedWorkKeys, ensureLocationsReady, workKeyAt, workKeysAtPath } from './locationIndex';
import { cacheAvatarBin, fetchAvatarToBin, startAvatarFillJob } from './assistant/actorMatch';
import { isUsableCoverUrl } from './assistant/coverImage';
import { parseTitle } from './assistant/match';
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

    /**
     * 盘别名（主人手录的 label）：**离线盘也查得到** —— 它按 serial 存在注册表里，
     * 不依赖盘插没插。一次请求读一次（几 KB 的 JSON），别每个位置查一次。
     */
    const readLabels = async (): Promise<Map<string, string>> => {
        const reg = await readRegistry();
        const out = new Map<string, string>();
        for (const [serial, rec] of Object.entries(reg)) {
            const label = (rec as { label?: string }).label?.trim();
            if (label) out.set(serial.toUpperCase(), label);
        }
        return out;
    };

    /** 位置行的公共形状：地址口径 + 盘别名 */
    const withLabel = (
        l: { serial: string; relPath: string; kind: string },
        roots: Map<string, string>,
        labels: Map<string, string>,
    ) => ({
        ...l,
        ...locationPath(l as WorkLocationRecord, roots),
        label: labels.get(l.serial.toUpperCase()) ?? null,
    });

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
        const onlyWithWorks = req.params?.get('onlyWithWorks') === '1';
        // scope=hidden ⇒ 「已移出」清单（男演员 + 主人手动移出的）；判据只有 libraryRepo 一份
        const scope = req.params?.get('scope') === 'hidden' ? 'hidden' : 'wall';
        const rows = listActors({ q, minWorks: onlyWithWorks ? 1 : 0, scope });
        sendJson(res, {
            code: 200,
            actors: rows.map(a => ({ ...a, avatarThumb: avatarThumbOf(a.avatarSig) })),
        });
    }

    async function actor(req: ReqLike, res: http.ServerResponse) {
        const id = req.params?.get('id') || '';
        if (!id) {
            sendJson(res, { code: 400, error: '缺少 id' }, 400);
            return;
        }
        const detail = getActorDetail(id);
        if (!detail) {
            sendJson(res, { code: 404, error: '演员不存在' }, 404);
            return;
        }
        // 位置是派生的 ⇒ 先确保索引跟上（扫描刚写完时它可能还差一拍）
        await ensureLocationsReady();
        const [roots, labels] = await Promise.all([readRoots(), readLabels()]);
        const keys = detail.works.map(w => w.workKey);
        const locations = listLocationsFor(keys);
        const mediaMap = await resolveWorkMediaFromCache(keys, locations, roots);
        sendJson(res, {
            code: 200,
            actor: {
                ...detail,
                avatarThumb: avatarThumbOf(detail.avatarSig),
                works: detail.works.map(w => {
                    const media = mediaMap.get(w.workKey);
                    return {
                        ...w,
                        coverThumb: media?.coverThumb ?? null,
                        coverPreview: media?.coverPreview ?? null,
                        playPath: media?.playPath ?? null,
                        locations: (locations.get(w.workKey) ?? []).map(l => withLabel(l as WorkLocationRecord, roots, labels)),
                    };
                }),
            },
        });
    }

    async function merge(req: ReqLike, res: http.ServerResponse) {
        const body = (req.body || {}) as { fromActorId?: unknown; toActorId?: unknown };
        const fromId = typeof body.fromActorId === 'string' ? body.fromActorId.trim() : '';
        const toId = typeof body.toActorId === 'string' ? body.toActorId.trim() : '';
        if (!fromId || !toId) {
            sendJson(res, { code: 400, error: '缺少 fromActorId / toActorId' }, 400);
            return;
        }
        if (fromId === toId) {
            sendJson(res, { code: 400, error: '不能把演员并进自己' }, 400);
            return;
        }
        const result = await mergeActors(fromId, toId);
        sendJson(res, { code: 200, ...result, actor: getActorDetail(toId) });
    }

    async function importAliases(req: ReqLike, res: http.ServerResponse) {
        const body = (req.body || {}) as { pairs?: unknown };
        if (!Array.isArray(body.pairs) || !body.pairs.length) {
            sendJson(res, { code: 400, error: '缺少 pairs 数组' }, 400);
            return;
        }
        const validPairs: Array<{ canonical: string; alias: string }> = [];
        for (const item of body.pairs) {
            if (!item || typeof item !== 'object' || Array.isArray(item)) {
                sendJson(res, { code: 400, error: 'pairs 每一项必须是 { canonical, alias }' }, 400);
                return;
            }
            const rec = item as { canonical?: unknown; alias?: unknown };
            if (typeof rec.canonical !== 'string' || typeof rec.alias !== 'string') {
                sendJson(res, { code: 400, error: 'pairs 每一项的 canonical / alias 必须是字符串' }, 400);
                return;
            }
            validPairs.push({ canonical: rec.canonical, alias: rec.alias });
        }
        sendJson(res, { code: 200, ...(await importActorAliases(validPairs)) });
    }

    /**
     * 批量补头像：本模块**不联网**，只把演员名单交给助手起任务
     * （与「补封面」共用同一套 job/进度/暂停语义）。
     *
     * 名单判据（2026-12-02）：**当前页签看到的那份，不多不少** —— `scope` 由前端给
     * （wall / hidden），名单仍在这里生成，前端不下发 id（否则搜索过滤后的子集会被当成全部）。
     * 不再按"有没有作品"截断：墙上/已移出都已经显示 0 部演员了，留着这个条件就是"补不全"的暗坑。
     */
    async function fillAvatars(req: ReqLike, res: http.ServerResponse) {
        const body = (req.body || {}) as {
            actorIds?: unknown; includeExisting?: boolean; scope?: 'wall' | 'hidden';
        };
        if (body.actorIds !== undefined && !Array.isArray(body.actorIds)) {
            sendJson(res, { code: 400, error: 'actorIds 必须是数组' }, 400);
            return;
        }
        const requestedIds = Array.isArray(body.actorIds)
            ? body.actorIds.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
            : [];
        const ids = requestedIds.length
            ? requestedIds
            : listActors({ scope: body.scope === 'hidden' ? 'hidden' : 'wall' })
                // skip = 用户判定「抓不到，别再自动动她」：批量补不带上；显式单人操作不受限
                .filter(a => !a.avatarSkip && (body.includeExisting || !a.avatarSig))
                .map(a => a.actorId);
        if (!ids.length) {
            sendJson(res, { code: 200, jobId: null, total: 0, message: '没有需要补头像的演员' });
            return;
        }
        sendJson(res, { code: 200, ...(await startAvatarFillJob(ids, deps.dataDir, { forceRefresh: body.includeExisting === true })) });
    }

    async function work(req: ReqLike, res: http.ServerResponse) {
        const key = req.params?.get('key') || '';
        const serial = req.params?.get('serial') || '';
        const relPath = req.params?.get('relPath') || '';
        const diskPath = req.params?.get('path') || '';

        // 支持"只知道物理位置"的调用方（预览层手上是完整路径 / 只读锚点）
        let rootsPromise: Promise<Map<string, string>> | null = null;
        const getRoots = () => (rootsPromise ??= readRoots());

        await ensureLocationsReady();
        let workKey = key;
        if (!workKey && diskPath) {
            workKey = (await findWorkKeyByDiskPath(diskPath, getRoots)).workKey;
        }
        if (!workKey && serial && relPath) {
            workKey = findWorkKeyUnderSerial(serial, relPath).workKey;
        }
        if (!workKey) {
            sendJson(res, { code: 400, error: '缺少 key，或 path / serial + relPath 定位不到作品' }, 400);
            return;
        }
        const detail = getWorkDetail(workKey);
        if (!detail) {
            // 没入库不是错误：预览层据此走"纯图片"那条干净路径
            sendJson(res, { code: 200, work: null });
            return;
        }
        const [roots, labels] = await Promise.all([getRoots(), readLabels()]);
        // `getWorkDetail` 里的位置已经是派生的，不用再对账（重算本身就是自愈）
        sendJson(res, {
            code: 200,
            work: {
                ...detail,
                actors: detail.actors.map(a => ({ ...a, avatarThumb: avatarThumbOf(a.avatarSig) })),
                locations: detail.locations.map(l => withLabel(l, roots, labels)),
            },
        });
    }

    async function missingActors(_req: ReqLike, res: http.ServerResponse) {
        await ensureLocationsReady();
        const [roots, labels] = await Promise.all([readRoots(), readLabels()]);
        const rows = listWorksMissingActors();
        const locations = listLocationsFor(rows.map(r => r.workKey));
        // 封面走 cache.sqlite + bin.sqlite **零读盘**解析；与演员作品页同一套实现（resolveWorkMediaFromCache）
        const media = await resolveWorkMediaFromCache(rows.map(r => r.workKey), locations, roots);
        sendJson(res, {
            code: 200,
            works: rows.map(r => ({
                ...r,
                coverThumb: media.get(r.workKey)?.coverThumb ?? null,
                locations: (locations.get(r.workKey) ?? []).map(l => withLabel(l as WorkLocationRecord, roots, labels)),
            })),
        });
    }

    async function bindActors(req: ReqLike, res: http.ServerResponse) {
        const body = (req.body || {}) as { workKey?: unknown; actorIds?: unknown; newActorNames?: unknown };
        const workKey = typeof body.workKey === 'string' ? body.workKey.trim() : '';
        if (!workKey) {
            sendJson(res, { code: 400, error: '缺少 workKey' }, 400);
            return;
        }
        if (body.actorIds !== undefined && !Array.isArray(body.actorIds)) {
            sendJson(res, { code: 400, error: 'actorIds 必须是数组' }, 400);
            return;
        }
        if (body.newActorNames !== undefined && !Array.isArray(body.newActorNames)) {
            sendJson(res, { code: 400, error: 'newActorNames 必须是数组' }, 400);
            return;
        }
        const actorIds = (body.actorIds ?? []).filter((x): x is string => typeof x === 'string' && x.trim().length > 0);
        const newActorNames = (body.newActorNames ?? []).filter((x): x is string => typeof x === 'string' && x.trim().length > 0);
        const ids = await assignManualActors(workKey, actorIds, newActorNames);
        sendJson(res, { code: 200, actorIds: ids, work: getWorkDetail(workKey) });
    }

    async function updateGender(req: ReqLike, res: http.ServerResponse) {
        const body = (req.body || {}) as { actorId?: string; gender?: ActorGender };
        if (!body.actorId || (body.gender !== 'female' && body.gender !== 'male' && body.gender !== 'unknown')) {
            sendJson(res, { code: 400, error: '缺少 actorId 或非法 gender' }, 400);
            return;
        }
        await setActorGender(body.actorId, body.gender);
        sendJson(res, { code: 200, ok: true });
    }

    /**
     * 移出 / 恢复到演员墙。
     * `gender` 可选：界面上「标为男/女演员并移出墙外」是**一个**动作，两个事实一起落库。
     * 恢复时不需要传性别 —— 当初按男演员移出的那条，由 repo 一并撤掉标记（见 setActorWallHidden）。
     */
    async function updateWallHidden(req: ReqLike, res: http.ServerResponse) {
        const body = (req.body || {}) as { actorId?: string; hidden?: boolean; gender?: ActorGender };
        if (!body.actorId || typeof body.hidden !== 'boolean') {
            sendJson(res, { code: 400, error: '缺少 actorId 或 hidden' }, 400);
            return;
        }
        if (body.gender && body.gender !== 'female' && body.gender !== 'male' && body.gender !== 'unknown') {
            sendJson(res, { code: 400, error: '非法 gender' }, 400);
            return;
        }
        await setActorWallHidden(body.actorId, body.hidden, body.gender);
        sendJson(res, { code: 200, ok: true, onWall: !body.hidden });
    }

    async function setManualAvatar(req: ReqLike, res: http.ServerResponse) {
        const body = (req.body || {}) as {
            actorId?: string; filePath?: string; url?: string; sig?: string; clear?: boolean;
        };
        if (!body.actorId || (!body.clear && !body.filePath && !body.url && !body.sig)) {
            sendJson(res, { code: 400, error: '缺少 actorId，以及 clear / sig / filePath / url 之一' }, 400);
            return;
        }
        if (body.clear) {
            await updateActorAvatar(body.actorId, { avatarUrl: null, avatarSig: null, avatarSource: null });
            sendJson(res, { code: 200, sig: null, avatarThumb: null });
            return;
        }
        if (body.sig) {
            const ok = await useAvatarCandidate(body.actorId, body.sig);
            if (!ok) {
                sendJson(res, { code: 400, error: '这张头像不在「用过的头像」里' }, 400);
                return;
            }
            sendJson(res, { code: 200, sig: body.sig, avatarThumb: avatarThumbOf(body.sig) });
            return;
        }
        let sig: string | null = null;
        if (body.filePath) {
            if (typeof body.filePath !== 'string' || !splitPath(body.filePath) || body.filePath.includes('..')) {
                sendJson(res, { code: 400, error: '图片路径不合法' }, 400);
                return;
            }
            try {
                const buf = await fsp.readFile(body.filePath);
                sig = await cacheAvatarBin(buf);
            } catch {
                sendJson(res, { code: 400, error: '读取本地图片失败' }, 400);
                return;
            }
            if (!sig) {
                sendJson(res, { code: 400, error: '不支持的图片格式' }, 400);
                return;
            }
            await updateActorAvatar(body.actorId, { avatarSig: sig, avatarSource: 'disk' });
        } else if (body.url) {
            if (!isUsableCoverUrl(body.url)) {
                sendJson(res, { code: 400, error: '图片地址必须是 http/https 绝对地址' }, 400);
                return;
            }
            const ac = new AbortController();
            const fetched = await fetchAvatarToBin(body.url, ac.signal);
            if (!fetched) {
                sendJson(res, { code: 400, error: '图片地址下载或解码失败' }, 400);
                return;
            }
            sig = fetched.sig;
            await updateActorAvatar(body.actorId, { avatarUrl: body.url, avatarSig: sig, avatarSource: 'manual' });
        }
        sendJson(res, { code: 200, sig, avatarThumb: avatarThumbOf(sig) });
    }

    /** 标记 / 撤销「抓不到头像」：全量补不再带上她，前端显示内置占位图 */
    async function setAvatarSkip(req: ReqLike, res: http.ServerResponse) {
        const body = (req.body || {}) as { actorId?: string; skip?: boolean };
        if (!body.actorId || typeof body.skip !== 'boolean') {
            sendJson(res, { code: 400, error: '缺少 actorId / skip' }, 400);
            return;
        }
        await setActorAvatarSkip(body.actorId, body.skip);
        sendJson(res, { code: 200, ok: true });
    }

    async function clearAllAvatars(_req: ReqLike, res: http.ServerResponse) {
        const cleared = await clearAllActorAvatars();
        sendJson(res, { code: 200, cleared });
    }

    async function unlinkActorWork(req: ReqLike, res: http.ServerResponse) {
        const body = (req.body || {}) as { workKey?: string; actorId?: string };
        if (!body.workKey || !body.actorId) {
            sendJson(res, { code: 400, error: '缺少 workKey / actorId' }, 400);
            return;
        }
        await unlinkWorkActor(body.workKey, body.actorId);
        sendJson(res, { code: 200, ok: true });
    }

    async function deleteActorAlias(req: ReqLike, res: http.ServerResponse) {
        const body = (req.body || {}) as { actorId?: string; aliasNorm?: string };
        if (!body.actorId || !body.aliasNorm) {
            sendJson(res, { code: 400, error: '缺少 actorId / aliasNorm' }, 400);
            return;
        }
        await removeActorAlias(body.actorId, body.aliasNorm);
        sendJson(res, { code: 200, ok: true });
    }

    /**
     * 加一个别名。`taken`（写法已被别人占用）必须回错 —— 静默成功会让人反复试同一个名字。
     * 回到 409 而不是 200 + ok:false：`assertOk` 只管 `code`，多一条"要看 body 里的 ok"的判据迟早漏掉一处。
     */
    async function createActorAlias(req: ReqLike, res: http.ServerResponse) {
        const body = (req.body || {}) as { actorId?: string; alias?: string };
        if (!body.actorId || !(body.alias || '').trim()) {
            sendJson(res, { code: 400, error: '缺少 actorId / alias' }, 400);
            return;
        }
        const out = await addActorAlias(body.actorId, body.alias as string);
        if (!out.ok) {
            sendJson(res, {
                code: 409,
                error: out.reason === 'taken'
                    ? `「${(body.alias || '').trim()}」已经是${out.takenBy ? `「${out.takenBy}」` : '另一位演员'}的别名 —— 想合成一个人，请用合并`
                    : '这个写法没有有效的字符',
            }, 409);
            return;
        }
        sendJson(res, { code: 200, ok: true });
    }

    /** 这人用过的头像（合并带过来的也在里面）。界面在「更换头像」里给一排缩略图。 */
    async function avatarCandidateList(req: ReqLike, res: http.ServerResponse) {
        const id = req.params?.get('actorId') || '';
        if (!id) {
            sendJson(res, { code: 400, error: '缺少 actorId' }, 400);
            return;
        }
        const list = listAvatarCandidates(id).map(c => ({ ...c, avatarThumb: avatarThumbOf(c.sig) }));
        sendJson(res, { code: 200, candidates: list });
    }

    /** 合并的逆操作：按 `actor_merges` 的账把一个别名拆回独立演员（作品一起还回去）。 */
    async function splitActorAlias(req: ReqLike, res: http.ServerResponse) {
        const body = (req.body || {}) as { actorId?: string; aliasNorm?: string };
        if (!body.actorId || !body.aliasNorm) {
            sendJson(res, { code: 400, error: '缺少 actorId / aliasNorm' }, 400);
            return;
        }
        const out = await splitMergedActor(body.actorId, body.aliasNorm);
        if (!out) {
            sendJson(res, { code: 404, error: '这条别名不是合并来的 —— 拆不出独立演员，可以直接移除' }, 404);
            return;
        }
        sendJson(res, { code: 200, ...out });
    }

    /**
     * 清除一部作品的**资料**（不动文件）。
     * 返回各表实际删掉的行数 —— 界面据此说"清了几项"，避免"点了没反应"。
     */
    async function clearMeta(req: ReqLike, res: http.ServerResponse) {
        const body = (req.body || {}) as { workKey?: string };
        const key = (body.workKey || '').trim();
        if (!key) {
            sendJson(res, { code: 400, error: '缺少 workKey' }, 400);
            return;
        }
        const removed = await clearWorkMeta(key);
        if (!removed.works) {
            sendJson(res, { code: 404, error: '库里没有这部作品（可能已被清过）' }, 404);
            return;
        }
        sendJson(res, { code: 200, removed });
    }

    /**
     * 演员资料的**唯一表单入口**（2026-12-02）：新建与编辑同一件事。
     * 不带 actorId = 新建（主名撞别人的写法 ⇒ 409 让他去合并）；带了 = 编辑（改名语义同 renameActor）。
     */
    async function actorProfileRoute(req: ReqLike, res: http.ServerResponse) {
        const body = (req.body || {}) as {
            actorId?: string;
            canonicalName?: string;
            gender?: string;
            bio?: Record<string, unknown>;
            aliases?: unknown[];
            avatarUrl?: string;
        };
        const name = (body.canonicalName || '').trim();
        if (!name) {
            sendJson(res, { code: 400, error: '缺少 canonicalName（演员主名）' }, 400);
            return;
        }
        const bio: Record<string, string | string[]> = {};
        for (const [k, v] of Object.entries(body.bio ?? {})) {
            if (typeof k !== 'string' || !k) continue;
            if (Array.isArray(v)) {
                bio[k] = v.map(x => String(x ?? '').trim()).filter(Boolean);
            } else {
                bio[k] = String(v ?? '');
            }
        }
        if (body.aliases !== undefined && !Array.isArray(body.aliases)) {
            sendJson(res, { code: 400, error: 'aliases 必须是数组' }, 400);
            return;
        }
        const aliases = body.aliases !== undefined
            ? body.aliases.map(a => String(a ?? '').trim()).filter(Boolean)
            : undefined;
        if (body.gender !== undefined && body.gender !== 'female' && body.gender !== 'male' && body.gender !== 'unknown') {
            sendJson(res, { code: 400, error: '非法的 gender 取值' }, 400);
            return;
        }
        const gender = body.gender as ActorGender | undefined;
        const avatarUrl = typeof body.avatarUrl === 'string' ? body.avatarUrl.trim() || undefined : undefined;
        if (avatarUrl && !isUsableCoverUrl(avatarUrl)) {
            sendJson(res, { code: 400, error: 'avatarUrl 必须是 http/https 绝对地址' }, 400);
            return;
        }

        const out = await upsertActorProfile({
            actorId: body.actorId || null,
            canonicalName: name,
            gender,
            bio,
            aliases,
            avatarUrl,
        });
        if (!out.ok) {
            if (out.reason === 'taken') {
                const who = out.conflictText || name;
                sendJson(res, {
                    code: 409,
                    error: `「${who}」已经是${out.takenBy ? `「${out.takenBy}」` : '另一位演员'}的写法 —— 想合成一个人，请用合并`,
                }, 409);
                return;
            }
            const status = out.reason === 'notfound' ? 404 : 400;
            sendJson(res, { code: status, error: out.reason === 'notfound' ? '演员不存在' : '名字里没有有效字符' }, status);
            return;
        }
        let avatarFailed = false;
        if (out.created && avatarUrl) {
            const ac = new AbortController();
            const fetched = await fetchAvatarToBin(avatarUrl, ac.signal).catch(() => null);
            if (fetched) {
                await updateActorAvatar(out.actorId, { avatarUrl, avatarSig: fetched.sig, avatarSource: 'manual' });
            } else {
                avatarFailed = true;
            }
        }
        sendJson(res, {
            code: 200,
            actorId: out.actorId,
            canonicalName: out.canonicalName,
            created: out.created,
            ...(avatarFailed ? { avatarFailed: true } : {}),
        });
    }

    /** 手改作品资料。只改传进来的字段；`unlock` 只解除"重抓不覆盖"的保护 */
    async function updateWorkMetaRoute(req: ReqLike, res: http.ServerResponse) {
        const body = (req.body || {}) as {
            workKey?: string;
            /** 从零补时没有 key：前端把卡片对应的路径递上来，服务端用番号解析器推 */
            fromPath?: string;
            patch?: Record<string, unknown>;
            unlock?: unknown;
        };
        let key = (body.workKey || '').trim();
        if (!key && body.fromPath) {
            const base = baseNameOf(body.fromPath);
            key = parseTitle(base).id || parseTitle(base.replace(/\.[^./\\]+$/, '')).id;
        }
        if (!key) {
            sendJson(res, {
                code: 400,
                error: '认不出这部片的番号 —— 目录名里得有像样的番号，或者在表单里先填一个',
            }, 400);
            return;
        }
        if (!body.patch || typeof body.patch !== 'object' || Array.isArray(body.patch)) {
            sendJson(res, { code: 400, error: '缺少 patch' }, 400);
            return;
        }
        const patch: WorkMetaPatch = {};
        const allowedFields = new Set<string>(MANUAL_WORK_FIELDS);
        for (const [field, rawVal] of Object.entries(body.patch)) {
            if (!allowedFields.has(field) || rawVal === undefined) continue;
            if (field === 'tags') {
                if (!Array.isArray(rawVal)) {
                    sendJson(res, { code: 400, error: 'patch.tags 必须是字符串数组' }, 400);
                    return;
                }
                const clean: string[] = [];
                for (const item of rawVal) {
                    const s = String(item ?? '').trim();
                    if (s && !clean.includes(s)) clean.push(s);
                }
                patch.tags = clean;
            } else {
                const k = field as Exclude<ManualWorkField, 'tags'>;
                patch[k] = rawVal === null ? null : String(rawVal).trim() || null;
            }
        }
        if (body.unlock !== undefined && !Array.isArray(body.unlock)) {
            sendJson(res, { code: 400, error: 'unlock 必须是数组' }, 400);
            return;
        }
        const unlock = Array.isArray(body.unlock)
            ? body.unlock.map(u => String(u ?? '')).filter(u => allowedFields.has(u))
            : [];
        const out = await updateWorkMeta(key, patch, unlock);
        if (!out.ok) {
            const status = out.reason === 'empty' ? 400 : 404;
            sendJson(res, {
                code: status,
                error: out.reason === 'empty' ? '至少填写一项资料' : '库里没有这部作品',
            }, status);
            return;
        }
        // 只回 workKey 与"哪些字段被锁了"。作品本体不走这里 —— 前端统一用 `/library/work` 取，
        // 那条路会顺带补 avatarThumb 与位置地址（两份形状迟早漂）。
        sendJson(res, { code: 200, workKey: key, manualFields: out.manualFields });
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
        ['/library/works/not-in-library', async (_req, res) => {
            if (_req.method?.toUpperCase() !== 'GET') return sendJson(res, { code: 405, error: 'method not allowed' }, 405);
            await ensureLocationsReady();
            const [roots, labels] = await Promise.all([readRoots(), readLabels()]);
            const known = listKnownWorkKeys();
            const keys = allDerivedWorkKeys().filter(k => !known.has(k)).sort();
            // 封面与演员作品页同一套实现（resolveWorkMediaFromCache，零读盘）：
            // 没入库也先让人看得出是哪部片 —— 光给番号列表没法干活（2026-12-02 主人反馈）。
            const locations = listLocationsFor(keys);
            const mediaMap = await resolveWorkMediaFromCache(keys, locations, roots);
            sendJson(res, {
                code: 200,
                works: keys.map(workKey => ({
                    workKey,
                    coverThumb: mediaMap.get(workKey)?.coverThumb ?? null,
                    locations: (locations.get(workKey) ?? []).map(l => withLabel(l as WorkLocationRecord, roots, labels)),
                })),
            });
        }],
        ['/library/works/missing-actors', (req, res) => {
            if (req.method?.toUpperCase() !== 'GET') return sendJson(res, { code: 405, error: 'method not allowed' }, 405);
            return missingActors(req, res);
        }],
        ['/library/work/actors', (req, res) => {
            if (req.method?.toUpperCase() !== 'POST') return sendJson(res, { code: 405, error: 'method not allowed' }, 405);
            return bindActors(req, res);
        }],
        ['/library/actor/gender', (req, res) => {
            if (req.method?.toUpperCase() !== 'POST') return sendJson(res, { code: 405, error: 'method not allowed' }, 405);
            return updateGender(req, res);
        }],
        ['/library/actor/wall-hidden', (req, res) => {
            if (req.method?.toUpperCase() !== 'POST') return sendJson(res, { code: 405, error: 'method not allowed' }, 405);
            return updateWallHidden(req, res);
        }],
        ['/library/actor/avatar', (req, res) => {
            if (req.method?.toUpperCase() !== 'POST') return sendJson(res, { code: 405, error: 'method not allowed' }, 405);
            return setManualAvatar(req, res);
        }],
        ['/library/actor/avatar/candidates', (req, res) => {
            if (req.method?.toUpperCase() !== 'GET') return sendJson(res, { code: 405, error: 'method not allowed' }, 405);
            return avatarCandidateList(req, res);
        }],
        ['/library/actor/avatar-skip', (req, res) => {
            if (req.method?.toUpperCase() !== 'POST') return sendJson(res, { code: 405, error: 'method not allowed' }, 405);
            return setAvatarSkip(req, res);
        }],
        ['/library/actors/avatars/clear', (req, res) => {
            if (req.method?.toUpperCase() !== 'POST') return sendJson(res, { code: 405, error: 'method not allowed' }, 405);
            return clearAllAvatars(req, res);
        }],
        ['/library/work/actors/unlink', (req, res) => {
            if (req.method?.toUpperCase() !== 'POST') return sendJson(res, { code: 405, error: 'method not allowed' }, 405);
            return unlinkActorWork(req, res);
        }],
        ['/library/work/meta/clear', (req, res) => {
            if (req.method?.toUpperCase() !== 'POST') return sendJson(res, { code: 405, error: 'method not allowed' }, 405);
            return clearMeta(req, res);
        }],
        ['/library/actor/alias/remove', (req, res) => {
            if (req.method?.toUpperCase() !== 'POST') return sendJson(res, { code: 405, error: 'method not allowed' }, 405);
            return deleteActorAlias(req, res);
        }],
        ['/library/actor/alias/add', (req, res) => {
            if (req.method?.toUpperCase() !== 'POST') return sendJson(res, { code: 405, error: 'method not allowed' }, 405);
            return createActorAlias(req, res);
        }],
        ['/library/actor/alias/split', (req, res) => {
            if (req.method?.toUpperCase() !== 'POST') return sendJson(res, { code: 405, error: 'method not allowed' }, 405);
            return splitActorAlias(req, res);
        }],
        ['/library/actor/profile', (req, res) => {
            if (req.method?.toUpperCase() !== 'POST') return sendJson(res, { code: 405, error: 'method not allowed' }, 405);
            return actorProfileRoute(req, res);
        }],
        ['/library/work/meta', (req, res) => {
            if (req.method?.toUpperCase() !== 'POST') return sendJson(res, { code: 405, error: 'method not allowed' }, 405);
            return updateWorkMetaRoute(req, res);
        }],
    ];
}

// ── 两个小查询：只在「按位置找作品」与「演员头像指纹」用得到 ────────────────────

/**
 * 按物理位置找作品。
 *
 * ⚠️ 调用方（渲染层）手上的路径是**绝对路径**（`H:/影片/SSIS-001`）或**只读锚点**
 * （`#<serial>/影片/SSIS-001`），而缓存里 `it.dir` 存的是**盘内相对路径**
 * （`影片/SSIS-001`）。2026-11-28 之前这里直接拿原串比对 ⇒ 永远查不到、`/library/work`
 * 一律 400（预览资料栏一直是空的，只在 API 手测时"能用"）。
 * 归一只有一份实现（`relOfPath`），放服务端而不是渲染层：界面上任何位置都能传原样路径。
 */
function findWorkKeyByLocation(serial: string, relPath: string): string {
    // 位置 → 作品：查派生索引（不再查 work_locations —— 那张表已删）
    return workKeyAt(serial, relPath) ?? '';
}

/** 路径最后一段（忽略尾分隔符） */
function baseNameOf(p: string): string {
    const t = p.replace(/\/+$/, '');
    const i = t.lastIndexOf('/');
    return i === -1 ? t : t.slice(i + 1);
}

/**
 * 缓存里认不出这个位置时，用这一层的名字当番号回 `works` 查。
 *
 * ⚠️ 位置表是**懒登记**的（只有扫过 / 写盘经过那块盘才有行），而 `works.work_key`
 *    就是归一化番号、天然跨盘唯一。同一部片存在三块盘时只有收过资料的那块有位置行
 *    ⇒ 只翻位置表会把另外两块判成"没资料"（2026-12-02 实测：三盘同番号，位置只有 1 行）。
 * ⚠️ 必须**先有 works 行**才认：目录名长得像番号（`APRIL-2024`、`MP4-1080`）时，
 *    只有库里真有这条才可能同源；否则一律维持"查不到"，不改原行为。
 * ⚠️ `parseTitle` 是唯一判据（与扫描/抓取同一个 L2 识别器），这里不另写一套正则。
 */
function findWorkKeyByIdentity(levelName: string): string {
    const id = parseTitle(levelName).id;
    if (!id) return '';
    return hasWorkKey(id) ? id : '';
}

/**
 * `serial + 路径` → 作品。**逐级 + 身份兜底只有这一份实现**：
 * `?serial&relPath` 入口和 `?path=` 里的每个候选层都走它，避免两条路一宽一窄。
 *
 * ⚠️ 必须逐级（自己 → 父 → 祖父）：用户点的常常是作品目录里的那张封面图。
 * ⚠️ `fromTable` 保留：它表示"这个位置是索引里真有的"，而不是"按番号猜到的"。
 *    位置改成派生之后不再需要它触发写回（自愈已整段删除），但调用方仍据此区分两者。
 */
interface WorkLookup { workKey: string; fromTable: boolean }
const NOT_FOUND: WorkLookup = { workKey: '', fromTable: false };

function findWorkKeyUnderSerial(serial: string, pathLike: string): WorkLookup {
    const s = serial.toUpperCase();
    const rel = relOfPath(pathLike);
    if (!rel) return NOT_FOUND;
    for (const cand of withParents(rel)) {
        const hit = findWorkKeyByLocation(s, cand);
        if (hit) return { workKey: hit, fromTable: true };
        const byId = findWorkKeyByIdentity(baseNameOf(cand));
        if (byId) return { workKey: byId, fromTable: false };
    }
    return NOT_FOUND;
}

/**
 * 完整位置 → 作品。盘符换 serial 这一步只有服务端做得了（盘表在主进程），
 * 所以渲染层直接传 `?path=` 原样路径，别自己猜 serial。
 *
 * ⚠️ **一部作品 = 一个目录**，而用户点的往往是那个目录里的**封面图**
 * （实测：`F:/videos/EBOD-332/EBOD-332.jpg`）。所以按"自己 → 父目录 → 祖父目录"逐级试，
 * 命中即停 —— 只按原样路径比对的话，点封面永远查不到（2026-11-28 真机日志证实）。
 */
async function findWorkKeyByDiskPath(
    diskPath: string,
    readRoots: () => Promise<Map<string, string>>,
): Promise<WorkLookup> {
    const p = diskPath.replace(/\\/g, '/').trim();
    if (!p) return NOT_FOUND;

    // 锚点自带 serial，逐级试就等价于对 rest 逐级试
    if (p.startsWith('#')) {
        const cut = p.indexOf('/', 1);
        const serial = (cut === -1 ? p.slice(1) : p.slice(1, cut)).toUpperCase();
        if (!serial) return NOT_FOUND;
        const rest = cut === -1 ? '' : p.slice(cut + 1);
        return findWorkKeyUnderSerial(serial, rest);
    }

    const roots = await readRoots();
    for (const cand of withParents(p)) {
        // ① 盘符前缀命中 ⇒ 换成 serial + 盘内相对路径
        for (const [serial, root] of roots) {
            const prefix = rootPrefix(root);
            if (!prefix) continue;
            if (cand.toLowerCase().startsWith(prefix.toLowerCase())) {
                // 这一层落在本盘上 ⇒ 交给同一个解析器（位置表 → 番号兜底）
                const hit = findWorkKeyUnderSerial(serial, cand.slice(prefix.length));
                if (hit.workKey) return hit;
            }
        }
        // ② 兜底：既没有盘符也没有 `#`（有出口下发的是盘内相对路径）⇒ 直接按 rel_path 找。
        //    带盘符但不在盘表里的路径绝不走兜底，否则未挂载/未知盘符会误撞其他盘的同名相对路径。
        //    只认"唯一命中"：两块盘放着同一条相对路径时，宁可查不到，也不要张冠李戴。
        if (/^[A-Za-z]:/.test(cand)) continue;
        const rel = relOfPath(cand);
        if (!rel) continue;
        const keys = workKeysAtPath(rel);
        if (keys.length === 1) return { workKey: keys[0], fromTable: true };
        // 这里也同样补一次身份兜底：相对路径没有盘符，就不存在"撞别的盘"的问题
        const byId = findWorkKeyByIdentity(baseNameOf(rel));
        if (byId) return { workKey: byId, fromTable: false };
    }
    return NOT_FOUND;
}

/** 盘根补分隔符并统一斜杠（`H:\\` / `H:` → `H:/`） */
function rootPrefix(root: string): string {
    const norm = String(root || '').replace(/\\/g, '/');
    if (!norm) return '';
    return norm.endsWith('/') ? norm : `${norm}/`;
}

/** 路径本身 + 上两级目录（点封面/样张时，作品是它的祖先目录） */
function withParents(p: string): string[] {
    const out = [p];
    let cur = p;
    for (let i = 0; i < 2; i++) {
        const cut = cur.lastIndexOf('/');
        if (cut <= 0) break;
        cur = cur.slice(0, cut);
        out.push(cur);
    }
    return out;
}

/**
 * 从内存/SQLite 缓存（cache.sqlite + bin.sqlite）零读盘补全作品的封面缩略图与主视频路径。
 * 按 (serial, parentRel) 批量查一次，避免 N 次查询；缓存未就绪时静默降级为 null。
 */
async function resolveWorkMediaFromCache(
    workKeys: string[],
    locations: Map<string, WorkLocationRecord[]>,
    roots: Map<string, string>,
): Promise<Map<string, { coverThumb: string | null; coverPreview: string | null; playPath: string | null }>> {
    const out = new Map<string, { coverThumb: string | null; coverPreview: string | null; playPath: string | null }>();
    const cacheByParent = new Map<string, FileInfo[]>();

    const loadParent = async (serial: string, parentRel: string): Promise<FileInfo[]> => {
        const key = `${serial}\0${parentRel.toLowerCase()}`;
        if (cacheByParent.has(key)) return cacheByParent.get(key)!;
        let items: FileInfo[] = [];
        try {
            const doc = (await findCache(serial, parentRel, 'cover'))
                ?? (await findCache(serial, parentRel, 'folder'));
            if (doc && Array.isArray(doc.data)) items = doc.data as FileInfo[];
        } catch {
            items = [];
        }
        cacheByParent.set(key, items);
        return items;
    };

    for (const wk of workKeys) {
        const locs = locations.get(wk) ?? [];
        let coverThumb: string | null = null;
        let coverPreview: string | null = null;
        let playPath: string | null = null;

        for (const loc of locs) {
            const norm = loc.relPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
            const cut = norm.lastIndexOf('/');
            const parentRel = cut === -1 ? '' : norm.slice(0, cut);
            const items = await loadParent(loc.serial, parentRel);

            const hit = items.find(it => {
                if (it.type === 'work' || it.type === 'image') {
                    return (it.dir || '').replace(/\\/g, '/').toLowerCase() === norm.toLowerCase();
                }
                const full = `${it.dir ? `${it.dir}/` : ''}${it.name}${it.ext ? `.${it.ext}` : ''}`.toLowerCase();
                return full === norm.toLowerCase();
            });

            if (!coverThumb && hit?.sig) {
                const tn = thumbNameOf(hit.sig);
                if (tn && hasBin(tn)) coverThumb = tn;
            }
            if (!coverPreview && hit?.sig) {
                const pn = previewNameOf(hit.sig);
                if (pn && hasBin(pn)) coverPreview = pn;
            }
            if (!playPath) {
                const resolved = locationPath(loc, roots);
                if (resolved.online) {
                    if (loc.kind === 'bare-file') {
                        playPath = resolved.path;
                    } else if (hit?.files?.length) {
                        const vid = hit.files.find(f => !isSubtitleFile(f.name)) ?? hit.files[0];
                        if (vid?.name) playPath = `${resolved.path}/${vid.name}`;
                    }
                }
            }
            if (coverThumb && coverPreview && playPath) break;
        }
        out.set(wk, { coverThumb, coverPreview, playPath });
    }
    return out;
}
