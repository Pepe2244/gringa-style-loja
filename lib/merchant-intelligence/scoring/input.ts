/**
 * Entrada normalizada de pontuação. O coordenador preenche a partir das linhas reais
 * (produtos, merchant_product_status, merchant_issues, shipping diagnostic). Campo `null`
 * = desconhecido/ausente na fonte; nunca é inventado.
 */
import type { ScoreDimensionId, ShippingDiagnostic } from '../types.ts';

export type GoogleApproval = 'approved' | 'disapproved' | 'pending' | 'limited' | 'unknown';

export interface ScoringGoogleIssue {
    code: string;
    severity: 'error' | 'warning' | 'info';
    attribute?: string | null;
}

export interface ProductScoringCatalog {
    name: string | null;
    slug: string | null;
    description: string | null;
    price: number | null;
    promoPrice: number | null;
    promoStart: string | null;
    promoEnd: string | null;
    inStock: boolean | null;
    /** `in_stock` | `out_of_stock` | `preorder` | `backorder` | null (campo availability do produto). */
    availability: string | null;
    imageCount: number;
    hasMainImage: boolean;
    googleProductCategory: string | null;
    productType: string | null;
    condition: string | null;
    brand: string | null;
    gtin: string | null;
    mpn: string | null;
    /** identifier_exists: false = declarado sem identificadores; null = não declarado. */
    identifierExists: boolean | null;
    /** Atributos de variação. Só são exigidos quando `requiresApparelAttributes`. */
    color: string | null;
    size: string | null;
    gender: string | null;
    ageGroup: string | null;
    material: string | null;
    requiresApparelAttributes: boolean;
    createdAt: string | null;
    updatedAt: string | null;
}

export interface ProductScoringGoogle {
    approval: GoogleApproval;
    /** Produto encontrado no Google. null = não sabemos. */
    associated: boolean | null;
    /** A resposta da API estava completa (paginação/destinos)? Ausência só vale se true. */
    responseComplete: boolean | null;
    /** Issues observadas? false => não sabemos se há issues. */
    issuesObserved: boolean;
    issues: ScoringGoogleIssue[];
    observedAt: string | null;
}

export interface ProductScoringSeoSchema {
    /** JSON-LD Product presente na página (validado). null = não verificado. */
    jsonLdProduct: boolean | null;
    /** Offer do JSON-LD válido (preço/moeda/availability). */
    jsonLdOfferValid: boolean | null;
    observedAt: string | null;
}

/** Concordância entre fontes: true=concordam, false=divergem, null=não comparável. */
export interface ProductScoringConsistency {
    priceMatchesGoogle: boolean | null;
    availabilityMatchesGoogle: boolean | null;
    titleMatchesGoogle: boolean | null;
    identifiersMatchGoogle: boolean | null;
    feedMatchesCatalog: boolean | null;
}

export interface ProductScoringInput {
    productId: number;
    catalog: ProductScoringCatalog;
    google: ProductScoringGoogle | null;
    shipping: ShippingDiagnostic | null;
    /** Quando a cotação/diagnóstico de frete foi observado. */
    shippingObservedAt: string | null;
    seoSchema: ProductScoringSeoSchema | null;
    consistency: ProductScoringConsistency | null;
}

export function emptyConsistency(): ProductScoringConsistency {
    return {
        priceMatchesGoogle: null,
        availabilityMatchesGoogle: null,
        titleMatchesGoogle: null,
        identifiersMatchGoogle: null,
        feedMatchesCatalog: null,
    };
}

/** Atribui cada issue do Google a UMA dimensão (evita dupla penalização). */
export function classifyGoogleIssue(issue: ScoringGoogleIssue): ScoreDimensionId {
    const text = `${issue.code} ${issue.attribute ?? ''}`.toLowerCase();
    if (/gtin|mpn|brand|identifier|identificador|marca/.test(text)) return 'identifiers';
    if (/shipping|frete|weight|peso|handling|transit|dimension|delivery/.test(text)) return 'logistics';
    if (/price|preco|preço|availability|disponib|stock|estoque|sale_price/.test(text)) return 'price_availability';
    if (/structured_data|schema|json.?ld|title|description|titulo|título|descri/.test(text)) return 'seo_schema';
    if (/color|size|gender|age_group|material|pattern|category|condition|image|imagem|product_type/.test(text)) {
        return 'commercial_attributes';
    }
    return 'google_status';
}
