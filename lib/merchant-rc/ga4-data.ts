import {
    asRecord, CollectionError, isReportDate, isSensitiveDimension, readMetric, readRows, readText, reportRowKey,
    type CollectedMetricRow, type MetricCollectionInput,
} from './collector-contract.ts';
import type { ReadReport } from './collector-transport.ts';

const sessions = ['sessions', 'engagedSessions', 'screenPageViews'];
const reports = {
    daily: { dimensions: ['date'], metrics: [...sessions, 'activeUsers', 'totalUsers', 'eventCount', 'userEngagementDuration'] },
    events: { dimensions: ['date', 'eventName'], metrics: ['eventCount'] },
    acquisition: { dimensions: ['date', 'sessionSource', 'sessionMedium'], metrics: sessions },
    campaigns: { dimensions: ['date', 'sessionCampaignName'], metrics: sessions },
    devices: { dimensions: ['date', 'deviceCategory'], metrics: sessions },
    landing_pages: { dimensions: ['date', 'landingPage'], metrics: sessions },
    items: { dimensions: ['date', 'itemId'], metrics: ['itemsViewed', 'itemsAddedToCart', 'itemsCheckedOut', 'itemsPurchased', 'itemRevenue'] },
} as const;
export const GA4_DATASETS = Object.keys(reports);
type Report = (typeof reports)[keyof typeof reports];
const SITE_PUBLIC_PATH = /^\/(?:$|(?:loja|sobre|rifa|historico|busca|gs-servicos-industriais|devolucao-e-reembolso|privacidade)\/?$|(?:produto|categoria)\/[a-z0-9-]{1,200}\/?$)/i;

function hasExpectedHeaders(raw: unknown, fields: readonly string[]): boolean {
    const names = readRows(raw);
    return names.length === fields.length && names.every((header, index) => asRecord(header).name === fields[index]);
}

function isCompatible(raw: unknown, expected: readonly string[], metadataName: string): boolean {
    const compatible = new Set<string>();
    for (const element of readRows(raw)) {
        const value = asRecord(element);
        if (value.compatibility === 'COMPATIBLE') compatible.add(readText(asRecord(value[metadataName]).apiName));
    }
    return expected.every((field) => compatible.has(field));
}

export async function collectGa4(input: MetricCollectionInput, read: ReadReport) {
    const report: Report | undefined = Object.hasOwn(reports, input.dataset)
        ? reports[input.dataset as keyof typeof reports]
        : undefined;
    if (!report) throw new CollectionError('invalid_dataset');
    const { dimensions, metrics } = report;
    const requested = {
        dimensions: dimensions.map((name) => ({ name })),
        metrics: metrics.map((name) => ({ name })),
    };
    const compatible = await read('compatibility', input.property, requested);
    if (!isCompatible(compatible.dimensionCompatibilities, dimensions, 'dimensionMetadata')
        || !isCompatible(compatible.metricCompatibilities, metrics, 'metricMetadata')) {
        throw new CollectionError('ga4_incompatible_report', 'unsupported');
    }
    const rows: CollectedMetricRow[] = [];
    const seen = new Set<string>();
    const limit = 250;
    let offset = 0;
    let sourceRows = 0;
    let privacyExcludedRows = 0;
    let thresholded = false;
    let sampling = false;
    let restricted = false;
    let truncated = false;
    let dataLoss = false;
    let timeZone: string | null = null;
    let currency: string | null = null;
    let quota: Record<string, { consumed: number | null; remaining: number | null }> | undefined;
    for (let page = 0; page < 16; page++) {
        const response = await read('analytics', input.property, {
            ...requested, dateRanges: [{ startDate: input.startDate, endDate: input.endDate }],
            orderBys: dimensions.map((dimensionName) => ({ dimension: { dimensionName, orderType: 'ALPHANUMERIC' } })),
            limit: String(limit), offset: String(offset), returnPropertyQuota: true,
        });
        const data = readRows(response.rows);
        const count = readMetric(response.rowCount);
        const meta = response.metadata === undefined ? {} : asRecord(response.metadata);
        thresholded ||= meta.subjectToThresholding === true;
        dataLoss ||= meta.dataLossFromOtherRow === true;
        sampling ||= readRows(meta.samplingMetadatas).length > 0;
        truncated ||= readRows(meta.dataTruncationReasons).length > 0;
        const restrictions = meta.schemaRestrictionResponse === undefined
            ? [] : readRows(asRecord(meta.schemaRestrictionResponse).activeMetricRestrictions);
        restricted ||= restrictions.length > 0;
        if (typeof meta.timeZone === 'string' && /^[A-Za-z0-9_+/-]{1,80}$/.test(meta.timeZone)) timeZone = meta.timeZone;
        if (typeof meta.currencyCode === 'string' && /^[A-Z]{3}$/.test(meta.currencyCode)) currency = meta.currencyCode;
        if (response.propertyQuota !== undefined) {
            const snapshot = asRecord(response.propertyQuota);
            quota = {};
            for (const key of ['tokensPerDay', 'tokensPerHour', 'tokensPerProjectPerHour', 'concurrentRequests']) {
                if (snapshot[key] === undefined) continue;
                const value = asRecord(snapshot[key]);
                quota[key] = { consumed: readMetric(value.consumed), remaining: readMetric(value.remaining) };
            }
        }
        if (!hasExpectedHeaders(response.dimensionHeaders, dimensions) || !hasExpectedHeaders(response.metricHeaders, metrics)) {
            throw new CollectionError('schema_mismatch');
        }
        const pageTotal = count ?? (data.length === 0 && offset === 0 ? 0 : -1);
        if (!Number.isInteger(pageTotal) || pageTotal < offset + data.length || (page > 0 && pageTotal !== sourceRows)
            || data.length > limit || (data.length === 0 && offset < pageTotal)) throw new CollectionError('inconsistent_pagination');
        sourceRows = pageTotal;
        for (const element of data) {
            const raw = asRecord(element);
            const values = readRows(raw.dimensionValues);
            const amounts = readRows(raw.metricValues);
            if (dimensions.length !== values.length || metrics.length !== amounts.length) throw new CollectionError('schema_mismatch');
            const rawDate = readText(asRecord(values[0]).value, 8);
            if (!/^\d{8}$/.test(rawDate)) throw new CollectionError('invalid_row_date');
            const date = `${rawDate.slice(0, 4)}-${rawDate.slice(4, 6)}-${rawDate.slice(6)}`;
            if (!isReportDate(date) || date < input.startDate || date > input.endDate) throw new CollectionError('invalid_row_date');
            const rowDimensions = Object.fromEntries(dimensions.slice(1).map((name, index) =>
                [name, readText(asRecord(values[index + 1]).value)]));
            const rowMetrics = Object.fromEntries(metrics.map((name, index) =>
                [name, readMetric(asRecord(amounts[index]).value)]));
            const row: CollectedMetricRow = { date, dimensions: rowDimensions, metrics: rowMetrics };
            const key = reportRowKey(row);
            if (seen.has(key)) throw new CollectionError('duplicate_row');
            seen.add(key);
            if ((rowDimensions.landingPage && !SITE_PUBLIC_PATH.test(rowDimensions.landingPage))
                || Object.values(rowDimensions).some(isSensitiveDimension)) {
                privacyExcludedRows++;
                continue;
            }
            rows.push(row);
        }
        offset += data.length;
        if (offset >= sourceRows) break;
    }

    return {
        rows,
        coverage: {
            scope: 'provider_observed', missingMeans: 'unobserved', sourceRows, privacyExcludedRows,
            thresholded, sampling, restricted, truncated, dataLoss, timezone: timeZone, currency, quota,
            reportComplete: offset === sourceRows && !thresholded && !sampling && !restricted && !truncated && !dataLoss,
            distinctUsersAreNotAdditive: true,
        },
        partial: offset !== sourceRows || thresholded || sampling || restricted || truncated || dataLoss,
    };
}
