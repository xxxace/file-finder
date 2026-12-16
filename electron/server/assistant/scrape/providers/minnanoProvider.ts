import type {
    ActorProfileCandidate,
    ActorProfileOverride,
    ScrapeEvent,
} from '../../../../../shared/contracts';
import { CancelledError } from '../../browser/queue';
import type { FetchHtmlOptions, FetchHtmlResult } from '../httpClient';
import {
    CloudflareChallengeError,
    HttpBlockedError,
    LoginWallError,
    ParseError,
    QualityError,
    type RatePolicy,
    UserCancelledError,
} from '../types';
import { fetchMinnanoHtmlViaChrome } from './chromeSession';
import {
    assertMinnanoQuality,
    extractMinnanoIdFromUrl,
    hasMinnanoChallenge,
    hasMinnanoDetailStructure,
    MAX_SEARCH_PAGES,
    MINNANO_BASE,
    type MinnanoDetailProfile,
    parseDetailPage,
    parseSearchPage,
    selectCandidate,
} from './minnanoParser';

export const MINNANO_PROVIDER_ID = 'minnano';

export const MINNANO_RATE_POLICY: RatePolicy = {
    candidateGapMs: [4_500, 14_400],
    detailGapMs: [4_500, 14_400],
    workGapMs: [4_500, 14_400],
    perRequestLognormalGapMs: [4_500, 14_400],
    longTailChance: 0,
    longTailGapMs: [0, 0],
    longBreakEvery: 0,
    longBreakGapMs: [0, 0],
    bucketCapacity: 0,
    bucketRefillMs: 15_000,
    baseCooldownMs: 75_000,
    maxCooldownMs: 75_000,
    maxConsecutiveBlocks: 1,
    requestTimeoutMs: 30_000,
    persistAllPaceWaits: true,
};

export const MINNANO_429_COOLDOWN_MS = 75_000;
export const MINNANO_RETRY_BACKOFFS_MS = [5_000, 10_000] as const;

export type MinnanoFetchFn = (url: string, opts: FetchHtmlOptions) => Promise<FetchHtmlResult>;

export interface MinnanoActorFetchInput {
    actorId: string;
    canonicalName: string;
    override?: ActorProfileOverride | null;
    requestSearchWord?: string;
    refMinnanoId?: string | null;
    refresh?: boolean;
}

export interface MinnanoProviderContext {
    getSignal: () => AbortSignal;
    isPausedOrCancelled: () => boolean;
    waitBeforeRequest: (boundary: 'work' | 'step') => Promise<void>;
    waitCooldown: (ms: number, reasonUrl: string) => Promise<void>;
    waitRetryBackoff: (ms: number) => Promise<void>;
    noteResponseDone: () => void;
    emitEvent: (ev: Omit<ScrapeEvent, 'ts'> & { ts?: number }) => void;
    fetchHtml?: MinnanoFetchFn;
}

export type MinnanoFetchOutcome =
    | {
          ok: true;
          minnanoId: string;
          profile: MinnanoDetailProfile;
          filledCount: number;
          matchedBy: 'equal' | 'contains' | 'override_id' | 'refresh';
          searchWord: string;
          candidates: ActorProfileCandidate[];
          equalNames: string[];
          containsNames: string[];
          durations: { searchMs: number; detailMs: number | null; totalMs: number };
      }
    | {
          ok: false;
          terminalReason: 'not_found' | 'ambiguous';
          subtype: string;
          searchWord: string;
          candidates: ActorProfileCandidate[];
          equalNames: string[];
          containsNames: string[];
          durations: { searchMs: number; detailMs: number | null; totalMs: number };
      };

async function requestWithMinnanoRetry(
    url: string,
    boundary: 'work' | 'step',
    ctx: MinnanoProviderContext,
): Promise<FetchHtmlResult> {
    const fetchFn: MinnanoFetchFn =
        ctx.fetchHtml ??
        ((targetUrl, opts) =>
            fetchMinnanoHtmlViaChrome(targetUrl, {
                getSignal: opts.getSignal,
                isPausedOrCancelled: opts.isPausedOrCancelled,
                timeoutMs: opts.timeoutMs,
            }));

    let used429Cooldown = false;
    let transientAttempts = 0;

    for (;;) {
        if (ctx.isPausedOrCancelled() || ctx.getSignal().aborted) {
            throw new UserCancelledError();
        }
        await ctx.waitBeforeRequest(boundary);

        let res: FetchHtmlResult;
        try {
            res = await fetchFn(url, {
                getSignal: ctx.getSignal,
                isPausedOrCancelled: ctx.isPausedOrCancelled,
                timeoutMs: MINNANO_RATE_POLICY.requestTimeoutMs,
                origin: MINNANO_BASE,
                headers: {
                    'Accept-Language': 'ja',
                    Referer: `${MINNANO_BASE}/`,
                },
            });
            ctx.noteResponseDone();
        } catch (err) {
            ctx.noteResponseDone();

            if (err instanceof CancelledError || err instanceof UserCancelledError) {
                throw err;
            }
            if (ctx.isPausedOrCancelled() || ctx.getSignal().aborted) {
                throw new UserCancelledError();
            }
            if (err instanceof ParseError || err instanceof QualityError) {
                throw err;
            }
            if (err instanceof LoginWallError || err instanceof CloudflareChallengeError) {
                throw err;
            }
            if (err instanceof HttpBlockedError) {
                if (err.status === 429) {
                    if (!used429Cooldown) {
                        used429Cooldown = true;
                        ctx.emitEvent({
                            level: 'warn',
                            scope: 'retry',
                            action: 'minnano_429_cooldown',
                            data: { url, cooldownMs: MINNANO_429_COOLDOWN_MS },
                        });
                        await ctx.waitCooldown(MINNANO_429_COOLDOWN_MS, url);
                        continue;
                    }
                    throw err;
                }
                if (err.blockedKind !== 'tls') {
                    throw err;
                }
            }

            // 其余全部传输异常（超时 / TLS / 代理断连 / fetch failed）：同一请求共试 3 次（5s / 10s）
            transientAttempts += 1;
            if (transientAttempts >= 3) {
                throw err;
            }
            const waitMs = MINNANO_RETRY_BACKOFFS_MS[transientAttempts - 1] ?? 10_000;
            ctx.emitEvent({
                level: 'warn',
                scope: 'retry',
                action: 'minnano_transient_retry',
                data: {
                    url,
                    attempt: transientAttempts,
                    waitMs,
                    error: err instanceof Error ? err.message : String(err),
                },
            });
            await ctx.waitRetryBackoff(waitMs);
            continue;
        }

        if (hasMinnanoChallenge(res.html)) {
            throw new CloudflareChallengeError(res.url || url, res.status);
        }
        return res;
    }
}

export async function fetchMinnanoActorProfile(
    input: MinnanoActorFetchInput,
    ctx: MinnanoProviderContext,
): Promise<MinnanoFetchOutcome> {
    const startAt = Date.now();
    let searchMs = 0;
    let detailMs: number | null = null;

    let targetMinnanoId: string | null = null;
    let matchedBy: 'equal' | 'contains' | 'override_id' | 'refresh' = 'equal';
    let searchWord = '';
    let allCandidates: ActorProfileCandidate[] = [];
    let equalNames: string[] = [];
    let containsNames: string[] = [];
    let firstRequestBoundary: 'work' | 'step' = 'work';
    let directProfile: MinnanoDetailProfile | null = null;
    let directProfileId: string | null = null;
    let directProfileUrl = '';

    if (input.refresh && input.refMinnanoId && /^\d+$/.test(input.refMinnanoId)) {
        targetMinnanoId = input.refMinnanoId;
        matchedBy = 'refresh';
    } else {
        // refresh 但无 minnano ref（如刚点选候选）走普通模式，避免把缺失 ref 误写成 not_found 墓碑。
        const overrideId =
            input.override?.selectedMinnanoId ||
            extractMinnanoIdFromUrl(input.override?.manualUrl);

        if (overrideId && /^\d+$/.test(overrideId)) {
            targetMinnanoId = overrideId;
            matchedBy = 'override_id';
        } else {
            searchWord = (
                input.override?.searchWord ||
                input.requestSearchWord ||
                input.canonicalName ||
                ''
            ).trim();

            const searchStart = Date.now();
            const searchUrl = `${MINNANO_BASE}/search_result.php?search_scope=actress&search_word=${encodeURIComponent(searchWord)}&search=+Go+`;
            let nextUrl: string | null = searchUrl;
            let pages = 0;
            let truncated = false;
            const seenIds = new Set<string>();

            while (nextUrl) {
                const boundary = firstRequestBoundary;
                firstRequestBoundary = 'step';
                const res = await requestWithMinnanoRetry(nextUrl, boundary, ctx);
                const finalUrl = res.url || nextUrl;
                // 单候选命中时站点会从 search_result.php 直接 302 跳到 /actress<id>.html；复用该详情页并按同套规则判等/交人工
                const directId = pages === 0 ? extractMinnanoIdFromUrl(finalUrl) : null;
                if (directId && hasMinnanoDetailStructure(res.html)) {
                    directProfile = parseDetailPage(res.html, directId, finalUrl);
                    directProfileId = directId;
                    directProfileUrl = finalUrl;
                    if (!seenIds.has(directId) && directProfile.minnano_name) {
                        seenIds.add(directId);
                        allCandidates.push({
                            id: directId,
                            name: directProfile.minnano_name,
                            kana: directProfile.kana,
                            romaji: directProfile.romaji,
                            url: `${MINNANO_BASE}/actress${directId}.html`,
                        });
                    }
                    pages += 1;
                    nextUrl = null;
                    break;
                }
                const parsed = parseSearchPage(res.html, finalUrl);
                for (const c of parsed.candidates) {
                    if (!seenIds.has(c.id)) {
                        seenIds.add(c.id);
                        allCandidates.push(c);
                    }
                }
                pages += 1;
                if (parsed.nextUrl) {
                    if (pages >= MAX_SEARCH_PAGES) {
                        truncated = true;
                        break;
                    }
                    nextUrl = parsed.nextUrl;
                } else {
                    nextUrl = null;
                }
            }
            searchMs = Date.now() - searchStart;

            const sel = selectCandidate(allCandidates, searchWord, truncated);
            allCandidates = sel.candidates;
            equalNames = sel.equal.map((c) => c.name);
            containsNames = sel.contains.map((c) => c.name);

            ctx.emitEvent({
                level: 'info',
                scope: 'parse',
                action: 'minnano_search_result',
                data: {
                    searchWord,
                    pages,
                    truncated,
                    candidateCount: allCandidates.length,
                    equalNames,
                    containsNames,
                    outcome: sel.kind,
                    subtype: sel.kind === 'matched' ? sel.matchedBy : sel.subtype,
                },
            });

            if (sel.kind !== 'matched') {
                return {
                    ok: false,
                    terminalReason: sel.kind,
                    subtype: sel.subtype,
                    searchWord,
                    candidates: allCandidates,
                    equalNames,
                    containsNames,
                    durations: { searchMs, detailMs: null, totalMs: Date.now() - startAt },
                };
            }

            targetMinnanoId = sel.candidate.id;
            matchedBy = sel.matchedBy;
        }
    }

    let profile: MinnanoDetailProfile;
    let filledCount: number;
    if (directProfile && directProfileId === targetMinnanoId) {
        detailMs = 0;
        profile = directProfile;
        filledCount = assertMinnanoQuality(profile, directProfileUrl);
    } else {
        const detailStart = Date.now();
        const detailUrl = `${MINNANO_BASE}/actress${targetMinnanoId}.html`;
        const detailRes = await requestWithMinnanoRetry(detailUrl, firstRequestBoundary, ctx);
        detailMs = Date.now() - detailStart;

        profile = parseDetailPage(detailRes.html, targetMinnanoId, detailRes.url || detailUrl);
        filledCount = assertMinnanoQuality(profile, detailRes.url || detailUrl);
    }

    return {
        ok: true,
        minnanoId: targetMinnanoId,
        profile,
        filledCount,
        matchedBy,
        searchWord,
        candidates: allCandidates,
        equalNames,
        containsNames,
        durations: { searchMs, detailMs, totalMs: Date.now() - startAt },
    };
}
