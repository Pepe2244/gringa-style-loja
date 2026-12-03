'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
    CheckCircle2,
    ChevronDown,
    ChevronUp,
    EyeOff,
    RotateCcw,
    Search,
    ShieldAlert,
} from 'lucide-react';
import type {
    RecommendationCategory,
    RecommendationSeverity,
    RecommendationState,
} from '@/lib/merchant-intelligence/types';
import type {
    RecommendationListView,
    RecommendationTransitionResult,
} from '@/lib/merchant-intelligence/view-types';
import {
    CARD_STYLE,
    INNER_CARD_STYLE,
    INPUT_STYLE,
    IntelligenceStateBanner,
    StatusBadge,
    fetchIntelligenceApi,
    formatCategoryLabel,
    formatDateTime,
    formatEffortLabel,
    formatEvidenceState,
    formatRecommendationState,
    formatSeverity,
    type IntelligenceApiErrorCode,
} from './ui-helpers';

const MIN_IGNORE_REASON_LENGTH = 10;
const MAX_IGNORE_REASON_LENGTH = 500;

const SEVERITY_ORDER: Record<RecommendationSeverity, number> = {
    critical: 5,
    high: 4,
    medium: 3,
    low: 2,
    info: 1,
};

export interface RecommendationsCenterSectionProps {
    onSelectProduct: (productId: number) => void;
    refreshToken: number;
    onRecommendationChanged?: () => void;
}

export default function RecommendationsCenterSection({
    onSelectProduct,
    refreshToken,
    onRecommendationChanged,
}: RecommendationsCenterSectionProps) {
    const [data, setData] = useState<RecommendationListView | null>(null);
    const [loading, setLoading] = useState(true);
    const [errorState, setErrorState] = useState<{ code: IntelligenceApiErrorCode; message: string } | null>(null);

    const [stateFilter, setStateFilter] = useState<'all' | RecommendationState>('all');
    const [severityFilter, setSeverityFilter] = useState<'all' | RecommendationSeverity>('all');
    const [categoryFilter, setCategoryFilter] = useState<'all' | RecommendationCategory>('all');
    const [searchQuery, setSearchQuery] = useState('');
    const [sortBy, setSortBy] = useState<'priority' | 'severity' | 'updatedAt'>('priority');

    const [expandedKey, setExpandedKey] = useState<string | null>(null);
    const [ignoringKey, setIgnoringKey] = useState<string | null>(null);
    const [ignoreReason, setIgnoreReason] = useState('');
    const [ignoreValidationError, setIgnoreValidationError] = useState<string | null>(null);
    const [busyKey, setBusyKey] = useState<string | null>(null);
    const [feedback, setFeedback] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);

    const load = useCallback(async () => {
        setLoading(true);
        setErrorState(null);
        const res = await fetchIntelligenceApi<RecommendationListView>(
            '/api/admin/merchant-intelligence/recommendations?limit=500'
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

    const handleTransition = async (stableKey: string, to: RecommendationState, reason?: string) => {
        if (to === 'ignored') {
            const trimmed = (reason ?? '').trim();
            if (trimmed.length < MIN_IGNORE_REASON_LENGTH) {
                setIgnoreValidationError(
                    `Justificativa obrigatória com pelo menos ${MIN_IGNORE_REASON_LENGTH} caracteres.`
                );
                return;
            }
            if (trimmed.length > MAX_IGNORE_REASON_LENGTH) {
                setIgnoreValidationError(
                    `Justificativa deve ter no máximo ${MAX_IGNORE_REASON_LENGTH} caracteres.`
                );
                return;
            }
        }

        setBusyKey(stableKey);
        setFeedback(null);
        setIgnoreValidationError(null);

        const res = await fetchIntelligenceApi<RecommendationTransitionResult>(
            '/api/admin/merchant-intelligence/recommendations/transition',
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    stableKey,
                    to,
                    ...(reason !== undefined && reason.trim() ? { reason: reason.trim() } : {}),
                }),
            }
        );

        setBusyKey(null);
        if (res.ok) {
            setIgnoringKey(null);
            setIgnoreReason('');
            setFeedback({
                tone: 'ok',
                text: `Recomendação atualizada para "${formatRecommendationState(res.data.recommendation.state).label}".`,
            });
            await load();
            onRecommendationChanged?.();
        } else {
            setFeedback({ tone: 'error', text: res.error });
        }
    };

    const categoriesAvailable = useMemo(() => {
        if (!data) return [];
        const set = new Set<RecommendationCategory>();
        for (const item of data.items) set.add(item.category);
        return Array.from(set).sort();
    }, [data]);

    const filteredItems = useMemo(() => {
        if (!data) return [];
        const q = searchQuery.trim().toLowerCase();

        const matches = data.items.filter((item) => {
            if (stateFilter !== 'all' && item.state !== stateFilter) return false;
            if (severityFilter !== 'all' && item.severity !== severityFilter) return false;
            if (categoryFilter !== 'all' && item.category !== categoryFilter) return false;
            if (q) {
                const hay = [
                    String(item.productId),
                    item.productName ?? '',
                    item.ruleId,
                    item.explanation,
                    item.qualitativeImpact,
                    item.source,
                ]
                    .join(' ')
                    .toLowerCase();
                if (!hay.includes(q)) return false;
            }
            return true;
        });

        return [...matches].sort((a, b) => {
            if (sortBy === 'priority') return b.priority - a.priority;
            if (sortBy === 'severity') {
                const diff = SEVERITY_ORDER[b.severity] - SEVERITY_ORDER[a.severity];
                return diff !== 0 ? diff : b.priority - a.priority;
            }
            return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
        });
    }, [data, stateFilter, severityFilter, categoryFilter, searchQuery, sortBy]);

    if (loading) {
        return <IntelligenceStateBanner kind="loading" message="Carregando Central de Recomendações..." />;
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

    if (!data) {
        return <IntelligenceStateBanner kind="empty" message="Nenhuma recomendação encontrada." onRetry={load} />;
    }

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
            {/* Mandatory safety notice */}
            <div
                role="note"
                style={{
                    background: 'rgba(96, 165, 250, 0.08)',
                    border: '1px solid rgba(96, 165, 250, 0.35)',
                    borderRadius: '10px',
                    padding: '12px 14px',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '10px',
                    color: '#dbeafe',
                    fontSize: '0.83rem',
                    fontWeight: 600,
                }}
            >
                <ShieldAlert size={18} color="#60a5fa" style={{ flexShrink: 0 }} />
                <span>Nenhuma recomendação altera automaticamente preços, estoque ou dados comerciais.</span>
            </div>

            {feedback && (
                <div
                    role="status"
                    aria-live="polite"
                    style={{
                        padding: '10px 14px',
                        borderRadius: '10px',
                        fontSize: '0.82rem',
                        fontWeight: 600,
                        background:
                            feedback.tone === 'ok' ? 'rgba(74, 222, 128, 0.1)' : 'rgba(248, 113, 113, 0.12)',
                        border:
                            feedback.tone === 'ok'
                                ? '1px solid rgba(74, 222, 128, 0.35)'
                                : '1px solid rgba(248, 113, 113, 0.4)',
                        color: feedback.tone === 'ok' ? '#4ade80' : '#f87171',
                    }}
                >
                    {feedback.text}
                </div>
            )}

            {/* State summary badges */}
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                <StatusBadge label={`Abertas: ${data.countsByState.open ?? 0}`} tone="warn" />
                <StatusBadge label={`Reconhecidas: ${data.countsByState.acknowledged ?? 0}`} tone="info" />
                <StatusBadge label={`Ignoradas: ${data.countsByState.ignored ?? 0}`} tone="neutral" />
                <StatusBadge label={`Resolvidas: ${data.countsByState.resolved ?? 0}`} tone="ok" />
            </div>

            {/* Filters */}
            <div style={{ ...CARD_STYLE, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '8px' }}>
                <div style={{ position: 'relative' }}>
                    <Search
                        size={14}
                        color="#9ca3af"
                        style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }}
                    />
                    <input
                        type="search"
                        aria-label="Buscar recomendações"
                        placeholder="Buscar produto, regra, texto..."
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        style={{ ...INPUT_STYLE, width: '100%', paddingLeft: '30px' }}
                    />
                </div>

                <select aria-label="Filtrar por estado" value={stateFilter} onChange={(e) => setStateFilter(e.target.value as 'all' | RecommendationState)} style={INPUT_STYLE}>
                    <option value="all">Estado: Todos</option>
                    <option value="open">Aberta</option>
                    <option value="acknowledged">Reconhecida</option>
                    <option value="ignored">Ignorada</option>
                    <option value="resolved">Resolvida</option>
                </select>

                <select aria-label="Filtrar por severidade" value={severityFilter} onChange={(e) => setSeverityFilter(e.target.value as 'all' | RecommendationSeverity)} style={INPUT_STYLE}>
                    <option value="all">Severidade: Todas</option>
                    <option value="critical">Crítica</option>
                    <option value="high">Alta</option>
                    <option value="medium">Média</option>
                    <option value="low">Baixa</option>
                    <option value="info">Info</option>
                </select>

                <select aria-label="Filtrar por categoria" value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value as 'all' | RecommendationCategory)} style={INPUT_STYLE}>
                    <option value="all">Categoria: Todas</option>
                    {categoriesAvailable.map((cat) => (
                        <option key={cat} value={cat}>
                            {formatCategoryLabel(cat)}
                        </option>
                    ))}
                </select>

                <select aria-label="Ordenar recomendações" value={sortBy} onChange={(e) => setSortBy(e.target.value as 'priority' | 'severity' | 'updatedAt')} style={INPUT_STYLE}>
                    <option value="priority">Ordenar: Prioridade</option>
                    <option value="severity">Ordenar: Severidade</option>
                    <option value="updatedAt">Ordenar: Data</option>
                </select>
            </div>

            {/* Recommendations list */}
            {filteredItems.length === 0 ? (
                <IntelligenceStateBanner kind="empty" message="Nenhuma recomendação corresponde aos filtros selecionados." />
            ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                    {filteredItems.map((rec) => {
                        const sev = formatSeverity(rec.severity);
                        const st = formatRecommendationState(rec.state);
                        const isExpanded = expandedKey === rec.stableKey;
                        const isIgnoring = ignoringKey === rec.stableKey;
                        const isBusy = busyKey === rec.stableKey;

                        return (
                            <div key={rec.stableKey} style={CARD_STYLE}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px', flexWrap: 'wrap' }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                                        <StatusBadge label={st.label} tone={st.tone} />
                                        <StatusBadge label={sev.label} tone={sev.tone} />
                                        <StatusBadge label={formatCategoryLabel(rec.category)} tone="neutral" />
                                        <StatusBadge label={`Prioridade ${rec.priority}`} tone="accent" />
                                        <StatusBadge label={`Esforço: ${formatEffortLabel(rec.effort)}`} tone="neutral" />
                                    </div>
                                    <button
                                        type="button"
                                        onClick={() => onSelectProduct(rec.productId)}
                                        style={{
                                            background: 'none',
                                            border: 'none',
                                            color: '#FFA500',
                                            fontWeight: 700,
                                            fontSize: '0.82rem',
                                            cursor: 'pointer',
                                            padding: 0,
                                        }}
                                    >
                                        #{rec.productId} {rec.productName ? `— ${rec.productName}` : ''}
                                    </button>
                                </div>

                                <p style={{ margin: '10px 0 6px', fontSize: '0.86rem', color: '#f3f4f6', fontWeight: 600, lineHeight: 1.45 }}>
                                    {rec.explanation}
                                </p>
                                <p style={{ margin: '0 0 8px', fontSize: '0.8rem', color: '#9ca3af', lineHeight: 1.45 }}>
                                    <strong style={{ color: '#d1d5db' }}>Impacto qualitativo:</strong> {rec.qualitativeImpact}
                                </p>

                                {rec.state === 'ignored' && rec.ignoreReason && (
                                    <div style={{ ...INNER_CARD_STYLE, marginBottom: '8px', fontSize: '0.78rem', color: '#d1d5db' }}>
                                        <strong>Justificativa ao ignorar:</strong> {rec.ignoreReason}
                                        {rec.ignoredAt && (
                                            <span style={{ color: '#9ca3af' }}> · {formatDateTime(rec.ignoredAt)}</span>
                                        )}
                                    </div>
                                )}

                                {rec.state === 'resolved' && rec.resolvedAt && (
                                    <div style={{ fontSize: '0.76rem', color: '#4ade80', marginBottom: '8px' }}>
                                        Resolvida em {formatDateTime(rec.resolvedAt)}
                                    </div>
                                )}

                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap', marginTop: '8px' }}>
                                    <div style={{ fontSize: '0.73rem', color: '#9ca3af' }}>
                                        Regra: <code>{rec.ruleId}</code> · Fonte: {rec.source} · Atualizada: {formatDateTime(rec.updatedAt)}
                                    </div>

                                    <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                                        <button
                                            type="button"
                                            onClick={() => setExpandedKey(isExpanded ? null : rec.stableKey)}
                                            style={{
                                                padding: '6px 10px',
                                                borderRadius: '7px',
                                                border: '1px solid #333',
                                                background: '#222',
                                                color: '#d1d5db',
                                                fontSize: '0.76rem',
                                                fontWeight: 600,
                                                cursor: 'pointer',
                                                display: 'inline-flex',
                                                alignItems: 'center',
                                                gap: '4px',
                                            }}
                                        >
                                            {isExpanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                                            <span>Evidências ({rec.evidence.length})</span>
                                        </button>

                                        {rec.state === 'open' && (
                                            <button
                                                type="button"
                                                disabled={isBusy}
                                                onClick={() => handleTransition(rec.stableKey, 'acknowledged')}
                                                style={{
                                                    padding: '6px 10px',
                                                    borderRadius: '7px',
                                                    border: '1px solid rgba(96, 165, 250, 0.45)',
                                                    background: 'rgba(96, 165, 250, 0.14)',
                                                    color: '#60a5fa',
                                                    fontSize: '0.76rem',
                                                    fontWeight: 700,
                                                    cursor: isBusy ? 'wait' : 'pointer',
                                                    display: 'inline-flex',
                                                    alignItems: 'center',
                                                    gap: '4px',
                                                }}
                                            >
                                                <CheckCircle2 size={13} />
                                                <span>Reconhecer</span>
                                            </button>
                                        )}

                                        {(rec.state === 'open' || rec.state === 'acknowledged') && (
                                            <button
                                                type="button"
                                                disabled={isBusy}
                                                onClick={() => {
                                                    if (isIgnoring) {
                                                        setIgnoringKey(null);
                                                        setIgnoreReason('');
                                                        setIgnoreValidationError(null);
                                                    } else {
                                                        setIgnoringKey(rec.stableKey);
                                                        setIgnoreReason('');
                                                        setIgnoreValidationError(null);
                                                    }
                                                }}
                                                style={{
                                                    padding: '6px 10px',
                                                    borderRadius: '7px',
                                                    border: '1px solid #444',
                                                    background: '#222',
                                                    color: '#e5e7eb',
                                                    fontSize: '0.76rem',
                                                    fontWeight: 600,
                                                    cursor: isBusy ? 'wait' : 'pointer',
                                                    display: 'inline-flex',
                                                    alignItems: 'center',
                                                    gap: '4px',
                                                }}
                                            >
                                                <EyeOff size={13} />
                                                <span>Ignorar</span>
                                            </button>
                                        )}

                                        {(rec.state === 'acknowledged' || rec.state === 'ignored' || rec.state === 'resolved') && (
                                            <button
                                                type="button"
                                                disabled={isBusy}
                                                onClick={() => handleTransition(rec.stableKey, 'open')}
                                                style={{
                                                    padding: '6px 10px',
                                                    borderRadius: '7px',
                                                    border: '1px solid rgba(255, 165, 0, 0.4)',
                                                    background: 'rgba(255, 165, 0, 0.1)',
                                                    color: '#FFA500',
                                                    fontSize: '0.76rem',
                                                    fontWeight: 700,
                                                    cursor: isBusy ? 'wait' : 'pointer',
                                                    display: 'inline-flex',
                                                    alignItems: 'center',
                                                    gap: '4px',
                                                }}
                                            >
                                                <RotateCcw size={13} />
                                                <span>Reabrir</span>
                                            </button>
                                        )}
                                    </div>
                                </div>

                                {/* Ignore justification form */}
                                {isIgnoring && (
                                    <div style={{ ...INNER_CARD_STYLE, marginTop: '10px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                        <label
                                            htmlFor={`ignore-reason-${rec.stableKey}`}
                                            style={{ fontSize: '0.78rem', fontWeight: 700, color: '#f3f4f6' }}
                                        >
                                            Justificativa obrigatória para ignorar (mínimo {MIN_IGNORE_REASON_LENGTH} caracteres):
                                        </label>
                                        <textarea
                                            id={`ignore-reason-${rec.stableKey}`}
                                            rows={3}
                                            maxLength={MAX_IGNORE_REASON_LENGTH}
                                            value={ignoreReason}
                                            onChange={(e) => {
                                                setIgnoreReason(e.target.value);
                                                if (ignoreValidationError) setIgnoreValidationError(null);
                                            }}
                                            placeholder="Explique por que esta recomendação deve ser ignorada..."
                                            style={{ ...INPUT_STYLE, width: '100%', resize: 'vertical', fontFamily: 'inherit' }}
                                        />
                                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                                            <span style={{ fontSize: '0.73rem', color: ignoreReason.trim().length < MIN_IGNORE_REASON_LENGTH ? '#fbbf24' : '#4ade80' }}>
                                                {ignoreReason.trim().length}/{MAX_IGNORE_REASON_LENGTH} caracteres
                                            </span>
                                            <div style={{ display: 'flex', gap: '8px' }}>
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        setIgnoringKey(null);
                                                        setIgnoreReason('');
                                                        setIgnoreValidationError(null);
                                                    }}
                                                    style={{
                                                        padding: '6px 12px',
                                                        borderRadius: '7px',
                                                        border: '1px solid #333',
                                                        background: '#1a1a1a',
                                                        color: '#d1d5db',
                                                        fontSize: '0.76rem',
                                                        cursor: 'pointer',
                                                    }}
                                                >
                                                    Cancelar
                                                </button>
                                                <button
                                                    type="button"
                                                    disabled={isBusy || ignoreReason.trim().length < MIN_IGNORE_REASON_LENGTH}
                                                    onClick={() => handleTransition(rec.stableKey, 'ignored', ignoreReason)}
                                                    style={{
                                                        padding: '6px 12px',
                                                        borderRadius: '7px',
                                                        border: '1px solid #FFA500',
                                                        background:
                                                            ignoreReason.trim().length < MIN_IGNORE_REASON_LENGTH
                                                                ? 'rgba(255, 165, 0, 0.25)'
                                                                : '#FFA500',
                                                        color: '#111',
                                                        fontSize: '0.76rem',
                                                        fontWeight: 700,
                                                        cursor:
                                                            isBusy || ignoreReason.trim().length < MIN_IGNORE_REASON_LENGTH
                                                                ? 'not-allowed'
                                                                : 'pointer',
                                                    }}
                                                >
                                                    Confirmar ignorar
                                                </button>
                                            </div>
                                        </div>
                                        {ignoreValidationError && (
                                            <div role="alert" style={{ fontSize: '0.76rem', color: '#f87171' }}>
                                                {ignoreValidationError}
                                            </div>
                                        )}
                                    </div>
                                )}

                                {/* Expandable evidence */}
                                {isExpanded && (
                                    <div style={{ ...INNER_CARD_STYLE, marginTop: '10px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                                        {rec.evidence.length === 0 ? (
                                            <span style={{ fontSize: '0.76rem', color: '#9ca3af' }}>
                                                Nenhuma evidência estruturada anexada.
                                            </span>
                                        ) : (
                                            rec.evidence.map((ev) => {
                                                const evSt = formatEvidenceState(ev.state);
                                                return (
                                                    <div
                                                        key={ev.id}
                                                        style={{
                                                            borderBottom: '1px solid #222',
                                                            paddingBottom: '6px',
                                                            fontSize: '0.77rem',
                                                            color: '#d1d5db',
                                                        }}
                                                    >
                                                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', marginBottom: '2px' }}>
                                                            <StatusBadge label={evSt.label} tone={evSt.tone} />
                                                            <span style={{ color: '#9ca3af' }}>Fonte: {ev.source}</span>
                                                            {ev.observedAt && (
                                                                <span style={{ color: '#6b7280' }}>· {formatDateTime(ev.observedAt)}</span>
                                                            )}
                                                        </div>
                                                        <div>{ev.detail}</div>
                                                    </div>
                                                );
                                            })
                                        )}
                                    </div>
                                )}
                            </div>
                        );
                    })}
                </div>
            )}
        </div>
    );
}
