export type MetricSource = 'merchant_reports' | 'search_console' | 'ga4';

export interface MetricCollectionInput {
    source: MetricSource;
    dataset: string;
    property: string;
    startDate: string;
    endDate: string;
}

export interface CollectedMetricRow {
    date: string;
    dimensions: Record<string, string>;
    metrics: Record<string, number | null>;
    productId?: number | null;
}

export interface MetricCollectionResult {
    state: 'succeeded' | 'partial' | 'failed' | 'no_access' | 'unsupported';
    rows: CollectedMetricRow[];
    coverage: Record<string, unknown>;
    calls: number;
    errorCode?: string;
}

export interface MerchantProductIdentity {
    accountId: string;
    productName: string;
    offerId: string;
    country: string;
    storeType: 'ONLINE_STORE' | 'LOCAL_STORES';
    marketingMethod: string;
    productId: number;
}

export class CollectionError extends Error {
    readonly code: string;
    readonly state: 'failed' | 'no_access' | 'unsupported';

    constructor(code: string, state: CollectionError['state'] = 'failed') {
        super(code);
        this.code = code;
        this.state = state;
    }
}

export function isReportDate(value: unknown): value is string {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(`${value}T00:00:00Z`);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function reportDateRange(start: string, end: string): string[] {
    const dayMs = 86_400_000;
    if (!isReportDate(start) || !isReportDate(end) || start > end) throw new CollectionError('invalid_range');
    const first = Date.parse(start);
    const days = (Date.parse(end) - first) / dayMs + 1;
    if (days > 90) throw new CollectionError('range_limit');
    return Array.from({ length: days }, (_, offset) => new Date(first + offset * dayMs).toISOString().slice(0, 10));
}

export function asRecord(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new CollectionError('invalid_response_shape');
    return value as Record<string, unknown>;
}

export function readRows(value: unknown): unknown[] {
    if (value === undefined) return [];
    if (!Array.isArray(value)) throw new CollectionError('invalid_response_rows');
    return value;
}

export function readText(value: unknown, max = 512): string {
    if (typeof value !== 'string' || value.length > max || /[\u0000-\u001f]/.test(value)) {
        throw new CollectionError('invalid_dimension');
    }
    return value;
}

export function readMetric(value: unknown): number | null {
    if (value === undefined || value === null) return null;
    const parsed = typeof value === 'string' && /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(value)
        ? Number(value) : value;
    if (typeof parsed !== 'number' || !Number.isFinite(parsed) || Math.abs(parsed) > Number.MAX_SAFE_INTEGER) {
        throw new CollectionError('invalid_metric');
    }
    return parsed;
}

export function reportRowKey(row: CollectedMetricRow): string {
    return JSON.stringify([row.date, Object.entries(row.dimensions).sort(([left], [right]) => left.localeCompare(right))]);
}

// Skip likely direct identifiers while preserving the granularity of remaining rows.
export function isSensitiveDimension(text: string): boolean {
    let value = text;
    try { value = decodeURIComponent(text); } catch { return true; }
    return /[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:^|\D)\d{3}\.?\d{3}\.?\d{3}-?\d{2}(?:$|\D)|(?:^|\D)(?:\+?55[ .-]?)?\(?\d{2}\)?[ .-]?\d{4,5}[ .-]?\d{4}(?:$|\D)/i.test(value);
}
