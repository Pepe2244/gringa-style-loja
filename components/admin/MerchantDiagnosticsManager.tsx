'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Image from 'next/image';
import {
    AlertCircle,
    AlertTriangle,
    BarChart3,
    CheckCircle2,
    ChevronDown,
    CloudDownload,
    ExternalLink,
    Info,
    Loader2,
    MapPin,
    Package,
    RefreshCw,
    Save,
    Search,
    ShieldAlert,
    SlidersHorizontal,
    Truck,
    Wrench,
    XCircle,
} from 'lucide-react';
import {
    bulkUpdateProductLogistics,
    getMerchantDiagnosticsData,
    saveShippingPolicy,
    type MerchantSchemaStatus,
} from '@/app/actions/admin-data';
import {
    BRAZIL_SHIPPING_REGIONS,
    MERCHANT_LOGISTICS_GROUPS,
    MERCHANT_SHIPPING_MODES,
    type MerchantCatalogDiagnostic,
    type MerchantProductDiagnostic,
    type MerchantProductStatus,
    type MerchantShippingMode,
    type ShippingPolicyRecord,
} from '@/lib/merchant';
import type { MerchantFeedDiffReport } from '@/lib/merchant-diff';
import { getProxiedImageUrl } from '@/utils/imageUrl';
import Merchant3AlphaPanel from '@/components/admin/Merchant3AlphaPanel';
import MerchantIntelligenceCenter from '@/components/admin/merchant-intelligence/MerchantIntelligenceCenter';

type FilterStatus = 'all' | MerchantProductStatus;
type DiagnosticsView = 'diagnostico' | 'logistica' | 'merchant3' | 'intelligence';
type BulkLogisticsFilter =
    | 'all'
    | 'pending_logistics'
    | 'missing_label'
    | 'missing_weight'
    | 'missing_dimensions';

export interface MerchantDiagnosticsManagerProps {
    onEditProduct?: (productId: number) => void;
}

const SHIPPING_MODE_LABELS: Record<MerchantShippingMode, string> = {
    manual: 'Cotação manual',
    fixed: 'Frete fixo',
    free: 'Frete grátis',
    calculated: 'Cálculo automático',
};

const LOGISTICS_GROUP_LIST = Object.values(MERCHANT_LOGISTICS_GROUPS);

function logisticsBadgeStyle(tone: 'ok' | 'warn' | 'error' | 'neutral'): React.CSSProperties {
    if (tone === 'ok') {
        return {
            fontSize: '0.72rem',
            fontWeight: 600,
            padding: '2px 7px',
            borderRadius: '5px',
            background: 'rgba(74, 222, 128, 0.1)',
            border: '1px solid rgba(74, 222, 128, 0.3)',
            color: '#4ade80',
        };
    }
    if (tone === 'warn') {
        return {
            fontSize: '0.72rem',
            fontWeight: 600,
            padding: '2px 7px',
            borderRadius: '5px',
            background: 'rgba(251, 191, 36, 0.1)',
            border: '1px solid rgba(251, 191, 36, 0.35)',
            color: '#fbbf24',
        };
    }
    if (tone === 'error') {
        return {
            fontSize: '0.72rem',
            fontWeight: 600,
            padding: '2px 7px',
            borderRadius: '5px',
            background: 'rgba(248, 113, 113, 0.12)',
            border: '1px solid rgba(248, 113, 113, 0.4)',
            color: '#f87171',
        };
    }
    return {
        fontSize: '0.72rem',
        fontWeight: 600,
        padding: '2px 7px',
        borderRadius: '5px',
        background: '#222',
        border: '1px solid #333',
        color: '#d1d5db',
    };
}

function renderLogisticsBadges(item: MerchantProductDiagnostic) {
    const { resolved } = item;
    const hasWeight = resolved.shippingWeightKg !== null;
    const hasDims = resolved.hasDimensions;
    const hasLabel = Boolean(resolved.shippingLabel);

    return (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '8px' }}>
            <span style={logisticsBadgeStyle(hasWeight ? 'ok' : 'warn')}>
                {hasWeight ? `Peso: ${resolved.shippingWeightKg!.toFixed(3)} kg` : 'Peso pendente'}
            </span>
            <span style={logisticsBadgeStyle(hasDims ? 'ok' : 'warn')}>
                {hasDims
                    ? `Dim.: ${resolved.shippingLengthCm}×${resolved.shippingWidthCm}×${resolved.shippingHeightCm} cm`
                    : 'Dimensões pendentes'}
            </span>
            <span style={logisticsBadgeStyle(hasLabel ? 'ok' : 'warn')}>
                {hasLabel ? `Grupo: ${resolved.shippingLabel}` : 'Sem shipping_label'}
            </span>
            <span style={logisticsBadgeStyle(resolved.invalidHandlingTime ? 'error' : 'neutral')}>
                Preparo: {resolved.minHandlingTime}–{resolved.maxHandlingTime} d
            </span>
            <span
                style={logisticsBadgeStyle(
                    resolved.invalidShippingRate
                        ? 'error'
                        : resolved.shippingMode === 'free' || resolved.shippingMode === 'fixed'
                          ? 'ok'
                          : 'neutral'
                )}
            >
                Frete: {SHIPPING_MODE_LABELS[resolved.shippingMode]}
                {resolved.shippingMode === 'fixed' && resolved.shippingRate !== null
                    ? ` (R$ ${resolved.shippingRate.toFixed(2)})`
                    : ''}
            </span>
        </div>
    );
}

function parseOptionalInputNumber(raw: string, integerOnly = false): number | null {
    const trimmed = raw.trim().replace(',', '.');
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) return null;
    return integerOnly ? Math.trunc(parsed) : parsed;
}

interface PolicyRegionDraft {
    region: string;
    rate: string;
    min_transit_time: string;
    max_transit_time: string;
    notes: string;
}

function buildPolicyRegionDrafts(policy: ShippingPolicyRecord): PolicyRegionDraft[] {
    const existingByRegion = new Map(
        (policy.regional_rates ?? []).map((entry) => [entry.region, entry])
    );
    return BRAZIL_SHIPPING_REGIONS.map((region) => {
        const found = existingByRegion.get(region);
        return {
            region,
            rate: found?.rate != null ? String(found.rate) : '',
            min_transit_time: found?.min_transit_time != null ? String(found.min_transit_time) : '',
            max_transit_time: found?.max_transit_time != null ? String(found.max_transit_time) : '',
            notes: found?.notes ?? '',
        };
    });
}

function ShippingPolicyEditorCard({
    policy,
    onSaved,
}: {
    policy: ShippingPolicyRecord;
    onSaved: () => Promise<void>;
}) {
    const [name, setName] = useState(policy.name);
    const [shippingMode, setShippingMode] = useState<MerchantShippingMode>(policy.shipping_mode);
    const [defaultRate, setDefaultRate] = useState(
        policy.default_rate != null ? String(policy.default_rate) : ''
    );
    const [defaultMinTransit, setDefaultMinTransit] = useState(
        policy.default_min_transit_time != null ? String(policy.default_min_transit_time) : ''
    );
    const [defaultMaxTransit, setDefaultMaxTransit] = useState(
        policy.default_max_transit_time != null ? String(policy.default_max_transit_time) : ''
    );
    const [notes, setNotes] = useState(policy.notes ?? '');
    const [active, setActive] = useState(policy.active !== false);
    const [regions, setRegions] = useState<PolicyRegionDraft[]>(() => buildPolicyRegionDrafts(policy));
    const [saving, setSaving] = useState(false);
    const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

    useEffect(() => {
        setName(policy.name);
        setShippingMode(policy.shipping_mode);
        setDefaultRate(policy.default_rate != null ? String(policy.default_rate) : '');
        setDefaultMinTransit(
            policy.default_min_transit_time != null ? String(policy.default_min_transit_time) : ''
        );
        setDefaultMaxTransit(
            policy.default_max_transit_time != null ? String(policy.default_max_transit_time) : ''
        );
        setNotes(policy.notes ?? '');
        setActive(policy.active !== false);
        setRegions(buildPolicyRegionDrafts(policy));
    }, [policy]);

    const updateRegion = (regionName: string, patch: Partial<PolicyRegionDraft>) => {
        setRegions((prev) =>
            prev.map((row) => (row.region === regionName ? { ...row, ...patch } : row))
        );
    };

    const handleSavePolicy = async () => {
        setSaving(true);
        setFeedback(null);
        try {
            const payload = {
                name: name.trim(),
                shipping_label: policy.shipping_label,
                shipping_mode: shippingMode,
                default_rate: parseOptionalInputNumber(defaultRate, false),
                default_min_transit_time: parseOptionalInputNumber(defaultMinTransit, true),
                default_max_transit_time: parseOptionalInputNumber(defaultMaxTransit, true),
                notes: notes.trim() || null,
                active,
                regional_rates: regions.map((r) => ({
                    region: r.region,
                    rate: parseOptionalInputNumber(r.rate, false),
                    min_transit_time: parseOptionalInputNumber(r.min_transit_time, true),
                    max_transit_time: parseOptionalInputNumber(r.max_transit_time, true),
                    notes: r.notes.trim() || null,
                })),
            };

            const res = await saveShippingPolicy(payload, policy.id);
            if (!res.success) {
                throw new Error(res.error || 'Falha ao salvar política.');
            }
            setFeedback({ type: 'ok', text: 'Política regional salva com sucesso!' });
            await onSaved();
        } catch (err: any) {
            setFeedback({ type: 'err', text: err?.message || 'Erro ao salvar política.' });
        } finally {
            setSaving(false);
        }
    };

    return (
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
            <div
                style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: '10px',
                }}
            >
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                    <MapPin size={16} color="#FFA500" />
                    <strong style={{ color: '#f3f4f6', fontSize: '1rem' }}>{policy.name}</strong>
                    <code
                        style={{
                            fontSize: '0.76rem',
                            color: '#FFA500',
                            background: 'rgba(255, 165, 0, 0.1)',
                            border: '1px solid rgba(255, 165, 0, 0.3)',
                            padding: '2px 8px',
                            borderRadius: '6px',
                        }}
                    >
                        {policy.shipping_label}
                    </code>
                    <label
                        style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '6px',
                            fontSize: '0.78rem',
                            color: active ? '#4ade80' : '#9ca3af',
                            cursor: 'pointer',
                        }}
                    >
                        <input
                            type="checkbox"
                            checked={active}
                            onChange={(e) => setActive(e.target.checked)}
                            style={{ accentColor: '#FFA500', cursor: 'pointer' }}
                        />
                        <span>{active ? 'Ativa' : 'Inativa'}</span>
                    </label>
                </div>

                <button
                    type="button"
                    onClick={handleSavePolicy}
                    disabled={saving}
                    className="btn"
                    style={{
                        padding: '7px 14px',
                        fontSize: '0.82rem',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '6px',
                    }}
                >
                    {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
                    <span>{saving ? 'Salvando...' : 'Salvar política'}</span>
                </button>
            </div>

            {feedback && (
                <div
                    style={{
                        padding: '8px 12px',
                        borderRadius: '8px',
                        fontSize: '0.82rem',
                        background:
                            feedback.type === 'ok'
                                ? 'rgba(74, 222, 128, 0.1)'
                                : 'rgba(248, 113, 113, 0.12)',
                        border:
                            feedback.type === 'ok'
                                ? '1px solid rgba(74, 222, 128, 0.35)'
                                : '1px solid rgba(248, 113, 113, 0.45)',
                        color: feedback.type === 'ok' ? '#4ade80' : '#f87171',
                    }}
                >
                    {feedback.text}
                </div>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: '10px' }}>
                <div className="form-campo" style={{ marginBottom: 0 }}>
                    <label style={{ fontSize: '0.78rem', color: '#9ca3af' }}>Nome exibido</label>
                    <input
                        type="text"
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                    />
                </div>
                <div className="form-campo" style={{ marginBottom: 0 }}>
                    <label style={{ fontSize: '0.78rem', color: '#9ca3af' }}>Modalidade padrão</label>
                    <select
                        value={shippingMode}
                        onChange={(e) => setShippingMode(e.target.value as MerchantShippingMode)}
                    >
                        {MERCHANT_SHIPPING_MODES.map((m) => (
                            <option key={m} value={m}>
                                {SHIPPING_MODE_LABELS[m]}
                            </option>
                        ))}
                    </select>
                </div>
                <div className="form-campo" style={{ marginBottom: 0 }}>
                    <label style={{ fontSize: '0.78rem', color: '#9ca3af' }}>
                        Tarifa padrão (R$){shippingMode === 'fixed' ? ' *' : ''}
                    </label>
                    <input
                        type="number"
                        min={0}
                        step="0.01"
                        value={defaultRate}
                        onChange={(e) => setDefaultRate(e.target.value)}
                        placeholder="A cotar"
                    />
                </div>
                <div className="form-campo" style={{ marginBottom: 0 }}>
                    <label style={{ fontSize: '0.78rem', color: '#9ca3af' }}>Trânsito mín. padrão (d)</label>
                    <input
                        type="number"
                        min={0}
                        max={365}
                        step={1}
                        value={defaultMinTransit}
                        onChange={(e) => setDefaultMinTransit(e.target.value)}
                        placeholder="A cotar"
                    />
                </div>
                <div className="form-campo" style={{ marginBottom: 0 }}>
                    <label style={{ fontSize: '0.78rem', color: '#9ca3af' }}>Trânsito máx. padrão (d)</label>
                    <input
                        type="number"
                        min={0}
                        max={365}
                        step={1}
                        value={defaultMaxTransit}
                        onChange={(e) => setDefaultMaxTransit(e.target.value)}
                        placeholder="A cotar"
                    />
                </div>
            </div>

            <div className="form-campo" style={{ marginBottom: 0 }}>
                <label style={{ fontSize: '0.78rem', color: '#9ca3af' }}>Observações da política</label>
                <input
                    type="text"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Ex: Tarifas e prazos a cotar por região"
                />
            </div>

            <div
                style={{
                    borderTop: '1px solid #262626',
                    paddingTop: '10px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '8px',
                }}
            >
                <div style={{ fontSize: '0.8rem', fontWeight: 700, color: '#FFA500' }}>
                    Tarifas e prazos por região (deixe em branco para manter &quot;A cotar&quot;)
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(290px, 1fr))', gap: '8px' }}>
                    {regions.map((reg) => (
                        <div
                            key={reg.region}
                            style={{
                                background: '#121212',
                                border: '1px solid #262626',
                                borderRadius: '8px',
                                padding: '10px',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: '6px',
                            }}
                        >
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                <strong style={{ fontSize: '0.82rem', color: '#f3f4f6' }}>{reg.region}</strong>
                                <span style={{ fontSize: '0.72rem', color: reg.rate ? '#4ade80' : '#9ca3af' }}>
                                    {reg.rate ? `R$ ${Number(reg.rate.replace(',', '.')).toFixed(2)}` : 'A cotar'}
                                </span>
                            </div>
                            <div style={{ display: 'grid', gridTemplateColumns: '1fr 0.8fr 0.8fr', gap: '6px' }}>
                                <input
                                    type="number"
                                    min={0}
                                    step="0.01"
                                    value={reg.rate}
                                    onChange={(e) => updateRegion(reg.region, { rate: e.target.value })}
                                    placeholder="R$ (A cotar)"
                                    aria-label={`Tarifa ${reg.region}`}
                                    style={{ fontSize: '0.78rem', padding: '6px 8px' }}
                                />
                                <input
                                    type="number"
                                    min={0}
                                    max={365}
                                    step={1}
                                    value={reg.min_transit_time}
                                    onChange={(e) => updateRegion(reg.region, { min_transit_time: e.target.value })}
                                    placeholder="Mín (d)"
                                    aria-label={`Trânsito mínimo ${reg.region}`}
                                    style={{ fontSize: '0.78rem', padding: '6px 8px' }}
                                />
                                <input
                                    type="number"
                                    min={0}
                                    max={365}
                                    step={1}
                                    value={reg.max_transit_time}
                                    onChange={(e) => updateRegion(reg.region, { max_transit_time: e.target.value })}
                                    placeholder="Máx (d)"
                                    aria-label={`Trânsito máximo ${reg.region}`}
                                    style={{ fontSize: '0.78rem', padding: '6px 8px' }}
                                />
                            </div>
                            <input
                                type="text"
                                value={reg.notes}
                                onChange={(e) => updateRegion(reg.region, { notes: e.target.value })}
                                placeholder="Obs: A cotar"
                                aria-label={`Observações ${reg.region}`}
                                style={{ fontSize: '0.76rem', padding: '5px 8px' }}
                            />
                        </div>
                    ))}
                </div>
            </div>
        </div>
    );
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
    const [shippingPolicies, setShippingPolicies] = useState<ShippingPolicyRecord[]>([]);
    const [loading, setLoading] = useState(true);
    const [refreshing, setRefreshing] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [activeView, setActiveView] = useState<DiagnosticsView>('diagnostico');
    const [filterStatus, setFilterStatus] = useState<FilterStatus>('all');
    const [searchQuery, setSearchQuery] = useState('');

    // Bulk Logistics Editor state
    const [selectedIds, setSelectedIds] = useState<number[]>([]);
    const [bulkFilter, setBulkFilter] = useState<BulkLogisticsFilter>('all');
    const [bulkSearch, setBulkSearch] = useState('');
    const [bulkShippingMode, setBulkShippingMode] = useState<string>('');
    const [bulkShippingRate, setBulkShippingRate] = useState<string>('');
    const [bulkShippingLabelChoice, setBulkShippingLabelChoice] = useState<string>('');
    const [bulkShippingLabelCustom, setBulkShippingLabelCustom] = useState<string>('');
    const [bulkPolicyId, setBulkPolicyId] = useState<string>('');
    const [bulkMinHandling, setBulkMinHandling] = useState<string>('');
    const [bulkMaxHandling, setBulkMaxHandling] = useState<string>('');
    const [bulkMinTransit, setBulkMinTransit] = useState<string>('');
    const [bulkMaxTransit, setBulkMaxTransit] = useState<string>('');
    const [bulkSaving, setBulkSaving] = useState(false);
    const [bulkFeedback, setBulkFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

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
            setShippingPolicies(result.data.shippingPolicies || []);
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

    const bulkFilteredItems = useMemo(() => {
        if (!diagnostic) return [];
        const q = bulkSearch.trim().toLowerCase();
        return diagnostic.items.filter((item) => {
            const { resolved } = item;
            if (bulkFilter === 'pending_logistics') {
                const pending =
                    resolved.shippingWeightKg === null ||
                    !resolved.hasDimensions ||
                    !resolved.shippingLabel;
                if (!pending) return false;
            } else if (bulkFilter === 'missing_label' && resolved.shippingLabel) {
                return false;
            } else if (bulkFilter === 'missing_weight' && resolved.shippingWeightKg !== null) {
                return false;
            } else if (bulkFilter === 'missing_dimensions' && resolved.hasDimensions) {
                return false;
            }

            if (!q) return true;
            const haystacks = [
                item.id,
                item.title,
                resolved.shippingLabel ?? '',
                resolved.brand ?? '',
            ];
            return haystacks.some((val) => val.toLowerCase().includes(q));
        });
    }, [diagnostic, bulkFilter, bulkSearch]);

    const toggleSelectedId = (numericId: number) => {
        setSelectedIds((prev) =>
            prev.includes(numericId) ? prev.filter((id) => id !== numericId) : [...prev, numericId]
        );
    };

    const handleSelectAllVisible = () => {
        const visibleIds = bulkFilteredItems.map((item) => item.numericId).slice(0, 100);
        setSelectedIds((prev) => Array.from(new Set([...prev, ...visibleIds])).slice(0, 100));
    };

    const handleBulkApply = async () => {
        if (selectedIds.length === 0) {
            setBulkFeedback({ type: 'err', text: 'Selecione ao menos um produto.' });
            return;
        }
        setBulkSaving(true);
        setBulkFeedback(null);

        try {
            const payload: Record<string, unknown> = {
                productIds: selectedIds,
            };

            if (bulkShippingMode) {
                payload.shipping_mode = bulkShippingMode;
                if (bulkShippingMode === 'fixed') {
                    payload.shipping_rate = parseOptionalInputNumber(bulkShippingRate, false);
                } else {
                    payload.shipping_rate = null;
                }
            }

            if (bulkShippingLabelChoice === '__clear__') {
                payload.shipping_label = null;
            } else if (bulkShippingLabelChoice === '__custom__') {
                payload.shipping_label = bulkShippingLabelCustom.trim() || null;
            } else if (bulkShippingLabelChoice) {
                payload.shipping_label = bulkShippingLabelChoice;
            }

            if (bulkPolicyId === '__clear__') {
                payload.shipping_policy_id = null;
            } else if (bulkPolicyId) {
                payload.shipping_policy_id = bulkPolicyId;
            }

            if (bulkMinHandling.trim()) {
                payload.min_handling_time = parseOptionalInputNumber(bulkMinHandling, true);
            }
            if (bulkMaxHandling.trim()) {
                payload.max_handling_time = parseOptionalInputNumber(bulkMaxHandling, true);
            }
            if (bulkMinTransit.trim()) {
                payload.min_transit_time = parseOptionalInputNumber(bulkMinTransit, true);
            }
            if (bulkMaxTransit.trim()) {
                payload.max_transit_time = parseOptionalInputNumber(bulkMaxTransit, true);
            }

            const res = await bulkUpdateProductLogistics(payload);
            if (!res.success) {
                throw new Error(res.error || 'Falha ao atualizar logística em massa.');
            }

            setBulkFeedback({
                type: 'ok',
                text: `Logística atualizada em ${res.data.updatedCount} produto(s) com sucesso!`,
            });
            setSelectedIds([]);
            await loadDiagnostics(true);
        } catch (err: any) {
            setBulkFeedback({
                type: 'err',
                text: err?.message || 'Erro ao aplicar atualização em massa.',
            });
        } finally {
            setBulkSaving(false);
        }
    };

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

                            {renderLogisticsBadges(item)}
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
                    {(schemaStatus?.missingMigration || schemaStatus?.missingLogisticsMigration) && (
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
                                    Estrutura Merchant pendente no Supabase
                                </strong>
                                <span>{schemaStatus.message}</span>
                                {schemaStatus.missingColumns.length > 0 && (
                                    <div style={{ marginTop: '4px', fontSize: '0.78rem', color: '#fda4af' }}>
                                        Colunas/tabelas verificadas ausentes: <code>{schemaStatus.missingColumns.join(', ')}</code>
                                    </div>
                                )}
                            </div>
                        </div>
                    )}

                    {/* Internal View Switcher */}
                    <div
                        style={{
                            display: 'flex',
                            gap: '10px',
                            marginBottom: '20px',
                            borderBottom: '1px solid #2b2b2b',
                            paddingBottom: '12px',
                            flexWrap: 'wrap',
                        }}
                    >
                        <button
                            type="button"
                            onClick={() => setActiveView('diagnostico')}
                            style={{
                                padding: '9px 16px',
                                borderRadius: '8px',
                                border: activeView === 'diagnostico' ? '1px solid #FFA500' : '1px solid #333',
                                background: activeView === 'diagnostico' ? '#FFA500' : '#222',
                                color: activeView === 'diagnostico' ? '#111' : '#e5e7eb',
                                fontWeight: 700,
                                fontSize: '0.85rem',
                                cursor: 'pointer',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '8px',
                            }}
                        >
                            <ShieldAlert size={16} />
                            <span>Diagnóstico do Catálogo</span>
                        </button>

                        <button
                            type="button"
                            onClick={() => setActiveView('logistica')}
                            style={{
                                padding: '9px 16px',
                                borderRadius: '8px',
                                border: activeView === 'logistica' ? '1px solid #FFA500' : '1px solid #333',
                                background: activeView === 'logistica' ? '#FFA500' : '#222',
                                color: activeView === 'logistica' ? '#111' : '#e5e7eb',
                                fontWeight: 700,
                                fontSize: '0.85rem',
                                cursor: 'pointer',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '8px',
                            }}
                        >
                            <Truck size={16} />
                            <span>Logística em Massa &amp; Políticas Regionais</span>
                        </button>

                        <button
                            type="button"
                            onClick={() => setActiveView('merchant3')}
                            style={{
                                padding: '9px 16px',
                                borderRadius: '8px',
                                border: activeView === 'merchant3' ? '1px solid #FFA500' : '1px solid #333',
                                background: activeView === 'merchant3' ? '#FFA500' : '#222',
                                color: activeView === 'merchant3' ? '#111' : '#e5e7eb',
                                fontWeight: 700,
                                fontSize: '0.85rem',
                                cursor: 'pointer',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '8px',
                            }}
                        >
                            <CloudDownload size={16} />
                            <span>Merchant 3.0 Alpha (Leitura &amp; Readiness)</span>
                        </button>

                        <button
                            type="button"
                            onClick={() => setActiveView('intelligence')}
                            style={{
                                padding: '9px 16px',
                                borderRadius: '8px',
                                border: activeView === 'intelligence' ? '1px solid #FFA500' : '1px solid #333',
                                background: activeView === 'intelligence' ? '#FFA500' : '#222',
                                color: activeView === 'intelligence' ? '#111' : '#e5e7eb',
                                fontWeight: 700,
                                fontSize: '0.85rem',
                                cursor: 'pointer',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '8px',
                            }}
                        >
                            <BarChart3 size={16} />
                            <span>Intelligence Center (Beta)</span>
                        </button>
                    </div>

                    {activeView === 'intelligence' ? (
                        <MerchantIntelligenceCenter onEditProduct={onEditProduct} />
                    ) : activeView === 'merchant3' ? (
                        <Merchant3AlphaPanel />
                    ) : activeView === 'diagnostico' ? (
                        <>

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
                    ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
                            {/* Bulk Logistics Editor */}
                            <div
                                style={{
                                    background: '#141414',
                                    border: '1px solid #2b2b2b',
                                    borderRadius: '12px',
                                    padding: '16px',
                                    display: 'flex',
                                    flexDirection: 'column',
                                    gap: '14px',
                                }}
                            >
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
                                    <div>
                                        <h3 style={{ margin: 0, color: '#FFA500', fontSize: '1.05rem', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                                            <Truck size={18} />
                                            <span>Edição de Logística em Massa</span>
                                        </h3>
                                        <p style={{ margin: '4px 0 0', fontSize: '0.8rem', color: '#9ca3af' }}>
                                            Selecione até 100 produtos e aplique modalidade de frete, grupo logístico, política regional e prazos de uma só vez.
                                        </p>
                                    </div>
                                    <span
                                        style={{
                                            fontSize: '0.8rem',
                                            fontWeight: 700,
                                            padding: '4px 10px',
                                            borderRadius: '999px',
                                            background: selectedIds.length > 0 ? 'rgba(255, 165, 0, 0.15)' : '#222',
                                            border: selectedIds.length > 0 ? '1px solid rgba(255, 165, 0, 0.4)' : '1px solid #333',
                                            color: selectedIds.length > 0 ? '#FFA500' : '#9ca3af',
                                        }}
                                    >
                                        {selectedIds.length} selecionado(s)
                                    </span>
                                </div>

                                {/* Batch Toolbar */}
                                <div
                                    style={{
                                        background: '#181818',
                                        border: '1px solid #2b2b2b',
                                        borderRadius: '10px',
                                        padding: '14px',
                                        display: 'flex',
                                        flexDirection: 'column',
                                        gap: '12px',
                                    }}
                                >
                                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '10px' }}>
                                        <div className="form-campo" style={{ marginBottom: 0 }}>
                                            <label style={{ fontSize: '0.78rem', color: '#9ca3af' }}>Modalidade de frete</label>
                                            <select
                                                value={bulkShippingMode}
                                                onChange={(e) => setBulkShippingMode(e.target.value)}
                                            >
                                                <option value="">Manter atual</option>
                                                {MERCHANT_SHIPPING_MODES.map((m) => (
                                                    <option key={m} value={m}>
                                                        {SHIPPING_MODE_LABELS[m]}
                                                    </option>
                                                ))}
                                            </select>
                                        </div>

                                        {bulkShippingMode === 'fixed' && (
                                            <div className="form-campo" style={{ marginBottom: 0 }}>
                                                <label style={{ fontSize: '0.78rem', color: '#9ca3af' }}>Valor frete fixo (R$) *</label>
                                                <input
                                                    type="number"
                                                    min={0}
                                                    step="0.01"
                                                    value={bulkShippingRate}
                                                    onChange={(e) => setBulkShippingRate(e.target.value)}
                                                    placeholder="Ex: 29.90"
                                                />
                                            </div>
                                        )}

                                        <div className="form-campo" style={{ marginBottom: 0 }}>
                                            <label style={{ fontSize: '0.78rem', color: '#9ca3af' }}>Grupo (shipping_label)</label>
                                            <select
                                                value={bulkShippingLabelChoice}
                                                onChange={(e) => setBulkShippingLabelChoice(e.target.value)}
                                            >
                                                <option value="">Manter atual</option>
                                                {LOGISTICS_GROUP_LIST.map((grp) => (
                                                    <option key={grp.key} value={grp.key}>
                                                        {grp.label} ({grp.key})
                                                    </option>
                                                ))}
                                                <option value="__custom__">Personalizado...</option>
                                                <option value="__clear__">Limpar shipping_label</option>
                                            </select>
                                        </div>

                                        {bulkShippingLabelChoice === '__custom__' && (
                                            <div className="form-campo" style={{ marginBottom: 0 }}>
                                                <label style={{ fontSize: '0.78rem', color: '#9ca3af' }}>Rótulo personalizado</label>
                                                <input
                                                    type="text"
                                                    value={bulkShippingLabelCustom}
                                                    onChange={(e) => setBulkShippingLabelCustom(e.target.value)}
                                                    placeholder="Ex: frete-especial"
                                                />
                                            </div>
                                        )}

                                        <div className="form-campo" style={{ marginBottom: 0 }}>
                                            <label style={{ fontSize: '0.78rem', color: '#9ca3af' }}>Política logística</label>
                                            <select
                                                value={bulkPolicyId}
                                                onChange={(e) => setBulkPolicyId(e.target.value)}
                                            >
                                                <option value="">Manter atual</option>
                                                {shippingPolicies.map((pol) => (
                                                    <option key={pol.id} value={pol.id}>
                                                        {pol.name} ({pol.shipping_label})
                                                    </option>
                                                ))}
                                                <option value="__clear__">Remover vínculo de política</option>
                                            </select>
                                        </div>
                                    </div>

                                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '10px', alignItems: 'end' }}>
                                        <div className="form-campo" style={{ marginBottom: 0 }}>
                                            <label style={{ fontSize: '0.78rem', color: '#9ca3af' }}>Preparo mín. (d)</label>
                                            <input
                                                type="number"
                                                min={0}
                                                max={365}
                                                step={1}
                                                value={bulkMinHandling}
                                                onChange={(e) => setBulkMinHandling(e.target.value)}
                                                placeholder="Manter atual"
                                            />
                                        </div>
                                        <div className="form-campo" style={{ marginBottom: 0 }}>
                                            <label style={{ fontSize: '0.78rem', color: '#9ca3af' }}>Preparo máx. (d)</label>
                                            <input
                                                type="number"
                                                min={0}
                                                max={365}
                                                step={1}
                                                value={bulkMaxHandling}
                                                onChange={(e) => setBulkMaxHandling(e.target.value)}
                                                placeholder="Manter atual"
                                            />
                                        </div>
                                        <div className="form-campo" style={{ marginBottom: 0 }}>
                                            <label style={{ fontSize: '0.78rem', color: '#9ca3af' }}>Transporte mín. (d)</label>
                                            <input
                                                type="number"
                                                min={0}
                                                max={365}
                                                step={1}
                                                value={bulkMinTransit}
                                                onChange={(e) => setBulkMinTransit(e.target.value)}
                                                placeholder="Manter atual"
                                            />
                                        </div>
                                        <div className="form-campo" style={{ marginBottom: 0 }}>
                                            <label style={{ fontSize: '0.78rem', color: '#9ca3af' }}>Transporte máx. (d)</label>
                                            <input
                                                type="number"
                                                min={0}
                                                max={365}
                                                step={1}
                                                value={bulkMaxTransit}
                                                onChange={(e) => setBulkMaxTransit(e.target.value)}
                                                placeholder="Manter atual"
                                            />
                                        </div>
                                        <button
                                            type="button"
                                            onClick={handleBulkApply}
                                            disabled={bulkSaving || selectedIds.length === 0}
                                            className="btn"
                                            style={{
                                                padding: '10px 14px',
                                                fontSize: '0.84rem',
                                                fontWeight: 700,
                                                display: 'inline-flex',
                                                alignItems: 'center',
                                                justifyContent: 'center',
                                                gap: '8px',
                                                opacity: selectedIds.length === 0 ? 0.55 : 1,
                                            }}
                                        >
                                            {bulkSaving ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />}
                                            <span>
                                                {bulkSaving
                                                    ? 'Aplicando...'
                                                    : `Aplicar aos ${selectedIds.length} selecionado(s)`}
                                            </span>
                                        </button>
                                    </div>

                                    {bulkFeedback && (
                                        <div
                                            style={{
                                                padding: '9px 12px',
                                                borderRadius: '8px',
                                                fontSize: '0.84rem',
                                                background:
                                                    bulkFeedback.type === 'ok'
                                                        ? 'rgba(74, 222, 128, 0.1)'
                                                        : 'rgba(248, 113, 113, 0.12)',
                                                border:
                                                    bulkFeedback.type === 'ok'
                                                        ? '1px solid rgba(74, 222, 128, 0.35)'
                                                        : '1px solid rgba(248, 113, 113, 0.45)',
                                                color: bulkFeedback.type === 'ok' ? '#4ade80' : '#f87171',
                                            }}
                                        >
                                            {bulkFeedback.text}
                                        </div>
                                    )}
                                </div>

                                {/* Bulk Filter & Selection Controls */}
                                <div
                                    style={{
                                        display: 'flex',
                                        justifyContent: 'space-between',
                                        alignItems: 'center',
                                        flexWrap: 'wrap',
                                        gap: '10px',
                                    }}
                                >
                                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                                        {(
                                            [
                                                { key: 'all', label: 'Todos' },
                                                { key: 'pending_logistics', label: 'Logística pendente' },
                                                { key: 'missing_label', label: 'Sem shipping_label' },
                                                { key: 'missing_weight', label: 'Sem peso' },
                                                { key: 'missing_dimensions', label: 'Sem dimensões' },
                                            ] as const
                                        ).map((pill) => {
                                            const active = bulkFilter === pill.key;
                                            return (
                                                <button
                                                    key={pill.key}
                                                    type="button"
                                                    onClick={() => setBulkFilter(pill.key)}
                                                    style={{
                                                        padding: '5px 11px',
                                                        borderRadius: '999px',
                                                        fontSize: '0.78rem',
                                                        fontWeight: 600,
                                                        cursor: 'pointer',
                                                        background: active ? '#FFA500' : '#222',
                                                        color: active ? '#111' : '#d1d5db',
                                                        border: active ? '1px solid #FFA500' : '1px solid #333',
                                                    }}
                                                >
                                                    {pill.label}
                                                </button>
                                            );
                                        })}
                                    </div>

                                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                                        <div style={{ position: 'relative', minWidth: '210px' }}>
                                            <Search
                                                size={14}
                                                color="#888"
                                                style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)' }}
                                            />
                                            <input
                                                type="text"
                                                value={bulkSearch}
                                                onChange={(e) => setBulkSearch(e.target.value)}
                                                placeholder="Buscar #ID, nome ou grupo..."
                                                style={{
                                                    width: '100%',
                                                    padding: '7px 10px 7px 32px',
                                                    borderRadius: '8px',
                                                    border: '1px solid #333',
                                                    background: '#111',
                                                    color: '#f3f4f6',
                                                    fontSize: '0.8rem',
                                                }}
                                            />
                                        </div>
                                        <button
                                            type="button"
                                            onClick={handleSelectAllVisible}
                                            style={{
                                                padding: '7px 10px',
                                                borderRadius: '6px',
                                                background: '#222',
                                                border: '1px solid #3a3a3a',
                                                color: '#e5e7eb',
                                                fontSize: '0.76rem',
                                                fontWeight: 600,
                                                cursor: 'pointer',
                                            }}
                                        >
                                            Selecionar visíveis ({Math.min(bulkFilteredItems.length, 100)})
                                        </button>
                                        {selectedIds.length > 0 && (
                                            <button
                                                type="button"
                                                onClick={() => setSelectedIds([])}
                                                style={{
                                                    padding: '7px 10px',
                                                    borderRadius: '6px',
                                                    background: 'transparent',
                                                    border: '1px solid #444',
                                                    color: '#9ca3af',
                                                    fontSize: '0.76rem',
                                                    cursor: 'pointer',
                                                }}
                                            >
                                                Limpar
                                            </button>
                                        )}
                                    </div>
                                </div>

                                {/* Product Checkboxes List */}
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', maxHeight: '420px', overflowY: 'auto' }}>
                                    {bulkFilteredItems.length === 0 ? (
                                        <div style={{ padding: '24px', textAlign: 'center', color: '#888', fontSize: '0.85rem' }}>
                                            Nenhum produto encontrado para o filtro selecionado.
                                        </div>
                                    ) : (
                                        bulkFilteredItems.map((item) => {
                                            const isChecked = selectedIds.includes(item.numericId);
                                            return (
                                                <div
                                                    key={`bulk-${item.id}`}
                                                    style={{
                                                        display: 'flex',
                                                        alignItems: 'flex-start',
                                                        justifyContent: 'space-between',
                                                        gap: '12px',
                                                        padding: '10px 12px',
                                                        borderRadius: '8px',
                                                        background: isChecked ? 'rgba(255, 165, 0, 0.08)' : '#181818',
                                                        border: isChecked
                                                            ? '1px solid rgba(255, 165, 0, 0.45)'
                                                            : '1px solid #262626',
                                                    }}
                                                >
                                                    <label
                                                        style={{
                                                            display: 'flex',
                                                            alignItems: 'flex-start',
                                                            gap: '10px',
                                                            cursor: 'pointer',
                                                            flex: 1,
                                                            minWidth: 0,
                                                        }}
                                                    >
                                                        <input
                                                            type="checkbox"
                                                            checked={isChecked}
                                                            onChange={() => toggleSelectedId(item.numericId)}
                                                            style={{
                                                                marginTop: '4px',
                                                                width: '16px',
                                                                height: '16px',
                                                                accentColor: '#FFA500',
                                                                cursor: 'pointer',
                                                            }}
                                                        />
                                                        <div style={{ flex: 1, minWidth: 0 }}>
                                                            <div style={{ color: '#f3f4f6', fontWeight: 700, fontSize: '0.88rem' }}>
                                                                <span style={{ color: '#FFA500', marginRight: '6px' }}>#{item.id}</span>
                                                                {item.title}
                                                            </div>
                                                            {renderLogisticsBadges(item)}
                                                        </div>
                                                    </label>
                                                    <button
                                                        type="button"
                                                        onClick={() => onEditProduct?.(item.numericId)}
                                                        style={{
                                                            padding: '6px 10px',
                                                            borderRadius: '6px',
                                                            background: '#222',
                                                            border: '1px solid #333',
                                                            color: '#e5e7eb',
                                                            fontSize: '0.76rem',
                                                            cursor: 'pointer',
                                                            flexShrink: 0,
                                                        }}
                                                    >
                                                        Editar
                                                    </button>
                                                </div>
                                            );
                                        })
                                    )}
                                </div>
                            </div>

                            {/* Regional Shipping Policies Editor */}
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                                <div>
                                    <h3 style={{ margin: 0, color: '#FFA500', fontSize: '1.1rem', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                                        <MapPin size={18} />
                                        <span>Políticas Regionais de Frete ({shippingPolicies.length})</span>
                                    </h3>
                                    <p style={{ margin: '4px 0 0', fontSize: '0.82rem', color: '#9ca3af' }}>
                                        Configure tarifas e prazos de trânsito por grupo logístico e região do Brasil. Campos em branco permanecem como &quot;A cotar&quot; sem gerar valores fictícios.
                                    </p>
                                </div>

                                {shippingPolicies.length === 0 ? (
                                    <div
                                        style={{
                                            background: '#181818',
                                            border: '1px dashed #333',
                                            borderRadius: '10px',
                                            padding: '24px',
                                            color: '#9ca3af',
                                            fontSize: '0.86rem',
                                            textAlign: 'center',
                                        }}
                                    >
                                        Nenhuma política logística encontrada no Supabase. Aplique a migração{' '}
                                        <code>20261201000000_merchant_2_1_logistics_and_policies.sql</code> para semear os 6 grupos logísticos padrão.
                                    </div>
                                ) : (
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                                        {shippingPolicies.map((policy) => (
                                            <ShippingPolicyEditorCard
                                                key={policy.id}
                                                policy={policy}
                                                onSaved={() => loadDiagnostics(true)}
                                            />
                                        ))}
                                    </div>
                                )}
                            </div>
                        </div>
                    )}
                </>
            ) : null}
        </div>
    );
}
