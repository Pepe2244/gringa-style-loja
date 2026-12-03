/**
 * Merchant 3.0 Beta — Product Health Score Engine entry point.
 * Pure, deterministic, zero-I/O, Cloudflare Workers compatible.
 */
import type {
    CommercialPerformanceMetrics,
    CommercialPerformanceResult,
    DataConfidenceResult,
    TechnicalHealthResult,
} from '../types.ts';
import { calculateCommercialPerformance } from './commercial.ts';
import { calculateDataConfidence } from './confidence.ts';
import type { ProductScoringInput } from './input.ts';
import { calculateTechnicalHealth } from './technical.ts';

export * from './constants.ts';
export * from './gtin.ts';
export * from './input.ts';
export * from './technical.ts';
export * from './confidence.ts';
export * from './commercial.ts';

export interface ProductScoresResult {
    technical: TechnicalHealthResult;
    confidence: DataConfidenceResult;
    commercial: CommercialPerformanceResult;
}

export function calculateProductScores(
    input: ProductScoringInput,
    commercialMetrics: CommercialPerformanceMetrics | null | undefined,
    nowIso: string,
    recommendationKeys: string[] = []
): ProductScoresResult {
    const technical = calculateTechnicalHealth(input, nowIso, recommendationKeys);
    const confidence = calculateDataConfidence(input, technical, nowIso);
    const commercial = calculateCommercialPerformance(
        commercialMetrics,
        input.catalog.createdAt,
        nowIso
    );

    return { technical, confidence, commercial };
}
