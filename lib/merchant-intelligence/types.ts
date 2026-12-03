/**
 * Merchant 3.0 Beta — Shared TypeScript Contracts (Coordinator-owned).
 * Pure types and version constants; zero runtime I/O, Cloudflare Workers compatible.
 */

export const TECHNICAL_FORMULA_VERSION = 'beta-tech-1.0';
export const CONFIDENCE_FORMULA_VERSION = 'beta-conf-1.0';
export const COMMERCIAL_FORMULA_VERSION = 'beta-comm-1.0';

export type ScoreDimensionId =
    | 'google_status'
    | 'commercial_attributes'
    | 'logistics'
    | 'price_availability'
    | 'seo_schema'
    | 'identifiers';

export type EvidenceState = 'confirmed' | 'invalid' | 'unknown' | 'stale' | 'not_applicable';

export interface EvidenceItem {
    id: string;
    dimension: ScoreDimensionId;
    state: EvidenceState;
    /** 0..100 when evaluable; null for unknown or not_applicable. */
    credit: number | null;
    source: string;
    observedAt: string | null;
    detail: string;
}

export type TechnicalScoreStatus = 'available' | 'provisional' | 'unavailable';
export type DimensionScoreStatus = 'available' | 'provisional' | 'unavailable' | 'not_applicable';

export interface DimensionScore {
    id: ScoreDimensionId;
    /** Configured nominal weight (0..1). */
    weight: number;
    /** Effective weight actually used in normalization after excluding not_applicable/unknown and discounting stale. */
    effectiveWeight: number;
    /** Normalized 0..100 score for this dimension, or null if not evaluable. */
    score: number | null;
    /** Fraction (0..1) of applicable checks in this dimension that had evaluable evidence. */
    coverage: number;
    status: DimensionScoreStatus;
    evidence: EvidenceItem[];
    lossReasons: string[];
    unknownFields: string[];
    notApplicableCriteria: string[];
}

export interface TechnicalHealthResult {
    formulaVersion: string;
    calculatedAt: string;
    status: TechnicalScoreStatus;
    score: number | null;
    /** Weighted coverage across applicable dimensions (0..1). */
    coverage: number;
    dimensions: DimensionScore[];
    evidence: EvidenceItem[];
    lossReasons: string[];
    unknownFields: string[];
    notApplicableCriteria: string[];
    recommendationKeys: string[];
}

export type DataConfidenceComponentId =
    | 'coverage'
    | 'freshness'
    | 'consistency'
    | 'provenance'
    | 'validation'
    | 'completeness'
    | 'identifier_quality'
    | 'logistics_reliability';

export interface DataConfidenceComponent {
    id: DataConfidenceComponentId;
    weight: number;
    score: number | null;
    state: EvidenceState;
    detail: string;
}

export interface DataConfidenceResult {
    formulaVersion: string;
    calculatedAt: string;
    status: TechnicalScoreStatus;
    score: number | null;
    /** True when technical score is high but data confidence is low — MUST be surfaced as provisional. */
    provisionalTechnical: boolean;
    provisionalReason: string | null;
    components: DataConfidenceComponent[];
}

export type CommercialComponentId = 'ctr' | 'trend' | 'cart' | 'category';

export interface CommercialFormulaEvidence {
    quality: 'complete' | 'provisional' | 'insufficient';
    nominalCoverage: number;
    componentSet: string | null;
    components: Array<{
        id: CommercialComponentId;
        score: number | null;
        nominalWeight: number;
        effectiveWeight: number;
        evidence: string;
        limitation: string;
    }>;
}

export interface CommercialPerformanceMetrics {
    impressions?: number | null;
    clicks?: number | null;
    ctr?: number | null;
    productViews?: number | null;
    addToCarts?: number | null;
    checkoutStarts?: number | null;
    periodStart?: string;
    periodEnd?: string;
    cohortSize?: number;
    formulaEvidence?: CommercialFormulaEvidence;
    coverage?: Partial<Record<'merchant_reports' | 'search_console' | 'ga4', {
        current_days: number;
        prior_days: number;
        collected_at: string | null;
        prior_collected_at?: string | null;
        oldest_current_collection_at?: string | null;
        current_published_days?: number;
        prior_published_days?: number;
        stale_days?: number;
    }>>;
    verifiedConversions?: number | null;
    confirmedRevenueBrl?: number | null;
    /** Relative trend delta (-1..+1) when two comparable periods exist. */
    trendDelta?: number | null;
    exposureDays?: number | null;
    /** Explicitly excluded from sales/conversions; tracked only for transparency. */
    whatsappClicksExcluded?: number | null;
    sources?: string[];
    observedAt?: string | null;
}

export interface CommercialPerformanceResult {
    formulaVersion: string;
    calculatedAt: string;
    status: 'available' | 'insufficient_data';
    score: number | null;
    reason: string | null;
    isNewProduct: boolean;
    metricsUsed: CommercialPerformanceMetrics;
    futureIntegrations: ReadonlyArray<'merchant_reports' | 'search_console' | 'ga4'>;
}

export type ShippingFlagSource =
    | 'manual_policy'
    | 'fixed_policy'
    | 'free_policy'
    | 'calculated_provider'
    | 'estimated_fallback'
    | 'unknown';

export type ShippingDeadlineOrigin =
    | 'product'
    | 'policy'
    | 'regional_policy'
    | 'provider'
    | 'estimated_fallback'
    | 'none';

export interface RegionalPolicyDiagnostic {
    region: string;
    rate: number | null;
    minDays: number | null;
    maxDays: number | null;
    valid: boolean;
    notes: string | null;
}

export interface ShippingDiagnostic {
    productId: number;
    weightKg: number | null;
    dimensionsCm: {
        length: number | null;
        width: number | null;
        height: number | null;
    };
    missingFields: string[];
    invalidFields: string[];
    handlingTimeDays: {
        min: number | null;
        max: number | null;
    };
    policyLabel: string | null;
    /** True when shipping is manual (never confused with free). */
    isManual: boolean;
    /** True ONLY when explicitly free (free mode or verified 0 rate policy). */
    isFree: boolean;
    isCalculated: boolean;
    isFallback: boolean;
    rateOrigin: ShippingFlagSource;
    deadlineOrigin: ShippingDeadlineOrigin;
    regionalCoverage: RegionalPolicyDiagnostic[];
    providerStatus: 'configured' | 'unconfigured' | 'degraded' | 'unknown';
    notes: string[];
}

export interface ShippingQuoteCacheKeyInput {
    provider: string;
    originPostalCode: string;
    destinationPostalCode: string;
    country: string;
    weightKg: number;
    lengthCm: number;
    widthCm: number;
    heightCm: number;
    serviceCodes?: string[];
    insuredValueCents?: number | null;
    packagingType?: string | null;
    configVersion: string;
}

export type RecommendationCategory =
    | 'identifiers'
    | 'logistics'
    | 'pricing'
    | 'stock'
    | 'commercial_attributes'
    | 'seo'
    | 'schema_org'
    | 'merchant_center'
    | 'data_quality'
    | 'commerce_readiness';

export type RecommendationSeverity = 'critical' | 'high' | 'medium' | 'low' | 'info';
export type RecommendationState = 'open' | 'acknowledged' | 'ignored' | 'resolved';
export type RecommendationEffort = 'minutes' | 'hours' | 'days' | 'unknown';

export interface Recommendation {
    stableKey: string;
    ruleId: string;
    productId: number;
    category: RecommendationCategory;
    severity: RecommendationSeverity;
    /** Higher = more urgent (deterministic formula based on severity + effort). */
    priority: number;
    state: RecommendationState;
    source: string;
    evidence: EvidenceItem[];
    explanation: string;
    qualitativeImpact: string;
    effort: RecommendationEffort;
    firstDetectedAt: string;
    updatedAt: string;
    acknowledgedAt: string | null;
    acknowledgedBy: string | null;
    ignoredAt: string | null;
    ignoredBy: string | null;
    ignoreReason: string | null;
    resolvedAt: string | null;
}

export interface ProductSnapshotInput {
    productId: number;
    technical: TechnicalHealthResult;
    confidence: DataConfidenceResult;
    commercial: CommercialPerformanceResult;
    recommendationKeys: string[];
}

export type SnapshotTrend = 'first' | 'improved' | 'regressed' | 'unchanged' | 'formula_changed';
