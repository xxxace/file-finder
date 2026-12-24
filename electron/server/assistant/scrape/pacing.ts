import fs from 'node:fs';
import path from 'node:path';
import { SCRAPE_LONG_BREAK_EVERY, type ScrapePaceKind } from '../../../../shared/contracts';
import {
    CloudflareChallengeError,
    HttpBlockedError,
    type RatePolicy,
} from './types';

/**
 * JavDB 节拍默认配置：
 * - 步内/部间已按用户裁决下调，低于 Python 离线脚本基线；
 * - 长尾/长休/拦截冷却保留 Python 原版参数；
 * - 令牌桶（容量 4、每 15s 回 1 个）在基础间隔之上兜底，绝不缩短基础等待。
 */
export const DEFAULT_JAVDB_RATE_POLICY: RatePolicy = {
    candidateGapMs: [4_000, 10_000],
    detailGapMs: [4_000, 10_000],
    workGapMs: [10_000, 21_000],
    longTailChance: 0.12,
    longTailGapMs: [45_000, 120_000],
    longTailMinWorks: 5,
    longBreakEvery: SCRAPE_LONG_BREAK_EVERY,
    longBreakGapMs: [60_000, 180_000],
    bucketCapacity: 4,
    bucketRefillMs: 15_000,
    baseCooldownMs: 120_000,
    maxCooldownMs: 240_000,
    maxConsecutiveBlocks: 3,
    requestTimeoutMs: 25_000,
};

export function uniformMs(lo: number, hi: number, rand: () => number = Math.random): number {
    if (hi <= lo) return Math.round(lo);
    return Math.round(lo + rand() * (hi - lo));
}

/**
 * 拟人长尾停顿：`max(lo, min(hi, exp(log(max(lo, 1)) + 0.5 * Z)))`（Box-Muller 正态 Z）。
 */
export function humanPauseMs(lo: number, hi: number, rand: () => number = Math.random): number {
    const safeLo = Math.max(lo, 1);
    const u1 = Math.max(1e-12, Math.min(1, rand()));
    const u2 = rand();
    const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    const val = Math.exp(Math.log(safeLo) + 0.5 * z);
    return Math.round(Math.max(lo, Math.min(hi, val)));
}

/** TLS 握手/连接异常归为可短重试的网络错误，不算站点拦截。 */
export function isBlockThrottleError(err: unknown): boolean {
    if (err instanceof CloudflareChallengeError) return true;
    if (err instanceof HttpBlockedError) return err.blockedKind !== 'tls';
    return false;
}

export interface CooldownDecision {
    cooldownMs: number;
    circuitBreak: boolean;
    consecutiveBlocks: number;
}

export interface PacingSnapshot {
    tokens: number;
    updatedAt: number;
    lastResponseAt: number;
}

export interface PacerStore {
    load(): PacingSnapshot | null;
    save(snapshot: PacingSnapshot): void;
}

/**
 * 文件持久化仅供 `~/.file-finder/`（系统盘）使用；写入失败静默降级为内存桶，不拖垮任务。
 */
export function createFilePacerStore(filePath: string): PacerStore {
    return {
        load(): PacingSnapshot | null {
            try {
                const raw = fs.readFileSync(filePath, 'utf8');
                const parsed = JSON.parse(raw) as Partial<PacingSnapshot>;
                if (
                    typeof parsed.tokens !== 'number' ||
                    !Number.isFinite(parsed.tokens) ||
                    typeof parsed.updatedAt !== 'number' ||
                    !Number.isFinite(parsed.updatedAt)
                ) {
                    return null;
                }
                return {
                    tokens: parsed.tokens,
                    updatedAt: parsed.updatedAt,
                    lastResponseAt:
                        typeof parsed.lastResponseAt === 'number' && Number.isFinite(parsed.lastResponseAt)
                            ? parsed.lastResponseAt
                            : 0,
                };
            } catch {
                return null;
            }
        },
        save(snapshot: PacingSnapshot): void {
            try {
                fs.mkdirSync(path.dirname(filePath), { recursive: true });
                fs.writeFileSync(filePath, JSON.stringify(snapshot), 'utf8');
            } catch {
                // 持久化失败不阻断抓取
            }
        },
    };
}

export type ScrapeRequestBoundary = 'work' | 'step';

export interface PacePlan {
    /** 下一次出网请求的绝对最早发起时刻 */
    targetAt: number;
    paceKind: 'pace' | 'long-tail' | 'long-break' | null;
}

export interface PaceStateOptions {
    store?: PacerStore;
}

export class PaceState {
    readonly policy: RatePolicy;
    /** 已完成且确实出网过的 work 组数（用于每 N 部长休） */
    netIdx = 0;
    cooldownUntil = 0;
    /** 基础节拍等待的绝对目标时刻（0 表示当前无挂起等待） */
    nextPaceAt = 0;
    /** 令牌桶欠账的绝对目标时刻（0 表示当前无欠账） */
    nextBucketAt = 0;
    consecutiveBlocks = 0;
    consecutiveTransient = 0;
    lastResponseAt = 0;
    bucketTokens = 0;
    bucketUpdatedAt = 0;
    paceKind: ScrapePaceKind | null = null;

    private lastBlockedWorkKey: string | null = null;
    private lastTransientWorkKey: string | null = null;
    private readonly rand: () => number;
    private readonly store?: PacerStore;

    constructor(
        policy: RatePolicy = DEFAULT_JAVDB_RATE_POLICY,
        rand: () => number = Math.random,
        opts: PaceStateOptions = {},
    ) {
        this.policy = policy;
        this.rand = rand;
        this.store = opts.store;
        this.bucketTokens = Math.max(0, policy.bucketCapacity ?? 4);
        const pending = opts.store?.load() ?? null;
        if (pending) {
            const cap = Math.max(0, policy.bucketCapacity ?? 4);
            this.bucketTokens = Math.min(Math.max(pending.tokens, 0), cap);
            this.bucketUpdatedAt = pending.updatedAt;
            this.lastResponseAt = pending.lastResponseAt;
        }
    }

    private persist(): void {
        if (!this.store) return;
        this.store.save({
            tokens: this.bucketTokens,
            updatedAt: this.bucketUpdatedAt,
            lastResponseAt: this.lastResponseAt,
        });
    }

    private refreshBucket(now: number): void {
        const cap = Math.max(0, this.policy.bucketCapacity ?? 4);
        if (cap <= 0) {
            this.bucketTokens = 0;
            this.bucketUpdatedAt = now;
            return;
        }
        const refillMs = Math.max(1, this.policy.bucketRefillMs ?? 15_000);
        if (!this.bucketUpdatedAt) {
            this.bucketUpdatedAt = now;
            return;
        }
        if (now > this.bucketUpdatedAt) {
            const gained = (now - this.bucketUpdatedAt) / refillMs;
            this.bucketTokens = Math.min(cap, this.bucketTokens + gained);
            this.bucketUpdatedAt = now;
        }
    }

    /** 记录上一个出网请求已结束（等待从此刻起算）。 */
    noteResponseDone(now: number): void {
        if (!Number.isFinite(now) || now <= 0) return;
        this.lastResponseAt = now;
        this.refreshBucket(now);
        this.persist();
    }

    onNetworkSuccess(): void {
        this.consecutiveBlocks = 0;
        this.consecutiveTransient = 0;
        this.lastBlockedWorkKey = null;
        this.lastTransientWorkKey = null;
    }

    private computeWorkGapMs(): { delay: number; longTail: boolean } {
        const { workGapMs, longTailChance, longTailGapMs, longTailMinWorks } = this.policy;
        const delay = humanPauseMs(workGapMs[0], workGapMs[1], this.rand);
        const minWorks = Math.max(0, longTailMinWorks ?? 0);
        if (this.netIdx >= minWorks && this.rand() < longTailChance) {
            return {
                delay: delay + uniformMs(longTailGapMs[0], longTailGapMs[1], this.rand),
                longTail: true,
            };
        }
        return { delay, longTail: false };
    }

    private isLongBreakDue(): boolean {
        const every = this.policy.longBreakEvery;
        return every > 0 && this.netIdx > 0 && this.netIdx % every === 0;
    }

    /**
     * 兼容旧调用：按当前 netIdx 计算下一部的整段等待（含长休/长尾）。
     */
    computeInterWorkDelayMs(): number {
        if (this.isLongBreakDue()) {
            const [lo, hi] = this.policy.longBreakGapMs;
            return uniformMs(lo, hi, this.rand);
        }
        return this.computeWorkGapMs().delay;
    }

    /**
     * 计算下一次出网请求的等待目标（不睡眠、不扣令牌）：
     * - `work`：跨部/跨任务首请求，套部间对数正态 + 长尾/长休，从 lastResponseAt 起算；
     * - `step`：同部内相邻请求，套 uniform(range)，从 lastResponseAt（≈上一响应完成）起算；
     * - 令牌桶欠账时再叠加 `nextBucketAt`，最终取较大者（只加不减）；
     * - 若已有挂起的 `nextPaceAt`（暂停后恢复），保留原绝对目标，不重新抽随机数。
     */
    prepareNextRequest(
        kind: ScrapeRequestBoundary,
        stepRange: readonly [number, number] | null,
        now: number,
    ): PacePlan {
        this.refreshBucket(now);

        if (this.nextPaceAt > 0) {
            if (this.nextPaceAt <= now) {
                this.nextPaceAt = 0;
                this.paceKind = null;
            }
        } else if (this.policy.perRequestLognormalGapMs) {
            const [lo, hi] = this.policy.perRequestLognormalGapMs;
            const delay = humanPauseMs(lo, hi, this.rand);
            const target = now + delay;
            if (target > now) {
                this.nextPaceAt = target;
                this.paceKind = 'pace';
            }
        } else {
            let delay: number | null = null;
            let kindLabel: 'pace' | 'long-tail' | 'long-break' | null = null;

            if (kind === 'work') {
                if (this.lastResponseAt > 0) {
                    const isLongBreak = this.isLongBreakDue();
                    if (isLongBreak) {
                        const [lo, hi] = this.policy.longBreakGapMs;
                        delay = uniformMs(lo, hi, this.rand);
                        kindLabel = 'long-break';
                    } else {
                        const gap = this.computeWorkGapMs();
                        delay = gap.delay;
                        kindLabel = gap.longTail ? 'long-tail' : 'pace';
                    }
                }
            } else {
                const range = stepRange ?? this.policy.detailGapMs;
                delay = uniformMs(range[0], range[1], this.rand);
                kindLabel = 'pace';
            }

            if (delay !== null) {
                const baseAt =
                    kind === 'work'
                        ? this.lastResponseAt
                        : this.lastResponseAt > 0
                          ? this.lastResponseAt
                          : now;
                const target = baseAt + delay;
                if (target > now) {
                    this.nextPaceAt = target;
                    this.paceKind = kindLabel;
                }
            }
        }

        const bucketCap = Math.max(0, this.policy.bucketCapacity ?? 4);
        if (bucketCap <= 0) {
            this.nextBucketAt = 0;
        } else {
            if (this.bucketTokens >= 1) {
                this.nextBucketAt = 0;
            } else if (this.nextBucketAt > 0 && this.nextBucketAt <= now) {
                this.nextBucketAt = 0;
            }

            if (this.bucketTokens < 1 && this.nextBucketAt === 0) {
                const refillMs = Math.max(1, this.policy.bucketRefillMs ?? 15_000);
                const deficitMs = Math.ceil((1 - this.bucketTokens) * refillMs);
                const jitter = uniformMs(0, Math.round(deficitMs * 0.3), this.rand);
                this.nextBucketAt = now + deficitMs + jitter;
            }
        }

        return {
            targetAt: Math.max(this.nextPaceAt, this.nextBucketAt, now),
            paceKind:
                this.paceKind === 'long-break'
                    ? 'long-break'
                    : this.paceKind === 'long-tail'
                      ? 'long-tail'
                      : this.paceKind
                        ? 'pace'
                        : null,
        };
    }

    /** 请求真正发出前扣掉 1 个令牌（关闭令牌桶时跳过），并清空本次等待挂起状态。 */
    completeRequestWait(now: number): void {
        const bucketCap = Math.max(0, this.policy.bucketCapacity ?? 4);
        if (bucketCap > 0) {
            this.refreshBucket(now);
            this.bucketTokens = Math.max(0, this.bucketTokens - 1);
            this.bucketUpdatedAt = now;
        }
        this.nextPaceAt = 0;
        this.nextBucketAt = 0;
        this.paceKind = null;
        this.persist();
    }

    /**
     * 短期网络异常（超时/TLS/连接）：首次给 2–5s 短重试；同一部不重复计数，
     * 连续达到 maxConsecutiveBlocks 部才升级为 baseCooldownMs。
     */
    onTransientError(workKey?: string): CooldownDecision {
        if (workKey === undefined || workKey !== this.lastTransientWorkKey) {
            this.consecutiveTransient += 1;
            if (workKey !== undefined) this.lastTransientWorkKey = workKey;
        }
        const cooldownMs =
            this.consecutiveTransient >= this.policy.maxConsecutiveBlocks
                ? this.policy.baseCooldownMs
                : uniformMs(2_000, 5_000, this.rand);
        return {
            cooldownMs,
            circuitBreak: false,
            consecutiveBlocks: this.consecutiveBlocks,
        };
    }

    /**
     * 计算拦截冷却与熔断决策：
     * - 连续拦截（401/403/429/5xx/CF）按组计数并指数放大（120s -> 240s），
     *   达到 `maxConsecutiveBlocks`（默认 3）触发自动暂停熔断。
     * - 非拦截异常走短期重试策略，不再一律 120s。
     */
    onErrorAndComputeCooldown(err: unknown, workKey?: string): CooldownDecision {
        if (!isBlockThrottleError(err)) {
            return this.onTransientError(workKey);
        }

        if (workKey === undefined || workKey !== this.lastBlockedWorkKey) {
            this.consecutiveBlocks += 1;
            if (workKey !== undefined) {
                this.lastBlockedWorkKey = workKey;
            }
        }

        const exp = Math.max(0, this.consecutiveBlocks - 1);
        const cooldownMs = Math.min(
            this.policy.maxCooldownMs,
            this.policy.baseCooldownMs * Math.pow(2, exp),
        );
        const circuitBreak = this.consecutiveBlocks >= this.policy.maxConsecutiveBlocks;

        return {
            cooldownMs,
            circuitBreak,
            consecutiveBlocks: this.consecutiveBlocks,
        };
    }
}
