-- Migration: 20261205000000_merchant_3_0_alpha_core.sql
-- Description: Additive & idempotent foundation for Merchant Center 3.0 Alpha.
--              Creates merchant_integrations, merchant_sync_jobs (with atomic concurrency lock,
--              lease recovery & exponential backoff RPC), merchant_product_status,
--              merchant_issues (safe uniqueness for NULL produto_id via scope_key), audit_logs,
--              strict service_role-only RLS, and retention cleanup RPC.
-- Note: Preserves 100% of existing Merchant 2.0 and 2.1 tables and columns.

-- 1. Shared updated_at trigger helper for Merchant 3.0 tables
CREATE OR REPLACE FUNCTION public.set_merchant_3_updated_at() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.updated_at = timezone('utc'::text, now());
    RETURN NEW;
END;
$$;

-- 2. public.merchant_integrations (configuration & sync_mode governance; NEVER stores secrets)
CREATE TABLE IF NOT EXISTS public.merchant_integrations (
    provider TEXT PRIMARY KEY,
    enabled BOOLEAN NOT NULL DEFAULT false,
    sync_mode TEXT NOT NULL DEFAULT 'xml_primary_api_readonly',
    merchant_account_id TEXT,
    data_source_id TEXT,
    gsc_site_url TEXT,
    ga4_property_id TEXT,
    config JSONB NOT NULL DEFAULT '{}'::jsonb,
    last_sync_at TIMESTAMPTZ,
    last_error TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    CONSTRAINT chk_merchant_integrations_provider
        CHECK (provider IN ('google_merchant', 'google_search_console', 'google_analytics', 'superfrete')),
    CONSTRAINT chk_merchant_integrations_sync_mode
        CHECK (sync_mode IN ('xml_primary_api_readonly', 'xml_primary_api_supplemental', 'api_primary'))
);

DROP TRIGGER IF EXISTS trg_merchant_integrations_updated_at ON public.merchant_integrations;
CREATE TRIGGER trg_merchant_integrations_updated_at
    BEFORE UPDATE ON public.merchant_integrations
    FOR EACH ROW
    EXECUTE FUNCTION public.set_merchant_3_updated_at();

INSERT INTO public.merchant_integrations (
    provider,
    enabled,
    sync_mode,
    config
)
VALUES (
    'google_merchant',
    false,
    'xml_primary_api_readonly',
    '{"write_locked": true, "alpha_readonly": true}'::jsonb
)
ON CONFLICT (provider) DO NOTHING;

-- 3. public.merchant_sync_jobs (idempotent queue + lease + atomic lock + backoff)
CREATE TABLE IF NOT EXISTS public.merchant_sync_jobs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    provider TEXT NOT NULL,
    job_type TEXT NOT NULL,
    idempotency_key TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'queued',
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 3,
    next_run_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    lease_owner TEXT,
    lease_expires_at TIMESTAMPTZ,
    locked_at TIMESTAMPTZ,
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    result_summary JSONB,
    error_message TEXT,
    created_by TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    started_at TIMESTAMPTZ,
    finished_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    CONSTRAINT chk_merchant_sync_jobs_status
        CHECK (status IN ('queued', 'running', 'succeeded', 'partial', 'failed', 'dead_letter', 'cancelled')),
    CONSTRAINT chk_merchant_sync_jobs_attempts
        CHECK (attempts >= 0 AND max_attempts >= 1 AND max_attempts <= 20)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_merchant_sync_jobs_active_lock
    ON public.merchant_sync_jobs (provider, job_type)
    WHERE status = 'running';

CREATE INDEX IF NOT EXISTS idx_merchant_sync_jobs_status_next_run
    ON public.merchant_sync_jobs (status, next_run_at);

CREATE INDEX IF NOT EXISTS idx_merchant_sync_jobs_provider_created
    ON public.merchant_sync_jobs (provider, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_merchant_sync_jobs_running_lease
    ON public.merchant_sync_jobs (lease_expires_at)
    WHERE status = 'running';

DROP TRIGGER IF EXISTS trg_merchant_sync_jobs_updated_at ON public.merchant_sync_jobs;
CREATE TRIGGER trg_merchant_sync_jobs_updated_at
    BEFORE UPDATE ON public.merchant_sync_jobs
    FOR EACH ROW
    EXECUTE FUNCTION public.set_merchant_3_updated_at();

-- 4. Atomic claim RPC with lease recovery and exponential backoff
CREATE OR REPLACE FUNCTION public.claim_merchant_sync_job(
    p_provider TEXT,
    p_job_type TEXT,
    p_lease_owner TEXT,
    p_lease_seconds INTEGER DEFAULT 120
) RETURNS SETOF public.merchant_sync_jobs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_now TIMESTAMPTZ := timezone('utc'::text, now());
    v_lease_secs INTEGER := GREATEST(30, LEAST(900, COALESCE(p_lease_seconds, 120)));
    v_candidate_id UUID;
BEGIN
    -- Serialize concurrent claim calls for the same (provider, job_type) atomically
    PERFORM pg_advisory_xact_lock(hashtext(p_provider || ':' || p_job_type));

    -- Recover interrupted jobs whose lease already expired
    UPDATE public.merchant_sync_jobs
    SET
        status = CASE
            WHEN attempts >= max_attempts THEN 'dead_letter'
            ELSE 'queued'
        END,
        lease_owner = NULL,
        lease_expires_at = NULL,
        locked_at = NULL,
        finished_at = CASE
            WHEN attempts >= max_attempts THEN v_now
            ELSE finished_at
        END,
        next_run_at = CASE
            WHEN attempts >= max_attempts THEN next_run_at
            ELSE v_now + make_interval(secs => LEAST(3600, (POWER(2, GREATEST(attempts, 1))::integer * 15)))
        END,
        error_message = COALESCE(error_message, 'Lease expirada antes da conclusão; recuperação automática aplicada.')
    WHERE provider = p_provider
      AND job_type = p_job_type
      AND status = 'running'
      AND lease_expires_at IS NOT NULL
      AND lease_expires_at < v_now;

    -- Respect active non-expired running lock
    IF EXISTS (
        SELECT 1
        FROM public.merchant_sync_jobs
        WHERE provider = p_provider
          AND job_type = p_job_type
          AND status = 'running'
    ) THEN
        RETURN;
    END IF;

    -- Claim next queued eligible job atomically
    SELECT id
    INTO v_candidate_id
    FROM public.merchant_sync_jobs
    WHERE provider = p_provider
      AND job_type = p_job_type
      AND status = 'queued'
      AND next_run_at <= v_now
    ORDER BY next_run_at ASC, created_at ASC
    LIMIT 1
    FOR UPDATE SKIP LOCKED;

    IF v_candidate_id IS NULL THEN
        RETURN;
    END IF;

    RETURN QUERY
    UPDATE public.merchant_sync_jobs
    SET
        status = 'running',
        attempts = attempts + 1,
        lease_owner = p_lease_owner,
        locked_at = v_now,
        started_at = v_now,
        lease_expires_at = v_now + make_interval(secs => v_lease_secs)
    WHERE id = v_candidate_id
      AND status = 'queued'
    RETURNING *;
EXCEPTION
    WHEN unique_violation THEN
        RETURN;
END;
$$;

-- 5. public.merchant_product_status (official Google Merchant API status mirror)
CREATE TABLE IF NOT EXISTS public.merchant_product_status (
    produto_id INTEGER PRIMARY KEY REFERENCES public.produtos(id) ON DELETE CASCADE,
    google_offer_id TEXT NOT NULL,
    google_product_name TEXT,
    approval_status TEXT NOT NULL DEFAULT 'unknown',
    destination_statuses JSONB NOT NULL DEFAULT '[]'::jsonb,
    item_issues_count INTEGER NOT NULL DEFAULT 0,
    last_synced_hash TEXT,
    last_google_sync_at TIMESTAMPTZ,
    raw_status_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    CONSTRAINT chk_merchant_product_status_approval
        CHECK (approval_status IN ('approved', 'disapproved', 'pending', 'limited', 'unknown')),
    CONSTRAINT chk_merchant_product_status_issues_count
        CHECK (item_issues_count >= 0)
);

CREATE INDEX IF NOT EXISTS idx_merchant_product_status_approval
    ON public.merchant_product_status (approval_status);

CREATE INDEX IF NOT EXISTS idx_merchant_product_status_offer_id
    ON public.merchant_product_status (google_offer_id);

DROP TRIGGER IF EXISTS trg_merchant_product_status_updated_at ON public.merchant_product_status;
CREATE TRIGGER trg_merchant_product_status_updated_at
    BEFORE UPDATE ON public.merchant_product_status
    FOR EACH ROW
    EXECUTE FUNCTION public.set_merchant_3_updated_at();

-- 6. public.merchant_issues (safe uniqueness even when produto_id IS NULL via scope_key)
CREATE TABLE IF NOT EXISTS public.merchant_issues (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    produto_id INTEGER NULL REFERENCES public.produtos(id) ON DELETE CASCADE,
    scope_key TEXT NOT NULL,
    source TEXT NOT NULL,
    code TEXT NOT NULL,
    severity TEXT NOT NULL,
    attribute TEXT,
    title TEXT NOT NULL,
    detail TEXT,
    resolution_hint TEXT,
    status TEXT NOT NULL DEFAULT 'open',
    first_seen_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    resolved_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    CONSTRAINT chk_merchant_issues_scope_key
        CHECK (scope_key = COALESCE(produto_id::text, 'global')),
    CONSTRAINT chk_merchant_issues_source
        CHECK (source IN ('local_audit', 'google_merchant_api', 'search_console', 'commerce_readiness')),
    CONSTRAINT chk_merchant_issues_severity
        CHECK (severity IN ('error', 'warning', 'info')),
    CONSTRAINT chk_merchant_issues_status
        CHECK (status IN ('open', 'resolved', 'ignored')),
    CONSTRAINT uq_merchant_issues_scope_source_code
        UNIQUE (scope_key, source, code)
);

CREATE INDEX IF NOT EXISTS idx_merchant_issues_status_severity
    ON public.merchant_issues (status, severity);

CREATE INDEX IF NOT EXISTS idx_merchant_issues_produto_id
    ON public.merchant_issues (produto_id)
    WHERE produto_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_merchant_issues_source_status
    ON public.merchant_issues (source, status);

DROP TRIGGER IF EXISTS trg_merchant_issues_updated_at ON public.merchant_issues;
CREATE TRIGGER trg_merchant_issues_updated_at
    BEFORE UPDATE ON public.merchant_issues
    FOR EACH ROW
    EXECUTE FUNCTION public.set_merchant_3_updated_at();

-- 7. public.audit_logs (sanitized administrative audit trail)
CREATE TABLE IF NOT EXISTS public.audit_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT,
    before_state JSONB,
    after_state JSONB,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at
    ON public.audit_logs (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_logs_entity
    ON public.audit_logs (entity_type, entity_id);

CREATE INDEX IF NOT EXISTS idx_audit_logs_action
    ON public.audit_logs (action);

-- 8. Data retention cleanup RPC (keeps operational tables bounded)
CREATE OR REPLACE FUNCTION public.cleanup_merchant_3_retention(
    p_jobs_days INTEGER DEFAULT 90,
    p_audit_days INTEGER DEFAULT 180
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_jobs_deleted INTEGER := 0;
    v_audits_deleted INTEGER := 0;
    v_jobs_cutoff TIMESTAMPTZ := timezone('utc'::text, now()) - make_interval(days => GREATEST(7, COALESCE(p_jobs_days, 90)));
    v_audits_cutoff TIMESTAMPTZ := timezone('utc'::text, now()) - make_interval(days => GREATEST(30, COALESCE(p_audit_days, 180)));
BEGIN
    DELETE FROM public.merchant_sync_jobs
    WHERE status IN ('succeeded', 'partial', 'failed', 'dead_letter', 'cancelled')
      AND COALESCE(finished_at, created_at) < v_jobs_cutoff;
    GET DIAGNOSTICS v_jobs_deleted = ROW_COUNT;

    DELETE FROM public.audit_logs
    WHERE created_at < v_audits_cutoff;
    GET DIAGNOSTICS v_audits_deleted = ROW_COUNT;

    RETURN jsonb_build_object(
        'jobs_deleted', v_jobs_deleted,
        'audit_logs_deleted', v_audits_deleted,
        'executed_at', timezone('utc'::text, now())
    );
END;
$$;

-- 9. Strict RLS & Privileges (service_role ONLY — anon/authenticated have zero access)
ALTER TABLE public.merchant_integrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.merchant_sync_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.merchant_product_status ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.merchant_issues ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.merchant_integrations FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.merchant_sync_jobs FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.merchant_product_status FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.merchant_issues FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.audit_logs FROM PUBLIC, anon, authenticated;

GRANT ALL ON public.merchant_integrations TO service_role;
GRANT ALL ON public.merchant_sync_jobs TO service_role;
GRANT ALL ON public.merchant_product_status TO service_role;
GRANT ALL ON public.merchant_issues TO service_role;
GRANT ALL ON public.audit_logs TO service_role;

DROP POLICY IF EXISTS "merchant_integrations_service_role_only" ON public.merchant_integrations;
CREATE POLICY "merchant_integrations_service_role_only"
    ON public.merchant_integrations
    FOR ALL
    TO service_role
    USING (true)
    WITH CHECK (true);

DROP POLICY IF EXISTS "merchant_sync_jobs_service_role_only" ON public.merchant_sync_jobs;
CREATE POLICY "merchant_sync_jobs_service_role_only"
    ON public.merchant_sync_jobs
    FOR ALL
    TO service_role
    USING (true)
    WITH CHECK (true);

DROP POLICY IF EXISTS "merchant_product_status_service_role_only" ON public.merchant_product_status;
CREATE POLICY "merchant_product_status_service_role_only"
    ON public.merchant_product_status
    FOR ALL
    TO service_role
    USING (true)
    WITH CHECK (true);

DROP POLICY IF EXISTS "merchant_issues_service_role_only" ON public.merchant_issues;
CREATE POLICY "merchant_issues_service_role_only"
    ON public.merchant_issues
    FOR ALL
    TO service_role
    USING (true)
    WITH CHECK (true);

DROP POLICY IF EXISTS "audit_logs_service_role_only" ON public.audit_logs;
CREATE POLICY "audit_logs_service_role_only"
    ON public.audit_logs
    FOR ALL
    TO service_role
    USING (true)
    WITH CHECK (true);

REVOKE ALL ON FUNCTION public.claim_merchant_sync_job(TEXT, TEXT, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_merchant_sync_job(TEXT, TEXT, TEXT, INTEGER) TO service_role;

REVOKE ALL ON FUNCTION public.cleanup_merchant_3_retention(INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_merchant_3_retention(INTEGER, INTEGER) TO service_role;

-- 10. Comments
COMMENT ON TABLE public.merchant_integrations IS '[Merchant 3.0 Alpha] External API configuration and sync_mode governance (never stores secrets)';
COMMENT ON TABLE public.merchant_sync_jobs IS '[Merchant 3.0 Alpha] Idempotent sync queue with atomic active lock, lease recovery and exponential backoff';
COMMENT ON TABLE public.merchant_product_status IS '[Merchant 3.0 Alpha] Official product status mirror retrieved read-only from Google Merchant API v1';
COMMENT ON TABLE public.merchant_issues IS '[Merchant 3.0 Alpha] Unified diagnostic issues with NULL-safe scope_key uniqueness';
COMMENT ON TABLE public.audit_logs IS '[Merchant 3.0 Alpha] Sanitized administrative audit trail';
