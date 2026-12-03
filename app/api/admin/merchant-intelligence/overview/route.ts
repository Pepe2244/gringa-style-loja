import { createSupabaseAdminClient } from '@/lib/supabase-admin';
import { getIntelligenceOverview } from '@/lib/merchant-intelligence/service';
import { failFromError, guardIntelligenceRequest, jsonOk } from '../shared';

export const dynamic = 'force-dynamic';

export async function GET() {
    const blocked = await guardIntelligenceRequest();
    if (blocked) return blocked;

    try {
        const client = createSupabaseAdminClient();
        return jsonOk(await getIntelligenceOverview(client));
    } catch (error) {
        return failFromError(error, 'Erro ao carregar o Merchant Intelligence Center.');
    }
}
