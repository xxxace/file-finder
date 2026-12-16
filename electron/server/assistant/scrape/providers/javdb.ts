import { load, type Cheerio, type CheerioAPI } from 'cheerio';
import type { Session } from 'electron';
import type { ActorGender, ExtractedActor } from '../../../../../shared/contracts';
import { normalizeCode } from '../../lib/textNormalize';
import { fetchHtml, type FetchHtmlOptions, type FetchHtmlResult } from '../httpClient';
import { sanitizeExtractedFields, toAbsoluteUrl } from '../normalize';
import { DEFAULT_JAVDB_RATE_POLICY } from '../pacing';
import {
    ParseError,
    type ProviderFetchOutcome,
    type ScrapeContext,
    type ScrapeProvider,
    type WorkDraft,
} from '../types';

export const JAVDB_PROVIDER_ID = 'javdb';
export const JAVDB_ORIGIN = 'https://javdb.com';

export interface JavdbSearchHit {
    id: string;
    code: string;
    title: string;
}

export interface JavdbParsedDetail {
    id: string;
    code: string;
    title: string;
    rawReleaseDate: string;
    rawDuration: string;
    director: string;
    studio: string;
    publisher: string;
    series: string;
    tags: string[];
    actors: ExtractedActor[];
    cover: string;
}

export function javdbSearchUrl(query: string): string {
    return `${JAVDB_ORIGIN}/search?q=${encodeURIComponent(query)}&f=all&locale=en`;
}

export function javdbDetailUrl(id: string): string {
    return `${JAVDB_ORIGIN}/v/${id}?locale=en`;
}

export function javdbCoverUrl(id: string): string {
    return `https://c0.jdbstatic.com/covers/${id.slice(0, 2)}/${id}.jpg`;
}

/** 构造 JavDB 搜索主词：大写 trim，并把 FC2-PPV-xxxx / FC2PPV-xxxx 转为 FC2-xxxx */
export function toSearchQuery(workKey: string): string {
    const upper = (workKey || '').trim().toUpperCase();
    if (!upper) return '';
    return upper.replace(/^(FC2)[-_]?PPV[-_]?/i, '$1-');
}

/** 构造最多 2 个搜索候选词（候选①原词，候选②去前置零变体） */
export function buildJavdbCandidates(workKey: string): string[] {
    const query = toSearchQuery(workKey);
    if (!query) return [];
    const altQuery = query.replace(/-0+(\d)/g, '-$1');
    return altQuery !== query ? [query, altQuery] : [query];
}

/** 候选②专用宽松归一化（独立于 browser/sources/javdb.ts#pickJavdbHit） */
export function looseJavdbCode(s: string): string {
    return normalizeCode(s).replace(/^([A-Z]+)0+/, '$1');
}

/** 递归提取文本节点并以空格拼接，避免 `<a>A</a><a>B</a>` 粘连成 `AB` */
export function bs4GetText($: CheerioAPI, el: Cheerio<any>): string {
    if (!el || !el.length) return '';
    const parts: string[] = [];

    const walk = (node: any) => {
        if (!node) return;
        if (node.type === 'text') {
            const t = String(node.data ?? '').replace(/\s+/g, ' ').trim();
            if (t) parts.push(t);
            return;
        }
        if (Array.isArray(node.children)) {
            for (const child of node.children) {
                walk(child);
            }
        }
    };

    for (let i = 0; i < el.length; i++) {
        walk(el[i]);
    }
    return parts.join(' ').replace(/\s+/g, ' ').trim();
}

export function hasJavdbSearchContainer(html: string): boolean {
    if (!html) return false;
    const $ = load(html);
    return $('.movie-list').length > 0;
}

export function hasJavdbDetailTitle(html: string): boolean {
    if (!html) return false;
    const $ = load(html);
    const h2 = $('h2.title.is-4').first();
    if (!h2.length) return false;
    return bs4GetText($, h2.find('strong.current-title').first()).length > 0;
}

/**
 * 解析搜索结果页：按 `/v/{id}` 严格去重，防止同片重复卡片误判 `ambiguous`。
 */
export function parseJavdbSearchHtml(html: string): {
    hasContainer: boolean;
    items: JavdbSearchHit[];
} {
    const $ = load(html);
    const hasContainer = $('.movie-list').length > 0;
    const seen = new Set<string>();
    const items: JavdbSearchHit[] = [];

    $('.movie-list .item').each((_, item) => {
        const a = $(item).find('a[href^="/v/"]').first();
        if (!a.length) return;
        const href = a.attr('href') || '';
        const m = /^\/v\/([A-Za-z0-9]{3,10})/.exec(href);
        if (!m || seen.has(m[1])) return;
        seen.add(m[1]);

        const codeEl = $(item).find('.video-title strong').first();
        items.push({
            id: m[1],
            code: bs4GetText($, codeEl),
            title: (a.attr('title') || '').replace(/\s+/g, ' ').trim(),
        });
    });

    return { hasContainer, items };
}

export function pickJavdbSearchHit(
    items: readonly JavdbSearchHit[],
    query: string,
    mode: 'exact' | 'loose',
): { hit?: JavdbSearchHit; reason: 'ok' | 'not_found' | 'ambiguous' } {
    const target = mode === 'exact' ? normalizeCode(query) : looseJavdbCode(query);
    if (!target) return { reason: 'not_found' };

    const matched = items.filter((h) => {
        const code = mode === 'exact' ? normalizeCode(h.code) : looseJavdbCode(h.code);
        return code === target;
    });

    if (matched.length === 1) return { hit: matched[0], reason: 'ok' };
    if (matched.length === 0) return { reason: 'not_found' };
    return { reason: 'ambiguous' };
}

function keyMatches(key: string, words: readonly string[]): boolean {
    const lower = key.toLowerCase();
    return words.some((w) => lower.includes(w.toLowerCase()));
}

function extractActorPath(href: string): string | undefined {
    const trimmed = (href || '').trim();
    if (!trimmed) return undefined;
    try {
        const pathname = /^https?:\/\//i.test(trimmed)
            ? new URL(trimmed).pathname
            : trimmed.split(/[?#]/)[0];
        const m = /(\/actors\/[^/?#]+)/i.exec(pathname);
        if (m) return m[1];
        return pathname.startsWith('/') ? pathname : `/${pathname}`;
    } catch {
        return undefined;
    }
}

function detectSiblingGenderSymbol($: CheerioAPI, aEl: any): ActorGender {
    let cur = aEl.nextSibling;
    while (cur) {
        if (cur.type === 'tag') {
            if (cur.name === 'a') break;
            const txt = bs4GetText($, $(cur));
            if (txt.includes('♀')) return 'female';
            if (txt.includes('♂')) return 'male';
        } else if (cur.type === 'text') {
            const txt = String(cur.data ?? '');
            if (txt.includes('♀')) return 'female';
            if (txt.includes('♂')) return 'male';
        }
        cur = cur.nextSibling;
    }
    return 'unknown';
}

/**
 * 解析 JavDB 详情页：
 * - `h2.title.is-4`：`title` 取 `strong.current-title`，`code` 取首个不含 `.current-title` 的 `strong`；
 * - `.movie-panel-info .panel-block` 中英双语键匹配；
 * - 演员性别：class → sibling `♀/♂` → 若同块存在 ≥1 位 `female`，其余 `unknown` 归 `male`；
 * - 原生 `publisher`/`code` 仅留归档与展示，绝不进入 `ExtractedFields`。
 */
export function parseJavdbDetailHtml(html: string, id: string): JavdbParsedDetail {
    const $ = load(html);
    const h2 = $('h2.title.is-4').first();
    const title = bs4GetText($, h2.find('strong.current-title').first());
    if (!title) {
        throw new ParseError('missing detail title', javdbDetailUrl(id));
    }

    const codeEl = h2
        .find('strong')
        .filter((_, el) => !$(el).hasClass('current-title'))
        .first();
    const code = codeEl.length ? bs4GetText($, codeEl) : '';

    const detail: JavdbParsedDetail = {
        id,
        code,
        title,
        rawReleaseDate: '',
        rawDuration: '',
        director: '',
        studio: '',
        publisher: '',
        series: '',
        tags: [],
        actors: [],
        cover: '',
    };

    const blocks = $('.movie-panel-info .panel-block').length
        ? $('.movie-panel-info .panel-block')
        : $('.panel-block');

    blocks.each((_, block) => {
        const kEl = $(block).find('strong').first();
        if (!kEl.length) return;
        const key = bs4GetText($, kEl).replace(/[:：]\s*$/, '');
        if (!key) return;

        if (keyMatches(key, ['演員', '演员', 'Actor'])) {
            const blockActors: ExtractedActor[] = [];
            $(block)
                .find('a[href*="/actors/"]')
                .each((__, aNode) => {
                    const a = $(aNode);
                    const name = bs4GetText($, a);
                    if (!name) return;
                    const link = extractActorPath(a.attr('href') || '');
                    let gender: ActorGender = a.hasClass('actor-female')
                        ? 'female'
                        : a.hasClass('actor-male')
                          ? 'male'
                          : detectSiblingGenderSymbol($, aNode);
                    blockActors.push({
                        name,
                        ...(link ? { link } : {}),
                        gender,
                    });
                });

            const hasFemale = blockActors.some((a) => a.gender === 'female');
            if (hasFemale) {
                for (const a of blockActors) {
                    if (a.gender === 'unknown') a.gender = 'male';
                }
            }
            if (blockActors.length) {
                detail.actors.push(...blockActors);
            }
            return;
        }

        if (keyMatches(key, ['類別', '类别', '標籤', '标签', 'Tags'])) {
            const seenTags = new Set(detail.tags);
            $(block)
                .find('a')
                .each((__, aNode) => {
                    const tg = bs4GetText($, $(aNode));
                    if (tg && !seenTags.has(tg)) {
                        seenTags.add(tg);
                        detail.tags.push(tg);
                    }
                });
            return;
        }

        const valEl = $(block).find('span.value').first();
        let val = valEl.length ? bs4GetText($, valEl) : '';
        if (!val) {
            const linkTexts: string[] = [];
            $(block)
                .find('a')
                .each((__, aNode) => {
                    const t = bs4GetText($, $(aNode));
                    if (t) linkTexts.push(t);
                });
            val = linkTexts.join(' / ');
        }
        if (!val) return;

        if (keyMatches(key, ['日期', 'Release Date', 'Released Date'])) {
            detail.rawReleaseDate = val;
        } else if (keyMatches(key, ['時長', '片長', '时长', 'Duration'])) {
            detail.rawDuration = val;
        } else if (keyMatches(key, ['導演', '导演', 'Director'])) {
            detail.director = val;
        } else if (keyMatches(key, ['片商', 'Maker'])) {
            detail.studio = val;
        } else if (keyMatches(key, ['發行', '发行', 'Publisher'])) {
            detail.publisher = val;
        } else if (keyMatches(key, ['系列', 'Series'])) {
            detail.series = val;
        }
    });

    const ogCover = $('meta[property="og:image"]').first().attr('content');
    const imgEl = $('img.video-cover').first();
    const imgCover = imgEl.attr('src') || imgEl.attr('data-src');
    detail.cover =
        toAbsoluteUrl(ogCover, JAVDB_ORIGIN) ??
        toAbsoluteUrl(imgCover, JAVDB_ORIGIN) ??
        javdbCoverUrl(id);

    return detail;
}

export type FetchHtmlFn = (url: string, opts: FetchHtmlOptions) => Promise<FetchHtmlResult>;

export interface CreateJavdbProviderOptions {
    fetchHtmlFn?: FetchHtmlFn;
    nowFn?: () => number;
}

export function createJavdbHttpProvider(
    providerOpts: CreateJavdbProviderOptions = {},
): ScrapeProvider {
    const fetchFn = providerOpts.fetchHtmlFn ?? fetchHtml;
    const nowFn = providerOpts.nowFn ?? Date.now;

    return {
        id: JAVDB_PROVIDER_ID,
        name: 'JavDB (HTTP)',
        capabilities: ['metadata', 'cover'],
        requiresAuth: true,
        origin: JAVDB_ORIGIN,
        ratePolicy: DEFAULT_JAVDB_RATE_POLICY,

        async prepareSession(ses: Session): Promise<void> {
            await ses.cookies.set({
                url: JAVDB_ORIGIN,
                name: 'locale',
                value: 'en',
            });
        },

        buildCandidates(workKey: string): string[] {
            return buildJavdbCandidates(workKey);
        },

        async fetchWork(workKey: string, ctx: ScrapeContext): Promise<ProviderFetchOutcome> {
            const totalStart = nowFn();
            const candidates = buildJavdbCandidates(workKey);
            if (!candidates.length) {
                return {
                    ok: false,
                    providerId: JAVDB_PROVIDER_ID,
                    terminalReason: 'not_found',
                    detail: 'empty query',
                    durations: { searchMs: 0, detailMs: null, totalMs: 0 },
                };
            }

            const searchStart = nowFn();
            let pickedHit: JavdbSearchHit | undefined;

            for (let i = 0; i < candidates.length; i++) {
                const candidate = candidates[i];
                if (i > 0) {
                    await ctx.sleepGap(this.ratePolicy.candidateGapMs);
                }
                ctx.markNetworkUsed();
                const searchRes = await fetchFn(javdbSearchUrl(candidate), {
                    getSignal: ctx.getSignal,
                    isPausedOrCancelled: ctx.isPausedOrCancelled,
                    timeoutMs: this.ratePolicy.requestTimeoutMs,
                    origin: JAVDB_ORIGIN,
                    hasExpectedContainer: hasJavdbSearchContainer,
                });
                const parsed = parseJavdbSearchHtml(searchRes.html);
                const mode = i === 0 ? 'exact' : 'loose';
                const picked = pickJavdbSearchHit(parsed.items, candidate, mode);

                if (picked.reason === 'ambiguous') {
                    const searchMs = Math.max(0, nowFn() - searchStart);
                    return {
                        ok: false,
                        providerId: JAVDB_PROVIDER_ID,
                        terminalReason: 'ambiguous',
                        detail: `candidate ${candidate} matched multiple items`,
                        durations: { searchMs, detailMs: null, totalMs: Math.max(0, nowFn() - totalStart) },
                    };
                }
                if (picked.hit) {
                    pickedHit = picked.hit;
                    break;
                }
            }

            const searchMs = Math.max(0, nowFn() - searchStart);
            if (!pickedHit) {
                return {
                    ok: false,
                    providerId: JAVDB_PROVIDER_ID,
                    terminalReason: 'not_found',
                    detail: 'no exact or loose match',
                    durations: { searchMs, detailMs: null, totalMs: Math.max(0, nowFn() - totalStart) },
                };
            }

            await ctx.sleepGap(this.ratePolicy.detailGapMs);
            const detailStart = nowFn();
            ctx.markNetworkUsed();
            const detailRes = await fetchFn(javdbDetailUrl(pickedHit.id), {
                getSignal: ctx.getSignal,
                isPausedOrCancelled: ctx.isPausedOrCancelled,
                timeoutMs: this.ratePolicy.requestTimeoutMs,
                origin: JAVDB_ORIGIN,
                hasExpectedContainer: hasJavdbDetailTitle,
            });
            const detailMs = Math.max(0, nowFn() - detailStart);
            const parsedDetail = parseJavdbDetailHtml(detailRes.html, pickedHit.id);

            const fields = sanitizeExtractedFields(
                {
                    cover: parsedDetail.cover,
                    title: parsedDetail.title,
                    actors: parsedDetail.actors,
                    releaseDate: parsedDetail.rawReleaseDate,
                    duration: parsedDetail.rawDuration,
                    director: parsedDetail.director,
                    studio: parsedDetail.studio,
                    series: parsedDetail.series,
                    tags: parsedDetail.tags,
                    imgCount: 0,
                    sampleSrcs: [],
                },
                {
                    origin: JAVDB_ORIGIN,
                    coverFallback: javdbCoverUrl(pickedHit.id),
                },
            );

            const fieldSources: Record<string, string> = {};
            for (const k of [
                'cover',
                'title',
                'actors',
                'releaseDate',
                'duration',
                'director',
                'studio',
                'series',
                'tags',
            ] as const) {
                const v = fields[k];
                if ((typeof v === 'string' && v) || (Array.isArray(v) && v.length > 0)) {
                    fieldSources[k] = JAVDB_PROVIDER_ID;
                }
            }
            if (parsedDetail.publisher) {
                fieldSources.publisher = JAVDB_PROVIDER_ID;
            }

            const draft: WorkDraft = {
                fields,
                publisher: parsedDetail.publisher || null,
                rawArchive: {
                    id: parsedDetail.id,
                    code: parsedDetail.code,
                    title: parsedDetail.title,
                    rawReleaseDate: parsedDetail.rawReleaseDate,
                    rawDuration: parsedDetail.rawDuration,
                    director: parsedDetail.director,
                    studio: parsedDetail.studio,
                    publisher: parsedDetail.publisher,
                    series: parsedDetail.series,
                    tags: parsedDetail.tags,
                    actors: parsedDetail.actors,
                    cover: parsedDetail.cover,
                },
                fieldSources,
                primarySite: JAVDB_PROVIDER_ID,
            };

            return {
                ok: true,
                providerId: JAVDB_PROVIDER_ID,
                draft,
                durations: {
                    searchMs,
                    detailMs,
                    totalMs: Math.max(0, nowFn() - totalStart),
                },
            };
        },
    };
}

export const javdbHttpProvider = createJavdbHttpProvider();
