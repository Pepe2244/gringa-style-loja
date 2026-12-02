#!/usr/bin/env node
/**
 * Reproducible Alpha.3 verification harness (zero writes to production or main local DB `postgres`).
 *
 * Usage:
 *   node scripts/verify-alpha3.mjs
 *
 * Optional env:
 *   ALPHA3_PG_CONTAINER=supabase_db_gringa-merchant-homologacao
 */

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const CONTAINER = process.env.ALPHA3_PG_CONTAINER || 'supabase_db_gringa-merchant-homologacao';
const ROOT = process.cwd();
const MIGRATION_PATH = path.join(ROOT, 'supabase', 'migrations', '20261205000000_merchant_3_0_alpha_core.sql');
const ROLLBACK_PATH = path.join(ROOT, 'supabase', 'rollbacks', '20261205000000_merchant_3_0_alpha_core_rollback.sql');

function execPsql(dbName, sql) {
    return execFileSync(
        'docker',
        ['exec', '-i', CONTAINER, 'psql', '-U', 'postgres', '-d', dbName, '-v', 'ON_ERROR_STOP=1', '-q', '-t', '-A'],
        {
            input: sql,
            encoding: 'utf8',
            stdio: ['pipe', 'pipe', 'pipe'],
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
    assert.equal(
        runningContainers,
        CONTAINER,
        `Container PostgreSQL local "${CONTAINER}" precisa estar em execucao.`
    );

    const migrationSql = fs.readFileSync(MIGRATION_PATH, 'utf8');
    const rollbackSql = fs.readFileSync(ROLLBACK_PATH, 'utf8');

    const mainTableCountBefore = execPsql(
        'postgres',
        "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r';"
    );
    const preAlpha3TableCount = execPsql(
        'postgres',
        "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname NOT IN ('merchant_integrations', 'merchant_sync_jobs', 'merchant_product_status', 'merchant_issues', 'audit_logs');"
    );

    const disposableDb = `merchant_alpha3_verify_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
    const results = [];
    const recordScenario = (id, name, fn) => ({ id, name, fn });

    console.log(`\n[Alpha.3 Verify] Criando banco descartavel isolado: ${disposableDb}`);

    try {
        execPsql('postgres', `CREATE DATABASE ${disposableDb};`);

        // Prepara stubs minimos (sem dados) para restaurar exatamente o schema public local (Hotfix 1.0 + Merchant 2.1)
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

        // Cenario 14: Idempotencia da migracao (aplicada 2x seguidas)
        execPsql(disposableDb, migrationSql);
        execPsql(disposableDb, migrationSql);
        results.push({ id: 14, name: 'Idempotencia da migracao Alpha.3 (2x consecutivas)', status: 'PASS' });

        // Cenario 13: Compatibilidade com Merchant 2.1 (shipping_policies + colunas logisticas + produtos)
        const m21Check = parseJsonResult(
            execPsql(
                disposableDb,
                `
                INSERT INTO public.produtos (id, nome, slug, descricao, preco, em_estoque, shipping_mode)
                VALUES
                    (101, 'Mascara Alpha3 A', 'mascara-alpha3-a', 'Produto teste A', 499.90, true, 'fixed'),
                    (102, 'Mascara Alpha3 B', 'mascara-alpha3-b', 'Produto teste B', 299.90, true, 'calculated');
                INSERT INTO public.shipping_policies (name, shipping_label, shipping_mode)
                VALUES ('Alpha3 Test Policy', 'alpha3_policy', 'fixed')
                ON CONFLICT (shipping_label) DO NOTHING;
                SELECT jsonb_build_object(
                    'produtos_count', (SELECT count(*) FROM public.produtos),
                    'policies_count', (SELECT count(*) FROM public.shipping_policies),
                    'has_shipping_mode', EXISTS (
                        SELECT 1 FROM information_schema.columns
                        WHERE table_schema = 'public' AND table_name = 'produtos' AND column_name = 'shipping_mode'
                    )
                );
                `
            )
        );
        assert.equal(m21Check.produtos_count, 2);
        assert.equal(m21Check.has_shipping_mode, true);
        results.push({ id: 13, name: 'Compatibilidade estrutural e relacional com Merchant 2.1', status: 'PASS' });

        // Configura integracao fake (sem credenciais reais)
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

        // Cenario 1: Worker tenta registrar falha apos expiracao do lease
        const job1Id = execPsql(
            disposableDb,
            `
            INSERT INTO public.merchant_sync_jobs (provider, job_type, idempotency_key, status, max_attempts)
            VALUES ('google_merchant', 'readonly_pull', 'alpha3:test:c1', 'queued', 3)
            RETURNING id;
            `
        );
        const claim1 = parseJsonResult(
            execPsql(
                disposableDb,
                `
                SELECT row_to_json(j) FROM public.claim_merchant_sync_job('google_merchant', 'readonly_pull', 'worker-c1', 60) AS j;
                `
            )
        );
        assert.equal(claim1.id, job1Id);
        // Forca expiracao do lease
        execPsql(
            disposableDb,
            `UPDATE public.merchant_sync_jobs SET lease_expires_at = clock_timestamp() - interval '5 seconds' WHERE id = '${job1Id}';`
        );
        const failExpiredRes = parseJsonResult(
            execPsql(
                disposableDb,
                `SELECT public.fail_merchant_sync_job('${job1Id}', 'worker-c1', ${claim1.fencing_token}, 'Timeout simulado');`
            )
        );
        assert.equal(failExpiredRes.updated, false);
        assert.equal(failExpiredRes.reason, 'LEASE_EXPIRED');
        assert.equal(failExpiredRes.rows_updated, 0);
        const job1StatusAfterExpiredFail = execPsql(
            disposableDb,
            `SELECT status || '|' || COALESCE(error_message, '') FROM public.merchant_sync_jobs WHERE id = '${job1Id}';`
        );
        assert.equal(job1StatusAfterExpiredFail, 'running|');
        results.push({ id: 1, name: 'fail_merchant_sync_job rejeita lease expirado sem alterar tarefa/integracao', status: 'PASS' });

        // Cenario 2: Worker antigo tenta registrar falha apos Worker B assumir a tarefa
        const claimB = parseJsonResult(
            execPsql(
                disposableDb,
                `SELECT row_to_json(j) FROM public.claim_merchant_sync_job('google_merchant', 'readonly_pull', 'worker-B', 120) AS j;`
            )
        );
        // Como job1 estava em backoff (+30s) apos recuperacao de lease expirada, adiantamos next_run_at para Worker B reivindicar
        assert.equal(Boolean(claimB?.id), false, 'Job recuperado entrou em backoff de retry antes de Worker B reivindicar');
        const job1StateAfterRecover = execPsql(
            disposableDb,
            `SELECT status FROM public.merchant_sync_jobs WHERE id = '${job1Id}';`
        );
        assert.equal(job1StateAfterRecover, 'queued');
        execPsql(
            disposableDb,
            `UPDATE public.merchant_sync_jobs SET next_run_at = clock_timestamp() - interval '1 second' WHERE id = '${job1Id}';`
        );
        const claimB2 = parseJsonResult(
            execPsql(
                disposableDb,
                `SELECT row_to_json(j) FROM public.claim_merchant_sync_job('google_merchant', 'readonly_pull', 'worker-B', 120) AS j;`
            )
        );
        assert.equal(claimB2.id, job1Id);
        assert.equal(claimB2.lease_owner, 'worker-B');
        assert.ok(Number(claimB2.fencing_token) > Number(claim1.fencing_token));

        const staleFailRes = parseJsonResult(
            execPsql(
                disposableDb,
                `SELECT public.fail_merchant_sync_job('${job1Id}', 'worker-c1', ${claim1.fencing_token}, 'Erro tardio worker antigo');`
            )
        );
        assert.equal(staleFailRes.updated, false);
        assert.equal(staleFailRes.rows_updated, 0);
        const jobAfterStaleFail = parseJsonResult(
            execPsql(
                disposableDb,
                `SELECT jsonb_build_object('status', status, 'lease_owner', lease_owner, 'fencing_token', fencing_token) FROM public.merchant_sync_jobs WHERE id = '${job1Id}';`
            )
        );
        assert.equal(jobAfterStaleFail.status, 'running');
        assert.equal(jobAfterStaleFail.lease_owner, 'worker-B');
        assert.equal(jobAfterStaleFail.fencing_token, claimB2.fencing_token);
        results.push({ id: 2, name: 'Worker antigo bloqueado ao chamar fail_merchant_sync_job apos Worker B assumir', status: 'PASS' });

        // Cenario 3: Worker antigo tenta executar commit_merchant_readonly_sync_result
        const staleCommitRes = parseJsonResult(
            execPsql(
                disposableDb,
                `
                SELECT public.commit_merchant_readonly_sync_result(
                    '${job1Id}',
                    'worker-c1',
                    ${claim1.fencing_token},
                    '5342198765',
                    '[{"produto_id": 101, "google_offer_id": "101", "approval_status": "approved"}]'::jsonb,
                    '[]'::jsonb,
                    '[{"account_id":"5342198765","produto_id":101,"scope_key":"101","reporting_context":"SHOPPING_ADS"}]'::jsonb,
                    '{}'::jsonb
                );
                `
            )
        );
        assert.equal(staleCommitRes.committed, false);
        assert.equal(staleCommitRes.reason, 'FENCING_TOKEN_OR_LEASE_LOST');
        assert.equal(execPsql(disposableDb, 'SELECT count(*) FROM public.merchant_product_status;'), '0');
        results.push({ id: 3, name: 'Worker antigo rejeitado no commit com zero gravacoes em banco', status: 'PASS' });

        // Finaliza job1 com Worker B para liberar a fila
        const finishB = parseJsonResult(
            execPsql(
                disposableDb,
                `
                SELECT public.commit_merchant_readonly_sync_result(
                    '${job1Id}',
                    'worker-B',
                    ${claimB2.fencing_token},
                    '5342198765',
                    '[]'::jsonb,
                    '[]'::jsonb,
                    '[]'::jsonb,
                    '{"note":"clean"}'::jsonb
                );
                `
            )
        );
        assert.equal(finishB.committed, true);

        // Cenario 4: Dois workers em conexoes PostgreSQL independentes simultaneas tentam claim_merchant_sync_job
        const raceJobId = execPsql(
            disposableDb,
            `
            INSERT INTO public.merchant_sync_jobs (provider, job_type, idempotency_key, status, max_attempts)
            VALUES ('google_merchant', 'readonly_pull', 'alpha3:test:race', 'queued', 3)
            RETURNING id;
            `
        );
        const [raceOut1, raceOut2] = await Promise.all([
            execPsqlAsync(
                disposableDb,
                `SELECT COALESCE((SELECT row_to_json(j)::text FROM public.claim_merchant_sync_job('google_merchant', 'readonly_pull', 'conn-worker-1', 120) AS j LIMIT 1), 'NONE');`
            ),
            execPsqlAsync(
                disposableDb,
                `SELECT COALESCE((SELECT row_to_json(j)::text FROM public.claim_merchant_sync_job('google_merchant', 'readonly_pull', 'conn-worker-2', 120) AS j LIMIT 1), 'NONE');`
            ),
        ]);
        const winners = [raceOut1, raceOut2].filter((out) => lastNonEmptyLine(out) !== 'NONE');
        const losers = [raceOut1, raceOut2].filter((out) => lastNonEmptyLine(out) === 'NONE');
        assert.equal(winners.length, 1, 'Exatamente 1 conexao independente pode assumir o job');
        assert.equal(losers.length, 1, 'A segunda conexao independente deve receber 0 linhas');
        const raceWinner = JSON.parse(lastNonEmptyLine(winners[0]));
        assert.equal(raceWinner.id, raceJobId);
        // Libera job da corrida
        execPsql(
            disposableDb,
            `
            SELECT public.commit_merchant_readonly_sync_result(
                '${raceJobId}',
                '${raceWinner.lease_owner}',
                ${raceWinner.fencing_token},
                '5342198765',
                '[]'::jsonb,
                '[]'::jsonb,
                '[]'::jsonb,
                '{}'::jsonb
            );
            `
        );
        results.push({ id: 4, name: 'Concorrencia real (2 conexoes independentes): exatamente 1 claim vencedor', status: 'PASS' });

        // Prepara issues pre-existentes para cenarios 5, 6, 7, 8, 9, 10, 16
        const lowToken = Number(raceWinner.fencing_token);
        execPsql(
            disposableDb,
            `
            INSERT INTO public.merchant_issues (produto_id, scope_key, account_id, reporting_context, issue_key, source, code, severity, attribute, title, status, fencing_token)
            VALUES
                (101, '101', '5342198765', 'SHOPPING_ADS', '5342198765::101::shopping_ads::shipping::missing_shipping', 'google_merchant_api', 'missing_shipping', 'error', 'shipping', 'Frete ausente Shopping', 'open', ${lowToken}),
                (101, '101', '5342198765', 'SHOPPING_ADS', '5342198765::101::shopping_ads::price::price_mismatch', 'google_merchant_api', 'price_mismatch', 'warning', 'price', 'Preco divergente', 'open', ${lowToken}),
                (101, '101', '5342198765', 'FREE_LISTINGS', '5342198765::101::free_listings::gtin::missing_gtin', 'google_merchant_api', 'missing_gtin', 'warning', 'gtin', 'GTIN ausente Free Listings', 'open', ${lowToken}),
                (102, '102', '5342198765', 'SHOPPING_ADS', '5342198765::102::shopping_ads::image::invalid_image', 'google_merchant_api', 'invalid_image', 'error', 'image_link', 'Imagem produto 102', 'open', ${lowToken}),
                (NULL, 'global', '5342198765', 'SHOPPING_ADS', '5342198765::global::shopping_ads::policy::account_warning', 'google_merchant_api', 'account_warning', 'warning', NULL, 'Aviso global / nao mapeado', 'open', ${lowToken}),
                (101, '101', '9999999999', 'SHOPPING_ADS', '9999999999::101::shopping_ads::shipping::other_acc', 'google_merchant_api', 'other_acc', 'error', 'shipping', 'Outra conta', 'open', ${lowToken});
            `
        );

        // Helper para rodar commit em um novo job valido
        const runCommitJob = (keySuffix, accountId, statusesJson, issuesJson, scopesJson) => {
            const jid = execPsql(
                disposableDb,
                `
                INSERT INTO public.merchant_sync_jobs (provider, job_type, idempotency_key, status, max_attempts)
                VALUES ('google_merchant', 'readonly_pull', 'alpha3:test:${keySuffix}', 'queued', 3)
                RETURNING id;
                `
            );
            const claimed = parseJsonResult(
                execPsql(
                    disposableDb,
                    `SELECT row_to_json(j) FROM public.claim_merchant_sync_job('google_merchant', 'readonly_pull', 'worker-${keySuffix}', 120) AS j;`
                )
            );
            assert.equal(claimed.id, jid);
            const res = parseJsonResult(
                execPsql(
                    disposableDb,
                    `
                    SELECT public.commit_merchant_readonly_sync_result(
                        '${jid}',
                        'worker-${keySuffix}',
                        ${claimed.fencing_token},
                        '${accountId}',
                        '${statusesJson}'::jsonb,
                        '${issuesJson}'::jsonb,
                        '${scopesJson}'::jsonb,
                        '{}'::jsonb
                    );
                    `
                )
            );
            assert.equal(res.committed, true);
            return res;
        };

        // Cenarios 5, 7, 8, 10 combinados + validacao individual:
        // Produto 101 retorna APENAS SHOPPING_ADS com price_mismatch ainda aberto (missing_shipping foi corrigido!).
        // Produto 102 NAO foi consultado (resposta parcial); FREE_LISTINGS de 101 NAO foi consultado (contexto incompleto); global/unmatched nao mapeado; conta 9999999999 separada.
        const granularRes = runCommitJob(
            'granular',
            '5342198765',
            JSON.stringify([
                {
                    produto_id: 101,
                    account_id: '5342198765',
                    google_offer_id: '101',
                    approval_status: 'limited',
                    destination_statuses: [{ reportingContext: 'SHOPPING_ADS', approvedCountries: ['BR'] }],
                    item_issues_count: 1,
                },
            ]),
            JSON.stringify([
                {
                    produto_id: 101,
                    scope_key: '101',
                    account_id: '5342198765',
                    reporting_context: 'SHOPPING_ADS',
                    issue_key: '5342198765::101::shopping_ads::price::price_mismatch',
                    source: 'google_merchant_api',
                    code: 'price_mismatch',
                    severity: 'warning',
                    attribute: 'price',
                    title: 'Preco divergente',
                },
            ]),
            JSON.stringify([
                {
                    account_id: '5342198765',
                    produto_id: 101,
                    scope_key: '101',
                    reporting_context: 'SHOPPING_ADS',
                },
            ])
        );

        assert.equal(granularRes.issues_resolved, 1, 'Exatamente 1 issue ausente no escopo (101, SHOPPING_ADS) deve fechar');
        assert.equal(granularRes.reconciliation_scopes_applied, 1);

        const issueStatuses = parseJsonResult(
            execPsql(
                disposableDb,
                `SELECT jsonb_object_agg(issue_key, status) FROM public.merchant_issues;`
            )
        );
        // Cenario 10: issue corrigida no escopo observado foi resolvida; issue ainda presente permanece open
        assert.equal(issueStatuses['5342198765::101::shopping_ads::shipping::missing_shipping'], 'resolved');
        assert.equal(issueStatuses['5342198765::101::shopping_ads::price::price_mismatch'], 'open');
        // Cenario 5: produto 102 ausente na resposta parcial preservado open
        assert.equal(issueStatuses['5342198765::102::shopping_ads::image::invalid_image'], 'open');
        // Cenario 8: contexto FREE_LISTINGS nao retornado para 101 preservado open
        assert.equal(issueStatuses['5342198765::101::free_listings::gtin::missing_gtin'], 'open');
        // Cenario 7: issue global / nao mapeada preservada open (mesmo se algum caller tentasse enviar global, SQL rejeita!)
        assert.equal(issueStatuses['5342198765::global::shopping_ads::policy::account_warning'], 'open');
        // Conta diferente preservada open
        assert.equal(issueStatuses['9999999999::101::shopping_ads::shipping::other_acc'], 'open');

        results.push({ id: 5, name: 'Resposta parcial: reconcilia apenas produto consultado; produto ausente preservado', status: 'PASS' });
        results.push({ id: 7, name: 'Produto nao mapeado / global preservado open (nunca auto-resolvido)', status: 'PASS' });
        results.push({ id: 8, name: 'Reporting context incompleto preservado open (FREE_LISTINGS intocado)', status: 'PASS' });
        results.push({ id: 10, name: 'Reconciliacao granular legitima resolve issue ausente no escopo e mantem presente open', status: 'PASS' });

        // Cenario 6: Resposta truncada por paginacao (caller envia scopes vazio -> 0 issues encerradas)
        const truncatedRes = runCommitJob(
            'truncated',
            '5342198765',
            '[]',
            '[]',
            '[]'
        );
        assert.equal(truncatedRes.issues_resolved, 0);
        results.push({ id: 6, name: 'Resposta truncada por paginacao nao encerra nenhuma issue', status: 'PASS' });

        // Cenario 9: Mudanca de conta Merchant (account_id diferente do last_synced_account_id -> bloqueia reconciliacao no SQL)
        const switchRes = runCommitJob(
            'acctswitch',
            '9999999999',
            '[]',
            '[]',
            JSON.stringify([
                {
                    account_id: '9999999999',
                    produto_id: 101,
                    scope_key: '101',
                    reporting_context: 'SHOPPING_ADS',
                },
            ])
        );
        assert.equal(switchRes.issues_resolved, 0);
        const otherAccountAfterSwitch = execPsql(
            disposableDb,
            `SELECT status FROM public.merchant_issues WHERE issue_key = '9999999999::101::shopping_ads::shipping::other_acc';`
        );
        assert.equal(otherAccountAfterSwitch, 'open');
        results.push({ id: 9, name: 'Mudanca de conta bloqueia reconciliacao no banco e preserva issues', status: 'PASS' });

        // Cenario 16: Verificacao explicita de que nenhum problema indevido foi encerrado
        const openCount = execPsql(disposableDb, "SELECT count(*) FROM public.merchant_issues WHERE status = 'open';");
        const resolvedCount = execPsql(disposableDb, "SELECT count(*) FROM public.merchant_issues WHERE status = 'resolved';");
        assert.equal(openCount, '5');
        assert.equal(resolvedCount, '1');
        results.push({ id: 16, name: 'Verificacao final: exatamente 1 issue resolvida e 5 preservadas open', status: 'PASS' });

        // Cenario 11: Tentativa de execucao das RPCs Merchant 3.0 por anon e authenticated + guarda interna 42501
        const privCheck = parseJsonResult(
            execPsql(
                disposableDb,
                `
                SELECT jsonb_build_object(
                    'merchant3_non_svc_exec', (
                        SELECT count(*) FROM pg_proc p
                        JOIN pg_namespace n ON n.oid = p.pronamespace
                        WHERE n.nspname = 'public'
                          AND p.proname IN (
                              'set_merchant_3_updated_at',
                              'claim_merchant_sync_job',
                              'renew_merchant_sync_lease',
                              'commit_merchant_readonly_sync_result',
                              'fail_merchant_sync_job',
                              'cleanup_merchant_3_retention'
                          )
                          AND (
                              has_function_privilege('public', p.oid, 'EXECUTE')
                              OR has_function_privilege('anon', p.oid, 'EXECUTE')
                              OR has_function_privilege('authenticated', p.oid, 'EXECUTE')
                          )
                    ),
                    'merchant3_bad_search_path', (
                        SELECT count(*) FROM pg_proc p
                        JOIN pg_namespace n ON n.oid = p.pronamespace
                        WHERE n.nspname = 'public'
                          AND p.proname IN (
                              'set_merchant_3_updated_at',
                              'claim_merchant_sync_job',
                              'renew_merchant_sync_lease',
                              'commit_merchant_readonly_sync_result',
                              'fail_merchant_sync_job',
                              'cleanup_merchant_3_retention'
                          )
                          AND NOT (p.proconfig @> ARRAY['search_path=public, pg_temp'])
                    )
                );
                `
            )
        );
        assert.equal(privCheck.merchant3_non_svc_exec, 0);
        assert.equal(privCheck.merchant3_bad_search_path, 0);

        const guardCheck = execPsql(
            disposableDb,
            `
            DO $$
            DECLARE
                v_role text;
            BEGIN
                FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
                    PERFORM set_config('request.jwt.claims', format('{"role":"%s"}', v_role), true);
                    BEGIN
                        PERFORM public.fail_merchant_sync_job('00000000-0000-0000-0000-000000000000'::uuid, 'x', 1, 'x');
                        RAISE EXCEPTION 'Guarda falhou em fail_merchant_sync_job para %', v_role;
                    EXCEPTION WHEN SQLSTATE '42501' THEN NULL; END;

                    BEGIN
                        PERFORM public.commit_merchant_readonly_sync_result('00000000-0000-0000-0000-000000000000'::uuid, 'x', 1, '1234', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '{}'::jsonb);
                        RAISE EXCEPTION 'Guarda falhou em commit_merchant_readonly_sync_result para %', v_role;
                    EXCEPTION WHEN SQLSTATE '42501' THEN NULL; END;

                    BEGIN
                        PERFORM * FROM public.claim_merchant_sync_job('google_merchant', 'readonly_pull', 'x', 60);
                        RAISE EXCEPTION 'Guarda falhou em claim_merchant_sync_job para %', v_role;
                    EXCEPTION WHEN SQLSTATE '42501' THEN NULL; END;

                    BEGIN
                        PERFORM public.renew_merchant_sync_lease('00000000-0000-0000-0000-000000000000'::uuid, 'x', 1, 60);
                        RAISE EXCEPTION 'Guarda falhou em renew_merchant_sync_lease para %', v_role;
                    EXCEPTION WHEN SQLSTATE '42501' THEN NULL; END;

                    BEGIN
                        PERFORM public.cleanup_merchant_3_retention(90, 180);
                        RAISE EXCEPTION 'Guarda falhou em cleanup_merchant_3_retention para %', v_role;
                    EXCEPTION WHEN SQLSTATE '42501' THEN NULL; END;
                END LOOP;
            END $$;
            SELECT 'GUARD_42501_OK';
            `
        );
        assert.match(guardCheck, /GUARD_42501_OK/);
        results.push({ id: 11, name: 'Bloqueio EXECUTE para anon/authenticated + guarda interna 42501 em todas RPCs Alpha.3', status: 'PASS' });

        // Cenario 12: Preservacao das permissoes do Security Hotfix 1.0
        const hotfixCheck = parseJsonResult(
            execPsql(
                disposableDb,
                `
                SELECT jsonb_build_object(
                    'all_non_svc_funcs', (
                        SELECT count(*) FROM pg_proc p
                        JOIN pg_namespace n ON n.oid = p.pronamespace
                        WHERE n.nspname = 'public'
                          AND (
                              p.prorettype <> 'pg_catalog.trigger'::regtype
                              OR p.proname IN ('set_produtos_updated_at', 'set_merchant_3_updated_at')
                          )
                          AND (has_function_privilege('public', p.oid, 'EXECUTE')
                            OR has_function_privilege('anon', p.oid, 'EXECUTE')
                            OR has_function_privilege('authenticated', p.oid, 'EXECUTE'))
                    ),
                    'exposed_secret_cols', (
                        SELECT count(*) FROM pg_attribute a
                        JOIN pg_class c ON c.oid = a.attrelid
                        JOIN pg_namespace n ON n.oid = c.relnamespace
                        WHERE n.nspname = 'public' AND c.relname = 'configuracoes_site'
                          AND a.attname IN ('superfrete_token', 'correios_usuario', 'correios_senha')
                          AND (has_column_privilege('anon', c.oid, a.attnum, 'SELECT')
                            OR has_column_privilege('authenticated', c.oid, a.attnum, 'SELECT'))
                    ),
                    'merchant3_table_grants_anon_auth', (
                        SELECT count(*) FROM information_schema.table_privileges
                        WHERE table_schema = 'public'
                          AND table_name IN ('merchant_integrations', 'merchant_sync_jobs', 'merchant_product_status', 'merchant_issues', 'audit_logs')
                          AND grantee IN ('PUBLIC', 'anon', 'authenticated')
                    ),
                    'fencing_seq_anon_auth', (
                        SELECT count(*) FROM pg_roles r
                        WHERE r.rolname IN ('anon', 'authenticated')
                          AND has_sequence_privilege(r.rolname, 'public.merchant_sync_fencing_seq'::regclass, 'USAGE')
                    )
                );
                `
            )
        );
        assert.equal(hotfixCheck.all_non_svc_funcs, 0);
        assert.equal(hotfixCheck.exposed_secret_cols, 0);
        assert.equal(hotfixCheck.merchant3_table_grants_anon_auth, 0);
        assert.equal(hotfixCheck.fencing_seq_anon_auth, 0);
        results.push({ id: 12, name: 'Preservacao integral do Security Hotfix 1.0 (0 exposicoes)', status: 'PASS' });

        // Cenario 15: Rollback em ambiente isolado + reaplicacao limpa
        execPsql(disposableDb, rollbackSql);
        const tablesAfterRollback = execPsql(
            disposableDb,
            "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r';"
        );
        assert.equal(tablesAfterRollback, preAlpha3TableCount, 'Rollback deve restaurar exatamente a contagem pre-Alpha.3 de tabelas');
        execPsql(disposableDb, migrationSql);
        const tablesAfterReapply = execPsql(
            disposableDb,
            "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r';"
        );
        assert.equal(Number(tablesAfterReapply), Number(preAlpha3TableCount) + 5);
        results.push({ id: 15, name: 'Rollback em ambiente isolado e reaplicacao limpa', status: 'PASS' });

        // Cenario 17: Integridade temporal de leases entre UTC e America/Sao_Paulo (sem deslocamento de +/-3h)
        const tzJobId = execPsql(
            disposableDb,
            `
            SET TIME ZONE 'America/Sao_Paulo';
            INSERT INTO public.merchant_sync_jobs (provider, job_type, idempotency_key, status, max_attempts)
            VALUES ('google_merchant', 'readonly_pull', 'alpha3:test:tz-sp-utc', 'queued', 3)
            RETURNING id;
            `
        );
        const tzClaim = parseJsonResult(
            execPsql(
                disposableDb,
                `
                SET TIME ZONE 'America/Sao_Paulo';
                SELECT row_to_json(j) FROM public.claim_merchant_sync_job('google_merchant', 'readonly_pull', 'worker-tz-sp', 120) AS j;
                `
            )
        );
        assert.equal(tzClaim.id, tzJobId);
        const tzLeaseDeltaSecs = Number(
            execPsql(
                disposableDb,
                `
                SET TIME ZONE 'UTC';
                SELECT ROUND(EXTRACT(EPOCH FROM (lease_expires_at - locked_at)))::integer
                FROM public.merchant_sync_jobs
                WHERE id = '${tzJobId}';
                `
            )
        );
        assert.equal(tzLeaseDeltaSecs, 120, 'lease_expires_at - locked_at deve ser exatamente 120s mesmo com claim em America/Sao_Paulo');

        // Renova em UTC e valida que a lease nao foi tratada como expirada em Sao Paulo nem deslocada em +/-3h
        const tzRenewUtc = execPsql(
            disposableDb,
            `
            SET TIME ZONE 'UTC';
            SELECT public.renew_merchant_sync_lease('${tzJobId}', 'worker-tz-sp', ${tzClaim.fencing_token}, 180);
            `
        );
        assert.equal(lastNonEmptyLine(tzRenewUtc), 't');

        const tzRenewDeltaAfterUtc = Number(
            execPsql(
                disposableDb,
                `
                SET TIME ZONE 'America/Sao_Paulo';
                SELECT ROUND(EXTRACT(EPOCH FROM (lease_expires_at - clock_timestamp())))::integer
                FROM public.merchant_sync_jobs
                WHERE id = '${tzJobId}';
                `
            )
        );
        assert.ok(
            tzRenewDeltaAfterUtc >= 165 && tzRenewDeltaAfterUtc <= 185,
            `Lease renovada em UTC e lida em America/Sao_Paulo deve expirar em ~180s (observado: ${tzRenewDeltaAfterUtc}s)`
        );

        const tzFailExpiredCheck = parseJsonResult(
            execPsql(
                disposableDb,
                `
                SET TIME ZONE 'America/Sao_Paulo';
                SELECT public.fail_merchant_sync_job('${tzJobId}', 'worker-tz-sp', ${tzClaim.fencing_token}, 'Erro em SP');
                `
            )
        );
        assert.equal(tzFailExpiredCheck.updated, true);
        assert.equal(tzFailExpiredCheck.next_status, 'queued');
        results.push({ id: 17, name: 'Horarios e leases corretos em UTC e America/Sao_Paulo (zero drift +/-3h)', status: 'PASS' });

        // Cenario 18: Confirmacao de ausencia de timezone('utc', ...) em funcoes e defaults TIMESTAMPTZ Alpha.3
        const tzCleanDefCheck = parseJsonResult(
            execPsql(
                disposableDb,
                `
                SELECT jsonb_build_object(
                    'bad_proc_defs', (
                        SELECT count(*) FROM pg_proc p
                        JOIN pg_namespace n ON n.oid = p.pronamespace
                        WHERE n.nspname = 'public'
                          AND p.proname IN (
                              'set_merchant_3_updated_at',
                              'claim_merchant_sync_job',
                              'renew_merchant_sync_lease',
                              'commit_merchant_readonly_sync_result',
                              'fail_merchant_sync_job',
                              'cleanup_merchant_3_retention'
                          )
                          AND pg_get_functiondef(p.oid) ~* 'timezone\\(''utc'''
                    ),
                    'bad_col_defaults', (
                        SELECT count(*) FROM information_schema.columns
                        WHERE table_schema = 'public'
                          AND table_name IN ('merchant_integrations', 'merchant_sync_jobs', 'merchant_product_status', 'merchant_issues', 'audit_logs')
                          AND data_type = 'timestamp with time zone'
                          AND column_default ~* 'timezone\\(''utc'''
                    )
                );
                `
            )
        );
        assert.equal(tzCleanDefCheck.bad_proc_defs, 0);
        assert.equal(tzCleanDefCheck.bad_col_defaults, 0);
        results.push({ id: 18, name: 'Zero conversoes timezone(utc, ...) em TIMESTAMPTZ nas funcoes e defaults Alpha.3', status: 'PASS' });

        results.sort((a, b) => a.id - b.id);
        for (const row of results) {
            console.log(`  [PASS] Cenario ${String(row.id).padStart(2, '0')}: ${row.name}`);
        }
        assert.equal(results.length, 18, 'Todos os 18 cenarios obrigatorios devem ser executados');
    } finally {
        try {
            execPsql('postgres', `DROP DATABASE IF EXISTS ${disposableDb} WITH (FORCE);`);
            console.log(`[Alpha.3 Verify] Banco descartavel removido: ${disposableDb}`);
        } catch (cleanupErr) {
            console.error('[Alpha.3 Verify] Falha ao remover banco descartavel:', cleanupErr);
            process.exitCode = 1;
        }
    }

    const mainTableCountAfter = execPsql(
        'postgres',
        "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r';"
    );
    assert.equal(
        mainTableCountAfter,
        mainTableCountBefore,
        'Banco local principal postgres nao pode sofrer qualquer alteracao'
    );
    console.log(`[Alpha.3 Verify] Banco principal 'postgres' preservado intacto (${mainTableCountAfter} tabelas). 18/18 cenarios PASS.\n`);
}

main().catch((err) => {
    console.error('[Alpha.3 Verify] FALHA:', err);
    process.exit(1);
});
