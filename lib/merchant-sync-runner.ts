import 'server-only';

import type { SupabaseClient } from '@supabase/supabase-js';
import {
    getGoogleAccessToken,
    getGoogleAuthConfigStatus,
    GOOGLE_MERCHANT_READONLY_SCOPES,
    type GoogleAuthConfigStatus,
} from '@/lib/google-auth';
import { createScopedGoogleTokenCache, getUpstashStatusSummary } from '@/lib/google-oauth-redis-cache';
import type { LocalCatalogProductRef, MerchantSyncMode } from '@/lib/merchant-api-client';
import {
    evaluateCommerceReadiness,
    type CommerceReadinessReport,
} from '@/lib/merchant-commerce-readiness';
import { isMerchant3AlphaFeatureEnabled, sanitizeAuditState } from '@/lib/merchant-sync-core';
import {
    executeMerchantReadOnlySync,
    type MerchantSyncPersistenceAdapter,
    type RunMerchantReadOnlySyncOptions,
    type RunMerchantReadOnlySyncResult,
} from '@/lib/merchant-sync-executor';
import type { MerchantProductInput, ShippingPolicyRecord } from '@/lib/merchant';
import { siteConfig } from '@/lib/site-config';

export const ALPHA_WRITE_LOCKED = true as const;
export {
    isMerchant3AlphaFeatureEnabled,
    type RunMerchantReadOnlySyncOptions,
    type RunMerchantReadOnlySyncResult,
};

export function isMissingMerchant3RelationError(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false;
    const err = error as { code?: unknown; message?: unknown };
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
    lastAttemptAt: string | null;
    lastSyncAt: string | null;
    lastCompleteSyncAt: string | null;
    lastSyncStatus: 'succeeded' | 'partial' | 'failed' | 'dead_letter' | 'cancelled' | null;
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
    account_id?: string;
    reporting_context?: string;
    source: string;
    code: string;
    severity: 'error' | 'warning' | 'info';
    attribute: string | null;
    title: string;
    detail: string | null;
    resolution_hint: string | null;
    status: 'open' | 'resolved' | 'ignored';
    ignored_at?: string | null;
    ignored_by?: string | null;
    ignore_reason?: string | null;
    severity_changed_while_ignored?: boolean;
    previous_severity?: string | null;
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
    fencing_token?: number;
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
        totalLocalProducts: number;
        totalSynced: number;
        unverifiedLocalProducts: number;
        approved: number;
        limited: number;
        pending: number;
        disapproved: number;
        unknown: number;
        openIssues: number;
        resolvedIssues: number;
        ignoredIssues: number;
        localIssues: number;
        googleIssues: number;
        severityAlertsCount: number;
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
    const { error } = await client.from('audit_logs').insert({
        actor: entry.actor,
        action: entry.action,
        entity_type: entry.entity_type,
        entity_id: entry.entity_id ?? null,
        before_state: sanitizeAuditState(entry.before_state ?? null),
        after_state: sanitizeAuditState(entry.after_state ?? null),
        metadata: sanitizeAuditState(entry.metadata ?? {}),
    });

    if (error) {
        console.warn('[Merchant3Alpha] Falha não-bloqueante ao gravar audit_logs:', error.message);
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

    if (policiesRes.error && !isMissingMerchant3RelationError(policiesRes.error)) {
        throw policiesRes.error;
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
        lastAttemptAt: null,
        lastSyncAt: null,
        lastCompleteSyncAt: null,
        lastSyncStatus: null,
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
                totalLocalProducts: products.length,
                totalSynced: 0,
                unverifiedLocalProducts: products.length,
                approved: 0,
                limited: 0,
                pending: 0,
                disapproved: 0,
                unknown: 0,
                openIssues: 0,
                resolvedIssues: 0,
                ignoredIssues: 0,
                localIssues: 0,
                googleIssues: 0,
                severityAlertsCount: 0,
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
              lastAttemptAt: row.last_attempt_at ?? null,
              lastSyncAt: row.last_sync_at ?? null,
              lastCompleteSyncAt: row.last_complete_sync_at ?? null,
              lastSyncStatus: row.last_sync_status ?? null,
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
    const resolvedIssues = issues.filter((issue) => issue.status === 'resolved').length;
    const ignoredIssues = issues.filter((issue) => issue.status === 'ignored').length;
    const googleIssues = issues.filter((issue) => issue.source === 'google_merchant_api').length;
    const localIssues = issues.length - googleIssues;
    const severityAlertsCount = issues.filter(
        (issue) => issue.status === 'ignored' && Boolean(issue.severity_changed_while_ignored)
    ).length;

    const statusSummary = {
        totalLocalProducts: products.length,
        totalSynced: productStatuses.length,
        unverifiedLocalProducts: Math.max(0, products.length - productStatuses.length),
        approved: productStatuses.filter((item) => item.approval_status === 'approved').length,
        limited: productStatuses.filter((item) => item.approval_status === 'limited').length,
        pending: productStatuses.filter((item) => item.approval_status === 'pending').length,
        disapproved: productStatuses.filter((item) => item.approval_status === 'disapproved').length,
        unknown: productStatuses.filter((item) => item.approval_status === 'unknown').length,
        openIssues,
        resolvedIssues,
        ignoredIssues,
        localIssues,
        googleIssues,
        severityAlertsCount,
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
    if ('config' in raw && raw.config !== undefined) {
        const cfg =
            raw.config && typeof raw.config === 'object' && !Array.isArray(raw.config)
                ? (raw.config as Record<string, unknown>)
                : null;
        if (!cfg || cfg.write_locked === false || cfg.alpha_readonly === false) {
            throw new Error(
                'Bloqueio de segurança: write_locked e alpha_readonly não podem ser desativados na fase Alpha.'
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
        lastAttemptAt: data.last_attempt_at ?? null,
        lastSyncAt: data.last_sync_at ?? null,
        lastCompleteSyncAt: data.last_complete_sync_at ?? null,
        lastSyncStatus: data.last_sync_status ?? null,
        lastError: data.last_error ?? null,
        writeLocked: ALPHA_WRITE_LOCKED,
    };
}

export async function transitionMerchantIssueStatus(
    client: SupabaseClient,
    params: {
        issueId: string;
        targetStatus: 'open' | 'ignored' | 'resolved';
        actor: string;
        reason?: string | null;
    }
): Promise<{ updated: boolean; id: string; status: string }> {
    const cleanId = params.issueId?.trim();
    if (!cleanId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cleanId)) {
        throw new Error('Identificador de diagnóstico inválido.');
    }
    if (!['open', 'ignored', 'resolved'].includes(params.targetStatus)) {
        throw new Error('Status de diagnóstico inválido.');
    }

    const { data, error } = await client.rpc('admin_transition_merchant_issue_status', {
        p_issue_id: cleanId,
        p_target_status: params.targetStatus,
        p_actor: params.actor.trim() || 'admin_session',
        p_reason: params.reason ? params.reason.trim().slice(0, 300) : null,
    });

    if (error) {
        const code = typeof error.code === 'string' ? error.code : '';
        const msg = typeof error.message === 'string' ? error.message.toLowerCase() : '';
        if (
            code === 'PGRST202' ||
            code === '42883' ||
            msg.includes('admin_transition_merchant_issue_status') ||
            msg.includes('could not find the function')
        ) {
            throw new Error(
                'A função de transição de diagnósticos ainda não está disponível neste banco. Aplique a migration 20261206000000_merchant_3_0_alpha4_stability.sql primeiro.'
            );
        }
        throw error;
    }

    const result = (data || {}) as { updated?: boolean; id?: string; status?: string };
    return {
        updated: Boolean(result.updated),
        id: String(result.id || cleanId),
        status: String(result.status || params.targetStatus),
    };
}

function buildSupabasePersistenceAdapter(client: SupabaseClient): MerchantSyncPersistenceAdapter {
    return {
        async getIntegration() {
            const { data, error } = await client
                .from('merchant_integrations')
                .select('*')
                .eq('provider', 'google_merchant')
                .maybeSingle();
            return { data, error };
        },
        async enqueueJob(input) {
            const { data, error } = await client
                .from('merchant_sync_jobs')
                .upsert(input, { onConflict: 'idempotency_key', ignoreDuplicates: true })
                .select('id')
                .maybeSingle();
            return { data, error };
        },
        async claimJob(params) {
            const { data, error } = await client.rpc('claim_merchant_sync_job', params);
            return { data, error };
        },
        async renewLease(params) {
            const { data, error } = await client.rpc('renew_merchant_sync_lease', params);
            return { data: typeof data === 'boolean' ? data : null, error };
        },
        async listLocalProducts() {
            const { data, error } = await client.from('produtos').select('id, nome, item_group_id');
            return { data: (data || []) as LocalCatalogProductRef[], error };
        },
        async commitSyncResult(params) {
            const { data, error } = await client.rpc('commit_merchant_readonly_sync_result', params);
            return { data, error };
        },
        async failJob(params) {
            const { data, error } = await client.rpc('fail_merchant_sync_job', params);
            return { data, error };
        },
        async insertAuditLog(entry) {
            const { error } = await client.from('audit_logs').insert(entry);
            return { error };
        },
    };
}

export async function enqueueAndRunMerchantReadOnlySync(
    client: SupabaseClient,
    options: RunMerchantReadOnlySyncOptions
): Promise<RunMerchantReadOnlySyncResult> {
    const adapter = buildSupabasePersistenceAdapter(client);
    return executeMerchantReadOnlySync(adapter, options, {
        getAccessToken: async () => {
            const tokenCache = createScopedGoogleTokenCache();
            const tokenResult = await getGoogleAccessToken({
                scopes: GOOGLE_MERCHANT_READONLY_SCOPES,
                cache: tokenCache,
            });
            return tokenResult.accessToken;
        },
    });
}
