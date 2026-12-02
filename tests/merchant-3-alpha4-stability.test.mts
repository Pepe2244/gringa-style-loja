import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import {
    assertMerchantApiOperationAllowed,
    fetchMerchantAccountProducts,
    MerchantApiRequestError,
    MerchantApiSecurityError,
    MerchantApiWriteBlockedError,
    validateMerchantApiRequestTarget,
} from '../lib/merchant-api-client.ts';
import {
    buildMerchantIssueKey,
    classifyMerchantSyncOutcome,
    evaluateMerchant3KillSwitches,
} from '../lib/merchant-sync-core.ts';
import {
    executeMerchantReadOnlySync,
    type MerchantSyncPersistenceAdapter,
} from '../lib/merchant-sync-executor.ts';
import { redactSensitiveText } from '../lib/google-auth.ts';

const ROOT = process.cwd();

function readProjectFile(relPath: string): string {
    return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function createAdapter(overrides: Partial<MerchantSyncPersistenceAdapter> = {}): MerchantSyncPersistenceAdapter {
    return {
        async getIntegration() {
            return {
                data: {
                    provider: 'google_merchant',
                    enabled: true,
                    sync_mode: 'xml_primary_api_readonly',
                    merchant_account_id: '5342198765',
                    config: { write_locked: true, alpha_readonly: true },
                    last_fencing_token: 0,
                    last_synced_account_id: '5342198765',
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
                        fencing_token: 10,
                        lease_owner: 'admin_manual:a4-worker',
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
        maskedClientEmail: 'sync***@test.iam.gserviceaccount.com',
        projectId: 'test',
        missingVars: [],
        error: null,
    }),
    getAccessToken: async () => 'ya29.mock_alpha4',
    listDataSources: async () => [{ name: 'accounts/5342198765/dataSources/1' }],
};

test('Alpha.4 Kill Switch: configuracao ausente, desativada ou contraditoria falha de forma segura sem chamadas externas', async () => {
    let oauthCalled = false;
    const baseFailCheck = evaluateMerchant3KillSwitches({
        featureEnabled: false,
        writeLocked: true,
        integration: {
            enabled: true,
            sync_mode: 'xml_primary_api_readonly',
            merchant_account_id: '5342198765',
            config: { write_locked: true, alpha_readonly: true },
        },
    });
    assert.equal(baseFailCheck.allowed, false);

    const contradictoryCheck = evaluateMerchant3KillSwitches({
        featureEnabled: true,
        writeLocked: true,
        integration: {
            enabled: true,
            sync_mode: 'api_primary',
            merchant_account_id: '5342198765',
            config: { write_locked: false, alpha_readonly: true },
        },
    });
    assert.equal(contradictoryCheck.allowed, false);
    assert.ok(contradictoryCheck.reasons.length >= 2);

    const disabledAdapter = createAdapter({
        async getIntegration() {
            return {
                data: {
                    provider: 'google_merchant',
                    enabled: false,
                    sync_mode: 'xml_primary_api_readonly',
                    merchant_account_id: '5342198765',
                    config: { write_locked: true, alpha_readonly: true },
                },
                error: null,
            };
        },
    });

    await assert.rejects(
        () =>
            executeMerchantReadOnlySync(
                disabledAdapter,
                { actor: 'admin', trigger: 'admin_manual' },
                {
                    ...okDeps,
                    getAccessToken: async () => {
                        oauthCalled = true;
                        return 'ya29.should_not_run';
                    },
                }
            ),
        /desativada/i
    );
    assert.equal(oauthCalled, false);
});

test('Alpha.4 Security: allowlist bloqueia escrita, operacao desconhecida e tentativas de bypass de URL', () => {
    assert.throws(
        () => assertMerchantApiOperationAllowed('unknown_op' as any, 'xml_primary_api_readonly', false),
        MerchantApiSecurityError
    );
    assert.throws(
        () => assertMerchantApiOperationAllowed('insert_product_input', 'xml_primary_api_readonly', true),
        MerchantApiWriteBlockedError
    );

    const listPolicy = assertMerchantApiOperationAllowed('list_products', 'xml_primary_api_readonly', false);
    assert.equal(
        validateMerchantApiRequestTarget(listPolicy, '/products/v1/accounts/5342198765/products?pageSize=100'),
        'https://merchantapi.googleapis.com/products/v1/accounts/5342198765/products?pageSize=100'
    );

    for (const maliciousPath of [
        'https://evil.example.com/products/v1/accounts/5342198765/products',
        '//evil.example.com/products/v1/accounts/5342198765/products',
        '/products/v1/accounts/5342198765/../other/products',
        '/products/v1/accounts/5342198765/%2e%2e/products',
        '/products/v1/accounts/5342198765/productInputs:insert',
        '/datasources/v1/accounts/5342198765/dataSources',
    ]) {
        assert.throws(
            () => validateMerchantApiRequestTarget(listPolicy, maliciousPath),
            MerchantApiSecurityError
        );
    }
});

test('Alpha.4 HTTP & Pagination Resilience: trata 401/403/404 terminal, 429 Retry-After, 503 retry, timeout, JSON invalido e loop de pageToken', async () => {
    // 401 terminal sem retry
    let calls401 = 0;
    await assert.rejects(
        () =>
            fetchMerchantAccountProducts({
                accountId: '5342198765',
                accessToken: 'ya29.test',
                retryBaseDelayMs: 0,
                fetchImpl: async () => {
                    calls401 += 1;
                    return new Response('Unauthorized', { status: 401 });
                },
            }),
        (err: unknown) => err instanceof MerchantApiRequestError && err.code === 'HTTP_UNAUTHORIZED' && err.retryable === false
    );
    assert.equal(calls401, 1);

    // 403 terminal
    await assert.rejects(
        () =>
            fetchMerchantAccountProducts({
                accountId: '5342198765',
                accessToken: 'ya29.test',
                retryBaseDelayMs: 0,
                fetchImpl: async () => new Response('Forbidden', { status: 403 }),
            }),
        (err: unknown) => err instanceof MerchantApiRequestError && err.code === 'HTTP_FORBIDDEN' && err.retryable === false
    );

    // 429 com Retry-After longo aborta imediatamente para fila sem travar Worker
    let calls429 = 0;
    await assert.rejects(
        () =>
            fetchMerchantAccountProducts({
                accountId: '5342198765',
                accessToken: 'ya29.test',
                retryBaseDelayMs: 0,
                fetchImpl: async () => {
                    calls429 += 1;
                    return new Response('Rate limit', { status: 429, headers: { 'retry-after': '120' } });
                },
            }),
        (err: unknown) =>
            err instanceof MerchantApiRequestError &&
            err.code === 'HTTP_RATE_LIMITED' &&
            err.retryable === true &&
            err.retryAfterSeconds === 120
    );
    assert.equal(calls429, 1);

    // 503 recuperado no retry
    let calls503 = 0;
    const recovered = await fetchMerchantAccountProducts({
        accountId: '5342198765',
        accessToken: 'ya29.test',
        retryBaseDelayMs: 0,
        fetchImpl: async () => {
            calls503 += 1;
            if (calls503 === 1) return new Response('Unavailable', { status: 503 });
            return new Response(JSON.stringify({ products: [{ offerId: '28' }] }), { status: 200 });
        },
    });
    assert.equal(calls503, 2);
    assert.equal(recovered.products.length, 1);

    // JSON malformado terminal
    await assert.rejects(
        () =>
            fetchMerchantAccountProducts({
                accountId: '5342198765',
                accessToken: 'ya29.test',
                retryBaseDelayMs: 0,
                fetchImpl: async () => new Response('{invalid-json', { status: 200 }),
            }),
        (err: unknown) => err instanceof MerchantApiRequestError && err.code === 'INVALID_JSON' && err.retryable === false
    );

    // Loop de pageToken repetido
    await assert.rejects(
        () =>
            fetchMerchantAccountProducts({
                accountId: '5342198765',
                accessToken: 'ya29.test',
                retryBaseDelayMs: 0,
                fetchImpl: async () =>
                    new Response(
                        JSON.stringify({
                            products: [{ offerId: '28' }],
                            nextPageToken: 'same-loop-token',
                        }),
                        { status: 200 }
                    ),
            }),
        (err: unknown) => err instanceof MerchantApiRequestError && err.code === 'PAGINATION_TOKEN_LOOP' && err.retryable === false
    );

    // Timeout / network error classificado como retryable
    await assert.rejects(
        () =>
            fetchMerchantAccountProducts({
                accountId: '5342198765',
                accessToken: 'ya29.test',
                maxRetries: 0,
                retryBaseDelayMs: 0,
                fetchImpl: async () => {
                    const err = new Error('The operation timed out');
                    err.name = 'TimeoutError';
                    throw err;
                },
            }),
        (err: unknown) => err instanceof MerchantApiRequestError && err.code === 'TIMEOUT' && err.retryable === true
    );
});

test('Alpha.4 Sync Outcome Classification: distingue succeeded completo, partial (truncado, nao mapeado, duplicado, datasource falhou) e vazio valido vs suspeito', async () => {
    // Vazio valido quando catalogo local tambem esta vazio
    assert.equal(
        classifyMerchantSyncOutcome({
            paginationComplete: true,
            truncatedByMaxPages: false,
            dataSourcesError: false,
            googleProductsCount: 0,
            localActiveProductsCount: 0,
            matchedLocalProductsCount: 0,
            unmatchedGoogleProductsCount: 0,
            duplicateOfferIdsCount: 0,
            incompleteObservationsCount: 0,
        }).finalStatus,
        'succeeded'
    );

    // Vazio invalido/suspeito quando catalogo local tem produtos
    const emptySuspicious = classifyMerchantSyncOutcome({
        paginationComplete: true,
        truncatedByMaxPages: false,
        dataSourcesError: false,
        googleProductsCount: 0,
        localActiveProductsCount: 22,
        matchedLocalProductsCount: 0,
        unmatchedGoogleProductsCount: 0,
        duplicateOfferIdsCount: 0,
        incompleteObservationsCount: 0,
    });
    assert.equal(emptySuspicious.finalStatus, 'partial');
    assert.ok(emptySuspicious.partialReasons.includes('EMPTY_GOOGLE_RESPONSE_WITH_LOCAL_CATALOG'));

    // Executor marca partial quando ha produto nao mapeado ou listDataSources falha, e propaga p_final_status='partial'
    let committedFinalStatus: string | undefined;
    let recordedTerminal: boolean | undefined;
    const partialAdapter = createAdapter({
        async commitSyncResult(params) {
            committedFinalStatus = params.p_final_status;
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
        async failJob(params) {
            recordedTerminal = params.p_terminal;
            return { data: { updated: true, next_status: params.p_terminal ? 'failed' : 'queued' }, error: null };
        },
    });

    const partialRes = await executeMerchantReadOnlySync(
        partialAdapter,
        { actor: 'admin', trigger: 'admin_manual', leaseOwner: 'w-partial' },
        {
            ...okDeps,
            listDataSources: async () => {
                throw new Error('503 temporary');
            },
            fetchProducts: async () => ({
                products: [
                    {
                        offerId: '28',
                        productStatus: {
                            destinationStatuses: [{ reportingContext: 'SHOPPING_ADS', approvedCountries: ['BR'] }],
                            itemLevelIssues: [],
                        },
                    },
                    {
                        offerId: 'orphan-999',
                        productStatus: {
                            destinationStatuses: [{ reportingContext: 'SHOPPING_ADS', approvedCountries: ['BR'] }],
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
    assert.equal(partialRes.status, 'partial');
    assert.equal(committedFinalStatus, 'partial');
    assert.ok(partialRes.partialReasons.includes('DATA_SOURCES_FETCH_FAILED'));
    assert.ok(partialRes.partialReasons.includes('UNMATCHED_GOOGLE_PRODUCTS'));

    // Erro HTTP 401 propaga p_terminal=true para failJob
    await assert.rejects(() =>
        executeMerchantReadOnlySync(
            partialAdapter,
            { actor: 'admin', trigger: 'admin_manual', leaseOwner: 'w-401' },
            {
                ...okDeps,
                fetchProducts: async () => {
                    throw new MerchantApiRequestError('HTTP 401', {
                        code: 'HTTP_UNAUTHORIZED',
                        httpStatus: 401,
                        retryable: false,
                    });
                },
            }
        )
    );
    assert.equal(recordedTerminal, true);
});

test('Alpha.4 Identity & Redaction: buildMerchantIssueKey neutraliza separador "::" interno e redactSensitiveText oculta JWT/secrets', () => {
    const key1 = buildMerchantIssueKey({
        accountId: '5342198765',
        scopeKey: '28',
        reportingContext: 'SHOPPING_ADS',
        attribute: 'foo::bar',
        code: 'baz',
    });
    const key2 = buildMerchantIssueKey({
        accountId: '5342198765',
        scopeKey: '28',
        reportingContext: 'SHOPPING_ADS',
        attribute: 'foo',
        code: 'bar::baz',
    });
    assert.notEqual(key1, key2);
    assert.equal(key1.split('::').length, 5);

    const redacted = redactSensitiveText(
        'Bearer secret123 token=ya29.abc_DEF jwt=eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoiYW5vbiJ9.sig123456789 key=sb_secret_xyz123'
    );
    assert.doesNotMatch(redacted, /secret123|ya29\.abc_DEF|eyJhbGci|sb_secret_xyz123/);
});

test('Alpha.4 Governance & Immutability: migrations anteriores intactas, Alpha.4 valida e rotas protegidas', () => {
    // 1. Nenhuma alteracao pendente em migrations anteriores em relacao ao HEAD
    const diffPrior = execFileSync(
        'git',
        [
            'diff',
            '--name-only',
            'HEAD',
            '--',
            'supabase/migrations/20261130120000_security_hotfix_1_0.sql',
            'supabase/migrations/20261201000000_merchant_2_1_logistics_and_policies.sql',
            'supabase/migrations/20261205000000_merchant_3_0_alpha_core.sql',
        ],
        { encoding: 'utf8' }
    ).trim();
    assert.equal(diffPrior, '', 'Migrations ja implantadas nao podem ser modificadas');

    // 2. Migration incremental Alpha.4 contem requisitos obrigatorios e nao altera public.produtos
    const alpha4Sql = readProjectFile('supabase/migrations/20261206000000_merchant_3_0_alpha4_stability.sql');
    assert.match(alpha4Sql, /^BEGIN;/m);
    assert.match(alpha4Sql, /^COMMIT;/m);
    assert.match(alpha4Sql, /SET LOCAL lock_timeout = '5s';/);
    assert.match(alpha4Sql, /SET LOCAL statement_timeout = '30s';/);
    assert.doesNotMatch(alpha4Sql, /ALTER\s+TABLE\s+(?:public\.)?produtos\b/i);
    assert.match(alpha4Sql, /NOTIFY pgrst, 'reload schema';/);

    // 3. Rotas admin/cron possuem Cache-Control: no-store e protecao fail-closed
    for (const route of [
        'app/api/admin/merchant-3/overview/route.ts',
        'app/api/admin/merchant-3/sync/route.ts',
        'app/api/cron/merchant-sync/route.ts',
    ]) {
        const src = readProjectFile(route);
        assert.match(src, /Cache-Control.*no-store/);
    }
    const cronSrc = readProjectFile('app/api/cron/merchant-sync/route.ts');
    assert.match(cronSrc, /isMerchant3AlphaFeatureEnabled\(\)/);

    const middlewareSrc = readProjectFile('middleware.ts');
    assert.match(middlewareSrc, /'\/api\/cron\/merchant-sync'/);

    // 4. Feed XML e gerador Merchant preservados intactos desde HEAD
    const diffFeed = execFileSync(
        'git',
        ['diff', '--name-only', 'HEAD', '--', 'app/api/google-feed', 'lib/merchant.ts'],
        { encoding: 'utf8' }
    ).trim();
    assert.equal(diffFeed, '', 'Feed XML e regras comerciais de produtos devem permanecer intactos');
});

test('Alpha.4 Final Gate P01: audit-open-next-secrets aprova bundle limpo e reprova vazamento sem imprimir segredos', () => {
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'alpha4-secret-gate-'));
    try {
        const cleanDir = path.join(tmpBase, 'clean-open-next');
        fs.mkdirSync(path.join(cleanDir, 'cloudflare'), { recursive: true });
        fs.writeFileSync(
            path.join(cleanDir, 'cloudflare', 'next-env.mjs'),
            'export const production = {"NEXT_PUBLIC_SUPABASE_URL":"https://example.supabase.co"};\nexport const development = {};\nexport const test = {};\n'
        );
        fs.writeFileSync(path.join(cleanDir, 'worker.js'), 'console.log("clean-worker");\n');

        const envFile = path.join(tmpBase, '.env.synthetic');
        const syntheticPass = 'SYNTHETIC_ADMIN_PASS_998877';
        const syntheticSbSecret = 'sb_secret_SyntheticTokenValue123456';
        fs.writeFileSync(envFile, `ADMIN_PASSWORD=${syntheticPass}\nSUPABASE_SERVICE_ROLE_KEY=${syntheticSbSecret}\n`);

        const cleanRes = spawnSync(
            process.execPath,
            [path.join(ROOT, 'scripts', 'audit-open-next-secrets.mjs'), '--dir', cleanDir, '--env-file', envFile],
            { encoding: 'utf8' }
        );
        assert.equal(cleanRes.status, 0, `Bundle limpo deveria passar: ${cleanRes.stderr}`);
        assert.match(cleanRes.stdout, /LEAK_HITS:\s*0/);

        // Fixture com vazamento em worker.js e chave privada em cloudflare/next-env.mjs
        const leakyDir = path.join(tmpBase, 'leaky-open-next');
        fs.mkdirSync(path.join(leakyDir, 'cloudflare'), { recursive: true });
        fs.writeFileSync(
            path.join(leakyDir, 'cloudflare', 'next-env.mjs'),
            `export const production = {"NEXT_PUBLIC_SUPABASE_URL":"https://example.supabase.co","ADMIN_PASSWORD":"${syntheticPass}"};\nexport const development = {};\nexport const test = {};\n`
        );
        fs.writeFileSync(path.join(leakyDir, 'worker.js'), `const leak = "${syntheticSbSecret}"; const pem = "-----BEGIN PRIVATE KEY-----\\nMIIEvQIBADANBg==\\n-----END PRIVATE KEY-----";\n`);

        const leakyRes = spawnSync(
            process.execPath,
            [path.join(ROOT, 'scripts', 'audit-open-next-secrets.mjs'), '--dir', leakyDir, '--env-file', envFile],
            { encoding: 'utf8' }
        );
        assert.equal(leakyRes.status, 1, 'Gate de segredos deve falhar quando houver segredo privado no bundle');
        const combinedOutput = `${leakyRes.stdout}\n${leakyRes.stderr}`;
        assert.match(combinedOutput, /NEXT_ENV_PRIVATE_KEY/);
        assert.match(combinedOutput, /ADMIN_PASSWORD/);
        assert.match(combinedOutput, /SUPABASE_SECRET_KEY/);
        assert.match(combinedOutput, /PEM_PRIVATE_KEY/);
        assert.doesNotMatch(combinedOutput, new RegExp(syntheticPass));
        assert.doesNotMatch(combinedOutput, new RegExp(syntheticSbSecret));
    } finally {
        fs.rmSync(tmpBase, { recursive: true, force: true });
    }
});

test('Alpha.4 Final Gate P02 & P03: enqueueJob exige account_id valido e commit recebe source exclusivo google_merchant_api', async () => {
    let enqueuedAccountId: unknown = null;
    let committedSources: unknown[] = [];

    const adapter = createAdapter({
        async enqueueJob(input) {
            enqueuedAccountId = input.payload.account_id;
            return { data: { id: 'job-p03' }, error: null };
        },
        async commitSyncResult(params) {
            committedSources = (params.p_issues as Array<{ source?: unknown }>).map((i) => i.source);
            return {
                data: {
                    committed: true,
                    final_status: 'succeeded',
                    statuses_upserted: 1,
                    issues_upserted: committedSources.length,
                    issues_resolved: 0,
                    ignored_preserved: 0,
                    fencing_token: params.p_fencing_token,
                },
                error: null,
            };
        },
    });

    const okRes = await executeMerchantReadOnlySync(
        adapter,
        { actor: 'admin', trigger: 'admin_manual', leaseOwner: 'w-p02-p03' },
        {
            ...okDeps,
            fetchProducts: async () => ({
                products: [
                    {
                        offerId: '28',
                        productStatus: {
                            destinationStatuses: [{ reportingContext: 'SHOPPING_ADS', approvedCountries: ['BR'] }],
                            itemLevelIssues: [
                                {
                                    code: 'missing_shipping',
                                    severity: 'warning',
                                    reportingContext: 'SHOPPING_ADS',
                                    description: 'Frete pendente',
                                },
                            ],
                        },
                    },
                ],
                pagesFetched: 1,
                complete: true,
                truncatedByMaxPages: false,
            }),
            listDataSources: async () => [],
        }
    );

    assert.equal(okRes.status, 'succeeded');
    assert.equal(enqueuedAccountId, '5342198765');
    assert.deepEqual(committedSources, ['google_merchant_api']);

    // Rejeita account_id malformado mesmo se integracao estiver habilitada com valor nao numerico
    const badAccountAdapter = createAdapter({
        async getIntegration() {
            return {
                data: {
                    provider: 'google_merchant',
                    enabled: true,
                    sync_mode: 'xml_primary_api_readonly',
                    merchant_account_id: 'abc-invalido',
                    config: { write_locked: true, alpha_readonly: true },
                    last_fencing_token: 0,
                    last_synced_account_id: null,
                },
                error: null,
            };
        },
    });
    await assert.rejects(
        () =>
            executeMerchantReadOnlySync(
                badAccountAdapter,
                { actor: 'admin', trigger: 'admin_manual' },
                okDeps
            ),
        /inválido|numérico/i
    );
});

test('Alpha.4 Final Gate P04: SQL enforces P02 source & P03 job account_id e runner trata RPC ausente em Alpha.3', () => {
    const alpha4Sql = readProjectFile('supabase/migrations/20261206000000_merchant_3_0_alpha4_stability.sql');
    assert.match(alpha4Sql, /CREATE OR REPLACE FUNCTION public\.enforce_merchant_sync_job_account_id\(\)/);
    assert.match(alpha4Sql, /trg_enforce_merchant_sync_job_account_id/);
    assert.match(alpha4Sql, /INVALID_ISSUE_SOURCE_PAYLOAD/);
    assert.match(alpha4Sql, /ACCOUNT_ID_MISSING_IN_JOB/);

    const runnerSrc = readProjectFile('lib/merchant-sync-runner.ts');
    assert.match(runnerSrc, /PGRST202/);
    assert.match(runnerSrc, /20261206000000_merchant_3_0_alpha4_stability\.sql/);
});
