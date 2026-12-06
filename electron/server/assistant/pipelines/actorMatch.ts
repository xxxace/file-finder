/**
 * 管理助手 · 演员头像检索（本地缓存直取 + 多站点适配器 + Gfriends 兜底）
 * ===========================================================================
 * 统一优先级（本地优先，Gfriends 仅作最后兜底）：
 *   0. 本地磁盘缓存（`cache.sqlite` 里 `folderRole === 'person'` 且已在 `bin.sqlite` 的缩略图）⇒ 0 网络
 *   ① `actor_site_refs` 已知主页 ⇒ 直接抓主页头像（支持 JavDB / JavBus）
 *   ② 站点搜索列表 ⇒ `actor-avatar` 规则（如 `javbus-star`）+ JavDB 演员搜索 + XSList 补充源
 *   ③ Gfriends 离线索引（本地高频字典，仅作最后兜底）
 */
import crypto from 'node:crypto';
import { scaleToThumb } from '../../../utils/thumbnail';
import { hasBin, putBin, thumbNameOf } from '../../../utils/binStore';
import { findCache, loadMeta } from '../../repos/cacheRepo';
import type { FileInfo } from '../../../../shared/contracts';
import { hostOf, runPaced } from '../browser/queue';
import { runExtract } from '../browser/siteFetch';
import { getVerifiedCover, toJpeg } from '../lib/coverImage';
import { ALIAS_MAP, ensureGfriendsIndex, getAvatarUrl, matchGfriends } from './gfriends';
import type { GfriendsIndex } from './gfriends';
import { buildActorListExtractScript, buildExtractScript, hasCapability, loadRules } from '../stores/rules';
import { actorNameTokens, normalizeActorName, relOfPath, toKanjiVariant } from '../lib/textNormalize';
import type { ActorListFields, ActorSearchSpec, SiteRule } from '../stores/rules';
import { getActorDetail, importActorAliases, listLocationsFor, resolveOrCreateActor, updateActorAvatar } from '../../repos/libraryRepo';
import type { ActorDetail } from '../../repos/libraryRepo';
import type { Job } from '../stores/jobs';
import { bumpProgress, createJob, finishJob, listJobs, pushRow } from '../stores/jobs';

export interface ActorAvatarHit {
    matchedName: string;
    avatarUrl: string;
    /** 兼容旧前端两档口径，同时允许扩展站点名 */
    source: 'javbus' | 'gfriends' | 'javdb' | 'xslist';
    siteId?: string;
    externalKey?: string;
}

/** 头像检索的默认上限：一次搜索页最多看 40 项，命中即停 */
const SEARCH_TIMEOUT_MS = 20_000;

export interface ActorMatchDeps {
    extract?: (
        url: string,
        script: string,
        isReady: (f: any) => boolean,
        signal: AbortSignal,
    ) => Promise<{ ok: boolean; data?: any; err?: string; finalUrl?: string }>;
    verify?: (url: string, signal: AbortSignal) => Promise<{ ok: boolean; urlBad: boolean; why: string }>;
    gfriends?: { find(name: string): { matchedName: string; avatarUrl: string } | null };
}

const realExtract: NonNullable<ActorMatchDeps['extract']> = async (url, script, isReady, signal) => {
    const res = await runPaced(hostOf(url), () => runExtract<Record<string, unknown>>(url, script, {
        signal,
        deadline: Date.now() + SEARCH_TIMEOUT_MS,
        captureSnapshot: false,
        isReady,
    }), signal);
    return res.ok
        ? { ok: true, data: res.data, finalUrl: res.finalUrl }
        : { ok: false, err: res.err ?? 'error', finalUrl: res.finalUrl };
};

export function createGfriendsAdapter(index: GfriendsIndex) {
    return {
        find(name: string): { matchedName: string; avatarUrl: string } | null {
            const hit = matchGfriends(name, index);
            return hit ? { matchedName: hit.matchedName, avatarUrl: getAvatarUrl(hit.avatarPath) } : null;
        },
    };
}

function sourceOfSite(siteId: string): ActorAvatarHit['source'] {
    if (/^javdb/i.test(siteId)) return 'javdb';
    if (/^xslist/i.test(siteId)) return 'xslist';
    return /^javbus/i.test(siteId) ? 'javbus' : 'gfriends';
}

function profileUrlOf(rule: SiteRule, externalKey: string): string | null {
    try {
        const origin = new URL(rule.detailUrl.replace(/\{q[^}]*\}/g, '')).origin;
        return `${origin}${externalKey.startsWith('/') ? '' : '/'}${externalKey}`;
    } catch {
        return null;
    }
}

function pickFromList(items: ActorListFields['items'], name: string): ActorListFields['items'][number] | null {
    if (!items.length) return null;
    const want = name.trim();
    const wantNorm = normalizeActorName(want);
    const wantKanji = normalizeActorName(toKanjiVariant(want));

    const exact = items.find(it => {
        const n = normalizeActorName(it.name);
        return n === wantNorm || n === wantKanji;
    });
    if (exact) return exact;

    const partial = items.find(it => {
        const n = normalizeActorName(it.name);
        return (!!wantNorm && (n.includes(wantNorm) || wantNorm.includes(n)))
            || (!!wantKanji && (n.includes(wantKanji) || wantKanji.includes(n)));
    });
    return partial ?? null;
}

interface SearchAttemptResult {
    hit: ActorAvatarHit | null;
    blockedUrl?: string;
}

async function searchByRule(
    rule: SiteRule,
    spec: ActorSearchSpec,
    name: string,
    signal: AbortSignal,
    deps?: ActorMatchDeps,
): Promise<SearchAttemptResult> {
    const extract = deps?.extract ?? realExtract;
    const terms = [...new Set([toKanjiVariant(name), name].filter(Boolean))];
    for (const term of terms) {
        const url = rule.detailUrl.replace(/\{q[^}|]*(?:\|[^}]*)?\}/, encodeURIComponent(term));
        const res = await extract(
            url,
            buildActorListExtractScript(spec),
            (f) => !!f && ((Array.isArray(f.items) && f.items.length > 0) || Boolean(f.rendered)),
            signal,
        ) as { ok: boolean; data?: ActorListFields; err?: string; finalUrl?: string };
        if (!res.ok) {
            if (res.err === 'cloudflare') return { hit: null, blockedUrl: res.finalUrl || url };
            if (res.err === 'timeout') return { hit: null };
            continue;
        }
        const hit = pickFromList(res.data?.items ?? [], name);
        if (hit) {
            return {
                hit: {
                    matchedName: hit.name,
                    avatarUrl: hit.avatarUrl,
                    source: sourceOfSite(rule.id),
                    siteId: rule.id,
                },
            };
        }
    }
    return { hit: null };
}

async function fetchProfileAvatar(
    rule: SiteRule,
    detail: ActorDetail,
    signal: AbortSignal,
    deps?: ActorMatchDeps,
): Promise<SearchAttemptResult> {
    const spec = rule.actorSearch;
    if (!spec?.profileAvatar) return { hit: null };
    const extract = deps?.extract ?? realExtract;
    const script = buildExtractScript({ cover: spec.profileAvatar });
    for (const ref of detail.siteRefs) {
        if (sourceOfSite(ref.siteId) !== sourceOfSite(rule.id)) continue;
        const url = profileUrlOf(rule, ref.externalKey);
        if (!url) continue;
        const res = await extract(url, script, (f) => !!f?.cover, signal);
        if (!res.ok && res.err === 'cloudflare') {
            return { hit: null, blockedUrl: res.finalUrl || url };
        }
        if (res.ok && (res.data as { cover?: string } | undefined)?.cover) {
            return {
                hit: {
                    matchedName: detail.canonicalName,
                    avatarUrl: (res.data as { cover: string }).cover,
                    source: sourceOfSite(rule.id),
                    siteId: rule.id,
                    externalKey: ref.externalKey,
                },
            };
        }
    }
    return { hit: null };
}

/** JavDB 演员主页头像 + 别名提取（利用补资料时已存下的 `/actors/xxx` 锚点） */
const JAVDB_ACTOR_PROFILE_SCRIPT = `(function(){
  function txt(el){ return el ? String(el.textContent || '').replace(/\\s+/g, ' ').trim() : ''; }
  var cover = '';
  var el = document.querySelector('.actor-section-name .avatar, span.avatar');
  if (el) {
    var bg = getComputedStyle(el).backgroundImage || '';
    var m = bg.match(/url\\(["']?([^"')]+)["']?\\)/i);
    if (m && m[1] && !/default|blank|placeholder/i.test(m[1])) cover = m[1];
    if (!cover) {
      var img = el.querySelector('img');
      if (img && img.src && !/default|blank|placeholder/i.test(img.src)) cover = img.src;
    }
  }
  var aliases = [];
  var nameEl = document.querySelector('.actor-section-name .actor-name, .actor-section-name strong, h2.title');
  if (nameEl) {
    var raw = txt(nameEl);
    if (raw) aliases.push(raw);
  }
  var subEl = document.querySelector('.actor-section-name .section-meta, .actor-section-name small, .actor-section-name span:not(.avatar)');
  if (subEl) {
    var sub = txt(subEl);
    if (sub) {
      sub.split(/[,，、/]+/).forEach(function(s){ s = s.trim(); if (s) aliases.push(s); });
    }
  }
  return { cover: cover, aliases: aliases, rendered: !!document.querySelector('.actor-section-name, .movie-list') };
})()`;

async function fetchJavdbProfileAvatar(detail: ActorDetail, signal: AbortSignal): Promise<SearchAttemptResult> {
    for (const ref of detail.siteRefs) {
        if (ref.siteId !== 'javdb') continue;
        const path = ref.externalKey.startsWith('/') ? ref.externalKey : `/${ref.externalKey}`;
        const url = `https://javdb.com${path}`;
        const res = await realExtract(
            url,
            JAVDB_ACTOR_PROFILE_SCRIPT,
            (f) => Boolean(f && (f.cover || f.rendered)),
            signal,
        );
        if (!res.ok && res.err === 'cloudflare') return { hit: null, blockedUrl: res.finalUrl || url };
        const data = res.data as { cover?: string; aliases?: string[] } | undefined;
        if (res.ok && data?.aliases?.length) {
            const pairs = data.aliases
                .map(a => a.trim())
                .filter(a => a && a !== detail.canonicalName)
                .map(alias => ({ canonical: detail.canonicalName, alias }));
            if (pairs.length) {
                await importActorAliases(pairs).catch(() => undefined);
            }
        }
        if (res.ok && data?.cover) {
            return {
                hit: {
                    matchedName: detail.canonicalName,
                    avatarUrl: data.cover,
                    source: 'javdb',
                    siteId: 'javdb',
                    externalKey: ref.externalKey,
                },
            };
        }
    }
    return { hit: null };
}

/**
 * 构建本地人物目录头像缓存索引（零网络、零读盘）。
 * 从 `cache.sqlite` 读取所有 `folderRole === 'person'` 且缩略图已在 `bin.sqlite` 的目录。
 */
export interface LocalPersonCacheIndex {
    byName: Map<string, string>;
    byDir: Map<string, { sig: string; name: string }>;
}

/**
 * 构建本地人物目录头像缓存索引（零网络、零读盘）：
 *   1. `byName`：按多段拆解名（含括号/异体字）索引 `person` 目录与同名封面目录；
 *   2. `byDir`：按 `(serial, relPath)` 索引 `person` 目录，用于按作品所在父目录反向归位（无需硬编码别名）。
 */
export async function buildLocalPersonCacheIndex(): Promise<LocalPersonCacheIndex> {
    const personMap = new Map<string, string>();
    const folderMap = new Map<string, string>();
    const byDir = new Map<string, { sig: string; name: string }>();
    try {
        const metas = await loadMeta();
        for (const m of metas) {
            const doc = await findCache(m.serial, m.relPath, m.mode);
            if (!doc || !Array.isArray(doc.data)) continue;
            for (const raw of doc.data as FileInfo[]) {
                if (!raw.sig || raw.folderRole === 'category') continue;
                const isPerson = raw.folderRole === 'person';
                if (!isPerson && raw.type !== 'folder') continue;
                const thumb = thumbNameOf(raw.sig);
                if (!thumb || !hasBin(thumb)) continue;
                const target = isPerson ? personMap : folderMap;
                for (const tok of actorNameTokens(raw.name)) {
                    if (!target.has(tok)) target.set(tok, raw.sig);
                }
                if (isPerson) {
                    const rel = (raw.dir ? `${raw.dir}/${raw.name}` : raw.name).replace(/\\/g, '/').toLowerCase();
                    byDir.set(`${m.serial}\0${rel}`, { sig: raw.sig, name: raw.name });
                }
            }
        }
    } catch {
        // 缓存库未就绪或单测环境跳过
    }
    for (const [k, v] of folderMap) {
        if (!personMap.has(k)) personMap.set(k, v);
    }
    return { byName: personMap, byDir };
}

/** 构建 ALIAS_MAP 的双向等价组（normalized token → 同组全部等价 token） */
const ALIAS_GROUPS: Map<string, string[]> = (() => {
    const groups = new Map<string, Set<string>>();
    const link = (a: string, b: string) => {
        const toksA = actorNameTokens(a);
        const toksB = actorNameTokens(b);
        const merged = new Set<string>([...toksA, ...toksB]);
        for (const t of merged) {
            const existing = groups.get(t);
            if (existing) {
                for (const x of existing) merged.add(x);
            }
        }
        for (const t of merged) groups.set(t, merged);
    };
    for (const [k, v] of Object.entries(ALIAS_MAP)) link(k, v);
    const out = new Map<string, string[]>();
    for (const [k, set] of groups) out.set(k, [...set]);
    return out;
})();

/** 目录反推需要的最少覆盖作品数（见下方门槛注释） */
const MIN_FOLDER_VOTES = 2;

function findInLocalCache(detail: ActorDetail, index: LocalPersonCacheIndex): { sig: string; folderName?: string } | null {
    // 1. 按名字 / 别名 / 括号拆分 / 异体字匹配
    if (index.byName.size) {
        const names = [detail.canonicalName, ...detail.aliases.map(a => a.aliasRaw)];
        for (const nm of names) {
            for (const tok of actorNameTokens(nm)) {
                const sig = index.byName.get(tok);
                if (sig) return { sig };
                const equivs = ALIAS_GROUPS.get(tok);
                if (equivs) {
                    for (const eq of equivs) {
                        const hit = index.byName.get(eq);
                        if (hit) return { sig: hit };
                    }
                }
            }
        }
    }

    // 2. 通用路径反推：若该演员名下的作品就位于某个本地 person 目录下，直接复用该目录的缓存头像并沉淀目录名作别名
    if (index.byDir.size && detail.works.length) {
        const locsByWork = listLocationsFor(detail.works.map(w => w.workKey));
        const votes = new Map<string, { count: number; name: string }>();
        for (const locs of locsByWork.values()) {
            for (const loc of locs) {
                let cur = relOfPath(loc.relPath).toLowerCase();
                for (let depth = 0; depth < 3; depth++) {
                    const cut = cur.lastIndexOf('/');
                    if (cut <= 0) break;
                    cur = cur.slice(0, cut);
                    const hit = index.byDir.get(`${loc.serial}\0${cur}`);
                    if (hit) {
                        const prev = votes.get(hit.sig);
                        votes.set(hit.sig, { count: (prev?.count ?? 0) + 1, name: hit.name });
                        break;
                    }
                }
            }
        }
        let bestSig: string | null = null;
        let bestName: string | undefined;
        let bestCount = 0;
        for (const [sig, info] of votes) {
            if (info.count > bestCount) {
                bestCount = info.count;
                bestSig = sig;
                bestName = info.name;
            }
        }
        // ⚠️ 门槛（2026-11-30 主人报"不同名也能用上别人的头像"）：
        //    这里原本算出了票数却**从不比较**，只要有 1 部作品落进某个 person 目录就直接采信 ⇒
        //    她出演了别人的作品（共演 / 合集）就把那个人的脸当成她的头像。
        //    判据：这个目录至少要覆盖她**过半**的作品、且不少于 2 部，才算"她的目录"。
        //    只有 1 部作品的演员永远不满足 —— 那本来就无法区分"她的目录"和"别人的目录"，
        //    宁可空着让她去站点取（下一步），也不张冠李戴。
        const totalWorks = detail.works.length;
        if (bestSig && bestCount >= MIN_FOLDER_VOTES && bestCount * 2 >= totalWorks) {
            return { sig: bestSig, folderName: bestName };
        }
    }

    return null;
}

/**
 * 找一个演员的头像地址。顺序：已知头像 URL → 站点主页（JavDB / 规则站）→ 站点搜索（规则站 / XSList）→ Gfriends（最后兜底）。
 */
/** 老版本 rules.json 可能还没有 javbus-star 条目：按用户现有的 JavBus 域名动态合成兜底规则 */
function builtinJavbusStarRule(rules: SiteRule[]): SiteRule {
    let origin = 'https://www.javbus.com';
    const javbusRule = rules.find(r => sourceOfSite(r.id) === 'javbus' && /^https?:\/\//i.test(r.detailUrl));
    if (javbusRule) {
        try {
            origin = new URL(javbusRule.detailUrl).origin;
        } catch {
            // keep default origin
        }
    }
    return {
        id: 'javbus-star',
        name: 'JavBus 演员搜索（内置兜底）',
        enabled: true,
        transport: 'browser',
        capabilities: ['actor-avatar'],
        detailUrl: `${origin}/searchstar/{q}`,
        actorSearch: {
            listSelector: '.avatar-box',
            nameSelector: 'span',
            avatarSelector: 'img',
            avatarAttr: 'src|data-src',
            linkAttr: 'href',
            profileAvatar: {
                candidates: [
                    { kind: 'css', selector: '.avatar-box img', attr: 'src|data-src' },
                    { kind: 'css', selector: '.container .avatar img', attr: 'src|data-src' },
                    { kind: 'meta', selector: 'og:image' },
                ],
            },
        },
        fields: {},
    };
}

export async function matchActorAvatar(opts: {
    name: string;
    actorId?: string | null;
    dataDir: string;
    rules: SiteRule[];
    signal?: AbortSignal;
    onlySource?: 'gfriends' | null;
    forceRefresh?: boolean;
    deps?: ActorMatchDeps;
    onBlocked?: (url: string) => void;
}): Promise<ActorAvatarHit | null> {
    const name = (opts.name || '').trim();
    if (!name) return null;
    const signal = opts.signal ?? new AbortController().signal;

    const detail = opts.actorId ? getActorDetail(opts.actorId) : null;

    // ① 库里已经确认过的远端头像：非强制重刷时直接复用（0 网络、0 搜索）
    if (!opts.forceRefresh && detail?.avatarUrl) {
        return {
            matchedName: detail.canonicalName,
            avatarUrl: detail.avatarUrl,
            source: detail.avatarSource === 'gfriends' ? 'gfriends' : 'javbus',
        };
    }

    if (opts.onlySource !== 'gfriends') {
        const siteRules = opts.rules.filter(r => r.enabled && hasCapability(r, 'actor-avatar') && r.actorSearch);
        if (!opts.deps?.extract && !siteRules.some(r => sourceOfSite(r.id) === 'javbus')) {
            siteRules.push(builtinJavbusStarRule(opts.rules));
        }

        // ② 已知站点主页（先走规则站，再走 JavDB 演员页锚点）
        if (detail) {
            for (const rule of siteRules) {
                const res = await fetchProfileAvatar(rule, detail, signal, opts.deps);
                if (res.blockedUrl) opts.onBlocked?.(res.blockedUrl);
                if (res.hit) {
                    if (opts.forceRefresh && !opts.deps?.extract && detail.siteRefs.some(r => r.siteId === 'javdb')) {
                        await fetchJavdbProfileAvatar(detail, signal).catch(() => undefined);
                    }
                    return res.hit;
                }
            }
            if (!opts.deps?.extract) {
                const jdb = await fetchJavdbProfileAvatar(detail, signal);
                if (jdb.blockedUrl) opts.onBlocked?.(jdb.blockedUrl);
                if (jdb.hit) return jdb.hit;
            }
        }

        // ③ 站点搜索列表（规则站）
        for (const rule of siteRules) {
            const res = await searchByRule(rule, rule.actorSearch!, name, signal, opts.deps);
            if (res.blockedUrl) opts.onBlocked?.(res.blockedUrl);
            if (res.hit) return res.hit;
        }
    }

    // ④ 仅在显式指定 `onlySource: 'gfriends'` 或单测注入时才走 Gfriends（默认不再自动拉低质 Gfriends）
    if (opts.onlySource === 'gfriends' || opts.deps?.gfriends) {
        const adapter = opts.deps?.gfriends
            ?? createGfriendsAdapter(await ensureGfriendsIndex(opts.dataDir, false));
        const hit = adapter.find(name);
        if (hit) return { matchedName: hit.matchedName, avatarUrl: hit.avatarUrl, source: 'gfriends' };
    }
    return null;
}

export async function cacheAvatarBin(buf: Buffer): Promise<string | null> {
    const jpg = await toJpeg(buf);
    if (!jpg) return null;
    let thumb: Buffer;
    try {
        thumb = await scaleToThumb(jpg);
    } catch {
        thumb = jpg;
    }
    const sig = crypto.createHash('sha1').update(thumb).digest('hex');
    await putBin(thumbNameOf(sig)!, thumb);
    return sig;
}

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
    status: 'ok' | 'miss' | 'blocked' | 'error';
    source?: string;
    blockedUrl?: string;
    message: string;
}

/**
 * 批量补头像：先扫本地 `cache.sqlite` 人物目录（0 网络直取），未命中再走站点与 Gfriends 兜底。
 */
export async function runAvatarFillJob(
    actorIds: string[],
    job: Job<AvatarFillRow>,
    deps: { dataDir: string; rules: SiteRule[]; forceRefresh?: boolean },
): Promise<void> {
    bumpProgress(job, { total: actorIds.length });
    const localIndex = await buildLocalPersonCacheIndex();
    let filled = 0;
    let misses = 0;
    let blocked = 0;

    try {
        for (const actorId of actorIds) {
            if (job.cancelled) break;
            await job.gate.wait();
            if (job.cancelled) break;

            const detail = getActorDetail(actorId);
            if (!detail) {
                misses += 1;
                pushRow(job, { actorId, name: '', ok: false, status: 'error', message: '演员不存在了' });
                bumpProgress(job, { processed: job.progress.processed + 1, misses, current: '' });
                continue;
            }
            bumpProgress(job, { current: detail.canonicalName });
            const signal = job.controller.signal;

            try {
                // 0. 本地缓存优先（0 网络、0 读盘）
                const localHit = findInLocalCache(detail, localIndex);
                if (localHit) {
                    await updateActorAvatar(actorId, { avatarSig: localHit.sig, avatarSource: 'disk' });
                    if (localHit.folderName && localHit.folderName !== detail.canonicalName) {
                        await importActorAliases([{ canonical: detail.canonicalName, alias: localHit.folderName }]).catch(() => undefined);
                    }
                    let syncedAliases = 0;
                    if (deps.forceRefresh && detail.siteRefs.some(r => r.siteId === 'javdb')) {
                        await fetchJavdbProfileAvatar(detail, signal).catch(() => undefined);
                        const updated = getActorDetail(actorId);
                        syncedAliases = Math.max(0, (updated?.aliases.length ?? 0) - detail.aliases.length);
                    }
                    filled += 1;
                    pushRow(job, {
                        actorId,
                        name: detail.canonicalName,
                        ok: true,
                        status: 'ok',
                        source: 'disk',
                        message: [
                            localHit.folderName ? `命中本地缓存（${localHit.folderName}）` : '命中本地磁盘缓存',
                            syncedAliases > 0 ? `同步 ${syncedAliases} 个别名` : '',
                        ].filter(Boolean).join(' · '),
                    });
                    continue;
                }

                let lastBlockedUrl: string | undefined;
                const hit = await matchActorAvatar({
                    name: detail.canonicalName,
                    actorId,
                    dataDir: deps.dataDir,
                    rules: deps.rules,
                    forceRefresh: deps.forceRefresh,
                    signal,
                    onBlocked: (u) => { lastBlockedUrl = lastBlockedUrl || u; },
                });
                if (!hit) {
                    if (lastBlockedUrl) {
                        blocked += 1;
                        pushRow(job, {
                            actorId,
                            name: detail.canonicalName,
                            ok: false,
                            status: 'blocked',
                            blockedUrl: lastBlockedUrl,
                            message: '被站点验证拦截，可点击过验证后重抓',
                        });
                    } else {
                        misses += 1;
                        pushRow(job, {
                            actorId,
                            name: detail.canonicalName,
                            ok: false,
                            status: 'miss',
                            message: '本地缓存与站点均未命中',
                        });
                    }
                    continue;
                }
                const cached = await fetchAvatarToBin(hit.avatarUrl, signal);
                if (!cached) {
                    misses += 1;
                    pushRow(job, {
                        actorId,
                        name: detail.canonicalName,
                        ok: false,
                        status: 'error',
                        message: '头像下载或转码失败',
                    });
                    continue;
                }
                await updateActorAvatar(actorId, {
                    avatarUrl: hit.avatarUrl,
                    avatarSig: cached.sig,
                    avatarSource: hit.source,
                });
                filled += 1;
                pushRow(job, {
                    actorId,
                    name: detail.canonicalName,
                    ok: true,
                    status: 'ok',
                    source: hit.source,
                    message: `已获取（${hit.source}）`,
                });
            } catch (e) {
                if (job.cancelled) break;
                misses += 1;
                pushRow(job, {
                    actorId,
                    name: detail.canonicalName,
                    ok: false,
                    status: 'error',
                    message: e instanceof Error ? e.message : String(e),
                });
            } finally {
                bumpProgress(job, {
                    processed: job.progress.processed + 1,
                    hits: filled,
                    misses,
                    blocked,
                    current: '',
                });
            }
        }
        finishJob(job, job.cancelled ? 'cancelled' : 'done',
            job.cancelled ? `已终止：成功 ${filled} 位` : `补齐完成：成功 ${filled}，未命中 ${misses}${blocked ? `，被拦截 ${blocked}` : ''}`);
    } catch (e) {
        finishJob(job, 'error', e instanceof Error ? e.message : String(e));
    }
}

export async function startAvatarFillJob(
    actorIds: string[],
    dataDir: string,
    opts?: { forceRefresh?: boolean },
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
    void runAvatarFillJob(ids, job, { dataDir, rules, forceRefresh: opts?.forceRefresh });
    return { jobId: job.id, total: ids.length };
}
