import type { NextRequest } from 'next/server';
import { createSupabaseAdminClient } from '@/lib/supabase-admin';
import { recalculateMerchantIntelligence } from '@/lib/merchant-intelligence/service';
import { failFromError, guardIntelligenceRequest, jsonFail, jsonOk } from '../shared';
import { isSameOrigin } from '../validation';

export const dynamic = 'force-dynamic';

const ADMIN_ACTOR = 'admin';

export async function POST(request: NextRequest) {
    const blocked = await guardIntelligenceRequest();
    if (blocked) return blocked;

    if (!isSameOrigin(request.headers.get('origin'), request.headers.get('host'))) {
        return jsonFail('Origem da requisição não permitida.', 403, 'unauthorized');
    }

    try {
        const client = createSupabaseAdminClient();
        return jsonOk(await recalculateMerchantIntelligence(client, ADMIN_ACTOR));
    } catch (error) {
        return failFromError(error, 'Erro ao recalcular a inteligência do catálogo.');
    }
}
