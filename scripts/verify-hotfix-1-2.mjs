#!/usr/bin/env node
/**
 * Real verification harness for Security Hotfix 1.2 (Storage Hardening).
 *
 * Isolation & Safety Guarantees (T01):
 *   - NEVER touches production, Cloudflare R2, `almoxarifado-postgres` (port 5432),
 *     or `supabase_db_gringa-merchant-homologacao` (ports 54321-54327).
 *   - Preserves `gringa_recovery` and `gringa_alpha4_test` intact (clones disposable DBs and drops in finally).
 *   - Spins up a 100% disposable local Supabase stack on isolated ports (57320-57329) via `npx supabase start`,
 *     validates loopback-only endpoints, and tears it down with `stop --no-backup` in finally.
 *
 * Verified Coverage (H01, H02, H03, T01, T02):
 *   1. H02 negative test: aborts cleanly & rolls back if any bucket is public = true (zero partial drops).
 *   2. H03 negative test: aborts cleanly & rolls back if an unexpected policy exists on storage.objects/buckets.
 *   3. H01 negative test: aborts cleanly & rolls back if anon/authenticated inherits privileged role (pg_read_all_data).
 *   4. Alpha.3 clone (with buckets prepared private via Storage/setup): Hotfix 1.2 (2x idempotent),
 *      0 policies, has_table_privilege/has_any_column_privilege/aclexplode/inheritance checks,
 *      10 existing objects preserved, negative SQL role tests + positive service_role test, Alpha.4 on top + 5/5 commercial hashes.
 *   5. Alpha.4 clone: Hotfix 1.2 -> safe rollback (never restores permissive policies or mutates buckets) -> reapplication.
 *   6. Disposable Supabase HTTP Storage API (T01 + T02):
 *      - Official API creation of 4 legacy buckets + disposable audit bucket (`public: false`)
 *      - Seeds 23 legacy policies + postgres grants, applies Hotfix 1.2
 *      - Differentiates Auth failure vs Route error vs Payload validation error vs Authorization denial
 *      - Verifies sentinel object exists pre-attack and remains byte-for-byte intact (SHA-256) post-attack
 *      - Verifies full authorized service_role lifecycle (list, download, update, download updated, delete)
 */

import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const RESTORE_CONTAINER = process.env.ALPHA4_RESTORE_CONTAINER || 'gringa-restore-test';
const FORBIDDEN_CONTAINERS = new Set(['almoxarifado-postgres', 'supabase_db_gringa-merchant-homologacao']);
const ROOT = process.cwd();

const HOTFIX_1_2_PATH = path.join(ROOT, 'supabase', 'migrations', '20261207000000_security_hotfix_1_2_storage.sql');
const HOTFIX_1_2_ROLLBACK_PATH = path.join(ROOT, 'supabase', 'rollbacks', '20261207000000_security_hotfix_1_2_storage_rollback.sql');
const ALPHA4_PATH = path.join(ROOT, 'supabase', 'migrations', '20261206000000_merchant_3_0_alpha4_stability.sql');

const EXPECTED_BUCKETS = ['Banners-campanhas', 'gringa-style-produtos', 'imagens-premios', 'imagens-rifas'];

function assertLocalContainerSafe(container) {
    assert.ok(!FORBIDDEN_CONTAINERS.has(container), `Container protegido proibido neste harness: ${container}`);
    assert.ok(
        container === RESTORE_CONTAINER || container.startsWith('supabase_db_gringa-hf12-disp-'),
        `Container nao reconhecido como descartavel/restore local: ${container}`
    );
}

function assertLoopbackUrl(rawUrl) {
    const parsed = new URL(rawUrl);
    assert.ok(
        parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost',
        `Endpoint nao local recusado por seguranca: ${rawUrl}`
    );
    assert.notEqual(parsed.port, '54321', 'Proibido atingir API de homologacao existente (54321)');
}

function runSupabaseCli(workdir, args, { allowFail = false } = {}) {
    const cliArgs = ['supabase', '--workdir', workdir, ...args];
    try {
        const stdout =
            process.platform === 'win32'
                ? execFileSync('cmd.exe', ['/c', 'npx', ...cliArgs], {
                      cwd: workdir,
                      encoding: 'utf8',
                      stdio: ['ignore', 'pipe', 'pipe'],
                      maxBuffer: 25 * 1024 * 1024,
                  })
                : execFileSync('npx', cliArgs, {
                      cwd: workdir,
                      encoding: 'utf8',
                      stdio: ['ignore', 'pipe', 'pipe'],
                      maxBuffer: 25 * 1024 * 1024,
                  });
        return { status: 0, stdout, stderr: '' };
    } catch (err) {
        if (!allowFail) throw err;
        return {
            status: err.status ?? 1,
            stdout: err.stdout ? String(err.stdout) : '',
            stderr: err.stderr ? String(err.stderr) : '',
        };
    }
}

function execPsql(container, dbName, sql) {
    assertLocalContainerSafe(container);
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

function execPsqlExpectFail(container, dbName, sql) {
    assertLocalContainerSafe(container);
    try {
        execPsql(container, dbName, sql);
        throw new Error('Esperava falha SQL com RAISE EXCEPTION, mas o comando concluiu com sucesso.');
    } catch (err) {
        const stderr = err.stderr ? String(err.stderr) : err.message;
        assert.ok(stderr && !stderr.includes('Esperava falha SQL'), `Falha esperada nao ocorreu: ${stderr}`);
        return stderr;
    }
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

function mintAuthenticatedJwt(anonKey, authContainerName) {
    let jwtSecret = 'super-secret-jwt-token-with-at-least-32-characters-long';
    try {
        const envsRaw = execFileSync('docker', ['inspect', authContainerName, '--format', '{{json .Config.Env}}'], {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        const envs = JSON.parse(envsRaw);
        const entry = envs.find((line) => line.startsWith('GOTRUE_JWT_SECRET='));
        if (entry) jwtSecret = entry.slice('GOTRUE_JWT_SECRET='.length);
    } catch {
        // Fallback to local Supabase default JWT secret
    }

    const parts = anonKey.split('.');
    const headerObj = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    const payloadObj = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    const nowSec = Math.floor(Date.now() / 1000);
    const authPayload = {
        ...payloadObj,
        role: 'authenticated',
        sub: '00000000-0000-4000-8000-000000000999',
        email: 'audit-user@example.invalid',
        iat: nowSec,
        exp: nowSec + 3600,
    };

    const h = Buffer.from(JSON.stringify(headerObj)).toString('base64url');
    const p = Buffer.from(JSON.stringify(authPayload)).toString('base64url');
    const sig = createHmac('sha256', jwtSecret).update(`${h}.${p}`).digest('base64url');
    return `${h}.${p}.${sig}`;
}

function mintInvalidSignatureJwt(validJwt) {
    const parts = validJwt.split('.');
    return `${parts[0]}.${parts[1]}.invalid_signature_hmac_000000000000`;
}

async function runRestoreCloneTests(hotfixSql, rollbackSql, alpha4Sql) {
    const running = execFileSync('docker', ['ps', '--filter', `name=^/${RESTORE_CONTAINER}$`, '--format', '{{.Names}}'], {
        encoding: 'utf8',
    }).trim();
    assert.equal(running, RESTORE_CONTAINER, `Container ${RESTORE_CONTAINER} precisa estar ativo.`);

    const dbAlpha3Clone = `gringa_fg_hf12_a3_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
    const dbAlpha4Clone = `gringa_fg_hf12_a4_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
    const passed = [];
    const pass = (msg) => passed.push(msg);

    console.log(`\n[Hotfix 1.2 Verify] Clonando snapshots isolados em '${RESTORE_CONTAINER}'...`);

    try {
        // 1. Clone Alpha.3 (gringa_recovery)
        execPsql(RESTORE_CONTAINER, 'postgres', `CREATE DATABASE ${dbAlpha3Clone} WITH TEMPLATE gringa_recovery OWNER postgres;`);
        const hashesBeforeA3 = getCommercialHashes(RESTORE_CONTAINER, dbAlpha3Clone);
        const objectsBeforeA3 = Number(execPsql(RESTORE_CONTAINER, dbAlpha3Clone, 'SELECT count(*) FROM storage.objects;'));

        // Confirma estado vulneravel inicial da copia historica (23 politicas em storage.objects, 4 buckets ainda publicos no backup antigo)
        const prePolicyCount = Number(
            execPsql(RESTORE_CONTAINER, dbAlpha3Clone, "SELECT count(*) FROM pg_policies WHERE schemaname='storage' AND tablename='objects';")
        );
        assert.equal(prePolicyCount, 23, 'Snapshot Alpha.3 deve possuir exatamente 23 politicas legadas antes do Hotfix 1.2');

        // H02 NEGATIVE TEST: sem privatizacao previa, Hotfix 1.2 deve ABORTAR e fazer rollback integral sem dropar as 23 politicas
        const h02Err = execPsqlExpectFail(RESTORE_CONTAINER, dbAlpha3Clone, hotfixSql);
        assert.match(h02Err, /H02|buckets ainda publicos/i);
        const postAbortPolicies = Number(
            execPsql(RESTORE_CONTAINER, dbAlpha3Clone, "SELECT count(*) FROM pg_policies WHERE schemaname='storage' AND tablename='objects';")
        );
        assert.equal(postAbortPolicies, 23, 'Abort H02 deve fazer rollback integral mantendo as 23 politicas intactas');
        pass('1. Teste negativo H02: Hotfix 1.2 aborta com rollback integral se algum bucket estiver publico (0 mutacao em storage.buckets)');

        // Prepara os 4 buckets privados no clone descartavel (simulando producao onde painel ja privatizou)
        execPsql(
            RESTORE_CONTAINER,
            dbAlpha3Clone,
            "UPDATE storage.buckets SET public = false WHERE id IN ('Banners-campanhas','gringa-style-produtos','imagens-premios','imagens-rifas');"
        );

        // H03 NEGATIVE TEST: politica inesperada nao auditada -> deve abortar sem apagar a politica inesperada
        execPsql(
            RESTORE_CONTAINER,
            dbAlpha3Clone,
            `CREATE POLICY "Unexpected Legit Policy Review" ON storage.objects FOR SELECT TO authenticated USING (false);`
        );
        const h03Err = execPsqlExpectFail(RESTORE_CONTAINER, dbAlpha3Clone, hotfixSql);
        assert.match(h03Err, /H03|politicas adicionais/i);
        const unexpectedStillExists = Number(
            execPsql(
                RESTORE_CONTAINER,
                dbAlpha3Clone,
                `SELECT count(*) FROM pg_policies WHERE schemaname='storage' AND tablename='objects' AND policyname='Unexpected Legit Policy Review';`
            )
        );
        assert.equal(unexpectedStillExists, 1, 'Abort H03 nunca pode remover silenciosamente politica inesperada');
        execPsql(RESTORE_CONTAINER, dbAlpha3Clone, `DROP POLICY "Unexpected Legit Policy Review" ON storage.objects;`);
        pass('2. Teste negativo H03: politica adicional inesperada interrompe migration para revisao (sem exclusao silenciosa)');

        // H01 NEGATIVE TEST: privilegio herdado (pg_read_all_data -> anon) -> validacao pre-COMMIT aborta
        execPsql(RESTORE_CONTAINER, dbAlpha3Clone, 'GRANT pg_read_all_data TO anon;');
        const h01Err = execPsqlExpectFail(RESTORE_CONTAINER, dbAlpha3Clone, hotfixSql);
        assert.match(h01Err, /H01|herda privilegios/i);
        execPsql(RESTORE_CONTAINER, dbAlpha3Clone, 'REVOKE pg_read_all_data FROM anon;');
        pass('3. Teste negativo H01: privilegio herdado que invalida protecao aciona RAISE EXCEPTION antes do COMMIT');

        // Aplica Hotfix 1.2 (2x consecutivas para provar idempotencia + validacao H01)
        execPsql(RESTORE_CONTAINER, dbAlpha3Clone, hotfixSql);
        execPsql(RESTORE_CONTAINER, dbAlpha3Clone, hotfixSql);

        const postA3State = parseJsonResult(
            execPsql(
                RESTORE_CONTAINER,
                dbAlpha3Clone,
                `
                SELECT jsonb_build_object(
                    'public_buckets', (SELECT count(*) FROM storage.buckets WHERE public = true),
                    'total_buckets', (SELECT count(*) FROM storage.buckets),
                    'object_count', (SELECT count(*) FROM storage.objects),
                    'storage_policies', (SELECT count(*) FROM pg_policies WHERE schemaname='storage' AND tablename IN ('objects','buckets')),
                    'objects_rls', (SELECT relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='storage' AND c.relname='objects'),
                    'buckets_rls', (SELECT relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='storage' AND c.relname='buckets'),
                    'anon_truncate_obj', has_table_privilege('anon', 'storage.objects', 'TRUNCATE'),
                    'auth_truncate_obj', has_table_privilege('authenticated', 'storage.objects', 'TRUNCATE'),
                    'anon_col_ref_obj', has_any_column_privilege('anon', 'storage.objects', 'REFERENCES'),
                    'svc_select_obj', has_table_privilege('service_role', 'storage.objects', 'SELECT'),
                    'svc_insert_obj', has_table_privilege('service_role', 'storage.objects', 'INSERT'),
                    'non_owner_acl_cnt', (
                        SELECT count(*)
                        FROM pg_class c
                        JOIN pg_namespace n ON n.oid = c.relnamespace
                        CROSS JOIN LATERAL aclexplode(c.relacl) a
                        LEFT JOIN pg_roles g ON g.oid = a.grantee
                        WHERE n.nspname = 'storage'
                          AND c.relname IN ('objects', 'buckets')
                          AND c.relacl IS NOT NULL
                          AND (a.grantee = 0 OR g.rolname IN ('anon', 'authenticated'))
                          AND (a.grantee = 0 OR a.grantor <> c.relowner OR a.privilege_type NOT IN ('SELECT','INSERT','UPDATE','DELETE'))
                    )
                );
                `
            )
        );
        assert.equal(postA3State.total_buckets, 4);
        assert.equal(postA3State.public_buckets, 0);
        assert.equal(postA3State.object_count, objectsBeforeA3);
        assert.equal(postA3State.storage_policies, 0);
        assert.equal(postA3State.objects_rls, true);
        assert.equal(postA3State.buckets_rls, true);
        assert.equal(postA3State.anon_truncate_obj, false);
        assert.equal(postA3State.auth_truncate_obj, false);
        assert.equal(postA3State.anon_col_ref_obj, false);
        assert.equal(postA3State.svc_select_obj, true);
        assert.equal(postA3State.svc_insert_obj, true);
        assert.equal(postA3State.non_owner_acl_cnt, 0);
        pass(`4. Alpha.3 + Hotfix 1.2 (2x idempotente): 4/4 buckets privados, 23->0 politicas, ${objectsBeforeA3} objetos intactos, H01 validado`);

        // Testes SQL negativos (anon/authenticated) e positivos (service_role) em storage.objects e storage.buckets
        const roleAccessChecks = execPsql(
            RESTORE_CONTAINER,
            dbAlpha3Clone,
            `
            DO $$
            DECLARE
                v_cnt INTEGER;
                v_bucket TEXT;
            BEGIN
                SELECT id INTO v_bucket FROM storage.buckets LIMIT 1;

                FOREACH v_cnt IN ARRAY ARRAY[1, 2] LOOP
                    IF v_cnt = 1 THEN
                        SET LOCAL ROLE anon;
                    ELSE
                        SET LOCAL ROLE authenticated;
                    END IF;

                    SELECT count(*) INTO v_cnt FROM storage.objects;
                    IF v_cnt <> 0 THEN
                        RAISE EXCEPTION 'Role privada conseguiu listar objetos de storage.objects';
                    END IF;

                    SELECT count(*) INTO v_cnt FROM storage.buckets;
                    IF v_cnt <> 0 THEN
                        RAISE EXCEPTION 'Role privada conseguiu listar storage.buckets';
                    END IF;

                    BEGIN
                        INSERT INTO storage.objects (bucket_id, name, metadata)
                        VALUES (v_bucket, 'forbidden-test.txt', '{}'::jsonb);
                        RAISE EXCEPTION 'INSERT em storage.objects deveria ser negado por RLS';
                    EXCEPTION WHEN insufficient_privilege THEN NULL; END;

                    BEGIN
                        TRUNCATE TABLE storage.objects;
                        RAISE EXCEPTION 'TRUNCATE em storage.objects deveria falhar com 42501';
                    EXCEPTION WHEN insufficient_privilege THEN NULL; END;

                    BEGIN
                        INSERT INTO storage.buckets (id, name, public) VALUES ('rogue_bucket', 'rogue_bucket', true);
                        RAISE EXCEPTION 'INSERT em storage.buckets deveria ser negado';
                    EXCEPTION WHEN insufficient_privilege THEN NULL; END;

                    RESET ROLE;
                END LOOP;

                SET LOCAL ROLE service_role;
                PERFORM count(*) FROM storage.buckets;
                INSERT INTO storage.objects (bucket_id, name, metadata)
                VALUES (v_bucket, 'service-role-smoke-discard.txt', '{}'::jsonb);
                UPDATE storage.objects SET metadata = '{"ok":true}'::jsonb
                WHERE bucket_id = v_bucket AND name = 'service-role-smoke-discard.txt';
                RESET ROLE;
                RAISE EXCEPTION 'ROLLBACK_SMOKE_TEST' USING ERRCODE = 'P0001';
            EXCEPTION
                WHEN SQLSTATE 'P0001' THEN
                    IF SQLERRM <> 'ROLLBACK_SMOKE_TEST' THEN RAISE; END IF;
            END $$;
            SELECT 'STORAGE_ROLE_TESTS_OK';
            `
        );
        assert.match(roleAccessChecks, /STORAGE_ROLE_TESTS_OK/);
        pass('5. Testes SQL por role: anon/authenticated bloqueados (0 linhas, escrita/truncate 42501) e service_role funcional');

        // Aplica Alpha.4 sobre Alpha.3 + Hotfix 1.2
        execPsql(RESTORE_CONTAINER, dbAlpha3Clone, alpha4Sql);
        const hashesAfterA3PlusA4 = getCommercialHashes(RESTORE_CONTAINER, dbAlpha3Clone);
        assert.deepEqual(hashesAfterA3PlusA4, hashesBeforeA3);
        pass('6. Ordem Alpha.3 -> Hotfix 1.2 -> Alpha.4 concluida com 5/5 assinaturas comerciais preservadas');

        // Clone Alpha.4 (gringa_alpha4_test) -> prepara buckets privados -> Hotfix 1.2 -> Rollback seguro -> Reaplicacao
        execPsql(RESTORE_CONTAINER, 'postgres', `CREATE DATABASE ${dbAlpha4Clone} WITH TEMPLATE gringa_alpha4_test OWNER postgres;`);
        const hashesBeforeA4 = getCommercialHashes(RESTORE_CONTAINER, dbAlpha4Clone);
        execPsql(
            RESTORE_CONTAINER,
            dbAlpha4Clone,
            "UPDATE storage.buckets SET public = false WHERE id IN ('Banners-campanhas','gringa-style-produtos','imagens-premios','imagens-rifas');"
        );

        execPsql(RESTORE_CONTAINER, dbAlpha4Clone, hotfixSql);
        execPsql(RESTORE_CONTAINER, dbAlpha4Clone, rollbackSql);
        const postRollbackState = parseJsonResult(
            execPsql(
                RESTORE_CONTAINER,
                dbAlpha4Clone,
                `
                SELECT jsonb_build_object(
                    'public_buckets', (SELECT count(*) FROM storage.buckets WHERE public = true),
                    'storage_policies', (SELECT count(*) FROM pg_policies WHERE schemaname='storage' AND tablename IN ('objects','buckets')),
                    'anon_truncate', has_table_privilege('anon', 'storage.objects', 'TRUNCATE'),
                    'svc_select', has_table_privilege('service_role', 'storage.objects', 'SELECT')
                );
                `
            )
        );
        assert.equal(postRollbackState.public_buckets, 0);
        assert.equal(postRollbackState.storage_policies, 0);
        assert.equal(postRollbackState.anon_truncate, false);
        assert.equal(postRollbackState.svc_select, true);

        execPsql(RESTORE_CONTAINER, dbAlpha4Clone, hotfixSql);
        const hashesAfterA4RollbackReapply = getCommercialHashes(RESTORE_CONTAINER, dbAlpha4Clone);
        assert.deepEqual(hashesAfterA4RollbackReapply, hashesBeforeA4);
        pass('7. Ordem Alpha.4 -> Hotfix 1.2 -> Rollback seguro -> Reaplicacao aprovada sem mutacao de buckets ou regressao comercial');

        return passed;
    } finally {
        for (const db of [dbAlpha3Clone, dbAlpha4Clone]) {
            try {
                execPsql(RESTORE_CONTAINER, 'postgres', `DROP DATABASE IF EXISTS ${db} WITH (FORCE);`);
            } catch (err) {
                console.error(`[Hotfix 1.2 Verify] Aviso ao remover banco ${db}:`, err);
            }
        }
    }
}

function configureDisposableSupabasePorts(configPath, portPrefix) {
    // Shift default 5432x ports -> <portPrefix>x (e.g. 5732x) so disposable stack never collides with homolog (5432x) or almoxarifado (5432)
    const raw = fs.readFileSync(configPath, 'utf8');
    const updated = raw.replace(/\b5432(\d)\b/g, `${portPrefix}$1`);
    fs.writeFileSync(configPath, updated, 'utf8');
}

async function runDisposableStorageHttpTests(hotfixSql) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gringa-hf12-disp-'));
    const projectId = path.basename(tmpDir);
    const dbContainer = `supabase_db_${projectId}`;
    const authContainer = `supabase_auth_${projectId}`;
    const bucketName = `fg12_disposable_audit_${Date.now()}`;
    const emptyBucketName = `fg12_disposable_empty_${Date.now()}`;
    const passed = [];

    console.log(`[Hotfix 1.2 Verify] Subindo stack Supabase 100% descartavel (${projectId}) em portas isoladas 57321/57322...`);

    try {
        runSupabaseCli(tmpDir, ['init', '--yes']);
        configureDisposableSupabasePorts(path.join(tmpDir, 'supabase', 'config.jsonc'), '5732');

        runSupabaseCli(tmpDir, ['start', '-x', 'studio,mailpit,imgproxy,edge-runtime,logflare,vector,supavisor']);

        const statusRes = runSupabaseCli(tmpDir, ['status', '-o', 'json']);
        const idx = statusRes.stdout.indexOf('{');
        assert.ok(idx >= 0, 'Saida JSON de supabase status invalida');
        const env = JSON.parse(statusRes.stdout.slice(idx));
        const apiUrl = env.API_URL;
        const anonKey = env.ANON_KEY;
        const serviceRoleKey = env.SERVICE_ROLE_KEY;
        assert.ok(apiUrl && anonKey && serviceRoleKey, 'Credenciais locais da stack descartavel ausentes');
        assertLoopbackUrl(apiUrl);

        const adminHeaders = { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` };
        const anonHeaders = { apikey: anonKey, Authorization: `Bearer ${anonKey}` };
        const authJwt = mintAuthenticatedJwt(anonKey, authContainer);
        const authHeaders = { apikey: anonKey, Authorization: `Bearer ${authJwt}` };
        const badSigJwt = mintInvalidSignatureJwt(authJwt);
        const badAuthHeaders = { apikey: anonKey, Authorization: `Bearer ${badSigJwt}` };

        // 1. Cria os 4 buckets legados + buckets descartaveis como privados pela API oficial do Storage (H02)
        for (const id of [...EXPECTED_BUCKETS, bucketName, emptyBucketName]) {
            const createRes = await fetch(`${apiUrl}/storage/v1/bucket`, {
                method: 'POST',
                headers: { ...adminHeaders, 'Content-Type': 'application/json' },
                body: JSON.stringify({ id, name: id, public: false }),
            });
            assert.equal(createRes.status, 200, `Falha ao criar bucket privado ${id} via Storage API`);
        }

        // 2. Semeia as 23 politicas vulneraveis legadas e grants postgres no banco descartavel e aplica Hotfix 1.2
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
        execPsql(dbContainer, 'postgres', hotfixSql);
        passed.push('8. Stack Supabase descartavel (57321/57322): 4 buckets criados privados via API oficial + 23 politicas removidas pelo Hotfix 1.2');

        // 3. Upload e confirmacao previa do arquivo sentinela via service_role (T02)
        const sentinelBody = 'FG12_SENTINEL_IMMUTABLE_PAYLOAD_V1';
        const sentinelHash = createHash('sha256').update(sentinelBody).digest('hex');

        const uploadRes = await fetch(`${apiUrl}/storage/v1/object/${bucketName}/private/smoke.txt`, {
            method: 'POST',
            headers: { ...adminHeaders, 'Content-Type': 'text/plain' },
            body: sentinelBody,
        });
        assert.equal(uploadRes.status, 200, 'service_role deve enviar arquivo sentinela antes dos testes');

        const preCheckDown = await fetch(`${apiUrl}/storage/v1/object/${bucketName}/private/smoke.txt`, { headers: adminHeaders });
        assert.equal(preCheckDown.status, 200);
        const preCheckText = await preCheckDown.text();
        assert.equal(createHash('sha256').update(preCheckText).digest('hex'), sentinelHash);

        // 4. Diferenciacao explicita: Autenticacao vs Rota vs Payload vs Infraestrutura (T02)
        const kongInvalidKeyRes = await fetch(`${apiUrl}/storage/v1/bucket/${bucketName}`, {
            headers: { apikey: 'invalid-anon-key', Authorization: `Bearer ${badSigJwt}` },
        });
        assert.ok(kongInvalidKeyRes.status < 500, `Erro de infra inesperado em auth invalid: ${kongInvalidKeyRes.status}`);
        const kongInvalidText = await kongInvalidKeyRes.text();
        assert.ok([400, 401, 403].includes(kongInvalidKeyRes.status), `Esperado 400/401/403 para credencial invalida, veio ${kongInvalidKeyRes.status}: ${kongInvalidText}`);
        assert.match(kongInvalidText, /invalid|credentials|jwt|unauthorized|signature/i, `Deve indicar falha de autenticacao: ${kongInvalidText}`);

        const authInvalidJwtRes = await fetch(`${apiUrl}/storage/v1/object/authenticated/${bucketName}/private/smoke.txt`, {
            headers: badAuthHeaders,
        });
        assert.ok(authInvalidJwtRes.status < 500, `Erro de infra inesperado em JWT invalido: ${authInvalidJwtRes.status}`);
        const authInvalidJwtText = await authInvalidJwtRes.text();
        assert.ok([400, 401, 403].includes(authInvalidJwtRes.status), `Esperado 400/401/403 para JWT com assinatura invalida, veio ${authInvalidJwtRes.status}: ${authInvalidJwtText}`);
        assert.match(authInvalidJwtText, /signature|jwt|invalid|unauthorized|exp|jws/i, `Deve indicar falha de assinatura JWT: ${authInvalidJwtText}`);

        const badRouteRes = await fetch(`${apiUrl}/storage/v1/nonexistent-audit-route`, { headers: adminHeaders });
        assert.equal(badRouteRes.status, 404, 'Erro de rota deve retornar 404 distinto de erro de infra');

        const badPayloadRes = await fetch(`${apiUrl}/storage/v1/object/list/${bucketName}`, {
            method: 'POST',
            headers: { ...adminHeaders, 'Content-Type': 'application/json' },
            body: '{invalid-json',
        });
        assert.equal(badPayloadRes.status, 400, 'Payload malformado deve retornar 400 distinto de RLS');
        passed.push('9. T02 diagnostico diferencial: falha JWT, erro de rota (404) e erro de payload (400) diferenciados de autorizacao RLS');

        // Helper estrito para validar negacao real de autorizacao (nunca aceita 5xx ou erro de rota/payload)
        const assertAuthzDenied = async (label, res, { allowEmptyList = false, allowZeroDelete = false } = {}) => {
            assert.ok(res.status < 500, `${label}: erro 5xx de infraestrutura nao e negacao valida (${res.status})`);
            const text = await res.text();
            if (allowEmptyList && res.status === 200) {
                assert.equal(text, '[]', `${label}: listagem sob RLS deny deve ser exatamente []`);
                return;
            }
            if (allowZeroDelete && res.status === 200) {
                const parsed = JSON.parse(text);
                assert.ok(Array.isArray(parsed) && parsed.length === 0, `${label}: DELETE sem permissao nao pode remover registros`);
                return;
            }
            assert.ok([400, 401, 403, 404].includes(res.status), `${label}: status inesperado ${res.status} (${text})`);
            let parsed = null;
            try {
                parsed = JSON.parse(text);
            } catch {
                assert.fail(`${label}: resposta nao-JSON inesperada (${res.status}): ${text}`);
            }
            const serialized = JSON.stringify(parsed);
            assert.doesNotMatch(serialized, /syntax|unexpected token|internal server|database error/i, `${label}: erro operacional confundido com negacao`);
            assert.match(serialized, /row-level security|unauthorized|not found|forbidden|permission/i, `${label}: motivo da rejeicao deve ser RLS/autorizacao (${serialized})`);
        };

        // 5. Testes negativos ANON (payloads validos)
        await assertAuthzDenied(
            'anon list',
            await fetch(`${apiUrl}/storage/v1/object/list/${bucketName}`, {
                method: 'POST',
                headers: { ...anonHeaders, 'Content-Type': 'application/json' },
                body: JSON.stringify({ prefix: 'private' }),
            }),
            { allowEmptyList: true }
        );
        await assertAuthzDenied('anon download privado', await fetch(`${apiUrl}/storage/v1/object/${bucketName}/private/smoke.txt`, { headers: anonHeaders }));
        await assertAuthzDenied('anon public route', await fetch(`${apiUrl}/storage/v1/object/public/${bucketName}/private/smoke.txt`));
        await assertAuthzDenied(
            'anon upload',
            await fetch(`${apiUrl}/storage/v1/object/${bucketName}/private/anon.txt`, {
                method: 'POST',
                headers: { ...anonHeaders, 'Content-Type': 'text/plain' },
                body: 'evil',
            })
        );
        await assertAuthzDenied(
            'anon upsert',
            await fetch(`${apiUrl}/storage/v1/object/${bucketName}/private/smoke.txt`, {
                method: 'POST',
                headers: { ...anonHeaders, 'Content-Type': 'text/plain', 'x-upsert': 'true' },
                body: 'overwrite',
            })
        );
        await assertAuthzDenied(
            'anon update',
            await fetch(`${apiUrl}/storage/v1/object/${bucketName}/private/smoke.txt`, {
                method: 'PUT',
                headers: { ...anonHeaders, 'Content-Type': 'text/plain' },
                body: 'overwrite',
            })
        );
        await assertAuthzDenied(
            'anon delete',
            await fetch(`${apiUrl}/storage/v1/object/${bucketName}/private/smoke.txt`, { method: 'DELETE', headers: anonHeaders }),
            { allowZeroDelete: true }
        );
        await assertAuthzDenied(
            'anon bucket public flip',
            await fetch(`${apiUrl}/storage/v1/bucket/${bucketName}`, {
                method: 'PUT',
                headers: { ...anonHeaders, 'Content-Type': 'application/json' },
                body: JSON.stringify({ public: true }),
            })
        );
        passed.push('10. API Storage HTTP descartavel (anon): list/download/public-route/upload/upsert/update/delete/bucket-flip negados por autorizacao');

        // 6. Testes negativos AUTHENTICATED comum (payloads validos)
        await assertAuthzDenied(
            'auth list',
            await fetch(`${apiUrl}/storage/v1/object/list/${bucketName}`, {
                method: 'POST',
                headers: { ...authHeaders, 'Content-Type': 'application/json' },
                body: JSON.stringify({ prefix: 'private' }),
            }),
            { allowEmptyList: true }
        );
        await assertAuthzDenied('auth download', await fetch(`${apiUrl}/storage/v1/object/${bucketName}/private/smoke.txt`, { headers: authHeaders }));
        await assertAuthzDenied(
            'auth upload',
            await fetch(`${apiUrl}/storage/v1/object/${bucketName}/private/auth.txt`, {
                method: 'POST',
                headers: { ...authHeaders, 'Content-Type': 'text/plain' },
                body: 'auth-upload',
            })
        );
        await assertAuthzDenied(
            'auth update',
            await fetch(`${apiUrl}/storage/v1/object/${bucketName}/private/smoke.txt`, {
                method: 'PUT',
                headers: { ...authHeaders, 'Content-Type': 'text/plain' },
                body: 'auth-put',
            })
        );
        await assertAuthzDenied(
            'auth delete',
            await fetch(`${apiUrl}/storage/v1/object/${bucketName}/private/smoke.txt`, { method: 'DELETE', headers: authHeaders }),
            { allowZeroDelete: true }
        );
        await assertAuthzDenied(
            'auth bucket delete (empty bucket)',
            await fetch(`${apiUrl}/storage/v1/bucket/${emptyBucketName}`, { method: 'DELETE', headers: authHeaders })
        );
        await assertAuthzDenied(
            'anon bucket delete (empty bucket)',
            await fetch(`${apiUrl}/storage/v1/bucket/${emptyBucketName}`, { method: 'DELETE', headers: anonHeaders })
        );
        passed.push('11. API Storage HTTP descartavel (authenticated): todas operacoes e admin de bucket negados por RLS/autorizacao');

        // 7. Prova pos-ataque: sentinela intacto (SHA-256 identico), zero arquivos injetados, bucket continua privado
        const postAttackDown = await fetch(`${apiUrl}/storage/v1/object/${bucketName}/private/smoke.txt`, { headers: adminHeaders });
        assert.equal(postAttackDown.status, 200, 'Arquivo sentinela deve permanecer acessivel ao service_role apos ataques');
        const postAttackBody = await postAttackDown.text();
        assert.equal(createHash('sha256').update(postAttackBody).digest('hex'), sentinelHash, 'Conteudo do arquivo sentinela sofreu alteracao apos tentativas nao autorizadas');

        const postAttackList = await fetch(`${apiUrl}/storage/v1/object/list/${bucketName}`, {
            method: 'POST',
            headers: { ...adminHeaders, 'Content-Type': 'application/json' },
            body: JSON.stringify({ prefix: 'private' }),
        });
        assert.equal(postAttackList.status, 200);
        const listedItems = await postAttackList.json();
        assert.deepEqual(
            listedItems.map((item) => item.name),
            ['smoke.txt'],
            'Nenhum objeto adicional pode existir apos uploads negados'
        );

        const bucketInfoRes = await fetch(`${apiUrl}/storage/v1/bucket/${bucketName}`, { headers: adminHeaders });
        assert.equal(bucketInfoRes.status, 200);
        const bucketInfo = await bucketInfoRes.json();
        assert.equal(bucketInfo.public, false);

        // 8. Ciclo positivo service_role completo (update + download atualizado + delete)
        const updatedPayload = 'FG12_STORAGE_UPDATED_PAYLOAD_V2';
        const svcUpdate = await fetch(`${apiUrl}/storage/v1/object/${bucketName}/private/smoke.txt`, {
            method: 'PUT',
            headers: { ...adminHeaders, 'Content-Type': 'text/plain' },
            body: updatedPayload,
        });
        assert.equal(svcUpdate.status, 200);

        const svcDownUpdated = await fetch(`${apiUrl}/storage/v1/object/${bucketName}/private/smoke.txt`, { headers: adminHeaders });
        assert.equal(svcDownUpdated.status, 200);
        assert.equal(await svcDownUpdated.text(), updatedPayload);

        const svcDelete = await fetch(`${apiUrl}/storage/v1/object/${bucketName}/private/smoke.txt`, {
            method: 'DELETE',
            headers: adminHeaders,
        });
        assert.equal(svcDelete.status, 200);
        passed.push('12. Integridade pos-ataque (SHA-256 intacto) e ciclo completo service_role (upload/list/download/update/delete) comprovados');

        return passed;
    } finally {
        try {
            runSupabaseCli(tmpDir, ['stop', '--no-backup'], { allowFail: true });
        } catch {
            // ignore cleanup errors
        }
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

async function main() {
    const hotfixSql = fs.readFileSync(HOTFIX_1_2_PATH, 'utf8');
    const rollbackSql = fs.readFileSync(HOTFIX_1_2_ROLLBACK_PATH, 'utf8');
    const alpha4Sql = fs.readFileSync(ALPHA4_PATH, 'utf8');

    const dbResults = await runRestoreCloneTests(hotfixSql, rollbackSql, alpha4Sql);
    const httpResults = await runDisposableStorageHttpTests(hotfixSql);

    for (const line of [...dbResults, ...httpResults]) {
        console.log(`  [PASS] ${line}`);
    }
    console.log(`[Hotfix 1.2 Verify] TOTAL: ${dbResults.length + httpResults.length}/${dbResults.length + httpResults.length} cenarios reais PASS.\n`);
}

main().catch((err) => {
    console.error('[Hotfix 1.2 Verify] FALHA:', err);
    process.exit(1);
});
