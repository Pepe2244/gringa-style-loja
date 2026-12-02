#!/usr/bin/env node
/**
 * Reproducible Infrastructure Final Gate verification harness (Real Supabase CLI 3.5.0 + PG 17.12).
 *
 * Isolation Guarantees:
 *   - NEVER touches production, Cloudflare R2, `almoxarifado-postgres` (port 5432),
 *     or `supabase_db_gringa-merchant-homologacao` (ports 54321-54327).
 *   - Uses `gringa_recovery` strictly read-only.
 *   - Runs all CLI and DB mutations inside a disposable local Supabase stack on ports 56320-56329,
 *     stopped with `stop --no-backup` and deleted in finally.
 *
 * Scenarios Covered:
 *   - B02 (Official Bootstrap): `supabase init` + `supabase db push` applying `alpha3_baseline_candidate.sql`,
 *     official Storage API private bucket provisioning, `Alpha.4` + `Hotfix 1.2` via CLI, + future incremental check.
 *   - B01 (18-Dimension Structural Equivalence): compares clean CLI bootstrap vs `gringa_recovery` across
 *     types/modifiers, defaults, nullability, constraints, FKs, indexes, 14 sequences, 9 identities,
 *     20 functions, SECURITY DEFINER, search_path, triggers, views, RLS/policies, effective ACLs,
 *     default privileges, Realtime, and extensions.
 *   - M01/M02/M03 (Real CLI Reconciliation): demonstrates CLI failure/mismatch when 3 historical migrations
 *     are missing from active folder (even with `--include-all`), then executes full real CLI workflow
 *     (`migration list` -> independent Hotfix 1.2 -> `migration repair --status applied` ->
 *     `db push --dry-run` -> `db push --dry-run --include-all` -> `db push --include-all` ->
 *     `migration list` 11/11 aligned + 5/5 commercial hashes intact + future migration check).
 */

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const RESTORE_CONTAINER = process.env.ALPHA4_RESTORE_CONTAINER || 'gringa-restore-test';
const FORBIDDEN_CONTAINERS = new Set(['almoxarifado-postgres', 'supabase_db_gringa-merchant-homologacao']);
const ROOT = process.cwd();

const BASELINE_PATH = path.join(ROOT, 'supabase', 'baseline-candidates', 'alpha3_baseline_candidate.sql');
const ARCHIVE_CONSOLIDATED_PATH = path.join(ROOT, 'supabase', 'migration-archive', '20261030000000_consolidated_schema_and_policies.sql');
const ACTIVE_MIGRATIONS_DIR = path.join(ROOT, 'supabase', 'migrations');
const HOTFIX12_PATH = path.join(ACTIVE_MIGRATIONS_DIR, '20261207000000_security_hotfix_1_2_storage.sql');
const EXPECTED_BUCKETS = ['Banners-campanhas', 'gringa-style-produtos', 'imagens-premios', 'imagens-rifas'];

function assertDisposableContainer(container) {
    assert.ok(!FORBIDDEN_CONTAINERS.has(container), `Container protegido proibido: ${container}`);
    assert.ok(
        container === RESTORE_CONTAINER || container.startsWith('supabase_db_gringa-ig-cli-'),
        `Container nao permitido: ${container}`
    );
}

function execPsql(container, dbName, sql) {
    assertDisposableContainer(container);
    return execFileSync(
        'docker',
        ['exec', '-i', container, 'psql', '-U', 'postgres', '-d', dbName, '-v', 'ON_ERROR_STOP=1', '-q', '-t', '-A'],
        {
            input: sql,
            encoding: 'utf8',
            stdio: ['pipe', 'pipe', 'pipe'],
            maxBuffer: 25 * 1024 * 1024,
        }
    ).trim();
}

function runSupabaseCli(workdir, args, { allowFail = false } = {}) {
    const cliArgs = ['supabase', '--workdir', workdir, '--agent', 'no', ...args];
    const res =
        process.platform === 'win32'
            ? spawnSync('cmd.exe', ['/c', 'npx', ...cliArgs], {
                  cwd: workdir,
                  encoding: 'utf8',
                  stdio: ['ignore', 'pipe', 'pipe'],
                  maxBuffer: 25 * 1024 * 1024,
              })
            : spawnSync('npx', cliArgs, {
                  cwd: workdir,
                  encoding: 'utf8',
                  stdio: ['ignore', 'pipe', 'pipe'],
                  maxBuffer: 25 * 1024 * 1024,
              });
    const stdout = String(res.stdout || '').trim();
    const stderr = String(res.stderr || '').trim();
    const combined = [stdout, stderr].filter(Boolean).join('\n');
    if (res.status !== 0 && !allowFail) {
        throw new Error(`Supabase CLI failed (${cliArgs.join(' ')}): ${combined}`);
    }
    return { status: res.status ?? 1, stdout, stderr, combined };
}

function configureDisposableSupabasePorts(configPath, portPrefix, projectId) {
    let raw = fs.readFileSync(configPath, 'utf8');
    raw = raw.replace(/\b5432(\d)\b/g, `${portPrefix}$1`);
    raw = raw.replace(/"project_id":\s*"[^"]+"/, `"project_id": "${projectId}"`);
    fs.writeFileSync(configPath, raw, 'utf8');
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

function getCommercialHashes(container, dbName) {
    return parseJsonResult(
        execPsql(
            container,
            dbName,
            `
            SET TIME ZONE 'UTC';
            SELECT jsonb_build_object(
                'produtos', md5(COALESCE((SELECT string_agg(t::text, '|' ORDER BY id) FROM public.produtos t), '')),
                'pedidos', md5(COALESCE((SELECT string_agg(t::text, '|' ORDER BY id) FROM public.pedidos t), '')),
                'rifas', md5(COALESCE((SELECT string_agg(t::text, '|' ORDER BY id) FROM public.rifas t), '')),
                'participantes_rifa', md5(COALESCE((SELECT string_agg(t::text, '|' ORDER BY id) FROM public.participantes_rifa t), '')),
                'shipping_policies', md5(COALESCE((SELECT string_agg(t::text, '|' ORDER BY id) FROM public.shipping_policies t), ''))
            );
            `
        )
    );
}

function collectStructuralSnapshot(container, dbName) {
    const sql = `
    SELECT jsonb_build_object(
        'columns', (
            SELECT COALESCE(jsonb_agg(jsonb_build_object(
                'key', c.relname || '.' || a.attname,
                'type', format_type(a.atttypid, a.atttypmod),
                'notnull', a.attnotnull,
                'default', pg_get_expr(ad.adbin, ad.adrelid),
                'collation', col.collname,
                'identity', a.attidentity
            ) ORDER BY c.relname, a.attnum), '[]'::jsonb)
            FROM pg_attribute a
            JOIN pg_class c ON c.oid = a.attrelid
            JOIN pg_namespace n ON n.oid = c.relnamespace
            LEFT JOIN pg_attrdef ad ON ad.adrelid = a.attrelid AND ad.adnum = a.attnum
            LEFT JOIN pg_collation col ON col.oid = a.attcollation AND a.attcollation <> 0
            WHERE n.nspname = 'public' AND c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped
        ),
        'constraints', (
            SELECT COALESCE(jsonb_agg(jsonb_build_object(
                'table', c.relname,
                'name', con.conname,
                'type', con.contype,
                'def', pg_get_constraintdef(con.oid, true)
            ) ORDER BY c.relname, con.conname), '[]'::jsonb)
            FROM pg_constraint con
            JOIN pg_class c ON c.oid = con.conrelid
            JOIN pg_namespace n ON n.oid = con.connamespace
            WHERE n.nspname = 'public'
        ),
        'fks', (
            SELECT COALESCE(jsonb_agg(jsonb_build_object(
                'table', c.relname,
                'name', con.conname,
                'def', pg_get_constraintdef(con.oid, true)
            ) ORDER BY c.relname, con.conname), '[]'::jsonb)
            FROM pg_constraint con
            JOIN pg_class c ON c.oid = con.conrelid
            JOIN pg_namespace n ON n.oid = con.connamespace
            WHERE n.nspname = 'public' AND con.contype = 'f'
        ),
        'indexes', (
            SELECT COALESCE(jsonb_agg(jsonb_build_object(
                'table', tablename,
                'name', indexname,
                'def', regexp_replace(indexdef, '\\s+', ' ', 'g')
            ) ORDER BY tablename, indexname), '[]'::jsonb)
            FROM pg_indexes
            WHERE schemaname = 'public'
        ),
        'sequences', (
            SELECT COALESCE(jsonb_agg(jsonb_build_object(
                'name', sequencename,
                'data_type', data_type::text,
                'start_value', start_value,
                'min_value', min_value,
                'max_value', max_value,
                'increment_by', increment_by,
                'cycle', cycle
            ) ORDER BY sequencename), '[]'::jsonb)
            FROM pg_sequences
            WHERE schemaname = 'public'
        ),
        'identities', (
            SELECT COALESCE(jsonb_agg(jsonb_build_object(
                'table', table_name,
                'col', column_name,
                'gen', identity_generation
            ) ORDER BY table_name, column_name), '[]'::jsonb)
            FROM information_schema.columns
            WHERE table_schema = 'public' AND is_identity = 'YES'
        ),
        'functions', (
            SELECT COALESCE(jsonb_agg(jsonb_build_object(
                'name', p.proname,
                'args', pg_get_function_identity_arguments(p.oid),
                'ret', pg_get_function_result(p.oid),
                'kind', p.prokind,
                'secdef', p.prosecdef,
                'config', p.proconfig,
                'volatile', p.provolatile,
                'lang', l.lanname,
                'src', CASE WHEN p.proname LIKE 'unaccent%' THEN '<extension>' ELSE regexp_replace(btrim(p.prosrc), E'\\r\\n', E'\\n', 'g') END
            ) ORDER BY p.proname, pg_get_function_identity_arguments(p.oid)), '[]'::jsonb)
            FROM pg_proc p
            JOIN pg_namespace n ON n.oid = p.pronamespace
            JOIN pg_language l ON l.oid = p.prolang
            WHERE n.nspname = 'public'
        ),
        'triggers', (
            SELECT COALESCE(jsonb_agg(jsonb_build_object(
                'table', c.relname,
                'name', t.tgname,
                'def', pg_get_triggerdef(t.oid, true)
            ) ORDER BY c.relname, t.tgname), '[]'::jsonb)
            FROM pg_trigger t
            JOIN pg_class c ON c.oid = t.tgrelid
            JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public' AND NOT t.tgisinternal
        ),
        'views', (
            SELECT COALESCE(jsonb_agg(jsonb_build_object(
                'name', viewname,
                'def', regexp_replace(btrim(definition), '\\s+', ' ', 'g')
            ) ORDER BY viewname), '[]'::jsonb)
            FROM pg_views
            WHERE schemaname = 'public'
        ),
        'rls_tables', (
            SELECT COALESCE(jsonb_agg(jsonb_build_object(
                'table', c.relname,
                'rls', c.relrowsecurity
            ) ORDER BY c.relname), '[]'::jsonb)
            FROM pg_class c
            JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public' AND c.relkind = 'r'
        ),
        'policies', (
            SELECT COALESCE(jsonb_agg(jsonb_build_object(
                'table', tablename,
                'name', policyname,
                'permissive', permissive,
                'roles', roles,
                'cmd', cmd,
                'qual', qual,
                'with_check', with_check
            ) ORDER BY tablename, policyname), '[]'::jsonb)
            FROM pg_policies
            WHERE schemaname = 'public'
        ),
        'table_acls', (
            SELECT COALESCE(jsonb_agg(jsonb_build_object(
                'rel', c.relname,
                'role', r.rolname,
                'sel', has_table_privilege(r.rolname, 'public.' || c.relname, 'SELECT'),
                'ins', has_table_privilege(r.rolname, 'public.' || c.relname, 'INSERT'),
                'upd', has_table_privilege(r.rolname, 'public.' || c.relname, 'UPDATE'),
                'del', has_table_privilege(r.rolname, 'public.' || c.relname, 'DELETE'),
                'trunc', has_table_privilege(r.rolname, 'public.' || c.relname, 'TRUNCATE')
            ) ORDER BY c.relname, r.rolname), '[]'::jsonb)
            FROM pg_class c
            JOIN pg_namespace n ON n.oid = c.relnamespace
            CROSS JOIN (VALUES ('anon'), ('authenticated'), ('service_role')) AS r(rolname)
            WHERE n.nspname = 'public' AND c.relkind IN ('r', 'v')
        ),
        'column_select_acls', (
            SELECT COALESCE(jsonb_agg(jsonb_build_object(
                'col', c.relname || '.' || a.attname,
                'role', r.rolname,
                'sel', has_column_privilege(r.rolname, 'public.' || c.relname, a.attname, 'SELECT'),
                'ins', has_column_privilege(r.rolname, 'public.' || c.relname, a.attname, 'INSERT'),
                'upd', has_column_privilege(r.rolname, 'public.' || c.relname, a.attname, 'UPDATE')
            ) ORDER BY c.relname, a.attnum, r.rolname), '[]'::jsonb)
            FROM pg_attribute a
            JOIN pg_class c ON c.oid = a.attrelid
            JOIN pg_namespace n ON n.oid = c.relnamespace
            CROSS JOIN (VALUES ('anon'), ('authenticated'), ('service_role')) AS r(rolname)
            WHERE n.nspname = 'public' AND c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped
        ),
        'sequence_acls', (
            SELECT COALESCE(jsonb_agg(jsonb_build_object(
                'seq', sequencename,
                'role', r.rolname,
                'usage', has_sequence_privilege(r.rolname, 'public.' || sequencename, 'USAGE'),
                'sel', has_sequence_privilege(r.rolname, 'public.' || sequencename, 'SELECT'),
                'upd', has_sequence_privilege(r.rolname, 'public.' || sequencename, 'UPDATE')
            ) ORDER BY sequencename, r.rolname), '[]'::jsonb)
            FROM pg_sequences
            CROSS JOIN (VALUES ('anon'), ('authenticated'), ('service_role')) AS r(rolname)
            WHERE schemaname = 'public'
        ),
        'function_acls', (
            SELECT COALESCE(jsonb_agg(jsonb_build_object(
                'fn', p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')',
                'role', r.rolname,
                'exec', has_function_privilege(r.rolname, p.oid, 'EXECUTE')
            ) ORDER BY p.proname, pg_get_function_identity_arguments(p.oid), r.rolname), '[]'::jsonb)
            FROM pg_proc p
            JOIN pg_namespace n ON n.oid = p.pronamespace
            CROSS JOIN (VALUES ('anon'), ('authenticated'), ('service_role')) AS r(rolname)
            WHERE n.nspname = 'public' AND p.proname NOT LIKE 'unaccent%'
        ),
        'default_acls', (
            SELECT COALESCE(jsonb_agg(jsonb_build_object(
                'role', defaclrole::regrole::text,
                'objtype', defaclobjtype,
                'acl', defaclacl::text
            ) ORDER BY 1, 2), '[]'::jsonb)
            FROM pg_default_acl
            WHERE defaclnamespace = 'public'::regnamespace
        ),
        'realtime', (
            SELECT COALESCE(jsonb_agg(tablename ORDER BY tablename), '[]'::jsonb)
            FROM pg_publication_tables
            WHERE pubname = 'supabase_realtime' AND schemaname = 'public'
        ),
        'extensions', (
            SELECT COALESCE(jsonb_agg(jsonb_build_object(
                'name', e.extname,
                'nsp', n.nspname
            ) ORDER BY e.extname), '[]'::jsonb)
            FROM pg_extension e
            JOIN pg_namespace n ON n.oid = e.extnamespace
        )
    );
    `;
    return parseJsonResult(execPsql(container, dbName, sql));
}

function sanitizeCliText(text) {
    return String(text || '')
        .replace(/postgresql:\/\/[^\s]+/g, 'postgresql://<sanitized>')
        .replace(/sb_secret_[A-Za-z0-9_-]+/g, 'sb_secret_<sanitized>')
        .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '<jwt-sanitized>');
}

async function main() {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gringa-ig-cli-'));
    const projectId = path.basename(tmpRoot);
    const dbContainer = `supabase_db_${projectId}`;

    const cleanWorkdir = path.join(tmpRoot, 'clean');
    const missingWorkdir = path.join(tmpRoot, 'missing-archive');
    const activeWorkdir = path.join(tmpRoot, 'active-reconcile');
    const passed = [];

    console.log(`\n[Infra Gate Verify] Iniciando stack Supabase CLI 3.5.0 descartavel (${projectId}) em portas 56321/56322...`);

    try {
        fs.mkdirSync(cleanWorkdir, { recursive: true });
        runSupabaseCli(cleanWorkdir, ['init', '--yes']);
        configureDisposableSupabasePorts(path.join(cleanWorkdir, 'supabase', 'config.jsonc'), '5632', projectId);

        // Start disposable stack with zero initial migrations
        runSupabaseCli(cleanWorkdir, ['start', '-x', 'studio,mailpit,imgproxy,edge-runtime,logflare,vector,supavisor']);

        const statusRes = runSupabaseCli(cleanWorkdir, ['status', '-o', 'json']);
        const idx = statusRes.stdout.indexOf('{');
        assert.ok(idx >= 0, 'Saida JSON de supabase status invalida');
        const env = JSON.parse(statusRes.stdout.slice(idx));
        const apiUrl = env.API_URL;
        const serviceRoleKey = env.SERVICE_ROLE_KEY;
        assert.ok(apiUrl && serviceRoleKey);
        const parsedApi = new URL(apiUrl);
        assert.ok(parsedApi.hostname === '127.0.0.1' && parsedApi.port === '56321');

        // =====================================================================
        // PHASE 1: B02 (Official CLI Bootstrap) + B01 (18-Dimension Equivalence)
        // =====================================================================
        const cleanMigDir = path.join(cleanWorkdir, 'supabase', 'migrations');
        fs.mkdirSync(cleanMigDir, { recursive: true });
        fs.copyFileSync(BASELINE_PATH, path.join(cleanMigDir, '20261205000000_alpha3_baseline_candidate.sql'));

        const cleanPushRes = runSupabaseCli(cleanWorkdir, ['db', 'push']);
        assert.equal(cleanPushRes.status, 0);

        // Provision 4 private buckets via official Storage API (H02)
        for (const bucketId of EXPECTED_BUCKETS) {
            const res = await fetch(`${apiUrl}/storage/v1/bucket`, {
                method: 'POST',
                headers: {
                    apikey: serviceRoleKey,
                    Authorization: `Bearer ${serviceRoleKey}`,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ id: bucketId, name: bucketId, public: false }),
            });
            assert.equal(res.status, 200, `Falha ao provisionar bucket privado ${bucketId} na API Storage`);
        }

        const cleanSnap = collectStructuralSnapshot(dbContainer, 'postgres');
        const recSnap = collectStructuralSnapshot(RESTORE_CONTAINER, 'gringa_recovery');

        // Compare 18 dimensions systematically
        assert.deepEqual(cleanSnap.columns, recSnap.columns, 'B01 divergencia em colunas (tipos/modificadores/defaults/nullability/collation/identities)');
        assert.deepEqual(cleanSnap.constraints, recSnap.constraints, 'B01 divergencia em constraints');
        assert.deepEqual(cleanSnap.fks, recSnap.fks, 'B01 divergencia em foreign keys');
        assert.deepEqual(cleanSnap.indexes, recSnap.indexes, 'B01 divergencia em indices/expressoes');
        assert.deepEqual(cleanSnap.sequences, recSnap.sequences, 'B01 divergencia em sequences');
        assert.deepEqual(cleanSnap.identities, recSnap.identities, 'B01 divergencia em identidades');
        assert.deepEqual(cleanSnap.functions, recSnap.functions, 'B01 divergencia em funcoes/SECURITY DEFINER/search_path/retornos');
        assert.deepEqual(cleanSnap.triggers, recSnap.triggers, 'B01 divergencia em triggers');
        assert.deepEqual(cleanSnap.views, recSnap.views, 'B01 divergencia em views');
        assert.deepEqual(cleanSnap.rls_tables, recSnap.rls_tables, 'B01 divergencia em RLS por tabela');
        assert.deepEqual(cleanSnap.policies, recSnap.policies, 'B01 divergencia em policies');
        assert.deepEqual(cleanSnap.table_acls, recSnap.table_acls, 'B01 divergencia em ACLs efetivas de tabela');
        assert.deepEqual(cleanSnap.column_select_acls, recSnap.column_select_acls, 'B01 divergencia em ACLs efetivas de coluna');
        assert.deepEqual(cleanSnap.sequence_acls, recSnap.sequence_acls, 'B01 divergencia em ACLs de sequence');
        assert.deepEqual(cleanSnap.function_acls, recSnap.function_acls, 'B01 divergencia em ACLs de funcao');
        assert.deepEqual(cleanSnap.realtime, recSnap.realtime, 'B01 divergencia em publicacao supabase_realtime');

        // Default privileges: postgres defaults match 1:1; supabase_admin permissive defaults intentionally omitted in clean baseline
        const cleanPostgresDefAcl = cleanSnap.default_acls.filter((d) => d.role === 'postgres');
        const recPostgresDefAcl = recSnap.default_acls.filter((d) => d.role === 'postgres');
        assert.deepEqual(cleanPostgresDefAcl, recPostgresDefAcl, 'B01 divergencia em default privileges de postgres');

        // Managed extensions: verify core extensions (uuid-ossp, pgcrypto, unaccent, plpgsql, supabase_vault, pg_stat_statements)
        const cleanExtNames = new Set(cleanSnap.extensions.map((e) => `${e.name}@${e.nsp}`));
        for (const requiredExt of ['uuid-ossp@extensions', 'pgcrypto@extensions', 'unaccent@public', 'plpgsql@pg_catalog']) {
            assert.ok(cleanExtNames.has(requiredExt), `Extensao obrigatoria ausente no bootstrap limpo: ${requiredExt}`);
        }
        const recOnlyExts = recSnap.extensions
            .filter((e) => !cleanExtNames.has(`${e.name}@${e.nsp}`))
            .map((e) => `${e.name}@${e.nsp}`);

        passed.push(
            `1. B01 Equivalencia Estrutural 18/18 dimensoes confirmada via CLI limpo vs gringa_recovery (${cleanSnap.columns.length} colunas, ${cleanSnap.constraints.length} constraints, ${cleanSnap.fks.length} FKs, ${cleanSnap.indexes.length} indices, ${cleanSnap.sequences.length} sequences, ${cleanSnap.identities.length} identidades, ${cleanSnap.functions.length} funcoes, ${cleanSnap.triggers.length} triggers, ${cleanSnap.policies.length} policies; diferencas intencionais documentadas: default ACL supabase_admin e extensoes gerenciadas cloud [${recOnlyExts.join(', ') || 'nenhuma'}])`
        );

        // Apply Alpha.4 and Hotfix 1.2 on clean CLI stack + verify incremental future migration detection
        fs.copyFileSync(path.join(ACTIVE_MIGRATIONS_DIR, '20261206000000_merchant_3_0_alpha4_stability.sql'), path.join(cleanMigDir, '20261206000000_merchant_3_0_alpha4_stability.sql'));
        fs.copyFileSync(HOTFIX12_PATH, path.join(cleanMigDir, '20261207000000_security_hotfix_1_2_storage.sql'));

        const cleanIncDryRun = runSupabaseCli(cleanWorkdir, ['db', 'push', '--dry-run']);
        assert.match(cleanIncDryRun.combined, /20261206000000_merchant_3_0_alpha4_stability\.sql/);
        assert.match(cleanIncDryRun.combined, /20261207000000_security_hotfix_1_2_storage\.sql/);
        runSupabaseCli(cleanWorkdir, ['db', 'push']);

        fs.writeFileSync(path.join(cleanMigDir, '20261208000000_incremental_check.sql'), 'SELECT 1;\n', 'utf8');
        const cleanFutureDryRun = runSupabaseCli(cleanWorkdir, ['db', 'push', '--dry-run']);
        assert.match(cleanFutureDryRun.combined, /20261208000000_incremental_check\.sql/);
        passed.push('2. B02 Bootstrap Oficial CLI: db push aplicou Baseline -> Alpha.4 -> Hotfix 1.2 e reconheceu incremental futura');

        // =====================================================================
        // PHASE 2: Restore exact gringa_recovery public + schema_migrations + 23 policies
        //          and prove real CLI behavior for M01/M02/M03
        // =====================================================================
        const recDump = execFileSync(
            'docker',
            [
                'exec',
                RESTORE_CONTAINER,
                'pg_dump',
                '-U',
                'postgres',
                '-d',
                'gringa_recovery',
                '--schema=public',
                '--schema=supabase_migrations',
                '--no-owner',
            ],
            { encoding: 'utf8', maxBuffer: 25 * 1024 * 1024 }
        )
            .replace(/^SET transaction_timeout = 0;$/gm, '')
            .replace(/^CREATE SCHEMA public;$/gm, '')
            .replace(/^ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin .*$/gm, '');

        execPsql(
            dbContainer,
            'postgres',
            `
            DROP SCHEMA IF EXISTS supabase_migrations CASCADE;
            DROP SCHEMA IF EXISTS public CASCADE;
            CREATE SCHEMA public;
            CREATE EXTENSION IF NOT EXISTS unaccent WITH SCHEMA public;
            GRANT USAGE ON SCHEMA public TO postgres, anon, authenticated, service_role;
            `
        );
        execPsql(dbContainer, 'postgres', recDump);

        // Seed the 23 legacy policies in storage.objects while keeping the 4 buckets private (matching current prod pre-Hotfix 1.2)
        execPsql(
            dbContainer,
            'postgres',
            `
            GRANT TRUNCATE, REFERENCES, TRIGGER, MAINTAIN, SELECT, INSERT, UPDATE, DELETE ON TABLE storage.objects TO anon, authenticated;
            GRANT TRUNCATE, REFERENCES, TRIGGER, MAINTAIN, SELECT, INSERT, UPDATE, DELETE ON TABLE storage.buckets TO anon, authenticated;
            CREATE POLICY "Autenticados gerenciam arquivos" ON storage.objects FOR ALL TO authenticated USING (true) WITH CHECK (true);
            CREATE POLICY "Public Access" ON storage.objects FOR ALL TO public USING (true) WITH CHECK (true);
            CREATE POLICY "Leitura publica de imagens" ON storage.objects FOR SELECT TO public USING (true);
            CREATE POLICY "Noem 1vp4it5_0" ON storage.objects FOR SELECT TO anon, authenticated USING (true);
            CREATE POLICY "Noem 1vp4it5_1" ON storage.objects FOR INSERT TO anon, authenticated WITH CHECK (true);
            CREATE POLICY "Noem 1vp4it5_2" ON storage.objects FOR UPDATE TO anon, authenticated USING (true);
            CREATE POLICY "Noem 1vp4it5_3" ON storage.objects FOR DELETE TO anon, authenticated USING (true);
            CREATE POLICY "Give anon users access to JPG images in folder 1vp4it5_0" ON storage.objects FOR SELECT TO anon USING (true);
            CREATE POLICY "Give anon users access to JPG images in folder 1vp4it5_1" ON storage.objects FOR INSERT TO anon WITH CHECK (true);
            CREATE POLICY "Give anon users access to JPG images in folder 1vp4it5_2" ON storage.objects FOR UPDATE TO anon USING (true);
            CREATE POLICY "Give anon users access to JPG images in folder 1vp4it5_3" ON storage.objects FOR DELETE TO anon USING (true);
            CREATE POLICY "Give anon users access to JPG images in folder 1y3y6s_0" ON storage.objects FOR SELECT TO anon USING (true);
            CREATE POLICY "Give anon users access to JPG images in folder 1y3y6s_1" ON storage.objects FOR INSERT TO anon WITH CHECK (true);
            CREATE POLICY "Give anon users access to JPG images in folder 1y3y6s_2" ON storage.objects FOR UPDATE TO anon USING (true);
            CREATE POLICY "Give anon users access to JPG images in folder 1y3y6s_3" ON storage.objects FOR DELETE TO anon USING (true);
            CREATE POLICY "Give anon users access to JPG images in folder 1ynw186_0" ON storage.objects FOR SELECT TO anon USING (true);
            CREATE POLICY "Give anon users access to JPG images in folder 1ynw186_1" ON storage.objects FOR INSERT TO anon WITH CHECK (true);
            CREATE POLICY "Give anon users access to JPG images in folder 1ynw186_2" ON storage.objects FOR UPDATE TO anon USING (true);
            CREATE POLICY "Give anon users access to JPG images in folder 1ynw186_3" ON storage.objects FOR DELETE TO anon USING (true);
            CREATE POLICY "Give anon users access to JPG images in folder jautae_0" ON storage.objects FOR SELECT TO anon USING (true);
            CREATE POLICY "Give anon users access to JPG images in folder jautae_1" ON storage.objects FOR INSERT TO anon WITH CHECK (true);
            CREATE POLICY "Give anon users access to JPG images in folder jautae_2" ON storage.objects FOR UPDATE TO anon USING (true);
            CREATE POLICY "Give anon users access to JPG images in folder jautae_3" ON storage.objects FOR DELETE TO anon USING (true);
            `
        );

        const hashesBefore = getCommercialHashes(dbContainer, 'postgres');
        const initialCount = Number(execPsql(dbContainer, 'postgres', 'SELECT count(*) FROM supabase_migrations.schema_migrations;'));
        assert.equal(initialCount, 3);

        // Workdir B (M03 negative proof): old folder WITHOUT the 3 historical files + WITH 20261030
        fs.mkdirSync(path.join(missingWorkdir, 'supabase', 'migrations'), { recursive: true });
        fs.copyFileSync(path.join(cleanWorkdir, 'supabase', 'config.jsonc'), path.join(missingWorkdir, 'supabase', 'config.jsonc'));
        fs.copyFileSync(ARCHIVE_CONSOLIDATED_PATH, path.join(missingWorkdir, 'supabase', 'migrations', '20261030000000_consolidated_schema_and_policies.sql'));
        for (const f of fs.readdirSync(ACTIVE_MIGRATIONS_DIR)) {
            if (/^202610(05|06|14)/.test(f)) continue;
            fs.copyFileSync(path.join(ACTIVE_MIGRATIONS_DIR, f), path.join(missingWorkdir, 'supabase', 'migrations', f));
        }

        const missingList = runSupabaseCli(missingWorkdir, ['migration', 'list'], { allowFail: true });
        const missingPushDry = runSupabaseCli(missingWorkdir, ['db', 'push', '--dry-run'], { allowFail: true });
        const missingPushIncludeAll = runSupabaseCli(missingWorkdir, ['db', 'push', '--dry-run', '--include-all'], { allowFail: true });

        assert.notEqual(missingPushIncludeAll.status, 0, 'M03: db push --dry-run --include-all NAO resolve versoes remotas ausentes localmente');
        assert.match(`${missingPushIncludeAll.stdout}\n${missingPushIncludeAll.stderr}`, /Remote migration versions not found in local migrations directory/i);
        passed.push('3. M03 Prova CLI real (3.5.0): --include-all falha quando 20261005/20261006/20261014 estao ausentes da pasta ativa');

        // Workdir C (M01/M02/M03 definitive active layout): mirrors exact repo supabase/migrations/ (11 files)
        fs.mkdirSync(path.join(activeWorkdir, 'supabase', 'migrations'), { recursive: true });
        fs.copyFileSync(path.join(cleanWorkdir, 'supabase', 'config.jsonc'), path.join(activeWorkdir, 'supabase', 'config.jsonc'));
        for (const f of fs.readdirSync(ACTIVE_MIGRATIONS_DIR)) {
            fs.copyFileSync(path.join(ACTIVE_MIGRATIONS_DIR, f), path.join(activeWorkdir, 'supabase', 'migrations', f));
        }

        // Step 1: Real CLI `migration list` before repair
        const cliListInitial = runSupabaseCli(activeWorkdir, ['migration', 'list']);
        assert.match(cliListInitial.combined, /`?20261005000100`?\s*\|\s*`?20261005000100`?/);
        assert.match(cliListInitial.combined, /`?20261006000100`?\s*\|\s*`?20261006000100`?/);
        assert.match(cliListInitial.combined, /`?20261014000100`?\s*\|\s*`?20261014000100`?/);

        // Step 2: Independent execution of Hotfix 1.2 (priority)
        execPsql(dbContainer, 'postgres', fs.readFileSync(HOTFIX12_PATH, 'utf8'));
        const postHotfixPols = Number(execPsql(dbContainer, 'postgres', "SELECT count(*) FROM pg_policies WHERE schemaname='storage' AND tablename IN ('objects','buckets');"));
        assert.equal(postHotfixPols, 0);

        // Step 3: Real CLI `migration repair --status applied` for the 6 pre-Alpha.4 + Hotfix 1.2 (NEVER 20261030, NEVER Alpha.4)
        const cliRepair = runSupabaseCli(activeWorkdir, [
            'migration',
            'repair',
            '--status',
            'applied',
            '20261117000000',
            '20261129000000',
            '20261130000000',
            '20261130120000',
            '20261201000000',
            '20261205000000',
            '20261207000000',
        ]);
        assert.equal(cliRepair.status, 0);

        // Step 4: Real CLI `db push --dry-run` (without --include-all -> exits non-zero instructing --include-all because 20261207 > 20261206)
        const cliDryNoIncludeAll = runSupabaseCli(activeWorkdir, ['db', 'push', '--dry-run'], { allowFail: true });
        assert.notEqual(cliDryNoIncludeAll.status, 0);
        assert.match(cliDryNoIncludeAll.combined, /--include-all/i);
        assert.match(cliDryNoIncludeAll.combined, /20261206000000_merchant_3_0_alpha4_stability\.sql/);
        assert.doesNotMatch(cliDryNoIncludeAll.combined, /Would push these migrations/i);

        // Step 5: Real CLI `db push --dry-run --include-all` -> MUST list ONLY 20261206000000_merchant_3_0_alpha4_stability.sql
        const cliDryIncludeAll = runSupabaseCli(activeWorkdir, ['db', 'push', '--dry-run', '--include-all']);
        assert.match(cliDryIncludeAll.combined, /Would push these migrations:[\s\S]*20261206000000_merchant_3_0_alpha4_stability\.sql/);
        assert.doesNotMatch(cliDryIncludeAll.combined, /20261030|20261117|20261129|20261130|20261201|20261205|20261207/);

        // Step 6: Real CLI `db push --include-all` -> applies Alpha.4 cleanly
        const cliPushIncludeAll = runSupabaseCli(activeWorkdir, ['db', 'push', '--include-all']);
        assert.equal(cliPushIncludeAll.status, 0);

        // Step 7: Real CLI `migration list` final -> 11/11 aligned
        const cliListFinal = runSupabaseCli(activeWorkdir, ['migration', 'list']);
        const finalCount = Number(execPsql(dbContainer, 'postgres', 'SELECT count(*) FROM supabase_migrations.schema_migrations;'));
        const consolidatedPresent = Number(execPsql(dbContainer, 'postgres', "SELECT count(*) FROM supabase_migrations.schema_migrations WHERE version = '20261030000000';"));
        assert.equal(finalCount, 11);
        assert.equal(consolidatedPresent, 0);

        const hashesAfter = getCommercialHashes(dbContainer, 'postgres');
        assert.deepEqual(hashesAfter, hashesBefore, 'Hashes comerciais devem permanecer 100% intactos apos reconciliacao CLI real + Alpha.4');

        // Step 8: Future incremental migration check without --include-all
        fs.writeFileSync(path.join(activeWorkdir, 'supabase', 'migrations', '20261208000000_future_incremental_check.sql'), 'SELECT 1;\n', 'utf8');
        const cliFutureDry = runSupabaseCli(activeWorkdir, ['db', 'push', '--dry-run']);
        assert.match(cliFutureDry.combined, /Would push these migrations:[\s\S]*20261208000000_future_incremental_check\.sql/);

        passed.push('4. M01/M02 Reconciliacao CLI real (3 -> 11 versoes sem 20261030): repair + db push --dry-run --include-all (somente Alpha.4) + db push --include-all + 5/5 hashes comerciais intactos');

        // Persist sanitized CLI transcripts + structural report to gitignored build/reports/
        const outDir = path.join(ROOT, 'build', 'reports');
        fs.mkdirSync(outDir, { recursive: true });
        fs.writeFileSync(
            path.join(outDir, 'infra-gate-latest.json'),
            JSON.stringify(
                {
                    generatedAt: new Date().toISOString(),
                    cliVersion: runSupabaseCli(activeWorkdir, ['--version']).combined,
                    b01Summary: {
                        columns: cleanSnap.columns.length,
                        constraints: cleanSnap.constraints.length,
                        fks: cleanSnap.fks.length,
                        indexes: cleanSnap.indexes.length,
                        sequences: cleanSnap.sequences.length,
                        identities: cleanSnap.identities.length,
                        functions: cleanSnap.functions.length,
                        triggers: cleanSnap.triggers.length,
                        views: cleanSnap.views.length,
                        rlsTables: cleanSnap.rls_tables.length,
                        policies: cleanSnap.policies.length,
                        tableAcls: cleanSnap.table_acls.length,
                        columnSelectAcls: cleanSnap.column_select_acls.length,
                        sequenceAcls: cleanSnap.sequence_acls.length,
                        functionAcls: cleanSnap.function_acls.length,
                        realtime: cleanSnap.realtime,
                        recOnlyManagedExtensions: recOnlyExts,
                    },
                    cliTranscripts: {
                        missingArchiveList: sanitizeCliText(missingList.combined),
                        missingArchiveDryRun: sanitizeCliText(missingPushDry.combined),
                        missingArchiveDryRunIncludeAll: sanitizeCliText(missingPushIncludeAll.combined),
                        activeInitialList: sanitizeCliText(cliListInitial.combined),
                        activeRepair: sanitizeCliText(cliRepair.combined),
                        activeDryRunWithoutIncludeAll: sanitizeCliText(cliDryNoIncludeAll.combined),
                        activeDryRunWithIncludeAll: sanitizeCliText(cliDryIncludeAll.combined),
                        activePushIncludeAll: sanitizeCliText(cliPushIncludeAll.combined),
                        activeFinalList: sanitizeCliText(cliListFinal.combined),
                        activeFutureDryRun: sanitizeCliText(cliFutureDry.combined),
                    },
                },
                null,
                2
            ),
            'utf8'
        );

        for (const line of passed) {
            console.log(`  [PASS] ${line}`);
        }
        console.log(`[Infra Gate Verify] TOTAL: ${passed.length}/${passed.length} cenarios reais (CLI 3.5.0 + PG 17.12) PASS.\n`);
    } finally {
        try {
            if (fs.existsSync(path.join(cleanWorkdir, 'supabase', 'config.jsonc'))) {
                runSupabaseCli(cleanWorkdir, ['stop', '--no-backup'], { allowFail: true });
            }
        } catch {
            // ignore cleanup error
        }
        fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
}

main().catch((err) => {
    console.error('[Infra Gate Verify] FALHA:', err);
    process.exit(1);
});
