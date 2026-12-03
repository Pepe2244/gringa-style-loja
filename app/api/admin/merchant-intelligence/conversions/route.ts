import type { NextRequest } from 'next/server';
import { createSupabaseAdminClient } from '@/lib/supabase-admin';
import { resolveMerchantRcFlags } from '@/lib/merchant-rc/flags';
import { processConversionOutbox, readConfirmedRevenue } from '@/lib/merchant-rc/conversions/service';
import { guardIntelligenceRequest, jsonFail, jsonOk } from '../shared';
import { isSameOrigin } from '../validation';

export const dynamic = 'force-dynamic';

const ORDER_CODE = /^GS-[A-Z0-9]+-[A-Z0-9]+$/;
const MAX_PAGE_SIZE = 50;

async function guard() {
    const blocked = await guardIntelligenceRequest();
    if (blocked) return blocked;
    if (!resolveMerchantRcFlags().conversions) {
        return jsonFail('Vendas e conversões estão desativadas.', 503, 'beta_disabled');
    }
    return null;
}

function validDate(value: string): boolean {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const time = Date.parse(value);
    return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

export async function GET(request: NextRequest) {
    const blocked = await guard();
    if (blocked) return blocked;
    const params = request.nextUrl.searchParams;
    const page = Number(params.get('page') ?? 1);
    const pageSize = Number(params.get('pageSize') ?? 20);
    const start = params.get('start');
    const end = params.get('end');
    const orderCode = params.get('orderCode');
    if (!Number.isSafeInteger(page) || page < 1 || page > 1000 || !Number.isSafeInteger(pageSize)
        || pageSize < 1 || pageSize > MAX_PAGE_SIZE || (orderCode && (orderCode.length > 64 || !ORDER_CODE.test(orderCode)))
        || ((start !== null || end !== null) && (!start || !end || !validDate(start) || !validDate(end)
            || end < start || Date.parse(end) - Date.parse(start) > 365 * 86_400_000))) {
        return jsonFail('Filtros de vendas inválidos.', 400, 'invalid_input');
    }

    try {
        const client = createSupabaseAdminClient();
        let query = client.from('pedidos').select(`codigo_pedido, created_at, total, status_pagamento,
            merchant_conversion_outbox(confirmed_at,cancelled_at,transaction_id,status,attempts,last_error,
            validated_at,sent_at,transport_accepted_at,observed_at)`, { count: 'exact' }).not('codigo_pedido', 'is', null);
        if (orderCode) query = query.eq('codigo_pedido', orderCode);
        const offset = (page - 1) * pageSize;
        const [{ data, count, error }, summary] = await Promise.all([
            query.order('id', { ascending: false }).range(offset, offset + pageSize - 1),
            start && end ? readConfirmedRevenue(client, start, end) : Promise.resolve(null),
        ]);
        if (error) throw error;
        const items = (data ?? []).map(row => {
            const link = row.merchant_conversion_outbox;
            const outbox = Array.isArray(link) ? link[0] : link;
            return {
                orderCode: row.codigo_pedido,
                createdAt: row.created_at,
                amount: row.total,
                paymentStatus: row.status_pagamento,
                confirmedAt: outbox?.confirmed_at ?? null,
                cancelledAt: outbox?.cancelled_at ?? null,
                transactionId: outbox?.transaction_id ?? null,
                status: outbox?.status ?? 'unconfirmed',
                attempts: outbox?.attempts ?? 0,
                lastError: outbox?.last_error ?? null,
                validatedAt: outbox?.validated_at ?? null,
                sentAt: outbox?.sent_at ?? null,
                transportAcceptedAt: outbox?.transport_accepted_at ?? null,
                observedAt: outbox?.observed_at ?? null,
            };
        });
        return jsonOk({ items, total: count, page, pageSize, summary, purchaseSendEnabled: resolveMerchantRcFlags().purchaseSend });
    } catch {
        return jsonFail('Dados de vendas indisponíveis.', 503, 'internal');
    }
}

export async function POST(request: NextRequest) {
    const blocked = await guard();
    if (blocked) return blocked;
    if (!isSameOrigin(request.headers.get('origin'), request.headers.get('host'))) {
        return jsonFail('Origem da requisição não permitida.', 403, 'unauthorized');
    }

    const body: unknown = await request.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body) || !('action' in body)) {
        return jsonFail('Ação inválida.', 400, 'invalid_input');
    }
    const orderCode = 'orderCode' in body ? body.orderCode : undefined;
    if (typeof orderCode !== 'string' || orderCode.length > 64 || !ORDER_CODE.test(orderCode)) {
        return jsonFail('Informe um código de pedido válido.', 400, 'invalid_input');
    }

    try {
        if (body.action === 'process') {
            return jsonOk(await processConversionOutbox({ orderCode, dryRun: !('dryRun' in body && body.dryRun === false) }));
        }
        const decision = 'decision' in body ? body.decision : null;
        const action = body.action === 'reconcile' ? decision : body.action;
        if (action !== 'confirm' && action !== 'cancel' && action !== 'observe' && action !== 'resolve_unverified') {
            return jsonFail('Ação inválida.', 400, 'invalid_input');
        }
        const amount = 'paidAmount' in body ? body.paidAmount : null;
        if (action === 'confirm' && (!('paymentVerified' in body) || body.paymentVerified !== true
            || typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0 || amount > 99_999_999.99
            || Number(amount.toFixed(2)) !== amount)) {
            return jsonFail('Confirme a verificação comercial e informe o valor recebido em BRL.', 400, 'invalid_input');
        }
        const client = createSupabaseAdminClient();
        const { data, error } = await client.rpc('merchant_conversion_admin', {
            p_code: orderCode,
            p_action: action,
            p_paid_amount: action === 'confirm' ? amount : null,
        });
        if (error?.code === 'P0002') return jsonFail('Pedido ou conversão indisponível para esta ação.', 404, 'not_found');
        if (error?.code === '22023') return jsonFail('O valor recebido precisa coincidir com o valor registrado.', 400, 'invalid_input');
        if (error?.code === '55000') return jsonFail('O estado atual do pedido ou da conversão impede a ação.', 409, 'invalid_input');
        if (error) throw error;
        return jsonOk(data);
    } catch {
        return jsonFail('Falha ao executar ação de conversão.', 503, 'internal');
    }
}
