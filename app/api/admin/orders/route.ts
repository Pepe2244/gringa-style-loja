import { NextResponse } from 'next/server';
import { isAdminAuthenticated } from '@/lib/admin-auth';
import { createSupabaseAdminClient } from '@/lib/supabase-admin';

export const dynamic = 'force-dynamic';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' };

export async function GET() {
    if (!(await isAdminAuthenticated())) {
        return NextResponse.json(
            { error: 'Não autorizado.' },
            { status: 401, headers: NO_STORE_HEADERS }
        );
    }

    try {
        const client = createSupabaseAdminClient();
        const { data, error } = await client
            .from('pedidos')
            .select(
                'id, created_at, codigo_pedido, cliente_nome, cliente_email, frete, total, metodo_pagamento, status_pagamento, endereco_entrega'
            )
            .order('id', { ascending: false })
            .limit(50);

        if (error) {
            return NextResponse.json(
                { error: error.message || 'Erro ao consultar pedidos.' },
                { status: 500, headers: NO_STORE_HEADERS }
            );
        }

        return NextResponse.json(
            { orders: data ?? [] },
            { status: 200, headers: NO_STORE_HEADERS }
        );
    } catch (error) {
        return NextResponse.json(
            { error: error instanceof Error ? error.message : 'Erro interno ao listar pedidos.' },
            { status: 500, headers: NO_STORE_HEADERS }
        );
    }
}
