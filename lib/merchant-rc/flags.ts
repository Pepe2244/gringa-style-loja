export const MERCHANT_RC_FLAGS = {
    enabled: 'MERCHANT_3_RC_ENABLED',
    stable: 'MERCHANT_3_STABLE_ENABLED',
    merchantReports: 'MERCHANT_3_RC_MERCHANT_REPORTS_ENABLED',
    searchConsole: 'MERCHANT_3_RC_SEARCH_CONSOLE_ENABLED',
    ga4Data: 'MERCHANT_3_RC_GA4_DATA_ENABLED',
    conversions: 'MERCHANT_3_RC_CONVERSIONS_ENABLED',
    purchaseSend: 'MERCHANT_3_RC_GA4_PURCHASE_SEND_ENABLED',
    automation: 'MERCHANT_3_RC_AUTOMATION_ENABLED',
    cron: 'MERCHANT_3_RC_CRON_ENABLED',
    canonicalLogistics: 'MERCHANT_3_RC_CANONICAL_LOGISTICS_ENABLED',
    publicLogistics: 'MERCHANT_3_RC_PUBLIC_LOGISTICS_ENABLED',
    shippingCache: 'MERCHANT_3_RC_SHIPPING_CACHE_ENABLED',
} as const;

export function resolveMerchantRcFlags(env: Record<string, string | undefined> = process.env) {
    const on = (name: keyof typeof MERCHANT_RC_FLAGS) => env[MERCHANT_RC_FLAGS[name]] === 'true';
    const enabled = !env.MERCHANT_3_RC_KILL_SWITCH && (on('enabled') || on('stable'));
    const stable = enabled && on('stable');
    const conversions = enabled && on('conversions');
    const automation = enabled && on('automation');
    const canonicalLogistics = enabled && on('canonicalLogistics');
    return {
        enabled,
        stable,
        merchantReports: enabled && on('merchantReports'),
        searchConsole: enabled && on('searchConsole'),
        ga4Data: enabled && on('ga4Data'),
        conversions,
        purchaseSend: stable && conversions && on('purchaseSend'),
        automation,
        cron: stable && automation && on('cron'),
        canonicalLogistics,
        publicLogistics: stable && canonicalLogistics && on('publicLogistics'),
        shippingCache: canonicalLogistics && on('shippingCache'),
    };
}
