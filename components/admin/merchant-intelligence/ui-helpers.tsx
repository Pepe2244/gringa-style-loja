'use client';

import React from 'react';
import {
    AlertTriangle,
    Database,
    Inbox,
    Loader2,
    Lock,
    RefreshCw,
    ShieldOff,
} from 'lucide-react';
import type {
    DimensionScoreStatus,
    EvidenceState,
    RecommendationCategory,
    RecommendationEffort,
    RecommendationSeverity,
    RecommendationState,
    ScoreDimensionId,
    ShippingDeadlineOrigin,
    ShippingFlagSource,
    SnapshotTrend,
    TechnicalScoreStatus,
} from '@/lib/merchant-intelligence/types';

export type BadgeTone = 'ok' | 'warn' | 'error' | 'info' | 'neutral' | 'accent';

export type IntelligenceApiErrorCode =
    | 'unauthorized'
    | 'beta_disabled'
    | 'tables_missing'
    | 'invalid_input'
    | 'not_found'
    | 'internal'
    | 'network_error';

export type ApiFetchResult<T> =
    | { ok: true; data: T }
    | { ok: false; status: number; code: IntelligenceApiErrorCode; error: string };

export async function fetchIntelligenceApi<T>(
    url: string,
    init?: RequestInit
): Promise<ApiFetchResult<T>> {
    try {
        const res = await fetch(url, {
            cache: 'no-store',
            ...init,
            headers: {
                Accept: 'application/json',
                ...(init?.headers ?? {}),
            },
        });
        let payload: unknown = null;
        try {
            payload = await res.json();
        } catch {
            payload = null;
        }
        const record =
            payload && typeof payload === 'object' && !Array.isArray(payload)
                ? (payload as Record<string, unknown>)
                : null;

        if (res.ok && record && record.success === true && 'data' in record) {
            return { ok: true, data: record.data as T };
        }

        const rawCode = typeof record?.code === 'string' ? record.code : '';
        const code: IntelligenceApiErrorCode =
            rawCode === 'unauthorized' ||
            rawCode === 'beta_disabled' ||
            rawCode === 'tables_missing' ||
            rawCode === 'invalid_input' ||
            rawCode === 'not_found' ||
            rawCode === 'internal'
                ? rawCode
                : res.status === 401 || res.status === 403
                  ? 'unauthorized'
                  : res.status === 404
                    ? 'not_found'
                    : 'internal';

        const errorMessage =
            typeof record?.error === 'string' && record.error.trim()
                ? record.error
                : `Falha na requisição (HTTP ${res.status}).`;

        return { ok: false, status: res.status, code, error: errorMessage };
    } catch {
        return {
            ok: false,
            status: 0,
            code: 'network_error',
            error: 'Não foi possível conectar ao servidor. Verifique sua conexão e tente novamente.',
        };
    }
}

export const CARD_STYLE: React.CSSProperties = {
    background: '#181818',
    border: '1px solid #2b2b2b',
    borderRadius: '12px',
    padding: '16px',
};

export const INNER_CARD_STYLE: React.CSSProperties = {
    background: '#121212',
    border: '1px solid #262626',
    borderRadius: '10px',
    padding: '12px',
};

export const INPUT_STYLE: React.CSSProperties = {
    background: '#111',
    border: '1px solid #333',
    borderRadius: '8px',
    color: '#f3f4f6',
    padding: '8px 10px',
    fontSize: '0.82rem',
    outline: 'none',
};

export const TABLE_TH_STYLE: React.CSSProperties = {
    textAlign: 'left',
    padding: '10px 12px',
    fontSize: '0.74rem',
    fontWeight: 700,
    textTransform: 'uppercase',
    letterSpacing: '0.04em',
    color: '#9ca3af',
    borderBottom: '1px solid #2b2b2b',
    whiteSpace: 'nowrap',
};

export const TABLE_TD_STYLE: React.CSSProperties = {
    padding: '10px 12px',
    fontSize: '0.82rem',
    color: '#e5e7eb',
    borderBottom: '1px solid #222',
    verticalAlign: 'top',
};

function badgePalette(tone: BadgeTone): { bg: string; border: string; color: string } {
    switch (tone) {
        case 'ok':
            return {
                bg: 'rgba(74, 222, 128, 0.12)',
                border: 'rgba(74, 222, 128, 0.35)',
                color: '#4ade80',
            };
        case 'warn':
            return {
                bg: 'rgba(251, 191, 36, 0.12)',
                border: 'rgba(251, 191, 36, 0.38)',
                color: '#fbbf24',
            };
        case 'error':
            return {
                bg: 'rgba(248, 113, 113, 0.14)',
                border: 'rgba(248, 113, 113, 0.42)',
                color: '#f87171',
            };
        case 'info':
            return {
                bg: 'rgba(96, 165, 250, 0.12)',
                border: 'rgba(96, 165, 250, 0.38)',
                color: '#60a5fa',
            };
        case 'accent':
            return {
                bg: 'rgba(255, 165, 0, 0.14)',
                border: 'rgba(255, 165, 0, 0.4)',
                color: '#FFA500',
            };
        default:
            return {
                bg: '#222',
                border: '#333',
                color: '#d1d5db',
            };
    }
}

export function StatusBadge({
    label,
    tone = 'neutral',
    title,
}: {
    label: string;
    tone?: BadgeTone;
    title?: string;
}) {
    const palette = badgePalette(tone);
    return (
        <span
            title={title}
            style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px',
                padding: '3px 9px',
                borderRadius: '999px',
                fontSize: '0.73rem',
                fontWeight: 700,
                background: palette.bg,
                border: `1px solid ${palette.border}`,
                color: palette.color,
                whiteSpace: 'nowrap',
            }}
        >
            {label}
        </span>
    );
}

export function scoreTone(score: number | null, status?: string): BadgeTone {
    if (status === 'unavailable' || status === 'insufficient_data' || status === 'not_applicable') {
        return 'neutral';
    }
    if (status === 'provisional') return 'warn';
    if (score === null) return 'neutral';
    if (score >= 80) return 'ok';
    if (score >= 55) return 'warn';
    return 'error';
}

export function ScorePill({
    score,
    status,
    provisionalTechnical = false,
    unavailableLabel = 'A calcular',
    insufficientLabel = 'Aguardando dados',
}: {
    score: number | null;
    status: TechnicalScoreStatus | DimensionScoreStatus | 'insufficient_data';
    provisionalTechnical?: boolean;
    unavailableLabel?: string;
    insufficientLabel?: string;
}) {
    if (status === 'not_applicable') {
        return <StatusBadge label="Não aplicável" tone="neutral" />;
    }
    if (status === 'insufficient_data') {
        return <StatusBadge label={insufficientLabel} tone="neutral" />;
    }
    if (status === 'unavailable' || score === null) {
        return <StatusBadge label={unavailableLabel} tone="neutral" />;
    }
    const rounded = Math.round(score);
    const isProvisional = status === 'provisional' || provisionalTechnical;
    return (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
            <StatusBadge
                label={`${rounded}/100`}
                tone={isProvisional ? 'warn' : scoreTone(rounded, status)}
            />
            {isProvisional && (
                <StatusBadge
                    label="Provisório (baixa confiança)"
                    tone="warn"
                    title="Score calculado com cobertura ou confiança parcial dos dados."
                />
            )}
        </span>
    );
}

export function formatDateTime(iso: string | null | undefined): string {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString('pt-BR', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
    });
}

export function formatCurrencyBrl(value: number | null | undefined): string {
    if (value === null || value === undefined || !Number.isFinite(value)) return '—';
    return value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

export function formatPercent(value: number | null | undefined, isFraction = false): string {
    if (value === null || value === undefined || !Number.isFinite(value)) return '—';
    const pct = isFraction ? value * 100 : value;
    return `${pct.toFixed(1)}%`;
}

export function formatDimensionLabel(id: ScoreDimensionId): string {
    const map: Record<ScoreDimensionId, string> = {
        google_status: 'Status no Google',
        commercial_attributes: 'Atributos Comerciais',
        logistics: 'Logística & Frete',
        price_availability: 'Preço & Disponibilidade',
        seo_schema: 'SEO & Schema.org',
        identifiers: 'Identificadores (GTIN/MPN/Marca)',
    };
    return map[id] ?? id;
}

export function formatEvidenceState(state: EvidenceState): { label: string; tone: BadgeTone } {
    switch (state) {
        case 'confirmed':
            return { label: 'Confirmado', tone: 'ok' };
        case 'invalid':
            return { label: 'Inválido', tone: 'error' };
        case 'stale':
            return { label: 'Desatualizado', tone: 'warn' };
        case 'not_applicable':
            return { label: 'Não aplicável', tone: 'neutral' };
        default:
            return { label: 'Desconhecido', tone: 'neutral' };
    }
}

export function formatCategoryLabel(category: RecommendationCategory): string {
    const map: Record<RecommendationCategory, string> = {
        identifiers: 'Identificadores',
        logistics: 'Logística',
        pricing: 'Preço',
        stock: 'Estoque',
        commercial_attributes: 'Atributos Comerciais',
        seo: 'SEO',
        schema_org: 'Schema.org',
        merchant_center: 'Merchant Center',
        data_quality: 'Qualidade de Dados',
        commerce_readiness: 'Commerce Readiness',
    };
    return map[category] ?? category;
}

export function formatSeverity(severity: RecommendationSeverity): { label: string; tone: BadgeTone } {
    switch (severity) {
        case 'critical':
            return { label: 'Crítica', tone: 'error' };
        case 'high':
            return { label: 'Alta', tone: 'error' };
        case 'medium':
            return { label: 'Média', tone: 'warn' };
        case 'low':
            return { label: 'Baixa', tone: 'info' };
        default:
            return { label: 'Info', tone: 'neutral' };
    }
}

export function formatRecommendationState(state: RecommendationState): { label: string; tone: BadgeTone } {
    switch (state) {
        case 'open':
            return { label: 'Aberta', tone: 'warn' };
        case 'acknowledged':
            return { label: 'Reconhecida', tone: 'info' };
        case 'ignored':
            return { label: 'Ignorada', tone: 'neutral' };
        case 'resolved':
            return { label: 'Resolvida', tone: 'ok' };
    }
}

export function formatEffortLabel(effort: RecommendationEffort): string {
    const map: Record<RecommendationEffort, string> = {
        minutes: 'Minutos',
        hours: 'Horas',
        days: 'Dias',
        unknown: 'A avaliar',
    };
    return map[effort] ?? effort;
}

export function formatGoogleStatus(status: string): { label: string; tone: BadgeTone } {
    const normalized = status.toLowerCase();
    if (normalized === 'approved') return { label: 'Aprovado', tone: 'ok' };
    if (normalized === 'limited') return { label: 'Limitado', tone: 'warn' };
    if (normalized === 'pending') return { label: 'Pendente', tone: 'warn' };
    if (normalized === 'disapproved') return { label: 'Reprovado', tone: 'error' };
    if (normalized === 'not_associated' || normalized === 'missing') {
        return { label: 'Não associado', tone: 'neutral' };
    }
    return { label: status || 'Desconhecido', tone: 'neutral' };
}

export function formatReadinessStatus(
    status: 'ready' | 'warning' | 'blocked' | 'unknown'
): { label: string; tone: BadgeTone } {
    switch (status) {
        case 'ready':
            return { label: 'Pronto', tone: 'ok' };
        case 'warning':
            return { label: 'Atenção', tone: 'warn' };
        case 'blocked':
            return { label: 'Bloqueado', tone: 'error' };
        default:
            return { label: 'A calcular', tone: 'neutral' };
    }
}

export function formatRateOriginLabel(origin: ShippingFlagSource | string): string {
    const map: Record<string, string> = {
        manual_policy: 'Política manual (não é frete grátis)',
        fixed_policy: 'Política fixa',
        free_policy: 'Frete grátis explícito',
        calculated_provider: 'Calculado por transportadora',
        estimated_fallback: 'Fallback estimado',
        unknown: 'Desconhecida',
    };
    return map[origin] ?? origin;
}

export function formatDeadlineOriginLabel(origin: ShippingDeadlineOrigin | string): string {
    const map: Record<string, string> = {
        product: 'Definido no produto',
        policy: 'Política de frete',
        regional_policy: 'Política regional',
        provider: 'Transportadora',
        estimated_fallback: 'Fallback estimado',
        none: 'Não informado',
    };
    return map[origin] ?? origin;
}

export function formatTrend(trend: SnapshotTrend): { label: string; tone: BadgeTone } {
    switch (trend) {
        case 'improved':
            return { label: 'Melhorou', tone: 'ok' };
        case 'regressed':
            return { label: 'Regrediu', tone: 'error' };
        case 'formula_changed':
            return { label: 'Fórmula alterada', tone: 'accent' };
        case 'first':
            return { label: 'Primeiro registro', tone: 'info' };
        default:
            return { label: 'Estável', tone: 'neutral' };
    }
}

export function formatConfidenceComponentLabel(id: string): string {
    const map: Record<string, string> = {
        coverage: 'Cobertura',
        freshness: 'Atualidade',
        consistency: 'Consistência',
        provenance: 'Proveniência',
        validation: 'Validação',
        completeness: 'Completude',
        identifier_quality: 'Qualidade de Identificadores',
        logistics_reliability: 'Confiabilidade Logística',
    };
    return map[id] ?? id;
}

export function IntelligenceStateBanner({
    kind,
    message,
    onRetry,
}: {
    kind: 'loading' | 'beta_disabled' | 'tables_missing' | 'unauthorized' | 'error' | 'empty';
    message?: string;
    onRetry?: () => void;
}) {
    if (kind === 'loading') {
        return (
            <div
                role="status"
                aria-live="polite"
                style={{
                    ...CARD_STYLE,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '10px',
                    padding: '40px 20px',
                    color: '#9ca3af',
                }}
            >
                <Loader2 size={20} style={{ animation: 'spin 1s linear infinite', color: '#FFA500' }} />
                <span>{message || 'Carregando dados do Merchant Intelligence Center...'}</span>
            </div>
        );
    }

    const config =
        kind === 'beta_disabled'
            ? {
                  icon: <ShieldOff size={22} color="#fbbf24" />,
                  title: 'Merchant Intelligence Center (Beta) desativado',
                  description:
                      message ||
                      'Este módulo é fail-closed por padrão. Defina MERCHANT_3_BETA_ENABLED=true nas variáveis de ambiente para ativar o Beta em modo somente leitura.',
                  border: 'rgba(251, 191, 36, 0.35)',
                  bg: 'rgba(251, 191, 36, 0.06)',
              }
            : kind === 'tables_missing'
              ? {
                    icon: <Database size={22} color="#fbbf24" />,
                    title: 'Tabelas do Merchant 3.0 Beta ainda não aplicadas',
                    description:
                        message ||
                        'A migration do Merchant 3.0 Beta ainda não foi executada neste banco de dados. Aplique a migration e clique em tentar novamente.',
                    border: 'rgba(251, 191, 36, 0.35)',
                    bg: 'rgba(251, 191, 36, 0.06)',
                }
              : kind === 'unauthorized'
                ? {
                      icon: <Lock size={22} color="#f87171" />,
                      title: 'Sessão administrativa necessária',
                      description:
                          message ||
                          'Sua sessão de administrador expirou ou não está autorizada. Faça login novamente no painel.',
                      border: 'rgba(248, 113, 113, 0.4)',
                      bg: 'rgba(248, 113, 113, 0.08)',
                  }
                : kind === 'empty'
                  ? {
                        icon: <Inbox size={22} color="#9ca3af" />,
                        title: 'Nenhum registro encontrado',
                        description:
                            message || 'Ainda não há dados disponíveis para os critérios selecionados.',
                        border: '#2b2b2b',
                        bg: '#181818',
                    }
                  : {
                        icon: <AlertTriangle size={22} color="#f87171" />,
                        title: 'Não foi possível carregar os dados',
                        description: message || 'Ocorreu um erro inesperado ao consultar o servidor.',
                        border: 'rgba(248, 113, 113, 0.4)',
                        bg: 'rgba(248, 113, 113, 0.08)',
                    };

    return (
        <div
            role={kind === 'empty' ? 'status' : 'alert'}
            style={{
                background: config.bg,
                border: `1px solid ${config.border}`,
                borderRadius: '12px',
                padding: '24px 20px',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'flex-start',
                gap: '10px',
            }}
        >
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                {config.icon}
                <h3 style={{ margin: 0, fontSize: '0.98rem', fontWeight: 700, color: '#f3f4f6' }}>
                    {config.title}
                </h3>
            </div>
            <p style={{ margin: 0, fontSize: '0.85rem', color: '#d1d5db', lineHeight: 1.5 }}>
                {config.description}
            </p>
            {onRetry && (
                <button
                    type="button"
                    onClick={onRetry}
                    style={{
                        marginTop: '4px',
                        padding: '7px 14px',
                        borderRadius: '8px',
                        border: '1px solid #333',
                        background: '#222',
                        color: '#f3f4f6',
                        fontSize: '0.82rem',
                        fontWeight: 600,
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '6px',
                    }}
                >
                    <RefreshCw size={14} />
                    <span>Tentar novamente</span>
                </button>
            )}
        </div>
    );
}
