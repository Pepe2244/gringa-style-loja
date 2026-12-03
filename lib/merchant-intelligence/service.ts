import 'server-only';

import type { SupabaseClient } from '@supabase/supabase-js';
import type { MerchantProductInput, ShippingPolicyRecord } from '@/lib/merchant';
import { loadRcCommercial } from '@/lib/merchant-rc/commercial-service';
import { findRcCommercialRecommendations, RC_COMMERCIAL_FORMULA_VERSION } from '@/lib/merchant-rc/commercial-score';
import { commercialComparison, compareCommercialPeriods, isRcCommercialFormula,
    type CommercialComparison } from '@/lib/merchant-rc/commercial-comparability';
import { resolveMerchantRcFlags } from '@/lib/merchant-rc/flags';
import { diagnoseApprovedLogistics } from '@/lib/merchant-rc/logistics-diagnostic';
import { asApprovedLogistics, readApprovedLogistics } from '@/lib/merchant-rc/logistics-evidence-store';
import { evaluateCommerceReadiness } from '@/lib/merchant-commerce-readiness';
import { redactSensitiveText } from '@/lib/google-auth';
import { getShippingFallback } from '@/lib/shipping-rates';
import type {
    ProductRankingQuery,
    RecommendationsQuery,
    ShippingProviderId,
    ShippingQuoteRequestBody,
} from '@/app/api/admin/merchant-intelligence/validation';
import {
    COMMERCIAL_FORMULA_VERSION,
    CONFIDENCE_FORMULA_VERSION,
    TECHNICAL_FORMULA_VERSION,
    type Recommendation,
    type RecommendationCategory,
    type RecommendationSeverity,
    type RecommendationState,
} from './types';
import type {
    AdminShippingQuoteView,
    DestinationCountrySummary,
    IntelligenceOverviewView,
    LogisticsCenterView,
    LogisticsOverviewSummary,
    ProductDetailView,
    ProductRankingItemView,
    ProductRankingView,
    ProductSnapshotHistoryItemView,
    RecommendationListView,
    RecommendationTransitionRequest,
    RecommendationTransitionResult,
    RetentionMaintenanceResultView,
    ShippingQuoteInvalidationView,
} from './view-types';
import { resolveMerchant3BetaFlags } from './flags';
import {
    calculateProductScores,
    emptyConsistency,
    isValidGtin,
    type GoogleApproval,
    type ProductScoringInput,
    type ScoringGoogleIssue,
} from './scoring';
import {
    assessProviderAvailability,
    checkProviderQuoteBudget,
    createCorreiosAdapter,
    createMemoryQuoteCacheStorage,
    createSuperFreteAdapter,
    defaultInFlightQuoteDeduplicator,
    diagnoseProductShipping,
    getOrFetchShippingQuote,
    ShippingQuoteRateLimitError,
    type CachedQuoteEntry,
    type FetchLike,
    type NormalizedQuoteOption,
    type ProductShippingInput,
    type QuoteCacheInvalidation,
    type QuoteCacheStorage,
    type ShippingPolicyInput,
} from './shipping';
import {
    buildSnapshot,
    compareSnapshots,
    DEFAULT_RETENTION,
    type ProductSnapshot,
} from './history';
import {
    collectResolvableRecommendationKeys,
    evaluateRecommendations,
    reconcileRecommendations,
    transitionRecommendationState,
    type NormalizedGoogleStatus,
    type RecommendationRuleInput,
    type StoredRecommendation,
} from './recommendations';

// ---------------------------------------------------------------------------
// Raw DB row helpers (narrow, defensive, never trusts external/untyped JSON)
// ---------------------------------------------------------------------------

interface ProductRow extends MerchantProductInput, ProductShippingInput {
    id: number;
    nome: string;
    slug?: string | null;
    categoria_id?: number | null;
    categorias?: { nome?: string | null } | null;
    descricao?: string | null;
    preco: number | string;
    preco_promocional?: number | string | null;
    inicio_promocao?: string | null;
    fim_promocao?: string | null;
    preco_pix?: number | string | null;
    em_estoque?: boolean | null;
    availability?: string | null;
    imagens?: string[] | null;
    media_urls?: string[] | null;
    merchant_image_url?: string | null;
    merchant_enabled?: boolean | null;
    google_product_category?: string | null;
    product_type?: string | null;
    condition?: string | null;
    brand?: string | null;
    gtin?: string | null;
    mpn?: string | null;
    identifier_exists?: boolean | null;
    color?: string | null;
    size?: string | null;
    gender?: string | null;
    age_group?: string | null;
    material?: string | null;
    created_at?: string | null;
    updated_at?: string | null;
}

interface SyncJobSummaryRow {
    id: string;
    status: string | null;
    finished_at: string | null;
    result_summary: Record<string, unknown> | null;
}

interface DataSourceHealth {
    sourceErrors: string[];
    policiesQueryFailed: boolean;
    statusQueryFailed: boolean;
    issuesQueryFailed: boolean;
    integrationQueryFailed: boolean;
    syncJobsQueryFailed: boolean;
}

interface MerchantStatusRow {
    produto_id: number;
    google_offer_id: string | null;
    approval_status: string | null;
    destination_statuses: unknown;
    item_issues_count: number | null;
    last_google_sync_at: string | null;
}

interface MerchantIssueRow {
    id: string;
    produto_id: number | null;
    reporting_context: string | null;
    country?: string | null;
    code: string;
    severity: string;
    attribute: string | null;
    title: string | null;
    detail: string | null;
    status: string;
}

interface IntegrationRow {
    provider: string;
    enabled: boolean;
    sync_mode: string;
    merchant_account_id: string | null;
    last_sync_at: string | null;
    last_complete_sync_at: string | null;
    last_sync_status: string | null;
    config: Record<string, unknown> | null;
}

interface StoredScoreRow {
    produto_id: number;
    technical_formula_version: string;
    technical_score: number | string | null;
    technical_status: string;
    technical_coverage: number | string;
    confidence_formula_version: string;
    confidence_score: number | string | null;
    confidence_status: string;
    provisional_technical: boolean;
    provisional_reason: string | null;
    commercial_formula_version: string;
    commercial_score: number | string | null;
    commercial_status: string;
    commercial_reason: string | null;
    dimensions: unknown;
    confidence_components: unknown;
    commercial_metrics: unknown;
    evidence: unknown;
    loss_reasons: unknown;
    unknown_fields: unknown;
    not_applicable_criteria: unknown;
    calculated_at: string;
}

interface SnapshotRow {
    id: string;
    produto_id: number;
    captured_at: string;
    content_hash: string;
    technical_formula_version: string;
    technical_score: number | string | null;
    technical_status: string;
    confidence_formula_version: string;
    confidence_score: number | string | null;
    confidence_status: string;
    commercial_formula_version: string;
    commercial_score: number | string | null;
    recommendation_keys: unknown;
    payload: unknown;
}

interface SuggestionRow {
    stable_key: string;
    rule_id: string;
    produto_id: number;
    category: RecommendationCategory;
    severity: RecommendationSeverity;
    priority: number;
    state: RecommendationState;
    source: string;
    evidence: unknown;
    explanation: string;
    qualitative_impact: string;
    effort: Recommendation['effort'];
    first_detected_at: string;
    updated_at: string;
    acknowledged_at: string | null;
    acknowledged_by: string | null;
    ignored_at: string | null;
    ignored_by: string | null;
    ignore_reason: string | null;
    ignored_at_severity: RecommendationSeverity | null;
    resolved_at: string | null;
    note: string | null;
    reopen_count: number | null;
}

interface ShippingQuoteRow {
    cache_key: string;
    provider: string;
    status: string;
    source: string;
    options: unknown;
    failure_kind: string | null;
    config_version: string;
    fetched_at: string;
    expires_at: string;
}

function toFiniteNumber(value: unknown): number | null {
    if (value === null || value === undefined || value === '') return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
}

function normalizeApproval(raw: string | null | undefined): GoogleApproval {
    if (raw === 'approved' || raw === 'disapproved' || raw === 'pending' || raw === 'limited') {
        return raw;
    }
    return 'unknown';
}

function normalizeRuleGoogleStatus(status: MerchantStatusRow | undefined): NormalizedGoogleStatus {
    if (!status) return 'not_synced';
    return normalizeApproval(status.approval_status);
}

function parseDestinations(raw: unknown): Array<{
    reportingContext: string;
    approvedCountries: string[];
    pendingCountries: string[];
    disapprovedCountries: string[];
}> {
    if (!Array.isArray(raw)) return [];
    const out: Array<{
        reportingContext: string;
        approvedCountries: string[];
        pendingCountries: string[];
        disapprovedCountries: string[];
    }> = [];
    for (const entry of raw) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
        const rec = entry as Record<string, unknown>;
        const ctx = typeof rec.reportingContext === 'string' ? rec.reportingContext.trim() : '';
        if (!ctx) continue;
        const cleanList = (v: unknown) =>
            Array.isArray(v)
                ? Array.from(new Set(v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim().toUpperCase()))).sort()
                : [];
        out.push({
            reportingContext: ctx,
            approvedCountries: cleanList(rec.approvedCountries),
            pendingCountries: cleanList(rec.pendingCountries),
            disapprovedCountries: cleanList(rec.disapprovedCountries),
        });
    }
    return out;
}

function resolveProductCategoryName(product: ProductRow): string | null {
    const joined = typeof product.categorias?.nome === 'string' ? product.categorias.nome.trim() : '';
    if (joined) return joined;
    const legacy = typeof product.categoriaNome === 'string' ? product.categoriaNome.trim() : '';
    if (legacy) return legacy;
    const productType = typeof product.product_type === 'string' ? product.product_type.trim() : '';
    return productType || null;
}

function countProductImages(product: ProductRow): { imageCount: number; hasMainImage: boolean } {
    const merchantMain = typeof product.merchant_image_url === 'string' ? product.merchant_image_url.trim() : '';
    const imagens = Array.isArray(product.imagens)
        ? product.imagens.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).map((s) => s.trim())
        : [];
    const mediaUrls = Array.isArray(product.media_urls)
        ? product.media_urls.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).map((s) => s.trim())
        : [];
    const unique = new Set<string>([...imagens, ...mediaUrls]);
    if (merchantMain) unique.add(merchantMain);
    const hasMainImage = Boolean(merchantMain) || imagens.length > 0 || mediaUrls.length > 0;
    return { imageCount: unique.size, hasMainImage };
}

function requiresApparel(product: ProductRow): boolean {
    const categoryName = resolveProductCategoryName(product) ?? '';
    const cat = `${categoryName} ${product.google_product_category ?? ''} ${product.product_type ?? ''}`.toLowerCase();
    return /vestu|camis|bon[eé]|touca|bota|botina|cal[cç]ado|apparel|clothing|shoes/.test(cat);
}

function asRecord(value: unknown): Record<string, unknown> | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return value as Record<string, unknown>;
}

function resolveSyncIndicators(
    integration: IntegrationRow | null,
    latestSyncJob: SyncJobSummaryRow | null,
    health: DataSourceHealth
): {
    responseComplete: boolean | null;
    duplicates: number | null;
    countryGranularityImplemented: boolean;
    countryGranularityObservedInLastSync: boolean;
    countryScopesInLastSync: number | null;
    malformedEntriesInLastSync: number | null;
} {
    const summary = !health.syncJobsQueryFailed ? asRecord(latestSyncJob?.result_summary) : null;

    let responseComplete: boolean | null = null;
    if (typeof summary?.responseComplete === 'boolean') {
        responseComplete = summary.responseComplete;
    } else if (!health.integrationQueryFailed) {
        responseComplete =
            integration?.last_sync_status === 'succeeded'
                ? true
                : integration?.last_sync_status === 'partial'
                  ? false
                  : null;
    }

    const duplicates = summary ? toFiniteNumber(summary.duplicateOfferIdsCount) : null;
    const countryGranularityObservedInLastSync = summary?.countryReconciliationApplied === true;
    const countryScopesInLastSync = summary ? toFiniteNumber(summary.countryScopesCount) : null;
    const malformedEntriesInLastSync = summary ? toFiniteNumber(summary.malformedProductEntriesCount) : null;

    return {
        responseComplete,
        duplicates,
        countryGranularityImplemented: true,
        countryGranularityObservedInLastSync,
        countryScopesInLastSync,
        malformedEntriesInLastSync,
    };
}

function mapSuggestionRow(row: SuggestionRow): StoredRecommendation {
    return {
        stableKey: row.stable_key,
        ruleId: row.rule_id,
        productId: row.produto_id,
        category: row.category,
        severity: row.severity,
        priority: row.priority,
        state: row.state,
        source: row.source,
        evidence: Array.isArray(row.evidence) ? (row.evidence as Recommendation['evidence']) : [],
        explanation: row.explanation,
        qualitativeImpact: row.qualitative_impact,
        effort: row.effort,
        firstDetectedAt: row.first_detected_at,
        updatedAt: row.updated_at,
        acknowledgedAt: row.acknowledged_at,
        acknowledgedBy: row.acknowledged_by,
        ignoredAt: row.ignored_at,
        ignoredBy: row.ignored_by,
        ignoreReason: row.ignore_reason,
        ignoredAtSeverity: row.ignored_at_severity,
        resolvedAt: row.resolved_at,
        note: row.note,
        reopenCount: row.reopen_count ?? 0,
    };
}

function visibleSuggestions(rows: SuggestionRow[]) {
    const rcEnabled = resolveMerchantRcFlags().enabled;
    return rows.filter((row) => rcEnabled || !row.stable_key.startsWith('merchant_rc:')).map(mapSuggestionRow);
}

function buildScoringInput(
    product: ProductRow,
    status: MerchantStatusRow | undefined,
    issues: MerchantIssueRow[],
    shipping: ReturnType<typeof diagnoseProductShipping> | null,
    responseComplete: boolean | null,
    nowIso: string,
    sourceHealth?: Partial<Pick<DataSourceHealth, 'statusQueryFailed' | 'issuesQueryFailed' | 'policiesQueryFailed'>>
): ProductScoringInput {
    const { imageCount, hasMainImage } = countProductImages(product);
    const statusFailed = sourceHealth?.statusQueryFailed === true;
    const issuesFailed = sourceHealth?.issuesQueryFailed === true;
    const policiesFailed = sourceHealth?.policiesQueryFailed === true;

    const openGoogleIssues: ScoringGoogleIssue[] = issuesFailed
        ? []
        : issues
              .filter((i) => i.status === 'open')
              .map((i) => ({
                  code: i.code,
                  severity: i.severity === 'error' || i.severity === 'warning' ? i.severity : 'info',
                  attribute: i.attribute,
              }));

    const issuesObserved =
        Boolean(status) && !statusFailed && !issuesFailed && (responseComplete === true || openGoogleIssues.length > 0);

    return {
        productId: product.id,
        catalog: {
            name: product.nome ?? null,
            slug: product.slug ?? null,
            description: product.descricao ?? null,
            price: toFiniteNumber(product.preco),
            promoPrice: toFiniteNumber(product.preco_promocional),
            promoStart: product.inicio_promocao ?? null,
            promoEnd: product.fim_promocao ?? null,
            inStock: typeof product.em_estoque === 'boolean' ? product.em_estoque : null,
            availability: product.availability ?? (typeof product.em_estoque === 'boolean' ? (product.em_estoque ? 'in_stock' : 'out_of_stock') : null),
            imageCount,
            hasMainImage,
            googleProductCategory: product.google_product_category ?? null,
            productType: product.product_type ?? resolveProductCategoryName(product),
            condition: product.condition ?? 'new',
            brand: product.brand ?? null,
            gtin: product.gtin ?? null,
            mpn: product.mpn ?? null,
            identifierExists: typeof product.identifier_exists === 'boolean' ? product.identifier_exists : null,
            color: product.color ?? null,
            size: product.size ?? null,
            gender: product.gender ?? null,
            ageGroup: product.age_group ?? null,
            material: product.material ?? null,
            requiresApparelAttributes: requiresApparel(product),
            createdAt: product.created_at ?? null,
            updatedAt: product.updated_at ?? null,
        },
        google:
            status && !statusFailed
                ? {
                      approval: normalizeApproval(status.approval_status),
                      associated: true,
                      responseComplete,
                      issuesObserved,
                      issues: openGoogleIssues,
                      observedAt: status.last_google_sync_at,
                  }
                : null,
        shipping: policiesFailed ? null : shipping,
        shippingObservedAt: policiesFailed ? null : nowIso,
        seoSchema: null,
        consistency: emptyConsistency(),
    };
}

function buildRuleInput(
    product: ProductRow,
    status: MerchantStatusRow | undefined,
    issues: MerchantIssueRow[],
    shipping: ReturnType<typeof diagnoseProductShipping> | null,
    scores: ReturnType<typeof calculateProductScores>
): RecommendationRuleInput {
    const { imageCount } = countProductImages(product);
    const missingCommercialAttributes: string[] = [];
    if (!product.google_product_category?.trim()) missingCommercialAttributes.push('google_product_category');
    if (!product.condition?.trim()) missingCommercialAttributes.push('condition');
    if (requiresApparel(product)) {
        if (!product.color?.trim()) missingCommercialAttributes.push('color');
        if (!product.size?.trim()) missingCommercialAttributes.push('size');
    }

    return {
        productId: product.id,
        productName: product.nome ?? null,
        identifiers: {
            gtin: product.gtin ?? null,
            gtinValid: product.gtin ? isValidGtin(product.gtin) : null,
            mpn: product.mpn ?? null,
            brand: product.brand ?? null,
            identifierExists: typeof product.identifier_exists === 'boolean' ? product.identifier_exists : null,
        },
        pricing: {
            price: toFiniteNumber(product.preco),
            salePrice: toFiniteNumber(product.preco_promocional),
            pixPrice: toFiniteNumber(product.preco_pix),
        },
        stock: {
            inStock: typeof product.em_estoque === 'boolean' ? product.em_estoque : null,
            quantity: null,
            availabilityMismatch: null,
        },
        missingCommercialAttributes,
        seo: {
            titleLength: product.nome ? product.nome.trim().length : 0,
            descriptionLength: product.descricao ? product.descricao.trim().length : 0,
            imageCount,
        },
        schemaOrgIssues: null,
        shipping,
        merchantStatus: normalizeRuleGoogleStatus(status),
        merchantIssues: issues
            .filter((i) => i.status === 'open')
            .map((i) => ({ code: i.code, severity: i.severity, description: i.detail ?? i.title })),
        technical: scores.technical,
        confidence: scores.confidence,
        commerceReadiness: null,
        dataObservedAt: status?.last_google_sync_at ?? null,
    };
}

function buildLogisticsOverview(
    diagnostics: ReturnType<typeof diagnoseProductShipping>[],
    policies: ShippingPolicyInput[],
    quotes: ShippingQuoteRow[],
    nowMs: number
): LogisticsOverviewSummary {
    const superfreteConfigured = Boolean(process.env.SUPERFRETE_TOKEN?.trim());
    const correiosConfigured = Boolean(process.env.CORREIOS_TOKEN?.trim());

    const superfreteLast = quotes.find((q) => q.provider === 'superfrete');
    const correiosLast = quotes.find((q) => q.provider === 'correios');

    const sfAvail = assessProviderAvailability({
        tokenConfigured: superfreteConfigured,
        lastQuoteStatus: superfreteLast?.status ?? null,
        lastFailureKind: (superfreteLast?.failure_kind as never) ?? null,
    });
    const crAvail = assessProviderAvailability({
        tokenConfigured: correiosConfigured,
        lastQuoteStatus: correiosLast?.status ?? null,
        lastFailureKind: (correiosLast?.failure_kind as never) ?? null,
    });

    const validCachedQuotesCount = quotes.filter((q) => Date.parse(q.expires_at) > nowMs && q.status === 'ok').length;
    const providerFailureCount = quotes.filter((q) => q.status === 'failure').length;

    return {
        totalProducts: diagnostics.length,
        missingWeightCount: diagnostics.filter((d) => d.weightKg === null || d.missingFields.includes('weight')).length,
        missingDimensionsCount: diagnostics.filter(
            (d) => d.dimensionsCm.length === null || d.dimensionsCm.width === null || d.dimensionsCm.height === null
        ).length,
        invalidFieldsCount: diagnostics.filter((d) => d.invalidFields.length > 0).length,
        manualShippingCount: diagnostics.filter((d) => d.isManual).length,
        freeShippingCount: diagnostics.filter((d) => d.isFree).length,
        calculatedShippingCount: diagnostics.filter((d) => d.isCalculated).length,
        fallbackInUseCount: diagnostics.filter((d) => d.isFallback).length,
        activePoliciesCount: policies.filter((p) => p.active !== false).length,
        cachedQuotesCount: quotes.length,
        validCachedQuotesCount,
        providerFailureCount,
        providerStatuses: [
            { provider: 'superfrete', configured: superfreteConfigured, status: sfAvail.status, note: sfAvail.note },
            { provider: 'correios', configured: correiosConfigured, status: crAvail.status, note: crAvail.note },
        ],
    };
}

function severityRank(severity: RecommendationSeverity): number {
    switch (severity) {
        case 'critical':
            return 5;
        case 'high':
            return 4;
        case 'medium':
            return 3;
        case 'low':
            return 2;
        case 'info':
            return 1;
    }
}

async function fetchCoreData(client: SupabaseClient) {
    const [
        productsRes,
        policiesRes,
        statusRes,
        issuesRes,
        integrationRes,
        latestSyncJobRes,
        scoresRes,
        suggestionsRes,
        quotesRes,
        approvedLogistics,
    ] = await Promise.all([
        client.from('produtos').select('*, categorias(nome)').order('id', { ascending: true }),
        client.from('shipping_policies').select('*').order('shipping_label', { ascending: true }),
        client
            .from('merchant_product_status')
            .select('produto_id, google_offer_id, approval_status, destination_statuses, item_issues_count, last_google_sync_at'),
        client
            .from('merchant_issues')
            .select('id, produto_id, reporting_context, country, code, severity, attribute, title, detail, status'),
        client
            .from('merchant_integrations')
            .select('provider, enabled, sync_mode, merchant_account_id, last_sync_at, last_complete_sync_at, last_sync_status, config')
            .eq('provider', 'google_merchant')
            .maybeSingle(),
        client
            .from('merchant_sync_jobs')
            .select('id, status, finished_at, result_summary')
            .eq('provider', 'google_merchant')
            .eq('job_type', 'readonly_pull')
            .in('status', ['succeeded', 'partial'])
            .order('finished_at', { ascending: false })
            .limit(1)
            .maybeSingle(),
        client.from('product_health_scores').select('*'),
        client.from('optimization_suggestions').select('*').order('priority', { ascending: false }),
        client.from('shipping_quotes').select('*').order('fetched_at', { ascending: false }).limit(200),
        resolveMerchantRcFlags().canonicalLogistics ? readApprovedLogistics(client) : Promise.resolve(undefined),
    ]);

    if (productsRes.error) throw new Error(productsRes.error.message);
    if (scoresRes.error) throw new Error(scoresRes.error.message);
    if (suggestionsRes.error) throw new Error(suggestionsRes.error.message);
    if (quotesRes.error) throw new Error(quotesRes.error.message);

    const sourceErrors: string[] = [];
    const policiesQueryFailed = Boolean(policiesRes.error);
    const statusQueryFailed = Boolean(statusRes.error);
    const issuesQueryFailed = Boolean(issuesRes.error);
    const integrationQueryFailed = Boolean(integrationRes.error);
    const syncJobsQueryFailed = Boolean(latestSyncJobRes.error);

    if (policiesRes.error) {
        sourceErrors.push(`shipping_policies: ${redactSensitiveText(policiesRes.error.message)}`);
    }
    if (statusRes.error) {
        sourceErrors.push(`merchant_product_status: ${redactSensitiveText(statusRes.error.message)}`);
    }
    if (issuesRes.error) {
        sourceErrors.push(`merchant_issues: ${redactSensitiveText(issuesRes.error.message)}`);
    }
    if (integrationRes.error) {
        sourceErrors.push(`merchant_integrations: ${redactSensitiveText(integrationRes.error.message)}`);
    }
    if (latestSyncJobRes.error) {
        sourceErrors.push(`merchant_sync_jobs: ${redactSensitiveText(latestSyncJobRes.error.message)}`);
    }

    const health: DataSourceHealth = {
        sourceErrors,
        policiesQueryFailed,
        statusQueryFailed,
        issuesQueryFailed,
        integrationQueryFailed,
        syncJobsQueryFailed,
    };

    const allProducts = (productsRes.data ?? []) as ProductRow[];
    const policies = policiesQueryFailed
        ? []
        : ((policiesRes.data ?? []) as (ShippingPolicyRecord & ShippingPolicyInput)[]);
    const statuses = statusQueryFailed ? [] : ((statusRes.data ?? []) as MerchantStatusRow[]);
    const issues = issuesQueryFailed ? [] : ((issuesRes.data ?? []) as MerchantIssueRow[]);
    const integration = integrationQueryFailed ? null : ((integrationRes.data ?? null) as IntegrationRow | null);
    const latestSyncJob = syncJobsQueryFailed ? null : ((latestSyncJobRes.data ?? null) as SyncJobSummaryRow | null);
    const storedScores = (scoresRes.data ?? []) as StoredScoreRow[];
    const suggestions = visibleSuggestions((suggestionsRes.data ?? []) as SuggestionRow[]);
    const quotes = (quotesRes.data ?? []) as ShippingQuoteRow[];

    return {
        products: allProducts,
        policies,
        statuses,
        issues,
        integration,
        latestSyncJob,
        storedScores,
        suggestions,
        quotes,
        approvedLogistics,
        health,
    };
}

async function fetchRcRecalculationData(client: SupabaseClient) {
    const canonicalLogistics = resolveMerchantRcFlags().canonicalLogistics;
    const { data, error } = await client.rpc(canonicalLogistics ? 'read_merchant_rc_recalc_logistics_evidence' : 'read_merchant_rc_recalc_evidence');
    const evidence = asRecord(data);
    const revision = toFiniteNumber(evidence?.revision);
    if (error || !evidence || revision === null || !Number.isSafeInteger(revision) || revision < 0 ||
        !Array.isArray(evidence.products) || !Array.isArray(evidence.policies) ||
        !Array.isArray(evidence.statuses) || !Array.isArray(evidence.issues) || !Array.isArray(evidence.suggestions)) {
        throw new Error('Evidências transacionais da Merchant RC indisponíveis.');
    }
    const health: DataSourceHealth = {
        sourceErrors: [], policiesQueryFailed: false, statusQueryFailed: false,
        issuesQueryFailed: false, integrationQueryFailed: false, syncJobsQueryFailed: false,
    };
    return {
        revision,
        products: evidence.products as ProductRow[],
        policies: evidence.policies as (ShippingPolicyRecord & ShippingPolicyInput)[],
        statuses: evidence.statuses as MerchantStatusRow[],
        issues: evidence.issues as MerchantIssueRow[],
        integration: evidence.integration as IntegrationRow | null,
        latestSyncJob: evidence.latestSyncJob as SyncJobSummaryRow | null,
        suggestions: (evidence.suggestions as SuggestionRow[]).map(mapSuggestionRow),
        approvedLogistics: canonicalLogistics ? asApprovedLogistics(evidence.approvedLogistics) : undefined,
        health,
    };
}

// ---------------------------------------------------------------------------
// Public Service Functions
// ---------------------------------------------------------------------------

export async function getIntelligenceOverview(client: SupabaseClient): Promise<IntelligenceOverviewView> {
    const nowIso = new Date().toISOString();
    const nowMs = Date.parse(nowIso);
    const flags = resolveMerchant3BetaFlags(process.env);
    const { products, policies, statuses, issues, integration, latestSyncJob, storedScores, suggestions, quotes, approvedLogistics, health } =
        await fetchCoreData(client);

    const statusByProduct = new Map(statuses.map((s) => [s.produto_id, s]));
    const scoreByProduct = new Map(storedScores.map((s) => [s.produto_id, s]));
    const productNameById = new Map(products.map((p) => [p.id, p.nome]));
    const issuesByProduct = new Map<number, MerchantIssueRow[]>();
    for (const iss of issues) {
        if (iss.produto_id == null) continue;
        const arr = issuesByProduct.get(iss.produto_id) ?? [];
        arr.push(iss);
        issuesByProduct.set(iss.produto_id, arr);
    }

    const syncIndicators = resolveSyncIndicators(integration, latestSyncJob, health);
    const responseComplete = syncIndicators.responseComplete;

    const diagnostics = products.map((p) => diagnoseApprovedLogistics(p, policies, nowIso, approvedLogistics));
    const logisticsSummary = buildLogisticsOverview(diagnostics, policies, quotes, nowMs);

    // Compute live fallback scores in-memory if product_health_scores has not been recalculated yet
    let techSum = 0;
    let techCount = 0;
    let provisionalCount = 0;
    let unavailableCount = 0;
    let confSum = 0;
    let confCount = 0;
    let lowConfidenceCount = 0;
    const commercialScores: Array<{ period: string; score: number }> = [];
    let commercialProvisionalCount = 0;
    const rcCommercialEnabled = resolveMerchantRcFlags().merchantReports;

    for (let idx = 0; idx < products.length; idx++) {
        const p = products[idx];
        const persisted = scoreByProduct.get(p.id);
        if (persisted) {
            if (rcCommercialEnabled && persisted.commercial_formula_version === RC_COMMERCIAL_FORMULA_VERSION
                && nowMs - Date.parse(persisted.calculated_at) <= 7 * 86_400_000) {
                const score = toFiniteNumber(persisted.commercial_score);
                const comparison = commercialComparison(persisted.commercial_formula_version, asRecord(persisted.commercial_metrics));
                if (score !== null && comparison?.nominalCoverage === 100) {
                    commercialScores.push({ period: comparison.periodStart + ':' + comparison.periodEnd, score });
                } else if (score !== null) {
                    commercialProvisionalCount++;
                }
            }
            const tScore = toFiniteNumber(persisted.technical_score);
            const cScore = toFiniteNumber(persisted.confidence_score);
            if (tScore !== null) {
                techSum += tScore;
                techCount += 1;
            } else {
                unavailableCount += 1;
            }
            if (persisted.technical_status === 'provisional' || persisted.provisional_technical) {
                provisionalCount += 1;
            }
            if (cScore !== null) {
                confSum += cScore;
                confCount += 1;
                if (cScore < 60) lowConfidenceCount += 1;
            }
        } else {
            const input = buildScoringInput(
                p,
                statusByProduct.get(p.id),
                issuesByProduct.get(p.id) ?? [],
                diagnostics[idx],
                responseComplete,
                nowIso,
                health
            );
            const computed = calculateProductScores(input, null, nowIso);
            if (computed.technical.score !== null) {
                techSum += computed.technical.score;
                techCount += 1;
            } else {
                unavailableCount += 1;
            }
            if (computed.technical.status === 'provisional' || computed.confidence.provisionalTechnical) {
                provisionalCount += 1;
            }
            if (computed.confidence.score !== null) {
                confSum += computed.confidence.score;
                confCount += 1;
                if (computed.confidence.score < 60) lowConfidenceCount += 1;
            }
        }
    }

    // Destination & country breakdown from observed destination_statuses
    const destMap = new Map<string, DestinationCountrySummary>();
    let approvedInObservedDestinations = 0;
    for (const p of products) {
        const st = statusByProduct.get(p.id);
        if (!st) continue;
        if (st.approval_status === 'approved') approvedInObservedDestinations += 1;
        for (const d of parseDestinations(st.destination_statuses)) {
            const allCountries = new Set([...d.approvedCountries, ...d.pendingCountries, ...d.disapprovedCountries]);
            for (const country of allCountries) {
                const key = `${d.reportingContext}::${country}`;
                const cur = destMap.get(key) ?? {
                    reportingContext: d.reportingContext,
                    country,
                    approved: 0,
                    pending: 0,
                    disapproved: 0,
                };
                if (d.approvedCountries.includes(country)) cur.approved += 1;
                if (d.pendingCountries.includes(country)) cur.pending += 1;
                if (d.disapprovedCountries.includes(country)) cur.disapproved += 1;
                destMap.set(key, cur);
            }
        }
    }

    const readiness = evaluateCommerceReadiness({
        products,
        shippingPolicies: policies,
    });

    const associatedIds = new Set(statuses.map((s) => s.produto_id).filter((id) => productNameById.has(id)));
    const googleNotAssociated = statuses.filter((s) => !productNameById.has(s.produto_id)).length;
    const missingInGoogle = products.length - associatedIds.size;

    const openRecommendations = suggestions
        .filter((r) => r.state === 'open')
        .sort((a, b) => b.priority - a.priority || a.stableKey.localeCompare(b.stableKey))
        .slice(0, 10)
        .map((r) => ({ ...r, productName: productNameById.get(r.productId) ?? null }));

    const techAvg = techCount > 0 ? Math.round((techSum / techCount) * 10) / 10 : null;
    const confAvg = confCount > 0 ? Math.round((confSum / confCount) * 10) / 10 : null;

    const latestCommercialPeriod = commercialScores.map(({ period }) => period).sort().at(-1);
    const comparableCommercialScores = commercialScores.filter(({ period }) => period === latestCommercialPeriod);
    const commercialAverage = comparableCommercialScores.length
        ? Math.round(10 * comparableCommercialScores.reduce((sum, { score }) => sum + score, 0) / comparableCommercialScores.length) / 10
        : null;
    return {
        calculatedAt: nowIso,
        betaEnabled: flags.intelligenceEnabled,
        totalProducts: products.length,
        approvedInObservedDestinations,
        technicalHealth: {
            averageScore: techAvg,
            status:
                techAvg === null
                    ? 'unavailable'
                    : provisionalCount > 0
                      ? 'provisional'
                      : 'available',
            provisionalCount,
            unavailableCount,
            evaluatedCount: techCount,
            formulaVersion: TECHNICAL_FORMULA_VERSION,
        },
        dataConfidence: {
            averageScore: confAvg,
            status:
                confAvg === null
                    ? 'unavailable'
                    : lowConfidenceCount > 0
                      ? 'provisional'
                      : 'available',
            lowConfidenceCount,
            formulaVersion: CONFIDENCE_FORMULA_VERSION,
        },
        commercialPerformance: {
            averageScore: commercialAverage,
            status: commercialAverage === null ? 'insufficient_data' : 'available',
            evaluatedCount: comparableCommercialScores.length,
            provisionalCount: commercialProvisionalCount,
            reason: commercialAverage !== null ? '' : commercialProvisionalCount
                ? 'Média disponível quando houver pontuações com os quatro componentes no mesmo período.'
                : 'Aguardando evidência comercial suficiente e recálculo.',
            formulaVersion: rcCommercialEnabled ? RC_COMMERCIAL_FORMULA_VERSION : COMMERCIAL_FORMULA_VERSION,
        },
        commerceReadiness: {
            score: readiness.overallScore,
            status: readiness.freeListingsReadiness,
            readyCount: readiness.checks.filter((c) => c.status === 'ready').length,
            warningCount: readiness.checks.filter((c) => c.status === 'warning').length,
            blockedCount: readiness.checks.filter((c) => c.status === 'blocked').length,
        },
        catalogCoverage: {
            localProducts: products.length,
            googleAssociated: associatedIds.size,
            percent: products.length > 0 ? Math.round((associatedIds.size / products.length) * 1000) / 10 : null,
            responseComplete,
            missingInGoogle,
            googleNotAssociated,
            duplicates: syncIndicators.duplicates,
        },
        syncGovernance: {
            syncMode: integration?.sync_mode ?? 'xml_primary_api_readonly',
            writeLocked: true,
            cronEnabled: false,
            lastValidSyncAt: integration?.last_sync_at ?? null,
            lastCompleteSyncAt: integration?.last_complete_sync_at ?? null,
            lastSyncStatus: integration?.last_sync_status ?? null,
        },
        destinationsByContextAndCountry: Array.from(destMap.values()).sort(
            (a, b) => a.reportingContext.localeCompare(b.reportingContext) || a.country.localeCompare(b.country)
        ),
        priorityRecommendations: openRecommendations,
        logisticsSummary,
        reconciliationQuality: {
            countryGranularitySupported: syncIndicators.countryGranularityObservedInLastSync,
            countryGranularityImplemented: syncIndicators.countryGranularityImplemented,
            countryGranularityObservedInLastSync: syncIndicators.countryGranularityObservedInLastSync,
            countryScopesInLastSync: syncIndicators.countryScopesInLastSync,
            malformedEntriesInLastSync: syncIndicators.malformedEntriesInLastSync,
            openIssuesCount: issues.filter((i) => i.status === 'open').length,
            ignoredIssuesCount: issues.filter((i) => i.status === 'ignored').length,
            resolvedIssuesCount: issues.filter((i) => i.status === 'resolved').length,
        },
        ...(health.sourceErrors.length > 0 ? { sourceErrors: health.sourceErrors } : {}),
    };
}

export async function listProductRanking(
    client: SupabaseClient,
    query: ProductRankingQuery
): Promise<ProductRankingView> {
    const nowIso = new Date().toISOString();
    const { products, policies, statuses, issues, integration, latestSyncJob, storedScores, suggestions, approvedLogistics, health } =
        await fetchCoreData(client);

    const statusByProduct = new Map(statuses.map((s) => [s.produto_id, s]));
    const scoreByProduct = new Map(storedScores.map((s) => [s.produto_id, s]));
    const issuesByProduct = new Map<number, MerchantIssueRow[]>();
    for (const iss of issues) {
        if (iss.produto_id == null) continue;
        const arr = issuesByProduct.get(iss.produto_id) ?? [];
        arr.push(iss);
        issuesByProduct.set(iss.produto_id, arr);
    }
    const openRecsByProduct = new Map<number, StoredRecommendation[]>();
    for (const rec of suggestions) {
        if (rec.state !== 'open') continue;
        const arr = openRecsByProduct.get(rec.productId) ?? [];
        arr.push(rec);
        openRecsByProduct.set(rec.productId, arr);
    }

    const { responseComplete } = resolveSyncIndicators(integration, latestSyncJob, health);

    const categories = Array.from(
        new Set(products.map((p) => resolveProductCategoryName(p)).filter((c): c is string => Boolean(c)))
    ).sort();

    const items: ProductRankingItemView[] = products.map((p) => {
        const st = statusByProduct.get(p.id);
        const prodIssues = issuesByProduct.get(p.id) ?? [];
        const shipping = diagnoseApprovedLogistics(p, policies, nowIso, approvedLogistics);
        const persisted = scoreByProduct.get(p.id);
        const recs = openRecsByProduct.get(p.id) ?? [];

        let technicalScore: number | null;
        let technicalStatus: ProductRankingItemView['technicalStatus'];
        let confidenceScore: number | null;
        let confidenceStatus: ProductRankingItemView['confidenceStatus'];
        let provisionalTechnical: boolean;
        let commercialScore: number | null;
        let commercialStatus: ProductRankingItemView['commercialStatus'];
        let comparison: CommercialComparison | null = null;

        if (persisted) {
            technicalScore = toFiniteNumber(persisted.technical_score);
            technicalStatus = persisted.technical_status as ProductRankingItemView['technicalStatus'];
            confidenceScore = toFiniteNumber(persisted.confidence_score);
            confidenceStatus = persisted.confidence_status as ProductRankingItemView['confidenceStatus'];
            provisionalTechnical = persisted.provisional_technical;
            const available = !isRcCommercialFormula(persisted.commercial_formula_version) ||
                (resolveMerchantRcFlags().merchantReports && Date.parse(nowIso) - Date.parse(persisted.calculated_at) <= 7 * 86_400_000);
            commercialScore = available ? toFiniteNumber(persisted.commercial_score) : null;
            commercialStatus = available ? persisted.commercial_status as ProductRankingItemView['commercialStatus'] : 'insufficient_data';
            if (commercialScore !== null) {
                comparison = commercialComparison(persisted.commercial_formula_version, asRecord(persisted.commercial_metrics));
            }
        } else {
            const computed = calculateProductScores(
                buildScoringInput(p, st, prodIssues, shipping, responseComplete, nowIso, health),
                null,
                nowIso
            );
            technicalScore = computed.technical.score;
            technicalStatus = computed.technical.status;
            confidenceScore = computed.confidence.score;
            confidenceStatus = computed.confidence.status;
            provisionalTechnical = computed.confidence.provisionalTechnical;
            commercialScore = computed.commercial.score;
            commercialStatus = computed.commercial.status;
        }

        let highestSeverity: RecommendationSeverity | null = null;
        for (const r of recs) {
            if (!highestSeverity || severityRank(r.severity) > severityRank(highestSeverity)) {
                highestSeverity = r.severity;
            }
        }

        return {
            productId: p.id,
            name: p.nome,
            slug: p.slug ?? null,
            category: resolveProductCategoryName(p),
            sku: null,
            gtin: p.gtin ?? null,
            inStock: p.em_estoque !== false,
            availability: p.availability ?? (p.em_estoque === false ? 'out_of_stock' : 'in_stock'),
            price: toFiniteNumber(p.preco),
            technicalScore,
            technicalStatus,
            confidenceScore,
            confidenceStatus,
            provisionalTechnical,
            commercialScore,
            commercialStatus,
            commercialComparison: comparison,
            googleStatus: st?.approval_status ?? 'not_synced',
            shippingSummary: {
                isManual: shipping.isManual,
                isFree: shipping.isFree,
                isCalculated: shipping.isCalculated,
                isFallback: shipping.isFallback,
                hasMissingPackageData: !shipping.hasRealPackage,
                policyLabel: shipping.policyLabel,
                rateOrigin: shipping.rateOrigin,
            },
            openRecommendationsCount: recs.length,
            highestSeverity,
            hasCommercialIssues: recs.some((r) =>
                ['pricing', 'stock', 'commercial_attributes', 'identifiers', 'merchant_center'].includes(r.category)
            ),
            updatedAt: persisted?.calculated_at ?? p.updated_at ?? null,
        };
    });

    const sliced = items.slice(query.offset, query.offset + query.limit);
    return {
        total: items.length,
        limit: query.limit,
        offset: query.offset,
        categories,
        items: sliced,
    };
}

export async function getProductDetail(
    client: SupabaseClient,
    productId: number
): Promise<ProductDetailView | null> {
    const nowIso = new Date().toISOString();
    const rcCommercialEnabled = resolveMerchantRcFlags().merchantReports;
    const [productRes, policiesRes, statusRes, issuesRes, integrationRes, latestSyncJobRes, suggestionsRes, snapshotsRes, commercialRes, approvedLogistics] =
        await Promise.all([
            client.from('produtos').select('*, categorias(nome)').eq('id', productId).maybeSingle(),
            client.from('shipping_policies').select('*'),
            client
                .from('merchant_product_status')
                .select('produto_id, google_offer_id, approval_status, destination_statuses, item_issues_count, last_google_sync_at')
                .eq('produto_id', productId)
                .maybeSingle(),
            client
                .from('merchant_issues')
                .select('id, produto_id, reporting_context, country, code, severity, attribute, title, detail, status')
                .eq('produto_id', productId),
            client
                .from('merchant_integrations')
                .select('last_sync_status')
                .eq('provider', 'google_merchant')
                .maybeSingle(),
            client
                .from('merchant_sync_jobs')
                .select('id, status, finished_at, result_summary')
                .eq('provider', 'google_merchant')
                .eq('job_type', 'readonly_pull')
                .in('status', ['succeeded', 'partial'])
                .order('finished_at', { ascending: false })
                .limit(1)
                .maybeSingle(),
            client
                .from('optimization_suggestions')
                .select('*')
                .eq('produto_id', productId)
                .order('priority', { ascending: false }),
            client
                .from('product_health_score_snapshots')
                .select('*')
                .eq('produto_id', productId)
                .order('captured_at', { ascending: false })
                .limit(30),
            rcCommercialEnabled ? client.from('product_health_scores').select('*').eq('produto_id', productId).maybeSingle() : Promise.resolve(null),
            resolveMerchantRcFlags().canonicalLogistics ? readApprovedLogistics(client, [productId]) : Promise.resolve(undefined),
        ]);

    if (productRes.error) throw new Error(productRes.error.message);
    if (suggestionsRes.error) throw new Error(suggestionsRes.error.message);
    if (snapshotsRes.error) throw new Error(snapshotsRes.error.message);

    const product = productRes.data as ProductRow | null;
    if (!product) return null;

    const sourceErrors: string[] = [];
    const policiesQueryFailed = Boolean(policiesRes.error);
    const statusQueryFailed = Boolean(statusRes.error);
    const issuesQueryFailed = Boolean(issuesRes.error);
    const integrationQueryFailed = Boolean(integrationRes.error);
    const syncJobsQueryFailed = Boolean(latestSyncJobRes.error);

    if (policiesRes.error) sourceErrors.push(`shipping_policies: ${redactSensitiveText(policiesRes.error.message)}`);
    if (statusRes.error) sourceErrors.push(`merchant_product_status: ${redactSensitiveText(statusRes.error.message)}`);
    if (issuesRes.error) sourceErrors.push(`merchant_issues: ${redactSensitiveText(issuesRes.error.message)}`);
    if (integrationRes.error) sourceErrors.push(`merchant_integrations: ${redactSensitiveText(integrationRes.error.message)}`);
    if (latestSyncJobRes.error) sourceErrors.push(`merchant_sync_jobs: ${redactSensitiveText(latestSyncJobRes.error.message)}`);

    const health: DataSourceHealth = {
        sourceErrors,
        policiesQueryFailed,
        statusQueryFailed,
        issuesQueryFailed,
        integrationQueryFailed,
        syncJobsQueryFailed,
    };

    const policies = policiesQueryFailed ? [] : ((policiesRes.data ?? []) as ShippingPolicyInput[]);
    const status = statusQueryFailed ? undefined : ((statusRes.data ?? undefined) as MerchantStatusRow | undefined);
    const issues = issuesQueryFailed ? [] : ((issuesRes.data ?? []) as MerchantIssueRow[]);
    const integration = integrationQueryFailed ? null : ((integrationRes.data ?? null) as IntegrationRow | null);
    const latestSyncJob = syncJobsQueryFailed ? null : ((latestSyncJobRes.data ?? null) as SyncJobSummaryRow | null);
    const { responseComplete } = resolveSyncIndicators(integration, latestSyncJob, health);

    const shipping = diagnoseApprovedLogistics(product, policies, nowIso, approvedLogistics);
    const persistedSuggestions = visibleSuggestions((suggestionsRes.data ?? []) as SuggestionRow[]);
    const computed = calculateProductScores(
        buildScoringInput(product, status, issues, shipping, responseComplete, nowIso, health),
        null,
        nowIso,
        persistedSuggestions.filter((r) => r.state === 'open').map((r) => r.stableKey)
    );

    const storedCommercial = commercialRes?.data as StoredScoreRow | null | undefined;
    if (storedCommercial && isRcCommercialFormula(storedCommercial.commercial_formula_version) &&
        Date.parse(nowIso) - Date.parse(storedCommercial.calculated_at) <= 7 * 86_400_000) {
        computed.commercial = {
            ...computed.commercial,
            formulaVersion: storedCommercial.commercial_formula_version,
            calculatedAt: storedCommercial.calculated_at,
            score: toFiniteNumber(storedCommercial.commercial_score),
            status: storedCommercial.commercial_status === 'available' ? 'available' : 'insufficient_data',
            reason: storedCommercial.commercial_reason,
            metricsUsed: (asRecord(storedCommercial.commercial_metrics) ?? {}),
            futureIntegrations: [],
        };
    }

    const rawSnaps = ((snapshotsRes.data ?? []) as SnapshotRow[]).reverse(); // chronological oldest -> newest
    const history: ProductSnapshotHistoryItemView[] = [];
    let prevSnap: ProductSnapshot | null = null;
    for (const row of rawSnaps) {
        const cur: ProductSnapshot = {
            productId: row.produto_id,
            capturedAt: row.captured_at,
            contentHash: row.content_hash,
            technicalFormulaVersion: row.technical_formula_version,
            technicalScore: toFiniteNumber(row.technical_score),
            technicalStatus: row.technical_status,
            confidenceFormulaVersion: row.confidence_formula_version,
            confidenceScore: toFiniteNumber(row.confidence_score),
            confidenceStatus: row.confidence_status,
            commercialFormulaVersion: row.commercial_formula_version,
            commercialScore: rcCommercialEnabled || !isRcCommercialFormula(row.commercial_formula_version)
                ? toFiniteNumber(row.commercial_score) : null,
            recommendationKeys: Array.isArray(row.recommendation_keys) ? (row.recommendation_keys as string[]) : [],
            payload: (row.payload ?? {}) as ProductSnapshot['payload'],
        };
        const cmp = compareSnapshots(prevSnap, cur);
        const currentCommercial = commercialComparison(cur.commercialFormulaVersion, cur.payload.commercial?.metricsUsed);
        const previousCommercial = prevSnap
            ? commercialComparison(prevSnap.commercialFormulaVersion, prevSnap.payload.commercial?.metricsUsed) : null;
        const commercialDelta = prevSnap?.commercialScore != null && cur.commercialScore !== null
            && compareCommercialPeriods(previousCommercial, currentCommercial)
            ? cur.commercialScore - prevSnap.commercialScore : null;
        history.push({
            id: row.id,
            capturedAt: cur.capturedAt,
            contentHash: cur.contentHash,
            technicalFormulaVersion: cur.technicalFormulaVersion,
            technicalScore: cur.technicalScore,
            technicalStatus: cur.technicalStatus,
            confidenceFormulaVersion: cur.confidenceFormulaVersion,
            confidenceScore: cur.confidenceScore,
            confidenceStatus: cur.confidenceStatus,
            commercialFormulaVersion: cur.commercialFormulaVersion,
            commercialScore: cur.commercialScore,
            commercialDelta,
            commercialCoverage: cur.commercialScore !== null ? currentCommercial?.nominalCoverage ?? null : null,
            trend: cmp.trend,
            scoreDelta: cmp.scoreDelta,
            confidenceDelta: cmp.confidenceDelta,
            formulaChanged: cmp.formulaChanged,
        });
        prevSnap = cur;
    }

    return {
        product: {
            id: product.id,
            name: product.nome,
            slug: product.slug ?? null,
            category: resolveProductCategoryName(product),
            price: toFiniteNumber(product.preco),
            promoPrice: toFiniteNumber(product.preco_promocional),
            inStock: product.em_estoque !== false,
            availability: product.availability ?? null,
            gtin: product.gtin ?? null,
            mpn: product.mpn ?? null,
            brand: product.brand ?? null,
            updatedAt: product.updated_at ?? null,
        },
        technical: computed.technical,
        confidence: computed.confidence,
        commercial: computed.commercial,
        shipping,
        googleStatus: {
            approval: status?.approval_status ?? 'not_synced',
            associated: Boolean(status),
            observedAt: status?.last_google_sync_at ?? null,
            destinations: parseDestinations(status?.destination_statuses),
            issues: issues.map((i) => ({
                id: i.id,
                code: i.code,
                severity: i.severity,
                status: i.status,
                reportingContext: i.reporting_context,
                country: i.country ?? null,
                description: i.detail ?? i.title,
            })),
        },
        recommendations: persistedSuggestions,
        history: history.reverse(),
    };
}

export async function getLogisticsCenter(client: SupabaseClient): Promise<LogisticsCenterView> {
    const nowIso = new Date().toISOString();
    const nowMs = Date.parse(nowIso);
    const { products, policies, quotes, approvedLogistics } = await fetchCoreData(client);

    const diagnostics = products.map((p) => ({
        product: p,
        diag: diagnoseApprovedLogistics(p, policies, nowIso, approvedLogistics),
    }));
    const summary = buildLogisticsOverview(
        diagnostics.map((d) => d.diag),
        policies,
        quotes,
        nowMs
    );

    return {
        calculatedAt: nowIso,
        summary,
        productsMissingWeight: diagnostics
            .filter((d) => d.diag.weightKg === null || d.diag.missingFields.includes('weight'))
            .map((d) => ({ productId: d.product.id, name: d.product.nome, missingFields: d.diag.missingFields })),
        productsMissingDimensions: diagnostics
            .filter(
                (d) =>
                    d.diag.dimensionsCm.length === null ||
                    d.diag.dimensionsCm.width === null ||
                    d.diag.dimensionsCm.height === null
            )
            .map((d) => ({ productId: d.product.id, name: d.product.nome, missingFields: d.diag.missingFields })),
        productsManualShipping: diagnostics
            .filter((d) => d.diag.isManual)
            .map((d) => ({
                productId: d.product.id,
                name: d.product.nome,
                policyLabel: d.diag.policyLabel,
                isFree: d.diag.isFree,
                notes: d.diag.notes,
            })),
        productsWithFallback: diagnostics
            .filter((d) => d.diag.isFallback)
            .map((d) => ({
                productId: d.product.id,
                name: d.product.nome,
                rateOrigin: d.diag.rateOrigin,
                notes: d.diag.notes,
            })),
        policies: policies.map((pol) => ({
            id: pol.id,
            name: pol.name ?? pol.shipping_label,
            shippingLabel: pol.shipping_label,
            shippingMode: pol.shipping_mode,
            defaultRate: toFiniteNumber(pol.default_rate),
            defaultMinTransitDays: toFiniteNumber(pol.default_min_transit_time),
            defaultMaxTransitDays: toFiniteNumber(pol.default_max_transit_time),
            active: pol.active !== false,
            regionalRatesCount: Array.isArray(pol.regional_rates) ? pol.regional_rates.length : 0,
        })),
        recentQuotes: quotes.slice(0, 50).map((q) => ({
            cacheKey: q.cache_key,
            provider: q.provider,
            status: q.status,
            source: q.source,
            failureKind: q.failure_kind,
            configVersion: q.config_version,
            fetchedAt: q.fetched_at,
            expiresAt: q.expires_at,
            isValid: Date.parse(q.expires_at) > nowMs,
            optionsCount: Array.isArray(q.options) ? q.options.length : 0,
        })),
        quotableProducts: diagnostics
            .filter((d) => d.diag.hasRealPackage && d.diag.weightKg !== null)
            .map((d) => ({
                productId: d.product.id,
                name: d.product.nome,
                weightKg: d.diag.weightKg as number,
            })),
    };
}

export async function listRecommendations(
    client: SupabaseClient,
    query: RecommendationsQuery
): Promise<RecommendationListView> {
    const [suggestionsRes, productsRes] = await Promise.all([
        client.from('optimization_suggestions').select('*').order('priority', { ascending: false }),
        client.from('produtos').select('id, nome'),
    ]);

    if (suggestionsRes.error) throw new Error(suggestionsRes.error.message);
    if (productsRes.error) throw new Error(productsRes.error.message);

    const nameMap = new Map(((productsRes.data ?? []) as Array<{ id: number; nome: string }>).map((p) => [p.id, p.nome]));
    const all = visibleSuggestions((suggestionsRes.data ?? []) as SuggestionRow[]);

    const countsByState: Record<RecommendationState, number> = {
        open: 0,
        acknowledged: 0,
        ignored: 0,
        resolved: 0,
    };
    const countsBySeverity: Record<RecommendationSeverity, number> = {
        critical: 0,
        high: 0,
        medium: 0,
        low: 0,
        info: 0,
    };
    const countsByCategory: Partial<Record<RecommendationCategory, number>> = {};

    for (const r of all) {
        countsByState[r.state] += 1;
        countsBySeverity[r.severity] += 1;
        countsByCategory[r.category] = (countsByCategory[r.category] ?? 0) + 1;
    }

    const filtered = all.filter((r) => {
        if (query.state && r.state !== query.state) return false;
        if (query.severity && r.severity !== query.severity) return false;
        if (query.category && r.category !== query.category) return false;
        if (query.productId !== undefined && r.productId !== query.productId) return false;
        return true;
    });

    return {
        total: filtered.length,
        countsByState,
        countsBySeverity,
        countsByCategory,
        items: filtered.slice(0, query.limit).map((r) => ({
            ...r,
            productName: nameMap.get(r.productId) ?? null,
        })),
    };
}

export async function transitionRecommendation(
    client: SupabaseClient,
    req: RecommendationTransitionRequest,
    actor: string
): Promise<RecommendationTransitionResult> {
    const nowIso = new Date().toISOString();
    const { data: existingRow, error: fetchError } = await client
        .from('optimization_suggestions')
        .select('*')
        .eq('stable_key', req.stableKey)
        .maybeSingle();

    if (fetchError) throw new Error(fetchError.message);
    if (!existingRow) {
        throw new Error('Recomendação não encontrada.');
    }

    const existing = mapSuggestionRow(existingRow as SuggestionRow);
    // Validate purely first via Recommendation Engine rules
    const transitioned = transitionRecommendationState(existing, req.to, actor, nowIso, req.reason);

    // Persist atomically + write audit log via Beta RPC
    const { error: rpcError } = await client.rpc('admin_transition_optimization_suggestion', {
        p_stable_key: req.stableKey,
        p_to_state: req.to,
        p_actor: actor,
        p_reason: req.reason ?? null,
    });

    if (rpcError) {
        throw new Error(rpcError.message);
    }

    return {
        recommendation: transitioned.next,
        previousState: transitioned.previousState,
        changed: transitioned.changed,
    };
}

export async function recalculateMerchantIntelligence(
    client: SupabaseClient,
    actor: string
): Promise<{
    calculatedAt: string;
    recalcGeneration: number;
    committed: boolean;
    rejected: boolean;
    rejectionReason: string | null;
    productsEvaluated: number;
    scoresUpserted: number;
    snapshotsCreated: number;
    snapshotsDeduplicated: number;
    recommendationsUpserted: number;
    recommendationsResolved: number;
    reconciledProductsCount: number;
    resolvableRecommendationsCount: number;
    sourceErrors: string[];
    actor: string;
}> {
    // F01: Allocate strictly monotonic DB-backed generation BEFORE reading data so out-of-order
    // concurrent recalculations cannot overwrite newer state regardless of client clocks.
    const { data: beginData, error: beginError } = await client.rpc('begin_merchant_intelligence_recalculation');
    if (beginError) {
        throw new Error(beginError.message);
    }
    const beginRecord = asRecord(beginData);
    const recalcGeneration = toFiniteNumber(beginRecord?.generation);
    if (recalcGeneration === null || !Number.isSafeInteger(recalcGeneration) || recalcGeneration <= 0) {
        throw new Error('Falha ao obter geração monotônica de recálculo no banco de dados.');
    }

    const nowIso =
        typeof beginRecord?.started_at === 'string' && !Number.isNaN(Date.parse(beginRecord.started_at))
            ? beginRecord.started_at
            : new Date().toISOString();

    const rcData = resolveMerchantRcFlags().enabled ? await fetchRcRecalculationData(client) : null;
    const { products, policies, statuses, issues, integration, latestSyncJob, suggestions, approvedLogistics, health } =
        rcData ?? await fetchCoreData(client);

    const statusByProduct = new Map(statuses.map((s) => [s.produto_id, s]));
    const issuesByProduct = new Map<number, MerchantIssueRow[]>();
    for (const iss of issues) {
        if (iss.produto_id == null) continue;
        const arr = issuesByProduct.get(iss.produto_id) ?? [];
        arr.push(iss);
        issuesByProduct.set(iss.produto_id, arr);
    }

    const existingByProduct = new Map<number, StoredRecommendation[]>();
    for (const rec of suggestions) {
        const arr = existingByProduct.get(rec.productId) ?? [];
        arr.push(rec);
        existingByProduct.set(rec.productId, arr);
    }

    const syncIndicators = resolveSyncIndicators(integration, latestSyncJob, health);
    const { responseComplete } = syncIndicators;

    const commercial = await loadRcCommercial(client, products.map((product) => ({
        id: product.id, createdAt: product.created_at ?? null,
        categoryId: product.categoria_id, price: toFiniteNumber(product.preco),
    })), nowIso, integration?.merchant_account_id);

    const scoreRows: Array<Record<string, unknown>> = [];
    const snapshotRows: Array<Record<string, unknown>> = [];
    const recRows: Array<Record<string, unknown>> = [];
    const allResolvableKeys = new Set<string>();
    const productsWithResolvableEvidence = new Set<number>();

    for (const product of products) {
        const st = statusByProduct.get(product.id);
        const prodIssues = issuesByProduct.get(product.id) ?? [];
        const shipping = health.policiesQueryFailed ? null : diagnoseApprovedLogistics(product, policies, nowIso, approvedLogistics);
        const scoringInput = buildScoringInput(product, st, prodIssues, shipping, responseComplete, nowIso, health);
        const initialScores = calculateProductScores(scoringInput, null, nowIso);

        const ruleInput = buildRuleInput(product, st, prodIssues, shipping, initialScores);
        const currentRecs = evaluateRecommendations(ruleInput, nowIso);
        const commercialFinding = commercial?.get(product.id);
        if (commercialFinding) currentRecs.push(...findRcCommercialRecommendations(
            product.id, commercialFinding, initialScores.technical.score, nowIso,
        ));
        const currentKeySet = new Set(currentRecs.map((r) => r.stableKey));

        // F04: Per-recommendation / per-rule evidence eligibility check
        const parsedDests = st ? parseDestinations(st.destination_statuses) : [];
        const observedContexts = Array.from(new Set(parsedDests.map((d) => d.reportingContext)));
        const observedCountries = Array.from(
            new Set(
                parsedDests.flatMap((d) => [
                    ...d.approvedCountries,
                    ...d.pendingCountries,
                    ...d.disapprovedCountries,
                ])
            )
        );
        const existingForProduct = existingByProduct.get(product.id) ?? [];
        const { resolvableKeys } = collectResolvableRecommendationKeys(existingForProduct, currentKeySet, {
            nowIso,
            productPresentInCatalog: true,
            health,
            googleSync: {
                hasProductStatus: Boolean(st),
                approvalStatus: normalizeRuleGoogleStatus(st),
                observedAt: st?.last_google_sync_at ?? null,
                observedContexts,
                observedCountries,
                lastSyncJobStatus: latestSyncJob?.status ?? null,
                responseComplete: syncIndicators.responseComplete,
                malformedEntriesInLastSync: syncIndicators.malformedEntriesInLastSync,
            },
            ruleInput,
        });

        for (const k of resolvableKeys) {
            allResolvableKeys.add(k);
        }
        if (resolvableKeys.size > 0) {
            productsWithResolvableEvidence.add(product.id);
        }

        const reconciled = reconcileRecommendations({
            current: currentRecs,
            existing: existingForProduct,
            nowIso,
            resolvableStableKeys: resolvableKeys,
        });

        const openKeys = reconciled.merged.filter((r) => r.state === 'open').map((r) => r.stableKey);
        const finalScores = calculateProductScores(scoringInput, null, nowIso, openKeys);
        if (commercialFinding) finalScores.commercial = commercialFinding.commercial;

        scoreRows.push({
            produto_id: product.id,
            technical_formula_version: finalScores.technical.formulaVersion,
            technical_score: finalScores.technical.score,
            technical_status: finalScores.technical.status,
            technical_coverage: finalScores.technical.coverage,
            confidence_formula_version: finalScores.confidence.formulaVersion,
            confidence_score: finalScores.confidence.score,
            confidence_status: finalScores.confidence.status,
            provisional_technical: finalScores.confidence.provisionalTechnical,
            provisional_reason: finalScores.confidence.provisionalReason,
            commercial_formula_version: finalScores.commercial.formulaVersion,
            commercial_score: finalScores.commercial.score,
            commercial_status: finalScores.commercial.status,
            commercial_reason: finalScores.commercial.reason,
            dimensions: finalScores.technical.dimensions,
            confidence_components: finalScores.confidence.components,
            commercial_metrics: finalScores.commercial.metricsUsed,
            evidence: finalScores.technical.evidence,
            loss_reasons: finalScores.technical.lossReasons,
            unknown_fields: finalScores.technical.unknownFields,
            not_applicable_criteria: finalScores.technical.notApplicableCriteria,
            calculated_at: nowIso,
        });

        // Pass every candidate snapshot to the atomic RPC so deduplication is serialized under advisory lock (B10/F01).
        const candidateSnap = await buildSnapshot(
            {
                productId: product.id,
                technical: finalScores.technical,
                confidence: finalScores.confidence,
                commercial: finalScores.commercial,
                recommendationKeys: openKeys,
            },
            nowIso
        );
        snapshotRows.push({
            produto_id: candidateSnap.productId,
            captured_at: candidateSnap.capturedAt,
            content_hash: candidateSnap.contentHash,
            technical_formula_version: candidateSnap.technicalFormulaVersion,
            technical_score: candidateSnap.technicalScore,
            technical_status: candidateSnap.technicalStatus,
            confidence_formula_version: candidateSnap.confidenceFormulaVersion,
            confidence_score: candidateSnap.confidenceScore,
            confidence_status: candidateSnap.confidenceStatus,
            commercial_formula_version: candidateSnap.commercialFormulaVersion,
            commercial_score: candidateSnap.commercialScore,
            recommendation_keys: candidateSnap.recommendationKeys,
            payload: candidateSnap.payload,
        });

        // Pass ONLY active current findings to the RPC (B05); RPC preserves ignored/acknowledged,
        // reopens resolved on recurrence, and auto-resolves stale rows ONLY for p_resolvable_stable_keys (F04).
        for (const rec of currentRecs) {
            recRows.push({
                stable_key: rec.stableKey,
                rule_id: rec.ruleId,
                produto_id: rec.productId,
                category: rec.category,
                severity: rec.severity,
                priority: rec.priority,
                source: rec.source,
                evidence: rec.evidence,
                explanation: rec.explanation,
                qualitative_impact: rec.qualitativeImpact,
                effort: rec.effort,
                first_detected_at: rec.firstDetectedAt,
            });
        }
    }

    const resolvableStableKeysList = Array.from(allResolvableKeys).sort();

    const params = {
        p_actor: actor,
        p_calculated_at: nowIso,
        p_scores: scoreRows,
        p_snapshots: snapshotRows,
        p_recommendations: recRows,
        p_reconciled_product_ids: Array.from(productsWithResolvableEvidence),
        p_recalc_generation: recalcGeneration,
        p_resolvable_stable_keys: resolvableStableKeysList,
    };
    const { data: rpcData, error: rpcError } = rcData
        ? await client.rpc('commit_merchant_rc_recalculation', { ...params, p_evidence_revision: rcData.revision })
        : await client.rpc('commit_merchant_intelligence_recalculation', params);

    if (rpcError) {
        throw new Error(rpcError.message);
    }

    const summary = asRecord(rpcData);
    const committed = summary?.committed !== false;
    const rejected = summary?.rejected === true || !committed;
    return {
        calculatedAt:
            typeof summary?.calculated_at === 'string' && summary.calculated_at ? summary.calculated_at : nowIso,
        recalcGeneration: toFiniteNumber(summary?.recalc_generation) ?? recalcGeneration,
        committed,
        rejected,
        rejectionReason: typeof summary?.reason === 'string' ? summary.reason : null,
        productsEvaluated: products.length,
        scoresUpserted: toFiniteNumber(summary?.scores_upserted) ?? (committed ? scoreRows.length : 0),
        snapshotsCreated: toFiniteNumber(summary?.snapshots_created) ?? 0,
        snapshotsDeduplicated: toFiniteNumber(summary?.snapshots_deduplicated) ?? 0,
        recommendationsUpserted: toFiniteNumber(summary?.recommendations_upserted) ?? (committed ? recRows.length : 0),
        recommendationsResolved: toFiniteNumber(summary?.recommendations_resolved) ?? 0,
        reconciledProductsCount: productsWithResolvableEvidence.size,
        resolvableRecommendationsCount: resolvableStableKeysList.length,
        sourceErrors: health.sourceErrors,
        actor,
    };
}

// ---------------------------------------------------------------------------
// B03 — Operational Shipping Quote & Cache Management
// ---------------------------------------------------------------------------

export { ShippingQuoteRateLimitError };

export class ShippingQuoteValidationError extends Error {
    status: number;
    code: 'invalid_input' | 'not_found';

    constructor(message: string, status = 400, code: 'invalid_input' | 'not_found' = 'invalid_input') {
        super(message);
        this.name = 'ShippingQuoteValidationError';
        this.status = status;
        this.code = code;
    }
}

function mapFallbackOptions(
    country: string,
    destinationPostalCode: string,
    weightKg: number
): NormalizedQuoteOption[] {
    const raw = getShippingFallback(country, destinationPostalCode, weightKg);
    const out: NormalizedQuoteOption[] = [];
    for (const item of raw) {
        const price = toFiniteNumber(String(item.price).replace(',', '.'));
        if (price === null || price < 0) continue;
        const range = asRecord(item.delivery_range);
        const company = asRecord(item.company);
        out.push({
            serviceCode: String(item.id),
            serviceName: String(item.name),
            priceBrl: Number(price.toFixed(2)),
            transitDays: toFiniteNumber(item.delivery_time),
            transitMinDays: toFiniteNumber(range?.min),
            transitMaxDays: toFiniteNumber(range?.max),
            carrier: typeof company?.name === 'string' ? company.name : 'Estimativa',
        });
    }
    return out;
}

export async function requestAdminShippingQuote(
    client: SupabaseClient,
    req: ShippingQuoteRequestBody
): Promise<AdminShippingQuoteView> {
    const nowIso = new Date().toISOString();
    const flags = resolveMerchant3BetaFlags(process.env);

    const [productRes, policyStampRes] = await Promise.all([
        client
            .from('produtos')
            .select(
                'id, nome, preco, weight, shipping_length, shipping_width, shipping_height, shipping_mode, shipping_policy_id, shipping_label, updated_at'
            )
            .eq('id', req.productId)
            .maybeSingle(),
        client
            .from('shipping_policies')
            .select('updated_at')
            .order('updated_at', { ascending: false })
            .limit(1)
            .maybeSingle(),
    ]);

    if (productRes.error) throw new Error(productRes.error.message);
    if (policyStampRes.error) throw new Error(policyStampRes.error.message);

    const product = productRes.data as ProductRow | null;
    if (!product) {
        throw new ShippingQuoteValidationError('Produto não encontrado.', 404, 'not_found');
    }

    const weightKg = toFiniteNumber(product.weight);
    const lengthCm = toFiniteNumber(product.shipping_length);
    const widthCm = toFiniteNumber(product.shipping_width);
    const heightCm = toFiniteNumber(product.shipping_height);

    const missingFields: string[] = [];
    if (weightKg === null || weightKg <= 0) missingFields.push('peso (weight)');
    if (lengthCm === null || lengthCm <= 0) missingFields.push('comprimento (shipping_length)');
    if (widthCm === null || widthCm <= 0) missingFields.push('largura (shipping_width)');
    if (heightCm === null || heightCm <= 0) missingFields.push('altura (shipping_height)');

    if (missingFields.length > 0) {
        throw new ShippingQuoteValidationError(
            `Produto #${product.id} não possui dados reais completos de pacote para cotação. Ausentes/inválidos: ${missingFields.join(', ')}.`,
            422,
            'invalid_input'
        );
    }

    const validWeightKg = weightKg as number;
    const validLengthCm = lengthCm as number;
    const validWidthCm = widthCm as number;
    const validHeightCm = heightCm as number;

    const envVersion = process.env.SHIPPING_CONFIG_VERSION?.trim() || 'v1';
    const policyUpdatedAt =
        policyStampRes.data && typeof (policyStampRes.data as { updated_at?: unknown }).updated_at === 'string'
            ? ((policyStampRes.data as { updated_at: string }).updated_at.slice(0, 19).replace(/[^0-9A-Za-z]/g, ''))
            : 'base';
    const configVersion = `${envVersion}_${policyUpdatedAt}`;

    const originPostalCode = (process.env.SHIPPING_ORIGIN_CEP ?? '18207185').replace(/\D/g, '') || '18207185';
    const priceBrl = toFiniteNumber(product.preco);
    const insuredValueCents = priceBrl !== null && priceBrl > 0 ? Math.round(priceBrl * 100) : 0;

    const fetchImpl: FetchLike = (url, init) => fetch(url, init);
    const adapter =
        req.provider === 'superfrete'
            ? createSuperFreteAdapter({
                  fetchImpl,
                  token: process.env.SUPERFRETE_TOKEN,
              })
            : createCorreiosAdapter({
                  fetchImpl,
                  token: process.env.CORREIOS_TOKEN,
                  postingCard: process.env.CORREIOS_CARTAO_POSTAGEM ?? null,
              });

    const storage = flags.shippingQuoteCacheEnabled
        ? createSupabaseQuoteCacheStorage(client)
        : createMemoryQuoteCacheStorage();

    const fallbackOptions = mapFallbackOptions(req.country, req.destinationPostalCode, validWeightKg);

    const quoteResult = await getOrFetchShippingQuote({
        keyInput: {
            provider: req.provider,
            originPostalCode,
            destinationPostalCode: req.destinationPostalCode,
            country: req.country,
            weightKg: validWeightKg,
            lengthCm: validLengthCm,
            widthCm: validWidthCm,
            heightCm: validHeightCm,
            serviceCodes: req.serviceCodes,
            insuredValueCents,
            configVersion,
        },
        request: {
            originPostalCode,
            destinationPostalCode: req.destinationPostalCode,
            country: req.country,
            weightKg: validWeightKg,
            lengthCm: validLengthCm,
            widthCm: validWidthCm,
            heightCm: validHeightCm,
            insuredValueCents,
            serviceCodes: req.serviceCodes,
        },
        adapter,
        storage,
        nowIso,
        fallbackOptions,
        inFlight: defaultInFlightQuoteDeduplicator,
        beforeProviderFetch: () => checkProviderQuoteBudget(req.provider, process.env),
    });

    return {
        productId: product.id,
        productName: product.nome,
        provider: req.provider,
        country: req.country,
        cacheEnabled: flags.shippingQuoteCacheEnabled,
        cacheHit: quoteResult.cacheHit,
        coalesced: quoteResult.coalesced === true,
        isOfficialQuote: quoteResult.isOfficialQuote,
        entry: {
            cacheKey: quoteResult.entry.key,
            status: quoteResult.entry.status,
            source: quoteResult.entry.source,
            failureKind: quoteResult.entry.failureKind,
            configVersion: quoteResult.entry.configVersion,
            fetchedAt: quoteResult.entry.fetchedAt,
            expiresAt: quoteResult.entry.expiresAt,
            options: quoteResult.entry.options,
        },
    };
}

export async function invalidateAdminShippingQuoteCache(
    client: SupabaseClient,
    selector: { provider?: ShippingProviderId; expiredOnly?: boolean }
): Promise<ShippingQuoteInvalidationView> {
    const nowIso = new Date().toISOString();
    const expiredOnly = selector.expiredOnly !== false;
    const storage = createSupabaseQuoteCacheStorage(client);

    const invalidation: QuoteCacheInvalidation = {};
    if (selector.provider) invalidation.provider = selector.provider;
    if (expiredOnly) {
        invalidation.expiredBefore = nowIso;
    } else if (!selector.provider) {
        invalidation.configVersionNot = '__invalidate_all__';
    }

    const invalidatedCount = await storage.invalidate(invalidation);
    return {
        invalidatedCount,
        provider: selector.provider ?? null,
        expiredOnly,
        executedAt: nowIso,
    };
}

// ---------------------------------------------------------------------------
// B09 — Operational Manual Retention Maintenance (Cron stays OFF)
// ---------------------------------------------------------------------------

export async function runManualRetentionMaintenance(
    client: SupabaseClient,
    actor: string,
    options?: { dryRun?: boolean; quoteGraceHours?: number; snapshotMaxDays?: number }
): Promise<RetentionMaintenanceResultView> {
    const dryRun = options?.dryRun === true;
    const quoteGraceHours = options?.quoteGraceHours ?? 24;
    // Preserve formula boundaries and keepLatest in DB RPC; default cap is 3650 unless tightened by caller.
    const snapshotMaxDays = options?.snapshotMaxDays ?? 3650;

    // F05: Single transactional, advisory-locked, DB-side audited RPC (eliminates 1000-row truncation & split deletes).
    const { data: rpcData, error: rpcError } = await client.rpc('run_merchant_3_beta_retention_maintenance', {
        p_actor: actor,
        p_dry_run: dryRun,
        p_quote_grace_hours: quoteGraceHours,
        p_snapshot_max_days: snapshotMaxDays,
        p_keep_latest: DEFAULT_RETENTION.keepLatest,
        p_daily_days: DEFAULT_RETENTION.dailyDays,
        p_weekly_weeks: DEFAULT_RETENTION.weeklyWeeks,
        p_keep_formula_boundaries: DEFAULT_RETENTION.keepFormulaBoundaries,
    });

    if (rpcError) {
        throw new Error(rpcError.message);
    }

    const rpcSummary = asRecord(rpcData);
    const executedAt =
        typeof rpcSummary?.executed_at === 'string' && rpcSummary.executed_at
            ? rpcSummary.executed_at
            : new Date().toISOString();

    return {
        executedAt,
        actor,
        dryRun,
        snapshotsEvaluated: toFiniteNumber(rpcSummary?.snapshots_evaluated) ?? 0,
        snapshotsKept: toFiniteNumber(rpcSummary?.snapshots_kept) ?? 0,
        snapshotsProtected: toFiniteNumber(rpcSummary?.snapshots_protected) ?? 0,
        snapshotsPlannedForRemoval: toFiniteNumber(rpcSummary?.snapshots_planned_for_removal) ?? 0,
        snapshotsDeleted: toFiniteNumber(rpcSummary?.snapshots_deleted) ?? 0,
        expiredQuotesPlannedForRemoval: toFiniteNumber(rpcSummary?.expired_quotes_planned_for_removal) ?? 0,
        expiredQuotesDeleted: toFiniteNumber(rpcSummary?.shipping_quotes_deleted) ?? 0,
        quoteGraceHours: toFiniteNumber(rpcSummary?.quote_grace_hours) ?? quoteGraceHours,
        snapshotMaxDays: toFiniteNumber(rpcSummary?.snapshot_max_days) ?? snapshotMaxDays,
    };
}

/** Supabase-backed QuoteCacheStorage adapter for `public.shipping_quotes` (PII-free). */
export function createSupabaseQuoteCacheStorage(client: SupabaseClient): QuoteCacheStorage {
    return {
        async get(key: string): Promise<CachedQuoteEntry | null> {
            const { data, error } = await client
                .from('shipping_quotes')
                .select('*')
                .eq('cache_key', key)
                .maybeSingle();
            if (error || !data) return null;
            const row = data as ShippingQuoteRow;
            return {
                key: row.cache_key,
                provider: row.provider,
                status: row.status as CachedQuoteEntry['status'],
                source: row.source as CachedQuoteEntry['source'],
                options: Array.isArray(row.options) ? (row.options as CachedQuoteEntry['options']) : [],
                failureKind: (row.failure_kind as CachedQuoteEntry['failureKind']) ?? null,
                configVersion: row.config_version,
                fetchedAt: row.fetched_at,
                expiresAt: row.expires_at,
            };
        },
        async put(entry: CachedQuoteEntry): Promise<void> {
            const { error } = await client.from('shipping_quotes').upsert(
                {
                    cache_key: entry.key,
                    provider: entry.provider,
                    status: entry.status,
                    source: entry.source,
                    options: entry.options,
                    failure_kind: entry.failureKind,
                    config_version: entry.configVersion,
                    fetched_at: entry.fetchedAt,
                    expires_at: entry.expiresAt,
                },
                { onConflict: 'cache_key' }
            );
            if (error) throw new Error(error.message);
        },
        async invalidate(selector: QuoteCacheInvalidation): Promise<number> {
            let query = client.from('shipping_quotes').delete({ count: 'exact' });
            if (selector.key) query = query.eq('cache_key', selector.key);
            if (selector.provider) query = query.eq('provider', selector.provider);
            if (selector.configVersionNot) query = query.neq('config_version', selector.configVersionNot);
            if (selector.expiredBefore) query = query.lt('expires_at', selector.expiredBefore);
            const { count, error } = await query;
            if (error) throw new Error(error.message);
            return count ?? 0;
        },
    };
}
