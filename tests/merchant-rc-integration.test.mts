import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveMerchantRcFlags } from '../lib/merchant-rc/flags.ts';
import { equivalentPreviousPeriod, hasConsolidatedReportSample, metricsCsv, reportPeriodState, summarizeDaily, type ReportPage } from '../lib/merchant-rc/report-view.ts';
import { calculateRcCommercial, findRcCommercialRecommendations, type CommercialEvidence } from '../lib/merchant-rc/commercial-score.ts';
import { commercialComparison, compareCommercialPeriods } from '../lib/merchant-rc/commercial-comparability.ts';

const now = '2026-12-03T12:00:00Z';
const traffic = { product_id: 1, recent: true, impressions: 600, clicks: 3, observed_days: 24 };
const sample = (): CommercialEvidence => ({
    start: '2026-11-03', end: '2026-11-30',
    coverage: { merchant_reports: { current_days: 28, prior_days: 28, collected_at: now } },
    traffic: [traffic, { ...traffic, recent: false, impressions: 1200 }], ga4: [], seo: [], sales: [],
});

test('RC and Stable start disabled and independently gate scheduling and outgoing purchases', () => {
    assert.equal(Object.values(resolveMerchantRcFlags({})).some(Boolean), false);
    const env = {
        MERCHANT_3_RC_ENABLED: 'true',
        MERCHANT_3_RC_AUTOMATION_ENABLED: 'true',
        MERCHANT_3_RC_CRON_ENABLED: 'true',
        MERCHANT_3_RC_CONVERSIONS_ENABLED: 'true',
        MERCHANT_3_RC_GA4_PURCHASE_SEND_ENABLED: 'true',
    };
    assert.equal(resolveMerchantRcFlags(env).cron, false);
    assert.equal(resolveMerchantRcFlags(env).purchaseSend, false);
    assert.equal(resolveMerchantRcFlags({ ...env, MERCHANT_3_STABLE_ENABLED: 'true' }).cron, true);
    assert.equal(resolveMerchantRcFlags({ ...env, MERCHANT_3_STABLE_ENABLED: 'true' }).purchaseSend, true);
    assert.equal(Object.values(resolveMerchantRcFlags({ ...env, MERCHANT_3_RC_KILL_SWITCH: 'true' })).some(Boolean), false);
});

test('report aggregation keeps observed zero and absent data distinct, weighting CTR and position', () => {
    const date = '2026-12-01';
    const row = (metrics: Record<string, number | null>) => ({ date, dimensions: {}, metrics });
    assert.equal(summarizeDaily([]).clicks, null);
    assert.equal(summarizeDaily([row({ clicks: 0, impressions: 100 })]).ctr, 0);
    assert.equal(summarizeDaily([row({ clicks: null, impressions: 100 })]).ctr, null);
    const combined = summarizeDaily([row({ clicks: 40, impressions: 90, position: 2 }),
        row({ clicks: 10, impressions: 10, position: 12 })]);
    assert.equal(combined.ctr, 0.5);
    assert.equal(combined.position, 3);
    assert.deepEqual(equivalentPreviousPeriod('2026-11-24', '2026-11-30'), { startDate: '2026-11-17', endDate: '2026-11-23' });
});

test('CSV quotes provider dimensions and neutralizes formulas without changing negative numeric metrics', () => {
    const csv = metricsCsv([{ date: '2026-12-01', dimensions: { query: ' =WEBSERVICE("x")' }, metrics: { trend: -2 } }]);
    assert.match(csv, /"' =WEBSERVICE\(""x""\)"/);
    assert.match(csv, /,"-2"$/);
});

test('commercial scoring abstains for new products and insufficient consolidated coverage', () => {
    const mature = { id: 1, createdAt: '2026-01-01T00:00:00Z' };
    const available = calculateRcCommercial(sample(), [mature], now).get(1)!;
    assert.ok(available.commercial.score !== null);
    assert.equal(available.commercial.metricsUsed.verifiedConversions, null);
    assert.deepEqual(findRcCommercialRecommendations(1, available, 90, now).map((row) => row.ruleId),
        ['merchant_rc_low_ctr', 'merchant_rc_visibility_decline']);
    const inputs = sample();
    inputs.coverage.merchant_reports!.current_days = 14;
    inputs.coverage.merchant_reports!.stale_days = 14;
    assert.equal(calculateRcCommercial(inputs, [mature], now).get(1)?.commercial.score, null);
    assert.equal(calculateRcCommercial(sample(), [{ id: 1, createdAt: now }], now).get(1)?.commercial.score, null);
    assert.equal(calculateRcCommercial(sample(), [{ id: 1, createdAt: null }], now).get(1)?.commercial.score, null);
});

test('historical consolidated periods remain valid and provisional/partial rows never feed comparison totals', () => {
    const report: ReportPage = {
        source: 'search_console', dataset: 'daily', startDate: '2026-11-01', endDate: '2026-11-01',
        rows: [{ date: '2026-11-01', dimensions: {}, metrics: { clicks: 3 }, quality: 'consolidated' }],
        total: 1, page: 1, pages: 1, state: 'valid', daysCovered: 1, daysRequested: 1, daysObserved: 1, daysConsolidated: 1,
        daysStale: 0, oldestCollectionAt: '2026-11-05T21:00:00Z', lastCompleteAt: '2026-11-05T21:00:00Z',
        lastAttemptAt: '2026-11-05T21:00:00Z', latestCollectedOn: '2026-11-01', lastState: 'succeeded', providerCoverage: null,
    };
    assert.equal(reportPeriodState(report), 'valid');
    assert.equal(hasConsolidatedReportSample(report), true);
    assert.match(metricsCsv(report.rows), /"Coletado em","Consolidação"/);
    const stale = { ...report, daysConsolidated: 0, daysStale: 1 };
    assert.equal(reportPeriodState(stale), 'stale');
    assert.equal(hasConsolidatedReportSample(stale), false);
    assert.equal(reportPeriodState({ ...stale, daysStale: 0 }), 'provisional');
    assert.equal(reportPeriodState({ ...report, daysRequested: 2 }), 'partial');
});

test('gaining a nominal score by losing components never yields a comparable improvement', () => {
    const catalog = [{ id: 1, createdAt: '2026-01-01T00:00:00Z' }];
    const stronger = sample();
    stronger.traffic = [{ ...traffic, clicks: 18 }, { ...traffic, recent: false, impressions: 1200 }];
    stronger.coverage.ga4 = { current_days: 28, prior_days: 28, collected_at: now };
    stronger.ga4 = [{ product_id: 1, views: 100, cart: 1, checkout: 0 }];
    const previous = calculateRcCommercial(stronger, catalog, now).get(1)!.commercial;
    const partial = { ...stronger, start: '2026-12-01', end: '2026-12-28', ga4: [], traffic: [stronger.traffic[0]] };
    const current = calculateRcCommercial(partial, catalog, '2027-01-01T12:00:00Z').get(1)!.commercial;
    assert.ok(current.score! > previous.score!);
    assert.equal(previous.metricsUsed.formulaEvidence?.nominalCoverage, 85);
    assert.equal(current.metricsUsed.formulaEvidence?.nominalCoverage, 45);
    assert.equal(current.metricsUsed.formulaEvidence?.quality, 'provisional');
    assert.equal(current.metricsUsed.formulaEvidence?.components.find(({ id }) => id === 'ctr')?.effectiveWeight, 100);
    const before = commercialComparison(previous.formulaVersion, previous.metricsUsed);
    const after = commercialComparison(current.formulaVersion, current.metricsUsed);
    assert.equal(compareCommercialPeriods(before, after), false);
    assert.equal(compareCommercialPeriods(before, { ...before!, periodStart: '2026-12-01', periodEnd: '2026-12-28' }), true);
    assert.equal(compareCommercialPeriods(before, { ...before!, periodStart: '2026-11-04', periodEnd: '2026-12-01' }), false);
});
