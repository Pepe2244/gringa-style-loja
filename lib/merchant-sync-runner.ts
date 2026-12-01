import 'server-only';

import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
    getGoogleAccessToken,
    getGoogleAuthConfigStatus,
    GOOGLE_MERCHANT_READONLY_SCOPES,
    redactSensitiveText,
    type GoogleAuthConfigStatus,
} from '@/lib/google-auth';
import { createScopedGoogleTokenCache, getUpstashStatusSummary } from '@/lib/google-oauth-redis-cache';
import {
    fetchMerchantAccountProducts,
    listMerchantDataSources,
    mapGoogleProductToStatusAndIssues,
    type GoogleMerchantDataSourceRecord,
    type LocalCatalogProductRef,
    type MerchantSyncMode,
} from '@/lib/merchant-api-client';
import {
    evaluateCommerceReadiness,
    type CommerceReadinessReport,
} from '@/lib/merchant-commerce-readiness';
import {
    buildIssueScopeKey,
    buildSyncIdempotencyKey,
    isMerchant3AlphaFeatureEnabled,
    resolveJobFailureTransition,
    sanitizeAuditState,
} from '@/lib/merchant-sync-core';
import type { MerchantProductInput, ShippingPolicyRecord } from '@/lib/merchant';
import { siteConfig } from '@/lib/site-config';

export const ALPHA_WRITE_LOCKED = true as const;
export { isMerchant3AlphaFeatureEnabled };

export function isMissingMerchant3RelationError(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false;
    const err = error as { code?: unknown; message?: unknown; details?: unknown };
    const code = typeof err.code === 'string' ? err.code : '';
    const message = typeof err.message === 'string' ? err.message.toLowerCase() : '';
    return (
        code === '42P01' ||
        code === 'PGRST205' ||
        (message.includes('does not exist') && message.includes('relation')) ||
        message.includes('could not find the table')
    );
}

export interface MerchantIntegrationView {
    provider: 'google_merchant';
    enabled: boolean;
    syncMode: MerchantSyncMode;
    merchantAccountId: string | null;
    dataSourceId: string | null;
    gscSiteUrl: string | null;
    ga4PropertyId: string | null;
    lastSyncAt: string | null;
    lastError: string | null;
    writeLocked: boolean;
}

export interface MerchantProductStatusView {
    produto_id: number;
    product_name: string | null;
    google_offer_id: string;
    google_product_name: string | null;
    approval_status: 'approved' | 'disapproved' | 'pending' | 'limited' | 'unknown';
    item_issues_count: number;
    destination_statuses: unknown[];
    last_google_sync_at: string | null;
}

export interface MerchantIssueView {
    id: string;
    produto_id: number | null;
    scope_key: string;
    source: string;
    code: string;
    severity: 'error' | 'warning' | 'info';
    attribute: string | null;
    title: string;
    detail: string | null;
    resolution_hint: string | null;
    status: 'open' | 'resolved' | 'ignored';
    last_seen_at: string;
}

export interface MerchantSyncJobView {
    id: string;
    provider: string;
    job_type: string;
    idempotency_key: string;
    status: string;
    attempts: number;
    max_attempts: number;
    result_summary: Record<string, unknown> | null;
    error_message: string | null;
    created_by: string | null;
    created_at: string;
    started_at: string | null;
    finished_at: string | null;
}

export interface AuditLogView {
    id: string;
    actor: string;
    action: string;
    entity_type: string;
    entity_id: string | null;
    metadata: Record<string, unknown>;
    created_at: string;
}

export interface Merchant3AlphaOverview {
    featureEnabled: boolean;
    writeLocked: boolean;
    schemaReady: boolean;
    schemaMessage: string | null;
    integration: MerchantIntegrationView;
    credentialsStatus: {
        googleServiceAccount: GoogleAuthConfigStatus;
        cronSecretConfigured: boolean;
        upstashRedisConfigured: boolean;
        superfreteConfigured: boolean;
        correiosConfigured: boolean;
    };
    commerceReadiness: CommerceReadinessReport;
    statusSummary: {
        totalSynced: number;
        approved: number;
        limited: number;
        pending: number;
        disapproved: number;
        unknown: number;
        openIssues: number;
    };
    productStatuses: MerchantProductStatusView[];
    issues: MerchantIssueView[];
    recentJobs: MerchantSyncJobView[];
    recentAuditLogs: AuditLogView[];
}

export interface SaveIntegrationInput {
    enabled?: unknown;
    merchantAccountId?: unknown;
    dataSourceId?: unknown;
    gscSiteUrl?: unknown;
    ga4PropertyId?: unknown;
}

function normalizeOptionalIdString(value: unknown, label: string, pattern: RegExp, maxLen: number): string | null {
    if (value == null) return null;
    if (typeof value !== 'string') {
        throw new Error(`${label} inválido.`);
    }
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (trimmed.length > maxLen || !pattern.test(trimmed)) {
        throw new Error(`${label} fora do formato esperado.`);
    }
    return trimmed;
}

async function recordAuditLogSafe(
    client: SupabaseClient,
    entry: {
        actor: string;
        action: string;
        entity_type: string;
        entity_id?: string | null;
        before_state?: unknown;
        after_state?: unknown;
        metadata?: Record<string, unknown>;
    }
): Promise<void> {
    try {
        await client.from('audit_logs').insert({
            actor: entry.actor,
            action: entry.action,
            entity_type: entry.entity_type,
            entity_id: entry.entity_id ?? null,
            before_state: sanitizeAuditState(entry.before_state ?? null),
            after_state: sanitizeAuditState(entry.after_state ?? null),
            metadata: sanitizeAuditState(entry.metadata ?? {}),
        });
    } catch (error) {
        console.warn('[Merchant3Alpha] Falha não-bloqueante ao gravar audit_logs:', error);
    }
}

export async function getMerchant3AlphaOverview(
    client: SupabaseClient
): Promise<Merchant3AlphaOverview> {
    const featureEnabled = isMerchant3AlphaFeatureEnabled();
    const googleServiceAccount = getGoogleAuthConfigStatus();
    const upstash = getUpstashStatusSummary();

    const credentialsStatus = {
        googleServiceAccount,
        cronSecretConfigured: Boolean(process.env.CRON_SECRET?.trim()),
        upstashRedisConfigured: upstash.configured,
        superfreteConfigured: Boolean(process.env.SUPERFRETE_TOKEN?.trim()),
        correiosConfigured: Boolean(
            process.env.CORREIOS_TOKEN?.trim() && process.env.CORREIOS_CARTAO?.trim()
        ),
    };

    const [productsRes, policiesRes] = await Promise.all([
        client
            .from('produtos')
            .select('*, categorias(nome)')
            .order('id', { ascending: true }),
        client
            .from('shipping_policies')
            .select('*')
            .eq('active', true),
    ]);

    if (productsRes.error) {
        throw productsRes.error;
    }

    const products = (productsRes.data || []) as MerchantProductInput[];
    const shippingPolicies =
        policiesRes.error && isMissingMerchant3RelationError(policiesRes.error)
            ? []
            : ((policiesRes.data || []) as ShippingPolicyRecord[]);

    const commerceReadiness = evaluateCommerceReadiness({
        products,
        shippingPolicies,
        checkoutFlowMode: 'whatsapp_assisted',
        appUrl: siteConfig.appUrl,
    });

    const defaultIntegration: MerchantIntegrationView = {
        provider: 'google_merchant',
        enabled: false,
        syncMode: 'xml_primary_api_readonly',
        merchantAccountId: null,
        dataSourceId: null,
        gscSiteUrl: null,
        ga4PropertyId: null,
        lastSyncAt: null,
        lastError: null,
        writeLocked: ALPHA_WRITE_LOCKED,
    };

    const [integrationRes, statusesRes, issuesRes, jobsRes, auditsRes] = await Promise.all([
        client
            .from('merchant_integrations')
            .select('*')
            .eq('provider', 'google_merchant')
            .maybeSingle(),
        client
            .from('merchant_product_status')
            .select('*')
            .order('produto_id', { ascending: true }),
        client
            .from('merchant_issues')
            .select('*')
            .order('last_seen_at', { ascending: false })
            .limit(100),
        client
            .from('merchant_sync_jobs')
            .select('*')
            .order('created_at', { ascending: false })
            .limit(20),
        client
            .from('audit_logs')
            .select('id, actor, action, entity_type, entity_id, metadata, created_at')
            .order('created_at', { ascending: false })
            .limit(20),
    ]);

    const firstSchemaError = [
        integrationRes.error,
        statusesRes.error,
        issuesRes.error,
        jobsRes.error,
        auditsRes.error,
    ].find((err) => err && isMissingMerchant3RelationError(err));

    if (firstSchemaError) {
        return {
            featureEnabled,
            writeLocked: ALPHA_WRITE_LOCKED,
            schemaReady: false,
            schemaMessage:
                'As tabelas do Merchant 3.0 Alpha ainda não foram aplicadas neste banco (migração 20261205000000_merchant_3_0_alpha_core.sql pendente).',
            integration: defaultIntegration,
            credentialsStatus,
            commerceReadiness,
            statusSummary: {
                totalSynced: 0,
                approved: 0,
                limited: 0,
                pending: 0,
                disapproved: 0,
                unknown: 0,
                openIssues: 0,
            },
            productStatuses: [],
            issues: [],
            recentJobs: [],
            recentAuditLogs: [],
        };
    }

    const firstUnexpectedError = [
        integrationRes.error,
        statusesRes.error,
        issuesRes.error,
        jobsRes.error,
        auditsRes.error,
    ].find(Boolean);
    if (firstUnexpectedError) {
        throw firstUnexpectedError;
    }

    const row = integrationRes.data;
    const integration: MerchantIntegrationView = row
        ? {
              provider: 'google_merchant',
              enabled: Boolean(row.enabled),
              syncMode: 'xml_primary_api_readonly',
              merchantAccountId: row.merchant_account_id ?? null,
              dataSourceId: row.data_source_id ?? null,
              gscSiteUrl: row.gsc_site_url ?? null,
              ga4PropertyId: row.ga4_property_id ?? null,
              lastSyncAt: row.last_sync_at ?? null,
              lastError: row.last_error ?? null,
              writeLocked: ALPHA_WRITE_LOCKED,
          }
        : defaultIntegration;

    const productNameById = new Map<number, string>();
    for (const item of products) {
        const numId = Number(item.id);
        if (Number.isSafeInteger(numId)) {
            productNameById.set(numId, item.merchant_title || item.nome || `Produto #${numId}`);
        }
    }

    const productStatuses: MerchantProductStatusView[] = ((statusesRes.data || []) as Array<{
        produto_id: number;
        google_offer_id: string;
        google_product_name: string | null;
        approval_status: 'approved' | 'disapproved' | 'pending' | 'limited' | 'unknown';
        item_issues_count: number;
        destination_statuses: unknown[];
        last_google_sync_at: string | null;
    }>).map((entry) => ({
        ...entry,
        product_name: productNameById.get(entry.produto_id) || null,
        destination_statuses: Array.isArray(entry.destination_statuses) ? entry.destination_statuses : [],
    }));

    const issues = (issuesRes.data || []) as MerchantIssueView[];
    const openIssues = issues.filter((issue) => issue.status === 'open').length;

    const statusSummary = {
        totalSynced: productStatuses.length,
        approved: productStatuses.filter((item) => item.approval_status === 'approved').length,
        limited: productStatuses.filter((item) => item.approval_status === 'limited').length,
        pending: productStatuses.filter((item) => item.approval_status === 'pending').length,
        disapproved: productStatuses.filter((item) => item.approval_status === 'disapproved').length,
        unknown: productStatuses.filter((item) => item.approval_status === 'unknown').length,
        openIssues,
    };

    return {
        featureEnabled,
        writeLocked: ALPHA_WRITE_LOCKED,
        schemaReady: true,
        schemaMessage: null,
        integration,
        credentialsStatus,
        commerceReadiness,
        statusSummary,
        productStatuses,
        issues,
        recentJobs: (jobsRes.data || []) as MerchantSyncJobView[],
        recentAuditLogs: (auditsRes.data || []) as AuditLogView[],
    };
}

export async function saveMerchantIntegrationSettings(
    client: SupabaseClient,
    input: SaveIntegrationInput,
    actor: string
): Promise<MerchantIntegrationView> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw new Error('Configuração de integração inválida.');
    }

    const raw = input as Record<string, unknown>;
    for (const forbiddenKey of ['private_key', 'service_account', 'secret', 'token', 'sync_mode', 'syncMode']) {
        if (forbiddenKey in raw && (forbiddenKey === 'sync_mode' || forbiddenKey === 'syncMode')) {
            if (raw[forbiddenKey] !== undefined && raw[forbiddenKey] !== 'xml_primary_api_readonly') {
                throw new Error(
                    'Na fase Alpha, o sync_mode é obrigatoriamente "xml_primary_api_readonly". Alterações de fonte primária estão bloqueadas.'
                );
            }
        } else if (forbiddenKey in raw) {
            throw new Error(
                'Segredos e chaves privadas não podem ser gravados no banco de dados. Utilize Wrangler Secrets.'
            );
        }
    }

    const merchantAccountId = normalizeOptionalIdString(
        raw.merchantAccountId,
        'Merchant Account ID',
        /^\d{4,20}$/,
        24
    );
    const dataSourceId = normalizeOptionalIdString(
        raw.dataSourceId,
        'Merchant Data Source ID',
        /^[A-Za-z0-9/_-]{2,120}$/,
        120
    );
    const gscSiteUrl = normalizeOptionalIdString(
        raw.gscSiteUrl,
        'GSC Site URL',
        /^(https:\/\/|sc-domain:)[A-Za-z0-9._:/-]+$/,
        200
    );
    const ga4PropertyId = normalizeOptionalIdString(
        raw.ga4PropertyId,
        'GA4 Property ID',
        /^(properties\/)?\d{4,20}$/,
        32
    );
    const enabled = typeof raw.enabled === 'boolean' ? raw.enabled : false;

    const beforeRes = await client
        .from('merchant_integrations')
        .select('*')
        .eq('provider', 'google_merchant')
        .maybeSingle();

    if (beforeRes.error) {
        throw beforeRes.error;
    }

    const { data, error } = await client
        .from('merchant_integrations')
        .upsert(
            {
                provider: 'google_merchant',
                enabled,
                sync_mode: 'xml_primary_api_readonly',
                merchant_account_id: merchantAccountId,
                data_source_id: dataSourceId,
                gsc_site_url: gscSiteUrl,
                ga4_property_id: ga4PropertyId,
                config: {
                    write_locked: ALPHA_WRITE_LOCKED,
                    alpha_readonly: true,
                },
            },
            { onConflict: 'provider' }
        )
        .select('*')
        .single();

    if (error) {
        throw error;
    }

    await recordAuditLogSafe(client, {
        actor,
        action: 'merchant_3_integration_updated',
        entity_type: 'merchant_integrations',
        entity_id: 'google_merchant',
        before_state: beforeRes.data ?? null,
        after_state: data,
        metadata: { write_locked: ALPHA_WRITE_LOCKED },
    });

    return {
        provider: 'google_merchant',
        enabled: Boolean(data.enabled),
        syncMode: 'xml_primary_api_readonly',
        merchantAccountId: data.merchant_account_id ?? null,
        dataSourceId: data.data_source_id ?? null,
        gscSiteUrl: data.gsc_site_url ?? null,
        ga4PropertyId: data.ga4_property_id ?? null,
        lastSyncAt: data.last_sync_at ?? null,
        lastError: data.last_error ?? null,
        writeLocked: ALPHA_WRITE_LOCKED,
    };
}

export interface RunMerchantReadOnlySyncOptions {
    actor: string;
    trigger: 'admin_manual' | 'cron';
    bucketKey?: string;
}

export interface RunMerchantReadOnlySyncResult {
    jobId: string;
    status: 'succeeded' | 'skipped_locked' | 'failed';
    productsFetched: number;
    matchedLocalProducts: number;
    unmatchedGoogleProducts: number;
    openIssuesSynced: number;
    issuesResolved: number;
    dataSourcesFound: number;
    message: string;
}

export async function enqueueAndRunMerchantReadOnlySync(
    client: SupabaseClient,
    options: RunMerchantReadOnlySyncOptions
): Promise<RunMerchantReadOnlySyncResult> {
    if (!isMerchant3AlphaFeatureEnabled()) {
        throw new Error('Feature flag MERCHANT_3_ALPHA_ENABLED está desativada.');
    }

    const authStatus = getGoogleAuthConfigStatus();
    if (!authStatus.configured) {
        throw new Error(
            authStatus.error ||
                'Conta de Serviço Google não configurada. Configure GOOGLE_SERVICE_ACCOUNT_JSON nos secrets antes de sincronizar.'
        );
    }

    const integrationRes = await client
        .from('merchant_integrations')
        .select('*')
        .eq('provider', 'google_merchant')
        .maybeSingle();

    if (integrationRes.error) {
        throw integrationRes.error;
    }

    const integration = integrationRes.data;
    if (!integration || !integration.enabled) {
        throw new Error('Integração Google Merchant 3.0 Alpha está desativada no painel.');
    }

    const accountId = integration.merchant_account_id?.trim();
    if (!accountId) {
        throw new Error('Merchant Account ID não configurado em merchant_integrations.');
    }

    // Garantia explícita: na Alpha, mesmo que o banco contivesse outro valor, forçamos somente leitura.
    const enforcedSyncMode: MerchantSyncMode = 'xml_primary_api_readonly';
    const now = new Date();
    const minuteBucket =
        options.bucketKey ||
        `${now.toISOString().slice(0, 16)}:${randomUUID().slice(0, 8)}`;
    const idempotencyKey = buildSyncIdempotencyKey(
        'google_merchant',
        'readonly_pull',
        minuteBucket
    );

    const { data: queuedJob, error: queueError } = await client
        .from('merchant_sync_jobs')
        .upsert(
            {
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
            },
            { onConflict: 'idempotency_key', ignoreDuplicates: true }
        )
        .select('id')
        .maybeSingle();

    if (queueError) {
        throw queueError;
    }

    const leaseOwner = `${options.trigger}:${randomUUID()}`;
    const { data: claimedRows, error: claimError } = await client.rpc(
        'claim_merchant_sync_job',
        {
            p_provider: 'google_merchant',
            p_job_type: 'readonly_pull',
            p_lease_owner: leaseOwner,
            p_lease_seconds: 120,
        }
    );

    if (claimError) {
        throw claimError;
    }

    const claimedJob = Array.isArray(claimedRows) && claimedRows.length > 0 ? claimedRows[0] : null;
    if (!claimedJob) {
        return {
            jobId: queuedJob?.id || idempotencyKey,
            status: 'skipped_locked',
            productsFetched: 0,
            matchedLocalProducts: 0,
            unmatchedGoogleProducts: 0,
            openIssuesSynced: 0,
            issuesResolved: 0,
            dataSourcesFound: 0,
            message: 'Já existe uma sincronização em andamento ou aguardando janela de retry.',
        };
    }

    const jobId = String(claimedJob.id);
    const attempts = Number(claimedJob.attempts || 1);
    const maxAttempts = Number(claimedJob.max_attempts || 3);

    try {
        const tokenCache = createScopedGoogleTokenCache();
        const { accessToken } = await getGoogleAccessToken({
            scopes: GOOGLE_MERCHANT_READONLY_SCOPES,
            cache: tokenCache,
        });

        const [{ products: googleProducts }, dataSources, localProductsRes] = await Promise.all([
            fetchMerchantAccountProducts({
                accountId,
                accessToken,
                syncMode: enforcedSyncMode,
            }),
            listMerchantDataSources({
                accountId,
                accessToken,
                syncMode: enforcedSyncMode,
            }).catch((): GoogleMerchantDataSourceRecord[] => []),
            client.from('produtos').select('id, nome, item_group_id'),
        ]);

        if (localProductsRes.error) {
            throw localProductsRes.error;
        }

        const localProducts = (localProductsRes.data || []) as LocalCatalogProductRef[];
        const syncTimestamp = new Date().toISOString();

        const statusRowsToUpsert = [];
        const issuesToUpsert = [];
        const activeIssueCompositeKeys = new Set<string>();
        let unmatchedGoogleProducts = 0;

        for (const googleProduct of googleProducts) {
            const mapped = mapGoogleProductToStatusAndIssues(googleProduct, localProducts);
            if (mapped.statusRow) {
                statusRowsToUpsert.push({
                    ...mapped.statusRow,
                    last_google_sync_at: syncTimestamp,
                });
            } else {
                unmatchedGoogleProducts += 1;
            }

            for (const issue of mapped.issues) {
                const composite = `${issue.scope_key}::${issue.source}::${issue.code}`;
                if (activeIssueCompositeKeys.has(composite)) continue;
                activeIssueCompositeKeys.add(composite);
                issuesToUpsert.push({
                    ...issue,
                    status: 'open',
                    last_seen_at: syncTimestamp,
                    resolved_at: null,
                });
            }
        }

        if (statusRowsToUpsert.length > 0) {
            const { error: statusUpsertError } = await client
                .from('merchant_product_status')
                .upsert(statusRowsToUpsert, { onConflict: 'produto_id' });
            if (statusUpsertError) throw statusUpsertError;
        }

        if (issuesToUpsert.length > 0) {
            const { error: issueUpsertError } = await client
                .from('merchant_issues')
                .upsert(issuesToUpsert, { onConflict: 'scope_key,source,code' });
            if (issueUpsertError) throw issueUpsertError;
        }

        // Resolve previously open Google Merchant API issues that no longer appear
        const existingOpenRes = await client
            .from('merchant_issues')
            .select('id, produto_id, scope_key, source, code')
            .eq('source', 'google_merchant_api')
            .eq('status', 'open');

        if (existingOpenRes.error) throw existingOpenRes.error;

        const idsToResolve = (existingOpenRes.data || [])
            .filter((row) => {
                const scopeKey = row.scope_key || buildIssueScopeKey(row.produto_id);
                const composite = `${scopeKey}::${row.source}::${row.code}`;
                return !activeIssueCompositeKeys.has(composite);
            })
            .map((row) => row.id);

        if (idsToResolve.length > 0) {
            const { error: resolveError } = await client
                .from('merchant_issues')
                .update({
                    status: 'resolved',
                    resolved_at: syncTimestamp,
                })
                .in('id', idsToResolve);
            if (resolveError) throw resolveError;
        }

        const resultSummary = {
            productsFetched: googleProducts.length,
            matchedLocalProducts: statusRowsToUpsert.length,
            unmatchedGoogleProducts,
            openIssuesSynced: issuesToUpsert.length,
            issuesResolved: idsToResolve.length,
            dataSourcesFound: dataSources.length,
            syncMode: enforcedSyncMode,
        };

        await Promise.all([
            client
                .from('merchant_sync_jobs')
                .update({
                    status: 'succeeded',
                    lease_owner: null,
                    lease_expires_at: null,
                    locked_at: null,
                    finished_at: syncTimestamp,
                    result_summary: resultSummary,
                    error_message: null,
                })
                .eq('id', jobId),
            client
                .from('merchant_integrations')
                .update({
                    last_sync_at: syncTimestamp,
                    last_error: null,
                })
                .eq('provider', 'google_merchant'),
        ]);

        await recordAuditLogSafe(client, {
            actor: options.actor,
            action: 'merchant_3_readonly_sync_succeeded',
            entity_type: 'merchant_sync_jobs',
            entity_id: jobId,
            after_state: resultSummary,
            metadata: { trigger: options.trigger },
        });

        return {
            jobId,
            status: 'succeeded',
            ...resultSummary,
            message: `Consulta somente leitura concluída: ${googleProducts.length} produto(s) no Google, ${statusRowsToUpsert.length} associado(s) ao catálogo local.`,
        };
    } catch (error) {
        const safeError = redactSensitiveText(
            error instanceof Error ? error.message : 'Erro na sincronização Merchant API.'
        );
        const transition = resolveJobFailureTransition({
            attempts,
            maxAttempts,
            errorMessage: safeError,
        });

        await Promise.all([
            client
                .from('merchant_sync_jobs')
                .update({
                    status: transition.nextStatus,
                    next_run_at: transition.nextRunAt ?? new Date().toISOString(),
                    lease_owner: null,
                    lease_expires_at: null,
                    locked_at: null,
                    finished_at: transition.finishedAt,
                    error_message: transition.errorMessage,
                })
                .eq('id', jobId),
            client
                .from('merchant_integrations')
                .update({
                    last_error: safeError,
                })
                .eq('provider', 'google_merchant'),
        ]);

        await recordAuditLogSafe(client, {
            actor: options.actor,
            action: 'merchant_3_readonly_sync_failed',
            entity_type: 'merchant_sync_jobs',
            entity_id: jobId,
            after_state: {
                status: transition.nextStatus,
                attempts,
                maxAttempts,
                error: safeError,
            },
            metadata: { trigger: options.trigger },
        });

        throw new Error(safeError);
    }
}
