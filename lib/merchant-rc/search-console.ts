import {
    asRecord, CollectionError, isReportDate, isSensitiveDimension, readMetric, readRows, readText, reportRowKey,
    type CollectedMetricRow, type MetricCollectionInput,
} from './collector-contract.ts';
import type { ReadReport } from './collector-transport.ts';

const breakdowns = {
    daily: ['date'],
    provisional_daily: ['date'],
    pages: ['date', 'page'],
    queries: ['date', 'query'],
    query_pages: ['date', 'query', 'page'],
    devices_countries: ['date', 'device', 'country'],
    appearances: ['searchAppearance'],
} as const;
type SearchBreakdown = keyof typeof breakdowns;

const searchTypes = {
    web: 'web', image: 'image', video: 'video', news: 'news',
    discover: 'discover', google_news: 'googleNews', web_multimodal: 'webMultimodal',
} as const;

const searchDatasets = Object.entries(searchTypes).flatMap(([key, type]) =>
    Object.entries(breakdowns)
        .filter(([name]) => {
            if (type === 'web') return true;
            if (name === 'provisional_daily') return false;
            if (type === 'discover' || type === 'googleNews') return !['queries', 'query_pages'].includes(name);
            return true;
        })
        .map(([name, dimensions]) => ({
            dataset: key === 'web' ? name : `${key}_${name}`,
            name: name as SearchBreakdown, type, dimensions,
        }))
);
export const SEARCH_CONSOLE_DATASETS = searchDatasets.map((definition) => definition.dataset);

export function normalizeSearchProperty(value: string): string | null {
    if (/^sc-domain:(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(value)) {
        return value.toLowerCase();
    }
    try {
        const url = new URL(value);
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null;
        return url.href;
    } catch { return null; }
}

function publicReportPage(value: string): boolean {
    try {
        const url = new URL(value);
        return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash;
    } catch { return false; }
}

export async function collectSearchConsole(input: MetricCollectionInput, days: readonly string[], read: ReadReport) {
    const dataset = searchDatasets.find((definition) => definition.dataset === input.dataset);
    if (!dataset) throw new CollectionError('invalid_dataset');
    const { name, type, dimensions: fields } = dataset;
    const provisional = name === 'provisional_daily';
    const groupByPage = (fields as readonly string[]).includes('page');
    const aggregationType = groupByPage || name === 'appearances' || type === 'discover' || type === 'googleNews'
        ? 'auto' : 'byProperty';
    const aggregated = name === 'daily' || provisional;
    if (!aggregated && days.length > 28) throw new CollectionError('search_detail_range_limit');
    const ranges = aggregated ? [[input.startDate, input.endDate]] : days.map((day) => [day, day]);
    const rows: CollectedMetricRow[] = [];
    const seen = new Set<string>();
    const aggregations = new Set<string>();
    const rowLimit = 500;
    let privacyExcludedRows = 0;
    let firstIncompleteDate: string | null = null;
    let capped = false;

    collect: for (const [startDate, endDate] of ranges) {
        for (let page = 0; page < 8; page++) {
            const response = await read('search', input.property, {
                startDate, endDate, dimensions: fields, type, aggregationType,
                dataState: provisional ? 'all' : 'final', rowLimit, startRow: page * rowLimit,
            });
            if (response.responseAggregationType !== undefined) {
                const observed = readText(response.responseAggregationType, 32);
                if (aggregationType !== 'auto' && observed !== aggregationType) throw new CollectionError('aggregation_mismatch');
                aggregations.add(observed);
            }
            if (response.metadata !== undefined) {
                const metadata = asRecord(response.metadata);
                const incomplete = metadata.first_incomplete_date ?? metadata.firstIncompleteDate;
                if (incomplete !== undefined) {
                    if (!isReportDate(incomplete)) throw new CollectionError('invalid_row_date');
                    if (firstIncompleteDate === null || incomplete < firstIncompleteDate) firstIncompleteDate = incomplete;
                }
            }
            const raw = readRows(response.rows);
            if (raw.length > rowLimit) throw new CollectionError('invalid_page_size');
            for (const data of raw) {
                const row = asRecord(data);
                const keys = readRows(row.keys);
                if (keys.length !== fields.length) throw new CollectionError('dimension_mismatch');
                const dimensions: Record<string, string> = {};
                let date = startDate;
                for (const [index, field] of fields.entries()) {
                    const value = readText(keys[index]);
                    if (field === 'date') date = value;
                    else dimensions[field] = value;
                }
                if (!isReportDate(date) || date < startDate || date > endDate) throw new CollectionError('invalid_row_date');
                const metrics = {
                    clicks: readMetric(row.clicks), impressions: readMetric(row.impressions),
                    ctr: readMetric(row.ctr), position: readMetric(row.position),
                };
                const normalized = { date, dimensions, metrics };
                const key = reportRowKey(normalized);
                if (seen.has(key)) throw new CollectionError('duplicate_row');
                seen.add(key);
                if ((dimensions.page && !publicReportPage(dimensions.page)) || Object.values(dimensions).some(isSensitiveDimension)) {
                    privacyExcludedRows++;
                    continue;
                }
                if (rows.length >= 4000) { capped = true; break collect; }
                rows.push(normalized);
            }
            if (raw.length < rowLimit) break;
            if (page === 7) { capped = true; break collect; }
        }
    }
    const expectedDays = days.length;
    const observedDays = new Set(rows.map((row) => row.date)).size;
    return {
        rows,
        coverage: {
            expectedDays, observedDays, privacyExcludedRows, capped, provisional, firstIncompleteDate,
            sourceTimezone: 'America/Los_Angeles', type, aggregation: [...aggregations],
            scope: aggregated ? 'provider_aggregated' : 'provider_observed',
            reportComplete: !capped, missingMeans: 'unobserved',
            overlappingDimensions: name === 'appearances',
        },
        partial: capped,
    };
}
