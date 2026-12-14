import 'server-only';

import { siteConfig } from '@/lib/site-config';
import { parseShippingOptionPrice, type ShippingQuoteOption } from '@/lib/shipping-rates';
import type { LiveSuperFreteQuoteFetcher } from './shipping-validation';

const SUPERFRETE_CALCULATOR_URL = 'https://api.superfrete.com/api/v0/calculator';
const SUPERFRETE_USER_AGENT = `GringaStyle Loja 1.0 (${siteConfig.supportEmail})`;

export function createLiveSuperFreteQuoteFetcher(params: {
    token?: string | null;
    userAgent?: string;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
}): LiveSuperFreteQuoteFetcher {
    const token = params.token?.trim() || '';
    const userAgent = params.userAgent || SUPERFRETE_USER_AGENT;
    const timeoutMs = params.timeoutMs ?? 6000;
    const fetchFn = params.fetchImpl ?? fetch;

    return async ({ originCep, destinationCep, pkg }) => {
        if (!token) {
            throw new Error('SUPERFRETE_TOKEN não configurado para validação online.');
        }

        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

        try {
            const response = await fetchFn(SUPERFRETE_CALCULATOR_URL, {
                method: 'POST',
                headers: {
                    Accept: 'application/json',
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                    'User-Agent': userAgent,
                },
                signal: controller.signal,
                cache: 'no-store',
                body: JSON.stringify({
                    from: { postal_code: originCep },
                    to: { postal_code: destinationCep },
                    services: '1,2',
                    options: {
                        own_hand: false,
                        receipt: false,
                        insurance_value: 0,
                        use_insurance_value: false,
                    },
                    package: {
                        weight: pkg.weight_kg,
                        length: pkg.length_cm,
                        height: pkg.height_cm,
                        width: pkg.width_cm,
                    },
                }),
            });

            if (!response.ok) {
                throw new Error(`SuperFrete respondeu HTTP ${response.status}.`);
            }

            const data: unknown = await response.json();
            if (!Array.isArray(data)) {
                throw new Error('SuperFrete retornou resposta inválida.');
            }

            const validOptions = data
                .filter(
                    (option): option is ShippingQuoteOption =>
                        Boolean(option) &&
                        typeof option === 'object' &&
                        !(option as { has_error?: unknown }).has_error &&
                        parseShippingOptionPrice(option as { price?: unknown }) !== null
                )
                .map((option) => ({ ...option, is_estimate: false }));

            if (validOptions.length === 0) {
                throw new Error('SuperFrete não retornou opções válidas para o destino.');
            }

            return validOptions;
        } finally {
            clearTimeout(timeoutId);
        }
    };
}
