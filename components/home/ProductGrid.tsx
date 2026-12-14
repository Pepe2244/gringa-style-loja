'use client';

import { Product } from '@/types';
import ProductCard from '@/components/ProductCard';
import ProductCardSkeleton from '@/components/home/ProductCardSkeleton';

interface ProductGridProps {
    products: Product[];
    loading: boolean;
    diasNovo: number;
    onQuickView: (product: Product) => void;
    hasMore?: boolean;
    loadingMore?: boolean;
    onLoadMore?: () => void;
    compact?: boolean;
    id?: string;
    initialActivePromoIds?: number[];
    nowMs?: number | null;
    errorMessage?: string | null;
    onRetry?: () => void;
}

export default function ProductGrid({
    products,
    loading,
    diasNovo,
    onQuickView,
    hasMore,
    loadingMore,
    onLoadMore,
    compact = false,
    id = 'vitrine-produtos',
    initialActivePromoIds,
    nowMs,
    errorMessage,
    onRetry,
}: ProductGridProps) {
    return (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width: '100%' }}>
            <div
                id={id}
                className="vitrine"
                style={{
                    minHeight: compact ? 'auto' : 'calc(4 * 360px + 3 * 25px)',
                    ...(compact
                        ? {
                              containIntrinsicSize: 'auto',
                              gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 280px), 1fr))',
                          }
                        : {}),
                    width: '100%',
                }}
            >
                {loading ? (
                    Array.from({ length: 8 }).map((_, i) => (
                        <ProductCardSkeleton key={i} />
                    ))
                ) : errorMessage ? (
                    <div
                        role="alert"
                        style={{
                            color: '#ffb4b4',
                            textAlign: 'center',
                            width: '100%',
                            gridColumn: '1 / -1',
                            padding: '28px 16px',
                            backgroundColor: 'rgba(220, 38, 38, 0.12)',
                            border: '1px solid rgba(248, 113, 113, 0.45)',
                            borderRadius: '10px',
                        }}
                    >
                        <p style={{ margin: '0 0 12px 0', fontSize: '1.05em', fontWeight: 600 }}>
                            {errorMessage}
                        </p>
                        {onRetry && (
                            <button
                                type="button"
                                onClick={onRetry}
                                className="btn btn-secundario"
                                style={{ padding: '8px 20px', borderRadius: '20px' }}
                            >
                                Tentar novamente
                            </button>
                        )}
                    </div>
                ) : products.length === 0 ? (
                    <p style={{ color: 'white', textAlign: 'center', fontSize: '1.2em', width: '100%', gridColumn: '1 / -1' }}>
                        Nenhum produto encontrado para sua busca.
                    </p>
                ) : (
                    products.map((product, index) => (
                        <ProductCard
                            key={product.id}
                            product={product}
                            diasNovo={diasNovo}
                            onQuickView={onQuickView}
                            priority={index === 0}
                            initialIsPromo={initialActivePromoIds ? initialActivePromoIds.includes(product.id) : undefined}
                            nowMsProp={nowMs}
                        />
                    ))
                )}
            </div>

            {hasMore && products.length > 0 && !loading && !errorMessage && (
                <button 
                    onClick={onLoadMore} 
                    disabled={loadingMore}
                    className="btn btn-secundario" 
                    style={{ margin: '40px auto 20px auto', padding: '15px 40px', fontSize: '1.1rem', borderRadius: '30px', display: 'flex', alignItems: 'center', gap: '10px' }}
                >
                    {loadingMore ? 'Carregando...' : 'Carregar Mais Produtos'}
                </button>
            )}
        </div>
    );
}
