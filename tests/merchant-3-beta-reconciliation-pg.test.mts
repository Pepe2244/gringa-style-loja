import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
    executeMerchantReadOnlySync,
    type MerchantSyncPersistenceAdapter,
    type SyncClaimedJobRow,
    type SyncIntegrationRow,
} from '../lib/merchant-sync-executor.ts';

const CONTAINER_NAME = process.env.MERCHANT_BETA_PG_CONTAINER || 'beta-db-agent1';
const RESULT_PREFIX = 'RESULT_JSON:';
const PG_LOCK_PATH = path.join(os.tmpdir(), 'gringa-merchant-beta-pg-test.lock');

function withPgProcessLockSync<T>(fn: () => T): T {
    const deadline = Date.now() + 60_000;
    let fd: number | null = null;
    while (fd === null) {
        try {
            fd = fs.openSync(PG_LOCK_PATH, 'wx');
            fs.writeFileSync(fd, `${process.pid}:${Date.now()}`);
        } catch (err) {
            const code = (err as NodeJS.ErrnoException)?.code;
            if (code !== 'EEXIST') throw err;
            try {
                const stat = fs.statSync(PG_LOCK_PATH);
                if (Date.now() - stat.mtimeMs > 90_000) {
                    fs.unlinkSync(PG_LOCK_PATH);
                    continue;
                }
            } catch {
                // lock vanished; retry
            }
            if (Date.now() > deadline) {
                throw new Error('Timeout aguardando lock de exclusividade do container PostgreSQL beta-db-agent1.');
            }
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
        }
    }
    try {
        return fn();
    } finally {
        try {
            fs.closeSync(fd);
        } catch {
            // ignore
        }
        try {
            fs.unlinkSync(PG_LOCK_PATH);
        } catch {
            // ignore
        }
    }
}

async function withPgProcessLock<T>(fn: () => Promise<T>): Promise<T> {
    const deadline = Date.now() + 60_000;
    let fd: number | null = null;
    while (fd === null) {
        try {
            fd = fs.openSync(PG_LOCK_PATH, 'wx');
            fs.writeFileSync(fd, `${process.pid}:${Date.now()}`);
        } catch (err) {
            const code = (err as NodeJS.ErrnoException)?.code;
            if (code !== 'EEXIST') throw err;
            try {
                const stat = fs.statSync(PG_LOCK_PATH);
                if (Date.now() - stat.mtimeMs > 90_000) {
                    fs.unlinkSync(PG_LOCK_PATH);
                    continue;
                }
            } catch {
                // lock vanished; retry
            }
            if (Date.now() > deadline) {
                throw new Error('Timeout aguardando lock de exclusividade do container PostgreSQL beta-db-agent1.');
            }
            await new Promise((r) => setTimeout(r, 50));
        }
    }
    try {
        return await fn();
    } finally {
        try {
            fs.closeSync(fd);
        } catch {
            // ignore
        }
        try {
            fs.unlinkSync(PG_LOCK_PATH);
        } catch {
            // ignore
        }
    }
}

function sqlLiteral(value: string): string {
    return `'${value.replace(/'/g, "''")}'`;
}

function sqlJsonb(value: unknown): string {
    return `${sqlLiteral(JSON.stringify(value))}::jsonb`;
}

function runPgSql(sql: string): string {
    const res = spawnSync(
        'docker',
        [
            'exec',
            '-i',
            CONTAINER_NAME,
            'psql',
            '-U',
            'postgres',
            '-d',
            'postgres',
            '-t',
            '-A',
            '-v',
            'ON_ERROR_STOP=1',
        ],
        { input: sql, encoding: 'utf8', timeout: 15000 }
    );
    if (res.error) {
        throw new Error(`Erro ao invocar docker exec: ${res.error.message}`);
    }
    if (res.status !== 0) {
        throw new Error(`psql falhou (exit ${res.status}):\nSTDERR: ${res.stderr}\nSTDOUT: ${res.stdout}`);
    }
    return res.stdout || '';
}

function runPgJsonQuery<T>(sql: string): T {
    const out = runPgSql(sql);
    const line = out
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l.startsWith(RESULT_PREFIX));
    assert.ok(line, `Esperado marcador ${RESULT_PREFIX} na saída do psql. Saída:\n${out}`);
    return JSON.parse(line.slice(RESULT_PREFIX.length)) as T;
}

function assertPgReady(): void {
    if (!pgStatus.ready) {
        assert.fail(`PostgreSQL container ${CONTAINER_NAME} indisponível — testes reais de banco não podem ser pulados: ${pgStatus.reason}`);
    }
}

function isPgContainerReady(): { ready: boolean; reason?: string } {
    const res = spawnSync(
        'docker',
        [
            'exec',
            '-i',
            CONTAINER_NAME,
            'psql',
            '-U',
            'postgres',
            '-d',
            'postgres',
            '-t',
            '-A',
            '-c',
            'SELECT 1;',
        ],
        { encoding: 'utf8', timeout: 8000 }
    );
    if (res.error) {
        return { ready: false, reason: `Docker indisponível (${res.error.message})` };
    }
    if (res.status !== 0) {
        const stderr = (res.stderr || res.stdout || '').trim();
        return { ready: false, reason: `Container ${CONTAINER_NAME} indisponível: ${stderr}` };
    }
    return { ready: true };
}

/**
 * Executes a SQL block wrapped in BEGIN ... ROLLBACK against beta-db-agent1 so every test
 * runs in full isolation and leaves the PostgreSQL database clean.
 */
function runIsolatedPgJson<T = Record<string, unknown>>(bodySql: string): T {
    return withPgProcessLockSync(() => {
        const fullSql = [
            'BEGIN;',
            "SET LOCAL lock_timeout = '5s';",
            "SET LOCAL statement_timeout = '15s';",
            bodySql,
            'ROLLBACK;',
        ].join('\n');

        return runPgJsonQuery<T>(fullSql);
    });
}

const pgStatus = isPgContainerReady();

const SETUP_INTEGRATION_AND_PRODUCTS = `
    INSERT INTO public.produtos (id, nome, preco, em_estoque, merchant_enabled)
    VALUES
        (99101, 'Teste Reconciliation Prod 1', 199.90, true, true),
        (99102, 'Teste Reconciliation Prod 2', 249.90, true, true)
    ON CONFLICT (id) DO NOTHING;

    UPDATE public.merchant_integrations
    SET
        enabled = true,
        sync_mode = 'xml_primary_api_readonly',
        merchant_account_id = '111111111',
        last_synced_account_id = NULL,
        last_fencing_token = 0,
        last_complete_sync_at = NULL,
        last_sync_status = NULL,
        config = jsonb_build_object('write_locked', true, 'alpha_readonly', true)
    WHERE provider = 'google_merchant';
`;

test('A04 PG-1: issues resolved cleanly in observed (account, produto, reporting_context) scopes', () => {
    assertPgReady();

    const result = runIsolatedPgJson<{
        commit: { committed: boolean; issues_resolved: number; reconciliation_scopes_applied: number };
        issue_status: string;
        has_resolved_at: boolean;
    }>(`
        ${SETUP_INTEGRATION_AND_PRODUCTS}

        INSERT INTO public.merchant_issues (
            produto_id, scope_key, account_id, reporting_context, issue_key,
            source, code, severity, title, status, fencing_token
        ) VALUES (
            99101, '99101', '111111111', 'FREE_LISTINGS', '111111111::99101::free_listings::general::missing_gtin',
            'google_merchant_api', 'missing_gtin', 'warning', 'Missing GTIN', 'open', 0
        );

        INSERT INTO public.merchant_sync_jobs (provider, job_type, idempotency_key, status, payload)
        VALUES ('google_merchant', 'readonly_pull', 'pg-test-1-job', 'queued', '{"account_id":"111111111"}'::jsonb);

        CREATE TEMP TABLE _res (payload jsonb);

        DO $$
        DECLARE
            v_job public.merchant_sync_jobs%ROWTYPE;
            v_commit JSONB;
            v_status TEXT;
            v_resolved_at TIMESTAMPTZ;
        BEGIN
            SELECT * INTO v_job FROM public.claim_merchant_sync_job('google_merchant', 'readonly_pull', 'worker-pg-1', 120);
            IF v_job.id IS NULL THEN
                RAISE EXCEPTION 'Falha ao dar claim no job';
            END IF;

            v_commit := public.commit_merchant_readonly_sync_result(
                v_job.id,
                'worker-pg-1',
                v_job.fencing_token,
                '111111111',
                '[]'::jsonb,
                '[]'::jsonb,
                '[{"account_id":"111111111","produto_id":99101,"scope_key":"99101","reporting_context":"FREE_LISTINGS"}]'::jsonb,
                '{"test":"pg1"}'::jsonb,
                'succeeded'
            );

            SELECT status, resolved_at INTO v_status, v_resolved_at
            FROM public.merchant_issues
            WHERE issue_key = '111111111::99101::free_listings::general::missing_gtin';

            INSERT INTO _res VALUES (jsonb_build_object(
                'commit', v_commit,
                'issue_status', v_status,
                'has_resolved_at', (v_resolved_at IS NOT NULL)
            ));
        END $$;

        SELECT '${RESULT_PREFIX}' || payload::text FROM _res;
    `);

    assert.equal(result.commit.committed, true);
    assert.equal(result.commit.issues_resolved, 1);
    assert.equal(result.commit.reconciliation_scopes_applied, 1);
    assert.equal(result.issue_status, 'resolved');
    assert.equal(result.has_resolved_at, true);
});

test('A04 PG-2: ignored issues preserved during sync upserts & reconciliation, with severity_changed_while_ignored flagged', () => {
    assertPgReady();

    const result = runIsolatedPgJson<{
        after_reconcile_status: string;
        after_reconcile_preserved: number;
        after_severity_change_status: string;
        after_severity_change_severity: string;
        previous_severity: string;
        severity_changed_while_ignored: boolean;
    }>(`
        ${SETUP_INTEGRATION_AND_PRODUCTS}

        CREATE TEMP TABLE _res (payload jsonb);

        DO $$
        DECLARE
            v_issue_id UUID;
            v_job1 public.merchant_sync_jobs%ROWTYPE;
            v_job2 public.merchant_sync_jobs%ROWTYPE;
            v_commit1 JSONB;
            v_commit2 JSONB;
            v_status1 TEXT;
            v_row public.merchant_issues%ROWTYPE;
        BEGIN
            INSERT INTO public.merchant_issues (
                produto_id, scope_key, account_id, reporting_context, issue_key,
                source, code, severity, title, status, fencing_token
            ) VALUES (
                99101, '99101', '111111111', 'FREE_LISTINGS', '111111111::99101::free_listings::general::ignored_code',
                'google_merchant_api', 'ignored_code', 'warning', 'Warn issue', 'open', 0
            ) RETURNING id INTO v_issue_id;

            PERFORM public.admin_transition_merchant_issue_status(v_issue_id, 'ignored', 'admin-test', 'Aceito operacionalmente');

            -- Sync 1: issue absent from p_issues while scope is observed -> ignored MUST be preserved
            INSERT INTO public.merchant_sync_jobs (provider, job_type, idempotency_key, status, payload)
            VALUES ('google_merchant', 'readonly_pull', 'pg-test-2-job-1', 'queued', '{"account_id":"111111111"}'::jsonb);

            SELECT * INTO v_job1 FROM public.claim_merchant_sync_job('google_merchant', 'readonly_pull', 'worker-pg-2', 120);
            v_commit1 := public.commit_merchant_readonly_sync_result(
                v_job1.id, 'worker-pg-2', v_job1.fencing_token, '111111111',
                '[]'::jsonb,
                '[]'::jsonb,
                '[{"account_id":"111111111","produto_id":99101,"scope_key":"99101","reporting_context":"FREE_LISTINGS"}]'::jsonb,
                '{}'::jsonb,
                'succeeded'
            );

            SELECT status INTO v_status1 FROM public.merchant_issues WHERE id = v_issue_id;

            -- Sync 2: issue re-observed with escalated severity (warning -> error)
            INSERT INTO public.merchant_sync_jobs (provider, job_type, idempotency_key, status, payload)
            VALUES ('google_merchant', 'readonly_pull', 'pg-test-2-job-2', 'queued', '{"account_id":"111111111"}'::jsonb);

            SELECT * INTO v_job2 FROM public.claim_merchant_sync_job('google_merchant', 'readonly_pull', 'worker-pg-2', 120);
            v_commit2 := public.commit_merchant_readonly_sync_result(
                v_job2.id, 'worker-pg-2', v_job2.fencing_token, '111111111',
                '[]'::jsonb,
                '[{"produto_id":99101,"scope_key":"99101","account_id":"111111111","reporting_context":"FREE_LISTINGS","issue_key":"111111111::99101::free_listings::general::ignored_code","source":"google_merchant_api","code":"ignored_code","severity":"error","title":"Escalated error"}]'::jsonb,
                '[{"account_id":"111111111","produto_id":99101,"scope_key":"99101","reporting_context":"FREE_LISTINGS"}]'::jsonb,
                '{}'::jsonb,
                'succeeded'
            );

            SELECT * INTO v_row FROM public.merchant_issues WHERE id = v_issue_id;

            INSERT INTO _res VALUES (jsonb_build_object(
                'after_reconcile_status', v_status1,
                'after_reconcile_preserved', (v_commit1->>'ignored_preserved')::integer,
                'after_severity_change_status', v_row.status,
                'after_severity_change_severity', v_row.severity,
                'previous_severity', v_row.previous_severity,
                'severity_changed_while_ignored', v_row.severity_changed_while_ignored
            ));
        END $$;

        SELECT '${RESULT_PREFIX}' || payload::text FROM _res;
    `);

    assert.equal(result.after_reconcile_status, 'ignored');
    assert.ok(result.after_reconcile_preserved >= 1);
    assert.equal(result.after_severity_change_status, 'ignored');
    assert.equal(result.after_severity_change_severity, 'error');
    assert.equal(result.previous_severity, 'warning');
    assert.equal(result.severity_changed_while_ignored, true);
});

test('A04 PG-3: unobserved reporting contexts (SHOPPING_ADS when only FREE_LISTINGS observed) are preserved', () => {
    assertPgReady();

    const result = runIsolatedPgJson<{
        free_status: string;
        shopping_ads_status: string;
        issues_resolved: number;
    }>(`
        ${SETUP_INTEGRATION_AND_PRODUCTS}

        INSERT INTO public.merchant_issues (
            produto_id, scope_key, account_id, reporting_context, issue_key,
            source, code, severity, title, status, fencing_token
        ) VALUES
            (99101, '99101', '111111111', 'FREE_LISTINGS', '111111111::99101::free_listings::general::issue_free',
             'google_merchant_api', 'issue_free', 'warning', 'Free issue', 'open', 0),
            (99101, '99101', '111111111', 'SHOPPING_ADS', '111111111::99101::shopping_ads::general::issue_ads',
             'google_merchant_api', 'issue_ads', 'error', 'Ads issue', 'open', 0);

        INSERT INTO public.merchant_sync_jobs (provider, job_type, idempotency_key, status, payload)
        VALUES ('google_merchant', 'readonly_pull', 'pg-test-3-job', 'queued', '{"account_id":"111111111"}'::jsonb);

        CREATE TEMP TABLE _res (payload jsonb);

        DO $$
        DECLARE
            v_job public.merchant_sync_jobs%ROWTYPE;
            v_commit JSONB;
            v_free TEXT;
            v_ads TEXT;
        BEGIN
            SELECT * INTO v_job FROM public.claim_merchant_sync_job('google_merchant', 'readonly_pull', 'worker-pg-3', 120);
            v_commit := public.commit_merchant_readonly_sync_result(
                v_job.id, 'worker-pg-3', v_job.fencing_token, '111111111',
                '[]'::jsonb,
                '[]'::jsonb,
                '[{"account_id":"111111111","produto_id":99101,"scope_key":"99101","reporting_context":"FREE_LISTINGS"}]'::jsonb,
                '{}'::jsonb,
                'succeeded'
            );

            SELECT status INTO v_free FROM public.merchant_issues WHERE issue_key = '111111111::99101::free_listings::general::issue_free';
            SELECT status INTO v_ads FROM public.merchant_issues WHERE issue_key = '111111111::99101::shopping_ads::general::issue_ads';

            INSERT INTO _res VALUES (jsonb_build_object(
                'free_status', v_free,
                'shopping_ads_status', v_ads,
                'issues_resolved', (v_commit->>'issues_resolved')::integer
            ));
        END $$;

        SELECT '${RESULT_PREFIX}' || payload::text FROM _res;
    `);

    assert.equal(result.issues_resolved, 1);
    assert.equal(result.free_status, 'resolved');
    assert.equal(result.shopping_ads_status, 'open');
});

test('A04 PG-4 (E2E real): executeMerchantReadOnlySync -> claim -> renew -> commit_merchant_readonly_sync_result reconciles ONLY open BR FREE_LISTINGS for current account', async () => {
    assertPgReady();

    await withPgProcessLock(async () => {
        const PROD_ID = 99104;
        const CURRENT_ACCT = '111111111';
        const OTHER_ACCT = '222222222';
        const KEY_OPEN_BR_FREE = `${CURRENT_ACCT}::${PROD_ID}::free_listings::BR::shipping_missing::google_merchant_api`;
        const KEY_OPEN_US_FREE = `${CURRENT_ACCT}::${PROD_ID}::free_listings::US::shipping_missing::google_merchant_api`;
        const KEY_OPEN_NULL_FREE = `${CURRENT_ACCT}::${PROD_ID}::free_listings::-::legacy_issue::google_merchant_api`;
        const KEY_OPEN_BR_ADS = `${CURRENT_ACCT}::${PROD_ID}::shopping_ads::BR::ads_policy::google_merchant_api`;
        const KEY_OTHER_ACCT_BR = `${OTHER_ACCT}::${PROD_ID}::free_listings::BR::shipping_missing::google_merchant_api`;
        const KEY_IGNORED_BR_FREE = `${CURRENT_ACCT}::${PROD_ID}::free_listings::BR::ignored_gtin::google_merchant_api`;

        // Snapshot current merchant_integrations row so we restore it cleanly in finally
        const savedIntegration = runPgJsonQuery<{
            enabled: boolean;
            sync_mode: string;
            merchant_account_id: string | null;
            last_synced_account_id: string | null;
            last_fencing_token: number;
            last_complete_sync_at: string | null;
            last_sync_status: string | null;
            config: unknown;
        }>(`
            SELECT '${RESULT_PREFIX}' || jsonb_build_object(
                'enabled', enabled,
                'sync_mode', sync_mode,
                'merchant_account_id', merchant_account_id,
                'last_synced_account_id', last_synced_account_id,
                'last_fencing_token', last_fencing_token,
                'last_complete_sync_at', last_complete_sync_at,
                'last_sync_status', last_sync_status,
                'config', config
            )::text
            FROM public.merchant_integrations
            WHERE provider = 'google_merchant';
        `);

        const createdJobIds: string[] = [];

        try {
            // Verify ISO-2 CHECK constraint and composite index exist in real PostgreSQL
            const schemaCheck = runPgJsonQuery<{ invalid_country_rejected: boolean; index_exists: boolean }>(`
                CREATE TEMP TABLE _res (payload jsonb);
                DO $$
                DECLARE
                    v_invalid_rejected BOOLEAN := false;
                    v_index_exists BOOLEAN := false;
                BEGIN
                    INSERT INTO public.produtos (id, nome, preco, em_estoque, merchant_enabled)
                    VALUES (${PROD_ID}, 'Teste E2E Country Reconciliation', 299.90, true, true)
                    ON CONFLICT (id) DO UPDATE SET nome = EXCLUDED.nome, merchant_enabled = true;

                    BEGIN
                        INSERT INTO public.merchant_issues (
                            produto_id, scope_key, account_id, reporting_context, country, issue_key,
                            source, code, severity, title, status, fencing_token
                        ) VALUES (
                            ${PROD_ID}, '${PROD_ID}', '${CURRENT_ACCT}', 'FREE_LISTINGS', 'USA', 'invalid-country-e2e-check',
                            'google_merchant_api', 'c1', 'warning', 'Invalid country', 'open', 1
                        );
                    EXCEPTION
                        WHEN check_violation THEN
                            v_invalid_rejected := true;
                    END;

                    SELECT EXISTS (
                        SELECT 1 FROM pg_indexes
                        WHERE schemaname = 'public'
                          AND tablename = 'merchant_issues'
                          AND indexname = 'idx_merchant_issues_account_prod_ctx_country'
                    ) INTO v_index_exists;

                    INSERT INTO _res VALUES (jsonb_build_object(
                        'invalid_country_rejected', v_invalid_rejected,
                        'index_exists', v_index_exists
                    ));
                END $$;
                SELECT '${RESULT_PREFIX}' || payload::text FROM _res;
            `);

            assert.equal(schemaCheck.invalid_country_rejected, true);
            assert.equal(schemaCheck.index_exists, true);

            // Configure integration and seed all 6 test issues
            runPgSql(`
                DELETE FROM public.merchant_issues WHERE produto_id = ${PROD_ID};
                DELETE FROM public.merchant_product_status WHERE produto_id = ${PROD_ID};

                UPDATE public.merchant_integrations
                SET
                    enabled = true,
                    sync_mode = 'xml_primary_api_readonly',
                    merchant_account_id = '${CURRENT_ACCT}',
                    last_synced_account_id = NULL,
                    last_fencing_token = 0,
                    last_complete_sync_at = NULL,
                    last_sync_status = NULL,
                    config = jsonb_build_object('write_locked', true, 'alpha_readonly', true)
                WHERE provider = 'google_merchant';

                DO $$
                DECLARE
                    v_ignored_id UUID;
                BEGIN
                    INSERT INTO public.merchant_issues (
                        produto_id, scope_key, account_id, reporting_context, country, issue_key,
                        source, code, severity, title, status, fencing_token
                    ) VALUES
                        (${PROD_ID}, '${PROD_ID}', '${CURRENT_ACCT}', 'FREE_LISTINGS', 'BR', ${sqlLiteral(KEY_OPEN_BR_FREE)},
                         'google_merchant_api', 'shipping_missing', 'warning', 'Shipping BR', 'open', 0),
                        (${PROD_ID}, '${PROD_ID}', '${CURRENT_ACCT}', 'FREE_LISTINGS', 'US', ${sqlLiteral(KEY_OPEN_US_FREE)},
                         'google_merchant_api', 'shipping_missing', 'warning', 'Shipping US', 'open', 0),
                        (${PROD_ID}, '${PROD_ID}', '${CURRENT_ACCT}', 'FREE_LISTINGS', NULL, ${sqlLiteral(KEY_OPEN_NULL_FREE)},
                         'google_merchant_api', 'legacy_issue', 'warning', 'Legacy NULL country', 'open', 0),
                        (${PROD_ID}, '${PROD_ID}', '${CURRENT_ACCT}', 'SHOPPING_ADS', 'BR', ${sqlLiteral(KEY_OPEN_BR_ADS)},
                         'google_merchant_api', 'ads_policy', 'error', 'Ads BR issue', 'open', 0),
                        (${PROD_ID}, '${PROD_ID}', '${OTHER_ACCT}', 'FREE_LISTINGS', 'BR', ${sqlLiteral(KEY_OTHER_ACCT_BR)},
                         'google_merchant_api', 'shipping_missing', 'warning', 'Other account BR', 'open', 0);

                    INSERT INTO public.merchant_issues (
                        produto_id, scope_key, account_id, reporting_context, country, issue_key,
                        source, code, severity, title, status, fencing_token
                    ) VALUES (
                        ${PROD_ID}, '${PROD_ID}', '${CURRENT_ACCT}', 'FREE_LISTINGS', 'BR', ${sqlLiteral(KEY_IGNORED_BR_FREE)},
                        'google_merchant_api', 'ignored_gtin', 'warning', 'Ignored BR GTIN', 'open', 0
                    ) RETURNING id INTO v_ignored_id;

                    PERFORM public.admin_transition_merchant_issue_status(
                        v_ignored_id,
                        'ignored',
                        'qa-agent4',
                        'Justificativa operacional valida para teste E2E'
                    );
                END $$;
            `);

            // Real MerchantSyncPersistenceAdapter backed by beta-db-agent1 psql
            const realPgAdapter: MerchantSyncPersistenceAdapter = {
                async getIntegration() {
                    const data = runPgJsonQuery<SyncIntegrationRow | null>(`
                        SELECT '${RESULT_PREFIX}' || COALESCE(
                            (SELECT row_to_json(t)::text FROM (
                                SELECT provider, enabled, sync_mode, merchant_account_id, config, last_fencing_token, last_synced_account_id
                                FROM public.merchant_integrations
                                WHERE provider = 'google_merchant'
                                LIMIT 1
                            ) t),
                            'null'
                        );
                    `);
                    return { data, error: null };
                },
                async enqueueJob(input) {
                    const row = runPgJsonQuery<{ id: string }>(`
                        WITH inserted AS (
                            INSERT INTO public.merchant_sync_jobs (
                                provider, job_type, idempotency_key, status, max_attempts, next_run_at, payload, created_by
                            ) VALUES (
                                ${sqlLiteral(input.provider)},
                                ${sqlLiteral(input.job_type)},
                                ${sqlLiteral(input.idempotency_key)},
                                ${sqlLiteral(input.status)},
                                ${input.max_attempts},
                                ${sqlLiteral(input.next_run_at)}::timestamptz,
                                ${sqlJsonb(input.payload)},
                                ${sqlLiteral(input.created_by)}
                            )
                            RETURNING id
                        )
                        SELECT '${RESULT_PREFIX}' || jsonb_build_object('id', id)::text FROM inserted;
                    `);
                    createdJobIds.push(row.id);
                    return { data: row, error: null };
                },
                async claimJob(params) {
                    const rows = runPgJsonQuery<SyncClaimedJobRow[]>(`
                        SELECT '${RESULT_PREFIX}' || COALESCE(
                            (SELECT jsonb_agg(jsonb_build_object(
                                'id', j.id,
                                'attempts', j.attempts,
                                'max_attempts', j.max_attempts,
                                'fencing_token', j.fencing_token,
                                'lease_owner', j.lease_owner
                            ))::text
                            FROM public.claim_merchant_sync_job(
                                ${sqlLiteral(params.p_provider)},
                                ${sqlLiteral(params.p_job_type)},
                                ${sqlLiteral(params.p_lease_owner)},
                                ${params.p_lease_seconds}
                            ) AS j),
                            '[]'
                        );
                    `);
                    return { data: rows, error: null };
                },
                async renewLease(params) {
                    const renewed = runPgJsonQuery<boolean>(`
                        SELECT '${RESULT_PREFIX}' || to_jsonb(
                            public.renew_merchant_sync_lease(
                                ${sqlLiteral(params.p_job_id)}::uuid,
                                ${sqlLiteral(params.p_lease_owner)},
                                ${params.p_fencing_token}::bigint,
                                ${params.p_lease_seconds}
                            )
                        )::text;
                    `);
                    return { data: renewed, error: null };
                },
                async listLocalProducts() {
                    const rows = runPgJsonQuery<Array<{ id: number; nome: string }>>(`
                        SELECT '${RESULT_PREFIX}' || COALESCE(
                            (SELECT jsonb_agg(jsonb_build_object('id', id, 'nome', nome))::text
                             FROM public.produtos
                             WHERE id = ${PROD_ID}),
                            '[]'
                        );
                    `);
                    return { data: rows, error: null };
                },
                async commitSyncResult(params) {
                    const res = runPgJsonQuery<{
                        committed?: boolean;
                        cancelled?: boolean;
                        reason?: string;
                        final_status?: 'succeeded' | 'partial';
                        statuses_upserted?: number;
                        issues_upserted?: number;
                        issues_resolved?: number;
                        ignored_preserved?: number;
                        reconciliation_scopes_applied?: number;
                        fencing_token?: number;
                    }>(`
                        SELECT '${RESULT_PREFIX}' || public.commit_merchant_readonly_sync_result(
                            ${sqlLiteral(params.p_job_id)}::uuid,
                            ${sqlLiteral(params.p_lease_owner)},
                            ${params.p_fencing_token}::bigint,
                            ${sqlLiteral(params.p_account_id)},
                            ${sqlJsonb(params.p_statuses)},
                            ${sqlJsonb(params.p_issues)},
                            ${sqlJsonb(params.p_reconciliation_scopes)},
                            ${sqlJsonb(params.p_result_summary)},
                            ${sqlLiteral(params.p_final_status ?? 'succeeded')}
                        )::text;
                    `);
                    return { data: res, error: null };
                },
                async failJob(params) {
                    const res = runPgJsonQuery<{ updated?: boolean; reason?: string; next_status?: string }>(`
                        SELECT '${RESULT_PREFIX}' || public.fail_merchant_sync_job(
                            ${sqlLiteral(params.p_job_id)}::uuid,
                            ${sqlLiteral(params.p_lease_owner)},
                            ${params.p_fencing_token}::bigint,
                            ${sqlLiteral(params.p_error_message)},
                            ${params.p_terminal ? 'true' : 'false'}
                        )::text;
                    `);
                    return { data: res, error: null };
                },
                async insertAuditLog(entry) {
                    runPgSql(`
                        INSERT INTO public.audit_logs (
                            actor, action, entity_type, entity_id, before_state, after_state, metadata
                        ) VALUES (
                            ${sqlLiteral(entry.actor)},
                            ${sqlLiteral(entry.action)},
                            ${sqlLiteral(entry.entity_type)},
                            ${entry.entity_id ? sqlLiteral(entry.entity_id) : 'NULL'},
                            ${entry.before_state === null ? 'NULL' : sqlJsonb(entry.before_state)},
                            ${entry.after_state === null ? 'NULL' : sqlJsonb(entry.after_state)},
                            ${sqlJsonb(entry.metadata)}
                        );
                    `);
                    return { error: null };
                },
            };

            // Execute REAL executeMerchantReadOnlySync with Google approving ONLY BR in FREE_LISTINGS (0 issues)
            const syncResult = await executeMerchantReadOnlySync(
                realPgAdapter,
                {
                    actor: 'qa-agent4',
                    trigger: 'admin_manual',
                    bucketKey: `pg4-e2e-${Date.now()}`,
                    leaseOwner: 'worker-pg4-e2e',
                },
                {
                    isFeatureEnabled: () => true,
                    writeLocked: true,
                    getAuthStatus: () => ({
                        configured: true,
                        source: 'json' as const,
                        maskedClientEmail: 'qa***@project.iam.gserviceaccount.com',
                        projectId: 'gringa-style',
                        missingVars: [],
                        error: null,
                    }),
                    getAccessToken: async () => 'qa-dummy-oauth-token',
                    listDataSources: async () => [],
                    fetchProducts: async () => ({
                        products: [
                            {
                                name: `accounts/${CURRENT_ACCT}/products/online~pt~BR~${PROD_ID}`,
                                offerId: String(PROD_ID),
                                productStatus: {
                                    destinationStatuses: [
                                        {
                                            reportingContext: 'FREE_LISTINGS',
                                            approvedCountries: ['BR'],
                                        },
                                    ],
                                    // ProtoJSON: 0 issues omitted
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

            assert.equal(syncResult.status, 'succeeded');
            assert.equal(syncResult.countryReconciliationApplied, true);
            assert.equal(syncResult.reconciliationApplied, true);
            assert.equal(syncResult.reconciliationScopesCount, 1);
            assert.equal(syncResult.issuesResolved, 1);
            assert.ok(syncResult.ignoredPreserved >= 1);

            // Assert exact persisted statuses in PostgreSQL
            const statuses = runPgJsonQuery<Record<string, { status: string; country: string | null; resolved_at: string | null }>>(`
                SELECT '${RESULT_PREFIX}' || jsonb_object_agg(
                    issue_key,
                    jsonb_build_object('status', status, 'country', country, 'resolved_at', resolved_at)
                )::text
                FROM public.merchant_issues
                WHERE produto_id = ${PROD_ID};
            `);

            assert.equal(statuses[KEY_OPEN_BR_FREE]?.status, 'resolved', 'Open BR FREE_LISTINGS da conta atual DEVE ser resolvida');
            assert.ok(statuses[KEY_OPEN_BR_FREE]?.resolved_at, 'resolved_at deve ser preenchido para BR FREE_LISTINGS');
            assert.equal(statuses[KEY_OPEN_US_FREE]?.status, 'open', 'US nao observado DEVE permanecer open');
            assert.equal(statuses[KEY_OPEN_NULL_FREE]?.status, 'open', 'Legacy NULL country DEVE permanecer open');
            assert.equal(statuses[KEY_OPEN_BR_ADS]?.status, 'open', 'SHOPPING_ADS nao observado DEVE permanecer open');
            assert.equal(statuses[KEY_OTHER_ACCT_BR]?.status, 'open', 'Issue de outra conta DEVE permanecer open');
            assert.equal(statuses[KEY_IGNORED_BR_FREE]?.status, 'ignored', 'Issue BR ignorada DEVE permanecer ignored');
        } finally {
            const jobFilter =
                createdJobIds.length > 0
                    ? `DELETE FROM public.audit_logs WHERE entity_id IN (${createdJobIds.map(sqlLiteral).join(',')});
                       DELETE FROM public.merchant_sync_jobs WHERE id IN (${createdJobIds.map((id) => `${sqlLiteral(id)}::uuid`).join(',')});`
                    : '';
            runPgSql(`
                ${jobFilter}
                DELETE FROM public.audit_logs WHERE actor = 'qa-agent4';
                DELETE FROM public.merchant_issues WHERE produto_id = ${PROD_ID};
                DELETE FROM public.merchant_product_status WHERE produto_id = ${PROD_ID};
                DELETE FROM public.produtos WHERE id = ${PROD_ID};

                UPDATE public.merchant_integrations
                SET
                    enabled = ${savedIntegration.enabled ? 'true' : 'false'},
                    sync_mode = ${sqlLiteral(savedIntegration.sync_mode)},
                    merchant_account_id = ${savedIntegration.merchant_account_id ? sqlLiteral(savedIntegration.merchant_account_id) : 'NULL'},
                    last_synced_account_id = ${savedIntegration.last_synced_account_id ? sqlLiteral(savedIntegration.last_synced_account_id) : 'NULL'},
                    last_fencing_token = ${savedIntegration.last_fencing_token},
                    last_complete_sync_at = ${savedIntegration.last_complete_sync_at ? `${sqlLiteral(savedIntegration.last_complete_sync_at)}::timestamptz` : 'NULL'},
                    last_sync_status = ${savedIntegration.last_sync_status ? sqlLiteral(savedIntegration.last_sync_status) : 'NULL'},
                    config = ${sqlJsonb(savedIntegration.config ?? {})}
                WHERE provider = 'google_merchant';
            `);
        }
    });
});

test('A04 PG-5: account isolation (account B cannot resolve account A issues; mismatched payload.account_id rejected)', () => {
    assertPgReady();

    const result = runIsolatedPgJson<{
        mismatched_job_rejected: boolean;
        mismatched_scope_commit: { committed: boolean; reason: string };
        account_b_commit: { committed: boolean; issues_resolved: number };
        account_a_issue_status: string;
    }>(`
        ${SETUP_INTEGRATION_AND_PRODUCTS}

        CREATE TEMP TABLE _res (payload jsonb);

        DO $$
        DECLARE
            v_mismatch_rejected BOOLEAN := false;
            v_job_b public.merchant_sync_jobs%ROWTYPE;
            v_bad_commit JSONB;
            v_good_commit JSONB;
            v_a_status TEXT;
        BEGIN
            -- Seed open issue for Account A (111111111)
            INSERT INTO public.merchant_issues (
                produto_id, scope_key, account_id, reporting_context, issue_key,
                source, code, severity, title, status, fencing_token
            ) VALUES (
                99101, '99101', '111111111', 'FREE_LISTINGS', '111111111::99101::free_listings::general::acct_a_issue',
                'google_merchant_api', 'acct_a_issue', 'error', 'Account A issue', 'open', 0
            );

            -- Attempt to enqueue job with mismatched account_id (222222222 while integration is 111111111) -> MUST fail trigger
            BEGIN
                INSERT INTO public.merchant_sync_jobs (provider, job_type, idempotency_key, status, payload)
                VALUES ('google_merchant', 'readonly_pull', 'pg-test-5-bad-acct', 'queued', '{"account_id":"222222222"}'::jsonb);
            EXCEPTION
                WHEN invalid_parameter_value THEN
                    v_mismatch_rejected := true;
            END;

            -- Switch configured integration to Account B (222222222) cleanly
            UPDATE public.merchant_integrations
            SET merchant_account_id = '222222222', last_synced_account_id = NULL
            WHERE provider = 'google_merchant';

            INSERT INTO public.merchant_sync_jobs (provider, job_type, idempotency_key, status, payload)
            VALUES ('google_merchant', 'readonly_pull', 'pg-test-5-acct-b', 'queued', '{"account_id":"222222222"}'::jsonb);

            SELECT * INTO v_job_b FROM public.claim_merchant_sync_job('google_merchant', 'readonly_pull', 'worker-pg-5', 120);

            -- Trying to pass Account A scope inside Account B commit MUST be rejected
            v_bad_commit := public.commit_merchant_readonly_sync_result(
                v_job_b.id, 'worker-pg-5', v_job_b.fencing_token, '222222222',
                '[]'::jsonb,
                '[]'::jsonb,
                '[{"account_id":"111111111","produto_id":99101,"scope_key":"99101","reporting_context":"FREE_LISTINGS"}]'::jsonb,
                '{}'::jsonb,
                'succeeded'
            );

            -- Valid Account B commit with Account B scope MUST succeed and NEVER resolve Account A issue
            v_good_commit := public.commit_merchant_readonly_sync_result(
                v_job_b.id, 'worker-pg-5', v_job_b.fencing_token, '222222222',
                '[]'::jsonb,
                '[]'::jsonb,
                '[{"account_id":"222222222","produto_id":99101,"scope_key":"99101","reporting_context":"FREE_LISTINGS"}]'::jsonb,
                '{}'::jsonb,
                'succeeded'
            );

            SELECT status INTO v_a_status FROM public.merchant_issues
            WHERE issue_key = '111111111::99101::free_listings::general::acct_a_issue';

            INSERT INTO _res VALUES (jsonb_build_object(
                'mismatched_job_rejected', v_mismatch_rejected,
                'mismatched_scope_commit', v_bad_commit,
                'account_b_commit', v_good_commit,
                'account_a_issue_status', v_a_status
            ));
        END $$;

        SELECT '${RESULT_PREFIX}' || payload::text FROM _res;
    `);

    assert.equal(result.mismatched_job_rejected, true);
    assert.equal(result.mismatched_scope_commit.committed, false);
    assert.equal(result.mismatched_scope_commit.reason, 'ACCOUNT_ID_MISMATCH_SCOPE_PAYLOAD');
    assert.equal(result.account_b_commit.committed, true);
    assert.equal(result.account_b_commit.issues_resolved, 0);
    assert.equal(result.account_a_issue_status, 'open');
});

test('A04 PG-6: lease expiration recovery & monotonic fencing tokens (stale fencing token rejected)', () => {
    assertPgReady();

    const result = runIsolatedPgJson<{
        token1: number;
        token2: number;
        recovered_status: string;
        stale_commit: { committed: boolean; reason: string };
        fresh_commit: { committed: boolean; fencing_token: number };
    }>(`
        ${SETUP_INTEGRATION_AND_PRODUCTS}

        CREATE TEMP TABLE _res (payload jsonb);

        DO $$
        DECLARE
            v_job1 public.merchant_sync_jobs%ROWTYPE;
            v_job2 public.merchant_sync_jobs%ROWTYPE;
            v_recovered_status TEXT;
            v_stale_commit JSONB;
            v_fresh_commit JSONB;
        BEGIN
            INSERT INTO public.merchant_sync_jobs (provider, job_type, idempotency_key, status, payload, max_attempts)
            VALUES ('google_merchant', 'readonly_pull', 'pg-test-6-job', 'queued', '{"account_id":"111111111"}'::jsonb, 3);

            -- Worker 1 claims job -> gets token1
            SELECT * INTO v_job1 FROM public.claim_merchant_sync_job('google_merchant', 'readonly_pull', 'worker-1', 120);

            -- Simulate Worker 1 stalling past lease expiration
            UPDATE public.merchant_sync_jobs
            SET lease_expires_at = clock_timestamp() - interval '10 seconds'
            WHERE id = v_job1.id;

            -- Worker 2 invokes claim -> recovers expired job back to queued (with backoff)
            PERFORM * FROM public.claim_merchant_sync_job('google_merchant', 'readonly_pull', 'worker-2', 120);
            SELECT status INTO v_recovered_status FROM public.merchant_sync_jobs WHERE id = v_job1.id;

            -- Advance next_run_at so Worker 2 can immediately reclaim it with a new strictly higher fencing token
            UPDATE public.merchant_sync_jobs
            SET next_run_at = clock_timestamp() - interval '1 second'
            WHERE id = v_job1.id;

            SELECT * INTO v_job2 FROM public.claim_merchant_sync_job('google_merchant', 'readonly_pull', 'worker-2', 120);

            -- Worker 1 wakes up and tries to commit with stale token1 -> MUST be rejected
            v_stale_commit := public.commit_merchant_readonly_sync_result(
                v_job1.id, 'worker-1', v_job1.fencing_token, '111111111',
                '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '{}'::jsonb, 'succeeded'
            );

            -- Worker 2 commits with token2 -> MUST succeed
            v_fresh_commit := public.commit_merchant_readonly_sync_result(
                v_job2.id, 'worker-2', v_job2.fencing_token, '111111111',
                '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '{}'::jsonb, 'succeeded'
            );

            INSERT INTO _res VALUES (jsonb_build_object(
                'token1', v_job1.fencing_token,
                'token2', v_job2.fencing_token,
                'recovered_status', v_recovered_status,
                'stale_commit', v_stale_commit,
                'fresh_commit', v_fresh_commit
            ));
        END $$;

        SELECT '${RESULT_PREFIX}' || payload::text FROM _res;
    `);

    assert.equal(result.recovered_status, 'queued');
    assert.ok(result.token2 > result.token1, `Expected monotonic fencing token: ${result.token2} > ${result.token1}`);
    assert.equal(result.stale_commit.committed, false);
    assert.equal(result.stale_commit.reason, 'FENCING_TOKEN_OR_LEASE_LOST');
    assert.equal(result.fresh_commit.committed, true);
    assert.equal(result.fresh_commit.fencing_token, result.token2);
});

test('A04 PG-7: concurrency lock (idx_merchant_sync_jobs_active_lock prevents duplicate running jobs)', () => {
    assertPgReady();

    const result = runIsolatedPgJson<{
        duplicate_running_blocked: boolean;
        second_claim_returned_null: boolean;
    }>(`
        ${SETUP_INTEGRATION_AND_PRODUCTS}

        CREATE TEMP TABLE _res (payload jsonb);

        DO $$
        DECLARE
            v_job1 public.merchant_sync_jobs%ROWTYPE;
            v_job2 public.merchant_sync_jobs%ROWTYPE;
            v_dup_blocked BOOLEAN := false;
        BEGIN
            INSERT INTO public.merchant_sync_jobs (provider, job_type, idempotency_key, status, payload)
            VALUES
                ('google_merchant', 'readonly_pull', 'pg-test-7-job-1', 'queued', '{"account_id":"111111111"}'::jsonb),
                ('google_merchant', 'readonly_pull', 'pg-test-7-job-2', 'queued', '{"account_id":"111111111"}'::jsonb);

            SELECT * INTO v_job1 FROM public.claim_merchant_sync_job('google_merchant', 'readonly_pull', 'worker-a', 120);

            -- Second concurrent claim while first is active MUST return no rows
            SELECT * INTO v_job2 FROM public.claim_merchant_sync_job('google_merchant', 'readonly_pull', 'worker-b', 120);

            -- Direct attempt to force a second running job MUST violate idx_merchant_sync_jobs_active_lock
            BEGIN
                INSERT INTO public.merchant_sync_jobs (provider, job_type, idempotency_key, status, payload)
                VALUES ('google_merchant', 'readonly_pull', 'pg-test-7-job-dup', 'running', '{"account_id":"111111111"}'::jsonb);
            EXCEPTION
                WHEN unique_violation THEN
                    v_dup_blocked := true;
            END;

            INSERT INTO _res VALUES (jsonb_build_object(
                'duplicate_running_blocked', v_dup_blocked,
                'second_claim_returned_null', (v_job2.id IS NULL)
            ));
        END $$;

        SELECT '${RESULT_PREFIX}' || payload::text FROM _res;
    `);

    assert.equal(result.second_claim_returned_null, true);
    assert.equal(result.duplicate_running_blocked, true);
});

test('A04 PG-8: partial sync preserves unobserved issues, idempotent re-sync does not duplicate, empty response is safe', () => {
    assertPgReady();

    const result = runIsolatedPgJson<{
        partial_status: string;
        complete_sync_still_null: boolean;
        issue_count_after_resync: number;
        issue_status_after_empty_partial: string;
        empty_commit_resolved: number;
    }>(`
        ${SETUP_INTEGRATION_AND_PRODUCTS}

        CREATE TEMP TABLE _res (payload jsonb);

        DO $$
        DECLARE
            v_job1 public.merchant_sync_jobs%ROWTYPE;
            v_job2 public.merchant_sync_jobs%ROWTYPE;
            v_job3 public.merchant_sync_jobs%ROWTYPE;
            v_empty_commit JSONB;
            v_int public.merchant_integrations%ROWTYPE;
            v_count INTEGER;
            v_status TEXT;
        BEGIN
            -- Sync 1 (partial): inserts one issue with empty reconciliation scopes
            INSERT INTO public.merchant_sync_jobs (provider, job_type, idempotency_key, status, payload)
            VALUES ('google_merchant', 'readonly_pull', 'pg-test-8-job-1', 'queued', '{"account_id":"111111111"}'::jsonb);

            SELECT * INTO v_job1 FROM public.claim_merchant_sync_job('google_merchant', 'readonly_pull', 'worker-8', 120);
            PERFORM public.commit_merchant_readonly_sync_result(
                v_job1.id, 'worker-8', v_job1.fencing_token, '111111111',
                '[]'::jsonb,
                '[{"produto_id":99102,"scope_key":"99102","account_id":"111111111","reporting_context":"FREE_LISTINGS","issue_key":"111111111::99102::free_listings::general::idem_issue","source":"google_merchant_api","code":"idem_issue","severity":"warning","title":"Idempotent issue"}]'::jsonb,
                '[]'::jsonb,
                '{"partial":true}'::jsonb,
                'partial'
            );

            SELECT * INTO v_int FROM public.merchant_integrations WHERE provider = 'google_merchant';

            -- Sync 2 (idempotent re-sync of the exact same issue_key): must update in place without duplicating
            INSERT INTO public.merchant_sync_jobs (provider, job_type, idempotency_key, status, payload)
            VALUES ('google_merchant', 'readonly_pull', 'pg-test-8-job-2', 'queued', '{"account_id":"111111111"}'::jsonb);

            SELECT * INTO v_job2 FROM public.claim_merchant_sync_job('google_merchant', 'readonly_pull', 'worker-8', 120);
            PERFORM public.commit_merchant_readonly_sync_result(
                v_job2.id, 'worker-8', v_job2.fencing_token, '111111111',
                '[]'::jsonb,
                '[{"produto_id":99102,"scope_key":"99102","account_id":"111111111","reporting_context":"FREE_LISTINGS","issue_key":"111111111::99102::free_listings::general::idem_issue","source":"google_merchant_api","code":"idem_issue","severity":"warning","title":"Idempotent issue updated"}]'::jsonb,
                '[]'::jsonb,
                '{}'::jsonb,
                'partial'
            );

            SELECT count(*)::integer INTO v_count
            FROM public.merchant_issues
            WHERE issue_key = '111111111::99102::free_listings::general::idem_issue';

            -- Sync 3 (empty Google response with missing local products): commits safely with 0 resolved, keeping issue open
            INSERT INTO public.merchant_sync_jobs (provider, job_type, idempotency_key, status, payload)
            VALUES ('google_merchant', 'readonly_pull', 'pg-test-8-job-3', 'queued', '{"account_id":"111111111"}'::jsonb);

            SELECT * INTO v_job3 FROM public.claim_merchant_sync_job('google_merchant', 'readonly_pull', 'worker-8', 120);
            v_empty_commit := public.commit_merchant_readonly_sync_result(
                v_job3.id, 'worker-8', v_job3.fencing_token, '111111111',
                '[]'::jsonb,
                '[]'::jsonb,
                '[]'::jsonb,
                '{"emptyResponse":true}'::jsonb,
                'partial'
            );

            SELECT status INTO v_status
            FROM public.merchant_issues
            WHERE issue_key = '111111111::99102::free_listings::general::idem_issue';

            INSERT INTO _res VALUES (jsonb_build_object(
                'partial_status', v_int.last_sync_status,
                'complete_sync_still_null', (v_int.last_complete_sync_at IS NULL),
                'issue_count_after_resync', v_count,
                'issue_status_after_empty_partial', v_status,
                'empty_commit_resolved', (v_empty_commit->>'issues_resolved')::integer
            ));
        END $$;

        SELECT '${RESULT_PREFIX}' || payload::text FROM _res;
    `);

    assert.equal(result.partial_status, 'partial');
    assert.equal(result.complete_sync_still_null, true);
    assert.equal(result.issue_count_after_resync, 1);
    assert.equal(result.issue_status_after_empty_partial, 'open');
    assert.equal(result.empty_commit_resolved, 0);
});
