export interface ConversionClaim {
    orderId: string;
    transactionId: string;
    confirmedAt: string;
    amount: number;
    shipping: number;
    items: unknown;
    clientId: string | null;
    sessionId: number | null;
    fence: number;
    attempts: number;
}

type ConversionState = 'validated' | 'sent' | 'accepted_transport' | 'failure' | 'unknown' | 'dead_letter' | 'ineligible';
type ConversionError = 'invalid_payload' | 'attribution_unavailable' | 'validation_unavailable' | 'validation_rejected'
    | 'transport_rejected' | 'transport_ambiguous' | 'outside_window';

export interface MeasurementConfig {
    measurementId: string;
    apiSecret: string;
}

export interface ConversionRepository {
    claim(orderCode: string | undefined, dryRun: boolean): Promise<ConversionClaim | { eligible: true } | null>;
    advance(claim: ConversionClaim, state: ConversionState, error?: ConversionError): Promise<boolean>;
}

interface PurchaseItem {
    item_id: string;
    price: number;
    quantity: number;
}

export function purchasePayload(claim: ConversionClaim, now: number) {
    if (!claim.clientId || !/^\d{1,20}\.\d{1,20}$/.test(claim.clientId)) {
        return { error: 'attribution_unavailable' } as const;
    }
    const paymentDate = Date.parse(claim.confirmedAt);
    if (!Number.isFinite(paymentDate) || paymentDate > now || now - paymentDate >= 72 * 60 * 60 * 1000) {
        return { error: 'outside_window' } as const;
    }
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(claim.transactionId)
        || !Array.isArray(claim.items) || claim.items.length < 1 || claim.items.length > 100) {
        return { error: 'invalid_payload' } as const;
    }

    const shipping = currencyCents(claim.shipping);
    const amount = currencyCents(claim.amount);
    if (shipping === null || amount === null || amount <= 0 || shipping > amount) {
        return { error: 'invalid_payload' } as const;
    }

    const discountedTotal = amount - shipping;
    const lines: Array<{ id: string; quantity: number; gross: bigint }> = [];
    let gross = 0n;
    for (const item of claim.items) {
        if (!item || typeof item !== 'object') return { error: 'invalid_payload' } as const;
        const id = typeof item.item_id === 'number' ? String(item.item_id) : item.item_id;
        const cents = currencyCents(item.price);
        if (typeof id !== 'string' || !/^[1-9]\d{0,18}$/.test(id) || cents === null
            || !Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > 10000) {
            return { error: 'invalid_payload' } as const;
        }
        const lineGross = BigInt(cents) * BigInt(item.quantity);
        gross += lineGross;
        lines.push({ id, quantity: item.quantity, gross: lineGross });
    }
    if (BigInt(discountedTotal) > gross) return { error: 'invalid_payload' } as const;

    // Allocate the net total in integer cents. Splitting quantities preserves exact rounding per event.
    const items: PurchaseItem[] = [];
    let cumulativeGross = 0n;
    let allocated = 0;
    for (const line of lines) {
        cumulativeGross += line.gross;
        const cumulativeNet = gross === 0n ? 0 : Number(BigInt(discountedTotal) * cumulativeGross / gross);
        const lineNet = cumulativeNet - allocated;
        allocated = cumulativeNet;
        const unit = Math.floor(lineNet / line.quantity);
        const remainder = lineNet % line.quantity;
        items.push({ item_id: line.id, quantity: line.quantity - remainder, price: unit / 100 });
        if (remainder) items.push({ item_id: line.id, quantity: remainder, price: (unit + 1) / 100 });
    }

    const sessionStart = (claim.sessionId ?? 0) * 1000;
    const sessionIsRecent = claim.sessionId !== null && Number.isSafeInteger(claim.sessionId)
        && sessionStart > 0 && sessionStart <= paymentDate && now - sessionStart < 24 * 60 * 60 * 1000;
    return {
        body: {
            client_id: claim.clientId,
            timestamp_micros: paymentDate * 1000,
            consent: { ad_user_data: 'DENIED', ad_personalization: 'DENIED' },
            events: [{
                name: 'purchase',
                params: {
                    transaction_id: claim.transactionId,
                    currency: 'BRL',
                    value: discountedTotal / 100,
                    shipping: shipping / 100,
                    items,
                    ...(sessionIsRecent ? { session_id: claim.sessionId } : {}),
                },
            }],
        },
    } as const;
}

function currencyCents(value: unknown): number | null {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 99_999_999.99) return null;
    return Math.round(value * 100);
}

function endpoint(config: MeasurementConfig, validation: boolean): URL {
    const url = new URL(validation ? '/debug/mp/collect' : '/mp/collect', 'https://www.google-analytics.com');
    url.searchParams.set('measurement_id', config.measurementId);
    url.searchParams.set('api_secret', config.apiSecret);
    return url;
}

export function validMeasurementConfig(config?: MeasurementConfig): config is MeasurementConfig {
    return !!config && /^G-[A-Z0-9]{4,20}$/.test(config.measurementId) && /^[A-Za-z0-9_-]{8,128}$/.test(config.apiSecret);
}

export async function processPurchase(
    repository: ConversionRepository,
    options: { config?: MeasurementConfig; orderCode?: string; dryRun: boolean; fetcher?: typeof fetch; now?: () => number }
) {
    if (!options.dryRun && !validMeasurementConfig(options.config)) return { status: 'integration_unavailable' } as const;
    const claim = await repository.claim(options.orderCode, options.dryRun);
    if (!claim) return { status: 'empty' } as const;
    if ('eligible' in claim) return { status: 'eligible' } as const;
    if (options.dryRun || !options.config) return { status: 'integration_unavailable' } as const;

    const result = purchasePayload(claim, (options.now ?? Date.now)());
    const advance = async (state: ConversionState, error?: ConversionError) => {
        const updated = await repository.advance(claim, state, error);
        return { status: updated ? state : 'lease_lost' as const };
    };
    if ('error' in result) {
        return advance(result.error === 'attribution_unavailable' ? 'ineligible' : 'dead_letter', result.error);
    }

    const config = options.config;
    const fetcher = options.fetcher ?? fetch;
    const request = (validation: boolean) => fetcher(endpoint(config, validation), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
        body: JSON.stringify(validation ? { ...result.body, validation_behavior: 'ENFORCE_RECOMMENDATIONS' } : result.body),
    });

    if (!(await repository.advance(claim, 'validated'))) return { status: 'lease_lost' } as const;

    try {
        const response = await request(true);
        if (!response.ok) {
            if (response.status === 429 || response.status >= 500) {
                return advance(claim.attempts >= 5 ? 'dead_letter' : 'failure', 'validation_unavailable');
            }
            return advance('dead_letter', 'validation_rejected');
        }
        const json: unknown = await response.json();
        if (!json || typeof json !== 'object' || !('validationMessages' in json) || !Array.isArray(json.validationMessages)) {
            return advance(claim.attempts >= 5 ? 'dead_letter' : 'failure', 'validation_unavailable');
        }
        if (json.validationMessages.length) return advance('dead_letter', 'validation_rejected');
    } catch {
        return advance(claim.attempts >= 5 ? 'dead_letter' : 'failure', 'validation_unavailable');
    }

    if (!(await repository.advance(claim, 'sent'))) {
        return { status: 'lease_lost' } as const;
    }

    let response: Response;
    try {
        response = await request(false);
    } catch {
        return advance('unknown', 'transport_ambiguous');
    }
    if (response.ok) return advance('accepted_transport');
    if (response.status === 429 || response.status >= 500) return advance('unknown', 'transport_ambiguous');
    return advance('dead_letter', 'transport_rejected');
}
