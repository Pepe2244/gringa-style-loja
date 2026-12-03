/**
 * Merchant 3.0 Beta — Admin API & Dashboard View DTOs (Coordinator-owned).
 * Shared between app/api/admin/merchant-intelligence/*, lib/merchant-intelligence/service.ts,
 * and components/admin/merchant-intelligence/*.
 */
import type {
    CommercialPerformanceResult,
    DataConfidenceResult,
    Recommendation,
    RecommendationCategory,
    RecommendationSeverity,
    RecommendationState,
    ShippingDiagnostic,
    SnapshotTrend,
    TechnicalHealthResult,
} from './types';
import type { CommercialComparison } from '../merchant-rc/commercial-comparability';

export interface DestinationCountrySummary {
    reportingContext: string;
    country: string;
    approved: number;
    pending: number;
    disapproved: number;
}

export interface LogisticsOverviewSummary {
    totalProducts: number;
    missingWeightCount: number;
    missingDimensionsCount: number;
    invalidFieldsCount: number;
    manualShippingCount: number;
    freeShippingCount: number;
    calculatedShippingCount: number;
    fallbackInUseCount: number;
    activePoliciesCount: number;
    cachedQuotesCount: number;
    validCachedQuotesCount: number;
    providerFailureCount: number;
    providerStatuses: Array<{
        provider: string;
        configured: boolean;
        status: 'configured' | 'unconfigured' | 'degraded' | 'unknown';
        note: string;
    }>;
}

export interface IntelligenceOverviewView {
    calculatedAt: string;
    betaEnabled: boolean;
    totalProducts: number;
    approvedInObservedDestinations: number;
    technicalHealth: {
        averageScore: number | null;
        status: 'available' | 'provisional' | 'unavailable';
        provisionalCount: number;
        unavailableCount: number;
        evaluatedCount: number;
        formulaVersion: string;
    };
    dataConfidence: {
        averageScore: number | null;
        status: 'available' | 'provisional' | 'unavailable';
        lowConfidenceCount: number;
        formulaVersion: string;
    };
    commercialPerformance: {
        averageScore: number | null;
        status: 'available' | 'insufficient_data';
        evaluatedCount: number;
        provisionalCount?: number;
        reason: string;
        formulaVersion: string;
    };
    commerceReadiness: {
        score: number | null;
        status: 'ready' | 'warning' | 'blocked' | 'unknown';
        readyCount: number;
        warningCount: number;
        blockedCount: number;
    };
    catalogCoverage: {
        localProducts: number;
        googleAssociated: number;
        percent: number | null;
        responseComplete: boolean | null;
        missingInGoogle: number;
        googleNotAssociated: number;
        duplicates: number | null;
    };
    syncGovernance: {
        syncMode: string;
        writeLocked: boolean;
        cronEnabled: boolean;
        lastValidSyncAt: string | null;
        lastCompleteSyncAt: string | null;
        lastSyncStatus: string | null;
    };
    destinationsByContextAndCountry: DestinationCountrySummary[];
    priorityRecommendations: Array<
        Recommendation & {
            productName: string | null;
        }
    >;
    logisticsSummary: LogisticsOverviewSummary;
    reconciliationQuality: {
        countryGranularitySupported: boolean;
        countryGranularityImplemented: boolean;
        countryGranularityObservedInLastSync: boolean;
        countryScopesInLastSync: number | null;
        malformedEntriesInLastSync: number | null;
        openIssuesCount: number;
        ignoredIssuesCount: number;
        resolvedIssuesCount: number;
    };
    sourceErrors?: string[];
}

export interface ProductRankingItemView {
    productId: number;
    name: string;
    slug: string | null;
    category: string | null;
    sku: string | null;
    gtin: string | null;
    inStock: boolean;
    availability: string | null;
    price: number | null;
    technicalScore: number | null;
    technicalStatus: TechnicalHealthResult['status'];
    confidenceScore: number | null;
    confidenceStatus: DataConfidenceResult['status'];
    provisionalTechnical: boolean;
    commercialScore: number | null;
    commercialStatus: CommercialPerformanceResult['status'];
    commercialComparison?: CommercialComparison | null;
    googleStatus: string;
    shippingSummary: {
        isManual: boolean;
        isFree: boolean;
        isCalculated: boolean;
        isFallback: boolean;
        hasMissingPackageData: boolean;
        policyLabel: string | null;
        rateOrigin: ShippingDiagnostic['rateOrigin'];
    };
    openRecommendationsCount: number;
    highestSeverity: RecommendationSeverity | null;
    hasCommercialIssues: boolean;
    updatedAt: string | null;
}

export interface ProductRankingView {
    total: number;
    limit: number;
    offset: number;
    categories: string[];
    items: ProductRankingItemView[];
}

export interface ProductSnapshotHistoryItemView {
    id: string;
    capturedAt: string;
    contentHash: string;
    technicalFormulaVersion: string;
    technicalScore: number | null;
    technicalStatus: string;
    confidenceFormulaVersion: string;
    confidenceScore: number | null;
    confidenceStatus: string;
    commercialFormulaVersion: string;
    commercialScore: number | null;
    commercialDelta?: number | null;
    commercialCoverage?: number | null;
    trend: SnapshotTrend;
    scoreDelta: number | null;
    confidenceDelta: number | null;
    formulaChanged: boolean;
}

export interface ProductDetailView {
    product: {
        id: number;
        name: string;
        slug: string | null;
        category: string | null;
        price: number | null;
        promoPrice: number | null;
        inStock: boolean;
        availability: string | null;
        gtin: string | null;
        mpn: string | null;
        brand: string | null;
        updatedAt: string | null;
    };
    technical: TechnicalHealthResult;
    confidence: DataConfidenceResult;
    commercial: CommercialPerformanceResult;
    shipping: ShippingDiagnostic;
    googleStatus: {
        approval: string;
        associated: boolean;
        observedAt: string | null;
        destinations: Array<{
            reportingContext: string;
            approvedCountries: string[];
            pendingCountries: string[];
            disapprovedCountries: string[];
        }>;
        issues: Array<{
            id: string;
            code: string;
            severity: string;
            status: string;
            reportingContext: string | null;
            country: string | null;
            description: string | null;
        }>;
    };
    recommendations: Recommendation[];
    history: ProductSnapshotHistoryItemView[];
}

export interface LogisticsCenterView {
    calculatedAt: string;
    summary: LogisticsOverviewSummary;
    productsMissingWeight: Array<{ productId: number; name: string; missingFields: string[] }>;
    productsMissingDimensions: Array<{ productId: number; name: string; missingFields: string[] }>;
    productsManualShipping: Array<{ productId: number; name: string; policyLabel: string | null; isFree: boolean; notes: string[] }>;
    productsWithFallback: Array<{ productId: number; name: string; rateOrigin: string; notes: string[] }>;
    policies: Array<{
        id: string;
        name: string;
        shippingLabel: string;
        shippingMode: string;
        defaultRate: number | null;
        defaultMinTransitDays: number | null;
        defaultMaxTransitDays: number | null;
        active: boolean;
        regionalRatesCount: number;
    }>;
    recentQuotes: Array<{
        cacheKey: string;
        provider: string;
        status: string;
        source: string;
        failureKind: string | null;
        configVersion: string;
        fetchedAt: string;
        expiresAt: string;
        isValid: boolean;
        optionsCount: number;
    }>;
    quotableProducts?: Array<{
        productId: number;
        name: string;
        weightKg: number;
    }>;
}

export interface AdminShippingQuoteOptionView {
    serviceCode: string;
    serviceName: string;
    priceBrl: number;
    transitDays: number | null;
    transitMinDays: number | null;
    transitMaxDays: number | null;
    carrier: string | null;
}

export interface AdminShippingQuoteView {
    productId: number;
    productName: string;
    provider: 'superfrete' | 'correios';
    country: string;
    cacheEnabled: boolean;
    cacheHit: boolean;
    coalesced?: boolean;
    isOfficialQuote: boolean;
    entry: {
        cacheKey: string;
        status: 'ok' | 'failure' | 'empty';
        source: 'calculated_provider' | 'estimated_fallback';
        failureKind: string | null;
        configVersion: string;
        fetchedAt: string;
        expiresAt: string;
        options: AdminShippingQuoteOptionView[];
    };
}

export interface ShippingQuoteInvalidationView {
    invalidatedCount: number;
    provider: 'superfrete' | 'correios' | null;
    expiredOnly: boolean;
    executedAt: string;
}

export interface RetentionMaintenanceResultView {
    executedAt: string;
    actor: string;
    dryRun: boolean;
    snapshotsEvaluated: number;
    snapshotsKept: number;
    snapshotsProtected?: number;
    snapshotsPlannedForRemoval: number;
    snapshotsDeleted: number;
    expiredQuotesPlannedForRemoval?: number;
    expiredQuotesDeleted: number;
    quoteGraceHours: number;
    snapshotMaxDays: number;
}

export interface RecommendationListView {
    total: number;
    countsByState: Record<RecommendationState, number>;
    countsBySeverity: Record<RecommendationSeverity, number>;
    countsByCategory: Partial<Record<RecommendationCategory, number>>;
    items: Array<
        Recommendation & {
            productName: string | null;
        }
    >;
}

export interface RecommendationTransitionRequest {
    stableKey: string;
    to: RecommendationState;
    reason?: string;
}

export interface RecommendationTransitionResult {
    recommendation: Recommendation;
    previousState: RecommendationState;
    changed: boolean;
}
