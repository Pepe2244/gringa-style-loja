'use client';

import { useEffect, useState } from 'react';
import type { MetricSource } from '@/lib/merchant-rc/collector-contract';
import { summarizeDaily, type ReportPage } from '@/lib/merchant-rc/report-view';
import type { analyzeSearchConsole } from '@/lib/merchant-rc/seo-intelligence';
import type { auditStorefrontSeo } from '@/lib/merchant-rc/seo-audit';
import { CARD_STYLE, INPUT_STYLE, TABLE_TD_STYLE, TABLE_TH_STYLE, fetchIntelligenceApi } from './ui-helpers';

const BASE = '/api/admin/merchant-intelligence/rc';
const CONVERSIONS = '/api/admin/merchant-intelligence/conversions';
const SOURCES: Record<MetricSource, string> = { merchant_reports: 'Merchant Reports', search_console: 'Search Console', ga4: 'GA4' };
const STATUS: Record<string, string> = {
    disabled: 'Desativada', unconfigured: 'Configuração pendente', unvalidated: 'Validação pendente',
    no_access: 'Sem acesso', unsupported: 'Métrica incompatível', failed: 'Falha na coleta',
    partial: 'Cobertura parcial', stale: 'Reprocessamento pendente', provisional: 'Dados provisórios', valid: 'Dados consolidados',
    unobserved: 'Sem observações', planned: 'Simulação concluída', busy: 'Já existe uma coleta em curso',
    succeeded: 'Coleta concluída', stale_lease: 'Coleta expirada', budget_exhausted: 'Limite compartilhado de chamadas atingido',
};
const DAY_QUALITY = { consolidated: 'Consolidado', provisional: 'Provisório', reprocess: 'Reprocessar' };
const METRICS: Record<string, string> = {
    clicks: 'Cliques', impressions: 'Impressões', ctr: 'CTR', position: 'Posição média',
    sessions: 'Sessões', engagedSessions: 'Sessões engajadas', screenPageViews: 'Visualizações',
    activeUsers: 'Usuários ativos', totalUsers: 'Usuários', eventCount: 'Eventos',
    itemsViewed: 'Itens vistos', itemsAddedToCart: 'Itens adicionados', itemsCheckedOut: 'Itens no checkout',
    itemsPurchased: 'Itens comprados no GA4', itemRevenue: 'Receita atribuída pelo GA4',
    conversions: 'Conversões atribuídas', conversionRate: 'Taxa de conversão', conversionValue: 'Valor atribuído',
};
const DATASETS: Record<string, string> = {
    daily: 'Diário', product: 'Produtos', category: 'Categorias', organic_conversions: 'Conversões orgânicas',
    non_product: 'Resultados sem produto', pages: 'Páginas', queries: 'Consultas', query_pages: 'Consultas por página',
    devices_countries: 'Dispositivos e países', appearances: 'Aparência', provisional_daily: 'Diário provisório',
    events: 'Eventos e funil', acquisition: 'Origem e mídia', campaigns: 'Campanhas', devices: 'Dispositivos',
    landing_pages: 'Páginas de destino', items: 'Produtos',
};
const BUTTON = { ...INPUT_STYLE, cursor: 'pointer', color: '#ffd296' };
const NUMBER = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 });
const MONEY = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const PERCENT = new Intl.NumberFormat('pt-BR', { style: 'percent', maximumFractionDigits: 2 });
const GRID = { display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 150px), 1fr))' };
const ROW = { display: 'flex', gap: 8, flexWrap: 'wrap' as const, alignItems: 'center' };
const DOWN = { color: '#aaa' };

interface Integration { source: MetricSource; property: string | null; configured: boolean; enabled: boolean; datasets: string[] }
export interface RcStatus {
    enabled: boolean;
    integrations?: Integration[];
    flags?: Record<string, boolean>;
}
interface Comparison {
    current: Record<string, number | null>;
    previousTotals: Record<string, number | null>;
    previousState: string;
}
interface ReportResult { report: ReportPage; daily: ReportPage; comparison: Comparison }
interface RankedProduct { product_id: number; name: string; observed_days: number; clicks: number; impressions: number }
interface FunnelReport { funnel: { name: string; count: number | null }[]; state: string; lastCompleteAt: string | null }
const EVENTS: Record<string, string> = {
    view_item: 'Visualizações de produto', add_to_cart: 'Adições ao carrinho', view_cart: 'Visualizações do carrinho',
    remove_from_cart: 'Remoções do carrinho', begin_checkout: 'Inícios de checkout', shipping_quote: 'Cotações de frete',
    generate_lead: 'Leads', whatsapp_click: 'Cliques no WhatsApp',
};
interface Conversion {
    orderCode: string; amount: number | null; confirmedAt: string | null; cancelledAt: string | null;
    status: string; attempts: number; paymentStatus: string;
}
interface Sales {
    items: Conversion[]; total: number; pageSize: number; purchaseSendEnabled: boolean;
    summary: { confirmedSales: number; confirmedRevenue: number } | null;
}
const emptyPeriod = (days: number) => {
    const end = Date.now() - 5 * 86_400_000;
    return { startDate: new Date(end - (days - 1) * 86_400_000).toISOString().slice(0, 10), endDate: new Date(end).toISOString().slice(0, 10) };
};
const label = (key: string) => METRICS[key] ?? key;
const statusLabel = (key: string | null) => key ? STATUS[key] ?? key : '—';
const valueText = (key: string, value: number | null | undefined) => value == null ? '—' :
    key === 'ctr' || key === 'conversionRate' ? PERCENT.format(value) : NUMBER.format(value);
const post = <T,>(url: string, body: unknown) => fetchIntelligenceApi<T>(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

function useAdminRead<T>(url: string | null, revision = 0): { data?: T; error?: string; loading: boolean } {
    const key = url ? url + '#' + revision : null;
    const [state, setState] = useState<{ key: string | null; data?: T; error?: string; loading: boolean }>({ key: null, loading: false });
    useEffect(() => {
        if (!url) return;
        const controller = new AbortController();
        void fetchIntelligenceApi<T>(url, { signal: controller.signal }).then((result) => {
            if (!controller.signal.aborted) setState(result.ok ? { key, loading: false, data: result.data } : { key, loading: false, error: result.error });
        });
        return () => controller.abort();
    }, [url, key]);
    return state.key === key ? state : { loading: Boolean(key) };
}

function Cards({ values, comparison }: { values: Record<string, number | string | null>; comparison?: Comparison }) {
    return <div style={GRID}>
        {Object.entries(values).map(([key, value]) => <div key={key} style={CARD_STYLE}>
            <div style={DOWN}>{label(key)}</div>
            <strong style={{ fontSize: '1.45rem' }}>{typeof value === 'string' ? value : valueText(key, value)}</strong>
            {comparison && <div style={DOWN}>Período anterior {valueText(key, comparison.previousTotals[key])}</div>}
        </div>)}
    </div>;
}

function Trend({ rows, metric }: { rows: ReportPage['rows']; metric: string }) {
    const grouped = new Map<string, ReportPage['rows']>();
    for (const row of rows) {
        const sameDay = grouped.get(row.date);
        if (sameDay) sameDay.push(row);
        else grouped.set(row.date, [row]);
    }
    const series = [...grouped].sort(([a], [b]) => a.localeCompare(b)).map(([date, values]) => ({
        date, value: summarizeDaily(values)[metric],
    }));
    const max = Math.max(1, ...series.map(({ value }) => value ?? 0));
    if (!series.some(({ value }) => value !== null)) return null;
    return <figure style={{ margin: 0, ...CARD_STYLE }}>
        <figcaption>{label(metric)} por dia</figcaption>
        <div aria-label={'Tendência de ' + label(metric)} style={{ display: 'flex', gap: 2, alignItems: 'end', height: 95, paddingTop: 8 }}>
            {series.map(({ date, value }) => <div key={date} title={date + ' · ' + valueText(metric, value)}
                style={{ flex: 1, height: Math.max(2, 100 * (value ?? 0) / max) + '%', background: value === null ? '#333' : '#f49c35', borderRadius: '3px 3px 0 0' }} />)}
        </div>
        <div style={{ ...ROW, justifyContent: 'space-between', ...DOWN }}>
            <small>{series[0]?.date}</small><small>{series.at(-1)?.date}</small>
        </div>
    </figure>;
}

function DataTable({ report, selectProduct }: { report: ReportPage; selectProduct?: (id: number) => void }) {
    if (!report.rows.length) return <p style={DOWN}>Nenhum registro observado para a seleção.</p>;
    const dimensions = [...new Set(report.rows.flatMap((row) => Object.keys(row.dimensions)))].sort();
    const metrics = [...new Set(report.rows.flatMap((row) => Object.keys(row.metrics)))].sort();
    const hasProducts = report.rows.some((row) => row.productId);
    return <div style={{ overflowX: 'auto' }}><table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead><tr>{['Data', 'Consolidação', ...(hasProducts ? ['Produto'] : []), ...dimensions, ...metrics.map(label)]
            .map((name) => <th key={name} style={TABLE_TH_STYLE}>{name}</th>)}</tr></thead>
        <tbody>{report.rows.map((row) => <tr key={JSON.stringify([row.date, row.dimensions])}>
            <td style={TABLE_TD_STYLE}>{row.date}</td>
            <td style={TABLE_TD_STYLE} title={row.collectedAt ? 'Coletado em ' + dateTime(row.collectedAt) : undefined}>
                {row.quality ? DAY_QUALITY[row.quality] : '—'}
            </td>
            {hasProducts && <td style={TABLE_TD_STYLE}>{row.productId && selectProduct
                ? <button style={BUTTON} onClick={() => selectProduct(row.productId!)}>#{row.productId}</button> : '—'}</td>}
            {dimensions.map((key) => <td key={key} style={TABLE_TD_STYLE}>{row.dimensions[key] ?? '—'}</td>)}
            {metrics.map((key) => <td key={key} style={TABLE_TD_STYLE}>{valueText(key, row.metrics[key])}</td>)}
        </tr>)}</tbody>
    </table></div>;
}

export function RcReportSection({ integration, selectProduct }: { integration: Integration; selectProduct: (id: number) => void }) {
    const { source, datasets } = integration;
    const [dataset, setDataset] = useState('daily');
    const [period, setPeriod] = useState(() => emptyPeriod(28));
    const [days, setDays] = useState(28);
    const [page, setPage] = useState(1);
    const [searchInput, setSearchInput] = useState('');
    const [query, setQuery] = useState('');
    const [sort, setSort] = useState('desc');
    const [revision, setRevision] = useState(0);
    const [working, setWorking] = useState(false);
    const [feedback, setFeedback] = useState('');
    const [auditPaths, setAuditPaths] = useState('/, /loja');
    const [audit, setAudit] = useState<Awaited<ReturnType<typeof auditStorefrontSeo>>>();
    const filters = new URLSearchParams({ source, dataset, ...period, page: String(page), q: query, sort });
    const reportState = useAdminRead<ReportResult>(BASE + '?' + filters, revision);
    const ranking = useAdminRead<RankedProduct[]>(source === 'merchant_reports' && dataset === 'product' && integration.enabled
        ? BASE + '?' + filters + '&view=ranking' : null, revision);
    const funnel = useAdminRead<FunnelReport>(source === 'ga4' && integration.enabled ? BASE + '?' + filters + '&view=funnel' : null, revision);
    const seo = useAdminRead<{ analysis: ReturnType<typeof analyzeSearchConsole> }>(
        source === 'search_console' && integration.enabled ? BASE + '?' + filters + '&view=seo' : null, revision);
    const changeDays = (value: number) => { setDays(value); setPeriod(emptyPeriod(value)); setPage(1); };
    async function collect(dryRun: boolean) {
        setWorking(true);
        const result = await post<{ state: string; rows?: number; errorCode?: string }>(BASE, { action: 'collect', source, dataset, ...period, dryRun });
        const reason = result.ok && result.data.errorCode === 'search_detail_range_limit'
            ? ' · Selecione até 28 dias para relatórios detalhados.' : '';
        setFeedback(result.ok ? statusLabel(result.data.state) +
            (result.data.rows === undefined ? '' : ' · ' + result.data.rows + ' linhas') + reason : result.error);
        if (!dryRun) setRevision((value) => value + 1);
        setWorking(false);
    }
    async function runAudit() {
        setWorking(true);
        const result = await post<Awaited<ReturnType<typeof auditStorefrontSeo>>>(BASE,
            { action: 'seo_audit', paths: auditPaths.split(',').map((path) => path.trim()), dryRun: false });
        if (result.ok) setAudit(result.data);
        setFeedback(result.ok ? 'Auditoria técnica concluída.' : result.error);
        setWorking(false);
    }
    const data = reportState.data;
    const current = data?.comparison.current ?? {};
    const primary = source === 'ga4' ? ['sessions', 'engagedSessions', 'screenPageViews', 'eventCount']
        : ['impressions', 'clicks', 'ctr', ...(source === 'search_console' ? ['position'] : [])];
    return <div style={{ display: 'grid', gap: 12 }}>
        <div style={{ ...CARD_STYLE, display: 'grid', gap: 10 }}>
            <h3 style={{ margin: 0 }}>{SOURCES[source]}</h3>
            <div style={ROW}>
                <select style={INPUT_STYLE} aria-label="Relatório" value={dataset} onChange={(event) => { setDataset(event.target.value); setPage(1); }}>
                    {datasets.map((id) => <option key={id} value={id}>{DATASETS[id] ?? id}</option>)}
                </select>
                <select style={INPUT_STYLE} aria-label="Janela" value={days} onChange={(event) => changeDays(Number(event.target.value))}>
                    {[7, 28, 90].map((window) => <option key={window} value={window}>{window} dias</option>)}
                </select>
                <label>De <input style={INPUT_STYLE} type="date" value={period.startDate} onChange={(event) => { setPeriod({ ...period, startDate: event.target.value }); setPage(1); }} /></label>
                <label>Até <input style={INPUT_STYLE} type="date" value={period.endDate} onChange={(event) => { setPeriod({ ...period, endDate: event.target.value }); setPage(1); }} /></label>
            </div>
            <form style={ROW} onSubmit={(event) => { event.preventDefault(); setQuery(searchInput.trim()); setPage(1); }}>
                <input style={INPUT_STYLE} aria-label="Buscar dimensões" placeholder="Buscar nas dimensões" maxLength={80} value={searchInput} onChange={(event) => setSearchInput(event.target.value)} />
                <button style={BUTTON}>Buscar</button>
                <select style={INPUT_STYLE} aria-label="Ordenação por data" value={sort} onChange={(event) => { setSort(event.target.value); setPage(1); }}>
                    <option value="desc">Mais recentes</option><option value="asc">Mais antigas</option>
                </select>
                <a style={BUTTON} href={BASE + '?' + filters + '&view=csv'}>Exportar CSV</a>
            </form>
            {integration.enabled && <div style={ROW}>
                <button style={BUTTON} disabled={working} onClick={() => void collect(true)}>Simular coleta</button>
                <button style={BUTTON} disabled={working || !integration.configured} onClick={() => void collect(false)}>Coletar período</button>
            </div>}
            {feedback && <p role="status">{feedback}</p>}
        </div>
        {reportState.loading && <p role="status">Carregando relatório…</p>}
        {reportState.error && <p role="alert">{reportState.error}</p>}
        {ranking.data && <div style={{ ...CARD_STYLE, overflowX: 'auto' }}>
            <h3>Ranking orgânico por cliques</h3>
            <p style={DOWN}>Brasil · loja online · até 100 produtos com associação confirmada</p>
            {ranking.data.length ? <table style={{ width: '100%' }}><thead><tr>
                {['Produto', 'Cliques', 'Impressões', 'CTR', 'Dias observados'].map((name) => <th key={name} style={TABLE_TH_STYLE}>{name}</th>)}
            </tr></thead><tbody>{ranking.data.map((row) => <tr key={row.product_id}>
                <td style={TABLE_TD_STYLE}><button style={BUTTON} onClick={() => selectProduct(row.product_id)}>{row.name ?? '#' + row.product_id}</button></td>
                <td style={TABLE_TD_STYLE}>{valueText('clicks', row.clicks)}</td>
                <td style={TABLE_TD_STYLE}>{valueText('impressions', row.impressions)}</td>
                <td style={TABLE_TD_STYLE}>{valueText('ctr', row.impressions > 0 ? row.clicks / row.impressions : null)}</td>
                <td style={TABLE_TD_STYLE}>{row.observed_days}</td>
            </tr>)}</tbody></table> : <p style={DOWN}>Nenhum produto associado com desempenho observado no período.</p>}
        </div>}
        {data && <>
            <Cards values={Object.fromEntries(primary.map((id) => [id, current[id] ?? null]))} comparison={data.comparison} />
            <small style={DOWN}>Série diária · {statusLabel(data.daily.state)} · período anterior {statusLabel(data.comparison.previousState)}</small>
            <Trend rows={data.daily.rows} metric={source === 'ga4' ? 'sessions' : 'impressions'} />
            <div style={CARD_STYLE}>
                <p>{statusLabel(data.report.state)} · {data.report.daysConsolidated}/{data.report.daysRequested} dias consolidados · {data.report.daysCovered} publicados · {data.report.daysObserved} com linhas observadas</p>
                <p style={DOWN}>Dados até {data.report.latestCollectedOn ?? '—'} · Coletas no período de {dateTime(data.report.oldestCollectionAt)} a {dateTime(data.report.lastCompleteAt)} · Última tentativa sobreposta {dateTime(data.report.lastAttemptAt)} ({statusLabel(data.report.lastState)})</p>
                {data.report.daysStale > 0 && <p style={DOWN}>{data.report.daysStale} dias foram coletados antes da consolidação e aguardam reprocessamento.</p>}
                {source === 'search_console' && <p style={DOWN}>A cobertura indica dias coletados. O Google pode omitir consultas anônimas e linhas detalhadas.</p>}
                {data.report.providerCoverage && <details><summary>Cobertura informada na coleta</summary><pre style={{ whiteSpace: 'pre-wrap' }}>{JSON.stringify(data.report.providerCoverage, null, 2)}</pre></details>}
                <DataTable report={data.report} selectProduct={selectProduct} />
                {data.report.pages > 1 && <div style={{ ...ROW, marginTop: 8 }}>
                    <button style={BUTTON} disabled={page <= 1} onClick={() => setPage(page - 1)}>Anterior</button>
                    <span>{data.report.page} / {data.report.pages}</span>
                    <button style={BUTTON} disabled={page >= data.report.pages} onClick={() => setPage(page + 1)}>Próxima</button>
                </div>}
            </div>
        </>}
        {funnel.data && <div style={{ display: 'grid', gap: 8 }}>
            <h3 style={{ margin: 0 }}>Eventos do funil</h3>
            <small style={DOWN}>GA4 · {statusLabel(funnel.data.state)} · contagens de eventos no período</small>
            <Cards values={Object.fromEntries(funnel.data.funnel.map((row) => [EVENTS[row.name] ?? row.name, row.count]))} />
        </div>}
        {source === 'search_console' && integration.enabled && <div style={CARD_STYLE}>
            <h3>Oportunidades de SEO</h3>
            {seo.data?.analysis.opportunities.length ? <ul>{seo.data.analysis.opportunities.map((row) =>
                <li key={row.query}>{row.query} · {valueText('impressions', row.impressions)} impressões · CTR {valueText('ctr', row.ctr)}</li>)}</ul>
                : <p style={DOWN}>Nenhuma consulta elegível nas observações disponíveis.</p>}
            {seo.data && <details><summary>Páginas, variantes, hipóteses e tendências</summary>
                <pre style={{ whiteSpace: 'pre-wrap' }}>{JSON.stringify(seo.data.analysis, null, 2)}</pre></details>}
            <h3>Auditoria técnica</h3>
            <div style={ROW}><input style={INPUT_STYLE} aria-label="Caminhos da loja separados por vírgula" value={auditPaths} onChange={(event) => setAuditPaths(event.target.value)} />
                <button style={BUTTON} disabled={working} onClick={() => void runAudit()}>Auditar páginas</button></div>
            {audit && <pre style={{ whiteSpace: 'pre-wrap' }}>{JSON.stringify(audit, null, 2)}</pre>}
        </div>}
    </div>;
}

export function RcExecutive({ status }: { status: RcStatus }) {
    const period = emptyPeriod(28);
    const query = new URLSearchParams({ dataset: 'daily', ...period });
    const merchant = useAdminRead<ReportResult>(status.flags?.merchantReports ? BASE + '?source=merchant_reports&' + query : null);
    const ga4 = useAdminRead<ReportResult>(status.flags?.ga4Data ? BASE + '?source=ga4&' + query : null);
    const gaEvents = useAdminRead<FunnelReport>(status.flags?.ga4Data ? BASE + '?view=funnel&source=ga4&' + query : null);
    const sales = useAdminRead<Sales>(status.flags?.conversions ? CONVERSIONS + '?start=' + period.startDate + '&end=' + period.endDate : null);
    const operations = useAdminRead<OperationStatus>(BASE + '?view=operations');
    const leads = gaEvents.data?.funnel.find((row) => row.name === 'generate_lead')?.count;
    const alerts = operations.data?.alerts.filter((row) => !row.resolved_at).slice(0, 5) ?? [];
    return <section style={{ display: 'grid', gap: 10 }}>
        <h3 style={{ margin: '14px 0 0' }}>Indicadores comerciais · 28 dias</h3>
        <small style={DOWN}>{period.startDate} a {period.endDate} · Merchant Reports, GA4 e vendas confirmadas no painel</small>
        <Cards values={{
            impressões: merchant.data?.comparison.current.impressions ?? null,
            cliques: merchant.data?.comparison.current.clicks ?? null,
            ctr: merchant.data?.comparison.current.ctr ?? null,
            sessões: ga4.data?.comparison.current.sessions ?? null,
            leads: leads ?? null,
            'vendas confirmadas': sales.data?.summary?.confirmedSales ?? null,
            receita: sales.data?.summary ? MONEY.format(sales.data.summary.confirmedRevenue) : null,
        }} />
        {merchant.data && <Trend rows={merchant.data.daily.rows} metric="impressions" />}
        {alerts.length > 0 && <div style={CARD_STYLE}><h3>Alertas operacionais</h3><ul>
            {alerts.map((alert) => <li key={alert.alert_key}>{ALERTS[alert.kind] ?? alert.kind} · {alert.alert_key}</li>)}
        </ul></div>}
    </section>;
}

export function RcSales({ enabled }: { enabled: boolean }) {
    const [orderCode, setOrderCode] = useState('');
    const [paidAmount, setPaidAmount] = useState('');
    const [verified, setVerified] = useState(false);
    const [action, setAction] = useState('confirm');
    const [revision, setRevision] = useState(0);
    const [page, setPage] = useState(1);
    const [working, setWorking] = useState(false);
    const [feedback, setFeedback] = useState('');
    const period = emptyPeriod(28);
    const sales = useAdminRead<Sales>(enabled ? CONVERSIONS + '?page=' + page + '&start=' + period.startDate + '&end=' + period.endDate : null, revision);
    async function submit(event: React.FormEvent) {
        event.preventDefault();
        setWorking(true);
        const payload = action === 'observe' || action === 'resolve_unverified' ? { action: 'reconcile', decision: action }
            : action === 'send' ? { action: 'process', dryRun: false } : action === 'process' ? { action, dryRun: true } : { action };
        const result = await post<unknown>(CONVERSIONS, { ...payload, orderCode, paymentVerified: verified, paidAmount: Number(paidAmount) });
        setFeedback(result.ok ? 'Operação registrada. Confira o estado na listagem.' : result.error);
        if (result.ok) setRevision((value) => value + 1);
        setWorking(false);
    }
    if (!enabled) return <p style={CARD_STYLE}>Confirmação comercial desativada.</p>;
    const data = sales.data;
    return <div style={{ display: 'grid', gap: 12 }}>
        <Cards values={{ 'Vendas confirmadas · 28 dias': data?.summary?.confirmedSales ?? null,
            'Receita confirmada · 28 dias': data?.summary ? MONEY.format(data.summary.confirmedRevenue) : null }} />
        <form style={{ ...CARD_STYLE, ...ROW }} onSubmit={(event) => void submit(event)}>
            <input style={INPUT_STYLE} aria-label="Código do pedido" placeholder="Código do pedido" value={orderCode} onChange={(event) => setOrderCode(event.target.value)} required />
            <select style={INPUT_STYLE} aria-label="Operação comercial" value={action} onChange={(event) => setAction(event.target.value)}>
                <option value="confirm">Confirmar pagamento</option><option value="cancel">Cancelar</option>
                <option value="observe">Registrar confirmação observada</option>
                <option value="resolve_unverified">Reconciliar envio inconclusivo</option>
                <option value="process">Simular processamento</option>
                {data?.purchaseSendEnabled && <option value="send">Processar envio</option>}
            </select>
            {action === 'confirm' && <>
                <input style={INPUT_STYLE} type="number" step="0.01" min="0" aria-label="Valor pago em reais" placeholder="Valor pago em R$" required value={paidAmount} onChange={(event) => setPaidAmount(event.target.value)} />
                <label><input type="checkbox" required checked={verified} onChange={(event) => setVerified(event.target.checked)} /> Pagamento verificado</label>
            </>}
            <button style={BUTTON} disabled={working}>Aplicar</button>
            {feedback && <span role="status">{feedback}</span>}
        </form>
        {sales.loading && <p role="status">Carregando pedidos…</p>}
        {sales.error && <p role="alert">{sales.error}</p>}
        {data && <div style={{ ...CARD_STYLE, overflowX: 'auto' }}><table style={{ width: '100%' }}>
            <thead><tr>{['Pedido', 'Valor', 'Pagamento', 'Conversão', 'Tentativas'].map((text) => <th key={text} style={TABLE_TH_STYLE}>{text}</th>)}</tr></thead>
            <tbody>{data.items.map((row) => <tr key={row.orderCode}>
                <td style={TABLE_TD_STYLE}><button style={BUTTON} onClick={() => setOrderCode(row.orderCode)}>{row.orderCode}</button></td>
                <td style={TABLE_TD_STYLE}>{row.amount == null ? '—' : MONEY.format(row.amount)}</td>
                <td style={TABLE_TD_STYLE}>{row.paymentStatus}</td><td style={TABLE_TD_STYLE}>{row.status}</td><td style={TABLE_TD_STYLE}>{row.attempts}</td>
            </tr>)}</tbody></table>
            {!data.items.length && <p style={DOWN}>Nenhum pedido encontrado.</p>}
            <div style={ROW}><button style={BUTTON} disabled={page <= 1} onClick={() => setPage(page - 1)}>Anterior</button>
                <button style={BUTTON} disabled={page * data.pageSize >= data.total} onClick={() => setPage(page + 1)}>Próxima</button></div>
        </div>}
    </div>;
}

export function RcSettings({ status }: { status: RcStatus }) {
    return <div style={GRID}>{status.integrations?.map((item) => <section key={item.source} style={CARD_STYLE}>
        <h3>{SOURCES[item.source]}</h3>
        <p>{item.enabled ? item.configured ? 'Configurada · consulte a última coleta para verificar acesso' : 'Configuração pendente' : 'Desativada'}</p>
        <p style={DOWN}>{item.property ?? 'Propriedade ausente'}</p>
        <p>{item.source === 'merchant_reports' ? 'Habilite Merchant API e vincule a conta de serviço ao Merchant Center com acesso aos relatórios.'
            : item.source === 'search_console' ? 'Habilite Search Console API e adicione a conta de serviço à propriedade de domínio ou prefixo.'
            : 'Habilite Google Analytics Data API e atribua à conta de serviço acesso de leitura à propriedade GA4.'}</p>
    </section>)}</div>;
}

interface OperationStatus {
    alerts: { alert_key: string; kind: string; severity: string; resolved_at: string | null; evidence: unknown }[];
    jobs: { id: string; source: MetricSource; dataset: string; state: string; started_at: string; reported_rows: number; calls: number; latency_ms: number | null; error_code: string | null }[];
    streams: { source: MetricSource; dataset: string; last_attempt_at: string | null; last_complete_at: string | null }[];
    audit: { action: string; entity_type: string; created_at: string }[];
}
const ALERTS: Record<string, string> = {
    collection_failures: 'Falhas de coleta repetidas', stale_source: 'Fonte desatualizada',
    performance_decline: 'Queda de impressões no período',
    partial_coverage: 'Cobertura parcial', call_budget: 'Limite de chamadas próximo',
    google_disapproval: 'Reprovação no Google', catalog_divergence: 'Divergência de catálogo',
    stalled_conversion: 'Conversão pendente de revisão', logistics_gaps: 'Pendência logística',
};
const dateTime = (date: string | null) => date ? new Date(date).toLocaleString('pt-BR') : '—';

export function RcOperations({ automation, auditOnly = false }: { automation: boolean; auditOnly?: boolean }) {
    const [revision, setRevision] = useState(0);
    const [task, setTask] = useState('alerts');
    const [working, setWorking] = useState(false);
    const [result, setResult] = useState<unknown>();
    const status = useAdminRead<OperationStatus>(BASE + '?view=' + (auditOnly ? 'audit' : 'operations'), revision);
    async function run(dryRun: boolean) {
        setWorking(true);
        const response = await post<unknown>(BASE, { action: 'operation', task, dryRun });
        setResult(response.ok ? response.data : response.error);
        setWorking(false);
        if (response.ok && !dryRun) setRevision((value) => value + 1);
    }
    const data = status.data;
    return <section style={{ display: 'grid', gap: 12 }}>
        {status.loading && <p role="status">Carregando operações…</p>}
        {status.error && <p role="alert">{status.error}</p>}
        {!auditOnly && <>
            <div style={CARD_STYLE}>
                <h3>Automações</h3>
                <p style={DOWN}>{automation ? 'As operações podem ser executadas pelo painel. Consulte o agendador para verificar a próxima execução.' : 'Automação desativada.'}</p>
                {automation && <div style={ROW}>
                    <select style={INPUT_STYLE} aria-label="Rotina" value={task} onChange={(event) => setTask(event.target.value)}>
                        <option value="alerts">Avaliar alertas</option><option value="official_sync">Sincronizar Merchant oficial</option>
                        <option value="recalculate">Recalcular inteligência</option><option value="conversions">Processar conversões</option>
                        <option value="retention">Retenção de métricas RC</option><option value="beta_retention">Retenção Beta</option>
                    </select>
                    <button style={BUTTON} disabled={working} onClick={() => void run(true)}>Simular</button>
                    <button style={BUTTON} disabled={working} onClick={() => void run(false)}>Executar</button>
                </div>}
                {result !== undefined && <pre style={{ whiteSpace: 'pre-wrap' }} role="status">{typeof result === 'string' ? result : JSON.stringify(result, null, 2)}</pre>}
            </div>
            <div style={CARD_STYLE}>
                <h3>Alertas</h3>
                {data?.alerts.filter((row) => !row.resolved_at).length ? <ul>{data.alerts.filter((row) => !row.resolved_at).map((row) =>
                    <li key={row.alert_key}><strong>{ALERTS[row.kind] ?? row.kind}</strong> · {row.alert_key} · {row.severity}</li>)}</ul>
                    : <p style={DOWN}>{data ? 'Nenhum alerta em aberto.' : 'Aguardando avaliação.'}</p>}
            </div>
            {!!data?.streams.length && <div style={{ ...CARD_STYLE, overflowX: 'auto' }}><h3>Atualidade das fontes</h3>
                <table style={{ width: '100%' }}><thead><tr>{['Fonte', 'Relatório', 'Última tentativa', 'Última coleta completa'].map((name) =>
                    <th key={name} style={TABLE_TH_STYLE}>{name}</th>)}</tr></thead>
                    <tbody>{data.streams.map((row, index) => <tr key={index}>
                        <td style={TABLE_TD_STYLE}>{SOURCES[row.source]}</td><td style={TABLE_TD_STYLE}>{DATASETS[row.dataset] ?? row.dataset}</td>
                        <td style={TABLE_TD_STYLE}>{dateTime(row.last_attempt_at)}</td><td style={TABLE_TD_STYLE}>{dateTime(row.last_complete_at)}</td>
                    </tr>)}</tbody></table>
            </div>}
            <div style={{ ...CARD_STYLE, overflowX: 'auto' }}>
                <h3>Histórico de coleta</h3>
                {data?.jobs.length ? <table style={{ width: '100%' }}><thead><tr>
                    {['Fonte', 'Início', 'Estado', 'Registros', 'Chamadas', 'Latência', 'Erros'].map((name) => <th key={name} style={TABLE_TH_STYLE}>{name}</th>)}
                </tr></thead><tbody>{data.jobs.map((job) => <tr key={job.id}>
                    <td style={TABLE_TD_STYLE}>{SOURCES[job.source]} · {DATASETS[job.dataset] ?? job.dataset}</td>
                    <td style={TABLE_TD_STYLE}>{dateTime(job.started_at)}</td><td style={TABLE_TD_STYLE}>{statusLabel(job.state)}</td>
                    <td style={TABLE_TD_STYLE}>{job.reported_rows}</td><td style={TABLE_TD_STYLE}>{job.calls}</td>
                    <td style={TABLE_TD_STYLE}>{job.latency_ms == null ? '—' : NUMBER.format(job.latency_ms) + ' ms'}</td>
                    <td style={TABLE_TD_STYLE}>{job.error_code ?? '—'}</td>
                </tr>)}</tbody></table> : <p style={DOWN}>Nenhuma execução registrada.</p>}
            </div>
        </>}
        {auditOnly && <div style={CARD_STYLE}><h3>Auditoria administrativa</h3>
            {data?.audit.length ? <ul>{data.audit.map((row, index) => <li key={index}>{dateTime(row.created_at)} · {row.action} · {row.entity_type}</li>)}</ul>
                : <p style={DOWN}>Nenhum registro de auditoria disponível.</p>}
        </div>}
    </section>;
}
