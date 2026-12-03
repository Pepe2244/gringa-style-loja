/**
 * Merchant 3.0 Beta (Final Gate 1.1 — F06):
 * Protection layer for admin shipping quote requests:
 *  - Per-client admin route rate limiting (Upstash Redis sliding window + local fallback)
 *  - Per-provider live call rate limiting & hourly cost/usage cap (only consumed on cache miss)
 *  - Concurrent in-flight request deduplication (single-flight coalescing by canonical cacheKey)
 *
 * Strictly scoped to Merchant Intelligence admin quotes. Never modifies public checkout.
 */
import { Ratelimit } from '@upstash/ratelimit';
import { Redis } from '@upstash/redis/cloudflare';
import type { ProviderId } from './types.ts';

export interface QuoteRateLimitDecision {
    allowed: boolean;
    retryAfterSeconds: number;
    scope: 'admin_route' | 'provider_minute' | 'provider_hour';
    provider?: ProviderId;
    message?: string;
}

export class ShippingQuoteRateLimitError extends Error {
    readonly status = 429;
    readonly code = 'rate_limited' as const;
    readonly retryAfterSeconds: number;
    readonly scope: QuoteRateLimitDecision['scope'];
    readonly provider?: ProviderId;

    constructor(decision: QuoteRateLimitDecision) {
        super(
            decision.message ||
                `Limite de requisições de cotação excedido (${decision.scope}). Tente novamente em ${decision.retryAfterSeconds}s.`
        );
        this.name = 'ShippingQuoteRateLimitError';
        this.retryAfterSeconds = Math.max(1, Math.ceil(decision.retryAfterSeconds));
        this.scope = decision.scope;
        this.provider = decision.provider;
    }
}

export interface QuoteProtectionEnv {
    UPSTASH_REDIS_REST_URL?: string;
    UPSTASH_REDIS_REST_TOKEN?: string;
    MERCHANT_QUOTE_ROUTE_MAX_PER_MIN?: string;
    MERCHANT_QUOTE_SUPERFRETE_MAX_PER_MIN?: string;
    MERCHANT_QUOTE_SUPERFRETE_MAX_PER_HOUR?: string;
    MERCHANT_QUOTE_CORREIOS_MAX_PER_MIN?: string;
    MERCHANT_QUOTE_CORREIOS_MAX_PER_HOUR?: string;
    [key: string]: string | undefined;
}

const DEFAULT_ROUTE_MAX_PER_MIN = 20;
const DEFAULT_PROVIDER_LIMITS: Readonly<Record<ProviderId, { perMinute: number; perHour: number }>> = {
    superfrete: { perMinute: 10, perHour: 100 },
    correios: { perMinute: 6, perHour: 60 },
};

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;

function parsePositiveInt(raw: string | undefined, fallback: number, min = 1, max = 10000): number {
    if (!raw) return fallback;
    const parsed = Number.parseInt(raw.trim(), 10);
    if (!Number.isFinite(parsed) || parsed < min || parsed > max) return fallback;
    return parsed;
}

// Local sliding-window buckets (fallback when Upstash Redis is unavailable or unconfigured)
const localWindowStore = new Map<string, number[]>();

function checkLocalSlidingWindow(
    bucketKey: string,
    maxRequests: number,
    windowMs: number,
    nowMs: number
): { allowed: boolean; retryAfterSeconds: number } {
    if (localWindowStore.size > 2000) {
        for (const [k, stamps] of localWindowStore.entries()) {
            const active = stamps.filter((ts) => nowMs - ts < windowMs);
            if (active.length === 0) localWindowStore.delete(k);
            else localWindowStore.set(k, active);
        }
    }

    const existing = localWindowStore.get(bucketKey) ?? [];
    const active = existing.filter((ts) => nowMs - ts < windowMs);

    if (active.length >= maxRequests) {
        const oldest = active[0] ?? nowMs;
        const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - nowMs) / 1000));
        localWindowStore.set(bucketKey, active);
        return { allowed: false, retryAfterSeconds };
    }

    active.push(nowMs);
    localWindowStore.set(bucketKey, active);
    return { allowed: true, retryAfterSeconds: 0 };
}

// Upstash Ratelimit cache (reuses @upstash/ratelimit + @upstash/redis/cloudflare like lib/admin-rate-limit.ts)
const distributedLimiters = new Map<string, Ratelimit>();

function getDistributedLimiter(
    env: QuoteProtectionEnv,
    prefix: string,
    maxRequests: number,
    window: '1 m' | '1 h'
): Ratelimit | null {
    const url = env.UPSTASH_REDIS_REST_URL?.trim();
    const token = env.UPSTASH_REDIS_REST_TOKEN?.trim();
    if (!url || !token) return null;

    const cacheKey = `${url}::${token.length}::${prefix}::${maxRequests}::${window}`;
    const cached = distributedLimiters.get(cacheKey);
    if (cached) return cached;

    const redis = new Redis({ url, token });
    const limiter = new Ratelimit({
        redis,
        limiter: Ratelimit.slidingWindow(maxRequests, window),
        prefix,
    });
    distributedLimiters.set(cacheKey, limiter);
    return limiter;
}

async function evaluateWindowLimit(params: {
    env: QuoteProtectionEnv;
    prefix: string;
    identifier: string;
    maxRequests: number;
    window: '1 m' | '1 h';
    windowMs: number;
    nowMs: number;
}): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
    const limiter = getDistributedLimiter(params.env, params.prefix, params.maxRequests, params.window);
    if (limiter) {
        try {
            const { success, reset } = await limiter.limit(params.identifier);
            if (!success) {
                const retryAfterSeconds = Math.max(1, Math.ceil((reset - params.nowMs) / 1000));
                return { allowed: false, retryAfterSeconds };
            }
            return { allowed: true, retryAfterSeconds: 0 };
        } catch (err) {
            console.warn(
                `[ShippingQuoteProtection] Upstash indisponível em ${params.prefix}; usando fallback local:`,
                err
            );
        }
    }

    return checkLocalSlidingWindow(
        `${params.prefix}:${params.identifier}`,
        params.maxRequests,
        params.windowMs,
        params.nowMs
    );
}

/**
 * Checks per-client rate limit for `/api/admin/merchant-intelligence/logistics/quote`.
 */
export async function checkAdminQuoteRouteRateLimit(
    clientKey: string,
    env: QuoteProtectionEnv = typeof process !== 'undefined' ? process.env : {},
    nowMs: number = Date.now()
): Promise<QuoteRateLimitDecision> {
    const maxPerMin = parsePositiveInt(env.MERCHANT_QUOTE_ROUTE_MAX_PER_MIN, DEFAULT_ROUTE_MAX_PER_MIN, 1, 500);
    const cleanClient = (clientKey || 'unknown').trim().slice(0, 128) || 'unknown';

    const res = await evaluateWindowLimit({
        env,
        prefix: 'gringa-style:merchant-quote-route',
        identifier: cleanClient,
        maxRequests: maxPerMin,
        window: '1 m',
        windowMs: MINUTE_MS,
        nowMs,
    });

    if (!res.allowed) {
        return {
            allowed: false,
            retryAfterSeconds: res.retryAfterSeconds,
            scope: 'admin_route',
            message: `Limite de requisições administrativas de cotação excedido (${maxPerMin}/min). Aguarde ${res.retryAfterSeconds}s.`,
        };
    }

    return { allowed: true, retryAfterSeconds: 0, scope: 'admin_route' };
}

/**
 * Checks per-provider live call rate limit (per-minute burst + per-hour cost budget).
 * MUST ONLY be called on cache miss after in-flight deduplication so cache hits and
 * coalesced callers never consume provider quota.
 */
export async function checkProviderQuoteBudget(
    provider: ProviderId,
    env: QuoteProtectionEnv = typeof process !== 'undefined' ? process.env : {},
    nowMs: number = Date.now()
): Promise<QuoteRateLimitDecision> {
    const defaults = DEFAULT_PROVIDER_LIMITS[provider];
    const maxPerMin =
        provider === 'superfrete'
            ? parsePositiveInt(env.MERCHANT_QUOTE_SUPERFRETE_MAX_PER_MIN, defaults.perMinute, 1, 500)
            : parsePositiveInt(env.MERCHANT_QUOTE_CORREIOS_MAX_PER_MIN, defaults.perMinute, 1, 500);
    const maxPerHour =
        provider === 'superfrete'
            ? parsePositiveInt(env.MERCHANT_QUOTE_SUPERFRETE_MAX_PER_HOUR, defaults.perHour, 1, 10000)
            : parsePositiveInt(env.MERCHANT_QUOTE_CORREIOS_MAX_PER_HOUR, defaults.perHour, 1, 10000);

    const minRes = await evaluateWindowLimit({
        env,
        prefix: `gringa-style:merchant-quote-provider-min:${provider}`,
        identifier: provider,
        maxRequests: maxPerMin,
        window: '1 m',
        windowMs: MINUTE_MS,
        nowMs,
    });

    if (!minRes.allowed) {
        return {
            allowed: false,
            retryAfterSeconds: minRes.retryAfterSeconds,
            scope: 'provider_minute',
            provider,
            message: `Limite de cotações por minuto do provedor ${provider} excedido (${maxPerMin}/min). Aguarde ${minRes.retryAfterSeconds}s.`,
        };
    }

    const hourRes = await evaluateWindowLimit({
        env,
        prefix: `gringa-style:merchant-quote-provider-hour:${provider}`,
        identifier: provider,
        maxRequests: maxPerHour,
        window: '1 h',
        windowMs: HOUR_MS,
        nowMs,
    });

    if (!hourRes.allowed) {
        return {
            allowed: false,
            retryAfterSeconds: hourRes.retryAfterSeconds,
            scope: 'provider_hour',
            provider,
            message: `Cota horária de uso/custo do provedor ${provider} excedida (${maxPerHour}/h). Aguarde ${hourRes.retryAfterSeconds}s.`,
        };
    }

    return { allowed: true, retryAfterSeconds: 0, scope: 'provider_minute', provider };
}

/**
 * Single-flight concurrent request deduplicator keyed by canonical cache key.
 */
export interface InFlightQuoteDeduplicator {
    run<T>(key: string, fn: () => Promise<T>): Promise<{ value: T; coalesced: boolean }>;
    pendingCount(): number;
    clear(): void;
}

export function createInFlightQuoteDeduplicator(): InFlightQuoteDeduplicator {
    const inFlight = new Map<string, Promise<unknown>>();

    return {
        async run<T>(key: string, fn: () => Promise<T>): Promise<{ value: T; coalesced: boolean }> {
            const existing = inFlight.get(key) as Promise<T> | undefined;
            if (existing) {
                const value = await existing;
                return { value, coalesced: true };
            }

            const promise = (async () => {
                try {
                    return await fn();
                } finally {
                    inFlight.delete(key);
                }
            })();

            inFlight.set(key, promise);
            const value = await promise;
            return { value, coalesced: false };
        },
        pendingCount(): number {
            return inFlight.size;
        },
        clear(): void {
            inFlight.clear();
        },
    };
}

export const defaultInFlightQuoteDeduplicator: InFlightQuoteDeduplicator = createInFlightQuoteDeduplicator();

/** Resets local rate-limit windows and in-flight coalescing map (for deterministic unit tests). */
export function resetQuoteProtectionStateForTests(): void {
    localWindowStore.clear();
    defaultInFlightQuoteDeduplicator.clear();
}
