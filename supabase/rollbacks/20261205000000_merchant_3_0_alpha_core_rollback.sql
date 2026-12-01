-- Rollback: 20261205000000_merchant_3_0_alpha_core_rollback.sql
-- Description: Safe reversible rollback for Merchant Center 3.0 Alpha foundation tables and RPCs.
-- IMPORTANT: Before running in production, export/backup audit_logs, merchant_sync_jobs,
--            merchant_product_status, merchant_issues, and merchant_integrations if history
--            must be preserved (for example via pg_dump or Supabase SQL export).
--            This script DOES NOT modify produtos, shipping_policies, pedidos, or analytics_* tables.

-- 1. Drop RPC functions added in Merchant 3.0 Alpha
DROP FUNCTION IF EXISTS public.cleanup_merchant_3_retention(INTEGER, INTEGER);
DROP FUNCTION IF EXISTS public.claim_merchant_sync_job(TEXT, TEXT, TEXT, INTEGER);

-- 2. Drop triggers cleanly before tables
DROP TRIGGER IF EXISTS trg_merchant_issues_updated_at ON public.merchant_issues;
DROP TRIGGER IF EXISTS trg_merchant_product_status_updated_at ON public.merchant_product_status;
DROP TRIGGER IF EXISTS trg_merchant_sync_jobs_updated_at ON public.merchant_sync_jobs;
DROP TRIGGER IF EXISTS trg_merchant_integrations_updated_at ON public.merchant_integrations;

-- 3. Drop Merchant 3.0 Alpha tables (additive objects only)
DROP TABLE IF EXISTS public.audit_logs;
DROP TABLE IF EXISTS public.merchant_issues;
DROP TABLE IF EXISTS public.merchant_product_status;
DROP TABLE IF EXISTS public.merchant_sync_jobs;
DROP TABLE IF EXISTS public.merchant_integrations;

-- 4. Drop trigger helper function
DROP FUNCTION IF EXISTS public.set_merchant_3_updated_at();
