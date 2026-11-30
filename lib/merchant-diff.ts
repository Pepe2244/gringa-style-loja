import { getCanonicalProductSlug } from '../utils/slugify.ts';
import {
    isProductPromoActive,
    roundCurrency,
    type ActiveCampaignForPricing,
} from './checkout-pricing.ts';
import {
    cleanMerchantText,
    formatMerchantImageUrl,
    type MerchantAvailability,
    type MerchantIssueCode,
    type MerchantProductInput,
} from './merchant.ts';
import { buildGoogleMerchantFeedXml } from './merchant-xml.ts';
import { siteConfig } from './site-config.ts';

const XML_ENTITY_UNESCAPE: Record<string, string> = {
    '&lt;': '<',
    '&gt;': '>',
    '&amp;': '&',
    '&apos;': "'",
    '&#39;': "'",
    '&quot;': '"',
    '&#34;': '"',
};

function unescapeXmlBasic(value: string): string {
    return value.replace(/&(?:lt|gt|amp|apos|#39|quot|#34);/g, (entity) => XML_ENTITY_UNESCAPE[entity] ?? entity);
}

/**
 * Extrai todos os valores `<g:id>...</g:id>` de um XML RSS/Atom do Google Merchant em ordem de aparição.
 */
export function parseFeedXmlItemIds(xml: string): string[] {
    if (!xml) return [];
    const ids: string[] = [];
    const regex = /<g:id>([\s\S]*?)<\/g:id>/gi;
    let match: RegExpExecArray | null = regex.exec(xml);
    while (match !== null) {
        const value = unescapeXmlBasic(match[1].trim());
        if (value) {
            ids.push(value);
        }
        match = regex.exec(xml);
    }
    return ids;
}

export interface LegacyFeedItemSummary {
    id: string;
    title: string;
    link: string;
    imageLink: string;
    price: number;
    salePrice: number | null;
    availability: 'in_stock';
    brand: string;
    mpn: string;
    gtin: string | null;
    identifierExists: 'yes' | 'no';
}

/**
 * Reproduz o comportamento legado do Merchant 1.0 para fins de comparação pré-rollout e preservação de IDs.
 */
export function buildLegacyFeedSnapshot(
    products: MerchantProductInput[],
    options?: { siteUrl?: string; now?: number }
): LegacyFeedItemSummary[] {
    const siteUrl = (options?.siteUrl || siteConfig.appUrl).trim().replace(/\/+$/, '');
    const now = options?.now ?? Date.now();
    const snapshot: LegacyFeedItemSummary[] = [];

    for (const product of products) {
        if (product.em_estoque !== true) continue;

        const rawPrice = Number(product.preco);
        if (!Number.isFinite(rawPrice) || rawPrice <= 0) continue;
        const price = roundCurrency(rawPrice);

        const rawImages: unknown[] = [
            ...(Array.isArray(product.media_urls) ? product.media_urls : []),
            ...(Array.isArray(product.imagens) ? product.imagens : []),
        ];
        let imageLink: string | null = null;
        for (const candidate of rawImages) {
            const formatted = formatMerchantImageUrl(candidate, siteUrl);
            if (formatted) {
                imageLink = formatted;
                break;
            }
        }
        if (!imageLink) continue;

        const id = String(product.id);
        const title = cleanMerchantText(product.nome);
        const slug = getCanonicalProductSlug({ id: product.id, nome: product.nome, slug: product.slug });
        const link = `${siteUrl}/produto/${slug}`;

        const rawPromo =
            product.preco_promocional !== null &&
            product.preco_promocional !== undefined &&
            String(product.preco_promocional).trim() !== ''
                ? Number(product.preco_promocional)
                : null;
        const promoActive =
            rawPromo !== null &&
            Number.isFinite(rawPromo) &&
            rawPromo > 0 &&
            rawPromo < price &&
            isProductPromoActive(
                {
                    preco: price,
                    preco_promocional: rawPromo,
                    inicio_promocao: product.inicio_promocao ?? null,
                    fim_promocao: product.fim_promocao ?? null,
                },
                now
            );
        const salePrice = promoActive && rawPromo !== null ? roundCurrency(rawPromo) : null;

        const brand = cleanMerchantText(product.marca) || 'Gringa Style';
        const mpn = `GS-${id.padStart(3, '0')}`;
        const rawGtin13 = cleanMerchantText(product.gtin13).replace(/[\s-]/g, '');
        const gtin = /^\d{8,14}$/.test(rawGtin13) ? rawGtin13 : null;
        const identifierExists: 'yes' | 'no' = gtin ? 'yes' : 'no';

        snapshot.push({
            id,
            title,
            link,
            imageLink,
            price,
            salePrice,
            availability: 'in_stock',
            brand,
            mpn,
            gtin,
            identifierExists,
        });
    }

    return snapshot;
}

export interface MerchantFeedFieldDiff {
    field: string;
    before: string | null;
    after: string | null;
}

export interface MerchantFeedModifiedItem {
    id: string;
    title: string;
    changes: MerchantFeedFieldDiff[];
}

export interface MerchantFeedBlockedItem {
    id: string;
    title: string;
    reasons: string[];
    codes: MerchantIssueCode[];
}

export interface MerchantFeedDiffReport {
    generatedAt: string;
    legacyCount: number;
    modernCount: number;
    preservedCount: number;
    idPreservationRate: number;
    added: Array<{ id: string; title: string; availability: MerchantAvailability }>;
    removedByDisable: Array<{ id: string; title: string }>;
    blockedByValidation: MerchantFeedBlockedItem[];
    modified: MerchantFeedModifiedItem[];
    brandReadiness: { confirmed: number; missing: number; total: number; percent: number };
}

/**
 * Compara o snapshot legado (Merchant 1.0) com o feed moderno (Merchant 2.0) destacando preservação de IDs,
 * itens adicionados/removidos/bloqueados, alterações de atributos e prontidão de marcas.
 */
export function compareLegacyAndModernFeeds(
    products: MerchantProductInput[],
    options?: {
        siteUrl?: string;
        activeCampaign?: ActiveCampaignForPricing | null;
        now?: number;
        expandVariants?: boolean;
    }
): MerchantFeedDiffReport {
    const siteUrl = (options?.siteUrl || siteConfig.appUrl).trim().replace(/\/+$/, '');
    const now = options?.now ?? Date.now();

    const legacyItems = buildLegacyFeedSnapshot(products, { siteUrl, now });
    const legacyById = new Map<string, LegacyFeedItemSummary>(legacyItems.map((item) => [item.id, item]));

    const modernFeed = buildGoogleMerchantFeedXml(products, {
        siteUrl,
        activeCampaign: options?.activeCampaign,
        now,
        expandVariants: options?.expandVariants,
    });

    const modernIds = parseFeedXmlItemIds(modernFeed.xml);
    const modernIdSet = new Set(modernIds);

    const preservedCount = legacyItems.filter((item) => modernIdSet.has(item.id)).length;
    const idPreservationRate =
        legacyItems.length > 0 ? Number(((preservedCount / legacyItems.length) * 100).toFixed(2)) : 100;

    const added: Array<{ id: string; title: string; availability: MerchantAvailability }> = [];
    const removedByDisable: Array<{ id: string; title: string }> = [];
    const blockedByValidation: MerchantFeedBlockedItem[] = [];
    const modified: MerchantFeedModifiedItem[] = [];

    let confirmedBrandCount = 0;

    for (const diag of modernFeed.diagnostic.items) {
        if (diag.resolved.brand) {
            confirmedBrandCount += 1;
        }

        const legacy = legacyById.get(diag.id);

        if (!diag.merchantEnabled) {
            if (legacy) {
                removedByDisable.push({ id: diag.id, title: diag.title });
            }
            continue;
        }

        if (!diag.eligibleForFeed) {
            blockedByValidation.push({
                id: diag.id,
                title: diag.title,
                reasons: diag.errors.map((err) => err.message),
                codes: diag.errors.map((err) => err.code),
            });
            continue;
        }

        if (!legacy) {
            added.push({
                id: diag.id,
                title: diag.title,
                availability: diag.resolved.availability,
            });
            continue;
        }

        const fieldPairs: Array<[string, string | null, string | null]> = [
            ['title', legacy.title, diag.resolved.title],
            ['link', legacy.link, diag.resolved.link],
            ['image_link', legacy.imageLink, diag.resolved.imageLink],
            ['price', legacy.price.toFixed(2), diag.resolved.regularPrice.toFixed(2)],
            [
                'sale_price',
                legacy.salePrice !== null ? legacy.salePrice.toFixed(2) : null,
                diag.resolved.salePrice !== null ? diag.resolved.salePrice.toFixed(2) : null,
            ],
            ['availability', legacy.availability, diag.resolved.availability],
            ['brand', legacy.brand, diag.resolved.brand],
            ['mpn', legacy.mpn, diag.resolved.mpn],
            ['gtin', legacy.gtin, diag.resolved.gtin],
            ['identifier_exists', legacy.identifierExists, diag.resolved.identifierExists],
        ];

        const changes: MerchantFeedFieldDiff[] = [];
        for (const [field, before, after] of fieldPairs) {
            if (before !== after) {
                changes.push({ field, before, after });
            }
        }

        if (changes.length > 0) {
            modified.push({
                id: diag.id,
                title: diag.resolved.title,
                changes,
            });
        }
    }

    const total = modernFeed.diagnostic.items.length;
    const missing = total - confirmedBrandCount;
    const percent = total > 0 ? Number(((confirmedBrandCount / total) * 100).toFixed(2)) : 100;

    return {
        generatedAt: new Date(now).toISOString(),
        legacyCount: legacyItems.length,
        modernCount: modernFeed.itemCount,
        preservedCount,
        idPreservationRate,
        added,
        removedByDisable,
        blockedByValidation,
        modified,
        brandReadiness: {
            confirmed: confirmedBrandCount,
            missing,
            total,
            percent,
        },
    };
}
