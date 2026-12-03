'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowUpDown, Search, SlidersHorizontal } from 'lucide-react';
import type { CommercialComponentId, RecommendationSeverity } from '@/lib/merchant-intelligence/types';
import type { ProductRankingItemView, ProductRankingView } from '@/lib/merchant-intelligence/view-types';
import { COMMERCIAL_COMPONENT_LABELS, commercialComparisonGroup } from '@/lib/merchant-rc/commercial-comparability';
import {
    CARD_STYLE,
    INPUT_STYLE,
    IntelligenceStateBanner,
    ScorePill,
    StatusBadge,
    TABLE_TD_STYLE,
    TABLE_TH_STYLE,
    fetchIntelligenceApi,
    formatDateTime,
    formatGoogleStatus,
    formatSeverity,
    type IntelligenceApiErrorCode,
} from './ui-helpers';

export interface ProductRankingSectionProps {
    onSelectProduct: (productId: number) => void;
    refreshToken: number;
}

type ScoreFilter = 'all' | 'below_60' | '60_to_79' | '80_plus' | 'provisional' | 'unavailable';
type ConfidenceFilter = 'all' | 'low_below_60' | '60_to_79' | '80_plus' | 'provisional' | 'unavailable';
type ShippingFilter = 'all' | 'manual' | 'missing_package' | 'fallback' | 'free' | 'calculated';
type CommercialIssuesFilter = 'all' | 'with_issues' | 'without_issues';
type AvailabilityFilter = 'all' | 'in_stock' | 'out_of_stock';
type SortKey = 'technicalScore' | 'confidenceScore' | 'commercialScore' | 'openRecommendationsCount' | 'name' | 'updatedAt';

const SEVERITY_RANK: Record<RecommendationSeverity, number> = {
    critical: 5,
    high: 4,
    medium: 3,
    low: 2,
    info: 1,
};

function compareNullableNumber(a: number | null, b: number | null, dir: 'asc' | 'desc'): number {
    if (a === null && b === null) return 0;
    if (a === null) return 1;
    if (b === null) return -1;
    return dir === 'asc' ? a - b : b - a;
}

export default function ProductRankingSection({
    onSelectProduct,
    refreshToken,
}: ProductRankingSectionProps) {
    const [data, setData] = useState<ProductRankingView | null>(null);
    const [loading, setLoading] = useState(true);
    const [errorState, setErrorState] = useState<{ code: IntelligenceApiErrorCode; message: string } | null>(null);

    const [searchQuery, setSearchQuery] = useState('');
    const [categoryFilter, setCategoryFilter] = useState('all');
    const [scoreFilter, setScoreFilter] = useState<ScoreFilter>('all');
    const [confidenceFilter, setConfidenceFilter] = useState<ConfidenceFilter>('all');
    const [severityFilter, setSeverityFilter] = useState<'all' | RecommendationSeverity | 'none'>('all');
    const [shippingFilter, setShippingFilter] = useState<ShippingFilter>('all');
    const [commercialIssuesFilter, setCommercialIssuesFilter] = useState<CommercialIssuesFilter>('all');
    const [availabilityFilter, setAvailabilityFilter] = useState<AvailabilityFilter>('all');
    const [googleStatusFilter, setGoogleStatusFilter] = useState('all');
    const [sortKey, setSortKey] = useState<SortKey>('technicalScore');
    const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');

    const load = useCallback(async () => {
        setLoading(true);
        setErrorState(null);
        const res = await fetchIntelligenceApi<ProductRankingView>(
            '/api/admin/merchant-intelligence/products?limit=500&offset=0'
        );
        if (res.ok) {
            setData(res.data);
        } else {
            setData(null);
            setErrorState({ code: res.code, message: res.error });
        }
        setLoading(false);
    }, []);

    useEffect(() => {
        load();
    }, [load, refreshToken]);

    const googleStatusOptions = useMemo(() => {
        if (!data) return [];
        const set = new Set<string>();
        for (const item of data.items) {
            if (item.googleStatus) set.add(item.googleStatus);
        }
        return Array.from(set).sort();
    }, [data]);

    const filteredItems = useMemo(() => {
        if (!data) return [];
        const q = searchQuery.trim().toLowerCase();

        const matches = data.items.filter((item) => {
            if (q) {
                const haystack = [
                    String(item.productId),
                    item.name,
                    item.slug ?? '',
                    item.sku ?? '',
                    item.gtin ?? '',
                    item.category ?? '',
                ]
                    .join(' ')
                    .toLowerCase();
                if (!haystack.includes(q)) return false;
            }

            if (categoryFilter !== 'all' && (item.category ?? '') !== categoryFilter) return false;

            if (scoreFilter === 'unavailable' && item.technicalStatus !== 'unavailable' && item.technicalScore !== null) {
                return false;
            }
            if (scoreFilter === 'provisional' && item.technicalStatus !== 'provisional' && !item.provisionalTechnical) {
                return false;
            }
            if (scoreFilter === 'below_60' && (item.technicalScore === null || item.technicalScore >= 60)) return false;
            if (scoreFilter === '60_to_79' && (item.technicalScore === null || item.technicalScore < 60 || item.technicalScore >= 80)) {
                return false;
            }
            if (scoreFilter === '80_plus' && (item.technicalScore === null || item.technicalScore < 80)) return false;

            if (confidenceFilter === 'unavailable' && item.confidenceStatus !== 'unavailable' && item.confidenceScore !== null) {
                return false;
            }
            if (confidenceFilter === 'provisional' && !item.provisionalTechnical && item.confidenceStatus !== 'provisional') {
                return false;
            }
            if (confidenceFilter === 'low_below_60' && (item.confidenceScore === null || item.confidenceScore >= 60)) {
                return false;
            }
            if (confidenceFilter === '60_to_79' && (item.confidenceScore === null || item.confidenceScore < 60 || item.confidenceScore >= 80)) {
                return false;
            }
            if (confidenceFilter === '80_plus' && (item.confidenceScore === null || item.confidenceScore < 80)) return false;

            if (severityFilter === 'none' && item.highestSeverity !== null) return false;
            if (severityFilter !== 'all' && severityFilter !== 'none' && item.highestSeverity !== severityFilter) {
                return false;
            }

            if (shippingFilter === 'manual' && !item.shippingSummary.isManual) return false;
            if (shippingFilter === 'missing_package' && !item.shippingSummary.hasMissingPackageData) return false;
            if (shippingFilter === 'fallback' && !item.shippingSummary.isFallback) return false;
            if (shippingFilter === 'free' && !item.shippingSummary.isFree) return false;
            if (shippingFilter === 'calculated' && !item.shippingSummary.isCalculated) return false;

            if (commercialIssuesFilter === 'with_issues' && !item.hasCommercialIssues) return false;
            if (commercialIssuesFilter === 'without_issues' && item.hasCommercialIssues) return false;

            if (availabilityFilter === 'in_stock' && !item.inStock) return false;
            if (availabilityFilter === 'out_of_stock' && item.inStock) return false;

            if (googleStatusFilter !== 'all' && item.googleStatus !== googleStatusFilter) return false;

            return true;
        });

        return [...matches].sort((a: ProductRankingItemView, b: ProductRankingItemView) => {
            if (sortKey === 'technicalScore') return compareNullableNumber(a.technicalScore, b.technicalScore, sortDir);
            if (sortKey === 'confidenceScore') return compareNullableNumber(a.confidenceScore, b.confidenceScore, sortDir);
            if (sortKey === 'commercialScore') {
                const aComparison = a.commercialComparison ?? null;
                const bComparison = b.commercialComparison ?? null;
                const aGroup = commercialComparisonGroup(aComparison);
                const bGroup = commercialComparisonGroup(bComparison);
                if (aGroup === bGroup && aGroup) return compareNullableNumber(a.commercialScore, b.commercialScore, sortDir);
                return (bComparison?.nominalCoverage ?? 0) - (aComparison?.nominalCoverage ?? 0)
                    || aGroup.localeCompare(bGroup) || a.name.localeCompare(b.name, 'pt-BR');
            }
            if (sortKey === 'openRecommendationsCount') {
                const diff = a.openRecommendationsCount - b.openRecommendationsCount;
                if (diff !== 0) return sortDir === 'asc' ? diff : -diff;
                const sevA = a.highestSeverity ? SEVERITY_RANK[a.highestSeverity] : 0;
                const sevB = b.highestSeverity ? SEVERITY_RANK[b.highestSeverity] : 0;
                return sortDir === 'asc' ? sevA - sevB : sevB - sevA;
            }
            if (sortKey === 'name') {
                const cmp = a.name.localeCompare(b.name, 'pt-BR');
                return sortDir === 'asc' ? cmp : -cmp;
            }
            const tA = a.updatedAt ? Date.parse(a.updatedAt) : 0;
            const tB = b.updatedAt ? Date.parse(b.updatedAt) : 0;
            return sortDir === 'asc' ? tA - tB : tB - tA;
        });
    }, [
        data,
        searchQuery,
        categoryFilter,
        scoreFilter,
        confidenceFilter,
        severityFilter,
        shippingFilter,
        commercialIssuesFilter,
        availabilityFilter,
        googleStatusFilter,
        sortKey,
        sortDir,
    ]);

    const resetFilters = () => {
        setSearchQuery('');
        setCategoryFilter('all');
        setScoreFilter('all');
        setConfidenceFilter('all');
        setSeverityFilter('all');
        setShippingFilter('all');
        setCommercialIssuesFilter('all');
        setAvailabilityFilter('all');
        setGoogleStatusFilter('all');
    };

    if (loading) {
        return <IntelligenceStateBanner kind="loading" message="Carregando ranking de saúde dos produtos..." />;
    }

    if (errorState) {
        const bannerKind =
            errorState.code === 'beta_disabled'
                ? 'beta_disabled'
                : errorState.code === 'tables_missing'
                  ? 'tables_missing'
                  : errorState.code === 'unauthorized'
                    ? 'unauthorized'
                    : 'error';
        return <IntelligenceStateBanner kind={bannerKind} message={errorState.message} onRetry={load} />;
    }

    if (!data || data.items.length === 0) {
        return <IntelligenceStateBanner kind="empty" message="Nenhum produto avaliado no catálogo." onRetry={load} />;
    }

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
            {/* Filter bar */}
            <div style={{ ...CARD_STYLE, display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.88rem', fontWeight: 700, color: '#f3f4f6' }}>
                        <SlidersHorizontal size={16} color="#FFA500" />
                        <span>Filtros &amp; Ordenação ({filteredItems.length} de {data.total})</span>
                    </div>
                    <button
                        type="button"
                        onClick={resetFilters}
                        style={{
                            background: '#222',
                            border: '1px solid #333',
                            color: '#d1d5db',
                            borderRadius: '7px',
                            padding: '5px 10px',
                            fontSize: '0.76rem',
                            fontWeight: 600,
                            cursor: 'pointer',
                        }}
                    >
                        Limpar filtros
                    </button>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '8px' }}>
                    <div style={{ position: 'relative' }}>
                        <Search
                            size={14}
                            color="#9ca3af"
                            style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }}
                        />
                        <input
                            type="search"
                            aria-label="Buscar produto por nome, SKU, GTIN ou ID"
                            placeholder="Buscar nome, SKU, GTIN, ID..."
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            style={{ ...INPUT_STYLE, width: '100%', paddingLeft: '30px' }}
                        />
                    </div>

                    <select aria-label="Filtrar por categoria" value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)} style={INPUT_STYLE}>
                        <option value="all">Categoria: Todas</option>
                        {data.categories.map((cat) => (
                            <option key={cat} value={cat}>
                                {cat}
                            </option>
                        ))}
                    </select>

                    <select aria-label="Filtrar por score técnico" value={scoreFilter} onChange={(e) => setScoreFilter(e.target.value as ScoreFilter)} style={INPUT_STYLE}>
                        <option value="all">Score Técnico: Todos</option>
                        <option value="below_60">Abaixo de 60</option>
                        <option value="60_to_79">Entre 60 e 79</option>
                        <option value="80_plus">80 ou mais</option>
                        <option value="provisional">Provisório</option>
                        <option value="unavailable">A calcular</option>
                    </select>

                    <select aria-label="Filtrar por confiança dos dados" value={confidenceFilter} onChange={(e) => setConfidenceFilter(e.target.value as ConfidenceFilter)} style={INPUT_STYLE}>
                        <option value="all">Confiança: Todas</option>
                        <option value="provisional">Provisório (baixa confiança)</option>
                        <option value="low_below_60">Abaixo de 60</option>
                        <option value="60_to_79">Entre 60 e 79</option>
                        <option value="80_plus">80 ou mais</option>
                        <option value="unavailable">A calcular</option>
                    </select>

                    <select aria-label="Filtrar por severidade" value={severityFilter} onChange={(e) => setSeverityFilter(e.target.value as 'all' | RecommendationSeverity | 'none')} style={INPUT_STYLE}>
                        <option value="all">Severidade: Todas</option>
                        <option value="critical">Crítica</option>
                        <option value="high">Alta</option>
                        <option value="medium">Média</option>
                        <option value="low">Baixa</option>
                        <option value="info">Info</option>
                        <option value="none">Sem recomendações</option>
                    </select>

                    <select aria-label="Filtrar por frete e logística" value={shippingFilter} onChange={(e) => setShippingFilter(e.target.value as ShippingFilter)} style={INPUT_STYLE}>
                        <option value="all">Logística: Todas</option>
                        <option value="manual">Frete manual (≠ grátis)</option>
                        <option value="missing_package">Dados de pacote ausentes</option>
                        <option value="fallback">Fallback em uso</option>
                        <option value="free">Frete grátis explícito</option>
                        <option value="calculated">Calculado</option>
                    </select>

                    <select aria-label="Filtrar por pendências comerciais" value={commercialIssuesFilter} onChange={(e) => setCommercialIssuesFilter(e.target.value as CommercialIssuesFilter)} style={INPUT_STYLE}>
                        <option value="all">Pendências comerciais: Todas</option>
                        <option value="with_issues">Com pendências</option>
                        <option value="without_issues">Sem pendências</option>
                    </select>

                    <select aria-label="Filtrar por disponibilidade" value={availabilityFilter} onChange={(e) => setAvailabilityFilter(e.target.value as AvailabilityFilter)} style={INPUT_STYLE}>
                        <option value="all">Disponibilidade: Todas</option>
                        <option value="in_stock">Em estoque</option>
                        <option value="out_of_stock">Sem estoque</option>
                    </select>

                    <select aria-label="Filtrar por status Google" value={googleStatusFilter} onChange={(e) => setGoogleStatusFilter(e.target.value)} style={INPUT_STYLE}>
                        <option value="all">Status Google: Todos</option>
                        {googleStatusOptions.map((st) => (
                            <option key={st} value={st}>
                                {formatGoogleStatus(st).label}
                            </option>
                        ))}
                    </select>

                    <div style={{ display: 'flex', gap: '6px' }}>
                        <select
                            aria-label="Ordenar por"
                            value={sortKey}
                            onChange={(e) => setSortKey(e.target.value as SortKey)}
                            style={{ ...INPUT_STYLE, flex: 1 }}
                        >
                            <option value="technicalScore">Ordenar: Saúde Técnica</option>
                            <option value="confidenceScore">Ordenar: Confiança</option>
                            <option value="commercialScore">Performance por composição</option>
                            <option value="openRecommendationsCount">Ordenar: Recomendações</option>
                            <option value="name">Ordenar: Nome</option>
                            <option value="updatedAt">Ordenar: Atualização</option>
                        </select>
                        <button
                            type="button"
                            onClick={() => setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
                            aria-label={sortDir === 'asc' ? 'Ordem crescente' : 'Ordem decrescente'}
                            title={sortDir === 'asc' ? 'Crescente' : 'Decrescente'}
                            style={{
                                ...INPUT_STYLE,
                                cursor: 'pointer',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '4px',
                                fontWeight: 700,
                            }}
                        >
                            <ArrowUpDown size={14} />
                            <span>{sortDir === 'asc' ? 'ASC' : 'DESC'}</span>
                        </button>
                    </div>
                </div>
            </div>

            {/* Ranking table */}
            {filteredItems.length === 0 ? (
                <IntelligenceStateBanner
                    kind="empty"
                    message="Nenhum produto corresponde aos filtros atuais."
                />
            ) : (
                <div style={{ ...CARD_STYLE, padding: 0, overflow: 'hidden' }}>
                    <div style={{ overflowX: 'auto' }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                            <thead>
                                <tr>
                                    <th style={TABLE_TH_STYLE}>Produto</th>
                                    <th style={TABLE_TH_STYLE}>Identificador</th>
                                    <th style={TABLE_TH_STYLE}>Saúde Técnica</th>
                                    <th style={TABLE_TH_STYLE}>Confiança</th>
                                    <th style={TABLE_TH_STYLE}>Comercial</th>
                                    <th style={TABLE_TH_STYLE}>Status Google</th>
                                    <th style={TABLE_TH_STYLE}>Logística</th>
                                    <th style={TABLE_TH_STYLE}>Recomendações</th>
                                    <th style={TABLE_TH_STYLE}>Atualizado</th>
                                </tr>
                            </thead>
                            <tbody>
                                {filteredItems.map((item) => {
                                    const gStatus = formatGoogleStatus(item.googleStatus);
                                    const sev = item.highestSeverity ? formatSeverity(item.highestSeverity) : null;
                                    const ship = item.shippingSummary;

                                    return (
                                        <tr
                                            key={item.productId}
                                            style={{ cursor: 'pointer' }}
                                            onClick={() => onSelectProduct(item.productId)}
                                        >
                                            <td style={TABLE_TD_STYLE}>
                                                <button
                                                    type="button"
                                                    onClick={(e) => {
                                                        e.stopPropagation();
                                                        onSelectProduct(item.productId);
                                                    }}
                                                    style={{
                                                        background: 'none',
                                                        border: 'none',
                                                        padding: 0,
                                                        color: '#f3f4f6',
                                                        fontWeight: 700,
                                                        fontSize: '0.84rem',
                                                        textAlign: 'left',
                                                        cursor: 'pointer',
                                                    }}
                                                >
                                                    {item.name}
                                                </button>
                                                <div style={{ fontSize: '0.73rem', color: '#9ca3af', marginTop: '2px' }}>
                                                    {item.category || 'Sem categoria'} · {item.inStock ? 'Em estoque' : 'Sem estoque'}
                                                </div>
                                            </td>
                                            <td style={TABLE_TD_STYLE}>
                                                <div style={{ fontWeight: 700, color: '#FFA500', fontSize: '0.78rem' }}>
                                                    #{item.productId}
                                                </div>
                                                <div style={{ fontSize: '0.73rem', color: '#9ca3af' }}>
                                                    {item.sku ? `SKU: ${item.sku}` : 'SKU: —'}
                                                </div>
                                                <div style={{ fontSize: '0.73rem', color: '#9ca3af' }}>
                                                    {item.gtin ? `GTIN: ${item.gtin}` : 'GTIN: —'}
                                                </div>
                                            </td>
                                            <td style={TABLE_TD_STYLE}>
                                                <ScorePill
                                                    score={item.technicalScore}
                                                    status={item.technicalStatus}
                                                    provisionalTechnical={item.provisionalTechnical}
                                                />
                                            </td>
                                            <td style={TABLE_TD_STYLE}>
                                                <ScorePill
                                                    score={item.confidenceScore}
                                                    status={item.confidenceStatus}
                                                />
                                            </td>
                                            <td style={TABLE_TD_STYLE}>
                                                <ScorePill
                                                    score={item.commercialScore}
                                                    status={item.commercialComparison && item.commercialComparison.nominalCoverage < 100 ? 'provisional' : item.commercialStatus}
                                                    insufficientLabel="Aguardando dados"
                                                />
                                                {item.commercialScore !== null && (
                                                    <div style={{ color: '#9ca3af', fontSize: '0.72rem' }} title={item.commercialComparison?.componentSet
                                                        .split('+').map((id) => COMMERCIAL_COMPONENT_LABELS[id as CommercialComponentId]).join(', ')}>
                                                        {item.commercialComparison
                                                            ? `${item.commercialComparison.nominalCoverage}% de cobertura · ${item.commercialComparison.componentSet.split('+').length} componentes`
                                                            : 'Cobertura indisponível'}
                                                    </div>
                                                )}
                                            </td>
                                            <td style={TABLE_TD_STYLE}>
                                                <StatusBadge label={gStatus.label} tone={gStatus.tone} />
                                            </td>
                                            <td style={TABLE_TD_STYLE}>
                                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
                                                    {ship.isManual && (
                                                        <StatusBadge label="Manual (≠ grátis)" tone="warn" />
                                                    )}
                                                    {ship.isFree && <StatusBadge label="Grátis" tone="ok" />}
                                                    {ship.isCalculated && <StatusBadge label="Calculado" tone="info" />}
                                                    {ship.isFallback && <StatusBadge label="Fallback" tone="warn" />}
                                                    {ship.hasMissingPackageData && (
                                                        <StatusBadge label="Dados ausentes" tone="error" />
                                                    )}
                                                </div>
                                            </td>
                                            <td style={TABLE_TD_STYLE}>
                                                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                                                    <strong style={{ color: item.openRecommendationsCount > 0 ? '#f3f4f6' : '#9ca3af' }}>
                                                        {item.openRecommendationsCount}
                                                    </strong>
                                                    {sev && <StatusBadge label={sev.label} tone={sev.tone} />}
                                                </div>
                                            </td>
                                            <td style={{ ...TABLE_TD_STYLE, whiteSpace: 'nowrap', color: '#9ca3af', fontSize: '0.76rem' }}>
                                                {formatDateTime(item.updatedAt)}
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}
        </div>
    );
}
