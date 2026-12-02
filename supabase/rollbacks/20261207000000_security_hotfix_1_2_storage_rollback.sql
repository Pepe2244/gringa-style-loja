-- Rollback: 20261207000000_security_hotfix_1_2_storage_rollback.sql
-- Description: Safe operational rollback for Security Hotfix 1.2.
--
-- IMPORTANT SECURITY POLICY DISTINCTION:
--   1. Technical Rollback (this script): preserves safe deny-by-default Storage posture.
--      It NEVER restores the 23 insecure legacy policies (such as "Noem 1vp4it5_*" WITH CHECK (true),
--      "Public Access", "Autenticados gerenciam arquivos", or anonymous JPG folder policies),
--      NEVER re-grants TRUNCATE/REFERENCES/TRIGGER/MAINTAIN to anon/authenticated/PUBLIC,
--      and NEVER performs direct UPDATE on storage.buckets (H02).
--   2. Safe Operational State: all buckets remain private (public = false) and managed via service_role
--      or Cloudflare R2.
--   3. Vulnerable Legacy Restoration (FORBIDDEN): restoring unrestricted anon write/delete/read
--      policies is intentionally NOT automated and must NEVER be executed in production.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- Guarantee service_role operational access remains intact on storage.objects and storage.buckets
DO $$
DECLARE
    v_tbl TEXT;
BEGIN
    FOREACH v_tbl IN ARRAY ARRAY['objects', 'buckets'] LOOP
        IF EXISTS (
            SELECT 1
            FROM information_schema.tables
            WHERE table_schema = 'storage' AND table_name = v_tbl
        ) THEN
            EXECUTE format(
                'REVOKE TRUNCATE, REFERENCES, TRIGGER, MAINTAIN ON TABLE storage.%I FROM PUBLIC, anon, authenticated',
                v_tbl
            );
            EXECUTE format(
                'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE storage.%I TO service_role',
                v_tbl
            );
        END IF;
    END LOOP;

    IF NOT has_schema_privilege('service_role', 'storage', 'USAGE') THEN
        EXECUTE 'GRANT USAGE ON SCHEMA storage TO service_role';
    END IF;
END $$;

-- Pre-COMMIT validation: ensure safe posture was never degraded and buckets remain private (without direct UPDATE)
DO $$
DECLARE
    v_tbl TEXT;
    v_role TEXT;
    v_priv TEXT;
    v_public_buckets INTEGER;
    v_rls_disabled INTEGER;
    v_storage_policies INTEGER;
BEGIN
    SELECT count(*) INTO v_public_buckets
    FROM storage.buckets
    WHERE public IS DISTINCT FROM false;

    IF v_public_buckets > 0 THEN
        RAISE EXCEPTION 'Rollback seguro abortado: existem % buckets publicos; privatize-os via painel/API oficial.', v_public_buckets;
    END IF;

    SELECT count(*) INTO v_rls_disabled
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'storage'
      AND c.relname IN ('objects', 'buckets')
      AND c.relkind = 'r'
      AND NOT c.relrowsecurity;

    IF v_rls_disabled > 0 THEN
        RAISE EXCEPTION 'Rollback seguro abortado: RLS desabilitado em storage.objects/storage.buckets.';
    END IF;

    SELECT count(*) INTO v_storage_policies
    FROM pg_policies
    WHERE schemaname = 'storage'
      AND tablename IN ('objects', 'buckets');

    IF v_storage_policies > 0 THEN
        RAISE EXCEPTION 'Rollback seguro abortado: detectadas % politicas em storage.*', v_storage_policies;
    END IF;

    FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
        FOREACH v_tbl IN ARRAY ARRAY['objects', 'buckets'] LOOP
            FOREACH v_priv IN ARRAY ARRAY['TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN'] LOOP
                IF has_table_privilege(v_role, format('storage.%I', v_tbl), v_priv) THEN
                    RAISE EXCEPTION 'Rollback seguro abortado: privilegio % ainda ativo para % em storage.%.', v_priv, v_role, v_tbl;
                END IF;
            END LOOP;
        END LOOP;
    END LOOP;

    FOREACH v_tbl IN ARRAY ARRAY['objects', 'buckets'] LOOP
        FOREACH v_priv IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE'] LOOP
            IF NOT has_table_privilege('service_role', format('storage.%I', v_tbl), v_priv) THEN
                RAISE EXCEPTION 'Rollback seguro abortado: service_role sem privilegio % em storage.%.', v_priv, v_tbl;
            END IF;
        END LOOP;
    END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';

COMMIT;
