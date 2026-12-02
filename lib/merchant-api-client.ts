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
    description: string;
}

export const MERCHANT_API_OPERATIONS: Record<MerchantApiOperationId, MerchantApiOperationPolicy> = {
    list_products: {
        id: 'list_products',
        kind: 'read',
        method: 'GET',
        endpointTemplate: '/products/v1/accounts/{account}/products',
        description: 'Lista produtos processados e productStatus no Google Merchant Center.',
    },
    get_product: {
        id: 'get_product',
        kind: 'read',
        method: 'GET',
        endpointTemplate: '/products/v1/accounts/{account}/products/{product}',
        description: 'Consulta detalhes e status de um produto específico no GMC.',
    },
    search_reports: {
        id: 'search_reports',
        kind: 'read',
        method: 'POST',
        endpointTemplate: '/reports/v1/accounts/{account}/reports:search',
        description: 'Consulta MCQL somente leitura (usa POST conforme especificação oficial Google).',
    },
    list_data_sources: {
        id: 'list_data_sources',
        kind: 'read',
        method: 'GET',
        endpointTemplate: '/datasources/v1/accounts/{account}/dataSources',
        description: 'Lista fontes de dados cadastradas na conta Merchant Center.',
    },
    insert_product_input: {
        id: 'insert_product_input',
        kind: 'write',
        method: 'POST',
        endpointTemplate: '/products/v1/accounts/{account}/productInputs:insert',
        description: 'Escrita em productInputs (BLOQUEADO na fase Alpha).',
    },
    patch_product_input: {
        id: 'patch_product_input',
        kind: 'write',
        method: 'PATCH',
        endpointTemplate: '/products/v1/accounts/{account}/productInputs/{productInput}',
        description: 'Atualização em productInputs (BLOQUEADO na fase Alpha).',
    },
    delete_product_input: {
        id: 'delete_product_input',
        kind: 'write',
        method: 'DELETE',
        endpointTemplate: '/products/v1/accounts/{account}/productInputs/{productInput}',
        description: 'Remoção de productInput (BLOQUEADO na fase Alpha).',
    },
    update_data_source: {
        id: 'update_data_source',
        kind: 'write',
        method: 'PATCH',
        endpointTemplate: '/datasources/v1/accounts/{account}/dataSources/{dataSource}',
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

export function assertMerchantApiOperationAllowed(
    operation: MerchantApiOperationId,
    syncMode: MerchantSyncMode,
    writeFeatureFlagEnabled = false
): MerchantApiOperationPolicy {
    const policy = MERCHANT_API_OPERATIONS[operation];
    if (!policy) {
        throw new Error(`Operação Merchant API desconhecida: ${String(operation)}`);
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
const DEFAULT_API_TIMEOUT_MS = 10000;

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

async function performAuthorizedMerchantRequest<T>(params: {
    operation: MerchantApiOperationId;
    syncMode: MerchantSyncMode;
    writeFeatureFlagEnabled?: boolean;
    path: string;
    accessToken: string;
    body?: unknown;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
}): Promise<T> {
    const policy = assertMerchantApiOperationAllowed(
        params.operation,
        params.syncMode,
        params.writeFeatureFlagEnabled
    );

    const fetchFn = params.fetchImpl ?? fetch;
    const timeoutMs = Math.min(15000, Math.max(2000, params.timeoutMs ?? DEFAULT_API_TIMEOUT_MS));
    const url = `${MERCHANT_API_BASE_URL}${params.path}`;

    const response = await fetchFn(url, {
        method: policy.method,
        headers: {
            Authorization: `Bearer ${params.accessToken}`,
            Accept: 'application/json',
            ...(params.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(params.body !== undefined ? { body: JSON.stringify(params.body) } : {}),
        signal: typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal ? AbortSignal.timeout(timeoutMs) : undefined,
        cache: 'no-store',
    });

    if (!response.ok) {
        const rawErr = await response.text().catch(() => '');
        throw new Error(
            `Google Merchant API (${policy.id}) retornou HTTP ${response.status}: ${redactSensitiveText(rawErr).slice(0, 260)}`
        );
    }

    return (await response.json()) as T;
}

export async function fetchMerchantAccountProducts(params: {
    accountId: string;
    accessToken: string;
    syncMode?: MerchantSyncMode;
    pageSize?: number;
    maxPages?: number;
    fetchImpl?: typeof fetch;
}): Promise<{
    products: GoogleMerchantProductRecord[];
    pagesFetched: number;
    complete: boolean;
    truncatedByMaxPages: boolean;
}> {
    const account = sanitizeAccountId(params.accountId);
    const syncMode = params.syncMode ?? 'xml_primary_api_readonly';
    const pageSize = Math.min(250, Math.max(10, params.pageSize ?? 100));
    const maxPages = Math.min(20, Math.max(1, params.maxPages ?? 5));

    const products: GoogleMerchantProductRecord[] = [];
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
        });

        pagesFetched += 1;
        if (Array.isArray(data.products)) {
            products.push(...data.products);
        }

        if (!data.nextPageToken) {
            complete = true;
            break;
        }
        pageToken = data.nextPageToken;
        if (page === maxPages - 1) {
            truncatedByMaxPages = true;
        }
    }

    return { products, pagesFetched, complete, truncatedByMaxPages };
}

export async function listMerchantDataSources(params: {
    accountId: string;
    accessToken: string;
    syncMode?: MerchantSyncMode;
    fetchImpl?: typeof fetch;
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
    });

    return Array.isArray(data.dataSources) ? data.dataSources : [];
}

export async function searchMerchantReports(params: {
    accountId: string;
    accessToken: string;
    query: string;
    syncMode?: MerchantSyncMode;
    pageSize?: number;
    fetchImpl?: typeof fetch;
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
    if (hasApproved) return 'approved';
    if (hasPending) return 'pending';
    if (issues.some((issue) => JSON.stringify(issue).toUpperCase().includes('DISAPPROVED'))) {
        return 'disapproved';
    }
    return destinations.length > 0 ? 'pending' : 'unknown';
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
    accountId = ''
): {
    statusRow: NormalizedMerchantProductStatusRow | null;
    issues: NormalizedMerchantIssueRow[];
    matchedLocalId: number | null;
    hasProductStatus: boolean;
    hasCompleteItemLevelIssues: boolean;
    observedReportingContexts: string[];
    reconcilableReportingContexts: string[];
} {
    const offerId = (googleProduct.offerId || '').trim();
    const cleanAccountId = accountId.trim().replace(/^accounts\//, '');
    const matchedLocalId = resolveOfferIdToLocalProductId(offerId, localProducts);
    const hasDestinationStatuses = Array.isArray(googleProduct.productStatus?.destinationStatuses);
    const destinations = hasDestinationStatuses
        ? googleProduct.productStatus!.destinationStatuses!
        : [];
    const hasProductStatus = Boolean(googleProduct.productStatus && hasDestinationStatuses);
    const hasCompleteItemLevelIssues = Boolean(
        hasProductStatus && Array.isArray(googleProduct.productStatus?.itemLevelIssues)
    );
    const rawIssues = hasCompleteItemLevelIssues
        ? googleProduct.productStatus!.itemLevelIssues!
        : [];

    const approvalStatus = classifyApprovalStatus(destinations, rawIssues);
    const scopeKey = buildIssueScopeKey(matchedLocalId);

    const normalizedIssues: NormalizedMerchantIssueRow[] = rawIssues.flatMap((issue, index) => {
        const attribute = issue.attribute || issue.type?.canonicalAttribute || null;
        const contexts = extractIssueReportingContexts(issue);

        return contexts.map(({ reportingContext, severity }) => {
            const rawCode =
                issue.code ||
                issue.type?.code ||
                [attribute || 'general', reportingContext, issue.description || `issue_${index}`]
                    .join('_')
                    .toLowerCase()
                    .replace(/[^a-z0-9_]+/g, '_')
                    .slice(0, 70);

            const code = matchedLocalId ? rawCode : `${rawCode}__${(offerId || 'unmatched').slice(0, 32)}`;
            const issueKey = buildMerchantIssueKey({
                accountId: cleanAccountId || 'default',
                scopeKey,
                reportingContext,
                attribute,
                code,
            });

            return {
                produto_id: matchedLocalId,
                scope_key: scopeKey,
                account_id: cleanAccountId,
                reporting_context: reportingContext,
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

    const observedContextSet = new Set<string>();
    for (const dest of destinations) {
        const ctx = typeof dest?.reportingContext === 'string' ? dest.reportingContext.trim() : '';
        if (ctx && ctx.toUpperCase() !== 'GENERAL') {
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
    if (hasProductStatus && hasCompleteItemLevelIssues) {
        for (const dest of destinations) {
            const ctx = typeof dest?.reportingContext === 'string' ? dest.reportingContext.trim() : '';
            if (!ctx || ctx.toUpperCase() === 'GENERAL') continue;

            const approved = Array.isArray(dest.approvedCountries) ? dest.approvedCountries.length : 0;
            const pending = Array.isArray(dest.pendingCountries) ? dest.pendingCountries.length : 0;
            const disapproved = Array.isArray(dest.disapprovedCountries) ? dest.disapprovedCountries.length : 0;

            // Contexto apenas pendente sem confirmacao nao permite encerrar issues antigos.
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
            hasProductStatus,
            hasCompleteItemLevelIssues,
            observedReportingContexts,
            reconcilableReportingContexts: [],
        };
    }

    return {
        matchedLocalId,
        hasProductStatus,
        hasCompleteItemLevelIssues,
        observedReportingContexts,
        reconcilableReportingContexts,
        statusRow: {
            produto_id: matchedLocalId,
            account_id: cleanAccountId,
            google_offer_id: offerId || String(matchedLocalId),
            google_product_name: googleProduct.name || null,
            approval_status: approvalStatus,
            destination_statuses: destinations,
            item_issues_count: normalizedIssues.length,
            raw_status_summary: {
                feedLabel: googleProduct.feedLabel || null,
                contentLanguage: googleProduct.contentLanguage || null,
                dataSource: googleProduct.dataSource || null,
                creationDate: googleProduct.productStatus?.creationDate || null,
                lastUpdateDate: googleProduct.productStatus?.lastUpdateDate || null,
                googleExpirationDate: googleProduct.productStatus?.googleExpirationDate || null,
            },
        },
        issues: normalizedIssues,
    };
}
