/**
 * Merchant 3.0 Beta — validação pura de entrada das rotas admin (sem I/O, testável com node:test).
 * Nenhum import de runtime: apenas tipos.
 */
import type {
    RecommendationCategory,
    RecommendationSeverity,
    RecommendationState,
} from '../../../../lib/merchant-intelligence/types';

export const RECOMMENDATION_STATES: readonly RecommendationState[] = ['open', 'acknowledged', 'ignored', 'resolved'];
export const RECOMMENDATION_SEVERITIES: readonly RecommendationSeverity[] = ['critical', 'high', 'medium', 'low', 'info'];
export const RECOMMENDATION_CATEGORIES: readonly RecommendationCategory[] = [
    'identifiers',
    'logistics',
    'pricing',
    'stock',
    'commercial_attributes',
    'seo',
    'schema_org',
    'merchant_center',
    'data_quality',
    'commerce_readiness',
];

export const MIN_IGNORE_REASON_LENGTH = 10;
export const MAX_IGNORE_REASON_LENGTH = 500;
export const MAX_LIST_LIMIT = 1000;
export const DEFAULT_LIST_LIMIT = 500;

/** Consulta de ranking repassada ao service: paginação apenas; filtros finos são aplicados na UI. */
export interface ProductRankingQuery {
    limit: number;
    offset: number;
}

/** Consulta de recomendações repassada ao service. Campos ausentes = sem filtro. */
export interface RecommendationsQuery {
    state?: RecommendationState;
    severity?: RecommendationSeverity;
    category?: RecommendationCategory;
    productId?: number;
    limit: number;
}

export interface TransitionBody {
    stableKey: string;
    to: RecommendationState;
    reason?: string;
}

export type ShippingProviderId = 'superfrete' | 'correios';

export const SHIPPING_PROVIDERS: readonly ShippingProviderId[] = ['superfrete', 'correios'];

export interface ShippingQuoteRequestBody {
    action: 'quote';
    productId: number;
    destinationPostalCode: string;
    country: string;
    provider: ShippingProviderId;
    serviceCodes?: string[];
}

export interface ShippingQuoteCacheInvalidationBody {
    action: 'invalidate';
    provider?: ShippingProviderId;
    expiredOnly: boolean;
}

export interface RetentionMaintenanceBody {
    dryRun: boolean;
    quoteGraceHours?: number;
    snapshotMaxDays?: number;
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

const STABLE_KEY_PATTERN = /^[A-Za-z0-9:_.\-|]{1,200}$/;

function parseBoundedInt(raw: string | null, fallback: number, min: number, max: number): number | null {
    if (raw === null || raw === '') return fallback;
    if (!/^\d{1,9}$/.test(raw)) return null;
    const value = Number(raw);
    if (value < min || value > max) return null;
    return value;
}

export function parseProductId(raw: string | null | undefined): number | null {
    if (typeof raw !== 'string' || !/^\d{1,12}$/.test(raw)) return null;
    const value = Number(raw);
    return Number.isSafeInteger(value) && value > 0 ? value : null;
}

export function parseRankingQuery(params: URLSearchParams): ParseResult<ProductRankingQuery> {
    const limit = parseBoundedInt(params.get('limit'), DEFAULT_LIST_LIMIT, 1, MAX_LIST_LIMIT);
    const offset = parseBoundedInt(params.get('offset'), 0, 0, 1_000_000);
    if (limit === null) return { ok: false, error: 'Parâmetro "limit" inválido.' };
    if (offset === null) return { ok: false, error: 'Parâmetro "offset" inválido.' };
    return { ok: true, value: { limit, offset } };
}

export function parseRecommendationsQuery(params: URLSearchParams): ParseResult<RecommendationsQuery> {
    const limit = parseBoundedInt(params.get('limit'), DEFAULT_LIST_LIMIT, 1, MAX_LIST_LIMIT);
    if (limit === null) return { ok: false, error: 'Parâmetro "limit" inválido.' };
    const query: RecommendationsQuery = { limit };

    const state = params.get('state');
    if (state) {
        if (!(RECOMMENDATION_STATES as readonly string[]).includes(state)) return { ok: false, error: 'Parâmetro "state" inválido.' };
        query.state = state as RecommendationState;
    }
    const severity = params.get('severity');
    if (severity) {
        if (!(RECOMMENDATION_SEVERITIES as readonly string[]).includes(severity)) return { ok: false, error: 'Parâmetro "severity" inválido.' };
        query.severity = severity as RecommendationSeverity;
    }
    const category = params.get('category');
    if (category) {
        if (!(RECOMMENDATION_CATEGORIES as readonly string[]).includes(category)) return { ok: false, error: 'Parâmetro "category" inválido.' };
        query.category = category as RecommendationCategory;
    }
    const productId = params.get('productId');
    if (productId) {
        const parsed = parseProductId(productId);
        if (parsed === null) return { ok: false, error: 'Parâmetro "productId" inválido.' };
        query.productId = parsed;
    }
    return { ok: true, value: query };
}

export function parseTransitionBody(body: unknown): ParseResult<TransitionBody> {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return { ok: false, error: 'Corpo da requisição inválido.' };
    }
    const record = body as Record<string, unknown>;
    const { stableKey, to, reason } = record;

    if (typeof stableKey !== 'string' || !STABLE_KEY_PATTERN.test(stableKey)) {
        return { ok: false, error: 'Chave da recomendação inválida.' };
    }
    if (typeof to !== 'string' || !(RECOMMENDATION_STATES as readonly string[]).includes(to)) {
        return { ok: false, error: 'Estado de destino inválido.' };
    }
    if (reason !== undefined && reason !== null && typeof reason !== 'string') {
        return { ok: false, error: 'Justificativa inválida.' };
    }

    const trimmed = typeof reason === 'string' ? reason.trim() : '';
    if (to === 'ignored') {
        if (trimmed.length < MIN_IGNORE_REASON_LENGTH) {
            return { ok: false, error: `Justificativa obrigatória para ignorar (mínimo de ${MIN_IGNORE_REASON_LENGTH} caracteres).` };
        }
    }
    if (trimmed.length > MAX_IGNORE_REASON_LENGTH) {
        return { ok: false, error: `Justificativa muito longa (máximo de ${MAX_IGNORE_REASON_LENGTH} caracteres).` };
    }

    const value: TransitionBody = { stableKey, to: to as RecommendationState };
    if (trimmed) value.reason = trimmed;
    return { ok: true, value };
}

/** Detecta erro de tabelas Beta ausentes (migration não aplicada) sem vazar detalhes. */
export function isMissingTablesError(message: string): boolean {
    return /42P01|PGRST20[45]|does not exist|could not find the table|schema cache|relation .* does not exist/i.test(message);
}

/** Origin presente deve coincidir com o host da requisição (mitigação CSRF em POST admin). */
export function isSameOrigin(originHeader: string | null, hostHeader: string | null): boolean {
    if (!originHeader) return true; // chamadas não-browser; cookie de sessão continua exigido
    if (!hostHeader) return false;
    try {
        return new URL(originHeader).host === hostHeader;
    } catch {
        return false;
    }
}

const ISO_COUNTRY_PATTERN = /^[A-Z]{2}$/;
const BR_POSTAL_CODE_PATTERN = /^\d{8}$/;
const INTL_POSTAL_CODE_PATTERN = /^[A-Z0-9]{3,12}$/;
const SERVICE_CODE_PATTERN = /^[A-Za-z0-9_-]{1,20}$/;

function parseProductIdUnknown(raw: unknown): number | null {
    if (typeof raw === 'number') {
        return Number.isSafeInteger(raw) && raw > 0 ? raw : null;
    }
    if (typeof raw === 'string') {
        return parseProductId(raw.trim());
    }
    return null;
}

export function parseShippingQuoteRequestBody(body: unknown): ParseResult<ShippingQuoteRequestBody> {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return { ok: false, error: 'Corpo da requisição de cotação inválido.' };
    }
    const record = body as Record<string, unknown>;
    if (record.action !== undefined && record.action !== 'quote') {
        return { ok: false, error: 'Ação inválida para cotação de frete.' };
    }

    const productId = parseProductIdUnknown(record.productId);
    if (productId === null) {
        return { ok: false, error: 'ID do produto inválido.' };
    }

    const rawProvider = typeof record.provider === 'string' ? record.provider.trim().toLowerCase() : '';
    if (!(SHIPPING_PROVIDERS as readonly string[]).includes(rawProvider)) {
        return { ok: false, error: 'Provedor inválido. Use "superfrete" ou "correios".' };
    }
    const provider = rawProvider as ShippingProviderId;

    const rawCountry =
        record.country === undefined || record.country === null || record.country === ''
            ? 'BR'
            : typeof record.country === 'string'
              ? record.country.trim().toUpperCase()
              : '';
    if (!ISO_COUNTRY_PATTERN.test(rawCountry)) {
        return { ok: false, error: 'Código de país inválido (use ISO-2, ex.: BR, US, PT).' };
    }
    if (provider === 'superfrete' && rawCountry !== 'BR') {
        return { ok: false, error: 'SuperFrete suporta apenas cotações nacionais (país BR).' };
    }

    if (typeof record.destinationPostalCode !== 'string') {
        return { ok: false, error: 'CEP / código postal de destino obrigatório.' };
    }
    const cleanPostal = record.destinationPostalCode.trim().replace(/[\s-]+/g, '').toUpperCase();
    if (rawCountry === 'BR') {
        if (!BR_POSTAL_CODE_PATTERN.test(cleanPostal)) {
            return { ok: false, error: 'CEP brasileiro inválido (informe exatamente 8 dígitos).' };
        }
    } else if (!INTL_POSTAL_CODE_PATTERN.test(cleanPostal)) {
        return { ok: false, error: 'Código postal internacional inválido (3 a 12 caracteres alfanuméricos).' };
    }

    let serviceCodes: string[] | undefined;
    if (record.serviceCodes !== undefined) {
        if (!Array.isArray(record.serviceCodes) || record.serviceCodes.length > 10) {
            return { ok: false, error: 'Lista de códigos de serviço inválida (máximo 10).' };
        }
        const cleaned: string[] = [];
        for (const item of record.serviceCodes) {
            if (typeof item !== 'string' || !SERVICE_CODE_PATTERN.test(item.trim())) {
                return { ok: false, error: 'Código de serviço inválido.' };
            }
            cleaned.push(item.trim());
        }
        if (cleaned.length > 0) serviceCodes = cleaned;
    }

    const value: ShippingQuoteRequestBody = {
        action: 'quote',
        productId,
        destinationPostalCode: cleanPostal,
        country: rawCountry,
        provider,
    };
    if (serviceCodes) value.serviceCodes = serviceCodes;
    return { ok: true, value };
}

export function parseCacheInvalidationBody(body: unknown): ParseResult<ShippingQuoteCacheInvalidationBody> {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return { ok: false, error: 'Corpo da requisição de invalidação inválido.' };
    }
    const record = body as Record<string, unknown>;
    if (record.action !== 'invalidate') {
        return { ok: false, error: 'Ação inválida para invalidação de cache.' };
    }

    let provider: ShippingProviderId | undefined;
    if (record.provider !== undefined && record.provider !== null && record.provider !== '') {
        if (typeof record.provider !== 'string') {
            return { ok: false, error: 'Provedor inválido.' };
        }
        const normalized = record.provider.trim().toLowerCase();
        if (!(SHIPPING_PROVIDERS as readonly string[]).includes(normalized)) {
            return { ok: false, error: 'Provedor inválido. Use "superfrete" ou "correios".' };
        }
        provider = normalized as ShippingProviderId;
    }

    if (record.expiredOnly !== undefined && typeof record.expiredOnly !== 'boolean') {
        return { ok: false, error: 'Parâmetro "expiredOnly" deve ser booleano.' };
    }

    const value: ShippingQuoteCacheInvalidationBody = {
        action: 'invalidate',
        expiredOnly: record.expiredOnly ?? true,
    };
    if (provider) value.provider = provider;
    return { ok: true, value };
}

export function parseRetentionMaintenanceBody(body: unknown): ParseResult<RetentionMaintenanceBody> {
    if (body === undefined || body === null) {
        return { ok: true, value: { dryRun: false } };
    }
    if (typeof body !== 'object' || Array.isArray(body)) {
        return { ok: false, error: 'Corpo da requisição de manutenção inválido.' };
    }
    const record = body as Record<string, unknown>;
    if (record.dryRun !== undefined && typeof record.dryRun !== 'boolean') {
        return { ok: false, error: 'Parâmetro "dryRun" deve ser booleano.' };
    }

    const value: RetentionMaintenanceBody = {
        dryRun: record.dryRun ?? false,
    };

    if (record.quoteGraceHours !== undefined) {
        if (
            typeof record.quoteGraceHours !== 'number' ||
            !Number.isInteger(record.quoteGraceHours) ||
            record.quoteGraceHours < 1 ||
            record.quoteGraceHours > 720
        ) {
            return { ok: false, error: 'Parâmetro "quoteGraceHours" inválido (1 a 720).' };
        }
        value.quoteGraceHours = record.quoteGraceHours;
    }

    if (record.snapshotMaxDays !== undefined) {
        if (
            typeof record.snapshotMaxDays !== 'number' ||
            !Number.isInteger(record.snapshotMaxDays) ||
            record.snapshotMaxDays < 7 ||
            record.snapshotMaxDays > 3650
        ) {
            return { ok: false, error: 'Parâmetro "snapshotMaxDays" inválido (7 a 3650).' };
        }
        value.snapshotMaxDays = record.snapshotMaxDays;
    }

    return { ok: true, value };
}
