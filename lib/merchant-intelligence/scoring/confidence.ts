/**
 * Merchant 3.0 Beta — Data Confidence Score Engine (pure, deterministic, Workers-safe).
 *
 * Mede quão confiáveis são os dados que sustentam o Technical Health Score.
 * Quando técnico >= HIGH_TECHNICAL_SCORE e confiança < LOW_CONFIDENCE_SCORE (ou null),
 * marca provisionalTechnical = true com explicação explícita em pt-BR.
 */
import {
    CONFIDENCE_FORMULA_VERSION,
    type DataConfidenceComponent,
    type DataConfidenceResult,
    type EvidenceState,
    type TechnicalHealthResult,
    type TechnicalScoreStatus,
} from '../types.ts';
import {
    CATALOG_STALE_HOURS,
    CONFIDENCE_WEIGHTS,
    GOOGLE_STALE_HOURS,
    HIGH_TECHNICAL_SCORE,
    LOW_CONFIDENCE_SCORE,
    MIN_CONFIDENCE_COMPONENT_COVERAGE,
    PROVISIONAL_FLOOR,
    SCHEMA_STALE_HOURS,
    SHIPPING_STALE_HOURS,
} from './constants.ts';
import { isValidGtin } from './gtin.ts';
import type { ProductScoringInput } from './input.ts';
import { parseIsoMs } from './technical.ts';

function clamp(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value));
}

function roundScore(value: number): number {
    return Math.round(clamp(value, 0, 100));
}

function hasText(value: string | null | undefined): value is string {
    return typeof value === 'string' && value.trim().length > 0;
}

function evaluateCoverageComponent(technical: TechnicalHealthResult): DataConfidenceComponent {
    const score = roundScore(technical.coverage * 100);
    return {
        id: 'coverage',
        weight: CONFIDENCE_WEIGHTS.coverage,
        score,
        state: score >= 60 ? 'confirmed' : 'invalid',
        detail: `Cobertura ponderada de evidências técnicas em ${score}%.`,
    };
}

function evaluateFreshnessComponent(
    input: ProductScoringInput,
    nowMs: number | null
): DataConfidenceComponent {
    const sources: Array<{ label: string; iso: string | null | undefined; maxHours: number }> = [
        { label: 'catálogo', iso: input.catalog.updatedAt, maxHours: CATALOG_STALE_HOURS },
    ];
    if (input.google) {
        sources.push({ label: 'Google Merchant', iso: input.google.observedAt, maxHours: GOOGLE_STALE_HOURS });
    }
    if (input.shipping) {
        sources.push({ label: 'frete', iso: input.shippingObservedAt, maxHours: SHIPPING_STALE_HOURS });
    }
    if (input.seoSchema) {
        sources.push({ label: 'schema.org', iso: input.seoSchema.observedAt, maxHours: SCHEMA_STALE_HOURS });
    }

    const scores: number[] = [];
    const staleSources: string[] = [];

    if (nowMs !== null) {
        for (const s of sources) {
            const obsMs = parseIsoMs(s.iso);
            if (obsMs === null) continue;
            const ageHours = Math.max(0, (nowMs - obsMs) / 3_600_000);
            if (ageHours <= s.maxHours) {
                scores.push(100);
            } else if (ageHours <= s.maxHours * 2) {
                scores.push(55);
                staleSources.push(s.label);
            } else {
                scores.push(25);
                staleSources.push(s.label);
            }
        }
    }

    if (scores.length === 0) {
        return {
            id: 'freshness',
            weight: CONFIDENCE_WEIGHTS.freshness,
            score: null,
            state: 'unknown',
            detail: 'Nenhum timestamp de observação disponível para avaliar atualidade.',
        };
    }

    const avg = scores.reduce((a, b) => a + b, 0) / scores.length;
    const score = roundScore(avg);
    return {
        id: 'freshness',
        weight: CONFIDENCE_WEIGHTS.freshness,
        score,
        state: staleSources.length > 0 ? 'stale' : 'confirmed',
        detail:
            staleSources.length > 0
                ? `Fontes desatualizadas: ${staleSources.join(', ')}.`
                : `Todas as ${scores.length} fonte(s) com timestamp estão atualizadas.`,
    };
}

function evaluateConsistencyComponent(input: ProductScoringInput): DataConfidenceComponent {
    const c = input.consistency;
    if (!c) {
        return {
            id: 'consistency',
            weight: CONFIDENCE_WEIGHTS.consistency,
            score: null,
            state: 'unknown',
            detail: 'Comparação de consistência entre fontes não disponível.',
        };
    }

    const checks: Array<{ label: string; value: boolean | null }> = [
        { label: 'preço', value: c.priceMatchesGoogle },
        { label: 'disponibilidade', value: c.availabilityMatchesGoogle },
        { label: 'título', value: c.titleMatchesGoogle },
        { label: 'identificadores', value: c.identifiersMatchGoogle },
        { label: 'feed x catálogo', value: c.feedMatchesCatalog },
    ];

    const comparable = checks.filter((item): item is { label: string; value: boolean } => item.value !== null);
    if (comparable.length === 0) {
        return {
            id: 'consistency',
            weight: CONFIDENCE_WEIGHTS.consistency,
            score: null,
            state: 'unknown',
            detail: 'Nenhum par de atributos comparável entre fontes.',
        };
    }

    const matches = comparable.filter((item) => item.value).length;
    const mismatches = comparable.filter((item) => !item.value).map((item) => item.label);
    const score = roundScore((matches / comparable.length) * 100);

    return {
        id: 'consistency',
        weight: CONFIDENCE_WEIGHTS.consistency,
        score,
        state: mismatches.length === 0 ? 'confirmed' : 'invalid',
        detail:
            mismatches.length === 0
                ? `${matches}/${comparable.length} comparações entre fontes concordam.`
                : `Divergências detectadas em: ${mismatches.join(', ')}.`,
    };
}

function evaluateProvenanceComponent(input: ProductScoringInput): DataConfidenceComponent {
    let observedSources = 1; // catalog is always present
    const names = ['catálogo'];

    if (input.google !== null && (input.google.observedAt !== null || input.google.issuesObserved)) {
        observedSources++;
        names.push('Google Merchant');
    }
    if (input.shipping !== null) {
        observedSources++;
        names.push('frete');
    }
    if (
        input.seoSchema !== null &&
        (input.seoSchema.jsonLdProduct !== null || input.seoSchema.jsonLdOfferValid !== null)
    ) {
        observedSources++;
        names.push('schema.org');
    }

    const score = roundScore((observedSources / 4) * 100);
    return {
        id: 'provenance',
        weight: CONFIDENCE_WEIGHTS.provenance,
        score,
        state: observedSources >= 2 ? 'confirmed' : 'invalid',
        detail: `${observedSources}/4 fontes independentes observadas (${names.join(', ')}).`,
    };
}

function evaluateValidationComponent(technical: TechnicalHealthResult): DataConfidenceComponent {
    let confirmed = 0;
    let stale = 0;
    let invalid = 0;

    for (const ev of technical.evidence) {
        if (ev.state === 'confirmed') confirmed++;
        else if (ev.state === 'stale') stale++;
        else if (ev.state === 'invalid') invalid++;
    }

    const total = confirmed + stale + invalid;
    if (total === 0) {
        return {
            id: 'validation',
            weight: CONFIDENCE_WEIGHTS.validation,
            score: null,
            state: 'unknown',
            detail: 'Nenhuma evidência avaliável para verificar taxa de validação.',
        };
    }

    const score = roundScore(((confirmed + stale * 0.5) / total) * 100);
    const state: EvidenceState = invalid > 0 ? 'invalid' : stale > 0 ? 'stale' : 'confirmed';
    return {
        id: 'validation',
        weight: CONFIDENCE_WEIGHTS.validation,
        score,
        state,
        detail: `${confirmed} confirmadas, ${stale} desatualizadas e ${invalid} inválidas de ${total} evidências.`,
    };
}

function evaluateCompletenessComponent(input: ProductScoringInput): DataConfidenceComponent {
    const c = input.catalog;
    const fields = [
        hasText(c.name),
        hasText(c.slug),
        hasText(c.description),
        c.price !== null && Number.isFinite(c.price) && c.price > 0,
        c.hasMainImage,
        hasText(c.googleProductCategory),
        hasText(c.productType),
        hasText(c.condition),
        hasText(c.brand) || c.identifierExists === false,
    ];
    const present = fields.filter(Boolean).length;
    const score = roundScore((present / fields.length) * 100);

    return {
        id: 'completeness',
        weight: CONFIDENCE_WEIGHTS.completeness,
        score,
        state: present === fields.length ? 'confirmed' : 'invalid',
        detail: `${present}/${fields.length} campos essenciais do catálogo preenchidos.`,
    };
}

function evaluateIdentifierQualityComponent(input: ProductScoringInput): DataConfidenceComponent {
    const c = input.catalog;
    if (c.identifierExists === false) {
        return {
            id: 'identifier_quality',
            weight: CONFIDENCE_WEIGHTS.identifier_quality,
            score: 100,
            state: 'confirmed',
            detail: 'Produto declarado sem identificadores (identifier_exists = false).',
        };
    }

    let pts = 0;
    const hasBrand = hasText(c.brand);
    const hasGtin = hasText(c.gtin);
    const gtinValid = hasGtin && isValidGtin(c.gtin);
    const hasMpn = hasText(c.mpn);

    if (hasBrand) pts += 30;
    if (gtinValid) pts += 50;
    if (hasMpn) pts += 20;

    const hasInvalidGtin = hasGtin && !gtinValid;
    const state: EvidenceState = hasInvalidGtin ? 'invalid' : pts >= 80 ? 'confirmed' : 'invalid';
    const detail = hasInvalidGtin
        ? 'GTIN informado falhou na validação GS1.'
        : `Qualidade de identificadores: ${pts}/100 (marca=${hasBrand ? 'ok' : 'ausente'}, GTIN=${gtinValid ? 'válido' : 'ausente'}, MPN=${hasMpn ? 'ok' : 'ausente'}).`;

    return {
        id: 'identifier_quality',
        weight: CONFIDENCE_WEIGHTS.identifier_quality,
        score: pts,
        state,
        detail,
    };
}

function evaluateLogisticsReliabilityComponent(input: ProductScoringInput): DataConfidenceComponent {
    const s = input.shipping;
    if (!s) {
        return {
            id: 'logistics_reliability',
            weight: CONFIDENCE_WEIGHTS.logistics_reliability,
            score: null,
            state: 'unknown',
            detail: 'Diagnóstico logístico ausente para avaliar confiabilidade do frete.',
        };
    }

    let pts = 100;
    const notes: string[] = [];

    if (s.isFallback || s.rateOrigin === 'estimated_fallback') {
        pts -= 35;
        notes.push('fallback estimado');
    }
    if (s.isManual) {
        pts -= 15;
        notes.push('política manual');
    }
    if (s.providerStatus === 'degraded') {
        pts -= 25;
        notes.push('provedor degradado');
    } else if (s.providerStatus === 'unconfigured') {
        pts -= 30;
        notes.push('provedor não configurado');
    } else if (s.providerStatus === 'unknown') {
        pts -= 15;
        notes.push('status do provedor desconhecido');
    }
    if (s.missingFields.length > 0) {
        pts -= Math.min(30, s.missingFields.length * 10);
        notes.push(`${s.missingFields.length} campo(s) ausente(s)`);
    }
    if (s.invalidFields.length > 0) {
        pts -= Math.min(40, s.invalidFields.length * 20);
        notes.push(`${s.invalidFields.length} campo(s) inválido(s)`);
    }

    const score = clamp(pts, 0, 100);
    return {
        id: 'logistics_reliability',
        weight: CONFIDENCE_WEIGHTS.logistics_reliability,
        score,
        state: score >= 70 ? 'confirmed' : 'invalid',
        detail:
            notes.length === 0
                ? 'Dados logísticos completos e confiáveis.'
                : `Confiabilidade logística reduzida (${notes.join(', ')}).`,
    };
}

export function calculateDataConfidence(
    input: ProductScoringInput,
    technical: TechnicalHealthResult,
    nowIso: string
): DataConfidenceResult {
    const nowMs = parseIsoMs(nowIso);

    const components: DataConfidenceComponent[] = [
        evaluateCoverageComponent(technical),
        evaluateFreshnessComponent(input, nowMs),
        evaluateConsistencyComponent(input),
        evaluateProvenanceComponent(input),
        evaluateValidationComponent(technical),
        evaluateCompletenessComponent(input),
        evaluateIdentifierQualityComponent(input),
        evaluateLogisticsReliabilityComponent(input),
    ];

    let totalApplicableWeight = 0;
    let evaluableWeight = 0;
    let weightedSum = 0;

    for (const comp of components) {
        if (comp.state === 'not_applicable') continue;
        totalApplicableWeight += comp.weight;
        if (comp.score !== null && comp.state !== 'unknown') {
            evaluableWeight += comp.weight;
            weightedSum += comp.score * comp.weight;
        }
    }

    const componentCoverage =
        totalApplicableWeight > 0 ? clamp(evaluableWeight / totalApplicableWeight, 0, 1) : 0;

    let status: TechnicalScoreStatus;
    let score: number | null;

    if (evaluableWeight === 0 || componentCoverage < PROVISIONAL_FLOOR) {
        status = 'unavailable';
        score = null;
    } else if (componentCoverage < MIN_CONFIDENCE_COMPONENT_COVERAGE) {
        status = 'provisional';
        score = roundScore(weightedSum / evaluableWeight);
    } else {
        status = 'available';
        score = roundScore(weightedSum / evaluableWeight);
    }

    const provisionalTechnical =
        technical.score !== null &&
        technical.score >= HIGH_TECHNICAL_SCORE &&
        (score === null || score < LOW_CONFIDENCE_SCORE);

    const provisionalReason = provisionalTechnical
        ? score === null
            ? `Score técnico alto (${technical.score}), mas a confiança dos dados está indisponível — trate o score técnico como provisório.`
            : `Score técnico alto (${technical.score}), mas confiança dos dados baixa (${score} < ${LOW_CONFIDENCE_SCORE}) — trate o score técnico como provisório.`
        : null;

    return {
        formulaVersion: CONFIDENCE_FORMULA_VERSION,
        calculatedAt: nowIso,
        status,
        score,
        provisionalTechnical,
        provisionalReason,
        components,
    };
}
