import type { Session } from 'electron';
import type {
    ExtractedFields,
    MetadataHttpTarget,
    ScrapeBlockedKind,
    ScrapeEvent,
    ScrapeFailureReason,
} from '../../../../shared/contracts';
import { CancelledError } from '../browser/queue';

export interface RatePolicy {
    /** 候选①未中 → 候选②前等待范围（ms） */
    candidateGapMs: readonly [number, number];
    /** 搜索命中 → 详情请求前等待范围（ms） */
    detailGapMs: readonly [number, number];
    /** 单部处理完 → 下一部基础停顿范围（ms，对数正态） */
    workGapMs: readonly [number, number];
    /** 长尾额外停顿概率（0–1） */
    longTailChance: number;
    /** 长尾额外停顿范围（ms） */
    longTailGapMs: readonly [number, number];
    /** 本任务已出网完成部数达到该值后才允许触发随机长尾（防止 2–5 部小任务动辄等 1–2 分钟） */
    longTailMinWorks?: number;
    /** 每出网处理多少部触发一次长休息 */
    longBreakEvery: number;
    /** 长休息等待范围（ms） */
    longBreakGapMs: readonly [number, number];
    /** 令牌桶容量（请求数） */
    bucketCapacity: number;
    /** 令牌桶回补间隔（ms/个） */
    bucketRefillMs: number;
    /** 异常/拦截基础冷却（ms） */
    baseCooldownMs: number;
    /** 连续拦截退避上限（ms） */
    maxCooldownMs: number;
    /** 连续多少组拦截后自动熔断暂停 */
    maxConsecutiveBlocks: number;
    /** 单次 HTTP 请求超时（ms） */
    requestTimeoutMs: number;
    /** 每次出网请求前（含首请求与 step 边界）使用对数正态随机等待（ms） */
    perRequestLognormalGapMs?: readonly [number, number];
    /** 是否每次节拍等待都将 nextPaceAt 写入 scrape_jobs（JavDB 保持 false，仅长休落库） */
    persistAllPaceWaits?: boolean;
}

/** 用户取消或暂停触发的中断（继承 CancelledError 以便复用既有控制流判定） */
export class UserCancelledError extends CancelledError {
    constructor(message = 'cancelled') {
        super();
        this.name = 'UserCancelledError';
        this.message = message;
    }
}

/** 仅单次 HTTP 请求超时（进冷却重试，绝不归队紧循环） */
export class RequestTimeoutError extends Error {
    readonly url: string;
    constructor(url: string, message = 'request timeout') {
        super(message);
        this.name = 'RequestTimeoutError';
        this.url = url;
    }
}

/** HTTP 状态拦截或 TLS 握手异常 */
export class HttpBlockedError extends Error {
    readonly status: number;
    readonly blockedKind: Exclude<ScrapeBlockedKind, 'login' | 'cf'>;
    readonly url: string;
    constructor(
        status: number,
        blockedKind: Exclude<ScrapeBlockedKind, 'login' | 'cf'>,
        url: string,
        message = `HTTP ${status}`,
    ) {
        super(message);
        this.name = 'HttpBlockedError';
        this.status = status;
        this.blockedKind = blockedKind;
        this.url = url;
    }
}

/** Cloudflare / WAF 拦截页 */
export class CloudflareChallengeError extends Error {
    readonly url: string;
    readonly status: number;
    constructor(url: string, status = 403, message = 'cloudflare challenge') {
        super(message);
        this.name = 'CloudflareChallengeError';
        this.url = url;
        this.status = status;
    }
}

/** 登录墙（需要人工完成登录态刷新） */
export class LoginWallError extends Error {
    readonly origin: string;
    readonly url: string;
    readonly reason: string;
    constructor(origin: string, url: string, reason = 'login required') {
        super(reason);
        this.name = 'LoginWallError';
        this.origin = origin;
        this.url = url;
        this.reason = reason;
    }
}

/** 页面结构异常或解析失败（直接记为 parse 失败，不再冷却重试；绝不写墓碑） */
export class ParseError extends Error {
    readonly url: string;
    readonly httpStatus?: number;
    constructor(message: string, url = '', httpStatus?: number) {
        super(message);
        this.name = 'ParseError';
        this.url = url;
        this.httpStatus = httpStatus;
    }
}

/** 抽取结果未达到最小可用质量（直接记为 quality 失败，不再冷却重试；绝不写墓碑） */
export class QualityError extends Error {
    readonly url: string;
    constructor(message: string, url = '') {
        super(message);
        this.name = 'QualityError';
        this.url = url;
    }
}

export interface ScrapeContext {
    jobId: string;
    workKey: string;
    /** 每次请求前现取最新 controller.signal，禁止缓存跨越 pause 的旧 signal */
    getSignal: () => AbortSignal;
    isPausedOrCancelled: () => boolean;
    emitEvent: (ev: Omit<ScrapeEvent, 'ts'> & { ts?: number }) => void;
    sleepGap: (rangeMs: readonly [number, number]) => Promise<void>;
    markNetworkUsed: () => void;
}

export interface WorkDraft {
    fields: ExtractedFields;
    publisher?: string | null;
    rawArchive?: Record<string, unknown>;
    fieldSources: Record<string, string>;
    primarySite: string;
}

export type ProviderFetchOutcome =
    | {
          ok: true;
          providerId: string;
          draft: WorkDraft;
          durations: { searchMs: number; detailMs: number | null; totalMs: number };
      }
    | {
          ok: false;
          providerId: string;
          terminalReason?: 'not_found' | 'ambiguous';
          retryableError?: Error;
          detail?: string;
          durations: { searchMs: number; detailMs: number | null; totalMs: number };
      };

export interface ScrapeProvider {
    readonly id: string;
    readonly name: string;
    readonly capabilities: readonly ('metadata' | 'cover')[];
    readonly requiresAuth: boolean;
    readonly origin: string;
    readonly ratePolicy: RatePolicy;
    prepareSession?(ses: Session): Promise<void>;
    buildCandidates(workKey: string): string[];
    fetchWork(workKey: string, ctx: ScrapeContext): Promise<ProviderFetchOutcome>;
}

export interface WorkGroup {
    workKey: string;
    targets: MetadataHttpTarget[];
    writeRels: string[];
    didNetwork: boolean;
}

export interface ClassifiedFailure {
    status: 'no-match' | 'blocked' | 'error';
    reason: ScrapeFailureReason;
    blockedKind: ScrapeBlockedKind | null;
    message: string;
    errorDetail?: string;
    durations?: { searchMs: number; detailMs: number | null; totalMs: number };
}
