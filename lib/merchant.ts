import { getCanonicalProductSlug } from '../utils/slugify.ts';
import { isProntaEntrega } from '../utils/productAvailability.ts';
import { getProductTaxonomy } from './taxonomy.ts';
import {
    getUnitPriceWithCampaign,
    isProductPromoActive,
    roundCurrency,
    type ActiveCampaignForPricing,
} from './checkout-pricing.ts';
import { buildSalePriceEffectiveDate } from './feed-pricing.ts';
import { buildStorageUrl, isLegacyDeadStorageUrl, siteConfig } from './site-config.ts';
import { estimateItemWeightKg } from './shipping-rates.ts';

export const MERCHANT_CONDITIONS = ['new', 'refurbished', 'used'] as const;
export type MerchantCondition = (typeof MERCHANT_CONDITIONS)[number];

export const MERCHANT_AVAILABILITIES = ['in_stock', 'out_of_stock', 'preorder', 'backorder'] as const;
export type MerchantAvailability = (typeof MERCHANT_AVAILABILITIES)[number];

export const MERCHANT_GENDERS = ['male', 'female', 'unisex'] as const;
export type MerchantGender = (typeof MERCHANT_GENDERS)[number];

export const MERCHANT_AGE_GROUPS = ['newborn', 'infant', 'toddler', 'kids', 'adult'] as const;
export type MerchantAgeGroup = (typeof MERCHANT_AGE_GROUPS)[number];

export const MERCHANT_SHIPPING_MODES = ['manual', 'fixed', 'free', 'calculated'] as const;
export type MerchantShippingMode = (typeof MERCHANT_SHIPPING_MODES)[number];

export const BRAZIL_SHIPPING_REGIONS = ['SP', 'Sudeste', 'Sul', 'Centro-Oeste', 'Nordeste', 'Norte'] as const;
export type BrazilShippingRegion = (typeof BRAZIL_SHIPPING_REGIONS)[number];

export const MERCHANT_LOGISTICS_GROUPS = {
    mascaras: {
        key: 'mascaras',
        label: 'Máscaras',
        description: 'Máscaras personalizadas e caldeira',
    },
    vestuario: {
        key: 'vestuario',
        label: 'Vestuário e bonés',
        description: 'Camisetas, camisas e bonés',
    },
    acessorios: {
        key: 'acessorios',
        label: 'Acessórios',
        description: 'Cabos, carneiras, óculos e mochilas',
    },
    equipamentos_tig: {
        key: 'equipamentos_tig',
        label: 'Equipamentos TIG',
        description: 'Tochas e consumíveis',
    },
    lentes: {
        key: 'lentes',
        label: 'Lentes',
        description: 'Lentes passivas e automáticas',
    },
    calcados: {
        key: 'calcados',
        label: 'Calçados',
        description: 'Botas',
    },
} as const;

export type MerchantLogisticsGroup = keyof typeof MERCHANT_LOGISTICS_GROUPS;

export interface ShippingPolicyRegionalRate {
    region: BrazilShippingRegion | string;
    rate: number | null;
    min_transit_time: number | null;
    max_transit_time: number | null;
    notes?: string | null;
}

export interface ShippingPolicyRecord {
    id: string;
    name: string;
    shipping_label: string;
    shipping_mode: MerchantShippingMode;
    default_rate: number | null;
    default_min_transit_time: number | null;
    default_max_transit_time: number | null;
    regional_rates?: ShippingPolicyRegionalRate[] | null;
    notes?: string | null;
    active?: boolean;
}

export const MERCHANT_COLUMNS = [
    'brand',
    'gtin',
    'mpn',
    'identifier_exists',
    'condition',
    'manufacturer',
    'google_product_category',
    'product_type',
    'merchant_title',
    'merchant_description',
    'merchant_enabled',
    'merchant_image_url',
    'availability',
    'availability_date',
    'min_handling_time',
    'max_handling_time',
    'shipping_label',
    'shipping_mode',
    'shipping_rate',
    'shipping_length',
    'shipping_width',
    'shipping_height',
    'min_transit_time',
    'max_transit_time',
    'shipping_policy_id',
    'color',
    'size',
    'gender',
    'age_group',
    'material',
    'pattern',
    'item_group_id',
    'weight',
    'custom_label_0',
    'custom_label_1',
    'custom_label_2',
    'custom_label_3',
    'custom_label_4',
] as const;

export type MerchantColumn = (typeof MERCHANT_COLUMNS)[number];

export const INTERNAL_MERCHANT_ONLY_COLUMNS = [
    'merchant_title',
    'merchant_description',
    'merchant_enabled',
    'shipping_label',
    'shipping_policy_id',
    'custom_label_0',
    'custom_label_1',
    'custom_label_2',
    'custom_label_3',
    'custom_label_4',
] as const;

export const PUBLIC_PRODUCT_COLUMNS =
    'id, created_at, updated_at, nome, slug, descricao, preco, preco_promocional, preco_pix, inicio_promocao, fim_promocao, categoria_id, tags, em_estoque, imagens, media_urls, video, variants, produtos_relacionados_ids, brand, gtin, mpn, identifier_exists, condition, manufacturer, google_product_category, product_type, merchant_image_url, availability, availability_date, min_handling_time, max_handling_time, shipping_mode, shipping_rate, shipping_length, shipping_width, shipping_height, min_transit_time, max_transit_time, color, size, gender, age_group, material, pattern, item_group_id, weight';

export const PUBLIC_PRODUCT_COLUMNS_LEGACY =
    'id, created_at, nome, slug, descricao, preco, preco_promocional, preco_pix, inicio_promocao, fim_promocao, categoria_id, tags, em_estoque, imagens, media_urls, video, variants, produtos_relacionados_ids';

/**
 * Remove campos internos exclusivos do Google Merchant antes de serializar respostas públicas da loja.
 */
export function stripInternalMerchantFields<T extends Record<string, any>>(product: T): T {
    if (!product || typeof product !== 'object') {
        return product;
    }
    const sanitized: Record<string, any> = { ...product };
    for (const column of INTERNAL_MERCHANT_ONLY_COLUMNS) {
        delete sanitized[column];
    }
    return sanitized as T;
}

export interface MerchantProductVariantInput {
    tipo?: string | null;
    opcoes?: unknown[] | null;
}

export interface MerchantProductInput {
    id: number | string;
    nome?: string | null;
    slug?: string | null;
    descricao?: string | null;
    preco: number | string;
    preco_promocional?: number | string | null;
    preco_pix?: number | string | null;
    categoria_id?: number | null;
    tags?: string[] | null;
    em_estoque?: boolean | null;
    imagens?: string[] | null;
    media_urls?: string[] | null;
    video?: string | null;
    variants?: MerchantProductVariantInput | null;
    inicio_promocao?: string | null;
    fim_promocao?: string | null;
    categorias?: { nome?: string | null } | null;
    categoriaNome?: string | null;
    // Campos legados defensivos
    marca?: string | null;
    gtin13?: string | null;
    codigo_barras?: string | null;
    pronta_entrega?: boolean | null;
    // Campos Merchant 2.0
    brand?: string | null;
    gtin?: string | null;
    mpn?: string | null;
    identifier_exists?: boolean | null;
    condition?: MerchantCondition | string | null;
    manufacturer?: string | null;
    google_product_category?: string | null;
    product_type?: string | null;
    merchant_title?: string | null;
    merchant_description?: string | null;
    merchant_enabled?: boolean | null;
    merchant_image_url?: string | null;
    availability?: MerchantAvailability | string | null;
    availability_date?: string | null;
    min_handling_time?: number | string | null;
    max_handling_time?: number | string | null;
    shipping_label?: string | null;
    shipping_mode?: MerchantShippingMode | string | null;
    shipping_rate?: number | string | null;
    shipping_length?: number | string | null;
    shipping_width?: number | string | null;
    shipping_height?: number | string | null;
    min_transit_time?: number | string | null;
    max_transit_time?: number | string | null;
    shipping_policy_id?: string | null;
    color?: string | null;
    size?: string | null;
    gender?: MerchantGender | string | null;
    age_group?: MerchantAgeGroup | string | null;
    material?: string | null;
    pattern?: string | null;
    item_group_id?: string | null;
    weight?: number | string | null;
    custom_label_0?: string | null;
    custom_label_1?: string | null;
    custom_label_2?: string | null;
    custom_label_3?: string | null;
    custom_label_4?: string | null;
}

export type MerchantIssueSeverity = 'error' | 'warning' | 'info';

export type MerchantIssueCode =
    | 'DUPLICATE_ID'
    | 'MISSING_MAIN_IMAGE'
    | 'INVALID_PRICE'
    | 'INVALID_SALE_PRICE'
    | 'MISSING_PREORDER_DATE'
    | 'MISSING_BACKORDER_DATE'
    | 'EXPIRED_AVAILABILITY_DATE'
    | 'INVALID_HANDLING_TIME'
    | 'INVALID_SHIPPING_RATE'
    | 'INVALID_TRANSIT_TIME'
    | 'INVALID_DIMENSIONS'
    | 'INVALID_GTIN'
    | 'INCONSISTENT_IDENTIFIERS'
    | 'UNVERIFIED_IDENTIFIERS'
    | 'INCONSISTENT_AVAILABILITY'
    | 'INVALID_MERCHANT_IMAGE_URL'
    | 'TITLE_TOO_LONG'
    | 'TITLE_PROMOTIONAL_OR_CAPS'
    | 'MISSING_BRAND'
    | 'MISSING_CATEGORY'
    | 'INCOMPLETE_DESCRIPTION'
    | 'INCOMPLETE_APPAREL_ATTRIBUTES'
    | 'INCOMPLETE_VARIANTS'
    | 'PIX_PRICE_DIFFERS_FROM_FEED'
    | 'MISSING_WEIGHT'
    | 'MISSING_DIMENSIONS'
    | 'MISSING_SHIPPING_LABEL'
    | 'MERCHANT_DISABLED';

export interface MerchantDiagnosticIssue {
    code: MerchantIssueCode;
    severity: MerchantIssueSeverity;
    field?: string;
    message: string;
}

export type MerchantProductStatus = 'valid' | 'warning' | 'error' | 'disabled';

export interface ResolvedMerchantImages {
    imageLink: string | null;
    additionalImageLinks: string[];
    merchantImageInvalid: boolean;
}

export interface ResolvedMerchantPricing {
    regularPrice: number;
    effectivePrice: number;
    salePrice: number | null;
    salePriceEffectiveDate: string | null;
    hasInvalidPrice: boolean;
    hasInvalidPromo: boolean;
    pixPriceDiffersFromFeed: boolean;
    pixPrice: number | null;
}

export type ManufacturingMode = 'pronta_entrega' | 'sob_encomenda';

export interface ResolvedMerchantAvailability {
    availability: MerchantAvailability;
    availabilityDate: string | null;
    inconsistentWithStock: boolean;
    availabilityDateExpired: boolean;
    manufacturingMode: ManufacturingMode;
}

export interface ProductPurchaseEligibility {
    availability: MerchantAvailability;
    availabilityDate: string | null;
    purchasable: boolean;
    inconsistentWithStock: boolean;
    reason: string | null;
    isPreorder: boolean;
    isBackorder: boolean;
    availabilityDateExpired: boolean;
    manufacturingMode: ManufacturingMode;
    label: string;
}

export interface ResolvedMerchantIdentifiers {
    brand: string | null;
    manufacturer: string | null;
    gtin: string | null;
    rawGtin: string | null;
    hasInvalidGtin: boolean;
    mpn: string | null;
    identifierExists: 'yes' | 'no' | null;
    inconsistentIdentifiers: boolean;
}

export interface ResolvedMerchantHandlingTime {
    minHandlingTime: number;
    maxHandlingTime: number;
    invalidHandlingTime: boolean;
}

export interface ResolvedMerchantShipping {
    shippingMode: MerchantShippingMode;
    shippingRate: number | null;
    shippingLabel: string | null;
    shippingPolicyId: string | null;
    shippingWeightKg: number | null;
    effectiveWeightKg: number;
    shippingLengthCm: number | null;
    shippingWidthCm: number | null;
    shippingHeightCm: number | null;
    hasDimensions: boolean;
    invalidDimensions: boolean;
    invalidShippingRate: boolean;
    minTransitTime: number | null;
    maxTransitTime: number | null;
    invalidTransitTime: boolean;
    hasCompleteTransitTime: boolean;
    canEmitShippingDetails: boolean;
    usesMerchantShippingPolicy: true;
}

export interface ResolvedMerchantOffer {
    id: string;
    numericId: number;
    merchantEnabled: boolean;
    title: string;
    description: string;
    slug: string;
    link: string;
    imageLink: string | null;
    additionalImageLinks: string[];
    merchantImageInvalid: boolean;
    condition: MerchantCondition;
    conditionSchemaOrg: string;
    availability: MerchantAvailability;
    availabilityDate: string | null;
    availabilitySchemaOrg: string;
    inconsistentWithStock: boolean;
    availabilityDateExpired: boolean;
    manufacturingMode: ManufacturingMode;
    regularPrice: number;
    effectivePrice: number;
    salePrice: number | null;
    salePriceEffectiveDate: string | null;
    hasInvalidPrice: boolean;
    hasInvalidPromo: boolean;
    pixPriceDiffersFromFeed: boolean;
    pixPrice: number | null;
    categoriaNome: string | null;
    googleCategoryId: string;
    googleProductCategory: string;
    schemaCategory: string;
    productType: string;
    brand: string | null;
    manufacturer: string | null;
    gtin: string | null;
    rawGtin: string | null;
    hasInvalidGtin: boolean;
    mpn: string | null;
    identifierExists: 'yes' | 'no' | null;
    inconsistentIdentifiers: boolean;
    minHandlingTime: number;
    maxHandlingTime: number;
    invalidHandlingTime: boolean;
    shippingMode: MerchantShippingMode;
    shippingRate: number | null;
    shippingLabel: string | null;
    shippingPolicyId: string | null;
    shippingWeightKg: number | null;
    effectiveWeightKg: number;
    shippingLengthCm: number | null;
    shippingWidthCm: number | null;
    shippingHeightCm: number | null;
    hasDimensions: boolean;
    invalidDimensions: boolean;
    invalidShippingRate: boolean;
    minTransitTime: number | null;
    maxTransitTime: number | null;
    invalidTransitTime: boolean;
    hasCompleteTransitTime: boolean;
    canEmitShippingDetails: boolean;
    usesMerchantShippingPolicy: true;
    color: string | null;
    size: string | null;
    gender: MerchantGender | null;
    ageGroup: MerchantAgeGroup | null;
    material: string | null;
    pattern: string | null;
    itemGroupId: string | null;
    customLabels: [string | null, string | null, string | null, string | null, string | null];
}

export interface MerchantProductDiagnostic {
    id: string;
    numericId: number;
    title: string;
    link: string;
    merchantEnabled: boolean;
    eligibleForFeed: boolean;
    status: MerchantProductStatus;
    issues: MerchantDiagnosticIssue[];
    errors: MerchantDiagnosticIssue[];
    warnings: MerchantDiagnosticIssue[];
    infos: MerchantDiagnosticIssue[];
    resolved: ResolvedMerchantOffer;
}

export interface MerchantCatalogDiagnostic {
    generatedAt: string;
    totalProducts: number;
    eligibleCount: number;
    validCount: number;
    warningCount: number;
    errorCount: number;
    disabledCount: number;
    issueCounts: Partial<Record<MerchantIssueCode, number>>;
    items: MerchantProductDiagnostic[];
}

export interface MerchantValidationOptions {
    siteUrl?: string;
    activeCampaign?: ActiveCampaignForPricing | null;
    shippingPolicy?: ShippingPolicyRecord | null;
    now?: number;
    duplicateId?: boolean;
}

export type ShippingPolicyLookup =
    | Record<string, ShippingPolicyRecord>
    | Map<string, ShippingPolicyRecord>;

export interface MerchantCatalogValidationOptions extends Omit<MerchantValidationOptions, 'duplicateId'> {
    shippingPoliciesById?: ShippingPolicyLookup;
    shippingPoliciesByLabel?: ShippingPolicyLookup;
}

const HTML_ENTITY_MAP: Record<string, string> = {
    '&quot;': '"',
    '&#34;': '"',
    '&apos;': "'",
    '&#39;': "'",
    '&amp;': '&',
    '&lt;': '<',
    '&gt;': '>',
    '&nbsp;': ' ',
    '&ccedil;': 'ç',
    '&Ccedil;': 'Ç',
    '&aacute;': 'á',
    '&Aacute;': 'Á',
    '&eacute;': 'é',
    '&Eacute;': 'É',
    '&iacute;': 'í',
    '&Iacute;': 'Í',
    '&oacute;': 'ó',
    '&Oacute;': 'Ó',
    '&uacute;': 'ú',
    '&Uacute;': 'Ú',
    '&atilde;': 'ã',
    '&Atilde;': 'Ã',
    '&otilde;': 'õ',
    '&Otilde;': 'Õ',
    '&acirc;': 'â',
    '&Acirc;': 'Â',
    '&ecirc;': 'ê',
    '&Ecirc;': 'Ê',
    '&ocirc;': 'ô',
    '&Ocirc;': 'Ô',
    '&ndash;': '–',
    '&mdash;': '—',
};

const HTML_ENTITY_REGEX =
    /&(?:quot|#34|apos|#39|amp|lt|gt|nbsp|ccedil|aacute|eacute|iacute|oacute|uacute|atilde|otilde|acirc|ecirc|ocirc|ndash|mdash);/gi;

const VIDEO_EXTENSION_REGEX = /\.(mp4|webm|mov|ogg|avi|mkv)($|\?)/i;
const PROMOTIONAL_TITLE_REGEX = /(?:promo[cç][aã]o|frete\s+gr[aá]tis|compre\s+j[aá]|oferta|imperd[ií]vel|!{3,})/i;

/**
 * Remove tags HTML, decodifica entidades comuns e colapsa múltiplos espaços para feeds e Schema.org.
 */
export function cleanMerchantText(text?: string | null): string {
    if (!text) return '';
    return String(text)
        .replace(/<\/?(?:p|div|li|br|tr|h[1-6])[^>]*>/gi, ' ')
        .replace(/<[^>]*>?/gm, '')
        .replace(HTML_ENTITY_REGEX, (entity) => {
            const exact = HTML_ENTITY_MAP[entity];
            if (exact !== undefined) return exact;
            return HTML_ENTITY_MAP[entity.toLowerCase()] ?? entity;
        })
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Valida códigos GTIN-8, GTIN-12, GTIN-13 e GTIN-14 com dígito verificador oficial GS1 Mod-10.
 */
export function isValidGtin(raw?: string | null): boolean {
    if (!raw) return false;
    const normalized = String(raw).trim();
    if (!/^(?:\d{8}|\d{12}|\d{13}|\d{14})$/.test(normalized)) {
        return false;
    }

    const lastDigit = Number(normalized[normalized.length - 1]);
    let sum = 0;

    // Percorre da direita para a esquerda excluindo o dígito verificador:
    // posições ímpares a partir da direita recebem peso 3 e pares peso 1.
    for (let i = normalized.length - 2, posFromRight = 1; i >= 0; i -= 1, posFromRight += 1) {
        const digit = Number(normalized[i]);
        const weight = posFromRight % 2 === 1 ? 3 : 1;
        sum += digit * weight;
    }

    const expectedCheckDigit = (10 - (sum % 10)) % 10;
    return expectedCheckDigit === lastDigit;
}

/**
 * Normaliza e valida URLs de imagem para o Google Merchant Center, rejeitando vídeos e domínios legados mortos.
 */
export function formatMerchantImageUrl(url: unknown, siteUrl = siteConfig.appUrl): string | null {
    if (typeof url !== 'string') return null;
    const trimmed = url.trim();
    if (!trimmed || isLegacyDeadStorageUrl(trimmed)) return null;
    if (VIDEO_EXTENSION_REGEX.test(trimmed)) return null;
    if (/^(?:data|blob|javascript):/i.test(trimmed)) return null;

    const normalizedSiteUrl = (siteUrl || siteConfig.appUrl).trim().replace(/\/+$/, '');

    let candidate: string;
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
        candidate = trimmed;
    } else {
        const resolved = buildStorageUrl(trimmed);
        if (!resolved) return null;
        if (resolved.startsWith('http://') || resolved.startsWith('https://')) {
            candidate = resolved;
        } else {
            candidate = `${normalizedSiteUrl}${resolved.startsWith('/') ? resolved : `/${resolved}`}`;
        }
    }

    try {
        const parsed = new URL(candidate);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            return null;
        }
        return candidate;
    } catch {
        return null;
    }
}

/**
 * Resolve imagem principal e até 10 imagens adicionais deduplicadas, priorizando `merchant_image_url`.
 */
export function resolveMerchantImages(
    product: MerchantProductInput,
    siteUrl = siteConfig.appUrl
): ResolvedMerchantImages {
    const rawMerchantImage = typeof product.merchant_image_url === 'string' ? product.merchant_image_url.trim() : '';
    const formattedMerchantImage = rawMerchantImage ? formatMerchantImageUrl(rawMerchantImage, siteUrl) : null;
    const merchantImageInvalid = Boolean(rawMerchantImage && !formattedMerchantImage);

    const rawCandidates: unknown[] = [
        ...(formattedMerchantImage ? [formattedMerchantImage] : []),
        ...(Array.isArray(product.media_urls) ? product.media_urls : []),
        ...(Array.isArray(product.imagens) ? product.imagens : []),
    ];

    const validImages: string[] = [];
    const seen = new Set<string>();

    for (const raw of rawCandidates) {
        const formatted = formatMerchantImageUrl(raw, siteUrl);
        if (formatted && !seen.has(formatted)) {
            seen.add(formatted);
            validImages.push(formatted);
            if (validImages.length >= 11) break;
        }
    }

    return {
        imageLink: validImages[0] ?? null,
        additionalImageLinks: validImages.slice(1, 11),
        merchantImageInvalid,
    };
}

/**
 * Resolve preço regular, preço promocional/campanha (sem aplicar preco_pix) e janela de validade.
 */
export function resolveMerchantPricing(
    product: MerchantProductInput,
    activeCampaign?: ActiveCampaignForPricing | null,
    now = Date.now()
): ResolvedMerchantPricing {
    const rawPrice = Number(product.preco);
    const hasValidPrice = Number.isFinite(rawPrice) && rawPrice > 0;
    const regularPrice = hasValidPrice ? roundCurrency(rawPrice) : 0;

    const hasPromoInput =
        product.preco_promocional !== null &&
        product.preco_promocional !== undefined &&
        String(product.preco_promocional).trim() !== '';
    const rawPromo = hasPromoInput ? Number(product.preco_promocional) : null;

    const hasInvalidPromo = Boolean(
        hasPromoInput &&
            (!Number.isFinite(rawPromo as number) ||
                (rawPromo as number) <= 0 ||
                (hasValidPrice && (rawPromo as number) >= regularPrice))
    );

    const hasPixInput =
        product.preco_pix !== null &&
        product.preco_pix !== undefined &&
        String(product.preco_pix).trim() !== '';
    const rawPix = hasPixInput ? Number(product.preco_pix) : null;
    const pixPrice = rawPix !== null && Number.isFinite(rawPix) && rawPix > 0 ? roundCurrency(rawPix) : null;

    if (!hasValidPrice) {
        return {
            regularPrice: 0,
            effectivePrice: 0,
            salePrice: null,
            salePriceEffectiveDate: null,
            hasInvalidPrice: true,
            hasInvalidPromo,
            pixPriceDiffersFromFeed: false,
            pixPrice,
        };
    }

    const numericId = Number(product.id);
    const safePromoForCalc = rawPromo !== null && Number.isFinite(rawPromo) ? rawPromo : null;

    const effectivePrice = getUnitPriceWithCampaign(
        {
            id: numericId,
            preco: regularPrice,
            preco_promocional: safePromoForCalc,
            preco_pix: null,
            em_estoque: product.em_estoque !== false,
            inicio_promocao: product.inicio_promocao ?? null,
            fim_promocao: product.fim_promocao ?? null,
        },
        'cartao_credito',
        activeCampaign,
        now
    );

    const productPromoActive = isProductPromoActive(
        {
            preco: regularPrice,
            preco_promocional: safePromoForCalc,
            inicio_promocao: product.inicio_promocao ?? null,
            fim_promocao: product.fim_promocao ?? null,
        },
        now
    );
    const productPromoPrice = productPromoActive && safePromoForCalc !== null ? roundCurrency(safePromoForCalc) : null;

    let salePrice: number | null = null;
    let salePriceEffectiveDate: string | null = null;

    if (effectivePrice < regularPrice) {
        salePrice = effectivePrice;

        if (productPromoPrice !== null && effectivePrice >= productPromoPrice) {
            salePriceEffectiveDate = buildSalePriceEffectiveDate(
                product.inicio_promocao,
                product.fim_promocao,
                now
            );
        } else if (activeCampaign) {
            salePriceEffectiveDate = buildSalePriceEffectiveDate(
                activeCampaign.data_inicio,
                activeCampaign.data_fim,
                now
            );
        }
    }

    const pixPriceDiffersFromFeed = Boolean(pixPrice !== null && pixPrice > 0 && pixPrice < effectivePrice);

    return {
        regularPrice,
        effectivePrice,
        salePrice,
        salePriceEffectiveDate,
        hasInvalidPrice: false,
        hasInvalidPromo,
        pixPriceDiffersFromFeed,
        pixPrice,
    };
}

/**
 * Separa a modalidade de fabricação (pronta entrega vs fabricado sob encomenda/personalizado)
 * da disponibilidade comercial do Google Merchant (`in_stock`, `backorder`, `preorder`, `out_of_stock`).
 */
export function resolveManufacturingMode(product: MerchantProductInput): ManufacturingMode {
    return isProntaEntrega(product) ? 'pronta_entrega' : 'sob_encomenda';
}

/**
 * Fonte única de verdade para disponibilidade Merchant 2.0 e elegibilidade de compra na loja/checkout.
 */
export function resolveProductPurchaseEligibility(
    product: MerchantProductInput,
    now = Date.now()
): ProductPurchaseEligibility {
    const manufacturingMode = resolveManufacturingMode(product);
    const rawAvailability = typeof product.availability === 'string' ? product.availability.trim().toLowerCase() : '';
    const parsedAvailability = (MERCHANT_AVAILABILITIES as readonly string[]).includes(rawAvailability)
        ? (rawAvailability as MerchantAvailability)
        : null;

    let availabilityDate: string | null = null;
    let parsedAvailabilityDateMs: number | null = null;
    if (product.availability_date && typeof product.availability_date === 'string') {
        const parsed = new Date(product.availability_date.trim());
        if (!Number.isNaN(parsed.getTime())) {
            parsedAvailabilityDateMs = parsed.getTime();
            availabilityDate = `${parsed.toISOString().split('.')[0]}Z`;
        }
    }
    const availabilityDateExpired = Boolean(parsedAvailabilityDateMs !== null && parsedAvailabilityDateMs < now);

    if (parsedAvailability === 'out_of_stock') {
        return {
            availability: 'out_of_stock',
            availabilityDate: null,
            purchasable: false,
            inconsistentWithStock: product.em_estoque === true,
            reason: 'Produto indisponível no momento.',
            isPreorder: false,
            isBackorder: false,
            availabilityDateExpired: false,
            manufacturingMode,
            label: 'Fora de Estoque',
        };
    }

    if (parsedAvailability === 'preorder') {
        if (availabilityDate) {
            return {
                availability: 'preorder',
                availabilityDate,
                purchasable: true,
                inconsistentWithStock: false,
                reason: null,
                isPreorder: true,
                isBackorder: false,
                availabilityDateExpired,
                manufacturingMode,
                label: 'Pré-venda',
            };
        }
        return {
            availability: 'preorder',
            availabilityDate: null,
            purchasable: false,
            inconsistentWithStock: false,
            reason: 'Pré-venda aguardando definição de data de disponibilidade.',
            isPreorder: true,
            isBackorder: false,
            availabilityDateExpired: false,
            manufacturingMode,
            label: 'Pré-venda',
        };
    }

    if (parsedAvailability === 'backorder') {
        if (!availabilityDate) {
            return {
                availability: 'backorder',
                availabilityDate: null,
                purchasable: false,
                inconsistentWithStock: false,
                reason: 'Produto temporariamente em reposição (backorder) aguardando data prevista de envio.',
                isPreorder: false,
                isBackorder: true,
                availabilityDateExpired: false,
                manufacturingMode,
                label: 'Em reposição',
            };
        }
        return {
            availability: 'backorder',
            availabilityDate,
            purchasable: true,
            inconsistentWithStock: false,
            reason: null,
            isPreorder: false,
            isBackorder: true,
            availabilityDateExpired,
            manufacturingMode,
            label: 'Em reposição',
        };
    }

    if (parsedAvailability === 'in_stock' && product.em_estoque === false) {
        return {
            availability: 'out_of_stock',
            availabilityDate: null,
            purchasable: false,
            inconsistentWithStock: true,
            reason: 'Produto fora de estoque.',
            isPreorder: false,
            isBackorder: false,
            availabilityDateExpired: false,
            manufacturingMode,
            label: 'Fora de Estoque',
        };
    }

    if (parsedAvailability === null && product.em_estoque === false) {
        return {
            availability: 'out_of_stock',
            availabilityDate: null,
            purchasable: false,
            inconsistentWithStock: false,
            reason: 'Produto fora de estoque.',
            isPreorder: false,
            isBackorder: false,
            availabilityDateExpired: false,
            manufacturingMode,
            label: 'Fora de Estoque',
        };
    }

    // Produtos personalizados ou fabricados sob encomenda que aceitam pedidos com prazo regular
    // usam availability = 'in_stock' (sem data fictícia), mantendo o prazo em handling_time.
    return {
        availability: 'in_stock',
        availabilityDate: null,
        purchasable: true,
        inconsistentWithStock: false,
        reason: null,
        isPreorder: false,
        isBackorder: false,
        availabilityDateExpired: false,
        manufacturingMode,
        label: manufacturingMode === 'pronta_entrega' ? 'Pronta Entrega' : 'Sob Encomenda',
    };
}

/**
 * Resolve disponibilidade Merchant 2.0 delegando à fonte única de elegibilidade de compra.
 */
export function resolveMerchantAvailability(
    product: MerchantProductInput,
    now = Date.now()
): ResolvedMerchantAvailability {
    const {
        availability,
        availabilityDate,
        inconsistentWithStock,
        availabilityDateExpired,
        manufacturingMode,
    } = resolveProductPurchaseEligibility(product, now);
    return {
        availability,
        availabilityDate,
        inconsistentWithStock,
        availabilityDateExpired,
        manufacturingMode,
    };
}

export function mapAvailabilityToSchemaOrg(availability: MerchantAvailability): string {
    switch (availability) {
        case 'out_of_stock':
            return 'https://schema.org/OutOfStock';
        case 'preorder':
            return 'https://schema.org/PreOrder';
        case 'backorder':
            return 'https://schema.org/BackOrder';
        case 'in_stock':
        default:
            return 'https://schema.org/InStock';
    }
}

export function mapConditionToSchemaOrg(condition: MerchantCondition): string {
    switch (condition) {
        case 'refurbished':
            return 'https://schema.org/RefurbishedCondition';
        case 'used':
            return 'https://schema.org/UsedCondition';
        case 'new':
        default:
            return 'https://schema.org/NewCondition';
    }
}

/**
 * Resolve identificadores reais sem inventar brand, gtin ou mpn.
 */
export function resolveMerchantIdentifiers(product: MerchantProductInput): ResolvedMerchantIdentifiers {
    const brand = cleanMerchantText(product.brand ?? product.marca) || null;
    const manufacturer = cleanMerchantText(product.manufacturer) || null;
    const rawGtin = cleanMerchantText(product.gtin ?? product.gtin13 ?? product.codigo_barras).replace(/[\s-]/g, '');
    const hasGtinInput = rawGtin.length > 0;
    const validGtin = hasGtinInput && isValidGtin(rawGtin);
    const gtin = validGtin ? rawGtin : null;
    const mpn = cleanMerchantText(product.mpn) || null;

    const hasBrandAndMpn = Boolean(brand && mpn);
    const inconsistentIdentifiers =
        (product.identifier_exists === false && (hasGtinInput || Boolean(mpn))) ||
        (product.identifier_exists === true && !validGtin && !hasBrandAndMpn);

    let identifierExists: 'yes' | 'no' | null;
    if (product.identifier_exists === false) {
        identifierExists = 'no';
    } else if (product.identifier_exists === true) {
        identifierExists = 'yes';
    } else {
        identifierExists = validGtin || hasBrandAndMpn ? 'yes' : null;
    }

    return {
        brand,
        manufacturer,
        gtin,
        rawGtin: hasGtinInput ? rawGtin : null,
        hasInvalidGtin: hasGtinInput && !validGtin,
        mpn,
        identifierExists,
        inconsistentIdentifiers,
    };
}

/**
 * Resolve min/max handling time com fallback de pronta entrega vs sob encomenda.
 */
export function resolveMerchantHandlingTime(product: MerchantProductInput): ResolvedMerchantHandlingTime {
    const defaultTimes = isProntaEntrega(product) ? { min: 1, max: 2 } : { min: 5, max: 10 };

    const hasMin =
        product.min_handling_time !== undefined &&
        product.min_handling_time !== null &&
        String(product.min_handling_time).trim() !== '';
    const hasMax =
        product.max_handling_time !== undefined &&
        product.max_handling_time !== null &&
        String(product.max_handling_time).trim() !== '';

    if (!hasMin && !hasMax) {
        return {
            minHandlingTime: defaultTimes.min,
            maxHandlingTime: defaultTimes.max,
            invalidHandlingTime: false,
        };
    }

    const parsedMin = hasMin ? Number(product.min_handling_time) : null;
    const parsedMax = hasMax ? Number(product.max_handling_time) : null;

    const minInvalid =
        parsedMin !== null && (!Number.isInteger(parsedMin) || parsedMin < 0 || parsedMin > 365);
    const maxInvalid =
        parsedMax !== null && (!Number.isInteger(parsedMax) || parsedMax < 0 || parsedMax > 365);

    if (minInvalid || maxInvalid) {
        return {
            minHandlingTime: defaultTimes.min,
            maxHandlingTime: defaultTimes.max,
            invalidHandlingTime: true,
        };
    }

    const minHandlingTime =
        parsedMin !== null ? parsedMin : Math.min(defaultTimes.min, parsedMax as number);
    const maxHandlingTime =
        parsedMax !== null ? parsedMax : Math.max(defaultTimes.max, parsedMin as number);

    if (minHandlingTime > maxHandlingTime) {
        return {
            minHandlingTime,
            maxHandlingTime,
            invalidHandlingTime: true,
        };
    }

    return {
        minHandlingTime,
        maxHandlingTime,
        invalidHandlingTime: false,
    };
}

function hasExplicitValue(raw: unknown): boolean {
    return raw !== undefined && raw !== null && String(raw).trim() !== '';
}

function parsePositiveDimensionCm(raw: unknown): { value: number | null; invalid: boolean } {
    if (!hasExplicitValue(raw)) {
        return { value: null, invalid: false };
    }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed <= 0) {
        return { value: null, invalid: true };
    }
    return { value: Number(parsed.toFixed(2)), invalid: false };
}

function parseTransitBound(raw: unknown): { value: number | null; invalid: boolean } {
    if (!hasExplicitValue(raw)) {
        return { value: null, invalid: false };
    }
    const parsed = Number(raw);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 365) {
        return { value: null, invalid: true };
    }
    return { value: parsed, invalid: false };
}

function lookupShippingPolicy(
    lookup: ShippingPolicyLookup | undefined,
    key: string | null
): ShippingPolicyRecord | null {
    if (!lookup || !key) return null;
    const found = lookup instanceof Map ? lookup.get(key) : lookup[key];
    if (!found || found.active === false) return null;
    return found;
}

/**
 * Resolve o registro de política logística aplicável a um produto (ID primeiro, depois shipping_label, depois fallback).
 */
export function resolveProductShippingPolicy(
    product: Pick<MerchantProductInput, 'shipping_policy_id' | 'shipping_label'>,
    options?: Pick<MerchantCatalogValidationOptions, 'shippingPolicy' | 'shippingPoliciesById' | 'shippingPoliciesByLabel'>
): ShippingPolicyRecord | null {
    const policyId = cleanMerchantText(product.shipping_policy_id) || null;
    const byId = lookupShippingPolicy(options?.shippingPoliciesById, policyId);
    if (byId) return byId;

    const label = cleanMerchantText(product.shipping_label) || null;
    const byLabel = lookupShippingPolicy(options?.shippingPoliciesByLabel, label);
    if (byLabel) return byLabel;

    if (options?.shippingPolicy && options.shippingPolicy.active !== false) {
        return options.shippingPolicy;
    }

    return null;
}

/**
 * Resolve modalidade de frete, taxa condicional, peso, dimensões reais, trânsito e shipping_label.
 */
export function resolveMerchantShipping(
    product: MerchantProductInput,
    policy?: ShippingPolicyRecord | null
): ResolvedMerchantShipping {
    const activePolicy = policy && policy.active !== false ? policy : null;
    const shippingPolicyId =
        cleanMerchantText(product.shipping_policy_id) ||
        (activePolicy?.id ? cleanMerchantText(activePolicy.id) || null : null);

    const shippingMode =
        normalizeOptionalEnum(product.shipping_mode, MERCHANT_SHIPPING_MODES) ??
        normalizeOptionalEnum(activePolicy?.shipping_mode, MERCHANT_SHIPPING_MODES) ??
        'manual';

    const shippingLabel =
        cleanMerchantText(product.shipping_label) ||
        (activePolicy?.shipping_label ? cleanMerchantText(activePolicy.shipping_label) || null : null);

    const hasWeight = hasExplicitValue(product.weight);
    const parsedWeight = hasWeight ? Number(product.weight) : NaN;
    const shippingWeightKg =
        Number.isFinite(parsedWeight) && parsedWeight > 0 ? Number(parsedWeight.toFixed(3)) : null;

    const effectiveWeightKg = shippingWeightKg ?? estimateItemWeightKg(product.nome || '');

    const lengthParsed = parsePositiveDimensionCm(product.shipping_length);
    const widthParsed = parsePositiveDimensionCm(product.shipping_width);
    const heightParsed = parsePositiveDimensionCm(product.shipping_height);
    const invalidDimensions = lengthParsed.invalid || widthParsed.invalid || heightParsed.invalid;
    const shippingLengthCm = lengthParsed.value;
    const shippingWidthCm = widthParsed.value;
    const shippingHeightCm = heightParsed.value;
    const hasDimensions = Boolean(shippingLengthCm && shippingWidthCm && shippingHeightCm);

    let shippingRate: number | null = null;
    let invalidShippingRate = false;

    if (shippingMode === 'free') {
        shippingRate = 0;
        if (hasExplicitValue(product.shipping_rate)) {
            const rawRate = Number(product.shipping_rate);
            if (!Number.isFinite(rawRate) || rawRate < 0) {
                invalidShippingRate = true;
            }
        }
    } else if (shippingMode === 'fixed') {
        const rawRateSource = hasExplicitValue(product.shipping_rate)
            ? product.shipping_rate
            : hasExplicitValue(activePolicy?.default_rate)
              ? activePolicy?.default_rate
              : null;

        if (rawRateSource === null || rawRateSource === undefined) {
            invalidShippingRate = true;
        } else {
            const parsedRate = Number(rawRateSource);
            if (!Number.isFinite(parsedRate) || parsedRate < 0) {
                invalidShippingRate = true;
            } else {
                shippingRate = roundCurrency(parsedRate);
            }
        }
    } else {
        shippingRate = null;
        if (hasExplicitValue(product.shipping_rate)) {
            const parsedRate = Number(product.shipping_rate);
            if (!Number.isFinite(parsedRate) || parsedRate < 0) {
                invalidShippingRate = true;
            }
        }
    }

    const rawMinTransit = hasExplicitValue(product.min_transit_time)
        ? product.min_transit_time
        : hasExplicitValue(activePolicy?.default_min_transit_time)
          ? activePolicy?.default_min_transit_time
          : null;
    const rawMaxTransit = hasExplicitValue(product.max_transit_time)
        ? product.max_transit_time
        : hasExplicitValue(activePolicy?.default_max_transit_time)
          ? activePolicy?.default_max_transit_time
          : null;

    const minTransitParsed = parseTransitBound(rawMinTransit);
    const maxTransitParsed = parseTransitBound(rawMaxTransit);
    const minTransitTime = minTransitParsed.value;
    const maxTransitTime = maxTransitParsed.value;
    const transitOrderInvalid =
        minTransitTime !== null && maxTransitTime !== null && minTransitTime > maxTransitTime;
    const invalidTransitTime = minTransitParsed.invalid || maxTransitParsed.invalid || transitOrderInvalid;
    const hasCompleteTransitTime =
        !invalidTransitTime &&
        minTransitTime !== null &&
        maxTransitTime !== null &&
        minTransitTime <= maxTransitTime;

    const canEmitShippingDetails =
        !invalidShippingRate &&
        (shippingMode === 'free' || (shippingMode === 'fixed' && shippingRate !== null && shippingRate >= 0));

    return {
        shippingMode,
        shippingRate,
        shippingLabel,
        shippingPolicyId,
        shippingWeightKg,
        effectiveWeightKg,
        shippingLengthCm,
        shippingWidthCm,
        shippingHeightCm,
        hasDimensions,
        invalidDimensions,
        invalidShippingRate,
        minTransitTime,
        maxTransitTime,
        invalidTransitTime,
        hasCompleteTransitTime,
        canEmitShippingDetails,
        usesMerchantShippingPolicy: true,
    };
}

function normalizeOptionalEnum<T extends string>(raw: unknown, allowed: readonly T[]): T | null {
    if (typeof raw !== 'string') return null;
    const normalized = raw.trim().toLowerCase();
    return (allowed as readonly string[]).includes(normalized) ? (normalized as T) : null;
}

/**
 * Consolida a oferta completa do produto para Google Merchant, Schema.org e diagnóstico.
 */
export function resolveMerchantOffer(
    product: MerchantProductInput,
    options?: Pick<MerchantValidationOptions, 'siteUrl' | 'activeCampaign' | 'now' | 'shippingPolicy'>
): ResolvedMerchantOffer {
    const siteUrl = (options?.siteUrl || siteConfig.appUrl).trim().replace(/\/+$/, '');
    const now = options?.now ?? Date.now();
    const id = String(product.id);
    const numericId = Number(product.id);
    const merchantEnabled = product.merchant_enabled !== false;

    const baseName = cleanMerchantText(product.nome);
    const title = cleanMerchantText(product.merchant_title) || baseName;
    const description = cleanMerchantText(product.merchant_description) || cleanMerchantText(product.descricao) || title;
    const slug = getCanonicalProductSlug({ id: product.id, nome: product.nome, slug: product.slug });
    const link = `${siteUrl}/produto/${slug}`;

    const images = resolveMerchantImages(product, siteUrl);
    const pricing = resolveMerchantPricing(product, options?.activeCampaign, now);
    const availabilityInfo = resolveMerchantAvailability(product, now);
    const condition = normalizeOptionalEnum(product.condition, MERCHANT_CONDITIONS) ?? 'new';

    const categoriaNome = cleanMerchantText(product.categoriaNome ?? product.categorias?.nome) || null;
    const taxonomy = getProductTaxonomy(title || baseName, categoriaNome);
    const googleProductCategory = cleanMerchantText(product.google_product_category) || taxonomy.googleCategoryPath;
    const productType = cleanMerchantText(product.product_type) || taxonomy.productType;

    const identifiers = resolveMerchantIdentifiers(product);
    const handlingTime = resolveMerchantHandlingTime(product);
    const shipping = resolveMerchantShipping(product, options?.shippingPolicy);

    const color = cleanMerchantText(product.color) || null;
    const size = cleanMerchantText(product.size) || null;
    const gender = normalizeOptionalEnum(product.gender, MERCHANT_GENDERS);
    const ageGroup = normalizeOptionalEnum(product.age_group, MERCHANT_AGE_GROUPS);
    const material = cleanMerchantText(product.material) || null;
    const pattern = cleanMerchantText(product.pattern) || null;
    const itemGroupId = cleanMerchantText(product.item_group_id) || null;

    const customLabels: [string | null, string | null, string | null, string | null, string | null] = [
        cleanMerchantText(product.custom_label_0) || null,
        cleanMerchantText(product.custom_label_1) || null,
        cleanMerchantText(product.custom_label_2) || null,
        cleanMerchantText(product.custom_label_3) || null,
        cleanMerchantText(product.custom_label_4) || null,
    ];

    return {
        id,
        numericId,
        merchantEnabled,
        title,
        description,
        slug,
        link,
        imageLink: images.imageLink,
        additionalImageLinks: images.additionalImageLinks,
        merchantImageInvalid: images.merchantImageInvalid,
        condition,
        conditionSchemaOrg: mapConditionToSchemaOrg(condition),
        availability: availabilityInfo.availability,
        availabilityDate: availabilityInfo.availabilityDate,
        availabilitySchemaOrg: mapAvailabilityToSchemaOrg(availabilityInfo.availability),
        inconsistentWithStock: availabilityInfo.inconsistentWithStock,
        availabilityDateExpired: availabilityInfo.availabilityDateExpired,
        manufacturingMode: availabilityInfo.manufacturingMode,
        regularPrice: pricing.regularPrice,
        effectivePrice: pricing.effectivePrice,
        salePrice: pricing.salePrice,
        salePriceEffectiveDate: pricing.salePriceEffectiveDate,
        hasInvalidPrice: pricing.hasInvalidPrice,
        hasInvalidPromo: pricing.hasInvalidPromo,
        pixPriceDiffersFromFeed: pricing.pixPriceDiffersFromFeed,
        pixPrice: pricing.pixPrice,
        categoriaNome,
        googleCategoryId: taxonomy.googleCategoryId,
        googleProductCategory,
        schemaCategory: taxonomy.schemaCategory,
        productType,
        brand: identifiers.brand,
        manufacturer: identifiers.manufacturer,
        gtin: identifiers.gtin,
        rawGtin: identifiers.rawGtin,
        hasInvalidGtin: identifiers.hasInvalidGtin,
        mpn: identifiers.mpn,
        identifierExists: identifiers.identifierExists,
        inconsistentIdentifiers: identifiers.inconsistentIdentifiers,
        minHandlingTime: handlingTime.minHandlingTime,
        maxHandlingTime: handlingTime.maxHandlingTime,
        invalidHandlingTime: handlingTime.invalidHandlingTime,
        shippingMode: shipping.shippingMode,
        shippingRate: shipping.shippingRate,
        shippingLabel: shipping.shippingLabel,
        shippingPolicyId: shipping.shippingPolicyId,
        shippingWeightKg: shipping.shippingWeightKg,
        effectiveWeightKg: shipping.effectiveWeightKg,
        shippingLengthCm: shipping.shippingLengthCm,
        shippingWidthCm: shipping.shippingWidthCm,
        shippingHeightCm: shipping.shippingHeightCm,
        hasDimensions: shipping.hasDimensions,
        invalidDimensions: shipping.invalidDimensions,
        invalidShippingRate: shipping.invalidShippingRate,
        minTransitTime: shipping.minTransitTime,
        maxTransitTime: shipping.maxTransitTime,
        invalidTransitTime: shipping.invalidTransitTime,
        hasCompleteTransitTime: shipping.hasCompleteTransitTime,
        canEmitShippingDetails: shipping.canEmitShippingDetails,
        usesMerchantShippingPolicy: shipping.usesMerchantShippingPolicy,
        color,
        size,
        gender,
        ageGroup,
        material,
        pattern,
        itemGroupId,
        customLabels,
    };
}

function hasPromotionalOrCapsTitle(title: string): boolean {
    if (!title) return false;
    if (PROMOTIONAL_TITLE_REGEX.test(title)) {
        return true;
    }
    if (title.length >= 10) {
        const letters = title.replace(/[^a-zA-ZÀ-ÿ]/g, '');
        if (letters.length > 0) {
            const uppercaseCount = (letters.match(/[A-ZÀ-Ý]/g) ?? []).length;
            if (uppercaseCount / letters.length > 0.45) {
                return true;
            }
        }
    }
    return false;
}

/**
 * Executa auditoria completa de conformidade Merchant Center para um produto.
 */
export function validateMerchantProduct(
    product: MerchantProductInput,
    options?: MerchantValidationOptions
): MerchantProductDiagnostic {
    const resolved = resolveMerchantOffer(product, options);
    const issues: MerchantDiagnosticIssue[] = [];

    if (!resolved.merchantEnabled) {
        issues.push({
            code: 'MERCHANT_DISABLED',
            severity: 'info',
            field: 'merchant_enabled',
            message: 'Produto desabilitado manualmente para o feed do Google Merchant.',
        });
    }

    if (options?.duplicateId) {
        issues.push({
            code: 'DUPLICATE_ID',
            severity: 'error',
            field: 'id',
            message: `ID duplicado detectado no catálogo (${resolved.id}).`,
        });
    }

    if (resolved.merchantImageInvalid) {
        issues.push({
            code: 'INVALID_MERCHANT_IMAGE_URL',
            severity: 'error',
            field: 'merchant_image_url',
            message: 'A URL em merchant_image_url é inválida, aponta para vídeo ou utiliza storage legado morto.',
        });
    }

    if (!resolved.imageLink) {
        issues.push({
            code: 'MISSING_MAIN_IMAGE',
            severity: 'error',
            field: 'image_link',
            message: 'Produto sem imagem principal válida para o Google Merchant.',
        });
    }

    if (resolved.hasInvalidPrice) {
        issues.push({
            code: 'INVALID_PRICE',
            severity: 'error',
            field: 'preco',
            message: 'Preço regular ausente ou inválido (deve ser maior que zero).',
        });
    }

    if (resolved.hasInvalidPromo) {
        issues.push({
            code: 'INVALID_SALE_PRICE',
            severity: 'error',
            field: 'preco_promocional',
            message: 'Preço promocional inválido (deve ser maior que zero e menor que o preço regular).',
        });
    }

    if (resolved.availability === 'preorder' && !resolved.availabilityDate) {
        issues.push({
            code: 'MISSING_PREORDER_DATE',
            severity: 'error',
            field: 'availability_date',
            message: 'availability_date é obrigatório quando availability é preorder.',
        });
    }

    if (resolved.availability === 'backorder' && !resolved.availabilityDate) {
        issues.push({
            code: 'MISSING_BACKORDER_DATE',
            severity: 'error',
            field: 'availability_date',
            message:
                'Produtos temporariamente em reposição (backorder) exigem data prevista de envio (availability_date). Para produtos personalizados ou fabricados sob encomenda com prazo regular, utilize availability = in_stock e defina min_handling_time/max_handling_time.',
        });
    }

    if (
        (resolved.availability === 'preorder' || resolved.availability === 'backorder') &&
        resolved.availabilityDate &&
        resolved.availabilityDateExpired
    ) {
        issues.push({
            code: 'EXPIRED_AVAILABILITY_DATE',
            severity: 'warning',
            field: 'availability_date',
            message:
                'A data prevista de disponibilidade (availability_date) já expirou; atualize para em estoque ou defina uma nova data futura.',
        });
    }

    if (resolved.invalidHandlingTime) {
        issues.push({
            code: 'INVALID_HANDLING_TIME',
            severity: 'error',
            field: 'min_handling_time',
            message: 'Prazo de manuseio inválido (valores inteiros entre 0 e 365, com mínimo <= máximo).',
        });
    }

    if (resolved.invalidShippingRate) {
        issues.push({
            code: 'INVALID_SHIPPING_RATE',
            severity: 'error',
            field: 'shipping_rate',
            message:
                'Valor de frete inválido para a modalidade configurada (frete fixo exige valor numérico >= 0; modalidades manuais/calculadas não aceitam valor negativo).',
        });
    }

    if (resolved.invalidTransitTime) {
        issues.push({
            code: 'INVALID_TRANSIT_TIME',
            severity: 'error',
            field: 'min_transit_time',
            message: 'Prazo de trânsito inválido (valores inteiros entre 0 e 365 dias, com mínimo <= máximo).',
        });
    }

    if (resolved.invalidDimensions) {
        issues.push({
            code: 'INVALID_DIMENSIONS',
            severity: 'error',
            field: 'shipping_length',
            message:
                'Dimensões da embalagem inválidas (shipping_length, shipping_width e shipping_height devem ser maiores que zero em cm).',
        });
    }

    if (resolved.hasInvalidGtin) {
        issues.push({
            code: 'INVALID_GTIN',
            severity: 'error',
            field: 'gtin',
            message: 'GTIN informado é inválido pelo padrão GS1 (8, 12, 13 ou 14 dígitos e dígito verificador Mod-10).',
        });
    }

    if (resolved.inconsistentIdentifiers) {
        issues.push({
            code: 'INCONSISTENT_IDENTIFIERS',
            severity: 'error',
            field: 'identifier_exists',
            message: 'Inconsistência entre identifier_exists e os identificadores informados (gtin, brand e mpn).',
        });
    }

    if (resolved.inconsistentWithStock) {
        issues.push({
            code: 'INCONSISTENT_AVAILABILITY',
            severity: 'error',
            field: 'availability',
            message: 'availability diverge do campo em_estoque (in_stock com em_estoque=false ou out_of_stock com em_estoque=true).',
        });
    }

    // Warnings de qualidade e otimização
    if (resolved.title.length > 150) {
        issues.push({
            code: 'TITLE_TOO_LONG',
            severity: 'warning',
            field: 'merchant_title',
            message: `Título excede 150 caracteres (${resolved.title.length} caracteres).`,
        });
    }

    if (hasPromotionalOrCapsTitle(resolved.title)) {
        issues.push({
            code: 'TITLE_PROMOTIONAL_OR_CAPS',
            severity: 'warning',
            field: 'merchant_title',
            message: 'Título contém termos promocionais ou excesso de letras maiúsculas.',
        });
    }

    if (!resolved.brand) {
        issues.push({
            code: 'MISSING_BRAND',
            severity: 'warning',
            field: 'brand',
            message: 'Marca (brand) não informada; atributo recomendado para melhor ranqueamento.',
        });
    }

    const hasExplicitCategory = Boolean(
        product.categoria_id ||
            resolved.categoriaNome ||
            cleanMerchantText(product.google_product_category) ||
            cleanMerchantText(product.product_type)
    );
    if (!hasExplicitCategory) {
        issues.push({
            code: 'MISSING_CATEGORY',
            severity: 'warning',
            field: 'google_product_category',
            message: 'Produto sem categoria explícita na loja ou taxonomia Merchant configurada.',
        });
    }

    if (resolved.description.length < 30) {
        issues.push({
            code: 'INCOMPLETE_DESCRIPTION',
            severity: 'warning',
            field: 'merchant_description',
            message: 'Descrição muito curta (mínimo recomendado de 30 caracteres).',
        });
    }

    if (
        resolved.googleProductCategory.startsWith('Apparel & Accessories') &&
        (!resolved.gender || !resolved.ageGroup || !resolved.color || !resolved.size)
    ) {
        issues.push({
            code: 'INCOMPLETE_APPAREL_ATTRIBUTES',
            severity: 'warning',
            field: 'gender',
            message: 'Produtos de Vestuário/Calçados exigem gender, age_group, color e size preenchidos.',
        });
    }

    const validVariantOptions = Array.isArray(product.variants?.opcoes)
        ? product.variants.opcoes.map((opt) => cleanMerchantText(String(opt ?? ''))).filter(Boolean)
        : [];
    if (validVariantOptions.length > 1 && !resolved.itemGroupId) {
        issues.push({
            code: 'INCOMPLETE_VARIANTS',
            severity: 'warning',
            field: 'item_group_id',
            message: 'Produto possui múltiplas variantes sem item_group_id configurado.',
        });
    }

    if (resolved.pixPriceDiffersFromFeed) {
        issues.push({
            code: 'PIX_PRICE_DIFFERS_FROM_FEED',
            severity: 'warning',
            field: 'preco_pix',
            message: 'Preço PIX é inferior ao preço do feed (feed exibe preço no cartão/à vista padrão para evitar divergência).',
        });
    }

    if (resolved.shippingWeightKg === null) {
        issues.push({
            code: 'MISSING_WEIGHT',
            severity: 'warning',
            field: 'weight',
            message: 'Peso real (weight) não informado; usando estimativa automática por nome do produto.',
        });
    }

    if (!resolved.hasDimensions) {
        issues.push({
            code: 'MISSING_DIMENSIONS',
            severity: 'warning',
            field: 'shipping_length',
            message:
                'Dimensões reais (shipping_length, shipping_width, shipping_height) não informadas; frete e feed permanecem sem cubagem real.',
        });
    }

    if (!resolved.shippingLabel) {
        issues.push({
            code: 'MISSING_SHIPPING_LABEL',
            severity: 'warning',
            field: 'shipping_label',
            message:
                'shipping_label não informado; associe um rótulo para vincular o produto às políticas reais de frete do Merchant Center em vez de estimativas genéricas.',
        });
    }

    if (resolved.identifierExists === null) {
        issues.push({
            code: 'UNVERIFIED_IDENTIFIERS',
            severity: 'warning',
            field: 'identifier_exists',
            message:
                'Identificadores comerciais pendentes de confirmação (defina Marca+MPN, GTIN ou marque explicitamente que o item não possui identificadores).',
        });
    }

    const errors = issues.filter((issue) => issue.severity === 'error');
    const warnings = issues.filter((issue) => issue.severity === 'warning');
    const infos = issues.filter((issue) => issue.severity === 'info');

    const eligibleForFeed = resolved.merchantEnabled && errors.length === 0;
    const status: MerchantProductStatus = !resolved.merchantEnabled
        ? 'disabled'
        : errors.length > 0
          ? 'error'
          : warnings.length > 0
            ? 'warning'
            : 'valid';

    return {
        id: resolved.id,
        numericId: resolved.numericId,
        title: resolved.title,
        link: resolved.link,
        merchantEnabled: resolved.merchantEnabled,
        eligibleForFeed,
        status,
        issues,
        errors,
        warnings,
        infos,
        resolved,
    };
}

/**
 * Audita todo o catálogo, detectando IDs duplicados e consolidando métricas de saúde Merchant.
 */
export function validateMerchantCatalog(
    products: MerchantProductInput[],
    options?: MerchantCatalogValidationOptions
): MerchantCatalogDiagnostic {
    const now = options?.now ?? Date.now();
    const seenIds = new Set<string>();
    const items: MerchantProductDiagnostic[] = [];
    const issueCounts: Partial<Record<MerchantIssueCode, number>> = {};

    let eligibleCount = 0;
    let validCount = 0;
    let warningCount = 0;
    let errorCount = 0;
    let disabledCount = 0;

    for (const product of products) {
        const idKey = String(product.id);
        const duplicateId = seenIds.has(idKey);
        seenIds.add(idKey);

        const resolvedPolicy = resolveProductShippingPolicy(product, options);

        const diagnostic = validateMerchantProduct(product, {
            ...options,
            shippingPolicy: resolvedPolicy,
            now,
            duplicateId,
        });

        items.push(diagnostic);

        if (diagnostic.eligibleForFeed) eligibleCount += 1;
        if (diagnostic.status === 'valid') validCount += 1;
        else if (diagnostic.status === 'warning') warningCount += 1;
        else if (diagnostic.status === 'error') errorCount += 1;
        else if (diagnostic.status === 'disabled') disabledCount += 1;

        for (const issue of diagnostic.issues) {
            issueCounts[issue.code] = (issueCounts[issue.code] ?? 0) + 1;
        }
    }

    return {
        generatedAt: new Date(now).toISOString(),
        totalProducts: products.length,
        eligibleCount,
        validCount,
        warningCount,
        errorCount,
        disabledCount,
        issueCounts,
        items,
    };
}
