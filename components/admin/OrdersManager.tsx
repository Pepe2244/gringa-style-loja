'use client';

import { useState, useEffect, useCallback } from 'react';

interface InfinitePayMetaSummary {
    confirmed_capture_method?: string | null;
    confirmed_paid_amount_cents?: number | null;
    confirmed_source?: string | null;
    confirmed_invoice_slug?: string | null;
    expected_pix_total_cents?: number | null;
    expected_card_total_cents?: number | null;
}

interface QuotedShippingSummary {
    carrier?: string | null;
    service_code?: string | null;
    service_name?: string | null;
    price_cents?: number | null;
    price_reais?: number | null;
    delivery_time_days?: number | null;
    tariff_source?: string | null;
    quoted_package?: {
        origin_cep?: string;
        weight_kg?: number;
        length_cm?: number;
        width_cm?: number;
        height_cm?: number;
        total_units?: number;
    } | null;
}

interface AdminOrderRow {
    id: number;
    created_at: string;
    codigo_pedido: string | null;
    cliente_nome: string;
    cliente_email: string | null;
    frete?: number | null;
    total: number;
    metodo_pagamento: string;
    status_pagamento: string;
    endereco_entrega?: {
        freteEscolhido?: string | null;
        frete_cotado?: QuotedShippingSummary | null;
        infinitepay_checkout?: InfinitePayMetaSummary | null;
    } | null;
}

function formatMoneyBrl(value: number): string {
    return `R$ ${Number(value || 0).toFixed(2).replace('.', ',')}`;
}

export default function OrdersManager() {
    const [orders, setOrders] = useState<AdminOrderRow[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');

    const fetchOrders = useCallback(async () => {
        setLoading(true);
        setError('');
        try {
            const response = await fetch('/api/admin/orders', {
                credentials: 'include',
                cache: 'no-store',
            });
            const data = await response.json();
            if (!response.ok) {
                throw new Error(data?.error || 'Falha ao carregar pedidos.');
            }
            setOrders(Array.isArray(data?.orders) ? data.orders : []);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Erro inesperado ao carregar pedidos.');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        fetchOrders();
    }, [fetchOrders]);

    return (
        <div style={{ color: '#fff' }}>
            <div
                style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: '16px',
                    gap: '12px',
                    flexWrap: 'wrap',
                }}
            >
                <h2 style={{ margin: 0, fontSize: '1.25rem', fontWeight: 700 }}>
                    Pedidos Recentes
                </h2>
                <button
                    type="button"
                    onClick={fetchOrders}
                    disabled={loading}
                    className="btn btn-secundario"
                    style={{ padding: '6px 14px', fontSize: '0.9rem' }}
                >
                    {loading ? 'Atualizando...' : 'Atualizar'}
                </button>
            </div>

            {error && (
                <p role="alert" style={{ color: '#f87171', marginBottom: '12px' }}>
                    {error}
                </p>
            )}

            {loading && orders.length === 0 ? (
                <p style={{ color: '#a1a1aa' }}>Carregando pedidos...</p>
            ) : orders.length === 0 ? (
                <p style={{ color: '#a1a1aa' }}>Nenhum pedido encontrado.</p>
            ) : (
                <div style={{ overflowX: 'auto', backgroundColor: '#18181b', borderRadius: '8px', border: '1px solid #333' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.9rem' }}>
                        <thead>
                            <tr style={{ borderBottom: '1px solid #333', textAlign: 'left', color: '#a1a1aa' }}>
                                <th style={{ padding: '12px' }}>Código</th>
                                <th style={{ padding: '12px' }}>Cliente</th>
                                <th style={{ padding: '12px' }}>Método</th>
                                <th style={{ padding: '12px' }}>Frete / Pacote</th>
                                <th style={{ padding: '12px' }}>Total</th>
                                <th style={{ padding: '12px' }}>Status</th>
                                <th style={{ padding: '12px' }}>Confirmação InfinitePay</th>
                            </tr>
                        </thead>
                        <tbody>
                            {orders.map((order) => {
                                const ip = order.endereco_entrega?.infinitepay_checkout;
                                const quotedShipping = order.endereco_entrega?.frete_cotado;
                                const quotedPkg = quotedShipping?.quoted_package;
                                const isPaid = order.status_pagamento === 'pago';
                                return (
                                    <tr key={order.id} style={{ borderBottom: '1px solid #27272a' }}>
                                        <td style={{ padding: '12px', fontFamily: 'monospace', fontWeight: 600 }}>
                                            {order.codigo_pedido || `#${order.id}`}
                                        </td>
                                        <td style={{ padding: '12px' }}>
                                            <div>{order.cliente_nome}</div>
                                            {order.cliente_email && (
                                                <div style={{ fontSize: '0.78rem', color: '#a1a1aa' }}>
                                                    {order.cliente_email}
                                                </div>
                                            )}
                                        </td>
                                        <td style={{ padding: '12px' }}>{order.metodo_pagamento}</td>
                                        <td style={{ padding: '12px', fontSize: '0.8rem', color: '#d4d4d8' }}>
                                            {quotedShipping ? (
                                                <div>
                                                    <div style={{ fontWeight: 600 }}>
                                                        {quotedShipping.carrier || 'Correios'} ·{' '}
                                                        {quotedShipping.service_name ||
                                                            order.endereco_entrega?.freteEscolhido ||
                                                            '—'}
                                                    </div>
                                                    <div style={{ color: '#a1a1aa' }}>
                                                        {quotedShipping.price_cents != null
                                                            ? formatMoneyBrl(quotedShipping.price_cents / 100)
                                                            : formatMoneyBrl(Number(order.frete ?? 0))}
                                                        {quotedPkg
                                                            ? ` · ${quotedPkg.length_cm}x${quotedPkg.width_cm}x${quotedPkg.height_cm}cm · ${quotedPkg.weight_kg}kg`
                                                            : ''}
                                                    </div>
                                                </div>
                                            ) : order.endereco_entrega?.freteEscolhido ? (
                                                <span>
                                                    {order.endereco_entrega.freteEscolhido} ·{' '}
                                                    {formatMoneyBrl(Number(order.frete ?? 0))}
                                                </span>
                                            ) : (
                                                <span style={{ color: '#71717a' }}>—</span>
                                            )}
                                        </td>
                                        <td style={{ padding: '12px', fontWeight: 600 }}>
                                            {formatMoneyBrl(order.total)}
                                        </td>
                                        <td style={{ padding: '12px' }}>
                                            <span
                                                style={{
                                                    display: 'inline-block',
                                                    padding: '3px 10px',
                                                    borderRadius: '9999px',
                                                    fontSize: '0.78rem',
                                                    fontWeight: 700,
                                                    backgroundColor: isPaid
                                                        ? 'rgba(34, 197, 94, 0.2)'
                                                        : 'rgba(234, 179, 8, 0.2)',
                                                    color: isPaid ? '#4ade80' : '#facc15',
                                                    border: `1px solid ${isPaid ? '#22c55e' : '#eab308'}`,
                                                }}
                                            >
                                                {order.status_pagamento}
                                            </span>
                                        </td>
                                        <td style={{ padding: '12px', fontSize: '0.82rem', color: '#d4d4d8' }}>
                                            {ip?.confirmed_capture_method ? (
                                                <div>
                                                    <span>
                                                        {ip.confirmed_capture_method} ·{' '}
                                                        {ip.confirmed_paid_amount_cents != null
                                                            ? formatMoneyBrl(ip.confirmed_paid_amount_cents / 100)
                                                            : '—'}
                                                    </span>
                                                    {ip.confirmed_source && (
                                                        <span style={{ color: '#a1a1aa' }}>
                                                            {' '}
                                                            ({ip.confirmed_source})
                                                        </span>
                                                    )}
                                                </div>
                                            ) : ip?.expected_pix_total_cents != null ? (
                                                <span style={{ color: '#a1a1aa' }}>
                                                    Pix esperado: {formatMoneyBrl(ip.expected_pix_total_cents / 100)}
                                                </span>
                                            ) : (
                                                <span style={{ color: '#71717a' }}>—</span>
                                            )}
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    );
}
