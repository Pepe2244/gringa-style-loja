-- Migration: 20261205000000_merchant_3_0_alpha_core.sql
-- Description: Additive & idempotent foundation for Merchant Center 3.0 Alpha / Alpha.3.
--              Includes monotonic fencing tokens, atomic concurrency lock, lease renewal &
--              recovery, exponential backoff, post-lock clock_timestamp() expiration checks in
--              claim/renew/commit/fail, granular per-(account, produto_id, scope_key, reporting_context)
--              issue reconciliation, NULL-safe multi-context uniqueness in merchant_issues,
--              audit_logs, strict service_role-only RLS + internal backend guards (42501),
--              safe search_path = public, pg_temp, and retention cleanup RPC.
-- Note: Preserves 100% of existing Security Hotfix 1.0, Merchant 2.0, and Merchant 2.1 protections.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- 1. Shared updated_at trigger helper & monotonic fencing sequence
CREATE OR REPLACE FUNCTION public.set_merchant_3_updated_at() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
    NEW.updated_at = clock_timestamp();
    RETURN NEW;
END;
$$;

CREATE SEQUENCE IF NOT EXISTS public.merchant_sync_fencing_seq
    AS BIGINT
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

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
    last_fencing_token BIGINT NOT NULL DEFAULT 0,
    last_synced_account_id TEXT,
    last_sync_at TIMESTAMPTZ,
    last_error TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_merchant_integrations_provider
        CHECK (provider IN ('google_merchant', 'google_search_console', 'google_analytics', 'superfrete')),
    CONSTRAINT chk_merchant_integrations_sync_mode
        CHECK (sync_mode IN ('xml_primary_api_readonly', 'xml_primary_api_supplemental', 'api_primary'))
);

ALTER TABLE public.merchant_integrations
    ADD COLUMN IF NOT EXISTS last_fencing_token BIGINT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS last_synced_account_id TEXT;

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

-- 3. public.merchant_sync_jobs (idempotent queue + lease + fencing token + atomic lock + backoff)
CREATE TABLE IF NOT EXISTS public.merchant_sync_jobs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    provider TEXT NOT NULL,
    job_type TEXT NOT NULL,
    idempotency_key TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'queued',
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 3,
    next_run_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    lease_owner TEXT,
    lease_expires_at TIMESTAMPTZ,
    locked_at TIMESTAMPTZ,
    fencing_token BIGINT NOT NULL DEFAULT 0,
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    result_summary JSONB,
    error_message TEXT,
    created_by TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    started_at TIMESTAMPTZ,
    finished_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_merchant_sync_jobs_status
        CHECK (status IN ('queued', 'running', 'succeeded', 'partial', 'failed', 'dead_letter', 'cancelled')),
    CONSTRAINT chk_merchant_sync_jobs_attempts
        CHECK (attempts >= 0 AND max_attempts >= 1 AND max_attempts <= 20)
);

ALTER TABLE public.merchant_sync_jobs
    ADD COLUMN IF NOT EXISTS fencing_token BIGINT NOT NULL DEFAULT 0;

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

-- 4. Atomic claim RPC with lease recovery, monotonic fencing token, post-lock clock_timestamp() and exponential backoff
CREATE OR REPLACE FUNCTION public.claim_merchant_sync_job(
    p_provider TEXT,
    p_job_type TEXT,
    p_lease_owner TEXT,
    p_lease_seconds INTEGER DEFAULT 120
) RETURNS SETOF public.merchant_sync_jobs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_raw_claims TEXT;
    v_jwt_role TEXT;
    v_pg_role TEXT;
    v_now TIMESTAMPTZ;
    v_lease_secs INTEGER := GREATEST(30, LEAST(900, COALESCE(p_lease_seconds, 120)));
    v_candidate_id UUID;
    v_next_token BIGINT;
BEGIN
    v_raw_claims := NULLIF(current_setting('request.jwt.claims', true), '');
    v_jwt_role := COALESCE(
        NULLIF(current_setting('request.jwt.claim.role', true), ''),
        CASE
            WHEN v_raw_claims IS NOT NULL AND left(btrim(v_raw_claims), 1) = '{'
            THEN v_raw_claims::jsonb ->> 'role'
            ELSE NULL
        END
    );
    v_pg_role := NULLIF(current_setting('role', true), '');
    IF (v_jwt_role IS NOT NULL AND v_jwt_role <> 'service_role')
       OR (v_pg_role IS NOT NULL AND v_pg_role NOT IN ('none', 'service_role', 'postgres', 'supabase_admin')) THEN
        RAISE EXCEPTION 'Acesso negado: execução restrita ao backend autorizado.' USING ERRCODE = '42501';
    END IF;

    IF NULLIF(btrim(p_provider), '') IS NULL
       OR NULLIF(btrim(p_job_type), '') IS NULL
       OR NULLIF(btrim(p_lease_owner), '') IS NULL THEN
        RAISE EXCEPTION 'Parâmetros inválidos para claim_merchant_sync_job.';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext(p_provider || ':' || p_job_type));
    v_now := clock_timestamp();

    -- Recover interrupted jobs whose lease is null or expired (inclusive <= v_now)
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
      AND (lease_expires_at IS NULL OR lease_expires_at <= v_now);

    -- Respect active non-expired running lock
    IF EXISTS (
        SELECT 1
        FROM public.merchant_sync_jobs
        WHERE provider = p_provider
          AND job_type = p_job_type
          AND status = 'running'
          AND lease_expires_at IS NOT NULL
          AND lease_expires_at > v_now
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

    v_next_token := nextval('public.merchant_sync_fencing_seq');

    RETURN QUERY
    UPDATE public.merchant_sync_jobs
    SET
        status = 'running',
        attempts = attempts + 1,
        lease_owner = p_lease_owner,
        locked_at = v_now,
        started_at = v_now,
        lease_expires_at = v_now + make_interval(secs => v_lease_secs),
        fencing_token = v_next_token
    WHERE id = v_candidate_id
      AND status = 'queued'
    RETURNING *;
EXCEPTION
    WHEN unique_violation THEN
        RETURN;
END;
$$;

-- 5. Lease renewal RPC with advisory + row locks and post-lock clock_timestamp()
CREATE OR REPLACE FUNCTION public.renew_merchant_sync_lease(
    p_job_id UUID,
    p_lease_owner TEXT,
    p_fencing_token BIGINT,
    p_lease_seconds INTEGER DEFAULT 120
) RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_raw_claims TEXT;
    v_jwt_role TEXT;
    v_pg_role TEXT;
    v_provider TEXT;
    v_job_type TEXT;
    v_job public.merchant_sync_jobs%ROWTYPE;
    v_now TIMESTAMPTZ;
    v_lease_secs INTEGER := GREATEST(30, LEAST(900, COALESCE(p_lease_seconds, 120)));
    v_rows INTEGER := 0;
BEGIN
    v_raw_claims := NULLIF(current_setting('request.jwt.claims', true), '');
    v_jwt_role := COALESCE(
        NULLIF(current_setting('request.jwt.claim.role', true), ''),
        CASE
            WHEN v_raw_claims IS NOT NULL AND left(btrim(v_raw_claims), 1) = '{'
            THEN v_raw_claims::jsonb ->> 'role'
            ELSE NULL
        END
    );
    v_pg_role := NULLIF(current_setting('role', true), '');
    IF (v_jwt_role IS NOT NULL AND v_jwt_role <> 'service_role')
       OR (v_pg_role IS NOT NULL AND v_pg_role NOT IN ('none', 'service_role', 'postgres', 'supabase_admin')) THEN
        RAISE EXCEPTION 'Acesso negado: execução restrita ao backend autorizado.' USING ERRCODE = '42501';
    END IF;

    IF p_job_id IS NULL OR NULLIF(btrim(p_lease_owner), '') IS NULL OR p_fencing_token IS NULL OR p_fencing_token <= 0 THEN
        RETURN false;
    END IF;

    SELECT provider, job_type
    INTO v_provider, v_job_type
    FROM public.merchant_sync_jobs
    WHERE id = p_job_id;

    IF NOT FOUND THEN
        RETURN false;
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext(v_provider || ':' || v_job_type));

    SELECT *
    INTO v_job
    FROM public.merchant_sync_jobs
    WHERE id = p_job_id
    FOR UPDATE;

    v_now := clock_timestamp();

    IF v_job.id IS NULL
       OR v_job.status <> 'running'
       OR v_job.lease_owner IS DISTINCT FROM p_lease_owner
       OR v_job.fencing_token <> p_fencing_token
       OR v_job.lease_expires_at IS NULL
       OR v_job.lease_expires_at <= v_now THEN
        RETURN false;
    END IF;

    UPDATE public.merchant_sync_jobs
    SET lease_expires_at = v_now + make_interval(secs => v_lease_secs)
    WHERE id = p_job_id
      AND status = 'running'
      AND lease_owner = p_lease_owner
      AND fencing_token = p_fencing_token
      AND lease_expires_at IS NOT NULL
      AND lease_expires_at > v_now;

    GET DIAGNOSTICS v_rows = ROW_COUNT;
    RETURN (v_rows = 1);
END;
$$;

-- 6. public.merchant_product_status (official Google Merchant API status mirror)
CREATE TABLE IF NOT EXISTS public.merchant_product_status (
    produto_id INTEGER PRIMARY KEY REFERENCES public.produtos(id) ON DELETE CASCADE,
    account_id TEXT NOT NULL DEFAULT '',
    google_offer_id TEXT NOT NULL,
    google_product_name TEXT,
    approval_status TEXT NOT NULL DEFAULT 'unknown',
    destination_statuses JSONB NOT NULL DEFAULT '[]'::jsonb,
    item_issues_count INTEGER NOT NULL DEFAULT 0,
    fencing_token BIGINT NOT NULL DEFAULT 0,
    last_synced_hash TEXT,
    last_google_sync_at TIMESTAMPTZ,
    raw_status_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_merchant_product_status_approval
        CHECK (approval_status IN ('approved', 'disapproved', 'pending', 'limited', 'unknown')),
    CONSTRAINT chk_merchant_product_status_issues_count
        CHECK (item_issues_count >= 0)
);

ALTER TABLE public.merchant_product_status
    ADD COLUMN IF NOT EXISTS account_id TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS fencing_token BIGINT NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_merchant_product_status_approval
    ON public.merchant_product_status (approval_status);

CREATE INDEX IF NOT EXISTS idx_merchant_product_status_offer_id
    ON public.merchant_product_status (google_offer_id);

CREATE INDEX IF NOT EXISTS idx_merchant_product_status_account_id
    ON public.merchant_product_status (account_id);

DROP TRIGGER IF EXISTS trg_merchant_product_status_updated_at ON public.merchant_product_status;
CREATE TRIGGER trg_merchant_product_status_updated_at
    BEFORE UPDATE ON public.merchant_product_status
    FOR EACH ROW
    EXECUTE FUNCTION public.set_merchant_3_updated_at();

-- 7. public.merchant_issues (NULL-safe + account/destination/attribute-aware issue_key)
CREATE TABLE IF NOT EXISTS public.merchant_issues (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    produto_id INTEGER NULL REFERENCES public.produtos(id) ON DELETE CASCADE,
    scope_key TEXT NOT NULL,
    account_id TEXT NOT NULL DEFAULT '',
    reporting_context TEXT NOT NULL DEFAULT 'GENERAL',
    issue_key TEXT NOT NULL,
    source TEXT NOT NULL,
    code TEXT NOT NULL,
    severity TEXT NOT NULL,
    attribute TEXT,
    title TEXT NOT NULL,
    detail TEXT,
    resolution_hint TEXT,
    status TEXT NOT NULL DEFAULT 'open',
    fencing_token BIGINT NOT NULL DEFAULT 0,
    first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    resolved_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_merchant_issues_scope_key
        CHECK (scope_key = COALESCE(produto_id::text, 'global')),
    CONSTRAINT chk_merchant_issues_source
        CHECK (source IN ('local_audit', 'google_merchant_api', 'search_console', 'commerce_readiness')),
    CONSTRAINT chk_merchant_issues_severity
        CHECK (severity IN ('error', 'warning', 'info')),
    CONSTRAINT chk_merchant_issues_status
        CHECK (status IN ('open', 'resolved', 'ignored')),
    CONSTRAINT uq_merchant_issues_source_issue_key
        UNIQUE (source, issue_key)
);

ALTER TABLE public.merchant_issues
    ADD COLUMN IF NOT EXISTS account_id TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS reporting_context TEXT NOT NULL DEFAULT 'GENERAL',
    ADD COLUMN IF NOT EXISTS issue_key TEXT,
    ADD COLUMN IF NOT EXISTS fencing_token BIGINT NOT NULL DEFAULT 0;

UPDATE public.merchant_issues
SET issue_key = COALESCE(
    issue_key,
    account_id || '::' || scope_key || '::' || reporting_context || '::' || COALESCE(attribute, 'general') || '::' || code
)
WHERE issue_key IS NULL;

ALTER TABLE public.merchant_issues
    ALTER COLUMN issue_key SET NOT NULL,
    DROP CONSTRAINT IF EXISTS uq_merchant_issues_scope_source_code;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'uq_merchant_issues_source_issue_key'
          AND conrelid = 'public.merchant_issues'::regclass
    ) THEN
        ALTER TABLE public.merchant_issues
            ADD CONSTRAINT uq_merchant_issues_source_issue_key
            UNIQUE (source, issue_key);
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_merchant_issues_status_severity
    ON public.merchant_issues (status, severity);

CREATE INDEX IF NOT EXISTS idx_merchant_issues_produto_id
    ON public.merchant_issues (produto_id)
    WHERE produto_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_merchant_issues_source_status
    ON public.merchant_issues (source, status);

CREATE INDEX IF NOT EXISTS idx_merchant_issues_account_source_status
    ON public.merchant_issues (account_id, source, status);

DROP TRIGGER IF EXISTS trg_merchant_issues_updated_at ON public.merchant_issues;
CREATE TRIGGER trg_merchant_issues_updated_at
    BEFORE UPDATE ON public.merchant_issues
    FOR EACH ROW
    EXECUTE FUNCTION public.set_merchant_3_updated_at();

-- 8. Transactional persistence RPC (Alpha.3: strict granular scopes + post-lock clock_timestamp() + ROW_COUNT checks)
DROP FUNCTION IF EXISTS public.commit_merchant_readonly_sync_result(UUID, TEXT, BIGINT, TEXT, JSONB, JSONB, BOOLEAN, JSONB);

CREATE OR REPLACE FUNCTION public.commit_merchant_readonly_sync_result(
    p_job_id UUID,
    p_lease_owner TEXT,
    p_fencing_token BIGINT,
    p_account_id TEXT,
    p_statuses JSONB DEFAULT '[]'::jsonb,
    p_issues JSONB DEFAULT '[]'::jsonb,
    p_reconciliation_scopes JSONB DEFAULT '[]'::jsonb,
    p_result_summary JSONB DEFAULT '{}'::jsonb
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_raw_claims TEXT;
    v_jwt_role TEXT;
    v_pg_role TEXT;
    v_now TIMESTAMPTZ;
    v_provider TEXT;
    v_job_type TEXT;
    v_job public.merchant_sync_jobs%ROWTYPE;
    v_last_integration_token BIGINT := 0;
    v_last_synced_account_id TEXT := NULL;
    v_clean_account_id TEXT := NULLIF(btrim(p_account_id), '');
    v_statuses_upserted INTEGER := 0;
    v_issues_upserted INTEGER := 0;
    v_issues_resolved INTEGER := 0;
    v_scopes_applied INTEGER := 0;
    v_int_rows INTEGER := 0;
    v_job_rows INTEGER := 0;
BEGIN
    v_raw_claims := NULLIF(current_setting('request.jwt.claims', true), '');
    v_jwt_role := COALESCE(
        NULLIF(current_setting('request.jwt.claim.role', true), ''),
        CASE
            WHEN v_raw_claims IS NOT NULL AND left(btrim(v_raw_claims), 1) = '{'
            THEN v_raw_claims::jsonb ->> 'role'
            ELSE NULL
        END
    );
    v_pg_role := NULLIF(current_setting('role', true), '');
    IF (v_jwt_role IS NOT NULL AND v_jwt_role <> 'service_role')
       OR (v_pg_role IS NOT NULL AND v_pg_role NOT IN ('none', 'service_role', 'postgres', 'supabase_admin')) THEN
        RAISE EXCEPTION 'Acesso negado: execução restrita ao backend autorizado.' USING ERRCODE = '42501';
    END IF;

    IF p_job_id IS NULL
       OR NULLIF(btrim(p_lease_owner), '') IS NULL
       OR p_fencing_token IS NULL OR p_fencing_token <= 0
       OR v_clean_account_id IS NULL THEN
        RAISE EXCEPTION 'Parâmetros obrigatórios inválidos em commit_merchant_readonly_sync_result.';
    END IF;

    IF jsonb_typeof(COALESCE(p_statuses, '[]'::jsonb)) <> 'array'
       OR jsonb_typeof(COALESCE(p_issues, '[]'::jsonb)) <> 'array'
       OR jsonb_typeof(COALESCE(p_reconciliation_scopes, '[]'::jsonb)) <> 'array' THEN
        RAISE EXCEPTION 'Payloads p_statuses, p_issues e p_reconciliation_scopes devem ser arrays JSONB.';
    END IF;

    SELECT provider, job_type
    INTO v_provider, v_job_type
    FROM public.merchant_sync_jobs
    WHERE id = p_job_id;

    IF NOT FOUND THEN
        RETURN jsonb_build_object(
            'committed', false,
            'reason', 'JOB_NOT_FOUND'
        );
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext(v_provider || ':' || v_job_type));

    SELECT *
    INTO v_job
    FROM public.merchant_sync_jobs
    WHERE id = p_job_id
    FOR UPDATE;

    SELECT COALESCE(last_fencing_token, 0), NULLIF(btrim(last_synced_account_id), '')
    INTO v_last_integration_token, v_last_synced_account_id
    FROM public.merchant_integrations
    WHERE provider = v_job.provider
    FOR UPDATE;

    v_now := clock_timestamp();

    IF v_job.status <> 'running'
       OR v_job.lease_owner IS DISTINCT FROM p_lease_owner
       OR v_job.fencing_token <> p_fencing_token
       OR v_job.lease_expires_at IS NULL
       OR v_job.lease_expires_at <= v_now
       OR p_fencing_token < COALESCE(v_last_integration_token, 0) THEN
        RETURN jsonb_build_object(
            'committed', false,
            'reason', 'FENCING_TOKEN_OR_LEASE_LOST',
            'current_job_status', v_job.status,
            'current_job_token', v_job.fencing_token,
            'integration_token', COALESCE(v_last_integration_token, 0)
        );
    END IF;

    -- 8.1. Upsert official product statuses protected by fencing_token
    INSERT INTO public.merchant_product_status (
        produto_id,
        account_id,
        google_offer_id,
        google_product_name,
        approval_status,
        destination_statuses,
        item_issues_count,
        fencing_token,
        last_google_sync_at,
        raw_status_summary
    )
    SELECT
        (elem->>'produto_id')::integer,
        COALESCE(NULLIF(btrim(elem->>'account_id'), ''), v_clean_account_id),
        elem->>'google_offer_id',
        NULLIF(elem->>'google_product_name', ''),
        COALESCE(NULLIF(elem->>'approval_status', ''), 'unknown'),
        COALESCE(elem->'destination_statuses', '[]'::jsonb),
        GREATEST(0, COALESCE((elem->>'item_issues_count')::integer, 0)),
        p_fencing_token,
        v_now,
        COALESCE(elem->'raw_status_summary', '{}'::jsonb)
    FROM jsonb_array_elements(COALESCE(p_statuses, '[]'::jsonb)) AS elem
    ON CONFLICT (produto_id) DO UPDATE
    SET
        account_id = EXCLUDED.account_id,
        google_offer_id = EXCLUDED.google_offer_id,
        google_product_name = EXCLUDED.google_product_name,
        approval_status = EXCLUDED.approval_status,
        destination_statuses = EXCLUDED.destination_statuses,
        item_issues_count = EXCLUDED.item_issues_count,
        fencing_token = EXCLUDED.fencing_token,
        last_google_sync_at = EXCLUDED.last_google_sync_at,
        raw_status_summary = EXCLUDED.raw_status_summary
    WHERE public.merchant_product_status.fencing_token <= EXCLUDED.fencing_token;

    GET DIAGNOSTICS v_statuses_upserted = ROW_COUNT;

    -- 8.2. Upsert issues keyed by (source, issue_key) protected by fencing_token
    INSERT INTO public.merchant_issues (
        produto_id,
        scope_key,
        account_id,
        reporting_context,
        issue_key,
        source,
        code,
        severity,
        attribute,
        title,
        detail,
        resolution_hint,
        status,
        fencing_token,
        last_seen_at,
        resolved_at
    )
    SELECT
        CASE WHEN NULLIF(elem->>'produto_id', '') IS NULL THEN NULL ELSE (elem->>'produto_id')::integer END,
        COALESCE(NULLIF(elem->>'scope_key', ''), 'global'),
        COALESCE(NULLIF(btrim(elem->>'account_id'), ''), v_clean_account_id),
        COALESCE(NULLIF(btrim(elem->>'reporting_context'), ''), 'GENERAL'),
        elem->>'issue_key',
        COALESCE(NULLIF(elem->>'source', ''), 'google_merchant_api'),
        elem->>'code',
        COALESCE(NULLIF(elem->>'severity', ''), 'info'),
        NULLIF(elem->>'attribute', ''),
        elem->>'title',
        NULLIF(elem->>'detail', ''),
        NULLIF(elem->>'resolution_hint', ''),
        'open',
        p_fencing_token,
        v_now,
        NULL
    FROM jsonb_array_elements(COALESCE(p_issues, '[]'::jsonb)) AS elem
    ON CONFLICT (source, issue_key) DO UPDATE
    SET
        produto_id = EXCLUDED.produto_id,
        scope_key = EXCLUDED.scope_key,
        account_id = EXCLUDED.account_id,
        reporting_context = EXCLUDED.reporting_context,
        code = EXCLUDED.code,
        severity = EXCLUDED.severity,
        attribute = EXCLUDED.attribute,
        title = EXCLUDED.title,
        detail = EXCLUDED.detail,
        resolution_hint = EXCLUDED.resolution_hint,
        status = 'open',
        fencing_token = EXCLUDED.fencing_token,
        last_seen_at = v_now,
        resolved_at = NULL
    WHERE public.merchant_issues.fencing_token <= EXCLUDED.fencing_token;

    GET DIAGNOSTICS v_issues_upserted = ROW_COUNT;

    -- 8.3. Granular issue reconciliation ONLY for explicitly observed (account_id, produto_id, scope_key, reporting_context)
    -- Never closes global issues, unmapped issues, cross-account issues, unobserved products, or unobserved contexts.
    IF jsonb_array_length(COALESCE(p_reconciliation_scopes, '[]'::jsonb)) > 0
       AND (v_last_synced_account_id IS NULL OR v_last_synced_account_id = v_clean_account_id) THEN
        WITH valid_scopes AS (
            SELECT DISTINCT
                btrim(elem->>'account_id') AS account_id,
                (elem->>'produto_id')::integer AS produto_id,
                btrim(elem->>'scope_key') AS scope_key,
                btrim(elem->>'reporting_context') AS reporting_context
            FROM jsonb_array_elements(p_reconciliation_scopes) AS elem
            WHERE NULLIF(btrim(elem->>'account_id'), '') = v_clean_account_id
              AND NULLIF(btrim(elem->>'produto_id'), '') ~ '^[0-9]+$'
              AND (elem->>'produto_id')::integer > 0
              AND NULLIF(btrim(elem->>'scope_key'), '') = (elem->>'produto_id')::text
              AND NULLIF(btrim(elem->>'reporting_context'), '') IS NOT NULL
              AND upper(btrim(elem->>'reporting_context')) <> 'GENERAL'
        ),
        incoming_keys AS (
            SELECT DISTINCT COALESCE(elem->>'issue_key', '') AS issue_key
            FROM jsonb_array_elements(COALESCE(p_issues, '[]'::jsonb)) AS elem
            WHERE COALESCE(elem->>'issue_key', '') <> ''
        ),
        resolved_rows AS (
            UPDATE public.merchant_issues AS mi
            SET
                status = 'resolved',
                resolved_at = v_now,
                fencing_token = p_fencing_token
            WHERE mi.source = 'google_merchant_api'
              AND mi.account_id = v_clean_account_id
              AND mi.produto_id IS NOT NULL
              AND mi.scope_key <> 'global'
              AND mi.status = 'open'
              AND mi.fencing_token < p_fencing_token
              AND EXISTS (
                  SELECT 1
                  FROM valid_scopes AS vs
                  WHERE vs.account_id = mi.account_id
                    AND vs.produto_id = mi.produto_id
                    AND vs.scope_key = mi.scope_key
                    AND vs.reporting_context = mi.reporting_context
              )
              AND NOT EXISTS (
                  SELECT 1 FROM incoming_keys AS ik WHERE ik.issue_key = mi.issue_key
              )
            RETURNING mi.id
        )
        SELECT
            (SELECT count(*)::integer FROM valid_scopes),
            (SELECT count(*)::integer FROM resolved_rows)
        INTO v_scopes_applied, v_issues_resolved;
    END IF;

    -- 8.4. Update integration watermark protected by fencing_token
    UPDATE public.merchant_integrations
    SET
        last_sync_at = v_now,
        last_error = NULL,
        last_fencing_token = p_fencing_token,
        last_synced_account_id = v_clean_account_id
    WHERE provider = v_job.provider
      AND last_fencing_token <= p_fencing_token;

    GET DIAGNOSTICS v_int_rows = ROW_COUNT;
    IF v_int_rows <> 1 THEN
        RAISE EXCEPTION 'Fencing watermark conflict ao atualizar merchant_integrations.';
    END IF;

    -- 8.5. Finalize claimed job with strict lease_owner + fencing_token + status + unexpired lease guard
    UPDATE public.merchant_sync_jobs
    SET
        status = 'succeeded',
        lease_owner = NULL,
        lease_expires_at = NULL,
        locked_at = NULL,
        finished_at = v_now,
        result_summary = COALESCE(p_result_summary, '{}'::jsonb),
        error_message = NULL
    WHERE id = p_job_id
      AND status = 'running'
      AND lease_owner = p_lease_owner
      AND fencing_token = p_fencing_token
      AND lease_expires_at IS NOT NULL
      AND lease_expires_at > v_now;

    GET DIAGNOSTICS v_job_rows = ROW_COUNT;
    IF v_job_rows <> 1 THEN
        RAISE EXCEPTION 'Falha ao finalizar merchant_sync_jobs após perda de propriedade ou expiração de lease.';
    END IF;

    RETURN jsonb_build_object(
        'committed', true,
        'statuses_upserted', v_statuses_upserted,
        'issues_upserted', v_issues_upserted,
        'issues_resolved', v_issues_resolved,
        'reconciliation_scopes_applied', v_scopes_applied,
        'fencing_token', p_fencing_token
    );
END;
$$;

-- 9. Guarded failure / retry transition RPC (Alpha.3: strict lease expiration + post-lock clock_timestamp() + ROW_COUNT checks)
CREATE OR REPLACE FUNCTION public.fail_merchant_sync_job(
    p_job_id UUID,
    p_lease_owner TEXT,
    p_fencing_token BIGINT,
    p_error_message TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_raw_claims TEXT;
    v_jwt_role TEXT;
    v_pg_role TEXT;
    v_now TIMESTAMPTZ;
    v_provider TEXT;
    v_job_type TEXT;
    v_job public.merchant_sync_jobs%ROWTYPE;
    v_last_integration_token BIGINT := 0;
    v_next_status TEXT;
    v_next_run_at TIMESTAMPTZ;
    v_finished_at TIMESTAMPTZ;
    v_clean_error TEXT := LEFT(COALESCE(NULLIF(p_error_message, ''), 'Erro desconhecido'), 500);
    v_job_rows INTEGER := 0;
BEGIN
    v_raw_claims := NULLIF(current_setting('request.jwt.claims', true), '');
    v_jwt_role := COALESCE(
        NULLIF(current_setting('request.jwt.claim.role', true), ''),
        CASE
            WHEN v_raw_claims IS NOT NULL AND left(btrim(v_raw_claims), 1) = '{'
            THEN v_raw_claims::jsonb ->> 'role'
            ELSE NULL
        END
    );
    v_pg_role := NULLIF(current_setting('role', true), '');
    IF (v_jwt_role IS NOT NULL AND v_jwt_role <> 'service_role')
       OR (v_pg_role IS NOT NULL AND v_pg_role NOT IN ('none', 'service_role', 'postgres', 'supabase_admin')) THEN
        RAISE EXCEPTION 'Acesso negado: execução restrita ao backend autorizado.' USING ERRCODE = '42501';
    END IF;

    IF p_job_id IS NULL OR NULLIF(btrim(p_lease_owner), '') IS NULL OR p_fencing_token IS NULL OR p_fencing_token <= 0 THEN
        RETURN jsonb_build_object(
            'updated', false,
            'reason', 'INVALID_PARAMETERS',
            'rows_updated', 0
        );
    END IF;

    SELECT provider, job_type
    INTO v_provider, v_job_type
    FROM public.merchant_sync_jobs
    WHERE id = p_job_id;

    IF NOT FOUND THEN
        RETURN jsonb_build_object(
            'updated', false,
            'reason', 'JOB_NOT_FOUND',
            'rows_updated', 0
        );
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext(v_provider || ':' || v_job_type));

    SELECT *
    INTO v_job
    FROM public.merchant_sync_jobs
    WHERE id = p_job_id
    FOR UPDATE;

    SELECT COALESCE(last_fencing_token, 0)
    INTO v_last_integration_token
    FROM public.merchant_integrations
    WHERE provider = v_job.provider
    FOR UPDATE;

    v_now := clock_timestamp();

    IF v_job.id IS NULL THEN
        RETURN jsonb_build_object('updated', false, 'reason', 'JOB_NOT_FOUND', 'rows_updated', 0);
    END IF;

    IF v_job.status <> 'running' THEN
        RETURN jsonb_build_object(
            'updated', false,
            'reason', 'JOB_NOT_RUNNING',
            'current_job_status', v_job.status,
            'rows_updated', 0
        );
    END IF;

    IF v_job.lease_owner IS DISTINCT FROM p_lease_owner THEN
        RETURN jsonb_build_object(
            'updated', false,
            'reason', 'LEASE_OWNER_MISMATCH',
            'current_job_token', v_job.fencing_token,
            'rows_updated', 0
        );
    END IF;

    IF v_job.fencing_token <> p_fencing_token THEN
        RETURN jsonb_build_object(
            'updated', false,
            'reason', 'FENCING_TOKEN_MISMATCH',
            'current_job_token', v_job.fencing_token,
            'rows_updated', 0
        );
    END IF;

    IF v_job.lease_expires_at IS NULL OR v_job.lease_expires_at <= v_now THEN
        RETURN jsonb_build_object(
            'updated', false,
            'reason', 'LEASE_EXPIRED',
            'current_job_token', v_job.fencing_token,
            'rows_updated', 0
        );
    END IF;

    IF p_fencing_token < COALESCE(v_last_integration_token, 0) THEN
        RETURN jsonb_build_object(
            'updated', false,
            'reason', 'STALE_FENCING_TOKEN',
            'integration_token', COALESCE(v_last_integration_token, 0),
            'rows_updated', 0
        );
    END IF;

    IF v_job.attempts >= v_job.max_attempts THEN
        v_next_status := 'dead_letter';
        v_next_run_at := v_job.next_run_at;
        v_finished_at := v_now;
    ELSE
        v_next_status := 'queued';
        v_next_run_at := v_now + make_interval(secs => LEAST(3600, (POWER(2, GREATEST(v_job.attempts, 1))::integer * 15)));
        v_finished_at := NULL;
    END IF;

    UPDATE public.merchant_sync_jobs
    SET
        status = v_next_status,
        next_run_at = v_next_run_at,
        lease_owner = NULL,
        lease_expires_at = NULL,
        locked_at = NULL,
        finished_at = v_finished_at,
        error_message = v_clean_error
    WHERE id = p_job_id
      AND status = 'running'
      AND lease_owner = p_lease_owner
      AND fencing_token = p_fencing_token
      AND lease_expires_at IS NOT NULL
      AND lease_expires_at > v_now;

    GET DIAGNOSTICS v_job_rows = ROW_COUNT;
    IF v_job_rows <> 1 THEN
        RAISE EXCEPTION 'Falha ao atualizar merchant_sync_jobs: alteração concorrente ou expiração de lease detectada.';
    END IF;

    UPDATE public.merchant_integrations
    SET last_error = v_clean_error
    WHERE provider = v_job.provider
      AND last_fencing_token <= p_fencing_token;

    RETURN jsonb_build_object(
        'updated', true,
        'next_status', v_next_status,
        'next_run_at', v_next_run_at,
        'fencing_token', p_fencing_token,
        'rows_updated', v_job_rows
    );
END;
$$;

-- 10. public.audit_logs (sanitized administrative audit trail)
CREATE TABLE IF NOT EXISTS public.audit_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT,
    before_state JSONB,
    after_state JSONB,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at
    ON public.audit_logs (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_logs_entity
    ON public.audit_logs (entity_type, entity_id);

CREATE INDEX IF NOT EXISTS idx_audit_logs_action
    ON public.audit_logs (action);

-- 11. Data retention cleanup RPC (keeps operational tables bounded)
CREATE OR REPLACE FUNCTION public.cleanup_merchant_3_retention(
    p_jobs_days INTEGER DEFAULT 90,
    p_audit_days INTEGER DEFAULT 180
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_raw_claims TEXT;
    v_jwt_role TEXT;
    v_pg_role TEXT;
    v_now TIMESTAMPTZ := clock_timestamp();
    v_jobs_deleted INTEGER := 0;
    v_audits_deleted INTEGER := 0;
    v_jobs_cutoff TIMESTAMPTZ := v_now - make_interval(days => GREATEST(7, COALESCE(p_jobs_days, 90)));
    v_audits_cutoff TIMESTAMPTZ := v_now - make_interval(days => GREATEST(30, COALESCE(p_audit_days, 180)));
BEGIN
    v_raw_claims := NULLIF(current_setting('request.jwt.claims', true), '');
    v_jwt_role := COALESCE(
        NULLIF(current_setting('request.jwt.claim.role', true), ''),
        CASE
            WHEN v_raw_claims IS NOT NULL AND left(btrim(v_raw_claims), 1) = '{'
            THEN v_raw_claims::jsonb ->> 'role'
            ELSE NULL
        END
    );
    v_pg_role := NULLIF(current_setting('role', true), '');
    IF (v_jwt_role IS NOT NULL AND v_jwt_role <> 'service_role')
       OR (v_pg_role IS NOT NULL AND v_pg_role NOT IN ('none', 'service_role', 'postgres', 'supabase_admin')) THEN
        RAISE EXCEPTION 'Acesso negado: execução restrita ao backend autorizado.' USING ERRCODE = '42501';
    END IF;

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
        'executed_at', v_now
    );
END;
$$;

-- 12. Strict RLS & Privileges (service_role ONLY — anon/authenticated have zero access)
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
REVOKE ALL ON SEQUENCE public.merchant_sync_fencing_seq FROM PUBLIC, anon, authenticated;

GRANT ALL ON public.merchant_integrations TO service_role;
GRANT ALL ON public.merchant_sync_jobs TO service_role;
GRANT ALL ON public.merchant_product_status TO service_role;
GRANT ALL ON public.merchant_issues TO service_role;
GRANT ALL ON public.audit_logs TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.merchant_sync_fencing_seq TO service_role;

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

REVOKE ALL ON FUNCTION public.set_merchant_3_updated_at() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_merchant_3_updated_at() TO service_role;

REVOKE ALL ON FUNCTION public.claim_merchant_sync_job(TEXT, TEXT, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_merchant_sync_job(TEXT, TEXT, TEXT, INTEGER) TO service_role;

REVOKE ALL ON FUNCTION public.renew_merchant_sync_lease(UUID, TEXT, BIGINT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.renew_merchant_sync_lease(UUID, TEXT, BIGINT, INTEGER) TO service_role;

REVOKE ALL ON FUNCTION public.commit_merchant_readonly_sync_result(UUID, TEXT, BIGINT, TEXT, JSONB, JSONB, JSONB, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commit_merchant_readonly_sync_result(UUID, TEXT, BIGINT, TEXT, JSONB, JSONB, JSONB, JSONB) TO service_role;

REVOKE ALL ON FUNCTION public.fail_merchant_sync_job(UUID, TEXT, BIGINT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fail_merchant_sync_job(UUID, TEXT, BIGINT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.cleanup_merchant_3_retention(INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_merchant_3_retention(INTEGER, INTEGER) TO service_role;

-- 13. Comments & PostgREST reload
COMMENT ON TABLE public.merchant_integrations IS '[Merchant 3.0 Alpha.3] External API configuration, fencing watermark and sync_mode governance (never stores secrets)';
COMMENT ON TABLE public.merchant_sync_jobs IS '[Merchant 3.0 Alpha.3] Idempotent sync queue with atomic active lock, monotonic fencing token, lease recovery and exponential backoff';
COMMENT ON TABLE public.merchant_product_status IS '[Merchant 3.0 Alpha.3] Official product status mirror retrieved read-only from Google Merchant API v1';
COMMENT ON TABLE public.merchant_issues IS '[Merchant 3.0 Alpha.3] Unified diagnostic issues with NULL-safe scope_key and account/destination/attribute-aware uniqueness';
COMMENT ON TABLE public.audit_logs IS '[Merchant 3.0 Alpha.3] Sanitized administrative audit trail';

-- Ensure native TIMESTAMPTZ DEFAULT now() on pre-existing Alpha tables (timezone-safe)
ALTER TABLE public.merchant_integrations
    ALTER COLUMN created_at SET DEFAULT now(),
    ALTER COLUMN updated_at SET DEFAULT now();
ALTER TABLE public.merchant_sync_jobs
    ALTER COLUMN next_run_at SET DEFAULT now(),
    ALTER COLUMN created_at SET DEFAULT now(),
    ALTER COLUMN updated_at SET DEFAULT now();
ALTER TABLE public.merchant_product_status
    ALTER COLUMN created_at SET DEFAULT now(),
    ALTER COLUMN updated_at SET DEFAULT now();
ALTER TABLE public.merchant_issues
    ALTER COLUMN first_seen_at SET DEFAULT now(),
    ALTER COLUMN last_seen_at SET DEFAULT now(),
    ALTER COLUMN updated_at SET DEFAULT now();
ALTER TABLE public.audit_logs
    ALTER COLUMN created_at SET DEFAULT now();

NOTIFY pgrst, 'reload schema';

COMMIT;