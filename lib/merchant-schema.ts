import { isProductPromoActive, type ActiveCampaignForPricing } from './checkout-pricing.ts';
import {
    cleanMerchantText,
    resolveManufacturingMode,
    resolveMerchantOffer,
    type MerchantProductInput,
    type ResolvedMerchantOffer,
    type ShippingPolicyRecord,
} from './merchant.ts';
import { siteConfig } from './site-config.ts';

const DEFAULT_VALID_FROM = '2026-01-01';
const DEFAULT_PRICE_VALID_UNTIL = '2027-12-31';

const CUSTOM_MASK_KEYWORDS = [
    'personalizada',
    'personalizado',
    'sob encomenda',
    'couro',
    'caldeira',
    'sand croco',
    'modelo 2027',
];

function normalizeSearchableText(value?: string | null): string {
    return cleanMerchantText(value)
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');
}

function formatUtcDate(date: Date): string {
    return date.toISOString().split('T')[0];
}

function resolveOfferDates(dateInput?: string | null): { validFrom: string; priceValidUntil: string } {
    if (!dateInput) {
        return {
            validFrom: DEFAULT_VALID_FROM,
            priceValidUntil: DEFAULT_PRICE_VALID_UNTIL,
        };
    }

    const parsed = new Date(dateInput);
    if (Number.isNaN(parsed.getTime())) {
        return {
            validFrom: DEFAULT_VALID_FROM,
            priceValidUntil: DEFAULT_PRICE_VALID_UNTIL,
        };
    }

    const validFrom = formatUtcDate(parsed);
    const until = new Date(Date.UTC(parsed.getUTCFullYear() + 1, parsed.getUTCMonth(), parsed.getUTCDate()));
    const untilStr = formatUtcDate(until);

    return {
        validFrom,
        priceValidUntil: untilStr < DEFAULT_PRICE_VALID_UNTIL ? DEFAULT_PRICE_VALID_UNTIL : untilStr,
    };
}

function resolveFutureUtcDate(dateInput?: string | null, now = Date.now()): string | null {
    if (!dateInput) return null;
    const parsed = new Date(dateInput);
    if (Number.isNaN(parsed.getTime()) || parsed.getTime() <= now) return null;
    return formatUtcDate(parsed);
}

export type MerchantSchemaProductInput = MerchantProductInput & {
    created_at?: string | null;
    updated_at?: string | null;
};

export interface BuildProductJsonLdOptions {
    siteUrl?: string;
    referenceDate?: string;
    activeCampaign?: ActiveCampaignForPricing | null;
    shippingPolicy?: ShippingPolicyRecord | null;
    now?: number;
    includeContextAndId?: boolean;
}

/**
 * Identifica máscaras de solda personalizadas/sob encomenda alinhadas à Seção 3 de `/devolucao-e-reembolso`.
 */
export function isPersonalizedCustomProduct(product: MerchantProductInput): boolean {
    const label0 = normalizeSearchableText(product.custom_label_0);
    const label4 = normalizeSearchableText(product.custom_label_4);
    const title = normalizeSearchableText(product.merchant_title ?? product.nome);
    const category = normalizeSearchableText(
        product.categoriaNome ?? product.categorias?.nome ?? product.product_type
    );
    const tagsText = Array.isArray(product.tags)
        ? product.tags.map((tag) => normalizeSearchableText(String(tag ?? ''))).join(' ')
        : '';

    const combinedText = `${title} ${category} ${tagsText}`.trim();
    const isAccessoryForMask =
        label0 === 'acessorios_mascaras' ||
        label0 === 'lentes' ||
        title.includes('carneira') ||
        title.includes('lente') ||
        category.includes('carneira') ||
        category.includes('lente');

    const isWeldingMask =
        !isAccessoryForMask &&
        (label0 === 'mascaras' || title.includes('mascara') || category.includes('mascara'));

    if (!isWeldingMask) {
        return false;
    }

    if (label4 === 'sob_encomenda') {
        return true;
    }

    if (resolveManufacturingMode(product) !== 'pronta_entrega') {
        return CUSTOM_MASK_KEYWORDS.some((keyword) => combinedText.includes(keyword));
    }

    return false;
}

/**
 * Constrói `MerchantReturnPolicy` diferenciando máscaras personalizadas sob encomenda (Seção 3)
 * dos demais produtos com direito de arrependimento de 7 dias (Seção 1).
 */
export function buildMerchantReturnPolicy(
    product: MerchantProductInput,
    siteUrl = siteConfig.appUrl
): Record<string, unknown> {
    const normalizedSiteUrl = (siteUrl || siteConfig.appUrl).trim().replace(/\/+$/, '');
    const returnLink = `${normalizedSiteUrl}/devolucao-e-reembolso`;

    if (isPersonalizedCustomProduct(product)) {
        return {
            '@type': 'MerchantReturnPolicy',
            applicableCountry: 'BR',
            returnPolicyCategory: 'https://schema.org/MerchantReturnNotPermitted',
            merchantReturnLink: returnLink,
        };
    }

    return {
        '@type': 'MerchantReturnPolicy',
        applicableCountry: 'BR',
        returnPolicyCategory: 'https://schema.org/MerchantReturnFiniteReturnWindow',
        merchantReturnDays: 7,
        returnMethod: 'https://schema.org/ReturnByMail',
        returnFees: 'https://schema.org/FreeReturn',
        merchantReturnLink: returnLink,
    };
}

/**
 * Emite `OfferShippingDetails` apenas quando há frete determinístico (`free` ou `fixed` válido),
 * omitindo completamente o bloco quando o frete é manual ou calculado por CEP.
 */
export function buildConditionalShippingDetails(
    resolved: ResolvedMerchantOffer
): Record<string, unknown> | null {
    if (!resolved.canEmitShippingDetails || resolved.shippingRate === null) {
        return null;
    }

    const deliveryTime: Record<string, unknown> = {
        '@type': 'ShippingDeliveryTime',
        handlingTime: {
            '@type': 'QuantitativeValue',
            minValue: resolved.minHandlingTime,
            maxValue: resolved.maxHandlingTime,
            unitCode: 'd',
        },
    };

    if (
        resolved.hasCompleteTransitTime &&
        resolved.minTransitTime !== null &&
        resolved.maxTransitTime !== null
    ) {
        deliveryTime.transitTime = {
            '@type': 'QuantitativeValue',
            minValue: resolved.minTransitTime,
            maxValue: resolved.maxTransitTime,
            unitCode: 'd',
        };
    }

    return {
        '@type': 'OfferShippingDetails',
        shippingRate: {
            '@type': 'MonetaryAmount',
            value: resolved.shippingRate.toFixed(2),
            currency: 'BRL',
        },
        shippingDestination: {
            '@type': 'DefinedRegion',
            addressCountry: 'BR',
        },
        deliveryTime,
    };
}

function resolveSchemaPriceValidUntil(
    product: Pick<
        MerchantSchemaProductInput,
        'preco_promocional' | 'inicio_promocao' | 'fim_promocao' | 'created_at' | 'updated_at'
    >,
    resolved: ResolvedMerchantOffer,
    referenceDate: string | undefined,
    activeCampaign: ActiveCampaignForPricing | null | undefined,
    now: number
): { validFrom: string; priceValidUntil: string } {
    const baseDates = resolveOfferDates(referenceDate || product.updated_at || product.created_at);

    if (resolved.salePrice === null) {
        return baseDates;
    }

    const rawPromo =
        product.preco_promocional !== null && product.preco_promocional !== undefined
            ? Number(product.preco_promocional)
            : null;

    const productPromoIsWinning =
        rawPromo !== null &&
        Number.isFinite(rawPromo) &&
        isProductPromoActive(
            {
                preco: resolved.regularPrice,
                preco_promocional: rawPromo,
                inicio_promocao: product.inicio_promocao ?? null,
                fim_promocao: product.fim_promocao ?? null,
            },
            now
        ) &&
        rawPromo <= resolved.effectivePrice;

    const promoEnd = productPromoIsWinning
        ? resolveFutureUtcDate(product.fim_promocao, now) ??
          resolveFutureUtcDate(activeCampaign?.data_fim, now)
        : resolveFutureUtcDate(activeCampaign?.data_fim, now) ??
          resolveFutureUtcDate(product.fim_promocao, now);

    return {
        validFrom: baseDates.validFrom,
        priceValidUntil: promoEnd ?? baseDates.priceValidUntil,
    };
}

/**
 * Gera JSON-LD Schema.org `Product` + `Offer` alinhado ao Google Merchant Center e Search Console.
 */
export function buildProductJsonLd(
    product: MerchantSchemaProductInput,
    options?: BuildProductJsonLdOptions
): Record<string, unknown> {
    const siteUrl = (options?.siteUrl || siteConfig.appUrl).trim().replace(/\/+$/, '');
    const now = options?.now ?? Date.now();
    const resolved = resolveMerchantOffer(product, {
        siteUrl,
        activeCampaign: options?.activeCampaign,
        shippingPolicy: options?.shippingPolicy,
        now,
    });

    const images = resolved.imageLink
        ? [resolved.imageLink, ...resolved.additionalImageLinks]
        : [`${siteUrl}/imagens/logo_gringa_style.png`];

    const { validFrom, priceValidUntil } = resolveSchemaPriceValidUntil(
        product,
        resolved,
        options?.referenceDate,
        options?.activeCampaign,
        now
    );

    const effectivePriceStr = resolved.effectivePrice.toFixed(2);
    const regularPriceStr = resolved.regularPrice.toFixed(2);
    const shippingDetails = buildConditionalShippingDetails(resolved);

    const offer: Record<string, unknown> = {
        '@type': 'Offer',
        url: resolved.link,
        priceCurrency: 'BRL',
        price: effectivePriceStr,
        itemCondition: resolved.conditionSchemaOrg,
        availability: resolved.availabilitySchemaOrg,
        validFrom,
        priceValidUntil,
        hasMerchantReturnPolicy: buildMerchantReturnPolicy(product, siteUrl),
        ...(shippingDetails ? { shippingDetails } : {}),
        seller: {
            '@type': 'Organization',
            name: 'Gringa Style',
            url: siteUrl,
        },
        ...(resolved.salePrice !== null
            ? {
                  priceSpecification: [
                      {
                          '@type': 'UnitPriceSpecification',
                          price: regularPriceStr,
                          priceCurrency: 'BRL',
                          priceType: 'https://schema.org/ListPrice',
                      },
                      {
                          '@type': 'UnitPriceSpecification',
                          price: effectivePriceStr,
                          priceCurrency: 'BRL',
                          priceType: 'https://schema.org/SalePrice',
                      },
                  ],
              }
            : {}),
    };

    const descriptionText =
        cleanMerchantText(product.merchant_description) ||
        cleanMerchantText(product.descricao) ||
        `Compre ${resolved.title} com qualidade profissional e envio para todo o Brasil na Gringa Style.`;

    const gtinProps: Record<string, string> = {};
    if (resolved.gtin && resolved.identifierExists === 'yes') {
        if (resolved.gtin.length === 13) {
            gtinProps.gtin13 = resolved.gtin;
        } else {
            gtinProps.gtin = resolved.gtin;
        }
    }

    return {
        ...(options?.includeContextAndId
            ? {
                  '@context': 'https://schema.org',
                  '@id': `${resolved.link}#product`,
              }
            : {}),
        '@type': 'Product',
        name: resolved.title,
        description: descriptionText,
        image: images.length === 1 && !options?.includeContextAndId ? images[0] : images,
        url: resolved.link,
        sku: resolved.id,
        category: resolved.schemaCategory,
        ...(resolved.brand ? { brand: { '@type': 'Brand', name: resolved.brand } } : {}),
        ...(resolved.manufacturer
            ? { manufacturer: { '@type': 'Organization', name: resolved.manufacturer } }
            : {}),
        ...(resolved.mpn && resolved.identifierExists === 'yes' ? { mpn: resolved.mpn } : {}),
        ...gtinProps,
        ...(resolved.color ? { color: resolved.color } : {}),
        ...(resolved.size ? { size: resolved.size } : {}),
        ...(resolved.material ? { material: resolved.material } : {}),
        offers: offer,
    };
}
