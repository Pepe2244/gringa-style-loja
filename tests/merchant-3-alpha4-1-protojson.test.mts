import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
    assertMerchantApiOperationAllowed,
    fetchMerchantAccountProducts,
    hasMerchantApiFieldProjection,
    mapGoogleProductToStatusAndIssues,
    MerchantApiSecurityError,
    normalizeGoogleProductStatus,
    summarizeDestinationStatuses,
    validateMerchantApiRequestTarget,
    type GoogleMerchantProductRecord,
} from '../lib/merchant-api-client.ts';
import { buildGranularReconciliationPlan } from '../lib/merchant-sync-core.ts';
import {
    executeMerchantReadOnlySync,
    type MerchantSyncPersistenceAdapter,
} from '../lib/merchant-sync-executor.ts';

const REAL_ACCOUNT_ID = '5342198765';
const REAL_22_PRODUCT_IDS = [3, 4, 5, 6, 8, 12, 13, 14, 15, 19, 20, 22, 23, 24, 27, 28, 30, 31, 32, 33, 34, 35];

function build22LocalProducts() {
    return REAL_22_PRODUCT_IDS.map((id) => ({
        id,
        nome: `Produto Gringa #${id}`,
        item_group_id: `GS-${id}`,
    }));
}

function buildOfficialProtoJsonProduct(id: number): GoogleMerchantProductRecord {
    return {
        name: `accounts/${REAL_ACCOUNT_ID}/products/online~pt~BR~${id}`,
        offerId: String(id),
        contentLanguage: 'pt',
        feedLabel: 'BR',
        dataSource: `accounts/${REAL_ACCOUNT_ID}/dataSources/104590`,
        productStatus: {
            destinationStatuses: [
                {
                    reportingContext: 'FREE_LOCAL_LISTINGS',
                    approvedCountries: ['BR'],
                },
                {
                    reportingContext: 'FREE_LISTINGS',
                    approvedCountries: ['BR'],
                },
            ],
            creationDate: '2026-09-22T18:38:27.243Z',
            lastUpdateDate: '2026-12-02T03:00:00Z',
            googleExpirationDate: '2027-01-01T08:50:27Z',
        },
    };
}

function build22ProtoJsonProductsFixture(): GoogleMerchantProductRecord[] {
    return REAL_22_PRODUCT_IDS.map((id) => buildOfficialProtoJsonProduct(id));
}

function createStatefulAdapter(overrides: Partial<MerchantSyncPersistenceAdapter> = {}): MerchantSyncPersistenceAdapter {
    const localProducts = build22LocalProducts();
    return {
        async getIntegration() {
            return {
                data: {
                    provider: 'google_merchant',
                    enabled: true,
                    sync_mode: 'xml_primary_api_readonly',
                    merchant_account_id: REAL_ACCOUNT_ID,
                    config: { write_locked: true, alpha_readonly: true },
                    last_fencing_token: 0,
                    last_synced_account_id: REAL_ACCOUNT_ID,
                },
                error: null,
            };
        },
        async enqueueJob() {
            return { data: { id: 'job-a4-1' }, error: null };
        },
        async claimJob() {
            return {
                data: [
                    {
                        id: 'job-a4-1',
                        attempts: 1,
                        max_attempts: 3,
                        fencing_token: 2,
                        lease_owner: 'admin_manual:alpha4_1_worker',
                    },
                ],
                error: null,
            };
        },
        async renewLease() {
            return { data: true, error: null };
        },
        async listLocalProducts() {
            return { data: localProducts, error: null };
        },
        async commitSyncResult(params) {
            return {
                data: {
                    committed: true,
                    final_status: params.p_final_status ?? 'succeeded',
                    statuses_upserted: params.p_statuses.length,
                    issues_upserted: params.p_issues.length,
                    issues_resolved: 0,
                    ignored_preserved: 0,
                    reconciliation_scopes_applied: params.p_reconciliation_scopes.length,
                    fencing_token: params.p_fencing_token,
                },
                error: null,
            };
        },
        async failJob() {
            return { data: { updated: true, next_status: 'queued' }, error: null };
        },
        async insertAuditLog() {
            return { error: null };
        },
        ...overrides,
    };
}

const okDeps = {
    isFeatureEnabled: () => true,
    writeLocked: true,
    getAuthStatus: () => ({
        configured: true,
        source: 'json' as const,
        maskedClientEmail: 'sync***@synthetic.iam.gserviceaccount.com',
        projectId: 'synthetic-project',
        missingVars: [],
        error: null,
    }),
    getAccessToken: async () => 'ya29.synthetic_token',
    listDataSources: async () => [{ name: `accounts/${REAL_ACCOUNT_ID}/dataSources/104590` }],
};

test('Alpha.4.1 Caso 1 & 23: 22 produtos com productStatus valido e itemLevelIssues omitido (ProtoJSON) resultam em succeeded completo sem falso partial', async () => {
    const committedCalls: Parameters<MerchantSyncPersistenceAdapter['commitSyncResult']>[0][] = [];
    const adapter = createStatefulAdapter({
        async commitSyncResult(params) {
            committedCalls.push(params);
            return {
                data: {
                    committed: true,
                    final_status: params.p_final_status,
                    statuses_upserted: params.p_statuses.length,
                    issues_upserted: params.p_issues.length,
                    issues_resolved: 0,
                    ignored_preserved: 0,
                    reconciliation_scopes_applied: params.p_reconciliation_scopes.length,
                    fencing_token: params.p_fencing_token,
                },
                error: null,
            };
        },
    });

    const fixture22 = build22ProtoJsonProductsFixture();
    const res = await executeMerchantReadOnlySync(
        adapter,
        { actor: 'admin_manual', trigger: 'admin_manual', leaseOwner: 'worker-22' },
        {
            ...okDeps,
            fetchProducts: async () => ({
                products: fixture22,
                pagesFetched: 1,
                complete: true,
                truncatedByMaxPages: false,
                responseProjected: false,
            }),
        }
    );

    assert.equal(res.status, 'succeeded');
    assert.deepEqual(res.partialReasons, []);
    assert.equal(res.productsFetched, 22);
    assert.equal(res.matchedLocalProducts, 22);
    assert.equal(res.unmatchedGoogleProducts, 0);
    assert.equal(res.openIssuesSynced, 0);
    assert.deepEqual(res.observedContexts, ['FREE_LISTINGS', 'FREE_LOCAL_LISTINGS']);
    assert.equal(res.reconciliationApplied, true);
    assert.equal(res.reconciliationScopesCount, 44); // 22 produtos x 2 contextos observados

    const committedParams = committedCalls[0];
    assert.ok(committedParams);
    assert.equal(committedParams.p_final_status, 'succeeded');
    assert.equal(committedParams.p_result_summary.protoJsonOmittedIssuesCount, 22);
    assert.equal(committedParams.p_result_summary.incompleteObservationsCount, 0);
    assert.equal(committedParams.p_result_summary.responseProjected, false);
    // SHOPPING_ADS nao observado JAMAIS entra no escopo de reconciliacao
    assert.ok(
        committedParams.p_reconciliation_scopes.every(
            (s) => s.reporting_context === 'FREE_LISTINGS' || s.reporting_context === 'FREE_LOCAL_LISTINGS'
        )
    );
});

test('Alpha.4.1 Casos 2 & 3: lista vazia explicita [] e lista preenchida de issues são normalizadas corretamente', async () => {
    const localProducts = build22LocalProducts();

    const explicitEmpty = normalizeGoogleProductStatus({
        destinationStatuses: [{ reportingContext: 'FREE_LISTINGS', approvedCountries: ['BR'] }],
        itemLevelIssues: [],
    });
    assert.equal(explicitEmpty.itemLevelIssuesState, 'present_empty');
    assert.equal(explicitEmpty.hasCompleteItemLevelIssues, true);
    assert.equal(explicitEmpty.isCompleteObservation, true);

    const populated = mapGoogleProductToStatusAndIssues(
        {
            offerId: '28',
            productStatus: {
                destinationStatuses: [
                    { reportingContext: 'FREE_LISTINGS', approvedCountries: ['BR'] },
                    { reportingContext: 'SHOPPING_ADS', disapprovedCountries: ['BR'] },
                ],
                itemLevelIssues: [
                    {
                        code: 'missing_shipping',
                        reportingContext: 'SHOPPING_ADS',
                        attribute: 'shipping',
                        description: 'Falta frete para Shopping Ads',
                        severity: {
                            severityPerReportingContext: [
                                { reportingContext: 'SHOPPING_ADS', severity: 'DISAPPROVED', disapprovedCountries: ['BR'] },
                            ],
                        },
                    },
                ],
            },
        },
        localProducts,
        REAL_ACCOUNT_ID
    );
    assert.equal(populated.itemLevelIssuesState, 'present_non_empty');
    assert.equal(populated.isCompleteObservation, true);
    assert.equal(populated.issues.length, 1);
    assert.equal(populated.issues[0].code, 'missing_shipping');
    assert.equal(populated.statusRow?.approval_status, 'limited');

    const resExplicitEmpty = await executeMerchantReadOnlySync(
        createStatefulAdapter(),
        { actor: 'admin', trigger: 'admin_manual', leaseOwner: 'w-empty-arr' },
        {
            ...okDeps,
            fetchProducts: async () => ({
                products: [
                    {
                        offerId: '28',
                        productStatus: {
                            destinationStatuses: [{ reportingContext: 'FREE_LISTINGS', approvedCountries: ['BR'] }],
                            itemLevelIssues: [],
                        },
                    },
                ],
                pagesFetched: 1,
                complete: true,
                truncatedByMaxPages: false,
                responseProjected: false,
            }),
        }
    );
    assert.equal(resExplicitEmpty.status, 'succeeded');
});

test('Alpha.4.1 Casos 4, 5, 6 & 7: productStatus ausente/malformado e itemLevelIssues invalido ou com elementos malformados permanecem parciais e sem reconciliacao', async () => {
    const localProducts = build22LocalProducts();

    // Caso 4: productStatus ausente
    const missingPs = mapGoogleProductToStatusAndIssues({ offerId: '28' }, localProducts, REAL_ACCOUNT_ID);
    assert.equal(missingPs.productStatusState, 'missing');
    assert.equal(missingPs.hasProductStatus, false);
    assert.equal(missingPs.isCompleteObservation, false);
    assert.equal(missingPs.statusRow?.approval_status, 'unknown');
    assert.deepEqual(missingPs.reconcilableReportingContexts, []);

    // Caso 5: productStatus malformado (null, array, string)
    for (const malformedPs of [null, [], 'ok', 123] as unknown[]) {
        const mapped = mapGoogleProductToStatusAndIssues(
            { offerId: '28', productStatus: malformedPs as GoogleMerchantProductRecord['productStatus'] },
            localProducts,
            REAL_ACCOUNT_ID
        );
        assert.equal(mapped.productStatusState, 'invalid');
        assert.equal(mapped.isCompleteObservation, false);
        assert.equal(mapped.statusRow?.approval_status, 'unknown');
        assert.deepEqual(mapped.reconcilableReportingContexts, []);
    }

    // Caso 6: itemLevelIssues invalido (null, string, number, object)
    for (const invalidIssues of [null, 'none', 42, {}] as unknown[]) {
        const mapped = mapGoogleProductToStatusAndIssues(
            {
                offerId: '28',
                productStatus: {
                    destinationStatuses: [{ reportingContext: 'FREE_LISTINGS', approvedCountries: ['BR'] }],
                    itemLevelIssues: invalidIssues as unknown as [],
                },
            },
            localProducts,
            REAL_ACCOUNT_ID
        );
        assert.equal(mapped.itemLevelIssuesState, 'invalid_type');
        assert.equal(mapped.hasCompleteItemLevelIssues, false);
        assert.equal(mapped.isCompleteObservation, false);
        assert.deepEqual(mapped.reconcilableReportingContexts, []);
    }

    // Caso 7: elementos invalidos dentro de itemLevelIssues (preserva issue valida irma, bloqueia reconciliacao)
    const malformedElements = mapGoogleProductToStatusAndIssues(
        {
            offerId: '28',
            productStatus: {
                destinationStatuses: [{ reportingContext: 'FREE_LISTINGS', approvedCountries: ['BR'] }],
                itemLevelIssues: [
                    { code: 'valid_warn', description: 'Aviso valido', reportingContext: 'FREE_LISTINGS', severity: 'DEMOTED' },
                    null as unknown as Record<string, unknown>,
                    {} as unknown as Record<string, unknown>,
                    { code: 999 } as unknown as Record<string, unknown>,
                ],
            },
        },
        localProducts,
        REAL_ACCOUNT_ID
    );
    assert.equal(malformedElements.itemLevelIssuesState, 'invalid_elements');
    assert.equal(malformedElements.hasCompleteItemLevelIssues, false);
    assert.equal(malformedElements.isCompleteObservation, false);
    assert.equal(malformedElements.issues.length, 1);
    assert.deepEqual(malformedElements.reconcilableReportingContexts, []);

    // Confirmar executor mantem status='partial' e reconciliationApplied=false
    const partialRes = await executeMerchantReadOnlySync(
        createStatefulAdapter(),
        { actor: 'admin', trigger: 'admin_manual', leaseOwner: 'w-invalid-elements' },
        {
            ...okDeps,
            fetchProducts: async () => ({
                products: [
                    { offerId: '3', productStatus: undefined },
                    {
                        offerId: '4',
                        productStatus: {
                            destinationStatuses: [{ reportingContext: 'FREE_LISTINGS', approvedCountries: ['BR'] }],
                            itemLevelIssues: null as unknown as [],
                        },
                    },
                    {
                        offerId: '5',
                        productStatus: {
                            destinationStatuses: [{ reportingContext: 'FREE_LISTINGS', approvedCountries: ['BR'] }],
                            itemLevelIssues: [{} as unknown as Record<string, unknown>],
                        },
                    },
                ],
                pagesFetched: 1,
                complete: true,
                truncatedByMaxPages: false,
            }),
        }
    );
    assert.equal(partialRes.status, 'partial');
    assert.ok(partialRes.partialReasons.includes('INCOMPLETE_PRODUCT_STATUS_OR_ISSUES'));
    assert.equal(partialRes.reconciliationApplied, false);
});

test('Alpha.4.1 Casos 8 & 9: destinationStatuses ausente ou vazio nunca presume aprovacao nem libera reconciliacao', async () => {
    const localProducts = build22LocalProducts();

    // Caso 8: destinationStatuses ausente -> unknown, incompleto, zero escopos
    const omittedDest = mapGoogleProductToStatusAndIssues(
        {
            offerId: '28',
            productStatus: {
                creationDate: '2026-09-22T18:38:27.243Z',
            },
        },
        localProducts,
        REAL_ACCOUNT_ID
    );
    assert.equal(omittedDest.destinationStatusesState, 'omitted');
    assert.equal(omittedDest.hasValidDestinationStatuses, false);
    assert.equal(omittedDest.isCompleteObservation, false);
    assert.equal(omittedDest.statusRow?.approval_status, 'unknown');
    assert.deepEqual(omittedDest.reconcilableReportingContexts, []);

    // Caso 9: destinationStatuses vazio [] -> unknown (nunca approved/disapproved), zero escopos
    const emptyDest = mapGoogleProductToStatusAndIssues(
        {
            offerId: '28',
            productStatus: {
                destinationStatuses: [],
            },
        },
        localProducts,
        REAL_ACCOUNT_ID
    );
    assert.equal(emptyDest.destinationStatusesState, 'present_empty');
    assert.equal(emptyDest.statusRow?.approval_status, 'unknown');
    assert.deepEqual(emptyDest.observedReportingContexts, []);
    assert.deepEqual(emptyDest.reconcilableReportingContexts, []);

    // Elementos malformados em destinationStatuses -> bloqueados conservadoramente
    const malformedDest = mapGoogleProductToStatusAndIssues(
        {
            offerId: '28',
            productStatus: {
                destinationStatuses: [{ reportingContext: 'FREE_LISTINGS', approvedCountries: 'BR' as unknown as string[] }],
            },
        },
        localProducts,
        REAL_ACCOUNT_ID
    );
    assert.equal(malformedDest.destinationStatusesState, 'invalid_elements');
    assert.equal(malformedDest.hasValidDestinationStatuses, false);
    assert.equal(malformedDest.isCompleteObservation, false);
    assert.deepEqual(malformedDest.reconcilableReportingContexts, []);
});

test('Alpha.4.1 Caso 10: resposta projetada/filtrada é bloqueada no cliente HTTP e rejeitada na reconciliacao', async () => {
    const listPolicy = assertMerchantApiOperationAllowed('list_products', 'xml_primary_api_readonly', false);

    assert.equal(hasMerchantApiFieldProjection('/products/v1/accounts/5342198765/products?pageSize=100'), false);
    for (const projectedUrl of [
        '/products/v1/accounts/5342198765/products?fields=products.offerId',
        '/products/v1/accounts/5342198765/products?$fields=products.name',
        '/products/v1/accounts/5342198765/products?readMask=offerId',
        '/products/v1/accounts/5342198765/products?fieldMask=productStatus',
        '/products/v1/accounts/5342198765/products?mask=offerId',
    ]) {
        assert.equal(hasMerchantApiFieldProjection(projectedUrl), true);
        assert.throws(
            () => validateMerchantApiRequestTarget(listPolicy, projectedUrl),
            MerchantApiSecurityError
        );
    }

    const resProjected = await executeMerchantReadOnlySync(
        createStatefulAdapter(),
        { actor: 'admin', trigger: 'admin_manual', leaseOwner: 'w-projected' },
        {
            ...okDeps,
            fetchProducts: async () => ({
                products: build22ProtoJsonProductsFixture(),
                pagesFetched: 1,
                complete: true,
                truncatedByMaxPages: false,
                responseProjected: true,
            }),
        }
    );
    assert.equal(resProjected.status, 'partial');
    assert.ok(resProjected.partialReasons.includes('INCOMPLETE_PRODUCT_STATUS_OR_ISSUES'));
    assert.equal(resProjected.reconciliationApplied, false);
});

test('Alpha.4.1 Casos 11, 12, 13, 14 & 15: paginacao completa vs incompleta, falha em dataSources, offerId duplicado e nao associado', async () => {
    // Caso 11: paginacao incompleta
    const incompletePageRes = await executeMerchantReadOnlySync(
        createStatefulAdapter(),
        { actor: 'admin', trigger: 'admin_manual', leaseOwner: 'w-inc-page' },
        {
            ...okDeps,
            fetchProducts: async () => ({
                products: build22ProtoJsonProductsFixture().slice(0, 10),
                pagesFetched: 1,
                complete: false,
                truncatedByMaxPages: true,
                responseProjected: false,
            }),
        }
    );
    assert.equal(incompletePageRes.status, 'partial');
    assert.ok(incompletePageRes.partialReasons.includes('PAGINATION_INCOMPLETE'));
    assert.ok(incompletePageRes.partialReasons.includes('TRUNCATED_BY_MAX_PAGES'));
    assert.equal(incompletePageRes.reconciliationApplied, false);

    // Caso 12: paginacao completa em 2 paginas reais simuladas via fetchMerchantAccountProducts
    let pageCalls = 0;
    const mockFetch: typeof fetch = async (input) => {
        pageCalls += 1;
        const url = String(input);
        const half1 = build22ProtoJsonProductsFixture().slice(0, 11);
        const half2 = build22ProtoJsonProductsFixture().slice(11);
        if (!url.includes('pageToken=pg2')) {
            return new Response(JSON.stringify({ products: half1, nextPageToken: 'pg2' }), { status: 200 });
        }
        return new Response(JSON.stringify({ products: half2 }), { status: 200 });
    };
    const fetched2Pages = await fetchMerchantAccountProducts({
        accountId: REAL_ACCOUNT_ID,
        accessToken: 'ya29.synthetic_token',
        fetchImpl: mockFetch,
    });
    assert.equal(pageCalls, 2);
    assert.equal(fetched2Pages.complete, true);
    assert.equal(fetched2Pages.responseProjected, false);
    const completePageRes = await executeMerchantReadOnlySync(
        createStatefulAdapter(),
        { actor: 'admin', trigger: 'admin_manual', leaseOwner: 'w-comp-page' },
        {
            ...okDeps,
            fetchProducts: async () => fetched2Pages,
        }
    );
    assert.equal(completePageRes.status, 'succeeded');

    // Caso 13: falha em listDataSources -> partial even when 22 ProtoJSON products succeed
    const dsFailRes = await executeMerchantReadOnlySync(
        createStatefulAdapter(),
        { actor: 'admin', trigger: 'admin_manual', leaseOwner: 'w-ds-fail' },
        {
            ...okDeps,
            listDataSources: async () => {
                throw new Error('503 temp error');
            },
            fetchProducts: async () => ({
                products: build22ProtoJsonProductsFixture(),
                pagesFetched: 1,
                complete: true,
                truncatedByMaxPages: false,
                responseProjected: false,
            }),
        }
    );
    assert.equal(dsFailRes.status, 'partial');
    assert.ok(dsFailRes.partialReasons.includes('DATA_SOURCES_FETCH_FAILED'));

    // Caso 14: Offer IDs duplicados -> partial
    const dupRes = await executeMerchantReadOnlySync(
        createStatefulAdapter(),
        { actor: 'admin', trigger: 'admin_manual', leaseOwner: 'w-dup' },
        {
            ...okDeps,
            fetchProducts: async () => ({
                products: [
                    buildOfficialProtoJsonProduct(28),
                    buildOfficialProtoJsonProduct(28),
                ],
                pagesFetched: 1,
                complete: true,
                truncatedByMaxPages: false,
                responseProjected: false,
            }),
        }
    );
    assert.equal(dupRes.status, 'partial');
    assert.equal(dupRes.duplicateOfferIdsCount, 1);
    assert.ok(dupRes.partialReasons.includes('DUPLICATE_OFFER_IDS'));

    // Caso 15: Produto nao associado -> partial, produto orfao nao emite escopos de reconciliacao
    let scopesWithOrphan: unknown[] = [];
    const orphanRes = await executeMerchantReadOnlySync(
        createStatefulAdapter({
            async commitSyncResult(params) {
                scopesWithOrphan = params.p_reconciliation_scopes;
                return { data: { committed: true, final_status: params.p_final_status }, error: null };
            },
        }),
        { actor: 'admin', trigger: 'admin_manual', leaseOwner: 'w-orphan' },
        {
            ...okDeps,
            fetchProducts: async () => ({
                products: [
                    buildOfficialProtoJsonProduct(28),
                    buildOfficialProtoJsonProduct(99999),
                ],
                pagesFetched: 1,
                complete: true,
                truncatedByMaxPages: false,
                responseProjected: false,
            }),
        }
    );
    assert.equal(orphanRes.status, 'partial');
    assert.equal(orphanRes.unmatchedGoogleProducts, 1);
    assert.ok(orphanRes.partialReasons.includes('UNMATCHED_GOOGLE_PRODUCTS'));
    assert.deepEqual(
        scopesWithOrphan.map((s) => (s as { produto_id: number }).produto_id),
        [28, 28]
    );
});

test('Alpha.4.1 Casos 16, 17, 18 & 19: reconciliacao segura em FREE_LISTINGS, protecao absoluta de SHOPPING_ADS ausente, isolamento de conta e preservacao de ignoradas', async () => {
    let sentScopes: Array<{ account_id: string; scope_key: string; produto_id: number; reporting_context: string }> = [];
    const adapter = createStatefulAdapter({
        async commitSyncResult(params) {
            sentScopes = params.p_reconciliation_scopes as typeof sentScopes;
            return {
                data: {
                    committed: true,
                    final_status: params.p_final_status,
                    issues_resolved: 2, // simula 2 issues anteriores em FREE_LISTINGS resolvidas
                    ignored_preserved: 1, // simula 1 issue ignorada preservada pelo SQL Alpha.4
                    fencing_token: params.p_fencing_token,
                },
                error: null,
            };
        },
    });

    // Casos 16 & 17 & 19: Resposta real com FREE_LOCAL_LISTINGS + FREE_LISTINGS (sem SHOPPING_ADS) e itemLevelIssues omitido
    const res = await executeMerchantReadOnlySync(
        adapter,
        { actor: 'admin', trigger: 'admin_manual', leaseOwner: 'w-reconcile' },
        {
            ...okDeps,
            fetchProducts: async () => ({
                products: [buildOfficialProtoJsonProduct(28)],
                pagesFetched: 1,
                complete: true,
                truncatedByMaxPages: false,
                responseProjected: false,
            }),
        }
    );

    assert.equal(res.status, 'succeeded');
    assert.equal(res.issuesResolved, 2);
    assert.equal(res.ignoredPreserved, 1);
    // Beta B01: approvedCountries: ['BR'] agora emite escopo granular com country: 'BR'
    assert.deepEqual(sentScopes, [
        {
            account_id: REAL_ACCOUNT_ID,
            scope_key: '28',
            produto_id: 28,
            reporting_context: 'FREE_LOCAL_LISTINGS',
            country: 'BR',
        },
        {
            account_id: REAL_ACCOUNT_ID,
            scope_key: '28',
            produto_id: 28,
            reporting_context: 'FREE_LISTINGS',
            country: 'BR',
        },
    ]);
    assert.equal(
        sentScopes.some((s) => s.reporting_context === 'SHOPPING_ADS'),
        false,
        'SHOPPING_ADS ausente na resposta JAMAIS pode entrar nos escopos de reconciliacao'
    );

    // Caso 18: Troca de conta Merchant bloqueia reconciliacao integralmente
    const accountSwitchAdapter = createStatefulAdapter({
        async getIntegration() {
            return {
                data: {
                    provider: 'google_merchant',
                    enabled: true,
                    sync_mode: 'xml_primary_api_readonly',
                    merchant_account_id: '9999999999',
                    config: { write_locked: true, alpha_readonly: true },
                    last_fencing_token: 3,
                    last_synced_account_id: REAL_ACCOUNT_ID,
                },
                error: null,
            };
        },
        async commitSyncResult(params) {
            sentScopes = params.p_reconciliation_scopes as typeof sentScopes;
            return { data: { committed: true, final_status: params.p_final_status }, error: null };
        },
    });
    const switchRes = await executeMerchantReadOnlySync(
        accountSwitchAdapter,
        { actor: 'admin', trigger: 'admin_manual', leaseOwner: 'w-switch' },
        {
            ...okDeps,
            fetchProducts: async () => ({
                products: [buildOfficialProtoJsonProduct(28)],
                pagesFetched: 1,
                complete: true,
                truncatedByMaxPages: false,
                responseProjected: false,
            }),
        }
    );
    assert.equal(switchRes.reconciliationApplied, false);
    assert.deepEqual(sentScopes, []);
});

test('Alpha.4.1 Casos 20 & 21: destinos mistos (aprovado + reprovado / pendente) e aprovacao restrita ao Brasil', () => {
    const localProducts = build22LocalProducts();

    // Caso 20: destinos simultaneamente aprovados e reprovados -> 'limited'
    const mixed = mapGoogleProductToStatusAndIssues(
        {
            offerId: '28',
            productStatus: {
                destinationStatuses: [
                    { reportingContext: 'FREE_LISTINGS', approvedCountries: ['BR'] },
                    { reportingContext: 'SHOPPING_ADS', disapprovedCountries: ['BR'] },
                    { reportingContext: 'DEMAND_GEN_ADS', pendingCountries: ['BR'] },
                ],
                itemLevelIssues: [
                    {
                        code: 'whatsapp_checkout_not_supported',
                        reportingContext: 'SHOPPING_ADS',
                        description: 'Anuncios pagos exigem checkout direto no site',
                        severity: {
                            severityPerReportingContext: [
                                { reportingContext: 'SHOPPING_ADS', severity: 'DISAPPROVED', disapprovedCountries: ['BR'] },
                            ],
                        },
                    },
                ],
            },
        },
        localProducts,
        REAL_ACCOUNT_ID
    );
    assert.equal(mixed.statusRow?.approval_status, 'limited');
    // DEMAND_GEN_ADS apenas pendente NAO entra na reconciliacao; FREE_LISTINGS e SHOPPING_ADS (com error) entram
    assert.deepEqual(mixed.reconcilableReportingContexts.sort(), ['FREE_LISTINGS', 'SHOPPING_ADS']);

    // Caso 21: aprovacao restrita ao Brasil para FREE_LISTINGS + FREE_LOCAL_LISTINGS sem SHOPPING_ADS
    const brOnly = mapGoogleProductToStatusAndIssues(
        buildOfficialProtoJsonProduct(35),
        localProducts,
        REAL_ACCOUNT_ID
    );
    assert.equal(brOnly.statusRow?.approval_status, 'approved');
    assert.deepEqual(brOnly.destinationSummary.approvedCountriesByContext, {
        FREE_LISTINGS: ['BR'],
        FREE_LOCAL_LISTINGS: ['BR'],
    });
    assert.equal(brOnly.destinationSummary.hasShoppingAdsObserved, false);

    const summary = summarizeDestinationStatuses(brOnly.statusRow!.destination_statuses);
    assert.deepEqual(summary.observedContexts, ['FREE_LISTINGS', 'FREE_LOCAL_LISTINGS']);
    assert.equal(summary.hasShoppingAdsObserved, false);
});

test('Alpha.4.1 Casos 22, 24 & 25: resposta vazia com catalogo ativo, resposta realmente incompleta, concorrencia e clareza na UI', async () => {
    // Caso 22: resposta vazia com catalogo local ativo -> partial sem reconciliacao
    let emptyCommittedStatus: string | undefined;
    const emptyRes = await executeMerchantReadOnlySync(
        createStatefulAdapter({
            async commitSyncResult(params) {
                emptyCommittedStatus = params.p_final_status;
                return { data: { committed: true, final_status: params.p_final_status }, error: null };
            },
        }),
        { actor: 'admin', trigger: 'admin_manual', leaseOwner: 'w-empty-google' },
        {
            ...okDeps,
            fetchProducts: async () => ({
                products: [],
                pagesFetched: 1,
                complete: true,
                truncatedByMaxPages: false,
                responseProjected: false,
            }),
        }
    );
    assert.equal(emptyRes.status, 'partial');
    assert.equal(emptyCommittedStatus, 'partial');
    assert.ok(emptyRes.partialReasons.includes('EMPTY_GOOGLE_RESPONSE_WITH_LOCAL_CATALOG'));
    assert.equal(emptyRes.reconciliationApplied, false);

    // Caso 24: 21 validos + 1 com productStatus ausente -> deve permanecer partial (nao atualiza last_complete_sync_at)
    const mixed22 = build22ProtoJsonProductsFixture();
    mixed22[21] = { offerId: String(REAL_22_PRODUCT_IDS[21]) };
    let partialCommittedStatus: string | undefined;
    const partialRes = await executeMerchantReadOnlySync(
        createStatefulAdapter({
            async commitSyncResult(params) {
                partialCommittedStatus = params.p_final_status;
                return { data: { committed: true, final_status: params.p_final_status }, error: null };
            },
        }),
        { actor: 'admin', trigger: 'admin_manual', leaseOwner: 'w-mixed-22' },
        {
            ...okDeps,
            fetchProducts: async () => ({
                products: mixed22,
                pagesFetched: 1,
                complete: true,
                truncatedByMaxPages: false,
                responseProjected: false,
            }),
        }
    );
    assert.equal(partialRes.status, 'partial');
    assert.equal(partialCommittedStatus, 'partial');
    assert.ok(partialRes.partialReasons.includes('INCOMPLETE_PRODUCT_STATUS_OR_ISSUES'));

    // Caso 25a: stale lease aborta antes do commit
    let committedOnStale = false;
    const staleRes = await executeMerchantReadOnlySync(
        createStatefulAdapter({
            async renewLease() {
                return { data: false, error: null };
            },
            async commitSyncResult() {
                committedOnStale = true;
                return { data: { committed: true }, error: null };
            },
        }),
        { actor: 'admin', trigger: 'admin_manual', leaseOwner: 'w-stale' },
        {
            ...okDeps,
            fetchProducts: async () => ({
                products: build22ProtoJsonProductsFixture(),
                pagesFetched: 1,
                complete: true,
                truncatedByMaxPages: false,
                responseProjected: false,
            }),
        }
    );
    assert.equal(staleRes.status, 'lease_lost');
    assert.equal(committedOnStale, false);

    // Caso 25b: multi-variante onde 1 variante tem destinationStatuses ausente bloqueia produto inteiro na reconciliacao
    const localProducts = build22LocalProducts();
    const obsValid = mapGoogleProductToStatusAndIssues(
        {
            offerId: '14-M',
            productStatus: { destinationStatuses: [{ reportingContext: 'FREE_LISTINGS', approvedCountries: ['BR'] }] },
        },
        localProducts,
        REAL_ACCOUNT_ID
    );
    const obsIncomplete = mapGoogleProductToStatusAndIssues(
        {
            offerId: '14-G',
            productStatus: { creationDate: '2026-12-01T00:00:00Z' },
        },
        localProducts,
        REAL_ACCOUNT_ID
    );
    const plan = buildGranularReconciliationPlan({
        hasApiErrors: false,
        paginationComplete: true,
        truncatedByMaxPages: false,
        currentAccountId: REAL_ACCOUNT_ID,
        previousAccountId: REAL_ACCOUNT_ID,
        googleProductsCount: 2,
        localActiveProductsCount: 22,
        observations: [
            {
                produtoId: obsValid.matchedLocalId,
                hasProductStatus: obsValid.hasProductStatus && obsValid.hasValidDestinationStatuses,
                hasCompleteItemLevelIssues: obsValid.hasCompleteItemLevelIssues,
                reportingContexts: obsValid.reconcilableReportingContexts,
            },
            {
                produtoId: obsIncomplete.matchedLocalId,
                hasProductStatus: obsIncomplete.hasProductStatus && obsIncomplete.hasValidDestinationStatuses,
                hasCompleteItemLevelIssues: obsIncomplete.hasCompleteItemLevelIssues,
                reportingContexts: obsIncomplete.reconcilableReportingContexts,
            },
        ],
    });
    assert.equal(plan.eligible, false);
    assert.deepEqual(plan.scopes, []);

    // Caso 25c: painel administrativo distingue status consolidado de destinos observados e preserva separacao Commerce Readiness
    const panelSrc = fs.readFileSync(path.join(process.cwd(), 'components', 'admin', 'Merchant3AlphaPanel.tsx'), 'utf8');
    assert.match(panelSrc, /Status Consolidado/);
    assert.match(panelSrc, /Destinos Observados/);
    assert.match(panelSrc, /SHOPPING_ADS/);
    assert.match(panelSrc, /Commerce Readiness/);
});
