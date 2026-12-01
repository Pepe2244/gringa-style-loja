import { NextResponse } from 'next/server';
import { isAdminAuthenticated } from '@/lib/admin-auth';
import { redactSensitiveText } from '@/lib/google-auth';
import { getMerchant3AlphaOverview } from '@/lib/merchant-sync-runner';
import { createSupabaseAdminClient } from '@/lib/supabase-admin';

export const dynamic = 'force-dynamic';

export async function GET() {
    if (!(await isAdminAuthenticated())) {
        return NextResponse.json({ error: 'Não autorizado.' }, { status: 401 });
    }

    try {
        const client = createSupabaseAdminClient();
        const overview = await getMerchant3AlphaOverview(client);
        return NextResponse.json({ success: true, data: overview }, { status: 200 });
    } catch (error) {
        const safeMessage = redactSensitiveText(
            error instanceof Error ? error.message : 'Erro ao carregar visão Merchant 3.0 Alpha.'
        );
        return NextResponse.json({ success: false, error: safeMessage }, { status: 500 });
    }
}
