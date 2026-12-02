-- Migration: 20261206000000_merchant_3_0_alpha4_stability.sql
-- Description: Merchant 3.0 Alpha.4 — Pre-Operational Stability Release.
--              Incremental & idempotent hardening on top of Alpha.3 (20261205000000):
--                1. Adds execution watermark columns to merchant_integrations
--                   (last_attempt_at, last_complete_sync_at, last_sync_status)
--                2. Adds governance/audit columns to merchant_issues
--                   (ignored_at, ignored_by, ignore_reason, severity_changed_while_ignored, previous_severity)
--                3. Standardizes lock order across all RPCs (advisory -> merchant_integrations -> merchant_sync_jobs)
--                   to eliminate deadlock risk
--                4. Enforces kill switches & authorization checks inside claim/renew/commit/fail RPCs
--                5. Enforces strict multi-level account_id validation across integration, job, statuses, issues, and scopes
--                6. Verifies live clock_timestamp() lease validity before watermark & job finalization (atomic rollback on expiry)
--                7. Preserves 'ignored' issues during sync upserts & granular reconciliation, flagging severity changes
--                8. Adds audited admin_transition_merchant_issue_status RPC for explicit manual status transitions
--                9. Preserves 100% of public.produtos, existing data, RLS, and service_role-only ACLs.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- ==============================================================================
-- 1. INCREMENTAL COLUMNS & CONSTRAINTS (ADDITIVE ONLY, ZERO CHANGES TO public.produtos)
-- ==============================================================================
ALTER TABLE public.merchant_integrations
    ADD COLUMN IF NOT EXISTS last_attempt_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS last_complete_sync_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS last_sync_status TEXT;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_merchant_integrations_last_sync_status'
          AND conrelid = 'public.merchant_integrations'::regclass
    ) THEN
        ALTER TABLE public.merchant_integrations
            ADD CONSTRAINT chk_merchant_integrations_last_sync_status
            CHECK (
                last_sync_status IS NULL
                OR last_sync_status IN ('succeeded', 'partial', 'failed', 'dead_letter', 'cancelled')
            );
    END IF;
END $$;

ALTER TABLE public.merchant_issues
    ADD COLUMN IF NOT EXISTS ignored_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS ignored_by TEXT,
    ADD COLUMN IF NOT EXISTS ignore_reason TEXT,
    ADD COLUMN IF NOT EXISTS severity_changed_while_ignored BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS previous_severity TEXT;

-- ==============================================================================
-- 1B. ENFORCE MANDATORY MATCHING account_id AT JOB CREATION & PAYLOAD UPDATES (P03)
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.enforce_merchant_sync_job_account_id()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    v_job_account TEXT;
    v_configured_account TEXT;
    v_old_account TEXT;
BEGIN
    IF NEW.provider = 'google_merchant' AND NEW.job_type = 'readonly_pull' THEN
        v_job_account := NULLIF(btrim(COALESCE(NEW.payload->>'account_id', '')), '');
        IF v_job_account IS NULL OR v_job_account !~ '^[0-9]{4,20}$' THEN
            RAISE EXCEPTION 'payload.account_id obrigatório e numérico (4-20 dígitos) para jobs Google Merchant.'
                USING ERRCODE = '22023';
        END IF;

        IF TG_OP = 'INSERT' THEN
            SELECT NULLIF(btrim(merchant_account_id), '')
            INTO v_configured_account
            FROM public.merchant_integrations
            WHERE provider = 'google_merchant';

            IF v_configured_account IS NULL OR v_configured_account <> v_job_account THEN
                RAISE EXCEPTION 'payload.account_id (%) deve corresponder ao merchant_account_id configurado na integração.', v_job_account
                    USING ERRCODE = '22023';
            END IF;
        ELSIF TG_OP = 'UPDATE' THEN
            v_old_account := NULLIF(btrim(COALESCE(OLD.payload->>'account_id', '')), '');
            IF v_old_account IS NOT NULL AND v_old_account ~ '^[0-9]{4,20}$' AND v_job_account <> v_old_account THEN
                RAISE EXCEPTION 'Alteração do payload.account_id em job existente não é permitida.'
                    USING ERRCODE = '22023';
            END IF;
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_merchant_sync_job_account_id ON public.merchant_sync_jobs;
CREATE TRIGGER trg_enforce_merchant_sync_job_account_id
    BEFORE INSERT OR UPDATE OF payload ON public.merchant_sync_jobs
    FOR EACH ROW
    EXECUTE FUNCTION public.enforce_merchant_sync_job_account_id();

REVOKE ALL ON FUNCTION public.enforce_merchant_sync_job_account_id() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enforce_merchant_sync_job_account_id() TO service_role;

-- ==============================================================================
-- 2. CLAIM RPC WITH KILL-SWITCH GOVERNANCE, CONSISTENT LOCK ORDER & ACCOUNT CHECK
-- ==============================================================================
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
    v_int public.merchant_integrations%ROWTYPE;
    v_candidate public.merchant_sync_jobs%ROWTYPE;
    v_integration_active BOOLEAN;
    v_configured_account TEXT;
    v_job_account TEXT;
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

    IF btrim(p_provider) <> 'google_merchant' OR btrim(p_job_type) <> 'readonly_pull' THEN
        RETURN;
    END IF;

    -- Consistent lock order: advisory -> merchant_integrations -> merchant_sync_jobs
    PERFORM pg_advisory_xact_lock(hashtext(p_provider || ':' || p_job_type));

    SELECT *
    INTO v_int
    FROM public.merchant_integrations
    WHERE provider = p_provider
    FOR UPDATE;

    v_now := clock_timestamp();
    v_configured_account := NULLIF(btrim(v_int.merchant_account_id), '');
    v_integration_active := (
        v_int.provider IS NOT NULL
        AND v_int.enabled = true
        AND v_int.sync_mode = 'xml_primary_api_readonly'
        AND COALESCE((v_int.config->>'write_locked')::boolean, false) = true
        AND COALESCE((v_int.config->>'alpha_readonly')::boolean, false) = true
        AND v_configured_account IS NOT NULL
        AND v_configured_account ~ '^[0-9]{4,20}$'
    );

    -- Recover interrupted running jobs whose lease is null or expired
    UPDATE public.merchant_sync_jobs
    SET
        status = CASE
            WHEN NOT v_integration_active THEN 'cancelled'
            WHEN attempts >= max_attempts THEN 'dead_letter'
            ELSE 'queued'
        END,
        lease_owner = NULL,
        lease_expires_at = NULL,
        locked_at = NULL,
        finished_at = CASE
            WHEN (NOT v_integration_active) OR attempts >= max_attempts THEN v_now
            ELSE finished_at
        END,
        next_run_at = CASE
            WHEN (NOT v_integration_active) OR attempts >= max_attempts THEN next_run_at
            ELSE v_now + make_interval(secs => LEAST(3600, (POWER(2, GREATEST(attempts, 1))::integer * 15)))
        END,
        error_message = COALESCE(
            error_message,
            CASE
                WHEN NOT v_integration_active THEN 'Integração desativada durante recuperação de lease.'
                ELSE 'Lease expirada antes da conclusão; recuperação automática aplicada.'
            END
        )
    WHERE provider = p_provider
      AND job_type = p_job_type
      AND status = 'running'
      AND (lease_expires_at IS NULL OR lease_expires_at <= v_now);

    -- Kill switch: never claim a new job if integration is disabled or misconfigured
    IF NOT v_integration_active THEN
        RETURN;
    END IF;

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

    -- Loop to skip/cancel queued jobs with mismatched account_id before claiming a valid job
    LOOP
        SELECT *
        INTO v_candidate
        FROM public.merchant_sync_jobs
        WHERE provider = p_provider
          AND job_type = p_job_type
          AND status = 'queued'
          AND next_run_at <= v_now
        ORDER BY next_run_at ASC, created_at ASC
        LIMIT 1
        FOR UPDATE SKIP LOCKED;

        IF v_candidate.id IS NULL THEN
            RETURN;
        END IF;

        v_job_account := NULLIF(btrim(v_candidate.payload->>'account_id'), '');
        IF v_job_account IS NULL OR v_job_account !~ '^[0-9]{4,20}$' OR v_job_account <> v_configured_account THEN
            UPDATE public.merchant_sync_jobs
            SET
                status = 'cancelled',
                finished_at = v_now,
                error_message = 'Conta Merchant do job ausente, inválida ou divergente da integração autorizada.'
            WHERE id = v_candidate.id
              AND status = 'queued';
            CONTINUE;
        END IF;

        EXIT;
    END LOOP;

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
    WHERE id = v_candidate.id
      AND status = 'queued'
    RETURNING *;
EXCEPTION
    WHEN unique_violation THEN
        RETURN;
END;
$$;

-- ==============================================================================
-- 3. RENEW LEASE RPC WITH GOVERNANCE CHECKS & CONSISTENT LOCK ORDER
-- ==============================================================================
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
    v_int public.merchant_integrations%ROWTYPE;
    v_job public.merchant_sync_jobs%ROWTYPE;
    v_now TIMESTAMPTZ;
    v_configured_account TEXT;
    v_job_account TEXT;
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

    IF NOT FOUND OR v_provider <> 'google_merchant' OR v_job_type <> 'readonly_pull' THEN
        RETURN false;
    END IF;

    -- Consistent lock order: advisory -> merchant_integrations -> merchant_sync_jobs
    PERFORM pg_advisory_xact_lock(hashtext(v_provider || ':' || v_job_type));

    SELECT *
    INTO v_int
    FROM public.merchant_integrations
    WHERE provider = v_provider
    FOR UPDATE;

    SELECT *
    INTO v_job
    FROM public.merchant_sync_jobs
    WHERE id = p_job_id
    FOR UPDATE;

    v_now := clock_timestamp();
    v_configured_account := NULLIF(btrim(v_int.merchant_account_id), '');
    v_job_account := NULLIF(btrim(v_job.payload->>'account_id'), '');

    IF v_int.provider IS NULL
       OR v_int.enabled <> true
       OR v_int.sync_mode <> 'xml_primary_api_readonly'
       OR COALESCE((v_int.config->>'write_locked')::boolean, false) <> true
       OR COALESCE((v_int.config->>'alpha_readonly')::boolean, false) <> true
       OR v_configured_account IS NULL
       OR v_configured_account !~ '^[0-9]{4,20}$' THEN
        RETURN false;
    END IF;

    IF v_job.id IS NULL
       OR v_job.status <> 'running'
       OR v_job.lease_owner IS DISTINCT FROM p_lease_owner
       OR v_job.fencing_token <> p_fencing_token
       OR v_job.lease_expires_at IS NULL
       OR v_job.lease_expires_at <= v_now
       OR v_job_account IS NULL
       OR v_job_account <> v_configured_account THEN
        RETURN false;
    END IF;

    UPDATE public.merchant_sync_jobs
    SET lease_expires_at = v_now + make_interval(secs => v_lease_secs)
    WHERE id = p_job_id
      AND status = 'running'
      AND lease_owner = p_lease_owner
      AND fencing_token = p_fencing_token
      AND lease_expires_at IS NOT NULL
      AND lease_expires_at > clock_timestamp();

    GET DIAGNOSTICS v_rows = ROW_COUNT;
    RETURN (v_rows = 1);
END;
$$;

-- ==============================================================================
-- 4. TRANSACTIONAL COMMIT RPC (ALPHA.4: STRICT ACCOUNT VALIDATION, PARTIAL SUPPORT,
--    IGNORED ISSUE PRESERVATION, LIVE LEASE CHECKS & ATOMIC ROLLBACK)
-- ==============================================================================
DROP FUNCTION IF EXISTS public.commit_merchant_readonly_sync_result(UUID, TEXT, BIGINT, TEXT, JSONB, JSONB, JSONB, JSONB);
DROP FUNCTION IF EXISTS public.commit_merchant_readonly_sync_result(UUID, TEXT, BIGINT, TEXT, JSONB, JSONB, JSONB, JSONB, TEXT);

CREATE OR REPLACE FUNCTION public.commit_merchant_readonly_sync_result(
    p_job_id UUID,
    p_lease_owner TEXT,
    p_fencing_token BIGINT,
    p_account_id TEXT,
    p_statuses JSONB DEFAULT '[]'::jsonb,
    p_issues JSONB DEFAULT '[]'::jsonb,
    p_reconciliation_scopes JSONB DEFAULT '[]'::jsonb,
    p_result_summary JSONB DEFAULT '{}'::jsonb,
    p_final_status TEXT DEFAULT 'succeeded'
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
    v_commit_now TIMESTAMPTZ;
    v_provider TEXT;
    v_job_type TEXT;
    v_int public.merchant_integrations%ROWTYPE;
    v_job public.merchant_sync_jobs%ROWTYPE;
    v_last_integration_token BIGINT := 0;
    v_configured_account_id TEXT := NULL;
    v_last_synced_account_id TEXT := NULL;
    v_job_account_id TEXT := NULL;
    v_clean_account_id TEXT := NULLIF(btrim(p_account_id), '');
    v_clean_final_status TEXT := COALESCE(NULLIF(btrim(p_final_status), ''), 'succeeded');
    v_statuses_upserted INTEGER := 0;
    v_issues_upserted INTEGER := 0;
    v_issues_resolved INTEGER := 0;
    v_ignored_preserved INTEGER := 0;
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
       OR v_clean_account_id IS NULL
       OR v_clean_account_id !~ '^[0-9]{4,20}$' THEN
        RAISE EXCEPTION 'Parâmetros obrigatórios inválidos em commit_merchant_readonly_sync_result.';
    END IF;

    IF v_clean_final_status NOT IN ('succeeded', 'partial') THEN
        RAISE EXCEPTION 'Status final inválido em commit_merchant_readonly_sync_result: %', v_clean_final_status;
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

    IF v_provider <> 'google_merchant' OR v_job_type <> 'readonly_pull' THEN
        RETURN jsonb_build_object(
            'committed', false,
            'reason', 'INCOMPATIBLE_JOB_PROVIDER_OR_TYPE'
        );
    END IF;

    -- Consistent lock order: advisory -> merchant_integrations -> merchant_sync_jobs
    PERFORM pg_advisory_xact_lock(hashtext(v_provider || ':' || v_job_type));

    SELECT *
    INTO v_int
    FROM public.merchant_integrations
    WHERE provider = v_provider
    FOR UPDATE;

    SELECT *
    INTO v_job
    FROM public.merchant_sync_jobs
    WHERE id = p_job_id
    FOR UPDATE;

    v_now := clock_timestamp();
    v_last_integration_token := COALESCE(v_int.last_fencing_token, 0);
    v_configured_account_id := NULLIF(btrim(v_int.merchant_account_id), '');
    v_last_synced_account_id := NULLIF(btrim(v_int.last_synced_account_id), '');
    v_job_account_id := NULLIF(btrim(v_job.payload->>'account_id'), '');

    -- Fencing & lease validation after lock acquisition
    IF v_job.status <> 'running'
       OR v_job.lease_owner IS DISTINCT FROM p_lease_owner
       OR v_job.fencing_token <> p_fencing_token
       OR v_job.lease_expires_at IS NULL
       OR v_job.lease_expires_at <= v_now
       OR p_fencing_token < v_last_integration_token THEN
        RETURN jsonb_build_object(
            'committed', false,
            'reason', 'FENCING_TOKEN_OR_LEASE_LOST',
            'current_job_status', v_job.status,
            'current_job_token', v_job.fencing_token,
            'integration_token', v_last_integration_token
        );
    END IF;

    -- Kill-switch governance: if disabled or mode altered mid-run, cancel safely without persisting data
    IF v_int.provider IS NULL
       OR v_int.enabled <> true
       OR v_int.sync_mode <> 'xml_primary_api_readonly'
       OR COALESCE((v_int.config->>'write_locked')::boolean, false) <> true
       OR COALESCE((v_int.config->>'alpha_readonly')::boolean, false) <> true THEN
        UPDATE public.merchant_sync_jobs
        SET
            status = 'cancelled',
            lease_owner = NULL,
            lease_expires_at = NULL,
            locked_at = NULL,
            finished_at = v_now,
            error_message = 'Integração desativada ou modo alterado durante a execução.'
        WHERE id = p_job_id
          AND status = 'running'
          AND lease_owner = p_lease_owner
          AND fencing_token = p_fencing_token;

        UPDATE public.merchant_integrations
        SET
            last_attempt_at = v_now,
            last_sync_status = 'cancelled'
        WHERE provider = v_provider
          AND last_fencing_token <= p_fencing_token;

        RETURN jsonb_build_object(
            'committed', false,
            'cancelled', true,
            'reason', 'INTEGRATION_DISABLED'
        );
    END IF;

    -- Rigorous Google account validation across integration, job, statuses, issues, and reconciliation scopes
    IF v_configured_account_id IS NULL OR v_configured_account_id <> v_clean_account_id THEN
        RETURN jsonb_build_object(
            'committed', false,
            'reason', 'ACCOUNT_ID_MISMATCH_INTEGRATION'
        );
    END IF;

    IF v_job_account_id IS NULL THEN
        RETURN jsonb_build_object(
            'committed', false,
            'reason', 'ACCOUNT_ID_MISSING_IN_JOB'
        );
    END IF;

    IF v_job_account_id <> v_clean_account_id THEN
        RETURN jsonb_build_object(
            'committed', false,
            'reason', 'ACCOUNT_ID_MISMATCH_JOB'
        );
    END IF;

    IF v_last_synced_account_id IS NOT NULL AND v_last_synced_account_id <> v_clean_account_id THEN
        RETURN jsonb_build_object(
            'committed', false,
            'reason', 'ACCOUNT_SWITCH_REQUIRES_AUTHORIZATION'
        );
    END IF;

    IF EXISTS (
        SELECT 1
        FROM jsonb_array_elements(COALESCE(p_statuses, '[]'::jsonb)) AS elem
        WHERE NULLIF(btrim(elem->>'account_id'), '') IS DISTINCT FROM v_clean_account_id
    ) THEN
        RETURN jsonb_build_object(
            'committed', false,
            'reason', 'ACCOUNT_ID_MISMATCH_STATUS_PAYLOAD'
        );
    END IF;

    IF EXISTS (
        SELECT 1
        FROM jsonb_array_elements(COALESCE(p_issues, '[]'::jsonb)) AS elem
        WHERE NULLIF(btrim(elem->>'account_id'), '') IS DISTINCT FROM v_clean_account_id
    ) THEN
        RETURN jsonb_build_object(
            'committed', false,
            'reason', 'ACCOUNT_ID_MISMATCH_ISSUE_PAYLOAD'
        );
    END IF;

    -- P02: Exclusive official origin enforcement in readonly Google Merchant sync RPC
    IF EXISTS (
        SELECT 1
        FROM jsonb_array_elements(COALESCE(p_issues, '[]'::jsonb)) AS elem
        WHERE NULLIF(btrim(elem->>'source'), '') IS DISTINCT FROM 'google_merchant_api'
    ) THEN
        RETURN jsonb_build_object(
            'committed', false,
            'reason', 'INVALID_ISSUE_SOURCE_PAYLOAD'
        );
    END IF;

    IF EXISTS (
        SELECT 1
        FROM jsonb_array_elements(COALESCE(p_reconciliation_scopes, '[]'::jsonb)) AS elem
        WHERE NULLIF(btrim(elem->>'account_id'), '') IS NULL
           OR btrim(elem->>'account_id') <> v_clean_account_id
    ) THEN
        RETURN jsonb_build_object(
            'committed', false,
            'reason', 'ACCOUNT_ID_MISMATCH_SCOPE_PAYLOAD'
        );
    END IF;

    -- 4.1. Upsert official product statuses protected by fencing_token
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
        v_clean_account_id,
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

    -- 4.2. Upsert issues preserving 'ignored' status & flagging severity changes while ignored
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
        v_clean_account_id,
        COALESCE(NULLIF(btrim(elem->>'reporting_context'), ''), 'GENERAL'),
        elem->>'issue_key',
        'google_merchant_api',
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
        previous_severity = CASE
            WHEN public.merchant_issues.status = 'ignored'
             AND public.merchant_issues.severity IS DISTINCT FROM EXCLUDED.severity
            THEN public.merchant_issues.severity
            ELSE public.merchant_issues.previous_severity
        END,
        severity_changed_while_ignored = CASE
            WHEN public.merchant_issues.status = 'ignored'
             AND public.merchant_issues.severity IS DISTINCT FROM EXCLUDED.severity
            THEN true
            WHEN public.merchant_issues.status = 'ignored'
            THEN public.merchant_issues.severity_changed_while_ignored
            ELSE false
        END,
        severity = EXCLUDED.severity,
        attribute = EXCLUDED.attribute,
        title = EXCLUDED.title,
        detail = EXCLUDED.detail,
        resolution_hint = EXCLUDED.resolution_hint,
        status = CASE
            WHEN public.merchant_issues.status = 'ignored' THEN 'ignored'
            ELSE 'open'
        END,
        fencing_token = EXCLUDED.fencing_token,
        last_seen_at = v_now,
        resolved_at = CASE
            WHEN public.merchant_issues.status = 'ignored' THEN public.merchant_issues.resolved_at
            ELSE NULL
        END
    WHERE public.merchant_issues.fencing_token <= EXCLUDED.fencing_token;

    GET DIAGNOSTICS v_issues_upserted = ROW_COUNT;

    -- 4.3. Granular issue reconciliation ONLY for observed (account_id, produto_id, scope_key, reporting_context)
    -- Never closes ignored, global, unmapped, cross-account, or unobserved issues.
    IF jsonb_array_length(COALESCE(p_reconciliation_scopes, '[]'::jsonb)) > 0 THEN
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

    SELECT count(*)::integer
    INTO v_ignored_preserved
    FROM public.merchant_issues AS mi
    WHERE mi.source = 'google_merchant_api'
      AND mi.account_id = v_clean_account_id
      AND mi.status = 'ignored';

    -- 4.4. Live lease check BEFORE watermark & job finalization (raises exception -> full atomic rollback)
    v_commit_now := clock_timestamp();
    IF v_job.lease_expires_at <= v_commit_now THEN
        RAISE EXCEPTION 'Lease expirada durante a persistência transacional; rollback integral aplicado.'
            USING ERRCODE = '55P03';
    END IF;

    -- 4.5. Update integration watermark protected by fencing_token
    UPDATE public.merchant_integrations
    SET
        last_attempt_at = v_commit_now,
        last_sync_at = v_commit_now,
        last_complete_sync_at = CASE
            WHEN v_clean_final_status = 'succeeded' THEN v_commit_now
            ELSE last_complete_sync_at
        END,
        last_sync_status = v_clean_final_status,
        last_error = NULL,
        last_fencing_token = p_fencing_token,
        last_synced_account_id = v_clean_account_id
    WHERE provider = v_job.provider
      AND last_fencing_token <= p_fencing_token;

    GET DIAGNOSTICS v_int_rows = ROW_COUNT;
    IF v_int_rows <> 1 THEN
        RAISE EXCEPTION 'Fencing watermark conflict ao atualizar merchant_integrations.';
    END IF;

    -- 4.6. Finalize claimed job with live lease check
    UPDATE public.merchant_sync_jobs
    SET
        status = v_clean_final_status,
        lease_owner = NULL,
        lease_expires_at = NULL,
        locked_at = NULL,
        finished_at = v_commit_now,
        result_summary = COALESCE(p_result_summary, '{}'::jsonb),
        error_message = NULL
    WHERE id = p_job_id
      AND status = 'running'
      AND lease_owner = p_lease_owner
      AND fencing_token = p_fencing_token
      AND lease_expires_at IS NOT NULL
      AND lease_expires_at > clock_timestamp();

    GET DIAGNOSTICS v_job_rows = ROW_COUNT;
    IF v_job_rows <> 1 THEN
        RAISE EXCEPTION 'Falha ao finalizar merchant_sync_jobs após perda de propriedade ou expiração de lease.';
    END IF;

    RETURN jsonb_build_object(
        'committed', true,
        'final_status', v_clean_final_status,
        'statuses_upserted', v_statuses_upserted,
        'issues_upserted', v_issues_upserted,
        'issues_resolved', v_issues_resolved,
        'ignored_preserved', v_ignored_preserved,
        'reconciliation_scopes_applied', v_scopes_applied,
        'fencing_token', p_fencing_token
    );
END;
$$;

-- ==============================================================================
-- 5. FAIL JOB RPC (TERMINAL VS RETRYABLE, GOVERNANCE, LOCK ORDER, LIVE LEASE CHECK)
-- ==============================================================================
DROP FUNCTION IF EXISTS public.fail_merchant_sync_job(UUID, TEXT, BIGINT, TEXT);
DROP FUNCTION IF EXISTS public.fail_merchant_sync_job(UUID, TEXT, BIGINT, TEXT, BOOLEAN);

CREATE OR REPLACE FUNCTION public.fail_merchant_sync_job(
    p_job_id UUID,
    p_lease_owner TEXT,
    p_fencing_token BIGINT,
    p_error_message TEXT,
    p_terminal BOOLEAN DEFAULT false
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
    v_int public.merchant_integrations%ROWTYPE;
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

    IF v_provider <> 'google_merchant' OR v_job_type <> 'readonly_pull' THEN
        RETURN jsonb_build_object(
            'updated', false,
            'reason', 'INCOMPATIBLE_JOB_PROVIDER_OR_TYPE',
            'rows_updated', 0
        );
    END IF;

    -- Consistent lock order: advisory -> merchant_integrations -> merchant_sync_jobs
    PERFORM pg_advisory_xact_lock(hashtext(v_provider || ':' || v_job_type));

    SELECT *
    INTO v_int
    FROM public.merchant_integrations
    WHERE provider = v_provider
    FOR UPDATE;

    SELECT *
    INTO v_job
    FROM public.merchant_sync_jobs
    WHERE id = p_job_id
    FOR UPDATE;

    v_now := clock_timestamp();
    v_last_integration_token := COALESCE(v_int.last_fencing_token, 0);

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

    IF p_fencing_token < v_last_integration_token THEN
        RETURN jsonb_build_object(
            'updated', false,
            'reason', 'STALE_FENCING_TOKEN',
            'integration_token', v_last_integration_token,
            'rows_updated', 0
        );
    END IF;

    IF v_int.provider IS NULL OR v_int.enabled <> true THEN
        v_next_status := 'cancelled';
        v_next_run_at := v_job.next_run_at;
        v_finished_at := v_now;
    ELSIF COALESCE(p_terminal, false) THEN
        v_next_status := 'failed';
        v_next_run_at := v_job.next_run_at;
        v_finished_at := v_now;
    ELSIF v_job.attempts >= v_job.max_attempts THEN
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
      AND lease_expires_at > clock_timestamp();

    GET DIAGNOSTICS v_job_rows = ROW_COUNT;
    IF v_job_rows <> 1 THEN
        RAISE EXCEPTION 'Falha ao atualizar merchant_sync_jobs: alteração concorrente ou expiração de lease detectada.';
    END IF;

    UPDATE public.merchant_integrations
    SET
        last_error = v_clean_error,
        last_attempt_at = v_now,
        last_sync_status = CASE
            WHEN v_next_status = 'queued' THEN 'failed'
            ELSE v_next_status
        END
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

-- ==============================================================================
-- 6. AUDITED ISSUE LIFECYCLE TRANSITION RPC (open <-> ignored <-> resolved)
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.admin_transition_merchant_issue_status(
    p_issue_id UUID,
    p_target_status TEXT,
    p_actor TEXT,
    p_reason TEXT DEFAULT NULL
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
    v_issue public.merchant_issues%ROWTYPE;
    v_clean_status TEXT := NULLIF(btrim(p_target_status), '');
    v_clean_actor TEXT := LEFT(COALESCE(NULLIF(btrim(p_actor), ''), ''), 120);
    v_clean_reason TEXT := LEFT(NULLIF(btrim(p_reason), ''), 300);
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

    IF p_issue_id IS NULL OR v_clean_actor = '' THEN
        RAISE EXCEPTION 'Parâmetros inválidos para transição de diagnóstico.';
    END IF;

    IF v_clean_status IS NULL OR v_clean_status NOT IN ('open', 'ignored', 'resolved') THEN
        RAISE EXCEPTION 'Status de destino inválido: %', COALESCE(p_target_status, 'NULL');
    END IF;

    SELECT *
    INTO v_issue
    FROM public.merchant_issues
    WHERE id = p_issue_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Diagnóstico não encontrado.';
    END IF;

    -- Allowed transitions: open<->ignored, open<->resolved, resolved->open, ignored->open (ignored<->resolved via open first)
    IF v_issue.status = 'ignored' AND v_clean_status = 'resolved' THEN
        RAISE EXCEPTION 'Transição direta ignored -> resolved não permitida; reabra para open primeiro.';
    END IF;

    IF v_issue.status = v_clean_status THEN
        RETURN jsonb_build_object(
            'updated', false,
            'id', v_issue.id,
            'status', v_issue.status,
            'reason', 'NO_STATE_CHANGE'
        );
    END IF;

    UPDATE public.merchant_issues
    SET
        status = v_clean_status,
        ignored_at = CASE WHEN v_clean_status = 'ignored' THEN v_now ELSE NULL END,
        ignored_by = CASE WHEN v_clean_status = 'ignored' THEN v_clean_actor ELSE NULL END,
        ignore_reason = CASE WHEN v_clean_status = 'ignored' THEN v_clean_reason ELSE NULL END,
        severity_changed_while_ignored = false,
        previous_severity = NULL,
        resolved_at = CASE WHEN v_clean_status = 'resolved' THEN v_now ELSE NULL END
    WHERE id = p_issue_id;

    INSERT INTO public.audit_logs (
        actor,
        action,
        entity_type,
        entity_id,
        before_state,
        after_state,
        metadata
    )
    VALUES (
        v_clean_actor,
        'merchant_issue_status_transition',
        'merchant_issues',
        p_issue_id::text,
        jsonb_build_object(
            'status', v_issue.status,
            'severity', v_issue.severity,
            'ignored_at', v_issue.ignored_at,
            'severity_changed_while_ignored', v_issue.severity_changed_while_ignored
        ),
        jsonb_build_object(
            'status', v_clean_status,
            'ignored_at', CASE WHEN v_clean_status = 'ignored' THEN v_now ELSE NULL END,
            'ignore_reason', CASE WHEN v_clean_status = 'ignored' THEN v_clean_reason ELSE NULL END
        ),
        jsonb_build_object(
            'source', v_issue.source,
            'scope_key', v_issue.scope_key,
            'reporting_context', v_issue.reporting_context
        )
    );

    RETURN jsonb_build_object(
        'updated', true,
        'id', v_issue.id,
        'previous_status', v_issue.status,
        'status', v_clean_status
    );
END;
$$;

-- ==============================================================================
-- 7. STRICT LEAST-PRIVILEGE ACLs (SERVICE_ROLE ONLY)
-- ==============================================================================
REVOKE ALL ON FUNCTION public.claim_merchant_sync_job(TEXT, TEXT, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_merchant_sync_job(TEXT, TEXT, TEXT, INTEGER) TO service_role;

REVOKE ALL ON FUNCTION public.renew_merchant_sync_lease(UUID, TEXT, BIGINT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.renew_merchant_sync_lease(UUID, TEXT, BIGINT, INTEGER) TO service_role;

REVOKE ALL ON FUNCTION public.commit_merchant_readonly_sync_result(UUID, TEXT, BIGINT, TEXT, JSONB, JSONB, JSONB, JSONB, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commit_merchant_readonly_sync_result(UUID, TEXT, BIGINT, TEXT, JSONB, JSONB, JSONB, JSONB, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.fail_merchant_sync_job(UUID, TEXT, BIGINT, TEXT, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fail_merchant_sync_job(UUID, TEXT, BIGINT, TEXT, BOOLEAN) TO service_role;

REVOKE ALL ON FUNCTION public.admin_transition_merchant_issue_status(UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_transition_merchant_issue_status(UUID, TEXT, TEXT, TEXT) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
