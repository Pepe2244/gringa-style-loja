/**
 * Merchant 3.0 Beta (Agent 4) — A02: Google response COMPLETENESS vs local catalog COVERAGE.
 * Pure, no I/O, `now` injected. Two distinct outputs, composed only by the report builder.
 * Unknown != zero: with no usable Google response nothing is asserted as "missing".
 */
import type { IntelligenceOverviewView } from '../view-types.ts';
import {
    resolveOfferIdToLocalProductId,
    type GoogleMerchantProductRecord,
    type LocalCatalogProductRef,
} from '../../merchant-api-client.ts';

export type ResponseIncompleteReason =
    | 'NO_RESPONSE'
    | 'PAGINATION_INCOMPLETE'
    | 'TRUNCATED_BY_MAX_PAGES'
    | 'RESPONSE_PROJECTED'
    | 'API_ERRORS'
    | 'MALFORMED_ENTRIES'
    | 'EMPTY_WITH_LOCAL_CATALOG'
    | 'DATA_SOURCES_FETCH_FAILED';

export interface ResponseCompletenessInput {
    /** false/undefined = no response was obtained at all. */
    responseObtained?: boolean;
    paginationComplete: boolean;
    truncatedByMaxPages: boolean;
    responseProjected?: boolean;
    hasApiErrors?: boolean;
    malformedEntriesCount?: number;
    dataSourcesError?: boolean;
    googleProductsCount: number;
    localProductsCount: number;
}

export interface ResponseCompletenessReport {
    /** null = unknown (no response). true only when every guard passes. */
    responseComplete: boolean | null;
    reasons: ResponseIncompleteReason[];
}

/** Completeness describes ONLY the Google response, never how much of the catalog it covers. */
export function evaluateResponseCompleteness(input: ResponseCompletenessInput): ResponseCompletenessReport {
    if (input.responseObtained === false) {
        return { responseComplete: null, reasons: ['NO_RESPONSE'] };
    }
    const reasons: ResponseIncompleteReason[] = [];
    if (!input.paginationComplete) reasons.push('PAGINATION_INCOMPLETE');
    if (input.truncatedByMaxPages) reasons.push('TRUNCATED_BY_MAX_PAGES');
    if (input.responseProjected === true) reasons.push('RESPONSE_PROJECTED');
    if (input.hasApiErrors === true) reasons.push('API_ERRORS');
    if ((input.malformedEntriesCount ?? 0) > 0) reasons.push('MALFORMED_ENTRIES');
    if (input.dataSourcesError === true) reasons.push('DATA_SOURCES_FETCH_FAILED');
    if (input.googleProductsCount === 0 && input.localProductsCount > 0) reasons.push('EMPTY_WITH_LOCAL_CATALOG');
    return { responseComplete: reasons.length === 0, reasons };
}

export interface CoverageGoogleProduct {
    offerId?: string | null;
    name?: string | null;
    lastUpdateDate?: string | null;
}

export interface CatalogCoverageInput {
    localProducts: ReadonlyArray<LocalCatalogProductRef>;
    googleProducts: ReadonlyArray<CoverageGoogleProduct | GoogleMerchantProductRecord | null | undefined>;
    /** Injected clock. Required for stale detection. */
    now: Date;
    /** Google product with lastUpdateDate older than this is stale (default 30). */
    staleAfterDays?: number;
}

export interface CatalogCoverageResult {
    localProducts: number;
    googleAssociated: number; // distinct local products with >=1 Google entry
    percent: number | null; // null when local catalog is empty
    missingInGoogleIds: number[];
    googleNotAssociatedOfferIds: string[];
    duplicateOfferIds: string[]; // offerIds seen more than once
    duplicates: number; // extra occurrences of the same offerId
    staleLocalProductIds: number[]; // associated products whose Google data is stale
    malformedEntries: number;
}

function isUsableEntry(value: unknown): value is CoverageGoogleProduct {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Coverage: how much of the LOCAL catalog is represented in Google. Independent of completeness. */
export function computeCatalogCoverage(input: CatalogCoverageInput): CatalogCoverageResult {
    const staleMs = Math.max(1, input.staleAfterDays ?? 30) * 86_400_000;
    const nowMs = input.now.getTime();

    const associated = new Map<number, number | null>(); // local id -> latest lastUpdate ms (null unknown)
    const offerCounts = new Map<string, number>();
    const notAssociated = new Set<string>();
    let malformed = 0;

    for (const entry of input.googleProducts) {
        if (!isUsableEntry(entry)) {
            malformed += 1;
            continue;
        }
        const rawOffer = String(entry.offerId ?? entry.name ?? '').trim();
        if (rawOffer) offerCounts.set(rawOffer, (offerCounts.get(rawOffer) ?? 0) + 1);

        const localId = resolveOfferIdToLocalProductId(String(entry.offerId ?? '') || null, input.localProducts);
        if (localId === null) {
            if (rawOffer) notAssociated.add(rawOffer);
            continue;
        }
        const parsed = entry.lastUpdateDate ? Date.parse(entry.lastUpdateDate) : NaN;
        const ms = Number.isFinite(parsed) ? parsed : null;
        const prev = associated.get(localId);
        if (prev === undefined) associated.set(localId, ms);
        else if (ms !== null && (prev === null || ms > prev)) associated.set(localId, ms);
    }

    const duplicateOfferIds: string[] = [];
    let duplicates = 0;
    for (const [offer, count] of offerCounts) {
        if (count > 1) {
            duplicateOfferIds.push(offer);
            duplicates += count - 1;
        }
    }

    const localIds = new Set(input.localProducts.map((p) => p.id));
    const missing: number[] = [];
    for (const id of localIds) if (!associated.has(id)) missing.push(id);

    const stale: number[] = [];
    for (const [id, ms] of associated) {
        // unknown update date is NOT stale (unknown != stale)
        if (ms !== null && nowMs - ms > staleMs) stale.push(id);
    }

    const localCount = localIds.size;
    const associatedCount = Array.from(associated.keys()).filter((id) => localIds.has(id)).length;
    return {
        localProducts: localCount,
        googleAssociated: associatedCount,
        percent: localCount === 0 ? null : Math.round((associatedCount / localCount) * 1000) / 10,
        missingInGoogleIds: missing.sort((a, b) => a - b),
        googleNotAssociatedOfferIds: Array.from(notAssociated).sort(),
        duplicateOfferIds: duplicateOfferIds.sort(),
        duplicates,
        staleLocalProductIds: stale.sort((a, b) => a - b),
        malformedEntries: malformed,
    };
}

export interface CoverageCompletenessReport {
    completeness: ResponseCompletenessReport;
    coverage: CatalogCoverageResult;
    /**
     * When the response is not provably complete, `percent`/`missingInGoogle` are observed
     * lower-bound figures, NOT proof of absence. `coverageReliable` tells consumers.
     */
    coverageReliable: boolean;
    /** Exact shape of IntelligenceOverviewView.catalogCoverage. */
    catalogCoverage: IntelligenceOverviewView['catalogCoverage'];
    staleProducts: number;
}

export function buildCoverageCompletenessReport(
    input: CatalogCoverageInput & Omit<ResponseCompletenessInput, 'googleProductsCount' | 'localProductsCount'>
): CoverageCompletenessReport {
    const coverage = computeCatalogCoverage(input);
    const completeness = evaluateResponseCompleteness({
        responseObtained: input.responseObtained,
        paginationComplete: input.paginationComplete,
        truncatedByMaxPages: input.truncatedByMaxPages,
        responseProjected: input.responseProjected,
        hasApiErrors: input.hasApiErrors,
        malformedEntriesCount: (input.malformedEntriesCount ?? 0) + coverage.malformedEntries,
        dataSourcesError: input.dataSourcesError,
        googleProductsCount: input.googleProducts.length,
        localProductsCount: coverage.localProducts,
    });
    const coverageReliable = completeness.responseComplete === true;
    const noData = input.responseObtained === false || completeness.reasons.includes('EMPTY_WITH_LOCAL_CATALOG');
    return {
        completeness,
        coverage,
        coverageReliable,
        staleProducts: coverage.staleLocalProductIds.length,
        catalogCoverage: {
            localProducts: coverage.localProducts,
            googleAssociated: coverage.googleAssociated,
            percent: noData ? null : coverage.percent,
            responseComplete: completeness.responseComplete,
            missingInGoogle: coverage.missingInGoogleIds.length,
            googleNotAssociated: coverage.googleNotAssociatedOfferIds.length,
            duplicates: coverage.duplicates,
        },
    };
}
