import type { SupabaseClient } from '@supabase/supabase-js';
import { reportDateRange } from './collector-contract.ts';
import { METRIC_VERSION, readCollectorContext, type ReportRequest } from './collection-service.ts';
import { reportPeriodState, type ReportPage } from './report-view.ts';

type PeriodRead = Pick<ReportPage, 'rows' | 'total' | 'daysCovered' | 'daysObserved' | 'daysConsolidated' |
    'daysStale' | 'oldestCollectionAt' | 'lastCompleteAt' | 'latestCollectedOn' | 'lastAttemptAt' | 'lastState' |
    'providerCoverage'>;

export async function readMetricReport(
    client: SupabaseClient,
    request: ReportRequest,
    options: { page?: number; pageSize?: number; productId?: number; filter?: string; descending?: boolean; eventNames?: readonly string[] } = {},
): Promise<ReportPage> {
    const pageSize = Math.min(options.pageSize ?? 50, 1000);
    const page = options.page ?? 1;
    const daysRequested = reportDateRange(request.startDate, request.endDate).length;
    const empty: ReportPage = {
        ...request, rows: [], total: 0, page, pages: 0, state: 'unvalidated',
        daysCovered: 0, daysRequested, daysConsolidated: 0, daysObserved: 0, daysStale: 0,
        oldestCollectionAt: null, lastAttemptAt: null, lastCompleteAt: null,
        latestCollectedOn: null, lastState: null, providerCoverage: null,
    };
    const context = await readCollectorContext(client, request.source);
    if (!context.enabled) return { ...empty, state: 'disabled' };
    if (!context.property) return { ...empty, state: 'unconfigured' };
    const { data, error } = await client.rpc('read_merchant_rc_metric_period', {
        p_source: request.source, p_dataset: request.dataset, p_property: context.property, p_version: METRIC_VERSION,
        p_start: request.startDate, p_end: request.endDate, p_page: page, p_size: pageSize,
        p_product: options.productId || null, p_filter: options.filter ?? null,
        p_descending: options.descending !== false, p_events: options.eventNames?.length ? options.eventNames : null,
    });
    if (error) throw new Error('report_read_failed');
    if (!data) return { ...empty, state: context.configured ? 'unvalidated' : 'unconfigured' };

    const period = data as PeriodRead;
    const report = { ...empty, ...period, pages: Math.ceil(period.total / pageSize) };
    return { ...report, state: reportPeriodState(report) };
}
