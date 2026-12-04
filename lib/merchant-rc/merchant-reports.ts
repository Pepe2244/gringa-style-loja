import {
    asRecord, CollectionError, isReportDate, readMetric, readRows, readText, reportRowKey,
    type CollectedMetricRow, type MerchantProductIdentity, type MetricCollectionInput,
} from './collector-contract.ts';
import type { ReadReport } from './collector-transport.ts';

export const MERCHANT_REPORT_DATASETS = ['daily', 'product', 'category', 'organic_conversions', 'non_product'] as const;
const scopeFields = ['marketing_method', 'customer_country_code', 'store_type'];
const trafficFields = ['clicks', 'impressions', 'click_through_rate'];

function merchantReportQuery(input: MetricCollectionInput): string {
    const fields = ['date'];
    const nonProduct = input.dataset === 'non_product';
    const conversion = input.dataset === 'organic_conversions';
    if (!nonProduct) fields.push(...scopeFields);
    if (input.dataset === 'product' || conversion) fields.push('offer_id');
    if (input.dataset === 'category') fields.push('category_l1');
    fields.push(...trafficFields);
    if (conversion) fields.push('conversions', 'conversion_rate', 'conversion_value');
    const dateRange = `date BETWEEN '${input.startDate}' AND '${input.endDate}'`;
    const filter = conversion ? " AND marketing_method = 'ORGANIC'" : '';
    const view = nonProduct ? 'non_product_performance_view' : 'product_performance_view';
    return `SELECT ${fields.join(', ')} FROM ${view} WHERE ${dateRange}${filter}`;
}

function merchantDate(value: unknown): string {
    const { year, month, day } = asRecord(value);
    if (![year, month, day].every(Number.isInteger)) throw new CollectionError('invalid_row_date');
    return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

const PROTO_NON_FINITE_DOUBLES = new Set(['NaN', 'Infinity', '-Infinity']);

// Proto3 JSON encodes non-finite doubles (e.g. 0/0 CTR) as "NaN" / "Infinity" / "-Infinity".
// Treat undefined ratios as null (unobserved/undefined) rather than 0, while keeping strict validation for invalid values.
function readMerchantRatioMetric(value: unknown): number | null {
    if (typeof value === 'string' && PROTO_NON_FINITE_DOUBLES.has(value)) return null;
    if (typeof value === 'number' && !Number.isFinite(value)) return null;
    return readMetric(value);
}

const normalizedDimensions = ['marketingMethod', 'customerCountryCode', 'storeType', 'offerId', 'categoryL1'] as const;

function matchIdentity(
    identities: readonly MerchantProductIdentity[],
    account: string,
    dimensions: Record<string, string>
): MerchantProductIdentity | null {
    if (!dimensions.offerId || !dimensions.customerCountryCode || !dimensions.storeType || !dimensions.marketingMethod) {
        return null;
    }
    const candidates = identities.filter((identity) =>
        identity.accountId === account
        && identity.offerId === dimensions.offerId
        && identity.country === dimensions.customerCountryCode
        && identity.storeType === dimensions.storeType
        && identity.marketingMethod === dimensions.marketingMethod
        && identity.productName.startsWith(`accounts/${account}/products/`)
    );
    return candidates.length === 1 ? candidates[0] : null;
}

export async function collectMerchantReport(
    input: MetricCollectionInput,
    read: ReadReport,
    identities: readonly MerchantProductIdentity[] = []
) {
    const fields = merchantReportQuery(input);
    const rows: CollectedMetricRow[] = [];
    const seenTokens = new Set<string>();
    const seenRows = new Set<string>();
    const coverage: Record<string, unknown> = {
        scope: 'provider_observed',
        identity: 'merchant_account_offer_country_store_and_marketing_method',
        missingMeans: 'unobserved',
    };
    let pageToken: string | undefined;
    let unmatched = 0;
    for (let page = 0; page < 16; page++) {
        const response = await read('merchant', input.property, { query: fields, pageSize: 250, pageToken });
        for (const wrapper of readRows(response.results)) {
            const name = input.dataset === 'non_product' ? 'nonProductPerformanceView' : 'productPerformanceView';
            const raw = asRecord(asRecord(wrapper)[name]);
            const date = merchantDate(raw.date);
            if (!isReportDate(date) || date < input.startDate || date > input.endDate) {
                throw new CollectionError('invalid_row_date');
            }
            const dimensions: Record<string, string> = {};
            for (const key of normalizedDimensions) {
                if (raw[key] !== undefined) dimensions[key] = readText(raw[key]);
            }
            const conversion = input.dataset === 'organic_conversions';
            if (conversion && dimensions.marketingMethod !== 'ORGANIC') throw new CollectionError('unexpected_marketing_method');
            const metrics = {
                clicks: readMetric(raw.clicks),
                impressions: readMetric(raw.impressions),
                ctr: readMerchantRatioMetric(raw.clickThroughRate),
            } as CollectedMetricRow['metrics'];
            if (conversion) {
                metrics.conversions = readMetric(raw.conversions);
                metrics.conversionRate = readMerchantRatioMetric(raw.conversionRate);
                metrics.conversionValue = null;
                if (raw.conversionValue !== undefined) {
                    const money = asRecord(raw.conversionValue);
                    const currency = readText(money.currencyCode, 3);
                    if (!/^[A-Z]{3}$/.test(currency)) throw new CollectionError('invalid_currency');
                    const micros = readMetric(money.amountMicros);
                    dimensions.currency = currency;
                    metrics.conversionValue = micros === null ? null : micros / 1_000_000;
                }
            }
            const hasOffer = input.dataset === 'product' || conversion;
            const identity = hasOffer ? matchIdentity(identities, input.property, dimensions) : null;
            if (hasOffer && !identity) unmatched++;
            // Physical report dimensions define the row key. Identity enrichment can change independently.
            const row: CollectedMetricRow = { date, dimensions, metrics, productId: identity?.productId };
            const key = reportRowKey(row);
            if (seenRows.has(key)) throw new CollectionError('duplicate_row');
            seenRows.add(key);
            rows.push(row);
            if (rows.length > 4000) throw new CollectionError('row_limit');
        }
        const next = response.nextPageToken;
        if (next === undefined || next === '') return {
            rows, coverage: { ...coverage, pages: page + 1, ambiguousOrUnmatchedRows: unmatched,
                identityCoverage: rows.length > 0 && ['product', 'organic_conversions'].includes(input.dataset)
                    ? (rows.length - unmatched) / rows.length : null,
                reportComplete: true }, partial: false,
        };
        pageToken = readText(next, 2048);
        if (seenTokens.has(pageToken)) throw new CollectionError('pagination_loop');
        seenTokens.add(pageToken);
    }
    return { rows, coverage: { ...coverage, ambiguousOrUnmatchedRows: unmatched, reportComplete: false, capped: true }, partial: true };
}
