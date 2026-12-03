import type { NextRequest } from 'next/server';
import { createSupabaseAdminClient } from '@/lib/supabase-admin';
import { listProductRanking } from '@/lib/merchant-intelligence/service';
import { failFromError, guardIntelligenceRequest, jsonFail, jsonOk } from '../shared';
import { parseRankingQuery } from '../validation';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
    const blocked = await guardIntelligenceRequest();
    if (blocked) return blocked;

    const parsed = parseRankingQuery(request.nextUrl.searchParams);
    if (!parsed.ok) return jsonFail(parsed.error, 400, 'invalid_input');

    try {
        const client = createSupabaseAdminClient();
        return jsonOk(await listProductRanking(client, parsed.value));
    } catch (error) {
        return failFromError(error, 'Erro ao carregar o ranking de produtos.');
    }
}
