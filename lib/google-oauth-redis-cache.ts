import 'server-only';

import { Redis } from '@upstash/redis/cloudflare';
import {
    createInMemoryGoogleTokenCache,
    type GoogleAccessTokenCache,
    type GoogleAccessTokenCacheEntry,
} from '@/lib/google-auth';

let cachedRedisClient: Redis | null | undefined;

function getUpstashRedisClient(): Redis | null {
    if (cachedRedisClient !== undefined) return cachedRedisClient;
    const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
    const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
    if (!url || !token) {
        cachedRedisClient = null;
        return null;
    }
    cachedRedisClient = new Redis({ url, token });
    return cachedRedisClient;
}

export function getUpstashStatusSummary(): { configured: boolean } {
    return {
        configured: Boolean(process.env.UPSTASH_REDIS_REST_URL?.trim() && process.env.UPSTASH_REDIS_REST_TOKEN?.trim()),
    };
}

export function createScopedGoogleTokenCache(): GoogleAccessTokenCache {
    const memoryFallback = createInMemoryGoogleTokenCache();

    return {
        async get(key: string): Promise<GoogleAccessTokenCacheEntry | null> {
            const redis = getUpstashRedisClient();
            if (!redis) {
                return memoryFallback.get(key);
            }

            try {
                const raw = await redis.get<GoogleAccessTokenCacheEntry | string>(key);
                if (!raw) return null;
                const parsed =
                    typeof raw === 'string'
                        ? (JSON.parse(raw) as GoogleAccessTokenCacheEntry)
                        : raw;
                if (
                    !parsed ||
                    typeof parsed.accessToken !== 'string' ||
                    typeof parsed.expiresAtSeconds !== 'number' ||
                    parsed.scopeKey !== key
                ) {
                    return null;
                }
                return parsed;
            } catch (error) {
                console.warn('[GoogleAuth] Falha ao ler cache OAuth no Redis; usando fallback local.', error);
                return memoryFallback.get(key);
            }
        },
        async set(key: string, value: GoogleAccessTokenCacheEntry, ttlSeconds: number): Promise<void> {
            await memoryFallback.set(key, value, ttlSeconds);
            const redis = getUpstashRedisClient();
            if (!redis) return;

            try {
                await redis.set(key, value, { ex: Math.max(60, Math.floor(ttlSeconds)) });
            } catch (error) {
                console.warn('[GoogleAuth] Falha ao gravar cache OAuth no Redis.', error);
            }
        },
    };
}
