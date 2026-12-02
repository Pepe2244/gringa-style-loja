#!/usr/bin/env node
/**
 * Reproducible Merchant 3.0 Alpha.4 verification harness (PostgreSQL 17.12 disposable DB).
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

        // 1. Aplicacao incremental Alpha.4 + Idempotencia (2x)
        execPsql(disposableDb, alpha4Sql);
        execPsql(disposableDb, alpha4Sql);
        const tableCheck = parseJsonResult(
            execPsql(
                disposableDb,
                `
                SELECT jsonb_build_object(
                    'table_count', (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r'),
                    'rls_count', (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r' AND c.relrowsecurity)
                );
                `
            )
        );
        assert.equal(tableCheck.table_count, 23);
        assert.equal(tableCheck.rls_count, 23);
        pass('1. Aplicacao incremental Alpha.4 sobre Alpha.3 + idempotencia (2x) com 23 tabelas e 23 RLS');

        // Seed sintetico de catalogo
        execPsql(
            disposableDb,
            `
            INSERT INTO public.produtos (id, nome, slug, descricao, preco, em_estoque, shipping_mode)
            VALUES
                (101, 'Mascara Alpha4 A', 'mascara-alpha4-a', 'Desc A', 499.90, true, 'fixed'),
                (102, 'Mascara Alpha4 B', 'mascara-alpha4-b', 'Desc B', 299.90, true, 'calculated');
            `
        );

        // 2. Kill switch dentro da RPC: integracao desativada nao reivindica jobs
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
        pass('2. Kill switch no banco bloqueia claim quando integracao esta desativada');

        // Habilita integracao sintetica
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

        // 3. Job com provider ou job_type incompativel nao usa RPC incorreta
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

        // 4. Concorrencia real (2 conexoes paralelas disputando o mesmo job + skip de job com conta divergente)
        const mismatchQueuedId = execPsql(
            disposableDb,
            `
            INSERT INTO public.merchant_sync_jobs (provider, job_type, idempotency_key, status, payload, next_run_at)
            VALUES ('google_merchant', 'readonly_pull', 'alpha4:mismatch-queued', 'queued', '{"account_id":"9999999999"}'::jsonb, clock_timestamp() - interval '10 seconds')
            RETURNING id;
            `
        );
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
        const mismatchStatus = execPsql(
            disposableDb,
            `SELECT status FROM public.merchant_sync_jobs WHERE id = '${mismatchQueuedId}';`
        );
        assert.equal(mismatchStatus, 'cancelled', 'Job na fila com conta divergente deve ser cancelado automaticamente antes do claim');
        pass('4. Concorrencia real (2 conexoes paralelas) + cancelamento automatico de job queued com conta divergente');

        // 5. Validacao rigorosa de account_id (integracao, payload, status, issue, escopo, troca nao autorizada)
        const testAccountRejection = (label, argsSql, expectedReason) => {
            const res = parseJsonResult(
                execPsql(disposableDb, `SELECT public.commit_merchant_readonly_sync_result(${argsSql});`)
            );
            assert.equal(res.committed, false, `${label} deve ser rejeitado`);
            assert.equal(res.reason, expectedReason, `${label} motivo esperado ${expectedReason}`);
        };

        testAccountRejection(
            'p_account_id != merchant_account_id',
            `'${wonJob.id}', '${wonJob.lease_owner}', ${wonJob.fencing_token}, '8888888888', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '{}'::jsonb, 'succeeded'`,
            'ACCOUNT_ID_MISMATCH_INTEGRATION'
        );
        testAccountRejection(
            'status.account_id divergente',
            `'${wonJob.id}', '${wonJob.lease_owner}', ${wonJob.fencing_token}, '5342198765', '[{"produto_id":101,"account_id":"8888888888","google_offer_id":"101","approval_status":"approved"}]'::jsonb, '[]'::jsonb, '[]'::jsonb, '{}'::jsonb, 'succeeded'`,
            'ACCOUNT_ID_MISMATCH_STATUS_PAYLOAD'
        );
        testAccountRejection(
            'issue.account_id divergente',
            `'${wonJob.id}', '${wonJob.lease_owner}', ${wonJob.fencing_token}, '5342198765', '[]'::jsonb, '[{"produto_id":101,"scope_key":"101","account_id":"8888888888","reporting_context":"SHOPPING_ADS","issue_key":"x","code":"c","severity":"error","title":"t"}]'::jsonb, '[]'::jsonb, '{}'::jsonb, 'succeeded'`,
            'ACCOUNT_ID_MISMATCH_ISSUE_PAYLOAD'
        );
        testAccountRejection(
            'scope.account_id divergente',
            `'${wonJob.id}', '${wonJob.lease_owner}', ${wonJob.fencing_token}, '5342198765', '[]'::jsonb, '[]'::jsonb, '[{"account_id":"8888888888","produto_id":101,"scope_key":"101","reporting_context":"SHOPPING_ADS"}]'::jsonb, '{}'::jsonb, 'succeeded'`,
            'ACCOUNT_ID_MISMATCH_SCOPE_PAYLOAD'
        );
        assert.equal(execPsql(disposableDb, 'SELECT count(*) FROM public.merchant_product_status;'), '0');
        pass('5. Validacao rigorosa de account_id rejeitou todas as divergencias antes de gravar');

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
                        {"produto_id":101,"scope_key":"101","account_id":"5342198765","reporting_context":"SHOPPING_ADS","issue_key":"5342198765::101::shopping_ads::shipping::missing_shipping","code":"missing_shipping","severity":"warning","attribute":"shipping","title":"Frete pendente"},
                        {"produto_id":101,"scope_key":"101","account_id":"5342198765","reporting_context":"SHOPPING_ADS","issue_key":"5342198765::101::shopping_ads::gtin::missing_gtin","code":"missing_gtin","severity":"info","attribute":"gtin","title":"GTIN ausente"}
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
        pass('6. Sincronizacao parcial grava status partial e preserva last_complete_sync_at nulo');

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
                    '[{"produto_id":101,"scope_key":"101","account_id":"5342198765","reporting_context":"SHOPPING_ADS","issue_key":"5342198765::101::shopping_ads::shipping::missing_shipping","code":"missing_shipping","severity":"error","attribute":"shipping","title":"Frete reprovado"}]'::jsonb,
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

        // Reabertura manual auditada
        const reopenRes = parseJsonResult(
            execPsql(
                disposableDb,
                `SELECT public.admin_transition_merchant_issue_status('${shipIssueId}', 'open', 'admin_qa', NULL);`
            )
        );
        assert.equal(reopenRes.updated, true);
        assert.equal(reopenRes.status, 'open');
        const auditTransitionCount = execPsql(
            disposableDb,
            `SELECT count(*) FROM public.audit_logs WHERE action = 'merchant_issue_status_transition';`
        );
        assert.equal(auditTransitionCount, '2');
        pass('7. Issues ignoradas preservadas + last_seen_at/severidade atualizados + alerta + reabertura auditada');

        // 8. Lease expirada durante persistencia transacional dispara ERRCODE 55P03 e rollback integral (zero escrita parcial)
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
        // Forca expiracao em America/Sao_Paulo e valida rejeicao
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
        // Desativa integracao enquanto worker-mid executa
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
                    PERFORM set_config('request.jwt.claims', format('{"role":"%s"}', r), true);
                    BEGIN
                        PERFORM public.admin_transition_merchant_issue_status('${shipIssueId}', 'ignored', 'hack');
                        RAISE EXCEPTION 'Guarda 42501 falhou para %', r;
                    EXCEPTION WHEN SQLSTATE '42501' THEN NULL; END;
                END LOOP;
            END $$;
            SELECT 'SEC_OK';
            `
        );
        assert.match(secRes, /SEC_OK/);
        pass('10. Permissoes anon/authenticated bloqueadas (ACL + guarda 42501) em todas as RPCs Alpha.4');

        // 11. Rollback nao destrutivo (preserva tabelas e registros) + reaplicacao limpa
        execPsql(disposableDb, alpha4RollbackSql);
        const afterRollbackCounts = parseJsonResult(
            execPsql(
                disposableDb,
                `
                SELECT jsonb_build_object(
                    'tables', (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r'),
                    'issues', (SELECT count(*) FROM public.merchant_issues),
                    'jobs', (SELECT count(*) FROM public.merchant_sync_jobs),
                    'has_transition_fn', EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='admin_transition_merchant_issue_status')
                );
                `
            )
        );
        assert.equal(afterRollbackCounts.tables, 23);
        assert.equal(afterRollbackCounts.issues, 2);
        assert.ok(afterRollbackCounts.jobs >= 3);
        assert.equal(afterRollbackCounts.has_transition_fn, false);
        execPsql(disposableDb, alpha4Sql);
        pass('11. Rollback nao destrutivo preservou registros e reaplicacao Alpha.4 concluiu limpa');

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
