import type { NextRequest } from 'next/server';
import { createSupabaseAdminClient } from '@/lib/supabase-admin';
import { getProductDetail } from '@/lib/merchant-intelligence/service';
import { failFromError, guardIntelligenceRequest, jsonFail, jsonOk } from '../../shared';
import { parseProductId } from '../../validation';

export const dynamic = 'force-dynamic';

export async function GET(_request: NextRequest, context: { params: Promise<{ id: string }> }) {
    const blocked = await guardIntelligenceRequest();
    if (blocked) return blocked;

    const { id } = await context.params;
    const productId = parseProductId(id);
    if (productId === null) return jsonFail('Identificador de produto inválido.', 400, 'invalid_input');

    try {
        const client = createSupabaseAdminClient();
        const detail = await getProductDetail(client, productId);
        if (!detail) return jsonFail('Produto não encontrado na Beta.', 404, 'not_found');
        return jsonOk(detail);
    } catch (error) {
        return failFromError(error, 'Erro ao carregar o detalhe do produto.');
    }
}
