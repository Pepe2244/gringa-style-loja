export function isMerchant3AlphaFeatureEnabled(
    env: Record<string, string | undefined> = typeof process !== 'undefined' ? process.env : {}
): boolean {
    const raw = env.MERCHANT_3_ALPHA_ENABLED?.trim().toLowerCase();
    // Em produção é fail-closed: permanece desativada até MERCHANT_3_ALPHA_ENABLED=true explícito.
    if (env.NODE_ENV === 'production') {
        return raw === 'true' || raw === '1';
    }
    // Em desenvolvimento local fica liberada para leitura, salvo desativação explícita.
    return raw !== 'false' && raw !== '0';
}

export function computeExponentialBackoffMs(
    attempt: number,
    baseMs = 15000,
    maxMs = 3600000
): number {
    const safeAttempt = Math.max(1, Math.floor(attempt));
    const delay = baseMs * Math.pow(2, safeAttempt);
    return Math.min(maxMs, Math.max(baseMs, Math.floor(delay)));
}

export function isJobLeaseExpired(
    leaseExpiresAt: string | Date | null | undefined,
    nowMs = Date.now()
): boolean {
    if (!leaseExpiresAt) return false;
    const expiresMs =
        leaseExpiresAt instanceof Date ? leaseExpiresAt.getTime() : Date.parse(leaseExpiresAt);
    if (!Number.isFinite(expiresMs)) return false;
    return expiresMs < nowMs;
}

export function buildSyncIdempotencyKey(
    provider: string,
    jobType: string,
    bucketKey: string
): string {
    const clean = (value: string) =>
        value
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9:_-]+/g, '-')
            .slice(0, 64);

    return `${clean(provider)}:${clean(jobType)}:${clean(bucketKey)}`;
}

export function buildIssueScopeKey(produtoId: number | null | undefined): string {
    if (typeof produtoId === 'number' && Number.isSafeInteger(produtoId) && produtoId > 0) {
        return String(produtoId);
    }
    return 'global';
}

export type JobFailureTransition =
    | {
          nextStatus: 'queued';
          nextRunAt: string;
          finishedAt: null;
          backoffMs: number;
          errorMessage: string;
      }
    | {
          nextStatus: 'dead_letter';
          nextRunAt: null;
          finishedAt: string;
          backoffMs: 0;
          errorMessage: string;
      };

export function resolveJobFailureTransition(params: {
    attempts: number;
    maxAttempts: number;
    nowMs?: number;
    errorMessage: string;
}): JobFailureTransition {
    const nowMs = params.nowMs ?? Date.now();
    const safeAttempts = Math.max(1, Math.floor(params.attempts));
    const safeMax = Math.max(1, Math.floor(params.maxAttempts));
    const cleanMessage = String(params.errorMessage || 'Erro desconhecido').slice(0, 500);

    if (safeAttempts >= safeMax) {
        return {
            nextStatus: 'dead_letter',
            nextRunAt: null,
            finishedAt: new Date(nowMs).toISOString(),
            backoffMs: 0,
            errorMessage: cleanMessage,
        };
    }

    const backoffMs = computeExponentialBackoffMs(safeAttempts);
    return {
        nextStatus: 'queued',
        nextRunAt: new Date(nowMs + backoffMs).toISOString(),
        finishedAt: null,
        backoffMs,
        errorMessage: cleanMessage,
    };
}

const SENSITIVE_KEY_PATTERN =
    /^(password|secret|token|access_token|refresh_token|private_key|privatekey|api_key|apikey|authorization|cookie|set-cookie|service_account|client_secret)$/i;

export function sanitizeAuditState<T>(value: T, depth = 0): T {
    if (depth > 8 || value === null || value === undefined) return value;

    if (typeof value === 'string') {
        if (/-----BEGIN [A-Z ]+-----/.test(value) || /^ya29\./.test(value)) {
            return '[REDACTED]' as unknown as T;
        }
        return value;
    }

    if (Array.isArray(value)) {
        return value.map((item) => sanitizeAuditState(item, depth + 1)) as unknown as T;
    }

    if (typeof value === 'object') {
        const sanitized: Record<string, unknown> = {};
        for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
            if (SENSITIVE_KEY_PATTERN.test(key) || /secret|private_key|password|token/i.test(key)) {
                sanitized[key] = '[REDACTED]';
            } else {
                sanitized[key] = sanitizeAuditState(val, depth + 1);
            }
        }
        return sanitized as T;
    }

    return value;
}
