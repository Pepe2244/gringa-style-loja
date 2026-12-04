import test from 'node:test';
import assert from 'node:assert/strict';
import { collectConfiguredMetrics, collectGoogleMetrics, type MetricCollectionInput } from '../lib/merchant-rc/collectors.ts';
import { auditStorefrontSeo } from '../lib/merchant-rc/seo-audit.ts';
import { analyzeSearchConsole, summarizeSearchRows } from '../lib/merchant-rc/seo-intelligence.ts';

const day = '2026-11-20';
const merchant: MetricCollectionInput = { source: 'merchant_reports', property: '123456', dataset: 'product', startDate: day, endDate: day };
const search: MetricCollectionInput = { ...merchant, source: 'search_console', property: 'sc-domain:example.test', dataset: 'daily' };
const ga4: MetricCollectionInput = { ...merchant, source: 'ga4', property: '123456', dataset: 'events' };
const fakeToken = 'fixture-token';
const noSleep = async () => {};
const json = (data: unknown) => Response.json(data);

function merchantRow(overrides: Record<string, unknown> = {}) {
    return { productPerformanceView: {
        date: { year: 2026, month: 11, day: 20 }, marketingMethod: 'ORGANIC', customerCountryCode: 'BR',
        storeType: 'ONLINE_STORE', offerId: 'shared-id', clicks: '0', impressions: '31', clickThroughRate: 0,
        ...overrides,
    } };
}

test('Merchant Reports follows nextPageToken and associates the complete local context', async () => {
    const calls: unknown[] = [];
    const result = await collectGoogleMetrics(merchant, fakeToken, {
        fetchImpl: async (url, init) => {
            assert.equal(String(url), 'https://merchantapi.googleapis.com/reports/v1/accounts/123456/reports:search');
            assert.equal(init?.method, 'POST');
            assert.equal(init?.redirect, 'error');
            const body = JSON.parse(String(init?.body));
            assert.match(body.query, /FROM product_performance_view WHERE date BETWEEN '2026-11-20' AND '2026-11-20'/);
            assert.doesNotMatch(body.query, /conversion/);
            calls.push(body.pageToken);
            return body.pageToken ? json({ results: [merchantRow({ customerCountryCode: 'AR', clicks: undefined })] })
                : json({ results: [merchantRow()], nextPageToken: 'page-two' });
        },
        identities: [{
            accountId: '123456', country: 'BR', offerId: 'shared-id', storeType: 'ONLINE_STORE', marketingMethod: 'ORGANIC',
            productName: 'accounts/123456/products/pt~BR~shared-id', productId: 12,
        }],
    });
    assert.deepEqual(calls, [undefined, 'page-two']);
    assert.equal(result.state, 'succeeded');
    assert.equal(result.rows[0].productId, 12);
    assert.equal(result.rows[0].metrics.clicks, 0);
    assert.equal(result.rows[1].productId, undefined);
    assert.equal(result.rows[1].metrics.clicks, null);
});

test('Merchant organic conversions preserve currency and dates from the returned segments', async () => {
    const result = await collectGoogleMetrics({ ...merchant, dataset: 'organic_conversions' }, fakeToken, {
        fetchImpl: async (_url, init) => {
            assert.match(JSON.parse(String(init?.body)).query, /marketing_method = 'ORGANIC'/);
            return json({ results: [merchantRow({ conversions: 1.25, conversionRate: 0.01, conversionValue: {
                amountMicros: '1500000', currencyCode: 'BRL',
            } })] });
        },
    });
    assert.equal(result.state, 'succeeded');
    assert.equal(result.rows[0].metrics.conversionValue, 1.5);
    assert.equal(result.rows[0].dimensions.currency, 'BRL');
});

test('Merchant Reports handles non-finite Proto3 JSON ratio metrics as null while rejecting invalid metrics', async () => {
    const ratios = await collectGoogleMetrics(merchant, fakeToken, {
        fetchImpl: async () => json({
            results: [
                merchantRow({ offerId: 'zero-ctr', clicks: '0', impressions: '10', clickThroughRate: 0 }),
                merchantRow({ offerId: 'nan-ctr', clicks: '0', impressions: '0', clickThroughRate: 'NaN' }),
                merchantRow({ offerId: 'inf-ctr', clicks: '1', impressions: '0', clickThroughRate: 'Infinity' }),
                merchantRow({ offerId: 'neg-inf-ctr', clicks: '0', impressions: '0', clickThroughRate: '-Infinity' }),
                merchantRow({ offerId: 'missing-ctr', clicks: '0', impressions: '0', clickThroughRate: undefined }),
            ],
        }),
    });
    assert.equal(ratios.state, 'succeeded');
    assert.deepEqual(ratios.rows.map((row) => row.metrics.ctr), [0, null, null, null, null]);

    const conversionRatios = await collectGoogleMetrics({ ...merchant, dataset: 'organic_conversions' }, fakeToken, {
        fetchImpl: async () => json({
            results: [
                merchantRow({ offerId: 'nan-conv-rate', clicks: '0', impressions: '0', clickThroughRate: 'NaN', conversions: 0, conversionRate: 'NaN' }),
            ],
        }),
    });
    assert.equal(conversionRatios.state, 'succeeded');
    assert.equal(conversionRatios.rows[0].metrics.ctr, null);
    assert.equal(conversionRatios.rows[0].metrics.conversionRate, null);

    const invalidCtr = await collectGoogleMetrics(merchant, fakeToken, {
        fetchImpl: async () => json({ results: [merchantRow({ clickThroughRate: 'not-a-number' })] }),
    });
    const invalidClicks = await collectGoogleMetrics(merchant, fakeToken, {
        fetchImpl: async () => json({ results: [merchantRow({ clicks: 'NaN' })] }),
    });
    const invalidSearch = await collectGoogleMetrics(search, fakeToken, {
        fetchImpl: async () => json({ rows: [{ keys: [day], clicks: 0, impressions: 0, ctr: 'NaN', position: 1 }] }),
    });
    assert.deepEqual([invalidCtr.errorCode, invalidClicks.errorCode, invalidSearch.errorCode], ['invalid_metric', 'invalid_metric', 'invalid_metric']);
});

test('Merchant Reports rejects circular pages, duplicate identities in reports and out-of-range dates', async () => {
    const cycle = await collectGoogleMetrics(merchant, fakeToken, { fetchImpl: async () => json({ nextPageToken: 'cycle' }) });
    const duplicate = await collectGoogleMetrics(merchant, fakeToken, { fetchImpl: async () => json({ results: [merchantRow(), merchantRow()] }) });
    const badDate = await collectGoogleMetrics(merchant, fakeToken, { fetchImpl: async () => json({ results: [merchantRow({ date: { year: 2026, month: 11, day: 31 } })] }) });
    assert.deepEqual([cycle.errorCode, duplicate.errorCode, badDate.errorCode], ['pagination_loop', 'duplicate_row', 'invalid_row_date']);
    assert.equal(cycle.calls, 2);
});

test('Report transport maps 401, 403, 404, 429, 5xx, invalid JSON, timeout and call budget', async () => {
    for (const status of [401, 403, 404, 429, 503]) {
        const result = await collectGoogleMetrics(merchant, fakeToken, {
            fetchImpl: async () => new Response('secret echoed by source', { status }),
            sleep: noSleep,
        });
        assert.equal(result.errorCode, `http_${status}`);
        assert.equal(result.state, status >= 429 ? 'failed' : 'no_access');
        assert.equal(result.calls, status >= 429 ? 3 : 1);
        assert.doesNotMatch(JSON.stringify(result), /secret/);
    }
    const rateLimited = await collectGoogleMetrics(merchant, fakeToken, {
        fetchImpl: async () => new Response('', { status: 429, headers: { 'Retry-After': '60' } }),
        sleep: async () => { assert.fail('provider wait exceeds worker budget'); },
    });
    assert.equal(rateLimited.calls, 1);
    assert.equal(rateLimited.errorCode, 'http_429');
    const invalid = await collectGoogleMetrics(merchant, fakeToken, { fetchImpl: async () => new Response('{') });
    assert.equal(invalid.errorCode, 'invalid_json');
    const timeout = await collectGoogleMetrics(merchant, fakeToken, {
        fetchImpl: async () => { throw new DOMException('mock timeout', 'TimeoutError'); },
        sleep: noSleep,
    });
    assert.equal(timeout.errorCode, 'timeout');
    const limited = await collectGoogleMetrics(merchant, fakeToken, {
        maxCalls: 1, fetchImpl: async () => json({ nextPageToken: 'resumable' }),
    });
    assert.equal(limited.state, 'partial');
    assert.deepEqual(limited.rows, []);
});

test('Search Console sends isolated date-granular provisional and appearance requests', async () => {
    const fresh = await collectGoogleMetrics({ ...search, dataset: 'provisional_daily' }, fakeToken, {
        fetchImpl: async (url, init) => {
            assert.match(String(url), /sc-domain%3Aexample\.test/);
            const body = JSON.parse(String(init?.body));
            assert.equal(body.dataState, 'all');
            assert.deepEqual(body.dimensions, ['date']);
            return json({ rows: [{ keys: [day], clicks: 1, impressions: 2, ctr: 0.5, position: 4 }],
                metadata: { first_incomplete_date: day }, responseAggregationType: 'byProperty' });
        },
    });
    assert.equal(fresh.coverage.firstIncompleteDate, day);
    assert.equal(fresh.coverage.provisional, true);
    assert.equal(fresh.rows[0].metrics.position, 4);

    const appearance = await collectGoogleMetrics({ ...search, dataset: 'appearances', property: 'https://example.test/' }, fakeToken, {
        fetchImpl: async (url, init) => {
            assert.match(String(url), /https%3A%2F%2Fexample\.test%2F/);
            const body = JSON.parse(String(init?.body));
            assert.equal(body.dataState, 'final');
            assert.deepEqual(body.dimensions, ['searchAppearance']);
            return json({ rows: [{ keys: ['PRODUCT_SNIPPETS'], clicks: 0, impressions: 10 }] });
        },
    });
    assert.equal(appearance.coverage.overlappingDimensions, true);
    assert.equal(appearance.rows[0].date, day);
});

test('Search Console distinguishes provider-observed limits, privacy exclusions and absent daily reports', async () => {
    const detail = await collectGoogleMetrics({ ...search, dataset: 'queries' }, fakeToken, {
        fetchImpl: async () => json({ rows: [
            { keys: [day, 'ferramentas soldagem'], clicks: 2, impressions: 150 },
            { keys: [day, 'pessoa@example.test'], clicks: 1, impressions: 100 },
        ] }),
    });
    assert.equal(detail.coverage.scope, 'provider_observed');
    assert.equal(detail.coverage.privacyExcludedRows, 1);
    assert.equal(detail.rows.length, 1);
    assert.doesNotMatch(JSON.stringify(detail), /pessoa/);
    const empty = await collectGoogleMetrics(search, fakeToken, { fetchImpl: async () => json({}) });
    assert.equal(empty.coverage.observedDays, 0);
    assert.equal(summarizeSearchRows(empty.rows).clicks, null);
});

const gaCompatibility = {
    dimensionCompatibilities: ['date', 'eventName'].map((apiName) => ({ dimensionMetadata: { apiName }, compatibility: 'COMPATIBLE' })),
    metricCompatibilities: [{ metricMetadata: { apiName: 'eventCount' }, compatibility: 'COMPATIBLE' }],
};
const gaReport = {
    dimensionHeaders: [{ name: 'date' }, { name: 'eventName' }],
    metricHeaders: [{ name: 'eventCount' }],
    rowCount: 1,
    rows: [{
        dimensionValues: [{ value: '20261120' }, { value: 'whatsapp_click' }], metricValues: [{ value: '13' }],
    }],
};
test('GA4 validates compatibility and flags thresholds without converting clicks to sales', async () => {
    const result = await collectGoogleMetrics(ga4, fakeToken, {
        fetchImpl: async (url) => String(url).endsWith(':checkCompatibility')
            ? json(gaCompatibility) : json({ ...gaReport, metadata: { subjectToThresholding: true, currencyCode: 'BRL' } }),
    });
    assert.equal(result.state, 'partial');
    assert.equal(result.coverage.thresholded, true);
    assert.equal(result.rows[0].dimensions.eventName, 'whatsapp_click');
    assert.deepEqual(result.rows[0].metrics, { eventCount: 13 });
    const unsupported = await collectGoogleMetrics(ga4, fakeToken, { fetchImpl: async () => json({}) });
    assert.equal(unsupported.state, 'unsupported');
    assert.equal(unsupported.calls, 1);
    const missing = await collectGoogleMetrics(ga4, fakeToken, {
        fetchImpl: async (url) => String(url).endsWith(':checkCompatibility') ? json(gaCompatibility)
            : json({ ...gaReport, rowCount: 2 }),
    });
    assert.equal(missing.errorCode, 'duplicate_row');
});

test('Configured collectors prevent contact under feature and kill switches and missing credentials', async () => {
    const fetchImpl = async (): Promise<Response> => assert.fail('unexpected outbound request');
    const disabled = await collectConfiguredMetrics(merchant, { env: {}, fetchImpl });
    assert.equal(disabled.errorCode, 'integration_disabled');
    const active = { MERCHANT_3_STABLE_ENABLED: 'true', MERCHANT_3_RC_MERCHANT_REPORTS_ENABLED: 'true', GOOGLE_MERCHANT_ID: merchant.property };
    const configuration = await collectConfiguredMetrics(merchant, { env: active, fetchImpl });
    assert.equal(configuration.errorCode, 'integration_unconfigured');
    const killed = await collectConfiguredMetrics(merchant, { env: { ...active, MERCHANT_3_RC_KILL_SWITCH: 'true' }, fetchImpl });
    assert.equal(killed.errorCode, 'integration_disabled');
});

test('SEO uses weighted statistics and treats cannibalization as a hypothesis', () => {
    const row = (clicks: number, impressions: number, position: number, dimensions: Record<string, string> = {}) =>
        ({ date: day, dimensions, metrics: { clicks, impressions, position } });
    const first = row(1, 10, 10);
    const second = row(10, 1000, 20);
    assert.deepEqual(summarizeSearchRows([first, second]), {
        clicks: 11, impressions: 1010, ctr: 11 / 1010, position: 20100 / 1010,
    });
    const page = 'https://example.test/produto/maquina';
    const alternate = 'http://example.test/produto/maquina';
    const other = 'https://example.test/produto/ferramenta';
    const insight = analyzeSearchConsole({
        daily: [first, second],
        pages: [row(1, 60, 10, { page }), row(1, 60, 10, { page: alternate })],
        queryPages: [row(1, 100, 10, { page, query: 'solda' }), row(2, 70, 5, { page: other, query: 'solda' })],
        catalogPages: [page, other],
    });
    assert.equal(insight.pageVariants.length, 1);
    assert.deepEqual(insight.pagesWithoutObservedVisibility, [other]);
    assert.equal(insight.cannibalizationHypotheses[0].state, 'hypothesis');
});

test('Technical SEO audits a local fixture and avoids redirect following and arbitrary paths', async () => {
    const origin = 'https://example.test';
    const path = '/produto/maquina';
    const product = JSON.stringify({ '@type': 'Product', offers: { price: '125.00', priceCurrency: 'BRL', availability: 'https://schema.org/InStock' } });
    const fixtures: Record<string, string> = {
        '/sitemap.xml': `<urlset><url><loc>${origin}${path}</loc></url></urlset>`,
        '/robots.txt': 'User-agent: Googlebot\nDisallow: /produto/*\nAllow: /produto/maquina$',
        '/api/google-feed': `<rss><channel><item><g:link>${origin}${path}</g:link><g:price>125.00 BRL</g:price><g:availability>in_stock</g:availability></item></channel></rss>`,
        [path]: `<html><head><link rel="canonical" href="${origin}${path}"><title>Máquina</title><meta name="description" content="Ferramenta industrial"><script type="application/ld+json">${product}</script></head><body><a href="/loja">Loja</a></body></html>`,
    };
    const summary = await auditStorefrontSeo({
        origin, paths: [path],
        catalog: { [path]: { price: 125, currency: 'BRL', availability: 'in_stock' } },
        fetchImpl: async (input, init) => {
            const url = new URL(String(input));
            assert.equal(url.origin, origin);
            assert.equal(init?.redirect, 'manual');
            return new Response(fixtures[url.pathname]);
        },
    });
    for (const check of ['canonical', 'sitemap', 'schema', 'metadata', 'indexability',
        'catalogComparedToFeed', 'catalogComparedToPage', 'pageComparedToFeed'] as const) {
        assert.equal(summary.pages[0][check], 'pass', check);
    }
    assert.deepEqual(summary.pages[0].links, ['/loja']);
    await assert.rejects(auditStorefrontSeo({
        origin, paths: ['//other.example/admin'], fetchImpl: async () => assert.fail('unexpected fetch'),
    }), /invalid_audit_paths/);
});
