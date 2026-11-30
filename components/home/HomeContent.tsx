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
import { getSearchableAvailabilityText } from '@/utils/productAvailability';

// IMPORTAÇÕES DINÂMICAS: Cortam drasticamente o JavaScript inicial carregado na tela.
// Só baixam quando o usuário chega perto delas ou precisa delas.
const CartRecoveryBanner = dynamic(() => import('@/components/home/CartRecoveryBanner'), { ssr: false });
const PersonalizedRecommendations = dynamic(() => import('@/components/home/PersonalizedRecommendations'), { ssr: false });
const DirectPurchaseModal = dynamic(() => import('@/components/modals/DirectPurchaseModal'), { ssr: false });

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
    const [hasMore, setHasMore] = useState(initialProducts.length === 12);
    const [loadingMore, setLoadingMore] = useState(false);

    const [debouncedSearchTerm, setDebouncedSearchTerm] = useState(searchTerm);
    const [nowMs, setNowMs] = useState<number | null>(null);

    useEffect(() => {
        setNowMs(Date.now());
        const timer = setInterval(() => {
            setNowMs(Date.now());
        }, 60_000);
        return () => clearInterval(timer);
    }, []);

    useEffect(() => {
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

    useEffect(() => {
        const trimmed = debouncedSearchTerm.trim();
        if (trimmed && trimmed !== lastTrackedSearchRef.current) {
            lastTrackedSearchRef.current = trimmed;
            trackSearchQuery(trimmed, products.length);
        } else if (!trimmed) {
            lastTrackedSearchRef.current = '';
        }
    }, [debouncedSearchTerm, products.length]);

    const normalizeString = (str: string) => {
        if (!str) return '';
        return str.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
    };

    const handleLoadMore = async () => {
        if (loadingMore) return;
        setLoadingMore(true);
        
        const from = page * 12;
        const to = from + 11;

        try {
            const response = await fetch(`/api/produtos?from=${from}&to=${to}`);
            const data = await response.json();

            if (!response.ok) {
                throw new Error(data?.error || 'Erro ao carregar mais produtos');
            }

            if (Array.isArray(data) && data.length > 0) {
                setProducts(prev => [...prev, ...data]);
                setPage(prev => prev + 1);
                if (data.length < 12) setHasMore(false);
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

    const filteredProducts = useMemo(() => {
        const getPrecoFinal = (p: Product) => {
            if (!isPromoActiveSafe(p) || !p.preco_promocional) {
                return p.preco;
            }
            return p.preco_promocional;
        };

        return products.filter(product => {
            const term = normalizeString(debouncedSearchTerm);
            const stopWords = ['de', 'da', 'do', 'e', 'para', 'com', 'em', 'um', 'uma'];
            const tokens = term.split(/\s+/).filter(t => t.length > 0 && !stopWords.includes(t));
            const combined = `${normalizeString(product.nome)} ${normalizeString(product.descricao)} ${normalizeString(getSearchableAvailabilityText(product))}`;
            const matchSearch = !term || combined.includes(term) || (tokens.length > 0 && tokens.every(token => combined.includes(token)));

            const matchCategory = selectedCategory ? product.categoria_id === selectedCategory : true;
            const matchPrice = getPrecoFinal(product) >= priceRange[0] && getPrecoFinal(product) <= priceRange[1];
            const matchStock = !inStockOnly || product.em_estoque;
            const matchDiscount = !hasDiscountOnly || isPromoActiveSafe(product);

            return matchSearch && matchCategory && matchPrice && matchStock && matchDiscount;
        }).sort((a, b) => {
            if (sortType === 'menor-preco') {
                return getPrecoFinal(a) - getPrecoFinal(b);
            } else if (sortType === 'maior-preco') {
                return getPrecoFinal(b) - getPrecoFinal(a);
            } else if (sortType === 'az') {
                return a.nome.localeCompare(b.nome);
            } else if (sortType === 'za') {
                return b.nome.localeCompare(a.nome);
            } else {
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
            }
        });
    }, [products, debouncedSearchTerm, selectedCategory, priceRange, inStockOnly, hasDiscountOnly, sortType, nowMs, diasNovo, isPromoActiveSafe]);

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
        setSearchTerm('');
        setSelectedCategory(null);
        setSortType('padrao');
        setPriceRange([0, 10000]);
        setInStockOnly(false);
        setHasDiscountOnly(false);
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
                products={filteredProducts}
                loading={products.length === 0}
                diasNovo={diasNovo}
                onQuickView={handleQuickView}
                hasMore={hasMore && searchTerm === '' && selectedCategory === null}
                loadingMore={loadingMore}
                onLoadMore={handleLoadMore}
                initialActivePromoIds={initialActivePromoIds}
                nowMs={nowMs}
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
