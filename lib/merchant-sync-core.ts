export function isMerchant3AlphaFeatureEnabled(
    env: Record<string, string | undefined> = typeof process !== 'undefined' ? process.env : {}
): boolean {
    const raw = env.MERCHANT_3_ALPHA_ENABLED?.trim().toLowerCase();
    // Em produção é fail-closed: permanece desativada até MERCHANT_3_ALPHA_ENABLED=true explícito.
    if (env.NODE_ENV === 'production') {
        return raw === 'true' || raw === '1';
    }
    // Em desenvolvimento local fica liberada para leitura, salvo desativação explícita.
    return raw !== 'false' && raw !== '0';
}

export function computeExponentialBackoffMs(
    attempt: number,
    baseMs = 15000,
    maxMs = 3600000
): number {
    const safeAttempt = Math.max(1, Math.floor(attempt));
    const delay = baseMs * Math.pow(2, safeAttempt);
    return Math.min(maxMs, Math.max(baseMs, Math.floor(delay)));
}

export function isJobLeaseExpired(
    leaseExpiresAt: string | Date | null | undefined,
    nowMs = Date.now()
): boolean {
    if (!leaseExpiresAt) return false;
    const expiresMs =
        leaseExpiresAt instanceof Date ? leaseExpiresAt.getTime() : Date.parse(leaseExpiresAt);
    if (!Number.isFinite(expiresMs)) return false;
    return expiresMs < nowMs;
}

export function buildSyncIdempotencyKey(
    provider: string,
    jobType: string,
    bucketKey: string
): string {
    const clean = (value: string) =>
        value
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9:_-]+/g, '-')
            .slice(0, 64);

    return `${clean(provider)}:${clean(jobType)}:${clean(bucketKey)}`;
}

export function buildIssueScopeKey(produtoId: number | null | undefined): string {
    if (typeof produtoId === 'number' && Number.isSafeInteger(produtoId) && produtoId > 0) {
        return String(produtoId);
    }
    return 'global';
}

export function buildMerchantIssueKey(params: {
    accountId: string;
    scopeKey: string;
    reportingContext?: string | null;
    country?: string | null;
    attribute?: string | null;
    code: string;
}): string {
    const clean = (value: string | null | undefined, fallback: string, maxLen = 64) =>
        (value || fallback)
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9_-]+/g, '_')
            .replace(/^_+|_+$/g, '')
            .slice(0, maxLen) || fallback;

    const parts = [
        clean(params.accountId, 'default', 24),
        clean(params.scopeKey, 'global', 32),
        clean(params.reportingContext, 'GENERAL', 32),
        clean(params.attribute, 'general', 40),
        clean(params.code, 'issue', 80),
    ];

    const normalizedCountry =
        typeof params.country === 'string' && /^[A-Za-z]{2}$/.test(params.country.trim())
            ? params.country.trim().toLowerCase()
            : null;
    if (normalizedCountry) {
        parts.push(normalizedCountry);
    }

    return parts.join('::');
}

export interface GranularReconciliationScope {
    account_id: string;
    scope_key: string;
    produto_id: number;
    reporting_context: string;
    country?: string | null;
}

export interface ProductReconciliationObservation {
    produtoId: number | null;
    hasProductStatus: boolean;
    hasCompleteItemLevelIssues?: boolean;
    reportingContexts: string[];
}

export interface GranularReconciliationPlan {
    eligible: boolean;
    scopes: GranularReconciliationScope[];
    reason: string;
}

/**
 * Alpha.3: constroi escopos granulares (account_id, produto_id, scope_key, reporting_context)
 * somente para produtos mapeados e contextos explicitamente retornados de forma completa.
 * Nunca usa percentual de cobertura para fechar issues de outros produtos, nao mapeados ou globais.
 */
export function buildGranularReconciliationPlan(params: {
    hasApiErrors?: boolean;
    paginationComplete: boolean;
    truncatedByMaxPages: boolean;
    /** Beta A03: resposta com projecao/field mask nunca autoriza reconciliacao. */
    responseProjected?: boolean;
    /** Gate 1.1 F03: entradas malformadas impedem comprovar completude. */
    malformedProductEntriesCount?: number;
    /** Gate 1.1 F03: produtos afetados por offerId duplicado permanecem bloqueados. */
    duplicateProductIds?: ReadonlySet<number> | readonly number[];
    dataSourcesError?: boolean;
    matchedLocalProductsCount?: number;
    currentAccountId: string;
    previousAccountId?: string | null;
    googleProductsCount: number;
    localActiveProductsCount: number;
    observations: readonly ProductReconciliationObservation[];
}): GranularReconciliationPlan {
    if (params.responseProjected === true) {
        return {
            eligible: false,
            scopes: [],
            reason: 'Resposta projetada (fields/readMask/fieldMask) não comprova ausência de issues; reconciliação bloqueada.',
        };
    }
    if (params.hasApiErrors) {
        return {
            eligible: false,
            scopes: [],
            reason: 'Consulta retornou erros de API; reconciliação granular bloqueada para preservar issues existentes.',
        };
    }

    if (!params.paginationComplete || params.truncatedByMaxPages) {
        return {
            eligible: false,
            scopes: [],
            reason: 'Consulta paginada incompleta ou limitada por maxPages; reconciliação granular suspensa.',
        };
    }

    if ((params.malformedProductEntriesCount ?? 0) > 0) {
        return {
            eligible: false,
            scopes: [],
            reason: `Consulta contém ${params.malformedProductEntriesCount} entrada(s) de produto malformada(s); reconciliação granular bloqueada.`,
        };
    }

    const previousAccount = (params.previousAccountId || '').trim();
    const currentAccount = params.currentAccountId.trim();
    if (!currentAccount) {
        return {
            eligible: false,
            scopes: [],
            reason: 'Account ID ausente; reconciliação granular bloqueada.',
        };
    }
    if (previousAccount && previousAccount !== currentAccount) {
        return {
            eligible: false,
            scopes: [],
            reason: `Mudança de conta detectada (${previousAccount} -> ${currentAccount}); histórico anterior preservado sem auto-resolução.`,
        };
    }

    if (params.googleProductsCount === 0 && params.localActiveProductsCount > 0) {
        return {
            eligible: false,
            scopes: [],
            reason: 'API retornou lista vazia enquanto o catálogo local possui produtos ativos; tratado como ausência de dados.',
        };
    }

    if (
        params.localActiveProductsCount > 0 &&
        params.matchedLocalProductsCount !== undefined &&
        params.matchedLocalProductsCount === 0
    ) {
        return {
            eligible: false,
            scopes: [],
            reason: 'Nenhum produto local foi associado na resposta; reconciliação granular bloqueada.',
        };
    }

    const incompleteProductIds = new Set<number>();
    for (const obs of params.observations) {
        if (
            typeof obs.produtoId === 'number' &&
            Number.isSafeInteger(obs.produtoId) &&
            obs.produtoId > 0 &&
            (!obs.hasProductStatus || obs.hasCompleteItemLevelIssues !== true)
        ) {
            incompleteProductIds.add(obs.produtoId);
        }
    }
    const duplicateProductIds = new Set<number>(
        params.duplicateProductIds ? Array.from(params.duplicateProductIds) : []
    );

    const seenScopeKeys = new Set<string>();
    const scopes: GranularReconciliationScope[] = [];

    for (const obs of params.observations) {
        if (
            typeof obs.produtoId !== 'number' ||
            !Number.isSafeInteger(obs.produtoId) ||
            obs.produtoId <= 0 ||
            !obs.hasProductStatus ||
            obs.hasCompleteItemLevelIssues !== true ||
            incompleteProductIds.has(obs.produtoId) ||
            duplicateProductIds.has(obs.produtoId)
        ) {
            continue;
        }

        const scopeKey = buildIssueScopeKey(obs.produtoId);
        if (scopeKey === 'global') continue;

        for (const rawContext of obs.reportingContexts) {
            const reportingContext = typeof rawContext === 'string' ? rawContext.trim() : '';
            if (!reportingContext || reportingContext.toUpperCase() === 'GENERAL') continue;

            const dedupKey = `${currentAccount}::${obs.produtoId}::${reportingContext}`;
            if (seenScopeKeys.has(dedupKey)) continue;
            seenScopeKeys.add(dedupKey);

            scopes.push({
                account_id: currentAccount,
                scope_key: scopeKey,
                produto_id: obs.produtoId,
                reporting_context: reportingContext,
            });
        }
    }

    if (scopes.length === 0) {
        return {
            eligible: false,
            scopes: [],
            reason: 'Nenhum par (produto mapeado, reporting_context completo) elegível observado; nenhuma issue anterior será encerrada.',
        };
    }

    return {
        eligible: true,
        scopes,
        reason: `Reconciliação granular restrita a ${scopes.length} escopo(s) (produto + reporting_context) efetivamente observados na conta ${currentAccount}.`,
    };
}

export interface IssueReconciliationDecision {
    allowReconciliation: boolean;
    reason: string;
}

/**
 * @deprecated Alpha.3 utiliza `buildGranularReconciliationPlan` para escopos granulares por produto e reporting_context.
 * Mantida apenas para compatibilidade retroativa com testes legados.
 */
export function evaluateIssueReconciliationEligibility(params: {
    paginationComplete: boolean;
    truncatedByMaxPages: boolean;
    googleProductsCount: number;
    matchedLocalProductsCount: number;
    localActiveProductsCount: number;
    currentAccountId: string;
    previousAccountId?: string | null;
}): IssueReconciliationDecision {
    if (!params.paginationComplete || params.truncatedByMaxPages) {
        return {
            allowReconciliation: false,
            reason: 'Consulta paginada incompleta ou limitada por maxPages; resolução automática suspensa para evitar falsos resolvidos.',
        };
    }

    const previousAccount = (params.previousAccountId || '').trim();
    const currentAccount = params.currentAccountId.trim();
    if (previousAccount && currentAccount && previousAccount !== currentAccount) {
        return {
            allowReconciliation: false,
            reason: `Mudança de conta detectada (${previousAccount} -> ${currentAccount}); histórico anterior preservado sem auto-resolução.`,
        };
    }

    if (params.googleProductsCount === 0 && params.localActiveProductsCount > 0) {
        return {
            allowReconciliation: false,
            reason: 'API retornou lista vazia enquanto o catálogo local possui produtos ativos; tratado como ausência de dados, não ausência de problemas.',
        };
    }

    if (params.localActiveProductsCount > 0 && params.matchedLocalProductsCount === 0) {
        return {
            allowReconciliation: false,
            reason: 'Nenhum produto retornado pelo Google foi associado ao catálogo local; reconciliação bloqueada por inconsistência de associação.',
        };
    }

    if (
        params.localActiveProductsCount > 0 &&
        params.matchedLocalProductsCount < Math.ceil(params.localActiveProductsCount * 0.5)
    ) {
        return {
            allowReconciliation: false,
            reason: `Associação parcial (${params.matchedLocalProductsCount}/${params.localActiveProductsCount} produtos locais); mínimo de 50% exigido para reconciliar issues antigos.`,
        };
    }

    return {
        allowReconciliation: true,
        reason: 'Consulta completa, conta consistente e cobertura mínima validada.',
    };
}

export interface KillSwitchIntegrationInput {
    enabled?: boolean | null;
    sync_mode?: string | null;
    merchant_account_id?: string | null;
    config?: unknown;
}

export interface KillSwitchEvaluation {
    allowed: boolean;
    reasons: string[];
}

/**
 * Alpha.4: validacao fail-closed de todos os kill switches antes de qualquer chamada externa.
 */
export function evaluateMerchant3KillSwitches(params: {
    featureEnabled: boolean;
    writeLocked: boolean;
    integration: KillSwitchIntegrationInput | null | undefined;
}): KillSwitchEvaluation {
    const reasons: string[] = [];

    if (!params.featureEnabled) {
        reasons.push('Feature flag MERCHANT_3_ALPHA_ENABLED está desativada.');
    }
    if (params.writeLocked !== true) {
        reasons.push('ALPHA_WRITE_LOCKED deve permanecer true na fase Alpha.');
    }

    const integration = params.integration;
    if (!integration) {
        reasons.push('Registro merchant_integrations não encontrado.');
        return { allowed: false, reasons };
    }

    if (integration.enabled !== true) {
        reasons.push('Integração Google Merchant 3.0 Alpha está desativada no painel.');
    }
    if (integration.sync_mode !== 'xml_primary_api_readonly') {
        reasons.push(
            `sync_mode inválido para Alpha (${String(integration.sync_mode || 'null')}); exigido xml_primary_api_readonly.`
        );
    }

    const cfg =
        integration.config && typeof integration.config === 'object' && !Array.isArray(integration.config)
            ? (integration.config as Record<string, unknown>)
            : null;
    if (!cfg || cfg.write_locked !== true || cfg.alpha_readonly !== true) {
        reasons.push('Configuração de segurança write_locked/alpha_readonly ausente ou contraditória.');
    }

    const accountId = typeof integration.merchant_account_id === 'string' ? integration.merchant_account_id.trim() : '';
    if (!/^\d{4,20}$/.test(accountId)) {
        reasons.push('Merchant Account ID ausente ou inválido (deve conter 4 a 20 dígitos).');
    }

    return {
        allowed: reasons.length === 0,
        reasons,
    };
}

export type MerchantSyncFinalStatus = 'succeeded' | 'partial';

export type MerchantPartialReason =
    | 'PAGINATION_INCOMPLETE'
    | 'TRUNCATED_BY_MAX_PAGES'
    | 'DATA_SOURCES_FETCH_FAILED'
    | 'EMPTY_GOOGLE_RESPONSE_WITH_LOCAL_CATALOG'
    | 'INCOMPLETE_PRODUCT_STATUS_OR_ISSUES'
    | 'UNMATCHED_GOOGLE_PRODUCTS'
    | 'DUPLICATE_OFFER_IDS'
    | 'RESPONSE_PROJECTED'
    | 'MALFORMED_PRODUCT_ENTRIES';

export interface MerchantSyncOutcomeClassification {
    finalStatus: MerchantSyncFinalStatus;
    partialReasons: MerchantPartialReason[];
    summaryMessage: string;
}

/**
 * Alpha.4: classifica formalmente o resultado entre 'succeeded' (completo e validado)
 * e 'partial' (aproveitavel porem incompleto), nunca registrando 'succeeded' quando houver lacunas.
 */
export function classifyMerchantSyncOutcome(params: {
    paginationComplete: boolean;
    truncatedByMaxPages: boolean;
    dataSourcesError: boolean;
    googleProductsCount: number;
    localActiveProductsCount: number;
    matchedLocalProductsCount: number;
    unmatchedGoogleProductsCount: number;
    duplicateOfferIdsCount: number;
    incompleteObservationsCount: number;
    responseProjected?: boolean;
    malformedProductEntriesCount?: number;
}): MerchantSyncOutcomeClassification {
    const partialReasons: MerchantPartialReason[] = [];

    if (params.responseProjected === true) {
        partialReasons.push('RESPONSE_PROJECTED');
    }
    if ((params.malformedProductEntriesCount ?? 0) > 0) {
        partialReasons.push('MALFORMED_PRODUCT_ENTRIES');
    }

    if (!params.paginationComplete) {
        partialReasons.push('PAGINATION_INCOMPLETE');
    }
    if (params.truncatedByMaxPages) {
        partialReasons.push('TRUNCATED_BY_MAX_PAGES');
    }
    if (params.dataSourcesError) {
        partialReasons.push('DATA_SOURCES_FETCH_FAILED');
    }
    if (params.googleProductsCount === 0 && params.localActiveProductsCount > 0) {
        partialReasons.push('EMPTY_GOOGLE_RESPONSE_WITH_LOCAL_CATALOG');
    }
    if (params.incompleteObservationsCount > 0) {
        partialReasons.push('INCOMPLETE_PRODUCT_STATUS_OR_ISSUES');
    }
    if (params.unmatchedGoogleProductsCount > 0) {
        partialReasons.push('UNMATCHED_GOOGLE_PRODUCTS');
    }
    if (params.duplicateOfferIdsCount > 0) {
        partialReasons.push('DUPLICATE_OFFER_IDS');
    }

    const finalStatus: MerchantSyncFinalStatus = partialReasons.length === 0 ? 'succeeded' : 'partial';
    const summaryMessage =
        finalStatus === 'succeeded'
            ? 'Consulta completa e validada.'
            : `Consulta parcial (${partialReasons.join(', ')}).`;

    return {
        finalStatus,
        partialReasons,
        summaryMessage,
    };
}

export type JobFailureTransition =
    | {
          nextStatus: 'queued';
          nextRunAt: string;
          finishedAt: null;
          backoffMs: number;
          errorMessage: string;
      }
    | {
          nextStatus: 'dead_letter';
          nextRunAt: null;
          finishedAt: string;
          backoffMs: 0;
          errorMessage: string;
      };

export function resolveJobFailureTransition(params: {
    attempts: number;
    maxAttempts: number;
    nowMs?: number;
    errorMessage: string;
}): JobFailureTransition {
    const nowMs = params.nowMs ?? Date.now();
    const safeAttempts = Math.max(1, Math.floor(params.attempts));
    const safeMax = Math.max(1, Math.floor(params.maxAttempts));
    const cleanMessage = String(params.errorMessage || 'Erro desconhecido').slice(0, 500);

    if (safeAttempts >= safeMax) {
        return {
            nextStatus: 'dead_letter',
            nextRunAt: null,
            finishedAt: new Date(nowMs).toISOString(),
            backoffMs: 0,
            errorMessage: cleanMessage,
        };
    }

    const backoffMs = computeExponentialBackoffMs(safeAttempts);
    return {
        nextStatus: 'queued',
        nextRunAt: new Date(nowMs + backoffMs).toISOString(),
        finishedAt: null,
        backoffMs,
        errorMessage: cleanMessage,
    };
}

const SENSITIVE_KEY_PATTERN =
    /^(password|secret|token|access_token|refresh_token|private_key|privatekey|api_key|apikey|authorization|cookie|set-cookie|service_account|client_secret)$/i;

export function sanitizeAuditState<T>(value: T, depth = 0): T {
    if (depth > 8 || value === null || value === undefined) return value;

    if (typeof value === 'string') {
        if (/-----BEGIN [A-Z ]+-----/.test(value) || /^ya29\./.test(value)) {
            return '[REDACTED]' as unknown as T;
        }
        return value;
    }

    if (Array.isArray(value)) {
        return value.map((item) => sanitizeAuditState(item, depth + 1)) as unknown as T;
    }

    if (typeof value === 'object') {
        const sanitized: Record<string, unknown> = {};
        for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
            if (SENSITIVE_KEY_PATTERN.test(key) || /secret|private_key|password|token/i.test(key)) {
                sanitized[key] = '[REDACTED]';
            } else {
                sanitized[key] = sanitizeAuditState(val, depth + 1);
            }
        }
        return sanitized as T;
    }

    return value;
}
