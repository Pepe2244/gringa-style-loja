import { redactSensitiveText } from './google-auth.ts';
import { buildIssueScopeKey, buildMerchantIssueKey } from './merchant-sync-core.ts';

export type MerchantSyncMode =
    | 'xml_primary_api_readonly'
    | 'xml_primary_api_supplemental'
    | 'api_primary';

export type MerchantApiOperationId =
    | 'list_products'
    | 'get_product'
    | 'search_reports'
    | 'list_data_sources'
    | 'insert_product_input'
    | 'patch_product_input'
    | 'delete_product_input'
    | 'update_data_source';

export interface MerchantApiOperationPolicy {
    id: MerchantApiOperationId;
    kind: 'read' | 'write';
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
    endpointTemplate: string;
    pathPattern: RegExp;
    description: string;
}

export const MERCHANT_API_OPERATIONS: Record<MerchantApiOperationId, MerchantApiOperationPolicy> = {
    list_products: {
        id: 'list_products',
        kind: 'read',
        method: 'GET',
        endpointTemplate: '/products/v1/accounts/{account}/products',
        pathPattern: /^\/products\/v1\/accounts\/\d{4,20}\/products$/,
        description: 'Lista produtos processados e productStatus no Google Merchant Center.',
    },
    get_product: {
        id: 'get_product',
        kind: 'read',
        method: 'GET',
        endpointTemplate: '/products/v1/accounts/{account}/products/{product}',
        pathPattern: /^\/products\/v1\/accounts\/\d{4,20}\/products\/[A-Za-z0-9~._:-]+$/,
        description: 'Consulta detalhes e status de um produto específico no GMC.',
    },
    search_reports: {
        id: 'search_reports',
        kind: 'read',
        method: 'POST',
        endpointTemplate: '/reports/v1/accounts/{account}/reports:search',
        pathPattern: /^\/reports\/v1\/accounts\/\d{4,20}\/reports:search$/,
        description: 'Consulta MCQL somente leitura (usa POST conforme especificação oficial Google).',
    },
    list_data_sources: {
        id: 'list_data_sources',
        kind: 'read',
        method: 'GET',
        endpointTemplate: '/datasources/v1/accounts/{account}/dataSources',
        pathPattern: /^\/datasources\/v1\/accounts\/\d{4,20}\/dataSources$/,
        description: 'Lista fontes de dados cadastradas na conta Merchant Center.',
    },
    insert_product_input: {
        id: 'insert_product_input',
        kind: 'write',
        method: 'POST',
        endpointTemplate: '/products/v1/accounts/{account}/productInputs:insert',
        pathPattern: /^\/$/,
        description: 'Escrita em productInputs (BLOQUEADO na fase Alpha).',
    },
    patch_product_input: {
        id: 'patch_product_input',
        kind: 'write',
        method: 'PATCH',
        endpointTemplate: '/products/v1/accounts/{account}/productInputs/{productInput}',
        pathPattern: /^\/$/,
        description: 'Atualização em productInputs (BLOQUEADO na fase Alpha).',
    },
    delete_product_input: {
        id: 'delete_product_input',
        kind: 'write',
        method: 'DELETE',
        endpointTemplate: '/products/v1/accounts/{account}/productInputs/{productInput}',
        pathPattern: /^\/$/,
        description: 'Remoção de productInput (BLOQUEADO na fase Alpha).',
    },
    update_data_source: {
        id: 'update_data_source',
        kind: 'write',
        method: 'PATCH',
        endpointTemplate: '/datasources/v1/accounts/{account}/dataSources/{dataSource}',
        pathPattern: /^\/$/,
        description: 'Alteração de fonte de dados no GMC (BLOQUEADO na fase Alpha).',
    },
};

export class MerchantApiWriteBlockedError extends Error {
    readonly operation: MerchantApiOperationId;
    readonly syncMode: MerchantSyncMode;

    constructor(operation: MerchantApiOperationId, syncMode: MerchantSyncMode, reason?: string) {
        super(
            reason ||
                `Operação de escrita "${operation}" bloqueada pelo modo "${syncMode}". A fase Alpha permite exclusivamente leitura.`
        );
        this.name = 'MerchantApiWriteBlockedError';
        this.operation = operation;
        this.syncMode = syncMode;
    }
}

export class MerchantApiSecurityError extends Error {
    readonly code: string;

    constructor(message: string, code = 'MERCHANT_API_ALLOWLIST_BLOCKED') {
        super(message);
        this.name = 'MerchantApiSecurityError';
        this.code = code;
    }
}

export type MerchantApiErrorCode =
    | 'HTTP_UNAUTHORIZED'
    | 'HTTP_FORBIDDEN'
    | 'HTTP_NOT_FOUND'
    | 'HTTP_RATE_LIMITED'
    | 'HTTP_SERVER_ERROR'
    | 'HTTP_CLIENT_ERROR'
    | 'INVALID_JSON'
    | 'PAGINATION_TOKEN_LOOP'
    | 'TIMEOUT'
    | 'NETWORK_ERROR';

export class MerchantApiRequestError extends Error {
    readonly code: MerchantApiErrorCode;
    readonly httpStatus: number | null;
    readonly retryable: boolean;
    readonly retryAfterSeconds: number | null;

    constructor(
        message: string,
        opts: {
            code: MerchantApiErrorCode;
            httpStatus?: number | null;
            retryable: boolean;
            retryAfterSeconds?: number | null;
        }
    ) {
        super(message);
        this.name = 'MerchantApiRequestError';
        this.code = opts.code;
        this.httpStatus = opts.httpStatus ?? null;
        this.retryable = opts.retryable;
        this.retryAfterSeconds = opts.retryAfterSeconds ?? null;
    }
}

export function assertMerchantApiOperationAllowed(
    operation: MerchantApiOperationId,
    syncMode: MerchantSyncMode,
    writeFeatureFlagEnabled = false
): MerchantApiOperationPolicy {
    if (syncMode !== 'xml_primary_api_readonly' && syncMode !== 'xml_primary_api_supplemental' && syncMode !== 'api_primary') {
        throw new MerchantApiSecurityError(`Modo de sincronização inválido: ${String(syncMode)}`);
    }

    const policy = Object.prototype.hasOwnProperty.call(MERCHANT_API_OPERATIONS, operation)
        ? MERCHANT_API_OPERATIONS[operation]
        : undefined;
    if (!policy) {
        throw new MerchantApiSecurityError(`Operação Merchant API desconhecida: ${String(operation)}`);
    }

    if (policy.kind === 'read') {
        return policy;
    }

    if (syncMode === 'xml_primary_api_readonly' || !writeFeatureFlagEnabled) {
        throw new MerchantApiWriteBlockedError(operation, syncMode);
    }

    return policy;
}

const MERCHANT_API_BASE_URL = 'https://merchantapi.googleapis.com';
const MERCHANT_API_ORIGIN = 'https://merchantapi.googleapis.com';
const DEFAULT_API_TIMEOUT_MS = 10000;
const MAX_WORKER_RETRY_SLEEP_MS = 1500;

export interface GoogleMerchantDestinationStatus {
    reportingContext?: string;
    approvedCountries?: string[];
    pendingCountries?: string[];
    disapprovedCountries?: string[];
}

export interface GoogleMerchantItemIssue {
    type?: {
        code?: string;
        canonicalAttribute?: string;
        reportingContext?: string;
    };
    severity?:
        | string
        | {
              aggregatedSeverity?: string;
              severityPerReportingContext?: Array<{
                  reportingContext?: string;
                  severity?: string;
                  disapprovedCountries?: string[];
                  demotedCountries?: string[];
              }>;
          };
    resolution?: string;
    attribute?: string;
    reportingContext?: string;
    description?: string;
    detail?: string;
    documentation?: string;
    applicableCountries?: string[];
    code?: string;
}

export interface GoogleMerchantProductRecord {
    name?: string;
    offerId?: string;
    contentLanguage?: string;
    feedLabel?: string;
    dataSource?: string;
    productStatus?: {
        destinationStatuses?: GoogleMerchantDestinationStatus[];
        itemLevelIssues?: GoogleMerchantItemIssue[];
        creationDate?: string;
        lastUpdateDate?: string;
        googleExpirationDate?: string;
    };
}

export interface GoogleMerchantDataSourceRecord {
    name?: string;
    dataSourceId?: string;
    displayName?: string;
    primaryProductDataSource?: unknown;
    supplementalProductDataSource?: unknown;
}

export interface LocalCatalogProductRef {
    id: number;
    nome?: string | null;
    item_group_id?: string | null;
}

export type ProductStatusFieldState = 'valid' | 'missing' | 'invalid';

export type ItemLevelIssuesFieldState =
    | 'present_non_empty'
    | 'present_empty'
    | 'omitted_protojson'
    | 'projected_untrusted'
    | 'invalid_type'
    | 'invalid_elements'
    | 'missing_product_status';

export type DestinationStatusesFieldState =
    | 'present'
    | 'present_empty'
    | 'omitted'
    | 'invalid_type'
    | 'invalid_elements'
    | 'missing_product_status';

export interface MerchantProductStatusNormalizationOptions {
    responseProjected?: boolean;
}

export interface NormalizedProductStatusQuality {
    productStatusState: ProductStatusFieldState;
    destinationStatusesState: DestinationStatusesFieldState;
    itemLevelIssuesState: ItemLevelIssuesFieldState;
    hasProductStatus: boolean;
    hasValidDestinationStatuses: boolean;
    hasCompleteItemLevelIssues: boolean;
    isCompleteObservation: boolean;
    responseProjected: boolean;
    malformedDestinationElementsCount: number;
    malformedIssueElementsCount: number;
    destinations: GoogleMerchantDestinationStatus[];
    issues: GoogleMerchantItemIssue[];
}

export interface DestinationContextSummaryEntry {
    reportingContext: string;
    approvedCountries: string[];
    pendingCountries: string[];
    disapprovedCountries: string[];
    status: NormalizedApprovalStatus;
}

export interface NormalizedDestinationStatusesSummary {
    observedContexts: string[];
    approvedCountriesByContext: Record<string, string[]>;
    pendingCountriesByContext: Record<string, string[]>;
    disapprovedCountriesByContext: Record<string, string[]>;
    hasShoppingAdsObserved: boolean;
    byContext: DestinationContextSummaryEntry[];
}

export type NormalizedApprovalStatus = 'approved' | 'disapproved' | 'pending' | 'limited' | 'unknown';

export interface NormalizedMerchantProductStatusRow {
    produto_id: number;
    account_id: string;
    google_offer_id: string;
    google_product_name: string | null;
    approval_status: NormalizedApprovalStatus;
    destination_statuses: GoogleMerchantDestinationStatus[];
    item_issues_count: number;
    raw_status_summary: Record<string, unknown>;
}

export interface NormalizedMerchantIssueRow {
    produto_id: number | null;
    scope_key: string;
    account_id: string;
    reporting_context: string;
    country: string | null;
    issue_key: string;
    source: 'google_merchant_api';
    code: string;
    severity: 'error' | 'warning' | 'info';
    attribute: string | null;
    title: string;
    detail: string | null;
    resolution_hint: string | null;
}

function sanitizeAccountId(accountId: string): string {
    const cleaned = accountId.trim().replace(/^accounts\//, '');
    if (!/^\d{4,20}$/.test(cleaned)) {
        throw new Error('Merchant Account ID inválido (deve conter apenas dígitos).');
    }
    return cleaned;
}

const FIELD_PROJECTION_QUERY_PARAMS = new Set([
    'fields',
    '$fields',
    'readmask',
    'fieldmask',
    'updatemask',
    'mask',
]);

/** Normaliza nome de parametro: minusculas, sem '_', '-', '.', '$' e espacos (read_mask, X-Goog-FieldMask, $fields). */
function normalizeProjectionKey(key: string): string {
    return key.trim().toLowerCase().replace(/[\s_\-.$]+/g, '');
}

const NORMALIZED_PROJECTION_KEYS = new Set([
    ...Array.from(FIELD_PROJECTION_QUERY_PARAMS, normalizeProjectionKey),
    'xgoogfieldmask',
    'fieldmasks',
]);

/**
 * Detecta parâmetros de projeção / field mask que podem omitir campos reais da resposta da API.
 * Aceita variantes snake_case/kebab-case e ignora caixa (ex.: read_mask, X-Goog-FieldMask).
 */
export function hasMerchantApiFieldProjection(rawPathOrUrl: string): boolean {
    if (typeof rawPathOrUrl !== 'string' || !rawPathOrUrl.trim()) return false;
    try {
        const parsed = new URL(rawPathOrUrl, MERCHANT_API_BASE_URL);
        for (const key of parsed.searchParams.keys()) {
            if (
                FIELD_PROJECTION_QUERY_PARAMS.has(key.trim().toLowerCase()) ||
                NORMALIZED_PROJECTION_KEYS.has(normalizeProjectionKey(key))
            ) {
                return true;
            }
        }
        return false;
    } catch {
        return false;
    }
}

/**
 * Beta A03: detecta projecao em cabecalhos de requisicao (ex.: X-Goog-FieldMask).
 */
export function hasMerchantApiFieldProjectionHeader(
    headers: Record<string, unknown> | Headers | null | undefined
): boolean {
    if (!headers) return false;
    const keys: string[] =
        typeof Headers !== 'undefined' && headers instanceof Headers
            ? Array.from(headers.keys())
            : Object.keys(headers as Record<string, unknown>);
    return keys.some((key) => NORMALIZED_PROJECTION_KEYS.has(normalizeProjectionKey(key)));
}

export function validateMerchantApiRequestTarget(
    policy: MerchantApiOperationPolicy,
    rawPath: string
): string {
    if (typeof rawPath !== 'string' || !rawPath.startsWith('/') || rawPath.startsWith('//')) {
        throw new MerchantApiSecurityError(
            `Caminho de requisição Merchant API não permitido para ${policy.id}.`
        );
    }
    if (/[\r\n\\]|\.\.|%2e/i.test(rawPath)) {
        throw new MerchantApiSecurityError(
            `Sequência de caminho suspeita bloqueada para ${policy.id}.`
        );
    }

    let parsed: URL;
    try {
        parsed = new URL(rawPath, MERCHANT_API_BASE_URL);
    } catch {
        throw new MerchantApiSecurityError(`URL inválida para operação ${policy.id}.`);
    }

    if (parsed.origin !== MERCHANT_API_ORIGIN || !policy.pathPattern.test(parsed.pathname)) {
        throw new MerchantApiSecurityError(
            `Endpoint fora da allowlist para operação ${policy.id}: ${parsed.pathname}`
        );
    }

    if ((policy.id === 'list_products' || policy.id === 'get_product') && hasMerchantApiFieldProjection(parsed.toString())) {
        throw new MerchantApiSecurityError(
            `Parâmetro de projeção/field mask não permitido em ${policy.id} para garantir integridade ProtoJSON.`
        );
    }

    return parsed.toString();
}

function parseRetryAfterSeconds(headerValue: string | null): number | null {
    if (!headerValue) return null;
    const trimmed = headerValue.trim();
    if (/^\d+$/.test(trimmed)) {
        const secs = Number(trimmed);
        return Number.isFinite(secs) && secs >= 0 ? Math.min(3600, secs) : null;
    }
    const parsedDateMs = Date.parse(trimmed);
    if (Number.isFinite(parsedDateMs)) {
        return Math.max(0, Math.min(3600, Math.ceil((parsedDateMs - Date.now()) / 1000)));
    }
    return null;
}

function classifyHttpStatusError(status: number): {
    code: MerchantApiErrorCode;
    retryable: boolean;
} {
    if (status === 401) return { code: 'HTTP_UNAUTHORIZED', retryable: false };
    if (status === 403) return { code: 'HTTP_FORBIDDEN', retryable: false };
    if (status === 404) return { code: 'HTTP_NOT_FOUND', retryable: false };
    if (status === 429) return { code: 'HTTP_RATE_LIMITED', retryable: true };
    if (status >= 500 && status <= 599) return { code: 'HTTP_SERVER_ERROR', retryable: true };
    return { code: 'HTTP_CLIENT_ERROR', retryable: false };
}

export async function performAuthorizedMerchantRequest<T>(params: {
    operation: MerchantApiOperationId;
    syncMode: MerchantSyncMode;
    writeFeatureFlagEnabled?: boolean;
    path: string;
    accessToken: string;
    body?: unknown;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    maxRetries?: number;
    retryBaseDelayMs?: number;
}): Promise<T> {
    const policy = assertMerchantApiOperationAllowed(
        params.operation,
        params.syncMode,
        params.writeFeatureFlagEnabled
    );

    const url = validateMerchantApiRequestTarget(policy, params.path);
    const fetchFn = params.fetchImpl ?? fetch;
    const timeoutMs = Math.min(15000, Math.max(50, params.timeoutMs ?? DEFAULT_API_TIMEOUT_MS));
    const maxRetries = Math.min(3, Math.max(0, params.maxRetries ?? 2));
    const retryBaseDelayMs = Math.min(1000, Math.max(0, params.retryBaseDelayMs ?? 250));

    let lastError: MerchantApiRequestError | null = null;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
        let response: Response;
        try {
            response = await fetchFn(url, {
                method: policy.method,
                headers: {
                    Authorization: `Bearer ${params.accessToken}`,
                    Accept: 'application/json',
                    ...(params.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
                },
                ...(params.body !== undefined ? { body: JSON.stringify(params.body) } : {}),
                signal:
                    typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal
                        ? AbortSignal.timeout(timeoutMs)
                        : undefined,
                cache: 'no-store',
            });
        } catch (err) {
            const errName = err instanceof Error ? err.name : '';
            const isTimeout = errName === 'TimeoutError' || errName === 'AbortError';
            const rawMsg = redactSensitiveText(err instanceof Error ? err.message : 'Falha de rede');
            lastError = new MerchantApiRequestError(
                `Falha de comunicação com Google Merchant API (${policy.id}): ${rawMsg.slice(0, 200)}`,
                {
                    code: isTimeout ? 'TIMEOUT' : 'NETWORK_ERROR',
                    retryable: true,
                }
            );
            if (attempt < maxRetries) {
                const waitMs = Math.min(MAX_WORKER_RETRY_SLEEP_MS, retryBaseDelayMs * Math.pow(2, attempt));
                if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
                continue;
            }
            throw lastError;
        }

        if (!response.ok) {
            const rawErr = await response.text().catch(() => '');
            const { code, retryable } = classifyHttpStatusError(response.status);
            const retryAfterSeconds = parseRetryAfterSeconds(response.headers?.get?.('retry-after') ?? null);
            lastError = new MerchantApiRequestError(
                `Google Merchant API (${policy.id}) retornou HTTP ${response.status}: ${redactSensitiveText(rawErr).slice(0, 260)}`,
                {
                    code,
                    httpStatus: response.status,
                    retryable,
                    retryAfterSeconds,
                }
            );

            if (retryable && attempt < maxRetries) {
                const requestedMs =
                    retryAfterSeconds !== null ? retryAfterSeconds * 1000 : retryBaseDelayMs * Math.pow(2, attempt);
                // Se Retry-After exceder o limite seguro do Worker, aborta imediatamente para o backoff da fila
                if (retryAfterSeconds !== null && requestedMs > MAX_WORKER_RETRY_SLEEP_MS) {
                    throw lastError;
                }
                const waitMs = Math.min(MAX_WORKER_RETRY_SLEEP_MS, requestedMs);
                if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
                continue;
            }
            throw lastError;
        }

        try {
            const parsed = (await response.json()) as T;
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                throw new Error('Estrutura JSON inesperada');
            }
            return parsed;
        } catch {
            throw new MerchantApiRequestError(
                `Google Merchant API (${policy.id}) retornou JSON inválido ou malformado.`,
                {
                    code: 'INVALID_JSON',
                    httpStatus: response.status,
                    retryable: false,
                }
            );
        }
    }

    throw lastError ?? new MerchantApiRequestError('Falha inesperada na Merchant API.', { code: 'NETWORK_ERROR', retryable: true });
}

export async function fetchMerchantAccountProducts(params: {
    accountId: string;
    accessToken: string;
    syncMode?: MerchantSyncMode;
    pageSize?: number;
    maxPages?: number;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    maxRetries?: number;
    retryBaseDelayMs?: number;
}): Promise<{
    products: GoogleMerchantProductRecord[];
    pagesFetched: number;
    complete: boolean;
    truncatedByMaxPages: boolean;
    responseProjected: boolean;
}> {
    const account = sanitizeAccountId(params.accountId);
    const syncMode = params.syncMode ?? 'xml_primary_api_readonly';
    const pageSize = Math.min(250, Math.max(10, params.pageSize ?? 100));
    const maxPages = Math.min(20, Math.max(1, params.maxPages ?? 5));

    const products: GoogleMerchantProductRecord[] = [];
    const seenPageTokens = new Set<string>();
    let pageToken: string | undefined;
    let pagesFetched = 0;
    let complete = false;
    let truncatedByMaxPages = false;

    for (let page = 0; page < maxPages; page++) {
        const query = new URLSearchParams({ pageSize: String(pageSize) });
        if (pageToken) query.set('pageToken', pageToken);

        const data = await performAuthorizedMerchantRequest<{
            products?: GoogleMerchantProductRecord[];
            nextPageToken?: string;
        }>({
            operation: 'list_products',
            syncMode,
            path: `/products/v1/accounts/${account}/products?${query.toString()}`,
            accessToken: params.accessToken,
            fetchImpl: params.fetchImpl,
            timeoutMs: params.timeoutMs,
            maxRetries: params.maxRetries,
            retryBaseDelayMs: params.retryBaseDelayMs,
        });

        if (data.products !== undefined && !Array.isArray(data.products)) {
            throw new MerchantApiRequestError(
                'Resposta list_products contém campo products inválido (esperado array).',
                { code: 'INVALID_JSON', retryable: false }
            );
        }

        pagesFetched += 1;
        if (Array.isArray(data.products)) {
            products.push(...data.products);
        }

        const nextToken = typeof data.nextPageToken === 'string' ? data.nextPageToken.trim() : '';
        if (!nextToken) {
            complete = true;
            break;
        }
        if (nextToken === pageToken || seenPageTokens.has(nextToken)) {
            throw new MerchantApiRequestError(
                'Paginação inconsistente detectada na Google Merchant API (nextPageToken repetido).',
                { code: 'PAGINATION_TOKEN_LOOP', retryable: false }
            );
        }
        seenPageTokens.add(nextToken);
        pageToken = nextToken;
        if (page === maxPages - 1) {
            truncatedByMaxPages = true;
        }
    }

    return { products, pagesFetched, complete, truncatedByMaxPages, responseProjected: false };
}

export async function listMerchantDataSources(params: {
    accountId: string;
    accessToken: string;
    syncMode?: MerchantSyncMode;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    maxRetries?: number;
    retryBaseDelayMs?: number;
}): Promise<GoogleMerchantDataSourceRecord[]> {
    const account = sanitizeAccountId(params.accountId);
    const syncMode = params.syncMode ?? 'xml_primary_api_readonly';

    const data = await performAuthorizedMerchantRequest<{
        dataSources?: GoogleMerchantDataSourceRecord[];
    }>({
        operation: 'list_data_sources',
        syncMode,
        path: `/datasources/v1/accounts/${account}/dataSources?pageSize=50`,
        accessToken: params.accessToken,
        fetchImpl: params.fetchImpl,
        timeoutMs: params.timeoutMs,
        maxRetries: params.maxRetries,
        retryBaseDelayMs: params.retryBaseDelayMs,
    });

    if (data.dataSources !== undefined && !Array.isArray(data.dataSources)) {
        throw new MerchantApiRequestError(
            'Resposta list_data_sources contém campo dataSources inválido.',
            { code: 'INVALID_JSON', retryable: false }
        );
    }

    return Array.isArray(data.dataSources) ? data.dataSources : [];
}

export async function searchMerchantReports(params: {
    accountId: string;
    accessToken: string;
    query: string;
    syncMode?: MerchantSyncMode;
    pageSize?: number;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    maxRetries?: number;
    retryBaseDelayMs?: number;
}): Promise<Record<string, unknown>[]> {
    const account = sanitizeAccountId(params.accountId);
    const syncMode = params.syncMode ?? 'xml_primary_api_readonly';
    const trimmedQuery = params.query.trim();
    if (!trimmedQuery) {
        throw new Error('Query MCQL de relatório é obrigatória.');
    }

    const data = await performAuthorizedMerchantRequest<{
        results?: Record<string, unknown>[];
    }>({
        operation: 'search_reports',
        syncMode,
        path: `/reports/v1/accounts/${account}/reports:search`,
        accessToken: params.accessToken,
        body: {
            query: trimmedQuery,
            pageSize: Math.min(1000, Math.max(1, params.pageSize ?? 250)),
        },
        fetchImpl: params.fetchImpl,
        timeoutMs: params.timeoutMs,
        maxRetries: params.maxRetries,
        retryBaseDelayMs: params.retryBaseDelayMs,
    });

    return Array.isArray(data.results) ? data.results : [];
}

export function resolveOfferIdToLocalProductId(
    offerId: string | undefined | null,
    localProducts: readonly LocalCatalogProductRef[]
): number | null {
    if (!offerId) return null;
    const raw = offerId.trim();
    if (!raw) return null;

    // Suporta offerId direto ("35", "14-M") e resource names v1/v1beta ("accounts/123/products/pt~BR~35", "online~pt~BR~35", "online:pt:BR:35")
    const withoutAccountPath = raw.includes('/products/') ? raw.split('/products/').pop() || raw : raw;
    const candidates = new Set<string>([withoutAccountPath]);
    if (withoutAccountPath.includes('~')) {
        const lastSegment = withoutAccountPath.split('~').pop()?.trim();
        if (lastSegment) candidates.add(lastSegment);
    }
    if (withoutAccountPath.includes(':')) {
        const lastSegment = withoutAccountPath.split(':').pop()?.trim();
        if (lastSegment) candidates.add(lastSegment);
    }

    const validIds = new Set(localProducts.map((item) => item.id));

    for (const candidate of candidates) {
        if (/^\d+$/.test(candidate)) {
            const directId = Number(candidate);
            if (validIds.has(directId)) return directId;
        }

        const variantPrefixMatch = candidate.match(/^(\d+)-/);
        if (variantPrefixMatch) {
            const baseId = Number(variantPrefixMatch[1]);
            if (validIds.has(baseId)) return baseId;
        }

        for (const product of localProducts) {
            if (product.item_group_id && candidate.startsWith(`${product.item_group_id}-`)) {
                return product.id;
            }
        }
    }

    return null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOwnField(obj: Record<string, unknown>, key: string): boolean {
    return Object.prototype.hasOwnProperty.call(obj, key);
}

function isNonEmptyString(value: unknown): value is string {
    return typeof value === 'string' && value.trim().length > 0;
}

function isOptionalString(value: unknown): value is string | undefined {
    return value === undefined || typeof value === 'string';
}

function isOptionalStringArray(value: unknown): value is string[] | undefined {
    return value === undefined || (Array.isArray(value) && value.every((item) => isNonEmptyString(item)));
}

function sanitizeCountryList(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    const seen = new Set<string>();
    for (const entry of value) {
        if (isNonEmptyString(entry)) {
            seen.add(entry.trim().toUpperCase());
        }
    }
    return Array.from(seen).sort();
}

const ISO2_COUNTRY_RE = /^[A-Z]{2}$/;

function normalizeIso2Country(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const c = value.trim().toUpperCase();
    return ISO2_COUNTRY_RE.test(c) ? c : null;
}

/**
 * Extrai países ISO-2 explicitamente atribuídos a uma issue dentro de um reportingContext.
 * Nunca infere países a partir de destinationStatuses.approvedCountries.
 */
function extractExplicitIssueCountriesForContext(
    issue: GoogleMerchantItemIssue,
    reportingContext: string
): string[] {
    const out = new Set<string>();
    if (Array.isArray(issue.applicableCountries)) {
        for (const entry of issue.applicableCountries) {
            const c = normalizeIso2Country(entry);
            if (c) out.add(c);
        }
    }
    const sev = issue.severity;
    if (sev && typeof sev === 'object' && Array.isArray(sev.severityPerReportingContext)) {
        for (const perCtx of sev.severityPerReportingContext) {
            if (!perCtx || (perCtx.reportingContext ?? '').trim() !== reportingContext) continue;
            if (Array.isArray(perCtx.disapprovedCountries)) {
                for (const entry of perCtx.disapprovedCountries) {
                    const c = normalizeIso2Country(entry);
                    if (c) out.add(c);
                }
            }
            if (Array.isArray(perCtx.demotedCountries)) {
                for (const entry of perCtx.demotedCountries) {
                    const c = normalizeIso2Country(entry);
                    if (c) out.add(c);
                }
            }
        }
    }
    return Array.from(out).sort();
}

/**
 * Detecta entradas malformadas na lista `products` da Google Merchant API:
 * não é plain object ou não possui nem `offerId` nem `name` válidos.
 */
export function isMalformedGoogleProductEntry(value: unknown): boolean {
    if (!isPlainObject(value)) return true;
    return !isNonEmptyString(value.offerId) && !isNonEmptyString(value.name);
}

function isValidDestinationStatusEntry(entry: unknown): entry is GoogleMerchantDestinationStatus {
    if (!isPlainObject(entry)) return false;
    if (!isNonEmptyString(entry.reportingContext)) return false;
    if (!isOptionalStringArray(entry.approvedCountries)) return false;
    if (!isOptionalStringArray(entry.pendingCountries)) return false;
    if (!isOptionalStringArray(entry.disapprovedCountries)) return false;
    return true;
}

function isValidItemLevelIssueEntry(entry: unknown): entry is GoogleMerchantItemIssue {
    if (!isPlainObject(entry)) return false;

    if (
        !isOptionalString(entry.code) ||
        !isOptionalString(entry.attribute) ||
        !isOptionalString(entry.reportingContext) ||
        !isOptionalString(entry.description) ||
        !isOptionalString(entry.detail) ||
        !isOptionalString(entry.resolution) ||
        !isOptionalString(entry.documentation)
    ) {
        return false;
    }

    if (!isOptionalStringArray(entry.applicableCountries)) {
        return false;
    }

    let hasTypeSignal = false;
    if (entry.type !== undefined) {
        if (!isPlainObject(entry.type)) return false;
        if (
            !isOptionalString(entry.type.code) ||
            !isOptionalString(entry.type.canonicalAttribute) ||
            !isOptionalString(entry.type.reportingContext)
        ) {
            return false;
        }
        hasTypeSignal =
            isNonEmptyString(entry.type.code) ||
            isNonEmptyString(entry.type.canonicalAttribute) ||
            isNonEmptyString(entry.type.reportingContext);
    }

    let hasSeveritySignal = false;
    if (entry.severity !== undefined) {
        if (typeof entry.severity === 'string') {
            if (!isNonEmptyString(entry.severity)) return false;
            hasSeveritySignal = true;
        } else if (isPlainObject(entry.severity)) {
            if (!isOptionalString(entry.severity.aggregatedSeverity)) return false;
            if (isNonEmptyString(entry.severity.aggregatedSeverity)) {
                hasSeveritySignal = true;
            }
            if (entry.severity.severityPerReportingContext !== undefined) {
                if (!Array.isArray(entry.severity.severityPerReportingContext)) return false;
                for (const perCtx of entry.severity.severityPerReportingContext) {
                    if (!isPlainObject(perCtx)) return false;
                    if (!isOptionalString(perCtx.reportingContext) || !isOptionalString(perCtx.severity)) {
                        return false;
                    }
                    if (!isOptionalStringArray(perCtx.disapprovedCountries) || !isOptionalStringArray(perCtx.demotedCountries)) {
                        return false;
                    }
                    if (
                        isNonEmptyString(perCtx.reportingContext) ||
                        isNonEmptyString(perCtx.severity) ||
                        (Array.isArray(perCtx.disapprovedCountries) && perCtx.disapprovedCountries.length > 0) ||
                        (Array.isArray(perCtx.demotedCountries) && perCtx.demotedCountries.length > 0)
                    ) {
                        hasSeveritySignal = true;
                    }
                }
            }
        } else {
            return false;
        }
    }

    return (
        isNonEmptyString(entry.code) ||
        isNonEmptyString(entry.description) ||
        isNonEmptyString(entry.detail) ||
        isNonEmptyString(entry.attribute) ||
        isNonEmptyString(entry.reportingContext) ||
        hasTypeSignal ||
        hasSeveritySignal
    );
}

/**
 * Normaliza productStatus no limite de entrada respeitando semântica ProtoJSON v1:
 * omite itemLevelIssues somente como [] legítimo quando productStatus é válido e a resposta não foi projetada.
 */
export function normalizeGoogleProductStatus(
    rawProductStatus: unknown,
    options?: MerchantProductStatusNormalizationOptions
): NormalizedProductStatusQuality {
    const responseProjected = options?.responseProjected === true;

    if (rawProductStatus === undefined || !isPlainObject(rawProductStatus)) {
        return {
            productStatusState: rawProductStatus === undefined ? 'missing' : 'invalid',
            destinationStatusesState: 'missing_product_status',
            itemLevelIssuesState: 'missing_product_status',
            hasProductStatus: false,
            hasValidDestinationStatuses: false,
            hasCompleteItemLevelIssues: false,
            isCompleteObservation: false,
            responseProjected,
            malformedDestinationElementsCount: 0,
            malformedIssueElementsCount: 0,
            destinations: [],
            issues: [],
        };
    }

    let destinationStatusesState: DestinationStatusesFieldState;
    let hasValidDestinationStatuses = false;
    let malformedDestinationElementsCount = 0;
    const destinations: GoogleMerchantDestinationStatus[] = [];

    if (!hasOwnField(rawProductStatus, 'destinationStatuses') || rawProductStatus.destinationStatuses === undefined) {
        destinationStatusesState = 'omitted';
        hasValidDestinationStatuses = false;
    } else if (!Array.isArray(rawProductStatus.destinationStatuses)) {
        destinationStatusesState = 'invalid_type';
        hasValidDestinationStatuses = false;
    } else if (rawProductStatus.destinationStatuses.length === 0) {
        destinationStatusesState = 'present_empty';
        hasValidDestinationStatuses = true;
    } else {
        for (const entry of rawProductStatus.destinationStatuses) {
            if (isValidDestinationStatusEntry(entry)) {
                destinations.push(entry);
            } else {
                malformedDestinationElementsCount += 1;
            }
        }
        if (malformedDestinationElementsCount > 0) {
            destinationStatusesState = 'invalid_elements';
            hasValidDestinationStatuses = false;
        } else {
            destinationStatusesState = 'present';
            hasValidDestinationStatuses = true;
        }
    }

    let itemLevelIssuesState: ItemLevelIssuesFieldState;
    let hasCompleteItemLevelIssues = false;
    let malformedIssueElementsCount = 0;
    const issues: GoogleMerchantItemIssue[] = [];

    if (!hasOwnField(rawProductStatus, 'itemLevelIssues') || rawProductStatus.itemLevelIssues === undefined) {
        if (responseProjected) {
            itemLevelIssuesState = 'projected_untrusted';
            hasCompleteItemLevelIssues = false;
        } else {
            itemLevelIssuesState = 'omitted_protojson';
            hasCompleteItemLevelIssues = true;
        }
    } else if (!Array.isArray(rawProductStatus.itemLevelIssues)) {
        itemLevelIssuesState = 'invalid_type';
        hasCompleteItemLevelIssues = false;
    } else if (rawProductStatus.itemLevelIssues.length === 0) {
        itemLevelIssuesState = 'present_empty';
        hasCompleteItemLevelIssues = true;
    } else {
        for (const entry of rawProductStatus.itemLevelIssues) {
            if (isValidItemLevelIssueEntry(entry)) {
                issues.push(entry);
            } else {
                malformedIssueElementsCount += 1;
            }
        }
        if (malformedIssueElementsCount > 0) {
            itemLevelIssuesState = 'invalid_elements';
            hasCompleteItemLevelIssues = false;
        } else {
            itemLevelIssuesState = 'present_non_empty';
            hasCompleteItemLevelIssues = true;
        }
    }

    return {
        productStatusState: 'valid',
        destinationStatusesState,
        itemLevelIssuesState,
        hasProductStatus: true,
        hasValidDestinationStatuses,
        hasCompleteItemLevelIssues,
        isCompleteObservation: hasValidDestinationStatuses && hasCompleteItemLevelIssues,
        responseProjected,
        malformedDestinationElementsCount,
        malformedIssueElementsCount,
        destinations,
        issues,
    };
}

/**
 * Resume contextos observados e países aprovados/pendentes/reprovados sem presumir destinos ausentes.
 */
export function summarizeDestinationStatuses(
    destinations: readonly GoogleMerchantDestinationStatus[]
): NormalizedDestinationStatusesSummary {
    const contextMap = new Map<
        string,
        {
            approved: Set<string>;
            pending: Set<string>;
            disapproved: Set<string>;
        }
    >();

    for (const dest of destinations) {
        const ctx = typeof dest?.reportingContext === 'string' ? dest.reportingContext.trim() : '';
        if (!ctx) continue;
        let bucket = contextMap.get(ctx);
        if (!bucket) {
            bucket = {
                approved: new Set<string>(),
                pending: new Set<string>(),
                disapproved: new Set<string>(),
            };
            contextMap.set(ctx, bucket);
        }
        for (const c of sanitizeCountryList(dest.approvedCountries)) bucket.approved.add(c);
        for (const c of sanitizeCountryList(dest.pendingCountries)) bucket.pending.add(c);
        for (const c of sanitizeCountryList(dest.disapprovedCountries)) bucket.disapproved.add(c);
    }

    const observedContexts = Array.from(contextMap.keys()).sort();
    const approvedCountriesByContext: Record<string, string[]> = {};
    const pendingCountriesByContext: Record<string, string[]> = {};
    const disapprovedCountriesByContext: Record<string, string[]> = {};
    const byContext: DestinationContextSummaryEntry[] = [];

    for (const ctx of observedContexts) {
        const bucket = contextMap.get(ctx)!;
        const approvedCountries = Array.from(bucket.approved).sort();
        const pendingCountries = Array.from(bucket.pending).sort();
        const disapprovedCountries = Array.from(bucket.disapproved).sort();

        if (approvedCountries.length > 0) approvedCountriesByContext[ctx] = approvedCountries;
        if (pendingCountries.length > 0) pendingCountriesByContext[ctx] = pendingCountries;
        if (disapprovedCountries.length > 0) disapprovedCountriesByContext[ctx] = disapprovedCountries;

        let status: NormalizedApprovalStatus = 'unknown';
        if (disapprovedCountries.length > 0 && approvedCountries.length > 0) status = 'limited';
        else if (disapprovedCountries.length > 0) status = 'disapproved';
        else if (approvedCountries.length > 0 && pendingCountries.length > 0) status = 'limited';
        else if (approvedCountries.length > 0) status = 'approved';
        else if (pendingCountries.length > 0) status = 'pending';

        byContext.push({
            reportingContext: ctx,
            approvedCountries,
            pendingCountries,
            disapprovedCountries,
            status,
        });
    }

    return {
        observedContexts,
        approvedCountriesByContext,
        pendingCountriesByContext,
        disapprovedCountriesByContext,
        hasShoppingAdsObserved: observedContexts.includes('SHOPPING_ADS'),
        byContext,
    };
}

function classifyApprovalStatus(
    destinations: GoogleMerchantDestinationStatus[],
    issues: GoogleMerchantItemIssue[]
): NormalizedApprovalStatus {
    let hasApproved = false;
    let hasPending = false;
    let hasDisapproved = false;

    for (const dest of destinations) {
        if (Array.isArray(dest.disapprovedCountries) && dest.disapprovedCountries.length > 0) {
            hasDisapproved = true;
        }
        if (Array.isArray(dest.approvedCountries) && dest.approvedCountries.length > 0) {
            hasApproved = true;
        }
        if (Array.isArray(dest.pendingCountries) && dest.pendingCountries.length > 0) {
            hasPending = true;
        }
    }

    if (hasDisapproved && hasApproved) return 'limited';
    if (hasDisapproved) return 'disapproved';
    if (hasApproved && hasPending) return 'limited';
    if (hasApproved) return 'approved';
    if (hasPending) return 'pending';
    if (issues.some((issue) => classifyIssueSeverity(issue) === 'error')) {
        return 'disapproved';
    }
    return 'unknown';
}

function classifyIssueSeverity(issue: GoogleMerchantItemIssue): 'error' | 'warning' | 'info' {
    if (typeof issue.severity === 'string') {
        const direct = issue.severity.toUpperCase();
        if (direct.includes('DISAPPROVED') || direct === 'ERROR') return 'error';
        if (direct.includes('DEMOTED') || direct === 'WARNING') return 'warning';
        return 'info';
    }

    const aggregated = (issue.severity?.aggregatedSeverity || '').toUpperCase();
    if (aggregated.includes('DISAPPROVED')) return 'error';
    if (aggregated.includes('DEMOTED')) return 'warning';

    const perContext = issue.severity?.severityPerReportingContext || [];
    for (const entry of perContext) {
        const sev = (entry.severity || '').toUpperCase();
        if (sev.includes('DISAPPROVED') || (Array.isArray(entry.disapprovedCountries) && entry.disapprovedCountries.length > 0)) {
            return 'error';
        }
        if (sev.includes('DEMOTED') || (Array.isArray(entry.demotedCountries) && entry.demotedCountries.length > 0)) {
            return 'warning';
        }
    }
    return 'info';
}

const SEVERITY_RANK: Record<'info' | 'warning' | 'error', number> = {
    info: 1,
    warning: 2,
    error: 3,
};

function extractIssueReportingContexts(
    issue: GoogleMerchantItemIssue
): Array<{ reportingContext: string; severity: 'error' | 'warning' | 'info' }> {
    const baseSeverity = classifyIssueSeverity(issue);
    const contextMap = new Map<string, 'error' | 'warning' | 'info'>();

    const recordContext = (rawCtx: string | undefined, sev: 'error' | 'warning' | 'info') => {
        const ctx = typeof rawCtx === 'string' ? rawCtx.trim() : '';
        if (!ctx) return;
        const prev = contextMap.get(ctx);
        if (!prev || SEVERITY_RANK[sev] > SEVERITY_RANK[prev]) {
            contextMap.set(ctx, sev);
        }
    };

    const perContext =
        typeof issue.severity === 'object' ? issue.severity?.severityPerReportingContext : undefined;
    if (Array.isArray(perContext)) {
        for (const entry of perContext) {
            const rawSev = (entry?.severity || '').toUpperCase();
            let entrySev: 'error' | 'warning' | 'info' = baseSeverity;
            if (
                rawSev.includes('DISAPPROVED') ||
                rawSev === 'ERROR' ||
                (Array.isArray(entry?.disapprovedCountries) && entry.disapprovedCountries.length > 0)
            ) {
                entrySev = 'error';
            } else if (
                rawSev.includes('DEMOTED') ||
                rawSev === 'WARNING' ||
                (Array.isArray(entry?.demotedCountries) && entry.demotedCountries.length > 0)
            ) {
                entrySev = 'warning';
            } else if (rawSev) {
                entrySev = 'info';
            }
            recordContext(entry?.reportingContext, entrySev);
        }
    }

    recordContext(issue.reportingContext, baseSeverity);
    recordContext(issue.type?.reportingContext, baseSeverity);

    if (contextMap.size === 0) {
        contextMap.set('GENERAL', baseSeverity);
    }

    return Array.from(contextMap.entries()).map(([reportingContext, severity]) => ({
        reportingContext,
        severity,
    }));
}

export function mapGoogleProductToStatusAndIssues(
    googleProduct: GoogleMerchantProductRecord,
    localProducts: readonly LocalCatalogProductRef[],
    accountId = '',
    options?: MerchantProductStatusNormalizationOptions
): {
    statusRow: NormalizedMerchantProductStatusRow | null;
    issues: NormalizedMerchantIssueRow[];
    matchedLocalId: number | null;
    isMalformedProductEntry: boolean;
    hasProductStatus: boolean;
    hasValidDestinationStatuses: boolean;
    hasCompleteItemLevelIssues: boolean;
    isCompleteObservation: boolean;
    productStatusState: ProductStatusFieldState;
    destinationStatusesState: DestinationStatusesFieldState;
    itemLevelIssuesState: ItemLevelIssuesFieldState;
    destinationSummary: NormalizedDestinationStatusesSummary;
    destinations: GoogleMerchantDestinationStatus[];
    rawIssues: GoogleMerchantItemIssue[];
    observedReportingContexts: string[];
    reconcilableReportingContexts: string[];
} {
    const isMalformedProductEntry = isMalformedGoogleProductEntry(googleProduct);
    const safeProduct = isPlainObject(googleProduct)
        ? (googleProduct as GoogleMerchantProductRecord)
        : ({} as GoogleMerchantProductRecord);
    const offerId = typeof safeProduct.offerId === 'string' ? safeProduct.offerId.trim() : '';
    const cleanAccountId = accountId.trim().replace(/^accounts\//, '');
    const matchedLocalId = resolveOfferIdToLocalProductId(offerId, localProducts);

    const normalizedStatus = normalizeGoogleProductStatus(safeProduct.productStatus, options);
    const {
        hasProductStatus,
        hasValidDestinationStatuses,
        hasCompleteItemLevelIssues,
        isCompleteObservation,
        productStatusState,
        destinationStatusesState,
        itemLevelIssuesState,
        destinations,
        issues: rawIssues,
    } = normalizedStatus;

    const destinationSummary = summarizeDestinationStatuses(destinations);
    const approvalStatus = classifyApprovalStatus(destinations, rawIssues);
    const scopeKey = buildIssueScopeKey(matchedLocalId);

    const normalizedIssues: NormalizedMerchantIssueRow[] = rawIssues.flatMap((issue, index) => {
        const attribute = issue.attribute || issue.type?.canonicalAttribute || null;
        const contexts = extractIssueReportingContexts(issue);

        return contexts.flatMap(({ reportingContext, severity }) => {
            const rawCode =
                issue.code ||
                issue.type?.code ||
                [attribute || 'general', reportingContext, issue.description || `issue_${index}`]
                    .join('_')
                    .toLowerCase()
                    .replace(/[^a-z0-9_]+/g, '_')
                    .slice(0, 70);

            const code = matchedLocalId ? rawCode : `${rawCode}__${(offerId || 'unmatched').slice(0, 32)}`;
            const explicitCountries = extractExplicitIssueCountriesForContext(issue, reportingContext);
            const targetCountries: Array<string | null> =
                explicitCountries.length > 0 ? explicitCountries : [null];

            return targetCountries.map((country) => {
                const issueKey = buildMerchantIssueKey({
                    accountId: cleanAccountId || 'default',
                    scopeKey,
                    reportingContext,
                    country,
                    attribute,
                    code,
                });

                return {
                    produto_id: matchedLocalId,
                    scope_key: scopeKey,
                    account_id: cleanAccountId,
                    reporting_context: reportingContext,
                    country,
                    issue_key: issueKey,
                    source: 'google_merchant_api' as const,
                    code,
                    severity,
                    attribute,
                    title: issue.description || `Pendência Google (${reportingContext})`,
                    detail: issue.detail || (offerId ? `Offer ID no Google: ${offerId}` : null),
                    resolution_hint: issue.resolution || issue.documentation || null,
                };
            });
        });
    });

    const observedContextSet = new Set<string>();
    for (const ctx of destinationSummary.observedContexts) {
        if (ctx.toUpperCase() !== 'GENERAL') {
            observedContextSet.add(ctx);
        }
    }
    for (const issue of normalizedIssues) {
        const ctx = issue.reporting_context.trim();
        if (ctx && ctx.toUpperCase() !== 'GENERAL') {
            observedContextSet.add(ctx);
        }
    }
    const observedReportingContexts = Array.from(observedContextSet);

    const reconcilableSet = new Set<string>();
    if (isCompleteObservation && hasProductStatus && hasValidDestinationStatuses && hasCompleteItemLevelIssues) {
        for (const dest of destinations) {
            const ctx = typeof dest?.reportingContext === 'string' ? dest.reportingContext.trim() : '';
            if (!ctx || ctx.toUpperCase() === 'GENERAL') continue;

            const approved = Array.isArray(dest.approvedCountries) ? dest.approvedCountries.length : 0;
            const pending = Array.isArray(dest.pendingCountries) ? dest.pendingCountries.length : 0;
            const disapproved = Array.isArray(dest.disapprovedCountries) ? dest.disapprovedCountries.length : 0;

            // Contexto apenas pendente ou sem confirmação de país não permite encerrar issues antigos.
            if (pending > 0 && approved === 0 && disapproved === 0) {
                continue;
            }

            if (disapproved > 0) {
                const hasErrorForCtx = normalizedIssues.some(
                    (i) => i.reporting_context === ctx && i.severity === 'error'
                );
                if (!hasErrorForCtx) {
                    continue;
                }
                reconcilableSet.add(ctx);
                continue;
            }

            if (approved > 0 && pending === 0) {
                reconcilableSet.add(ctx);
            }
        }
    }
    const reconcilableReportingContexts = Array.from(reconcilableSet);

    if (matchedLocalId === null) {
        return {
            statusRow: null,
            issues: normalizedIssues,
            matchedLocalId: null,
            isMalformedProductEntry,
            hasProductStatus,
            hasValidDestinationStatuses,
            hasCompleteItemLevelIssues,
            isCompleteObservation,
            productStatusState,
            destinationStatusesState,
            itemLevelIssuesState,
            destinationSummary,
            destinations,
            rawIssues,
            observedReportingContexts,
            reconcilableReportingContexts: [],
        };
    }

    return {
        matchedLocalId,
        isMalformedProductEntry,
        hasProductStatus,
        hasValidDestinationStatuses,
        hasCompleteItemLevelIssues,
        isCompleteObservation,
        productStatusState,
        destinationStatusesState,
        itemLevelIssuesState,
        destinationSummary,
        destinations,
        rawIssues,
        observedReportingContexts,
        reconcilableReportingContexts,
        statusRow: {
            produto_id: matchedLocalId,
            account_id: cleanAccountId,
            google_offer_id: offerId || String(matchedLocalId),
            google_product_name: typeof safeProduct.name === 'string' ? safeProduct.name || null : null,
            approval_status: approvalStatus,
            destination_statuses: destinations,
            item_issues_count: normalizedIssues.length,
            raw_status_summary: {
                feedLabel: safeProduct.feedLabel || null,
                contentLanguage: safeProduct.contentLanguage || null,
                dataSource: safeProduct.dataSource || null,
                creationDate: safeProduct.productStatus?.creationDate || null,
                lastUpdateDate: safeProduct.productStatus?.lastUpdateDate || null,
                googleExpirationDate: safeProduct.productStatus?.googleExpirationDate || null,
                observedContexts: destinationSummary.observedContexts,
                approvedCountriesByContext: destinationSummary.approvedCountriesByContext,
                pendingCountriesByContext: destinationSummary.pendingCountriesByContext,
                disapprovedCountriesByContext: destinationSummary.disapprovedCountriesByContext,
                destinationStatusesState,
                itemLevelIssuesState,
                responseProjected: normalizedStatus.responseProjected,
            },
        },
        issues: normalizedIssues,
    };
}
