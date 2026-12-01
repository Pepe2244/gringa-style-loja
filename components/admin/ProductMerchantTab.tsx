'use client';

import { useEffect, useMemo, useState } from 'react';
import Image from 'next/image';
import {
    AlertTriangle,
    CheckCircle2,
    ChevronDown,
    Code2,
    Eye,
    Image as ImageIcon,
    Info,
    PackageCheck,
    ShieldAlert,
    Tag,
    Truck,
    XCircle,
} from 'lucide-react';
import {
    isValidGtin,
    MERCHANT_AGE_GROUPS,
    MERCHANT_AVAILABILITIES,
    MERCHANT_CONDITIONS,
    MERCHANT_GENDERS,
    MERCHANT_LOGISTICS_GROUPS,
    MERCHANT_SHIPPING_MODES,
    validateMerchantProduct,
    type MerchantAvailability,
    type MerchantCondition,
    type MerchantProductInput,
    type MerchantShippingMode,
    type ShippingPolicyRecord,
} from '@/lib/merchant';
import { buildProductJsonLd } from '@/lib/merchant-schema';
import { buildGoogleMerchantItemXml } from '@/lib/merchant-xml';
import { getProductTaxonomy } from '@/lib/taxonomy';
import { getProxiedImageUrl } from '@/utils/imageUrl';

export interface MerchantFormState {
    merchant_enabled: boolean;
    brand: string;
    manufacturer: string;
    mpn: string;
    gtin: string;
    identifier_exists: 'auto' | 'yes' | 'no';
    condition: string;
    google_product_category: string;
    product_type: string;
    merchant_title: string;
    merchant_description: string;
    merchant_image_url: string;
    availability: string;
    availability_date: string;
    min_handling_time: string;
    max_handling_time: string;
    weight: string;
    shipping_label: string;
    shipping_mode: string;
    shipping_rate: string;
    shipping_length: string;
    shipping_width: string;
    shipping_height: string;
    min_transit_time: string;
    max_transit_time: string;
    shipping_policy_id: string;
    color: string;
    size: string;
    gender: string;
    age_group: string;
    material: string;
    pattern: string;
    item_group_id: string;
    custom_label_0: string;
    custom_label_1: string;
    custom_label_2: string;
    custom_label_3: string;
    custom_label_4: string;
}

const VIDEO_URL_REGEX = /\.(mp4|webm|mov|ogg|avi|mkv)($|\?)/i;

function toDatetimeLocal(isoStr?: string | null): string {
    if (!isoStr) return '';
    try {
        const d = new Date(isoStr);
        if (Number.isNaN(d.getTime())) return '';
        const pad = (n: number) => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
    } catch {
        return '';
    }
}

function fromDatetimeLocal(localStr?: string): string | null {
    if (!localStr || !localStr.trim()) return null;
    const d = new Date(localStr);
    if (Number.isNaN(d.getTime())) return null;
    return d.toISOString();
}

function emptyToNull(value: string): string | null {
    const trimmed = value.trim();
    return trimmed ? trimmed : null;
}

function toOptionalNumber(value: string, integerOnly = false): number | null {
    const trimmed = value.trim().replace(',', '.');
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) return null;
    return integerOnly ? Math.trunc(parsed) : parsed;
}

export function productToMerchantFormState(product?: any): MerchantFormState {
    let identifierExists: 'auto' | 'yes' | 'no' = 'auto';
    if (product?.identifier_exists === true) identifierExists = 'yes';
    else if (product?.identifier_exists === false) identifierExists = 'no';

    return {
        merchant_enabled: product?.merchant_enabled !== false,
        brand: product?.brand ?? product?.marca ?? '',
        manufacturer: product?.manufacturer ?? '',
        mpn: product?.mpn ?? '',
        gtin: product?.gtin ?? product?.gtin13 ?? product?.codigo_barras ?? '',
        identifier_exists: identifierExists,
        condition: product?.condition || 'new',
        google_product_category: product?.google_product_category ?? '',
        product_type: product?.product_type ?? '',
        merchant_title: product?.merchant_title ?? '',
        merchant_description: product?.merchant_description ?? '',
        merchant_image_url: product?.merchant_image_url ?? '',
        availability: product?.availability ?? '',
        availability_date: toDatetimeLocal(product?.availability_date),
        min_handling_time: product?.min_handling_time != null ? String(product.min_handling_time) : '',
        max_handling_time: product?.max_handling_time != null ? String(product.max_handling_time) : '',
        weight: product?.weight != null ? String(product.weight) : '',
        shipping_label: product?.shipping_label ?? '',
        shipping_mode: product?.shipping_mode ?? 'manual',
        shipping_rate: product?.shipping_rate != null ? String(product.shipping_rate) : '',
        shipping_length: product?.shipping_length != null ? String(product.shipping_length) : '',
        shipping_width: product?.shipping_width != null ? String(product.shipping_width) : '',
        shipping_height: product?.shipping_height != null ? String(product.shipping_height) : '',
        min_transit_time: product?.min_transit_time != null ? String(product.min_transit_time) : '',
        max_transit_time: product?.max_transit_time != null ? String(product.max_transit_time) : '',
        shipping_policy_id: product?.shipping_policy_id ?? '',
        color: product?.color ?? '',
        size: product?.size ?? '',
        gender: product?.gender ?? '',
        age_group: product?.age_group ?? '',
        material: product?.material ?? '',
        pattern: product?.pattern ?? '',
        item_group_id: product?.item_group_id ?? '',
        custom_label_0: product?.custom_label_0 ?? '',
        custom_label_1: product?.custom_label_1 ?? '',
        custom_label_2: product?.custom_label_2 ?? '',
        custom_label_3: product?.custom_label_3 ?? '',
        custom_label_4: product?.custom_label_4 ?? '',
    };
}

export function merchantFormStateToPayload(state: MerchantFormState) {
    let identifier_exists: boolean | null = null;
    if (state.identifier_exists === 'yes') identifier_exists = true;
    else if (state.identifier_exists === 'no') identifier_exists = false;
    const normalizedShippingMode = emptyToNull(state.shipping_mode) ?? 'manual';

    return {
        merchant_enabled: Boolean(state.merchant_enabled),
        brand: emptyToNull(state.brand),
        manufacturer: emptyToNull(state.manufacturer),
        mpn: emptyToNull(state.mpn),
        gtin: emptyToNull(state.gtin),
        identifier_exists,
        condition: emptyToNull(state.condition) ?? 'new',
        google_product_category: emptyToNull(state.google_product_category),
        product_type: emptyToNull(state.product_type),
        merchant_title: emptyToNull(state.merchant_title),
        merchant_description: emptyToNull(state.merchant_description),
        merchant_image_url: emptyToNull(state.merchant_image_url),
        availability: emptyToNull(state.availability),
        availability_date: fromDatetimeLocal(state.availability_date),
        min_handling_time: toOptionalNumber(state.min_handling_time, true),
        max_handling_time: toOptionalNumber(state.max_handling_time, true),
        weight: toOptionalNumber(state.weight, false),
        shipping_label: emptyToNull(state.shipping_label),
        shipping_mode: normalizedShippingMode,
        shipping_rate: normalizedShippingMode === 'fixed' ? toOptionalNumber(state.shipping_rate, false) : null,
        shipping_length: toOptionalNumber(state.shipping_length, false),
        shipping_width: toOptionalNumber(state.shipping_width, false),
        shipping_height: toOptionalNumber(state.shipping_height, false),
        min_transit_time: toOptionalNumber(state.min_transit_time, true),
        max_transit_time: toOptionalNumber(state.max_transit_time, true),
        shipping_policy_id: emptyToNull(state.shipping_policy_id),
        color: emptyToNull(state.color),
        size: emptyToNull(state.size),
        gender: emptyToNull(state.gender),
        age_group: emptyToNull(state.age_group),
        material: emptyToNull(state.material),
        pattern: emptyToNull(state.pattern),
        item_group_id: emptyToNull(state.item_group_id),
        custom_label_0: emptyToNull(state.custom_label_0),
        custom_label_1: emptyToNull(state.custom_label_1),
        custom_label_2: emptyToNull(state.custom_label_2),
        custom_label_3: emptyToNull(state.custom_label_3),
        custom_label_4: emptyToNull(state.custom_label_4),
    };
}

const CONDITION_LABELS: Record<MerchantCondition, string> = {
    new: 'Novo (new)',
    refurbished: 'Recondicionado (refurbished)',
    used: 'Usado (used)',
};

const AVAILABILITY_LABELS: Record<MerchantAvailability, string> = {
    in_stock: 'Disponível para compra (in_stock)',
    out_of_stock: 'Indisponível / Fora de estoque (out_of_stock)',
    preorder: 'Pré-venda / Lançamento futuro (preorder)',
    backorder: 'Aguardando reposição (backorder)',
};

const GENDER_LABELS: Record<string, string> = {
    male: 'Masculino (male)',
    female: 'Feminino (female)',
    unisex: 'Unissex (unisex)',
};

const AGE_GROUP_LABELS: Record<string, string> = {
    newborn: 'Recém-nascido (newborn)',
    infant: 'Bebê (infant)',
    toddler: 'Primeira infância (toddler)',
    kids: 'Infantil (kids)',
    adult: 'Adulto (adult)',
};

const SHIPPING_MODE_LABELS: Record<MerchantShippingMode, string> = {
    manual: 'Cotação manual',
    fixed: 'Frete fixo',
    free: 'Frete grátis',
    calculated: 'Cálculo automático',
};

const LOGISTICS_GROUP_LIST = Object.values(MERCHANT_LOGISTICS_GROUPS);

export interface ProductMerchantTabProps {
    mode: 'merchant' | 'previa';
    state: MerchantFormState;
    onChange: (patch: Partial<MerchantFormState>) => void;
    draftProduct: MerchantProductInput;
    mediaOptions: string[];
    categoryName?: string | null;
    missingMigration?: boolean;
    missingLogisticsMigration?: boolean;
    shippingPolicies?: ShippingPolicyRecord[];
}

export default function ProductMerchantTab({
    mode,
    state,
    onChange,
    draftProduct,
    mediaOptions,
    categoryName,
    missingMigration = false,
    missingLogisticsMigration = false,
    shippingPolicies = [],
}: ProductMerchantTabProps) {
    const [nowMs, setNowMs] = useState<number | null>(null);

    useEffect(() => {
        setNowMs(Date.now());
    }, []);

    const activePolicy = useMemo(() => {
        if (!shippingPolicies || shippingPolicies.length === 0) return null;
        if (state.shipping_policy_id) {
            const byId = shippingPolicies.find((p) => p.id === state.shipping_policy_id && p.active !== false);
            if (byId) return byId;
        }
        const trimmedLabel = state.shipping_label.trim();
        if (trimmedLabel) {
            return shippingPolicies.find((p) => p.shipping_label === trimmedLabel && p.active !== false) ?? null;
        }
        return null;
    }, [shippingPolicies, state.shipping_policy_id, state.shipping_label]);

    const diagnostic = useMemo(
        () =>
            validateMerchantProduct(draftProduct, {
                shippingPolicy: activePolicy,
                now: nowMs ?? undefined,
            }),
        [draftProduct, activePolicy, nowMs]
    );
    const taxonomy = useMemo(
        () => getProductTaxonomy(draftProduct.merchant_title || draftProduct.nome, categoryName),
        [draftProduct.merchant_title, draftProduct.nome, categoryName]
    );
    const itemXml = useMemo(
        () =>
            mode === 'previa'
                ? buildGoogleMerchantItemXml(draftProduct, {
                      shippingPolicy: activePolicy,
                      now: nowMs ?? undefined,
                  })
                : null,
        [mode, draftProduct, activePolicy, nowMs]
    );
    const productJsonLd = useMemo(
        () =>
            mode === 'previa'
                ? buildProductJsonLd(draftProduct, {
                      shippingPolicy: activePolicy,
                      includeContextAndId: true,
                      now: nowMs ?? undefined,
                  })
                : null,
        [mode, draftProduct, activePolicy, nowMs]
    );

    const imageMediaOptions = useMemo(
        () =>
            mediaOptions.filter(
                (url) => typeof url === 'string' && url.trim() !== '' && !VIDEO_URL_REGEX.test(url.trim())
            ),
        [mediaOptions]
    );

    const cleanedGtin = state.gtin.replace(/[\s-]/g, '').trim();
    const gtinStatus = cleanedGtin ? (isValidGtin(cleanedGtin) ? 'valid' : 'invalid') : 'empty';

    const titleLength = state.merchant_title.length;
    const descriptionLength = state.merchant_description.length;
    const isPreorderOrBackorder = state.availability === 'preorder' || state.availability === 'backorder';
    const isAvailabilityDateMissing = isPreorderOrBackorder && !state.availability_date.trim();
    const isAvailabilityDateInPast = Boolean(
        isPreorderOrBackorder &&
            nowMs !== null &&
            state.availability_date &&
            !Number.isNaN(Date.parse(state.availability_date)) &&
            Date.parse(state.availability_date) < nowMs
    );

    const statusBadge = useMemo(() => {
        if (!diagnostic.merchantEnabled) {
            return {
                label: 'Desativado',
                bg: 'rgba(156, 163, 175, 0.14)',
                border: 'rgba(156, 163, 175, 0.35)',
                color: '#d1d5db',
            };
        }
        if (diagnostic.errors.length > 0) {
            return {
                label: `${diagnostic.errors.length} erro(s)`,
                bg: 'rgba(248, 113, 113, 0.14)',
                border: 'rgba(248, 113, 113, 0.45)',
                color: '#f87171',
            };
        }
        if (diagnostic.warnings.length > 0) {
            return {
                label: `${diagnostic.warnings.length} advertência(s)`,
                bg: 'rgba(251, 191, 36, 0.14)',
                border: 'rgba(251, 191, 36, 0.45)',
                color: '#fbbf24',
            };
        }
        return {
            label: 'Validado',
            bg: 'rgba(74, 222, 128, 0.14)',
            border: 'rgba(74, 222, 128, 0.45)',
            color: '#4ade80',
        };
    }, [diagnostic]);

    const sectionStyle: React.CSSProperties = {
        background: '#181818',
        padding: '16px',
        borderRadius: '10px',
        border: '1px solid #2b2b2b',
        display: 'flex',
        flexDirection: 'column',
        gap: '14px',
    };

    const sectionHeaderStyle: React.CSSProperties = {
        display: 'flex',
        alignItems: 'center',
        gap: '8px',
        color: '#FFA500',
        fontSize: '0.95rem',
        fontWeight: 700,
        margin: 0,
    };

    const migrationBanner =
        missingMigration || missingLogisticsMigration ? (
            <div
                style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: '10px',
                    padding: '12px 14px',
                    borderRadius: '10px',
                    background: 'rgba(248, 113, 113, 0.12)',
                    border: '1px solid rgba(248, 113, 113, 0.45)',
                    color: '#fca5a5',
                    fontSize: '0.84rem',
                    lineHeight: 1.45,
                }}
            >
                <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: '2px', color: '#f87171' }} />
                <div>
                    <strong style={{ color: '#f87171' }}>Migração SQL pendente no Supabase:</strong>{' '}
                    {missingMigration && (
                        <span>
                            aplique <code>20261130000000_merchant_2_0_commercial_fields.sql</code> para atributos comerciais e datas promocionais
                            {missingLogisticsMigration ? '; ' : '.'}
                        </span>
                    )}
                    {missingLogisticsMigration && (
                        <span>
                            aplique <code>20261201000000_merchant_2_1_logistics_and_policies.sql</code> antes de salvar frete, dimensões, trânsito ou políticas regionais.
                        </span>
                    )}
                </div>
            </div>
        ) : null;

    if (mode === 'previa') {
        const { resolved } = diagnostic;
        const previewImage = resolved.imageLink ? getProxiedImageUrl(resolved.imageLink) : '';
        const availabilityLabel =
            AVAILABILITY_LABELS[resolved.availability] || resolved.availability;

        return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                {migrationBanner}
                <div style={sectionStyle}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
                        <h4 style={sectionHeaderStyle}>
                            <Eye size={16} /> Prévia do Card Google Shopping
                        </h4>
                        <span
                            style={{
                                padding: '4px 10px',
                                borderRadius: '999px',
                                fontSize: '0.78rem',
                                fontWeight: 700,
                                background: statusBadge.bg,
                                border: `1px solid ${statusBadge.border}`,
                                color: statusBadge.color,
                            }}
                        >
                            {statusBadge.label}
                        </span>
                    </div>

                    <div
                        style={{
                            display: 'flex',
                            gap: '16px',
                            background: '#1A1A1A',
                            border: '1px solid #333',
                            borderRadius: '12px',
                            padding: '16px',
                            flexWrap: 'wrap',
                            alignItems: 'flex-start',
                        }}
                    >
                        <div
                            style={{
                                width: '140px',
                                height: '140px',
                                borderRadius: '10px',
                                overflow: 'hidden',
                                background: '#111',
                                border: '1px solid #2b2b2b',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                flexShrink: 0,
                            }}
                        >
                            {previewImage ? (
                                <Image
                                    src={previewImage}
                                    alt={resolved.title || 'Prévia Merchant'}
                                    width={140}
                                    height={140}
                                    unoptimized
                                    style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                                />
                            ) : (
                                <div style={{ textAlign: 'center', color: '#666', fontSize: '0.75rem', padding: '10px' }}>
                                    <ImageIcon size={28} style={{ margin: '0 auto 6px' }} />
                                    Sem imagem
                                </div>
                            )}
                        </div>

                        <div style={{ flex: 1, minWidth: '220px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                            <div style={{ fontSize: '0.75rem', color: '#9ca3af', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                                {resolved.brand || 'Marca não informada'} • {CONDITION_LABELS[resolved.condition]}
                            </div>
                            <div style={{ fontSize: '1.05rem', fontWeight: 700, color: '#f3f4f6', lineHeight: 1.35 }}>
                                {resolved.title || 'Produto sem título comercial'}
                            </div>

                            <div style={{ display: 'flex', alignItems: 'baseline', gap: '10px', flexWrap: 'wrap' }}>
                                {resolved.salePrice !== null ? (
                                    <>
                                        <span style={{ fontSize: '0.88rem', color: '#888', textDecoration: 'line-through' }}>
                                            R$ {resolved.regularPrice.toFixed(2)}
                                        </span>
                                        <span style={{ fontSize: '1.25rem', fontWeight: 800, color: '#4ade80' }}>
                                            R$ {resolved.salePrice.toFixed(2)}
                                        </span>
                                    </>
                                ) : (
                                    <span style={{ fontSize: '1.25rem', fontWeight: 800, color: '#FFA500' }}>
                                        R$ {resolved.regularPrice.toFixed(2)}
                                    </span>
                                )}
                            </div>

                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '4px' }}>
                                <span
                                    style={{
                                        fontSize: '0.76rem',
                                        fontWeight: 600,
                                        padding: '3px 8px',
                                        borderRadius: '6px',
                                        background: '#222',
                                        border: '1px solid #333',
                                        color:
                                            resolved.availability === 'in_stock'
                                                ? '#4ade80'
                                                : resolved.availability === 'out_of_stock'
                                                  ? '#f87171'
                                                  : '#fbbf24',
                                    }}
                                >
                                    {availabilityLabel}
                                </span>
                                <span
                                    style={{
                                        fontSize: '0.76rem',
                                        padding: '3px 8px',
                                        borderRadius: '6px',
                                        background: '#222',
                                        border: '1px solid #333',
                                        color: '#d1d5db',
                                    }}
                                >
                                    Preparo: {resolved.minHandlingTime}–{resolved.maxHandlingTime} dia(s)
                                </span>
                                {(() => {
                                    let shippingBadgeText = 'Frete manual — omitido do XML/JSON-LD por segurança';
                                    let shippingColor = '#9ca3af';
                                    let shippingBg = 'rgba(156, 163, 175, 0.12)';
                                    let shippingBorder = 'rgba(156, 163, 175, 0.35)';

                                    if (resolved.shippingMode === 'free') {
                                        shippingBadgeText = 'Frete Grátis (R$ 0,00)';
                                        shippingColor = '#4ade80';
                                        shippingBg = 'rgba(74, 222, 128, 0.1)';
                                        shippingBorder = 'rgba(74, 222, 128, 0.35)';
                                    } else if (resolved.shippingMode === 'fixed') {
                                        if (resolved.shippingRate !== null && !resolved.invalidShippingRate) {
                                            shippingBadgeText = `Frete Fixo: R$ ${resolved.shippingRate.toFixed(2)}`;
                                            shippingColor = '#4ade80';
                                            shippingBg = 'rgba(74, 222, 128, 0.1)';
                                            shippingBorder = 'rgba(74, 222, 128, 0.35)';
                                        } else {
                                            shippingBadgeText = 'Frete Fixo — valor pendente/inválido';
                                            shippingColor = '#f87171';
                                            shippingBg = 'rgba(248, 113, 113, 0.1)';
                                            shippingBorder = 'rgba(248, 113, 113, 0.35)';
                                        }
                                    } else if (resolved.shippingMode === 'calculated') {
                                        shippingBadgeText = 'Frete calculado por CEP — omitido do XML/JSON-LD';
                                        shippingColor = '#60a5fa';
                                        shippingBg = 'rgba(96, 165, 250, 0.12)';
                                        shippingBorder = 'rgba(96, 165, 250, 0.35)';
                                    }

                                    return (
                                        <span
                                            style={{
                                                fontSize: '0.76rem',
                                                fontWeight: 600,
                                                padding: '3px 8px',
                                                borderRadius: '6px',
                                                background: shippingBg,
                                                border: `1px solid ${shippingBorder}`,
                                                color: shippingColor,
                                            }}
                                        >
                                            {shippingBadgeText}
                                        </span>
                                    );
                                })()}
                                {resolved.shippingWeightKg !== null && (
                                    <span
                                        style={{
                                            fontSize: '0.76rem',
                                            padding: '3px 8px',
                                            borderRadius: '6px',
                                            background: '#222',
                                            border: '1px solid #333',
                                            color: '#d1d5db',
                                        }}
                                    >
                                        Peso: {resolved.shippingWeightKg.toFixed(3)} kg
                                    </span>
                                )}
                                {resolved.hasDimensions && (
                                    <span
                                        style={{
                                            fontSize: '0.76rem',
                                            padding: '3px 8px',
                                            borderRadius: '6px',
                                            background: '#222',
                                            border: '1px solid #333',
                                            color: '#d1d5db',
                                        }}
                                    >
                                        Emb.: {resolved.shippingLengthCm}×{resolved.shippingWidthCm}×{resolved.shippingHeightCm} cm
                                    </span>
                                )}
                                {resolved.shippingLabel ? (
                                    <span
                                        style={{
                                            fontSize: '0.76rem',
                                            padding: '3px 8px',
                                            borderRadius: '6px',
                                            background: 'rgba(74, 222, 128, 0.1)',
                                            border: '1px solid rgba(74, 222, 128, 0.3)',
                                            color: '#4ade80',
                                        }}
                                    >
                                        shipping_label: {resolved.shippingLabel}
                                    </span>
                                ) : (
                                    <span
                                        style={{
                                            fontSize: '0.76rem',
                                            padding: '3px 8px',
                                            borderRadius: '6px',
                                            background: 'rgba(251, 191, 36, 0.1)',
                                            border: '1px solid rgba(251, 191, 36, 0.35)',
                                            color: '#fbbf24',
                                        }}
                                    >
                                        Associe um shipping_label
                                    </span>
                                )}
                            </div>

                            <div style={{ fontSize: '0.76rem', color: '#888', marginTop: '2px' }}>
                                URL: <span style={{ color: '#aaa' }}>{resolved.link}</span>
                            </div>
                        </div>
                    </div>
                </div>

                <div style={sectionStyle}>
                    <h4 style={sectionHeaderStyle}>
                        <ShieldAlert size={16} /> Diagnóstico em Tempo Real
                    </h4>

                    {diagnostic.merchantEnabled &&
                    diagnostic.errors.length === 0 &&
                    diagnostic.warnings.length === 0 ? (
                        <div
                            style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: '10px',
                                padding: '12px 14px',
                                borderRadius: '8px',
                                background: 'rgba(74, 222, 128, 0.1)',
                                border: '1px solid rgba(74, 222, 128, 0.35)',
                                color: '#4ade80',
                                fontSize: '0.9rem',
                                fontWeight: 600,
                            }}
                        >
                            <CheckCircle2 size={18} />
                            <span>Pronto para publicação no feed</span>
                        </div>
                    ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                            {diagnostic.errors.map((issue, idx) => (
                                <div
                                    key={`err-${issue.code}-${idx}`}
                                    style={{
                                        display: 'flex',
                                        alignItems: 'flex-start',
                                        gap: '10px',
                                        padding: '10px 12px',
                                        borderRadius: '8px',
                                        background: 'rgba(248, 113, 113, 0.1)',
                                        border: '1px solid rgba(248, 113, 113, 0.35)',
                                        color: '#f87171',
                                        fontSize: '0.85rem',
                                    }}
                                >
                                    <XCircle size={16} style={{ flexShrink: 0, marginTop: '2px' }} />
                                    <div>
                                        <strong>Erro{issue.field ? ` (${issue.field})` : ''}:</strong> {issue.message}
                                    </div>
                                </div>
                            ))}

                            {diagnostic.warnings.map((issue, idx) => (
                                <div
                                    key={`warn-${issue.code}-${idx}`}
                                    style={{
                                        display: 'flex',
                                        alignItems: 'flex-start',
                                        gap: '10px',
                                        padding: '10px 12px',
                                        borderRadius: '8px',
                                        background: 'rgba(251, 191, 36, 0.1)',
                                        border: '1px solid rgba(251, 191, 36, 0.35)',
                                        color: '#fbbf24',
                                        fontSize: '0.85rem',
                                    }}
                                >
                                    <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: '2px' }} />
                                    <div>
                                        <strong>Advertência{issue.field ? ` (${issue.field})` : ''}:</strong> {issue.message}
                                    </div>
                                </div>
                            ))}

                            {diagnostic.infos.map((issue, idx) => (
                                <div
                                    key={`info-${issue.code}-${idx}`}
                                    style={{
                                        display: 'flex',
                                        alignItems: 'flex-start',
                                        gap: '10px',
                                        padding: '10px 12px',
                                        borderRadius: '8px',
                                        background: 'rgba(156, 163, 175, 0.12)',
                                        border: '1px solid rgba(156, 163, 175, 0.3)',
                                        color: '#d1d5db',
                                        fontSize: '0.85rem',
                                    }}
                                >
                                    <Info size={16} style={{ flexShrink: 0, marginTop: '2px' }} />
                                    <div>{issue.message}</div>
                                </div>
                            ))}
                        </div>
                    )}
                </div>

                <details style={sectionStyle}>
                    <summary
                        style={{
                            cursor: 'pointer',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            color: '#FFA500',
                            fontWeight: 700,
                            fontSize: '0.92rem',
                            listStyle: 'none',
                        }}
                    >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                            <Code2 size={16} /> XML &lt;item&gt; ao vivo para o Google Merchant Feed
                        </span>
                        <ChevronDown size={16} />
                    </summary>

                    {itemXml ? (
                        <pre
                            style={{
                                margin: '10px 0 0',
                                padding: '12px',
                                borderRadius: '8px',
                                background: '#111',
                                border: '1px solid #2b2b2b',
                                color: '#d1d5db',
                                fontSize: '0.76rem',
                                lineHeight: 1.5,
                                overflowX: 'auto',
                                whiteSpace: 'pre-wrap',
                                wordBreak: 'break-word',
                            }}
                        >
                            {itemXml}
                        </pre>
                    ) : (
                        <div
                            style={{
                                marginTop: '10px',
                                padding: '12px',
                                borderRadius: '8px',
                                background: '#111',
                                border: '1px solid #333',
                                color: '#f87171',
                                fontSize: '0.85rem',
                            }}
                        >
                            {!diagnostic.merchantEnabled
                                ? 'Item suprimido do feed XML porque "Ativo no Google Merchant" está desativado.'
                                : `Item suprimido do feed XML devido a ${diagnostic.errors.length} erro(s) impeditivo(s): ${diagnostic.errors.map((e) => e.message).join(' | ')}`}
                        </div>
                    )}
                </details>

                <details style={sectionStyle}>
                    <summary
                        style={{
                            cursor: 'pointer',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            color: '#FFA500',
                            fontWeight: 700,
                            fontSize: '0.92rem',
                            listStyle: 'none',
                        }}
                    >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                            <Code2 size={16} /> JSON-LD (Schema.org Product / Offer) ao vivo
                        </span>
                        <ChevronDown size={16} />
                    </summary>

                    <div
                        style={{
                            marginTop: '10px',
                            padding: '10px 12px',
                            borderRadius: '8px',
                            background: resolved.canEmitShippingDetails
                                ? 'rgba(74, 222, 128, 0.08)'
                                : 'rgba(251, 191, 36, 0.08)',
                            border: resolved.canEmitShippingDetails
                                ? '1px solid rgba(74, 222, 128, 0.3)'
                                : '1px solid rgba(251, 191, 36, 0.3)',
                            color: resolved.canEmitShippingDetails ? '#4ade80' : '#fbbf24',
                            fontSize: '0.8rem',
                            lineHeight: 1.45,
                        }}
                    >
                        {resolved.canEmitShippingDetails
                            ? `offers.shippingDetails emitido no JSON-LD (${SHIPPING_MODE_LABELS[resolved.shippingMode]}: R$ ${(resolved.shippingRate ?? 0).toFixed(2)}).`
                            : `offers.shippingDetails omitido intencionalmente do JSON-LD (${SHIPPING_MODE_LABELS[resolved.shippingMode]} — sem tarifa determinística para evitar dados fictícios no Search Console).`}
                    </div>

                    {productJsonLd && (
                        <pre
                            style={{
                                margin: '6px 0 0',
                                padding: '12px',
                                borderRadius: '8px',
                                background: '#111',
                                border: '1px solid #2b2b2b',
                                color: '#d1d5db',
                                fontSize: '0.76rem',
                                lineHeight: 1.5,
                                overflowX: 'auto',
                                whiteSpace: 'pre-wrap',
                                wordBreak: 'break-word',
                            }}
                        >
                            {JSON.stringify(productJsonLd, null, 2)}
                        </pre>
                    )}
                </details>
            </div>
        );
    }

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            {migrationBanner}
            {/* 1. Publicação comercial */}
            <div style={sectionStyle}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                        <label className="switch" style={{ cursor: 'pointer' }}>
                            <input
                                type="checkbox"
                                checked={state.merchant_enabled}
                                onChange={(e) => onChange({ merchant_enabled: e.target.checked })}
                            />
                            <span className="slider"></span>
                        </label>
                        <div>
                            <div style={{ color: '#eee', fontWeight: 700, fontSize: '0.95rem' }}>
                                Ativo no Google Merchant
                            </div>
                            <small style={{ color: '#888', fontSize: '0.76rem' }}>
                                Controla se o produto participa do feed XML `/api/google-feed`.
                            </small>
                        </div>
                    </div>
                    <span
                        style={{
                            padding: '5px 12px',
                            borderRadius: '999px',
                            fontSize: '0.8rem',
                            fontWeight: 700,
                            background: statusBadge.bg,
                            border: `1px solid ${statusBadge.border}`,
                            color: statusBadge.color,
                        }}
                    >
                        {statusBadge.label}
                    </span>
                </div>
            </div>

            {/* 2. Identificação */}
            <div style={sectionStyle}>
                <h4 style={sectionHeaderStyle}>
                    <PackageCheck size={16} /> Identificação
                </h4>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '12px' }}>
                    <div className="form-campo" style={{ marginBottom: 0 }}>
                        <label>Marca (brand)</label>
                        <input
                            type="text"
                            value={state.brand}
                            onChange={(e) => onChange({ brand: e.target.value })}
                            placeholder="Ex: Gringa Style, ESAB, WeldVision"
                        />
                    </div>
                    <div className="form-campo" style={{ marginBottom: 0 }}>
                        <label>Fabricante (manufacturer)</label>
                        <input
                            type="text"
                            value={state.manufacturer}
                            onChange={(e) => onChange({ manufacturer: e.target.value })}
                            placeholder="Opcional se igual à marca"
                        />
                    </div>
                    <div className="form-campo" style={{ marginBottom: 0 }}>
                        <label>Código do fabricante (MPN)</label>
                        <input
                            type="text"
                            value={state.mpn}
                            onChange={(e) => onChange({ mpn: e.target.value })}
                            placeholder="Ex: GS-TIG-200"
                        />
                    </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '12px' }}>
                    <div className="form-campo" style={{ marginBottom: 0 }}>
                        <label>GTIN / EAN</label>
                        <input
                            type="text"
                            value={state.gtin}
                            onChange={(e) => onChange({ gtin: e.target.value })}
                            placeholder="8, 12, 13 ou 14 dígitos"
                        />
                        {gtinStatus === 'valid' && (
                            <small style={{ color: '#4ade80', fontWeight: 600 }}>
                                ✓ GTIN válido pelo dígito verificador GS1
                            </small>
                        )}
                        {gtinStatus === 'invalid' && (
                            <small style={{ color: '#f87171', fontWeight: 600 }}>
                                ✕ GTIN inválido (verifique 8/12/13/14 dígitos e dígito Mod-10)
                            </small>
                        )}
                    </div>

                    <div className="form-campo" style={{ marginBottom: 0 }}>
                        <label>Identificador existe (identifier_exists)</label>
                        <select
                            value={state.identifier_exists}
                            onChange={(e) =>
                                onChange({ identifier_exists: e.target.value as MerchantFormState['identifier_exists'] })
                            }
                        >
                            <option value="auto">Automático (omitir se marca/MPN/GTIN não confirmados)</option>
                            <option value="yes">Sim (yes)</option>
                            <option value="no">Não (no — sem GTIN/MPN)</option>
                        </select>
                        <small style={{ color: '#9ca3af', fontSize: '0.74rem', marginTop: '4px', display: 'block' }}>
                            No modo automático, o XML omite &lt;g:identifier_exists&gt; quando marca, MPN ou GTIN não estão verificados em vez de declarar &quot;no&quot; prematuramente.
                        </small>
                    </div>

                    <div className="form-campo" style={{ marginBottom: 0 }}>
                        <label>Condição (condition)</label>
                        <select
                            value={state.condition}
                            onChange={(e) => onChange({ condition: e.target.value })}
                        >
                            {MERCHANT_CONDITIONS.map((cond) => (
                                <option key={cond} value={cond}>
                                    {CONDITION_LABELS[cond]}
                                </option>
                            ))}
                        </select>
                    </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '12px' }}>
                    <div className="form-campo" style={{ marginBottom: 0 }}>
                        <label>Categoria Google (google_product_category)</label>
                        <input
                            type="text"
                            value={state.google_product_category}
                            onChange={(e) => onChange({ google_product_category: e.target.value })}
                            placeholder={taxonomy.googleCategoryPath}
                        />
                        <small>Sugestão automática: {taxonomy.googleCategoryPath}</small>
                    </div>
                    <div className="form-campo" style={{ marginBottom: 0 }}>
                        <label>Tipo de produto (product_type)</label>
                        <input
                            type="text"
                            value={state.product_type}
                            onChange={(e) => onChange({ product_type: e.target.value })}
                            placeholder={taxonomy.productType}
                        />
                        <small>Sugestão automática: {taxonomy.productType}</small>
                    </div>
                </div>
            </div>

            {/* 3. Conteúdo comercial */}
            <div style={sectionStyle}>
                <h4 style={sectionHeaderStyle}>
                    <Tag size={16} /> Conteúdo comercial
                </h4>

                <div className="form-campo" style={{ marginBottom: 0 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                        <label style={{ margin: 0 }}>Título comercial (merchant_title)</label>
                        <span
                            style={{
                                fontSize: '0.76rem',
                                fontWeight: 700,
                                color: titleLength > 150 ? '#f87171' : '#9ca3af',
                            }}
                        >
                            {titleLength}/150 caracteres
                        </span>
                    </div>
                    <input
                        type="text"
                        value={state.merchant_title}
                        onChange={(e) => onChange({ merchant_title: e.target.value })}
                        placeholder={draftProduct.nome || 'Se vazio, usa o Nome do produto da aba Geral'}
                    />
                    {titleLength > 150 && (
                        <small style={{ color: '#f87171', fontWeight: 600 }}>
                            O título excede o limite de 150 caracteres do Google Merchant Center.
                        </small>
                    )}
                </div>

                <div className="form-campo" style={{ marginBottom: 0 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                        <label style={{ margin: 0 }}>Descrição comercial (merchant_description)</label>
                        <span
                            style={{
                                fontSize: '0.76rem',
                                fontWeight: 700,
                                color: descriptionLength > 5000 ? '#f87171' : '#9ca3af',
                            }}
                        >
                            {descriptionLength}/5000 caracteres
                        </span>
                    </div>
                    <textarea
                        rows={3}
                        value={state.merchant_description}
                        onChange={(e) => onChange({ merchant_description: e.target.value })}
                        placeholder="Se vazio, usa a descrição principal do produto (sem HTML)."
                    />
                </div>

                <div className="form-campo" style={{ marginBottom: 0 }}>
                    <label>URL da imagem principal do feed (merchant_image_url)</label>
                    <input
                        type="text"
                        value={state.merchant_image_url}
                        onChange={(e) => onChange({ merchant_image_url: e.target.value })}
                        placeholder="Opcional — clique em uma miniatura abaixo ou cole uma URL válida"
                    />
                    {imageMediaOptions.length > 0 && (
                        <div style={{ marginTop: '10px' }}>
                            <small style={{ marginBottom: '6px', display: 'block' }}>
                                Mídias cadastradas (clique para definir como imagem principal do Merchant):
                            </small>
                            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                                {imageMediaOptions.map((url, idx) => {
                                    const selected = state.merchant_image_url.trim() === url.trim();
                                    return (
                                        <button
                                            key={`${url}-${idx}`}
                                            type="button"
                                            onClick={() =>
                                                onChange({ merchant_image_url: selected ? '' : url })
                                            }
                                            title={selected ? 'Clique para limpar seleção' : 'Usar esta imagem no Merchant'}
                                            style={{
                                                width: '56px',
                                                height: '56px',
                                                padding: 0,
                                                borderRadius: '6px',
                                                overflow: 'hidden',
                                                cursor: 'pointer',
                                                background: '#111',
                                                border: selected ? '2px solid #FFA500' : '1px solid #333',
                                                boxShadow: selected ? '0 0 0 2px rgba(255,165,0,0.25)' : 'none',
                                            }}
                                        >
                                            <Image
                                                src={getProxiedImageUrl(url)}
                                                alt={`Mídia ${idx + 1}`}
                                                width={56}
                                                height={56}
                                                unoptimized
                                                style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                                            />
                                        </button>
                                    );
                                })}
                            </div>
                        </div>
                    )}
                </div>
            </div>

            {/* 4. Logística e frete */}
            <div style={sectionStyle}>
                <h4 style={sectionHeaderStyle}>
                    <Truck size={16} /> Logística e frete
                </h4>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '12px' }}>
                    <div className="form-campo" style={{ marginBottom: 0 }}>
                        <label>Disponibilidade (availability)</label>
                        <select
                            value={state.availability}
                            onChange={(e) => onChange({ availability: e.target.value })}
                        >
                            <option value="">Automático (baseado em Disponível/Esgotado)</option>
                            {MERCHANT_AVAILABILITIES.map((av) => (
                                <option key={av} value={av}>
                                    {AVAILABILITY_LABELS[av]}
                                </option>
                            ))}
                        </select>
                        <small style={{ color: '#9ca3af', display: 'block', marginTop: '4px' }}>
                            Produtos personalizados ou fabricados sob encomenda que aceitam pedidos com prazo regular devem usar <code>in_stock</code> + prazo de manuseio (sem data fictícia). Use <code>backorder</code> apenas para reposição temporária e <code>preorder</code> para lançamentos.
                        </small>
                    </div>

                    <div
                        className="form-campo"
                        style={{
                            marginBottom: 0,
                            padding: isPreorderOrBackorder ? '8px' : 0,
                            borderRadius: '8px',
                            background:
                                isAvailabilityDateMissing || isAvailabilityDateInPast
                                    ? 'rgba(248, 113, 113, 0.08)'
                                    : isPreorderOrBackorder
                                      ? 'rgba(255, 165, 0, 0.08)'
                                      : 'transparent',
                            border:
                                isAvailabilityDateMissing || isAvailabilityDateInPast
                                    ? '1px solid rgba(248, 113, 113, 0.5)'
                                    : isPreorderOrBackorder
                                      ? '1px solid rgba(255, 165, 0, 0.45)'
                                      : 'none',
                        }}
                    >
                        <label
                            style={{
                                color:
                                    isAvailabilityDateMissing || isAvailabilityDateInPast
                                        ? '#f87171'
                                        : isPreorderOrBackorder
                                          ? '#FFA500'
                                          : undefined,
                            }}
                        >
                            Data de disponibilidade (availability_date){isPreorderOrBackorder ? ' * (obrigatório)' : ''}
                        </label>
                        <input
                            type="datetime-local"
                            value={state.availability_date}
                            onChange={(e) => onChange({ availability_date: e.target.value })}
                            required={isPreorderOrBackorder}
                        />
                        {isAvailabilityDateMissing ? (
                            <small style={{ color: '#f87171', fontWeight: 600, display: 'block', marginTop: '4px' }}>
                                ⚠ Obrigatório para pré-venda (preorder) e aguardando reposição (backorder). Sem uma data prevista válida, a compra fica bloqueada e o item é excluído do feed.
                            </small>
                        ) : isAvailabilityDateInPast ? (
                            <small style={{ color: '#fbbf24', fontWeight: 600, display: 'block', marginTop: '4px' }}>
                                ⚠ A data informada está no passado. Atualize o produto para em estoque ou informe uma data futura para poder salvar.
                            </small>
                        ) : isPreorderOrBackorder ? (
                            <small style={{ color: '#ffb347', display: 'block', marginTop: '4px' }}>
                                Obrigatório para pré-venda (preorder) ou aguardando reposição (backorder).
                            </small>
                        ) : null}
                    </div>
                </div>

                {/* Modalidade de frete & Valor condicional */}
                <div
                    style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                        gap: '12px',
                        paddingTop: '10px',
                        borderTop: '1px solid #262626',
                    }}
                >
                    <div className="form-campo" style={{ marginBottom: 0 }}>
                        <label>Modalidade de frete (shipping_mode)</label>
                        <select
                            value={state.shipping_mode || 'manual'}
                            onChange={(e) => onChange({ shipping_mode: e.target.value })}
                        >
                            {MERCHANT_SHIPPING_MODES.map((m) => (
                                <option key={m} value={m}>
                                    {SHIPPING_MODE_LABELS[m]}
                                </option>
                            ))}
                        </select>
                        {(state.shipping_mode === '' || state.shipping_mode === 'manual') && (
                            <small style={{ color: '#fbbf24', fontSize: '0.75rem', marginTop: '5px', display: 'block' }}>
                                Frete definido após cotação. Não gera valores fictícios no feed ou Schema.org.
                            </small>
                        )}
                        {state.shipping_mode === 'calculated' && (
                            <small style={{ color: '#60a5fa', fontSize: '0.75rem', marginTop: '5px', display: 'block' }}>
                                Cálculo automático por CEP no checkout; omitido de <code>shippingDetails</code> quando não há tarifa fixa.
                            </small>
                        )}
                        {state.shipping_mode === 'free' && (
                            <small style={{ color: '#4ade80', fontSize: '0.75rem', marginTop: '5px', display: 'block' }}>
                                Emite frete R$ 0,00 determinístico no feed XML e em <code>offers.shippingDetails</code>.
                            </small>
                        )}
                    </div>

                    {state.shipping_mode === 'fixed' && (
                        <div className="form-campo" style={{ marginBottom: 0 }}>
                            <label>Valor do frete fixo (R$) *</label>
                            <input
                                type="number"
                                min={0}
                                max={100000}
                                step="0.01"
                                value={state.shipping_rate}
                                onChange={(e) => onChange({ shipping_rate: e.target.value })}
                                placeholder="Ex: 29.90"
                            />
                            <small style={{ color: '#9ca3af', fontSize: '0.74rem', marginTop: '4px', display: 'block' }}>
                                Obrigatório para frete fixo (R$ &gt;= 0). Será emitido no feed e Schema.org.
                            </small>
                        </div>
                    )}
                </div>

                {/* Prazos de preparação e transporte */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '12px' }}>
                    <div className="form-campo" style={{ marginBottom: 0 }}>
                        <label>Preparação mínima (dias)</label>
                        <input
                            type="number"
                            min={0}
                            max={365}
                            step={1}
                            value={state.min_handling_time}
                            onChange={(e) => onChange({ min_handling_time: e.target.value })}
                            placeholder="Ex: 1"
                        />
                    </div>
                    <div className="form-campo" style={{ marginBottom: 0 }}>
                        <label>Preparação máxima (dias)</label>
                        <input
                            type="number"
                            min={0}
                            max={365}
                            step={1}
                            value={state.max_handling_time}
                            onChange={(e) => onChange({ max_handling_time: e.target.value })}
                            placeholder="Ex: 2"
                        />
                    </div>
                    <div className="form-campo" style={{ marginBottom: 0 }}>
                        <label>Transporte mínimo (dias)</label>
                        <input
                            type="number"
                            min={0}
                            max={365}
                            step={1}
                            value={state.min_transit_time}
                            onChange={(e) => onChange({ min_transit_time: e.target.value })}
                            placeholder="Opcional"
                        />
                    </div>
                    <div className="form-campo" style={{ marginBottom: 0 }}>
                        <label>Transporte máximo (dias)</label>
                        <input
                            type="number"
                            min={0}
                            max={365}
                            step={1}
                            value={state.max_transit_time}
                            onChange={(e) => onChange({ max_transit_time: e.target.value })}
                            placeholder="Opcional"
                        />
                    </div>
                </div>
                <small style={{ color: '#9ca3af', fontSize: '0.74rem', marginTop: '-6px' }}>
                    Informe o prazo de transporte apenas quando confirmado com a transportadora (deixe em branco quando depender da cotação).
                </small>

                {/* Peso embalado e Dimensões da embalagem */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '12px' }}>
                    <div className="form-campo" style={{ marginBottom: 0 }}>
                        <label>Peso embalado (kg)</label>
                        <input
                            type="number"
                            min={0}
                            step="0.001"
                            value={state.weight}
                            onChange={(e) => onChange({ weight: e.target.value })}
                            placeholder="Ex: 1.250"
                        />
                    </div>
                    <div className="form-campo" style={{ marginBottom: 0 }}>
                        <label>Comprimento (cm)</label>
                        <input
                            type="number"
                            min={0.1}
                            max={1000}
                            step="0.1"
                            value={state.shipping_length}
                            onChange={(e) => onChange({ shipping_length: e.target.value })}
                            placeholder="Ex: 32"
                        />
                    </div>
                    <div className="form-campo" style={{ marginBottom: 0 }}>
                        <label>Largura (cm)</label>
                        <input
                            type="number"
                            min={0.1}
                            max={1000}
                            step="0.1"
                            value={state.shipping_width}
                            onChange={(e) => onChange({ shipping_width: e.target.value })}
                            placeholder="Ex: 24"
                        />
                    </div>
                    <div className="form-campo" style={{ marginBottom: 0 }}>
                        <label>Altura (cm)</label>
                        <input
                            type="number"
                            min={0.1}
                            max={1000}
                            step="0.1"
                            value={state.shipping_height}
                            onChange={(e) => onChange({ shipping_height: e.target.value })}
                            placeholder="Ex: 22"
                        />
                    </div>
                </div>

                {/* Grupo logístico & Política logística */}
                <div
                    style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
                        gap: '12px',
                        paddingTop: '10px',
                        borderTop: '1px solid #262626',
                    }}
                >
                    <div className="form-campo" style={{ marginBottom: 0 }}>
                        <label>Grupo logístico (shipping_label)</label>
                        <input
                            type="text"
                            value={state.shipping_label}
                            onChange={(e) => onChange({ shipping_label: e.target.value })}
                            placeholder="Ex: mascaras, vestuario, acessorios"
                        />
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '8px' }}>
                            {LOGISTICS_GROUP_LIST.map((grp) => {
                                const selected = state.shipping_label.trim() === grp.key;
                                return (
                                    <button
                                        key={grp.key}
                                        type="button"
                                        onClick={() => {
                                            const matchedPolicy = shippingPolicies.find(
                                                (p) => p.shipping_label === grp.key && p.active !== false
                                            );
                                            onChange({
                                                shipping_label: grp.key,
                                                ...(matchedPolicy && !state.shipping_policy_id
                                                    ? { shipping_policy_id: matchedPolicy.id }
                                                    : {}),
                                            });
                                        }}
                                        title={grp.description}
                                        style={{
                                            padding: '4px 9px',
                                            borderRadius: '999px',
                                            fontSize: '0.73rem',
                                            fontWeight: 600,
                                            cursor: 'pointer',
                                            background: selected ? '#FFA500' : '#222',
                                            color: selected ? '#111' : '#d1d5db',
                                            border: selected ? '1px solid #FFA500' : '1px solid #333',
                                        }}
                                    >
                                        {grp.label}
                                    </button>
                                );
                            })}
                        </div>
                    </div>

                    <div className="form-campo" style={{ marginBottom: 0 }}>
                        <label>Política logística regional (shipping_policy_id)</label>
                        <select
                            value={state.shipping_policy_id}
                            onChange={(e) => {
                                const nextId = e.target.value;
                                const chosen = shippingPolicies.find((p) => p.id === nextId);
                                onChange({
                                    shipping_policy_id: nextId,
                                    ...(chosen && !state.shipping_label.trim()
                                        ? { shipping_label: chosen.shipping_label }
                                        : {}),
                                });
                            }}
                        >
                            <option value="">Nenhuma (vincular apenas por shipping_label ou produto)</option>
                            {shippingPolicies.map((pol) => (
                                <option key={pol.id} value={pol.id}>
                                    {pol.name} ({pol.shipping_label}) — {SHIPPING_MODE_LABELS[pol.shipping_mode]}
                                    {pol.active === false ? ' [Inativa]' : ''}
                                </option>
                            ))}
                        </select>
                        <small style={{ color: '#9ca3af', fontSize: '0.74rem', marginTop: '4px', display: 'block' }}>
                            Políticas regionais centralizam tarifas e trânsito de fallback por grupo no Merchant Center e no admin.
                        </small>
                    </div>
                </div>
            </div>

            {/* 5. Características, variações e gestão estratégica */}
            <details style={sectionStyle}>
                <summary
                    style={{
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        color: '#FFA500',
                        fontWeight: 700,
                        fontSize: '0.92rem',
                        listStyle: 'none',
                    }}
                >
                    <span>Características, variações e gestão estratégica (custom labels)</span>
                    <ChevronDown size={16} />
                </summary>

                <div style={{ display: 'flex', flexDirection: 'column', gap: '14px', marginTop: '12px' }}>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px' }}>
                        <div className="form-campo" style={{ marginBottom: 0 }}>
                            <label>Cor (color)</label>
                            <input
                                type="text"
                                value={state.color}
                                onChange={(e) => onChange({ color: e.target.value })}
                                placeholder="Ex: Preto"
                            />
                        </div>
                        <div className="form-campo" style={{ marginBottom: 0 }}>
                            <label>Tamanho (size)</label>
                            <input
                                type="text"
                                value={state.size}
                                onChange={(e) => onChange({ size: e.target.value })}
                                placeholder="Ex: M, 40"
                            />
                        </div>
                        <div className="form-campo" style={{ marginBottom: 0 }}>
                            <label>Gênero (gender)</label>
                            <select
                                value={state.gender}
                                onChange={(e) => onChange({ gender: e.target.value })}
                            >
                                <option value="">Não aplicável / Automático</option>
                                {MERCHANT_GENDERS.map((g) => (
                                    <option key={g} value={g}>
                                        {GENDER_LABELS[g] || g}
                                    </option>
                                ))}
                            </select>
                        </div>
                        <div className="form-campo" style={{ marginBottom: 0 }}>
                            <label>Faixa etária (age_group)</label>
                            <select
                                value={state.age_group}
                                onChange={(e) => onChange({ age_group: e.target.value })}
                            >
                                <option value="">Não aplicável / Automático</option>
                                {MERCHANT_AGE_GROUPS.map((ag) => (
                                    <option key={ag} value={ag}>
                                        {AGE_GROUP_LABELS[ag] || ag}
                                    </option>
                                ))}
                            </select>
                        </div>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px' }}>
                        <div className="form-campo" style={{ marginBottom: 0 }}>
                            <label>Material (material)</label>
                            <input
                                type="text"
                                value={state.material}
                                onChange={(e) => onChange({ material: e.target.value })}
                                placeholder="Ex: Couro, Policarbonato"
                            />
                        </div>
                        <div className="form-campo" style={{ marginBottom: 0 }}>
                            <label>Estampa / Padrão (pattern)</label>
                            <input
                                type="text"
                                value={state.pattern}
                                onChange={(e) => onChange({ pattern: e.target.value })}
                                placeholder="Ex: Liso, Caveira"
                            />
                        </div>
                        <div className="form-campo" style={{ marginBottom: 0 }}>
                            <label>Grupo de variações (item_group_id)</label>
                            <input
                                type="text"
                                value={state.item_group_id}
                                onChange={(e) => onChange({ item_group_id: e.target.value })}
                                placeholder="Ex: GRP-MASCARA-01"
                            />
                            <small style={{ color: '#9ca3af', fontSize: '0.74rem', marginTop: '4px', display: 'block' }}>
                                A expansão automática de variantes está desativada (expandVariants: false) para proteger os IDs de produto existentes até haver suporte a SKU, URL, preço e GTIN por variante.
                            </small>
                        </div>
                    </div>

                    <div
                        style={{
                            borderTop: '1px solid #2b2b2b',
                            paddingTop: '12px',
                            display: 'grid',
                            gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                            gap: '12px',
                        }}
                    >
                        <div className="form-campo" style={{ marginBottom: 0 }}>
                            <label>Custom Label 0 (Família de produtos)</label>
                            <input
                                type="text"
                                value={state.custom_label_0}
                                onChange={(e) => onChange({ custom_label_0: e.target.value })}
                                placeholder="Ex: Máscaras de Solda"
                            />
                        </div>
                        <div className="form-campo" style={{ marginBottom: 0 }}>
                            <label>Custom Label 1 (Faixa de preço)</label>
                            <input
                                type="text"
                                value={state.custom_label_1}
                                onChange={(e) => onChange({ custom_label_1: e.target.value })}
                                placeholder="Ex: Ticket Alto"
                            />
                        </div>
                        <div className="form-campo" style={{ marginBottom: 0 }}>
                            <label>Custom Label 2 (Margem comercial)</label>
                            <input
                                type="text"
                                value={state.custom_label_2}
                                onChange={(e) => onChange({ custom_label_2: e.target.value })}
                                placeholder="Ex: Margem Alta"
                            />
                        </div>
                        <div className="form-campo" style={{ marginBottom: 0 }}>
                            <label>Custom Label 3 (Prioridade estratégica)</label>
                            <input
                                type="text"
                                value={state.custom_label_3}
                                onChange={(e) => onChange({ custom_label_3: e.target.value })}
                                placeholder="Ex: Curva A"
                            />
                        </div>
                        <div className="form-campo" style={{ marginBottom: 0 }}>
                            <label>Custom Label 4 (Modalidade de fabricação)</label>
                            <input
                                type="text"
                                value={state.custom_label_4}
                                onChange={(e) => onChange({ custom_label_4: e.target.value })}
                                placeholder="Ex: Própria / Importado"
                            />
                        </div>
                    </div>
                </div>
            </details>
        </div>
    );
}
