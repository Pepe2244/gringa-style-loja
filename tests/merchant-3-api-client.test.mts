import test from 'node:test';
import assert from 'node:assert/strict';
import {
    assertMerchantApiOperationAllowed,
    fetchMerchantAccountProducts,
    mapGoogleProductToStatusAndIssues,
    MerchantApiWriteBlockedError,
    resolveOfferIdToLocalProductId,
    searchMerchantReports,
} from '../lib/merchant-api-client.ts';

test('readonly mode blocks write operations while allowing legitimate POST reports:search', () => {
    const listPolicy = assertMerchantApiOperationAllowed('list_products', 'xml_primary_api_readonly', false);
    assert.equal(listPolicy.kind, 'read');
    assert.equal(listPolicy.method, 'GET');

    const reportsPolicy = assertMerchantApiOperationAllowed('search_reports', 'xml_primary_api_readonly', false);
    assert.equal(reportsPolicy.kind, 'read');
    assert.equal(reportsPolicy.method, 'POST');

    for (const writeOp of [
        'insert_product_input',
        'patch_product_input',
        'delete_product_input',
        'update_data_source',
    ] as const) {
        assert.throws(
            () => assertMerchantApiOperationAllowed(writeOp, 'xml_primary_api_readonly', true),
            MerchantApiWriteBlockedError
        );
        assert.throws(
            () => assertMerchantApiOperationAllowed(writeOp, 'api_primary', false),
            MerchantApiWriteBlockedError
        );
    }
});

test('fetchMerchantAccountProducts paginates GET calls and searchMerchantReports executes POST query', async () => {
    const calls: Array<{ url: string; method: string; auth: string | null }> = [];

    const mockFetch: typeof fetch = async (input, init) => {
        const url = String(input);
        const method = init?.method || 'GET';
        const headers = new Headers(init?.headers);
        calls.push({ url, method, auth: headers.get('Authorization') });

        if (url.includes('reports:search')) {
            return new Response(
                JSON.stringify({ results: [{ productView: { id: '35', aggregatedReportingContextStatus: 'ELIGIBLE' } }] }),
                { status: 200 }
            );
        }

        if (!url.includes('pageToken=page2')) {
            return new Response(
                JSON.stringify({
                    products: [{ offerId: '35', name: 'accounts/12345/products/online~pt~BR~35' }],
                    nextPageToken: 'page2',
                }),
                { status: 200 }
            );
        }

        return new Response(
            JSON.stringify({
                products: [{ offerId: '28', name: 'accounts/12345/products/online~pt~BR~28' }],
            }),
            { status: 200 }
        );
    };

    const res = await fetchMerchantAccountProducts({
        accountId: '12345',
        accessToken: 'ya29.test_readonly',
        syncMode: 'xml_primary_api_readonly',
        fetchImpl: mockFetch,
    });

    assert.equal(res.pagesFetched, 2);
    assert.equal(res.products.length, 2);
    assert.equal(res.complete, true);
    assert.equal(res.truncatedByMaxPages, false);
    assert.equal(calls[0].method, 'GET');

    const truncated = await fetchMerchantAccountProducts({
        accountId: '12345',
        accessToken: 'ya29.test_readonly',
        syncMode: 'xml_primary_api_readonly',
        maxPages: 1,
        fetchImpl: mockFetch,
    });
    assert.equal(truncated.pagesFetched, 1);
    assert.equal(truncated.complete, false);
    assert.equal(truncated.truncatedByMaxPages, true);

    const reports = await searchMerchantReports({
        accountId: '12345',
        accessToken: 'ya29.test_readonly',
        query: 'SELECT id, aggregated_reporting_context_status FROM product_view',
        syncMode: 'xml_primary_api_readonly',
        fetchImpl: mockFetch,
    });

    assert.equal(reports.length, 1);
    assert.equal(calls[calls.length - 1].method, 'POST');
});

test('mapGoogleProductToStatusAndIssues maps matched and unmatched products with NULL-safe scope_key', () => {
    const localProducts = [
        { id: 35, nome: 'Máscara Custom', item_group_id: 'GS-MASK-35' },
        { id: 14, nome: 'Camiseta Solda', item_group_id: 'GS-SHIRT-14' },
    ];

    assert.equal(resolveOfferIdToLocalProductId('35', localProducts), 35);
    assert.equal(resolveOfferIdToLocalProductId('14-M', localProducts), 14);
    assert.equal(resolveOfferIdToLocalProductId('999', localProducts), null);

    const matched = mapGoogleProductToStatusAndIssues(
        {
            name: 'accounts/12345/products/online~pt~BR~35',
            offerId: '35',
            productStatus: {
                destinationStatuses: [
                    { reportingContext: 'FREE_LISTINGS', approvedCountries: ['BR'] },
                    { reportingContext: 'SHOPPING_ADS', disapprovedCountries: ['BR'] },
                ],
                itemLevelIssues: [
                    {
                        attribute: 'shipping',
                        reportingContext: 'SHOPPING_ADS',
                        description: 'Falta política de frete para SHOPPING_ADS',
                        severity: {
                            severityPerReportingContext: [
                                { reportingContext: 'SHOPPING_ADS', severity: 'DISAPPROVED', disapprovedCountries: ['BR'] },
                            ],
                        },
                    },
                ],
            },
        },
        localProducts
    );

    assert.equal(matched.matchedLocalId, 35);
    assert.equal(matched.statusRow?.approval_status, 'limited');
    assert.equal(matched.issues.length, 1);
    assert.equal(matched.issues[0].scope_key, '35');
    assert.equal(matched.issues[0].severity, 'error');

    const unmatched = mapGoogleProductToStatusAndIssues(
        {
            offerId: 'orphan-sku-999',
            productStatus: {
                destinationStatuses: [{ reportingContext: 'FREE_LISTINGS', disapprovedCountries: ['BR'] }],
                itemLevelIssues: [
                    {
                        description: 'Item órfão não encontrado localmente',
                        severity: {
                            severityPerReportingContext: [{ reportingContext: 'FREE_LISTINGS', severity: 'DEMOTED' }],
                        },
                    },
                ],
            },
        },
        localProducts
    );

    assert.equal(unmatched.statusRow, null);
    assert.equal(unmatched.issues.length, 1);
    assert.equal(unmatched.issues[0].produto_id, null);
    assert.equal(unmatched.issues[0].scope_key, 'global');
    assert.equal(unmatched.issues[0].severity, 'warning');
});

test('all 22 catalog product IDs resolve across direct offerId and Merchant API v1 resource formats', () => {
    const realIds = [3, 4, 5, 6, 8, 12, 13, 14, 15, 19, 20, 22, 23, 24, 27, 28, 30, 31, 32, 33, 34, 35];
    const localProducts = realIds.map((id) => ({ id, nome: `Produto #${id}` }));

    for (const id of realIds) {
        assert.equal(resolveOfferIdToLocalProductId(String(id), localProducts), id);
        assert.equal(resolveOfferIdToLocalProductId(`pt~BR~${id}`, localProducts), id);
        assert.equal(resolveOfferIdToLocalProductId(`online~pt~BR~${id}`, localProducts), id);
        assert.equal(
            resolveOfferIdToLocalProductId(`accounts/12345/products/pt~BR~${id}`, localProducts),
            id
        );
    }

    const mappedOfficialFormat = mapGoogleProductToStatusAndIssues(
        {
            name: 'accounts/12345/products/pt~BR~28',
            offerId: 'pt~BR~28',
            productStatus: {
                destinationStatuses: [{ reportingContext: 'SHOPPING_ADS', disapprovedCountries: ['BR'] }],
                itemLevelIssues: [
                    {
                        type: { code: 'missing_shipping', canonicalAttribute: 'shipping' },
                        severity: { aggregatedSeverity: 'DISAPPROVED' },
                        description: 'Falta frete',
                    },
                    {
                        type: { code: 'missing_gtin', canonicalAttribute: 'gtins' },
                        severity: 'DEMOTED',
                        description: 'GTIN recomendado',
                    },
                ],
            },
        },
        localProducts
    );

    assert.equal(mappedOfficialFormat.matchedLocalId, 28);
    assert.equal(mappedOfficialFormat.issues.length, 2);
    assert.equal(mappedOfficialFormat.issues[0].code, 'missing_shipping');
    assert.equal(mappedOfficialFormat.issues[0].severity, 'error');
    assert.equal(mappedOfficialFormat.issues[1].code, 'missing_gtin');
    assert.equal(mappedOfficialFormat.issues[1].severity, 'warning');
});

test('mapGoogleProductToStatusAndIssues generates distinct issue_key across reporting contexts, attributes and accounts', () => {
    const localProducts = [{ id: 28, nome: 'Máscara Custom' }];
    const product = {
        offerId: '28',
        productStatus: {
            destinationStatuses: [{ reportingContext: 'FREE_LISTINGS', approvedCountries: ['BR'] }],
            itemLevelIssues: [
                {
                    code: 'policy_violation',
                    reportingContext: 'SHOPPING_ADS',
                    attribute: 'shipping',
                    description: 'Issue ADS',
                },
                {
                    code: 'policy_violation',
                    reportingContext: 'FREE_LISTINGS',
                    attribute: 'shipping',
                    description: 'Issue FREE',
                },
                {
                    code: 'policy_violation',
                    reportingContext: 'SHOPPING_ADS',
                    attribute: 'gtin',
                    description: 'Issue GTIN',
                },
            ],
        },
    };

    const acc1 = mapGoogleProductToStatusAndIssues(product, localProducts, '111111');
    const acc2 = mapGoogleProductToStatusAndIssues(product, localProducts, '222222');

    assert.equal(acc1.issues.length, 3);
    assert.equal(new Set(acc1.issues.map((i) => i.issue_key)).size, 3);
    assert.notEqual(acc1.issues[0].issue_key, acc2.issues[0].issue_key);
    assert.equal(acc1.statusRow?.account_id, '111111');
});

test('Hardening 1.1: mapGoogleProductToStatusAndIssues processa TODOS os contextos de severityPerReportingContext e nao presume completude sem itemLevelIssues', () => {
    const localProducts = [{ id: 28, nome: 'Máscara Custom' }];

    // 1. Issue unica com multiplos contextos em severityPerReportingContext deve emitir 1 issue por contexto
    const multiCtx = mapGoogleProductToStatusAndIssues(
        {
            offerId: '28',
            productStatus: {
                destinationStatuses: [
                    { reportingContext: 'SHOPPING_ADS', disapprovedCountries: ['BR'] },
                    { reportingContext: 'FREE_LISTINGS', approvedCountries: ['BR'] },
                    { reportingContext: 'LOCAL_INVENTORY_ADS', approvedCountries: ['BR'] },
                ],
                itemLevelIssues: [
                    {
                        code: 'shipping_policy',
                        attribute: 'shipping',
                        description: 'Política de frete divergente por destino',
                        severity: {
                            severityPerReportingContext: [
                                { reportingContext: 'SHOPPING_ADS', severity: 'DISAPPROVED', disapprovedCountries: ['BR'] },
                                { reportingContext: 'FREE_LISTINGS', severity: 'DEMOTED', demotedCountries: ['BR'] },
                                { reportingContext: 'LOCAL_INVENTORY_ADS', severity: 'INFO' },
                            ],
                        },
                    },
                ],
            },
        },
        localProducts,
        '5342198765'
    );

    assert.equal(multiCtx.issues.length, 3);
    assert.deepEqual(
        multiCtx.issues.map((i) => ({ ctx: i.reporting_context, sev: i.severity })),
        [
            { ctx: 'SHOPPING_ADS', sev: 'error' },
            { ctx: 'FREE_LISTINGS', sev: 'warning' },
            { ctx: 'LOCAL_INVENTORY_ADS', sev: 'info' },
        ]
    );
    assert.equal(new Set(multiCtx.issues.map((i) => i.issue_key)).size, 3);
    assert.equal(multiCtx.hasCompleteItemLevelIssues, true);
    assert.deepEqual(
        multiCtx.reconcilableReportingContexts.sort(),
        ['FREE_LISTINGS', 'LOCAL_INVENTORY_ADS', 'SHOPPING_ADS']
    );

    // 2. Semantica ProtoJSON (Alpha.4.1):
    // 2a. Resposta integral com itemLevelIssues omitido normaliza para [] e libera somente os contextos observados
    const omittedProtoJson = mapGoogleProductToStatusAndIssues(
        {
            offerId: '28',
            productStatus: {
                destinationStatuses: [
                    { reportingContext: 'FREE_LOCAL_LISTINGS', approvedCountries: ['BR'] },
                    { reportingContext: 'FREE_LISTINGS', approvedCountries: ['BR'] },
                ],
            },
        },
        localProducts,
        '5342198765'
    );

    assert.equal(omittedProtoJson.hasProductStatus, true);
    assert.equal(omittedProtoJson.hasCompleteItemLevelIssues, true);
    assert.equal(omittedProtoJson.itemLevelIssuesState, 'omitted_protojson');
    assert.deepEqual(
        omittedProtoJson.reconcilableReportingContexts.sort(),
        ['FREE_LISTINGS', 'FREE_LOCAL_LISTINGS']
    );

    // 2b. Se resposta for marcada como projetada (field mask) ou tiver productStatus ausente/malformado, NAO presume completude
    const projectedOmission = mapGoogleProductToStatusAndIssues(
        {
            offerId: '28',
            productStatus: {
                destinationStatuses: [
                    { reportingContext: 'SHOPPING_ADS', approvedCountries: ['BR'] },
                    { reportingContext: 'FREE_LISTINGS', approvedCountries: ['BR'] },
                ],
            },
        },
        localProducts,
        '5342198765',
        { responseProjected: true }
    );

    assert.equal(projectedOmission.hasProductStatus, true);
    assert.equal(projectedOmission.hasCompleteItemLevelIssues, false);
    assert.equal(projectedOmission.itemLevelIssuesState, 'projected_untrusted');
    assert.deepEqual(projectedOmission.reconcilableReportingContexts, []);

    // 3. Disapproved sem issue correspondente nem pending nao liberam reconciliacao destrutiva
    const inconsistentDisapproved = mapGoogleProductToStatusAndIssues(
        {
            offerId: '28',
            productStatus: {
                destinationStatuses: [
                    { reportingContext: 'SHOPPING_ADS', disapprovedCountries: ['BR'] },
                    { reportingContext: 'FREE_LISTINGS', pendingCountries: ['BR'] },
                    { reportingContext: 'LOCAL_INVENTORY_ADS', approvedCountries: ['BR'] },
                ],
                itemLevelIssues: [],
            },
        },
        localProducts,
        '5342198765'
    );
    assert.deepEqual(inconsistentDisapproved.reconcilableReportingContexts, ['LOCAL_INVENTORY_ADS']);
});
