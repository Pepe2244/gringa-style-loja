import {
    buildVariantProductUrl,
    buildVariantQuerySlug,
    getEffectiveVariantImageMap,
    resolveVariantImageUrl,
    type VariantWithOptionalImages,
} from '../utils/variantSelection.ts';
import type { ActiveCampaignForPricing } from './checkout-pricing.ts';
import { siteConfig } from './site-config.ts';
import {
    cleanMerchantText,
    formatMerchantImageUrl,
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

function cleanVariantOptionDisplayLabel(option: string): string {
    return option.replace(/\.+$/, '').trim() || option.trim();
}

function appendVariantTitleSuffix(baseTitle: string, optionLabel: string): string {
    const cleanLabel = cleanVariantOptionDisplayLabel(optionLabel);
    const suffix = cleanLabel.includes('(') || cleanLabel.includes(')') ? ` - ${cleanLabel}` : ` (${cleanLabel})`;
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
        imageLink?: string | null;
        additionalImageLinks?: string[];
        color?: string | null;
        size?: string | null;
        pattern?: string | null;
        itemGroupTitle?: string | null;
        variantOptions?: ReadonlyArray<{ name: string; value: string }>;
        isExpandedVariant?: boolean;
    }
): string {
    const { resolved } = diagnostic;
    const itemTitle = overrides.itemTitle.slice(0, 150);
    const description = resolved.description.slice(0, 5000);
    const itemImageLink = overrides.imageLink !== undefined ? overrides.imageLink : resolved.imageLink;
    const itemAdditionalImageLinks =
        overrides.additionalImageLinks !== undefined ? overrides.additionalImageLinks : resolved.additionalImageLinks;

    const lines: string[] = [
        '        <item>',
        `            <g:id>${escapeXml(overrides.itemId)}</g:id>`,
    ];

    if (resolved.itemGroupId) {
        lines.push(`            <g:item_group_id>${escapeXml(resolved.itemGroupId)}</g:item_group_id>`);
    }
    if (overrides.itemGroupTitle) {
        lines.push(`            <g:item_group_title>${escapeXml(overrides.itemGroupTitle.slice(0, 150))}</g:item_group_title>`);
    }

    lines.push(
        `            <g:title>${escapeXml(itemTitle)}</g:title>`,
        `            <g:description>${escapeXml(description)}</g:description>`,
        `            <g:link>${escapeXml(overrides.link ?? resolved.link)}</g:link>`,
        `            <g:image_link>${escapeXml(itemImageLink)}</g:image_link>`
    );

    for (const img of itemAdditionalImageLinks) {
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

    const itemColor = overrides.color !== undefined ? overrides.color : resolved.color;
    const itemSize = overrides.size !== undefined ? overrides.size : resolved.size;
    const itemPattern = overrides.pattern !== undefined ? overrides.pattern : resolved.pattern;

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
    if (itemPattern) {
        lines.push(`            <g:pattern>${escapeXml(itemPattern)}</g:pattern>`);
    }

    if (overrides.variantOptions && overrides.variantOptions.length > 0) {
        for (const vo of overrides.variantOptions) {
            lines.push(
                '            <g:variant_option>',
                `                <g:name>${escapeXml(vo.name.slice(0, 250))}</g:name>`,
                `                <g:value>${escapeXml(vo.value.slice(0, 250))}</g:value>`,
                '            </g:variant_option>'
            );
        }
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

export type VariantAttributeMappingStrategy =
    | 'size'
    | 'color'
    | 'model_and_size'
    | 'model_or_theme'
    | 'color_and_pattern'
    | 'fallback';

export interface ResolvedExpandedVariantAttributes {
    itemTitle: string;
    itemGroupTitle: string | null;
    color: string | null;
    size: string | null;
    pattern: string | null;
    variantOptions: Array<{ name: string; value: string }>;
    mappingStrategy: VariantAttributeMappingStrategy;
}

const PRODUCT_32_THEME_VALUES: Record<string, string> = {
    'dragon-ball-laranja': 'Dragon Ball (Laranja)',
    'coringa-roxo': 'Coringa (Roxo)',
    'serpente-verde': 'Serpente (Verde)',
    'one-piece-pirata': 'One Piece (Pirata)',
    'portal-dimensional': 'Portal Dimensional',
    'rick-and-morty-consumivel': 'Rick and Morty (Consumível)',
    pokebola: 'Pokébola',
    'tubulacao-industrial-verde-azul': 'Tubulação Industrial (Verde/Azul)',
};

const PRODUCT_33_COLOR_PATTERN_MAPPINGS: Record<string, { color: string; pattern: string }> = {
    'vermelha-mandala': { color: 'Vermelha', pattern: 'Mandala' },
    'azul-abstrato': { color: 'Azul', pattern: 'Abstrato' },
    'preta-caveiras-mexicanas': { color: 'Preta', pattern: 'Caveiras Mexicanas' },
};

/**
 * Mapeia os atributos estruturados (`title`, `color`, `size`, `pattern`, `variant_option`)
 * de uma opção expandida sem inventar dados ausentes no catálogo.
 */
export function resolveExpandedVariantAttributes(
    diagnostic: MerchantProductDiagnostic,
    product: Pick<MerchantProductInput, 'variants'>,
    option: string,
    optionSlug: string
): ResolvedExpandedVariantAttributes {
    const { resolved } = diagnostic;
    const variantType = cleanMerchantText(product.variants?.tipo).toLowerCase();
    const cleanLabel = cleanVariantOptionDisplayLabel(option);

    if (['tamanho', 'tamanhos', 'size', 'sizes', 'numeracao', 'numeração'].includes(variantType)) {
        return {
            itemTitle: resolved.title,
            itemGroupTitle: null,
            color: resolved.color,
            size: option,
            pattern: resolved.pattern,
            variantOptions: [],
            mappingStrategy: 'size',
        };
    }

    if (['cor', 'cores', 'color', 'colors'].includes(variantType)) {
        return {
            itemTitle: resolved.title,
            itemGroupTitle: null,
            color: option,
            size: resolved.size,
            pattern: resolved.pattern,
            variantOptions: [],
            mappingStrategy: 'color',
        };
    }

    if (resolved.numericId === 13 || variantType === 'modelo e tamanho') {
        const match = cleanLabel.match(/^(.+?)\s*-\s*(P|M|G|GG|XG|XGG|EXG)$/i);
        if (match) {
            const model = match[1].trim();
            const size = match[2].trim().toUpperCase();
            return {
                itemTitle: appendVariantTitleSuffix(resolved.title, `${model} - ${size}`),
                itemGroupTitle: null,
                color: resolved.color,
                size,
                pattern: model,
                variantOptions: [],
                mappingStrategy: 'model_and_size',
            };
        }

        return {
            itemTitle: appendVariantTitleSuffix(resolved.title, cleanLabel),
            itemGroupTitle: null,
            color: resolved.color,
            size: null,
            pattern: cleanLabel,
            variantOptions: [],
            mappingStrategy: 'model_and_size',
        };
    }

    if (resolved.numericId === 32 || variantType === 'modelo / tema') {
        const themeValue = PRODUCT_32_THEME_VALUES[optionSlug] ?? cleanLabel;
        return {
            itemTitle: appendVariantTitleSuffix(resolved.title, themeValue),
            itemGroupTitle: resolved.title,
            color: null,
            size: resolved.size,
            pattern: null,
            variantOptions: [{ name: 'Tema', value: themeValue }],
            mappingStrategy: 'model_or_theme',
        };
    }

    if (resolved.numericId === 33 || variantType === 'cor / estampa') {
        const mappedColorPattern = PRODUCT_33_COLOR_PATTERN_MAPPINGS[optionSlug];
        if (mappedColorPattern) {
            return {
                itemTitle: appendVariantTitleSuffix(resolved.title, cleanLabel),
                itemGroupTitle: null,
                color: mappedColorPattern.color,
                size: resolved.size,
                pattern: mappedColorPattern.pattern,
                variantOptions: [],
                mappingStrategy: 'color_and_pattern',
            };
        }

        const parensMatch = cleanLabel.match(/^([^()]+?)\s*\(([^()]+?)\)$/);
        if (parensMatch) {
            return {
                itemTitle: appendVariantTitleSuffix(resolved.title, cleanLabel),
                itemGroupTitle: null,
                color: parensMatch[1].trim(),
                size: resolved.size,
                pattern: parensMatch[2].trim(),
                variantOptions: [],
                mappingStrategy: 'color_and_pattern',
            };
        }

        return {
            itemTitle: appendVariantTitleSuffix(resolved.title, cleanLabel),
            itemGroupTitle: null,
            color: resolved.color,
            size: resolved.size,
            pattern: cleanLabel,
            variantOptions: [],
            mappingStrategy: 'color_and_pattern',
        };
    }

    return {
        itemTitle: appendVariantTitleSuffix(resolved.title, cleanLabel),
        itemGroupTitle: null,
        color: resolved.color,
        size: resolved.size,
        pattern: resolved.pattern,
        variantOptions: [],
        mappingStrategy: 'fallback',
    };
}

export const PRODUCT_33_EXCLUDED_XML_IMAGE_URLS: ReadonlySet<string> = new Set([
    'https://pub-564d2f4b7a4d46f0a354513cc782519c.r2.dev/1793454628937-IMG_3128.webp',
]);

function buildVariantImageOverrides(
    resolved: MerchantProductDiagnostic['resolved'],
    product: MerchantProductInput,
    option: string,
    siteUrl: string
): { imageLink?: string; additionalImageLinks?: string[] } {
    const variantsWithImages = product.variants as VariantWithOptionalImages | null | undefined;
    const rawVariantImage = resolveVariantImageUrl(variantsWithImages, option, resolved.numericId);
    if (!rawVariantImage) {
        return {};
    }

    const formattedVariantImage = formatMerchantImageUrl(rawVariantImage, siteUrl);
    if (!formattedVariantImage || PRODUCT_33_EXCLUDED_XML_IMAGE_URLS.has(formattedVariantImage)) {
        return {};
    }

    // Produto #33 (Máscara de Caldeira): cada foto da galeria pertence a uma estampa específica
    // (além de duplicatas/marca d'água e da foto promocional "SÓ R$ 420").
    // Emite apenas a foto confirmada da variante sem additional_image_link cruzado.
    if (resolved.numericId === 33) {
        return {
            imageLink: formattedVariantImage,
            additionalImageLinks: [],
        };
    }

    const effectiveMap = getEffectiveVariantImageMap(variantsWithImages, resolved.numericId);
    const otherVariantImages = new Set<string>();
    for (const url of Object.values(effectiveMap)) {
        const formattedOther = formatMerchantImageUrl(url, siteUrl);
        if (formattedOther && formattedOther !== formattedVariantImage) {
            otherVariantImages.add(formattedOther);
        }
    }

    const additionalImageLinks: string[] = [];
    const seen = new Set<string>([formattedVariantImage, ...otherVariantImages]);

    for (const candidate of [resolved.imageLink, ...resolved.additionalImageLinks]) {
        if (candidate && !seen.has(candidate)) {
            seen.add(candidate);
            additionalImageLinks.push(candidate);
            if (additionalImageLinks.length >= 10) break;
        }
    }

    return {
        imageLink: formattedVariantImage,
        additionalImageLinks,
    };
}

function buildItemsFromDiagnostic(
    diagnostic: MerchantProductDiagnostic,
    product: MerchantProductInput,
    expandVariants = false,
    expandProductIds?: ReadonlySet<string> | null,
    siteUrl = siteConfig.appUrl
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
        const seenIds = new Set<string>();
        const renderedItems: string[] = [];

        rawOptions.forEach((option, index) => {
            const optionSlug = buildVariantQuerySlug(option, index);
            let itemId = `${resolved.id}-${optionSlug}`;
            if (seenIds.has(itemId)) {
                itemId = `${itemId}-${index + 1}`;
            }
            seenIds.add(itemId);

            const attrs = resolveExpandedVariantAttributes(diagnostic, product, option, optionSlug);
            const itemLink = buildVariantProductUrl(resolved.link, option, index);
            const imageOverrides = buildVariantImageOverrides(resolved, product, option, siteUrl);

            renderedItems.push(
                renderSingleItemXml(diagnostic, {
                    itemId,
                    itemTitle: attrs.itemTitle,
                    itemGroupTitle: attrs.itemGroupTitle,
                    link: itemLink,
                    ...imageOverrides,
                    color: attrs.color,
                    size: attrs.size,
                    pattern: attrs.pattern,
                    variantOptions: attrs.variantOptions,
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
    const siteUrl = (options?.siteUrl || siteConfig.appUrl).trim().replace(/\/+$/, '');
    const diagnostic = validateMerchantProduct(product, options);
    const rendered = buildItemsFromDiagnostic(diagnostic, product, options?.expandVariants === true, undefined, siteUrl);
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
            expandProductIds,
            siteUrl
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
export const MERCHANT_GENERAL_EXPAND_MODE = 'validated' as const;
export const MERCHANT_VALIDATED_VARIANT_PRODUCT_IDS = [14, 22, 24, 33] as const;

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

/**
 * Resolve o conjunto de IDs com expansão de variantes habilitada a partir de `MERCHANT_EXPAND_VARIANT_IDS`:
 * - `"14"`: preserva o piloto da Artist Series (`[14]`)
 * - `"validated"`: habilita os 4 grupos validados (`[14, 22, 24, 33]`)
 * - qualquer outro valor (ausente, vazio, espaços, lista arbitrária, `"all"`, etc.): mantém o feed padrão intacto.
 */
export function resolveMerchantExpandVariantProductIds(
    rawValue?: string | null
): readonly number[] | undefined {
    if (rawValue === String(MERCHANT_PILOT_VARIANT_PRODUCT_ID)) {
        return [MERCHANT_PILOT_VARIANT_PRODUCT_ID];
    }
    if (rawValue === MERCHANT_GENERAL_EXPAND_MODE) {
        return [...MERCHANT_VALIDATED_VARIANT_PRODUCT_IDS];
    }
    return undefined;
}
