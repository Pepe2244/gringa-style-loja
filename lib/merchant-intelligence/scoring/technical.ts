/**
 * Merchant 3.0 Beta — Technical Health Score Engine (pure, deterministic, Workers-safe).
 *
 * Regras centrais:
 * - Desconhecido (unknown) != 0 e não entra no denominador da nota.
 * - Não aplicável (not_applicable) é excluído de cobertura e nota.
 * - Evidência stale contribui com STALE_EVIDENCE_FACTOR (0.5) no peso efetivo, nunca 0.
 * - Issues do Google são atribuídas a uma única dimensão via classifyGoogleIssue.
 */
import {
    TECHNICAL_FORMULA_VERSION,
    type DimensionScore,
    type DimensionScoreStatus,
    type EvidenceItem,
    type EvidenceState,
    type ScoreDimensionId,
    type TechnicalHealthResult,
    type TechnicalScoreStatus,
} from '../types.ts';
import {
    CATALOG_STALE_HOURS,
    DIMENSION_ORDER,
    GOOGLE_STALE_HOURS,
    MIN_COVERAGE,
    PROVISIONAL_FLOOR,
    SCHEMA_STALE_HOURS,
    SHIPPING_STALE_HOURS,
    STALE_EVIDENCE_FACTOR,
    TECHNICAL_WEIGHTS,
} from './constants.ts';
import { isValidGtin } from './gtin.ts';
import {
    classifyGoogleIssue,
    type ProductScoringInput,
    type ScoringGoogleIssue,
} from './input.ts';

interface CheckSpec {
    id: string;
    weight: number;
    state: EvidenceState;
    credit: number | null;
    source: string;
    observedAt: string | null;
    detail: string;
    lossReason?: string;
    unknownField?: string;
    notApplicableCriterion?: string;
}

const VALID_CONDITIONS = new Set(['new', 'refurbished', 'used']);
const VALID_AVAILABILITIES = new Set(['in_stock', 'out_of_stock', 'preorder', 'backorder']);

export function parseIsoMs(iso: string | null | undefined): number | null {
    if (!iso) return null;
    const ms = Date.parse(iso);
    return Number.isFinite(ms) ? ms : null;
}

export function isTimestampStale(
    observedAt: string | null | undefined,
    nowMs: number | null,
    maxAgeHours: number
): boolean {
    if (nowMs === null) return false;
    const obsMs = parseIsoMs(observedAt);
    if (obsMs === null) return false;
    return nowMs - obsMs > maxAgeHours * 3_600_000;
}

function clamp(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value));
}

function roundScore(value: number): number {
    return Math.round(clamp(value, 0, 100));
}

function hasText(value: string | null | undefined): value is string {
    return typeof value === 'string' && value.trim().length > 0;
}

function partitionGoogleIssues(
    issues: ScoringGoogleIssue[]
): Record<ScoreDimensionId, ScoringGoogleIssue[]> {
    const grouped: Record<ScoreDimensionId, ScoringGoogleIssue[]> = {
        google_status: [],
        commercial_attributes: [],
        logistics: [],
        price_availability: [],
        seo_schema: [],
        identifiers: [],
    };
    for (const issue of issues) {
        const dim = classifyGoogleIssue(issue);
        grouped[dim].push(issue);
    }
    return grouped;
}

function buildGoogleIssuesCheck(
    dimId: ScoreDimensionId,
    issues: ScoringGoogleIssue[],
    observedAt: string | null,
    stale: boolean,
    weight: number
): CheckSpec {
    if (issues.length === 0) {
        return {
            id: `${dimId}.google_issues`,
            weight,
            state: stale ? 'stale' : 'confirmed',
            credit: 100,
            source: 'google_merchant',
            observedAt,
            detail: stale
                ? 'Sem issues reportadas nesta dimensão (observação desatualizada).'
                : 'Sem issues reportadas pelo Google Merchant nesta dimensão.',
        };
    }

    let errors = 0;
    let warnings = 0;
    let infos = 0;
    for (const issue of issues) {
        if (issue.severity === 'error') errors++;
        else if (issue.severity === 'warning') warnings++;
        else infos++;
    }

    const penalty = errors * 50 + warnings * 20 + infos * 5;
    const credit = clamp(100 - penalty, 0, 100);
    const codes = issues
        .slice(0, 3)
        .map((i) => i.code)
        .join(', ');
    const state: EvidenceState = stale
        ? 'stale'
        : errors > 0 || warnings > 0
          ? 'invalid'
          : 'confirmed';

    const summaryParts: string[] = [];
    if (errors > 0) summaryParts.push(`${errors} erro(s)`);
    if (warnings > 0) summaryParts.push(`${warnings} aviso(s)`);
    if (infos > 0) summaryParts.push(`${infos} informativo(s)`);

    const detail = `Google Merchant reportou ${summaryParts.join(', ')} (${codes}).`;
    return {
        id: `${dimId}.google_issues`,
        weight,
        state,
        credit,
        source: 'google_merchant',
        observedAt,
        detail,
        lossReason: credit < 100 ? detail : undefined,
    };
}

function evaluateGoogleStatus(
    input: ProductScoringInput,
    dimIssues: ScoringGoogleIssue[],
    nowMs: number | null
): CheckSpec[] {
    const google = input.google;
    if (!google) {
        return [
            {
                id: 'google_status.approval',
                weight: 0.5,
                state: 'unknown',
                credit: null,
                source: 'google_merchant',
                observedAt: null,
                detail: 'Status de aprovação no Google Merchant não disponível.',
                unknownField: 'google.approval',
            },
            {
                id: 'google_status.associated',
                weight: 0.2,
                state: 'unknown',
                credit: null,
                source: 'google_merchant',
                observedAt: null,
                detail: 'Associação do produto no Google Merchant não verificada.',
                unknownField: 'google.associated',
            },
            {
                id: 'google_status.issues',
                weight: 0.3,
                state: 'unknown',
                credit: null,
                source: 'google_merchant',
                observedAt: null,
                detail: 'Issues do Google Merchant não observadas.',
                unknownField: 'google.issues',
            },
        ];
    }

    const stale = isTimestampStale(google.observedAt, nowMs, GOOGLE_STALE_HOURS);
    const checks: CheckSpec[] = [];

    // 1. Approval status
    switch (google.approval) {
        case 'approved':
            checks.push({
                id: 'google_status.approval',
                weight: 0.5,
                state: stale ? 'stale' : 'confirmed',
                credit: 100,
                source: 'google_merchant',
                observedAt: google.observedAt,
                detail: stale
                    ? 'Produto aprovado no Google Merchant (dado desatualizado).'
                    : 'Produto aprovado no Google Merchant.',
            });
            break;
        case 'limited':
            checks.push({
                id: 'google_status.approval',
                weight: 0.5,
                state: stale ? 'stale' : 'invalid',
                credit: 55,
                source: 'google_merchant',
                observedAt: google.observedAt,
                detail: 'Produto com aprovação limitada no Google Merchant.',
                lossReason: 'Produto com aprovação limitada no Google Merchant Center.',
            });
            break;
        case 'disapproved':
            checks.push({
                id: 'google_status.approval',
                weight: 0.5,
                state: stale ? 'stale' : 'invalid',
                credit: 0,
                source: 'google_merchant',
                observedAt: google.observedAt,
                detail: 'Produto reprovado no Google Merchant.',
                lossReason: 'Produto reprovado no Google Merchant Center.',
            });
            break;
        case 'pending':
            checks.push({
                id: 'google_status.approval',
                weight: 0.5,
                state: 'unknown',
                credit: null,
                source: 'google_merchant',
                observedAt: google.observedAt,
                detail: 'Produto em análise (pending) no Google Merchant.',
                unknownField: 'google.approval_pending',
            });
            break;
        case 'unknown':
        default:
            checks.push({
                id: 'google_status.approval',
                weight: 0.5,
                state: 'unknown',
                credit: null,
                source: 'google_merchant',
                observedAt: google.observedAt,
                detail: 'Status de aprovação no Google Merchant desconhecido.',
                unknownField: 'google.approval',
            });
            break;
    }

    // 2. Association (absence only counts when responseComplete === true)
    if (google.associated === true) {
        checks.push({
            id: 'google_status.associated',
            weight: 0.2,
            state: stale ? 'stale' : 'confirmed',
            credit: 100,
            source: 'google_merchant',
            observedAt: google.observedAt,
            detail: 'Produto encontrado e associado no Google Merchant.',
        });
    } else if (google.associated === false && google.responseComplete === true) {
        checks.push({
            id: 'google_status.associated',
            weight: 0.2,
            state: stale ? 'stale' : 'invalid',
            credit: 0,
            source: 'google_merchant',
            observedAt: google.observedAt,
            detail: 'Produto ausente no Google Merchant (listagem completa confirmada).',
            lossReason: 'Produto não associado no Google Merchant Center.',
        });
    } else {
        checks.push({
            id: 'google_status.associated',
            weight: 0.2,
            state: 'unknown',
            credit: null,
            source: 'google_merchant',
            observedAt: google.observedAt,
            detail:
                google.associated === false
                    ? 'Ausência no Google não conclusiva (resposta da API incompleta).'
                    : 'Associação no Google Merchant não verificada.',
            unknownField: 'google.associated',
        });
    }

    // 3. Google issues classified into google_status
    if (!google.issuesObserved) {
        checks.push({
            id: 'google_status.issues',
            weight: 0.3,
            state: 'unknown',
            credit: null,
            source: 'google_merchant',
            observedAt: google.observedAt,
            detail: 'Issues do Google Merchant ainda não observadas.',
            unknownField: 'google.issues',
        });
    } else {
        checks.push(buildGoogleIssuesCheck('google_status', dimIssues, google.observedAt, stale, 0.3));
    }

    return checks;
}

function evaluateCommercialAttributes(
    input: ProductScoringInput,
    dimIssues: ScoringGoogleIssue[],
    nowMs: number | null
): CheckSpec[] {
    const c = input.catalog;
    const catStale = isTimestampStale(c.updatedAt, nowMs, CATALOG_STALE_HOURS);
    const okState: EvidenceState = catStale ? 'stale' : 'confirmed';
    const checks: CheckSpec[] = [];

    // 1. Title
    if (hasText(c.name)) {
        checks.push({
            id: 'commercial_attributes.title',
            weight: 0.2,
            state: okState,
            credit: 100,
            source: 'catalog',
            observedAt: c.updatedAt,
            detail: 'Título do produto preenchido.',
        });
    } else {
        checks.push({
            id: 'commercial_attributes.title',
            weight: 0.2,
            state: 'invalid',
            credit: 0,
            source: 'catalog',
            observedAt: c.updatedAt,
            detail: 'Título do produto ausente.',
            lossReason: 'Título do produto ausente no catálogo.',
        });
    }

    // 2. Description
    if (hasText(c.description)) {
        checks.push({
            id: 'commercial_attributes.description',
            weight: 0.2,
            state: okState,
            credit: 100,
            source: 'catalog',
            observedAt: c.updatedAt,
            detail: 'Descrição do produto preenchida.',
        });
    } else {
        checks.push({
            id: 'commercial_attributes.description',
            weight: 0.2,
            state: 'invalid',
            credit: 0,
            source: 'catalog',
            observedAt: c.updatedAt,
            detail: 'Descrição do produto ausente.',
            lossReason: 'Descrição do produto ausente no catálogo.',
        });
    }

    // 3. Main image + gallery
    if (c.hasMainImage && c.imageCount >= 2) {
        checks.push({
            id: 'commercial_attributes.images',
            weight: 0.2,
            state: okState,
            credit: 100,
            source: 'catalog',
            observedAt: c.updatedAt,
            detail: `Imagem principal e galeria presentes (${c.imageCount} imagens).`,
        });
    } else if (c.hasMainImage) {
        checks.push({
            id: 'commercial_attributes.images',
            weight: 0.2,
            state: okState,
            credit: 75,
            source: 'catalog',
            observedAt: c.updatedAt,
            detail: 'Apenas imagem principal presente (sem galeria adicional).',
            lossReason: 'Produto possui apenas 1 imagem (recomendável adicionar galeria).',
        });
    } else {
        checks.push({
            id: 'commercial_attributes.images',
            weight: 0.2,
            state: 'invalid',
            credit: 0,
            source: 'catalog',
            observedAt: c.updatedAt,
            detail: 'Imagem principal ausente.',
            lossReason: 'Imagem principal do produto ausente.',
        });
    }

    // 4. Taxonomy (googleProductCategory + productType)
    const hasGpc = hasText(c.googleProductCategory);
    const hasPt = hasText(c.productType);
    if (hasGpc && hasPt) {
        checks.push({
            id: 'commercial_attributes.taxonomy',
            weight: 0.15,
            state: okState,
            credit: 100,
            source: 'catalog',
            observedAt: c.updatedAt,
            detail: 'Categoria Google e tipo de produto preenchidos.',
        });
    } else if (hasGpc || hasPt) {
        const missing = hasGpc ? 'product_type' : 'google_product_category';
        checks.push({
            id: 'commercial_attributes.taxonomy',
            weight: 0.15,
            state: okState,
            credit: 65,
            source: 'catalog',
            observedAt: c.updatedAt,
            detail: `Taxonomia parcial (${missing} ausente).`,
            lossReason: `Atributo de taxonomia ausente: ${missing}.`,
        });
    } else {
        checks.push({
            id: 'commercial_attributes.taxonomy',
            weight: 0.15,
            state: 'invalid',
            credit: 0,
            source: 'catalog',
            observedAt: c.updatedAt,
            detail: 'Categoria Google e tipo de produto ausentes.',
            lossReason: 'google_product_category e product_type ausentes.',
        });
    }

    // 5. Condition
    if (!hasText(c.condition)) {
        checks.push({
            id: 'commercial_attributes.condition',
            weight: 0.1,
            state: 'unknown',
            credit: null,
            source: 'catalog',
            observedAt: c.updatedAt,
            detail: 'Condição do produto não informada.',
            unknownField: 'catalog.condition',
        });
    } else if (VALID_CONDITIONS.has(c.condition.trim().toLowerCase())) {
        checks.push({
            id: 'commercial_attributes.condition',
            weight: 0.1,
            state: okState,
            credit: 100,
            source: 'catalog',
            observedAt: c.updatedAt,
            detail: `Condição válida (${c.condition.trim().toLowerCase()}).`,
        });
    } else {
        checks.push({
            id: 'commercial_attributes.condition',
            weight: 0.1,
            state: 'invalid',
            credit: 0,
            source: 'catalog',
            observedAt: c.updatedAt,
            detail: `Condição não reconhecida: ${c.condition}.`,
            lossReason: `Condição do produto inválida (${c.condition}).`,
        });
    }

    // 6. Apparel attributes — ONLY when requiresApparelAttributes === true
    if (!c.requiresApparelAttributes) {
        checks.push({
            id: 'commercial_attributes.apparel',
            weight: 0.15,
            state: 'not_applicable',
            credit: null,
            source: 'catalog',
            observedAt: c.updatedAt,
            detail: 'Atributos de vestuário não aplicáveis a esta categoria.',
            notApplicableCriterion: 'commercial_attributes.apparel',
        });
    } else {
        const apparelFields: Array<{ key: string; label: string; value: string | null }> = [
            { key: 'color', label: 'cor', value: c.color },
            { key: 'size', label: 'tamanho', value: c.size },
            { key: 'gender', label: 'gênero', value: c.gender },
            { key: 'age_group', label: 'faixa etária', value: c.ageGroup },
        ];
        for (const field of apparelFields) {
            if (hasText(field.value)) {
                checks.push({
                    id: `commercial_attributes.apparel_${field.key}`,
                    weight: 0.0375,
                    state: okState,
                    credit: 100,
                    source: 'catalog',
                    observedAt: c.updatedAt,
                    detail: `Atributo de vestuário preenchido: ${field.label}.`,
                });
            } else {
                checks.push({
                    id: `commercial_attributes.apparel_${field.key}`,
                    weight: 0.0375,
                    state: 'invalid',
                    credit: 0,
                    source: 'catalog',
                    observedAt: c.updatedAt,
                    detail: `Atributo de vestuário obrigatório ausente: ${field.label}.`,
                    lossReason: `Atributo de vestuário ausente: ${field.label}.`,
                });
            }
        }
    }

    // 7. Google issues classified into commercial_attributes
    if (input.google?.issuesObserved && dimIssues.length > 0) {
        const gStale = isTimestampStale(input.google.observedAt, nowMs, GOOGLE_STALE_HOURS);
        checks.push(
            buildGoogleIssuesCheck('commercial_attributes', dimIssues, input.google.observedAt, gStale, 0.2)
        );
    }

    return checks;
}

function evaluateLogistics(
    input: ProductScoringInput,
    dimIssues: ScoringGoogleIssue[],
    nowMs: number | null
): CheckSpec[] {
    const shipping = input.shipping;
    const checks: CheckSpec[] = [];

    if (!shipping) {
        checks.push({
            id: 'logistics.diagnostic',
            weight: 1.0,
            state: 'unknown',
            credit: null,
            source: 'shipping',
            observedAt: input.shippingObservedAt,
            detail: 'Diagnóstico logístico/frete ausente (desconhecido, não tratado como zero).',
            unknownField: 'shipping.diagnostic',
        });
    } else {
        const stale = isTimestampStale(input.shippingObservedAt, nowMs, SHIPPING_STALE_HOURS);
        const okState: EvidenceState = stale ? 'stale' : 'confirmed';

        // 1. Real weight
        const hasInvalidWeight = shipping.invalidFields.some((f) => /weight|peso/i.test(f));
        if (shipping.weightKg !== null && Number.isFinite(shipping.weightKg) && shipping.weightKg > 0 && !hasInvalidWeight) {
            checks.push({
                id: 'logistics.weight',
                weight: 0.25,
                state: okState,
                credit: 100,
                source: 'shipping',
                observedAt: input.shippingObservedAt,
                detail: `Peso real informado (${shipping.weightKg} kg).`,
            });
        } else if (shipping.weightKg !== null && shipping.weightKg <= 0) {
            checks.push({
                id: 'logistics.weight',
                weight: 0.25,
                state: 'invalid',
                credit: 0,
                source: 'shipping',
                observedAt: input.shippingObservedAt,
                detail: `Peso inválido (${shipping.weightKg} kg).`,
                lossReason: 'Peso do produto inválido (menor ou igual a zero).',
            });
        } else {
            checks.push({
                id: 'logistics.weight',
                weight: 0.25,
                state: 'invalid',
                credit: 0,
                source: 'shipping',
                observedAt: input.shippingObservedAt,
                detail: 'Peso real do produto ausente.',
                lossReason: 'Peso real do produto ausente para cálculo de frete.',
            });
        }

        // 2. Real dimensions (L/W/H)
        const dims = [
            shipping.dimensionsCm.length,
            shipping.dimensionsCm.width,
            shipping.dimensionsCm.height,
        ];
        const validDims = dims.filter((d): d is number => d !== null && Number.isFinite(d) && d > 0).length;
        const hasNegativeOrZeroDim = dims.some((d) => d !== null && (!Number.isFinite(d) || d <= 0));
        if (validDims === 3 && !hasNegativeOrZeroDim) {
            checks.push({
                id: 'logistics.dimensions',
                weight: 0.25,
                state: okState,
                credit: 100,
                source: 'shipping',
                observedAt: input.shippingObservedAt,
                detail: 'Dimensões reais completas (comprimento, largura e altura).',
            });
        } else if (validDims > 0) {
            checks.push({
                id: 'logistics.dimensions',
                weight: 0.25,
                state: 'invalid',
                credit: Math.round((validDims / 3) * 100),
                source: 'shipping',
                observedAt: input.shippingObservedAt,
                detail: `Dimensões incompletas (${validDims}/3 válidas).`,
                lossReason: 'Dimensões reais do produto (C/L/A) incompletas ou inválidas.',
            });
        } else {
            checks.push({
                id: 'logistics.dimensions',
                weight: 0.25,
                state: 'invalid',
                credit: 0,
                source: 'shipping',
                observedAt: input.shippingObservedAt,
                detail: 'Dimensões reais do produto ausentes.',
                lossReason: 'Dimensões reais do produto (comprimento, largura, altura) ausentes.',
            });
        }

        // 3. No invalid fields
        if (shipping.invalidFields.length === 0) {
            checks.push({
                id: 'logistics.invalid_fields',
                weight: 0.15,
                state: okState,
                credit: 100,
                source: 'shipping',
                observedAt: input.shippingObservedAt,
                detail: 'Nenhum campo logístico inválido detectado.',
            });
        } else {
            const credit = clamp(100 - shipping.invalidFields.length * 40, 0, 100);
            checks.push({
                id: 'logistics.invalid_fields',
                weight: 0.15,
                state: 'invalid',
                credit,
                source: 'shipping',
                observedAt: input.shippingObservedAt,
                detail: `Campos logísticos inválidos: ${shipping.invalidFields.join(', ')}.`,
                lossReason: `Campos logísticos inválidos: ${shipping.invalidFields.join(', ')}.`,
            });
        }

        // 4. Shipping mode clarity (manual != free; fallback penalized mildly)
        if (shipping.isManual && shipping.isFree) {
            checks.push({
                id: 'logistics.shipping_mode',
                weight: 0.2,
                state: 'invalid',
                credit: 20,
                source: 'shipping',
                observedAt: input.shippingObservedAt,
                detail: 'Conflito de modo: frete manual marcado simultaneamente como frete grátis.',
                lossReason: 'Inconsistência de modo de frete: manual não deve ser confundido com grátis.',
            });
        } else if (shipping.rateOrigin === 'unknown') {
            checks.push({
                id: 'logistics.shipping_mode',
                weight: 0.2,
                state: 'unknown',
                credit: null,
                source: 'shipping',
                observedAt: input.shippingObservedAt,
                detail: 'Origem/modo de frete desconhecido.',
                unknownField: 'shipping.rateOrigin',
            });
        } else if (shipping.isFallback || shipping.rateOrigin === 'estimated_fallback') {
            checks.push({
                id: 'logistics.shipping_mode',
                weight: 0.2,
                state: okState,
                credit: 65,
                source: 'shipping',
                observedAt: input.shippingObservedAt,
                detail: 'Frete operando por estimativa de fallback.',
                lossReason: 'Frete utilizando fallback estimado em vez de cotação ou política exata.',
            });
        } else if (shipping.isManual || shipping.rateOrigin === 'manual_policy') {
            checks.push({
                id: 'logistics.shipping_mode',
                weight: 0.2,
                state: okState,
                credit: 80,
                source: 'shipping',
                observedAt: input.shippingObservedAt,
                detail: 'Frete configurado em política manual (distinto de frete grátis).',
                lossReason: 'Frete em modo manual (não automatizado).',
            });
        } else {
            checks.push({
                id: 'logistics.shipping_mode',
                weight: 0.2,
                state: okState,
                credit: 100,
                source: 'shipping',
                observedAt: input.shippingObservedAt,
                detail: `Modo de frete claro (${shipping.rateOrigin}).`,
            });
        }

        // 5. Handling time separation
        const { min, max } = shipping.handlingTimeDays;
        if (min === null && max === null) {
            checks.push({
                id: 'logistics.handling_time',
                weight: 0.15,
                state: 'unknown',
                credit: null,
                source: 'shipping',
                observedAt: input.shippingObservedAt,
                detail: 'Prazo de manuseio (handling time) não informado separadamente.',
                unknownField: 'shipping.handlingTimeDays',
            });
        } else if (min !== null && max !== null) {
            if (min >= 0 && max >= min) {
                checks.push({
                    id: 'logistics.handling_time',
                    weight: 0.15,
                    state: okState,
                    credit: 100,
                    source: 'shipping',
                    observedAt: input.shippingObservedAt,
                    detail: `Prazo de manuseio separado válido (${min}–${max} dias).`,
                });
            } else {
                checks.push({
                    id: 'logistics.handling_time',
                    weight: 0.15,
                    state: 'invalid',
                    credit: 0,
                    source: 'shipping',
                    observedAt: input.shippingObservedAt,
                    detail: `Prazo de manuseio inválido (${min}–${max} dias).`,
                    lossReason: 'Prazo de manuseio inválido (mínimo negativo ou maior que o máximo).',
                });
            }
        } else {
            const val = min ?? max ?? -1;
            if (val < 0) {
                checks.push({
                    id: 'logistics.handling_time',
                    weight: 0.15,
                    state: 'invalid',
                    credit: 0,
                    source: 'shipping',
                    observedAt: input.shippingObservedAt,
                    detail: `Prazo de manuseio negativo (${val} dias).`,
                    lossReason: 'Prazo de manuseio negativo.',
                });
            } else {
                checks.push({
                    id: 'logistics.handling_time',
                    weight: 0.15,
                    state: okState,
                    credit: 65,
                    source: 'shipping',
                    observedAt: input.shippingObservedAt,
                    detail: 'Prazo de manuseio definido apenas parcialmente (mínimo ou máximo ausente).',
                    lossReason: 'Prazo de manuseio incompleto (informe mínimo e máximo).',
                });
            }
        }
    }

    if (input.google?.issuesObserved && dimIssues.length > 0) {
        const gStale = isTimestampStale(input.google.observedAt, nowMs, GOOGLE_STALE_HOURS);
        checks.push(buildGoogleIssuesCheck('logistics', dimIssues, input.google.observedAt, gStale, 0.2));
    }

    return checks;
}

function evaluatePriceAvailability(
    input: ProductScoringInput,
    dimIssues: ScoringGoogleIssue[],
    nowMs: number | null
): CheckSpec[] {
    const c = input.catalog;
    const catStale = isTimestampStale(c.updatedAt, nowMs, CATALOG_STALE_HOURS);
    const okState: EvidenceState = catStale ? 'stale' : 'confirmed';
    const checks: CheckSpec[] = [];

    // 1. Valid positive price
    if (c.price === null) {
        checks.push({
            id: 'price_availability.price',
            weight: 0.4,
            state: 'unknown',
            credit: null,
            source: 'catalog',
            observedAt: c.updatedAt,
            detail: 'Preço do produto não informado.',
            unknownField: 'catalog.price',
        });
    } else if (Number.isFinite(c.price) && c.price > 0) {
        checks.push({
            id: 'price_availability.price',
            weight: 0.4,
            state: okState,
            credit: 100,
            source: 'catalog',
            observedAt: c.updatedAt,
            detail: 'Preço positivo válido.',
        });
    } else {
        checks.push({
            id: 'price_availability.price',
            weight: 0.4,
            state: 'invalid',
            credit: 0,
            source: 'catalog',
            observedAt: c.updatedAt,
            detail: `Preço inválido (${c.price}).`,
            lossReason: 'Preço do produto inválido (menor ou igual a zero).',
        });
    }

    // 2. Promotional price consistency (evaluated deterministically against nowMs)
    if (c.promoPrice === null) {
        checks.push({
            id: 'price_availability.promo_consistency',
            weight: 0.25,
            state: 'not_applicable',
            credit: null,
            source: 'catalog',
            observedAt: c.updatedAt,
            detail: 'Produto sem preço promocional configurado.',
            notApplicableCriterion: 'price_availability.promo_consistency',
        });
    } else {
        const reasons: string[] = [];
        const startMs = c.promoStart !== null ? parseIsoMs(c.promoStart) : null;
        const endMs = c.promoEnd !== null ? parseIsoMs(c.promoEnd) : null;

        if (!Number.isFinite(c.promoPrice) || c.promoPrice <= 0) {
            reasons.push('preço promocional menor ou igual a zero');
        }
        if (c.price !== null && Number.isFinite(c.price) && c.promoPrice >= c.price) {
            reasons.push('preço promocional maior ou igual ao preço regular');
        }
        if (c.promoStart !== null && startMs === null) {
            reasons.push('data de início da promoção inválida');
        }
        if (c.promoEnd !== null && endMs === null) {
            reasons.push('data de término da promoção inválida');
        }
        if (startMs !== null && endMs !== null && endMs <= startMs) {
            reasons.push('janela de datas promocionais inválida (término menor ou igual ao início)');
        }

        if (reasons.length > 0) {
            const msg = `Inconsistência promocional: ${reasons.join('; ')}.`;
            checks.push({
                id: 'price_availability.promo_consistency',
                weight: 0.25,
                state: 'invalid',
                credit: 0,
                source: 'catalog',
                observedAt: c.updatedAt,
                detail: msg,
                lossReason: msg,
            });
        } else if (nowMs !== null && endMs !== null && endMs < nowMs) {
            checks.push({
                id: 'price_availability.promo_consistency',
                weight: 0.25,
                state: 'not_applicable',
                credit: null,
                source: 'catalog',
                observedAt: c.updatedAt,
                detail: 'Promoção expirada (data de término anterior ao momento atual).',
                notApplicableCriterion: 'price_availability.promo_expired',
            });
        } else if (nowMs !== null && startMs !== null && startMs > nowMs) {
            checks.push({
                id: 'price_availability.promo_consistency',
                weight: 0.25,
                state: okState,
                credit: 100,
                source: 'catalog',
                observedAt: c.updatedAt,
                detail: 'Promoção agendada (início futuro) consistente com preço regular e vigência.',
            });
        } else {
            checks.push({
                id: 'price_availability.promo_consistency',
                weight: 0.25,
                state: okState,
                credit: 100,
                source: 'catalog',
                observedAt: c.updatedAt,
                detail: 'Promoção ativa consistente com preço regular e vigência.',
            });
        }
    }

    // 3. Availability / stock consistency
    const avail = hasText(c.availability) ? c.availability.trim().toLowerCase() : null;
    if (c.inStock === null && avail === null) {
        checks.push({
            id: 'price_availability.availability',
            weight: 0.35,
            state: 'unknown',
            credit: null,
            source: 'catalog',
            observedAt: c.updatedAt,
            detail: 'Estoque e disponibilidade não informados.',
            unknownField: 'catalog.availability',
        });
    } else if (avail !== null && !VALID_AVAILABILITIES.has(avail)) {
        checks.push({
            id: 'price_availability.availability',
            weight: 0.35,
            state: 'invalid',
            credit: 0,
            source: 'catalog',
            observedAt: c.updatedAt,
            detail: `Valor de disponibilidade inválido (${avail}).`,
            lossReason: `Valor de disponibilidade inválido: ${avail}.`,
        });
    } else if (c.inStock !== null && avail !== null) {
        const consistent =
            (c.inStock === true && avail === 'in_stock') ||
            (c.inStock === false && (avail === 'out_of_stock' || avail === 'preorder' || avail === 'backorder'));
        if (consistent) {
            checks.push({
                id: 'price_availability.availability',
                weight: 0.35,
                state: okState,
                credit: 100,
                source: 'catalog',
                observedAt: c.updatedAt,
                detail: `Estoque e disponibilidade consistentes (${avail}).`,
            });
        } else {
            checks.push({
                id: 'price_availability.availability',
                weight: 0.35,
                state: 'invalid',
                credit: 0,
                source: 'catalog',
                observedAt: c.updatedAt,
                detail: `Conflito entre inStock=${c.inStock} e availability=${avail}.`,
                lossReason: 'Divergência entre status de estoque (inStock) e campo availability.',
            });
        }
    } else {
        checks.push({
            id: 'price_availability.availability',
            weight: 0.35,
            state: okState,
            credit: 80,
            source: 'catalog',
            observedAt: c.updatedAt,
            detail: 'Disponibilidade parcialmente informada (apenas um campo presente).',
            lossReason: 'Falta confirmação cruzada entre estoque e availability.',
        });
    }

    if (input.google?.issuesObserved && dimIssues.length > 0) {
        const gStale = isTimestampStale(input.google.observedAt, nowMs, GOOGLE_STALE_HOURS);
        checks.push(
            buildGoogleIssuesCheck('price_availability', dimIssues, input.google.observedAt, gStale, 0.25)
        );
    }

    return checks;
}

function evaluateSeoSchema(
    input: ProductScoringInput,
    dimIssues: ScoringGoogleIssue[],
    nowMs: number | null
): CheckSpec[] {
    const c = input.catalog;
    const catStale = isTimestampStale(c.updatedAt, nowMs, CATALOG_STALE_HOURS);
    const okState: EvidenceState = catStale ? 'stale' : 'confirmed';
    const checks: CheckSpec[] = [];

    // 1. Title length >= 20
    const titleLen = hasText(c.name) ? c.name.trim().length : 0;
    if (titleLen >= 20) {
        checks.push({
            id: 'seo_schema.title_length',
            weight: 0.2,
            state: okState,
            credit: 100,
            source: 'catalog',
            observedAt: c.updatedAt,
            detail: `Título com comprimento adequado para SEO (${titleLen} caracteres).`,
        });
    } else if (titleLen > 0) {
        checks.push({
            id: 'seo_schema.title_length',
            weight: 0.2,
            state: 'invalid',
            credit: 50,
            source: 'catalog',
            observedAt: c.updatedAt,
            detail: `Título curto para SEO (${titleLen} < 20 caracteres).`,
            lossReason: 'Título muito curto para SEO (recomendado mínimo de 20 caracteres).',
        });
    } else {
        checks.push({
            id: 'seo_schema.title_length',
            weight: 0.2,
            state: 'invalid',
            credit: 0,
            source: 'catalog',
            observedAt: c.updatedAt,
            detail: 'Título ausente para SEO.',
            lossReason: 'Título ausente para SEO.',
        });
    }

    // 2. Description length >= 80
    const descLen = hasText(c.description) ? c.description.trim().length : 0;
    if (descLen >= 80) {
        checks.push({
            id: 'seo_schema.description_length',
            weight: 0.2,
            state: okState,
            credit: 100,
            source: 'catalog',
            observedAt: c.updatedAt,
            detail: `Descrição com comprimento adequado para SEO (${descLen} caracteres).`,
        });
    } else if (descLen > 0) {
        checks.push({
            id: 'seo_schema.description_length',
            weight: 0.2,
            state: 'invalid',
            credit: 50,
            source: 'catalog',
            observedAt: c.updatedAt,
            detail: `Descrição curta para SEO (${descLen} < 80 caracteres).`,
            lossReason: 'Descrição curta para SEO (recomendado mínimo de 80 caracteres).',
        });
    } else {
        checks.push({
            id: 'seo_schema.description_length',
            weight: 0.2,
            state: 'invalid',
            credit: 0,
            source: 'catalog',
            observedAt: c.updatedAt,
            detail: 'Descrição ausente para SEO.',
            lossReason: 'Descrição ausente para SEO.',
        });
    }

    // 3. Slug present
    if (hasText(c.slug)) {
        checks.push({
            id: 'seo_schema.slug',
            weight: 0.15,
            state: okState,
            credit: 100,
            source: 'catalog',
            observedAt: c.updatedAt,
            detail: 'Slug de URL presente.',
        });
    } else {
        checks.push({
            id: 'seo_schema.slug',
            weight: 0.15,
            state: 'invalid',
            credit: 0,
            source: 'catalog',
            observedAt: c.updatedAt,
            detail: 'Slug de URL ausente.',
            lossReason: 'Slug de URL amigável ausente.',
        });
    }

    // 4. JSON-LD Product & Offer (if seoSchema is null -> unknown, NOT 0!)
    const schema = input.seoSchema;
    const schemaStale = schema ? isTimestampStale(schema.observedAt, nowMs, SCHEMA_STALE_HOURS) : false;

    if (!schema || schema.jsonLdProduct === null) {
        checks.push({
            id: 'seo_schema.jsonld_product',
            weight: 0.25,
            state: 'unknown',
            credit: null,
            source: 'schema_org',
            observedAt: schema?.observedAt ?? null,
            detail: 'Presença de JSON-LD Product não verificada.',
            unknownField: 'seoSchema.jsonLdProduct',
        });
    } else if (schema.jsonLdProduct) {
        checks.push({
            id: 'seo_schema.jsonld_product',
            weight: 0.25,
            state: schemaStale ? 'stale' : 'confirmed',
            credit: 100,
            source: 'schema_org',
            observedAt: schema.observedAt,
            detail: 'JSON-LD Product validado na página.',
        });
    } else {
        checks.push({
            id: 'seo_schema.jsonld_product',
            weight: 0.25,
            state: schemaStale ? 'stale' : 'invalid',
            credit: 0,
            source: 'schema_org',
            observedAt: schema.observedAt,
            detail: 'JSON-LD Product ausente ou inválido na página.',
            lossReason: 'Marcação JSON-LD Product ausente ou inválida.',
        });
    }

    if (!schema || schema.jsonLdOfferValid === null) {
        checks.push({
            id: 'seo_schema.jsonld_offer',
            weight: 0.2,
            state: 'unknown',
            credit: null,
            source: 'schema_org',
            observedAt: schema?.observedAt ?? null,
            detail: 'Validade do Offer em JSON-LD não verificada.',
            unknownField: 'seoSchema.jsonLdOfferValid',
        });
    } else if (schema.jsonLdOfferValid) {
        checks.push({
            id: 'seo_schema.jsonld_offer',
            weight: 0.2,
            state: schemaStale ? 'stale' : 'confirmed',
            credit: 100,
            source: 'schema_org',
            observedAt: schema.observedAt,
            detail: 'Offer do JSON-LD válido (preço, moeda e disponibilidade).',
        });
    } else {
        checks.push({
            id: 'seo_schema.jsonld_offer',
            weight: 0.2,
            state: schemaStale ? 'stale' : 'invalid',
            credit: 0,
            source: 'schema_org',
            observedAt: schema.observedAt,
            detail: 'Offer do JSON-LD inválido.',
            lossReason: 'Offer do JSON-LD inválido (preço/moeda/disponibilidade).',
        });
    }

    if (input.google?.issuesObserved && dimIssues.length > 0) {
        const gStale = isTimestampStale(input.google.observedAt, nowMs, GOOGLE_STALE_HOURS);
        checks.push(buildGoogleIssuesCheck('seo_schema', dimIssues, input.google.observedAt, gStale, 0.2));
    }

    return checks;
}

function evaluateIdentifiers(
    input: ProductScoringInput,
    dimIssues: ScoringGoogleIssue[],
    nowMs: number | null
): CheckSpec[] {
    const c = input.catalog;
    const catStale = isTimestampStale(c.updatedAt, nowMs, CATALOG_STALE_HOURS);
    const okState: EvidenceState = catStale ? 'stale' : 'confirmed';
    const noIdentifiers = c.identifierExists === false;
    const checks: CheckSpec[] = [];

    // 1. Brand
    if (hasText(c.brand)) {
        checks.push({
            id: 'identifiers.brand',
            weight: 0.35,
            state: okState,
            credit: 100,
            source: 'catalog',
            observedAt: c.updatedAt,
            detail: `Marca informada (${c.brand.trim()}).`,
        });
    } else if (noIdentifiers) {
        checks.push({
            id: 'identifiers.brand',
            weight: 0.35,
            state: 'not_applicable',
            credit: null,
            source: 'catalog',
            observedAt: c.updatedAt,
            detail: 'Marca dispensada por identifier_exists = false.',
            notApplicableCriterion: 'identifiers.brand',
        });
    } else {
        checks.push({
            id: 'identifiers.brand',
            weight: 0.35,
            state: 'invalid',
            credit: 0,
            source: 'catalog',
            observedAt: c.updatedAt,
            detail: 'Marca (brand) ausente.',
            lossReason: 'Marca (brand) ausente no catálogo.',
        });
    }

    // 2. GTIN (GS1 validated)
    const gtinValid = hasText(c.gtin) && isValidGtin(c.gtin);
    if (noIdentifiers) {
        checks.push({
            id: 'identifiers.gtin',
            weight: 0.4,
            state: 'not_applicable',
            credit: null,
            source: 'catalog',
            observedAt: c.updatedAt,
            detail: 'GTIN dispensado por identifier_exists = false.',
            notApplicableCriterion: 'identifiers.gtin',
        });
    } else if (gtinValid) {
        checks.push({
            id: 'identifiers.gtin',
            weight: 0.4,
            state: okState,
            credit: 100,
            source: 'catalog',
            observedAt: c.updatedAt,
            detail: 'GTIN válido (dígito verificador GS1 confirmado).',
        });
    } else if (hasText(c.gtin)) {
        checks.push({
            id: 'identifiers.gtin',
            weight: 0.4,
            state: 'invalid',
            credit: 0,
            source: 'catalog',
            observedAt: c.updatedAt,
            detail: 'GTIN informado é inválido (formato ou dígito verificador GS1 incorreto).',
            lossReason: 'GTIN inválido (falha na validação GS1).',
        });
    } else {
        checks.push({
            id: 'identifiers.gtin',
            weight: 0.4,
            state: 'invalid',
            credit: 0,
            source: 'catalog',
            observedAt: c.updatedAt,
            detail: 'GTIN ausente.',
            lossReason: 'GTIN ausente (e identifier_exists não está marcado como false).',
        });
    }

    // 3. MPN
    if (noIdentifiers) {
        checks.push({
            id: 'identifiers.mpn',
            weight: 0.25,
            state: 'not_applicable',
            credit: null,
            source: 'catalog',
            observedAt: c.updatedAt,
            detail: 'MPN dispensado por identifier_exists = false.',
            notApplicableCriterion: 'identifiers.mpn',
        });
    } else if (hasText(c.mpn)) {
        checks.push({
            id: 'identifiers.mpn',
            weight: 0.25,
            state: okState,
            credit: 100,
            source: 'catalog',
            observedAt: c.updatedAt,
            detail: 'MPN informado.',
        });
    } else if (gtinValid) {
        checks.push({
            id: 'identifiers.mpn',
            weight: 0.25,
            state: okState,
            credit: 70,
            source: 'catalog',
            observedAt: c.updatedAt,
            detail: 'MPN ausente, mas GTIN válido presente.',
            lossReason: 'MPN ausente (atenuado pela presença de GTIN válido).',
        });
    } else {
        checks.push({
            id: 'identifiers.mpn',
            weight: 0.25,
            state: 'invalid',
            credit: 0,
            source: 'catalog',
            observedAt: c.updatedAt,
            detail: 'MPN ausente sem GTIN válido.',
            lossReason: 'MPN ausente sem GTIN válido.',
        });
    }

    if (input.google?.issuesObserved && dimIssues.length > 0) {
        const gStale = isTimestampStale(input.google.observedAt, nowMs, GOOGLE_STALE_HOURS);
        checks.push(buildGoogleIssuesCheck('identifiers', dimIssues, input.google.observedAt, gStale, 0.25));
    }

    return checks;
}

function aggregateDimension(id: ScoreDimensionId, checks: CheckSpec[]): DimensionScore {
    const nominalWeight = TECHNICAL_WEIGHTS[id];
    const evidence: EvidenceItem[] = [];
    const lossReasons: string[] = [];
    const unknownFields: string[] = [];
    const notApplicableCriteria: string[] = [];

    let applicableWeightSum = 0;
    let evaluableWeightSum = 0;
    let weightedCreditSum = 0;

    for (const check of checks) {
        evidence.push({
            id: check.id,
            dimension: id,
            state: check.state,
            credit: check.credit,
            source: check.source,
            observedAt: check.observedAt,
            detail: check.detail,
        });

        if (check.state === 'not_applicable') {
            if (check.notApplicableCriterion) notApplicableCriteria.push(check.notApplicableCriterion);
            continue;
        }

        applicableWeightSum += check.weight;

        if (check.state === 'unknown' || check.credit === null) {
            if (check.unknownField) unknownFields.push(check.unknownField);
            continue;
        }

        const factor = check.state === 'stale' ? STALE_EVIDENCE_FACTOR : 1;
        const effW = check.weight * factor;
        evaluableWeightSum += effW;
        weightedCreditSum += check.credit * effW;

        if (check.lossReason) {
            lossReasons.push(check.lossReason);
        }
    }

    if (applicableWeightSum === 0) {
        return {
            id,
            weight: nominalWeight,
            effectiveWeight: 0,
            score: null,
            coverage: 0,
            status: 'not_applicable',
            evidence,
            lossReasons,
            unknownFields,
            notApplicableCriteria,
        };
    }

    const coverage = clamp(evaluableWeightSum / applicableWeightSum, 0, 1);
    const effectiveWeight = nominalWeight * coverage;

    if (evaluableWeightSum === 0) {
        return {
            id,
            weight: nominalWeight,
            effectiveWeight: 0,
            score: null,
            coverage: 0,
            status: 'unavailable',
            evidence,
            lossReasons,
            unknownFields,
            notApplicableCriteria,
        };
    }

    const score = roundScore(weightedCreditSum / evaluableWeightSum);
    const status: DimensionScoreStatus = coverage >= MIN_COVERAGE ? 'available' : 'provisional';

    return {
        id,
        weight: nominalWeight,
        effectiveWeight,
        score,
        coverage,
        status,
        evidence,
        lossReasons,
        unknownFields,
        notApplicableCriteria,
    };
}

export function calculateTechnicalHealth(
    input: ProductScoringInput,
    nowIso: string,
    recommendationKeys: string[] = []
): TechnicalHealthResult {
    const nowMs = parseIsoMs(nowIso);
    const issuesByDim = partitionGoogleIssues(input.google?.issues ?? []);

    const evaluators: Record<ScoreDimensionId, () => CheckSpec[]> = {
        google_status: () => evaluateGoogleStatus(input, issuesByDim.google_status, nowMs),
        commercial_attributes: () =>
            evaluateCommercialAttributes(input, issuesByDim.commercial_attributes, nowMs),
        logistics: () => evaluateLogistics(input, issuesByDim.logistics, nowMs),
        price_availability: () => evaluatePriceAvailability(input, issuesByDim.price_availability, nowMs),
        seo_schema: () => evaluateSeoSchema(input, issuesByDim.seo_schema, nowMs),
        identifiers: () => evaluateIdentifiers(input, issuesByDim.identifiers, nowMs),
    };

    const dimensions: DimensionScore[] = [];
    const evidence: EvidenceItem[] = [];
    const lossReasons: string[] = [];
    const unknownFields: string[] = [];
    const notApplicableCriteria: string[] = [];

    let applicableNominalWeight = 0;
    let totalEffectiveWeight = 0;
    let weightedScoreSum = 0;

    for (const dimId of DIMENSION_ORDER) {
        const dim = aggregateDimension(dimId, evaluators[dimId]());
        dimensions.push(dim);
        evidence.push(...dim.evidence);
        lossReasons.push(...dim.lossReasons);
        unknownFields.push(...dim.unknownFields);
        notApplicableCriteria.push(...dim.notApplicableCriteria);

        if (dim.status !== 'not_applicable') {
            applicableNominalWeight += dim.weight;
        }
        if (dim.score !== null && dim.effectiveWeight > 0) {
            totalEffectiveWeight += dim.effectiveWeight;
            weightedScoreSum += dim.score * dim.effectiveWeight;
        }
    }

    const coverage =
        applicableNominalWeight > 0 ? clamp(totalEffectiveWeight / applicableNominalWeight, 0, 1) : 0;

    let status: TechnicalScoreStatus;
    let score: number | null;

    if (totalEffectiveWeight === 0 || coverage < PROVISIONAL_FLOOR) {
        status = 'unavailable';
        score = null;
    } else if (coverage < MIN_COVERAGE) {
        status = 'provisional';
        score = roundScore(weightedScoreSum / totalEffectiveWeight);
    } else {
        status = 'available';
        score = roundScore(weightedScoreSum / totalEffectiveWeight);
    }

    return {
        formulaVersion: TECHNICAL_FORMULA_VERSION,
        calculatedAt: nowIso,
        status,
        score,
        coverage,
        dimensions,
        evidence,
        lossReasons,
        unknownFields,
        notApplicableCriteria,
        recommendationKeys: [...recommendationKeys],
    };
}
