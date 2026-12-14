import {
    isMaskName,
    normalizeShippingCountry,
    parseShippingOptionPrice,
    type ShippingQuoteOption,
} from '../shipping-rates.ts';
import type { CheckoutItem } from '../checkout-pricing.ts';
import {
    resolvePackage,
    type LogisticsEvidence,
} from '../merchant-rc/logistics-evidence.ts';

export const DEFAULT_ONLINE_ORIGIN_CEP = '18207185';

export const CORREIOS_SINGLE_VOLUME_LIMITS = {
    minWeightKg: 0.01,
    maxWeightKg: 30,
    minLengthCm: 16,
    maxLengthCm: 100,
    minWidthCm: 11,
    maxWidthCm: 100,
    minHeightCm: 2,
    maxHeightCm: 100,
    minDimensionSumCm: 29,
    maxDimensionSumCm: 200,
} as const;

export type NationalServiceCode = '1' | '2';

export type ApprovedLogisticsMap = Record<string, LogisticsEvidence[]>;

export interface ProductShippingDimensionsInput {
    id: number;
    nome?: string | null;
    weight?: number | null;
    shipping_length?: number | null;
    shipping_width?: number | null;
    shipping_height?: number | null;
    shipping_mode?: string | null;
    shipping_rate?: number | null;
    peso?: number | null;
    largura?: number | null;
    altura?: number | null;
    comprimento?: number | null;
}

export interface ValidatedCombinationBoxInput {
    weightKg: number;
    lengthCm: number;
    widthCm: number;
    heightCm: number;
    provenance?: string[];
}

export interface ValidatedDeliveryAddress {
    pais: 'BR';
    cep: string;
    rua: string;
    numero: string;
    complemento: string;
    bairro: string;
    cidade: string;
    estado: string;
}

export interface QuotedPackageItemBreakdown {
    produto_id: number;
    nome: string;
    quantidade: number;
    weight_kg: number;
    length_cm: number;
    width_cm: number;
    height_cm: number;
}

export interface QuotedPackageData {
    origin_cep: string;
    weight_kg: number;
    length_cm: number;
    width_cm: number;
    height_cm: number;
    dimension_sum_cm: number;
    total_units: number;
    packing_strategy: 'single_unit_approved_box' | 'validated_combination_box';
    evidence_provenance?: string[];
    items: QuotedPackageItemBreakdown[];
}

export interface ValidatedCarrierOption {
    id: number;
    serviceCode: NationalServiceCode;
    carrier: 'Correios';
    name: string;
    priceCents: number;
    priceReais: number;
    deliveryTimeDays: number;
    fingerprint: string;
}

export interface ValidatedOnlineShipping {
    carrier: 'Correios';
    serviceCode: NationalServiceCode;
    serviceName: string;
    priceCents: number;
    priceReais: number;
    deliveryTimeDays: number;
    tariffSource: 'superfrete';
    fingerprint: string;
    quotedPackage: QuotedPackageData;
}

export type ShippingFallbackReason =
    | 'address_incomplete'
    | 'international_shipping_whatsapp'
    | 'shipping_required'
    | 'shipping_mode_manual'
    | 'unapproved_package_measurement'
    | 'unvalidated_combination_box'
    | 'package_dimensions_unverified'
    | 'package_out_of_limits'
    | 'mixed_origin_whatsapp'
    | 'logistics_evidence_unavailable'
    | 'carrier_unavailable';

export interface BlockedProductShippingInfo {
    produto_id: number;
    nome: string;
    reasons: string[];
    blockCategory?:
        | 'shipping_mode_manual'
        | 'unapproved_package_measurement'
        | 'package_out_of_limits';
    registered: {
        weight: number | null;
        shipping_length: number | null;
        shipping_width: number | null;
        shipping_height: number | null;
        shipping_mode: string | null;
    };
}

export interface EvaluatedShippingTotals {
    expectedCardTotalCents: number;
    expectedPixTotalCents: number;
    fallbackToWhatsApp?: boolean;
    message?: string;
}

export type OnlineShippingValidationResult =
    | {
          ok: true;
          address: ValidatedDeliveryAddress;
          shipping: ValidatedOnlineShipping;
          availableOptions: ValidatedCarrierOption[];
      }
    | {
          ok: false;
          kind: 'fallback_whatsapp';
          httpStatus: 400 | 422 | 503;
          fallbackToWhatsApp: true;
          reason: ShippingFallbackReason;
          message: string;
          blockedProducts?: BlockedProductShippingInfo[];
      }
    | {
          ok: false;
          kind: 'reconfirmation_required';
          httpStatus: 409;
          reconfirmationRequired: true;
          reason: 'shipping_or_total_changed';
          message: string;
          updatedShipping: ValidatedCarrierOption;
          availableOptions: ValidatedCarrierOption[];
          expectedCardTotalCents: number | null;
          expectedPixTotalCents: number | null;
      };

export type LiveSuperFreteQuoteFetcher = (params: {
    originCep: string;
    destinationCep: string;
    pkg: QuotedPackageData;
}) => Promise<ShippingQuoteOption[]>;

function isPlaceholderDimensions(
    weight: number,
    length: number,
    width: number,
    height: number
): boolean {
    return (
        Math.abs(weight - 0.3) < 1e-6 &&
        Math.abs(length - 16) < 1e-6 &&
        Math.abs(width - 11) < 1e-6 &&
        Math.abs(height - 2) < 1e-6
    );
}

function toFinitePositiveOrNull(value: unknown): number | null {
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed <= 0) return null;
    return parsed;
}

function checkCorreiosBoxLimits(dims: {
    weightKg: number;
    lengthCm: number;
    widthCm: number;
    heightCm: number;
}): string[] {
    const reasons: string[] = [];
    const lCeil = Math.ceil(dims.lengthCm);
    const wCeil = Math.ceil(dims.widthCm);
    const hCeil = Math.ceil(dims.heightCm);
    const sumCm = lCeil + wCeil + hCeil;

    if (
        !Number.isFinite(dims.weightKg) ||
        dims.weightKg < CORREIOS_SINGLE_VOLUME_LIMITS.minWeightKg ||
        dims.weightKg > CORREIOS_SINGLE_VOLUME_LIMITS.maxWeightKg
    ) {
        reasons.push(`Peso fora da faixa dos Correios (0.01-30 kg): ${dims.weightKg} kg`);
    }
    if (
        lCeil < CORREIOS_SINGLE_VOLUME_LIMITS.minLengthCm ||
        lCeil > CORREIOS_SINGLE_VOLUME_LIMITS.maxLengthCm
    ) {
        reasons.push(`Comprimento fora da faixa dos Correios (16-100 cm): ${dims.lengthCm} cm`);
    }
    if (
        wCeil < CORREIOS_SINGLE_VOLUME_LIMITS.minWidthCm ||
        wCeil > CORREIOS_SINGLE_VOLUME_LIMITS.maxWidthCm
    ) {
        reasons.push(`Largura fora da faixa dos Correios (11-100 cm): ${dims.widthCm} cm`);
    }
    if (
        hCeil < CORREIOS_SINGLE_VOLUME_LIMITS.minHeightCm ||
        hCeil > CORREIOS_SINGLE_VOLUME_LIMITS.maxHeightCm
    ) {
        reasons.push(`Altura fora da faixa dos Correios (2-100 cm): ${dims.heightCm} cm`);
    }
    if (
        sumCm < CORREIOS_SINGLE_VOLUME_LIMITS.minDimensionSumCm ||
        sumCm > CORREIOS_SINGLE_VOLUME_LIMITS.maxDimensionSumCm
    ) {
        reasons.push(`Soma das dimensões fora da faixa dos Correios (29-200 cm): ${sumCm} cm`);
    }

    return reasons;
}

export function normalizeCepDigits(raw: unknown): string {
    if (typeof raw !== 'string') return '';
    return raw.replace(/\D/g, '');
}

export function validateOnlineDeliveryAddress(
    rawEndereco: Record<string, unknown> | null | undefined
):
    | { ok: true; address: ValidatedDeliveryAddress }
    | {
          ok: false;
          kind: 'fallback_whatsapp';
          httpStatus: 400 | 422;
          fallbackToWhatsApp: true;
          reason: 'address_incomplete' | 'international_shipping_whatsapp';
          message: string;
      } {
    if (!rawEndereco || typeof rawEndereco !== 'object' || Array.isArray(rawEndereco)) {
        return {
            ok: false,
            kind: 'fallback_whatsapp',
            httpStatus: 400,
            fallbackToWhatsApp: true,
            reason: 'address_incomplete',
            message:
                'Informe um endereço nacional completo com CEP, rua, número, bairro, cidade e UF ou conclua seu pedido pelo WhatsApp.',
        };
    }

    let country = 'BR';
    if (rawEndereco.pais != null && String(rawEndereco.pais).trim() !== '') {
        try {
            country = normalizeShippingCountry(rawEndereco.pais);
        } catch {
            return {
                ok: false,
                kind: 'fallback_whatsapp',
                httpStatus: 422,
                fallbackToWhatsApp: true,
                reason: 'international_shipping_whatsapp',
                message:
                    'Envios internacionais precisam de confirmação manual de frete pelo WhatsApp.',
            };
        }
    }

    if (country !== 'BR') {
        return {
            ok: false,
            kind: 'fallback_whatsapp',
            httpStatus: 422,
            fallbackToWhatsApp: true,
            reason: 'international_shipping_whatsapp',
            message:
                'O pagamento online atende apenas envios nacionais via PAC ou SEDEX. Conclua envios internacionais pelo WhatsApp.',
        };
    }

    const cep = normalizeCepDigits(rawEndereco.cep);
    const rua = typeof rawEndereco.rua === 'string' ? rawEndereco.rua.trim() : '';
    const numero = typeof rawEndereco.numero === 'string' ? rawEndereco.numero.trim() : '';
    const complemento =
        typeof rawEndereco.complemento === 'string' ? rawEndereco.complemento.trim() : '';
    const bairro = typeof rawEndereco.bairro === 'string' ? rawEndereco.bairro.trim() : '';
    const cidade = typeof rawEndereco.cidade === 'string' ? rawEndereco.cidade.trim() : '';
    const estado =
        typeof rawEndereco.estado === 'string' ? rawEndereco.estado.trim().toUpperCase() : '';

    const missingFields: string[] = [];
    if (cep.length !== 8) missingFields.push('CEP válido de 8 dígitos');
    if (rua.length < 2) missingFields.push('rua/avenida');
    if (numero.length < 1) missingFields.push('número');
    if (bairro.length < 2) missingFields.push('bairro');
    if (cidade.length < 2) missingFields.push('cidade');
    if (!/^[A-Z]{2}$/.test(estado)) missingFields.push('UF');

    if (missingFields.length > 0) {
        return {
            ok: false,
            kind: 'fallback_whatsapp',
            httpStatus: 400,
            fallbackToWhatsApp: true,
            reason: 'address_incomplete',
            message: `Endereço de entrega incompleto para cobrança online (${missingFields.join(', ')}). Preencha os dados ou finalize pelo WhatsApp.`,
        };
    }

    return {
        ok: true,
        address: {
            pais: 'BR',
            cep,
            rua,
            numero,
            complemento,
            bairro,
            cidade,
            estado,
        },
    };
}

export function parseRequestedNationalService(params: {
    serviceId?: unknown;
    serviceName?: unknown;
}):
    | { ok: true; serviceCode: NationalServiceCode }
    | {
          ok: false;
          kind: 'fallback_whatsapp';
          httpStatus: 400;
          fallbackToWhatsApp: true;
          reason: 'shipping_required';
          message: string;
      } {
    const rawName = typeof params.serviceName === 'string' ? params.serviceName.trim() : '';
    const rawId =
        params.serviceId !== undefined &&
        params.serviceId !== null &&
        String(params.serviceId).trim() !== ''
            ? String(params.serviceId).trim()
            : '';

    const reject = (message: string) => ({
        ok: false as const,
        kind: 'fallback_whatsapp' as const,
        httpStatus: 400 as const,
        fallbackToWhatsApp: true as const,
        reason: 'shipping_required' as const,
        message,
    });

    if (rawName) {
        const upper = rawName.toUpperCase();
        if (/^PAC\b/.test(upper)) {
            if (rawId && rawId !== '1') {
                return reject(
                    'Serviço de frete inconsistente. Recalcule o frete PAC/SEDEX ou finalize pelo WhatsApp.'
                );
            }
            return { ok: true, serviceCode: '1' };
        }
        if (/^SEDEX\b/.test(upper)) {
            if (rawId && rawId !== '2') {
                return reject(
                    'Serviço de frete inconsistente. Recalcule o frete PAC/SEDEX ou finalize pelo WhatsApp.'
                );
            }
            return { ok: true, serviceCode: '2' };
        }
        return reject(
            'O pagamento online aceita apenas envio nacional PAC ou SEDEX validado. Conclua outras modalidades pelo WhatsApp.'
        );
    }

    if (rawId === '1') return { ok: true, serviceCode: '1' };
    if (rawId === '2') return { ok: true, serviceCode: '2' };

    return reject(
        'Calcule e selecione uma opção de frete nacional (PAC ou SEDEX) para pagar online, ou finalize pelo WhatsApp.'
    );
}

export function validateProductLogistics(
    product: ProductShippingDimensionsInput,
    approvedEvidence?: readonly LogisticsEvidence[] | null
): {
    eligible: boolean;
    blockCategory:
        | 'shipping_mode_manual'
        | 'unapproved_package_measurement'
        | 'package_out_of_limits'
        | null;
    reasons: string[];
    governanceNotes: string[];
    provenance: string[];
    dimensions: {
        weightKg: number;
        lengthCm: number;
        widthCm: number;
        heightCm: number;
    } | null;
} {
    const reasons: string[] = [];
    const governanceNotes: string[] = [];

    const normalizedMode =
        typeof product.shipping_mode === 'string'
            ? product.shipping_mode.trim().toLowerCase()
            : '';
    const isCalculatedMode = normalizedMode === 'calculated';
    if (!isCalculatedMode) {
        reasons.push(
            normalizedMode
                ? `Modalidade de frete não automática (shipping_mode=${normalizedMode})`
                : 'Modalidade de frete ausente (exige shipping_mode=calculated)'
        );
    }

    // Medidas positivas no cadastro de produtos nunca aprovam sozinhas: exige evidência física aprovada.
    const approvedPkg = resolvePackage([...(approvedEvidence ?? [])], true);
    if (!approvedPkg) {
        reasons.push(
            'Pacote sem medição física aprovada em merchant_rc_logistics_evidence'
        );
    }

    const catalogWeight = toFinitePositiveOrNull(product.weight);
    const catalogWidth = toFinitePositiveOrNull(product.shipping_width);
    const legacyWidth = toFinitePositiveOrNull(product.largura);
    const legacyWeight = toFinitePositiveOrNull(product.peso);
    if (
        legacyWidth !== null &&
        catalogWidth !== null &&
        Math.abs(legacyWidth - catalogWidth) > 0.01
    ) {
        governanceNotes.push(
            `largura legada (${legacyWidth} cm) diverge de shipping_width (${catalogWidth} cm)`
        );
    }
    if (
        legacyWeight !== null &&
        catalogWeight !== null &&
        Math.abs(legacyWeight - catalogWeight) > 0.01
    ) {
        governanceNotes.push(
            `peso legado (${legacyWeight} kg) diverge de weight (${catalogWeight} kg)`
        );
    }

    let limitReasons: string[] = [];
    if (approvedPkg) {
        limitReasons = checkCorreiosBoxLimits(approvedPkg);
        reasons.push(...limitReasons);
    }

    if (reasons.length > 0 || !approvedPkg) {
        const blockCategory = !isCalculatedMode
            ? 'shipping_mode_manual'
            : !approvedPkg
              ? 'unapproved_package_measurement'
              : 'package_out_of_limits';
        return {
            eligible: false,
            blockCategory,
            reasons,
            governanceNotes,
            provenance: [],
            dimensions: null,
        };
    }

    return {
        eligible: true,
        blockCategory: null,
        reasons: [],
        governanceNotes,
        provenance: approvedPkg.provenance,
        dimensions: {
            weightKg: approvedPkg.weightKg,
            lengthCm: approvedPkg.lengthCm,
            widthCm: approvedPkg.widthCm,
            heightCm: approvedPkg.heightCm,
        },
    };
}

export function buildValidatedOnlinePackage(params: {
    items: readonly CheckoutItem[];
    products: ReadonlyMap<number, ProductShippingDimensionsInput>;
    approvedLogistics?: ApprovedLogisticsMap;
    validatedCombinationBox?: ValidatedCombinationBoxInput | null;
    standardOriginCep?: string;
    masksOriginCep?: string;
}):
    | { ok: true; pkg: QuotedPackageData }
    | {
          ok: false;
          kind: 'fallback_whatsapp';
          httpStatus: 422;
          fallbackToWhatsApp: true;
          reason:
              | 'shipping_mode_manual'
              | 'unapproved_package_measurement'
              | 'unvalidated_combination_box'
              | 'package_out_of_limits'
              | 'mixed_origin_whatsapp';
          message: string;
          blockedProducts: BlockedProductShippingInfo[];
      } {
    const standardOrigin =
        normalizeCepDigits(params.standardOriginCep ?? DEFAULT_ONLINE_ORIGIN_CEP) ||
        DEFAULT_ONLINE_ORIGIN_CEP;
    const masksOrigin =
        normalizeCepDigits(params.masksOriginCep ?? standardOrigin) || standardOrigin;
    const approvedMap = params.approvedLogistics ?? {};

    const originsUsed = new Set<string>();
    const blockedProducts: BlockedProductShippingInfo[] = [];
    const breakdown: QuotedPackageItemBreakdown[] = [];
    const provenanceSet = new Set<string>();
    let totalUnits = 0;

    for (const item of params.items) {
        const product = params.products.get(item.produto_id);
        if (!product) {
            blockedProducts.push({
                produto_id: item.produto_id,
                nome: `Produto #${item.produto_id}`,
                reasons: ['Produto não encontrado no catálogo'],
                blockCategory: 'unapproved_package_measurement',
                registered: {
                    weight: null,
                    shipping_length: null,
                    shipping_width: null,
                    shipping_height: null,
                    shipping_mode: null,
                },
            });
            continue;
        }

        const evidence = approvedMap[String(product.id)] ?? [];
        const validation = validateProductLogistics(product, evidence);
        if (!validation.eligible || !validation.dimensions) {
            blockedProducts.push({
                produto_id: product.id,
                nome: product.nome || `Produto #${product.id}`,
                reasons: validation.reasons,
                blockCategory: validation.blockCategory ?? 'unapproved_package_measurement',
                registered: {
                    weight: toFinitePositiveOrNull(product.weight),
                    shipping_length: toFinitePositiveOrNull(product.shipping_length),
                    shipping_width: toFinitePositiveOrNull(product.shipping_width),
                    shipping_height: toFinitePositiveOrNull(product.shipping_height),
                    shipping_mode: product.shipping_mode ?? null,
                },
            });
            continue;
        }

        const dims = validation.dimensions;
        originsUsed.add(isMaskName(product.nome || '') ? masksOrigin : standardOrigin);
        totalUnits += item.quantidade;
        for (const p of validation.provenance) provenanceSet.add(p);

        breakdown.push({
            produto_id: product.id,
            nome: product.nome || `Produto #${product.id}`,
            quantidade: item.quantidade,
            weight_kg: dims.weightKg,
            length_cm: dims.lengthCm,
            width_cm: dims.widthCm,
            height_cm: dims.heightCm,
        });
    }

    if (blockedProducts.length > 0 || breakdown.length === 0) {
        const hasManualBlock = blockedProducts.some(
            (b) => b.blockCategory === 'shipping_mode_manual'
        );
        const hasLimitBlock = blockedProducts.every(
            (b) => b.blockCategory === 'package_out_of_limits'
        );
        const reason = hasLimitBlock
            ? 'package_out_of_limits'
            : hasManualBlock
              ? 'shipping_mode_manual'
              : 'unapproved_package_measurement';
        const message =
            reason === 'shipping_mode_manual'
                ? 'Um ou mais itens do carrinho exigem cotação manual (frete não automático). Conclua seu pedido pelo WhatsApp.'
                : reason === 'package_out_of_limits'
                  ? 'O pacote de um ou mais itens excede os limites dos Correios. Conclua seu pedido pelo WhatsApp.'
                  : 'Um ou mais itens ainda não possuem medição física de embalagem aprovada para cobrança online. Conclua pelo WhatsApp.';

        return {
            ok: false,
            kind: 'fallback_whatsapp',
            httpStatus: 422,
            fallbackToWhatsApp: true,
            reason,
            message,
            blockedProducts,
        };
    }

    if (originsUsed.size !== 1) {
        return {
            ok: false,
            kind: 'fallback_whatsapp',
            httpStatus: 422,
            fallbackToWhatsApp: true,
            reason: 'mixed_origin_whatsapp',
            message:
                'Este carrinho combina itens com origens de postagem distintas. Finalize pelo WhatsApp para cotar o envio combinado.',
            blockedProducts: [],
        };
    }

    const [originCep] = Array.from(originsUsed);

    if (totalUnits > 1) {
        const combo = params.validatedCombinationBox ?? null;
        if (
            !combo ||
            isPlaceholderDimensions(
                combo.weightKg,
                combo.lengthCm,
                combo.widthCm,
                combo.heightCm
            )
        ) {
            return {
                ok: false,
                kind: 'fallback_whatsapp',
                httpStatus: 422,
                fallbackToWhatsApp: true,
                reason: 'unvalidated_combination_box',
                message:
                    'Múltiplas unidades ou combinações de produtos ainda não possuem caixa combinada validada para pagamento online. Conclua seu pedido pelo WhatsApp.',
                blockedProducts: [],
            };
        }

        const comboLimits = checkCorreiosBoxLimits(combo);
        if (comboLimits.length > 0) {
            return {
                ok: false,
                kind: 'fallback_whatsapp',
                httpStatus: 422,
                fallbackToWhatsApp: true,
                reason: 'package_out_of_limits',
                message:
                    'A caixa combinada validada ultrapassa os limites de volume único dos Correios. Conclua pelo WhatsApp.',
                blockedProducts: [],
            };
        }

        const lengthCm = Math.ceil(combo.lengthCm);
        const widthCm = Math.ceil(combo.widthCm);
        const heightCm = Math.ceil(combo.heightCm);
        const weightKg = Number(combo.weightKg.toFixed(3));
        return {
            ok: true,
            pkg: {
                origin_cep: originCep,
                weight_kg: weightKg,
                length_cm: lengthCm,
                width_cm: widthCm,
                height_cm: heightCm,
                dimension_sum_cm: lengthCm + widthCm + heightCm,
                total_units: totalUnits,
                packing_strategy: 'validated_combination_box',
                evidence_provenance: combo.provenance ?? Array.from(provenanceSet),
                items: breakdown,
            },
        };
    }

    const single = breakdown[0];
    const lengthCm = Math.ceil(single.length_cm);
    const widthCm = Math.ceil(single.width_cm);
    const heightCm = Math.ceil(single.height_cm);
    const weightKg = Number(single.weight_kg.toFixed(3));

    return {
        ok: true,
        pkg: {
            origin_cep: originCep,
            weight_kg: weightKg,
            length_cm: lengthCm,
            width_cm: widthCm,
            height_cm: heightCm,
            dimension_sum_cm: lengthCm + widthCm + heightCm,
            total_units: 1,
            packing_strategy: 'single_unit_approved_box',
            evidence_provenance: Array.from(provenanceSet),
            items: breakdown,
        },
    };
}

export function buildOnlineShippingQuoteFingerprint(params: {
    destinationCep: string;
    items: readonly CheckoutItem[];
    serviceCode: NationalServiceCode;
    priceCents: number;
    pkg: QuotedPackageData;
}): string {
    const itemSig = [...params.items]
        .map((i) => `${i.produto_id}x${i.quantidade}`)
        .sort()
        .join(',');
    return [
        'sfv1',
        params.destinationCep,
        itemSig,
        params.serviceCode,
        String(params.priceCents),
        `${params.pkg.length_cm}x${params.pkg.width_cm}x${params.pkg.height_cm}x${params.pkg.weight_kg}`,
    ].join('|');
}

function normalizeLiveCarrierOptions(params: {
    rawOptions: ShippingQuoteOption[];
    destinationCep: string;
    items: readonly CheckoutItem[];
    pkg: QuotedPackageData;
}): ValidatedCarrierOption[] {
    const byService = new Map<NationalServiceCode, ValidatedCarrierOption>();

    for (const opt of params.rawOptions) {
        if (!opt || typeof opt !== 'object') continue;
        if ((opt as { has_error?: unknown }).has_error) continue;
        if ((opt as { is_estimate?: unknown }).is_estimate === true) continue;

        const serviceParsed = parseRequestedNationalService({
            serviceId: opt.id,
            serviceName: opt.name,
        });
        if (!serviceParsed.ok) continue;

        const priceReais = parseShippingOptionPrice(opt);
        if (priceReais === null || priceReais <= 0) continue;
        const priceCents = Math.round(priceReais * 100);
        if (priceCents <= 0) continue;

        const deliveryDays = Number(opt.delivery_time);
        if (!Number.isFinite(deliveryDays) || deliveryDays <= 0) continue;

        const serviceCode = serviceParsed.serviceCode;
        const canonicalName =
            typeof opt.name === 'string' && opt.name.trim()
                ? opt.name.trim()
                : serviceCode === '1'
                  ? 'PAC (Correios)'
                  : 'SEDEX (Correios)';

        if (!byService.has(serviceCode)) {
            byService.set(serviceCode, {
                id: serviceCode === '1' ? 1 : 2,
                serviceCode,
                carrier: 'Correios',
                name: canonicalName,
                priceCents,
                priceReais: Number((priceCents / 100).toFixed(2)),
                deliveryTimeDays: Math.ceil(deliveryDays),
                fingerprint: buildOnlineShippingQuoteFingerprint({
                    destinationCep: params.destinationCep,
                    items: params.items,
                    serviceCode,
                    priceCents,
                    pkg: params.pkg,
                }),
            });
        }
    }

    return Array.from(byService.values()).sort((a, b) => a.id - b.id);
}

function formatReaisBr(cents: number): string {
    return `R$ ${(cents / 100).toFixed(2).replace('.', ',')}`;
}

export async function validateOnlineCheckoutShipping(params: {
    items: readonly CheckoutItem[];
    products: ReadonlyMap<number, ProductShippingDimensionsInput>;
    enderecoEntrega: Record<string, unknown> | null | undefined;
    requestedServiceId?: unknown;
    requestedServiceName?: unknown;
    confirmedShippingCents?: number | null;
    confirmedCardTotalCents?: number | null;
    confirmedPixTotalCents?: number | null;
    shippingQuoteFingerprint?: string | null;
    approvedLogistics?: ApprovedLogisticsMap;
    loadApprovedLogistics?: (productIds: number[]) => Promise<ApprovedLogisticsMap>;
    validatedCombinationBox?: ValidatedCombinationBoxInput | null;
    fetchLiveQuotes: LiveSuperFreteQuoteFetcher;
    evaluateTotalsForShipping: (shipping: {
        name: string;
        priceCents: number;
        deliveryTimeDays: number;
        serviceCode: NationalServiceCode;
    }) => EvaluatedShippingTotals;
    standardOriginCep?: string;
    masksOriginCep?: string;
}): Promise<OnlineShippingValidationResult> {
    const addressRes = validateOnlineDeliveryAddress(params.enderecoEntrega);
    if (!addressRes.ok) {
        return addressRes;
    }

    const serviceRes = parseRequestedNationalService({
        serviceId: params.requestedServiceId,
        serviceName: params.requestedServiceName ?? params.enderecoEntrega?.freteEscolhido,
    });
    if (!serviceRes.ok) {
        return serviceRes;
    }

    let approvedLogistics: ApprovedLogisticsMap = params.approvedLogistics ?? {};
    if (params.approvedLogistics === undefined && params.loadApprovedLogistics) {
        const productIds = Array.from(new Set(params.items.map((item) => item.produto_id)));
        try {
            approvedLogistics = await params.loadApprovedLogistics(productIds);
        } catch {
            return {
                ok: false,
                kind: 'fallback_whatsapp',
                httpStatus: 503,
                fallbackToWhatsApp: true,
                reason: 'logistics_evidence_unavailable',
                message:
                    'Não foi possível verificar as aprovações físicas de embalagem agora. Conclua seu pedido pelo WhatsApp.',
            };
        }
    }

    const packageRes = buildValidatedOnlinePackage({
        items: params.items,
        products: params.products,
        approvedLogistics,
        validatedCombinationBox: params.validatedCombinationBox,
        standardOriginCep: params.standardOriginCep,
        masksOriginCep: params.masksOriginCep,
    });
    if (!packageRes.ok) {
        return packageRes;
    }

    let rawQuotes: ShippingQuoteOption[];
    try {
        rawQuotes = await params.fetchLiveQuotes({
            originCep: packageRes.pkg.origin_cep,
            destinationCep: addressRes.address.cep,
            pkg: packageRes.pkg,
        });
    } catch {
        return {
            ok: false,
            kind: 'fallback_whatsapp',
            httpStatus: 503,
            fallbackToWhatsApp: true,
            reason: 'carrier_unavailable',
            message:
                'Não foi possível confirmar a tarifa em tempo real na SuperFrete no momento. Para evitar divergência de frete, conclua seu pedido pelo WhatsApp.',
        };
    }

    const availableOptions = normalizeLiveCarrierOptions({
        rawOptions: Array.isArray(rawQuotes) ? rawQuotes : [],
        destinationCep: addressRes.address.cep,
        items: params.items,
        pkg: packageRes.pkg,
    });

    if (availableOptions.length === 0) {
        return {
            ok: false,
            kind: 'fallback_whatsapp',
            httpStatus: 503,
            fallbackToWhatsApp: true,
            reason: 'carrier_unavailable',
            message:
                'A transportadora não retornou cotação oficial de PAC ou SEDEX para este pacote e CEP. Conclua seu pedido pelo WhatsApp.',
        };
    }

    const matched = availableOptions.find((opt) => opt.serviceCode === serviceRes.serviceCode);
    const chosenForReconfirm = matched ?? availableOptions[0];

    const totals = params.evaluateTotalsForShipping({
        name: chosenForReconfirm.name,
        priceCents: chosenForReconfirm.priceCents,
        deliveryTimeDays: chosenForReconfirm.deliveryTimeDays,
        serviceCode: chosenForReconfirm.serviceCode,
    });

    if (!matched) {
        return {
            ok: false,
            kind: 'reconfirmation_required',
            httpStatus: 409,
            reconfirmationRequired: true,
            reason: 'shipping_or_total_changed',
            message: `O serviço selecionado não está disponível na SuperFrete agora. Confira a opção atualizada (${chosenForReconfirm.name} por ${formatReaisBr(chosenForReconfirm.priceCents)}) e confirme o novo total antes de pagar.`,
            updatedShipping: chosenForReconfirm,
            availableOptions,
            expectedCardTotalCents: totals.expectedCardTotalCents,
            expectedPixTotalCents: totals.expectedPixTotalCents,
        };
    }

    if (
        params.confirmedShippingCents == null ||
        !Number.isFinite(params.confirmedShippingCents) ||
        params.confirmedShippingCents <= 0
    ) {
        return {
            ok: false,
            kind: 'fallback_whatsapp',
            httpStatus: 400,
            fallbackToWhatsApp: true,
            reason: 'shipping_required',
            message:
                'Frete confirmado ausente ou zerado. Recalcule o frete PAC/SEDEX ou conclua seu pedido pelo WhatsApp.',
        };
    }

    const shippingChanged = Math.round(params.confirmedShippingCents) !== matched.priceCents;
    const fingerprintMismatch =
        typeof params.shippingQuoteFingerprint === 'string' &&
        params.shippingQuoteFingerprint.trim() !== '' &&
        params.shippingQuoteFingerprint.trim() !== matched.fingerprint;
    const cardTotalMismatch =
        params.confirmedCardTotalCents != null &&
        Math.round(params.confirmedCardTotalCents) !== totals.expectedCardTotalCents;
    const pixTotalMismatch =
        params.confirmedPixTotalCents != null &&
        Math.round(params.confirmedPixTotalCents) !== totals.expectedPixTotalCents;

    if (shippingChanged || fingerprintMismatch || cardTotalMismatch || pixTotalMismatch) {
        return {
            ok: false,
            kind: 'reconfirmation_required',
            httpStatus: 409,
            reconfirmationRequired: true,
            reason: 'shipping_or_total_changed',
            message: `O frete ou os itens mudaram na revalidação: ${matched.name} agora custa ${formatReaisBr(matched.priceCents)} (Cartão ${formatReaisBr(totals.expectedCardTotalCents)} / Pix ${formatReaisBr(totals.expectedPixTotalCents)}). Confirme o novo total para gerar o link.`,
            updatedShipping: matched,
            availableOptions,
            expectedCardTotalCents: totals.expectedCardTotalCents,
            expectedPixTotalCents: totals.expectedPixTotalCents,
        };
    }

    return {
        ok: true,
        address: addressRes.address,
        shipping: {
            carrier: matched.carrier,
            serviceCode: matched.serviceCode,
            serviceName: matched.name,
            priceCents: matched.priceCents,
            priceReais: matched.priceReais,
            deliveryTimeDays: matched.deliveryTimeDays,
            tariffSource: 'superfrete',
            fingerprint: matched.fingerprint,
            quotedPackage: packageRes.pkg,
        },
        availableOptions,
    };
}

export interface CatalogShippingAuditEntry {
    id: number;
    nome: string;
    eligible: boolean;
    blockCategory:
        | 'shipping_mode_manual'
        | 'unapproved_package_measurement'
        | 'package_out_of_limits'
        | null;
    reasons: string[];
    governanceNotes: string[];
    dimensions: {
        weightKg: number;
        lengthCm: number;
        widthCm: number;
        heightCm: number;
    } | null;
}

export function auditCatalogOnlineShippingEligibility(
    products: readonly ProductShippingDimensionsInput[],
    approvedLogistics: ApprovedLogisticsMap = {}
): {
    eligible: CatalogShippingAuditEntry[];
    blocked: CatalogShippingAuditEntry[];
} {
    const eligible: CatalogShippingAuditEntry[] = [];
    const blocked: CatalogShippingAuditEntry[] = [];

    for (const product of products) {
        const res = validateProductLogistics(product, approvedLogistics[String(product.id)]);
        const entry: CatalogShippingAuditEntry = {
            id: product.id,
            nome: product.nome || `Produto #${product.id}`,
            eligible: res.eligible,
            blockCategory: res.blockCategory,
            reasons: res.reasons,
            governanceNotes: res.governanceNotes,
            dimensions: res.dimensions,
        };
        if (res.eligible) eligible.push(entry);
        else blocked.push(entry);
    }

    return { eligible, blocked };
}
