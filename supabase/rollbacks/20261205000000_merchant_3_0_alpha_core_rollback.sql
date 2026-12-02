-- Rollback: 20261205000000_merchant_3_0_alpha_core_rollback.sql
-- Description: Safe reversible rollback for Merchant Center 3.0 Alpha / Alpha.2 / Alpha.3 objects.
--
-- OPERATIONAL PRIORITY (NON-DESTRUCTIVE FIRST):
--   1. Before dropping any tables, disable the feature non-destructively:
--      - Set env MERCHANT_3_ALPHA_ENABLED=false
--      - Set UPDATE public.merchant_integrations SET enabled = false;
--   2. Export/backup audit_logs, merchant_sync_jobs, merchant_product_status,
--      merchant_issues, and merchant_integrations via pg_dump or Supabase export
--      if historical telemetry must be preserved.
--   3. This script DOES NOT modify produtos, shipping_policies, pedidos, or analytics_* tables,
--      and preserves 100% of Security Hotfix 1.0 and Merchant 2.1.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- 1. Drop RPC functions added in Merchant 3.0 Alpha / Alpha.2 / Alpha.3
DROP FUNCTION IF EXISTS public.cleanup_merchant_3_retention(INTEGER, INTEGER);
DROP FUNCTION IF EXISTS public.fail_merchant_sync_job(UUID, TEXT, BIGINT, TEXT);
DROP FUNCTION IF EXISTS public.commit_merchant_readonly_sync_result(UUID, TEXT, BIGINT, TEXT, JSONB, JSONB, JSONB, JSONB);
DROP FUNCTION IF EXISTS public.commit_merchant_readonly_sync_result(UUID, TEXT, BIGINT, TEXT, JSONB, JSONB, BOOLEAN, JSONB);
DROP FUNCTION IF EXISTS public.renew_merchant_sync_lease(UUID, TEXT, BIGINT, INTEGER);
DROP FUNCTION IF EXISTS public.claim_merchant_sync_job(TEXT, TEXT, TEXT, INTEGER);

-- 2. Drop triggers cleanly before tables
DROP TRIGGER IF EXISTS trg_merchant_issues_updated_at ON public.merchant_issues;
DROP TRIGGER IF EXISTS trg_merchant_product_status_updated_at ON public.merchant_product_status;
DROP TRIGGER IF EXISTS trg_merchant_sync_jobs_updated_at ON public.merchant_sync_jobs;
DROP TRIGGER IF EXISTS trg_merchant_integrations_updated_at ON public.merchant_integrations;

-- 3. Drop Merchant 3.0 Alpha / Alpha.2 / Alpha.3 tables (additive objects only)
DROP TABLE IF EXISTS public.audit_logs;
DROP TABLE IF EXISTS public.merchant_issues;
DROP TABLE IF EXISTS public.merchant_product_status;
DROP TABLE IF EXISTS public.merchant_sync_jobs;
DROP TABLE IF EXISTS public.merchant_integrations;

-- 4. Drop monotonic fencing sequence and trigger helper function
DROP SEQUENCE IF EXISTS public.merchant_sync_fencing_seq;
DROP FUNCTION IF EXISTS public.set_merchant_3_updated_at();

-- 5. Reload PostgREST schema cache
NOTIFY pgrst, 'reload schema';

COMMIT;
