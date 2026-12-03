import type { SupabaseClient } from '@supabase/supabase-js';

export type MetricSource = 'merchant_reports' | 'search_console' | 'ga4';

export interface MetricCollectionWindow {
    source: MetricSource;
    dataset: string;
    property: string;
    version: number;
    startDate: string;
    endDate: string;
}

export interface MetricCollectionLease {
    state: 'reserved';
    jobId: string;
    fence: number;
    reservedCalls: number;
}

export type MetricCollectionReservation = MetricCollectionLease |
    { state: 'busy' | 'budget_exhausted'; retryAfterSeconds: number };

export interface MetricCollectionRow {
    date: string;
    dimensions: Record<string, string>;
    metrics: Record<string, number | null>;
    productId?: number | null;
}

export interface MetricCollectionResult {
    state: 'succeeded' | 'partial' | 'failed' | 'no_access' | 'unsupported';
    rows?: readonly MetricCollectionRow[];
    coverage?: Record<string, unknown>;
    calls?: number;
    errorCode?: string;
}

export async function reserveMetricCollection(
    client: SupabaseClient,
    window: MetricCollectionWindow,
    maxCalls: number,
): Promise<MetricCollectionReservation> {
    const { data, error } = await client.rpc('reserve_merchant_rc_metric_collection', {
        p_source: window.source,
        p_dataset: window.dataset,
        p_property: window.property,
        p_version: window.version,
        p_start_date: window.startDate,
        p_end_date: window.endDate,
        p_calls: maxCalls,
    });

    if (error) throw new Error('METRIC_COLLECTION_BUDGET_UNAVAILABLE');
    if ((data?.state === 'busy' || data?.state === 'budget_exhausted') &&
        Number.isSafeInteger(data.retry_after_seconds) && data.retry_after_seconds > 0) {
        return { state: data.state, retryAfterSeconds: data.retry_after_seconds };
    }
    if (data?.state !== 'reserved' || typeof data.job_id !== 'string' ||
        !Number.isSafeInteger(data.fence) || data.fence < 1 || data.reserved_calls !== maxCalls) {
        throw new Error('METRIC_COLLECTION_LEASE_INVALID');
    }

    return { state: 'reserved', jobId: data.job_id, fence: data.fence, reservedCalls: data.reserved_calls };
}

export async function finishMetricCollection(
    client: SupabaseClient,
    lease: MetricCollectionLease,
    result: MetricCollectionResult,
): Promise<boolean> {
    const { data, error } = await client.rpc('finish_merchant_rc_budgeted_collection', {
        p_job_id: lease.jobId,
        p_fence: lease.fence,
        p_state: result.state,
        p_rows: result.rows ?? [],
        p_coverage: result.coverage ?? {},
        p_calls: result.calls ?? 0,
        p_error_code: result.errorCode ?? null,
    });

    if (error || typeof data !== 'boolean') throw new Error('METRIC_COLLECTION_FINISH_FAILED');
    return data;
}
