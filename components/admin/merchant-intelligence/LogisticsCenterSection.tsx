'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Clock, Info, MapPin, Package, RefreshCw, Search, Trash2, Truck } from 'lucide-react';
import type {
    AdminShippingQuoteView,
    LogisticsCenterView,
    ShippingQuoteInvalidationView,
} from '@/lib/merchant-intelligence/view-types';
import {
    CARD_STYLE,
    INNER_CARD_STYLE,
    IntelligenceStateBanner,
    StatusBadge,
    TABLE_TD_STYLE,
    TABLE_TH_STYLE,
    fetchIntelligenceApi,
    formatCurrencyBrl,
    formatDateTime,
    formatRateOriginLabel,
    type IntelligenceApiErrorCode,
} from './ui-helpers';

export interface LogisticsCenterSectionProps {
    onSelectProduct: (productId: number) => void;
    refreshToken: number;
}

export default function LogisticsCenterSection({
    onSelectProduct,
    refreshToken,
}: LogisticsCenterSectionProps) {
    const [data, setData] = useState<LogisticsCenterView | null>(null);
    const [loading, setLoading] = useState(true);
    const [errorState, setErrorState] = useState<{ code: IntelligenceApiErrorCode; message: string } | null>(null);

    // Controlled Shipping Quote & Cache Test state (B03)
    const [selectedProductId, setSelectedProductId] = useState<string>('');
    const [destinationPostalCode, setDestinationPostalCode] = useState<string>('01310100');
    const [provider, setProvider] = useState<'superfrete' | 'correios'>('superfrete');
    const [country, setCountry] = useState<string>('BR');
    const [quoting, setQuoting] = useState(false);
    const [invalidating, setInvalidating] = useState(false);
    const [quoteFeedback, setQuoteFeedback] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
    const [lastQuoteResult, setLastQuoteResult] = useState<AdminShippingQuoteView | null>(null);

    const load = useCallback(async () => {
        setLoading(true);
        setErrorState(null);
        const res = await fetchIntelligenceApi<LogisticsCenterView>('/api/admin/merchant-intelligence/logistics');
        if (res.ok) {
            setData(res.data);
            setSelectedProductId((prev) => {
                if (prev) return prev;
                const firstQuotable = res.data.quotableProducts?.[0];
                return firstQuotable ? String(firstQuotable.productId) : '';
            });
        } else {
            setData(null);
            setErrorState({ code: res.code, message: res.error });
        }
        setLoading(false);
    }, []);

    useEffect(() => {
        load();
    }, [load, refreshToken]);

    const handleProviderChange = (nextProvider: 'superfrete' | 'correios') => {
        setProvider(nextProvider);
        if (nextProvider === 'superfrete') {
            setCountry('BR');
        } else if (country === 'BR') {
            setCountry('US');
        }
    };

    const handleQuoteSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setQuoting(true);
        setQuoteFeedback(null);
        setLastQuoteResult(null);

        const res = await fetchIntelligenceApi<AdminShippingQuoteView>(
            '/api/admin/merchant-intelligence/logistics/quote',
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    action: 'quote',
                    productId: Number(selectedProductId),
                    destinationPostalCode: destinationPostalCode.trim(),
                    country: provider === 'superfrete' ? 'BR' : country.trim().toUpperCase(),
                    provider,
                }),
            }
        );

        setQuoting(false);
        if (res.ok) {
            setLastQuoteResult(res.data);
            setQuoteFeedback({
                tone: 'ok',
                text: res.data.isOfficialQuote
                    ? `Cotação oficial (${res.data.cacheHit ? 'cache hit' : 'nova consulta'}) via ${res.data.provider}: ${res.data.entry.options.length} opção(ões).`
                    : `Fallback estimado (${res.data.entry.source}${res.data.entry.failureKind ? ` · ${res.data.entry.failureKind}` : ''}) — não promovido a cotação oficial.`,
            });
            await load();
        } else {
            setQuoteFeedback({ tone: 'error', text: res.error });
        }
    };

    const handleInvalidateExpired = async () => {
        setInvalidating(true);
        setQuoteFeedback(null);
        const res = await fetchIntelligenceApi<ShippingQuoteInvalidationView>(
            '/api/admin/merchant-intelligence/logistics/quote',
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'invalidate', expiredOnly: true }),
            }
        );
        setInvalidating(false);
        if (res.ok) {
            setQuoteFeedback({
                tone: 'ok',
                text: `Cache limpo: ${res.data.invalidatedCount} cotação(ões) expirada(s) removida(s).`,
            });
            await load();
        } else {
            setQuoteFeedback({ tone: 'error', text: res.error });
        }
    };

    if (loading) {
        return <IntelligenceStateBanner kind="loading" message="Carregando Inteligência Logística..." />;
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
        return <IntelligenceStateBanner kind="empty" message="Nenhum dado logístico disponível." onRetry={load} />;
    }

    const { summary } = data;

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            {/* Summary KPIs */}
            <div
                style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))',
                    gap: '10px',
                }}
            >
                <div style={CARD_STYLE}>
                    <div style={{ fontSize: '0.73rem', color: '#9ca3af' }}>Sem dimensões</div>
                    <div style={{ fontSize: '1.45rem', fontWeight: 800, color: summary.missingDimensionsCount > 0 ? '#fbbf24' : '#4ade80', marginTop: '4px' }}>
                        {summary.missingDimensionsCount}
                    </div>
                </div>
                <div style={CARD_STYLE}>
                    <div style={{ fontSize: '0.73rem', color: '#9ca3af' }}>Sem peso</div>
                    <div style={{ fontSize: '1.45rem', fontWeight: 800, color: summary.missingWeightCount > 0 ? '#fbbf24' : '#4ade80', marginTop: '4px' }}>
                        {summary.missingWeightCount}
                    </div>
                </div>
                <div style={CARD_STYLE}>
                    <div style={{ fontSize: '0.73rem', color: '#9ca3af' }}>Frete manual (≠ grátis)</div>
                    <div style={{ fontSize: '1.45rem', fontWeight: 800, color: '#e5e7eb', marginTop: '4px' }}>
                        {summary.manualShippingCount}
                    </div>
                </div>
                <div style={CARD_STYLE}>
                    <div style={{ fontSize: '0.73rem', color: '#9ca3af' }}>Frete grátis explícito</div>
                    <div style={{ fontSize: '1.45rem', fontWeight: 800, color: '#4ade80', marginTop: '4px' }}>
                        {summary.freeShippingCount}
                    </div>
                </div>
                <div style={CARD_STYLE}>
                    <div style={{ fontSize: '0.73rem', color: '#9ca3af' }}>Fallbacks em uso</div>
                    <div style={{ fontSize: '1.45rem', fontWeight: 800, color: summary.fallbackInUseCount > 0 ? '#fbbf24' : '#e5e7eb', marginTop: '4px' }}>
                        {summary.fallbackInUseCount}
                    </div>
                </div>
                <div style={CARD_STYLE}>
                    <div style={{ fontSize: '0.73rem', color: '#9ca3af' }}>Cotações válidas / Falhas</div>
                    <div style={{ fontSize: '1.2rem', fontWeight: 800, color: '#e5e7eb', marginTop: '6px' }}>
                        {summary.validCachedQuotesCount}/{summary.cachedQuotesCount}{' '}
                        <span style={{ fontSize: '0.8rem', color: summary.providerFailureCount > 0 ? '#f87171' : '#4ade80' }}>
                            ({summary.providerFailureCount} falhas)
                        </span>
                    </div>
                </div>
            </div>

            {/* Provider Availability & Failures */}
            <div style={CARD_STYLE}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '10px' }}>
                    <h3 style={{ margin: 0, fontSize: '0.94rem', fontWeight: 700, color: '#f3f4f6', display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <Truck size={17} color="#FFA500" />
                        <span>Provedores de Frete &amp; Disponibilidade</span>
                    </h3>
                    <StatusBadge
                        label="Configurado ≠ comprovadamente operacional ao vivo"
                        tone="info"
                        title="Status indica configuração local e histórico de cotações; não executa chamadas externas ao vivo."
                    />
                </div>
                {summary.providerStatuses.length === 0 ? (
                    <p style={{ margin: 0, fontSize: '0.82rem', color: '#9ca3af' }}>
                        Nenhum provedor de frete registrado.
                    </p>
                ) : (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '10px' }}>
                        {summary.providerStatuses.map((p) => (
                            <div key={p.provider} style={INNER_CARD_STYLE}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginBottom: '6px' }}>
                                    <strong style={{ color: '#f3f4f6', fontSize: '0.86rem' }}>{p.provider}</strong>
                                    <StatusBadge
                                        label={
                                            p.status === 'configured'
                                                ? 'Configurado'
                                                : p.status === 'degraded'
                                                  ? 'Degradado'
                                                  : p.status === 'unconfigured'
                                                    ? 'Não configurado'
                                                    : 'Desconhecido'
                                        }
                                        tone={
                                            p.status === 'configured'
                                                ? 'info'
                                                : p.status === 'degraded'
                                                  ? 'error'
                                                  : 'neutral'
                                        }
                                    />
                                </div>
                                <p style={{ margin: 0, fontSize: '0.78rem', color: '#9ca3af', lineHeight: 1.4 }}>{p.note}</p>
                            </div>
                        ))}
                    </div>
                )}
            </div>

            {/* Regional Policies Table */}
            <div style={CARD_STYLE}>
                <h3 style={{ margin: '0 0 12px', fontSize: '0.94rem', fontWeight: 700, color: '#f3f4f6', display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <MapPin size={17} color="#FFA500" />
                    <span>Políticas Regionais de Frete ({data.policies.length})</span>
                </h3>
                {data.policies.length === 0 ? (
                    <p style={{ margin: 0, fontSize: '0.82rem', color: '#9ca3af' }}>
                        Nenhuma política regional cadastrada.
                    </p>
                ) : (
                    <div style={{ overflowX: 'auto' }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                            <thead>
                                <tr>
                                    <th style={TABLE_TH_STYLE}>Política</th>
                                    <th style={TABLE_TH_STYLE}>Label</th>
                                    <th style={TABLE_TH_STYLE}>Modo</th>
                                    <th style={TABLE_TH_STYLE}>Tarifa Padrão</th>
                                    <th style={TABLE_TH_STYLE}>Trânsito Padrão</th>
                                    <th style={TABLE_TH_STYLE}>Regras Regionais</th>
                                    <th style={TABLE_TH_STYLE}>Status</th>
                                </tr>
                            </thead>
                            <tbody>
                                {data.policies.map((pol) => (
                                    <tr key={pol.id}>
                                        <td style={{ ...TABLE_TD_STYLE, fontWeight: 600 }}>{pol.name}</td>
                                        <td style={TABLE_TD_STYLE}>
                                            <code style={{ color: '#FFA500', fontSize: '0.78rem' }}>{pol.shippingLabel}</code>
                                        </td>
                                        <td style={TABLE_TD_STYLE}>{pol.shippingMode}</td>
                                        <td style={TABLE_TD_STYLE}>{formatCurrencyBrl(pol.defaultRate)}</td>
                                        <td style={TABLE_TD_STYLE}>
                                            {pol.defaultMinTransitDays !== null || pol.defaultMaxTransitDays !== null
                                                ? `${pol.defaultMinTransitDays ?? '—'}–${pol.defaultMaxTransitDays ?? '—'} dias`
                                                : '—'}
                                        </td>
                                        <td style={TABLE_TD_STYLE}>{pol.regionalRatesCount}</td>
                                        <td style={TABLE_TD_STYLE}>
                                            <StatusBadge label={pol.active ? 'Ativa' : 'Inativa'} tone={pol.active ? 'ok' : 'neutral'} />
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>

            {/* Missing Dimensions & Missing Weight */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: '14px' }}>
                <div style={CARD_STYLE}>
                    <h3 style={{ margin: '0 0 10px', fontSize: '0.92rem', fontWeight: 700, color: '#f3f4f6', display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <Package size={16} color="#fbbf24" />
                        <span>Produtos sem Dimensões ({data.productsMissingDimensions.length})</span>
                    </h3>
                    {data.productsMissingDimensions.length === 0 ? (
                        <p style={{ margin: 0, fontSize: '0.82rem', color: '#4ade80' }}>
                            Todos os produtos possuem dimensões cadastradas.
                        </p>
                    ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', maxHeight: '260px', overflowY: 'auto' }}>
                            {data.productsMissingDimensions.map((item) => (
                                <div
                                    key={item.productId}
                                    style={{ ...INNER_CARD_STYLE, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}
                                >
                                    <div>
                                        <button
                                            type="button"
                                            onClick={() => onSelectProduct(item.productId)}
                                            style={{ background: 'none', border: 'none', color: '#FFA500', fontWeight: 700, fontSize: '0.82rem', cursor: 'pointer', padding: 0, textAlign: 'left' }}
                                        >
                                            #{item.productId} — {item.name}
                                        </button>
                                        <div style={{ fontSize: '0.73rem', color: '#9ca3af' }}>
                                            Ausentes: {item.missingFields.join(', ')}
                                        </div>
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </div>

                <div style={CARD_STYLE}>
                    <h3 style={{ margin: '0 0 10px', fontSize: '0.92rem', fontWeight: 700, color: '#f3f4f6', display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <AlertTriangle size={16} color="#fbbf24" />
                        <span>Produtos sem Peso ({data.productsMissingWeight.length})</span>
                    </h3>
                    {data.productsMissingWeight.length === 0 ? (
                        <p style={{ margin: 0, fontSize: '0.82rem', color: '#4ade80' }}>
                            Todos os produtos possuem peso cadastrado.
                        </p>
                    ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', maxHeight: '260px', overflowY: 'auto' }}>
                            {data.productsMissingWeight.map((item) => (
                                <div
                                    key={item.productId}
                                    style={{ ...INNER_CARD_STYLE, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}
                                >
                                    <div>
                                        <button
                                            type="button"
                                            onClick={() => onSelectProduct(item.productId)}
                                            style={{ background: 'none', border: 'none', color: '#FFA500', fontWeight: 700, fontSize: '0.82rem', cursor: 'pointer', padding: 0, textAlign: 'left' }}
                                        >
                                            #{item.productId} — {item.name}
                                        </button>
                                        <div style={{ fontSize: '0.73rem', color: '#9ca3af' }}>
                                            Ausentes: {item.missingFields.join(', ')}
                                        </div>
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            </div>

            {/* Manual Shipping & Fallbacks */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: '14px' }}>
                <div style={CARD_STYLE}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '10px' }}>
                        <h3 style={{ margin: 0, fontSize: '0.92rem', fontWeight: 700, color: '#f3f4f6', display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <Info size={16} color="#60a5fa" />
                            <span>Produtos com Frete Manual ({data.productsManualShipping.length})</span>
                        </h3>
                        <StatusBadge label="Manual ≠ frete grátis" tone="warn" />
                    </div>
                    {data.productsManualShipping.length === 0 ? (
                        <p style={{ margin: 0, fontSize: '0.82rem', color: '#9ca3af' }}>
                            Nenhum produto em modo de cotação manual.
                        </p>
                    ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', maxHeight: '260px', overflowY: 'auto' }}>
                            {data.productsManualShipping.map((item) => (
                                <div key={item.productId} style={INNER_CARD_STYLE}>
                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                                        <button
                                            type="button"
                                            onClick={() => onSelectProduct(item.productId)}
                                            style={{ background: 'none', border: 'none', color: '#FFA500', fontWeight: 700, fontSize: '0.82rem', cursor: 'pointer', padding: 0, textAlign: 'left' }}
                                        >
                                            #{item.productId} — {item.name}
                                        </button>
                                        <StatusBadge
                                            label={item.isFree ? 'Grátis explícito' : 'Manual (não é grátis)'}
                                            tone={item.isFree ? 'ok' : 'warn'}
                                        />
                                    </div>
                                    {item.policyLabel && (
                                        <div style={{ fontSize: '0.73rem', color: '#9ca3af', marginTop: '3px' }}>
                                            Política: {item.policyLabel}
                                        </div>
                                    )}
                                    {item.notes.length > 0 && (
                                        <div style={{ fontSize: '0.73rem', color: '#9ca3af', marginTop: '2px' }}>
                                            {item.notes.join(' · ')}
                                        </div>
                                    )}
                                </div>
                            ))}
                        </div>
                    )}
                </div>

                <div style={CARD_STYLE}>
                    <h3 style={{ margin: '0 0 10px', fontSize: '0.92rem', fontWeight: 700, color: '#f3f4f6', display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <AlertTriangle size={16} color="#FFA500" />
                        <span>Fallbacks em Uso ({data.productsWithFallback.length})</span>
                    </h3>
                    {data.productsWithFallback.length === 0 ? (
                        <p style={{ margin: 0, fontSize: '0.82rem', color: '#4ade80' }}>
                            Nenhum produto dependendo de fallback estimado.
                        </p>
                    ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', maxHeight: '260px', overflowY: 'auto' }}>
                            {data.productsWithFallback.map((item) => (
                                <div key={item.productId} style={INNER_CARD_STYLE}>
                                    <button
                                        type="button"
                                        onClick={() => onSelectProduct(item.productId)}
                                        style={{ background: 'none', border: 'none', color: '#FFA500', fontWeight: 700, fontSize: '0.82rem', cursor: 'pointer', padding: 0, textAlign: 'left' }}
                                    >
                                        #{item.productId} — {item.name}
                                    </button>
                                    <div style={{ fontSize: '0.74rem', color: '#fbbf24', marginTop: '3px' }}>
                                        Origem: {formatRateOriginLabel(item.rateOrigin)}
                                    </div>
                                    {item.notes.length > 0 && (
                                        <div style={{ fontSize: '0.73rem', color: '#9ca3af', marginTop: '2px' }}>
                                            {item.notes.join(' · ')}
                                        </div>
                                    )}
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            </div>

            {/* Quote Origins & Temporal Validity + Operational Quote / Cache Test */}
            <div style={CARD_STYLE}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '12px' }}>
                    <h3 style={{ margin: 0, fontSize: '0.94rem', fontWeight: 700, color: '#f3f4f6', display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <Search size={17} color="#FFA500" />
                        <span>Consultar / Testar Cache de Cotação</span>
                    </h3>
                    <button
                        type="button"
                        onClick={handleInvalidateExpired}
                        disabled={invalidating || quoting}
                        style={{
                            padding: '6px 12px',
                            borderRadius: '7px',
                            border: '1px solid #374151',
                            background: '#1f2937',
                            color: '#e5e7eb',
                            fontSize: '0.76rem',
                            fontWeight: 600,
                            cursor: invalidating ? 'wait' : 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '6px',
                        }}
                    >
                        <Trash2 size={13} />
                        <span>{invalidating ? 'Invalidando...' : 'Invalidar cotações expiradas'}</span>
                    </button>
                </div>

                <form
                    onSubmit={handleQuoteSubmit}
                    style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
                        gap: '10px',
                        alignItems: 'end',
                        marginBottom: '12px',
                    }}
                >
                    <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '0.74rem', color: '#9ca3af' }}>
                        <span>Produto (peso &amp; dimensões reais)</span>
                        {data.quotableProducts && data.quotableProducts.length > 0 ? (
                            <select
                                value={selectedProductId}
                                onChange={(e) => setSelectedProductId(e.target.value)}
                                required
                                style={{
                                    padding: '7px 9px',
                                    borderRadius: '7px',
                                    border: '1px solid #333',
                                    background: '#111',
                                    color: '#f3f4f6',
                                    fontSize: '0.8rem',
                                }}
                            >
                                <option value="">Selecione um produto...</option>
                                {data.quotableProducts.map((p) => (
                                    <option key={p.productId} value={p.productId}>
                                        #{p.productId} — {p.name} ({p.weightKg}kg)
                                    </option>
                                ))}
                            </select>
                        ) : (
                            <input
                                type="number"
                                min={1}
                                value={selectedProductId}
                                onChange={(e) => setSelectedProductId(e.target.value)}
                                placeholder="ID do produto"
                                required
                                style={{
                                    padding: '7px 9px',
                                    borderRadius: '7px',
                                    border: '1px solid #333',
                                    background: '#111',
                                    color: '#f3f4f6',
                                    fontSize: '0.8rem',
                                }}
                            />
                        )}
                    </label>

                    <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '0.74rem', color: '#9ca3af' }}>
                        <span>Provedor</span>
                        <select
                            value={provider}
                            onChange={(e) => handleProviderChange(e.target.value as 'superfrete' | 'correios')}
                            style={{
                                padding: '7px 9px',
                                borderRadius: '7px',
                                border: '1px solid #333',
                                background: '#111',
                                color: '#f3f4f6',
                                fontSize: '0.8rem',
                            }}
                        >
                            <option value="superfrete">SuperFrete (BR)</option>
                            <option value="correios">Correios (Internacional)</option>
                        </select>
                    </label>

                    <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '0.74rem', color: '#9ca3af' }}>
                        <span>País (ISO-2)</span>
                        <input
                            type="text"
                            maxLength={2}
                            value={provider === 'superfrete' ? 'BR' : country}
                            disabled={provider === 'superfrete'}
                            onChange={(e) => setCountry(e.target.value.toUpperCase())}
                            placeholder="BR"
                            required
                            style={{
                                padding: '7px 9px',
                                borderRadius: '7px',
                                border: '1px solid #333',
                                background: provider === 'superfrete' ? '#191919' : '#111',
                                color: '#f3f4f6',
                                fontSize: '0.8rem',
                            }}
                        />
                    </label>

                    <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '0.74rem', color: '#9ca3af' }}>
                        <span>CEP / Código Postal</span>
                        <input
                            type="text"
                            value={destinationPostalCode}
                            onChange={(e) => setDestinationPostalCode(e.target.value)}
                            placeholder="01310-100"
                            required
                            style={{
                                padding: '7px 9px',
                                borderRadius: '7px',
                                border: '1px solid #333',
                                background: '#111',
                                color: '#f3f4f6',
                                fontSize: '0.8rem',
                            }}
                        />
                    </label>

                    <button
                        type="submit"
                        disabled={quoting || !selectedProductId}
                        style={{
                            padding: '8px 14px',
                            borderRadius: '7px',
                            border: '1px solid #FFA500',
                            background: quoting ? 'rgba(255, 165, 0, 0.25)' : '#FFA500',
                            color: '#111',
                            fontWeight: 700,
                            fontSize: '0.8rem',
                            cursor: quoting ? 'wait' : 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: '6px',
                        }}
                    >
                        <RefreshCw size={14} style={quoting ? { animation: 'spin 1s linear infinite' } : undefined} />
                        <span>{quoting ? 'Consultando...' : 'Testar cotação'}</span>
                    </button>
                </form>

                {quoteFeedback && (
                    <div
                        role="status"
                        aria-live="polite"
                        style={{
                            padding: '8px 12px',
                            borderRadius: '8px',
                            fontSize: '0.79rem',
                            fontWeight: 600,
                            marginBottom: lastQuoteResult ? '10px' : '0',
                            background:
                                quoteFeedback.tone === 'ok'
                                    ? 'rgba(74, 222, 128, 0.1)'
                                    : 'rgba(248, 113, 113, 0.12)',
                            border:
                                quoteFeedback.tone === 'ok'
                                    ? '1px solid rgba(74, 222, 128, 0.35)'
                                    : '1px solid rgba(248, 113, 113, 0.4)',
                            color: quoteFeedback.tone === 'ok' ? '#4ade80' : '#f87171',
                        }}
                    >
                        {quoteFeedback.text}
                    </div>
                )}

                {lastQuoteResult && (
                    <div style={{ ...INNER_CARD_STYLE, display: 'flex', flexDirection: 'column', gap: '8px' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                            <strong style={{ fontSize: '0.82rem', color: '#f3f4f6' }}>
                                #{lastQuoteResult.productId} — {lastQuoteResult.productName}
                            </strong>
                            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                                <StatusBadge
                                    label={lastQuoteResult.cacheHit ? 'Cache hit' : 'Nova consulta'}
                                    tone={lastQuoteResult.cacheHit ? 'ok' : 'info'}
                                />
                                <StatusBadge
                                    label={lastQuoteResult.isOfficialQuote ? 'Cotação oficial' : 'Fallback estimado'}
                                    tone={lastQuoteResult.isOfficialQuote ? 'ok' : 'warn'}
                                />
                            </div>
                        </div>
                        {lastQuoteResult.entry.options.length > 0 && (
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', fontSize: '0.78rem', color: '#d1d5db' }}>
                                {lastQuoteResult.entry.options.map((opt) => (
                                    <span
                                        key={`${opt.serviceCode}-${opt.serviceName}`}
                                        style={{
                                            padding: '4px 8px',
                                            borderRadius: '6px',
                                            background: '#111',
                                            border: '1px solid #2b2b2b',
                                        }}
                                    >
                                        {opt.serviceName}: <strong>{formatCurrencyBrl(opt.priceBrl)}</strong>
                                        {opt.transitDays !== null ? ` (${opt.transitDays}d)` : ''}
                                    </span>
                                ))}
                            </div>
                        )}
                    </div>
                )}
            </div>

            {/* Quote Origins & Temporal Validity */}
            <div style={CARD_STYLE}>
                <h3 style={{ margin: '0 0 12px', fontSize: '0.94rem', fontWeight: 700, color: '#f3f4f6', display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <Clock size={17} color="#FFA500" />
                    <span>Cotações Recentes (Origem &amp; Validade Temporal)</span>
                </h3>
                {data.recentQuotes.length === 0 ? (
                    <p style={{ margin: 0, fontSize: '0.82rem', color: '#9ca3af' }}>
                        Nenhuma cotação registrada em cache até o momento.
                    </p>
                ) : (
                    <div style={{ overflowX: 'auto' }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                            <thead>
                                <tr>
                                    <th style={TABLE_TH_STYLE}>Provedor</th>
                                    <th style={TABLE_TH_STYLE}>Origem</th>
                                    <th style={TABLE_TH_STYLE}>Status</th>
                                    <th style={TABLE_TH_STYLE}>Validade</th>
                                    <th style={TABLE_TH_STYLE}>Opções</th>
                                    <th style={TABLE_TH_STYLE}>Coletada em</th>
                                    <th style={TABLE_TH_STYLE}>Expira em</th>
                                </tr>
                            </thead>
                            <tbody>
                                {data.recentQuotes.map((q) => (
                                    <tr key={q.cacheKey}>
                                        <td style={{ ...TABLE_TD_STYLE, fontWeight: 600 }}>{q.provider}</td>
                                        <td style={TABLE_TD_STYLE}>{q.source}</td>
                                        <td style={TABLE_TD_STYLE}>
                                            <StatusBadge
                                                label={q.failureKind ? `${q.status} (${q.failureKind})` : q.status}
                                                tone={q.failureKind ? 'error' : q.status === 'ok' ? 'ok' : 'neutral'}
                                            />
                                        </td>
                                        <td style={TABLE_TD_STYLE}>
                                            <StatusBadge
                                                label={q.isValid ? 'Válida' : 'Expirada'}
                                                tone={q.isValid ? 'ok' : 'warn'}
                                            />
                                        </td>
                                        <td style={TABLE_TD_STYLE}>{q.optionsCount}</td>
                                        <td style={TABLE_TD_STYLE}>{formatDateTime(q.fetchedAt)}</td>
                                        <td style={TABLE_TD_STYLE}>{formatDateTime(q.expiresAt)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>
        </div>
    );
}
