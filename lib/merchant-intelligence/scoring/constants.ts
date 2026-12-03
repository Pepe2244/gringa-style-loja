/**
 * Merchant 3.0 Beta — constantes de pontuação (puras, sem I/O).
 * Alterar pesos/limiares exige novo `formulaVersion` em types.ts (coordenador).
 */
import type { ScoreDimensionId } from '../types.ts';

/** Pesos DEFINITIVOS do Technical Health (soma = 1). Ver docs/merchant-3-beta-scoring-spec.md. */
export const TECHNICAL_WEIGHTS: Readonly<Record<ScoreDimensionId, number>> = Object.freeze({
    google_status: 0.25,
    commercial_attributes: 0.2,
    logistics: 0.2,
    price_availability: 0.15,
    seo_schema: 0.1,
    identifiers: 0.1,
});

export const DIMENSION_ORDER: readonly ScoreDimensionId[] = [
    'google_status',
    'commercial_attributes',
    'logistics',
    'price_availability',
    'seo_schema',
    'identifiers',
];

/** Cobertura mínima ponderada para status `available`. */
export const MIN_COVERAGE = 0.6;
/** Abaixo disto o score fica `unavailable` (sem número). Entre este valor e MIN_COVERAGE: `provisional`. */
export const PROVISIONAL_FLOOR = 0.3;
/** Evidência `stale` conta com este fator no peso (cobertura e média), nunca como zero. */
export const STALE_EVIDENCE_FACTOR = 0.5;

export const GOOGLE_STALE_HOURS = 72;
export const SHIPPING_STALE_HOURS = 24 * 7;
export const SCHEMA_STALE_HOURS = 24 * 30;
export const CATALOG_STALE_HOURS = 24 * 90;

export const CONFIDENCE_WEIGHTS = Object.freeze({
    coverage: 0.2,
    freshness: 0.15,
    consistency: 0.15,
    provenance: 0.1,
    validation: 0.1,
    completeness: 0.1,
    identifier_quality: 0.1,
    logistics_reliability: 0.1,
});
/** Fração mínima de peso de componentes avaliáveis para a confiança ser `available`. */
export const MIN_CONFIDENCE_COMPONENT_COVERAGE = 0.6;
/** Técnico alto + confiança baixa => provisionalTechnical. */
export const HIGH_TECHNICAL_SCORE = 70;
export const LOW_CONFIDENCE_SCORE = 60;

export const COMMERCIAL_WEIGHTS = Object.freeze({ ctr: 0.5, conversion: 0.35, trend: 0.15 });
export const NEW_PRODUCT_DAYS = 14;
export const MIN_EXPOSURE_DAYS = 14;
export const MIN_IMPRESSIONS = 100;
export const MIN_CLICKS_FOR_CONVERSION = 30;
/** Heurísticas de referência (CTR e conversão de 2% = 100 pontos). Documentadas como heurística, não benchmark de mercado. */
export const CTR_TARGET = 0.02;
export const CONVERSION_TARGET = 0.02;

export function weightsSumToOne(weights: Readonly<Record<string, number>>): boolean {
    const sum = Object.values(weights).reduce((a, b) => a + b, 0);
    return Math.abs(sum - 1) < 1e-9;
}
