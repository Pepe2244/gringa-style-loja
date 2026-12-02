import { createHmac, timingSafeEqual } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { redactSensitiveText } from '@/lib/google-auth';
import { enqueueAndRunMerchantReadOnlySync, isMerchant3AlphaFeatureEnabled } from '@/lib/merchant-sync-runner';
import { createSupabaseAdminClient } from '@/lib/supabase-admin';

export const dynamic = 'force-dynamic';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' };

function isValidCronAuthorization(headerValue: string | null, expectedSecret: string): boolean {
    if (!headerValue) return false;
    const match = headerValue.match(/^Bearer\s+(.+)$/i);
    if (!match || !match[1]) return false;

    const submitted = match[1].trim();
    if (!submitted || submitted.length > 1024) return false;

    const a = createHmac('sha256', 'merchant-3-cron-check').update(submitted).digest();
    const b = createHmac('sha256', 'merchant-3-cron-check').update(expectedSecret.trim()).digest();
    return timingSafeEqual(a, b);
}

export async function POST(request: NextRequest) {
    if (!isMerchant3AlphaFeatureEnabled()) {
        return NextResponse.json(
            { success: false, error: 'Feature flag MERCHANT_3_ALPHA_ENABLED desativada.' },
            { status: 503, headers: NO_STORE_HEADERS }
        );
    }

    const cronSecret = process.env.CRON_SECRET?.trim();
    if (!cronSecret) {
        return NextResponse.json(
            { success: false, error: 'CRON_SECRET não configurado neste ambiente.' },
            { status: 503, headers: NO_STORE_HEADERS }
        );
    }

    const authHeader = request.headers.get('authorization');
    if (!isValidCronAuthorization(authHeader, cronSecret)) {
        return NextResponse.json({ success: false, error: 'Não autorizado.' }, { status: 401, headers: NO_STORE_HEADERS });
    }

    try {
        const client = createSupabaseAdminClient();
        const utcDayHour = new Date().toISOString().slice(0, 13);
        const result = await enqueueAndRunMerchantReadOnlySync(client, {
            actor: 'cron_scheduler',
            trigger: 'cron',
            bucketKey: `cron-${utcDayHour}`,
        });
        return NextResponse.json({ success: true, data: result }, { status: 200, headers: NO_STORE_HEADERS });
    } catch (error) {
        const safeMessage = redactSensitiveText(
            error instanceof Error ? error.message : 'Erro no job agendado Merchant 3.0.'
        );
        return NextResponse.json({ success: false, error: safeMessage }, { status: 500, headers: NO_STORE_HEADERS });
    }
}
