'use client';

import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import dynamic from 'next/dynamic';
import { Product, Category } from '@/types';
import { isProductPromoActive } from '@/lib/checkout-pricing';
import { buildWhatsAppUrl } from '@/lib/site-config';
import { useToast } from '@/context/ToastContext';
import ProductFilters from '@/components/home/ProductFilters';
import ProductGrid from '@/components/home/ProductGrid';
import ProductFAQ from '@/components/home/ProductFAQ';
import { trackEvent, trackFilterUsage, trackSearchQuery } from '@/utils/analytics';

// IMPORTAÇÕES DINÂMICAS: Cortam drasticamente o JavaScript inicial carregado na tela.
// Só baixam quando o usuário chega perto delas ou precisa delas.
const CartRecoveryBanner = dynamic(() => import('@/components/home/CartRecoveryBanner'), { ssr: false });
const PersonalizedRecommendations = dynamic(() => import('@/components/home/PersonalizedRecommendations'), { ssr: false });
const DirectPurchaseModal = dynamic(() => import('@/components/modals/DirectPurchaseModal'), { ssr: false });

const PAGE_SIZE = 12;

interface HomeContentProps {
    initialProducts: Product[];
    categories: Category[];
    diasNovo: number;
    initialActivePromoIds?: number[];
}

export default function HomeContent({ initialProducts, categories, diasNovo, initialActivePromoIds }: HomeContentProps) {
    const { showToast } = useToast();
    const [products, setProducts] = useState<Product[]>(initialProducts);
    const [searchTerm, setSearchTerm] = useState('');
    const [selectedCategory, setSelectedCategory] = useState<number | null>(null);
    const [sortType, setSortType] = useState('padrao');
    const [priceRange, setPriceRange] = useState<[number, number]>([0, 10000]);
    const [inStockOnly, setInStockOnly] = useState(false);
    const [hasDiscountOnly, setHasDiscountOnly] = useState(false);

    const [page, setPage] = useState(1);
    const [hasMore, setHasMore] = useState(initialProducts.length === PAGE_SIZE);
    const [loadingMore, setLoadingMore] = useState(false);

    const [debouncedSearchTerm, setDebouncedSearchTerm] = useState(searchTerm);
    const [nowMs, setNowMs] = useState<number | null>(null);

    // Estado da busca/filtros no catálogo inteiro (servidor)
    const [queryResults, setQueryResults] = useState<Product[]>([]);
    const [queryTotal, setQueryTotal] = useState(0);
    const [queryHasMore, setQueryHasMore] = useState(false);
    const [queryPage, setQueryPage] = useState(1);
    const [queryLoading, setQueryLoading] = useState(false);
    const [loadingMoreQuery, setLoadingMoreQuery] = useState(false);
    const [queryError, setQueryError] = useState<string | null>(null);
    const [retryTick, setRetryTick] = useState(0);

    const queryAbortControllerRef = useRef<AbortController | null>(null);
    const queryRequestSeqRef = useRef(0);

    useEffect(() => {
        setNowMs(Date.now());
        const timer = setInterval(() => {
            setNowMs(Date.now());
        }, 60_000);
        return () => clearInterval(timer);
    }, []);

    useEffect(() => {
        if (searchTerm.trim() === '') {
            setDebouncedSearchTerm('');
            return;
        }
        const handler = setTimeout(() => {
            setDebouncedSearchTerm(searchTerm);
        }, 300);
        return () => clearTimeout(handler);
    }, [searchTerm]);

    const [selectedProduct, setSelectedProduct] = useState<Product | null>(null);
    const [isPurchaseModalOpen, setIsPurchaseModalOpen] = useState(false);
    const [selectedVariant, setSelectedVariant] = useState<{ tipo: string; opcao: string } | null>(null);
    const lastTrackedSearchRef = useRef('');

    const promoIdSet = useMemo(() => new Set(initialActivePromoIds || []), [initialActivePromoIds]);

    const isPromoActiveSafe = useCallback((p: Product) => {
        if (nowMs !== null) {
            return isProductPromoActive(p, nowMs);
        }
        if (initialActivePromoIds) {
            return promoIdSet.has(p.id);
        }
        return !p.inicio_promocao && !p.fim_promocao && isProductPromoActive(p, 0);
    }, [nowMs, initialActivePromoIds, promoIdSet]);

    const trimmedSearch = searchTerm.trim();
    const trimmedDebouncedSearch = debouncedSearchTerm.trim();
    const isSearchDebouncing = trimmedSearch !== '' && trimmedSearch !== trimmedDebouncedSearch;

    const isCatalogQueryActive = Boolean(
        trimmedDebouncedSearch ||
        selectedCategory !== null ||
        sortType !== 'padrao' ||
        priceRange[0] > 0 ||
        priceRange[1] < 10000 ||
        inStockOnly ||
        hasDiscountOnly
    );

    const buildCatalogSearchParams = useCallback((from: number) => {
        const params = new URLSearchParams({
            from: String(from),
            limit: String(PAGE_SIZE),
            include_meta: 'true',
            dias_novo: String(diasNovo),
        });
        if (trimmedDebouncedSearch) {
            params.set('q', trimmedDebouncedSearch);
        }
        if (selectedCategory !== null) {
            params.set('categoria', String(selectedCategory));
        }
        if (sortType !== 'padrao') {
            params.set('ordenar', sortType);
        }
        if (priceRange[0] > 0) {
            params.set('preco_min', String(priceRange[0]));
        }
        if (priceRange[1] < 10000) {
            params.set('preco_max', String(priceRange[1]));
        }
        if (inStockOnly) {
            params.set('apenas_estoque', 'true');
        }
        if (hasDiscountOnly) {
            params.set('apenas_desconto', 'true');
        }
        return params;
    }, [
        diasNovo,
        trimmedDebouncedSearch,
        selectedCategory,
        sortType,
        priceRange,
        inStockOnly,
        hasDiscountOnly,
    ]);

    useEffect(() => {
        queryAbortControllerRef.current?.abort();
        const requestSeq = ++queryRequestSeqRef.current;

        if (!isCatalogQueryActive) {
            setQueryLoading(false);
            setLoadingMoreQuery(false);
            setQueryError(null);
            setQueryResults([]);
            setQueryTotal(0);
            setQueryHasMore(false);
            setQueryPage(1);
            if (!trimmedSearch) {
                lastTrackedSearchRef.current = '';
            }
            return;
        }

        const controller = new AbortController();
        queryAbortControllerRef.current = controller;
        setQueryLoading(true);
        setLoadingMoreQuery(false);
        setQueryError(null);

        const params = buildCatalogSearchParams(0);

        fetch(`/api/produtos?${params.toString()}`, {
            signal: controller.signal,
            cache: 'no-store',
        })
            .then(async (response) => {
                const payload = await response.json().catch(() => null);
                if (!response.ok || !payload || !Array.isArray(payload.items)) {
                    throw new Error(payload?.error || 'Não foi possível consultar o catálogo no momento.');
                }
                return payload as { items: Product[]; total: number; hasMore: boolean };
            })
            .then((data) => {
                if (controller.signal.aborted || requestSeq !== queryRequestSeqRef.current) {
                    return;
                }
                setQueryResults(data.items);
                setQueryTotal(Number(data.total ?? data.items.length));
                setQueryHasMore(Boolean(data.hasMore));
                setQueryPage(1);
                setQueryError(null);
                setQueryLoading(false);

                if (trimmedDebouncedSearch && trimmedDebouncedSearch !== lastTrackedSearchRef.current) {
                    lastTrackedSearchRef.current = trimmedDebouncedSearch;
                    trackSearchQuery(trimmedDebouncedSearch, Number(data.total ?? data.items.length));
                }
            })
            .catch((error) => {
                if (
                    controller.signal.aborted ||
                    requestSeq !== queryRequestSeqRef.current ||
                    (error instanceof Error && error.name === 'AbortError')
                ) {
                    return;
                }
                console.error('Erro na busca do catálogo:', error);
                setQueryResults([]);
                setQueryTotal(0);
                setQueryHasMore(false);
                setQueryError('Falha ao consultar os produtos. Verifique sua conexão e tente novamente.');
                setQueryLoading(false);
            });

        return () => {
            controller.abort();
        };
    }, [isCatalogQueryActive, trimmedSearch, trimmedDebouncedSearch, buildCatalogSearchParams, retryTick]);

    const handleLoadMore = async () => {
        if (isCatalogQueryActive) {
            if (loadingMoreQuery || queryLoading || !queryHasMore) return;
            const requestSeq = queryRequestSeqRef.current;
            const from = queryPage * PAGE_SIZE;
            setLoadingMoreQuery(true);
            try {
                const params = buildCatalogSearchParams(from);
                const response = await fetch(`/api/produtos?${params.toString()}`, {
                    cache: 'no-store',
                });
                const payload = await response.json().catch(() => null);
                if (!response.ok || !payload || !Array.isArray(payload.items)) {
                    throw new Error(payload?.error || 'Erro ao carregar mais resultados.');
                }
                if (requestSeq !== queryRequestSeqRef.current) {
                    return;
                }
                setQueryResults((prev) => [...prev, ...payload.items]);
                setQueryTotal(Number(payload.total ?? queryTotal));
                setQueryHasMore(Boolean(payload.hasMore));
                setQueryPage((prev) => prev + 1);
            } catch (error) {
                if (requestSeq === queryRequestSeqRef.current) {
                    console.error('Erro ao carregar mais resultados:', error);
                    showToast('Erro ao carregar mais produtos', 'error');
                }
            } finally {
                if (requestSeq === queryRequestSeqRef.current) {
                    setLoadingMoreQuery(false);
                }
            }
            return;
        }

        if (loadingMore) return;
        setLoadingMore(true);

        const from = page * PAGE_SIZE;
        const to = from + PAGE_SIZE - 1;

        try {
            const response = await fetch(`/api/produtos?from=${from}&to=${to}`);
            const data = await response.json();

            if (!response.ok) {
                throw new Error(data?.error || 'Erro ao carregar mais produtos');
            }

            if (Array.isArray(data) && data.length > 0) {
                setProducts(prev => [...prev, ...data]);
                setPage(prev => prev + 1);
                if (data.length < PAGE_SIZE) setHasMore(false);
            } else {
                setHasMore(false);
            }
        } catch (error) {
            console.error('Erro ao carregar mais produtos:', error);
            showToast('Erro ao carregar mais produtos', 'error');
        } finally {
            setLoadingMore(false);
        }
    };

    // Vitrine padrão (sem busca e sem filtros/ordenação ativos)
    const defaultVitrineProducts = useMemo(() => {
        return [...products].sort((a, b) => {
            const aHasPromo = isPromoActiveSafe(a);
            const bHasPromo = isPromoActiveSafe(b);

            if (aHasPromo && !bHasPromo) return -1;
            if (!aHasPromo && bHasPromo) return 1;

            if (nowMs !== null) {
                const limitMs = nowMs - diasNovo * 24 * 60 * 60 * 1000;
                const aTime = a.created_at ? new Date(a.created_at).getTime() : NaN;
                const bTime = b.created_at ? new Date(b.created_at).getTime() : NaN;
                const aNew = !Number.isNaN(aTime) && aTime > limitMs;
                const bNew = !Number.isNaN(bTime) && bTime > limitMs;

                if (aNew && !bNew) return -1;
                if (!aNew && bNew) return 1;
            }

            return a.nome.localeCompare(b.nome);
        });
    }, [products, nowMs, diasNovo, isPromoActiveSafe]);

    const displayedProducts = isCatalogQueryActive ? queryResults : defaultVitrineProducts;
    const isGridLoading = isSearchDebouncing || (isCatalogQueryActive ? queryLoading : products.length === 0);
    const gridHasMore = isCatalogQueryActive ? queryHasMore : hasMore;
    const gridLoadingMore = isCatalogQueryActive ? loadingMoreQuery : loadingMore;

    const activeFilterCount = [
        searchTerm.trim() ? 1 : 0,
        selectedCategory ? 1 : 0,
        sortType !== 'padrao' ? 1 : 0,
        priceRange[0] > 0 || priceRange[1] < 10000 ? 1 : 0,
        inStockOnly ? 1 : 0,
        hasDiscountOnly ? 1 : 0
    ].reduce((sum, value) => sum + value, 0);

    const hasActiveFilters = activeFilterCount > 0;

    const resetFilters = () => {
        queryAbortControllerRef.current?.abort();
        setSearchTerm('');
        setDebouncedSearchTerm('');
        setSelectedCategory(null);
        setSortType('padrao');
        setPriceRange([0, 10000]);
        setInStockOnly(false);
        setHasDiscountOnly(false);
        setQueryError(null);
    };

    const handleQuickView = (product: Product) => {
        setSelectedProduct(product);
        setSelectedVariant(null);
        setIsPurchaseModalOpen(true);
    };

    const handleCategorySelect = (categoryId: number | null) => {
        setSelectedCategory(categoryId);
        trackEvent('category_selected', {
            category_id: categoryId,
            category_name: categoryId ? categories.find(category => category.id === categoryId)?.nome || 'unknown' : 'all'
        });
    };

    const handleSortChange = (value: string) => {
        setSortType(value);
        trackFilterUsage('sort', value);
    };

    const handleSearchChange = (value: string) => {
        setSearchTerm(value);
    };

    return (
        <div className="container">
            <div id="produtos" style={{ textAlign: 'center', marginBottom: '40px', scrollMarginTop: '100px' }}>
                <h1 className="titulo-secao" style={{ marginBottom: '10px' }}>Nossos Produtos</h1>
                <p style={{ color: '#ccc', fontSize: '1.2rem', lineHeight: '1.6' }}>
                    Equipamentos de solda TIG com estilo único, conforto e proteção máxima para profissionais exigentes.
                </p>
            </div>

            <CartRecoveryBanner />

            <ProductFilters
                searchTerm={searchTerm}
                setSearchTerm={handleSearchChange}
                selectedCategory={selectedCategory}
                setSelectedCategory={handleCategorySelect}
                sortType={sortType}
                setSortType={handleSortChange}
                categories={categories}
                priceRange={priceRange}
                setPriceRange={setPriceRange}
                inStockOnly={inStockOnly}
                setInStockOnly={setInStockOnly}
                hasDiscountOnly={hasDiscountOnly}
                setHasDiscountOnly={setHasDiscountOnly}
                onResetFilters={hasActiveFilters ? resetFilters : undefined}
            />

            <ProductGrid
                products={displayedProducts}
                loading={isGridLoading}
                diasNovo={diasNovo}
                onQuickView={handleQuickView}
                hasMore={gridHasMore}
                loadingMore={gridLoadingMore}
                onLoadMore={handleLoadMore}
                initialActivePromoIds={initialActivePromoIds}
                nowMs={nowMs}
                errorMessage={isCatalogQueryActive ? queryError : null}
                onRetry={isCatalogQueryActive ? () => setRetryTick((prev) => prev + 1) : undefined}
            />

            <PersonalizedRecommendations products={products} diasNovo={diasNovo} onQuickView={handleQuickView} />

            <section id="faq" className="secao-info" style={{ marginTop: '40px', padding: '40px', backgroundColor: 'rgba(17,17,17,0.7)', borderRadius: '10px', border: '1px solid #333' }}>
                <ProductFAQ
                    faqs={[
                        {
                            q: "A lente escura da máscara é substituível?",
                            a: "Sim, a lente escura (passiva) das nossas máscaras Gringa Style pode ser facilmente removida e substituída, garantindo conveniência e durabilidade para a sua máscara na hora da manutenção."
                        },
                        {
                            q: "Vocês enviam para todo o Brasil?",
                            a: "Com certeza! Enviamos via Correios (PAC e Sedex) para todas as regiões do Brasil. O cálculo do frete pode ser feito diretamente no carrinho de compras informando o seu CEP."
                        },
                        {
                            q: "Como funcionam as opções de pagamento?",
                            a: "Aceitamos pagamento seguro via PIX (com aprovação imediata) ou Cartão de Crédito em até 12x. Toda a finalização pode ser acompanhada pelo nosso atendimento VIP no WhatsApp."
                        }
                    ]}
                />
            </section>

            <section id="contato" className="secao-info" style={{ marginTop: '20px', padding: '20px', backgroundColor: '#111', borderRadius: '10px', marginBottom: '40px' }}>
                <h2 className="titulo-secao">Entre em Contato</h2>
                <p style={{ color: '#ccc', lineHeight: '1.6' }}>
                    Pronto para elevar o nível da sua solda? Fale conosco pelo WhatsApp para um atendimento rápido, sanar dúvidas técnicas sobre bocais e bicos, ou para encomendar sua máscara personalizada exclusiva.
                </p>
                <a
                    href={buildWhatsAppUrl('Olá! Vim pela Loja Gringa Style e gostaria de tirar uma dúvida.')}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn"
                    style={{ marginTop: '16px' }}
                >
                    Falar no WhatsApp
                </a>
            </section>

            {isPurchaseModalOpen && (
                <DirectPurchaseModal
                    isOpen={isPurchaseModalOpen}
                    onClose={() => setIsPurchaseModalOpen(false)}
                    product={selectedProduct}
                    initialVariant={selectedVariant}
                />
            )}
        </div>
    );
}
