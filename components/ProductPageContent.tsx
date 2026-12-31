'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import dynamic from 'next/dynamic';
import { supabase } from '@/lib/supabase';
import { Product, CartItem, ProductVariant } from '@/types';
import {
    ActiveCampaignForPricing,
    getUnitPriceWithCampaign,
    isProductPromoActive,
} from '@/lib/checkout-pricing';
import {
    PUBLIC_PRODUCT_COLUMNS,
    PUBLIC_PRODUCT_COLUMNS_LEGACY,
    resolveMerchantHandlingTime,
    resolveProductPurchaseEligibility,
    stripInternalMerchantFields,
} from '@/lib/merchant';
import Link from 'next/link';
import { useToast } from '@/context/ToastContext';
import { getCanonicalCategorySlug } from '@/utils/slugify';

const DirectPurchaseModal = dynamic(() => import('@/components/modals/DirectPurchaseModal'), { ssr: false });
import { Share2, ShieldCheck, Truck, CreditCard, ChevronDown, ChevronUp, ChevronLeft, ChevronRight, Play } from 'lucide-react';
import StickyCTA from './StickyCTA';
import { useCartStore, CartState } from '@/store/useCartStore';
import { getProxiedImageUrl } from '@/utils/imageUrl';
import Image from 'next/image';
import ShippingEstimator from './ShippingEstimator';
import Breadcrumbs from '@/components/Breadcrumbs';
import WishlistButton from '@/components/WishlistButton';
import ImageZoom from '@/components/ImageZoom';
import SavingsBadge from '@/components/SavingsBadge';
import CartRecoveryBanner from '@/components/home/CartRecoveryBanner';
import { PaymentMethods } from '@/components/PaymentMethods';
import { useRecentlyViewedStore } from '@/store/useRecentlyViewedStore';
import { useAnalytics } from '@/components/AdvancedAnalytics';
import { buildStorageUrl, buildWhatsAppUrl } from '@/lib/site-config';
import { getCanonicalProductSlug } from '@/utils/slugify';
import { resolveVariantImageUrl, resolveVariantOptionFromQuery, VARIANT_QUERY_PARAM } from '@/utils/variantSelection';
import { trackSelectItem } from '@/utils/analytics';

const isColumnMissingError = (error: unknown): boolean => {
    const err = error as { code?: string; message?: string } | null;
    return Boolean(
        err &&
        (err.code === '42703' ||
            (typeof err.message === 'string' && err.message.toLowerCase().includes('does not exist')))
    );
};

const BLUR_DATA_URL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

const resolveOriginalUrl = (path: string) => {
    if (!path) return '';
    if (path.startsWith('http') || path.startsWith('/')) return getProxiedImageUrl(path);
    return buildStorageUrl(path);
};

const isVideoMedia = (path: string | null | undefined): boolean => {
    if (!path || typeof path !== 'string') return false;
    const lower = path.toLowerCase();
    return lower.endsWith('.mp4') || lower.endsWith('.webm') || lower.endsWith('.mov') || lower.includes('.mp4?') || lower.includes('.webm?') || lower.includes('/video/');

};

const getProductMediaUrls = (product?: Product | null): string[] => {
    if (!product) return [];
    const raw = (Array.isArray(product.media_urls) && product.media_urls.length > 0)
        ? product.media_urls
        : (Array.isArray(product.imagens) ? product.imagens : []);
    return raw.filter((url): url is string => typeof url === 'string' && url.trim().length > 0);
};

interface ProductPageContentProps {
    id: number;
    initialProduct?: Product | null;
    initialRelatedProducts?: Product[];
    initialIsPromo?: boolean;
    categoryName?: string | null;
    activeCampaign?: ActiveCampaignForPricing | null;
}

export default function ProductPageContent({
    id,
    initialProduct,
    initialRelatedProducts,
    initialIsPromo,
    categoryName,
    activeCampaign,
}: ProductPageContentProps) {
    const { showToast } = useToast();
    const addRecentlyViewed = useRecentlyViewedStore(state => state.addView);
    const { trackProductView, trackAddToCart, trackEvent } = useAnalytics();

    const [product, setProduct] = useState<Product | null>(initialProduct || null);
    const [relatedProducts, setRelatedProducts] = useState<Product[]>(initialRelatedProducts || []);
    const [categories, setCategories] = useState<any[]>([]);
    const [loading, setLoading] = useState(!initialProduct);
    const [selectedVariant, setSelectedVariant] = useState<string>('');
    const [currentImageIndex, setCurrentImageIndex] = useState(0);
    const [isDescExpanded, setIsDescExpanded] = useState(false);
    const [showAllThumbs, setShowAllThumbs] = useState(false);
    const [nowMs, setNowMs] = useState<number | null>(null);
    const [isZoomOpen, setIsZoomOpen] = useState(false);
    const trackedViewProductIdRef = useRef<number | null>(null);

    useEffect(() => {
        setNowMs(Date.now());
        const timer = setInterval(() => {
            setNowMs(Date.now());
        }, 60_000);
        return () => clearInterval(timer);
    }, []);

    useEffect(() => {
        // Carrega miniaturas secundárias somente após a medição crítica do LCP inicial
        const timer = setTimeout(() => {
            setShowAllThumbs(true);
        }, 5000);
        return () => clearTimeout(timer);
    }, []);

    const touchStartX = useRef<number | null>(null);
    const touchEndX = useRef<number | null>(null);
    const thumbnailsRef = useRef<HTMLDivElement | null>(null);

    const [showPurchaseModal, setShowPurchaseModal] = useState(false);


    const setupProductState = useCallback((data: Product) => {
        const variants = data.variants as unknown as ProductVariant | null;
        if (variants && Array.isArray(variants.opcoes) && variants.opcoes.length > 0) {
            const queryVariant =
                typeof window !== 'undefined'
                    ? new URLSearchParams(window.location.search).get(VARIANT_QUERY_PARAM)
                    : null;
            setSelectedVariant(resolveVariantOptionFromQuery(variants.opcoes, queryVariant));
        } else {
            setSelectedVariant('');
        }
    }, []);

    useEffect(() => {
        const variants = product?.variants as unknown as ProductVariant | null | undefined;
        if (!variants || !Array.isArray(variants.opcoes) || variants.opcoes.length === 0) {
            return;
        }
        const handlePopState = () => {
            const queryVariant = new URLSearchParams(window.location.search).get(VARIANT_QUERY_PARAM);
            setSelectedVariant(resolveVariantOptionFromQuery(variants.opcoes, queryVariant));
        };
        window.addEventListener('popstate', handlePopState);
        return () => window.removeEventListener('popstate', handlePopState);
    }, [product]);

    useEffect(() => {
        if (!product || !selectedVariant) return;
        const variants = product.variants as unknown as ProductVariant | null | undefined;
        const mappedImage = resolveVariantImageUrl(variants, selectedVariant, product.id);
        if (!mappedImage) return;

        const mediaUrls = getProductMediaUrls(product);
        const normalizedTarget = resolveOriginalUrl(mappedImage);
        const matchedIndex = mediaUrls.findIndex(
            (url) => url === mappedImage || resolveOriginalUrl(url) === normalizedTarget
        );
        if (matchedIndex >= 0) {
            setCurrentImageIndex(matchedIndex);
        }
    }, [product, selectedVariant]);

    const fetchRelatedProducts = useCallback(async (currentProduct: Product) => {
        const buildRelatedQuery = (columns: string) => {
            if (currentProduct.produtos_relacionados_ids && currentProduct.produtos_relacionados_ids.length > 0) {
                return supabase.from('produtos').select(columns).in('id', currentProduct.produtos_relacionados_ids);
            }
            let query = supabase.from('produtos').select(columns).neq('id', currentProduct.id).limit(10);
            if (currentProduct.categoria_id) {
                query = query.eq('categoria_id', currentProduct.categoria_id);
            }
            return query;
        };

        let { data, error } = await buildRelatedQuery(PUBLIC_PRODUCT_COLUMNS);
        if (error && isColumnMissingError(error)) {
            const fallback = await buildRelatedQuery(PUBLIC_PRODUCT_COLUMNS_LEGACY);
            data = fallback.data as any;
            error = fallback.error;
        }

        if (data && !error) {
            const sanitized = (data as unknown as Product[]).map((item) => stripInternalMerchantFields(item));
            if (currentProduct.produtos_relacionados_ids && currentProduct.produtos_relacionados_ids.length > 0) {
                setRelatedProducts(sanitized);
            } else {
                const sorted = sanitized.sort((a, b) => b.id - a.id).slice(0, 4);
                setRelatedProducts(sorted);
            }
        }
    }, []);

    const fetchProduct = useCallback(async (productId: number) => {
        setLoading(true);
        try {
            let { data, error } = await supabase
                .from('produtos')
                .select(PUBLIC_PRODUCT_COLUMNS)
                .eq('id', productId)
                .single();
            if (error && isColumnMissingError(error)) {
                const fallback = await supabase
                    .from('produtos')
                    .select(PUBLIC_PRODUCT_COLUMNS_LEGACY)
                    .eq('id', productId)
                    .single();
                data = fallback.data as any;
                error = fallback.error;
            }
            if (error) throw error;
            const sanitized = stripInternalMerchantFields(data as unknown as Product);
            setProduct(sanitized);
            setupProductState(sanitized);
            fetchRelatedProducts(sanitized);
        } catch (error) {
            console.error('Error fetching product:', error);
        } finally {
            setLoading(false);
        }
    }, [setupProductState, fetchRelatedProducts]);

    const loadCategories = useCallback(async () => {
        try {
            const { data } = await supabase.from('categorias').select('*').order('nome');
            setCategories(data || []);
        } catch (error) {
            console.error('Error loading categories:', error);
        }
    }, []);

    useEffect(() => {
        if (!initialProduct && id) {
            fetchProduct(id);
        } else if (initialProduct) {
            setupProductState(initialProduct);
            if (initialRelatedProducts === undefined) {
                fetchRelatedProducts(initialProduct);
            }
            setLoading(false);
            addRecentlyViewed(initialProduct);
        }
        if (categoryName === undefined) {
            loadCategories();
        }
    }, [id, initialProduct, initialRelatedProducts, categoryName, addRecentlyViewed, fetchProduct, setupProductState, fetchRelatedProducts, loadCategories]);

    const checkPromo = useCallback((p: Product, fallbackPromo?: boolean) => {
        if (nowMs !== null) {
            return isProductPromoActive(p, nowMs);
        }
        if (fallbackPromo !== undefined) {
            return fallbackPromo;
        }
        return !p.inicio_promocao && !p.fim_promocao && isProductPromoActive(p, 0);
    }, [nowMs]);

    useEffect(() => {
        if (product && trackedViewProductIdRef.current !== product.id) {
            trackedViewProductIdRef.current = product.id;
            const price = getUnitPriceWithCampaign(
                {
                    id: product.id,
                    preco: product.preco,
                    preco_promocional: product.preco_promocional,
                    preco_pix: null,
                    inicio_promocao: product.inicio_promocao,
                    fim_promocao: product.fim_promocao,
                    em_estoque: product.em_estoque,
                },
                'cartao_credito',
                activeCampaign,
                nowMs ?? undefined
            );
            trackProductView(
                String(product.id),
                product.nome,
                String(product.categoria_id || 'sem-categoria'),
                price
            );
        }
    }, [product, activeCampaign, nowMs, trackProductView]);

    const addItem = useCartStore((state: CartState) => state.addItem);

    const getDisplayedPrice = (p: Product, method: string) => {
        const normalizedMethod = method.toLowerCase() === 'pix' ? 'pix' : 'cartao_credito';
        return getUnitPriceWithCampaign(
            {
                id: p.id,
                preco: p.preco,
                preco_promocional: p.preco_promocional,
                preco_pix: p.preco_pix,
                inicio_promocao: p.inicio_promocao,
                fim_promocao: p.fim_promocao,
                em_estoque: p.em_estoque,
            },
            normalizedMethod,
            activeCampaign,
            nowMs ?? undefined
        );
    };

    const addToCart = () => {
        if (!product) return;

        const variants = product.variants as unknown as ProductVariant | null;
        const purchaseEligibility = resolveProductPurchaseEligibility({ ...product, variants });
        if (!purchaseEligibility.purchasable) {
            showToast(purchaseEligibility.reason || 'Produto indisponível no momento.', 'error');
            return;
        }
        const hasValidVariants = Boolean(variants && Array.isArray(variants.opcoes) && variants.opcoes.length > 0);
        if (hasValidVariants && !selectedVariant) {
            showToast(`Por favor, selecione uma opção de ${variants?.tipo || 'variação'}`, 'error');
            return;
        }

        const price = getDisplayedPrice(product, 'pix');

        trackAddToCart(String(product.id), product.nome, 1, price);

        const cartItem: CartItem = {
            produto_id: product.id,
            quantidade: 1,
            variante: hasValidVariants && variants ? { tipo: variants.tipo, opcao: selectedVariant } : null
        };

        addItem(cartItem);
    };



    const handleShare = async () => {
        if (!product) return;
        const url = window.location.href;
        const title = `${product.nome} | Gringa Style`;
        const text = `Confira ${product.nome} na Gringa Style!`;

        trackEvent({
            event: 'share',
            category: 'engagement',
            action: 'share',
            label: product.nome
        });

        if (navigator.share) {
            try {
                await navigator.share({ title, text, url });
            } catch (error) {
                console.log('Error sharing:', error);
            }
        } else {
            navigator.clipboard.writeText(url);
            showToast('Link copiado para a área de transferência!', 'success');
        }
    };

    const onTouchStart = (e: React.TouchEvent) => {
        touchEndX.current = null;
        touchStartX.current = e.targetTouches[0].clientX;
    };

    const onTouchMove = (e: React.TouchEvent) => {
        touchEndX.current = e.targetTouches[0].clientX;
    };

    const onTouchEnd = () => {
        if (!touchStartX.current || !touchEndX.current) return;
        const distance = touchStartX.current - touchEndX.current;
        const isLeftSwipe = distance > 50;
        const isRightSwipe = distance < -50;

        const mediaUrls = getProductMediaUrls(product);
        if (mediaUrls.length <= 1) return;

        if (isLeftSwipe) {
            setCurrentImageIndex((prev) => (prev + 1) % mediaUrls.length);
        }
        if (isRightSwipe) {
            setCurrentImageIndex((prev) => (prev - 1 + mediaUrls.length) % mediaUrls.length);
        }
    };

    const handlePrevMedia = useCallback(() => {
        const mediaUrls = getProductMediaUrls(product);
        if (mediaUrls.length <= 1) return;
        setCurrentImageIndex((prev) => (prev - 1 + mediaUrls.length) % mediaUrls.length);
    }, [product]);

    const handleNextMedia = useCallback(() => {
        const mediaUrls = getProductMediaUrls(product);
        if (mediaUrls.length <= 1) return;
        setCurrentImageIndex((prev) => (prev + 1) % mediaUrls.length);
    }, [product]);

    const scrollThumbnails = (direction: 'left' | 'right') => {
        if (!thumbnailsRef.current) return;
        const scrollAmount = direction === 'left' ? -220 : 220;
        thumbnailsRef.current.scrollBy({ left: scrollAmount, behavior: 'smooth' });
    };

    useEffect(() => {
        if (thumbnailsRef.current && thumbnailsRef.current.children[currentImageIndex]) {
            const activeEl = thumbnailsRef.current.children[currentImageIndex] as HTMLElement;
            activeEl.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
        }
    }, [currentImageIndex]);

    if (loading) return <div className="container" style={{ padding: '50px 0', textAlign: 'center', color: 'white' }}>Carregando produto...</div>;
    if (!product) return <div className="container" style={{ padding: '50px 0', textAlign: 'center', color: 'white' }}>Produto não encontrado.</div>;

    const mediaUrls = getProductMediaUrls(product);
    const currentMedia = mediaUrls[currentImageIndex];
    const isCurrentMediaVideo = isVideoMedia(currentMedia) || (currentImageIndex === 0 && !!product.video);
    const currentVideoUrl = (currentImageIndex === 0 && product.video) ? resolveOriginalUrl(product.video) : (currentMedia ? resolveOriginalUrl(currentMedia) : '');
    const videoUrl = currentVideoUrl;
    const variants = product.variants as unknown as ProductVariant | null;
    const fallbackImage = '/imagens/logo_gringa_style.png';

    const MAX_DESC_LENGTH = 150;
    const isLongDescription = Boolean(product.descricao && product.descricao.length > MAX_DESC_LENGTH);

    const isPromo = checkPromo(product, initialIsPromo);
    const effectiveNow = nowMs ?? undefined;
    const cardPrice = getUnitPriceWithCampaign(
        {
            id: product.id,
            preco: product.preco,
            preco_promocional: product.preco_promocional,
            preco_pix: null,
            inicio_promocao: product.inicio_promocao,
            fim_promocao: product.fim_promocao,
            em_estoque: product.em_estoque,
        },
        'cartao_credito',
        activeCampaign,
        effectiveNow
    );
    const hasStandardDiscount = cardPrice < product.preco;
    const standardDiscountPercent = hasStandardDiscount
        ? Math.round(((product.preco - cardPrice) / product.preco) * 100)
        : 0;
    const hasPixDiscount = Boolean(product.preco_pix && product.preco_pix > 0 && product.preco_pix < cardPrice);
    const pixPrice = hasPixDiscount ? product.preco_pix! : cardPrice;
    const pixDiscountPercent = hasPixDiscount
        ? Math.round(((cardPrice - pixPrice) / cardPrice) * 100)
        : 0;

    const merchantProductInput = { ...product, variants };
    const eligibility = resolveProductPurchaseEligibility(merchantProductInput);
    const resolvedHandlingTime = resolveMerchantHandlingTime(merchantProductInput);
    const formattedAvailabilityDate = eligibility.availabilityDate
        ? new Date(eligibility.availabilityDate).toLocaleDateString('pt-BR', { timeZone: 'UTC' })
        : null;
    const handlingTimeRange =
        resolvedHandlingTime.minHandlingTime === resolvedHandlingTime.maxHandlingTime
            ? `${resolvedHandlingTime.minHandlingTime} ${resolvedHandlingTime.minHandlingTime === 1 ? 'dia útil' : 'dias úteis'}`
            : `${resolvedHandlingTime.minHandlingTime}–${resolvedHandlingTime.maxHandlingTime} dias úteis`;
    const handlingTimeLabel =
        resolvedHandlingTime.minHandlingTime === resolvedHandlingTime.maxHandlingTime
            ? resolvedHandlingTime.minHandlingTime === 0
                ? 'envio imediato no mesmo dia útil'
                : resolvedHandlingTime.minHandlingTime === 1
                    ? 'preparo em 1 dia útil'
                    : `preparo em ${resolvedHandlingTime.minHandlingTime} dias úteis`
            : `preparo em ${resolvedHandlingTime.minHandlingTime} a ${resolvedHandlingTime.maxHandlingTime} dias úteis`;

    const resolvedCategoryName = categoryName ?? (product.categoria_id ? categories?.find((c: any) => c.id === product.categoria_id)?.nome : null);

    return (
        <div className="container produto-page-container">
            <CartRecoveryBanner context="product_page" />

            {product && (
                <Breadcrumbs
                    items={[
                        {
                            label: resolvedCategoryName || 'Produtos',
                            href: product.categoria_id ? `/categoria/${getCanonicalCategorySlug({ id: product.categoria_id, nome: resolvedCategoryName })}` : '/loja'
                        },
                        { label: product.nome }
                    ]}
                />
            )}

            <div className="titulo-mobile-container" style={{ display: 'none', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '15px', marginTop: '20px' }}>
                <span role="heading" aria-level={1} style={{ fontFamily: 'var(--fonte-titulos)', fontSize: '2rem', lineHeight: '1.1', color: 'var(--cor-destaque)', margin: 0, fontWeight: 'bold', display: 'block' }}>{product?.nome}</span>
                <button onClick={handleShare} className="btn-share" aria-label="Compartilhar" style={{ background: 'none', border: 'none', color: '#ccc', cursor: 'pointer', padding: '0 0 0 10px' }}>
                    <Share2 size={24} />
                </button>
            </div>

            <div className="detalhe-produto-container">
                <div className="produto-detalhe-coluna-img">
                    <div
                        style={{ position: 'relative', width: '100%', maxWidth: '540px', margin: '0 auto', borderRadius: '12px', overflow: 'hidden', backgroundColor: '#111' }}
                        onTouchStart={onTouchStart}
                        onTouchMove={onTouchMove}
                        onTouchEnd={onTouchEnd}
                    >
                        {hasStandardDiscount && standardDiscountPercent > 0 && (
                            <div style={{ position: 'absolute', top: '15px', left: '15px', backgroundColor: 'var(--cor-destaque)', color: '#000', padding: '6px 12px', fontWeight: '900', borderRadius: '6px', zIndex: 10, fontSize: '0.9rem', boxShadow: '0 4px 10px rgba(0,0,0,0.5)' }}>
                                {standardDiscountPercent}% OFF
                            </div>
                        )}

                        <div style={{ position: 'absolute', top: '12px', right: '12px', zIndex: 20 }}>
                            <WishlistButton product={product} variant="icon" size="md" />
                        </div>

                        {isCurrentMediaVideo && currentVideoUrl ? (
                            <video src={currentVideoUrl} controls muted loop playsInline className="video-principal" style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
                        ) : (
                            <div className="container-imagem-zoom">
                                <Image
                                    id="produto-imagem-principal"
                                    src={currentMedia ? resolveOriginalUrl(currentMedia) : fallbackImage}
                                    alt={product.nome}
                                    fill
                                    sizes="(max-width: 768px) 100vw, 600px"
                                    draggable={false}
                                    style={{ objectFit: 'contain', cursor: 'zoom-in' }}
                                    onClick={() => {
                                        setIsZoomOpen(true);
                                        trackEvent({
                                            event: 'image_zoom',
                                            category: 'engagement',
                                            action: 'zoom',
                                            label: String(product.id),
                                            value: currentImageIndex
                                        });
                                    }}
                                    priority={true}
                                    loading="eager"
                                    fetchPriority="high"
                                    placeholder="blur"
                                    blurDataURL={BLUR_DATA_URL}
                                />
                                <ImageZoom
                                    src={currentMedia ? resolveOriginalUrl(currentMedia) : fallbackImage}
                                    alt={product.nome}
                                    imageIndex={currentImageIndex}
                                    productId={product.id}
                                    isOpen={isZoomOpen}
                                    onOpenChange={setIsZoomOpen}
                                />
                            </div>
                        )}

                        {/* Setas de navegação desktop */}
                        {mediaUrls.length > 1 && (
                            <>
                                <button
                                    type="button"
                                    className="produto-nav-btn produto-nav-btn-prev"
                                    onClick={handlePrevMedia}
                                    aria-label="Imagem anterior"
                                    title="Foto anterior"
                                >
                                    <ChevronLeft size={24} />
                                </button>
                                <button
                                    type="button"
                                    className="produto-nav-btn produto-nav-btn-next"
                                    onClick={handleNextMedia}
                                    aria-label="Próxima imagem"
                                    title="Próxima foto"
                                >
                                    <ChevronRight size={24} />
                                </button>
                            </>
                        )}

                        {/* Indicador de Fotos: Dots para <= 6 fotos ou Badge para > 6 fotos */}
                        {mediaUrls.length > 1 && (
                            mediaUrls.length <= 6 ? (
                                <div style={{ display: 'flex', justifyContent: 'center', gap: '4px', position: 'absolute', bottom: '10px', width: '100%', zIndex: 12 }}>
                                    {mediaUrls.map((_, idx) => (
                                        <button
                                            key={idx}
                                            type="button"
                                            onClick={() => setCurrentImageIndex(idx)}
                                            aria-label={`Ir para mídia ${idx + 1} de ${mediaUrls.length}`}
                                            aria-current={idx === currentImageIndex ? 'true' : undefined}
                                            style={{
                                                minWidth: '24px',
                                                minHeight: '24px',
                                                padding: '8px 2px',
                                                background: 'transparent',
                                                border: 'none',
                                                display: 'inline-flex',
                                                alignItems: 'center',
                                                justifyContent: 'center',
                                                cursor: 'pointer',
                                            }}
                                        >
                                            <span
                                                style={{
                                                    width: idx === currentImageIndex ? '20px' : '8px',
                                                    height: '8px',
                                                    borderRadius: '4px',
                                                    backgroundColor: idx === currentImageIndex ? 'var(--cor-destaque)' : 'rgba(255,255,255,0.6)',
                                                    transition: 'all 0.3s ease',
                                                    boxShadow: '0 2px 4px rgba(0,0,0,0.8)',
                                                    display: 'block',
                                                }}
                                            />
                                        </button>
                                    ))}
                                </div>
                            ) : (
                                <div className="badge-contador-fotos">
                                    {currentImageIndex + 1} / {mediaUrls.length}
                                </div>
                            )
                        )}
                    </div>

                    {/* Galeria de Miniaturas com Navegação Fluida */}
                    {mediaUrls.length > 1 && (
                        <div className="produto-miniaturas-container">
                            {mediaUrls.length > 4 && (
                                <button
                                    type="button"
                                    className="miniatura-nav-btn"
                                    onClick={() => scrollThumbnails('left')}
                                    aria-label="Rolar fotos anteriores"
                                    title="Rolar para esquerda"
                                >
                                    <ChevronLeft size={18} />
                                </button>
                            )}

                            <div
                                className="produto-miniaturas"
                                ref={thumbnailsRef}
                                onMouseEnter={() => setShowAllThumbs(true)}
                                onTouchStart={() => setShowAllThumbs(true)}
                            >
                                {mediaUrls.map((url, idx) => {
                                    const isThumbVideo = isVideoMedia(url) || (idx === 0 && !!product.video);
                                    if (isThumbVideo) {
                                        return (
                                            <button
                                                key={idx}
                                                type="button"
                                                className={`miniatura-img ${idx === currentImageIndex ? 'ativa' : ''}`}
                                                onClick={() => setCurrentImageIndex(idx)}
                                                style={{
                                                    width: 80,
                                                    height: 80,
                                                    padding: 0,
                                                    backgroundColor: '#1a1a1a',
                                                    display: 'flex',
                                                    alignItems: 'center',
                                                    justifyContent: 'center',
                                                    borderRadius: '6px',
                                                    overflow: 'hidden',
                                                    cursor: 'pointer',
                                                    border: idx === currentImageIndex ? '2px solid var(--cor-destaque)' : '1px solid #333'
                                                }}
                                                aria-label="Reproduzir vídeo do produto"
                                                aria-current={idx === currentImageIndex ? 'true' : undefined}
                                            >
                                                <Play size={24} style={{ color: 'var(--cor-destaque)' }} />
                                            </button>
                                        );
                                    }

                                    // Para fotos além da 4ª miniatura: renderiza placeholder leve inicialmente para não saturar banda 4G
                                    const shouldRenderImg = idx < 4 || idx === currentImageIndex || showAllThumbs;
                                    if (!shouldRenderImg) {
                                        return (
                                            <button
                                                key={idx}
                                                type="button"
                                                className={`miniatura-img ${idx === currentImageIndex ? 'ativa' : ''}`}
                                                onClick={() => {
                                                    setShowAllThumbs(true);
                                                    setCurrentImageIndex(idx);
                                                }}
                                                style={{
                                                    width: 80,
                                                    height: 80,
                                                    padding: 0,
                                                    backgroundColor: '#1c1c1c',
                                                    borderRadius: '6px',
                                                    flexShrink: 0,
                                                    cursor: 'pointer',
                                                    border: '1px solid #333'
                                                }}
                                                aria-label={`${product?.nome || 'Equipamento'} - Foto ${idx + 1}`}
                                                aria-current={idx === currentImageIndex ? 'true' : undefined}
                                            />
                                        );
                                    }

                                    const originalSrc = resolveOriginalUrl(url) || fallbackImage;
                                    return (
                                        <button
                                            key={idx}
                                            type="button"
                                            className={`miniatura-img ${idx === currentImageIndex ? 'ativa' : ''}`}
                                            onClick={() => setCurrentImageIndex(idx)}
                                            aria-label={`Ver foto ${idx + 1} de ${product?.nome || 'equipamento'}`}
                                            aria-current={idx === currentImageIndex ? 'true' : undefined}
                                            style={{ padding: 0, overflow: 'hidden', position: 'relative' }}
                                        >
                                            <Image
                                                src={originalSrc}
                                                alt=""
                                                loading="lazy"
                                                width={80}
                                                height={80}
                                                sizes="80px"
                                                style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                                            />
                                        </button>
                                    );
                                })}
                            </div>

                            {mediaUrls.length > 4 && (
                                <button
                                    type="button"
                                    className="miniatura-nav-btn"
                                    onClick={() => scrollThumbnails('right')}
                                    aria-label="Rolar mais fotos"
                                    title="Rolar para direita"
                                >
                                    <ChevronRight size={18} />
                                </button>
                            )}
                        </div>
                    )}

                    <div className="produto-descricao-container desktop-only-description" style={{ marginTop: '24px', borderTop: '1px solid #333', paddingTop: '24px' }}>
                        <h2 style={{ fontSize: '1.2rem', marginBottom: '12px', color: 'var(--cor-destaque)', fontFamily: 'var(--fonte-titulos)' }}>
                            Detalhes do Equipamento
                        </h2>

                        <div style={{ color: '#bbb', lineHeight: '1.7', fontSize: '0.95rem' }}>
                            {product.descricao && (
                                <>
                                    <p
                                        style={
                                            isLongDescription && !isDescExpanded
                                                ? {
                                                      whiteSpace: 'pre-line',
                                                      display: '-webkit-box',
                                                      WebkitLineClamp: 4,
                                                      WebkitBoxOrient: 'vertical',
                                                      overflow: 'hidden',
                                                      margin: 0,
                                                  }
                                                : { whiteSpace: 'pre-wrap', margin: 0 }
                                        }
                                    >
                                        {product.descricao}
                                    </p>
                                    {isLongDescription && (
                                        <button
                                            type="button"
                                            aria-expanded={isDescExpanded}
                                            onClick={() => setIsDescExpanded((prev) => !prev)}
                                            style={{
                                                background: 'none',
                                                border: 'none',
                                                color: isDescExpanded ? '#a1a1aa' : 'var(--cor-destaque)',
                                                fontWeight: 'bold',
                                                cursor: 'pointer',
                                                padding: isDescExpanded ? '10px 0 0' : '10px 0',
                                                display: 'flex',
                                                alignItems: 'center',
                                                gap: '5px',
                                                fontSize: '0.95rem',
                                            }}
                                        >
                                            {isDescExpanded ? (
                                                <>Ocultar descrição <ChevronUp size={16} /></>
                                            ) : (
                                                <>Ler descrição completa <ChevronDown size={16} /></>
                                            )}
                                        </button>
                                    )}
                                </>
                            )}
                        </div>
                    </div>
                </div>

                <div className="produto-detalhe-coluna-info">
                    <div className="titulo-desktop-container" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '15px' }}>
                        <h1 style={{ fontFamily: 'var(--fonte-titulos)', fontSize: '2.5rem', lineHeight: '1.1', color: 'var(--cor-destaque)', margin: 0 }}>{product.nome}</h1>
                        <button onClick={handleShare} className="btn-share" aria-label="Compartilhar" style={{ background: 'none', border: 'none', color: '#ccc', cursor: 'pointer', padding: '0 0 0 10px' }}>
                            <Share2 size={24} />
                        </button>
                    </div>

                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'center', marginBottom: '10px' }}>
                        {!eligibility.purchasable ? (
                            <p className="status-estoque-detalhe fora-de-estoque" style={{ display: 'inline-block', padding: '6px 12px', borderRadius: '999px', fontSize: '0.85rem', fontWeight: 'bold', backgroundColor: 'rgba(220, 53, 69, 0.15)', color: '#f87171', border: '1px solid rgba(220, 53, 69, 0.3)' }}>
                                ✕ {eligibility.isPreorder ? 'Pré-venda (sem data definida)' : eligibility.isBackorder ? 'Em reposição (sem data definida)' : eligibility.label}
                            </p>
                        ) : eligibility.isPreorder ? (
                            <p className="status-estoque-detalhe sob-encomenda" style={{ display: 'inline-block', padding: '6px 12px', borderRadius: '999px', fontSize: '0.85rem', fontWeight: 'bold', backgroundColor: 'rgba(245, 158, 11, 0.15)', color: '#fbbf24', border: '1px solid rgba(245, 158, 11, 0.35)' }}>
                                📅 Pré-venda{formattedAvailabilityDate ? ` · Envio em ${formattedAvailabilityDate}` : ''}
                            </p>
                        ) : eligibility.isBackorder ? (
                            <p className="status-estoque-detalhe sob-encomenda" style={{ display: 'inline-block', padding: '6px 12px', borderRadius: '999px', fontSize: '0.85rem', fontWeight: 'bold', backgroundColor: 'rgba(245, 158, 11, 0.15)', color: '#fbbf24', border: '1px solid rgba(245, 158, 11, 0.35)' }}>
                                🔄 Em reposição{formattedAvailabilityDate ? ` · Previsão ${formattedAvailabilityDate}` : ''} ({handlingTimeRange})
                            </p>
                        ) : eligibility.manufacturingMode === 'pronta_entrega' ? (
                            <p className="status-estoque-detalhe em-estoque" style={{ display: 'inline-block', padding: '6px 12px', borderRadius: '999px', fontSize: '0.85rem', fontWeight: 'bold', backgroundColor: 'rgba(40, 167, 69, 0.15)', color: '#4ade80', border: '1px solid rgba(40, 167, 69, 0.3)' }}>
                                ✓ Pronta Entrega ({handlingTimeRange})
                            </p>
                        ) : (
                            <p className="status-estoque-detalhe sob-encomenda" style={{ display: 'inline-block', padding: '6px 12px', borderRadius: '999px', fontSize: '0.85rem', fontWeight: 'bold', backgroundColor: 'rgba(245, 158, 11, 0.15)', color: '#fbbf24', border: '1px solid rgba(245, 158, 11, 0.35)' }}>
                                📦 Sob Encomenda ({handlingTimeRange})
                            </p>
                        )}
                        <SavingsBadge originalPrice={product.preco} promotionalPrice={hasStandardDiscount ? cardPrice : null} />
                    </div>

                    {eligibility.purchasable ? (
                        <p style={{ fontSize: '0.85rem', color: '#a1a1aa', margin: '0 0 14px 0' }}>
                            Prazo de despacho: <strong style={{ color: '#e4e4e7' }}>{handlingTimeLabel}</strong>
                            {formattedAvailabilityDate && (eligibility.isPreorder || eligibility.isBackorder)
                                ? ` · Disponível em ${formattedAvailabilityDate}`
                                : ''}
                        </p>
                    ) : eligibility.reason ? (
                        <p style={{ fontSize: '0.85rem', color: '#fca5a5', margin: '0 0 14px 0' }}>
                            {eligibility.reason}
                        </p>
                    ) : null}

                    <div className="produto-detalhe-preco" style={{ margin: '10px 0 25px 0' }}>
                        {hasStandardDiscount && (
                            <span className="preco-antigo" style={{ fontSize: '1.1rem', color: '#888', textDecoration: 'line-through', display: 'block', marginBottom: '2px' }}>
                                De R$ {product.preco.toFixed(2).replace('.', ',')}
                            </span>
                        )}
                        <span className="preco-novo" style={{ fontSize: '2.5rem', fontWeight: '900', color: '#fff', display: 'block', lineHeight: 1.1 }}>
                            R$ {cardPrice.toFixed(2).replace('.', ',')}
                        </span>
                        <p style={{ fontSize: '0.95rem', color: '#ccc', marginTop: '6px', marginBottom: 0 }}>
                            em até 12x no cartão
                        </p>
                        {hasPixDiscount && (
                            <div
                                style={{
                                    marginTop: '10px',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '6px',
                                    flexWrap: 'wrap',
                                    backgroundColor: 'rgba(34, 197, 94, 0.15)',
                                    color: '#4ade80',
                                    border: '1px solid rgba(34, 197, 94, 0.35)',
                                    padding: '8px 12px',
                                    borderRadius: '8px',
                                    fontSize: '0.95rem',
                                    fontWeight: '700',
                                }}
                            >
                                <span>R$ {pixPrice.toFixed(2).replace('.', ',')} no PIX</span>
                                {pixDiscountPercent > 0 && (
                                    <span style={{ color: '#86efac', fontWeight: '600' }}>
                                        — Economize {pixDiscountPercent}% pagando no PIX
                                    </span>
                                )}
                            </div>
                        )}
                        <PaymentMethods showLabel={true} compact={false} />
                    </div>

                    {variants && Array.isArray(variants.opcoes) && variants.opcoes.length > 0 && (
                        <div className="produto-variantes" style={{ marginBottom: '25px', padding: '15px', backgroundColor: '#1a1a1a', borderRadius: '8px', border: '1px solid #333' }}>
                            <label htmlFor="select-variante" style={{ display: 'block', marginBottom: '8px', fontWeight: 'bold', color: '#eee' }}>
                                Escolha {variants.tipo}:
                            </label>
                            <select
                                id="select-variante"
                                aria-label={`Escolha ${variants.tipo}`}
                                className="select-variante"
                                value={selectedVariant}
                                onChange={(e) => setSelectedVariant(e.target.value)}
                                style={{ width: '100%', padding: '14px', backgroundColor: '#222', color: 'white', border: '1px solid #444', borderRadius: '6px', fontSize: '1rem', outline: 'none', cursor: 'pointer' }}
                            >
                                <option value="" disabled>Selecione uma opção</option>
                                {variants.opcoes.map((opt: string) => (
                                    <option key={opt} value={opt}>{opt}</option>
                                ))}
                            </select>
                        </div>
                    )}

                    <div className="produto-detalhe-botoes" style={{ display: 'flex', flexDirection: 'column', gap: '15px' }}>
                        {eligibility.purchasable ? (
                            <>
                                <button
                                    className="btn btn-adicionar"
                                    onClick={addToCart}
                                    style={{ padding: '18px', fontSize: '1.2rem', fontWeight: '900', borderRadius: '12px', textTransform: 'uppercase', letterSpacing: '1px', boxShadow: '0 10px 24px rgba(255, 107, 0, 0.18)', transition: 'transform 0.2s', border: '1px solid rgba(255,255,255,0.12)', background: 'linear-gradient(135deg, rgba(255,165,0,0.95), rgba(255,140,0,0.9))', color: '#111', backdropFilter: 'blur(10px)' }}
                                >
                                    Adicionar ao Carrinho
                                </button>

                                <button
                                    className="btn btn-secundario"
                                    onClick={() => setShowPurchaseModal(true)}
                                    style={{ padding: '16px', fontSize: '1.05rem', background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.16)', color: '#fff', borderRadius: '12px', fontWeight: 'bold', display: 'flex', justifyContent: 'center', alignItems: 'center', gap: '8px', backdropFilter: 'blur(10px)' }}
                                >
                                    Comprar Rápido via WhatsApp
                                </button>
                            </>
                        ) : (
                            <button
                                className="btn btn-avise-me"
                                onClick={() => window.open(buildWhatsAppUrl(`Olá, gostaria de ser avisado quando o produto *${product.nome}* estiver disponível para compra.`), '_blank')}
                                style={{ backgroundColor: '#444', color: 'white', width: '100%', padding: '18px', border: 'none', borderRadius: '8px', cursor: 'pointer', fontWeight: 'bold', fontSize: '1.1rem' }}
                            >
                                Avise-me quando chegar
                            </button>
                        )}
                    </div>

                    <ShippingEstimator productId={product.id} />

                    <div style={{ marginTop: '16px', padding: '14px 16px', borderRadius: '10px', background: 'linear-gradient(135deg, rgba(255, 107, 0, 0.12) 0%, rgba(255, 107, 0, 0.06) 100%)', border: '1px solid rgba(255, 107, 0, 0.25)' }}>
                        <div style={{ fontWeight: 800, color: 'white', marginBottom: '6px' }}>
                            {eligibility.purchasable ? 'Compra rápida e segura' : 'Produto indisponível no momento'}
                        </div>
                        <div style={{ color: '#ffd2ae', fontSize: '0.92rem', lineHeight: 1.6 }}>
                            {!eligibility.purchasable
                                ? `${eligibility.reason || 'Produto indisponível no momento.'} Clique em "Avise-me quando chegar" para ser avisado no WhatsApp assim que estiver disponível.`
                                : eligibility.isPreorder
                                    ? `Pré-venda com ${handlingTimeLabel}${formattedAvailabilityDate ? ` (envio previsto a partir de ${formattedAvailabilityDate})` : ''}, pagamento confiável e atendimento direto no WhatsApp.`
                                    : eligibility.isBackorder
                                        ? `Produção sob encomenda com ${handlingTimeLabel}${formattedAvailabilityDate ? ` (previsão ${formattedAvailabilityDate})` : ''}, envio seguro para todo o Brasil e atendimento direto no WhatsApp.`
                                        : eligibility.label === 'Pronta Entrega'
                                            ? `Pronta entrega com ${handlingTimeLabel}, envio rápido, pagamento confiável e atendimento direto no WhatsApp para você comprar com mais praticidade.`
                                            : `Produção sob encomenda com ${handlingTimeLabel}, envio seguro para todo o Brasil, pagamento confiável e atendimento direto no WhatsApp.`}
                        </div>
                    </div>

                    <div className="produto-descricao-container mobile-only-description" style={{ marginTop: '20px', borderTop: '1px solid #333', paddingTop: '20px' }}>
                        <h2 style={{ fontSize: '1.1rem', marginBottom: '10px', color: 'var(--cor-destaque)', fontFamily: 'var(--fonte-titulos)' }}>
                            Detalhes do Equipamento
                        </h2>

                        <div style={{ color: '#bbb', lineHeight: '1.6', fontSize: '0.95rem' }}>
                            {product.descricao && (
                                <>
                                    <p
                                        style={
                                            isLongDescription && !isDescExpanded
                                                ? {
                                                      whiteSpace: 'pre-line',
                                                      display: '-webkit-box',
                                                      WebkitLineClamp: 4,
                                                      WebkitBoxOrient: 'vertical',
                                                      overflow: 'hidden',
                                                      margin: 0,
                                                  }
                                                : { whiteSpace: 'pre-wrap', margin: 0 }
                                        }
                                    >
                                        {product.descricao}
                                    </p>
                                    {isLongDescription && (
                                        <button
                                            type="button"
                                            aria-expanded={isDescExpanded}
                                            onClick={() => setIsDescExpanded((prev) => !prev)}
                                            style={{
                                                background: 'none',
                                                border: 'none',
                                                color: isDescExpanded ? '#a1a1aa' : 'var(--cor-destaque)',
                                                fontWeight: 'bold',
                                                cursor: 'pointer',
                                                padding: isDescExpanded ? '10px 0 0' : '10px 0',
                                                display: 'flex',
                                                alignItems: 'center',
                                                gap: '5px',
                                                fontSize: '0.95rem',
                                            }}
                                        >
                                            {isDescExpanded ? (
                                                <>Ocultar descrição <ChevronUp size={16} /></>
                                            ) : (
                                                <>Ler descrição completa <ChevronDown size={16} /></>
                                            )}
                                        </button>
                                    )}
                                </>
                            )}
                        </div>
                    </div>

                </div>
            </div>

            {relatedProducts.length > 0 && (
                <section className="related-products-container" style={{ display: 'block', marginTop: '60px', borderTop: '1px solid #222', paddingTop: '40px' }}>
                    <h2 className="related-title" style={{ fontFamily: 'var(--fonte-titulos)', fontSize: '2rem', marginBottom: '30px', color: 'var(--cor-destaque)' }}>Você também pode gostar</h2>
                    <div className="related-list" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: '20px' }}>
                        {relatedProducts.map(rel => {
                            const relMediaUrls = getProductMediaUrls(rel);
                            const mediaUrl = relMediaUrls[0] || fallbackImage;
                            const isVideo = mediaUrl.includes('.mp4') || mediaUrl.includes('.webm') || !!rel.video;
                            const finalVideoUrl = rel.video || (isVideo ? mediaUrl : null);

                            const relPrice = getDisplayedPrice(rel, 'cartao_credito');

                            return (
                                <Link
                                    key={rel.id}
                                    href={`/produto/${getCanonicalProductSlug(rel)}`}
                                    className="related-product-card"
                                    style={{ backgroundColor: '#111', borderRadius: '12px', padding: '10px', textDecoration: 'none', border: '1px solid #222', transition: 'transform 0.2s' }}
                                    onClick={() => trackSelectItem(rel.id, rel.nome, relPrice)}
                                >
                                    <div style={{ position: 'relative', width: '100%', aspectRatio: '1/1', borderRadius: '8px', overflow: 'hidden', marginBottom: '15px' }}>
                                        {finalVideoUrl ? (
                                            <video
                                                src={finalVideoUrl}
                                                style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                                                muted
                                                loop
                                                playsInline
                                                onMouseOver={e => e.currentTarget.play()}
                                                onMouseOut={e => e.currentTarget.pause()}
                                            />
                                        ) : (
                                            <Image
                                                src={resolveOriginalUrl(mediaUrl) || fallbackImage}
                                                alt={rel.nome}
                                                fill
                                                sizes="(max-width: 768px) 50vw, 25vw"
                                                style={{ objectFit: 'cover' }}
                                            />
                                        )}
                                    </div>
                                    <h3 style={{ fontSize: '0.95rem', margin: '0 0 10px 0', color: '#eee', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{rel.nome}</h3>
                                    <p style={{ color: 'var(--cor-destaque)', fontWeight: 'bold', fontSize: '1.1rem', margin: 0 }}>
                                        R$ {relPrice.toFixed(2).replace('.', ',')}
                                    </p>
                                </Link>
                            );
                        })}
                    </div>
                </section>
            )}

            {showPurchaseModal && product && (
                <DirectPurchaseModal
                    isOpen={showPurchaseModal}
                    onClose={() => setShowPurchaseModal(false)}
                    product={product}
                    initialVariant={variants && Array.isArray(variants.opcoes) && variants.opcoes.length > 0 && selectedVariant ? { tipo: variants.tipo, opcao: selectedVariant } : null}
                />
            )}

            {product && eligibility.purchasable && <StickyCTA product={product} isPromo={isPromo} />}

            <style dangerouslySetInnerHTML={{
                __html: `
                @media (max-width: 768px) {
                    .titulo-mobile-container {
                        display: flex !important;
                        margin-top: 20px !important;
                    }
                    .titulo-desktop-container {
                        display: none !important;
                    }
                    .detalhe-produto-container {
                        grid-template-columns: 1fr !important;
                        gap: 20px !important;
                    }
                    .produto-detalhe-coluna-info {
                        padding-top: 0 !important;
                    }
                    .desktop-only-description {
                        display: none !important;
                    }
                    .mobile-only-description {
                        display: block !important;
                    }
                }

                @media (min-width: 769px) {
                    .mobile-only-description {
                        display: none !important;
                    }
                }
            `}} />
        </div>
    );
}