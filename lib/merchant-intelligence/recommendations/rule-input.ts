/**
 * Merchant 3.0 Beta — entrada das regras de recomendação (interface plana, sem I/O).
 * `null` significa DESCONHECIDO: nunca gera recomendação de falha (desconhecido != zero).
 */
import type {
    DataConfidenceResult,
    Recommendation,
    RecommendationSeverity,
    ShippingDiagnostic,
    TechnicalHealthResult,
} from '../types.ts';

export type NormalizedGoogleStatus = 'approved' | 'limited' | 'disapproved' | 'pending' | 'unknown' | 'not_synced';

export interface RuleGoogleIssue {
    code: string;
    severity?: string | null;
    description?: string | null;
}

export interface RecommendationRuleInput {
    productId: number;
    productName?: string | null;
    identifiers: {
        gtin: string | null;
        gtinValid: boolean | null; // null = não validado
        mpn: string | null;
        brand: string | null;
        /** false = produto declara não possuir identificador (identifier_exists=false). */
        identifierExists: boolean | null;
    };
    pricing: {
        price: number | null;
        salePrice: number | null;
        pixPrice: number | null;
    };
    stock: {
        inStock: boolean | null;
        quantity: number | null;
        /** Divergência local x Merchant/feed; null = desconhecido. */
        availabilityMismatch: boolean | null;
    };
    /** null = não avaliado; [] = nada faltando. */
    missingCommercialAttributes: string[] | null;
    seo: {
        titleLength: number | null;
        descriptionLength: number | null;
        imageCount: number | null;
    };
    schemaOrgIssues: string[] | null;
    shipping: ShippingDiagnostic | null;
    merchantStatus: NormalizedGoogleStatus;
    merchantIssues: RuleGoogleIssue[];
    technical: TechnicalHealthResult | null;
    confidence: DataConfidenceResult | null;
    commerceReadiness: { ready: boolean | null; blockers: string[] } | null;
    dataObservedAt: string | null;
    /** Dias para considerar dado velho (padrão 7). */
    staleAfterDays?: number;
}

/** Recomendação persistida: Recommendation + campos auxiliares de decisão humana/histórico. */
export interface StoredRecommendation extends Recommendation {
    /** Severidade vigente no momento do "ignorar" (para detectar escalonamento). */
    ignoredAtSeverity?: RecommendationSeverity | null;
    /** Nota de sistema (ex.: motivo de reabertura). */
    note?: string | null;
    reopenCount?: number;
}
