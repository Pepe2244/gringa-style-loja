-- ==============================================================================
-- GRINGA STYLE SECURITY HOTFIX 1.0 — AUDITORIA SOMENTE LEITURA PARA PRODUCAO
-- ==============================================================================
-- INSTRUCOES:
--   * Este arquivo contem EXCLUSIVAMENTE consultas SELECT (somente leitura).
--   * Nao executa DDL, DML, GRANT, REVOKE, ALTER, DROP ou CREATE.
--   * Execute manualmente no SQL Editor do Supabase de producao somente quando
--     autorizado, para comparar o estado real de producao antes/depois do hotfix.
-- ==============================================================================

-- 1. Privilegios efetivos nas tabelas do schema public (PUBLIC, anon, authenticated, service_role)
SELECT
    table_name,
    grantee,
    string_agg(privilege_type, ', ' ORDER BY privilege_type) AS privileges
FROM information_schema.table_privileges
WHERE table_schema = 'public'
  AND grantee IN ('PUBLIC', 'anon', 'authenticated', 'service_role')
GROUP BY table_name, grantee
ORDER BY table_name, grantee;

-- 2. Privilegios por coluna nas tabelas sensiveis (configuracoes_site, premios, produtos)
SELECT
    table_name,
    column_name,
    grantee,
    string_agg(privilege_type, ', ' ORDER BY privilege_type) AS column_privileges
FROM information_schema.column_privileges
WHERE table_schema = 'public'
  AND table_name IN ('configuracoes_site', 'premios', 'produtos')
  AND grantee IN ('PUBLIC', 'anon', 'authenticated')
GROUP BY table_name, column_name, grantee
ORDER BY table_name, column_name, grantee;

-- 3. Verificacao especifica das 3 colunas de credenciais em public.configuracoes_site
SELECT
    c.relname AS table_name,
    a.attname AS column_name,
    has_column_privilege('anon', c.oid, a.attnum, 'SELECT') AS anon_select,
    has_column_privilege('authenticated', c.oid, a.attnum, 'SELECT') AS authenticated_select,
    has_column_privilege('service_role', c.oid, a.attnum, 'SELECT') AS service_role_select
FROM pg_attribute AS a
JOIN pg_class AS c ON c.oid = a.attrelid
JOIN pg_namespace AS n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname = 'configuracoes_site'
  AND a.attname IN ('superfrete_token', 'correios_usuario', 'correios_senha', 'cep_origem', 'campanha_ativa_id')
  AND a.attnum > 0
  AND NOT a.attisdropped
ORDER BY a.attname;

-- 4. Privilegios em sequencias do schema public
SELECT
    c.relname AS sequence_name,
    r.rolname AS grantee,
    has_sequence_privilege(r.rolname, c.oid, 'USAGE') AS can_usage,
    has_sequence_privilege(r.rolname, c.oid, 'SELECT') AS can_select,
    has_sequence_privilege(r.rolname, c.oid, 'UPDATE') AS can_update
FROM pg_class AS c
JOIN pg_namespace AS n ON n.oid = c.relnamespace
CROSS JOIN pg_roles AS r
WHERE n.nspname = 'public'
  AND c.relkind = 'S'
  AND r.rolname IN ('anon', 'authenticated', 'service_role')
ORDER BY c.relname, r.rolname;

-- 5. Auditoria completa das funcoes em public (SECURITY DEFINER, search_path e EXECUTE)
SELECT
    p.oid::regprocedure AS function_signature,
    p.prosecdef AS is_security_definer,
    p.proconfig AS function_config,
    has_function_privilege('public', p.oid, 'EXECUTE') AS public_execute,
    has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_execute,
    has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_execute,
    has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role_execute
FROM pg_proc AS p
JOIN pg_namespace AS n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
ORDER BY p.oid::regprocedure::text;

-- 6. Status do Row Level Security (RLS) em todas as tabelas/views do schema public
SELECT
    n.nspname AS schema_name,
    c.relname AS object_name,
    c.relkind AS object_kind,
    c.relrowsecurity AS rls_enabled,
    c.relforcerowsecurity AS rls_forced
FROM pg_class AS c
JOIN pg_namespace AS n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relkind IN ('r', 'p', 'v')
ORDER BY c.relkind, c.relname;

-- 7. Listagem completa de politicas RLS em public
SELECT
    tablename,
    policyname,
    permissive,
    roles,
    cmd,
    qual,
    with_check
FROM pg_policies
WHERE schemaname = 'public'
ORDER BY tablename, policyname;

-- 8. Default privileges (pg_default_acl) no schema public
SELECT
    defaclrole::regrole AS owner_role,
    defaclnamespace::regnamespace AS schema_name,
    defaclobjtype AS object_type,
    defaclacl AS default_acl
FROM pg_default_acl
WHERE defaclnamespace = 'public'::regnamespace
ORDER BY defaclrole::regrole::text, defaclobjtype;

-- 9. Triggers ativos em public (com mascaramento de credenciais/JWTs na exibicao)
SELECT
    t.tgname AS trigger_name,
    c.relname AS table_name,
    p.proname AS trigger_function,
    CASE
        WHEN pg_get_triggerdef(t.oid) ~* 'bearer\s+eyJ'
        THEN regexp_replace(pg_get_triggerdef(t.oid), 'Bearer\s+[A-Za-z0-9._-]+', 'Bearer <REDACTED_JWT>', 'gi')
        ELSE pg_get_triggerdef(t.oid)
    END AS sanitized_trigger_definition
FROM pg_trigger AS t
JOIN pg_class AS c ON c.oid = t.tgrelid
JOIN pg_namespace AS n ON n.oid = c.relnamespace
JOIN pg_proc AS p ON p.oid = t.tgfoid
WHERE n.nspname = 'public'
  AND NOT t.tgisinternal
ORDER BY c.relname, t.tgname;

-- 10. Tabelas publicadas no Supabase Realtime
SELECT
    pubname,
    schemaname,
    tablename
FROM pg_publication_tables
WHERE schemaname = 'public'
ORDER BY pubname, tablename;

-- 11. Verificacao da view publica de configuracoes e drift de colunas em rifas/cupons/push_subscriptions
SELECT
    table_name,
    column_name,
    data_type
FROM information_schema.columns
WHERE table_schema = 'public'
  AND (
      (table_name = 'configuracoes_site_publica')
      OR (table_name = 'rifas' AND column_name IN ('preco_numero_desconto_quantidade', 'preco_numero_desconto'))
      OR (table_name = 'cupons' AND column_name IN ('limite_uso', 'limite_usos', 'usos_atuais', 'quantidade_usos'))
      OR (table_name = 'push_subscriptions' AND column_name IN ('auth', 'p256dh', 'keys', 'user_id'))
  )
ORDER BY table_name, column_name;
