-- Read-only verification queries for Security Hotfix 1.2 (Storage Hardening)
-- Safe to inspect before and after applying 20261207000000_security_hotfix_1_2_storage.sql.

-- 1. Verify all 4 legacy buckets are private (public = false) and check object count invariant
SELECT id, name, public, file_size_limit
FROM storage.buckets
ORDER BY id;

SELECT count(*) AS total_storage_objects
FROM storage.objects;

-- 2. Verify zero policies remain on storage.objects or storage.buckets
SELECT schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check
FROM pg_policies
WHERE schemaname = 'storage'
  AND tablename IN ('objects', 'buckets')
ORDER BY tablename, cmd, policyname;

-- 3. Verify RLS is enabled on storage.objects and storage.buckets
SELECT c.relname AS table_name, c.relrowsecurity AS rls_enabled, c.relowner::regrole::text AS table_owner
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'storage'
  AND c.relname IN ('objects', 'buckets')
ORDER BY 1;

-- 4. Verify effective privileges via has_table_privilege and has_any_column_privilege (authoritative over information_schema)
SELECT
    t.table_name,
    r.role_name,
    has_table_privilege(r.role_name, 'storage.' || t.table_name, 'TRUNCATE') AS can_truncate,
    has_table_privilege(r.role_name, 'storage.' || t.table_name, 'REFERENCES') AS can_references,
    has_table_privilege(r.role_name, 'storage.' || t.table_name, 'TRIGGER') AS can_trigger,
    has_table_privilege(r.role_name, 'storage.' || t.table_name, 'MAINTAIN') AS can_maintain,
    has_any_column_privilege(r.role_name, 'storage.' || t.table_name, 'REFERENCES') AS can_col_references,
    has_table_privilege(r.role_name, 'storage.' || t.table_name, 'SELECT') AS can_select,
    has_table_privilege(r.role_name, 'storage.' || t.table_name, 'INSERT') AS can_insert,
    has_table_privilege(r.role_name, 'storage.' || t.table_name, 'UPDATE') AS can_update,
    has_table_privilege(r.role_name, 'storage.' || t.table_name, 'DELETE') AS can_delete
FROM (VALUES ('objects'), ('buckets')) AS t(table_name)
CROSS JOIN (VALUES ('anon'), ('authenticated'), ('service_role')) AS r(role_name)
ORDER BY 1, 2;

-- 5. Inspect decomposed ACLs (aclexplode) including grantor and role inheritance check
SELECT
    c.relname AS table_name,
    COALESCE(g.rolname, 'PUBLIC') AS grantee,
    go.rolname AS grantor,
    a.privilege_type,
    a.is_grantable
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
CROSS JOIN LATERAL aclexplode(c.relacl) a
LEFT JOIN pg_roles g ON g.oid = a.grantee
LEFT JOIN pg_roles go ON go.oid = a.grantor
WHERE n.nspname = 'storage'
  AND c.relname IN ('objects', 'buckets')
  AND c.relacl IS NOT NULL
ORDER BY 1, 2, 3, 4;

-- 6. Verify anon & authenticated cannot bypass RLS or inherit privileged roles
SELECT
    r.rolname,
    r.rolsuper,
    r.rolbypassrls,
    pg_has_role(r.rolname, 'postgres', 'USAGE') AS inherits_postgres,
    pg_has_role(r.rolname, 'service_role', 'USAGE') AS inherits_service_role,
    pg_has_role(r.rolname, 'pg_read_all_data', 'USAGE') AS inherits_read_all
FROM pg_roles r
WHERE r.rolname IN ('anon', 'authenticated', 'service_role')
ORDER BY 1;
