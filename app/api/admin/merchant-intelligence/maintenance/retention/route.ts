import type { NextRequest } from 'next/server';
import { createSupabaseAdminClient } from '@/lib/supabase-admin';
import { runManualRetentionMaintenance } from '@/lib/merchant-intelligence/service';
import { failFromError, guardIntelligenceRequest, jsonFail, jsonOk } from '../../shared';
import { isSameOrigin, parseRetentionMaintenanceBody } from '../../validation';

export const dynamic = 'force-dynamic';

const ADMIN_ACTOR = 'admin';

export async function POST(request: NextRequest) {
    const blocked = await guardIntelligenceRequest();
    if (blocked) return blocked;

    if (!isSameOrigin(request.headers.get('origin'), request.headers.get('host'))) {
        return jsonFail('Origem da requisição não permitida.', 403, 'unauthorized');
    }

    let rawBody: unknown = undefined;
    const contentLength = request.headers.get('content-length');
    const contentType = request.headers.get('content-type') ?? '';
    if (contentType.includes('application/json') && contentLength !== '0') {
        const text = await request.text();
        if (text.trim().length > 0) {
            try {
                rawBody = JSON.parse(text);
            } catch {
                return jsonFail('Corpo JSON inválido.', 400, 'invalid_input');
            }
        }
    }

    const parsed = parseRetentionMaintenanceBody(rawBody);
    if (!parsed.ok) {
        return jsonFail(parsed.error, 400, 'invalid_input');
    }

    try {
        const client = createSupabaseAdminClient();
        const result = await runManualRetentionMaintenance(client, ADMIN_ACTOR, parsed.value);
        return jsonOk(result);
    } catch (error) {
        return failFromError(error, 'Erro ao executar manutenção manual de retenção.');
    }
}
