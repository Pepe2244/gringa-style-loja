import { CollectionError } from './collector-contract.ts';

export const GOOGLE_COLLECTION_CALL_LIMIT = 35;
export const GOOGLE_COLLECTION_TIME_MS = 60_000;

export function createBudgetedGoogleFetch(maxCalls: number, timeMs: number, fetchImpl: typeof fetch = fetch) {
    const expires = AbortSignal.timeout(Math.max(0, Math.floor(timeMs)));
    let attempted = 0;
    const run: typeof fetch = async (input, init) => {
        if (timeMs <= 0 || expires.aborted) throw new CollectionError('deadline');
        if (attempted >= maxCalls) throw new CollectionError('request_budget');
        const inputSignal = input instanceof Request ? input.signal : null;
        const signal = init?.signal ?? inputSignal;
        signal?.throwIfAborted();
        attempted++;
        return fetchImpl(input, { ...init, signal: signal ? AbortSignal.any([signal, expires]) : expires, redirect: 'error' });
    };
    return { fetch: run, calls: () => attempted };
}
