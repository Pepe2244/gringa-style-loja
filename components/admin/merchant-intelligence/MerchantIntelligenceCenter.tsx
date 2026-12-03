'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Activity, BarChart3, Lightbulb, Truck } from 'lucide-react';
import type { IntelligenceOverviewView } from '@/lib/merchant-intelligence/view-types';
import OverviewSection, { type IntelligenceTabId } from './OverviewSection';
import ProductRankingSection from './ProductRankingSection';
import LogisticsCenterSection from './LogisticsCenterSection';
import RecommendationsCenterSection from './RecommendationsCenterSection';
import ProductDetailModal from './ProductDetailModal';
import {
    IntelligenceStateBanner,
    fetchIntelligenceApi,
    type IntelligenceApiErrorCode,
} from './ui-helpers';

export interface MerchantIntelligenceCenterProps {
    onEditProduct?: (productId: number) => void;
}

const TABS: ReadonlyArray<{ id: IntelligenceTabId; label: string; icon: React.ReactNode }> = [
    { id: 'overview', label: 'Visão Geral', icon: <BarChart3 size={15} /> },
    { id: 'products', label: 'Saúde dos Produtos', icon: <Activity size={15} /> },
    { id: 'logistics', label: 'Inteligência Logística', icon: <Truck size={15} /> },
    { id: 'recommendations', label: 'Central de Recomendações', icon: <Lightbulb size={15} /> },
];

export default function MerchantIntelligenceCenter({
    onEditProduct,
}: MerchantIntelligenceCenterProps) {
    const [activeTab, setActiveTab] = useState<IntelligenceTabId>('overview');
    const [overview, setOverview] = useState<IntelligenceOverviewView | null>(null);
    const [loading, setLoading] = useState(true);
    const [errorState, setErrorState] = useState<{ code: IntelligenceApiErrorCode; message: string } | null>(null);
    const [recalculating, setRecalculating] = useState(false);
    const [recalculateFeedback, setRecalculateFeedback] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
    const [refreshToken, setRefreshToken] = useState(0);
    const [selectedProductId, setSelectedProductId] = useState<number | null>(null);

    const loadOverview = useCallback(async () => {
        setLoading(true);
        setErrorState(null);
        const res = await fetchIntelligenceApi<IntelligenceOverviewView>(
            '/api/admin/merchant-intelligence/overview'
        );
        if (res.ok) {
            setOverview(res.data);
        } else {
            setOverview(null);
            setErrorState({ code: res.code, message: res.error });
        }
        setLoading(false);
    }, []);

    useEffect(() => {
        loadOverview();
    }, [loadOverview]);

    const handleRecalculate = async () => {
        setRecalculating(true);
        setRecalculateFeedback(null);
        const res = await fetchIntelligenceApi<unknown>(
            '/api/admin/merchant-intelligence/recalculate',
            { method: 'POST' }
        );
        setRecalculating(false);
        if (res.ok) {
            setRecalculateFeedback({
                tone: 'ok',
                text: 'Recálculo local concluído com sucesso. Dados atualizados em modo somente leitura.',
            });
            setRefreshToken((n) => n + 1);
            await loadOverview();
        } else {
            setRecalculateFeedback({ tone: 'error', text: res.error });
        }
    };

    const handleTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, currentIndex: number) => {
        if (e.key === 'ArrowRight') {
            e.preventDefault();
            setActiveTab(TABS[(currentIndex + 1) % TABS.length].id);
        } else if (e.key === 'ArrowLeft') {
            e.preventDefault();
            setActiveTab(TABS[(currentIndex - 1 + TABS.length) % TABS.length].id);
        } else if (e.key === 'Home') {
            e.preventDefault();
            setActiveTab(TABS[0].id);
        } else if (e.key === 'End') {
            e.preventDefault();
            setActiveTab(TABS[TABS.length - 1].id);
        }
    };

    if (loading && !overview && !errorState) {
        return <IntelligenceStateBanner kind="loading" />;
    }

    if (errorState && (errorState.code === 'beta_disabled' || errorState.code === 'tables_missing' || errorState.code === 'unauthorized')) {
        return (
            <IntelligenceStateBanner
                kind={errorState.code}
                message={errorState.message}
                onRetry={loadOverview}
            />
        );
    }

    return (
        <section aria-label="Merchant Intelligence Center (Beta)" style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            {/* Sub-navigation tabs */}
            <div
                role="tablist"
                aria-label="Seções do Merchant Intelligence Center"
                style={{
                    display: 'flex',
                    gap: '8px',
                    flexWrap: 'wrap',
                    background: '#141414',
                    border: '1px solid #2b2b2b',
                    borderRadius: '10px',
                    padding: '8px',
                }}
            >
                {TABS.map((tab, idx) => {
                    const selected = activeTab === tab.id;
                    return (
                        <button
                            key={tab.id}
                            id={`mi-tab-${tab.id}`}
                            role="tab"
                            type="button"
                            aria-selected={selected}
                            aria-controls={`mi-panel-${tab.id}`}
                            tabIndex={selected ? 0 : -1}
                            onClick={() => setActiveTab(tab.id)}
                            onKeyDown={(e) => handleTabKeyDown(e, idx)}
                            style={{
                                padding: '8px 14px',
                                borderRadius: '8px',
                                border: selected ? '1px solid #FFA500' : '1px solid #2f2f2f',
                                background: selected ? 'rgba(255, 165, 0, 0.16)' : '#1c1c1c',
                                color: selected ? '#FFA500' : '#d1d5db',
                                fontWeight: 700,
                                fontSize: '0.82rem',
                                cursor: 'pointer',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '7px',
                            }}
                        >
                            {tab.icon}
                            <span>{tab.label}</span>
                        </button>
                    );
                })}
            </div>

            {/* Active Tab Panel */}
            <div
                id={`mi-panel-${activeTab}`}
                role="tabpanel"
                aria-labelledby={`mi-tab-${activeTab}`}
            >
                {activeTab === 'overview' && (
                    errorState ? (
                        <IntelligenceStateBanner kind="error" message={errorState.message} onRetry={loadOverview} />
                    ) : overview ? (
                        <OverviewSection
                            overview={overview}
                            recalculating={recalculating}
                            recalculateFeedback={recalculateFeedback}
                            onRecalculate={handleRecalculate}
                            onNavigateTab={setActiveTab}
                            onSelectProduct={setSelectedProductId}
                        />
                    ) : (
                        <IntelligenceStateBanner kind="empty" message="Sem dados de visão geral disponíveis." onRetry={loadOverview} />
                    )
                )}

                {activeTab === 'products' && (
                    <ProductRankingSection
                        onSelectProduct={setSelectedProductId}
                        refreshToken={refreshToken}
                    />
                )}

                {activeTab === 'logistics' && (
                    <LogisticsCenterSection
                        onSelectProduct={setSelectedProductId}
                        refreshToken={refreshToken}
                    />
                )}

                {activeTab === 'recommendations' && (
                    <RecommendationsCenterSection
                        onSelectProduct={setSelectedProductId}
                        refreshToken={refreshToken}
                        onRecommendationChanged={loadOverview}
                    />
                )}
            </div>

            {/* Product Detail Modal */}
            <ProductDetailModal
                productId={selectedProductId}
                onClose={() => setSelectedProductId(null)}
                onEditProduct={onEditProduct}
            />
        </section>
    );
}
