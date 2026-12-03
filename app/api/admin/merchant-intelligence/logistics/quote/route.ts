import type { NextRequest } from 'next/server';
import { extractClientIP } from '@/lib/admin-rate-limit';
import { createSupabaseAdminClient } from '@/lib/supabase-admin';
import {
    invalidateAdminShippingQuoteCache,
    requestAdminShippingQuote,
    ShippingQuoteRateLimitError,
    ShippingQuoteValidationError,
} from '@/lib/merchant-intelligence/service';
import { checkAdminQuoteRouteRateLimit } from '@/lib/merchant-intelligence/shipping';
import { failFromError, guardIntelligenceRequest, jsonFail, jsonOk } from '../../shared';
import {
    isSameOrigin,
    parseCacheInvalidationBody,
    parseShippingQuoteRequestBody,
} from '../../validation';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
    const blocked = await guardIntelligenceRequest();
    if (blocked) return blocked;

    if (!isSameOrigin(request.headers.get('origin'), request.headers.get('host'))) {
        return jsonFail('Origem da requisição não permitida.', 403, 'unauthorized');
    }

    // F06: Admin route rate limiting (reuses extractClientIP + Upstash/local sliding window)
    const clientIp = extractClientIP((name) => request.headers.get(name));
    const routeLimit = await checkAdminQuoteRouteRateLimit(clientIp, process.env);
    if (!routeLimit.allowed) {
        return jsonFail(
            routeLimit.message || 'Limite de requisições de cotação excedido.',
            429,
            'rate_limited',
            { 'Retry-After': String(routeLimit.retryAfterSeconds) }
        );
    }

    let body: unknown;
    try {
        body = await request.json();
    } catch {
        return jsonFail('Corpo JSON inválido.', 400, 'invalid_input');
    }

    const action =
        body && typeof body === 'object' && !Array.isArray(body)
            ? (body as Record<string, unknown>).action
            : undefined;

    try {
        const client = createSupabaseAdminClient();

        if (action === 'invalidate') {
            const parsed = parseCacheInvalidationBody(body);
            if (!parsed.ok) {
                return jsonFail(parsed.error, 400, 'invalid_input');
            }
            const result = await invalidateAdminShippingQuoteCache(client, {
                provider: parsed.value.provider,
                expiredOnly: parsed.value.expiredOnly,
            });
            return jsonOk(result);
        }

        const parsed = parseShippingQuoteRequestBody(body);
        if (!parsed.ok) {
            return jsonFail(parsed.error, 400, 'invalid_input');
        }
        const result = await requestAdminShippingQuote(client, parsed.value);
        return jsonOk(result);
    } catch (error) {
        if (error instanceof ShippingQuoteRateLimitError) {
            return jsonFail(error.message, 429, 'rate_limited', {
                'Retry-After': String(error.retryAfterSeconds),
            });
        }
        if (error instanceof ShippingQuoteValidationError) {
            return jsonFail(error.message, error.status, error.code);
        }
        return failFromError(error, 'Erro ao processar cotação ou invalidação de cache de frete.');
    }
}
