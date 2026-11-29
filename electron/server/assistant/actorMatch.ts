/**
 * 管理助手 · 演员头像检索（原 `javbus.ts` 私有爬虫 + `gfriends.ts` 的收编处）
 * ===========================================================================
 * 统一入口 = **数据源适配器**，不是又一条私有链路：
 *   ① `actor_site_refs` 已知主页 ⇒ 直接抓主页头像（不搜名，改名也不怕）
 *   ② 站点规则的 `actor-avatar` 搜索列表 ⇒ 页面抽取交给 `rules.ts` 的脚本，
 *      名字比对交给 `textNormalize`（简繁日汉字对齐），判据全在 Node 侧、可测可复算
 *   ③ Gfriends 离线索引（本地高频字典，多镜像回退）
 *
 * 三件事必须成立：
 *  1. **出网只走 `siteFetch`**（同一套 Chromium 会话，CF cookie 自动带上）——
 *     原来 `javbus.ts` 自己 `net.request` 是第二条网络栈，UA/Referer/超时口径全不一样。
 *  2. **图片只走 `getVerifiedCover`**：能解码成 JPEG 才算图，与封面/写盘共用同一个判据。
 *  3. **头像落 `bin.sqlite`**（`t-<sig>.enc`）：以片推人发现的演员在盘上根本没有
 *     `person` 目录，离线浏览「演员」页时必须秒开有图 ⇒ `actors.avatar_sig` 就是那张离线图。
 */
import crypto from 'node:crypto';
import { scaleToThumb } from '../../utils/thumbnail';
import { putBin, thumbNameOf } from '../../utils/binStore';
import { hostOf, runPaced } from './queue';
import { runExtract } from './siteFetch';
import { getVerifiedCover, toJpeg } from './coverImage';
import { ensureGfriendsIndex, getAvatarUrl, matchGfriends } from './gfriends';
import type { GfriendsIndex } from './gfriends';
import { buildActorListExtractScript, buildExtractScript, hasCapability, loadRules } from './rules';
import { normalizeActorName, toKanjiVariant } from './textNormalize';
import type { ActorListFields, ActorSearchSpec, SiteRule } from './rules';
import { getActorDetail, resolveOrCreateActor, updateActorAvatar } from '../libraryRepo';
import type { ActorDetail } from '../libraryRepo';
import type { Job } from './jobs';
import { bumpProgress, createJob, finishJob, listJobs, pushRow } from './jobs';

export interface ActorAvatarHit {
    matchedName: string;
    avatarUrl: string;
    /** 前端只有两档来源（JavBus / Gfriends），站点规则统一归到站点所属档 */
    source: 'javbus' | 'gfriends';
    siteId?: string;
    externalKey?: string;
}

/** 头像检索的默认上限：一次搜索页最多看 40 项，命中即停 */
const SEARCH_TIMEOUT_MS = 20_000;

/**
 * 测试注入点（**生产路径永远不传**）。只替换三条边：站内抽取、图片判据、本地字典，
 * 来源顺序与匹配规则跑真实实现 —— 否则测的就不是"顺序对不对"了。
 */
export interface ActorMatchDeps {
    extract?: (
        url: string,
        script: string,
        isReady: (f: any) => boolean,
        signal: AbortSignal,
    ) => Promise<{ ok: boolean; data?: any; err?: string }>;
    verify?: (url: string, signal: AbortSignal) => Promise<{ ok: boolean; urlBad: boolean; why: string }>;
    gfriends?: { find(name: string): { matchedName: string; avatarUrl: string } | null };
}

const realExtract: NonNullable<ActorMatchDeps['extract']> = async (url, script, isReady, signal) => {
    const res = await runPaced(hostOf(url), () => runExtract<Record<string, unknown>>(url, script, {
        signal,
        deadline: Date.now() + SEARCH_TIMEOUT_MS,
        isReady,
    }), signal);
    return res.ok ? { ok: true, data: res.data } : { ok: false, err: res.err ?? 'error' };
};

/**
 * Gfriends 离线索引适配器。
 * 保留成"适配器"形态（而不是直接调函数）是为了让 `matchActorAvatar` 的来源顺序
 * 对调用方透明 —— 以后再加一个本地字典源只改这里。
 */
export function createGfriendsAdapter(index: GfriendsIndex) {
    return {
        find(name: string): { matchedName: string; avatarUrl: string } | null {
            const hit = matchGfriends(name, index);
            return hit ? { matchedName: hit.matchedName, avatarUrl: getAvatarUrl(hit.avatarPath) } : null;
        },
    };
}

/** 站点 id 归档到前端两档来源 */
function sourceOfSite(siteId: string): 'javbus' | 'gfriends' {
    return /^javbus/i.test(siteId) ? 'javbus' : 'gfriends';
}

/** 从规则里推导"演员主页 URL"：`https://www.javbus.com/searchstar/{q}` + `/star/ok8` */
function profileUrlOf(rule: SiteRule, externalKey: string): string | null {
    try {
        const origin = new URL(rule.detailUrl.replace(/\{q[^}]*\}/g, '')).origin;
        return `${origin}${externalKey.startsWith('/') ? '' : '/'}${externalKey}`;
    } catch {
        return null;
    }
}

/** 在搜索列表里挑最像的那一项：先精确（含汉字变体），再包含 */
function pickFromList(items: ActorListFields['items'], name: string): ActorListFields['items'][number] | null {
    if (!items.length) return null;
    const want = name.trim();
    const wantNorm = normalizeActorName(want);
    const wantKanji = normalizeActorName(toKanjiVariant(want));
    const normOf = (s: string) => normalizeActorName(s);

    const exact = items.find(it => {
        const n = normOf(it.name);
        return n === wantNorm || n === wantKanji;
    });
    if (exact) return exact;

    const partial = items.find(it => {
        const n = normOf(it.name);
        return (!!wantNorm && (n.includes(wantNorm) || wantNorm.includes(n)))
            || (!!wantKanji && (n.includes(wantKanji) || wantKanji.includes(n)));
    });
    return partial ?? null;
}

async function searchByRule(
    rule: SiteRule,
    spec: ActorSearchSpec,
    name: string,
    signal: AbortSignal,
    deps?: ActorMatchDeps,
): Promise<ActorAvatarHit | null> {
    const extract = deps?.extract ?? realExtract;
    // 站点普遍用日文/繁体字形，先用汉字变体搜，再用原样搜一次
    const terms = [...new Set([toKanjiVariant(name), name].filter(Boolean))];
    for (const term of terms) {
        const url = rule.detailUrl.replace(/\{q[^}|]*(?:\|[^}]*)?\}/, encodeURIComponent(term));
        const res = await extract(
            url,
            buildActorListExtractScript(spec),
            (f) => !!f && Array.isArray(f.items) && f.items.length > 0,
            signal,
        ) as { ok: boolean; data?: ActorListFields; err?: string };
        if (!res.ok) {
            // 被拦/超时都不值得换词重试：换词只会多挨一次拦截
            if (res.err === 'cloudflare' || res.err === 'timeout') return null;
            continue;
        }
        const hit = pickFromList(res.data?.items ?? [], name);
        if (hit) {
            return {
                matchedName: hit.name,
                avatarUrl: hit.avatarUrl,
                source: sourceOfSite(rule.id),
                siteId: rule.id,
            };
        }
    }
    return null;
}

async function fetchProfileAvatar(
    rule: SiteRule,
    detail: ActorDetail,
    signal: AbortSignal,
    deps?: ActorMatchDeps,
): Promise<ActorAvatarHit | null> {
    const spec = rule.actorSearch;
    if (!spec?.profileAvatar) return null;
    const extract = deps?.extract ?? realExtract;
    const script = buildExtractScript({ cover: spec.profileAvatar });
    for (const ref of detail.siteRefs) {
        if (ref.siteId !== rule.id) continue;
        const url = profileUrlOf(rule, ref.externalKey);
        if (!url) continue;
        const res = await extract(url, script, (f) => !!f?.cover, signal) as { ok: boolean; data?: { cover?: string } };
        if (res.ok && res.data?.cover) {
            return {
                matchedName: detail.canonicalName,
                avatarUrl: res.data.cover,
                source: sourceOfSite(rule.id),
                siteId: rule.id,
                externalKey: ref.externalKey,
            };
        }
    }
    return null;
}

/**
 * 找一个演员的头像地址。顺序：已知头像 URL → 站点主页 → 站点搜索 → Gfriends。
 *
 * ⚠️ 返回的是**地址**，不写盘也不写库 —— 落盘（`avatar.jpg`）与落库（`avatar_sig`）
 * 由调用方决定走哪条管道（写盘走 L4 `apply`，只缓存则调 `cacheAvatarBin`）。
 */
export async function matchActorAvatar(opts: {
    name: string;
    actorId?: string | null;
    dataDir: string;
    rules: SiteRule[];
    signal?: AbortSignal;
    /** `gfriends` = 用户点名只查本地索引（跳过所有站点请求） */
    onlySource?: 'gfriends' | null;
    deps?: ActorMatchDeps;
}): Promise<ActorAvatarHit | null> {
    const name = (opts.name || '').trim();
    if (!name) return null;
    const signal = opts.signal ?? new AbortController().signal;

    const detail = opts.actorId ? getActorDetail(opts.actorId) : null;

    // ① 库里已经确认过的远端头像：直接复用（0 网络、0 搜索）
    if (detail?.avatarUrl) {
        return {
            matchedName: detail.canonicalName,
            avatarUrl: detail.avatarUrl,
            source: detail.avatarSource === 'gfriends' ? 'gfriends' : 'javbus',
        };
    }

    if (opts.onlySource !== 'gfriends') {
        const siteRules = opts.rules.filter(r => r.enabled && hasCapability(r, 'actor-avatar') && r.actorSearch);
        // ② 已知站点主页（改名 / 汉字写法变了也不影响）
        if (detail) {
            for (const rule of siteRules) {
                const hit = await fetchProfileAvatar(rule, detail, signal, opts.deps);
                if (hit) return hit;
            }
        }
        // ③ 搜索列表
        for (const rule of siteRules) {
            const hit = await searchByRule(rule, rule.actorSearch!, name, signal, opts.deps);
            if (hit) return hit;
        }
    }

    // ④ Gfriends 离线索引
    const adapter = opts.deps?.gfriends
        ?? createGfriendsAdapter(await ensureGfriendsIndex(opts.dataDir, false));
    const hit = adapter.find(name);
    if (!hit) return null;
    return { matchedName: hit.matchedName, avatarUrl: hit.avatarUrl, source: 'gfriends' };
}

/**
 * 把一张头像字节落进 `bin.sqlite`，返回 `avatar_sig`（缩略图字节的 sha1）。
 *
 * 与扫描管线同一个定义：sig 锚在**缩略图字节**上（`t-<sig>` / `p-<sig>` 同源），
 * 所以「演员页的这张脸」与「盘上那张图」指纹口径完全一致，清理/备份不会把它当孤儿。
 */
export async function cacheAvatarBin(buf: Buffer): Promise<string | null> {
    const jpg = await toJpeg(buf);
    if (!jpg) return null;
    let thumb: Buffer;
    try {
        thumb = await scaleToThumb(jpg);
    } catch {
        // sharp 挂了也别让头像整批失败：退化成本体当缩略图（体积大一点，但看得见）
        thumb = jpg;
    }
    const sig = crypto.createHash('sha1').update(thumb).digest('hex');
    await putBin(thumbNameOf(sig)!, thumb);
    return sig;
}

/** 下载 + 校验 + 缓存一张头像，返回 {sig}；失败返回 null（调用方记一条失败） */
export async function fetchAvatarToBin(
    url: string,
    signal: AbortSignal,
): Promise<{ sig: string; bytes: number } | null> {
    const check = await getVerifiedCover(url, signal);
    if (!check.ok || !check.jpg) return null;
    const sig = await cacheAvatarBin(check.jpg);
    if (!sig) return null;
    return { sig, bytes: check.jpg.length };
}

/**
 * 演员头像的**领域库侧**落库（写盘那半边留给 L4 `apply`）：缓存图片 + 建/绑演员。
 * 单独抽出来是为了能单测（不需要一块真盘）。
 */
export async function bindActorAvatar(
    name: string,
    jpg: Buffer,
    opts: { avatarUrl?: string; source?: 'disk' | 'javbus' | 'gfriends' } = {},
): Promise<{ sig: string | null; actorId: string | null }> {
    const sig = await cacheAvatarBin(jpg);
    const trimmed = (name || '').trim();
    if (!trimmed) return { sig, actorId: null };
    const actorId = resolveOrCreateActor(null, { name: trimmed });
    await updateActorAvatar(actorId, {
        avatarSig: sig ?? undefined,
        avatarSource: opts.source ?? 'disk',
        avatarUrl: opts.avatarUrl,
    });
    return { sig, actorId };
}

export interface AvatarFillRow {
    actorId: string;
    name: string;
    ok: boolean;
    message: string;
}

/**
 * 批量补头像（「演员」页的一次显式动作）。
 *
 * 串行：这是"下载 + 一次小写入"，瓶颈在网络，但机械盘/CF 都不喜欢并发；
 * 而且失败要能一条条说清原因，串行的日志天然对齐。
 */
export async function runAvatarFillJob(
    actorIds: string[],
    job: Job<AvatarFillRow>,
    deps: { dataDir: string; rules: SiteRule[] },
): Promise<void> {
    bumpProgress(job, { total: actorIds.length });
    let filled = 0;
    try {
        for (const actorId of actorIds) {
            if (job.cancelled) break;
            await job.gate.wait();
            if (job.cancelled) break;

            const detail = getActorDetail(actorId);
            if (!detail) {
                pushRow(job, { actorId, name: '', ok: false, message: '演员不存在了' });
                bumpProgress(job, { processed: job.progress.processed + 1, current: '' });
                continue;
            }
            bumpProgress(job, { current: detail.canonicalName });
            const signal = job.controller.signal;

            try {
                const hit = await matchActorAvatar({
                    name: detail.canonicalName,
                    actorId,
                    dataDir: deps.dataDir,
                    rules: deps.rules,
                    signal,
                });
                if (!hit) {
                    pushRow(job, { actorId, name: detail.canonicalName, ok: false, message: '没找到头像（站点与本地索引都没命中）' });
                    continue;
                }
                const cached = await fetchAvatarToBin(hit.avatarUrl, signal);
                if (!cached) {
                    pushRow(job, { actorId, name: detail.canonicalName, ok: false, message: '头像下载或转码失败' });
                    continue;
                }
                await updateActorAvatar(actorId, {
                    avatarUrl: hit.avatarUrl,
                    avatarSig: cached.sig,
                    avatarSource: hit.source,
                });
                filled += 1;
                pushRow(job, { actorId, name: detail.canonicalName, ok: true, message: `已缓存（${hit.source}）` });
            } catch (e) {
                if (job.cancelled) break;
                pushRow(job, {
                    actorId,
                    name: detail.canonicalName,
                    ok: false,
                    message: e instanceof Error ? e.message : String(e),
                });
            } finally {
                bumpProgress(job, {
                    processed: job.progress.processed + 1,
                    hits: filled,
                    current: '',
                });
            }
        }
        finishJob(job, job.cancelled ? 'cancelled' : 'done',
            job.cancelled ? `已终止：补了 ${filled} 位` : `补齐完成：成功 ${filled} 位`);
    } catch (e) {
        finishJob(job, 'error', e instanceof Error ? e.message : String(e));
    }
}

/**
 * 起一个"批量补头像"任务（**唯一创建入口**）。
 *
 * 「演员」页的按钮与 `/assistant/jobs?kind=avatar-fill` 走的是同一条：
 * 同一时刻只允许一个补头像任务，重复点就把正在跑的那个还回去。
 */
export async function startAvatarFillJob(
    actorIds: string[],
    dataDir: string,
): Promise<{ jobId: string | null; total: number; message?: string; reused?: boolean }> {
    const ids = actorIds.filter(Boolean);
    if (!ids.length) return { jobId: null, total: 0, message: '没有需要补头像的演员' };

    const running = listJobs().find(j =>
        j.kind === 'avatar-fill' && (j.status === 'running' || j.status === 'paused'));
    if (running) {
        return {
            jobId: running.id,
            total: running.progress.total,
            reused: true,
            message: '上一次补头像还没结束，先继续或终止它',
        };
    }

    const rules = await loadRules(dataDir);
    const job = createJob<AvatarFillRow>('avatar-fill', ids.length);
    void runAvatarFillJob(ids, job, { dataDir, rules });
    return { jobId: job.id, total: ids.length };
}
