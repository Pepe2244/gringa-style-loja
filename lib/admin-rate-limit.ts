import { Ratelimit } from '@upstash/ratelimit';
import { Redis } from '@upstash/redis/cloudflare';
import type { AdminEnv } from './admin-session-core.ts';

const MAX_LOGIN_ATTEMPTS = 5;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const localLoginAttempts = new Map<string, { count: number; resetTime: number }>();

let cachedLimiterKey = '';
let distributedAdminLimiter: Ratelimit | null = null;

function getDistributedAdminLimiter(env: AdminEnv): Ratelimit | null {
  const url = env.UPSTASH_REDIS_REST_URL?.trim();
  const token = env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (!url || !token) return null;

  const key = `${url}::${token.length}`;
  if (distributedAdminLimiter && cachedLimiterKey === key) {
    return distributedAdminLimiter;
  }

  const redis = new Redis({ url, token });
  distributedAdminLimiter = new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(MAX_LOGIN_ATTEMPTS, '15 m'),
    prefix: 'gringa-style:admin-login',
  });
  cachedLimiterKey = key;
  return distributedAdminLimiter;
}

function cleanupExpiredLocalAttempts(now: number) {
  for (const [key, entry] of localLoginAttempts.entries()) {
    if (now > entry.resetTime) {
      localLoginAttempts.delete(key);
    }
  }
}

export function extractClientIP(headerGetter: (name: string) => string | null): string {
  const cfIP = headerGetter('cf-connecting-ip')?.trim();
  if (cfIP) return cfIP;

  const realIP = headerGetter('x-real-ip')?.trim();
  if (realIP) return realIP;

  const forwarded = headerGetter('x-forwarded-for');
  if (forwarded) {
    const parts = forwarded
      .split(',')
      .map((ip) => ip.trim())
      .filter(Boolean);
    if (parts.length > 0) return parts[parts.length - 1];
  }

  return 'unknown';
}

export async function checkAdminLoginRateLimit(
  ip: string,
  env: AdminEnv = typeof process !== 'undefined' ? process.env : {},
  now: number = Date.now()
): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  const limiter = getDistributedAdminLimiter(env);
  if (limiter) {
    try {
      const { success, reset } = await limiter.limit(`admin_login:${ip}`);
      if (!success) {
        const remaining = Math.max(1, Math.ceil((reset - now) / 1000));
        return { allowed: false, retryAfterSeconds: remaining };
      }
      return { allowed: true, retryAfterSeconds: 0 };
    } catch (err) {
      console.warn('[RateLimit] Upstash indisponível no login admin; usando fallback local:', err);
    }
  }

  if (localLoginAttempts.size > 1000) {
    cleanupExpiredLocalAttempts(now);
  }

  const entry = localLoginAttempts.get(ip);
  if (!entry || now > entry.resetTime) {
    localLoginAttempts.set(ip, { count: 1, resetTime: now + LOGIN_WINDOW_MS });
    return { allowed: true, retryAfterSeconds: 0 };
  }
  if (entry.count >= MAX_LOGIN_ATTEMPTS) {
    const remaining = Math.max(1, Math.ceil((entry.resetTime - now) / 1000));
    return { allowed: false, retryAfterSeconds: remaining };
  }
  entry.count += 1;
  return { allowed: true, retryAfterSeconds: 0 };
}

export function clearLocalAdminLoginAttempts(ip: string): void {
  localLoginAttempts.delete(ip);
}

export function resetAllLocalAdminLoginAttempts(): void {
  localLoginAttempts.clear();
}
