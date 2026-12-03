import 'server-only';

import { createSupabaseAdminClient } from '@/lib/supabase-admin';
import { resolveMerchantRcFlags } from '../flags';
import { processPurchase, type ConversionRepository } from './measurement';

type Client = ReturnType<typeof createSupabaseAdminClient>;

export async function processConversionOutbox(
    options: { dryRun: boolean; orderCode?: string },
    client?: Client,
) {
    const flags = resolveMerchantRcFlags();
    if (!flags.conversions || (!options.dryRun && !flags.purchaseSend)) return { status: 'disabled' } as const;
    const database = client ?? createSupabaseAdminClient();
    const repository: ConversionRepository = {
        async claim(orderCode, dryRun) {
            const { data, error } = await database.rpc('merchant_conversion_claim', {
                p_order_code: orderCode ?? null,
                p_dry_run: dryRun,
            });
            if (error) throw new Error('A fila de conversões está indisponível.');
            return data;
        },
        async advance(claim, status, errorCode) {
            const { data, error } = await database.rpc('merchant_conversion_advance', {
                p_order_id: claim.orderId,
                p_fence: claim.fence,
                p_status: status,
                p_error: errorCode ?? null,
            });
            if (error) throw new Error('Falha ao registrar estado da conversão.');
            return data === true;
        },
    };
    return processPurchase(repository, {
        ...options,
        config: {
            measurementId: process.env.GA4_MEASUREMENT_ID?.trim() ?? '',
            apiSecret: process.env.GA4_MEASUREMENT_PROTOCOL_API_SECRET?.trim() ?? '',
        },
    });
}

export async function readConfirmedRevenue(client: Client, start: string, end: string) {
    const { data, error } = await client.rpc('merchant_conversion_revenue', { p_start: start, p_end: end });
    if (error) throw new Error('Receita confirmada indisponível.');
    return data as { confirmedSales: number; confirmedRevenue: number; currency: 'BRL'; source: string; timeZone: string };
}
