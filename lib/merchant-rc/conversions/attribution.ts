export const ATTRIBUTION_FIELDS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'] as const;
export const ATTRIBUTION_CONSENT_COOKIE = 'gs-merchant-consent-ref';
export const ATTRIBUTION_CONSENT_REF = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

type CampaignField = typeof ATTRIBUTION_FIELDS[number];
type Campaign = Partial<Record<CampaignField, string>>;

export interface CheckoutAttribution extends Campaign {
    ga4_client_id: string;
    session_id?: number;
}

export function campaignValue(value: unknown): string | undefined {
    return typeof value === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(value) && !/\d{8,}/.test(value.replace(/[-_]/g, ''))
        ? value : undefined;
}

export function readCampaign(get: (key: CampaignField) => unknown): Campaign {
    const campaign: Campaign = {};
    for (const field of ATTRIBUTION_FIELDS) {
        const value = campaignValue(get(field));
        if (value) campaign[field] = value;
    }
    return campaign;
}

export function parseCheckoutAttribution(value: unknown): CheckoutAttribution | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const raw = value as Record<string, unknown>;
    if (typeof raw.ga4_client_id !== 'string' || !/^\d{1,20}\.\d{1,20}$/.test(raw.ga4_client_id)) return null;
    const sessionId = typeof raw.session_id === 'number' && Number.isSafeInteger(raw.session_id)
        && raw.session_id > 0 && raw.session_id <= 9_999_999_999 ? raw.session_id : undefined;
    return {
        ga4_client_id: raw.ga4_client_id,
        ...(sessionId === undefined ? {} : { session_id: sessionId }),
        ...readCampaign(field => raw[field]),
    };
}
