#!/usr/bin/env node
/**
 * Reproducible Security Hotfix 1.0 Production Release Candidate (RC) verifier.
 *
 * Executes exclusively against a disposable isolated database inside the local
 * homologation PostgreSQL container (`supabase_db_gringa-merchant-homologacao`).
 * NEVER touches production, NEVER alters `almoxarifado-postgres`, and NEVER writes
 * to or corrupts the main local `postgres` database.
 *
 * Usage:
 *   node scripts/verify-hotfix-1-0-rc.mjs
 */

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const CONTAINER = process.env.HOTFIX_RC_PG_CONTAINER || 'supabase_db_gringa-merchant-homologacao';
const ROOT = process.cwd();
const PROD_SCHEMA_DUMP_PATH =
    process.env.HOTFIX_RC_PROD_SCHEMA ||
    path.resolve(ROOT, '..', 'gringa-merchant-homologacao', 'schema_producao.sql');

const HOTFIX_MIGRATION_PATH = path.join(ROOT, 'supabase', 'migrations', '20261130120000_security_hotfix_1_0.sql');
const HOTFIX_ROLLBACK_PATH = path.join(ROOT, 'supabase', 'rollbacks', '20261130120000_security_hotfix_1_0_rollback.sql');
const AUDIT_SQL_PATH = path.join(ROOT, 'supabase', 'audits', 'security_hotfix_1_0_prod_readonly_audit.sql');
const MERCHANT_2_1_PATH = path.join(ROOT, 'supabase', 'migrations', '20261201000000_merchant_2_1_logistics_and_policies.sql');
const MERCHANT_3_0_PATH = path.join(ROOT, 'supabase', 'migrations', '20261205000000_merchant_3_0_alpha_core.sql');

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

function sanitizeProdBaselineDump(rawDump) {
    return rawDump
        .replace(/^CREATE SCHEMA public;$/m, () => 'CREATE SCHEMA IF NOT EXISTS public;')
        .replace(/^ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin\b.*$/gm, () => '')
        .replace(
            /^CREATE TRIGGER trigger_push_on_insert\b.*$/gm,
            () => `
CREATE OR REPLACE FUNCTION public._rc_test_legacy_trigger_noop() RETURNS trigger
LANGUAGE plpgsql AS $rc_noop$
BEGIN
    RETURN NEW;
END;
$rc_noop$;
CREATE TRIGGER trigger_push_on_insert
    AFTER INSERT ON public.notificacoes_push_queue
    FOR EACH ROW EXECUTE FUNCTION public._rc_test_legacy_trigger_noop();
            `.trim()
        );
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
    assert.ok(fs.existsSync(PROD_SCHEMA_DUMP_PATH), `Schema baseline de producao nao encontrado em ${PROD_SCHEMA_DUMP_PATH}`);

    const rawProdSchema = fs.readFileSync(PROD_SCHEMA_DUMP_PATH, 'utf8');
    const safeBaselineSql = sanitizeProdBaselineDump(rawProdSchema);
    const hotfixSql = fs.readFileSync(HOTFIX_MIGRATION_PATH, 'utf8');
    const rollbackSql = fs.readFileSync(HOTFIX_ROLLBACK_PATH, 'utf8');
    const auditSql = fs.readFileSync(AUDIT_SQL_PATH, 'utf8');
    const merchant21Sql = fs.readFileSync(MERCHANT_2_1_PATH, 'utf8');
    const merchant30Sql = fs.readFileSync(MERCHANT_3_0_PATH, 'utf8');

    const mainTableCountBefore = execPsql(
        'postgres',
        "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r';"
    );

    const disposableDb = `gringa_hotfix_rc_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
    const scenarios = [];

    console.log(`\n[Hotfix 1.0 RC Verify] Criando banco descartavel isolado a partir de schema_producao.sql: ${disposableDb}`);

    try {
        execPsql('postgres', `CREATE DATABASE ${disposableDb};`);

        // Stubs minimos de schemas gerenciados (exclusivo deste banco descartavel)
        execPsql(
            disposableDb,
            `
            CREATE SCHEMA IF NOT EXISTS extensions;
            CREATE EXTENSION IF NOT EXISTS "uuid-ossp" SCHEMA extensions;
            CREATE EXTENSION IF NOT EXISTS "pgcrypto" SCHEMA extensions;
            CREATE SCHEMA IF NOT EXISTS auth;
            CREATE TABLE IF NOT EXISTS auth.users (id uuid PRIMARY KEY);
            CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid; $$;
            CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
                SELECT COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), 'anon');
            $$;
            DO $$
            BEGIN
                IF NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
                    CREATE PUBLICATION supabase_realtime;
                END IF;
            END $$;
            `
        );

        execPsql(disposableDb, safeBaselineSql);

        // Descobre colunas reais de notificacoes_push_queue no baseline de producao
        const notifCols = parseJsonResult(
            execPsql(
                disposableDb,
                `
                SELECT jsonb_agg(column_name ORDER BY ordinal_position)
                FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'notificacoes_push_queue';
                `
            )
        );
        const hasOrigemCol = Array.isArray(notifCols) && notifCols.includes('origem');
        const linkCol = Array.isArray(notifCols) && notifCols.includes('link_url') ? 'link_url' : 'link';

        // Seed sintetico fiel ao diagnostico real de producao:
        // 30 notificacoes (15 aprovado, 15 enviando; 23 manual, 7 origem NULL) + 4 inscricoes push + catalogo + rifa + cupom
        execPsql(
            disposableDb,
            `
            INSERT INTO public.campanhas (id, nome_campanha, banner_imagem_url, banner_link, cor_fundo_site, cor_texto_principal, cor_destaque_botoes)
            VALUES (1, 'Campanha RC Teste', 'https://example.invalid/banner.jpg', '/loja', '#000000', '#FFFFFF', '#FF6600')
            ON CONFLICT (id) DO NOTHING;

            INSERT INTO public.configuracoes_site (id, campanha_ativa_id, notificacoes_push_ativas, frete_ativo, superfrete_token, correios_usuario, correios_senha, cep_origem)
            VALUES (1, 1, false, true, NULL, NULL, NULL, '01001000')
            ON CONFLICT (id) DO UPDATE SET campanha_ativa_id = 1;

            INSERT INTO public.categorias (id, nome) VALUES (1, 'Solda') ON CONFLICT (id) DO NOTHING;
            INSERT INTO public.produtos (id, nome, slug, descricao, preco, em_estoque, categoria_id)
            VALUES (1, 'Mascara RC', 'mascara-rc', 'Descricao RC', 399.90, true, 1)
            ON CONFLICT (id) DO NOTHING;

            INSERT INTO public.configuracoes (chave, valor, descricao)
            VALUES
                ('dias_novo', '30', 'Janela publico'),
                ('segredo_interno_teste', 'valor_privado_nao_expor', 'Interno')
            ON CONFLICT (chave) DO NOTHING;

            INSERT INTO public.b2b_assets (section, title, url)
            VALUES ('galeria', 'Asset B2B Publico', 'https://example.invalid/b2b.jpg');
            INSERT INTO public.galeria_b2b (url, ordem)
            VALUES ('https://example.invalid/galeria-privada.jpg', 1);

            INSERT INTO public.cupons (codigo, tipo_desconto, valor_desconto, limite_uso, usos_atuais, ativo)
            VALUES ('CUPOMRC10', 'percentual', 10, 5, 0, true);

            INSERT INTO public.rifas (id, nome_premio, descricao, preco_numero, total_numeros, status)
            VALUES (1, 'Mascara Rifa RC', 'Descricao sintetica rifa RC', 10.00, 100, 'ativa')
            ON CONFLICT (id) DO NOTHING;
            INSERT INTO public.premios (id, rifa_id, ordem, descricao, vencedor_nome, vencedor_numero, vencedor_telefone)
            VALUES (1, 1, 1, '1o Premio', 'Cliente Sintetico', 7, '(11) 99999-0000')
            ON CONFLICT (id) DO NOTHING;
            INSERT INTO public.participantes_rifa (rifa_id, nome, telefone, numeros_escolhidos, status_pagamento, total_pago)
            VALUES (1, 'Participante Sintetico', '(11) 98888-1111', ARRAY[7], 'pago', 10.00);

            SELECT setval(pg_get_serial_sequence('public.rifas', 'id'), COALESCE((SELECT max(id) FROM public.rifas), 1));
            SELECT setval(pg_get_serial_sequence('public.premios', 'id'), COALESCE((SELECT max(id) FROM public.premios), 1));

            -- 30 notificacoes historicas sinteticas (15 aprovado, 15 enviando; 23 manual, 7 NULL)
            INSERT INTO public.notificacoes_push_queue (titulo, mensagem, ${linkCol}, status${hasOrigemCol ? ', origem' : ''})
            SELECT
                'Notificacao Historica ' || g,
                'Mensagem sintetica ' || g,
                '/loja',
                CASE WHEN g <= 15 THEN 'aprovado' ELSE 'enviando' END${hasOrigemCol ? `, CASE WHEN g <= 23 THEN 'manual' ELSE NULL END` : ''}
            FROM generate_series(1, 30) AS g;

            -- 4 inscricoes push historicas sinteticas no formato de producao (keys jsonb)
            INSERT INTO public.push_subscriptions (endpoint, keys, user_agent)
            SELECT
                'https://push.example.invalid/sub/' || g,
                jsonb_build_object('auth', 'auth_rc_' || g, 'p256dh', 'p256dh_rc_' || g),
                'Mozilla/5.0 RC Synthetic'
            FROM generate_series(1, 4) AS g;
            `
        );

        // Cenario 1: Pre-Hotfix compatibilidade transitória (codigo novo x banco pre-Hotfix)
        const preHotfixState = parseJsonResult(
            execPsql(
                disposableDb,
                `
                SELECT jsonb_build_object(
                    'has_public_view', to_regclass('public.configuracoes_site_publica') IS NOT NULL,
                    'has_legacy_trigger', EXISTS (
                        SELECT 1 FROM pg_trigger t
                        JOIN pg_class c ON c.oid = t.tgrelid
                        WHERE c.relname = 'notificacoes_push_queue' AND t.tgname = 'trigger_push_on_insert'
                    ),
                    'notif_count', (SELECT count(*) FROM public.notificacoes_push_queue),
                    'sub_count', (SELECT count(*) FROM public.push_subscriptions)
                );
                `
            )
        );
        assert.equal(preHotfixState.has_public_view, false);
        assert.equal(preHotfixState.has_legacy_trigger, true);
        assert.equal(preHotfixState.notif_count, 30);
        assert.equal(preHotfixState.sub_count, 4);

        const preHotfixAnonFallback = execPsql(
            disposableDb,
            `
            BEGIN;
            SET LOCAL ROLE anon;
            SELECT campanha_ativa_id FROM public.configuracoes_site LIMIT 1;
            RESET ROLE;
            COMMIT;
            `
        );
        assert.equal(lastNonEmptyLine(preHotfixAnonFallback), '1');
        scenarios.push('1. Pre-Hotfix baseline + fallback transitorio de configuracoes_site OK');

        // Simula concessao antiga direta por coluna antes do Hotfix 1.0
        execPsql(
            disposableDb,
            `
            GRANT SELECT (superfrete_token, correios_senha) ON public.configuracoes_site TO PUBLIC, anon, authenticated;
            `
        );

        // Cenario 2: Aplicacao do Hotfix 1.0 e Idempotencia (2x consecutivas)
        execPsql(disposableDb, hotfixSql);
        execPsql(disposableDb, hotfixSql);
        scenarios.push('2. Aplicacao Hotfix 1.0 + Idempotencia (2x consecutivas) exit 0');

        // Cenario 3: Auditoria read-only pos-Hotfix passa 100%
        execPsql(disposableDb, auditSql);
        const postAuditMetrics = parseJsonResult(
            execPsql(
                disposableDb,
                `
                SELECT jsonb_build_object(
                    'legacy_triggers', (
                        SELECT count(*) FROM pg_trigger t
                        JOIN pg_class c ON c.oid = t.tgrelid
                        JOIN pg_namespace n ON n.oid = c.relnamespace
                        WHERE n.nspname = 'public' AND NOT t.tgisinternal AND t.tgname = 'trigger_push_on_insert'
                    ),
                    'exposed_secret_cols', (
                        SELECT count(*) FROM pg_attribute a
                        JOIN pg_class c ON c.oid = a.attrelid
                        JOIN pg_namespace n ON n.oid = c.relnamespace
                        WHERE n.nspname = 'public' AND c.relname = 'configuracoes_site'
                          AND a.attname IN ('superfrete_token', 'correios_usuario', 'correios_senha', 'cep_origem')
                          AND a.attnum > 0 AND NOT a.attisdropped
                          AND (has_column_privilege('anon', c.oid, a.attnum, 'SELECT')
                               OR has_column_privilege('authenticated', c.oid, a.attnum, 'SELECT'))
                    ),
                    'exposed_funcs', (
                        SELECT count(*) FROM pg_proc p
                        JOIN pg_namespace n ON n.oid = p.pronamespace
                        WHERE n.nspname = 'public'
                          AND p.proname <> '_rc_test_legacy_trigger_noop'
                          AND (has_function_privilege('public', p.oid, 'EXECUTE')
                               OR has_function_privilege('anon', p.oid, 'EXECUTE')
                               OR has_function_privilege('authenticated', p.oid, 'EXECUTE'))
                    ),
                    'exposed_sequences', (
                        SELECT count(*) FROM pg_class c
                        JOIN pg_namespace n ON n.oid = c.relnamespace
                        WHERE n.nspname = 'public' AND c.relkind = 'S'
                          AND (has_sequence_privilege('anon', c.oid, 'USAGE')
                               OR has_sequence_privilege('anon', c.oid, 'SELECT')
                               OR has_sequence_privilege('authenticated', c.oid, 'USAGE')
                               OR has_sequence_privilege('authenticated', c.oid, 'SELECT'))
                    ),
                    'realtime_participantes', EXISTS (
                        SELECT 1 FROM pg_publication_tables
                        WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'participantes_rifa'
                    ),
                    'galeria_b2b_exposed', (
                        SELECT has_table_privilege('anon', 'public.galeria_b2b', 'SELECT')
                            OR has_table_privilege('authenticated', 'public.galeria_b2b', 'SELECT')
                    )
                );
                `
            )
        );
        assert.equal(postAuditMetrics.legacy_triggers, 0);
        assert.equal(postAuditMetrics.exposed_secret_cols, 0);
        assert.equal(postAuditMetrics.exposed_funcs, 0);
        assert.equal(postAuditMetrics.exposed_sequences, 0);
        assert.equal(postAuditMetrics.realtime_participantes, false);
        assert.equal(postAuditMetrics.galeria_b2b_exposed, false);
        scenarios.push('3. Auditoria read-only pos-Hotfix zerou triggers, credenciais, RPCs, sequencias, realtime PII e galeria_b2b');

        // Cenario 4: Preservacao integral das 30 notificacoes e 4 inscricoes + fluxo sintetico
        const preservedCounts = parseJsonResult(
            execPsql(
                disposableDb,
                `
                SELECT jsonb_build_object(
                    'notif_total', (SELECT count(*) FROM public.notificacoes_push_queue),
                    'notif_aprovado', (SELECT count(*) FROM public.notificacoes_push_queue WHERE status = 'aprovado'),
                    'notif_enviando', (SELECT count(*) FROM public.notificacoes_push_queue WHERE status = 'enviando'),
                    ${hasOrigemCol ? "'notif_manual', (SELECT count(*) FROM public.notificacoes_push_queue WHERE origem = 'manual')," : ''}
                    ${hasOrigemCol ? "'notif_origem_null', (SELECT count(*) FROM public.notificacoes_push_queue WHERE origem IS NULL)," : ''}
                    'subs_total', (SELECT count(*) FROM public.push_subscriptions)
                );
                `
            )
        );
        assert.equal(preservedCounts.notif_total, 30);
        assert.equal(preservedCounts.notif_aprovado, 15);
        assert.equal(preservedCounts.notif_enviando, 15);
        if (hasOrigemCol) {
            assert.equal(preservedCounts.notif_manual, 23);
            assert.equal(preservedCounts.notif_origem_null, 7);
        }
        assert.equal(preservedCounts.subs_total, 4);

        // Fluxo sintetico como service_role (sem trigger externo) e limpeza imediata
        const pushSynth = parseJsonResult(
            execPsql(
                disposableDb,
                `
                BEGIN;
                SET LOCAL ROLE service_role;
                WITH ins_notif AS (
                    INSERT INTO public.notificacoes_push_queue (titulo, mensagem, ${linkCol}, status)
                    VALUES ('Teste Sintetico RC', 'Sem trigger externo', '/loja', 'aprovado')
                    RETURNING id
                ),
                ups_sub AS (
                    INSERT INTO public.push_subscriptions (endpoint, keys, user_agent)
                    VALUES ('https://push.example.invalid/rc-synth', '{"auth":"a1","p256dh":"p1"}'::jsonb, 'RC Test Agent')
                    ON CONFLICT (endpoint) DO UPDATE SET user_agent = EXCLUDED.user_agent
                    RETURNING id
                )
                SELECT jsonb_build_object(
                    'notif_id', (SELECT id FROM ins_notif),
                    'sub_id', (SELECT id FROM ups_sub)
                );
                ROLLBACK;
                `
            )
        );
        assert.ok(pushSynth.notif_id > 0);
        assert.ok(pushSynth.sub_id > 0);
        scenarios.push('4. 30 notificacoes (15 aprovado / 15 enviando) e 4 inscricoes preservadas + fluxo sintetico OK');

        // Cenario 5: Compatibilidade transitoria pos-Hotfix (codigo antigo >= 811445b e codigo novo)
        for (const role of ['anon', 'authenticated']) {
            const oldCodeCampaign = execPsql(
                disposableDb,
                `BEGIN; SET LOCAL ROLE ${role}; SELECT campanha_ativa_id FROM public.configuracoes_site LIMIT 1; RESET ROLE; COMMIT;`
            );
            assert.equal(lastNonEmptyLine(oldCodeCampaign), '1');

            const newCodeCampaign = execPsql(
                disposableDb,
                `BEGIN; SET LOCAL ROLE ${role}; SELECT campanha_ativa_id FROM public.configuracoes_site_publica LIMIT 1; RESET ROLE; COMMIT;`
            );
            assert.equal(lastNonEmptyLine(newCodeCampaign), '1');

            const diasNovoCount = execPsql(
                disposableDb,
                `BEGIN; SET LOCAL ROLE ${role}; SELECT count(*) FROM public.configuracoes; RESET ROLE; COMMIT;`
            );
            assert.equal(lastNonEmptyLine(diasNovoCount), '1');

            const blockedCheck = parseJsonResult(
                execPsql(
                    disposableDb,
                    `
                    DO $$
                    DECLARE
                        v_secret_err text := '';
                        v_galeria_err text := '';
                        v_winner_err text := '';
                        v_rpc_err text := '';
                    BEGIN
                        EXECUTE 'SET LOCAL ROLE ' || quote_ident('${role}');
                        BEGIN
                            PERFORM superfrete_token FROM public.configuracoes_site LIMIT 1;
                        EXCEPTION WHEN insufficient_privilege THEN
                            v_secret_err := SQLSTATE;
                        END;
                        BEGIN
                            PERFORM 1 FROM public.galeria_b2b LIMIT 1;
                        EXCEPTION WHEN insufficient_privilege THEN
                            v_galeria_err := SQLSTATE;
                        END;
                        BEGIN
                            PERFORM vencedor_nome FROM public.premios LIMIT 1;
                        EXCEPTION WHEN insufficient_privilege THEN
                            v_winner_err := SQLSTATE;
                        END;
                        BEGIN
                            PERFORM public.admin_delete_raffle(1);
                        EXCEPTION WHEN insufficient_privilege THEN
                            v_rpc_err := SQLSTATE;
                        END;
                        RESET ROLE;
                        IF v_secret_err <> '42501' OR v_galeria_err <> '42501' OR v_winner_err <> '42501' OR v_rpc_err <> '42501' THEN
                            RAISE EXCEPTION 'Falha de bloqueio %: secret=% galeria=% winner=% rpc=%', '${role}', v_secret_err, v_galeria_err, v_winner_err, v_rpc_err;
                        END IF;
                    END $$;
                    `
                )
            );
            void blockedCheck;
        }

        // service_role executa increment_coupon_usage no schema de producao
        const couponRes = parseJsonResult(
            execPsql(
                disposableDb,
                `
                BEGIN;
                SET LOCAL ROLE service_role;
                SELECT public.increment_coupon_usage('CUPOMRC10');
                RESET ROLE;
                COMMIT;
                `
            )
        );
        assert.equal(couponRes.success, true);
        assert.equal(couponRes.count, 1);
        scenarios.push('5. Compatibilidade transitoria pos-Hotfix (codigo antigo/novo, anon/auth bloqueados 42501, service_role OK)');

        // Cenario 8: Privilegios efetivos herdados por role + default privileges globais em funcoes futuras
        const privHardeningCheck = parseJsonResult(
            execPsql(
                disposableDb,
                `
                BEGIN;
                CREATE ROLE _rc_inherited_anon INHERIT;
                GRANT anon TO _rc_inherited_anon;
                CREATE FUNCTION public._rc_future_fn() RETURNS int LANGUAGE sql AS $$ SELECT 1; $$;
                SELECT jsonb_build_object(
                    'inherited_secret_col', has_column_privilege('_rc_inherited_anon', 'public.configuracoes_site', 'superfrete_token', 'SELECT'),
                    'inherited_public_col', has_column_privilege('_rc_inherited_anon', 'public.configuracoes_site', 'campanha_ativa_id', 'SELECT'),
                    'col_priv_rows_secret', (
                        SELECT count(*) FROM information_schema.column_privileges
                        WHERE table_schema = 'public' AND table_name = 'configuracoes_site'
                          AND column_name IN ('superfrete_token', 'correios_usuario', 'correios_senha', 'cep_origem')
                          AND grantee IN ('PUBLIC', 'anon', 'authenticated')
                    ),
                    'future_fn_public', has_function_privilege('public', 'public._rc_future_fn()', 'EXECUTE'),
                    'future_fn_anon', has_function_privilege('anon', 'public._rc_future_fn()', 'EXECUTE'),
                    'future_fn_auth', has_function_privilege('authenticated', 'public._rc_future_fn()', 'EXECUTE'),
                    'future_fn_svc', has_function_privilege('service_role', 'public._rc_future_fn()', 'EXECUTE')
                );
                ROLLBACK;
                `
            )
        );
        assert.equal(privHardeningCheck.inherited_secret_col, false);
        assert.equal(privHardeningCheck.inherited_public_col, true);
        assert.equal(privHardeningCheck.col_priv_rows_secret, 0);
        assert.equal(privHardeningCheck.future_fn_public, false);
        assert.equal(privHardeningCheck.future_fn_anon, false);
        assert.equal(privHardeningCheck.future_fn_auth, false);
        assert.equal(privHardeningCheck.future_fn_svc, true);
        scenarios.push('8. Revogacao explicita de colunas, heranca de role e default ACL global de funcoes OK');

        // Cenario 9: Rifas (status pausada, protecao de premios sorteados, validacao de numero vencedor)
        const raffleHardeningRes = execPsql(
            disposableDb,
            `
            DO $$
            DECLARE
                v_rifa_id integer;
                v_p1_id integer;
                v_p2_id integer;
                v_part1_id bigint;
                v_err text := '';
            BEGIN
                PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);

                -- Cria rifa com 2 premios e status 'pausada' suportado pela constraint
                v_rifa_id := public.admin_save_raffle_with_prizes(
                    '{"nome_premio":"Rifa Hardening","descricao":"Teste integridade","preco_numero":10,"total_numeros":50,"status":"pausada"}'::jsonb,
                    '[{"descricao":"1o Premio"},{"descricao":"2o Premio"}]'::jsonb
                );
                UPDATE public.rifas SET status = 'ativa' WHERE id = v_rifa_id;

                SELECT id INTO v_p1_id FROM public.premios WHERE rifa_id = v_rifa_id AND ordem = 1;
                SELECT id INTO v_p2_id FROM public.premios WHERE rifa_id = v_rifa_id AND ordem = 2;

                SELECT participante_id INTO v_part1_id
                FROM public.reservar_numeros_rifa(v_rifa_id, ARRAY[10, 11], 'Comprador A', '11999998888');
                PERFORM public.admin_update_participant_status(v_rifa_id, v_part1_id::integer, 'pago');

                -- Define numero 10 como vencedor do 1o premio
                PERFORM public.admin_set_raffle_winner_by_number(v_rifa_id, v_p1_id, 10);

                -- Impede cancelar participante cujo numero ja foi sorteado
                BEGIN
                    PERFORM public.admin_update_participant_status(v_rifa_id, v_part1_id::integer, 'cancelado');
                    RAISE EXCEPTION 'FALHA: permitiu cancelar participante vencedor';
                EXCEPTION WHEN OTHERS THEN
                    IF SQLERRM NOT LIKE '%já foi sorteado%' THEN RAISE; END IF;
                END;

                -- Impede remover premio ja sorteado via admin_save_raffle_with_prizes
                BEGIN
                    PERFORM public.admin_save_raffle_with_prizes(
                        jsonb_build_object('id', v_rifa_id, 'nome_premio', 'Rifa Hardening', 'descricao', 'Teste integridade', 'preco_numero', 10, 'total_numeros', 50, 'status', 'pausada'),
                        jsonb_build_array(jsonb_build_object('id', v_p2_id, 'descricao', '2o Premio'))
                    );
                    RAISE EXCEPTION 'FALHA: permitiu excluir premio ja sorteado';
                EXCEPTION WHEN OTHERS THEN
                    IF SQLERRM NOT LIKE '%já possui vencedor sorteado%' THEN RAISE; END IF;
                END;

                -- Impede numero fora do intervalo da rifa
                BEGIN
                    PERFORM public.admin_set_raffle_winner_by_number(v_rifa_id, v_p2_id, 50);
                    RAISE EXCEPTION 'FALHA: permitiu numero fora do intervalo';
                EXCEPTION WHEN OTHERS THEN
                    IF SQLERRM NOT LIKE '%fora do intervalo%' THEN RAISE; END IF;
                END;

                -- Impede reutilizar numero ja sorteado em outro premio
                BEGIN
                    PERFORM public.admin_set_raffle_winner_by_number(v_rifa_id, v_p2_id, 10);
                    RAISE EXCEPTION 'FALHA: permitiu numero repetido em segundo premio';
                EXCEPTION WHEN OTHERS THEN
                    IF SQLERRM NOT LIKE '%já foi sorteado em outro prêmio%' THEN RAISE; END IF;
                END;

                -- Numero pago valido (11) fecha o 2o premio e finaliza a rifa
                PERFORM public.admin_set_raffle_winner_by_number(v_rifa_id, v_p2_id, 11);
                IF (SELECT status FROM public.rifas WHERE id = v_rifa_id) <> 'finalizada' THEN
                    RAISE EXCEPTION 'FALHA: rifa nao foi finalizada ao sortear ultimo premio';
                END IF;
            END $$;
            SELECT 'RAFFLE_HARDENING_OK';
            `
        );
        assert.match(raffleHardeningRes, /RAFFLE_HARDENING_OK/);
        scenarios.push('9. Rifas: status pausada, protecao de premios/vencedores e validacao comercial OK');

        // Cenario 10: Concorrencia real em reservar_numeros_rifa (2 conexoes paralelas para mesmo numero)
        const concRifaId = execPsql(
            disposableDb,
            `
            SELECT public.admin_save_raffle_with_prizes(
                '{"nome_premio":"Rifa Concorrencia","descricao":"Teste paralelo","preco_numero":10,"total_numeros":50,"status":"ativa"}'::jsonb,
                '[{"descricao":"Premio Unico"}]'::jsonb
            );
            `
        );
        const [conc1, conc2] = await Promise.allSettled([
            execPsqlAsync(
                disposableDb,
                `SELECT participante_id FROM public.reservar_numeros_rifa(${concRifaId}, ARRAY[25], 'Cliente Um', '11911112222');`
            ),
            execPsqlAsync(
                disposableDb,
                `SELECT participante_id FROM public.reservar_numeros_rifa(${concRifaId}, ARRAY[25], 'Cliente Dois', '11933334444');`
            ),
        ]);
        const concFulfilled = [conc1, conc2].filter((r) => r.status === 'fulfilled');
        const concRejected = [conc1, conc2].filter((r) => r.status === 'rejected');
        assert.equal(concFulfilled.length, 1, 'Exatamente 1 reserva concorrente do mesmo numero deve vencer');
        assert.equal(concRejected.length, 1, 'A segunda reserva concorrente do mesmo numero deve falhar');
        scenarios.push('10. Concorrencia real em reservar_numeros_rifa (exatamente 1 vencedor) OK');

        // Cenario 6: Validacao do Rollback Seguro
        execPsql(disposableDb, rollbackSql);
        const rollbackChecks = parseJsonResult(
            execPsql(
                disposableDb,
                `
                SELECT jsonb_build_object(
                    'has_public_view', to_regclass('public.configuracoes_site_publica') IS NOT NULL,
                    'has_legacy_trigger', EXISTS (
                        SELECT 1 FROM pg_trigger t
                        JOIN pg_class c ON c.oid = t.tgrelid
                        JOIN pg_namespace n ON n.oid = c.relnamespace
                        WHERE n.nspname = 'public' AND t.tgname = 'trigger_push_on_insert'
                    ),
                    'realtime_participantes', EXISTS (
                        SELECT 1 FROM pg_publication_tables
                        WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'participantes_rifa'
                    ),
                    'exposed_secret_cols', (
                        SELECT count(*) FROM pg_attribute a
                        JOIN pg_class c ON c.oid = a.attrelid
                        JOIN pg_namespace n ON n.oid = c.relnamespace
                        WHERE n.nspname = 'public' AND c.relname = 'configuracoes_site'
                          AND a.attname IN ('superfrete_token', 'correios_usuario', 'correios_senha', 'cep_origem')
                          AND a.attnum > 0 AND NOT a.attisdropped
                          AND (has_column_privilege('anon', c.oid, a.attnum, 'SELECT')
                               OR has_column_privilege('authenticated', c.oid, a.attnum, 'SELECT'))
                    ),
                    'exposed_admin_rpcs', (
                        SELECT count(*) FROM pg_proc p
                        JOIN pg_namespace n ON n.oid = p.pronamespace
                        WHERE n.nspname = 'public'
                          AND p.proname LIKE 'admin_%'
                          AND (has_function_privilege('public', p.oid, 'EXECUTE')
                               OR has_function_privilege('anon', p.oid, 'EXECUTE')
                               OR has_function_privilege('authenticated', p.oid, 'EXECUTE'))
                    ),
                    'notif_total', (SELECT count(*) FROM public.notificacoes_push_queue),
                    'subs_total', (SELECT count(*) FROM public.push_subscriptions)
                );
                `
            )
        );
        assert.equal(rollbackChecks.has_public_view, false);
        assert.equal(rollbackChecks.has_legacy_trigger, false);
        assert.equal(rollbackChecks.realtime_participantes, false);
        assert.equal(rollbackChecks.exposed_secret_cols, 0);
        assert.equal(rollbackChecks.exposed_admin_rpcs, 0);
        assert.equal(rollbackChecks.notif_total, 30);
        assert.equal(rollbackChecks.subs_total, 4);

        const rollbackAnonCampaign = execPsql(
            disposableDb,
            `BEGIN; SET LOCAL ROLE anon; SELECT campanha_ativa_id FROM public.configuracoes_site LIMIT 1; RESET ROLE; COMMIT;`
        );
        assert.equal(lastNonEmptyLine(rollbackAnonCampaign), '1');
        scenarios.push('6. Rollback seguro validado (sem restaurar trigger, credenciais, realtime PII ou RPCs; 30+4 preservados)');

        // Cenario 7: Reaplicacao Hotfix 1.0 -> Merchant 2.1 -> Merchant 3.0 Alpha.3 em cadeia
        execPsql(disposableDb, hotfixSql);
        execPsql(disposableDb, merchant21Sql);
        execPsql(disposableDb, merchant30Sql);

        const chainCheck = parseJsonResult(
            execPsql(
                disposableDb,
                `
                SELECT jsonb_build_object(
                    'table_count', (
                        SELECT count(*) FROM pg_class c
                        JOIN pg_namespace n ON n.oid = c.relnamespace
                        WHERE n.nspname = 'public' AND c.relkind = 'r'
                    ),
                    'shipping_policies', (SELECT count(*) FROM public.shipping_policies),
                    'anon_shipping_mode', has_column_privilege('anon', 'public.produtos', 'shipping_mode', 'SELECT'),
                    'anon_shipping_policy_id', has_column_privilege('anon', 'public.produtos', 'shipping_policy_id', 'SELECT'),
                    'notif_total', (SELECT count(*) FROM public.notificacoes_push_queue),
                    'subs_total', (SELECT count(*) FROM public.push_subscriptions)
                );
                `
            )
        );
        assert.equal(chainCheck.table_count, 23);
        assert.equal(chainCheck.shipping_policies, 6);
        assert.equal(chainCheck.anon_shipping_mode, true);
        assert.equal(chainCheck.anon_shipping_policy_id, false);
        assert.equal(chainCheck.notif_total, 30);
        assert.equal(chainCheck.subs_total, 4);
        scenarios.push('7. Cadeia completa Hotfix 1.0 -> Merchant 2.1 -> Merchant 3.0 Alpha.3 OK (23 tabelas, 6 politicas, 30+4 preservados)');

        console.log('\n[Hotfix 1.0 RC Verify] Resultados:');
        for (const s of scenarios) {
            console.log(`  - [PASS] ${s}`);
        }
        console.log(`\n[Hotfix 1.0 RC Verify] TOTAL: ${scenarios.length}/${scenarios.length} cenarios PASS.`);
    } finally {
        try {
            execPsql('postgres', `DROP DATABASE IF EXISTS ${disposableDb} WITH (FORCE);`);
        } catch (cleanupErr) {
            console.error(`[Hotfix 1.0 RC Verify] Falha ao remover banco descartavel ${disposableDb}:`, cleanupErr);
            process.exitCode = 1;
        }
        const residualDbs = execPsql(
            'postgres',
            "SELECT count(*) FROM pg_database WHERE datname LIKE 'gringa_hotfix_rc_%';"
        );
        const mainTableCountAfter = execPsql(
            'postgres',
            "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r';"
        );
        assert.equal(residualDbs, '0', 'Banco descartavel RC residual nao foi removido.');
        assert.equal(mainTableCountAfter, mainTableCountBefore, 'Banco local principal postgres foi alterado.');
        console.log(
            `[Hotfix 1.0 RC Verify] Banco descartavel removido (residuais=${residualDbs}); banco local 'postgres' intacto (${mainTableCountAfter} tabelas).`
        );
    }
}

main().catch((err) => {
    console.error('[Hotfix 1.0 RC Verify] FALHA:', err);
    process.exit(1);
});
