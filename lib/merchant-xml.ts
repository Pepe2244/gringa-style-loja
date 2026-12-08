import { buildVariantProductUrl, buildVariantQuerySlug } from '../utils/variantSelection.ts';
import type { ActiveCampaignForPricing } from './checkout-pricing.ts';
import { siteConfig } from './site-config.ts';
import {
    cleanMerchantText,
    validateMerchantCatalog,
    validateMerchantProduct,
    type MerchantCatalogDiagnostic,
    type MerchantProductDiagnostic,
    type MerchantProductInput,
    type MerchantValidationOptions,
    type ShippingPolicyLookup,
    type ShippingPolicyRecord,
} from './merchant.ts';

const INVALID_XML_CONTROL_CHARS = /[\x00-\x08\x0B\x0C\x0E-\x1F]/g;

/**
 * Escapa texto para inclusão segura em nós XML do Google Merchant Center.
 */
export function escapeXml(unsafe?: string | null): string {
    if (!unsafe) return '';
    return String(unsafe)
        .replace(INVALID_XML_CONTROL_CHARS, '')
        .replace(/[<>&'"]/g, (char) => {
            switch (char) {
                case '<':
                    return '&lt;';
                case '>':
                    return '&gt;';
                case '&':
                    return '&amp;';
                case "'":
                    return '&apos;';
                case '"':
                    return '&quot;';
                default:
                    return char;
            }
        });
}

function appendVariantTitle(baseTitle: string, option: string): string {
    const suffix = ` (${option})`;
    const maxLen = 150;
    if (baseTitle.length + suffix.length <= maxLen) {
        return `${baseTitle}${suffix}`;
    }
    if (suffix.length >= maxLen) {
        return `${baseTitle}${suffix}`.slice(0, maxLen).trim();
    }
    const truncatedBase = baseTitle.slice(0, maxLen - suffix.length).trimEnd();
    return `${truncatedBase}${suffix}`;
}

function renderSingleItemXml(
    diagnostic: MerchantProductDiagnostic,
    overrides: {
        itemId: string;
        itemTitle: string;
        link?: string;
        color?: string | null;
        size?: string | null;
        isExpandedVariant?: boolean;
    }
): string {
    const { resolved } = diagnostic;
    const itemTitle = overrides.itemTitle.slice(0, 150);
    const description = resolved.description.slice(0, 5000);

    const lines: string[] = [
        '        <item>',
        `            <g:id>${escapeXml(overrides.itemId)}</g:id>`,
    ];

    if (resolved.itemGroupId) {
        lines.push(`            <g:item_group_id>${escapeXml(resolved.itemGroupId)}</g:item_group_id>`);
    }

    lines.push(
        `            <g:title>${escapeXml(itemTitle)}</g:title>`,
        `            <g:description>${escapeXml(description)}</g:description>`,
        `            <g:link>${escapeXml(overrides.link ?? resolved.link)}</g:link>`,
        `            <g:image_link>${escapeXml(resolved.imageLink)}</g:image_link>`
    );

    for (const img of resolved.additionalImageLinks) {
        lines.push(`            <g:additional_image_link>${escapeXml(img)}</g:additional_image_link>`);
    }

    lines.push(
        `            <g:condition>${resolved.condition}</g:condition>`,
        `            <g:availability>${resolved.availability}</g:availability>`
    );

    if (
        resolved.availabilityDate &&
        (resolved.availability === 'preorder' || resolved.availability === 'backorder')
    ) {
        lines.push(`            <g:availability_date>${escapeXml(resolved.availabilityDate)}</g:availability_date>`);
    }

    lines.push(`            <g:price>${resolved.regularPrice.toFixed(2)} BRL</g:price>`);

    if (resolved.salePrice !== null) {
        lines.push(`            <g:sale_price>${resolved.salePrice.toFixed(2)} BRL</g:sale_price>`);
        if (resolved.salePriceEffectiveDate) {
            lines.push(
                `            <g:sale_price_effective_date>${escapeXml(resolved.salePriceEffectiveDate)}</g:sale_price_effective_date>`
            );
        }
    }

    lines.push(
        `            <g:google_product_category>${escapeXml(resolved.googleProductCategory)}</g:google_product_category>`,
        `            <g:product_type>${escapeXml(resolved.productType)}</g:product_type>`
    );

    if (resolved.brand) {
        lines.push(`            <g:brand>${escapeXml(resolved.brand)}</g:brand>`);
    }

    if (!overrides.isExpandedVariant && resolved.identifierExists === 'yes') {
        if (resolved.gtin) {
            lines.push(`            <g:gtin>${escapeXml(resolved.gtin)}</g:gtin>`);
        }
        if (resolved.mpn) {
            lines.push(`            <g:mpn>${escapeXml(resolved.mpn)}</g:mpn>`);
        }
    }

    if (
        resolved.identifierExists !== null &&
        !(overrides.isExpandedVariant && resolved.identifierExists === 'yes')
    ) {
        lines.push(`            <g:identifier_exists>${resolved.identifierExists}</g:identifier_exists>`);
    }

    lines.push(
        `            <g:min_handling_time>${resolved.minHandlingTime}</g:min_handling_time>`,
        `            <g:max_handling_time>${resolved.maxHandlingTime}</g:max_handling_time>`
    );

    if (resolved.shippingWeightKg !== null) {
        lines.push(`            <g:shipping_weight>${resolved.shippingWeightKg.toFixed(3)} kg</g:shipping_weight>`);
    }

    if (!resolved.invalidDimensions) {
        if (resolved.shippingLengthCm !== null) {
            lines.push(`            <g:shipping_length>${resolved.shippingLengthCm.toFixed(2)} cm</g:shipping_length>`);
        }
        if (resolved.shippingWidthCm !== null) {
            lines.push(`            <g:shipping_width>${resolved.shippingWidthCm.toFixed(2)} cm</g:shipping_width>`);
        }
        if (resolved.shippingHeightCm !== null) {
            lines.push(`            <g:shipping_height>${resolved.shippingHeightCm.toFixed(2)} cm</g:shipping_height>`);
        }
    }

    if (resolved.shippingLabel) {
        lines.push(`            <g:shipping_label>${escapeXml(resolved.shippingLabel)}</g:shipping_label>`);
    }

    if (resolved.canEmitShippingDetails) {
        const serviceLabel = resolved.shippingMode === 'free' ? 'Frete Grátis' : 'Frete Fixo';
        lines.push(
            '            <g:shipping>',
            '                <g:country>BR</g:country>',
            `                <g:service>${escapeXml(serviceLabel)}</g:service>`,
            `                <g:price>${(resolved.shippingRate ?? 0).toFixed(2)} BRL</g:price>`
        );
        if (
            resolved.hasCompleteTransitTime &&
            resolved.minTransitTime !== null &&
            resolved.maxTransitTime !== null
        ) {
            lines.push(
                `                <g:min_transit_time>${resolved.minTransitTime}</g:min_transit_time>`,
                `                <g:max_transit_time>${resolved.maxTransitTime}</g:max_transit_time>`
            );
        }
        lines.push('            </g:shipping>');
    }

    const itemColor = overrides.color ?? resolved.color;
    const itemSize = overrides.size ?? resolved.size;

    if (itemColor) {
        lines.push(`            <g:color>${escapeXml(itemColor)}</g:color>`);
    }
    if (itemSize) {
        lines.push(`            <g:size>${escapeXml(itemSize)}</g:size>`);
    }
    if (resolved.gender) {
        lines.push(`            <g:gender>${resolved.gender}</g:gender>`);
    }
    if (resolved.ageGroup) {
        lines.push(`            <g:age_group>${resolved.ageGroup}</g:age_group>`);
    }
    if (resolved.material) {
        lines.push(`            <g:material>${escapeXml(resolved.material)}</g:material>`);
    }
    if (resolved.pattern) {
        lines.push(`            <g:pattern>${escapeXml(resolved.pattern)}</g:pattern>`);
    }

    resolved.customLabels.forEach((label, index) => {
        if (label) {
            lines.push(`            <g:custom_label_${index}>${escapeXml(label)}</g:custom_label_${index}>`);
        }
    });

    lines.push('        </item>');
    return lines.join('\n');
}

function normalizeExpandedProductIdSet(
    ids?: ReadonlyArray<number | string> | ReadonlySet<number | string>
): Set<string> | null {
    if (!ids) return null;
    const normalized = new Set<string>();
    for (const value of ids) {
        const str = String(value ?? '').trim();
        if (str) {
            normalized.add(str);
        }
    }
    return normalized.size > 0 ? normalized : null;
}

function buildItemsFromDiagnostic(
    diagnostic: MerchantProductDiagnostic,
    product: MerchantProductInput,
    expandVariants = false,
    expandProductIds?: ReadonlySet<string> | null
): { xml: string; count: number } | null {
    if (!diagnostic.eligibleForFeed) return null;

    const { resolved } = diagnostic;
    const rawOptions = Array.isArray(product.variants?.opcoes)
        ? product.variants.opcoes.map((opt) => cleanMerchantText(String(opt ?? ''))).filter(Boolean)
        : [];
    const shouldExpandForProduct =
        expandVariants ||
        Boolean(
            expandProductIds &&
                (expandProductIds.has(resolved.id) ||
                    (resolved.numericId !== null && expandProductIds.has(String(resolved.numericId))))
        );

    if (shouldExpandForProduct && resolved.itemGroupId && rawOptions.length > 1) {
        const variantType = cleanMerchantText(product.variants?.tipo).toLowerCase();
        const isSizeType = ['tamanho', 'size', 'numeracao', 'numeração'].includes(variantType);
        const isColorType = ['cor', 'color'].includes(variantType);

        const seenIds = new Set<string>();
        const renderedItems: string[] = [];

        rawOptions.forEach((option, index) => {
            const optionSlug = buildVariantQuerySlug(option, index);
            let itemId = `${resolved.id}-${optionSlug}`;
            if (seenIds.has(itemId)) {
                itemId = `${itemId}-${index + 1}`;
            }
            seenIds.add(itemId);

            const itemTitle =
                !isSizeType && !isColorType ? appendVariantTitle(resolved.title, option) : resolved.title;
            const itemLink = buildVariantProductUrl(resolved.link, option, index);

            renderedItems.push(
                renderSingleItemXml(diagnostic, {
                    itemId,
                    itemTitle,
                    link: itemLink,
                    color: isColorType ? option : resolved.color,
                    size: isSizeType ? option : resolved.size,
                    isExpandedVariant: true,
                })
            );
        });

        return {
            xml: renderedItems.join('\n'),
            count: renderedItems.length,
        };
    }

    return {
        xml: renderSingleItemXml(diagnostic, {
            itemId: resolved.id,
            itemTitle: resolved.title,
        }),
        count: 1,
    };
}

/**
 * Gera o(s) nó(s) `<item>` XML para um único produto caso seja elegível para o Google Merchant.
 */
export function buildGoogleMerchantItemXml(
    product: MerchantProductInput,
    options?: Omit<MerchantValidationOptions, 'duplicateId'> & { expandVariants?: boolean }
): string | null {
    const diagnostic = validateMerchantProduct(product, options);
    const rendered = buildItemsFromDiagnostic(diagnostic, product, options?.expandVariants === true);
    return rendered ? rendered.xml : null;
}

export interface MerchantFeedXmlOptions {
    siteUrl?: string;
    activeCampaign?: ActiveCampaignForPricing | null;
    shippingPolicy?: ShippingPolicyRecord | null;
    shippingPoliciesById?: ShippingPolicyLookup;
    shippingPoliciesByLabel?: ShippingPolicyLookup;
    now?: number;
    expandVariants?: boolean;
    expandVariantProductIds?: ReadonlyArray<number | string> | ReadonlySet<number | string>;
}

export interface MerchantFeedXmlResult {
    xml: string;
    diagnostic: MerchantCatalogDiagnostic;
    itemCount: number;
}

/**
 * Gera o feed RSS 2.0 completo do Google Merchant Center a partir de um catálogo de produtos.
 */
export function buildGoogleMerchantFeedXml(
    products: MerchantProductInput[],
    options?: MerchantFeedXmlOptions
): MerchantFeedXmlResult {
    const siteUrl = (options?.siteUrl || siteConfig.appUrl).trim().replace(/\/+$/, '');
    const expandVariants = options?.expandVariants === true;
    const expandProductIds = normalizeExpandedProductIdSet(options?.expandVariantProductIds);
    const diagnostic = validateMerchantCatalog(products, {
        siteUrl,
        activeCampaign: options?.activeCampaign,
        shippingPolicy: options?.shippingPolicy,
        shippingPoliciesById: options?.shippingPoliciesById,
        shippingPoliciesByLabel: options?.shippingPoliciesByLabel,
        now: options?.now,
    });

    const itemChunks: string[] = [];
    let itemCount = 0;

    diagnostic.items.forEach((itemDiagnostic, index) => {
        const rendered = buildItemsFromDiagnostic(
            itemDiagnostic,
            products[index],
            expandVariants,
            expandProductIds
        );
        if (rendered) {
            itemChunks.push(rendered.xml);
            itemCount += rendered.count;
        }
    });

    const itemsXml = itemChunks.join('\n');
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss xmlns:g="http://base.google.com/ns/1.0" version="2.0">
    <channel>
        <title>Gringa Style</title>
        <link>${escapeXml(siteUrl)}</link>
        <description>Catálogo Oficial de Produtos Gringa Style</description>
${itemsXml}
    </channel>
</rss>`;

    return {
        xml,
        diagnostic,
        itemCount,
    };
}

export const MERCHANT_EXPAND_VARIANT_IDS_ENV = 'MERCHANT_EXPAND_VARIANT_IDS';
export const MERCHANT_PILOT_VARIANT_PRODUCT_ID = 14 as const;

/**
 * Habilita a expansão seletiva do piloto apenas quando MERCHANT_EXPAND_VARIANT_IDS
 * for exatamente "14". Ausente, vazia ou qualquer outro valor mantém o feed padrão intacto.
 */
export function resolveMerchantPilotExpandProductIds(
    rawValue?: string | null
): readonly [14] | undefined {
    return rawValue === String(MERCHANT_PILOT_VARIANT_PRODUCT_ID)
        ? [MERCHANT_PILOT_VARIANT_PRODUCT_ID]
        : undefined;
}
