import type { InfinitePayPilotConfig, PilotMode } from './types.ts';

export const INFINITEPAY_DEFAULT_BASE_URL = 'https://api.checkout.infinitepay.io';

export function sanitizeInfinitePayHandle(raw: string | undefined | null): string | null {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim().replace(/^\$+/, '');
    if (!trimmed) return null;
    if (!/^[a-zA-Z0-9._-]{2,64}$/.test(trimmed)) return null;
    return trimmed;
}

export function isLocalPilotHost(hostHeader: string | null | undefined): boolean {
    if (typeof hostHeader !== 'string') return false;
    const normalized = hostHeader.trim().toLowerCase();
    if (!normalized) return false;

    if (/^localhost(?::\d{1,5})?$/.test(normalized)) return true;
    if (/^127\.0\.0\.1(?::\d{1,5})?$/.test(normalized)) return true;
    if (/^\[::1\](?::\d{1,5})?$/.test(normalized)) return true;
    return false;
}

export function resolveInfinitePayPilotConfig(
    env: Record<string, string | undefined> = typeof process !== 'undefined' ? process.env : {}
): InfinitePayPilotConfig {
    const isProduction = env.NODE_ENV === 'production';
    const explicitlyDisabled = env.INFINITEPAY_PILOT_ENABLED?.trim().toLowerCase() === 'false';
    const enabled = !isProduction && !explicitlyDisabled;

    const mode: PilotMode =
        env.INFINITEPAY_PILOT_MODE?.trim().toLowerCase() === 'live' ? 'live' : 'mock';

    const handle =
        sanitizeInfinitePayHandle(env.INFINITEPAY_HANDLE) ??
        (mode === 'mock' ? 'piloto_mock' : null);

    const apiKey = env.INFINITEPAY_API_KEY?.trim() || null;
    const baseUrl = (env.INFINITEPAY_API_BASE_URL?.trim() || INFINITEPAY_DEFAULT_BASE_URL).replace(
        /\/+$/,
        ''
    );

    return {
        enabled,
        mode,
        handle,
        apiKey,
        baseUrl,
    };
}

export interface InfinitePayStoreCheckoutConfig {
    enabled: boolean;
    canConfirmPayments: boolean;
    flagEnabled: boolean;
    handle: string | null;
    apiKey: string | null;
    baseUrl: string;
    webhookUrl: string | null;
}

function isLocalOrLoopbackHostname(hostname: string): boolean {
    const normalized = hostname.trim().toLowerCase();
    return (
        normalized === 'localhost' ||
        normalized === '127.0.0.1' ||
        normalized === '::1' ||
        normalized === '[::1]' ||
        normalized === '0.0.0.0' ||
        normalized.endsWith('.localhost')
    );
}

function sanitizeOptionalWebhookUrl(raw: string | undefined | null): string | null {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== 'https:') return null;
        if (isLocalOrLoopbackHostname(parsed.hostname)) return null;
        return parsed.toString();
    } catch {
        return null;
    }
}

export function resolveInfinitePayStoreConfig(
    env: Record<string, string | undefined> = typeof process !== 'undefined' ? process.env : {}
): InfinitePayStoreCheckoutConfig {
    const flagEnabled = env.INFINITEPAY_CHECKOUT_ENABLED?.trim().toLowerCase() === 'true';
    const handle = sanitizeInfinitePayHandle(env.INFINITEPAY_HANDLE);
    const apiKey = env.INFINITEPAY_API_KEY?.trim() || null;
    const baseUrl = (env.INFINITEPAY_API_BASE_URL?.trim() || INFINITEPAY_DEFAULT_BASE_URL).replace(
        /\/+$/,
        ''
    );
    const webhookUrl = sanitizeOptionalWebhookUrl(env.INFINITEPAY_WEBHOOK_URL);
    const canConfirmPayments = Boolean(handle || apiKey);

    return {
        enabled: flagEnabled && Boolean(apiKey) && Boolean(webhookUrl),
        canConfirmPayments,
        flagEnabled,
        handle,
        apiKey,
        baseUrl,
        webhookUrl,
    };
}
