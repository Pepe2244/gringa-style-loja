import test from 'node:test';
import assert from 'node:assert/strict';
import {
    executeMerchantReadOnlySync,
    type MerchantSyncPersistenceAdapter,
} from '../lib/merchant-sync-executor.ts';

function createBaseAdapter(overrides: Partial<MerchantSyncPersistenceAdapter> = {}): MerchantSyncPersistenceAdapter {
    return {
        async getIntegration() {
            return {
                data: {
                    provider: 'google_merchant',
                    enabled: true,
                    sync_mode: 'xml_primary_api_readonly',
                    merchant_account_id: '5342198765',
                    last_fencing_token: 0,
                    last_synced_account_id: '5342198765',
                },
                error: null,
            };
        },
        async enqueueJob() {
            return { data: { id: 'job-1' }, error: null };
        },
        async claimJob() {
            return {
                data: [
                    {
                        id: 'job-1',
                        attempts: 1,
                        max_attempts: 3,
                        fencing_token: 1,
                        lease_owner: 'admin_manual:worker-1',
                    },
                ],
                error: null,
            };
        },
        async renewLease() {
            return { data: true, error: null };
        },
        async listLocalProducts() {
            return {
                data: [
                    { id: 28, nome: 'Máscara Custom' },
                    { id: 35, nome: 'Máscara Especial' },
                ],
                error: null,
            };
        },
        async commitSyncResult() {
            return {
                data: {
                    committed: true,
                    statuses_upserted: 2,
                    issues_upserted: 0,
                    issues_resolved: 0,
                    fencing_token: 1,
                },
                error: null,
            };
        },
        async failJob() {
            return {
                data: { updated: true, next_status: 'queued' },
                error: null,
            };
        },
        async insertAuditLog() {
            return { error: null };
        },
        ...overrides,
    };
}

const baseDeps = {
    isFeatureEnabled: () => true,
    getAuthStatus: () => ({
        configured: true,
        source: 'json' as const,
        maskedClientEmail: 'sync***@test.iam.gserviceaccount.com',
        projectId: 'test',
        missingVars: [],
        error: null,
    }),
    getAccessToken: async () => 'ya29.mock_token',
    listDataSources: async () => [],
};

test('stale worker whose lease renewal returns false aborts before calling commitSyncResult', async () => {
    let commitCalled = false;
    const adapter = createBaseAdapter({
        async renewLease() {
            return { data: false, error: null };
        },
        async commitSyncResult() {
            commitCalled = true;
            return { data: { committed: true }, error: null };
        },
    });

    const result = await executeMerchantReadOnlySync(
        adapter,
        { actor: 'admin', trigger: 'admin_manual', leaseOwner: 'worker-stale' },
        {
            ...baseDeps,
            fetchProducts: async () => ({
                products: [{ offerId: '28' }, { offerId: '35' }],
                pagesFetched: 1,
                complete: true,
                truncatedByMaxPages: false,
            }),
        }
    );

    assert.equal(result.status, 'lease_lost');
    assert.equal(commitCalled, false);
});

test('two concurrent workers: expired lease is recovered with higher fencing token and old worker commit is rejected cleanly', async () => {
    let activeOwner: string | null = null;
    let activeToken = 0;
    let leaseExpired = false;
    let commitCount = 0;

    const sharedAdapter = createBaseAdapter({
        async claimJob({ p_lease_owner }) {
            if (activeOwner && !leaseExpired) {
                return { data: [], error: null };
            }
            activeOwner = p_lease_owner;
            activeToken += 1;
            leaseExpired = false;
            return {
                data: [
                    {
                        id: 'job-shared',
                        attempts: activeToken,
                        max_attempts: 3,
                        fencing_token: activeToken,
                        lease_owner: p_lease_owner,
                    },
                ],
                error: null,
            };
        },
        async renewLease({ p_lease_owner, p_fencing_token }) {
            return {
                data: activeOwner === p_lease_owner && activeToken === p_fencing_token && !leaseExpired,
                error: null,
            };
        },
        async commitSyncResult({ p_lease_owner, p_fencing_token }) {
            if (activeOwner !== p_lease_owner || activeToken !== p_fencing_token) {
                return { data: { committed: false, reason: 'FENCING_TOKEN_OR_LEASE_LOST' }, error: null };
            }
            commitCount += 1;
            return {
                data: {
                    committed: true,
                    statuses_upserted: 2,
                    issues_upserted: 0,
                    issues_resolved: 0,
                    fencing_token: p_fencing_token,
                },
                error: null,
            };
        },
    });

    // Worker B starts while Worker A is slow (we simulate Worker A stalling mid-fetch, lease expiring, and Worker B reclaiming)
    const workerAResult = await executeMerchantReadOnlySync(
        sharedAdapter,
        { actor: 'cron', trigger: 'cron', leaseOwner: 'worker-A' },
        {
            ...baseDeps,
            fetchProducts: async () => {
                // While Worker A is fetching from Google, lease expires and Worker B steals/recovers the job!
                leaseExpired = true;
                const workerBResult = await executeMerchantReadOnlySync(
                    sharedAdapter,
                    { actor: 'cron', trigger: 'cron', leaseOwner: 'worker-B' },
                    {
                        ...baseDeps,
                        fetchProducts: async () => ({
                            products: [
                                { offerId: '28', productStatus: { destinationStatuses: [], itemLevelIssues: [] } },
                                { offerId: '35', productStatus: { destinationStatuses: [], itemLevelIssues: [] } },
                            ],
                            pagesFetched: 1,
                            complete: true,
                            truncatedByMaxPages: false,
                        }),
                    }
                );
                assert.equal(workerBResult.status, 'succeeded');
                assert.equal(workerBResult.fencingToken, 2);

                return {
                    products: [{ offerId: '28' }, { offerId: '35' }],
                    pagesFetched: 1,
                    complete: true,
                    truncatedByMaxPages: false,
                };
            },
        }
    );

    assert.equal(workerAResult.status, 'lease_lost');
    assert.equal(workerAResult.fencingToken, 1);
    assert.equal(commitCount, 1);
});

test('database persistence error in commitSyncResult never returns succeeded and triggers failJob', async () => {
    let failJobCalled = false;
    let failJobToken = 0;

    const adapter = createBaseAdapter({
        async commitSyncResult() {
            return {
                data: null,
                error: { message: 'deadlock detected on merchant_issues', code: '40P01' },
            };
        },
        async failJob({ p_fencing_token }) {
            failJobCalled = true;
            failJobToken = p_fencing_token;
            return { data: { updated: true, next_status: 'queued' }, error: null };
        },
    });

    await assert.rejects(
        () =>
            executeMerchantReadOnlySync(
                adapter,
                { actor: 'admin', trigger: 'admin_manual', leaseOwner: 'worker-1' },
                {
                    ...baseDeps,
                    fetchProducts: async () => ({
                        products: [{ offerId: '28' }, { offerId: '35' }],
                        pagesFetched: 1,
                        complete: true,
                        truncatedByMaxPages: false,
                    }),
                }
            ),
        /Falha transacional ao persistir resultado/
    );

    assert.equal(failJobCalled, true);
    assert.equal(failJobToken, 1);
});

test('empty API response, unmatched items and account change disable issue reconciliation in commitSyncResult', async () => {
    const capturedScopesCount: number[] = [];

    const adapter = createBaseAdapter({
        async commitSyncResult(params) {
            capturedScopesCount.push(params.p_reconciliation_scopes.length);
            return { data: { committed: true, issues_resolved: 0 }, error: null };
        },
    });

    // 1. Empty Google API response
    const emptyRes = await executeMerchantReadOnlySync(
        adapter,
        { actor: 'admin', trigger: 'admin_manual', leaseOwner: 'worker-1' },
        {
            ...baseDeps,
            fetchProducts: async () => ({
                products: [],
                pagesFetched: 1,
                complete: true,
                truncatedByMaxPages: false,
            }),
        }
    );
    assert.equal(emptyRes.reconciliationApplied, false);

    // 2. Unmatched products only
    const unmatchedRes = await executeMerchantReadOnlySync(
        adapter,
        { actor: 'admin', trigger: 'admin_manual', leaseOwner: 'worker-2' },
        {
            ...baseDeps,
            fetchProducts: async () => ({
                products: [{ offerId: '99999' }],
                pagesFetched: 1,
                complete: true,
                truncatedByMaxPages: false,
            }),
        }
    );
    assert.equal(unmatchedRes.reconciliationApplied, false);

    // 3. Account change
    const accountSwitchAdapter = createBaseAdapter({
        async getIntegration() {
            return {
                data: {
                    provider: 'google_merchant',
                    enabled: true,
                    sync_mode: 'xml_primary_api_readonly',
                    merchant_account_id: '9999999999',
                    last_fencing_token: 1,
                    last_synced_account_id: '5342198765',
                },
                error: null,
            };
        },
        async commitSyncResult(params) {
            capturedScopesCount.push(params.p_reconciliation_scopes.length);
            return { data: { committed: true, issues_resolved: 0 }, error: null };
        },
    });

    const switchRes = await executeMerchantReadOnlySync(
        accountSwitchAdapter,
        { actor: 'admin', trigger: 'admin_manual', leaseOwner: 'worker-3' },
        {
            ...baseDeps,
            fetchProducts: async () => ({
                products: [
                    {
                        offerId: '28',
                        productStatus: { destinationStatuses: [{ reportingContext: 'SHOPPING_ADS', approvedCountries: ['BR'] }] },
                    },
                    {
                        offerId: '35',
                        productStatus: { destinationStatuses: [{ reportingContext: 'SHOPPING_ADS', approvedCountries: ['BR'] }] },
                    },
                ],
                pagesFetched: 1,
                complete: true,
                truncatedByMaxPages: false,
            }),
        }
    );
    assert.equal(switchRes.reconciliationApplied, false);
    assert.deepEqual(capturedScopesCount, [0, 0, 0]);
});

test('Alpha.3 executeMerchantReadOnlySync emits granular reconciliation scopes only for observed mapped (product, context) pairs', async () => {
    let sentScopes: unknown[] = [];

    const adapter = createBaseAdapter({
        async commitSyncResult(params) {
            sentScopes = params.p_reconciliation_scopes;
            return {
                data: {
                    committed: true,
                    statuses_upserted: 1,
                    issues_upserted: 0,
                    issues_resolved: 1,
                    reconciliation_scopes_applied: params.p_reconciliation_scopes.length,
                    fencing_token: params.p_fencing_token,
                },
                error: null,
            };
        },
    });

    const res = await executeMerchantReadOnlySync(
        adapter,
        { actor: 'admin', trigger: 'admin_manual', leaseOwner: 'worker-granular' },
        {
            ...baseDeps,
            fetchProducts: async () => ({
                products: [
                    {
                        offerId: '28',
                        productStatus: {
                            destinationStatuses: [
                                { reportingContext: 'SHOPPING_ADS', approvedCountries: ['BR'] },
                            ],
                            itemLevelIssues: [],
                        },
                    },
                    {
                        offerId: '999999',
                        productStatus: {
                            destinationStatuses: [
                                { reportingContext: 'FREE_LISTINGS', approvedCountries: ['BR'] },
                            ],
                            itemLevelIssues: [],
                        },
                    },
                ],
                pagesFetched: 1,
                complete: true,
                truncatedByMaxPages: false,
            }),
        }
    );

    assert.equal(res.status, 'partial');
    assert.ok(res.partialReasons.includes('UNMATCHED_GOOGLE_PRODUCTS'));
    assert.equal(res.reconciliationApplied, true);
    assert.equal(res.reconciliationScopesCount, 1);
    // Beta B01: approvedCountries: ['BR'] agora emite escopo granular com country: 'BR'
    assert.deepEqual(sentScopes, [
        {
            account_id: '5342198765',
            scope_key: '28',
            produto_id: 28,
            reporting_context: 'SHOPPING_ADS',
            country: 'BR',
        },
    ]);

    // Resposta completa nao-projetada com itemLevelIssues omitido (ProtoJSON) libera reconciliacao SOMENTE para os contextos observados
    let sentProtoJsonScopes: unknown[] = [];
    const protoJsonAdapter = createBaseAdapter({
        async commitSyncResult(params) {
            sentProtoJsonScopes = params.p_reconciliation_scopes;
            return { data: { committed: true, issues_resolved: 0, fencing_token: 1 }, error: null };
        },
    });
    const protoJsonRes = await executeMerchantReadOnlySync(
        protoJsonAdapter,
        { actor: 'admin', trigger: 'admin_manual', leaseOwner: 'worker-protojson-omitted' },
        {
            ...baseDeps,
            fetchProducts: async () => ({
                products: [
                    {
                        offerId: '28',
                        productStatus: {
                            destinationStatuses: [{ reportingContext: 'FREE_LISTINGS', approvedCountries: ['BR'] }],
                        },
                    },
                    {
                        offerId: '35',
                        productStatus: {
                            destinationStatuses: [{ reportingContext: 'FREE_LISTINGS', approvedCountries: ['BR'] }],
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
    assert.equal(protoJsonRes.status, 'succeeded');
    assert.equal(protoJsonRes.reconciliationApplied, true);
    // Beta B01: approvedCountries: ['BR'] agora emite escopo granular com country: 'BR'
    assert.deepEqual(sentProtoJsonScopes, [
        {
            account_id: '5342198765',
            scope_key: '28',
            produto_id: 28,
            reporting_context: 'FREE_LISTINGS',
            country: 'BR',
        },
        {
            account_id: '5342198765',
            scope_key: '35',
            produto_id: 35,
            reporting_context: 'FREE_LISTINGS',
            country: 'BR',
        },
    ]);

    // Resposta projetada ou sem productStatus NAO pode emitir escopos de reconciliacao (conservadorismo preservado)
    let sentProjectedScopes: unknown[] = ['sentinel'];
    const incompleteAdapter = createBaseAdapter({
        async commitSyncResult(params) {
            sentProjectedScopes = params.p_reconciliation_scopes;
            return { data: { committed: true, issues_resolved: 0, fencing_token: 1 }, error: null };
        },
    });
    const incompleteRes = await executeMerchantReadOnlySync(
        incompleteAdapter,
        { actor: 'admin', trigger: 'admin_manual', leaseOwner: 'worker-projected-no-issues' },
        {
            ...baseDeps,
            fetchProducts: async () => ({
                products: [
                    {
                        offerId: '28',
                        productStatus: {
                            destinationStatuses: [{ reportingContext: 'SHOPPING_ADS', approvedCountries: ['BR'] }],
                        },
                    },
                ],
                pagesFetched: 1,
                complete: true,
                truncatedByMaxPages: false,
                responseProjected: true,
            }),
        }
    );
    assert.equal(incompleteRes.status, 'partial');
    assert.equal(incompleteRes.reconciliationApplied, false);
    assert.deepEqual(sentProjectedScopes, []);
});
