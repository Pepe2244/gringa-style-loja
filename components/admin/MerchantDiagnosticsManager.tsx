'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Image from 'next/image';
import {
    AlertCircle,
    AlertTriangle,
    CheckCircle2,
    ChevronDown,
    ExternalLink,
    Info,
    Loader2,
    Package,
    RefreshCw,
    Search,
    ShieldAlert,
    SlidersHorizontal,
    Wrench,
    XCircle,
} from 'lucide-react';
import { getMerchantDiagnosticsData, type MerchantSchemaStatus } from '@/app/actions/admin-data';
import type {
    MerchantCatalogDiagnostic,
    MerchantProductDiagnostic,
    MerchantProductStatus,
} from '@/lib/merchant';
import type { MerchantFeedDiffReport } from '@/lib/merchant-diff';
import { getProxiedImageUrl } from '@/utils/imageUrl';

type FilterStatus = 'all' | MerchantProductStatus;

export interface MerchantDiagnosticsManagerProps {
    onEditProduct?: (productId: number) => void;
}

const STATUS_BADGES: Record<
    MerchantProductStatus,
    { label: string; color: string; bg: string; border: string }
> = {
    valid: {
        label: 'Validado',
        color: '#4ade80',
        bg: 'rgba(74, 222, 128, 0.12)',
        border: 'rgba(74, 222, 128, 0.4)',
    },
    warning: {
        label: 'Atenção',
        color: '#fbbf24',
        bg: 'rgba(251, 191, 36, 0.12)',
        border: 'rgba(251, 191, 36, 0.4)',
    },
    error: {
        label: 'Erro',
        color: '#f87171',
        bg: 'rgba(248, 113, 113, 0.12)',
        border: 'rgba(248, 113, 113, 0.4)',
    },
    disabled: {
        label: 'Desativado',
        color: '#d1d5db',
        bg: 'rgba(156, 163, 175, 0.12)',
        border: 'rgba(156, 163, 175, 0.35)',
    },
};

const AVAILABILITY_PT: Record<string, string> = {
    in_stock: 'Em estoque',
    out_of_stock: 'Sem estoque',
    preorder: 'Pré-venda',
    backorder: 'Aguardando reposição',
};

export default function MerchantDiagnosticsManager({
    onEditProduct,
}: MerchantDiagnosticsManagerProps) {
    const [diagnostic, setDiagnostic] = useState<MerchantCatalogDiagnostic | null>(null);
    const [feedDiff, setFeedDiff] = useState<MerchantFeedDiffReport | null>(null);
    const [schemaStatus, setSchemaStatus] = useState<MerchantSchemaStatus | null>(null);
    const [loading, setLoading] = useState(true);
    const [refreshing, setRefreshing] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [filterStatus, setFilterStatus] = useState<FilterStatus>('all');
    const [searchQuery, setSearchQuery] = useState('');

    const loadDiagnostics = useCallback(async (isRefresh = false) => {
        if (isRefresh) setRefreshing(true);
        else setLoading(true);
        setError(null);

        try {
            const result = await getMerchantDiagnosticsData();
            if (!result.success) {
                throw new Error(result.error || 'Falha ao carregar diagnóstico Merchant.');
            }
            setDiagnostic(result.data.diagnostic);
            setFeedDiff(result.data.feedDiff);
            setSchemaStatus(result.data.schemaStatus);
        } catch (err: any) {
            console.error('Erro ao buscar diagnóstico Merchant:', err);
            setError(err?.message || 'Erro ao carregar diagnóstico Merchant.');
        } finally {
            setLoading(false);
            setRefreshing(false);
        }
    }, []);

    useEffect(() => {
        loadDiagnostics(false);
    }, [loadDiagnostics]);

    const filteredItems = useMemo(() => {
        if (!diagnostic) return [];
        const q = searchQuery.trim().toLowerCase();
        return diagnostic.items.filter((item) => {
            if (filterStatus !== 'all' && item.status !== filterStatus) {
                return false;
            }
            if (!q) return true;
            const haystacks = [
                item.id,
                item.title,
                item.resolved.brand ?? '',
                item.resolved.mpn ?? '',
                item.resolved.gtin ?? '',
                item.resolved.rawGtin ?? '',
            ];
            return haystacks.some((val) => val.toLowerCase().includes(q));
        });
    }, [diagnostic, filterStatus, searchQuery]);

    const kpis = useMemo(() => {
        if (!diagnostic) return [];
        return [
            {
                label: 'Produtos cadastrados',
                value: diagnostic.totalProducts,
                accent: '#f3f4f6',
                border: '#333',
            },
            {
                label: 'Produtos validados',
                value: diagnostic.validCount,
                accent: '#4ade80',
                border: 'rgba(74, 222, 128, 0.35)',
            },
            {
                label: 'Com advertências',
                value: diagnostic.warningCount,
                accent: '#fbbf24',
                border: 'rgba(251, 191, 36, 0.35)',
            },
            {
                label: 'Com erros',
                value: diagnostic.errorCount,
                accent: '#f87171',
                border: 'rgba(248, 113, 113, 0.35)',
            },
            {
                label: 'Publicados no feed',
                value: diagnostic.eligibleCount,
                accent: '#FFA500',
                border: 'rgba(255, 165, 0, 0.4)',
            },
        ];
    }, [diagnostic]);

    const filterPills: { key: FilterStatus; label: string; count: number }[] = diagnostic
        ? [
              { key: 'all', label: 'Todos', count: diagnostic.totalProducts },
              { key: 'error', label: 'Erros', count: diagnostic.errorCount },
              { key: 'warning', label: 'Advertências', count: diagnostic.warningCount },
              { key: 'valid', label: 'Validados', count: diagnostic.validCount },
              { key: 'disabled', label: 'Desativados', count: diagnostic.disabledCount },
          ]
        : [];

    const renderItemCard = (item: MerchantProductDiagnostic) => {
        const badge = STATUS_BADGES[item.status];
        const thumbUrl = item.resolved.imageLink ? getProxiedImageUrl(item.resolved.imageLink) : '';
        const availabilityLabel = AVAILABILITY_PT[item.resolved.availability] || item.resolved.availability;

        return (
            <div
                key={item.id}
                style={{
                    background: '#181818',
                    border: '1px solid #2b2b2b',
                    borderRadius: '12px',
                    padding: '16px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '12px',
                }}
            >
                <div
                    style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'flex-start',
                        gap: '14px',
                        flexWrap: 'wrap',
                    }}
                >
                    <div style={{ display: 'flex', gap: '14px', alignItems: 'flex-start', flex: 1, minWidth: '250px' }}>
                        <div
                            style={{
                                width: '64px',
                                height: '64px',
                                borderRadius: '8px',
                                overflow: 'hidden',
                                background: '#111',
                                border: '1px solid #2b2b2b',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                flexShrink: 0,
                            }}
                        >
                            {thumbUrl ? (
                                <Image
                                    src={thumbUrl}
                                    alt={item.title}
                                    width={64}
                                    height={64}
                                    unoptimized
                                    style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                                />
                            ) : (
                                <Package size={24} color="#666" />
                            )}
                        </div>

                        <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '4px' }}>
                                <span
                                    style={{
                                        fontSize: '0.75rem',
                                        fontWeight: 700,
                                        color: '#FFA500',
                                        background: 'rgba(255, 165, 0, 0.1)',
                                        border: '1px solid rgba(255, 165, 0, 0.3)',
                                        padding: '2px 7px',
                                        borderRadius: '5px',
                                    }}
                                >
                                    #{item.id}
                                </span>
                                <span
                                    style={{
                                        fontSize: '0.75rem',
                                        fontWeight: 700,
                                        color: badge.color,
                                        background: badge.bg,
                                        border: `1px solid ${badge.border}`,
                                        padding: '2px 8px',
                                        borderRadius: '999px',
                                    }}
                                >
                                    {badge.label}
                                </span>
                                {item.eligibleForFeed && (
                                    <span
                                        style={{
                                            fontSize: '0.72rem',
                                            color: '#9ca3af',
                                            background: '#222',
                                            border: '1px solid #333',
                                            padding: '2px 7px',
                                            borderRadius: '5px',
                                        }}
                                    >
                                        No feed XML
                                    </span>
                                )}
                            </div>

                            <h3
                                style={{
                                    margin: '0 0 6px',
                                    color: '#f3f4f6',
                                    fontSize: '1rem',
                                    fontWeight: 700,
                                    lineHeight: 1.3,
                                }}
                            >
                                {item.title || 'Sem título'}
                            </h3>

                            <div
                                style={{
                                    display: 'flex',
                                    flexWrap: 'wrap',
                                    gap: '12px',
                                    fontSize: '0.8rem',
                                    color: '#9ca3af',
                                }}
                            >
                                <span>
                                    <strong style={{ color: '#ccc' }}>Marca:</strong>{' '}
                                    {item.resolved.brand || '—'}
                                </span>
                                <span>
                                    <strong style={{ color: '#ccc' }}>MPN:</strong>{' '}
                                    {item.resolved.mpn || '—'}
                                </span>
                                <span>
                                    <strong style={{ color: '#ccc' }}>GTIN:</strong>{' '}
                                    {item.resolved.gtin || item.resolved.rawGtin || '—'}
                                </span>
                                <span>
                                    <strong style={{ color: '#ccc' }}>Preço:</strong>{' '}
                                    {item.resolved.salePrice !== null ? (
                                        <>
                                            <del style={{ color: '#666' }}>
                                                R$ {item.resolved.regularPrice.toFixed(2)}
                                            </del>{' '}
                                            <span style={{ color: '#4ade80', fontWeight: 700 }}>
                                                R$ {item.resolved.salePrice.toFixed(2)}
                                            </span>
                                        </>
                                    ) : (
                                        <span style={{ color: '#eee' }}>
                                            R$ {item.resolved.regularPrice.toFixed(2)}
                                        </span>
                                    )}
                                </span>
                                <span>
                                    <strong style={{ color: '#ccc' }}>Disponibilidade:</strong>{' '}
                                    {availabilityLabel}
                                </span>
                            </div>
                        </div>
                    </div>

                    <button
                        type="button"
                        onClick={() => onEditProduct?.(item.numericId)}
                        className="btn"
                        style={{
                            padding: '8px 14px',
                            fontSize: '0.82rem',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '6px',
                            flexShrink: 0,
                        }}
                    >
                        <Wrench size={14} />
                        <span>Corrigir no Merchant</span>
                    </button>
                </div>

                {item.issues.length > 0 && (
                    <div
                        style={{
                            borderTop: '1px solid #262626',
                            paddingTop: '10px',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '6px',
                        }}
                    >
                        {item.issues.map((issue, idx) => {
                            const isError = issue.severity === 'error';
                            const isWarning = issue.severity === 'warning';
                            const color = isError ? '#f87171' : isWarning ? '#fbbf24' : '#9ca3af';
                            const Icon = isError ? XCircle : isWarning ? AlertTriangle : Info;
                            return (
                                <div
                                    key={`${item.id}-${issue.code}-${idx}`}
                                    style={{
                                        display: 'flex',
                                        alignItems: 'flex-start',
                                        gap: '8px',
                                        fontSize: '0.82rem',
                                        color,
                                        background: '#141414',
                                        padding: '7px 10px',
                                        borderRadius: '6px',
                                        border: '1px solid #242424',
                                    }}
                                >
                                    <Icon size={15} style={{ flexShrink: 0, marginTop: '2px' }} />
                                    <span>
                                        {issue.field ? (
                                            <strong style={{ marginRight: '4px' }}>[{issue.field}]</strong>
                                        ) : null}
                                        {issue.message}
                                    </span>
                                </div>
                            );
                        })}
                    </div>
                )}

                {item.issues.length === 0 && (
                    <div
                        style={{
                            borderTop: '1px solid #262626',
                            paddingTop: '10px',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '8px',
                            fontSize: '0.82rem',
                            color: '#4ade80',
                        }}
                    >
                        <CheckCircle2 size={15} />
                        <span>Nenhuma inconsistência detectada para este produto.</span>
                    </div>
                )}
            </div>
        );
    };

    return (
        <div className="admin-container" style={{ background: '#1A1A1A', border: '1px solid #2b2b2b', maxWidth: '1100px' }}>
            <div className="admin-header" style={{ marginBottom: '20px' }}>
                <div>
                    <h2 style={{ color: '#FFA500', margin: 0, fontSize: '1.45rem', fontWeight: 700 }}>
                        Merchant Center — Diagnóstico interno
                    </h2>
                    {diagnostic && (
                        <p style={{ color: '#888', fontSize: '0.8rem', margin: '4px 0 0' }}>
                            Última verificação: {new Date(diagnostic.generatedAt).toLocaleString('pt-BR')}
                        </p>
                    )}
                </div>

                <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' }}>
                    <button
                        type="button"
                        onClick={() => loadDiagnostics(true)}
                        disabled={refreshing || loading}
                        className="btn btn-secundario"
                        style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '8px',
                            padding: '9px 16px',
                            fontSize: '0.85rem',
                            background: '#222',
                            border: '1px solid #3a3a3a',
                            color: '#FFA500',
                        }}
                    >
                        <RefreshCw size={15} className={refreshing ? 'animate-spin' : ''} />
                        <span>{refreshing ? 'Atualizando...' : 'Atualizar diagnóstico'}</span>
                    </button>

                    <a
                        href="/api/google-feed"
                        target="_blank"
                        rel="noreferrer"
                        className="btn"
                        style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '8px',
                            padding: '9px 16px',
                            fontSize: '0.85rem',
                            textDecoration: 'none',
                        }}
                    >
                        <ExternalLink size={15} />
                        <span>Abrir Feed XML</span>
                    </a>
                </div>
            </div>

            {loading && !diagnostic ? (
                <div style={{ textAlign: 'center', padding: '70px 20px', color: '#ccc' }}>
                    <Loader2 size={36} className="animate-spin" style={{ margin: '0 auto 12px', color: '#FFA500' }} />
                    <p style={{ margin: 0 }}>Analisando catálogo para o Google Merchant Center...</p>
                </div>
            ) : error ? (
                <div
                    style={{
                        background: 'rgba(248, 113, 113, 0.1)',
                        border: '1px solid rgba(248, 113, 113, 0.4)',
                        padding: '20px',
                        borderRadius: '10px',
                        color: '#f87171',
                        textAlign: 'center',
                    }}
                >
                    <AlertCircle size={28} style={{ margin: '0 auto 8px' }} />
                    <p style={{ margin: '0 0 12px' }}>{error}</p>
                    <button type="button" onClick={() => loadDiagnostics(false)} className="btn">
                        Tentar novamente
                    </button>
                </div>
            ) : diagnostic ? (
                <>
                    {schemaStatus?.missingMigration && (
                        <div
                            style={{
                                background: 'rgba(248, 113, 113, 0.12)',
                                border: '1px solid rgba(248, 113, 113, 0.45)',
                                borderRadius: '10px',
                                padding: '14px 16px',
                                marginBottom: '18px',
                                color: '#fca5a5',
                                display: 'flex',
                                alignItems: 'flex-start',
                                gap: '12px',
                                fontSize: '0.88rem',
                                lineHeight: 1.5,
                            }}
                        >
                            <AlertTriangle size={20} style={{ flexShrink: 0, marginTop: '2px', color: '#f87171' }} />
                            <div>
                                <strong style={{ color: '#f87171', display: 'block', marginBottom: '2px' }}>
                                    Estrutura Merchant 2.0 pendente no Supabase
                                </strong>
                                <span>{schemaStatus.message}</span>
                                {schemaStatus.missingColumns.length > 0 && (
                                    <div style={{ marginTop: '4px', fontSize: '0.78rem', color: '#fda4af' }}>
                                        Colunas verificadas ausentes: <code>{schemaStatus.missingColumns.join(', ')}</code>
                                    </div>
                                )}
                            </div>
                        </div>
                    )}

                    {/* 5 KPI Cards */}
                    <div
                        style={{
                            display: 'grid',
                            gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))',
                            gap: '12px',
                            marginBottom: '20px',
                        }}
                    >
                        {kpis.map((kpi) => (
                            <div
                                key={kpi.label}
                                style={{
                                    background: '#181818',
                                    border: `1px solid ${kpi.border}`,
                                    borderRadius: '10px',
                                    padding: '14px 16px',
                                }}
                            >
                                <div style={{ fontSize: '0.78rem', color: '#9ca3af', marginBottom: '6px' }}>
                                    {kpi.label}
                                </div>
                                <div style={{ fontSize: '1.65rem', fontWeight: 800, color: kpi.accent }}>
                                    {kpi.value}
                                </div>
                            </div>
                        ))}
                    </div>

                    {feedDiff && (
                        <div
                            style={{
                                background: '#181818',
                                border: '1px solid #2b2b2b',
                                borderRadius: '12px',
                                padding: '16px',
                                marginBottom: '20px',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: '14px',
                            }}
                        >
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                                <h3
                                    style={{
                                        margin: 0,
                                        color: '#FFA500',
                                        fontSize: '1rem',
                                        fontWeight: 700,
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: '8px',
                                    }}
                                >
                                    <ShieldAlert size={18} />
                                    <span>Proteção do Catálogo — Comparação Feed 1.0 vs 2.0</span>
                                </h3>
                                <span style={{ fontSize: '0.78rem', color: '#9ca3af' }}>
                                    Prontidão de Marcas:{' '}
                                    <strong style={{ color: feedDiff.brandReadiness.missing === 0 ? '#4ade80' : '#fbbf24' }}>
                                        {feedDiff.brandReadiness.confirmed} / {feedDiff.brandReadiness.total} ({feedDiff.brandReadiness.percent}%)
                                    </strong>
                                </span>
                            </div>

                            <div
                                style={{
                                    display: 'grid',
                                    gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',
                                    gap: '10px',
                                }}
                            >
                                {[
                                    { label: 'Feed 1.0 (anterior)', value: String(feedDiff.legacyCount), color: '#e5e7eb' },
                                    { label: 'Feed 2.0 (novo)', value: String(feedDiff.modernCount), color: '#FFA500' },
                                    {
                                        label: 'IDs preservados',
                                        value: `${feedDiff.preservedCount} (${feedDiff.idPreservationRate}%)`,
                                        color: feedDiff.idPreservationRate >= 100 ? '#4ade80' : '#fbbf24',
                                    },
                                    { label: 'Adicionados', value: String(feedDiff.added.length), color: '#60a5fa' },
                                    {
                                        label: 'Bloqueados por erro',
                                        value: String(feedDiff.blockedByValidation.length),
                                        color: feedDiff.blockedByValidation.length > 0 ? '#f87171' : '#4ade80',
                                    },
                                    { label: 'Desativados', value: String(feedDiff.removedByDisable.length), color: '#9ca3af' },
                                    { label: 'Modificados', value: String(feedDiff.modified.length), color: '#fbbf24' },
                                    {
                                        label: 'Prontidão de Marcas',
                                        value: `${feedDiff.brandReadiness.confirmed}/${feedDiff.brandReadiness.total}`,
                                        color: feedDiff.brandReadiness.missing === 0 ? '#4ade80' : '#fbbf24',
                                    },
                                ].map((metric) => (
                                    <div
                                        key={metric.label}
                                        style={{
                                            background: '#121212',
                                            border: '1px solid #262626',
                                            borderRadius: '8px',
                                            padding: '10px 12px',
                                        }}
                                    >
                                        <div style={{ fontSize: '0.72rem', color: '#9ca3af', marginBottom: '4px' }}>
                                            {metric.label}
                                        </div>
                                        <div style={{ fontSize: '1.1rem', fontWeight: 700, color: metric.color }}>
                                            {metric.value}
                                        </div>
                                    </div>
                                ))}
                            </div>

                            {feedDiff.blockedByValidation.length > 0 && (
                                <div
                                    style={{
                                        background: 'rgba(248, 113, 113, 0.1)',
                                        border: '1px solid rgba(248, 113, 113, 0.45)',
                                        borderRadius: '10px',
                                        padding: '14px',
                                        display: 'flex',
                                        flexDirection: 'column',
                                        gap: '10px',
                                    }}
                                >
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#f87171', fontWeight: 700, fontSize: '0.9rem' }}>
                                        <XCircle size={17} />
                                        <span>
                                            {feedDiff.blockedByValidation.length} produto(s) ativo(s) bloqueado(s) por erro impeditivo no Feed 2.0
                                        </span>
                                    </div>
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                        {feedDiff.blockedByValidation.map((blocked) => (
                                            <div
                                                key={blocked.id}
                                                style={{
                                                    background: '#141414',
                                                    border: '1px solid rgba(248, 113, 113, 0.3)',
                                                    borderRadius: '8px',
                                                    padding: '10px 12px',
                                                    display: 'flex',
                                                    justifyContent: 'space-between',
                                                    alignItems: 'flex-start',
                                                    gap: '12px',
                                                    flexWrap: 'wrap',
                                                }}
                                            >
                                                <div style={{ flex: 1, minWidth: '220px' }}>
                                                    <div style={{ color: '#f3f4f6', fontWeight: 700, fontSize: '0.86rem', marginBottom: '4px' }}>
                                                        #{blocked.id} — {blocked.title}
                                                    </div>
                                                    <ul style={{ margin: 0, paddingLeft: '18px', color: '#fca5a5', fontSize: '0.8rem' }}>
                                                        {blocked.reasons.map((reason, idx) => (
                                                            <li key={`${blocked.id}-reason-${idx}`}>{reason}</li>
                                                        ))}
                                                    </ul>
                                                </div>
                                                <button
                                                    type="button"
                                                    onClick={() => onEditProduct?.(Number(blocked.id))}
                                                    className="btn"
                                                    style={{
                                                        padding: '7px 12px',
                                                        fontSize: '0.8rem',
                                                        display: 'inline-flex',
                                                        alignItems: 'center',
                                                        gap: '6px',
                                                        flexShrink: 0,
                                                    }}
                                                >
                                                    <Wrench size={14} />
                                                    <span>Corrigir no Merchant</span>
                                                </button>
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            )}

                            {feedDiff.modified.length > 0 && (
                                <details
                                    style={{
                                        background: '#121212',
                                        border: '1px solid #262626',
                                        borderRadius: '8px',
                                        padding: '10px 12px',
                                    }}
                                >
                                    <summary
                                        style={{
                                            cursor: 'pointer',
                                            color: '#e5e7eb',
                                            fontSize: '0.85rem',
                                            fontWeight: 600,
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: 'space-between',
                                            listStyle: 'none',
                                        }}
                                    >
                                        <span>Ver {feedDiff.modified.length} item(ns) modificado(s) entre Feed 1.0 e 2.0</span>
                                        <ChevronDown size={15} />
                                    </summary>
                                    <div style={{ marginTop: '10px', display: 'flex', flexDirection: 'column', gap: '8px', maxHeight: '280px', overflowY: 'auto' }}>
                                        {feedDiff.modified.map((mod) => (
                                            <div
                                                key={`mod-${mod.id}`}
                                                style={{
                                                    background: '#181818',
                                                    border: '1px solid #2b2b2b',
                                                    borderRadius: '6px',
                                                    padding: '8px 10px',
                                                    fontSize: '0.8rem',
                                                }}
                                            >
                                                <div style={{ color: '#FFA500', fontWeight: 700, marginBottom: '4px' }}>
                                                    #{mod.id} — {mod.title}
                                                </div>
                                                <div style={{ display: 'flex', flexDirection: 'column', gap: '3px', color: '#d1d5db' }}>
                                                    {mod.changes.map((chg, idx) => (
                                                        <div key={`mod-${mod.id}-${chg.field}-${idx}`}>
                                                            <strong>{chg.field}:</strong>{' '}
                                                            <span style={{ color: '#f87171' }}>{chg.before ?? 'null'}</span>{' '}
                                                            <span style={{ color: '#888' }}>→</span>{' '}
                                                            <span style={{ color: '#4ade80' }}>{chg.after ?? 'null'}</span>
                                                        </div>
                                                    ))}
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                </details>
                            )}
                        </div>
                    )}

                    {/* Filtros e Busca */}
                    <div
                        style={{
                            background: '#181818',
                            border: '1px solid #2b2b2b',
                            borderRadius: '10px',
                            padding: '14px',
                            marginBottom: '18px',
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: '12px',
                            flexWrap: 'wrap',
                        }}
                    >
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                            <SlidersHorizontal size={15} color="#888" />
                            {filterPills.map((pill) => {
                                const active = filterStatus === pill.key;
                                return (
                                    <button
                                        key={pill.key}
                                        type="button"
                                        onClick={() => setFilterStatus(pill.key)}
                                        style={{
                                            padding: '6px 12px',
                                            borderRadius: '999px',
                                            fontSize: '0.8rem',
                                            fontWeight: 600,
                                            cursor: 'pointer',
                                            background: active ? '#FFA500' : '#222',
                                            color: active ? '#111' : '#d1d5db',
                                            border: active ? '1px solid #FFA500' : '1px solid #333',
                                        }}
                                    >
                                        {pill.label} ({pill.count})
                                    </button>
                                );
                            })}
                        </div>

                        <div style={{ position: 'relative', minWidth: '250px', flex: '1 1 260px', maxWidth: '380px' }}>
                            <Search
                                size={15}
                                color="#888"
                                style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)' }}
                            />
                            <input
                                type="text"
                                value={searchQuery}
                                onChange={(e) => setSearchQuery(e.target.value)}
                                placeholder="Buscar por #ID, nome, marca, MPN ou GTIN..."
                                style={{
                                    width: '100%',
                                    padding: '9px 12px 9px 36px',
                                    borderRadius: '8px',
                                    border: '1px solid #333',
                                    background: '#111',
                                    color: '#f3f4f6',
                                    fontSize: '0.85rem',
                                }}
                            />
                        </div>
                    </div>

                    {/* Lista de diagnósticos */}
                    {filteredItems.length === 0 ? (
                        <div
                            style={{
                                textAlign: 'center',
                                padding: '50px 20px',
                                color: '#888',
                                background: '#181818',
                                border: '1px dashed #2b2b2b',
                                borderRadius: '10px',
                            }}
                        >
                            Nenhum produto encontrado para os filtros aplicados.
                        </div>
                    ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                            {filteredItems.map(renderItemCard)}
                        </div>
                    )}

                    {/* Disclaimer */}
                    <p
                        style={{
                            marginTop: '20px',
                            marginBottom: 0,
                            fontSize: '0.78rem',
                            color: '#888',
                            textAlign: 'center',
                            borderTop: '1px solid #2b2b2b',
                            paddingTop: '14px',
                        }}
                    >
                        <em>
                            A validação interna antecipa inconsistências do catálogo e não substitui a aprovação
                            oficial pelo Google Merchant Center.
                        </em>
                    </p>
                </>
            ) : null}
        </div>
    );
}
