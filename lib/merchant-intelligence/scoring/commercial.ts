/**
 * Merchant 3.0 Beta — Commercial Performance Score Engine (pure, deterministic, Workers-safe).
 *
 * Regras centrais:
 * - Nunca confunde cliques no WhatsApp com vendas/conversões (whatsappClicksExcluded nunca entra na nota).
 * - Nunca penaliza produtos novos (< NEW_PRODUCT_DAYS).
 * - Nunca inventa métricas ausentes; sem volume/exposição mínima retorna status `insufficient_data` e score `null`.
 */
import {
    COMMERCIAL_FORMULA_VERSION,
    type CommercialPerformanceMetrics,
    type CommercialPerformanceResult,
} from '../types.ts';
import {
    COMMERCIAL_WEIGHTS,
    CONVERSION_TARGET,
    CTR_TARGET,
    MIN_CLICKS_FOR_CONVERSION,
    MIN_EXPOSURE_DAYS,
    MIN_IMPRESSIONS,
    NEW_PRODUCT_DAYS,
} from './constants.ts';
import { parseIsoMs } from './technical.ts';

const FUTURE_INTEGRATIONS: ReadonlyArray<'merchant_reports' | 'search_console' | 'ga4'> = Object.freeze([
    'merchant_reports',
    'search_console',
    'ga4',
]);

function clamp(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value));
}

function roundScore(value: number): number {
    return Math.round(clamp(value, 0, 100));
}

function isFiniteNonNegative(value: number | null | undefined): value is number {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function cloneMetrics(metrics: CommercialPerformanceMetrics | null | undefined): CommercialPerformanceMetrics {
    if (!metrics) return {};
    return {
        ...metrics,
        sources: metrics.sources ? [...metrics.sources] : undefined,
    };
}

export function calculateCommercialPerformance(
    metrics: CommercialPerformanceMetrics | null | undefined,
    catalogCreatedAt: string | null,
    nowIso: string
): CommercialPerformanceResult {
    const metricsUsed = cloneMetrics(metrics);

    const createdMs = parseIsoMs(catalogCreatedAt);
    const nowMs = parseIsoMs(nowIso);
    const ageDays =
        createdMs !== null && nowMs !== null ? (nowMs - createdMs) / 86_400_000 : null;
    const isNewProduct = ageDays !== null && ageDays >= 0 && ageDays < NEW_PRODUCT_DAYS;

    if (isNewProduct) {
        return {
            formulaVersion: COMMERCIAL_FORMULA_VERSION,
            calculatedAt: nowIso,
            status: 'insufficient_data',
            score: null,
            reason: `Produto recém-cadastrado (menos de ${NEW_PRODUCT_DAYS} dias no catálogo) — não penalizado por ausência de histórico comercial.`,
            isNewProduct: true,
            metricsUsed,
            futureIntegrations: FUTURE_INTEGRATIONS,
        };
    }

    if (!metrics) {
        return {
            formulaVersion: COMMERCIAL_FORMULA_VERSION,
            calculatedAt: nowIso,
            status: 'insufficient_data',
            score: null,
            reason: 'Sem métricas comerciais reais disponíveis (aguardando dados de Merchant Reports, Search Console ou GA4).',
            isNewProduct: false,
            metricsUsed,
            futureIntegrations: FUTURE_INTEGRATIONS,
        };
    }

    const exposureDays = isFiniteNonNegative(metrics.exposureDays) ? metrics.exposureDays : null;
    const impressions = isFiniteNonNegative(metrics.impressions) ? metrics.impressions : null;

    if (exposureDays === null || exposureDays < MIN_EXPOSURE_DAYS) {
        return {
            formulaVersion: COMMERCIAL_FORMULA_VERSION,
            calculatedAt: nowIso,
            status: 'insufficient_data',
            score: null,
            reason: `Tempo de exposição insuficiente (mínimo de ${MIN_EXPOSURE_DAYS} dias de dados comerciais reais).`,
            isNewProduct: false,
            metricsUsed,
            futureIntegrations: FUTURE_INTEGRATIONS,
        };
    }

    if (impressions === null || impressions < MIN_IMPRESSIONS) {
        return {
            formulaVersion: COMMERCIAL_FORMULA_VERSION,
            calculatedAt: nowIso,
            status: 'insufficient_data',
            score: null,
            reason: `Volume de impressões insuficiente (mínimo de ${MIN_IMPRESSIONS} impressões reais).`,
            isNewProduct: false,
            metricsUsed,
            futureIntegrations: FUTURE_INTEGRATIONS,
        };
    }

    // 1. CTR component
    let ctrValue: number | null = null;
    if (isFiniteNonNegative(metrics.ctr)) {
        ctrValue = metrics.ctr;
    } else if (isFiniteNonNegative(metrics.clicks) && impressions > 0) {
        ctrValue = metrics.clicks / impressions;
    }
    const ctrScore = ctrValue !== null ? clamp((ctrValue / CTR_TARGET) * 100, 0, 100) : null;

    // 2. Conversion component — strictly from verifiedConversions (NEVER whatsappClicksExcluded)
    let conversionScore: number | null = null;
    if (isFiniteNonNegative(metrics.verifiedConversions)) {
        const clicks = isFiniteNonNegative(metrics.clicks) ? metrics.clicks : null;
        const views = isFiniteNonNegative(metrics.productViews) ? metrics.productViews : null;
        const denom =
            clicks !== null && clicks >= MIN_CLICKS_FOR_CONVERSION
                ? clicks
                : views !== null && views >= MIN_CLICKS_FOR_CONVERSION
                  ? views
                  : null;
        if (denom !== null && denom > 0) {
            const convRate = metrics.verifiedConversions / denom;
            conversionScore = clamp((convRate / CONVERSION_TARGET) * 100, 0, 100);
        }
    }

    // 3. Trend component (-1..+1 -> 0..100, neutral 0 -> 50)
    const trendScore =
        typeof metrics.trendDelta === 'number' && Number.isFinite(metrics.trendDelta)
            ? clamp(50 + clamp(metrics.trendDelta, -1, 1) * 50, 0, 100)
            : null;

    let weightSum = 0;
    let weightedSum = 0;

    if (ctrScore !== null) {
        weightSum += COMMERCIAL_WEIGHTS.ctr;
        weightedSum += ctrScore * COMMERCIAL_WEIGHTS.ctr;
    }
    if (conversionScore !== null) {
        weightSum += COMMERCIAL_WEIGHTS.conversion;
        weightedSum += conversionScore * COMMERCIAL_WEIGHTS.conversion;
    }
    if (trendScore !== null) {
        weightSum += COMMERCIAL_WEIGHTS.trend;
        weightedSum += trendScore * COMMERCIAL_WEIGHTS.trend;
    }

    if (weightSum === 0) {
        return {
            formulaVersion: COMMERCIAL_FORMULA_VERSION,
            calculatedAt: nowIso,
            status: 'insufficient_data',
            score: null,
            reason: 'Métricas insuficientes para calcular desempenho comercial (CTR, conversão verificada ou tendência ausentes).',
            isNewProduct: false,
            metricsUsed,
            futureIntegrations: FUTURE_INTEGRATIONS,
        };
    }

    return {
        formulaVersion: COMMERCIAL_FORMULA_VERSION,
        calculatedAt: nowIso,
        status: 'available',
        score: roundScore(weightedSum / weightSum),
        reason: null,
        isNewProduct: false,
        metricsUsed,
        futureIntegrations: FUTURE_INTEGRATIONS,
    };
}
