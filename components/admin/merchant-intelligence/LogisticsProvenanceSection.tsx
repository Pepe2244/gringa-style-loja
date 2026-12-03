'use client';

import { useState } from 'react';
import { CARD_STYLE, INPUT_STYLE, TABLE_TD_STYLE, TABLE_TH_STYLE, fetchIntelligenceApi } from './ui-helpers';

const ENDPOINT = '/api/admin/merchant-intelligence/logistics/specifications';
const BUTTON = { ...INPUT_STYLE, cursor: 'pointer', color: '#ffc582' };
const STACK = { display: 'grid', gap: 12 };
const ROW = { display: 'flex', flexWrap: 'wrap' as const, alignItems: 'center', gap: 9 };
const ATTRIBUTES: Record<string, string> = {
    product_weight: 'Peso do produto', product_length: 'Comprimento do produto', product_width: 'Largura do produto',
    product_height: 'Altura do produto', package_weight: 'Peso embalado', package_length: 'Comprimento da embalagem',
    package_width: 'Largura da embalagem', package_height: 'Altura da embalagem', production_min: 'Fabricação mínima',
    production_max: 'Fabricação máxima', dispatch_min: 'Postagem mínima', dispatch_max: 'Postagem máxima',
    transit_min: 'Trânsito mínimo', transit_max: 'Trânsito máximo',
};
const STATES: Record<string, string> = {
    draft: 'Preliminar', in_review: 'Em revisão', approved: 'Aprovada', rejected: 'Rejeitada', superseded: 'Substituída', revoked: 'Revogada',
};
const SOURCES: Record<string, string> = {
    measured: 'Medição física', manufacturer_verified: 'Fabricante verificado', retailer_reference: 'Referência de varejista',
    base_product_reference: 'Referência do produto-base', estimated: 'Estimada', unknown: 'Desconhecida',
};
interface Evidence {
    id: string; attribute: string; provenance: string; quantity: number | null; unit: string | null; state: string;
    source: string; reference?: string | null; base_product?: string | null; obtained_on?: string; validated_at?: string | null;
    revision: number; notes?: string | null; confirmed_by?: string | null; canonical_value?: number | null;
    revoked_at?: string | null; revoked_by?: string | null; revocation_reason?: string | null;
}
interface Specifications {
    evidence?: Evidence[];
    diagnostics?: unknown;
    approved?: unknown;
    preliminary?: unknown;
    nextBefore?: string | null;
}
const emptyForm = {
    attribute: 'package_weight', provenance: 'measured', quantity: '', unit: 'kg', source: '', reference: '',
    obtainedOn: '', baseProduct: '', measurementMethod: '', notes: '',
};

export default function LogisticsProvenanceSection() {
    const [productId, setProductId] = useState('');
    const [product, setProduct] = useState<number | null>(null);
    const [data, setData] = useState<Specifications>();
    const [draft, setDraft] = useState(emptyForm);
    const [matrix, setMatrix] = useState('');
    const [importId, setImportId] = useState<string | null>(null);
    const [reviewer, setReviewer] = useState('');
    const [revoking, setRevoking] = useState<string | null>(null);
    const [revocationReason, setRevocationReason] = useState('');
    const [destination, setDestination] = useState('');
    const [origin, setOrigin] = useState('');
    const [mode, setMode] = useState('simulation');
    const [provider, setProvider] = useState('superfrete');
    const [country, setCountry] = useState('BR');
    const [manualPrice, setManualPrice] = useState('');
    const [manualDays, setManualDays] = useState('');
    const [pending, setPending] = useState(false);
    const [feedback, setFeedback] = useState('');
    const [quote, setQuote] = useState<unknown>();

    async function load(id: number, before?: string) {
        const query = new URLSearchParams({ productId: String(id) });
        if (before) query.set('before', before);
        const result = await fetchIntelligenceApi<Specifications>(ENDPOINT + '?' + query);
        if (result.ok) {
            setData((previous) => before ? { ...result.data, evidence: [...(previous?.evidence ?? []), ...(result.data.evidence ?? [])] } : result.data);
            setProduct(id);
        }
        else { setData(undefined); setProduct(null); setFeedback(result.error); }
    }
    async function lookup(event: React.FormEvent) {
        event.preventDefault();
        setPending(true);
        setFeedback('');
        setQuote(undefined);
        await load(Number(productId));
        setPending(false);
    }
    async function write(body: unknown, reload = true) {
        setPending(true);
        setFeedback('');
        const result = await fetchIntelligenceApi<unknown>(ENDPOINT, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        });
        if (result.ok) {
            setFeedback('Operação concluída.');
            if (reload && product) await load(product);
        } else setFeedback(result.error);
        setPending(false);
        return result;
    }
    async function saveDraft(event: React.FormEvent) {
        event.preventDefault();
        if (!product) return;
        const id = importId ?? crypto.randomUUID();
        setImportId(id);
        const row = {
            productId: product, attribute: draft.attribute, provenance: draft.provenance,
            quantity: draft.provenance === 'unknown' ? null : Number(draft.quantity),
            unit: draft.provenance === 'unknown' ? null : draft.unit,
            source: draft.source, reference: draft.reference || null, obtainedOn: draft.obtainedOn,
            baseProduct: draft.baseProduct || null, measurementMethod: draft.measurementMethod || null, notes: draft.notes || null,
        };
        const result = await write({ action: 'import', importId: id, rows: [row] });
        if (result.ok) { setDraft(emptyForm); setImportId(null); }
    }
    async function importMatrix(event: React.FormEvent) {
        event.preventDefault();
        let rows: unknown;
        try { rows = JSON.parse(matrix); } catch { setFeedback('Informe uma matriz JSON válida.'); return; }
        if (!Array.isArray(rows) || rows.length < 1 || rows.length > 40) { setFeedback('Inclua de 1 a 40 registros.'); return; }
        const id = importId ?? crypto.randomUUID();
        setImportId(id);
        const result = await write({ action: 'import', importId: id, rows });
        if (result.ok) { setMatrix(''); setImportId(null); }
    }
    async function transition(row: Evidence, state: string) {
        await write({ action: 'transition', id: row.id, expectedRevision: row.revision, state, confirmedBy: reviewer || undefined });
    }
    async function revoke(row: Evidence) {
        const result = await write({ action: 'revoke', id: row.id, expectedRevision: row.revision, confirmedBy: reviewer, reason: revocationReason });
        if (result.ok) {
            setRevoking(null);
            setRevocationReason('');
        }
    }
    async function requestQuote(event: React.FormEvent) {
        event.preventDefault();
        const result = await write({ action: 'quote', productId: product, mode, provider, country,
            originPostalCode: origin, destinationPostalCode: destination, manualPrice: Number(manualPrice),
            manualTransitDays: manualDays ? Number(manualDays) : null }, false);
        setQuote(result.ok ? result.data : undefined);
    }
    function update(key: keyof typeof draft, value: string) {
        setDraft((previous) => ({ ...previous, [key]: value }));
        setImportId(null);
    }
    const evidence = data?.evidence ?? [];
    const titles = ['Atributo', 'Valor', 'Procedência', 'Estado', 'Revisão'];
    return <section style={STACK} aria-label="Especificações e procedência logística">
        <div style={CARD_STYLE}>
            <h3>Especificações e procedência</h3>
            <form style={ROW} onSubmit={(event) => void lookup(event)}>
                <input style={INPUT_STYLE} type="number" min={1} step={1} required aria-label="Identificador local do produto"
                    placeholder="ID do produto" value={productId} onChange={(event) => setProductId(event.target.value)} />
                <button style={BUTTON} disabled={pending}>Consultar produto</button>
            </form>
            {feedback && <p role="status">{feedback}</p>}
        </div>
        {product && <>
            <div style={{ ...CARD_STYLE, overflowX: 'auto' }}>
                <h3>Histórico do produto #{product}</h3>
                <label>Responsável pela aprovação <input style={INPUT_STYLE} value={reviewer} maxLength={80} onChange={(event) => setReviewer(event.target.value)} /></label>
                {evidence.length ? <table style={{ width: '100%', marginTop: 8 }}><thead><tr>{titles.map((label) =>
                    <th key={label} style={TABLE_TH_STYLE}>{label}</th>)}</tr></thead><tbody>{evidence.map((row) =>
                    <tr key={row.id}>
                        <td style={TABLE_TD_STYLE}>{ATTRIBUTES[row.attribute] ?? row.attribute}</td>
                        <td style={TABLE_TD_STYLE}>{row.quantity == null ? '—' : row.quantity + ' ' + row.unit}</td>
                        <td style={TABLE_TD_STYLE}><details><summary>{SOURCES[row.provenance] ?? row.provenance}</summary>
                            {row.source && <div>{row.source}</div>}{row.reference && <div>{row.reference}</div>}
                            {row.base_product && <div>Produto-base {row.base_product}</div>}
                            {row.obtained_on && <div>Obtida em {row.obtained_on}</div>}
                            {row.validated_at && <div>Validada em {row.validated_at}</div>}
                            {row.confirmed_by && <div>Confirmada por {row.confirmed_by}</div>}
                            {row.revoked_at && <div>Revogada em {row.revoked_at} por {row.revoked_by}. {row.revocation_reason}</div>}
                            {row.notes && <div>{row.notes}</div>}</details></td>
                        <td style={TABLE_TD_STYLE}>{row.revoked_at ? STATES.revoked : STATES[row.state] ?? row.state}</td>
                        <td style={TABLE_TD_STYLE}><div style={ROW}>
                            {row.state === 'draft' && <button type="button" style={BUTTON} disabled={pending} onClick={() => void transition(row, 'in_review')}>Revisar</button>}
                            {row.state === 'in_review' && <button type="button" style={BUTTON} disabled={pending || reviewer.trim().length < 2}
                                onClick={() => void transition(row, 'approved')}>Aprovar</button>}
                            {['in_review', 'draft'].includes(row.state) && <button type="button" style={BUTTON} disabled={pending}
                                onClick={() => void transition(row, 'rejected')}>Rejeitar</button>}
                            {row.state === 'approved' && revoking !== row.id && <button type="button" style={BUTTON} disabled={pending}
                                onClick={() => { setRevoking(row.id); setRevocationReason(''); }}>Revogar</button>}
                            {row.state === 'approved' && revoking === row.id && <>
                                <input aria-label="Motivo da revogação" style={INPUT_STYLE} value={revocationReason} maxLength={400}
                                    onChange={(event) => setRevocationReason(event.target.value)} />
                                <button type="button" style={BUTTON} disabled={pending || reviewer.trim().length < 2 || revocationReason.trim().length < 3}
                                    onClick={() => void revoke(row)}>Confirmar revogação</button>
                                <button type="button" style={BUTTON} disabled={pending} onClick={() => setRevoking(null)}>Cancelar</button>
                            </>}
                        </div></td>
                    </tr>)}</tbody></table> : <p>Nenhuma evidência registrada.</p>}
                {Boolean(data?.diagnostics) && <details><summary>Diagnósticos de medidas</summary>
                    <pre style={{ whiteSpace: 'pre-wrap' }}>{JSON.stringify(data?.diagnostics, null, 2)}</pre></details>}
                {data?.nextBefore && <button type="button" style={BUTTON} disabled={pending} onClick={async () => {
                    setPending(true);
                    await load(product, data.nextBefore ?? undefined);
                    setPending(false);
                }}>Carregar histórico anterior</button>}
                <details><summary>Comparar embalagem preliminar e aprovada</summary>
                    <pre style={{ whiteSpace: 'pre-wrap' }}>{JSON.stringify({ preliminar: data?.preliminary ?? null, aprovada: data?.approved ?? null }, null, 2)}</pre>
                </details>
            </div>
            <form style={{ ...CARD_STYLE, ...STACK }} onSubmit={(event) => void saveDraft(event)}>
                <h3>Novo atributo</h3>
                <div style={ROW}>
                    <select style={INPUT_STYLE} aria-label="Atributo" value={draft.attribute} onChange={(event) => update('attribute', event.target.value)}>
                        {Object.entries(ATTRIBUTES).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                    </select>
                    <select style={INPUT_STYLE} aria-label="Procedência" value={draft.provenance} onChange={(event) => update('provenance', event.target.value)}>
                        {Object.entries(SOURCES).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                    </select>
                    {draft.provenance !== 'unknown' && <>
                        <input style={INPUT_STYLE} type="number" step="any" min={0} required aria-label="Valor medido" placeholder="Valor" value={draft.quantity} onChange={(event) => update('quantity', event.target.value)} />
                        <select style={INPUT_STYLE} aria-label="Unidade" value={draft.unit} onChange={(event) => update('unit', event.target.value)}>
                            <option value="kg">kg</option><option value="g">g</option><option value="cm">cm</option><option value="mm">mm</option><option value="business_day">dias úteis</option>
                        </select>
                    </>}
                    <input style={INPUT_STYLE} required aria-label="Fonte" placeholder="Fonte" value={draft.source} maxLength={180} onChange={(event) => update('source', event.target.value)} />
                    <input style={INPUT_STYLE} type="date" required aria-label="Data da obtenção" value={draft.obtainedOn} onChange={(event) => update('obtainedOn', event.target.value)} />
                    <input style={INPUT_STYLE} aria-label="Referência" placeholder="Documento ou URL" value={draft.reference} onChange={(event) => update('reference', event.target.value)} />
                    <input style={INPUT_STYLE} aria-label="Produto-base" placeholder="Produto-base" value={draft.baseProduct} onChange={(event) => update('baseProduct', event.target.value)} />
                    <input style={INPUT_STYLE} aria-label="Método de medição" placeholder="Método de medição" value={draft.measurementMethod} onChange={(event) => update('measurementMethod', event.target.value)} />
                    <input style={INPUT_STYLE} aria-label="Observações" placeholder="Observações" value={draft.notes} onChange={(event) => update('notes', event.target.value)} />
                </div>
                <div><button style={BUTTON} disabled={pending}>Salvar evidência preliminar</button></div>
            </form>
            <form style={{ ...CARD_STYLE, ...STACK }} onSubmit={(event) => void requestQuote(event)}>
                <h3>Cotação e simulação</h3>
                <div style={ROW}>
                    <select style={INPUT_STYLE} aria-label="Tipo de cotação" value={mode} onChange={(event) => setMode(event.target.value)}>
                        <option value="simulation">Simulação preliminar</option><option value="official">Cotação oficial</option>
                        <option value="fallback">Estimativa de contingência</option><option value="manual">Cotação manual</option>
                    </select>
                    <select style={INPUT_STYLE} aria-label="Transportadora" value={provider} onChange={(event) => setProvider(event.target.value)}>
                        <option value="superfrete">SuperFrete</option><option value="correios">Correios</option>
                    </select>
                    <input style={INPUT_STYLE} aria-label="País ISO 2" required maxLength={2} minLength={2} value={country} onChange={(event) => setCountry(event.target.value)} />
                    <input style={INPUT_STYLE} inputMode="numeric" aria-label="CEP de origem" placeholder="CEP de origem" maxLength={9} value={origin} onChange={(event) => setOrigin(event.target.value)} />
                    <input style={INPUT_STYLE} aria-label="Código postal de destino" placeholder="Código postal de destino" maxLength={12} required value={destination} onChange={(event) => setDestination(event.target.value)} />
                    {mode === 'manual' && <>
                        <input style={INPUT_STYLE} type="number" min={0} step="0.01" required aria-label="Valor manual em reais" placeholder="Valor em R$" value={manualPrice} onChange={(event) => setManualPrice(event.target.value)} />
                        <input style={INPUT_STYLE} type="number" min={0} step="1" aria-label="Prazo de trânsito manual" placeholder="Dias úteis" value={manualDays} onChange={(event) => setManualDays(event.target.value)} />
                    </>}
                    <button style={BUTTON} disabled={pending}>Consultar</button>
                </div>
                {quote !== undefined && <pre style={{ whiteSpace: 'pre-wrap' }}>{JSON.stringify(quote, null, 2)}</pre>}
            </form>
        </>}
        <form style={{ ...CARD_STYLE, ...STACK }} onSubmit={(event) => void importMatrix(event)}>
            <h3>Importar matriz técnica</h3>
            <label style={STACK}>Cole os registros JSON
                <textarea style={INPUT_STYLE} rows={5} aria-label="Matriz técnica JSON" maxLength={75000} value={matrix}
                    placeholder='[{"productId": 123, "attribute": "package_weight", "provenance": "unknown"}]'
                    onChange={(event) => { setMatrix(event.target.value); setImportId(null); }} />
            </label>
            <div><button style={BUTTON} disabled={pending || !matrix.trim()}>Importar registros preliminares</button></div>
        </form>
    </section>;
}
