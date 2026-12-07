import { cache } from 'react';
import { supabase } from '@/lib/supabase';
import { buildStorageUrl, isLegacyDeadStorageUrl, siteConfig } from '@/lib/site-config';
import { getCachedValue } from '@/lib/cache';
import {
    PUBLIC_PRODUCT_COLUMNS,
    PUBLIC_PRODUCT_COLUMNS_LEGACY,
    stripInternalMerchantFields,
} from '@/lib/merchant';

export function isColumnMissingError(error: any): boolean {
    return Boolean(
        error &&
        (error.code === '42703' ||
            (typeof error.message === 'string' && error.message.toLowerCase().includes('does not exist')))
    );
}

export const resolveAbsoluteUrl = (path?: string | null) => {
    if (!path || isLegacyDeadStorageUrl(path)) return `${siteConfig.appUrl}/imagens/logo_gringa_style.png`;
    if (path.startsWith('http')) return path;
    if (path.startsWith('/')) return `${siteConfig.appUrl}${path}`;
    return buildStorageUrl(path);
};

// Cache local por execução/requisição para evitar chamadas redundantes em renderizações síncronas
let localProductsCache: any[] | null = null;
let localProductsCacheTime = 0;
let localCategoriesCache: any[] | null = null;
let localCategoriesCacheTime = 0;

export function clearProductServiceCache() {
    localProductsCache = null;
    localProductsCacheTime = 0;
    localCategoriesCache = null;
    localCategoriesCacheTime = 0;
}

export async function getAllActiveProducts() {
    const now = Date.now();
    if (localProductsCache && (now - localProductsCacheTime < 10000)) {
        return localProductsCache;
    }

    const products = await getCachedValue<any[]>(
        async () => {
            const PAGE_SIZE = 1000;
            const MAX_PAGES = 10;
            const allProducts: any[] = [];

            for (let page = 0; page < MAX_PAGES; page++) {
                const from = page * PAGE_SIZE;
                const to = from + PAGE_SIZE - 1;
                let { data, error } = await supabase
                    .from('produtos')
                    .select(PUBLIC_PRODUCT_COLUMNS)
                    .order('id', { ascending: false })
                    .range(from, to);

                if (error && isColumnMissingError(error)) {
                    const fallback = await supabase
                        .from('produtos')
                        .select(PUBLIC_PRODUCT_COLUMNS_LEGACY)
                        .order('id', { ascending: false })
                        .range(from, to);
                    data = fallback.data as any;
                    error = fallback.error;
                }

                if (error) {
                    console.error('[ProductService] Erro ao buscar produtos:', error);
                    throw error;
                }

                if (!data || data.length === 0) break;
                allProducts.push(...data.map((item: any) => stripInternalMerchantFields(item)));
                if (data.length < PAGE_SIZE) break;
            }

            return allProducts;
        },
        ['all-active-products-list'],
        ['produtos', 'loja'],
        60
    );

    localProductsCache = products;
    localProductsCacheTime = now;
    return products;
}

export const getCachedCategories = cache(async () => {
    const now = Date.now();
    if (localCategoriesCache && (now - localCategoriesCacheTime < 10000)) {
        return localCategoriesCache;
    }

    const categories = await getCachedValue<any[]>(
        async () => {
            const { data, error } = await supabase
                .from('categorias')
                .select('*')
                .order('nome');
            if (error) {
                console.error('[ProductService] Erro ao buscar categorias:', error);
                throw error;
            }
            return data || [];
        },
        ['all-categories-list'],
        ['categorias', 'loja'],
        120
    );

    localCategoriesCache = categories;
    localCategoriesCacheTime = now;
    return categories;
});

export async function getCachedRelatedProducts(product: any) {
    if (!product) return [];
    try {
        return await getCachedValue<any[]>(
            async () => {
                if (product.produtos_relacionados_ids && product.produtos_relacionados_ids.length > 0) {
                    let { data, error } = await supabase
                        .from('produtos')
                        .select(PUBLIC_PRODUCT_COLUMNS)
                        .in('id', product.produtos_relacionados_ids)
                        .limit(4);
                    if (error && isColumnMissingError(error)) {
                        const fallback = await supabase
                            .from('produtos')
                            .select(PUBLIC_PRODUCT_COLUMNS_LEGACY)
                            .in('id', product.produtos_relacionados_ids)
                            .limit(4);
                        data = fallback.data as any;
                        error = fallback.error;
                    }
                    if (error) {
                        console.error('[ProductService] Erro ao buscar produtos relacionados por IDs:', error);
                        throw error;
                    }
                    return (data || []).map((item: any) => stripInternalMerchantFields(item));
                } else if (product.categoria_id) {
                    let { data, error } = await supabase
                        .from('produtos')
                        .select(PUBLIC_PRODUCT_COLUMNS)
                        .eq('categoria_id', product.categoria_id)
                        .neq('id', product.id)
                        .order('id', { ascending: false })
                        .limit(4);
                    if (error && isColumnMissingError(error)) {
                        const fallback = await supabase
                            .from('produtos')
                            .select(PUBLIC_PRODUCT_COLUMNS_LEGACY)
                            .eq('categoria_id', product.categoria_id)
                            .neq('id', product.id)
                            .order('id', { ascending: false })
                            .limit(4);
                        data = fallback.data as any;
                        error = fallback.error;
                    }
                    if (error) {
                        console.error('[ProductService] Erro ao buscar produtos relacionados por categoria:', error);
                        throw error;
                    }
                    return (data || []).map((item: any) => stripInternalMerchantFields(item));
                }
                return [];
            },
            [`related-products-${product.id}`],
            ['produtos', 'relacionados'],
            300
        );
    } catch (error) {
        console.error(`[ProductService] Falha transitória ao carregar produtos relacionados para produto ${product.id}:`, error);
        return [];
    }
}

// Normaliza uma string para comparação fonética/de slug (remove acentos, pontuações e hifens extras)
export function normalizeSlugCompare(str: string): string {
    return (str || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
}

async function selectSinglePublicProduct(column: 'slug' | 'id', value: string | number) {
    let { data, error } = await supabase
        .from('produtos')
        .select(PUBLIC_PRODUCT_COLUMNS)
        .eq(column, value)
        .maybeSingle();

    if (error && isColumnMissingError(error)) {
        const fallback = await supabase
            .from('produtos')
            .select(PUBLIC_PRODUCT_COLUMNS_LEGACY)
            .eq(column, value)
            .maybeSingle();
        data = fallback.data as any;
        error = fallback.error;
    }

    if (error) throw error;
    return data ? stripInternalMerchantFields(data) : null;
}

export const fetchProductBySlugOrId = cache(async (rawSlugOrId: string) => {
    const raw = (rawSlugOrId || '').trim();
    if (!raw) return null;

    let decoded = raw;
    try {
        decoded = decodeURIComponent(raw);
    } catch {
        decoded = raw;
    }

    return getCachedValue(
        async () => {
            // 1. Busca exata pelo slug oficial no banco
            const exactProduct = await selectSinglePublicProduct('slug', decoded);
            if (exactProduct) return exactProduct;

            // 2. Busca limpando traços duplicados ou nas extremidades
            const cleanedSlug = decoded.replace(/^-+|-+$/g, '').replace(/-+/g, '-');
            if (cleanedSlug && cleanedSlug !== decoded) {
                const byClean = await selectSinglePublicProduct('slug', cleanedSlug);
                if (byClean) return byClean;
            }

            // 3. Fallback por ID estritamente numérico (ex: "23")
            if (/^\d+$/.test(decoded)) {
                const numId = parseInt(decoded, 10);
                if (Number.isSafeInteger(numId) && numId > 0) {
                    const byId = await selectSinglePublicProduct('id', numId);
                    if (byId) return byId;
                }
            }

            // 4. RESOLUÇÃO DEFINITIVA ACCENT-INSENSITIVE (Slug ou Nome):
            const targetNorm = normalizeSlugCompare(decoded);
            if (targetNorm) {
                const allProducts = await getAllActiveProducts();
                const found = allProducts.find((p: any) => {
                    if (!p) return false;
                    if (p.slug && normalizeSlugCompare(p.slug) === targetNorm) return true;
                    if (p.nome && normalizeSlugCompare(p.nome) === targetNorm) return true;
                    const legacyStripped = (p.nome || '')
                        .toLowerCase()
                        .replace(/[^a-z0-9\s-]/g, '')
                        .trim()
                        .replace(/\s+/g, '-')
                        .replace(/-+/g, '-');
                    if (legacyStripped && legacyStripped === targetNorm) return true;
                    return false;
                });

                if (found) return stripInternalMerchantFields(found);

                // 5. Fallback por URL legada com prefixo de ID (ex: "23-oculos-steelflex")
                const legacyPrefixMatch = decoded.match(/^(\d+)-(.+)$/);
                if (legacyPrefixMatch) {
                    const legacyId = parseInt(legacyPrefixMatch[1], 10);
                    if (Number.isSafeInteger(legacyId) && legacyId > 0) {
                        const candidate = allProducts.find((p: any) => p.id === legacyId);
                        if (candidate) return stripInternalMerchantFields(candidate);
                    }
                }
            }

            return null;
        },
        [`fetch-product-${decoded}`],
        ['produtos', `produto-${decoded}`],
        300
    );
});
