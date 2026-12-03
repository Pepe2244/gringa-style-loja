import type { NextRequest } from 'next/server';
import { createSupabaseAdminClient } from '@/lib/supabase-admin';
import { COLLECTOR_DATASETS } from '@/lib/merchant-rc/collectors';
import { parseReportRequest, readCollectorContext, runMetricCollection, SOURCE_FLAGS } from '@/lib/merchant-rc/collection-service';
import { resolveMerchantRcFlags } from '@/lib/merchant-rc/flags';
import { readMetricReport } from '@/lib/merchant-rc/report-service';
import { equivalentPreviousPeriod, hasConsolidatedReportSample, metricsCsv, summarizeDaily } from '@/lib/merchant-rc/report-view';
import { auditStorefrontSeo } from '@/lib/merchant-rc/seo-audit';
import { analyzeSearchConsole } from '@/lib/merchant-rc/seo-intelligence';
import { executeOperation, parseOperation } from '@/lib/merchant-rc/operations';
import { siteConfig } from '@/lib/site-config';
import { resolveMerchantOffer } from '@/lib/merchant';
import { getActiveCampaign } from '@/lib/campaign-service';
import { guardIntelligenceRequest, jsonFail, jsonOk } from '../shared';
import { isSameOrigin } from '../validation';

export const dynamic = 'force-dynamic';

function boundedInteger(value: string | null, fallback: number, maximum: number) {
    if (!value) return fallback;
    const number = Number(value);
    return Number.isInteger(number) && number > 0 && number <= maximum ? number : null;
}

async function readIntegrations(client: ReturnType<typeof createSupabaseAdminClient>) {
    return Promise.all(Object.keys(SOURCE_FLAGS).map(async (key) => {
        const source = key as keyof typeof SOURCE_FLAGS;
        const { property, configured, enabled } = await readCollectorContext(client, source);
        return { source, property, configured, enabled, datasets: COLLECTOR_DATASETS[source] };
    }));
}

export async function GET(request: NextRequest) {
    const blocked = await guardIntelligenceRequest();
    if (blocked) return blocked;
    const flags = resolveMerchantRcFlags();
    if (!flags.enabled) return jsonOk({ enabled: false });

    try {
        const client = createSupabaseAdminClient();
        const query = request.nextUrl.searchParams;
        const view = query.get('view');
        if (view === 'status') return jsonOk({ enabled: true, flags, integrations: await readIntegrations(client) });
        if (view === 'operations' || view === 'audit') {
            const { data, error } = await client.rpc('read_merchant_rc_operations');
            if (error) return jsonFail('O monitoramento requer as migrations da RC.', 503, 'tables_missing');
            return jsonOk(data);
        }
        const input = parseReportRequest(Object.fromEntries(query));
        if (!input) return jsonFail('Selecione uma fonte, um relatório e um período de até 90 dias.', 400, 'invalid_input');
        if (view === 'ranking' && input.source === 'merchant_reports') {
            const context = await readCollectorContext(client, input.source);
            if (!context.enabled || !context.property) return jsonOk([]);
            const { data, error } = await client.rpc('read_merchant_rc_product_ranking', {
                p_property: context.property, p_starts: input.startDate, p_ends: input.endDate,
            });
            if (error) return jsonFail('Ranking indisponível.', 500, 'internal');
            return jsonOk(data);
        }
        if (view === 'funnel' && input.source === 'ga4') {
            const eventNames = ['view_item', 'add_to_cart', 'view_cart', 'remove_from_cart', 'begin_checkout',
                'shipping_quote', 'generate_lead', 'whatsapp_click'];
            const events = await readMetricReport(client, { ...input, dataset: 'events' }, { eventNames, pageSize: 1000 });
            const funnel = eventNames.map((name) => ({
                name,
                count: hasConsolidatedReportSample(events)
                    ? summarizeDaily(events.rows.filter((row) => row.dimensions.eventName === name)).eventCount : null,
            }));
            return jsonOk({ funnel, state: events.state, lastCompleteAt: events.lastCompleteAt });
        }
        const page = boundedInteger(query.get('page'), 1, 10_000);
        const productId = boundedInteger(query.get('productId'), 0, Number.MAX_SAFE_INTEGER);
        const filter = query.get('q')?.trim().slice(0, 80) || undefined;
        if (page === null || productId === null) return jsonFail('Página ou produto inválido.', 400, 'invalid_input');

        const previous = equivalentPreviousPeriod(input.startDate, input.endDate);
        if (view === 'seo' && input.source === 'search_console') {
            const [daily, previousDaily, pages, previousPages, queries, queryPages, products] = await Promise.all([
                readMetricReport(client, { ...input, dataset: 'daily' }, { pageSize: 1000 }),
                readMetricReport(client, { ...input, ...previous, dataset: 'daily' }, { pageSize: 1000 }),
                readMetricReport(client, { ...input, dataset: 'pages' }, { pageSize: 1000 }),
                readMetricReport(client, { ...input, ...previous, dataset: 'pages' }, { pageSize: 1000 }),
                readMetricReport(client, { ...input, dataset: 'queries' }, { pageSize: 1000 }),
                readMetricReport(client, { ...input, dataset: 'query_pages' }, { pageSize: 1000 }),
                client.from('produtos').select('slug').not('slug', 'is', null).limit(500),
            ]);
            if (products.error) return jsonFail('Não foi possível ler o catálogo.', 500, 'internal');
            const completeSample = (report: typeof daily) => hasConsolidatedReportSample(report) ? report.rows : undefined;
            return jsonOk({
                coverage: { daily: daily.state, pages: pages.state, queries: queries.state, queryPages: queryPages.state },
                analysis: analyzeSearchConsole({
                    daily: completeSample(daily), previousDaily: completeSample(previousDaily),
                    pages: completeSample(pages), previousPages: completeSample(previousPages),
                    queries: completeSample(queries), queryPages: completeSample(queryPages),
                    catalogPages: (products.data ?? []).flatMap(({ slug }) => slug ? [new URL('/produto/' + slug, siteConfig.appUrl).href] : []),
                }),
            });
        }

        const options = { page, productId, filter, descending: query.get('sort') !== 'asc' };
        if (view === 'csv') {
            const report = await readMetricReport(client, input, { ...options, page: 1, pageSize: 1000 });
            if (report.total > report.rows.length) {
                return jsonFail('Reduza o período ou aplique filtros para exportar até 1.000 registros.', 400, 'invalid_input');
            }
            return new Response('\uFEFF' + metricsCsv(report.rows), {
                headers: {
                    'Content-Type': 'text/csv; charset=utf-8', 'Cache-Control': 'no-store',
                    'Content-Disposition': 'attachment; filename="merchant-report.csv"',
                },
            });
        }
        const [report, daily, prior] = await Promise.all([
            readMetricReport(client, input, options),
            readMetricReport(client, { ...input, dataset: 'daily' }, { pageSize: 1000 }),
            readMetricReport(client, { ...input, ...previous, dataset: 'daily' }, { pageSize: 1000 }),
        ]);
        const aggregate = (period: typeof daily) => hasConsolidatedReportSample(period)
            ? summarizeDaily(period.rows) : {};
        return jsonOk({ report, daily, comparison: { previous, current: aggregate(daily), previousTotals: aggregate(prior), previousState: prior.state } });
    } catch {
        return jsonFail('Não foi possível consultar os dados da Merchant RC.', 500, 'internal');
    }
}

export async function POST(request: NextRequest) {
    const blocked = await guardIntelligenceRequest();
    if (blocked) return blocked;
    if (!isSameOrigin(request.headers.get('origin'), request.headers.get('host'))) {
        return jsonFail('Origem da requisição não permitida.', 403, 'unauthorized');
    }
    const flags = resolveMerchantRcFlags();
    if (!flags.enabled) return jsonFail('Merchant RC desativada.', 503, 'beta_disabled');
    const raw = await request.text();
    if (raw.length > 8192) return jsonFail('Requisição acima do limite.', 413, 'invalid_input');
    let payload;
    try {
        payload = JSON.parse(raw);
    } catch {
        return jsonFail('Corpo JSON inválido.', 400, 'invalid_input');
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return jsonFail('Operação inválida.', 400, 'invalid_input');
    }

    try {
        const client = createSupabaseAdminClient();
        if (payload.action === 'operation') {
            if (!flags.automation) return jsonFail('Automação desativada.', 503, 'beta_disabled');
            const operation = parseOperation(payload);
            if (!operation) return jsonFail('Operação inválida.', 400, 'invalid_input');
            return jsonOk(await executeOperation(client, operation, 'admin_manual'));
        }
        if (payload.action === 'collect') {
            const input = parseReportRequest(payload);
            if (!input) return jsonFail('Relatório ou período inválido.', 400, 'invalid_input');
            return jsonOk(await runMetricCollection(client, input, payload.dryRun !== false));
        }
        if (payload.action === 'seo_audit') {
            if (!flags.searchConsole) return jsonFail('Inteligência SEO desativada.', 503, 'beta_disabled');
            const paths = Array.isArray(payload.paths) && payload.paths.length <= 10
                ? payload.paths.filter((path: unknown): path is string => typeof path === 'string' && path.length <= 250) : [];
            if (payload.dryRun !== false) return jsonOk({ state: 'planned', paths });
            const slugs = paths.flatMap((path: string) => {
                const match = path.match(/^\/produto\/([a-z0-9-]{1,200})\/?$/i);
                return match ? [match[1]] : [];
            });
            const catalog = {};
            if (slugs.length) {
                const [products, campaign] = await Promise.all([
                    client.from('produtos').select('*').in('slug', slugs),
                    getActiveCampaign(),
                ]);
                if (products.error) return jsonFail('Não foi possível consultar o catálogo.', 500, 'internal');
                for (const product of products.data ?? []) {
                    const offer = resolveMerchantOffer(product, { activeCampaign: campaign });
                    Object.assign(catalog, {
                        ['/produto/' + offer.slug]: { price: offer.effectivePrice, currency: 'BRL', availability: offer.availability },
                    });
                }
            }
            return jsonOk(await auditStorefrontSeo({ origin: siteConfig.appUrl, paths, catalog }));
        }
        return jsonFail('Operação inválida.', 400, 'invalid_input');
    } catch {
        return jsonFail('Falha ao executar a operação da Merchant RC.', 500, 'internal');
    }
}
