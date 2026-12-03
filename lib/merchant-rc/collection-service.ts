import type { SupabaseClient } from '@supabase/supabase-js';
import { createBudgetedGoogleFetch, GOOGLE_COLLECTION_CALL_LIMIT, GOOGLE_COLLECTION_TIME_MS } from './collection-budget.ts';
import { COLLECTOR_DATASETS, collectConfiguredMetrics, getCollectorConfig } from './collectors.ts';
import { reportDateRange, type MetricSource } from './collector-contract.ts';
import { resolveMerchantRcFlags } from './flags.ts';
import { finishMetricCollection, reserveMetricCollection } from './metric-store.ts';
import { readMerchantProductIdentities } from './product-identities.ts';

export const METRIC_VERSION = 1;
export const SOURCE_FLAGS = {
    merchant_reports: 'merchantReports',
    search_console: 'searchConsole',
    ga4: 'ga4Data',
} as const;

export interface ReportRequest {
    source: MetricSource;
    dataset: string;
    startDate: string;
    endDate: string;
}

export function parseReportRequest(input: unknown): ReportRequest | null {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
    const { source, dataset, startDate, endDate } = input as Record<string, unknown>;
    if (typeof source !== 'string' || !Object.hasOwn(SOURCE_FLAGS, source) ||
        typeof dataset !== 'string' || !COLLECTOR_DATASETS[source as MetricSource].includes(dataset) ||
        typeof startDate !== 'string' || typeof endDate !== 'string') return null;
    try {
        reportDateRange(startDate, endDate);
        if (endDate > new Date().toISOString().slice(0, 10)) return null;
        return { source: source as MetricSource, dataset, startDate, endDate };
    } catch {
        return null;
    }
}

export async function readCollectorContext(client: SupabaseClient, source: MetricSource) {
    let accountId: string | null = null;
    if (source === 'merchant_reports') {
        const { data, error } = await client.from('merchant_integrations').select('merchant_account_id')
            .eq('provider', 'google_merchant').maybeSingle();
        if (error) throw new Error('merchant_integration_lookup_failed');
        accountId = data?.merchant_account_id ?? null;
    }
    return {
        ...getCollectorConfig(source, process.env, accountId),
        accountId,
        enabled: resolveMerchantRcFlags()[SOURCE_FLAGS[source]],
    };
}

export async function runMetricCollection(client: SupabaseClient, input: ReportRequest, dryRun: boolean) {
    const context = await readCollectorContext(client, input.source);
    if (!context.enabled || !context.configured || !context.property) {
        return { state: context.enabled ? 'unconfigured' : 'disabled', calls: 0 };
    }
    if (input.source === 'search_console' && !/(?:^|_)daily$/.test(input.dataset) && reportDateRange(input.startDate, input.endDate).length > 28) {
        return { state: 'unsupported', errorCode: 'search_detail_range_limit', calls: 0 };
    }
    if (dryRun) return { state: 'planned', calls: 0, ...input };

    const started = performance.now();
    const lease = await reserveMetricCollection(client, { ...input, property: context.property, version: METRIC_VERSION }, GOOGLE_COLLECTION_CALL_LIMIT);
    if (lease.state !== 'reserved') return { ...lease, calls: 0 };
    const outbound = createBudgetedGoogleFetch(lease.reservedCalls, GOOGLE_COLLECTION_TIME_MS - (performance.now() - started));
    let result;
    try {
        const needsIdentity = input.source === 'merchant_reports' && ['product', 'organic_conversions'].includes(input.dataset);
        const identities = needsIdentity ? await readMerchantProductIdentities(client, context.property) : undefined;
        result = await collectConfiguredMetrics({ ...input, property: context.property }, {
            merchantAccountId: context.accountId,
            identities,
            maxCalls: lease.reservedCalls - 1,
            fetchImpl: outbound.fetch,
        });
    } catch {
        result = { state: 'failed', rows: [], calls: 0, errorCode: 'collection_internal' } as const;
    }
    const calls = outbound.calls();
    const published = await finishMetricCollection(client, lease, { ...result, calls });
    return {
        jobId: lease.jobId,
        state: published ? result.state : 'stale_lease',
        calls,
        rows: result.rows.length,
        coverage: 'coverage' in result ? result.coverage : undefined,
        errorCode: result.errorCode,
    };
}
