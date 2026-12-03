import { asRecord, CollectionError } from './collector-contract.ts';
import { validateMerchantApiRequestTarget, MERCHANT_API_OPERATIONS } from '../merchant-api-client.ts';

type ReadKind = 'merchant' | 'search' | 'analytics' | 'compatibility';
export type ReadReport = (kind: ReadKind, property: string, body: unknown) => Promise<Record<string, unknown>>;

export interface TransportOptions {
    fetchImpl?: typeof fetch;
    maxCalls?: number;
    timeoutMs?: number;
    sleep?: (ms: number) => Promise<void>;
}

function reportUrl(kind: ReadKind, property: string): string {
    if (kind === 'merchant') {
        return validateMerchantApiRequestTarget(
            MERCHANT_API_OPERATIONS.search_reports,
            `/reports/v1/accounts/${property}/reports:search`
        );
    }
    if (kind === 'search') {
        return `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(property)}/searchAnalytics/query`;
    }
    if (!/^\d{4,20}$/.test(property)) throw new CollectionError('invalid_property');
    const method = kind === 'analytics' ? 'runReport' : 'checkCompatibility';
    return `https://analyticsdata.googleapis.com/v1beta/properties/${property}:${method}`;
}

function transportError(status: number, kind: ReadKind): CollectionError {
    if (status === 401 || status === 403 || status === 404) return new CollectionError(`http_${status}`, 'no_access');
    if (status === 400 && kind === 'compatibility') return new CollectionError('ga4_incompatible_report', 'unsupported');
    return new CollectionError(`http_${status}`);
}

function retryDelay(response: Response | undefined, attempt: number): number {
    const retryAfter = response?.headers.get('retry-after');
    if (!retryAfter) return 150 * 2 ** attempt + Math.floor(Math.random() * 100);
    const seconds = Number(retryAfter);
    const milliseconds = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(retryAfter) - Date.now();
    return Number.isFinite(milliseconds) ? Math.max(0, milliseconds) : 1000;
}

export function createReportTransport(token: string, options: TransportOptions = {}) {
    let calls = 0;
    const maxCalls = Math.min(42, Math.max(1, options.maxCalls ?? 34));
    const timeout = Math.min(10_000, Math.max(1, options.timeoutMs ?? 4000));
    const deadline = Date.now() + 45_000;
    const sleep = options.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
    const read: ReadReport = async (kind, property, body) => {
        const url = reportUrl(kind, property);
        for (let attempt = 0; ; attempt++) {
            if (calls >= maxCalls) throw new CollectionError('request_budget');
            const availableMs = deadline - Date.now();
            if (availableMs < 1) throw new CollectionError('deadline');
            const signal = AbortSignal.timeout(Math.min(timeout, availableMs));
            calls++;
            let response: Response;
            try {
                response = await (options.fetchImpl ?? fetch)(url, {
                    method: 'POST', redirect: 'error', cache: 'no-store', signal,
                    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
                    body: JSON.stringify(body),
                });
            } catch (error) {
                const failure = new CollectionError(signal.aborted || (error instanceof Error && error.name === 'TimeoutError') ? 'timeout' : 'network_error');
                const delay = retryDelay(undefined, attempt);
                if (attempt >= 2 || Date.now() + delay >= deadline) throw failure;
                await sleep(delay);
                continue;
            }
            if (response.ok) {
                try { return asRecord(await response.json()); } catch {
                    throw new CollectionError(signal.aborted ? 'timeout' : 'invalid_json');
                }
            }
            // Provider error bodies can echo secrets and analytics dimensions.
            await response.body?.cancel().catch(() => undefined);
            const failure = transportError(response.status, kind);
            const delay = retryDelay(response, attempt);
            if ((response.status !== 429 && response.status < 500) || attempt >= 2 || delay > 1800 || Date.now() + delay >= deadline) {
                throw failure;
            }
            await sleep(delay);
        }
    };
    return { read, calls: () => calls };
}
