import type { NextRequest } from 'next/server';
import { createSupabaseAdminClient } from '@/lib/supabase-admin';
import { resolveMerchantRcFlags } from '@/lib/merchant-rc/flags';
import { transitionRecommendation } from '@/lib/merchant-intelligence/service';
import type { RecommendationTransitionRequest } from '@/lib/merchant-intelligence/view-types';
import { failFromError, guardIntelligenceRequest, jsonFail, jsonOk } from '../../shared';
import { isSameOrigin, parseTransitionBody } from '../../validation';

export const dynamic = 'force-dynamic';

/** Ator registrado na decisão humana (a sessão admin é única e não identifica pessoas). */
const ADMIN_ACTOR = 'admin';

export async function POST(request: NextRequest) {
    const blocked = await guardIntelligenceRequest();
    if (blocked) return blocked;

    if (!isSameOrigin(request.headers.get('origin'), request.headers.get('host'))) {
        return jsonFail('Origem da requisição não permitida.', 403, 'unauthorized');
    }

    let body: unknown;
    try {
        body = await request.json();
    } catch {
        return jsonFail('Corpo da requisição inválido.', 400, 'invalid_input');
    }

    const parsed = parseTransitionBody(body);
    if (!parsed.ok) return jsonFail(parsed.error, 400, 'invalid_input');
    if (parsed.value.stableKey.startsWith('merchant_rc:') && !resolveMerchantRcFlags().enabled) {
        return jsonFail('Recomendações da Merchant RC desativadas.', 503, 'beta_disabled');
    }

    try {
        const client = createSupabaseAdminClient();
        const req: RecommendationTransitionRequest = parsed.value;
        return jsonOk(await transitionRecommendation(client, req, ADMIN_ACTOR));
    } catch (error) {
        return failFromError(error, 'Erro ao atualizar a recomendação.');
    }
}
