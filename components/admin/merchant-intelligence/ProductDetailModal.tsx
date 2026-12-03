'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
    Activity,
    AlertTriangle,
    Edit3,
    Globe,
    History,
    Layers,
    Truck,
    X,
} from 'lucide-react';
import type { ProductDetailView } from '@/lib/merchant-intelligence/view-types';
import { COMMERCIAL_COMPONENT_LABELS, isRcCommercialFormula } from '@/lib/merchant-rc/commercial-comparability';
import {
    CARD_STYLE,
    INNER_CARD_STYLE,
    IntelligenceStateBanner,
    ScorePill,
    StatusBadge,
    TABLE_TD_STYLE,
    TABLE_TH_STYLE,
    fetchIntelligenceApi,
    formatCategoryLabel,
    formatConfidenceComponentLabel,
    formatCurrencyBrl,
    formatDateTime,
    formatDeadlineOriginLabel,
    formatDimensionLabel,
    formatEvidenceState,
    formatGoogleStatus,
    formatPercent,
    formatRateOriginLabel,
    formatRecommendationState,
    formatSeverity,
    formatTrend,
    type IntelligenceApiErrorCode,
} from './ui-helpers';

export interface ProductDetailModalProps {
    productId: number | null;
    onClose: () => void;
    onEditProduct?: (productId: number) => void;
}

function formatSignedDelta(delta: number | null): string {
    if (delta === null || !Number.isFinite(delta)) return '—';
    if (delta === 0) return '0';
    return `${delta > 0 ? '+' : ''}${delta.toFixed(1)}`;
}

export default function ProductDetailModal({
    productId,
    onClose,
    onEditProduct,
}: ProductDetailModalProps) {
    const [detail, setDetail] = useState<ProductDetailView | null>(null);
    const [loading, setLoading] = useState(false);
    const [errorState, setErrorState] = useState<{ code: IntelligenceApiErrorCode; message: string } | null>(null);

    const load = useCallback(async () => {
        if (productId === null) return;
        setLoading(true);
        setErrorState(null);
        const res = await fetchIntelligenceApi<ProductDetailView>(
            `/api/admin/merchant-intelligence/products/${productId}`
        );
        if (res.ok) {
            setDetail(res.data);
        } else {
            setDetail(null);
            setErrorState({ code: res.code, message: res.error });
        }
        setLoading(false);
    }, [productId]);

    useEffect(() => {
        if (productId !== null) {
            load();
        } else {
            setDetail(null);
            setErrorState(null);
        }
    }, [productId, load]);

    useEffect(() => {
        if (productId === null) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') onClose();
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [productId, onClose]);

    if (productId === null) return null;

    const gStatus = detail ? formatGoogleStatus(detail.googleStatus.approval) : null;

    return (
        <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="product-detail-modal-title"
            onClick={onClose}
            style={{
                position: 'fixed',
                inset: 0,
                zIndex: 90,
                background: 'rgba(0, 0, 0, 0.78)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: '16px',
            }}
        >
            <div
                onClick={(e) => e.stopPropagation()}
                style={{
                    width: '100%',
                    maxWidth: '1060px',
                    maxHeight: '90vh',
                    overflowY: 'auto',
                    background: '#141414',
                    border: '1px solid #2f2f2f',
                    borderRadius: '14px',
                    padding: '20px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '16px',
                }}
            >
                {/* Header */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px', flexWrap: 'wrap', borderBottom: '1px solid #262626', paddingBottom: '14px' }}>
                    <div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '4px' }}>
                            <StatusBadge label={`Produto #${productId}`} tone="accent" />
                            {detail?.product.category && <StatusBadge label={detail.product.category} tone="neutral" />}
                            {gStatus && <StatusBadge label={`Google: ${gStatus.label}`} tone={gStatus.tone} />}
                        </div>
                        <h2
                            id="product-detail-modal-title"
                            style={{ margin: 0, fontSize: '1.15rem', fontWeight: 800, color: '#f3f4f6' }}
                        >
                            {detail?.product.name || `Diagnóstico do Produto #${productId}`}
                        </h2>
                        {detail && (
                            <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', fontSize: '0.78rem', color: '#9ca3af', marginTop: '6px' }}>
                                <span>Marca: <strong style={{ color: '#e5e7eb' }}>{detail.product.brand || '—'}</strong></span>
                                <span>GTIN: <strong style={{ color: '#e5e7eb' }}>{detail.product.gtin || '—'}</strong></span>
                                <span>MPN: <strong style={{ color: '#e5e7eb' }}>{detail.product.mpn || '—'}</strong></span>
                                <span>Preço: <strong style={{ color: '#e5e7eb' }}>{formatCurrencyBrl(detail.product.price)}</strong></span>
                                {detail.product.promoPrice !== null && (
                                    <span>Promo: <strong style={{ color: '#4ade80' }}>{formatCurrencyBrl(detail.product.promoPrice)}</strong></span>
                                )}
                                <span>Estoque: <strong style={{ color: detail.product.inStock ? '#4ade80' : '#f87171' }}>{detail.product.inStock ? 'Disponível' : 'Indisponível'}</strong></span>
                            </div>
                        )}
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                        {onEditProduct && detail && (
                            <button
                                type="button"
                                onClick={() => {
                                    onClose();
                                    onEditProduct(detail.product.id);
                                }}
                                title="Abre o formulário de edição manual; nenhuma alteração automática é aplicada."
                                style={{
                                    padding: '8px 13px',
                                    borderRadius: '8px',
                                    border: '1px solid #FFA500',
                                    background: 'rgba(255, 165, 0, 0.14)',
                                    color: '#FFA500',
                                    fontSize: '0.8rem',
                                    fontWeight: 700,
                                    cursor: 'pointer',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '6px',
                                }}
                            >
                                <Edit3 size={14} />
                                <span>Abrir produto para edição manual</span>
                            </button>
                        )}
                        <button
                            type="button"
                            onClick={onClose}
                            aria-label="Fechar detalhes do produto"
                            style={{
                                padding: '7px',
                                borderRadius: '8px',
                                border: '1px solid #333',
                                background: '#222',
                                color: '#e5e7eb',
                                cursor: 'pointer',
                                display: 'inline-flex',
                                alignItems: 'center',
                            }}
                        >
                            <X size={18} />
                        </button>
                    </div>
                </div>

                {loading && (
                    <IntelligenceStateBanner kind="loading" message="Carregando diagnóstico detalhado do produto..." />
                )}

                {!loading && errorState && (
                    <IntelligenceStateBanner
                        kind={
                            errorState.code === 'beta_disabled'
                                ? 'beta_disabled'
                                : errorState.code === 'tables_missing'
                                  ? 'tables_missing'
                                  : errorState.code === 'unauthorized'
                                    ? 'unauthorized'
                                    : 'error'
                        }
                        message={errorState.message}
                        onRetry={load}
                    />
                )}

                {!loading && detail && (
                    <>
                        {/* Score overview cards */}
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '10px' }}>
                            <div style={CARD_STYLE}>
                                <div style={{ fontSize: '0.73rem', color: '#9ca3af', fontWeight: 600 }}>Saúde Técnica</div>
                                <div style={{ marginTop: '6px' }}>
                                    <ScorePill
                                        score={detail.technical.score}
                                        status={detail.technical.status}
                                        provisionalTechnical={detail.confidence.provisionalTechnical}
                                    />
                                </div>
                                <div style={{ fontSize: '0.74rem', color: '#9ca3af', marginTop: '6px' }}>
                                    Cobertura ponderada: {formatPercent(detail.technical.coverage, true)} · {detail.technical.formulaVersion}
                                </div>
                            </div>

                            <div style={CARD_STYLE}>
                                <div style={{ fontSize: '0.73rem', color: '#9ca3af', fontWeight: 600 }}>Confiança dos Dados</div>
                                <div style={{ marginTop: '6px' }}>
                                    <ScorePill score={detail.confidence.score} status={detail.confidence.status} />
                                </div>
                                {detail.confidence.provisionalReason && (
                                    <div style={{ fontSize: '0.74rem', color: '#fbbf24', marginTop: '6px' }}>
                                        {detail.confidence.provisionalReason}
                                    </div>
                                )}
                                <div style={{ fontSize: '0.72rem', color: '#6b7280', marginTop: '4px' }}>
                                    {detail.confidence.formulaVersion}
                                </div>
                            </div>

                            <div style={CARD_STYLE}>
                                <div style={{ fontSize: '0.73rem', color: '#9ca3af', fontWeight: 600 }}>Performance Comercial</div>
                                <div style={{ marginTop: '6px' }}>
                                    <ScorePill
                                        score={detail.commercial.score}
                                        status={detail.commercial.metricsUsed.formulaEvidence?.quality === 'provisional' ? 'provisional' : detail.commercial.status}
                                        insufficientLabel="Aguardando dados"
                                    />
                                </div>
                                <div style={{ fontSize: '0.74rem', color: '#9ca3af', marginTop: '6px' }}>
                                    {detail.commercial.reason || 'Métricas comerciais avaliadas.'}
                                </div>
                                {detail.commercial.metricsUsed.periodStart && detail.commercial.metricsUsed.periodEnd && (
                                    <div style={{ fontSize: '0.74rem', color: '#9ca3af', marginTop: '4px' }}>
                                        {detail.commercial.metricsUsed.periodStart} a {detail.commercial.metricsUsed.periodEnd} · {detail.commercial.formulaVersion}
                                    </div>
                                )}
                                {detail.commercial.metricsUsed.formulaEvidence ? (
                                    <details style={{ marginTop: '6px', fontSize: '0.76rem', color: '#d1d5db' }}>
                                        <summary>Cobertura nominal {detail.commercial.metricsUsed.formulaEvidence.nominalCoverage}%</summary>
                                        <p>Compare pontuações calculadas com a mesma fórmula e os mesmos componentes em períodos equivalentes.</p>
                                        <ul style={{ paddingLeft: 18 }}>{detail.commercial.metricsUsed.formulaEvidence.components.map((component) => (
                                            <li key={component.id} style={{ marginBottom: 5 }}>
                                                <strong>{COMMERCIAL_COMPONENT_LABELS[component.id]}</strong> · {component.score === null ? 'Indisponível' : `${Math.round(component.score)}/100`}
                                                {' · '}{component.nominalWeight}% nominal · {component.effectiveWeight.toFixed(1)}% efetivo
                                                <div>{component.evidence} {component.limitation}</div>
                                            </li>
                                        ))}</ul>
                                    </details>
                                ) : detail.commercial.score !== null && isRcCommercialFormula(detail.commercial.formulaVersion) && (
                                    <p style={{ fontSize: '0.76rem', color: '#9ca3af' }}>Registro anterior, cobertura da fórmula indisponível.</p>
                                )}
                                {detail.commercial.metricsUsed.whatsappClicksExcluded != null && (
                                    <div style={{ fontSize: '0.71rem', color: '#6b7280', marginTop: '4px' }}>
                                        Cliques WhatsApp (excluídos de conversão): {detail.commercial.metricsUsed.whatsappClicksExcluded}
                                    </div>
                                )}
                            </div>
                        </div>

                        {/* Confidence components */}
                        {detail.confidence.components.length > 0 && (
                            <div style={CARD_STYLE}>
                                <h3 style={{ margin: '0 0 10px', fontSize: '0.9rem', fontWeight: 700, color: '#f3f4f6' }}>
                                    Componentes de Confiança dos Dados
                                </h3>
                                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '8px' }}>
                                    {detail.confidence.components.map((c) => {
                                        const st = formatEvidenceState(c.state);
                                        return (
                                            <div key={c.id} style={INNER_CARD_STYLE}>
                                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' }}>
                                                    <strong style={{ fontSize: '0.78rem', color: '#f3f4f6' }}>
                                                        {formatConfidenceComponentLabel(c.id)}
                                                    </strong>
                                                    <StatusBadge label={st.label} tone={st.tone} />
                                                </div>
                                                <div style={{ fontSize: '0.74rem', color: '#FFA500', marginTop: '3px', fontWeight: 700 }}>
                                                    {c.score !== null ? `${Math.round(c.score)}/100` : '—'} (peso {Math.round(c.weight * 100)}%)
                                                </div>
                                                <div style={{ fontSize: '0.73rem', color: '#9ca3af', marginTop: '3px' }}>{c.detail}</div>
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        )}

                        {/* Score composition by dimension */}
                        <div style={CARD_STYLE}>
                            <h3 style={{ margin: '0 0 12px', fontSize: '0.92rem', fontWeight: 700, color: '#f3f4f6', display: 'flex', alignItems: 'center', gap: '8px' }}>
                                <Layers size={16} color="#FFA500" />
                                <span>Composição do Score Técnico por Dimensão</span>
                            </h3>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                                {detail.technical.dimensions.map((dim) => (
                                    <div key={dim.id} style={INNER_CARD_STYLE}>
                                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                                            <div>
                                                <strong style={{ fontSize: '0.86rem', color: '#f3f4f6' }}>
                                                    {formatDimensionLabel(dim.id)}
                                                </strong>
                                                <div style={{ fontSize: '0.73rem', color: '#9ca3af', marginTop: '2px' }}>
                                                    Peso nominal: {formatPercent(dim.weight, true)} · Peso efetivo: {formatPercent(dim.effectiveWeight, true)} · Cobertura: {formatPercent(dim.coverage, true)}
                                                </div>
                                            </div>
                                            <ScorePill score={dim.score} status={dim.status} />
                                        </div>

                                        {dim.lossReasons.length > 0 && (
                                            <div style={{ marginTop: '8px', fontSize: '0.77rem', color: '#fca5a5' }}>
                                                <strong>Motivos de perda:</strong> {dim.lossReasons.join(' · ')}
                                            </div>
                                        )}
                                        {dim.unknownFields.length > 0 && (
                                            <div style={{ marginTop: '4px', fontSize: '0.76rem', color: '#fbbf24' }}>
                                                <strong>Campos desconhecidos:</strong> {dim.unknownFields.join(', ')}
                                            </div>
                                        )}
                                        {dim.notApplicableCriteria.length > 0 && (
                                            <div style={{ marginTop: '4px', fontSize: '0.75rem', color: '#9ca3af' }}>
                                                <strong>Critérios não aplicáveis:</strong> {dim.notApplicableCriteria.join(', ')}
                                            </div>
                                        )}

                                        {dim.evidence.length > 0 && (
                                            <div style={{ marginTop: '8px', display: 'flex', flexDirection: 'column', gap: '4px', borderTop: '1px solid #222', paddingTop: '8px' }}>
                                                {dim.evidence.map((ev) => {
                                                    const evSt = formatEvidenceState(ev.state);
                                                    return (
                                                        <div key={ev.id} style={{ fontSize: '0.75rem', color: '#d1d5db', display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                                                            <StatusBadge label={evSt.label} tone={evSt.tone} />
                                                            <span>{ev.detail}</span>
                                                            <span style={{ color: '#6b7280' }}>
                                                                ({ev.source}{ev.credit !== null ? ` · crédito ${ev.credit}` : ''})
                                                            </span>
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                        )}
                                    </div>
                                ))}
                            </div>
                        </div>

                        {/* Google Observed Destinations & Issues */}
                        <div style={CARD_STYLE}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '10px' }}>
                                <h3 style={{ margin: 0, fontSize: '0.92rem', fontWeight: 700, color: '#f3f4f6', display: 'flex', alignItems: 'center', gap: '8px' }}>
                                    <Globe size={16} color="#FFA500" />
                                    <span>Destinos Observados &amp; Issues no Google</span>
                                </h3>
                                <span style={{ fontSize: '0.74rem', color: '#9ca3af' }}>
                                    Observado em: {formatDateTime(detail.googleStatus.observedAt)}
                                </span>
                            </div>

                            {detail.googleStatus.destinations.length === 0 ? (
                                <p style={{ margin: '0 0 10px', fontSize: '0.8rem', color: '#9ca3af' }}>
                                    Nenhum destino observado para este produto.
                                </p>
                            ) : (
                                <div style={{ overflowX: 'auto', marginBottom: '12px' }}>
                                    <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                                        <thead>
                                            <tr>
                                                <th style={TABLE_TH_STYLE}>Contexto</th>
                                                <th style={TABLE_TH_STYLE}>Aprovados</th>
                                                <th style={TABLE_TH_STYLE}>Pendentes</th>
                                                <th style={TABLE_TH_STYLE}>Reprovados</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {detail.googleStatus.destinations.map((dest) => (
                                                <tr key={dest.reportingContext}>
                                                    <td style={TABLE_TD_STYLE}>{dest.reportingContext}</td>
                                                    <td style={{ ...TABLE_TD_STYLE, color: '#4ade80' }}>
                                                        {dest.approvedCountries.join(', ') || '—'}
                                                    </td>
                                                    <td style={{ ...TABLE_TD_STYLE, color: '#fbbf24' }}>
                                                        {dest.pendingCountries.join(', ') || '—'}
                                                    </td>
                                                    <td style={{ ...TABLE_TD_STYLE, color: '#f87171' }}>
                                                        {dest.disapprovedCountries.join(', ') || '—'}
                                                    </td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            )}

                            {detail.googleStatus.issues.length > 0 && (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                                    <div style={{ fontSize: '0.8rem', fontWeight: 700, color: '#fca5a5', display: 'flex', alignItems: 'center', gap: '6px' }}>
                                        <AlertTriangle size={14} />
                                        <span>Issues reportadas pelo Google ({detail.googleStatus.issues.length})</span>
                                    </div>
                                    {detail.googleStatus.issues.map((issue) => (
                                        <div key={issue.id} style={INNER_CARD_STYLE}>
                                            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', marginBottom: '4px' }}>
                                                <StatusBadge label={issue.severity} tone={issue.severity === 'error' ? 'error' : 'warn'} />
                                                <StatusBadge label={issue.status} tone="neutral" />
                                                <code style={{ fontSize: '0.75rem', color: '#FFA500' }}>{issue.code}</code>
                                                {issue.reportingContext && <span style={{ fontSize: '0.73rem', color: '#9ca3af' }}>{issue.reportingContext}</span>}
                                                {issue.country && <StatusBadge label={issue.country} tone="neutral" />}
                                            </div>
                                            {issue.description && (
                                                <div style={{ fontSize: '0.78rem', color: '#d1d5db' }}>{issue.description}</div>
                                            )}
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>

                        {/* Shipping Diagnostic */}
                        <div style={CARD_STYLE}>
                            <h3 style={{ margin: '0 0 10px', fontSize: '0.92rem', fontWeight: 700, color: '#f3f4f6', display: 'flex', alignItems: 'center', gap: '8px' }}>
                                <Truck size={16} color="#FFA500" />
                                <span>Diagnóstico Logístico</span>
                            </h3>
                            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '10px' }}>
                                {detail.shipping.isManual && <StatusBadge label="Frete manual (≠ grátis)" tone="warn" />}
                                {detail.shipping.isFree && <StatusBadge label="Frete grátis explícito" tone="ok" />}
                                {detail.shipping.isCalculated && <StatusBadge label="Calculado" tone="info" />}
                                {detail.shipping.isFallback && <StatusBadge label="Fallback estimado" tone="warn" />}
                                <StatusBadge label={`Provedor: ${detail.shipping.providerStatus}`} tone="neutral" />
                            </div>
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '8px', fontSize: '0.78rem' }}>
                                <div style={INNER_CARD_STYLE}>
                                    <div style={{ color: '#9ca3af', fontSize: '0.72rem' }}>Peso</div>
                                    <strong style={{ color: '#f3f4f6' }}>
                                        {detail.shipping.weightKg !== null ? `${detail.shipping.weightKg} kg` : 'Ausente'}
                                    </strong>
                                </div>
                                <div style={INNER_CARD_STYLE}>
                                    <div style={{ color: '#9ca3af', fontSize: '0.72rem' }}>Dimensões (C × L × A)</div>
                                    <strong style={{ color: '#f3f4f6' }}>
                                        {detail.shipping.dimensionsCm.length ?? '—'} × {detail.shipping.dimensionsCm.width ?? '—'} × {detail.shipping.dimensionsCm.height ?? '—'} cm
                                    </strong>
                                </div>
                                <div style={INNER_CARD_STYLE}>
                                    <div style={{ color: '#9ca3af', fontSize: '0.72rem' }}>Prazo de Preparo (Handling)</div>
                                    <strong style={{ color: '#f3f4f6' }}>
                                        {detail.shipping.handlingTimeDays.min !== null || detail.shipping.handlingTimeDays.max !== null
                                            ? `${detail.shipping.handlingTimeDays.min ?? '—'}–${detail.shipping.handlingTimeDays.max ?? '—'} dias`
                                            : 'Não informado'}
                                    </strong>
                                    <div style={{ fontSize: '0.7rem', color: '#6b7280' }}>Separado do prazo de trânsito</div>
                                </div>
                                <div style={INNER_CARD_STYLE}>
                                    <div style={{ color: '#9ca3af', fontSize: '0.72rem' }}>Política / Origem</div>
                                    <strong style={{ color: '#f3f4f6' }}>{detail.shipping.policyLabel || 'Sem política'}</strong>
                                    <div style={{ fontSize: '0.71rem', color: '#9ca3af' }}>
                                        Tarifa: {formatRateOriginLabel(detail.shipping.rateOrigin)} · Prazo: {formatDeadlineOriginLabel(detail.shipping.deadlineOrigin)}
                                    </div>
                                </div>
                            </div>

                            {detail.shipping.regionalCoverage.length > 0 && (
                                <div style={{ overflowX: 'auto', marginTop: '10px' }}>
                                    <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                                        <thead>
                                            <tr>
                                                <th style={TABLE_TH_STYLE}>Região</th>
                                                <th style={TABLE_TH_STYLE}>Tarifa</th>
                                                <th style={TABLE_TH_STYLE}>Trânsito (dias)</th>
                                                <th style={TABLE_TH_STYLE}>Válida</th>
                                                <th style={TABLE_TH_STYLE}>Notas</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {detail.shipping.regionalCoverage.map((reg) => (
                                                <tr key={reg.region}>
                                                    <td style={TABLE_TD_STYLE}>{reg.region}</td>
                                                    <td style={TABLE_TD_STYLE}>{formatCurrencyBrl(reg.rate)}</td>
                                                    <td style={TABLE_TD_STYLE}>
                                                        {reg.minDays !== null || reg.maxDays !== null
                                                            ? `${reg.minDays ?? '—'}–${reg.maxDays ?? '—'} dias`
                                                            : '—'}
                                                    </td>
                                                    <td style={TABLE_TD_STYLE}>
                                                        <StatusBadge label={reg.valid ? 'Sim' : 'Não'} tone={reg.valid ? 'ok' : 'error'} />
                                                    </td>
                                                    <td style={{ ...TABLE_TD_STYLE, color: '#9ca3af' }}>{reg.notes || '—'}</td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            )}

                            {(detail.shipping.missingFields.length > 0 || detail.shipping.invalidFields.length > 0 || detail.shipping.notes.length > 0) && (
                                <div style={{ marginTop: '8px', fontSize: '0.76rem', color: '#9ca3af', display: 'flex', flexDirection: 'column', gap: '3px' }}>
                                    {detail.shipping.missingFields.length > 0 && (
                                        <span style={{ color: '#fbbf24' }}>Campos ausentes: {detail.shipping.missingFields.join(', ')}</span>
                                    )}
                                    {detail.shipping.invalidFields.length > 0 && (
                                        <span style={{ color: '#f87171' }}>Campos inválidos: {detail.shipping.invalidFields.join(', ')}</span>
                                    )}
                                    {detail.shipping.notes.length > 0 && (
                                        <span>Observações: {detail.shipping.notes.join(' · ')}</span>
                                    )}
                                </div>
                            )}
                        </div>

                        {/* Product Recommendations */}
                        <div style={CARD_STYLE}>
                            <h3 style={{ margin: '0 0 10px', fontSize: '0.92rem', fontWeight: 700, color: '#f3f4f6', display: 'flex', alignItems: 'center', gap: '8px' }}>
                                <Activity size={16} color="#FFA500" />
                                <span>Recomendações do Produto ({detail.recommendations.length})</span>
                            </h3>
                            {detail.recommendations.length === 0 ? (
                                <p style={{ margin: 0, fontSize: '0.8rem', color: '#4ade80' }}>
                                    Nenhuma recomendação pendente para este produto.
                                </p>
                            ) : (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                    {detail.recommendations.map((rec) => {
                                        const sev = formatSeverity(rec.severity);
                                        const st = formatRecommendationState(rec.state);
                                        return (
                                            <div key={rec.stableKey} style={INNER_CARD_STYLE}>
                                                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '4px' }}>
                                                    <StatusBadge label={st.label} tone={st.tone} />
                                                    <StatusBadge label={sev.label} tone={sev.tone} />
                                                    <StatusBadge label={formatCategoryLabel(rec.category)} tone="neutral" />
                                                </div>
                                                <div style={{ fontSize: '0.82rem', color: '#f3f4f6', fontWeight: 600 }}>{rec.explanation}</div>
                                                <div style={{ fontSize: '0.76rem', color: '#9ca3af', marginTop: '3px' }}>{rec.qualitativeImpact}</div>
                                            </div>
                                        );
                                    })}
                                </div>
                            )}
                        </div>

                        {/* Historical Snapshots */}
                        <div style={CARD_STYLE}>
                            <h3 style={{ margin: '0 0 10px', fontSize: '0.92rem', fontWeight: 700, color: '#f3f4f6', display: 'flex', alignItems: 'center', gap: '8px' }}>
                                <History size={16} color="#FFA500" />
                                <span>Histórico de Snapshots ({detail.history.length})</span>
                            </h3>
                            {detail.history.length === 0 ? (
                                <p style={{ margin: 0, fontSize: '0.8rem', color: '#9ca3af' }}>
                                    Nenhum snapshot histórico registrado ainda.
                                </p>
                            ) : (
                                <div style={{ overflowX: 'auto' }}>
                                    <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                                        <thead>
                                            <tr>
                                                <th style={TABLE_TH_STYLE}>Capturado em</th>
                                                <th style={TABLE_TH_STYLE}>Saúde Técnica (Δ)</th>
                                                <th style={TABLE_TH_STYLE}>Confiança (Δ)</th>
                                                <th style={TABLE_TH_STYLE}>Comercial</th>
                                                <th style={TABLE_TH_STYLE}>Tendência</th>
                                                <th style={TABLE_TH_STYLE}>Versões de Fórmula</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {detail.history.map((snap) => {
                                                const tr = formatTrend(snap.trend);
                                                const hasFormulaChange = snap.formulaChanged || snap.trend === 'formula_changed';
                                                return (
                                                    <tr key={snap.id}>
                                                        <td style={TABLE_TD_STYLE}>{formatDateTime(snap.capturedAt)}</td>
                                                        <td style={TABLE_TD_STYLE}>
                                                            <strong>{snap.technicalScore !== null ? Math.round(snap.technicalScore) : '—'}</strong>{' '}
                                                            <span style={{ color: '#9ca3af', fontSize: '0.75rem' }}>
                                                                ({formatSignedDelta(snap.scoreDelta)})
                                                            </span>
                                                        </td>
                                                        <td style={TABLE_TD_STYLE}>
                                                            <strong>{snap.confidenceScore !== null ? Math.round(snap.confidenceScore) : '—'}</strong>{' '}
                                                            <span style={{ color: '#9ca3af', fontSize: '0.75rem' }}>
                                                                ({formatSignedDelta(snap.confidenceDelta)})
                                                            </span>
                                                        </td>
                                                        <td style={TABLE_TD_STYLE}>
                                                            {snap.commercialScore !== null ? Math.round(snap.commercialScore) : 'Aguardando'}
                                                            {snap.commercialScore !== null && <div style={{ color: '#9ca3af', fontSize: '0.72rem' }}>
                                                                {snap.commercialCoverage != null ? `${snap.commercialCoverage}% de cobertura` : 'Cobertura indisponível'}
                                                                {snap.commercialDelta != null ? ` · ${formatSignedDelta(snap.commercialDelta)} pts` : ' · Sem comparação direta'}
                                                            </div>}
                                                        </td>
                                                        <td style={TABLE_TD_STYLE}>
                                                            <div style={{ display: 'flex', gap: '5px', flexWrap: 'wrap' }}>
                                                                <StatusBadge label={tr.label} tone={tr.tone} />
                                                                {hasFormulaChange && (
                                                                    <StatusBadge
                                                                        label="formula_changed"
                                                                        tone="accent"
                                                                        title="A versão da fórmula mudou entre snapshots; compare deltas com cautela."
                                                                    />
                                                                )}
                                                            </div>
                                                        </td>
                                                        <td style={{ ...TABLE_TD_STYLE, fontSize: '0.72rem', color: '#9ca3af' }}>
                                                            {snap.technicalFormulaVersion} / {snap.confidenceFormulaVersion}
                                                        </td>
                                                    </tr>
                                                );
                                            })}
                                        </tbody>
                                    </table>
                                </div>
                            )}
                        </div>
                    </>
                )}
            </div>
        </div>
    );
}
