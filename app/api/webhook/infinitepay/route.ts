import { NextResponse } from 'next/server';
import { createHttpInfinitePayClient } from '@/lib/infinitepay/client';
import { resolveInfinitePayStoreConfig } from '@/lib/infinitepay/config';
import { processInfinitePayWebhook } from '@/lib/infinitepay/store-checkout';
import { createSupabaseStoreOrderRepository } from '@/lib/infinitepay/supabase-order-repo';

export const dynamic = 'force-dynamic';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' };

export async function POST(request: Request) {
    let rawPayload: unknown;
    try {
        rawPayload = await request.json();
    } catch {
        return NextResponse.json(
            {
                received: false,
                settled: false,
                duplicate: false,
                conflict: false,
                reason: 'invalid_json',
            },
            { status: 400, headers: NO_STORE_HEADERS }
        );
    }

    const config = resolveInfinitePayStoreConfig(process.env);
    const client = createHttpInfinitePayClient({
        handle: config.handle,
        apiKey: config.apiKey,
        baseUrl: config.baseUrl,
    });
    const repository = createSupabaseStoreOrderRepository();

    const result = await processInfinitePayWebhook({
        rawPayload,
        repository,
        client,
        config,
    });

    return NextResponse.json(result.body, {
        status: result.httpStatus,
        headers: NO_STORE_HEADERS,
    });
}
