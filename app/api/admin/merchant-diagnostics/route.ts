import { NextResponse } from 'next/server';
import { getMerchantDiagnosticsData } from '@/app/actions/admin-data';
import { isAdminAuthenticated } from '@/lib/admin-auth';

export const dynamic = 'force-dynamic';

export async function GET() {
    if (!(await isAdminAuthenticated())) {
        return NextResponse.json({ error: 'Não autorizado' }, { status: 401 });
    }

    try {
        const result = await getMerchantDiagnosticsData();
        if (!result.success) {
            throw new Error(result.error || 'Erro ao gerar diagnóstico Merchant.');
        }

        return NextResponse.json(result.data, {
            headers: { 'Cache-Control': 'no-store' },
        });
    } catch (error) {
        console.error('Erro ao gerar diagnóstico Merchant:', error);
        return NextResponse.json(
            { error: 'Erro ao gerar diagnóstico Merchant.' },
            { status: 500 }
        );
    }
}
