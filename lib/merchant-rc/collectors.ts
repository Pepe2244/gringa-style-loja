import {
    getGoogleAccessToken, getGoogleAuthConfigStatus, GOOGLE_MERCHANT_READONLY_SCOPES, parseGoogleServiceAccountFromEnv,
} from '../google-auth.ts';
import {
    CollectionError, reportDateRange, type MerchantProductIdentity, type MetricCollectionInput,
    type MetricCollectionResult, type MetricSource,
} from './collector-contract.ts';
import { createReportTransport, type TransportOptions } from './collector-transport.ts';
import { collectMerchantReport, MERCHANT_REPORT_DATASETS } from './merchant-reports.ts';
import { collectGa4, GA4_DATASETS } from './ga4-data.ts';
import { resolveMerchantRcFlags } from './flags.ts';
import { collectSearchConsole, normalizeSearchProperty, SEARCH_CONSOLE_DATASETS } from './search-console.ts';

export type { MetricCollectionInput, MetricCollectionResult, MetricSource, MerchantProductIdentity } from './collector-contract.ts';

export const COLLECTOR_DATASETS: Readonly<Record<MetricSource, readonly string[]>> = {
    merchant_reports: MERCHANT_REPORT_DATASETS,
    search_console: SEARCH_CONSOLE_DATASETS,
    ga4: GA4_DATASETS,
};

const GOOGLE_SCOPES: Record<MetricSource, readonly string[]> = {
    merchant_reports: GOOGLE_MERCHANT_READONLY_SCOPES,
    search_console: ['https://www.googleapis.com/auth/webmasters.readonly'],
    ga4: ['https://www.googleapis.com/auth/analytics.readonly'],
};

type CollectorEnv = Record<string, string | undefined>;
type CollectorOptions = TransportOptions & { identities?: readonly MerchantProductIdentity[] };

function normalizeProperty(source: MetricSource, value: string): string | null {
    if (value.length > 400) return null;
    if (source === 'search_console') return normalizeSearchProperty(value);
    return /^\d{4,20}$/.test(value) ? value : null;
}

export function getCollectorConfig(source: MetricSource, env: CollectorEnv = process.env, merchantAccountId?: string | null) {
    const values: Record<MetricSource, string | undefined> = {
        merchant_reports: merchantAccountId ?? env.GOOGLE_MERCHANT_ID,
        search_console: env.GOOGLE_SEARCH_CONSOLE_PROPERTY,
        ga4: env.GA4_PROPERTY_ID,
    };
    const property = normalizeProperty(source, values[source]?.trim() ?? '');
    const configured = Boolean(property && getGoogleAuthConfigStatus(env).configured);
    return { property, configured };
}

function failure(error: unknown, calls: number): MetricCollectionResult {
    return {
        state: error instanceof CollectionError ? error.state : 'failed',
        errorCode: error instanceof CollectionError ? error.code : 'collector_error',
        coverage: { reportComplete: false },
        rows: [],
        calls,
    };
}

export async function collectGoogleMetrics(
    input: MetricCollectionInput,
    token: string,
    options: CollectorOptions = {}
): Promise<MetricCollectionResult> {
    const transport = createReportTransport(token, options);
    try {
        if (!COLLECTOR_DATASETS[input.source]?.includes(input.dataset)) throw new CollectionError('invalid_dataset');
        if (normalizeProperty(input.source, input.property) !== input.property) throw new CollectionError('invalid_property');
        const dates = reportDateRange(input.startDate, input.endDate);
        const collectors = {
            merchant_reports: () => collectMerchantReport(input, transport.read, options.identities),
            search_console: () => collectSearchConsole(input, dates, transport.read),
            ga4: () => collectGa4(input, transport.read),
        };
        const { rows, coverage, partial } = await collectors[input.source]();
        let latestObservedDate: string | null = null;
        for (const { date } of rows) {
            if (!latestObservedDate || date > latestObservedDate) latestObservedDate = date;
        }
        return {
            state: partial ? 'partial' : 'succeeded',
            rows,
            coverage: { ...coverage, latestObservedDate, version: 1, observedRows: rows.length },
            calls: transport.calls(),
        };
    } catch (error) {
        if (error instanceof CollectionError && (error.code === 'request_budget' || error.code === 'deadline')) {
            return { ...failure(error, transport.calls()), state: 'partial' };
        }
        return failure(error, transport.calls());
    }
}

export async function collectConfiguredMetrics(
    input: MetricCollectionInput,
    options: CollectorOptions & { env?: CollectorEnv; merchantAccountId?: string | null } = {}
): Promise<MetricCollectionResult> {
    const env = options.env ?? process.env;
    const flags = resolveMerchantRcFlags(env);
    const enabled = { merchant_reports: flags.merchantReports, search_console: flags.searchConsole, ga4: flags.ga4Data };
    if (!enabled[input.source]) {
        return failure(new CollectionError('integration_disabled'), 0);
    }
    try {
        if (!COLLECTOR_DATASETS[input.source]?.includes(input.dataset)) throw new CollectionError('invalid_dataset');
        reportDateRange(input.startDate, input.endDate);
        const config = getCollectorConfig(input.source, env, options.merchantAccountId);
        if (!config.configured || config.property !== input.property) throw new CollectionError('integration_unconfigured');
        const credentials = parseGoogleServiceAccountFromEnv(env);
        if (!credentials || credentials.tokenUri !== 'https://oauth2.googleapis.com/token') {
            throw new CollectionError('oauth_configuration_invalid');
        }
        let authCalls = 0;
        try {
            const fetchImpl = options.fetchImpl ?? fetch;
            const { accessToken } = await getGoogleAccessToken({
                scopes: GOOGLE_SCOPES[input.source], credentials,
                fetchImpl: (request, init) => {
                    authCalls++;
                    return fetchImpl(request, { ...init, redirect: 'error' });
                },
                timeoutMs: 4000,
            });
            const result = await collectGoogleMetrics(input, accessToken, options);
            return { ...result, calls: authCalls + result.calls };
        } catch {
            return failure(new CollectionError('oauth_failed'), authCalls);
        }
    } catch (error) {
        return failure(error, 0);
    }
}
