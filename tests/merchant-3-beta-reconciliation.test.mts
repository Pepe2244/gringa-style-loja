import test from 'node:test';
import assert from 'node:assert/strict';

import {
    buildCountryIssueIdentityKey,
    buildCountryReconciliationPlan,
    buildCoverageCompletenessReport,
    computeCatalogCoverage,
    evaluateResponseCompleteness,
    extractIssueCountries,
    isProjectedMerchantRequest,
    normalizeCountry,
    type CountryObservation,
} from '../lib/merchant-intelligence/reconciliation/index.ts';
import {
    hasMerchantApiFieldProjection,
    hasMerchantApiFieldProjectionHeader,
    normalizeGoogleProductStatus,
    type LocalCatalogProductRef,
} from '../lib/merchant-api-client.ts';
import {
    buildGranularReconciliationPlan,
    classifyMerchantSyncOutcome,
} from '../lib/merchant-sync-core.ts';

// ==============================================================================
// A01 — Per-country issue granularity & conservative reconciliation planning
// ==============================================================================

test('A01: identity key includes (account_id, produto_id, reportingContext, country, code, origin) and null country (-) never merges with real country', () => {
    const keyBr = buildCountryIssueIdentityKey({
        accountId: '123456789',
        produtoId: 42,
        reportingContext: 'FREE_LISTINGS',
        country: 'br',
        code: 'missing_gtin',
        origin: 'google_merchant_api',
    });
    const keyUs = buildCountryIssueIdentityKey({
        accountId: '123456789',
        produtoId: 42,
        reportingContext: 'FREE_LISTINGS',
        country: 'US',
        code: 'missing_gtin',
        origin: 'google_merchant_api',
    });
    const keyNull = buildCountryIssueIdentityKey({
        accountId: '123456789',
        produtoId: 42,
        reportingContext: 'FREE_LISTINGS',
        country: null,
        code: 'missing_gtin',
        origin: 'google_merchant_api',
    });
    const keyInvalidCountry = buildCountryIssueIdentityKey({
        accountId: '123456789',
        produtoId: 42,
        reportingContext: 'FREE_LISTINGS',
        country: 'BRAZIL',
        code: 'missing_gtin',
        origin: 'google_merchant_api',
    });
    const keyGlobal = buildCountryIssueIdentityKey({
        accountId: '123456789',
        produtoId: null,
        reportingContext: 'SHOPPING_ADS',
        country: 'BR',
        code: 'account::policy',
        origin: 'google_merchant_api',
    });

    assert.equal(keyBr, '123456789::42::free_listings::BR::missing_gtin::google_merchant_api');
    assert.equal(keyUs, '123456789::42::free_listings::US::missing_gtin::google_merchant_api');
    assert.equal(keyNull, '123456789::42::free_listings::-::missing_gtin::google_merchant_api');
    assert.equal(keyInvalidCountry, keyNull);
    assert.notEqual(keyNull, keyBr);
    assert.notEqual(keyBr, keyUs);
    assert.equal(keyGlobal, '123456789::global::shopping_ads::BR::account_policy::google_merchant_api');

    assert.equal(normalizeCountry(' br '), 'BR');
    assert.equal(normalizeCountry('USA'), null);
    assert.equal(normalizeCountry('12'), null);
    assert.equal(normalizeCountry(null), null);
});

test('A01: extractIssueCountries reads explicit countries only and never infers absent countries', () => {
    const withApplicableAndPerContext = extractIssueCountries(
        {
            code: 'price_mismatch',
            applicableCountries: ['br'],
            severity: {
                severityPerReportingContext: [
                    {
                        reportingContext: 'FREE_LISTINGS',
                        disapprovedCountries: ['us'],
                        demotedCountries: ['ar'],
                    },
                    {
                        reportingContext: 'SHOPPING_ADS',
                        disapprovedCountries: ['mx'],
                    },
                ],
            },
        },
        'FREE_LISTINGS'
    );
    assert.deepEqual(withApplicableAndPerContext, ['AR', 'BR', 'US']);

    const withoutCountry = extractIssueCountries(
        {
            code: 'policy_violation',
            reportingContext: 'FREE_LISTINGS',
        },
        'FREE_LISTINGS'
    );
    assert.deepEqual(withoutCountry, []);
});

test('A01: observed approved/disapproved countries produce scopes while pending, unobserved, and unattributable are skipped', () => {
    const observations: CountryObservation[] = [
        {
            produtoId: 101,
            isCompleteObservation: true,
            destinations: [
                {
                    reportingContext: 'FREE_LISTINGS',
                    approvedCountries: ['BR'],
                    pendingCountries: ['AR'],
                    disapprovedCountries: ['US', 'CL'],
                },
            ],
            issues: [
                {
                    code: 'invalid_shipping',
                    reportingContext: 'FREE_LISTINGS',
                    applicableCountries: ['US'],
                },
            ],
        },
    ];

    const plan = buildCountryReconciliationPlan({
        paginationComplete: true,
        truncatedByMaxPages: false,
        currentAccountId: '123456789',
        previousAccountId: '123456789',
        googleProductsCount: 1,
        localActiveProductsCount: 1,
        observations,
    });

    assert.equal(plan.eligible, true);
    assert.equal(plan.requiresSchemaSupport, true);
    // BR (approved) and US (disapproved with matching explicit issue) are eligible.
    // AR (pending) and CL (disapproved without matching issue) are skipped.
    // MX (unobserved) is never present in scopes.
    assert.deepEqual(plan.scopes, [
        { account_id: '123456789', produto_id: 101, reporting_context: 'FREE_LISTINGS', country: 'BR' },
        { account_id: '123456789', produto_id: 101, reporting_context: 'FREE_LISTINGS', country: 'US' },
    ]);
    assert.equal(plan.skipped.some((s) => s.country === 'AR' && s.reason === 'país pendente'), true);
    assert.equal(
        plan.skipped.some((s) => s.country === 'CL' && s.reason === 'reprovado sem issue correspondente'),
        true
    );
    assert.equal(plan.scopes.some((s) => s.country === 'MX'), false);
});

test('A01: issue without explicit country blocks per-country resolution for that context', () => {
    const plan = buildCountryReconciliationPlan({
        paginationComplete: true,
        truncatedByMaxPages: false,
        currentAccountId: '123456789',
        googleProductsCount: 1,
        localActiveProductsCount: 1,
        observations: [
            {
                produtoId: 202,
                isCompleteObservation: true,
                destinations: [
                    {
                        reportingContext: 'FREE_LISTINGS',
                        approvedCountries: ['BR', 'US'],
                    },
                    {
                        reportingContext: 'SHOPPING_ADS',
                        approvedCountries: ['BR'],
                    },
                ],
                issues: [
                    {
                        code: 'generic_warning',
                        reportingContext: 'FREE_LISTINGS',
                        // No applicableCountries and no severityPerReportingContext countries
                    },
                ],
            },
        ],
    });

    // FREE_LISTINGS is blocked for both BR and US because of unattributable issue
    assert.equal(plan.scopes.some((s) => s.reporting_context === 'FREE_LISTINGS'), false);
    assert.equal(
        plan.skipped.filter(
            (s) => s.reporting_context === 'FREE_LISTINGS' && s.reason === 'issue sem país explícito no contexto'
        ).length,
        2
    );
    // SHOPPING_ADS has no unattributable issues, so BR remains eligible
    assert.deepEqual(plan.scopes, [
        { account_id: '123456789', produto_id: 202, reporting_context: 'SHOPPING_ADS', country: 'BR' },
    ]);
});

test('A01: account change, empty Google response with local catalog, API errors, and incomplete pagination block plan', () => {
    const validObs: CountryObservation[] = [
        {
            produtoId: 10,
            isCompleteObservation: true,
            destinations: [{ reportingContext: 'FREE_LISTINGS', approvedCountries: ['BR'] }],
            issues: [],
        },
    ];

    const accountChanged = buildCountryReconciliationPlan({
        paginationComplete: true,
        truncatedByMaxPages: false,
        currentAccountId: '222222222',
        previousAccountId: '111111111',
        googleProductsCount: 1,
        localActiveProductsCount: 1,
        observations: validObs,
    });
    assert.equal(accountChanged.eligible, false);
    assert.deepEqual(accountChanged.scopes, []);
    assert.match(accountChanged.reason, /Mudança de conta/i);

    const emptyWithCatalog = buildCountryReconciliationPlan({
        paginationComplete: true,
        truncatedByMaxPages: false,
        currentAccountId: '111111111',
        googleProductsCount: 0,
        localActiveProductsCount: 10,
        observations: [],
    });
    assert.equal(emptyWithCatalog.eligible, false);
    assert.deepEqual(emptyWithCatalog.scopes, []);
    assert.match(emptyWithCatalog.reason, /Resposta vazia/i);

    const incompletePagination = buildCountryReconciliationPlan({
        paginationComplete: false,
        truncatedByMaxPages: false,
        currentAccountId: '111111111',
        googleProductsCount: 1,
        localActiveProductsCount: 1,
        observations: validObs,
    });
    assert.equal(incompletePagination.eligible, false);

    const apiErrors = buildCountryReconciliationPlan({
        hasApiErrors: true,
        paginationComplete: true,
        truncatedByMaxPages: false,
        currentAccountId: '111111111',
        googleProductsCount: 1,
        localActiveProductsCount: 1,
        observations: validObs,
    });
    assert.equal(apiErrors.eligible, false);
});

// ==============================================================================
// A02 — Response completeness vs local catalog coverage
// ==============================================================================

test('A02: complete response with incomplete catalog coverage (15/22) keeps responseComplete=true, percent=68.2, missingInGoogle=7', () => {
    const localProducts: LocalCatalogProductRef[] = Array.from({ length: 22 }, (_, i) => ({
        id: i + 1,
        nome: `Produto ${i + 1}`,
    }));
    const now = new Date('2026-12-02T12:00:00Z');
    const googleProducts = Array.from({ length: 15 }, (_, i) => ({
        offerId: String(i + 1),
        lastUpdateDate: '2026-11-30T12:00:00Z',
    }));

    const report = buildCoverageCompletenessReport({
        localProducts,
        googleProducts,
        now,
        responseObtained: true,
        paginationComplete: true,
        truncatedByMaxPages: false,
        responseProjected: false,
        hasApiErrors: false,
        dataSourcesError: false,
    });

    assert.equal(report.completeness.responseComplete, true);
    assert.deepEqual(report.completeness.reasons, []);
    assert.equal(report.coverageReliable, true);
    assert.equal(report.catalogCoverage.responseComplete, true);
    assert.equal(report.catalogCoverage.localProducts, 22);
    assert.equal(report.catalogCoverage.googleAssociated, 15);
    assert.equal(report.catalogCoverage.percent, 68.2);
    assert.equal(report.catalogCoverage.missingInGoogle, 7);
    assert.equal(report.coverage.missingInGoogleIds.length, 7);
});

test('A02: incomplete response sets coverageReliable=false while distinguishing completeness reasons', () => {
    const localProducts: LocalCatalogProductRef[] = [{ id: 1 }, { id: 2 }];
    const now = new Date('2026-12-02T12:00:00Z');

    const report = buildCoverageCompletenessReport({
        localProducts,
        googleProducts: [{ offerId: '1', lastUpdateDate: '2026-12-01T00:00:00Z' }],
        now,
        responseObtained: true,
        paginationComplete: false,
        truncatedByMaxPages: true,
        dataSourcesError: true,
    });

    assert.equal(report.completeness.responseComplete, false);
    assert.equal(report.coverageReliable, false);
    assert.equal(report.catalogCoverage.responseComplete, false);
    assert.ok(report.completeness.reasons.includes('PAGINATION_INCOMPLETE'));
    assert.ok(report.completeness.reasons.includes('TRUNCATED_BY_MAX_PAGES'));
    assert.ok(report.completeness.reasons.includes('DATA_SOURCES_FETCH_FAILED'));
});

test('A02: unmatched offerIds, duplicate offerIds, malformed entries, stale detection (unknown != stale), and empty response', () => {
    const localProducts: LocalCatalogProductRef[] = [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }];
    const now = new Date('2026-12-02T12:00:00Z');

    const coverage = computeCatalogCoverage({
        localProducts,
        googleProducts: [
            { offerId: '1', lastUpdateDate: '2026-10-01T00:00:00Z' }, // > 30 days => stale
            { offerId: '1', lastUpdateDate: '2026-10-10T00:00:00Z' }, // duplicate offerId, still > 30 days
            { offerId: '2', lastUpdateDate: '2026-11-25T00:00:00Z' }, // fresh
            { offerId: '3', lastUpdateDate: null }, // unknown date != stale
            { offerId: '99999' }, // unmatched offerId
            null, // malformed
            undefined, // malformed
            'bad-entry' as unknown as { offerId?: string }, // malformed
        ],
        now,
        staleAfterDays: 30,
    });

    assert.equal(coverage.googleAssociated, 3);
    assert.deepEqual(coverage.missingInGoogleIds, [4]);
    assert.deepEqual(coverage.googleNotAssociatedOfferIds, ['99999']);
    assert.deepEqual(coverage.duplicateOfferIds, ['1']);
    assert.equal(coverage.duplicates, 1);
    assert.deepEqual(coverage.staleLocalProductIds, [1]); // product 3 (null date) is NOT stale
    assert.equal(coverage.malformedEntries, 3);

    // Malformed entries automatically cause responseComplete=false & coverageReliable=false
    const reportWithMalformed = buildCoverageCompletenessReport({
        localProducts,
        googleProducts: [{ offerId: '1' }, null],
        now,
        responseObtained: true,
        paginationComplete: true,
        truncatedByMaxPages: false,
    });
    assert.equal(reportWithMalformed.completeness.responseComplete, false);
    assert.equal(reportWithMalformed.coverageReliable, false);
    assert.ok(reportWithMalformed.completeness.reasons.includes('MALFORMED_ENTRIES'));

    // Empty Google response with local catalog => percent: null, EMPTY_WITH_LOCAL_CATALOG
    const emptyReport = buildCoverageCompletenessReport({
        localProducts,
        googleProducts: [],
        now,
        responseObtained: true,
        paginationComplete: true,
        truncatedByMaxPages: false,
    });
    assert.equal(emptyReport.completeness.responseComplete, false);
    assert.ok(emptyReport.completeness.reasons.includes('EMPTY_WITH_LOCAL_CATALOG'));
    assert.equal(emptyReport.coverageReliable, false);
    assert.equal(emptyReport.catalogCoverage.percent, null);

    // No response obtained => responseComplete: null, percent: null
    const noResp = evaluateResponseCompleteness({
        responseObtained: false,
        paginationComplete: false,
        truncatedByMaxPages: false,
        googleProductsCount: 0,
        localProductsCount: 4,
    });
    assert.equal(noResp.responseComplete, null);
    assert.deepEqual(noResp.reasons, ['NO_RESPONSE']);
});

// ==============================================================================
// A03 — Field projection / field mask detection & reconciliation blocking
// ==============================================================================

test('A03: query params (fields, $fields, readMask, read_mask, fieldMask, updateMask, mask) and X-Goog-FieldMask header are detected', () => {
    const projectedPaths = [
        '/products/v1/accounts/123456789/products?fields=products.offerId',
        '/products/v1/accounts/123456789/products?$fields=products.name',
        '/products/v1/accounts/123456789/products?readMask=productStatus',
        '/products/v1/accounts/123456789/products?read_mask=productStatus',
        '/products/v1/accounts/123456789/products?fieldMask=products.offerId',
        '/products/v1/accounts/123456789/products?updateMask=price',
        '/products/v1/accounts/123456789/products?mask=name',
    ];

    for (const path of projectedPaths) {
        assert.equal(hasMerchantApiFieldProjection(path), true, `Expected projection detected for ${path}`);
        assert.equal(isProjectedMerchantRequest(path), true, `Expected isProjectedMerchantRequest=true for ${path}`);
    }

    const cleanPath = '/products/v1/accounts/123456789/products?pageSize=100&pageToken=abc';
    assert.equal(hasMerchantApiFieldProjection(cleanPath), false);
    assert.equal(isProjectedMerchantRequest(cleanPath), false);

    // Header object & Headers instance
    assert.equal(hasMerchantApiFieldProjectionHeader({ 'X-Goog-FieldMask': 'products.offerId' }), true);
    assert.equal(hasMerchantApiFieldProjectionHeader({ 'x-goog-fieldmask': 'products.name' }), true);
    assert.equal(isProjectedMerchantRequest(cleanPath, { 'X-Goog-FieldMask': 'products.name' }), true);

    const headersInstance = new Headers({ 'X-Goog-FieldMask': 'products.productStatus' });
    assert.equal(hasMerchantApiFieldProjectionHeader(headersInstance), true);
    assert.equal(isProjectedMerchantRequest(cleanPath, headersInstance), true);

    assert.equal(
        isProjectedMerchantRequest(cleanPath, new Headers({ Authorization: 'Bearer test', Accept: 'application/json' })),
        false
    );
});

test('A03: projected response blocks reconciliation even when arrays are present and adds RESPONSE_PROJECTED / MALFORMED_PRODUCT_ENTRIES', () => {
    const projectedOmittedQuality = normalizeGoogleProductStatus(
        {
            destinationStatuses: [
                { reportingContext: 'FREE_LISTINGS', approvedCountries: ['BR'] },
            ],
        },
        { responseProjected: true }
    );

    assert.equal(projectedOmittedQuality.responseProjected, true);
    assert.equal(projectedOmittedQuality.itemLevelIssuesState, 'projected_untrusted');
    assert.equal(projectedOmittedQuality.hasCompleteItemLevelIssues, false);
    assert.equal(projectedOmittedQuality.isCompleteObservation, false);

    // Even when arrays are explicitly present in a projected response, reconciliation is blocked
    const projectedPresentQuality = normalizeGoogleProductStatus(
        {
            destinationStatuses: [
                { reportingContext: 'FREE_LISTINGS', approvedCountries: ['BR'] },
            ],
            itemLevelIssues: [],
        },
        { responseProjected: true }
    );
    assert.equal(projectedPresentQuality.responseProjected, true);

    const granularPlan = buildGranularReconciliationPlan({
        paginationComplete: true,
        truncatedByMaxPages: false,
        responseProjected: true,
        currentAccountId: '123456789',
        googleProductsCount: 1,
        localActiveProductsCount: 1,
        observations: [
            {
                produtoId: 10,
                hasProductStatus: true,
                hasCompleteItemLevelIssues: true,
                reportingContexts: ['FREE_LISTINGS'],
            },
        ],
    });
    assert.equal(granularPlan.eligible, false);
    assert.deepEqual(granularPlan.scopes, []);
    assert.match(granularPlan.reason, /projetada/i);

    const countryPlan = buildCountryReconciliationPlan({
        paginationComplete: true,
        truncatedByMaxPages: false,
        responseProjected: true,
        currentAccountId: '123456789',
        googleProductsCount: 1,
        localActiveProductsCount: 1,
        observations: [
            {
                produtoId: 10,
                isCompleteObservation: true,
                destinations: [{ reportingContext: 'FREE_LISTINGS', approvedCountries: ['BR'] }],
                issues: [],
            },
        ],
    });
    assert.equal(countryPlan.eligible, false);
    assert.deepEqual(countryPlan.scopes, []);

    const outcome = classifyMerchantSyncOutcome({
        paginationComplete: true,
        truncatedByMaxPages: false,
        dataSourcesError: false,
        googleProductsCount: 10,
        localActiveProductsCount: 10,
        matchedLocalProductsCount: 10,
        unmatchedGoogleProductsCount: 0,
        duplicateOfferIdsCount: 0,
        incompleteObservationsCount: 0,
        responseProjected: true,
        malformedProductEntriesCount: 2,
    });
    assert.equal(outcome.finalStatus, 'partial');
    assert.ok(outcome.partialReasons.includes('RESPONSE_PROJECTED'));
    assert.ok(outcome.partialReasons.includes('MALFORMED_PRODUCT_ENTRIES'));
});
