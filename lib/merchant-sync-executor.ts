import {
    getGoogleAuthConfigStatus,
    redactSensitiveText,
    type GoogleAuthConfigStatus,
} from './google-auth.ts';
import {
    fetchMerchantAccountProducts,
    isMalformedGoogleProductEntry,
    listMerchantDataSources,
    mapGoogleProductToStatusAndIssues,
    MerchantApiRequestError,
    MerchantApiSecurityError,
    MerchantApiWriteBlockedError,
    type GoogleMerchantDataSourceRecord,
    type GoogleMerchantProductRecord,
    type LocalCatalogProductRef,
    type MerchantSyncMode,
    type NormalizedApprovalStatus,
    type NormalizedMerchantIssueRow,
    type NormalizedMerchantProductStatusRow,
} from './merchant-api-client.ts';
import {
    buildCountryReconciliationPlan,
    type CountryObservation,
} from './merchant-intelligence/reconciliation/country.ts';
import {
    buildGranularReconciliationPlan,
    classifyMerchantSyncOutcome,
    evaluateMerchant3KillSwitches,
    isMerchant3AlphaFeatureEnabled,
    sanitizeAuditState,
    type GranularReconciliationScope,
    type MerchantPartialReason,
    type ProductReconciliationObservation,
} from './merchant-sync-core.ts';

export interface SyncDbError {
    message: string;
    code?: string;
}

export interface SyncIntegrationRow {
    provider: string;
    enabled: boolean;
    sync_mode?: string | null;
    merchant_account_id?: string | null;
    config?: unknown;
    last_fencing_token?: number | null;
    last_synced_account_id?: string | null;
}

export interface SyncClaimedJobRow {
    id: string;
    attempts?: number;
    max_attempts?: number;
    fencing_token?: number | null;
    lease_owner?: string | null;
}

export interface MerchantSyncPersistenceAdapter {
    getIntegration(): Promise<{ data: SyncIntegrationRow | null; error: SyncDbError | null }>;
    enqueueJob(input: {
        provider: string;
        job_type: string;
        idempotency_key: string;
        status: 'queued';
        max_attempts: number;
        next_run_at: string;
        payload: Record<string, unknown>;
        created_by: string;
    }): Promise<{ data: { id: string } | null; error: SyncDbError | null }>;
    claimJob(params: {
        p_provider: string;
        p_job_type: string;
        p_lease_owner: string;
        p_lease_seconds: number;
    }): Promise<{ data: SyncClaimedJobRow[] | null; error: SyncDbError | null }>;
    renewLease(params: {
        p_job_id: string;
        p_lease_owner: string;
        p_fencing_token: number;
        p_lease_seconds: number;
    }): Promise<{ data: boolean | null; error: SyncDbError | null }>;
    listLocalProducts(): Promise<{ data: LocalCatalogProductRef[] | null; error: SyncDbError | null }>;
    commitSyncResult(params: {
        p_job_id: string;
        p_lease_owner: string;
        p_fencing_token: number;
        p_account_id: string;
        p_statuses: unknown[];
        p_issues: unknown[];
        p_reconciliation_scopes: GranularReconciliationScope[];
        p_result_summary: Record<string, unknown>;
        p_final_status?: 'succeeded' | 'partial';
    }): Promise<{
        data: {
            committed?: boolean;
            cancelled?: boolean;
            reason?: string;
            final_status?: 'succeeded' | 'partial';
            statuses_upserted?: number;
            issues_upserted?: number;
            issues_resolved?: number;
            ignored_preserved?: number;
            reconciliation_scopes_applied?: number;
            fencing_token?: number;
        } | null;
        error: SyncDbError | null;
    }>;
    failJob(params: {
        p_job_id: string;
        p_lease_owner: string;
        p_fencing_token: number;
        p_error_message: string;
        p_terminal?: boolean;
    }): Promise<{
        data: { updated?: boolean; reason?: string; next_status?: string } | null;
        error: SyncDbError | null;
    }>;
    insertAuditLog(entry: {
        actor: string;
        action: string;
        entity_type: string;
        entity_id: string | null;
        before_state: unknown;
        after_state: unknown;
        metadata: Record<string, unknown>;
    }): Promise<{ error: SyncDbError | null }>;
}

export interface RunMerchantReadOnlySyncOptions {
    actor: string;
    trigger: 'admin_manual' | 'cron';
    bucketKey?: string;
    leaseOwner?: string;
    leaseSeconds?: number;
}

export interface RunMerchantReadOnlySyncResult {
    jobId: string;
    fencingToken: number;
    status: 'succeeded' | 'partial' | 'skipped_locked' | 'lease_lost' | 'cancelled' | 'failed';
    partialReasons: MerchantPartialReason[];
    productsFetched: number;
    pagesFetched: number;
    matchedLocalProducts: number;
    unmatchedGoogleProducts: number;
    duplicateOfferIdsCount: number;
    malformedProductEntriesCount: number;
    observedContexts: string[];
    openIssuesSynced: number;
    issuesResolved: number;
    ignoredPreserved: number;
    reconciliationApplied: boolean;
    countryReconciliationApplied: boolean;
    reconciliationScopesCount: number;
    reconciliationReason: string;
    dataSourcesFound: number;
    durationMs: number;
    message: string;
}

export interface MerchantReadOnlySyncDeps {
    isFeatureEnabled?: () => boolean;
    writeLocked?: boolean;
    getAuthStatus?: () => GoogleAuthConfigStatus;
    getAccessToken?: () => Promise<string>;
    fetchProducts?: (params: {
        accountId: string;
        accessToken: string;
        syncMode: MerchantSyncMode;
    }) => Promise<{
        products: GoogleMerchantProductRecord[];
        pagesFetched: number;
        complete: boolean;
        truncatedByMaxPages: boolean;
        responseProjected?: boolean;
        hasApiErrors?: boolean;
    }>;
    listDataSources?: (params: {
        accountId: string;
        accessToken: string;
        syncMode: MerchantSyncMode;
    }) => Promise<GoogleMerchantDataSourceRecord[]>;
    now?: () => Date;
    randomId?: () => string;
}

function formatDbError(prefix: string, err: SyncDbError): Error {
    return new Error(`${prefix}: ${redactSensitiveText(err.message || 'Erro de banco de dados.')}`);
}

function isTerminalSyncError(error: unknown): boolean {
    if (error instanceof MerchantApiSecurityError || error instanceof MerchantApiWriteBlockedError) {
        return true;
    }
    if (error instanceof MerchantApiRequestError) {
        return !error.retryable;
    }
    return false;
}

export async function executeMerchantReadOnlySync(
    db: MerchantSyncPersistenceAdapter,
    options: RunMerchantReadOnlySyncOptions,
    deps: MerchantReadOnlySyncDeps
): Promise<RunMerchantReadOnlySyncResult> {
    const startNow = deps.now ? deps.now() : new Date();
    const startMs = startNow.getTime();
    const getDurationMs = () => Math.max(0, (deps.now ? deps.now() : new Date()).getTime() - startMs);

    const featureEnabled = deps.isFeatureEnabled ? deps.isFeatureEnabled() : isMerchant3AlphaFeatureEnabled();
    const writeLocked = deps.writeLocked ?? true;

    const integrationRes = await db.getIntegration();
    if (integrationRes.error) {
        throw formatDbError('Falha ao consultar merchant_integrations', integrationRes.error);
    }

    const integration = integrationRes.data;
    const normalizedIntegrationForCheck = integration
        ? {
              enabled: integration.enabled,
              sync_mode: integration.sync_mode ?? 'xml_primary_api_readonly',
              merchant_account_id: integration.merchant_account_id,
              config:
                  integration.config !== undefined
                      ? integration.config
                      : { write_locked: true, alpha_readonly: true },
          }
        : null;

    const killSwitch = evaluateMerchant3KillSwitches({
        featureEnabled,
        writeLocked,
        integration: normalizedIntegrationForCheck,
    });
    if (!killSwitch.allowed) {
        throw new Error(killSwitch.reasons[0] || 'Integração Merchant 3.0 bloqueada pelo kill switch.');
    }

    const authStatus = deps.getAuthStatus ? deps.getAuthStatus() : getGoogleAuthConfigStatus();
    if (!authStatus.configured) {
        throw new Error(
            authStatus.error ||
                'Conta de Serviço Google não configurada. Configure GOOGLE_SERVICE_ACCOUNT_JSON nos secrets antes de sincronizar.'
        );
    }

    const accountId = integration!.merchant_account_id!.trim();
    if (!/^\d{4,20}$/.test(accountId)) {
        throw new Error('Merchant Account ID inválido ou fora do formato numérico (4-20 dígitos).');
    }

    if (!deps.getAccessToken) {
        throw new Error('Provedor de token OAuth Google não fornecido.');
    }

    const randomId = deps.randomId ?? (() => globalThis.crypto.randomUUID());
    const enforcedSyncMode: MerchantSyncMode = 'xml_primary_api_readonly';
    const leaseSeconds = Math.max(30, Math.min(900, options.leaseSeconds ?? 120));

    const bucket = options.bucketKey || `${startNow.toISOString().slice(0, 16)}:${randomId().slice(0, 8)}`;
    const idempotencyKey = `google_merchant:readonly_pull:${bucket
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9:_-]+/g, '-')
        .slice(0, 64)}`;

    const queueRes = await db.enqueueJob({
        provider: 'google_merchant',
        job_type: 'readonly_pull',
        idempotency_key: idempotencyKey,
        status: 'queued',
        max_attempts: 3,
        next_run_at: startNow.toISOString(),
        payload: {
            trigger: options.trigger,
            sync_mode: enforcedSyncMode,
            account_id: accountId,
        },
        created_by: options.actor,
    });
    if (queueRes.error) {
        throw formatDbError('Falha ao enfileirar job de sincronização', queueRes.error);
    }

    const leaseOwner = options.leaseOwner || `${options.trigger}:${randomId()}`;
    const claimRes = await db.claimJob({
        p_provider: 'google_merchant',
        p_job_type: 'readonly_pull',
        p_lease_owner: leaseOwner,
        p_lease_seconds: leaseSeconds,
    });
    if (claimRes.error) {
        throw formatDbError('Falha ao reivindicar lock atômico do job', claimRes.error);
    }

    const claimedJob = Array.isArray(claimRes.data) && claimRes.data.length > 0 ? claimRes.data[0] : null;
    if (!claimedJob) {
        return {
            jobId: queueRes.data?.id || idempotencyKey,
            fencingToken: 0,
            status: 'skipped_locked',
            partialReasons: [],
            productsFetched: 0,
            pagesFetched: 0,
            matchedLocalProducts: 0,
            unmatchedGoogleProducts: 0,
            duplicateOfferIdsCount: 0,
            malformedProductEntriesCount: 0,
            observedContexts: [],
            openIssuesSynced: 0,
            issuesResolved: 0,
            ignoredPreserved: 0,
            reconciliationApplied: false,
            countryReconciliationApplied: false,
            reconciliationScopesCount: 0,
            reconciliationReason: 'Lock ativo, integração desativada ou aguardando backoff.',
            dataSourcesFound: 0,
            durationMs: getDurationMs(),
            message: 'Já existe uma sincronização em andamento, integração desativada ou aguardando janela de retry.',
        };
    }

    const jobId = String(claimedJob.id);
    const fencingToken = Number(claimedJob.fencing_token || 0);
    if (!Number.isSafeInteger(fencingToken) || fencingToken <= 0) {
        throw new Error('Claim retornou fencing_token inválido; persistência bloqueada por segurança.');
    }

    try {
        const accessToken = await deps.getAccessToken();

        const fetchFn = deps.fetchProducts ?? fetchMerchantAccountProducts;
        const listDataSourcesFn = deps.listDataSources ?? listMerchantDataSources;

        let dataSourcesError = false;
        const [productsResult, dataSources, localProductsRes] = await Promise.all([
            fetchFn({
                accountId,
                accessToken,
                syncMode: enforcedSyncMode,
            }),
            listDataSourcesFn({
                accountId,
                accessToken,
                syncMode: enforcedSyncMode,
            }).catch((err): GoogleMerchantDataSourceRecord[] => {
                dataSourcesError = true;
                console.warn(
                    '[Merchant3Alpha] Falha não-terminal ao listar dataSources:',
                    redactSensitiveText(err instanceof Error ? err.message : 'Erro desconhecido')
                );
                return [];
            }),
            db.listLocalProducts(),
        ]);

        if (localProductsRes.error) {
            throw formatDbError('Falha ao carregar catálogo local de produtos', localProductsRes.error);
        }

        const renewRes = await db.renewLease({
            p_job_id: jobId,
            p_lease_owner: leaseOwner,
            p_fencing_token: fencingToken,
            p_lease_seconds: leaseSeconds,
        });
        if (renewRes.error) {
            throw formatDbError('Falha ao renovar lease antes da persistência', renewRes.error);
        }
        if (renewRes.data !== true) {
            return {
                jobId,
                fencingToken,
                status: 'lease_lost',
                partialReasons: [],
                productsFetched: productsResult.products.length,
                pagesFetched: productsResult.pagesFetched,
                matchedLocalProducts: 0,
                unmatchedGoogleProducts: 0,
                duplicateOfferIdsCount: 0,
                malformedProductEntriesCount: 0,
                observedContexts: [],
                openIssuesSynced: 0,
                issuesResolved: 0,
                ignoredPreserved: 0,
                reconciliationApplied: false,
                countryReconciliationApplied: false,
                reconciliationScopesCount: 0,
                reconciliationReason: 'Lease ou fencing token expirado antes do commit.',
                dataSourcesFound: dataSources.length,
                durationMs: getDurationMs(),
                message: 'Execução abortada sem gravar dados: este worker perdeu a propriedade da lease ou a integração foi desativada.',
            };
        }

        const localProducts = localProductsRes.data || [];
        const statusRowMap = new Map<number, NormalizedMerchantProductStatusRow>();
        const issuesToUpsert: NormalizedMerchantIssueRow[] = [];
        const observations: ProductReconciliationObservation[] = [];
        const countryObservations: CountryObservation[] = [];
        const seenIssueKeys = new Set<string>();
        const seenOfferIds = new Map<string, number | null>();
        const duplicateProductIds = new Set<number>();
        const observedContextSet = new Set<string>();
        const responseProjected = productsResult.responseProjected === true;
        const hasProductApiErrors = 'hasApiErrors' in productsResult && productsResult.hasApiErrors === true;
        let unmatchedGoogleProducts = 0;
        let duplicateOfferIdsCount = 0;
        let malformedProductEntriesCount = 0;
        let incompleteObservationsCount = 0;
        let protoJsonOmittedIssuesCount = 0;

        const approvalPriority: Record<NormalizedApprovalStatus, number> = {
            disapproved: 5,
            limited: 4,
            pending: 3,
            approved: 2,
            unknown: 1,
        };

        for (const googleProduct of productsResult.products) {
            if (isMalformedGoogleProductEntry(googleProduct)) {
                malformedProductEntriesCount += 1;
                continue;
            }

            const rawOfferId = (googleProduct.offerId || googleProduct.name || '').trim();
            const isDuplicateOffer = Boolean(rawOfferId) && seenOfferIds.has(rawOfferId);
            if (isDuplicateOffer) {
                duplicateOfferIdsCount += 1;
            }

            const mapped = mapGoogleProductToStatusAndIssues(googleProduct, localProducts, accountId, {
                responseProjected,
            });
            if (rawOfferId) {
                if (isDuplicateOffer) {
                    const prevPid = seenOfferIds.get(rawOfferId);
                    if (typeof prevPid === 'number' && prevPid > 0) {
                        duplicateProductIds.add(prevPid);
                    }
                    if (typeof mapped.matchedLocalId === 'number' && mapped.matchedLocalId > 0) {
                        duplicateProductIds.add(mapped.matchedLocalId);
                    }
                } else {
                    seenOfferIds.set(rawOfferId, mapped.matchedLocalId ?? null);
                }
            }
            if (mapped.itemLevelIssuesState === 'omitted_protojson') {
                protoJsonOmittedIssuesCount += 1;
            }
            for (const ctx of mapped.observedReportingContexts) {
                observedContextSet.add(ctx);
            }

            if (mapped.statusRow) {
                if (!mapped.isCompleteObservation) {
                    incompleteObservationsCount += 1;
                }

                const existing = statusRowMap.get(mapped.statusRow.produto_id);
                if (!existing) {
                    statusRowMap.set(mapped.statusRow.produto_id, mapped.statusRow);
                } else {
                    const nextApproval =
                        approvalPriority[mapped.statusRow.approval_status] >
                        approvalPriority[existing.approval_status]
                            ? mapped.statusRow.approval_status
                            : existing.approval_status;
                    statusRowMap.set(mapped.statusRow.produto_id, {
                        ...existing,
                        approval_status: nextApproval,
                        destination_statuses: [
                            ...existing.destination_statuses,
                            ...mapped.statusRow.destination_statuses,
                        ],
                        item_issues_count: existing.item_issues_count + mapped.statusRow.item_issues_count,
                    });
                }

                observations.push({
                    produtoId: mapped.matchedLocalId,
                    hasProductStatus: mapped.hasProductStatus && mapped.hasValidDestinationStatuses,
                    hasCompleteItemLevelIssues: mapped.hasCompleteItemLevelIssues,
                    reportingContexts: mapped.reconcilableReportingContexts,
                });

                countryObservations.push({
                    produtoId: mapped.matchedLocalId,
                    isCompleteObservation: mapped.isCompleteObservation,
                    destinations: mapped.destinations,
                    issues: mapped.rawIssues,
                });
            } else {
                unmatchedGoogleProducts += 1;
            }

            for (const issue of mapped.issues) {
                if (issue.source !== 'google_merchant_api') {
                    throw new MerchantApiSecurityError(
                        `Origem inválida em payload de sincronização Google Merchant: ${String(issue.source)}`
                    );
                }
                if (issue.account_id !== accountId) {
                    throw new MerchantApiSecurityError(
                        `account_id divergente em issue (${String(issue.account_id)} != ${accountId}).`
                    );
                }
                if (seenIssueKeys.has(issue.issue_key)) continue;
                seenIssueKeys.add(issue.issue_key);
                issuesToUpsert.push(issue);
            }
        }

        const statusRowsToUpsert = Array.from(statusRowMap.values());
        for (const statusRow of statusRowsToUpsert) {
            if (statusRow.account_id !== accountId) {
                throw new MerchantApiSecurityError(
                    `account_id divergente em status (${String(statusRow.account_id)} != ${accountId}).`
                );
            }
        }
        const observedContexts = Array.from(observedContextSet).sort();

        const granularPlan = buildGranularReconciliationPlan({
            hasApiErrors: hasProductApiErrors,
            paginationComplete: productsResult.complete,
            truncatedByMaxPages: productsResult.truncatedByMaxPages,
            responseProjected,
            malformedProductEntriesCount,
            duplicateProductIds,
            dataSourcesError,
            matchedLocalProductsCount: statusRowsToUpsert.length,
            currentAccountId: accountId,
            previousAccountId: integration!.last_synced_account_id ?? null,
            googleProductsCount: productsResult.products.length,
            localActiveProductsCount: localProducts.length,
            observations,
        });

        const countryPlan = buildCountryReconciliationPlan({
            hasApiErrors: hasProductApiErrors,
            paginationComplete: productsResult.complete,
            truncatedByMaxPages: productsResult.truncatedByMaxPages,
            responseProjected,
            malformedProductEntriesCount,
            duplicateProductIds,
            dataSourcesError,
            matchedLocalProductsCount: statusRowsToUpsert.length,
            currentAccountId: accountId,
            previousAccountId: integration!.last_synced_account_id ?? null,
            googleProductsCount: productsResult.products.length,
            localActiveProductsCount: localProducts.length,
            observations: countryObservations,
        });

        // F02: Beta operational executor NEVER emits country:null fallback scopes.
        // Absence of observed countries does NOT authorize resolving countryless/legacy/global issues.
        let effectiveScopes: GranularReconciliationScope[];
        let reconciliationEligible: boolean;
        let reconciliationReason: string;

        if (countryPlan.eligible) {
            effectiveScopes = countryPlan.scopes.map((s) => ({
                account_id: s.account_id,
                scope_key: String(s.produto_id),
                produto_id: s.produto_id,
                reporting_context: s.reporting_context,
                country: s.country,
            }));
            reconciliationEligible = true;
            reconciliationReason = countryPlan.reason;
        } else {
            effectiveScopes = [];
            reconciliationEligible = false;
            reconciliationReason =
                countryPlan.scopes.length === 0 && countryPlan.skipped.length === 0 && granularPlan.eligible
                    ? 'Nenhum país explicitamente observado em destinationStatuses; escopos sem país não autorizam auto-resolução operacional.'
                    : countryPlan.reason;
        }

        const outcome = classifyMerchantSyncOutcome({
            paginationComplete: productsResult.complete,
            truncatedByMaxPages: productsResult.truncatedByMaxPages,
            dataSourcesError,
            googleProductsCount: productsResult.products.length,
            localActiveProductsCount: localProducts.length,
            matchedLocalProductsCount: statusRowsToUpsert.length,
            unmatchedGoogleProductsCount: unmatchedGoogleProducts,
            duplicateOfferIdsCount,
            incompleteObservationsCount,
            responseProjected,
            malformedProductEntriesCount,
        });

        const durationMs = getDurationMs();
        const resultSummary = {
            accountId,
            fencingToken,
            finalStatus: outcome.finalStatus,
            partialReasons: outcome.partialReasons,
            productsFetched: productsResult.products.length,
            pagesFetched: productsResult.pagesFetched,
            paginationComplete: productsResult.complete,
            truncatedByMaxPages: productsResult.truncatedByMaxPages,
            matchedLocalProducts: statusRowsToUpsert.length,
            unmatchedGoogleProducts,
            duplicateOfferIdsCount,
            malformedProductEntriesCount,
            missingInGoogleCount: Math.max(0, localProducts.length - statusRowsToUpsert.length),
            responseComplete: outcome.finalStatus === 'succeeded',
            incompleteObservationsCount,
            protoJsonOmittedIssuesCount,
            responseProjected,
            observedContexts,
            openIssuesSynced: issuesToUpsert.length,
            reconciliationEligible,
            reconciliationScopesCount: effectiveScopes.length,
            reconciliationReason,
            countryReconciliationApplied: countryPlan.eligible,
            countryScopesCount: countryPlan.scopes.length,
            countrySkippedCount: countryPlan.skipped.length,
            dataSourcesFound: dataSources.length,
            dataSourcesError,
            durationMs,
            syncMode: enforcedSyncMode,
        };

        const commitRes = await db.commitSyncResult({
            p_job_id: jobId,
            p_lease_owner: leaseOwner,
            p_fencing_token: fencingToken,
            p_account_id: accountId,
            p_statuses: statusRowsToUpsert,
            p_issues: issuesToUpsert,
            p_reconciliation_scopes: effectiveScopes,
            p_result_summary: resultSummary,
            p_final_status: outcome.finalStatus,
        });

        if (commitRes.error) {
            throw formatDbError('Falha transacional ao persistir resultado da sincronização', commitRes.error);
        }

        if (!commitRes.data || commitRes.data.committed !== true) {
            const isCancelled = commitRes.data?.cancelled === true || commitRes.data?.reason === 'INTEGRATION_DISABLED';
            return {
                jobId,
                fencingToken,
                status: isCancelled ? 'cancelled' : 'lease_lost',
                partialReasons: outcome.partialReasons,
                productsFetched: productsResult.products.length,
                pagesFetched: productsResult.pagesFetched,
                matchedLocalProducts: 0,
                unmatchedGoogleProducts: 0,
                duplicateOfferIdsCount,
                malformedProductEntriesCount,
                observedContexts,
                openIssuesSynced: 0,
                issuesResolved: 0,
                ignoredPreserved: 0,
                reconciliationApplied: false,
                countryReconciliationApplied: false,
                reconciliationScopesCount: 0,
                reconciliationReason: commitRes.data?.reason || 'FENCING_TOKEN_OR_LEASE_LOST',
                dataSourcesFound: dataSources.length,
                durationMs: getDurationMs(),
                message: isCancelled
                    ? 'Execução cancelada sem gravar dados: integração foi desativada durante a execução.'
                    : 'Commit rejeitado pelo banco: fencing token obsoleto, conta divergente ou lease perdida.',
            };
        }

        const issuesResolved = Number(commitRes.data.issues_resolved || 0);
        const ignoredPreserved = Number(commitRes.data.ignored_preserved || 0);
        const finalStatus = commitRes.data.final_status === 'partial' ? 'partial' : outcome.finalStatus;

        const auditRes = await db.insertAuditLog({
            actor: options.actor,
            action:
                finalStatus === 'partial'
                    ? 'merchant_3_readonly_sync_partial'
                    : 'merchant_3_readonly_sync_succeeded',
            entity_type: 'merchant_sync_jobs',
            entity_id: jobId,
            before_state: null,
            after_state: sanitizeAuditState({ ...resultSummary, issuesResolved, ignoredPreserved }),
            metadata: { trigger: options.trigger, fencingToken, finalStatus },
        });
        if (auditRes.error) {
            console.warn('[Merchant3Alpha] Aviso não-bloqueante ao gravar audit_logs após commit:', auditRes.error.message);
        }

        return {
            jobId,
            fencingToken,
            status: finalStatus,
            partialReasons: outcome.partialReasons,
            productsFetched: productsResult.products.length,
            pagesFetched: productsResult.pagesFetched,
            matchedLocalProducts: statusRowsToUpsert.length,
            unmatchedGoogleProducts,
            duplicateOfferIdsCount,
            malformedProductEntriesCount,
            observedContexts,
            openIssuesSynced: issuesToUpsert.length,
            issuesResolved,
            ignoredPreserved,
            reconciliationApplied: effectiveScopes.length > 0,
            countryReconciliationApplied: countryPlan.eligible,
            reconciliationScopesCount: effectiveScopes.length,
            reconciliationReason,
            dataSourcesFound: dataSources.length,
            durationMs,
            message:
                finalStatus === 'partial'
                    ? `Consulta parcial concluída (token #${fencingToken}): ${productsResult.products.length} produto(s) no Google, ${statusRowsToUpsert.length} associado(s). Motivo(s): ${outcome.partialReasons.join(', ')}.`
                    : `Consulta completa somente leitura concluída (token #${fencingToken}): ${productsResult.products.length} produto(s) no Google, ${statusRowsToUpsert.length} associado(s) ao catálogo local.`,
        };
    } catch (error) {
        const safeError = redactSensitiveText(
            error instanceof Error ? error.message : 'Erro na sincronização Merchant API.'
        );
        const terminal = isTerminalSyncError(error);

        const failRes = await db.failJob({
            p_job_id: jobId,
            p_lease_owner: leaseOwner,
            p_fencing_token: fencingToken,
            p_error_message: safeError,
            p_terminal: terminal,
        });
        if (failRes.error) {
            console.error('[Merchant3Alpha] Erro ao registrar falha de job:', failRes.error.message);
        }

        const auditErrRes = await db.insertAuditLog({
            actor: options.actor,
            action: 'merchant_3_readonly_sync_failed',
            entity_type: 'merchant_sync_jobs',
            entity_id: jobId,
            before_state: null,
            after_state: sanitizeAuditState({
                fencingToken,
                terminal,
                durationMs: getDurationMs(),
                failUpdated: failRes.data?.updated ?? false,
                nextStatus: failRes.data?.next_status ?? 'unknown',
                error: safeError,
            }),
            metadata: { trigger: options.trigger },
        });
        if (auditErrRes.error) {
            console.warn('[Merchant3Alpha] Falha ao gravar audit_logs de erro:', auditErrRes.error.message);
        }

        throw new Error(safeError);
    }
}
