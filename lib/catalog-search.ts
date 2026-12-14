import { isProductPromoActive, type PricedProduct } from './checkout-pricing.ts';
import { resolveProductPurchaseEligibility, type MerchantProductInput } from './merchant.ts';
import { getSearchableAvailabilityText } from '../utils/productAvailability.ts';

export const CATALOG_DEFAULT_PAGE_SIZE = 12;
export const CATALOG_MAX_PAGE_SIZE = 48;
export const CATALOG_MAX_OFFSET = 10_000;
export const CATALOG_MAX_SEARCH_LENGTH = 100;
export const CATALOG_MAX_PRICE_BOUND = 1_000_000;

export const CATALOG_SEARCH_STOP_WORDS = new Set([
    'de',
    'da',
    'do',
    'e',
    'para',
    'com',
    'em',
    'um',
    'uma',
]);

export const VALID_CATALOG_SORT_TYPES = [
    'padrao',
    'menor-preco',
    'maior-preco',
    'az',
    'za',
] as const;

export type CatalogSortType = (typeof VALID_CATALOG_SORT_TYPES)[number];

export interface SearchableCatalogProduct extends PricedProduct {
    nome: string;
    descricao?: string | null;
    categoria_id?: number | null;
    created_at?: string | null;
    tags?: string[] | null;
    pronta_entrega?: boolean | null;
    availability?: string | null;
    availability_date?: string | null;
}

export interface ParsedCatalogQueryParams {
    from: number;
    to: number;
    limit: number;
    q: string;
    categoria: number | null;
    exclude: number | null;
    apenasEstoque: boolean;
    apenasDesconto: boolean;
    precoMin: number | null;
    precoMax: number | null;
    ordenar: CatalogSortType;
    diasNovo: number;
    includeMeta: boolean;
    requiresFullCatalogScan: boolean;
}

export function normalizeSearchText(value?: string | null): string {
    if (!value) return '';
    return value
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .trim();
}

export function tokenizeSearchTerm(term: string): {
    normalized: string;
    tokens: string[];
} {
    const normalized = normalizeSearchText(term);
    if (!normalized) {
        return { normalized: '', tokens: [] };
    }
    const tokens = normalized
        .split(/\s+/)
        .filter((token) => token.length > 0 && !CATALOG_SEARCH_STOP_WORDS.has(token));
    return { normalized, tokens };
}

export function matchesCatalogSearch(
    product: Pick<
        SearchableCatalogProduct,
        'nome' | 'descricao' | 'tags' | 'pronta_entrega' | 'em_estoque'
    >,
    queryTerm: string
): boolean {
    const { normalized, tokens } = tokenizeSearchTerm(queryTerm);
    if (!normalized) return true;

    const combined = [
        normalizeSearchText(product.nome),
        normalizeSearchText(product.descricao),
        normalizeSearchText(getSearchableAvailabilityText(product)),
    ]
        .filter(Boolean)
        .join(' ');

    if (combined.includes(normalized)) {
        return true;
    }

    return tokens.length > 0 && tokens.every((token) => combined.includes(token));
}

export function getEffectiveCatalogPrice(
    product: Pick<PricedProduct, 'id' | 'preco' | 'preco_promocional' | 'preco_pix' | 'em_estoque' | 'inicio_promocao' | 'fim_promocao'>,
    nowMs: number
): number {
    if (!isProductPromoActive(product, nowMs) || !product.preco_promocional) {
        return Number(product.preco) || 0;
    }
    return Number(product.preco_promocional);
}

function parseOptionalBooleanParam(
    searchParams: URLSearchParams,
    name: string
): { ok: true; value: boolean } | { ok: false; error: string } {
    const raw = searchParams.get(name);
    if (raw === null) return { ok: true, value: false };
    const normalized = raw.trim().toLowerCase();
    if (normalized === 'true') return { ok: true, value: true };
    if (normalized === 'false' || normalized === '') return { ok: true, value: false };
    return { ok: false, error: `Parâmetro ${name} inválido.` };
}

function parseOptionalPriceBound(
    searchParams: URLSearchParams,
    name: string
): { ok: true; value: number | null } | { ok: false; error: string } {
    const raw = searchParams.get(name);
    if (raw === null || raw.trim() === '') return { ok: true, value: null };
    const parsed = Number(raw.trim());
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > CATALOG_MAX_PRICE_BOUND) {
        return { ok: false, error: `Parâmetro ${name} inválido.` };
    }
    return { ok: true, value: parsed };
}

export function parseCatalogQueryParams(
    searchParams: URLSearchParams
):
    | { ok: true; params: ParsedCatalogQueryParams }
    | { ok: false; error: string; status: 400 } {
    const rawFrom = searchParams.get('from');
    const from = rawFrom === null || rawFrom.trim() === '' ? 0 : Number(rawFrom.trim());
    const rawLimit = searchParams.get('limit');
    const rawTo = searchParams.get('to');
    const limitParsed =
        rawLimit === null || rawLimit.trim() === '' ? null : Number(rawLimit.trim());
    const to =
        limitParsed === null
            ? rawTo === null || rawTo.trim() === ''
                ? from + CATALOG_DEFAULT_PAGE_SIZE - 1
                : Number(rawTo.trim())
            : from + limitParsed - 1;

    if (
        !Number.isSafeInteger(from) ||
        from < 0 ||
        from > CATALOG_MAX_OFFSET ||
        (limitParsed !== null &&
            (!Number.isSafeInteger(limitParsed) ||
                limitParsed < 1 ||
                limitParsed > CATALOG_MAX_PAGE_SIZE)) ||
        !Number.isSafeInteger(to) ||
        to < from ||
        to - from + 1 > CATALOG_MAX_PAGE_SIZE
    ) {
        return { ok: false, error: 'Parâmetros de paginação inválidos.', status: 400 };
    }

    const rawQ = searchParams.get('q');
    const q = rawQ ? rawQ.trim() : '';
    if (q.length > CATALOG_MAX_SEARCH_LENGTH) {
        return {
            ok: false,
            error: `Termo de busca excede o limite de ${CATALOG_MAX_SEARCH_LENGTH} caracteres.`,
            status: 400,
        };
    }

    const rawCategory = searchParams.get('categoria')?.trim() ?? '';
    if (rawCategory.length > 100) {
        return { ok: false, error: 'Parâmetros de filtro inválidos.', status: 400 };
    }
    let categoria: number | null = null;
    if (rawCategory) {
        const parsedCat = Number(rawCategory);
        if (!Number.isSafeInteger(parsedCat) || parsedCat <= 0) {
            return { ok: false, error: 'Parâmetro categoria inválido.', status: 400 };
        }
        categoria = parsedCat;
    }

    const rawExclude = searchParams.get('exclude')?.trim() ?? '';
    if (rawExclude.length > 64) {
        return { ok: false, error: 'Parâmetros de filtro inválidos.', status: 400 };
    }
    let exclude: number | null = null;
    if (rawExclude) {
        const parsedEx = Number(rawExclude);
        if (!Number.isSafeInteger(parsedEx) || parsedEx <= 0) {
            return { ok: false, error: 'Parâmetro exclude inválido.', status: 400 };
        }
        exclude = parsedEx;
    }

    const inStockRes = parseOptionalBooleanParam(searchParams, 'apenas_estoque');
    if (!inStockRes.ok) return { ok: false, error: inStockRes.error, status: 400 };

    const discountRes = parseOptionalBooleanParam(searchParams, 'apenas_desconto');
    if (!discountRes.ok) return { ok: false, error: discountRes.error, status: 400 };

    const metaRes = parseOptionalBooleanParam(searchParams, 'include_meta');
    if (!metaRes.ok) return { ok: false, error: metaRes.error, status: 400 };

    const minPriceRes = parseOptionalPriceBound(searchParams, 'preco_min');
    if (!minPriceRes.ok) return { ok: false, error: minPriceRes.error, status: 400 };

    const maxPriceRes = parseOptionalPriceBound(searchParams, 'preco_max');
    if (!maxPriceRes.ok) return { ok: false, error: maxPriceRes.error, status: 400 };

    if (
        minPriceRes.value !== null &&
        maxPriceRes.value !== null &&
        minPriceRes.value > maxPriceRes.value
    ) {
        return {
            ok: false,
            error: 'Faixa de preço inválida: preço mínimo maior que máximo.',
            status: 400,
        };
    }

    const rawSort = searchParams.get('ordenar')?.trim() ?? '';
    const ordenar = (rawSort || 'padrao') as CatalogSortType;
    if (!VALID_CATALOG_SORT_TYPES.includes(ordenar)) {
        return { ok: false, error: 'Parâmetro ordenar inválido.', status: 400 };
    }

    const rawDiasNovo = searchParams.get('dias_novo')?.trim() ?? '';
    const diasNovo = rawDiasNovo === '' ? 7 : Number(rawDiasNovo);
    if (!Number.isSafeInteger(diasNovo) || diasNovo < 1 || diasNovo > 365) {
        return { ok: false, error: 'Parâmetro dias_novo inválido.', status: 400 };
    }

    const pageSize = to - from + 1;
    const requiresFullCatalogScan =
        q.length > 0 ||
        discountRes.value ||
        minPriceRes.value !== null ||
        maxPriceRes.value !== null ||
        ordenar !== 'padrao' ||
        metaRes.value;

    return {
        ok: true,
        params: {
            from,
            to,
            limit: pageSize,
            q,
            categoria,
            exclude,
            apenasEstoque: inStockRes.value,
            apenasDesconto: discountRes.value,
            precoMin: minPriceRes.value,
            precoMax: maxPriceRes.value,
            ordenar,
            diasNovo,
            includeMeta: metaRes.value,
            requiresFullCatalogScan,
        },
    };
}

export function filterAndSortCatalogProducts<T extends SearchableCatalogProduct>(
    products: readonly T[],
    params: Pick<
        ParsedCatalogQueryParams,
        | 'from'
        | 'to'
        | 'q'
        | 'categoria'
        | 'exclude'
        | 'apenasEstoque'
        | 'apenasDesconto'
        | 'precoMin'
        | 'precoMax'
        | 'ordenar'
        | 'diasNovo'
    >,
    nowMs = Date.now()
): {
    items: T[];
    total: number;
    hasMore: boolean;
} {
    const filtered = products.filter((product) => {
        if (params.exclude !== null && product.id === params.exclude) {
            return false;
        }
        if (params.categoria !== null && product.categoria_id !== params.categoria) {
            return false;
        }
        if (params.q && !matchesCatalogSearch(product, params.q)) {
            return false;
        }

        const effectivePrice = getEffectiveCatalogPrice(product, nowMs);
        if (params.precoMin !== null && effectivePrice < params.precoMin) {
            return false;
        }
        if (params.precoMax !== null && effectivePrice > params.precoMax) {
            return false;
        }

        if (
            params.apenasEstoque &&
            !resolveProductPurchaseEligibility(product as unknown as MerchantProductInput)
                .purchasable
        ) {
            return false;
        }

        if (params.apenasDesconto && !isProductPromoActive(product, nowMs)) {
            return false;
        }

        return true;
    });

    const newLimitMs = nowMs - params.diasNovo * 24 * 60 * 60 * 1000;

    const sorted = [...filtered].sort((a, b) => {
        if (params.ordenar === 'menor-preco') {
            const diff =
                getEffectiveCatalogPrice(a, nowMs) - getEffectiveCatalogPrice(b, nowMs);
            return diff !== 0 ? diff : a.nome.localeCompare(b.nome, 'pt-BR');
        }
        if (params.ordenar === 'maior-preco') {
            const diff =
                getEffectiveCatalogPrice(b, nowMs) - getEffectiveCatalogPrice(a, nowMs);
            return diff !== 0 ? diff : a.nome.localeCompare(b.nome, 'pt-BR');
        }
        if (params.ordenar === 'az') {
            return a.nome.localeCompare(b.nome, 'pt-BR');
        }
        if (params.ordenar === 'za') {
            return b.nome.localeCompare(a.nome, 'pt-BR');
        }

        const aHasPromo = isProductPromoActive(a, nowMs);
        const bHasPromo = isProductPromoActive(b, nowMs);
        if (aHasPromo && !bHasPromo) return -1;
        if (!aHasPromo && bHasPromo) return 1;

        const aTime = a.created_at ? new Date(a.created_at).getTime() : NaN;
        const bTime = b.created_at ? new Date(b.created_at).getTime() : NaN;
        const aNew = !Number.isNaN(aTime) && aTime > newLimitMs;
        const bNew = !Number.isNaN(bTime) && bTime > newLimitMs;
        if (aNew && !bNew) return -1;
        if (!aNew && bNew) return 1;

        return a.nome.localeCompare(b.nome, 'pt-BR');
    });

    const items = sorted.slice(params.from, params.to + 1);
    return {
        items,
        total: sorted.length,
        hasMore: params.to + 1 < sorted.length,
    };
}
