/**
 * Merchant 3.0 Beta — Agente 3 (Shipping Intelligence): Cache de cotações de frete.
 * Puro, compatível com Cloudflare Workers, sem PII.
 * Fallback estimado é SEMPRE marcado como source='estimated_fallback' e isOfficialQuote=false.
 */
import { buildShippingQuoteCacheKey } from './cache-key.ts';
import type { ShippingQuoteCacheKeyInput } from '../types.ts';
import {
    ShippingQuoteRateLimitError,
    type InFlightQuoteDeduplicator,
    type QuoteRateLimitDecision,
} from './quote-protection.ts';
import type {
    CachedQuoteEntry,
    NormalizedQuoteOption,
    ProviderQuoteRequest,
    QuoteCacheInvalidation,
    QuoteCacheStatus,
    QuoteCacheStorage,
    QuoteCacheTtlConfig,
    ShippingProviderAdapter,
} from './types.ts';

export const DEFAULT_QUOTE_CACHE_TTL: QuoteCacheTtlConfig = {
    successSeconds: 1800,
    emptySeconds: 300,
    failureSeconds: 120,
    authFailureSeconds: 600,
};

export function createMemoryQuoteCacheStorage(): QuoteCacheStorage {
    const store = new Map<string, CachedQuoteEntry>();

    return {
        async get(key: string): Promise<CachedQuoteEntry | null> {
            return store.get(key) ?? null;
        },
        async put(entry: CachedQuoteEntry): Promise<void> {
            store.set(entry.key, entry);
        },
        async invalidate(selector: QuoteCacheInvalidation): Promise<number> {
            const hasKey = selector.key !== undefined;
            const hasProvider = selector.provider !== undefined;
            const hasConfigVersionNot = selector.configVersionNot !== undefined;
            const hasExpiredBefore = selector.expiredBefore !== undefined;

            if (!hasKey && !hasProvider && !hasConfigVersionNot && !hasExpiredBefore) {
                return 0;
            }

            const expiredBeforeMs = hasExpiredBefore ? Date.parse(selector.expiredBefore!) : Number.NaN;
            let removed = 0;

            for (const [key, entry] of store.entries()) {
                if (hasKey && entry.key !== selector.key) continue;
                if (hasProvider && entry.provider !== selector.provider) continue;
                if (hasConfigVersionNot && entry.configVersion === selector.configVersionNot) continue;
                if (hasExpiredBefore) {
                    const entryExpiresMs = Date.parse(entry.expiresAt);
                    if (!Number.isFinite(expiredBeforeMs) || !Number.isFinite(entryExpiresMs)) continue;
                    if (entryExpiresMs >= expiredBeforeMs) continue;
                }
                store.delete(key);
                removed += 1;
            }

            return removed;
        },
    };
}

export function isCachedQuoteValid(
    entry: CachedQuoteEntry,
    expectedConfigVersion: string,
    nowIso: string
): boolean {
    if (entry.configVersion !== expectedConfigVersion) {
        return false;
    }
    const nowMs = Date.parse(nowIso);
    const expiresMs = Date.parse(entry.expiresAt);
    if (!Number.isFinite(nowMs) || !Number.isFinite(expiresMs)) {
        return false;
    }
    return nowMs < expiresMs;
}

export async function getOrFetchShippingQuote(params: {
    keyInput: ShippingQuoteCacheKeyInput;
    request: ProviderQuoteRequest;
    adapter: ShippingProviderAdapter;
    storage: QuoteCacheStorage;
    ttlConfig?: QuoteCacheTtlConfig;
    nowIso?: string;
    fallbackOptions?: NormalizedQuoteOption[];
    /** F06: Single-flight deduplicator to coalesce concurrent cache misses for the same key. */
    inFlight?: InFlightQuoteDeduplicator;
    /** F06: Provider budget/rate-limit gate executed ONLY on cache miss right before external call. */
    beforeProviderFetch?: () => Promise<QuoteRateLimitDecision>;
}): Promise<{ entry: CachedQuoteEntry; cacheHit: boolean; coalesced?: boolean; isOfficialQuote: boolean }> {
    const nowIso = params.nowIso ?? new Date().toISOString();
    const nowMs = Date.parse(nowIso);
    const ttl = params.ttlConfig ?? DEFAULT_QUOTE_CACHE_TTL;
    const key = buildShippingQuoteCacheKey(params.keyInput);

    const existing = await params.storage.get(key);
    if (existing && isCachedQuoteValid(existing, params.keyInput.configVersion, nowIso)) {
        const isOfficialQuote =
            existing.status === 'ok' &&
            existing.source === 'calculated_provider' &&
            existing.options.length > 0;
        return { entry: existing, cacheHit: true, coalesced: false, isOfficialQuote };
    }

    const executeFetch = async (): Promise<{ entry: CachedQuoteEntry; cacheHit: boolean; isOfficialQuote: boolean }> => {
        // Re-check storage inside single-flight leader in case a concurrent flight just populated cache
        const rechecked = await params.storage.get(key);
        if (rechecked && isCachedQuoteValid(rechecked, params.keyInput.configVersion, nowIso)) {
            const isOfficialQuote =
                rechecked.status === 'ok' &&
                rechecked.source === 'calculated_provider' &&
                rechecked.options.length > 0;
            return { entry: rechecked, cacheHit: true, isOfficialQuote };
        }

        if (params.beforeProviderFetch) {
            const decision = await params.beforeProviderFetch();
            if (!decision.allowed) {
                throw new ShippingQuoteRateLimitError(decision);
            }
        }

        const result = await params.adapter.quote(params.request);

        if (result.ok) {
            const entry: CachedQuoteEntry = {
                key,
                provider: result.provider,
                status: 'ok',
                source: 'calculated_provider',
                options: result.options,
                failureKind: null,
                configVersion: params.keyInput.configVersion,
                fetchedAt: nowIso,
                expiresAt: new Date(nowMs + ttl.successSeconds * 1000).toISOString(),
            };
            await params.storage.put(entry);
            return {
                entry,
                cacheHit: false,
                isOfficialQuote: entry.options.length > 0,
            };
        }

        const status: QuoteCacheStatus = result.kind === 'empty_options' ? 'empty' : 'failure';
        const ttlSeconds =
            result.kind === 'empty_options'
                ? ttl.emptySeconds
                : result.kind === 'auth'
                  ? ttl.authFailureSeconds
                  : ttl.failureSeconds;

        const fallbackOptions =
            Array.isArray(params.fallbackOptions) && params.fallbackOptions.length > 0
                ? [...params.fallbackOptions]
                : [];

        // Fallback estimado NUNCA é promovido a cotação oficial calculada
        const entry: CachedQuoteEntry = {
            key,
            provider: result.provider,
            status,
            source: 'estimated_fallback',
            options: fallbackOptions,
            failureKind: result.kind,
            configVersion: params.keyInput.configVersion,
            fetchedAt: nowIso,
            expiresAt: new Date(nowMs + ttlSeconds * 1000).toISOString(),
        };

        await params.storage.put(entry);
        return {
            entry,
            cacheHit: false,
            isOfficialQuote: false,
        };
    };

    if (params.inFlight) {
        const { value, coalesced } = await params.inFlight.run(key, executeFetch);
        return { ...value, coalesced };
    }

    const value = await executeFetch();
    return { ...value, coalesced: false };
}
