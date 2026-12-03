import type { CollectedMetricRow, MetricSource } from './collector-contract.ts';

export type ReportMetricRow = CollectedMetricRow & {
    collectedAt?: string;
    quality?: 'consolidated' | 'provisional' | 'reprocess';
};

export interface ReportPage {
    source: MetricSource;
    dataset: string;
    startDate: string;
    endDate: string;
    rows: ReportMetricRow[];
    total: number;
    page: number;
    pages: number;
    state: 'disabled' | 'unconfigured' | 'unvalidated' | 'no_access' | 'unsupported' |
        'failed' | 'partial' | 'stale' | 'provisional' | 'valid' | 'unobserved';
    daysCovered: number;
    daysRequested: number;
    daysObserved: number;
    daysConsolidated: number;
    daysStale: number;
    oldestCollectionAt: string | null;
    lastCompleteAt: string | null;
    lastAttemptAt: string | null;
    latestCollectedOn: string | null;
    lastState: string | null;
    providerCoverage: Record<string, unknown> | null;
}

export function reportPeriodState(period: Pick<ReportPage, 'total' | 'daysCovered' | 'daysRequested' |
    'daysConsolidated' | 'daysStale' | 'lastState'>): ReportPage['state'] {
    if (!period.daysCovered) {
        switch (period.lastState) {
            case 'no_access':
            case 'unsupported':
            case 'failed':
            case 'partial': return period.lastState;
            case 'expired': return 'failed';
            default: return 'unobserved';
        }
    }
    if (period.daysCovered < period.daysRequested) return 'partial';
    if (period.daysStale > 0) return 'stale';
    if (period.daysConsolidated < period.daysRequested) return 'provisional';
    return period.total > 0 ? 'valid' : 'unobserved';
}

export function hasConsolidatedReportSample(report: ReportPage): boolean {
    return report.daysConsolidated === report.daysRequested && report.total === report.rows.length;
}

export function summarizeDaily(rows: readonly CollectedMetricRow[]) {
    const sums: Record<string, number | null> = {};
    const additive = ['clicks', 'impressions', 'sessions', 'engagedSessions', 'screenPageViews', 'eventCount'];
    for (const metric of additive) {
        const values = rows.map((row) => row.metrics[metric]);
        sums[metric] = values.length > 0 && values.every((value) => typeof value === 'number')
            ? values.reduce<number>((total, value) => total + (value ?? 0), 0) : null;
    }
    sums.ctr = sums.impressions && sums.clicks !== null ? sums.clicks / sums.impressions : null;
    const positions = rows.filter((row) => typeof row.metrics.position === 'number' && typeof row.metrics.impressions === 'number');
    sums.position = sums.impressions && positions.length === rows.length
        ? positions.reduce((total, row) => total + row.metrics.position! * row.metrics.impressions!, 0) / sums.impressions : null;
    return sums;
}

export function equivalentPreviousPeriod(startDate: string, endDate: string) {
    const day = 86_400_000;
    const start = Date.parse(startDate);
    const duration = Date.parse(endDate) - start + day;
    return {
        startDate: new Date(start - duration).toISOString().slice(0, 10),
        endDate: new Date(start - day).toISOString().slice(0, 10),
    };
}

export function metricsCsv(rows: readonly ReportMetricRow[]): string {
    const dimensionKeys = [...new Set(rows.flatMap((row) => Object.keys(row.dimensions)))].sort();
    const metricKeys = [...new Set(rows.flatMap((row) => Object.keys(row.metrics)))].sort();
    const includeQuality = rows.some((row) => row.quality);
    const cell = (value: number | string | null | undefined) => {
        const text = typeof value === 'string' && /^[\s\u200b]*[=+\-@]|^[\r\n\t]/.test(value) ? "'" + value : String(value ?? '');
        return '"' + text.replaceAll('"', '""') + '"';
    };
    return [
        ['Data', 'Produto', ...(includeQuality ? ['Coletado em', 'Consolidação'] : []), ...dimensionKeys, ...metricKeys],
        ...rows.map((row) => [row.date, row.productId, ...(includeQuality ? [row.collectedAt, row.quality] : []),
            ...dimensionKeys.map((key) => row.dimensions[key]),
            ...metricKeys.map((key) => row.metrics[key])]),
    ].map((columns) => columns.map(cell).join(',')).join('\r\n');
}
