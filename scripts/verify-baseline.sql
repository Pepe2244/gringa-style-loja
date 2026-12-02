-- Read-only structural verification queries for Alpha.3 Baseline + Alpha.4 + Hotfix 1.2 (18 dimensions)
-- Intended for clean-install and equivalence verification in isolated environments.

-- 1. Count public base tables & confirm 100% RLS enabled
SELECT
    count(*) AS total_public_tables,
    count(*) FILTER (WHERE rowsecurity) AS rls_enabled_tables
FROM pg_tables
WHERE schemaname = 'public';

-- 2. Verify legacy compatibility objects preserved
SELECT EXISTS (
    SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'galeria_b2b'
) AS has_galeria_b2b;

SELECT count(*) AS legacy_produtos_columns_present
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'produtos'
  AND column_name IN ('emEstoque', 'destaque_novo_ate', 'technical_specs', 'peso', 'largura', 'altura', 'comprimento');

-- 3. Verify columns, full types/modifiers, defaults, and nullability
SELECT
    count(*) AS total_columns,
    count(*) FILTER (WHERE is_nullable = 'NO') AS not_null_columns,
    count(*) FILTER (WHERE column_default IS NOT NULL) AS defaulted_columns,
    count(*) FILTER (WHERE is_identity = 'YES') AS identity_columns
FROM information_schema.columns
WHERE table_schema = 'public';

-- 4. Verify constraints (PK, UNIQUE, CHECK, FK) and indexes
SELECT contype, count(*) AS total
FROM pg_constraint con
JOIN pg_namespace n ON n.oid = con.connamespace
WHERE n.nspname = 'public'
GROUP BY contype
ORDER BY contype;

SELECT count(*) AS total_public_indexes
FROM pg_indexes
WHERE schemaname = 'public';

-- 5. Verify sequences (5 explicit + 9 identity = 14)
SELECT sequencename, data_type, start_value, increment_by
FROM pg_sequences
WHERE schemaname = 'public'
ORDER BY sequencename;

-- 6. Verify functions, SECURITY DEFINER, search_path, triggers, views, and RLS policies
SELECT
    p.proname,
    pg_get_function_identity_arguments(p.oid) AS args,
    p.prosecdef AS security_definer,
    p.proconfig AS function_config
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname NOT LIKE 'unaccent%'
ORDER BY p.proname;

SELECT tgname, tgrelid::regclass::text AS table_name
FROM pg_trigger t
JOIN pg_class c ON c.oid = t.tgrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND NOT t.tgisinternal
ORDER BY 2, 1;

SELECT viewname FROM pg_views WHERE schemaname = 'public' ORDER BY viewname;
SELECT tablename, policyname, cmd, roles FROM pg_policies WHERE schemaname = 'public' ORDER BY tablename, policyname;

-- 7. Verify effective ACLs and default privileges
SELECT
    c.relname AS table_name,
    has_table_privilege('anon', 'public.' || c.relname, 'SELECT') AS anon_select,
    has_table_privilege('anon', 'public.' || c.relname, 'INSERT') AS anon_insert,
    has_table_privilege('authenticated', 'public.' || c.relname, 'SELECT') AS auth_select,
    has_table_privilege('service_role', 'public.' || c.relname, 'SELECT') AS svc_select
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind IN ('r', 'v')
ORDER BY c.relname;

SELECT defaclrole::regrole::text AS role_name, defaclobjtype, defaclacl::text
FROM pg_default_acl
WHERE defaclnamespace = 'public'::regnamespace
ORDER BY 1, 2;

-- 8. Verify Merchant safe disabled defaults, shipping policies, Realtime, extensions, and zero secrets
SELECT provider, enabled, sync_mode, config
FROM public.merchant_integrations
WHERE provider = 'google_merchant';

SELECT count(*) AS manual_shipping_policies
FROM public.shipping_policies
WHERE shipping_mode = 'manual' AND active = true;

SELECT pubname, schemaname, tablename
FROM pg_publication_tables
WHERE pubname = 'supabase_realtime'
ORDER BY schemaname, tablename;

SELECT e.extname, n.nspname AS schema_name
FROM pg_extension e
JOIN pg_namespace n ON n.oid = e.extnamespace
ORDER BY e.extname;

SELECT
    id,
    superfrete_token IS NULL AS token_is_null,
    correios_usuario IS NULL AS correios_user_is_null,
    correios_senha IS NULL AS correios_pass_is_null
FROM public.configuracoes_site;
