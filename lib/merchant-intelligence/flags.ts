/**
 * Merchant 3.0 Beta — Feature Flags (fail-closed, Workers-safe).
 * Allows disabling the entire Beta module without affecting Alpha.4.1.
 */

export interface Merchant3BetaFlags {
    /** Enables Merchant Intelligence Center (Beta) endpoints and UI. Default: false (fail-closed). */
    intelligenceEnabled: boolean;
    /** Enables persisted shipping quote cache reads/writes. Requires intelligenceEnabled. */
    shippingQuoteCacheEnabled: boolean;
    /** Absolute guardrail: external Merchant API writes remain locked in Beta. */
    writeLocked: true;
    /** Absolute guardrail: automatic cron remains disabled in Beta. */
    cronEnabled: false;
    /** Absolute guardrail: generative AI remains disabled in Beta (reserved for 3.1). */
    aiEnabled: false;
}

function isTruthyFlag(raw: string | undefined): boolean {
    if (!raw) return false;
    const normalized = raw.trim().toLowerCase();
    return normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on';
}

export function resolveMerchant3BetaFlags(
    env: Record<string, string | undefined> = typeof process !== 'undefined' ? process.env : {}
): Merchant3BetaFlags {
    const intelligenceEnabled = isTruthyFlag(env.MERCHANT_3_BETA_ENABLED);
    const shippingQuoteCacheEnabled =
        intelligenceEnabled &&
        (env.MERCHANT_3_BETA_SHIPPING_CACHE_ENABLED === undefined
            ? true
            : isTruthyFlag(env.MERCHANT_3_BETA_SHIPPING_CACHE_ENABLED));

    return {
        intelligenceEnabled,
        shippingQuoteCacheEnabled,
        writeLocked: true,
        cronEnabled: false,
        aiEnabled: false,
    };
}
