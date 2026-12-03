import type { NextRequest } from 'next/server';
import { createSupabaseAdminClient } from '@/lib/supabase-admin';
import { resolveMerchantRcFlags } from '@/lib/merchant-rc/flags';
import {
    quoteLogistics, readLogisticsSpecifications,
} from '@/lib/merchant-rc/logistics-service';
import { logisticsText, parseLogisticsMatrix, validProductId, validUuid } from '@/lib/merchant-rc/logistics-evidence';
import { guardIntelligenceRequest, jsonFail, jsonOk } from '../../shared';
import { isSameOrigin } from '../../validation';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
    const blocked = await guardIntelligenceRequest();
    if (blocked) return blocked;
    if (!resolveMerchantRcFlags().canonicalLogistics) {
        return jsonFail('Procedência logística desativada.', 503, 'beta_disabled');
    }
    const id = Number(request.nextUrl.searchParams.get('productId'));
    const before = request.nextUrl.searchParams.get('before') ?? undefined;
    if (!validProductId(id) || (before && (before.length > 30 || !Number.isFinite(Date.parse(before))))) {
        return jsonFail('Informe um produto válido.', 400, 'invalid_input');
    }
    try {
        const info = await readLogisticsSpecifications(createSupabaseAdminClient(), id, before);
        return info ? jsonOk(info) : jsonFail('Produto não encontrado.', 404, 'not_found');
    } catch {
        return jsonFail('Especificações indisponíveis.', 503, 'internal');
    }
}

export async function POST(request: NextRequest) {
    const blocked = await guardIntelligenceRequest();
    if (blocked) return blocked;
    if (!isSameOrigin(request.headers.get('origin'), request.headers.get('host'))) {
        return jsonFail('Origem da requisição não permitida.', 403, 'unauthorized');
    }
    if (!resolveMerchantRcFlags().canonicalLogistics) {
        return jsonFail('Procedência logística desativada.', 503, 'beta_disabled');
    }
    let input;
    try {
        const text = await request.text();
        if (text.length > 75000) return jsonFail('Matriz acima do limite.', 413, 'invalid_input');
        input = JSON.parse(text);
    } catch {
        return jsonFail('Corpo JSON inválido.', 400, 'invalid_input');
    }
    if (!input || typeof input !== 'object' || Array.isArray(input)) return jsonFail('Ação inválida.', 400, 'invalid_input');
    try {
        const client = createSupabaseAdminClient();
        if (input.action === 'import') {
            const rows = parseLogisticsMatrix(input.rows);
            if (!validUuid(input.importId) || !rows) return jsonFail('Matriz técnica inválida.', 400, 'invalid_input');
            const { data, error } = await client.rpc('import_merchant_rc_logistics', { p_import_id: input.importId, p_rows: rows });
            if (error) {
                if (error.code === '23505') return jsonFail('A matriz contém atributos duplicados ou o identificador já pertence a outra importação.', 409, 'invalid_input');
                if (['22007', '22008', '22023', '23502', '23503', '23514'].includes(error.code)) {
                    return jsonFail('Verifique produto, unidades, valores e referência da matriz.', 422, 'invalid_input');
                }
                throw error;
            }
            return jsonOk({ imported: data });
        }
        if (input.action === 'transition') {
            if (!validUuid(input.id) || !Number.isInteger(input.expectedRevision) || input.expectedRevision < 1 ||
                !['in_review', 'approved', 'rejected'].includes(input.state) ||
                (input.state === 'approved' && (typeof input.confirmedBy !== 'string' || input.confirmedBy.length > 80))) {
                return jsonFail('Revisão inválida.', 400, 'invalid_input');
            }
            const { data, error } = await client.rpc('transition_merchant_rc_logistics', {
                p_id: input.id, p_expected_revision: input.expectedRevision, p_state: input.state,
                p_confirmed_by: input.state === 'approved' ? input.confirmedBy : null,
            });
            if (error?.code === '22023') return jsonFail('A evidência exige medição ou fabricante verificado e valores consistentes.', 422, 'invalid_input');
            if (error) throw error;
            return data ? jsonOk({ state: input.state }) : jsonFail('A evidência foi atualizada. Recarregue o histórico.', 409, 'invalid_input');
        }
        if (input.action === 'revoke') {
            const reviewer = logisticsText(input.confirmedBy, 80);
            const reason = logisticsText(input.reason, 400);
            if (!validUuid(input.id) || !Number.isInteger(input.expectedRevision) || input.expectedRevision < 1 ||
                !reviewer || reviewer.length < 2 || !reason || reason.length < 3) {
                return jsonFail('Informe o responsável e o motivo da revogação.', 400, 'invalid_input');
            }
            const { data, error } = await client.rpc('revoke_merchant_rc_logistics', {
                p_id: input.id, p_expected_revision: input.expectedRevision, p_reviewer: reviewer, p_reason: reason,
            });
            if (error) throw error;
            return data === true ? jsonOk({ revoked: true }) :
                jsonFail('A evidência foi alterada ou deixou de estar aprovada. Atualize o histórico.', 409, 'invalid_input');
        }
        if (input.action === 'quote') {
            const result = await quoteLogistics(client, input);
            if (result.state === 'invalid_input') return jsonFail('Confira os CEPs, escopo e valores de cotação.', 422, 'invalid_input');
            if (result.state === 'not_found') return jsonFail('Produto não encontrado.', 404, 'not_found');
            return jsonOk(result);
        }
        return jsonFail('Ação inválida.', 400, 'invalid_input');
    } catch {
        return jsonFail('Falha na operação logística.', 503, 'internal');
    }
}
