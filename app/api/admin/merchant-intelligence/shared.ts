import { NextResponse } from 'next/server';
import { isAdminAuthenticated } from '@/lib/admin-auth';
import { redactSensitiveText } from '@/lib/google-auth';
import { resolveMerchant3BetaFlags } from '@/lib/merchant-intelligence/flags';
import { isMissingTablesError } from './validation';

export const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' };

export type IntelligenceErrorCode =
    | 'unauthorized'
    | 'beta_disabled'
    | 'tables_missing'
    | 'invalid_input'
    | 'not_found'
    | 'rate_limited'
    | 'internal';

export function jsonOk<T>(data: T, status = 200) {
    return NextResponse.json({ success: true, data }, { status, headers: NO_STORE_HEADERS });
}

export function jsonFail(
    error: string,
    status: number,
    code: IntelligenceErrorCode,
    extraHeaders?: Record<string, string>
) {
    return NextResponse.json(
        { success: false, error, code },
        { status, headers: extraHeaders ? { ...NO_STORE_HEADERS, ...extraHeaders } : NO_STORE_HEADERS }
    );
}

/** Autenticação admin + feature flag (fail-closed). Retorna uma resposta de bloqueio ou null. */
export async function guardIntelligenceRequest() {
    if (!(await isAdminAuthenticated())) {
        return jsonFail('Não autorizado.', 401, 'unauthorized');
    }
    if (!resolveMerchant3BetaFlags(process.env).intelligenceEnabled) {
        return jsonFail(
            'Merchant Intelligence Center (Beta) está desativado. Defina MERCHANT_3_BETA_ENABLED para habilitar.',
            503,
            'beta_disabled'
        );
    }
    return null;
}

/** Converte exceções em resposta segura (sem segredos, sem stack). */
export function failFromError(error: unknown, fallback: string) {
    const raw = error instanceof Error ? error.message : '';
    if (raw && isMissingTablesError(raw)) {
        return jsonFail(
            'As tabelas da Beta ainda não existem neste ambiente. Aplique a migration do Merchant 3.0 Beta.',
            503,
            'tables_missing'
        );
    }
    return jsonFail(redactSensitiveText(raw || fallback), 500, 'internal');
}
