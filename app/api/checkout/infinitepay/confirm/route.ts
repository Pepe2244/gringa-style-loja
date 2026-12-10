import { NextResponse } from 'next/server';
import { createHttpInfinitePayClient } from '@/lib/infinitepay/client';
import { resolveInfinitePayStoreConfig } from '@/lib/infinitepay/config';
import {
    confirmStoreInfinitePayTransaction,
    StoreCheckoutError,
} from '@/lib/infinitepay/store-checkout';
import { createSupabaseStoreOrderRepository } from '@/lib/infinitepay/supabase-order-repo';
import { PilotCheckoutError } from '@/lib/infinitepay/types';

export const dynamic = 'force-dynamic';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' };

export async function POST(request: Request) {
    try {
        const config = resolveInfinitePayStoreConfig(process.env);
        if (!config.canConfirmPayments) {
            return NextResponse.json(
                { error: 'Confirmação InfinitePay não configurada no servidor.' },
                { status: 503, headers: NO_STORE_HEADERS }
            );
        }

        let body: unknown;
        try {
            body = await request.json();
        } catch {
            return NextResponse.json(
                { error: 'Corpo da requisição inválido.' },
                { status: 400, headers: NO_STORE_HEADERS }
            );
        }

        if (!body || typeof body !== 'object' || Array.isArray(body)) {
            return NextResponse.json(
                { error: 'Payload inválido.' },
                { status: 400, headers: NO_STORE_HEADERS }
            );
        }

        const input = body as Record<string, unknown>;
        const orderNsu = typeof input.order_nsu === 'string' ? input.order_nsu : '';
        const slug = typeof input.slug === 'string' ? input.slug : '';
        const transactionNsu =
            typeof input.transaction_nsu === 'string' ? input.transaction_nsu : '';
        const receiptUrl = typeof input.receipt_url === 'string' ? input.receipt_url : null;

        const client = createHttpInfinitePayClient({
            handle: config.handle,
            apiKey: config.apiKey,
            baseUrl: config.baseUrl,
        });
        const repository = createSupabaseStoreOrderRepository();

        const result = await confirmStoreInfinitePayTransaction({
            repository,
            client,
            config,
            orderNsu,
            slug,
            transactionNsu,
            receiptUrl,
            source: 'return',
        });

        return NextResponse.json(
            {
                settled: result.settled,
                alreadyPaid: result.alreadyPaid,
                duplicate: result.duplicate,
                conflict: result.conflict,
                reason: result.reason,
                orderNsu: result.order.codigo_pedido,
                statusPagamento: result.order.status_pagamento,
                checkResponse: result.checkResponse ?? null,
            },
            { status: 200, headers: NO_STORE_HEADERS }
        );
    } catch (error) {
        if (error instanceof StoreCheckoutError || error instanceof PilotCheckoutError) {
            return NextResponse.json(
                { error: error.message },
                { status: error.status, headers: NO_STORE_HEADERS }
            );
        }
        console.error('[InfinitePay Confirm] Erro inesperado:', error);
        return NextResponse.json(
            { error: 'Erro interno ao confirmar pagamento.' },
            { status: 500, headers: NO_STORE_HEADERS }
        );
    }
}
