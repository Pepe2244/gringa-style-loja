'use client';

import { useCallback, useEffect, useState } from 'react';
import {
    Activity,
    AlertTriangle,
    CheckCircle2,
    CloudDownload,
    Database,
    KeyRound,
    Lock,
    RefreshCw,
    Save,
    ShieldCheck,
    XCircle,
} from 'lucide-react';
import {
    getMerchant3AlphaOverviewAction,
    runMerchant3ReadOnlySyncAction,
    saveMerchant3IntegrationAction,
    transitionMerchant3IssueStatusAction,
} from '@/app/actions/admin-data';
import type { Merchant3AlphaOverview } from '@/lib/merchant-sync-runner';

function statusBadge(
    label: string,
    tone: 'ok' | 'warn' | 'error' | 'neutral'
): React.ReactNode {
    const palette =
        tone === 'ok'
            ? {
                  bg: 'rgba(74, 222, 128, 0.12)',
                  border: 'rgba(74, 222, 128, 0.35)',
                  color: '#4ade80',
              }
            : tone === 'warn'
              ? {
                    bg: 'rgba(251, 191, 36, 0.12)',
                    border: 'rgba(251, 191, 36, 0.38)',
                    color: '#fbbf24',
                }
              : tone === 'error'
                ? {
                      bg: 'rgba(248, 113, 113, 0.14)',
                      border: 'rgba(248, 113, 113, 0.42)',
                      color: '#f87171',
                  }
                : {
                      bg: '#222',
                      border: '#333',
                      color: '#d1d5db',
                  };

    return (
        <span
            style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px',
                padding: '3px 9px',
                borderRadius: '999px',
                fontSize: '0.75rem',
                fontWeight: 700,
                background: palette.bg,
                border: `1px solid ${palette.border}`,
                color: palette.color,
            }}
        >
            {label}
        </span>
    );
}

function approvalTone(status: string): 'ok' | 'warn' | 'error' | 'neutral' {
    if (status === 'approved') return 'ok';
    if (status === 'limited' || status === 'pending') return 'warn';
    if (status === 'disapproved') return 'error';
    return 'neutral';
}

function readinessTone(status: 'ready' | 'warning' | 'blocked'): 'ok' | 'warn' | 'error' {
    if (status === 'ready') return 'ok';
    if (status === 'warning') return 'warn';
    return 'error';
}

interface ParsedObservedDestination {
    reportingContext: string;
    approvedCountries: string[];
    pendingCountries: string[];
    disapprovedCountries: string[];
}

function sanitizeDisplayCountries(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    const seen = new Set<string>();
    for (const item of value) {
        if (typeof item === 'string' && item.trim()) {
            seen.add(item.trim().toUpperCase());
        }
    }
    return Array.from(seen).sort();
}

function parseObservedDestinations(raw: unknown): ParsedObservedDestination[] {
    if (!Array.isArray(raw)) return [];
    const map = new Map<
        string,
        { approved: Set<string>; pending: Set<string>; disapproved: Set<string> }
    >();

    for (const entry of raw) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
        const rec = entry as Record<string, unknown>;
        if (typeof rec.reportingContext !== 'string' || !rec.reportingContext.trim()) continue;
        const ctx = rec.reportingContext.trim();
        let bucket = map.get(ctx);
        if (!bucket) {
            bucket = { approved: new Set(), pending: new Set(), disapproved: new Set() };
            map.set(ctx, bucket);
        }
        for (const c of sanitizeDisplayCountries(rec.approvedCountries)) bucket.approved.add(c);
        for (const c of sanitizeDisplayCountries(rec.pendingCountries)) bucket.pending.add(c);
        for (const c of sanitizeDisplayCountries(rec.disapprovedCountries)) bucket.disapproved.add(c);
    }

    return Array.from(map.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([reportingContext, bucket]) => ({
            reportingContext,
            approvedCountries: Array.from(bucket.approved).sort(),
            pendingCountries: Array.from(bucket.pending).sort(),
            disapprovedCountries: Array.from(bucket.disapproved).sort(),
        }));
}

export default function Merchant3AlphaPanel() {
    const [overview, setOverview] = useState<Merchant3AlphaOverview | null>(null);
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [syncing, setSyncing] = useState(false);
    const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

    const [enabled, setEnabled] = useState(false);
    const [merchantAccountId, setMerchantAccountId] = useState('');
    const [dataSourceId, setDataSourceId] = useState('');
    const [issueStatusFilter, setIssueStatusFilter] = useState<'all' | 'open' | 'ignored' | 'resolved'>('all');
    const [issueSourceFilter, setIssueSourceFilter] = useState<'all' | 'google_merchant_api' | 'local'>('all');
    const [transitioningIssueId, setTransitioningIssueId] = useState<string | null>(null);

    const loadOverview = useCallback(async () => {
        setLoading(true);
        try {
            const res = await getMerchant3AlphaOverviewAction();
            if (!res.success) {
                setFeedback({ type: 'error', text: res.error || 'Erro ao carregar Merchant 3.0 Alpha.' });
                return;
            }
            setOverview(res.data);
            setEnabled(res.data.integration.enabled);
            setMerchantAccountId(res.data.integration.merchantAccountId || '');
            setDataSourceId(res.data.integration.dataSourceId || '');
        } catch (error) {
            setFeedback({
                type: 'error',
                text: error instanceof Error ? error.message : 'Erro inesperado ao consultar servidor.',
            });
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        void loadOverview();
    }, [loadOverview]);

    const handleSaveConfig = async (event: React.FormEvent) => {
        event.preventDefault();
        setSaving(true);
        setFeedback(null);
        try {
            const res = await saveMerchant3IntegrationAction({
                enabled,
                merchantAccountId: merchantAccountId.trim() || null,
                dataSourceId: dataSourceId.trim() || null,
            });
            if (!res.success) {
                setFeedback({ type: 'error', text: res.error || 'Erro ao salvar configuração.' });
                return;
            }
            setFeedback({
                type: 'success',
                text: 'Configuração Merchant 3.0 Alpha salva em modo exclusivamente somente leitura.',
            });
            await loadOverview();
        } finally {
            setSaving(false);
        }
    };

    const handleSyncReadOnly = async () => {
        setSyncing(true);
        setFeedback(null);
        try {
            const res = await runMerchant3ReadOnlySyncAction();
            if (!res.success) {
                setFeedback({ type: 'error', text: res.error || 'Falha na consulta ao Google Merchant Center.' });
                return;
            }
            setFeedback({
                type:
                    res.data.status === 'succeeded' || res.data.status === 'partial'
                        ? 'success'
                        : 'error',
                text: res.data.message,
            });
            await loadOverview();
        } finally {
            setSyncing(false);
        }
    };

    const handleTransitionIssue = async (
        issueId: string,
        targetStatus: 'open' | 'ignored' | 'resolved'
    ) => {
        const reason =
            targetStatus === 'ignored'
                ? window.prompt('Motivo para ignorar este diagnóstico (opcional):', '') ?? undefined
                : undefined;
        setTransitioningIssueId(issueId);
        setFeedback(null);
        try {
            const res = await transitionMerchant3IssueStatusAction({
                issueId,
                targetStatus,
                reason,
            });
            if (!res.success) {
                setFeedback({ type: 'error', text: res.error || 'Erro ao atualizar status do diagnóstico.' });
                return;
            }
            setFeedback({
                type: 'success',
                text: `Diagnóstico atualizado para "${targetStatus}" com registro auditado.`,
            });
            await loadOverview();
        } finally {
            setTransitioningIssueId(null);
        }
    };

    if (loading && !overview) {
        return (
            <div style={{ padding: '32px', textAlign: 'center', color: '#9ca3af' }}>
                Carregando central Merchant 3.0 Alpha...
            </div>
        );
    }

    if (!overview) {
        return (
            <div
                style={{
                    background: 'rgba(248, 113, 113, 0.1)',
                    border: '1px solid rgba(248, 113, 113, 0.35)',
                    borderRadius: '10px',
                    padding: '16px',
                    color: '#fca5a5',
                }}
            >
                {feedback?.text || 'Não foi possível carregar os dados do Merchant 3.0 Alpha.'}
            </div>
        );
    }

    const { credentialsStatus, commerceReadiness, statusSummary } = overview;
    const observedContexts = Array.from(
        new Set(
            overview.productStatuses.flatMap((item) =>
                parseObservedDestinations(item.destination_statuses).map((dest) => dest.reportingContext)
            )
        )
    ).sort();

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
            {/* Alpha Safety Guardrail Banner */}
            <div
                style={{
                    background: 'rgba(255, 165, 0, 0.08)',
                    border: '1px solid rgba(255, 165, 0, 0.35)',
                    borderRadius: '12px',
                    padding: '16px',
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '12px',
                }}
            >
                <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', maxWidth: '780px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#FFA500', fontWeight: 800, flexWrap: 'wrap' }}>
                        <Lock size={17} />
                        <span>Merchant 3.0 Alpha — Modo Somente Leitura Ativo</span>
                        {statusBadge(overview.integration.syncMode, 'ok')}
                        {statusBadge(
                            overview.featureEnabled ? 'Flag: Ativa' : 'Flag: Desabilitada (Produção Segura)',
                            overview.featureEnabled ? 'ok' : 'warn'
                        )}
                    </div>
                    <p style={{ margin: 0, fontSize: '0.84rem', color: '#d1d5db', lineHeight: 1.5 }}>
                        O feed XML (<code>/api/google-feed</code>) permanece 100% preservado como fonte primária no Google Merchant Center.
                        Todas as operações externas de escrita da Merchant API (<code>insert</code>, <code>patch</code>, <code>delete</code>)
                        estão bloqueadas nesta fase.
                    </p>
                </div>

                <button
                    type="button"
                    onClick={() => void loadOverview()}
                    disabled={loading}
                    style={{
                        padding: '8px 14px',
                        borderRadius: '8px',
                        border: '1px solid #333',
                        background: '#222',
                        color: '#f3f4f6',
                        fontWeight: 600,
                        fontSize: '0.82rem',
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '6px',
                    }}
                >
                    <RefreshCw size={14} />
                    <span>Atualizar Painel</span>
                </button>
            </div>

            {/* Schema Migration Notice if not yet applied */}
            {!overview.schemaReady && overview.schemaMessage && (
                <div
                    style={{
                        background: 'rgba(251, 191, 36, 0.1)',
                        border: '1px solid rgba(251, 191, 36, 0.38)',
                        borderRadius: '10px',
                        padding: '14px 16px',
                        color: '#fde68a',
                        fontSize: '0.85rem',
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: '10px',
                    }}
                >
                    <Database size={18} style={{ flexShrink: 0, marginTop: '2px' }} />
                    <div>
                        <strong>Migração SQL pendente:</strong> {overview.schemaMessage} O diagnóstico de Commerce Readiness abaixo
                        já funciona sem alterações no banco.
                    </div>
                </div>
            )}

            {feedback && (
                <div
                    style={{
                        background: feedback.type === 'success' ? 'rgba(74, 222, 128, 0.1)' : 'rgba(248, 113, 113, 0.1)',
                        border:
                            feedback.type === 'success'
                                ? '1px solid rgba(74, 222, 128, 0.35)'
                                : '1px solid rgba(248, 113, 113, 0.38)',
                        borderRadius: '10px',
                        padding: '12px 14px',
                        color: feedback.type === 'success' ? '#86efac' : '#fca5a5',
                        fontSize: '0.85rem',
                    }}
                >
                    {feedback.text}
                </div>
            )}

            {/* Credentials Readiness & Integration Form */}
            <div
                style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
                    gap: '16px',
                }}
            >
                <div
                    style={{
                        background: '#181818',
                        border: '1px solid #2b2b2b',
                        borderRadius: '12px',
                        padding: '16px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '10px',
                    }}
                >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#FFA500', fontWeight: 700 }}>
                        <KeyRound size={17} />
                        <span>Prontidão de Credenciais (Secrets)</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.83rem' }}>
                        <span style={{ color: '#d1d5db' }}>Google Service Account (JWT RS256)</span>
                        {statusBadge(
                            credentialsStatus.googleServiceAccount.configured ? 'Configurado' : 'Pendente',
                            credentialsStatus.googleServiceAccount.configured ? 'ok' : 'warn'
                        )}
                    </div>
                    {credentialsStatus.googleServiceAccount.maskedClientEmail && (
                        <div style={{ fontSize: '0.76rem', color: '#9ca3af' }}>
                            Conta: <code>{credentialsStatus.googleServiceAccount.maskedClientEmail}</code>
                        </div>
                    )}
                    {credentialsStatus.googleServiceAccount.error && (
                        <div style={{ fontSize: '0.76rem', color: '#fca5a5' }}>
                            {credentialsStatus.googleServiceAccount.error}
                        </div>
                    )}
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.83rem' }}>
                        <span style={{ color: '#d1d5db' }}>CRON_SECRET (Agendamento)</span>
                        {statusBadge(
                            credentialsStatus.cronSecretConfigured ? 'Configurado' : 'Pendente',
                            credentialsStatus.cronSecretConfigured ? 'ok' : 'warn'
                        )}
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.83rem' }}>
                        <span style={{ color: '#d1d5db' }}>Upstash Redis (Cache OAuth por escopo)</span>
                        {statusBadge(
                            credentialsStatus.upstashRedisConfigured ? 'Ativo' : 'Fallback Memória',
                            credentialsStatus.upstashRedisConfigured ? 'ok' : 'neutral'
                        )}
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.83rem' }}>
                        <span style={{ color: '#d1d5db' }}>SuperFrete / Correios (Existente)</span>
                        {statusBadge(
                            credentialsStatus.superfreteConfigured ? 'SuperFrete OK' : 'A validar',
                            credentialsStatus.superfreteConfigured ? 'ok' : 'warn'
                        )}
                    </div>
                </div>

                <form
                    onSubmit={handleSaveConfig}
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
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#FFA500', fontWeight: 700 }}>
                            <CloudDownload size={17} />
                            <span>Conexão Google Merchant API v1</span>
                        </div>
                        <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '0.82rem', color: '#e5e7eb', cursor: 'pointer' }}>
                            <input
                                type="checkbox"
                                checked={enabled}
                                onChange={(e) => setEnabled(e.target.checked)}
                                disabled={!overview.schemaReady}
                                style={{ accentColor: '#FFA500' }}
                            />
                            <span>Ativa</span>
                        </label>
                    </div>

                    <div className="form-campo" style={{ marginBottom: 0 }}>
                        <label style={{ fontSize: '0.78rem', color: '#9ca3af' }}>Merchant Account ID (apenas dígitos)</label>
                        <input
                            type="text"
                            value={merchantAccountId}
                            onChange={(e) => setMerchantAccountId(e.target.value)}
                            placeholder="Ex: 5342198765"
                            disabled={!overview.schemaReady}
                        />
                    </div>

                    <div className="form-campo" style={{ marginBottom: 0 }}>
                        <label style={{ fontSize: '0.78rem', color: '#9ca3af' }}>Data Source ID (opcional)</label>
                        <input
                            type="text"
                            value={dataSourceId}
                            onChange={(e) => setDataSourceId(e.target.value)}
                            placeholder="Ex: 1029384756"
                            disabled={!overview.schemaReady}
                        />
                    </div>

                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                        <button
                            type="submit"
                            disabled={saving || !overview.schemaReady}
                            style={{
                                padding: '9px 14px',
                                borderRadius: '8px',
                                border: '1px solid #444',
                                background: '#262626',
                                color: '#f3f4f6',
                                fontWeight: 700,
                                fontSize: '0.82rem',
                                cursor: overview.schemaReady ? 'pointer' : 'not-allowed',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '6px',
                            }}
                        >
                            <Save size={14} />
                            <span>{saving ? 'Salvando...' : 'Salvar IDs'}</span>
                        </button>

                        <button
                            type="button"
                            onClick={handleSyncReadOnly}
                            disabled={
                                syncing ||
                                !overview.featureEnabled ||
                                !overview.schemaReady ||
                                !overview.integration.enabled ||
                                !credentialsStatus.googleServiceAccount.configured
                            }
                            style={{
                                padding: '9px 14px',
                                borderRadius: '8px',
                                border: '1px solid #FFA500',
                                background:
                                    overview.featureEnabled &&
                                    overview.schemaReady &&
                                    overview.integration.enabled &&
                                    credentialsStatus.googleServiceAccount.configured
                                        ? '#FFA500'
                                        : '#333',
                                color:
                                    overview.featureEnabled &&
                                    overview.schemaReady &&
                                    overview.integration.enabled &&
                                    credentialsStatus.googleServiceAccount.configured
                                        ? '#111'
                                        : '#888',
                                fontWeight: 800,
                                fontSize: '0.82rem',
                                cursor:
                                    overview.featureEnabled &&
                                    overview.schemaReady &&
                                    overview.integration.enabled &&
                                    credentialsStatus.googleServiceAccount.configured
                                        ? 'pointer'
                                        : 'not-allowed',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '6px',
                            }}
                        >
                            <Activity size={14} />
                            <span>{syncing ? 'Consultando API...' : 'Consultar Status Google (Leitura)'}</span>
                        </button>
                    </div>
                </form>
            </div>

            {/* 9th Pillar: Commerce Readiness */}
            <div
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
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#FFA500', fontWeight: 800 }}>
                        <ShieldCheck size={18} />
                        <span>9º Pilar — Commerce Readiness (Elegibilidade Comercial Google Shopping)</span>
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
                        {statusBadge(`Score: ${commerceReadiness.overallScore}/100`, 'neutral')}
                        {statusBadge(
                            `Listagens Gratuitas: ${commerceReadiness.freeListingsReadiness.toUpperCase()}`,
                            readinessTone(commerceReadiness.freeListingsReadiness)
                        )}
                        {statusBadge(
                            `Shopping Ads Pagos: ${commerceReadiness.shoppingAdsReadiness.toUpperCase()}`,
                            readinessTone(commerceReadiness.shoppingAdsReadiness)
                        )}
                    </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(290px, 1fr))', gap: '10px' }}>
                    {commerceReadiness.checks.map((check) => (
                        <div
                            key={check.id}
                            style={{
                                background: '#141414',
                                border: '1px solid #262626',
                                borderRadius: '10px',
                                padding: '12px',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: '6px',
                            }}
                        >
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                                <span style={{ fontWeight: 700, fontSize: '0.84rem', color: '#f3f4f6', display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                                    {check.status === 'ready' ? (
                                        <CheckCircle2 size={15} color="#4ade80" />
                                    ) : check.status === 'warning' ? (
                                        <AlertTriangle size={15} color="#fbbf24" />
                                    ) : (
                                        <XCircle size={15} color="#f87171" />
                                    )}
                                    {check.title}
                                </span>
                                {statusBadge(
                                    check.status === 'ready'
                                        ? 'OK'
                                        : check.status === 'warning'
                                          ? 'Atenção'
                                          : 'Bloqueador',
                                    readinessTone(check.status)
                                )}
                            </div>
                            <p style={{ margin: 0, fontSize: '0.78rem', color: '#9ca3af', lineHeight: 1.45 }}>
                                {check.summary}
                            </p>
                            <p style={{ margin: 0, fontSize: '0.76rem', color: '#d1d5db', lineHeight: 1.4 }}>
                                <strong>Recomendação:</strong> {check.recommendation}
                            </p>
                        </div>
                    ))}
                </div>
            </div>

            {/* Official Status Summary + Synced Products & Issues */}
            <div
                style={{
                    background: '#181818',
                    border: '1px solid #2b2b2b',
                    borderRadius: '12px',
                    padding: '16px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '14px',
                }}
            >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                    <h4 style={{ margin: 0, color: '#FFA500', fontWeight: 700 }}>
                        Status Oficial Retornado pela Merchant API ({statusSummary.totalSynced}/{statusSummary.totalLocalProducts} produto(s) verificados)
                    </h4>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                        {statusBadge(
                            overview.integration.lastSyncStatus === 'partial'
                                ? 'Última Sync: Parcial'
                                : overview.integration.lastSyncStatus === 'succeeded'
                                  ? 'Última Sync: Completa'
                                  : `Última Sync: ${overview.integration.lastSyncStatus || 'Nunca executada'}`,
                            overview.integration.lastSyncStatus === 'succeeded'
                                ? 'ok'
                                : overview.integration.lastSyncStatus === 'partial'
                                  ? 'warn'
                                  : 'neutral'
                        )}
                        {statusBadge(`Aprovados (obs.): ${statusSummary.approved}`, 'ok')}
                        {statusBadge(`Limitados: ${statusSummary.limited}`, 'warn')}
                        {statusBadge(`Pendentes: ${statusSummary.pending}`, 'neutral')}
                        {statusBadge(`Reprovados: ${statusSummary.disapproved}`, 'error')}
                        {statusBadge(`Não Verificados: ${statusSummary.unverifiedLocalProducts}`, statusSummary.unverifiedLocalProducts > 0 ? 'warn' : 'ok')}
                        {statusBadge(`Abertos: ${statusSummary.openIssues}`, statusSummary.openIssues > 0 ? 'warn' : 'ok')}
                        {statusBadge(`Ignorados: ${statusSummary.ignoredIssues}`, 'neutral')}
                        {statusBadge(`Resolvidos: ${statusSummary.resolvedIssues}`, 'ok')}
                        {statusSummary.severityAlertsCount > 0 &&
                            statusBadge(`Alertas Severidade: ${statusSummary.severityAlertsCount}`, 'error')}
                    </div>
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '16px', fontSize: '0.78rem', color: '#9ca3af' }}>
                    <span>
                        <strong>Última tentativa:</strong>{' '}
                        {overview.integration.lastAttemptAt
                            ? new Date(overview.integration.lastAttemptAt).toLocaleString('pt-BR')
                            : '—'}
                    </span>
                    <span>
                        <strong>Última sync válida:</strong>{' '}
                        {overview.integration.lastSyncAt
                            ? new Date(overview.integration.lastSyncAt).toLocaleString('pt-BR')
                            : '—'}
                    </span>
                    <span>
                        <strong>Última sync completa:</strong>{' '}
                        {overview.integration.lastCompleteSyncAt
                            ? new Date(overview.integration.lastCompleteSyncAt).toLocaleString('pt-BR')
                            : '—'}
                    </span>
                </div>

                {overview.productStatuses.length > 0 && (
                    <div
                        style={{
                            padding: '10px 12px',
                            background: 'rgba(148, 163, 184, 0.08)',
                            border: '1px solid rgba(148, 163, 184, 0.25)',
                            borderRadius: '8px',
                            fontSize: '0.78rem',
                            color: '#d1d5db',
                            lineHeight: 1.5,
                        }}
                    >
                        <strong>Destinos observados nesta leitura:</strong>{' '}
                        {observedContexts.length > 0 ? observedContexts.join(', ') : 'nenhum contexto retornado'}.{' '}
                        O <em>status consolidado</em> reflete apenas os destinos efetivamente retornados pelo Google Merchant API.
                        Destinos ausentes da resposta (por exemplo, <code>SHOPPING_ADS</code> quando não retornado) não equivalem a aprovação nem reprovação universal.
                    </div>
                )}

                {statusSummary.unverifiedLocalProducts > 0 && (
                    <div
                        style={{
                            padding: '10px 12px',
                            background: 'rgba(251, 191, 36, 0.08)',
                            border: '1px solid rgba(251, 191, 36, 0.25)',
                            borderRadius: '8px',
                            fontSize: '0.8rem',
                            color: '#fde68a',
                        }}
                    >
                        <strong>Atenção:</strong> {statusSummary.unverifiedLocalProducts} produto(s) do catálogo local ainda não possuem status oficial sincronizado pelo Google. Ausência de dados <strong>não</strong> equivale à aprovação no Merchant Center.
                    </div>
                )}

                {overview.productStatuses.length === 0 ? (
                    <div style={{ padding: '16px', color: '#9ca3af', fontSize: '0.84rem', textAlign: 'center', background: '#141414', borderRadius: '8px' }}>
                        Nenhuma consulta oficial executada ainda. Após aplicar a migração SQL e configurar a Conta de Serviço Google, clique em{' '}
                        <strong>Consultar Status Google (Leitura)</strong>.
                    </div>
                ) : (
                    <div style={{ overflowX: 'auto' }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
                            <thead>
                                <tr style={{ borderBottom: '1px solid #2b2b2b', color: '#9ca3af', textAlign: 'left' }}>
                                    <th style={{ padding: '8px' }}>Produto</th>
                                    <th style={{ padding: '8px' }}>Offer ID</th>
                                    <th style={{ padding: '8px' }}>Status Consolidado</th>
                                    <th style={{ padding: '8px' }}>Destinos Observados</th>
                                    <th style={{ padding: '8px' }}>Issues</th>
                                    <th style={{ padding: '8px' }}>Última Consulta</th>
                                </tr>
                            </thead>
                            <tbody>
                                {overview.productStatuses.map((item) => {
                                    const observedDests = parseObservedDestinations(item.destination_statuses);
                                    return (
                                        <tr key={item.produto_id} style={{ borderBottom: '1px solid #222' }}>
                                            <td style={{ padding: '8px', color: '#f3f4f6', fontWeight: 600 }}>
                                                #{item.produto_id} {item.product_name || ''}
                                            </td>
                                            <td style={{ padding: '8px', color: '#9ca3af' }}>{item.google_offer_id}</td>
                                            <td style={{ padding: '8px' }}>
                                                {statusBadge(item.approval_status, approvalTone(item.approval_status))}
                                            </td>
                                            <td style={{ padding: '8px' }}>
                                                {observedDests.length === 0 ? (
                                                    <span style={{ color: '#9ca3af', fontSize: '0.75rem' }}>
                                                        Nenhum destino reportado
                                                    </span>
                                                ) : (
                                                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
                                                        {observedDests.map((dest) => {
                                                            const parts: string[] = [];
                                                            if (dest.approvedCountries.length > 0) {
                                                                parts.push(`✓ ${dest.approvedCountries.join(',')}`);
                                                            }
                                                            if (dest.pendingCountries.length > 0) {
                                                                parts.push(`… ${dest.pendingCountries.join(',')}`);
                                                            }
                                                            if (dest.disapprovedCountries.length > 0) {
                                                                parts.push(`✗ ${dest.disapprovedCountries.join(',')}`);
                                                            }
                                                            const label =
                                                                parts.length > 0
                                                                    ? `${dest.reportingContext} · ${parts.join(' ')}`
                                                                    : `${dest.reportingContext} · sem países`;
                                                            const tone: 'ok' | 'warn' | 'error' | 'neutral' =
                                                                dest.disapprovedCountries.length > 0 &&
                                                                dest.approvedCountries.length > 0
                                                                    ? 'warn'
                                                                    : dest.disapprovedCountries.length > 0
                                                                      ? 'error'
                                                                      : dest.approvedCountries.length > 0 &&
                                                                          dest.pendingCountries.length > 0
                                                                        ? 'warn'
                                                                        : dest.approvedCountries.length > 0
                                                                          ? 'ok'
                                                                          : 'neutral';
                                                            return (
                                                                <span key={dest.reportingContext}>
                                                                    {statusBadge(label, tone)}
                                                                </span>
                                                            );
                                                        })}
                                                    </div>
                                                )}
                                            </td>
                                            <td style={{ padding: '8px', color: '#d1d5db' }}>{item.item_issues_count}</td>
                                            <td style={{ padding: '8px', color: '#9ca3af' }}>
                                                {item.last_google_sync_at
                                                    ? new Date(item.last_google_sync_at).toLocaleString('pt-BR')
                                                    : '—'}
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                )}

                {overview.issues.length > 0 && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '6px' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                            <h5 style={{ margin: 0, color: '#e5e7eb', fontSize: '0.88rem' }}>
                                Diagnósticos Registrados ({overview.issues.length} total · Google: {statusSummary.googleIssues} · Locais: {statusSummary.localIssues})
                            </h5>
                            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                                <select
                                    value={issueStatusFilter}
                                    onChange={(e) => setIssueStatusFilter(e.target.value as typeof issueStatusFilter)}
                                    style={{ background: '#141414', color: '#e5e7eb', border: '1px solid #333', borderRadius: '6px', padding: '4px 8px', fontSize: '0.78rem' }}
                                >
                                    <option value="all">Todos os status</option>
                                    <option value="open">Abertos ({statusSummary.openIssues})</option>
                                    <option value="ignored">Ignorados ({statusSummary.ignoredIssues})</option>
                                    <option value="resolved">Resolvidos ({statusSummary.resolvedIssues})</option>
                                </select>
                                <select
                                    value={issueSourceFilter}
                                    onChange={(e) => setIssueSourceFilter(e.target.value as typeof issueSourceFilter)}
                                    style={{ background: '#141414', color: '#e5e7eb', border: '1px solid #333', borderRadius: '6px', padding: '4px 8px', fontSize: '0.78rem' }}
                                >
                                    <option value="all">Todas as origens</option>
                                    <option value="google_merchant_api">Oficiais Google ({statusSummary.googleIssues})</option>
                                    <option value="local">Locais / Outras ({statusSummary.localIssues})</option>
                                </select>
                            </div>
                        </div>
                        {overview.issues
                            .filter((issue) => issueStatusFilter === 'all' || issue.status === issueStatusFilter)
                            .filter((issue) =>
                                issueSourceFilter === 'all'
                                    ? true
                                    : issueSourceFilter === 'google_merchant_api'
                                      ? issue.source === 'google_merchant_api'
                                      : issue.source !== 'google_merchant_api'
                            )
                            .slice(0, 30)
                            .map((issue) => (
                                <div
                                    key={issue.id}
                                    style={{
                                        background: '#141414',
                                        border: issue.severity_changed_while_ignored
                                            ? '1px solid rgba(248, 113, 113, 0.55)'
                                            : '1px solid #262626',
                                        borderRadius: '8px',
                                        padding: '10px 12px',
                                        fontSize: '0.8rem',
                                    }}
                                >
                                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
                                        <strong style={{ color: '#f3f4f6' }}>
                                            [{issue.scope_key}{issue.reporting_context ? ` · ${issue.reporting_context}` : ''}] {issue.title}
                                        </strong>
                                        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
                                            {statusBadge(
                                                issue.source === 'google_merchant_api' ? 'Google Oficial' : issue.source,
                                                issue.source === 'google_merchant_api' ? 'ok' : 'neutral'
                                            )}
                                            {statusBadge(
                                                `${issue.severity} / ${issue.status}`,
                                                issue.severity === 'error' ? 'error' : issue.severity === 'warning' ? 'warn' : 'neutral'
                                            )}
                                            {issue.status === 'open' && (
                                                <button
                                                    type="button"
                                                    disabled={transitioningIssueId === issue.id}
                                                    onClick={() => void handleTransitionIssue(issue.id, 'ignored')}
                                                    style={{ padding: '3px 8px', borderRadius: '6px', border: '1px solid #444', background: '#222', color: '#e5e7eb', fontSize: '0.73rem', cursor: 'pointer' }}
                                                >
                                                    Ignorar
                                                </button>
                                            )}
                                            {(issue.status === 'ignored' || issue.status === 'resolved') && (
                                                <button
                                                    type="button"
                                                    disabled={transitioningIssueId === issue.id}
                                                    onClick={() => void handleTransitionIssue(issue.id, 'open')}
                                                    style={{ padding: '3px 8px', borderRadius: '6px', border: '1px solid #FFA500', background: '#222', color: '#FFA500', fontSize: '0.73rem', cursor: 'pointer' }}
                                                >
                                                    Reabrir
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                    {issue.severity_changed_while_ignored && (
                                        <div style={{ color: '#fca5a5', marginTop: '4px', fontSize: '0.76rem' }}>
                                            Alerta administrativo: severidade alterada enquanto ignorado ({issue.previous_severity || '?'} → {issue.severity}).
                                        </div>
                                    )}
                                    {issue.ignore_reason && issue.status === 'ignored' && (
                                        <div style={{ color: '#9ca3af', marginTop: '4px', fontSize: '0.75rem' }}>
                                            Motivo ignorado: {issue.ignore_reason}
                                        </div>
                                    )}
                                    {issue.detail && (
                                        <div style={{ color: '#9ca3af', marginTop: '4px' }}>{issue.detail}</div>
                                    )}
                                    <div style={{ color: '#6b7280', marginTop: '4px', fontSize: '0.72rem' }}>
                                        Última verificação: {new Date(issue.last_seen_at).toLocaleString('pt-BR')}
                                    </div>
                                </div>
                            ))}
                    </div>
                )}
            </div>

            {/* Sync Queue & Audit Trail */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '16px' }}>
                <div style={{ background: '#181818', border: '1px solid #2b2b2b', borderRadius: '12px', padding: '16px' }}>
                    <h4 style={{ margin: '0 0 10px', color: '#FFA500', fontSize: '0.92rem' }}>
                        Últimos Jobs da Fila ({overview.recentJobs.length})
                    </h4>
                    {overview.recentJobs.length === 0 ? (
                        <div style={{ color: '#9ca3af', fontSize: '0.8rem' }}>Nenhum job executado ainda.</div>
                    ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                            {overview.recentJobs.slice(0, 8).map((job) => (
                                <div
                                    key={job.id}
                                    style={{
                                        background: '#141414',
                                        border: '1px solid #262626',
                                        borderRadius: '8px',
                                        padding: '8px 10px',
                                        fontSize: '0.78rem',
                                    }}
                                >
                                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: '6px' }}>
                                        <strong style={{ color: '#f3f4f6' }}>{job.job_type}</strong>
                                        {statusBadge(
                                            job.status,
                                            job.status === 'succeeded'
                                                ? 'ok'
                                                : job.status === 'running' || job.status === 'partial'
                                                  ? 'warn'
                                                  : 'error'
                                        )}
                                    </div>
                                    <div style={{ color: '#9ca3af', marginTop: '3px' }}>
                                        Tentativas: {job.attempts}/{job.max_attempts} ·{' '}
                                        {new Date(job.created_at).toLocaleString('pt-BR')}
                                    </div>
                                    {job.error_message && (
                                        <div style={{ color: '#fca5a5', marginTop: '3px' }}>{job.error_message}</div>
                                    )}
                                </div>
                            ))}
                        </div>
                    )}
                </div>

                <div style={{ background: '#181818', border: '1px solid #2b2b2b', borderRadius: '12px', padding: '16px' }}>
                    <h4 style={{ margin: '0 0 10px', color: '#FFA500', fontSize: '0.92rem' }}>
                        Trilha de Auditoria ({overview.recentAuditLogs.length})
                    </h4>
                    {overview.recentAuditLogs.length === 0 ? (
                        <div style={{ color: '#9ca3af', fontSize: '0.8rem' }}>Nenhum evento auditado ainda.</div>
                    ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                            {overview.recentAuditLogs.slice(0, 8).map((log) => (
                                <div
                                    key={log.id}
                                    style={{
                                        background: '#141414',
                                        border: '1px solid #262626',
                                        borderRadius: '8px',
                                        padding: '8px 10px',
                                        fontSize: '0.78rem',
                                    }}
                                >
                                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: '6px' }}>
                                        <strong style={{ color: '#f3f4f6' }}>{log.action}</strong>
                                        <span style={{ color: '#9ca3af' }}>{log.actor}</span>
                                    </div>
                                    <div style={{ color: '#9ca3af', marginTop: '3px' }}>
                                        {log.entity_type}
                                        {log.entity_id ? ` (${log.entity_id})` : ''} ·{' '}
                                        {new Date(log.created_at).toLocaleString('pt-BR')}
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}
