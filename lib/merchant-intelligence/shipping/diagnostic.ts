/**
 * Merchant 3.0 Beta — Agente 3 (Shipping Intelligence): Diagnóstico logístico por produto.
 * Puro, determinístico, sem I/O, compatível com Cloudflare Workers.
 *
 * Regras inegociáveis:
 * - Nunca inventa peso, dimensões, preço ou prazo.
 * - Separa campos ausentes (missingFields) de campos inválidos (invalidFields).
 * - Separa estritamente tempo de produção/manuseio (handling) de trânsito (transit).
 * - Nunca confunde frete manual com frete grátis.
 * - Nunca promove fallback estimado a cotação oficial.
 */
import type {
    RegionalPolicyDiagnostic,
    ShippingDeadlineOrigin,
    ShippingDiagnostic,
    ShippingFlagSource,
} from '../types.ts';
import type {
    ProductShippingInput,
    ShippingDiagnosticDetailed,
    ShippingMode,
    ShippingPolicyInput,
    ShippingPolicyLookup,
    ShippingPolicyRegionalRateInput,
} from './types.ts';

const VALID_SHIPPING_MODES: ReadonlySet<ShippingMode> = new Set([
    'manual',
    'fixed',
    'free',
    'calculated',
]);

type ParsedField<T> =
    | { state: 'missing'; value: null }
    | { state: 'invalid'; value: null }
    | { state: 'valid'; value: T };

function isBlank(raw: unknown): boolean {
    return raw === null || raw === undefined || (typeof raw === 'string' && raw.trim() === '');
}

function parseRawNumber(raw: unknown): number | null {
    if (typeof raw === 'number') return raw;
    if (typeof raw === 'string') {
        const normalized = raw.trim().replace(',', '.');
        if (!normalized) return null;
        return Number(normalized);
    }
    return Number.NaN;
}

function parsePositiveNumber(raw: number | string | null | undefined): ParsedField<number> {
    if (isBlank(raw)) return { state: 'missing', value: null };
    const n = parseRawNumber(raw);
    if (n === null || !Number.isFinite(n) || n <= 0) {
        return { state: 'invalid', value: null };
    }
    return { state: 'valid', value: n };
}

function parseNonNegativeNumber(raw: number | string | null | undefined): ParsedField<number> {
    if (isBlank(raw)) return { state: 'missing', value: null };
    const n = parseRawNumber(raw);
    if (n === null || !Number.isFinite(n) || n < 0) {
        return { state: 'invalid', value: null };
    }
    return { state: 'valid', value: n };
}

function parseNonNegativeInteger(raw: number | string | null | undefined): ParsedField<number> {
    if (isBlank(raw)) return { state: 'missing', value: null };
    const n = parseRawNumber(raw);
    if (n === null || !Number.isFinite(n) || n < 0 || !Number.isInteger(n)) {
        return { state: 'invalid', value: null };
    }
    return { state: 'valid', value: n };
}

function parseShippingMode(raw: string | null | undefined): ParsedField<ShippingMode> {
    if (isBlank(raw)) return { state: 'missing', value: null };
    const normalized = String(raw).trim().toLowerCase();
    if (VALID_SHIPPING_MODES.has(normalized as ShippingMode)) {
        return { state: 'valid', value: normalized as ShippingMode };
    }
    return { state: 'invalid', value: null };
}

function lookupFromCollection(
    collection: Map<string, ShippingPolicyInput> | Record<string, ShippingPolicyInput> | undefined,
    key: string,
    caseInsensitive: boolean
): ShippingPolicyInput | null {
    if (!collection) return null;
    if (collection instanceof Map) {
        const exact = collection.get(key);
        if (exact) return exact;
        if (caseInsensitive) {
            const lower = key.toLowerCase();
            for (const [k, v] of collection.entries()) {
                if (k.trim().toLowerCase() === lower) return v;
            }
        }
        return null;
    }
    const exact = collection[key];
    if (exact) return exact;
    if (caseInsensitive) {
        const lower = key.toLowerCase();
        for (const [k, v] of Object.entries(collection)) {
            if (k.trim().toLowerCase() === lower) return v;
        }
    }
    return null;
}

function resolvePolicy(
    product: ProductShippingInput,
    policies: ShippingPolicyLookup
): {
    policy: ShippingPolicyInput | null;
    policyId: string | null;
    policyLabel: string | null;
    policyResolved: boolean;
    policyIssue: 'not_found' | 'inactive' | null;
} {
    const requestedId = product.shipping_policy_id?.trim() || null;
    const requestedLabel = product.shipping_label?.trim() || null;

    if (!requestedId && !requestedLabel) {
        return {
            policy: null,
            policyId: null,
            policyLabel: null,
            policyResolved: false,
            policyIssue: null,
        };
    }

    let found: ShippingPolicyInput | null = null;

    if (Array.isArray(policies)) {
        if (requestedId) {
            found = policies.find((p) => p.id === requestedId) ?? null;
        }
        if (!found && requestedLabel) {
            const lower = requestedLabel.toLowerCase();
            found =
                policies.find((p) => p.shipping_label === requestedLabel) ??
                policies.find((p) => p.shipping_label.trim().toLowerCase() === lower) ??
                null;
        }
    } else if (policies) {
        if (requestedId) {
            found = lookupFromCollection(policies.byId, requestedId, false);
        }
        if (!found && requestedLabel) {
            found = lookupFromCollection(policies.byLabel, requestedLabel, true);
        }
    }

    if (!found) {
        return {
            policy: null,
            policyId: requestedId,
            policyLabel: requestedLabel,
            policyResolved: false,
            policyIssue: 'not_found',
        };
    }

    const resolvedLabel = found.shipping_label?.trim() || requestedLabel;
    if (found.active === false) {
        return {
            policy: found,
            policyId: found.id,
            policyLabel: resolvedLabel,
            policyResolved: false,
            policyIssue: 'inactive',
        };
    }

    return {
        policy: found,
        policyId: found.id,
        policyLabel: resolvedLabel,
        policyResolved: true,
        policyIssue: null,
    };
}

function evaluateRegionalRates(
    regionalRates: ShippingPolicyRegionalRateInput[] | null | undefined,
    policyActive: boolean
): RegionalPolicyDiagnostic[] {
    if (!Array.isArray(regionalRates) || regionalRates.length === 0) {
        return [];
    }

    return regionalRates.map((entry) => {
        const region = typeof entry.region === 'string' ? entry.region.trim() : '';
        const rateParsed = parseNonNegativeNumber(entry.rate);
        const minParsed = parseNonNegativeInteger(entry.min_transit_time);
        const maxParsed = parseNonNegativeInteger(entry.max_transit_time);

        const issues: string[] = [];
        if (!policyActive) issues.push('Política de frete inativa');
        if (!region) issues.push('Região ausente');
        if (rateParsed.state !== 'valid') issues.push('Taxa regional ausente ou inválida');
        if (minParsed.state === 'invalid') issues.push('Prazo mínimo regional inválido');
        if (maxParsed.state === 'invalid') issues.push('Prazo máximo regional inválido');

        let minDays = minParsed.value;
        let maxDays = maxParsed.value;
        if (minDays !== null && maxDays !== null && minDays > maxDays) {
            issues.push('Faixa de prazo regional invertida (min > max)');
            minDays = null;
            maxDays = null;
        }

        const baseNote = typeof entry.notes === 'string' && entry.notes.trim() ? entry.notes.trim() : null;
        const combinedNotes =
            issues.length > 0
                ? [baseNote, issues.join('; ')].filter(Boolean).join(' | ')
                : baseNote;

        return {
            region: region || 'desconhecida',
            rate: rateParsed.value,
            minDays,
            maxDays,
            valid: issues.length === 0,
            notes: combinedNotes,
        };
    });
}

function pushUnique(target: string[], item: string): void {
    if (!target.includes(item)) target.push(item);
}

export function diagnoseProductShipping(
    product: ProductShippingInput,
    policies: ShippingPolicyLookup,
    options?: {
        nowIso?: string;
        providerStatus?: ShippingDiagnostic['providerStatus'];
        quoteFallbackInUse?: boolean;
    }
): ShippingDiagnosticDetailed {
    const calculatedAt = options?.nowIso ?? new Date().toISOString();
    const providerStatus = options?.providerStatus ?? 'unknown';
    const quoteFallbackInUse = Boolean(options?.quoteFallbackInUse);

    const missingFields: string[] = [];
    const invalidFields: string[] = [];
    const notes: string[] = [];
    const warnings: string[] = [];

    // 1. Peso e dimensões reais (nunca inventar)
    const weightParsed = parsePositiveNumber(product.weight);
    if (weightParsed.state === 'missing') pushUnique(missingFields, 'weight');
    if (weightParsed.state === 'invalid') pushUnique(invalidFields, 'weight');

    const lengthParsed = parsePositiveNumber(product.shipping_length);
    if (lengthParsed.state === 'missing') pushUnique(missingFields, 'shipping_length');
    if (lengthParsed.state === 'invalid') pushUnique(invalidFields, 'shipping_length');

    const widthParsed = parsePositiveNumber(product.shipping_width);
    if (widthParsed.state === 'missing') pushUnique(missingFields, 'shipping_width');
    if (widthParsed.state === 'invalid') pushUnique(invalidFields, 'shipping_width');

    const heightParsed = parsePositiveNumber(product.shipping_height);
    if (heightParsed.state === 'missing') pushUnique(missingFields, 'shipping_height');
    if (heightParsed.state === 'invalid') pushUnique(invalidFields, 'shipping_height');

    const weightKg = weightParsed.value;
    const dimensionsCm = {
        length: lengthParsed.value,
        width: widthParsed.value,
        height: heightParsed.value,
    };

    const hasRealPackage =
        weightKg !== null &&
        dimensionsCm.length !== null &&
        dimensionsCm.width !== null &&
        dimensionsCm.height !== null;

    // 2. Tempo de produção/manuseio (estritamente separado de trânsito)
    const minHandlingParsed = parseNonNegativeInteger(product.min_handling_time);
    const maxHandlingParsed = parseNonNegativeInteger(product.max_handling_time);
    if (minHandlingParsed.state === 'invalid') pushUnique(invalidFields, 'min_handling_time');
    if (maxHandlingParsed.state === 'invalid') pushUnique(invalidFields, 'max_handling_time');

    let handlingMin = minHandlingParsed.value;
    let handlingMax = maxHandlingParsed.value;
    if (handlingMin !== null && handlingMax !== null && handlingMin > handlingMax) {
        pushUnique(invalidFields, 'handling_time_range');
        warnings.push('Prazo de produção/manuseio invertido (min_handling_time > max_handling_time).');
        handlingMin = null;
        handlingMax = null;
    }

    // 3. Resolução de política de frete e cobertura regional
    const policyRes = resolvePolicy(product, policies);
    const activePolicy = policyRes.policyResolved ? policyRes.policy : null;

    if (policyRes.policyIssue === 'not_found') {
        warnings.push(
            `Política de frete referenciada (${policyRes.policyId ?? policyRes.policyLabel}) não foi encontrada.`
        );
    } else if (policyRes.policyIssue === 'inactive') {
        warnings.push(
            `Política de frete "${policyRes.policyLabel ?? policyRes.policyId}" está inativa e não pode ser aplicada.`
        );
    }

    const regionalCoverage = policyRes.policy
        ? evaluateRegionalRates(policyRes.policy.regional_rates, policyRes.policyResolved)
        : [];

    if (regionalCoverage.some((r) => !r.valid)) {
        warnings.push('Política possui faixas regionais com configuração incompleta ou inválida.');
    }

    // 4. Resolução do modo de frete (nunca inventado)
    const productModeParsed = parseShippingMode(product.shipping_mode);
    if (productModeParsed.state === 'invalid') {
        pushUnique(invalidFields, 'shipping_mode');
        warnings.push(`Modo de frete inválido no produto: "${String(product.shipping_mode)}".`);
    }

    let resolvedMode: ShippingMode | null = null;
    let modeOrigin: ShippingDiagnosticDetailed['modeOrigin'] = 'none';

    if (productModeParsed.state === 'valid') {
        resolvedMode = productModeParsed.value;
        modeOrigin = 'product';
    } else if (activePolicy) {
        const policyModeParsed = parseShippingMode(activePolicy.shipping_mode);
        if (policyModeParsed.state === 'valid') {
            resolvedMode = policyModeParsed.value;
            modeOrigin = 'policy';
        } else if (policyModeParsed.state === 'invalid') {
            pushUnique(invalidFields, 'policy.shipping_mode');
            warnings.push(`Modo de frete inválido na política: "${String(activePolicy.shipping_mode)}".`);
        }
    }

    if (resolvedMode === null && productModeParsed.state === 'missing') {
        pushUnique(missingFields, 'shipping_mode');
    }

    // 5. Taxa efetiva e flags (manual != free, fallback != oficial)
    const productRateParsed = parseNonNegativeNumber(product.shipping_rate);
    if (productRateParsed.state === 'invalid') {
        pushUnique(invalidFields, 'shipping_rate');
        warnings.push('Taxa de frete do produto (shipping_rate) é inválida.');
    }

    const policyRateParsed = activePolicy
        ? parseNonNegativeNumber(activePolicy.default_rate)
        : ({ state: 'missing', value: null } as const);
    if (policyRateParsed.state === 'invalid') {
        pushUnique(invalidFields, 'policy.default_rate');
        warnings.push('Taxa padrão da política de frete (default_rate) é inválida.');
    }

    let isManual = false;
    let isFree = false;
    let isCalculated = false;
    let isFallback = false;
    let effectiveRate: number | null = null;
    let rateOrigin: ShippingFlagSource = 'unknown';

    if (resolvedMode === 'manual') {
        isManual = true;
        isFree = false;
        isCalculated = false;
        isFallback = false;
        effectiveRate = null;
        rateOrigin = 'manual_policy';
        notes.push('Frete manual/combinado não equivale a frete grátis.');
    } else if (resolvedMode === 'free') {
        isManual = false;
        isFree = true;
        isCalculated = false;
        isFallback = false;
        effectiveRate = 0;
        rateOrigin = 'free_policy';
    } else if (resolvedMode === 'fixed') {
        isManual = false;
        isCalculated = false;
        isFallback = false;
        effectiveRate = productRateParsed.value ?? policyRateParsed.value;
        if (effectiveRate === null) {
            isFree = false;
            rateOrigin = 'unknown';
            if (productRateParsed.state === 'missing' && policyRateParsed.state === 'missing') {
                pushUnique(missingFields, 'shipping_rate');
            }
            warnings.push('Modo de frete fixo sem taxa válida definida no produto ou política.');
        } else if (effectiveRate === 0) {
            isFree = true;
            rateOrigin = 'fixed_policy';
            notes.push('Frete fixo verificado com taxa explícita R$ 0,00 (grátis).');
        } else {
            isFree = false;
            rateOrigin = 'fixed_policy';
        }
    } else if (resolvedMode === 'calculated') {
        isManual = false;
        isFree = false;
        isCalculated = true;
        effectiveRate = null;
        if (quoteFallbackInUse) {
            isFallback = true;
            rateOrigin = 'estimated_fallback';
            warnings.push('Cotação em fallback estimado; não representa cotação oficial de transportadora.');
        } else {
            isFallback = false;
            rateOrigin = 'calculated_provider';
        }
    } else {
        isFallback = quoteFallbackInUse;
        rateOrigin = quoteFallbackInUse ? 'estimated_fallback' : 'unknown';
    }

    // 6. Prazo de trânsito (estritamente separado de handling)
    const prodMinTransit = parseNonNegativeInteger(product.min_transit_time);
    const prodMaxTransit = parseNonNegativeInteger(product.max_transit_time);
    if (prodMinTransit.state === 'invalid') pushUnique(invalidFields, 'min_transit_time');
    if (prodMaxTransit.state === 'invalid') pushUnique(invalidFields, 'max_transit_time');

    let prodTransitMin = prodMinTransit.value;
    let prodTransitMax = prodMaxTransit.value;
    if (prodTransitMin !== null && prodTransitMax !== null && prodTransitMin > prodTransitMax) {
        pushUnique(invalidFields, 'transit_time_range');
        warnings.push('Prazo de trânsito do produto invertido (min_transit_time > max_transit_time).');
        prodTransitMin = null;
        prodTransitMax = null;
    }

    let transitTime: ShippingDiagnosticDetailed['transitTime'] = {
        minDays: null,
        maxDays: null,
        origin: 'none',
    };

    if (prodTransitMin !== null || prodTransitMax !== null) {
        transitTime = {
            minDays: prodTransitMin,
            maxDays: prodTransitMax,
            origin: 'product',
        };
    } else if (activePolicy) {
        const polMinTransit = parseNonNegativeInteger(activePolicy.default_min_transit_time);
        const polMaxTransit = parseNonNegativeInteger(activePolicy.default_max_transit_time);
        if (polMinTransit.state === 'invalid') pushUnique(invalidFields, 'policy.default_min_transit_time');
        if (polMaxTransit.state === 'invalid') pushUnique(invalidFields, 'policy.default_max_transit_time');

        let polMin = polMinTransit.value;
        let polMax = polMaxTransit.value;
        if (polMin !== null && polMax !== null && polMin > polMax) {
            pushUnique(invalidFields, 'policy.transit_time_range');
            warnings.push('Prazo de trânsito padrão da política invertido (min > max).');
            polMin = null;
            polMax = null;
        }

        if (polMin !== null || polMax !== null) {
            transitTime = { minDays: polMin, maxDays: polMax, origin: 'policy' };
        } else {
            const validRegionals = regionalCoverage.filter(
                (r) => r.valid && (r.minDays !== null || r.maxDays !== null)
            );
            if (validRegionals.length > 0) {
                const mins = validRegionals
                    .map((r) => r.minDays)
                    .filter((v): v is number => v !== null);
                const maxs = validRegionals
                    .map((r) => r.maxDays)
                    .filter((v): v is number => v !== null);
                transitTime = {
                    minDays: mins.length > 0 ? Math.min(...mins) : null,
                    maxDays: maxs.length > 0 ? Math.max(...maxs) : null,
                    origin: 'regional_policy',
                };
            }
        }
    }

    let deadlineOrigin: ShippingDeadlineOrigin = 'none';
    if (resolvedMode === 'calculated') {
        if (quoteFallbackInUse) {
            deadlineOrigin = 'estimated_fallback';
        } else if (transitTime.origin !== 'none') {
            deadlineOrigin = transitTime.origin;
        } else {
            deadlineOrigin = 'provider';
        }
    } else if (transitTime.origin !== 'none') {
        deadlineOrigin = transitTime.origin;
    } else if (quoteFallbackInUse) {
        deadlineOrigin = 'estimated_fallback';
    }

    // 7. Confiabilidade de pacote/cotação
    const checkoutWouldInventPackage = resolvedMode === 'calculated' && !hasRealPackage;
    if (checkoutWouldInventPackage) {
        warnings.push(
            'Pacote real incompleto para frete calculado: o checkout atual (lib/shipping.ts) estimaria peso/dimensões.'
        );
    }

    let quoteReliability: ShippingDiagnosticDetailed['quoteReliability'];
    if (resolvedMode === 'calculated') {
        quoteReliability = hasRealPackage && !quoteFallbackInUse ? 'official_possible' : 'estimated_inputs';
    } else if (resolvedMode === 'manual' || resolvedMode === 'fixed' || resolvedMode === 'free') {
        quoteReliability = 'not_applicable';
    } else {
        quoteReliability = 'unknown';
    }

    return {
        productId: product.id,
        weightKg,
        dimensionsCm,
        missingFields,
        invalidFields,
        handlingTimeDays: {
            min: handlingMin,
            max: handlingMax,
        },
        policyLabel: policyRes.policyLabel,
        isManual,
        isFree,
        isCalculated,
        isFallback,
        rateOrigin,
        deadlineOrigin,
        regionalCoverage,
        providerStatus,
        notes,
        resolvedMode,
        modeOrigin,
        policyId: policyRes.policyId,
        policyResolved: policyRes.policyResolved,
        policyIssue: policyRes.policyIssue,
        effectiveRate,
        transitTime,
        productionTimeSeparatedFromTransit: true,
        hasRealPackage,
        checkoutWouldInventPackage,
        quoteReliability,
        warnings,
        calculatedAt,
    };
}
