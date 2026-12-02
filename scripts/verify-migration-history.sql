-- Read-only audit queries for supabase_migrations.schema_migrations & active migrations alignment
SELECT version, name
FROM supabase_migrations.schema_migrations
ORDER BY version;

SELECT count(*) AS recorded_migrations_count
FROM supabase_migrations.schema_migrations;
