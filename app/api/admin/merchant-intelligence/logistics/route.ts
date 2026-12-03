import { createSupabaseAdminClient } from '@/lib/supabase-admin';
import { getLogisticsCenter } from '@/lib/merchant-intelligence/service';
import { failFromError, guardIntelligenceRequest, jsonOk } from '../shared';

export const dynamic = 'force-dynamic';

export async function GET() {
    const blocked = await guardIntelligenceRequest();
    if (blocked) return blocked;

    try {
        const client = createSupabaseAdminClient();
        return jsonOk(await getLogisticsCenter(client));
    } catch (error) {
        return failFromError(error, 'Erro ao carregar a central logística.');
    }
}
