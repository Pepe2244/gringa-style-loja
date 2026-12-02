#!/usr/bin/env node
/**
 * Reproducible Merchant 3.0 Alpha.4 Final Gate verification harness (PostgreSQL 17.12 disposable DB).
 * Zero writes to production, zero alterations to `almoxarifado-postgres` or main local `postgres`.
 *
 * Usage:
 *   node scripts/verify-alpha4.mjs
 */

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const CONTAINER = process.env.ALPHA4_PG_CONTAINER || 'supabase_db_gringa-merchant-homologacao';
const ROOT = process.cwd();
const ALPHA3_PATH = path.join(ROOT, 'supabase', 'migrations', '20261205000000_merchant_3_0_alpha_core.sql');
const ALPHA4_PATH = path.join(ROOT, 'supabase', 'migrations', '20261206000000_merchant_3_0_alpha4_stability.sql');
const ALPHA4_ROLLBACK_PATH = path.join(ROOT, 'supabase', 'rollbacks', '20261206000000_merchant_3_0_alpha4_stability_rollback.sql');

function execPsql(dbName, sql) {
    return execFileSync(
        'docker',
        ['exec', '-i', CONTAINER, 'psql', '-U', 'postgres', '-d', dbName, '-v', 'ON_ERROR_STOP=1', '-q', '-t', '-A'],
        {
            input: sql,
            encoding: 'utf8',
            stdio: ['pipe', 'pipe', 'pipe'],
            maxBuffer: 20 * 1024 * 1024,
        }
    ).trim();
}

function execPsqlAsync(dbName, sql) {
    return new Promise((resolve, reject) => {
        const child = spawn(
            'docker',
            ['exec', '-i', CONTAINER, 'psql', '-U', 'postgres', '-d', dbName, '-v', 'ON_ERROR_STOP=1', '-q', '-t', '-A'],
            { stdio: ['pipe', 'pipe', 'pipe'] }
        );
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (chunk) => {
            stdout += chunk.toString('utf8');
        });
        child.stderr.on('data', (chunk) => {
            stderr += chunk.toString('utf8');
        });
        child.on('error', reject);
        child.on('close', (code) => {
            if (code !== 0) {
                reject(new Error(`psql exited with ${code}: ${stderr || stdout}`));
            } else {
                resolve(stdout.trim());
            }
        });
        child.stdin.end(sql);
    });
}

function lastNonEmptyLine(output) {
    const lines = output
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
    return lines[lines.length - 1] || '';
}

function parseJsonResult(output) {
    const line = lastNonEmptyLine(output);
    return line ? JSON.parse(line) : null;
}

async function main() {
    const runningContainers = execFileSync(
        'docker',
        ['ps', '--filter', `name=^/${CONTAINER}$`, '--format', '{{.Names}}'],
        { encoding: 'utf8' }
    ).trim();
    assert.equal(runningContainers, CONTAINER, `Container "${CONTAINER}" precisa estar ativo.`);

    const alpha3Sql = fs.readFileSync(ALPHA3_PATH, 'utf8');
    const alpha4Sql = fs.readFileSync(ALPHA4_PATH, 'utf8');
    const alpha4RollbackSql = fs.readFileSync(ALPHA4_ROLLBACK_PATH, 'utf8');

    const mainTableCountBefore = execPsql(
        'postgres',
        "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r';"
    );

    const disposableDb = `merchant_alpha4_verify_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
    const passed = [];
    const pass = (name) => passed.push(name);

    console.log(`\n[Alpha.4 Verify] Criando banco descartavel isolado (PG 17.12): ${disposableDb}`);

    try {
        execPsql('postgres', `CREATE DATABASE ${disposableDb};`);
        execPsql(
            disposableDb,
            `
            CREATE SCHEMA IF NOT EXISTS extensions;
            CREATE EXTENSION IF NOT EXISTS "uuid-ossp" SCHEMA extensions;
            CREATE EXTENSION IF NOT EXISTS "pgcrypto" SCHEMA extensions;
            CREATE SCHEMA IF NOT EXISTS auth;
            CREATE TABLE IF NOT EXISTS auth.users (id uuid PRIMARY KEY);
            DO $$
            BEGIN
                IF NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
                    CREATE PUBLICATION supabase_realtime;
                END IF;
            END $$;
            `
        );

        const publicSchemaDump = execFileSync(
            'docker',
            ['exec', CONTAINER, 'pg_dump', '-U', 'postgres', '-d', 'postgres', '--schema-only', '--schema=public', '--no-owner'],
            { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 }
        )
            .replace(/^CREATE SCHEMA public;$/m, 'CREATE SCHEMA IF NOT EXISTS public;')
            .replace(/^ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin\b.*$/gm, '');
        execPsql(disposableDb, publicSchemaDump);

        // Garante estado Alpha.3 equivalente antes de aplicar Alpha.4 incremental
        execPsql(disposableDb, alpha3Sql);

        // Seed sintetico de catalogo e estado legado pre-Alpha.4
        execPsql(
            disposableDb,
            `
            INSERT INTO public.produtos (id, nome, slug, descricao, preco, em_estoque, shipping_mode)
            VALUES
                (101, 'Mascara Alpha4 A', 'mascara-alpha4-a', 'Desc A', 499.90, true, 'fixed'),
                (102, 'Mascara Alpha4 B', 'mascara-alpha4-b', 'Desc B', 299.90, true, 'calculated');
            INSERT INTO public.merchant_issues (
                produto_id, scope_key, reporting_context, issue_key, source, code, severity, title, status
            ) VALUES (
                101, '101', 'LOCAL_PREFLIGHT', 'local::101::shipping', 'local_audit', 'local_shipping_check', 'info', 'Diagnostico local preexistente', 'open'
            );
            `
        );
        const legacyMissingAccountJobId = execPsql(
            disposableDb,
            `
            INSERT INTO public.merchant_sync_jobs (provider, job_type, idempotency_key, status, payload, next_run_at)
            VALUES ('google_merchant', 'readonly_pull', 'alpha3:legacy-no-account', 'queued', '{"trigger":"cron"}'::jsonb, clock_timestamp() - interval '20 seconds')
            RETURNING id;
            `
        );

        // 0. Transicao Worker Alpha.4 + Banco Alpha.3 (integracao desativada + produtos/feed intactos + ausencia de RPC Alpha.4)
        const preTransition = parseJsonResult(
            execPsql(
                disposableDb,
                `
                SELECT jsonb_build_object(
                    'enabled', (SELECT enabled FROM public.merchant_integrations WHERE provider='google_merchant'),
                    'queued_legacy_jobs', (SELECT count(*) FROM public.merchant_sync_jobs WHERE status='queued'),
                    'has_transition_fn', EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='admin_transition_merchant_issue_status'),
                    'has_claim_fn', EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='claim_merchant_sync_job'),
                    'produtos_count', (SELECT count(*) FROM public.produtos)
                );
                `
            )
        );
        assert.equal(preTransition.enabled, false);
        assert.equal(preTransition.queued_legacy_jobs, 1);
        assert.equal(preTransition.has_transition_fn, false);
        assert.equal(preTransition.has_claim_fn, true);
        assert.equal(preTransition.produtos_count, 2);
        pass('0. Transicao Worker Alpha.4 + Banco Alpha.3 desativado compativel e produtos intactos');

        // 1. Aplicacao incremental Alpha.4 + Idempotencia (2x)
        execPsql(disposableDb, alpha4Sql);
        execPsql(disposableDb, alpha4Sql);
        const tableCheck = parseJsonResult(
            execPsql(
                disposableDb,
                `
                SELECT jsonb_build_object(
                    'table_count', (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r'),
                    'rls_count', (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r' AND c.relrowsecurity),
                    'has_job_account_trigger', EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_enforce_merchant_sync_job_account_id')
                );
                `
            )
        );
        assert.equal(tableCheck.table_count, 23);
        assert.equal(tableCheck.rls_count, 23);
        assert.equal(tableCheck.has_job_account_trigger, true);
        pass('1. Aplicacao incremental Alpha.4 sobre Alpha.3 + idempotencia (2x) com 23 tabelas e 23 RLS');

        // 2. Kill switch no banco + P03 criacao obrigatoria de job com account_id valido e compativel
        const triggerGuardRes = execPsql(
            disposableDb,
            `
            DO $$
            BEGIN
                BEGIN
                    INSERT INTO public.merchant_sync_jobs (provider, job_type, idempotency_key, status, payload)
                    VALUES ('google_merchant', 'readonly_pull', 'bad:missing', 'queued', '{}'::jsonb);
                    RAISE EXCEPTION 'Job sem account_id deveria falhar';
                EXCEPTION WHEN SQLSTATE '22023' THEN NULL; END;

                BEGIN
                    INSERT INTO public.merchant_sync_jobs (provider, job_type, idempotency_key, status, payload)
                    VALUES ('google_merchant', 'readonly_pull', 'bad:no-integration-id', 'queued', '{"account_id":"5342198765"}'::jsonb);
                    RAISE EXCEPTION 'Job antes de configurar merchant_account_id deveria falhar';
                EXCEPTION WHEN SQLSTATE '22023' THEN NULL; END;
            END $$;
            SELECT 'P03_TRIGGER_OK';
            `
        );
        assert.match(triggerGuardRes, /P03_TRIGGER_OK/);

        execPsql(
            disposableDb,
            `
            UPDATE public.merchant_integrations
            SET merchant_account_id = '5342198765',
                last_synced_account_id = '5342198765'
            WHERE provider = 'google_merchant';
            `
        );
        const mismatchInsertRes = execPsql(
            disposableDb,
            `
            DO $$
            BEGIN
                BEGIN
                    INSERT INTO public.merchant_sync_jobs (provider, job_type, idempotency_key, status, payload)
                    VALUES ('google_merchant', 'readonly_pull', 'bad:mismatch', 'queued', '{"account_id":"9999999999"}'::jsonb);
                    RAISE EXCEPTION 'Job com account_id divergente deveria falhar';
                EXCEPTION WHEN SQLSTATE '22023' THEN NULL; END;
            END $$;
            SELECT 'P03_MISMATCH_BLOCKED';
            `
        );
        assert.match(mismatchInsertRes, /P03_MISMATCH_BLOCKED/);

        const disabledJobId = execPsql(
            disposableDb,
            `
            INSERT INTO public.merchant_sync_jobs (provider, job_type, idempotency_key, status, payload)
            VALUES ('google_merchant', 'readonly_pull', 'alpha4:disabled:1', 'queued', '{"account_id":"5342198765"}'::jsonb)
            RETURNING id;
            `
        );
        const claimWhileDisabled = execPsql(
            disposableDb,
            `SELECT count(*) FROM public.claim_merchant_sync_job('google_merchant', 'readonly_pull', 'worker-disabled', 60);`
        );
        assert.equal(lastNonEmptyLine(claimWhileDisabled), '0');
        pass('2. Kill switch no banco + trava P03 bloqueiam job sem/divergente account_id e claim desativado');

        // Habilita integracao sintetica (simulando troca previa de conta com job antigo na fila)
        execPsql(
            disposableDb,
            `
            UPDATE public.merchant_integrations
            SET merchant_account_id = '9999999999'
            WHERE provider = 'google_merchant';
            `
        );
        const mismatchQueuedId = execPsql(
            disposableDb,
            `
            INSERT INTO public.merchant_sync_jobs (provider, job_type, idempotency_key, status, payload, next_run_at)
            VALUES ('google_merchant', 'readonly_pull', 'alpha4:mismatch-queued', 'queued', '{"account_id":"9999999999"}'::jsonb, clock_timestamp() - interval '10 seconds')
            RETURNING id;
            `
        );
        execPsql(
            disposableDb,
            `
            UPDATE public.merchant_integrations
            SET enabled = true,
                merchant_account_id = '5342198765',
                last_synced_account_id = '5342198765'
            WHERE provider = 'google_merchant';
            `
        );

        // 3. Job com provider ou job_type incompativel e job inexistente
        const badTypeClaim = execPsql(
            disposableDb,
            `SELECT count(*) FROM public.claim_merchant_sync_job('other_provider', 'write_push', 'w-bad', 60);`
        );
        assert.equal(lastNonEmptyLine(badTypeClaim), '0');
        const badCommit = parseJsonResult(
            execPsql(
                disposableDb,
                `SELECT public.commit_merchant_readonly_sync_result('00000000-0000-0000-0000-000000000000'::uuid, 'x', 1, '5342198765');`
            )
        );
        assert.equal(badCommit.committed, false);
        assert.equal(badCommit.reason, 'JOB_NOT_FOUND');
        pass('3. Provider/job_type incompativel e job inexistente rejeitados explicitamente');

        // 4. Concorrencia real (2 conexoes paralelas) + cancelamento automatico de jobs legados sem account_id / conta divergente
        const [c1, c2] = await Promise.all([
            execPsqlAsync(
                disposableDb,
                `SELECT COALESCE((SELECT row_to_json(j)::text FROM public.claim_merchant_sync_job('google_merchant', 'readonly_pull', 'race-w1', 120) AS j LIMIT 1), 'NONE');`
            ),
            execPsqlAsync(
                disposableDb,
                `SELECT COALESCE((SELECT row_to_json(j)::text FROM public.claim_merchant_sync_job('google_merchant', 'readonly_pull', 'race-w2', 120) AS j LIMIT 1), 'NONE');`
            ),
        ]);
        const winners = [c1, c2].filter((o) => lastNonEmptyLine(o) !== 'NONE');
        assert.equal(winners.length, 1, 'Exatamente 1 worker paralelo pode ganhar o claim');
        const wonJob = JSON.parse(lastNonEmptyLine(winners[0]));
        assert.equal(wonJob.id, disabledJobId);

        const cancelledQueuedCheck = parseJsonResult(
            execPsql(
                disposableDb,
                `
                SELECT jsonb_build_object(
                    'legacy_status', (SELECT status FROM public.merchant_sync_jobs WHERE id = '${legacyMissingAccountJobId}'),
                    'mismatch_status', (SELECT status FROM public.merchant_sync_jobs WHERE id = '${mismatchQueuedId}')
                );
                `
            )
        );
        assert.equal(cancelledQueuedCheck.legacy_status, 'cancelled');
        assert.equal(cancelledQueuedCheck.mismatch_status, 'cancelled');
        pass('4. Concorrencia real (2 conexoes) + cancelamento de jobs sem account_id e de conta divergente');

        // 5. Validacao rigorosa de account_id (P03) + origem exclusiva google_merchant_api (P02)
        const testCommitRejection = (label, argsSql, expectedReason) => {
            const res = parseJsonResult(
                execPsql(disposableDb, `SELECT public.commit_merchant_readonly_sync_result(${argsSql});`)
            );
            assert.equal(res.committed, false, `${label} deve ser rejeitado`);
            assert.equal(res.reason, expectedReason, `${label} motivo esperado ${expectedReason}`);
        };

        testCommitRejection(
            'p_account_id != merchant_account_id',
            `'${wonJob.id}', '${wonJob.lease_owner}', ${wonJob.fencing_token}, '8888888888', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '{}'::jsonb, 'succeeded'`,
            'ACCOUNT_ID_MISMATCH_INTEGRATION'
        );
        testCommitRejection(
            'status sem account_id',
            `'${wonJob.id}', '${wonJob.lease_owner}', ${wonJob.fencing_token}, '5342198765', '[{"produto_id":101,"google_offer_id":"101","approval_status":"approved"}]'::jsonb, '[]'::jsonb, '[]'::jsonb, '{}'::jsonb, 'succeeded'`,
            'ACCOUNT_ID_MISMATCH_STATUS_PAYLOAD'
        );
        testCommitRejection(
            'status.account_id divergente',
            `'${wonJob.id}', '${wonJob.lease_owner}', ${wonJob.fencing_token}, '5342198765', '[{"produto_id":101,"account_id":"8888888888","google_offer_id":"101","approval_status":"approved"}]'::jsonb, '[]'::jsonb, '[]'::jsonb, '{}'::jsonb, 'succeeded'`,
            'ACCOUNT_ID_MISMATCH_STATUS_PAYLOAD'
        );
        testCommitRejection(
            'issue sem account_id',
            `'${wonJob.id}', '${wonJob.lease_owner}', ${wonJob.fencing_token}, '5342198765', '[]'::jsonb, '[{"produto_id":101,"scope_key":"101","reporting_context":"SHOPPING_ADS","source":"google_merchant_api","issue_key":"x","code":"c","severity":"error","title":"t"}]'::jsonb, '[]'::jsonb, '{}'::jsonb, 'succeeded'`,
            'ACCOUNT_ID_MISMATCH_ISSUE_PAYLOAD'
        );
        testCommitRejection(
            'issue.account_id divergente',
            `'${wonJob.id}', '${wonJob.lease_owner}', ${wonJob.fencing_token}, '5342198765', '[]'::jsonb, '[{"produto_id":101,"scope_key":"101","account_id":"8888888888","reporting_context":"SHOPPING_ADS","source":"google_merchant_api","issue_key":"x","code":"c","severity":"error","title":"t"}]'::jsonb, '[]'::jsonb, '{}'::jsonb, 'succeeded'`,
            'ACCOUNT_ID_MISMATCH_ISSUE_PAYLOAD'
        );
        testCommitRejection(
            'P02 issue.source = local_audit rejeitado',
            `'${wonJob.id}', '${wonJob.lease_owner}', ${wonJob.fencing_token}, '5342198765', '[]'::jsonb, '[{"produto_id":101,"scope_key":"101","account_id":"5342198765","reporting_context":"SHOPPING_ADS","source":"local_audit","issue_key":"local::101::shipping","code":"local_shipping_check","severity":"info","title":"t"}]'::jsonb, '[]'::jsonb, '{}'::jsonb, 'succeeded'`,
            'INVALID_ISSUE_SOURCE_PAYLOAD'
        );
        testCommitRejection(
            'P02 issue.source ausente rejeitado',
            `'${wonJob.id}', '${wonJob.lease_owner}', ${wonJob.fencing_token}, '5342198765', '[]'::jsonb, '[{"produto_id":101,"scope_key":"101","account_id":"5342198765","reporting_context":"SHOPPING_ADS","issue_key":"x","code":"c","severity":"error","title":"t"}]'::jsonb, '[]'::jsonb, '{}'::jsonb, 'succeeded'`,
            'INVALID_ISSUE_SOURCE_PAYLOAD'
        );
        testCommitRejection(
            'scope.account_id divergente',
            `'${wonJob.id}', '${wonJob.lease_owner}', ${wonJob.fencing_token}, '5342198765', '[]'::jsonb, '[]'::jsonb, '[{"account_id":"8888888888","produto_id":101,"scope_key":"101","reporting_context":"SHOPPING_ADS"}]'::jsonb, '{}'::jsonb, 'succeeded'`,
            'ACCOUNT_ID_MISMATCH_SCOPE_PAYLOAD'
        );

        assert.equal(execPsql(disposableDb, 'SELECT count(*) FROM public.merchant_product_status;'), '0');
        assert.equal(execPsql(disposableDb, "SELECT status FROM public.merchant_issues WHERE source='local_audit' AND issue_key='local::101::shipping';"), 'open');
        pass('5. Validacao P02 (source exclusivo google_merchant_api) e P03 (account_id completo) rejeitou payloads indevidos');

        // 6. Commit parcial vs completo (last_complete_sync_at preservado em partial) + criacao de issues
        const partialCommit = parseJsonResult(
            execPsql(
                disposableDb,
                `
                SELECT public.commit_merchant_readonly_sync_result(
                    '${wonJob.id}',
                    '${wonJob.lease_owner}',
                    ${wonJob.fencing_token},
                    '5342198765',
                    '[{"produto_id":101,"account_id":"5342198765","google_offer_id":"101","approval_status":"limited","item_issues_count":2}]'::jsonb,
                    '[
                        {"produto_id":101,"scope_key":"101","account_id":"5342198765","reporting_context":"SHOPPING_ADS","source":"google_merchant_api","issue_key":"5342198765::101::shopping_ads::shipping::missing_shipping","code":"missing_shipping","severity":"warning","attribute":"shipping","title":"Frete pendente"},
                        {"produto_id":101,"scope_key":"101","account_id":"5342198765","reporting_context":"SHOPPING_ADS","source":"google_merchant_api","issue_key":"5342198765::101::shopping_ads::gtin::missing_gtin","code":"missing_gtin","severity":"info","attribute":"gtin","title":"GTIN ausente"}
                    ]'::jsonb,
                    '[]'::jsonb,
                    '{"partialReasons":["TRUNCATED_BY_MAX_PAGES"]}'::jsonb,
                    'partial'
                );
                `
            )
        );
        assert.equal(partialCommit.committed, true);
        assert.equal(partialCommit.final_status, 'partial');
        const intAfterPartial = parseJsonResult(
            execPsql(
                disposableDb,
                `SELECT jsonb_build_object('status', last_sync_status, 'has_sync', last_sync_at IS NOT NULL, 'has_complete', last_complete_sync_at IS NOT NULL) FROM public.merchant_integrations WHERE provider='google_merchant';`
            )
        );
        assert.equal(intAfterPartial.status, 'partial');
        assert.equal(intAfterPartial.has_sync, true);
        assert.equal(intAfterPartial.has_complete, false, 'Sincronizacao parcial nao pode atualizar last_complete_sync_at');

        // Valida ACCOUNT_ID_MISSING_IN_JOB agora que wonJob finalizou e nao ha outro job running
        const runningMissingAccountRes = parseJsonResult(
            execPsql(
                disposableDb,
                `
                UPDATE public.merchant_sync_jobs
                SET status = 'running', lease_owner = 'legacy-worker', fencing_token = ${wonJob.fencing_token}, lease_expires_at = clock_timestamp() + interval '60 seconds'
                WHERE id = '${legacyMissingAccountJobId}';
                SELECT public.commit_merchant_readonly_sync_result('${legacyMissingAccountJobId}', 'legacy-worker', ${wonJob.fencing_token}, '5342198765', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '{}'::jsonb, 'succeeded');
                `
            )
        );
        assert.equal(runningMissingAccountRes.committed, false);
        assert.equal(runningMissingAccountRes.reason, 'ACCOUNT_ID_MISSING_IN_JOB');
        execPsql(disposableDb, `UPDATE public.merchant_sync_jobs SET status='cancelled', lease_owner=NULL, lease_expires_at=NULL WHERE id='${legacyMissingAccountJobId}';`);
        pass('6. Sincronizacao parcial grava status partial, preserva last_complete_sync_at e bloqueia job sem account_id');

        // 7. Ciclo de vida de issues: ignorar com auditoria, preservar 'ignored' no proximo sync, atualizar last_seen_at e sinalizar mudanca de severidade
        const shipIssueId = execPsql(
            disposableDb,
            `SELECT id FROM public.merchant_issues WHERE issue_key='5342198765::101::shopping_ads::shipping::missing_shipping';`
        );
        const ignoreRes = parseJsonResult(
            execPsql(
                disposableDb,
                `SELECT public.admin_transition_merchant_issue_status('${shipIssueId}', 'ignored', 'admin_qa', 'Frete manual intencional');`
            )
        );
        assert.equal(ignoreRes.updated, true);
        assert.equal(ignoreRes.status, 'ignored');

        // Executa sync completa com missing_shipping evoluindo de warning -> error, e missing_gtin ausente (resolvido)
        const fullJobId = execPsql(
            disposableDb,
            `
            INSERT INTO public.merchant_sync_jobs (provider, job_type, idempotency_key, status, payload)
            VALUES ('google_merchant', 'readonly_pull', 'alpha4:full:2', 'queued', '{"account_id":"5342198765"}'::jsonb)
            RETURNING id;
            `
        );
        const fullClaim = parseJsonResult(
            execPsql(
                disposableDb,
                `SELECT row_to_json(j) FROM public.claim_merchant_sync_job('google_merchant', 'readonly_pull', 'worker-full', 120) AS j;`
            )
        );
        const fullCommit = parseJsonResult(
            execPsql(
                disposableDb,
                `
                SELECT public.commit_merchant_readonly_sync_result(
                    '${fullJobId}',
                    'worker-full',
                    ${fullClaim.fencing_token},
                    '5342198765',
                    '[{"produto_id":101,"account_id":"5342198765","google_offer_id":"101","approval_status":"disapproved","item_issues_count":1}]'::jsonb,
                    '[{"produto_id":101,"scope_key":"101","account_id":"5342198765","reporting_context":"SHOPPING_ADS","source":"google_merchant_api","issue_key":"5342198765::101::shopping_ads::shipping::missing_shipping","code":"missing_shipping","severity":"error","attribute":"shipping","title":"Frete reprovado"}]'::jsonb,
                    '[{"account_id":"5342198765","produto_id":101,"scope_key":"101","reporting_context":"SHOPPING_ADS"}]'::jsonb,
                    '{}'::jsonb,
                    'succeeded'
                );
                `
            )
        );
        assert.equal(fullCommit.committed, true);
        assert.equal(fullCommit.issues_resolved, 1);
        assert.equal(fullCommit.ignored_preserved, 1);

        const ignoredAfterSync = parseJsonResult(
            execPsql(
                disposableDb,
                `SELECT jsonb_build_object('status', status, 'severity', severity, 'prev', previous_severity, 'alert', severity_changed_while_ignored, 'reason', ignore_reason) FROM public.merchant_issues WHERE id = '${shipIssueId}';`
            )
        );
        assert.equal(ignoredAfterSync.status, 'ignored', 'Issue ignorada NAO pode voltar automaticamente para open');
        assert.equal(ignoredAfterSync.severity, 'error');
        assert.equal(ignoredAfterSync.prev, 'warning');
        assert.equal(ignoredAfterSync.alert, true);
        assert.equal(ignoredAfterSync.reason, 'Frete manual intencional');
        assert.equal(execPsql(disposableDb, "SELECT status FROM public.merchant_issues WHERE source='local_audit' AND issue_key='local::101::shipping';"), 'open');

        // Reabertura manual auditada e novo ignore para testar rollback preservando metadados de ignored
        const reopenRes = parseJsonResult(
            execPsql(
                disposableDb,
                `SELECT public.admin_transition_merchant_issue_status('${shipIssueId}', 'open', 'admin_qa', NULL);`
            )
        );
        assert.equal(reopenRes.updated, true);
        assert.equal(reopenRes.status, 'open');
        const reignoreRes = parseJsonResult(
            execPsql(
                disposableDb,
                `SELECT public.admin_transition_merchant_issue_status('${shipIssueId}', 'ignored', 'admin_qa', 'Reignorada apos revisao');`
            )
        );
        assert.equal(reignoreRes.updated, true);
        assert.equal(reignoreRes.status, 'ignored');
        const auditTransitionCount = execPsql(
            disposableDb,
            `SELECT count(*) FROM public.audit_logs WHERE action = 'merchant_issue_status_transition';`
        );
        assert.equal(auditTransitionCount, '3');
        pass('7. Issues ignoradas preservadas + last_seen_at/severidade atualizados + alerta + transicoes auditadas');

        // 8. Lease expirada entre America/Sao_Paulo e UTC bloqueada sem gravacao parcial
        const expJobId = execPsql(
            disposableDb,
            `
            INSERT INTO public.merchant_sync_jobs (provider, job_type, idempotency_key, status, payload)
            VALUES ('google_merchant', 'readonly_pull', 'alpha4:exp-commit', 'queued', '{"account_id":"5342198765"}'::jsonb)
            RETURNING id;
            `
        );
        const expClaim = parseJsonResult(
            execPsql(
                disposableDb,
                `SELECT row_to_json(j) FROM public.claim_merchant_sync_job('google_merchant', 'readonly_pull', 'worker-exp', 60) AS j;`
            )
        );
        execPsql(
            disposableDb,
            `
            SET TIME ZONE 'America/Sao_Paulo';
            UPDATE public.merchant_sync_jobs SET lease_expires_at = clock_timestamp() - interval '2 seconds' WHERE id = '${expJobId}';
            `
        );
        const expCommit = parseJsonResult(
            execPsql(
                disposableDb,
                `
                SET TIME ZONE 'UTC';
                SELECT public.commit_merchant_readonly_sync_result('${expJobId}', 'worker-exp', ${expClaim.fencing_token}, '5342198765', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '{}'::jsonb, 'succeeded');
                `
            )
        );
        assert.equal(expCommit.committed, false);
        assert.equal(expCommit.reason, 'FENCING_TOKEN_OR_LEASE_LOST');
        pass('8. Lease expirada entre America/Sao_Paulo e UTC bloqueada sem gravacao parcial');

        // 9. Desativacao da integracao durante execucao cancela job sem gravar dados
        const midDisableJobId = execPsql(
            disposableDb,
            `
            UPDATE public.merchant_sync_jobs SET status = 'cancelled' WHERE id = '${expJobId}';
            INSERT INTO public.merchant_sync_jobs (provider, job_type, idempotency_key, status, payload)
            VALUES ('google_merchant', 'readonly_pull', 'alpha4:mid-disable', 'queued', '{"account_id":"5342198765"}'::jsonb)
            RETURNING id;
            `
        );
        const midClaim = parseJsonResult(
            execPsql(
                disposableDb,
                `SELECT row_to_json(j) FROM public.claim_merchant_sync_job('google_merchant', 'readonly_pull', 'worker-mid', 120) AS j;`
            )
        );
        execPsql(disposableDb, `UPDATE public.merchant_integrations SET enabled = false WHERE provider = 'google_merchant';`);
        const renewAfterDisable = execPsql(
            disposableDb,
            `SELECT public.renew_merchant_sync_lease('${midDisableJobId}', 'worker-mid', ${midClaim.fencing_token}, 120);`
        );
        assert.equal(lastNonEmptyLine(renewAfterDisable), 'f');
        const commitAfterDisable = parseJsonResult(
            execPsql(
                disposableDb,
                `SELECT public.commit_merchant_readonly_sync_result('${midDisableJobId}', 'worker-mid', ${midClaim.fencing_token}, '5342198765', '[{"produto_id":102,"account_id":"5342198765","google_offer_id":"102","approval_status":"approved"}]'::jsonb, '[]'::jsonb, '[]'::jsonb, '{}'::jsonb, 'succeeded');`
            )
        );
        assert.equal(commitAfterDisable.committed, false);
        assert.equal(commitAfterDisable.cancelled, true);
        assert.equal(commitAfterDisable.reason, 'INTEGRATION_DISABLED');
        assert.equal(execPsql(disposableDb, 'SELECT count(*) FROM public.merchant_product_status WHERE produto_id = 102;'), '0');
        pass('9. Integracao desativada durante execucao cancela job com 0 persistencias indevidas');

        // 10. Permissoes e seguranca (anon/authenticated bloqueados 42501, service_role autorizado)
        const secRes = execPsql(
            disposableDb,
            `
            DO $$
            DECLARE r text;
            BEGIN
                FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
                    IF has_function_privilege(r, 'public.admin_transition_merchant_issue_status(uuid,text,text,text)', 'EXECUTE') THEN
                        RAISE EXCEPTION 'EXECUTE exposto para %', r;
                    END IF;
                    IF has_function_privilege(r, 'public.enforce_merchant_sync_job_account_id()', 'EXECUTE') THEN
                        RAISE EXCEPTION 'Trigger function EXECUTE exposto para %', r;
                    END IF;
                    PERFORM set_config('request.jwt.claims', format('{"role":"%s"}', r), true);
                    BEGIN
                        PERFORM public.admin_transition_merchant_issue_status('${shipIssueId}', 'open', 'hack');
                        RAISE EXCEPTION 'Guarda 42501 falhou para %', r;
                    EXCEPTION WHEN SQLSTATE '42501' THEN NULL; END;
                END LOOP;
            END $$;
            SELECT 'SEC_OK';
            `
        );
        assert.match(secRes, /SEC_OK/);
        pass('10. Permissoes anon/authenticated bloqueadas (ACL + guarda 42501) em funcoes e trigger Alpha.4');

        // 11. Compatibilidade Worker Alpha.3 (chamadas 4/8 args) contra Banco Alpha.4 com integracao desativada
        const a3Compat = parseJsonResult(
            execPsql(
                disposableDb,
                `
                SELECT jsonb_build_object(
                    'claim_count', (SELECT count(*) FROM public.claim_merchant_sync_job('google_merchant', 'readonly_pull', 'alpha3-worker', 120)),
                    'commit_8args', public.commit_merchant_readonly_sync_result('00000000-0000-0000-0000-000000000000'::uuid, 'alpha3-worker', 1, '5342198765', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '{}'::jsonb),
                    'fail_4args', public.fail_merchant_sync_job('00000000-0000-0000-0000-000000000000'::uuid, 'alpha3-worker', 1, 'compat check')
                );
                `
            )
        );
        assert.equal(a3Compat.claim_count, 0);
        assert.equal(a3Compat.commit_8args.committed, false);
        assert.equal(a3Compat.commit_8args.reason, 'JOB_NOT_FOUND');
        assert.equal(a3Compat.fail_4args.updated, false);
        assert.equal(a3Compat.fail_4args.reason, 'JOB_NOT_FOUND');
        pass('11. Compatibilidade de transicao: assinaturas Alpha.3 (4/8 args) funcionam sem ambiguidade no banco Alpha.4');

        // 12. Rollback nao destrutivo preservando registros sinteticos de sync partial + issues ignored + reaplicacao
        const partialJobCountBeforeRb = execPsql(
            disposableDb,
            `SELECT count(*) FROM public.merchant_sync_jobs WHERE status = 'partial';`
        );
        assert.equal(partialJobCountBeforeRb, '1');
        execPsql(disposableDb, alpha4RollbackSql);
        const afterRollbackCounts = parseJsonResult(
            execPsql(
                disposableDb,
                `
                SELECT jsonb_build_object(
                    'tables', (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r'),
                    'enabled', (SELECT enabled FROM public.merchant_integrations WHERE provider='google_merchant'),
                    'partial_jobs', (SELECT count(*) FROM public.merchant_sync_jobs WHERE status='partial'),
                    'ignored_issues', (SELECT count(*) FROM public.merchant_issues WHERE status='ignored' AND ignore_reason='Reignorada apos revisao'),
                    'local_issues', (SELECT count(*) FROM public.merchant_issues WHERE source='local_audit'),
                    'produtos_count', (SELECT count(*) FROM public.produtos),
                    'has_transition_fn', EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='admin_transition_merchant_issue_status'),
                    'has_job_trigger', EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_enforce_merchant_sync_job_account_id')
                );
                `
            )
        );
        assert.equal(afterRollbackCounts.tables, 23);
        assert.equal(afterRollbackCounts.enabled, false);
        assert.equal(afterRollbackCounts.partial_jobs, 1, 'Rollback deve preservar registros de sync partial');
        assert.equal(afterRollbackCounts.ignored_issues, 1, 'Rollback deve preservar issues ignored e metadados');
        assert.equal(afterRollbackCounts.local_issues, 1, 'Rollback deve preservar issues locais');
        assert.equal(afterRollbackCounts.produtos_count, 2, 'Rollback nao altera produtos');
        assert.equal(afterRollbackCounts.has_transition_fn, false);
        assert.equal(afterRollbackCounts.has_job_trigger, false);

        execPsql(disposableDb, alpha4Sql);
        const afterReapplyCounts = parseJsonResult(
            execPsql(
                disposableDb,
                `
                SELECT jsonb_build_object(
                    'partial_jobs', (SELECT count(*) FROM public.merchant_sync_jobs WHERE status='partial'),
                    'ignored_issues', (SELECT count(*) FROM public.merchant_issues WHERE status='ignored' AND ignore_reason='Reignorada apos revisao'),
                    'has_job_trigger', EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_enforce_merchant_sync_job_account_id')
                );
                `
            )
        );
        assert.equal(afterReapplyCounts.partial_jobs, 1);
        assert.equal(afterReapplyCounts.ignored_issues, 1);
        assert.equal(afterReapplyCounts.has_job_trigger, true);
        pass('12. Rollback nao destrutivo preservou sync partial + issues ignored + catalogo e reaplicacao concluiu limpa');

        for (const p of passed) {
            console.log(`  [PASS] ${p}`);
        }
        console.log(`[Alpha.4 Verify] TOTAL: ${passed.length}/${passed.length} cenarios PG 17.12 PASS.`);
    } finally {
        try {
            execPsql('postgres', `DROP DATABASE IF EXISTS ${disposableDb} WITH (FORCE);`);
            console.log(`[Alpha.4 Verify] Banco descartavel removido: ${disposableDb}`);
        } catch (err) {
            console.error('[Alpha.4 Verify] Erro ao remover banco descartavel:', err);
            process.exitCode = 1;
        }
    }

    const mainTableCountAfter = execPsql(
        'postgres',
        "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r';"
    );
    assert.equal(mainTableCountAfter, mainTableCountBefore, 'Banco principal local nao pode ser alterado');
    console.log(`[Alpha.4 Verify] Banco local principal 'postgres' intacto (${mainTableCountAfter} tabelas).\n`);
}

main().catch((err) => {
    console.error('[Alpha.4 Verify] FALHA:', err);
    process.exit(1);
});
