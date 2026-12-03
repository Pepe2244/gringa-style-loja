/**
 * Merchant 3.0 Beta (Agent 4) — A01: per-country issue granularity.
 * Identity: (account_id, produto_id, reportingContext, country, code, origin).
 *
 * Pure planning only. While `merchant_issues.country` exists in Beta DDL, the current
 * `commit_merchant_readonly_sync_result` RPC keeps the conservative `(account, produto, reportingContext)`
 * scope until country-level RPC reconciliation is enabled. Rules:
 *  - a country is reconcilable ONLY when it was explicitly observed in destinationStatuses for that context;
 *  - absent countries are never inferred; unobserved contexts/countries are never resolved;
 *  - an issue without explicit countries cannot be attributed to a country => blocks that context.
 */
import type { GoogleMerchantDestinationStatus, GoogleMerchantItemIssue } from '../../merchant-api-client.ts';

export interface CountryScope {
    account_id: string;
    produto_id: number;
    reporting_context: string;
    country: string;
}

export interface CountryIssueIdentity {
    accountId: string;
    produtoId: number | null;
    reportingContext: string;
    country: string | null; // null = Google gave no country (legacy/context-level)
    code: string;
    origin: string; // e.g. 'google_merchant_api'
}

const COUNTRY_RE = /^[A-Z]{2}$/;

export function normalizeCountry(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const c = value.trim().toUpperCase();
    return COUNTRY_RE.test(c) ? c : null;
}

function normalizeCountries(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    const out = new Set<string>();
    for (const v of value) {
        const c = normalizeCountry(v);
        if (c) out.add(c);
    }
    return Array.from(out).sort();
}

/** Stable key for the full identity. A null country is spelled `-` (never merged with a real country). */
export function buildCountryIssueIdentityKey(id: CountryIssueIdentity): string {
    const clean = (s: string | null | undefined, fb: string, max: number) =>
        ((s ?? '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, max)) || fb;
    return [
        clean(id.accountId, 'default', 24),
        typeof id.produtoId === 'number' && Number.isSafeInteger(id.produtoId) && id.produtoId > 0
            ? String(id.produtoId)
            : 'global',
        clean(id.reportingContext, 'general', 32),
        id.country ? (normalizeCountry(id.country) ?? '-') : '-',
        clean(id.code, 'issue', 80),
        clean(id.origin, 'unknown', 32),
    ].join('::');
}

/**
 * Countries an issue explicitly applies to within one reporting context.
 * Returns [] when Google gave no country evidence (NEVER inferred).
 */
export function extractIssueCountries(issue: GoogleMerchantItemIssue, reportingContext: string): string[] {
    const out = new Set<string>(normalizeCountries(issue.applicableCountries));
    const sev = issue.severity;
    if (sev && typeof sev === 'object' && Array.isArray(sev.severityPerReportingContext)) {
        for (const entry of sev.severityPerReportingContext) {
            if (!entry || (entry.reportingContext ?? '').trim() !== reportingContext) continue;
            for (const c of normalizeCountries(entry.disapprovedCountries)) out.add(c);
            for (const c of normalizeCountries(entry.demotedCountries)) out.add(c);
        }
    }
    return Array.from(out).sort();
}

export interface CountryObservation {
    produtoId: number | null;
    /** Complete observation: valid productStatus + destinationStatuses + trusted itemLevelIssues. */
    isCompleteObservation: boolean;
    destinations: ReadonlyArray<GoogleMerchantDestinationStatus>;
    issues: ReadonlyArray<GoogleMerchantItemIssue>;
}

export interface CountryReconciliationPlan {
    eligible: boolean;
    scopes: CountryScope[];
    /** Observed (context,country) pairs skipped, with the reason. Never resolved. */
    skipped: Array<{ produto_id: number; reporting_context: string; country: string | null; reason: string }>;
    reason: string;
    /** true: persistence must support a country column before these scopes can be applied. */
    requiresSchemaSupport: true;
}

export function buildCountryReconciliationPlan(params: {
    hasApiErrors?: boolean;
    paginationComplete: boolean;
    truncatedByMaxPages: boolean;
    responseProjected?: boolean;
    malformedProductEntriesCount?: number;
    duplicateProductIds?: ReadonlySet<number> | readonly number[];
    dataSourcesError?: boolean;
    matchedLocalProductsCount?: number;
    currentAccountId: string;
    previousAccountId?: string | null;
    googleProductsCount: number;
    localActiveProductsCount: number;
    observations: readonly CountryObservation[];
}): CountryReconciliationPlan {
    const blocked = (reason: string): CountryReconciliationPlan => ({
        eligible: false,
        scopes: [],
        skipped: [],
        reason,
        requiresSchemaSupport: true,
    });

    if (params.responseProjected === true) return blocked('Resposta projetada; reconciliação por país bloqueada.');
    if (params.hasApiErrors) return blocked('Erros de API; reconciliação por país bloqueada.');
    if (!params.paginationComplete || params.truncatedByMaxPages) {
        return blocked('Paginação incompleta; reconciliação por país bloqueada.');
    }
    if ((params.malformedProductEntriesCount ?? 0) > 0) {
        return blocked(
            `Resposta contém ${params.malformedProductEntriesCount} entrada(s) de produto malformada(s); reconciliação por país bloqueada.`
        );
    }
    const account = params.currentAccountId.trim();
    if (!account) return blocked('Account ID ausente; reconciliação por país bloqueada.');
    const prev = (params.previousAccountId || '').trim();
    if (prev && prev !== account) return blocked('Mudança de conta; reconciliação por país bloqueada.');
    if (params.googleProductsCount === 0 && params.localActiveProductsCount > 0) {
        return blocked('Resposta vazia com catálogo local ativo; tratado como ausência de dados.');
    }
    if (
        params.localActiveProductsCount > 0 &&
        params.matchedLocalProductsCount !== undefined &&
        params.matchedLocalProductsCount === 0
    ) {
        return blocked('Nenhum produto local associado na resposta; reconciliação por país bloqueada.');
    }

    // A product mapped from several Google entries is only trusted if ALL entries are complete
    // and the product is not affected by duplicate offerIds in the response.
    const incompleteProducts = new Set<number>();
    for (const o of params.observations) {
        if (o.produtoId && o.produtoId > 0 && !o.isCompleteObservation) incompleteProducts.add(o.produtoId);
    }
    const duplicateProducts = new Set<number>(
        params.duplicateProductIds ? Array.from(params.duplicateProductIds) : []
    );

    const scopes: CountryScope[] = [];
    const skipped: CountryReconciliationPlan['skipped'] = [];
    const seen = new Set<string>();
    const skippedProductsRecorded = new Set<number>();

    for (const o of params.observations) {
        const pid = o.produtoId;
        if (!pid || !Number.isSafeInteger(pid) || pid <= 0) {
            continue;
        }
        if (duplicateProducts.has(pid)) {
            if (!skippedProductsRecorded.has(pid)) {
                skippedProductsRecorded.add(pid);
                skipped.push({
                    produto_id: pid,
                    reporting_context: '*',
                    country: null,
                    reason: 'offerId duplicado na resposta',
                });
            }
            continue;
        }
        if (!o.isCompleteObservation || incompleteProducts.has(pid)) {
            if (!skippedProductsRecorded.has(pid)) {
                skippedProductsRecorded.add(pid);
                skipped.push({
                    produto_id: pid,
                    reporting_context: '*',
                    country: null,
                    reason: 'observação incompleta do produto',
                });
            }
            continue;
        }
        for (const dest of o.destinations) {
            const ctx = typeof dest?.reportingContext === 'string' ? dest.reportingContext.trim() : '';
            if (!ctx || ctx.toUpperCase() === 'GENERAL') continue;

            const approved = normalizeCountries(dest.approvedCountries);
            const pending = new Set(normalizeCountries(dest.pendingCountries));
            const disapproved = new Set(normalizeCountries(dest.disapprovedCountries));

            const ctxIssues = o.issues.filter((i) => {
                const ctxs = new Set<string>();
                for (const c of [i.reportingContext, i.type?.reportingContext]) if (c && c.trim()) ctxs.add(c.trim());
                const sev = i.severity;
                if (sev && typeof sev === 'object' && Array.isArray(sev.severityPerReportingContext)) {
                    for (const e of sev.severityPerReportingContext) if (e?.reportingContext?.trim()) ctxs.add(e.reportingContext.trim());
                }
                return ctxs.size === 0 || ctxs.has(ctx);
            });
            // Any issue in this context lacking explicit country evidence => cannot attribute => conservative.
            const unattributable = ctxIssues.some((i) => extractIssueCountries(i, ctx).length === 0);

            const observedCountries = new Set<string>([...approved, ...pending, ...disapproved]);
            for (const country of Array.from(observedCountries).sort()) {
                const dedup = `${account}::${pid}::${ctx}::${country}`;
                if (seen.has(dedup)) continue;
                seen.add(dedup);

                if (pending.has(country)) {
                    skipped.push({ produto_id: pid, reporting_context: ctx, country, reason: 'país pendente' });
                    continue;
                }
                if (unattributable) {
                    skipped.push({ produto_id: pid, reporting_context: ctx, country, reason: 'issue sem país explícito no contexto' });
                    continue;
                }
                if (disapproved.has(country)) {
                    const hasEvidence = ctxIssues.some((i) => extractIssueCountries(i, ctx).includes(country));
                    if (!hasEvidence) {
                        skipped.push({ produto_id: pid, reporting_context: ctx, country, reason: 'reprovado sem issue correspondente' });
                        continue;
                    }
                } else if (!approved.includes(country)) {
                    continue;
                }
                scopes.push({ account_id: account, produto_id: pid, reporting_context: ctx, country });
            }
        }
    }

    return {
        eligible: scopes.length > 0,
        scopes,
        skipped,
        reason:
            scopes.length > 0
                ? `Reconciliação por país restrita a ${scopes.length} escopo(s) explicitamente observados.`
                : 'Nenhum par (produto, contexto, país) com evidência explícita; nada será encerrado.',
        requiresSchemaSupport: true,
    };
}
