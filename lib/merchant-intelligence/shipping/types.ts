/**
 * Merchant 3.0 Beta — Agente 3 (Shipping Intelligence): tipos locais.
 * Contratos compartilhados (ShippingDiagnostic, ShippingQuoteCacheKeyInput, ShippingFlagSource)
 * vêm de ../types.ts (propriedade do coordenador). Aqui só há extensões do módulo.
 * Sem imports de runtime; compatível com Cloudflare Workers.
 */
import type { ShippingDiagnostic, ShippingFlagSource, ShippingQuoteCacheKeyInput } from '../types';

export type { ShippingDiagnostic, ShippingFlagSource, ShippingQuoteCacheKeyInput };

export type ShippingMode = 'manual' | 'fixed' | 'free' | 'calculated';

/** Subconjunto das colunas de `produtos` usadas pelo diagnóstico (valores crus, podem vir como string do PostgREST). */
export interface ProductShippingInput {
    id: number;
    nome?: string | null;
    weight?: number | string | null;
    shipping_length?: number | string | null;
    shipping_width?: number | string | null;
    shipping_height?: number | string | null;
    shipping_mode?: string | null;
    shipping_rate?: number | string | null;
    shipping_label?: string | null;
    shipping_policy_id?: string | null;
    min_handling_time?: number | string | null;
    max_handling_time?: number | string | null;
    min_transit_time?: number | string | null;
    max_transit_time?: number | string | null;
}

export interface ShippingPolicyRegionalRateInput {
    region: string;
    rate: number | string | null;
    min_transit_time: number | string | null;
    max_transit_time: number | string | null;
    notes?: string | null;
}

export interface ShippingPolicyInput {
    id: string;
    name?: string;
    shipping_label: string;
    shipping_mode: string;
    default_rate: number | string | null;
    default_min_transit_time: number | string | null;
    default_max_transit_time: number | string | null;
    regional_rates?: ShippingPolicyRegionalRateInput[] | null;
    active?: boolean;
}

export type ShippingPolicyLookup =
    | ShippingPolicyInput[]
    | {
          byId?: Map<string, ShippingPolicyInput> | Record<string, ShippingPolicyInput>;
          byLabel?: Map<string, ShippingPolicyInput> | Record<string, ShippingPolicyInput>;
      };

/** Diagnóstico estendido: é um ShippingDiagnostic (contrato) + detalhes do módulo. */
export interface ShippingDiagnosticDetailed extends ShippingDiagnostic {
    resolvedMode: ShippingMode | null; // null = sem modo resolvível (nunca inventado)
    modeOrigin: 'product' | 'policy' | 'default_manual' | 'none';
    policyId: string | null;
    policyResolved: boolean;
    policyIssue: 'not_found' | 'inactive' | null;
    /** Taxa efetiva só quando há evidência (free=0, fixed=valor válido). calculated/manual => null. */
    effectiveRate: number | null;
    transitTime: { minDays: number | null; maxDays: number | null; origin: 'product' | 'policy' | 'regional_policy' | 'none' };
    /** Prazo de produção/fabricação (handling) NUNCA é somado ao trânsito. */
    productionTimeSeparatedFromTransit: true;
    /** Pacote real completo e válido (peso + 3 dimensões). */
    hasRealPackage: boolean;
    /** True quando o checkout atual inventaria peso/dimensões (lib/shipping.ts) para cotar. */
    checkoutWouldInventPackage: boolean;
    /** Cotação calculada só é considerada oficial com pacote real; senão é estimada. */
    quoteReliability: 'official_possible' | 'estimated_inputs' | 'not_applicable' | 'unknown';
    warnings: string[];
    calculatedAt: string;
}

// ---------- Provedores ----------

export interface FetchResponseLike {
    ok: boolean;
    status: number;
    json(): Promise<unknown>;
}
export type FetchLike = (
    url: string,
    init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }
) => Promise<FetchResponseLike>;

export type ProviderId = 'superfrete' | 'correios';

export type ProviderFailureKind =
    | 'not_configured'
    | 'timeout'
    | 'network'
    | 'http_5xx'
    | 'http_4xx'
    | 'auth'
    | 'malformed'
    | 'empty_options';

export interface NormalizedQuoteOption {
    serviceCode: string;
    serviceName: string;
    priceBrl: number;
    /** null quando o provedor não informou prazo válido (nunca inventado). */
    transitDays: number | null;
    transitMinDays: number | null;
    transitMaxDays: number | null;
    carrier: string | null;
}

export interface ProviderQuoteRequest {
    originPostalCode: string;
    destinationPostalCode: string;
    country: string; // ISO-2 (BR para SuperFrete)
    weightKg: number;
    lengthCm: number;
    widthCm: number;
    heightCm: number;
    insuredValueCents?: number | null;
    serviceCodes?: string[];
}

export type ProviderQuoteResult =
    | { ok: true; provider: ProviderId; options: NormalizedQuoteOption[]; httpStatus: number }
    | { ok: false; provider: ProviderId; kind: ProviderFailureKind; httpStatus?: number; message: string };

export interface ShippingProviderAdapter {
    id: ProviderId;
    quote(request: ProviderQuoteRequest): Promise<ProviderQuoteResult>;
}

export interface ProviderAdapterConfig {
    fetchImpl: FetchLike;
    token: string | null | undefined;
    timeoutMs?: number;
    userAgent?: string;
    baseUrl?: string;
    /** Somente Correios internacional. */
    postingCard?: string | null;
}

// ---------- Cache ----------

export type QuoteCacheStatus = 'ok' | 'failure' | 'empty';

export interface CachedQuoteEntry {
    key: string;
    provider: ProviderId | string;
    status: QuoteCacheStatus;
    source: Extract<ShippingFlagSource, 'calculated_provider' | 'estimated_fallback'>;
    options: NormalizedQuoteOption[];
    failureKind: ProviderFailureKind | null;
    configVersion: string;
    fetchedAt: string; // ISO
    expiresAt: string; // ISO
}

export interface QuoteCacheInvalidation {
    key?: string;
    provider?: string;
    /** Invalida tudo cuja configVersion != esta. */
    configVersionNot?: string;
    expiredBefore?: string;
}

/** Porta de armazenamento: o coordenador liga à tabela `shipping_quotes`. Sem dados pessoais. */
export interface QuoteCacheStorage {
    get(key: string): Promise<CachedQuoteEntry | null>;
    put(entry: CachedQuoteEntry): Promise<void>;
    invalidate(selector: QuoteCacheInvalidation): Promise<number>;
}

export interface QuoteCacheTtlConfig {
    successSeconds: number;
    emptySeconds: number;
    failureSeconds: number;
    authFailureSeconds: number;
}
