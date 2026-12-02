import { NextResponse } from 'next/server';
import { isAdminAuthenticated } from '@/lib/admin-auth';
import { redactSensitiveText } from '@/lib/google-auth';
import { enqueueAndRunMerchantReadOnlySync } from '@/lib/merchant-sync-runner';
import { createSupabaseAdminClient } from '@/lib/supabase-admin';

export const dynamic = 'force-dynamic';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' };

export async function POST() {
    if (!(await isAdminAuthenticated())) {
        return NextResponse.json({ error: 'Não autorizado.' }, { status: 401, headers: NO_STORE_HEADERS });
    }

    try {
        const client = createSupabaseAdminClient();
        const result = await enqueueAndRunMerchantReadOnlySync(client, {
            actor: 'admin_session',
            trigger: 'admin_manual',
        });
        return NextResponse.json({ success: true, data: result }, { status: 200, headers: NO_STORE_HEADERS });
    } catch (error) {
        const safeMessage = redactSensitiveText(
            error instanceof Error ? error.message : 'Erro na sincronização somente leitura.'
        );
        return NextResponse.json({ success: false, error: safeMessage }, { status: 400, headers: NO_STORE_HEADERS });
    }
}
