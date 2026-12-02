import {
    getGoogleAuthConfigStatus,
    redactSensitiveText,
    type GoogleAuthConfigStatus,
} from './google-auth.ts';
import {
    fetchMerchantAccountProducts,
    listMerchantDataSources,
    mapGoogleProductToStatusAndIssues,
    type GoogleMerchantDataSourceRecord,
    type GoogleMerchantProductRecord,
    type LocalCatalogProductRef,
    type MerchantSyncMode,
    type NormalizedApprovalStatus,
    type NormalizedMerchantProductStatusRow,
} from './merchant-api-client.ts';
import {
    buildGranularReconciliationPlan,
    isMerchant3AlphaFeatureEnabled,
    sanitizeAuditState,
    type GranularReconciliationScope,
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
    }): Promise<{
        data: {
            committed?: boolean;
            reason?: string;
            statuses_upserted?: number;
            issues_upserted?: number;
            issues_resolved?: number;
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
    status: 'succeeded' | 'skipped_locked' | 'lease_lost' | 'failed';
    productsFetched: number;
    matchedLocalProducts: number;
    unmatchedGoogleProducts: number;
    openIssuesSynced: number;
    issuesResolved: number;
    reconciliationApplied: boolean;
    reconciliationScopesCount: number;
    reconciliationReason: string;
    dataSourcesFound: number;
    message: string;
}

export interface MerchantReadOnlySyncDeps {
    isFeatureEnabled?: () => boolean;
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

export async function executeMerchantReadOnlySync(
    db: MerchantSyncPersistenceAdapter,
    options: RunMerchantReadOnlySyncOptions,
    deps: MerchantReadOnlySyncDeps
): Promise<RunMerchantReadOnlySyncResult> {
    const featureEnabled = deps.isFeatureEnabled ? deps.isFeatureEnabled() : isMerchant3AlphaFeatureEnabled();
    if (!featureEnabled) {
        throw new Error('Feature flag MERCHANT_3_ALPHA_ENABLED está desativada.');
    }

    const authStatus = deps.getAuthStatus ? deps.getAuthStatus() : getGoogleAuthConfigStatus();
    if (!authStatus.configured) {
        throw new Error(
            authStatus.error ||
                'Conta de Serviço Google não configurada. Configure GOOGLE_SERVICE_ACCOUNT_JSON nos secrets antes de sincronizar.'
        );
    }

    const integrationRes = await db.getIntegration();
    if (integrationRes.error) {
        throw formatDbError('Falha ao consultar merchant_integrations', integrationRes.error);
    }

    const integration = integrationRes.data;
    if (!integration || !integration.enabled) {
        throw new Error('Integração Google Merchant 3.0 Alpha está desativada no painel.');
    }

    const accountId = integration.merchant_account_id?.trim();
    if (!accountId) {
        throw new Error('Merchant Account ID não configurado em merchant_integrations.');
    }

    if (!deps.getAccessToken) {
        throw new Error('Provedor de token OAuth Google não fornecido.');
    }

    const now = deps.now ? deps.now() : new Date();
    const randomId = deps.randomId ?? (() => globalThis.crypto.randomUUID());
    const enforcedSyncMode: MerchantSyncMode = 'xml_primary_api_readonly';
    const leaseSeconds = Math.max(30, Math.min(900, options.leaseSeconds ?? 120));

    const bucket = options.bucketKey || `${now.toISOString().slice(0, 16)}:${randomId().slice(0, 8)}`;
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
        next_run_at: now.toISOString(),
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
            productsFetched: 0,
            matchedLocalProducts: 0,
            unmatchedGoogleProducts: 0,
            openIssuesSynced: 0,
            issuesResolved: 0,
            reconciliationApplied: false,
            reconciliationScopesCount: 0,
            reconciliationReason: 'Lock ativo ou aguardando backoff.',
            dataSourcesFound: 0,
            message: 'Já existe uma sincronização em andamento ou aguardando janela de retry.',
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
            }).catch((): GoogleMerchantDataSourceRecord[] => []),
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
                productsFetched: productsResult.products.length,
                matchedLocalProducts: 0,
                unmatchedGoogleProducts: 0,
                openIssuesSynced: 0,
                issuesResolved: 0,
                reconciliationApplied: false,
                reconciliationScopesCount: 0,
                reconciliationReason: 'Lease ou fencing token expirado antes do commit.',
                dataSourcesFound: dataSources.length,
                message: 'Execução abortada sem gravar dados: este worker perdeu a propriedade da lease para uma execução mais recente.',
            };
        }

        const localProducts = localProductsRes.data || [];
        const statusRowMap = new Map<number, NormalizedMerchantProductStatusRow>();
        const issuesToUpsert: unknown[] = [];
        const observations: ProductReconciliationObservation[] = [];
        const seenIssueKeys = new Set<string>();
        let unmatchedGoogleProducts = 0;

        const approvalPriority: Record<NormalizedApprovalStatus, number> = {
            disapproved: 5,
            limited: 4,
            pending: 3,
            approved: 2,
            unknown: 1,
        };

        for (const googleProduct of productsResult.products) {
            const mapped = mapGoogleProductToStatusAndIssues(googleProduct, localProducts, accountId);
            if (mapped.statusRow) {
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
                    hasProductStatus: mapped.hasProductStatus,
                    hasCompleteItemLevelIssues: mapped.hasCompleteItemLevelIssues,
                    reportingContexts: mapped.reconcilableReportingContexts,
                });
            } else {
                unmatchedGoogleProducts += 1;
            }

            for (const issue of mapped.issues) {
                if (seenIssueKeys.has(issue.issue_key)) continue;
                seenIssueKeys.add(issue.issue_key);
                issuesToUpsert.push(issue);
            }
        }

        const statusRowsToUpsert = Array.from(statusRowMap.values());

        const reconciliationPlan = buildGranularReconciliationPlan({
            hasApiErrors: false,
            paginationComplete: productsResult.complete,
            truncatedByMaxPages: productsResult.truncatedByMaxPages,
            currentAccountId: accountId,
            previousAccountId: integration.last_synced_account_id ?? null,
            googleProductsCount: productsResult.products.length,
            localActiveProductsCount: localProducts.length,
            observations,
        });

        const resultSummary = {
            accountId,
            fencingToken,
            productsFetched: productsResult.products.length,
            pagesFetched: productsResult.pagesFetched,
            paginationComplete: productsResult.complete,
            matchedLocalProducts: statusRowsToUpsert.length,
            unmatchedGoogleProducts,
            openIssuesSynced: issuesToUpsert.length,
            reconciliationEligible: reconciliationPlan.eligible,
            reconciliationScopesCount: reconciliationPlan.scopes.length,
            reconciliationReason: reconciliationPlan.reason,
            dataSourcesFound: dataSources.length,
            syncMode: enforcedSyncMode,
        };

        const commitRes = await db.commitSyncResult({
            p_job_id: jobId,
            p_lease_owner: leaseOwner,
            p_fencing_token: fencingToken,
            p_account_id: accountId,
            p_statuses: statusRowsToUpsert,
            p_issues: issuesToUpsert,
            p_reconciliation_scopes: reconciliationPlan.scopes,
            p_result_summary: resultSummary,
        });

        if (commitRes.error) {
            throw formatDbError('Falha transacional ao persistir resultado da sincronização', commitRes.error);
        }

        if (!commitRes.data || commitRes.data.committed !== true) {
            return {
                jobId,
                fencingToken,
                status: 'lease_lost',
                productsFetched: productsResult.products.length,
                matchedLocalProducts: 0,
                unmatchedGoogleProducts: 0,
                openIssuesSynced: 0,
                issuesResolved: 0,
                reconciliationApplied: false,
                reconciliationScopesCount: 0,
                reconciliationReason: commitRes.data?.reason || 'FENCING_TOKEN_OR_LEASE_LOST',
                dataSourcesFound: dataSources.length,
                message: 'Commit rejeitado pelo banco: fencing token obsoleto ou lease perdida para outro worker.',
            };
        }

        const issuesResolved = Number(commitRes.data.issues_resolved || 0);

        const auditRes = await db.insertAuditLog({
            actor: options.actor,
            action: 'merchant_3_readonly_sync_succeeded',
            entity_type: 'merchant_sync_jobs',
            entity_id: jobId,
            before_state: null,
            after_state: sanitizeAuditState({ ...resultSummary, issuesResolved }),
            metadata: { trigger: options.trigger, fencingToken },
        });
        if (auditRes.error) {
            console.warn('[Merchant3Alpha] Aviso não-bloqueante ao gravar audit_logs após commit:', auditRes.error.message);
        }

        return {
            jobId,
            fencingToken,
            status: 'succeeded',
            productsFetched: productsResult.products.length,
            matchedLocalProducts: statusRowsToUpsert.length,
            unmatchedGoogleProducts,
            openIssuesSynced: issuesToUpsert.length,
            issuesResolved,
            reconciliationApplied: reconciliationPlan.scopes.length > 0,
            reconciliationScopesCount: reconciliationPlan.scopes.length,
            reconciliationReason: reconciliationPlan.reason,
            dataSourcesFound: dataSources.length,
            message: `Consulta somente leitura concluída (token #${fencingToken}): ${productsResult.products.length} produto(s) no Google, ${statusRowsToUpsert.length} associado(s) ao catálogo local.`,
        };
    } catch (error) {
        const safeError = redactSensitiveText(
            error instanceof Error ? error.message : 'Erro na sincronização Merchant API.'
        );

        const failRes = await db.failJob({
            p_job_id: jobId,
            p_lease_owner: leaseOwner,
            p_fencing_token: fencingToken,
            p_error_message: safeError,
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
