import { parseCheckoutAttribution, readCampaign, type CheckoutAttribution } from '../lib/merchant-rc/conversions/attribution.ts';

const CAMPAIGN_STORAGE_KEY = 'gs-merchant-attribution';
let identity: { ga4_client_id?: string; session_id?: number } = {};

export function hasAnalyticsConsent(): boolean {
    return typeof document !== 'undefined' && document.cookie.split(';').some(cookie => cookie.trim() === 'cookie-consent=true');
}

export function refreshAnalyticsAttribution(measurementId: string): void {
    if (!hasAnalyticsConsent()) return;
    try {
        const query = new URLSearchParams(window.location.search);
        const campaign = readCampaign(key => query.get(key));
        if (Object.keys(campaign).length) sessionStorage.setItem(CAMPAIGN_STORAGE_KEY, JSON.stringify(campaign));
    } catch {
        // Checkout remains available when the browser disables optional storage.
    }
    window.gtag?.('get', measurementId, 'client_id', (id: unknown) => {
        if (hasAnalyticsConsent() && typeof id === 'string') identity.ga4_client_id = id;
    });
    window.gtag?.('get', measurementId, 'session_id', (id: unknown) => {
        if (hasAnalyticsConsent() && (typeof id === 'number' || (typeof id === 'string' && /^\d+$/.test(id)))) {
            identity.session_id = Number(id);
        }
    });
}

export function checkoutAnalyticsAttribution(): CheckoutAttribution | null {
    if (!hasAnalyticsConsent()) return null;
    let campaign: Record<string, unknown> = {};
    try {
        const saved = sessionStorage.getItem(CAMPAIGN_STORAGE_KEY);
        if (saved) campaign = JSON.parse(saved);
    } catch {
        // Atribuição de campanha é opcional.
    }
    return parseCheckoutAttribution({ ...campaign, ...identity });
}

export function clearAnalyticsAttribution(): void {
    identity = {};
    try {
        sessionStorage.removeItem(CAMPAIGN_STORAGE_KEY);
    } catch {
        // Optional storage may be blocked.
    }
}
