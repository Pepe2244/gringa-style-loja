'use client';

import React, { useState } from 'react';
import {
    Activity,
    AlertTriangle,
    ArrowRight,
    CheckCircle2,
    Database,
    Globe,
    Lock,
    RefreshCw,
    ShieldCheck,
    Truck,
} from 'lucide-react';
import type {
    IntelligenceOverviewView,
    RetentionMaintenanceResultView,
} from '@/lib/merchant-intelligence/view-types';
import {
    CARD_STYLE,
    INNER_CARD_STYLE,
    ScorePill,
    StatusBadge,
    TABLE_TD_STYLE,
    TABLE_TH_STYLE,
    fetchIntelligenceApi,
    formatCategoryLabel,
    formatDateTime,
    formatPercent,
    formatReadinessStatus,
    formatSeverity,
} from './ui-helpers';

export type IntelligenceTabId = 'overview' | 'products' | 'logistics' | 'recommendations' |
    'merchant_reports' | 'search_console' | 'ga4' | 'sales' | 'specifications' | 'operations' | 'settings' | 'audit';

export interface OverviewSectionProps {
    overview: IntelligenceOverviewView;
    recalculating: boolean;
    recalculateFeedback: { tone: 'ok' | 'error'; text: string } | null;
    onRecalculate: () => void;
    onNavigateTab: (tab: IntelligenceTabId) => void;
    onSelectProduct: (productId: number) => void;
}

export default function OverviewSection({
    overview,
    recalculating,
    recalculateFeedback,
    onRecalculate,
    onNavigateTab,
    onSelectProduct,
}: OverviewSectionProps) {
    const readiness = formatReadinessStatus(overview.commerceReadiness.status);
    const { catalogCoverage, syncGovernance, logisticsSummary, reconciliationQuality } = overview;
    const [runningRetention, setRunningRetention] = useState(false);
    const [retentionFeedback, setRetentionFeedback] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);

    const handleRunRetention = async () => {
        setRunningRetention(true);
        setRetentionFeedback(null);
        const res = await fetchIntelligenceApi<RetentionMaintenanceResultView>(
            '/api/admin/merchant-intelligence/maintenance/retention',
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ dryRun: false }),
            }
        );
        setRunningRetention(false);
        if (res.ok) {
            const d = res.data;
            setRetentionFeedback({
                tone: 'ok',
                text: `Retenção executada: ${d.snapshotsDeleted} snapshot(s) removido(s) (${d.snapshotsKept} mantido(s)), ${d.expiredQuotesDeleted} cotação(ões) expirada(s) limpa(s).`,
            });
        } else {
            setRetentionFeedback({ tone: 'error', text: res.error });
        }
    };

    const responseCompletenessBadge =
        catalogCoverage.responseComplete === true
            ? { label: 'Resposta Google completa', tone: 'ok' as const }
            : catalogCoverage.responseComplete === false
              ? { label: 'Resposta Google parcial', tone: 'warn' as const }
              : { label: 'Completude Google desconhecida', tone: 'neutral' as const };

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
            {/* Top action & governance strip */}
            <div
                style={{
                    ...CARD_STYLE,
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '14px',
                    flexWrap: 'wrap',
                }}
            >
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                        <StatusBadge label="Somente leitura (Beta)" tone="info" />
                        <StatusBadge
                            label={syncGovernance.writeLocked ? 'Escrita externa bloqueada' : 'Escrita externa'}
                            tone={syncGovernance.writeLocked ? 'ok' : 'warn'}
                        />
                        <StatusBadge
                            label={syncGovernance.cronEnabled ? 'Cron ativo' : 'Cron desligado'}
                            tone="neutral"
                        />
                    </div>
                    <p style={{ margin: 0, fontSize: '0.8rem', color: '#9ca3af' }}>
                        Último cálculo local: <strong style={{ color: '#e5e7eb' }}>{formatDateTime(overview.calculatedAt)}</strong>
                        {' · '}Recalcular executa apenas análise local (nunca altera Google Merchant ou catálogo).
                    </p>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                    <button
                        type="button"
                        onClick={handleRunRetention}
                        disabled={runningRetention || recalculating}
                        aria-busy={runningRetention}
                        title="Executa limpeza manual de snapshots redundantes (preservando marcos de fórmula) e cotações expiradas."
                        style={{
                            padding: '9px 14px',
                            borderRadius: '8px',
                            border: '1px solid #374151',
                            background: runningRetention ? 'rgba(55, 65, 81, 0.45)' : '#1f2937',
                            color: '#e5e7eb',
                            fontWeight: 600,
                            fontSize: '0.82rem',
                            cursor: runningRetention ? 'wait' : 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '7px',
                        }}
                    >
                        <Database size={14} />
                        <span>{runningRetention ? 'Limpando...' : 'Manutenção de retenção'}</span>
                    </button>

                    <button
                        type="button"
                        onClick={onRecalculate}
                        disabled={recalculating}
                        aria-busy={recalculating}
                        style={{
                            padding: '9px 16px',
                            borderRadius: '8px',
                            border: '1px solid #FFA500',
                            background: recalculating ? 'rgba(255, 165, 0, 0.25)' : '#FFA500',
                            color: '#111',
                            fontWeight: 700,
                            fontSize: '0.84rem',
                            cursor: recalculating ? 'wait' : 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '8px',
                        }}
                    >
                        <RefreshCw
                            size={15}
                            style={recalculating ? { animation: 'spin 1s linear infinite' } : undefined}
                        />
                        <span>{recalculating ? 'Recalculando...' : 'Recalcular inteligência'}</span>
                    </button>
                </div>
            </div>

            {overview.sourceErrors && overview.sourceErrors.length > 0 && (
                <div
                    role="alert"
                    style={{
                        padding: '10px 14px',
                        borderRadius: '10px',
                        fontSize: '0.8rem',
                        background: 'rgba(251, 191, 36, 0.1)',
                        border: '1px solid rgba(251, 191, 36, 0.4)',
                        color: '#fbbf24',
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: '8px',
                    }}
                >
                    <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: '2px' }} />
                    <div>
                        <strong>Atenção — fontes parcialmente indisponíveis:</strong> dimensões afetadas foram marcadas como
                        desconhecidas (nunca como 0 issues ou 100%). ({overview.sourceErrors.join(' · ')})
                    </div>
                </div>
            )}

            {retentionFeedback && (
                <div
                    role="status"
                    aria-live="polite"
                    style={{
                        padding: '10px 14px',
                        borderRadius: '10px',
                        fontSize: '0.83rem',
                        fontWeight: 600,
                        background:
                            retentionFeedback.tone === 'ok'
                                ? 'rgba(74, 222, 128, 0.1)'
                                : 'rgba(248, 113, 113, 0.12)',
                        border:
                            retentionFeedback.tone === 'ok'
                                ? '1px solid rgba(74, 222, 128, 0.35)'
                                : '1px solid rgba(248, 113, 113, 0.4)',
                        color: retentionFeedback.tone === 'ok' ? '#4ade80' : '#f87171',
                    }}
                >
                    {retentionFeedback.text}
                </div>
            )}

            {recalculateFeedback && (
                <div
                    role="status"
                    aria-live="polite"
                    style={{
                        padding: '10px 14px',
                        borderRadius: '10px',
                        fontSize: '0.83rem',
                        fontWeight: 600,
                        background:
                            recalculateFeedback.tone === 'ok'
                                ? 'rgba(74, 222, 128, 0.1)'
                                : 'rgba(248, 113, 113, 0.12)',
                        border:
                            recalculateFeedback.tone === 'ok'
                                ? '1px solid rgba(74, 222, 128, 0.35)'
                                : '1px solid rgba(248, 113, 113, 0.4)',
                        color: recalculateFeedback.tone === 'ok' ? '#4ade80' : '#f87171',
                    }}
                >
                    {recalculateFeedback.text}
                </div>
            )}

            {/* Primary KPI Grid */}
            <div
                style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                    gap: '12px',
                }}
            >
                {/* Total Products & Approved */}
                <div style={CARD_STYLE}>
                    <div style={{ fontSize: '0.75rem', color: '#9ca3af', fontWeight: 600 }}>
                        Catálogo &amp; Aprovação Observada
                    </div>
                    <div style={{ fontSize: '1.7rem', fontWeight: 800, color: '#f3f4f6', marginTop: '6px' }}>
                        {overview.totalProducts}
                        <span style={{ fontSize: '0.82rem', fontWeight: 500, color: '#9ca3af', marginLeft: '6px' }}>
                            produtos
                        </span>
                    </div>
                    <div style={{ marginTop: '8px', display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                        <StatusBadge
                            label={`${overview.approvedInObservedDestinations} aprovados nos destinos observados`}
                            tone={overview.approvedInObservedDestinations > 0 ? 'ok' : 'neutral'}
                        />
                    </div>
                </div>

                {/* Technical Health Score */}
                <div style={CARD_STYLE}>
                    <div style={{ fontSize: '0.75rem', color: '#9ca3af', fontWeight: 600 }}>
                        Saúde Técnica
                    </div>
                    <div style={{ marginTop: '8px' }}>
                        <ScorePill
                            score={overview.technicalHealth.averageScore}
                            status={overview.technicalHealth.status}
                            unavailableLabel="A calcular"
                        />
                    </div>
                    <div style={{ marginTop: '8px', fontSize: '0.76rem', color: '#9ca3af', lineHeight: 1.4 }}>
                        Avaliados: <strong style={{ color: '#e5e7eb' }}>{overview.technicalHealth.evaluatedCount}</strong>
                        {' · '}Provisórios: <strong style={{ color: '#fbbf24' }}>{overview.technicalHealth.provisionalCount}</strong>
                        {' · '}Indisponíveis: <strong style={{ color: '#9ca3af' }}>{overview.technicalHealth.unavailableCount}</strong>
                    </div>
                    <div style={{ marginTop: '4px', fontSize: '0.7rem', color: '#6b7280' }}>
                        Fórmula: {overview.technicalHealth.formulaVersion}
                    </div>
                </div>

                {/* Data Confidence */}
                <div style={CARD_STYLE}>
                    <div style={{ fontSize: '0.75rem', color: '#9ca3af', fontWeight: 600 }}>
                        Confiança dos Dados
                    </div>
                    <div style={{ marginTop: '8px' }}>
                        <ScorePill
                            score={overview.dataConfidence.averageScore}
                            status={overview.dataConfidence.status}
                            unavailableLabel="A calcular"
                        />
                    </div>
                    <div style={{ marginTop: '8px', fontSize: '0.76rem', color: '#9ca3af' }}>
                        Baixa confiança:{' '}
                        <strong style={{ color: overview.dataConfidence.lowConfidenceCount > 0 ? '#fbbf24' : '#4ade80' }}>
                            {overview.dataConfidence.lowConfidenceCount}
                        </strong>{' '}
                        produtos
                    </div>
                    <div style={{ marginTop: '4px', fontSize: '0.7rem', color: '#6b7280' }}>
                        Fórmula: {overview.dataConfidence.formulaVersion}
                    </div>
                </div>

                {/* Commercial Performance */}
                <div style={CARD_STYLE}>
                    <div style={{ fontSize: '0.75rem', color: '#9ca3af', fontWeight: 600 }}>
                        Performance Comercial
                    </div>
                    <div style={{ marginTop: '8px' }}>
                        <ScorePill
                            score={overview.commercialPerformance.averageScore}
                            status={overview.commercialPerformance.status}
                            insufficientLabel="Aguardando dados"
                        />
                    </div>
                    <div style={{ marginTop: '8px', fontSize: '0.76rem', color: '#9ca3af', lineHeight: 1.4 }}>
                        {overview.commercialPerformance.reason ||
                            `${overview.commercialPerformance.evaluatedCount} produtos com 100% de cobertura no mesmo período`}
                        {(overview.commercialPerformance.provisionalCount ?? 0) > 0 && (
                            <div>{overview.commercialPerformance.provisionalCount} pontuações provisórias exibidas por produto.</div>
                        )}
                    </div>
                    <div style={{ marginTop: '4px', fontSize: '0.7rem', color: '#6b7280' }}>
                        Fórmula: {overview.commercialPerformance.formulaVersion}
                    </div>
                </div>

                {/* Commerce Readiness */}
                <div style={CARD_STYLE}>
                    <div style={{ fontSize: '0.75rem', color: '#9ca3af', fontWeight: 600 }}>
                        Commerce Readiness
                    </div>
                    <div style={{ marginTop: '8px', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                        <StatusBadge label={readiness.label} tone={readiness.tone} />
                        {overview.commerceReadiness.score !== null && (
                            <span style={{ fontSize: '1.1rem', fontWeight: 800, color: '#f3f4f6' }}>
                                {Math.round(overview.commerceReadiness.score)}/100
                            </span>
                        )}
                    </div>
                    <div style={{ marginTop: '8px', fontSize: '0.76rem', color: '#9ca3af' }}>
                        Prontos: <strong style={{ color: '#4ade80' }}>{overview.commerceReadiness.readyCount}</strong>
                        {' · '}Atenção: <strong style={{ color: '#fbbf24' }}>{overview.commerceReadiness.warningCount}</strong>
                        {' · '}Bloq.: <strong style={{ color: '#f87171' }}>{overview.commerceReadiness.blockedCount}</strong>
                    </div>
                </div>
            </div>

            {/* Catalog Coverage & Sync Governance */}
            <div
                style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))',
                    gap: '14px',
                }}
            >
                {/* Catalog Coverage (explicitly separated from Google response completeness) */}
                <div style={CARD_STYLE}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '12px' }}>
                        <h3 style={{ margin: 0, fontSize: '0.94rem', fontWeight: 700, color: '#f3f4f6', display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <ShieldCheck size={17} color="#FFA500" />
                            <span>Cobertura do Catálogo</span>
                        </h3>
                        <StatusBadge label={responseCompletenessBadge.label} tone={responseCompletenessBadge.tone} />
                    </div>
                    <p style={{ margin: '0 0 12px', fontSize: '0.76rem', color: '#9ca3af' }}>
                        Cobertura local × Google é exibida separadamente da completude da resposta da API do Google.
                    </p>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '10px' }}>
                        <div style={INNER_CARD_STYLE}>
                            <div style={{ fontSize: '0.72rem', color: '#9ca3af' }}>Produtos locais</div>
                            <div style={{ fontSize: '1.15rem', fontWeight: 700, color: '#f3f4f6' }}>
                                {catalogCoverage.localProducts}
                            </div>
                        </div>
                        <div style={INNER_CARD_STYLE}>
                            <div style={{ fontSize: '0.72rem', color: '#9ca3af' }}>Associados no Google</div>
                            <div style={{ fontSize: '1.15rem', fontWeight: 700, color: '#4ade80' }}>
                                {catalogCoverage.googleAssociated} ({formatPercent(catalogCoverage.percent)})
                            </div>
                        </div>
                        <div style={INNER_CARD_STYLE}>
                            <div style={{ fontSize: '0.72rem', color: '#9ca3af' }}>Ausentes no Google</div>
                            <div style={{ fontSize: '1.05rem', fontWeight: 700, color: catalogCoverage.missingInGoogle > 0 ? '#fbbf24' : '#e5e7eb' }}>
                                {catalogCoverage.missingInGoogle}
                            </div>
                        </div>
                        <div style={INNER_CARD_STYLE}>
                            <div style={{ fontSize: '0.72rem', color: '#9ca3af' }}>No Google sem vínculo / Duplicados</div>
                            <div style={{ fontSize: '1.05rem', fontWeight: 700, color: '#e5e7eb' }}>
                                {catalogCoverage.googleNotAssociated} /{' '}
                                {catalogCoverage.duplicates === null ? 'Não observado' : catalogCoverage.duplicates}
                            </div>
                        </div>
                    </div>
                </div>

                {/* Sync Governance & Reconciliation Quality */}
                <div style={CARD_STYLE}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '12px' }}>
                        <h3 style={{ margin: 0, fontSize: '0.94rem', fontWeight: 700, color: '#f3f4f6', display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <Lock size={17} color="#FFA500" />
                            <span>Governança de Sincronização</span>
                        </h3>
                        <StatusBadge
                            label={syncGovernance.syncMode || 'read_only'}
                            tone="info"
                        />
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', fontSize: '0.82rem', color: '#d1d5db' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
                            <span style={{ color: '#9ca3af' }}>Último sync válido:</span>
                            <strong>{formatDateTime(syncGovernance.lastValidSyncAt)}</strong>
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
                            <span style={{ color: '#9ca3af' }}>Último sync completo:</span>
                            <strong>{formatDateTime(syncGovernance.lastCompleteSyncAt)}</strong>
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
                            <span style={{ color: '#9ca3af' }}>Status do último sync:</span>
                            <strong>{syncGovernance.lastSyncStatus || 'Sem execução registrada'}</strong>
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', alignItems: 'center' }}>
                            <span style={{ color: '#9ca3af' }}>Granularidade por país:</span>
                            <StatusBadge
                                label={
                                    reconciliationQuality.countryGranularityObservedInLastSync
                                        ? 'Observada no último sync'
                                        : 'Não observada'
                                }
                                tone={reconciliationQuality.countryGranularityObservedInLastSync ? 'ok' : 'neutral'}
                                title={
                                    reconciliationQuality.countryGranularityImplemented
                                        ? 'Reconciliação por país implementada; status reflete observação real no último sync.'
                                        : undefined
                                }
                            />
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
                            <span style={{ color: '#9ca3af' }}>Escopos por país / Malformados (último sync):</span>
                            <strong>
                                {reconciliationQuality.countryScopesInLastSync === null
                                    ? '—'
                                    : reconciliationQuality.countryScopesInLastSync}{' '}
                                /{' '}
                                {reconciliationQuality.malformedEntriesInLastSync === null
                                    ? '—'
                                    : reconciliationQuality.malformedEntriesInLastSync}
                            </strong>
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', paddingTop: '6px', borderTop: '1px solid #262626' }}>
                            <span style={{ color: '#9ca3af' }}>Issues reconciliadas:</span>
                            <span>
                                <strong style={{ color: '#fbbf24' }}>{reconciliationQuality.openIssuesCount}</strong> abertas ·{' '}
                                <strong style={{ color: '#9ca3af' }}>{reconciliationQuality.ignoredIssuesCount}</strong> ignoradas ·{' '}
                                <strong style={{ color: '#4ade80' }}>{reconciliationQuality.resolvedIssuesCount}</strong> resolvidas
                            </span>
                        </div>
                    </div>
                </div>
            </div>

            {/* Status by Destination & Country */}
            <div style={CARD_STYLE}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '12px' }}>
                    <h3 style={{ margin: 0, fontSize: '0.94rem', fontWeight: 700, color: '#f3f4f6', display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <Globe size={17} color="#FFA500" />
                        <span>Status por Destino &amp; País (Google Merchant)</span>
                    </h3>
                </div>
                {overview.destinationsByContextAndCountry.length === 0 ? (
                    <p style={{ margin: 0, fontSize: '0.82rem', color: '#9ca3af' }}>
                        Nenhum destino/país observado ainda. Execute a leitura do Merchant 3.0 Alpha para popular os destinos oficiais.
                    </p>
                ) : (
                    <div style={{ overflowX: 'auto' }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                            <thead>
                                <tr>
                                    <th style={TABLE_TH_STYLE}>Destino (Contexto)</th>
                                    <th style={TABLE_TH_STYLE}>País</th>
                                    <th style={TABLE_TH_STYLE}>Aprovados</th>
                                    <th style={TABLE_TH_STYLE}>Pendentes</th>
                                    <th style={TABLE_TH_STYLE}>Reprovados</th>
                                </tr>
                            </thead>
                            <tbody>
                                {overview.destinationsByContextAndCountry.map((row) => (
                                    <tr key={`${row.reportingContext}-${row.country}`}>
                                        <td style={TABLE_TD_STYLE}>{row.reportingContext}</td>
                                        <td style={TABLE_TD_STYLE}>
                                            <StatusBadge label={row.country} tone="neutral" />
                                        </td>
                                        <td style={{ ...TABLE_TD_STYLE, color: '#4ade80', fontWeight: 700 }}>
                                            {row.approved}
                                        </td>
                                        <td style={{ ...TABLE_TD_STYLE, color: '#fbbf24', fontWeight: 700 }}>
                                            {row.pending}
                                        </td>
                                        <td style={{ ...TABLE_TD_STYLE, color: row.disapproved > 0 ? '#f87171' : '#9ca3af', fontWeight: 700 }}>
                                            {row.disapproved}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>

            {/* Logistics Summary & Priority Recommendations Preview */}
            <div
                style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))',
                    gap: '14px',
                }}
            >
                {/* Logistics Summary */}
                <div style={CARD_STYLE}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginBottom: '12px' }}>
                        <h3 style={{ margin: 0, fontSize: '0.94rem', fontWeight: 700, color: '#f3f4f6', display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <Truck size={17} color="#FFA500" />
                            <span>Resumo Logístico</span>
                        </h3>
                        <button
                            type="button"
                            onClick={() => onNavigateTab('logistics')}
                            style={{
                                background: 'transparent',
                                border: 'none',
                                color: '#FFA500',
                                fontSize: '0.78rem',
                                fontWeight: 700,
                                cursor: 'pointer',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '4px',
                            }}
                        >
                            <span>Abrir central</span>
                            <ArrowRight size={14} />
                        </button>
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '8px', fontSize: '0.8rem' }}>
                        <div style={INNER_CARD_STYLE}>
                            <div style={{ color: '#9ca3af', fontSize: '0.72rem' }}>Sem peso / Sem dimensões</div>
                            <div style={{ fontWeight: 700, color: '#fbbf24', marginTop: '2px' }}>
                                {logisticsSummary.missingWeightCount} / {logisticsSummary.missingDimensionsCount}
                            </div>
                        </div>
                        <div style={INNER_CARD_STYLE}>
                            <div style={{ color: '#9ca3af', fontSize: '0.72rem' }}>Frete manual (≠ grátis)</div>
                            <div style={{ fontWeight: 700, color: '#e5e7eb', marginTop: '2px' }}>
                                {logisticsSummary.manualShippingCount}
                            </div>
                        </div>
                        <div style={INNER_CARD_STYLE}>
                            <div style={{ color: '#9ca3af', fontSize: '0.72rem' }}>Grátis / Calculado / Fallback</div>
                            <div style={{ fontWeight: 700, color: '#e5e7eb', marginTop: '2px' }}>
                                {logisticsSummary.freeShippingCount} / {logisticsSummary.calculatedShippingCount} / {logisticsSummary.fallbackInUseCount}
                            </div>
                        </div>
                        <div style={INNER_CARD_STYLE}>
                            <div style={{ color: '#9ca3af', fontSize: '0.72rem' }}>Cotações válidas / Falhas</div>
                            <div style={{ fontWeight: 700, color: '#e5e7eb', marginTop: '2px' }}>
                                {logisticsSummary.validCachedQuotesCount}/{logisticsSummary.cachedQuotesCount} ·{' '}
                                <span style={{ color: logisticsSummary.providerFailureCount > 0 ? '#f87171' : '#4ade80' }}>
                                    {logisticsSummary.providerFailureCount} falhas
                                </span>
                            </div>
                        </div>
                    </div>
                </div>

                {/* Priority Recommendations Preview */}
                <div style={CARD_STYLE}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginBottom: '12px' }}>
                        <h3 style={{ margin: 0, fontSize: '0.94rem', fontWeight: 700, color: '#f3f4f6', display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <Activity size={17} color="#FFA500" />
                            <span>Recomendações Prioritárias</span>
                        </h3>
                        <button
                            type="button"
                            onClick={() => onNavigateTab('recommendations')}
                            style={{
                                background: 'transparent',
                                border: 'none',
                                color: '#FFA500',
                                fontSize: '0.78rem',
                                fontWeight: 700,
                                cursor: 'pointer',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '4px',
                            }}
                        >
                            <span>Ver todas</span>
                            <ArrowRight size={14} />
                        </button>
                    </div>

                    {overview.priorityRecommendations.length === 0 ? (
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#4ade80', fontSize: '0.82rem' }}>
                            <CheckCircle2 size={16} />
                            <span>Nenhuma recomendação prioritária aberta no momento.</span>
                        </div>
                    ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                            {overview.priorityRecommendations.slice(0, 5).map((rec) => {
                                const sev = formatSeverity(rec.severity);
                                return (
                                    <div key={rec.stableKey} style={INNER_CARD_STYLE}>
                                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px', flexWrap: 'wrap', marginBottom: '4px' }}>
                                            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                                                <StatusBadge label={sev.label} tone={sev.tone} />
                                                <StatusBadge label={formatCategoryLabel(rec.category)} tone="neutral" />
                                            </div>
                                            <button
                                                type="button"
                                                onClick={() => onSelectProduct(rec.productId)}
                                                style={{
                                                    background: 'transparent',
                                                    border: 'none',
                                                    color: '#FFA500',
                                                    fontSize: '0.76rem',
                                                    fontWeight: 700,
                                                    cursor: 'pointer',
                                                    padding: 0,
                                                }}
                                            >
                                                #{rec.productId} {rec.productName ? `— ${rec.productName}` : ''}
                                            </button>
                                        </div>
                                        <p style={{ margin: 0, fontSize: '0.8rem', color: '#e5e7eb', lineHeight: 1.4 }}>
                                            {rec.explanation}
                                        </p>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}
