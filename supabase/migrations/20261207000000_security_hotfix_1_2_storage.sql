-- Migration: 20261207000000_security_hotfix_1_2_storage.sql
-- Description: Security Hotfix 1.2 — Supabase Storage Hardening (Independent Delivery).
--              1. Records pre-transaction snapshot of storage.buckets and storage.objects counts/state
--                 to guarantee zero data loss or unexpected metadata mutation.
--              2. H02: Enforces pre-condition that all 4 expected buckets exist and are ALREADY private
--                 (public = false) without mutating storage.buckets directly. Aborts if any bucket is public.
--              3. Confirms RLS is enabled on storage.objects and storage.buckets.
--              4. H03: Explicitly drops the 23 audited permissive legacy policies on storage.objects,
--                 then inspects pg_policies and ABORTS with RAISE EXCEPTION if any unexpected policy exists
--                 (never silently drops unknown policies).
--              5. Revokes dangerous non-RLS-gated table/column/default privileges (TRUNCATE, REFERENCES,
--                 TRIGGER, MAINTAIN) and postgres-granted CRUD privileges on storage.objects and
--                 storage.buckets from PUBLIC, anon, and authenticated, while preserving service_role.
--              6. H01: Mandatory pre-COMMIT transactional validation using has_table_privilege,
--                 has_any_column_privilege, pg_policies, pg_class.relrowsecurity, aclexplode, and
--                 pg_has_role inheritance checks. Any violation raises EXCEPTION and rolls back completely.
-- Compatibility: Safe and idempotent on both Alpha.3 and Alpha.4 schemas.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- ==============================================================================
-- 0. PRE-TRANSACTION SNAPSHOT (INVARIANT GUARD AGAINST LOSS OR MUTATION)
-- ==============================================================================
DO $$
DECLARE
    v_bucket_count INTEGER;
    v_bucket_fp TEXT;
    v_object_count BIGINT;
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'storage' AND table_name = 'buckets'
    ) OR NOT EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'storage' AND table_name = 'objects'
    ) THEN
        RAISE EXCEPTION 'Hotfix 1.2 abortado: tabelas storage.buckets/storage.objects ausentes neste banco.';
    END IF;

    SELECT count(*), COALESCE(string_agg(id || ':' || name || ':' || public::text, '|' ORDER BY id), '')
    INTO v_bucket_count, v_bucket_fp
    FROM storage.buckets;

    SELECT count(*) INTO v_object_count FROM storage.objects;

    PERFORM set_config('gringa.hf12_pre_bucket_count', v_bucket_count::text, true);
    PERFORM set_config('gringa.hf12_pre_bucket_fp', v_bucket_fp, true);
    PERFORM set_config('gringa.hf12_pre_object_count', v_object_count::text, true);
END $$;

-- ==============================================================================
-- 1. H02 — MANDATORY BUCKET PRIVACY CHECK (ZERO DIRECT UPDATE ON storage.buckets)
-- ==============================================================================
DO $$
DECLARE
    v_expected_found INTEGER;
    v_public_list TEXT;
BEGIN
    SELECT count(*)
    INTO v_expected_found
    FROM storage.buckets
    WHERE id IN ('Banners-campanhas', 'gringa-style-produtos', 'imagens-premios', 'imagens-rifas');

    IF v_expected_found <> 4 THEN
        RAISE EXCEPTION 'Hotfix 1.2 abortado (H02): esperados 4 buckets legados (Banners-campanhas, gringa-style-produtos, imagens-premios, imagens-rifas), encontrados %. Nenhuma alteracao realizada.', v_expected_found;
    END IF;

    SELECT string_agg(id || ' (public=' || COALESCE(public::text, 'NULL') || ')', ', ' ORDER BY id)
    INTO v_public_list
    FROM storage.buckets
    WHERE public IS DISTINCT FROM false;

    IF v_public_list IS NOT NULL THEN
        RAISE EXCEPTION 'Hotfix 1.2 abortado (H02): buckets ainda publicos detectados: [%]. Privatize-os antes via Painel Supabase ou Storage API oficial (PUT /storage/v1/bucket/<id> {"public": false}) — esta migration nao altera metadados de storage.buckets diretamente.', v_public_list;
    END IF;
END $$;

-- ==============================================================================
-- 2. ENSURE RLS ENABLED ON storage.objects AND storage.buckets
-- ==============================================================================
DO $$
DECLARE
    v_rel RECORD;
BEGIN
    FOR v_rel IN
        SELECT c.relname, c.relrowsecurity
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'storage'
          AND c.relname IN ('objects', 'buckets')
          AND c.relkind = 'r'
    LOOP
        IF NOT v_rel.relrowsecurity THEN
            EXECUTE format('ALTER TABLE storage.%I ENABLE ROW LEVEL SECURITY', v_rel.relname);
        END IF;
    END LOOP;
END $$;

-- ==============================================================================
-- 3. H03 — EXPLICITLY DROP ONLY THE 23 AUDITED PERMISSIVE LEGACY POLICIES
-- ==============================================================================
DROP POLICY IF EXISTS "Autenticados gerenciam arquivos" ON storage.objects;
DROP POLICY IF EXISTS "Public Access" ON storage.objects;
DROP POLICY IF EXISTS "Leitura publica de imagens" ON storage.objects;

DROP POLICY IF EXISTS "Noem 1vp4it5_0" ON storage.objects;
DROP POLICY IF EXISTS "Noem 1vp4it5_1" ON storage.objects;
DROP POLICY IF EXISTS "Noem 1vp4it5_2" ON storage.objects;
DROP POLICY IF EXISTS "Noem 1vp4it5_3" ON storage.objects;

DROP POLICY IF EXISTS "Give anon users access to JPG images in folder 1vp4it5_0" ON storage.objects;
DROP POLICY IF EXISTS "Give anon users access to JPG images in folder 1vp4it5_1" ON storage.objects;
DROP POLICY IF EXISTS "Give anon users access to JPG images in folder 1vp4it5_2" ON storage.objects;
DROP POLICY IF EXISTS "Give anon users access to JPG images in folder 1vp4it5_3" ON storage.objects;

DROP POLICY IF EXISTS "Give anon users access to JPG images in folder 1y3y6s_0" ON storage.objects;
DROP POLICY IF EXISTS "Give anon users access to JPG images in folder 1y3y6s_1" ON storage.objects;
DROP POLICY IF EXISTS "Give anon users access to JPG images in folder 1y3y6s_2" ON storage.objects;
DROP POLICY IF EXISTS "Give anon users access to JPG images in folder 1y3y6s_3" ON storage.objects;

DROP POLICY IF EXISTS "Give anon users access to JPG images in folder 1ynw186_0" ON storage.objects;
DROP POLICY IF EXISTS "Give anon users access to JPG images in folder 1ynw186_1" ON storage.objects;
DROP POLICY IF EXISTS "Give anon users access to JPG images in folder 1ynw186_2" ON storage.objects;
DROP POLICY IF EXISTS "Give anon users access to JPG images in folder 1ynw186_3" ON storage.objects;

DROP POLICY IF EXISTS "Give anon users access to JPG images in folder jautae_0" ON storage.objects;
DROP POLICY IF EXISTS "Give anon users access to JPG images in folder jautae_1" ON storage.objects;
DROP POLICY IF EXISTS "Give anon users access to JPG images in folder jautae_2" ON storage.objects;
DROP POLICY IF EXISTS "Give anon users access to JPG images in folder jautae_3" ON storage.objects;

-- H03: Fail-closed check for any unexpected policy (never drop silently)
DO $$
DECLARE
    v_unexpected_policies TEXT;
BEGIN
    SELECT string_agg(
        format('%I.%I:%I (roles=%s, cmd=%s)', schemaname, tablename, policyname, roles::text, cmd),
        '; '
        ORDER BY tablename, policyname
    )
    INTO v_unexpected_policies
    FROM pg_policies
    WHERE schemaname = 'storage'
      AND tablename IN ('objects', 'buckets');

    IF v_unexpected_policies IS NOT NULL THEN
        RAISE EXCEPTION 'Hotfix 1.2 abortado (H03): politicas adicionais nao auditadas detectadas em storage.* -> [%]. Revise manualmente antes de aplicar.', v_unexpected_policies;
    END IF;
END $$;

-- ==============================================================================
-- 4. REVOKE DANGEROUS TABLE, COLUMN & DEFAULT PRIVILEGES FROM PUBLIC/anon/auth
--    AND PRESERVE service_role ACCESS
-- ==============================================================================
DO $$
DECLARE
    v_tbl TEXT;
    v_col RECORD;
    v_current_user TEXT := current_user;
BEGIN
    FOREACH v_tbl IN ARRAY ARRAY['objects', 'buckets'] LOOP
        EXECUTE format(
            'REVOKE TRUNCATE, REFERENCES, TRIGGER, MAINTAIN ON TABLE storage.%I FROM PUBLIC, anon, authenticated',
            v_tbl
        );
        EXECUTE format(
            'REVOKE SELECT, INSERT, UPDATE, DELETE ON TABLE storage.%I FROM PUBLIC, anon, authenticated',
            v_tbl
        );

        -- Revoke any column-level grants held by PUBLIC/anon/authenticated
        FOR v_col IN
            SELECT a.attname
            FROM pg_attribute a
            JOIN pg_class c ON c.oid = a.attrelid
            JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'storage'
              AND c.relname = v_tbl
              AND a.attnum > 0
              AND NOT a.attisdropped
              AND a.attacl IS NOT NULL
        LOOP
            EXECUTE format(
                'REVOKE ALL (%I) ON TABLE storage.%I FROM PUBLIC, anon, authenticated',
                v_col.attname,
                v_tbl
            );
        END LOOP;

        EXECUTE format(
            'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE storage.%I TO service_role',
            v_tbl
        );
    END LOOP;

    IF NOT has_schema_privilege('service_role', 'storage', 'USAGE') THEN
        EXECUTE 'GRANT USAGE ON SCHEMA storage TO service_role';
    END IF;

    -- Harden future default privileges in schema storage for the executing role
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA storage REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated', v_current_user);
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA storage REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated', v_current_user);
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA storage REVOKE ALL ON FUNCTIONS FROM PUBLIC, anon, authenticated', v_current_user);
END $$;

-- ==============================================================================
-- 5. H01 — MANDATORY PRE-COMMIT TRANSACTIONAL SECURITY VALIDATION
-- ==============================================================================
DO $$
DECLARE
    v_pre_bucket_count INTEGER := current_setting('gringa.hf12_pre_bucket_count')::integer;
    v_pre_bucket_fp TEXT := current_setting('gringa.hf12_pre_bucket_fp');
    v_pre_object_count BIGINT := current_setting('gringa.hf12_pre_object_count')::bigint;
    v_post_bucket_count INTEGER;
    v_post_bucket_fp TEXT;
    v_post_object_count BIGINT;
    v_tbl TEXT;
    v_role TEXT;
    v_priv TEXT;
    v_rel RECORD;
    v_bad_acl_count INTEGER;
    v_bad_col_acl_count INTEGER;
    v_owner_has_priv BOOLEAN;
    v_inherited_priv_role RECORD;
    v_pol_count INTEGER;
BEGIN
    -- 5.1 Preserve all existing buckets & objects identically
    SELECT count(*), COALESCE(string_agg(id || ':' || name || ':' || public::text, '|' ORDER BY id), '')
    INTO v_post_bucket_count, v_post_bucket_fp
    FROM storage.buckets;
    SELECT count(*) INTO v_post_object_count FROM storage.objects;

    IF v_post_bucket_count <> v_pre_bucket_count OR v_post_bucket_fp <> v_pre_bucket_fp THEN
        RAISE EXCEPTION 'Hotfix 1.2 abortado (H01): estado de storage.buckets alterado inesperadamente.';
    END IF;
    IF v_post_object_count <> v_pre_object_count THEN
        RAISE EXCEPTION 'Hotfix 1.2 abortado (H01): contagem de storage.objects alterada (% -> %).', v_pre_object_count, v_post_object_count;
    END IF;
    IF (SELECT count(*) FROM storage.buckets WHERE id IN ('Banners-campanhas', 'gringa-style-produtos', 'imagens-premios', 'imagens-rifas') AND public = false) <> 4 THEN
        RAISE EXCEPTION 'Hotfix 1.2 abortado (H01): os 4 buckets esperados devem estar presentes e privados.';
    END IF;

    -- 5.2 Verify RLS active and zero storage policies
    FOREACH v_tbl IN ARRAY ARRAY['objects', 'buckets'] LOOP
        SELECT c.oid, c.relrowsecurity, c.relowner
        INTO v_rel
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'storage' AND c.relname = v_tbl AND c.relkind = 'r';

        IF NOT FOUND OR NOT v_rel.relrowsecurity THEN
            RAISE EXCEPTION 'Hotfix 1.2 abortado (H01): RLS nao esta habilitado em storage.%.', v_tbl;
        END IF;
    END LOOP;

    SELECT count(*) INTO v_pol_count
    FROM pg_policies
    WHERE schemaname = 'storage' AND tablename IN ('objects', 'buckets');
    IF v_pol_count <> 0 THEN
        RAISE EXCEPTION 'Hotfix 1.2 abortado (H01): ainda existem % politicas em storage.objects/storage.buckets.', v_pol_count;
    END IF;

    -- 5.3 Verify effective privilege & inheritance boundaries for anon and authenticated
    FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
        -- Ensure role cannot bypass RLS or inherit privileged roles
        IF EXISTS (
            SELECT 1 FROM pg_roles
            WHERE rolname = v_role AND (rolsuper OR rolbypassrls)
        ) THEN
            RAISE EXCEPTION 'Hotfix 1.2 abortado (H01): role % possui rolsuper ou rolbypassrls.', v_role;
        END IF;

        FOR v_inherited_priv_role IN
            SELECT r.rolname
            FROM pg_roles r
            WHERE r.rolname IN (
                'postgres',
                'service_role',
                'supabase_admin',
                'supabase_storage_admin',
                'supabase_read_only_user',
                'pg_read_all_data',
                'pg_write_all_data'
            )
              AND pg_has_role(v_role, r.rolname, 'USAGE')
        LOOP
            RAISE EXCEPTION 'Hotfix 1.2 abortado (H01): role % herda privilegios de %.', v_role, v_inherited_priv_role.rolname;
        END LOOP;

        FOREACH v_tbl IN ARRAY ARRAY['objects', 'buckets'] LOOP
            SELECT c.oid, c.relowner, c.relacl
            INTO v_rel
            FROM pg_class c
            JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'storage' AND c.relname = v_tbl;

            IF v_rel.relowner = (SELECT oid FROM pg_roles WHERE rolname = v_role) THEN
                RAISE EXCEPTION 'Hotfix 1.2 abortado (H01): role % e owner de storage.%.', v_role, v_tbl;
            END IF;

            -- Non-RLS privileges must ALWAYS be FALSE via has_table_privilege & has_any_column_privilege
            FOREACH v_priv IN ARRAY ARRAY['TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN'] LOOP
                IF has_table_privilege(v_role, format('storage.%I', v_tbl), v_priv) THEN
                    RAISE EXCEPTION 'Hotfix 1.2 abortado (H01): has_table_privilege(%, storage.%, %) ainda e TRUE.', v_role, v_tbl, v_priv;
                END IF;
            END LOOP;

            IF has_any_column_privilege(v_role, format('storage.%I', v_tbl), 'REFERENCES') THEN
                RAISE EXCEPTION 'Hotfix 1.2 abortado (H01): has_any_column_privilege(%, storage.%, REFERENCES) ainda e TRUE.', v_role, v_tbl;
            END IF;

            -- Check table-level ACL entries: forbid PUBLIC, forbid any grant from non-relowner, forbid WITH GRANT OPTION
            IF v_rel.relacl IS NULL THEN
                v_bad_acl_count := 0;
            ELSE
                SELECT count(*)
                INTO v_bad_acl_count
                FROM aclexplode(v_rel.relacl) a
                LEFT JOIN pg_roles g ON g.oid = a.grantee
                WHERE (
                    a.grantee = 0
                    OR a.grantee = (SELECT oid FROM pg_roles WHERE rolname = v_role)
                    OR (g.rolname IS NOT NULL AND pg_has_role(v_role, g.rolname, 'USAGE'))
                )
                  AND (
                      a.grantee = 0
                      OR a.grantor <> v_rel.relowner
                      OR a.is_grantable
                      OR a.privilege_type NOT IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE')
                  );
            END IF;

            IF v_bad_acl_count > 0 THEN
                RAISE EXCEPTION 'Hotfix 1.2 abortado (H01): ACL residual nao autorizada encontrada em storage.% para % (% entradas).', v_tbl, v_role, v_bad_acl_count;
            END IF;

            -- For CRUD privileges not held via relowner (supabase_storage_admin) baseline, require has_table_privilege = false too
            FOREACH v_priv IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE'] LOOP
                IF v_rel.relacl IS NULL THEN
                    v_owner_has_priv := false;
                ELSE
                    SELECT EXISTS (
                        SELECT 1
                        FROM aclexplode(v_rel.relacl) a
                        WHERE a.grantor = v_rel.relowner
                          AND a.grantee = (SELECT oid FROM pg_roles WHERE rolname = v_role)
                          AND a.privilege_type = v_priv
                    ) INTO v_owner_has_priv;
                END IF;

                IF NOT v_owner_has_priv THEN
                    IF has_table_privilege(v_role, format('storage.%I', v_tbl), v_priv)
                       OR (
                           v_priv IN ('SELECT', 'INSERT', 'UPDATE')
                           AND has_any_column_privilege(v_role, format('storage.%I', v_tbl), v_priv)
                       ) THEN
                        RAISE EXCEPTION 'Hotfix 1.2 abortado (H01): privilegio efetivo % persistiu para % em storage.% sem baseline do owner.', v_priv, v_role, v_tbl;
                    END IF;
                END IF;
            END LOOP;

            -- Forbid any column-level ACL grants to PUBLIC/anon/authenticated/inherited roles
            SELECT count(*)
            INTO v_bad_col_acl_count
            FROM pg_attribute att
            CROSS JOIN LATERAL aclexplode(att.attacl) a
            LEFT JOIN pg_roles g ON g.oid = a.grantee
            WHERE att.attrelid = v_rel.oid
              AND att.attnum > 0
              AND NOT att.attisdropped
              AND att.attacl IS NOT NULL
              AND (
                  a.grantee = 0
                  OR a.grantee = (SELECT oid FROM pg_roles WHERE rolname = v_role)
                  OR (g.rolname IS NOT NULL AND pg_has_role(v_role, g.rolname, 'USAGE'))
              );

            IF v_bad_col_acl_count > 0 THEN
                RAISE EXCEPTION 'Hotfix 1.2 abortado (H01): privilegio de coluna residual em storage.% para %.', v_tbl, v_role;
            END IF;
        END LOOP;
    END LOOP;

    -- 5.4 Verify service_role retains operational schema + CRUD privileges
    IF NOT has_schema_privilege('service_role', 'storage', 'USAGE') THEN
        RAISE EXCEPTION 'Hotfix 1.2 abortado (H01): service_role perdeu USAGE no schema storage.';
    END IF;

    FOREACH v_tbl IN ARRAY ARRAY['objects', 'buckets'] LOOP
        FOREACH v_priv IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE'] LOOP
            IF NOT has_table_privilege('service_role', format('storage.%I', v_tbl), v_priv) THEN
                RAISE EXCEPTION 'Hotfix 1.2 abortado (H01): service_role perdeu privilegio % em storage.%.', v_priv, v_tbl;
            END IF;
            IF v_priv IN ('SELECT', 'INSERT', 'UPDATE')
               AND NOT has_any_column_privilege('service_role', format('storage.%I', v_tbl), v_priv) THEN
                RAISE EXCEPTION 'Hotfix 1.2 abortado (H01): service_role perdeu privilegio de coluna % em storage.%.', v_priv, v_tbl;
            END IF;
        END LOOP;
    END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';

COMMIT;
