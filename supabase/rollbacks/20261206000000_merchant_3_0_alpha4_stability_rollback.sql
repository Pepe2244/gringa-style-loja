-- Rollback: 20261206000000_merchant_3_0_alpha4_stability_rollback.sql
-- Description: Non-destructive rollback from Merchant 3.0 Alpha.4 back to Alpha.3.
--              Preserves 100% of existing tables, rows, RLS policies, and service_role-only ACLs.
--              Does NOT drop tables or delete historical jobs, statuses, issues, or audit_logs.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- 1. Safe non-destructive deactivation of integration before reverting RPCs
UPDATE public.merchant_integrations
SET enabled = false
WHERE provider = 'google_merchant';

-- 2. Remove Alpha.4-only trigger, transition RPC and overloaded Alpha.4 signatures
DROP TRIGGER IF EXISTS trg_enforce_merchant_sync_job_account_id ON public.merchant_sync_jobs;
DROP FUNCTION IF EXISTS public.enforce_merchant_sync_job_account_id();
DROP FUNCTION IF EXISTS public.admin_transition_merchant_issue_status(UUID, TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.commit_merchant_readonly_sync_result(UUID, TEXT, BIGINT, TEXT, JSONB, JSONB, JSONB, JSONB, TEXT);
DROP FUNCTION IF EXISTS public.fail_merchant_sync_job(UUID, TEXT, BIGINT, TEXT, BOOLEAN);

-- 3. Restore Alpha.3 claim_merchant_sync_job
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

-- 4. Restore Alpha.3 renew_merchant_sync_lease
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

-- 5. Restore Alpha.3 8-arg commit_merchant_readonly_sync_result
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

    SELECT provider, job_type INTO v_provider, v_job_type
    FROM public.merchant_sync_jobs WHERE id = p_job_id;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('committed', false, 'reason', 'JOB_NOT_FOUND');
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext(v_provider || ':' || v_job_type));

    SELECT * INTO v_job FROM public.merchant_sync_jobs WHERE id = p_job_id FOR UPDATE;
    SELECT COALESCE(last_fencing_token, 0), NULLIF(btrim(last_synced_account_id), '')
    INTO v_last_integration_token, v_last_synced_account_id
    FROM public.merchant_integrations WHERE provider = v_job.provider FOR UPDATE;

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

    INSERT INTO public.merchant_product_status (
        produto_id, account_id, google_offer_id, google_product_name, approval_status,
        destination_statuses, item_issues_count, fencing_token, last_google_sync_at, raw_status_summary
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
    ON CONFLICT (produto_id) DO UPDATE SET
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

    INSERT INTO public.merchant_issues (
        produto_id, scope_key, account_id, reporting_context, issue_key, source, code,
        severity, attribute, title, detail, resolution_hint, status, fencing_token, last_seen_at, resolved_at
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
    ON CONFLICT (source, issue_key) DO UPDATE SET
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
            SET status = 'resolved', resolved_at = v_now, fencing_token = p_fencing_token
            WHERE mi.source = 'google_merchant_api'
              AND mi.account_id = v_clean_account_id
              AND mi.produto_id IS NOT NULL
              AND mi.scope_key <> 'global'
              AND mi.status = 'open'
              AND mi.fencing_token < p_fencing_token
              AND EXISTS (
                  SELECT 1 FROM valid_scopes AS vs
                  WHERE vs.account_id = mi.account_id AND vs.produto_id = mi.produto_id
                    AND vs.scope_key = mi.scope_key AND vs.reporting_context = mi.reporting_context
              )
              AND NOT EXISTS (SELECT 1 FROM incoming_keys AS ik WHERE ik.issue_key = mi.issue_key)
            RETURNING mi.id
        )
        SELECT (SELECT count(*)::integer FROM valid_scopes), (SELECT count(*)::integer FROM resolved_rows)
        INTO v_scopes_applied, v_issues_resolved;
    END IF;

    UPDATE public.merchant_integrations
    SET last_sync_at = v_now, last_error = NULL, last_fencing_token = p_fencing_token, last_synced_account_id = v_clean_account_id
    WHERE provider = v_job.provider AND last_fencing_token <= p_fencing_token;
    GET DIAGNOSTICS v_int_rows = ROW_COUNT;
    IF v_int_rows <> 1 THEN RAISE EXCEPTION 'Fencing watermark conflict ao atualizar merchant_integrations.'; END IF;

    UPDATE public.merchant_sync_jobs
    SET status = 'succeeded', lease_owner = NULL, lease_expires_at = NULL, locked_at = NULL,
        finished_at = v_now, result_summary = COALESCE(p_result_summary, '{}'::jsonb), error_message = NULL
    WHERE id = p_job_id AND status = 'running' AND lease_owner = p_lease_owner
      AND fencing_token = p_fencing_token AND lease_expires_at IS NOT NULL AND lease_expires_at > v_now;
    GET DIAGNOSTICS v_job_rows = ROW_COUNT;
    IF v_job_rows <> 1 THEN RAISE EXCEPTION 'Falha ao finalizar merchant_sync_jobs após perda de propriedade ou expiração de lease.'; END IF;

    RETURN jsonb_build_object(
        'committed', true, 'statuses_upserted', v_statuses_upserted, 'issues_upserted', v_issues_upserted,
        'issues_resolved', v_issues_resolved, 'reconciliation_scopes_applied', v_scopes_applied, 'fencing_token', p_fencing_token
    );
END;
$$;

-- 6. Restore Alpha.3 4-arg fail_merchant_sync_job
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
        RETURN jsonb_build_object('updated', false, 'reason', 'INVALID_PARAMETERS', 'rows_updated', 0);
    END IF;

    SELECT provider, job_type INTO v_provider, v_job_type
    FROM public.merchant_sync_jobs WHERE id = p_job_id;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('updated', false, 'reason', 'JOB_NOT_FOUND', 'rows_updated', 0);
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext(v_provider || ':' || v_job_type));
    SELECT * INTO v_job FROM public.merchant_sync_jobs WHERE id = p_job_id FOR UPDATE;
    SELECT COALESCE(last_fencing_token, 0) INTO v_last_integration_token
    FROM public.merchant_integrations WHERE provider = v_job.provider FOR UPDATE;
    v_now := clock_timestamp();

    IF v_job.id IS NULL THEN RETURN jsonb_build_object('updated', false, 'reason', 'JOB_NOT_FOUND', 'rows_updated', 0); END IF;
    IF v_job.status <> 'running' THEN RETURN jsonb_build_object('updated', false, 'reason', 'JOB_NOT_RUNNING', 'current_job_status', v_job.status, 'rows_updated', 0); END IF;
    IF v_job.lease_owner IS DISTINCT FROM p_lease_owner THEN RETURN jsonb_build_object('updated', false, 'reason', 'LEASE_OWNER_MISMATCH', 'current_job_token', v_job.fencing_token, 'rows_updated', 0); END IF;
    IF v_job.fencing_token <> p_fencing_token THEN RETURN jsonb_build_object('updated', false, 'reason', 'FENCING_TOKEN_MISMATCH', 'current_job_token', v_job.fencing_token, 'rows_updated', 0); END IF;
    IF v_job.lease_expires_at IS NULL OR v_job.lease_expires_at <= v_now THEN RETURN jsonb_build_object('updated', false, 'reason', 'LEASE_EXPIRED', 'current_job_token', v_job.fencing_token, 'rows_updated', 0); END IF;
    IF p_fencing_token < COALESCE(v_last_integration_token, 0) THEN RETURN jsonb_build_object('updated', false, 'reason', 'STALE_FENCING_TOKEN', 'integration_token', COALESCE(v_last_integration_token, 0), 'rows_updated', 0); END IF;

    IF v_job.attempts >= v_job.max_attempts THEN
        v_next_status := 'dead_letter'; v_next_run_at := v_job.next_run_at; v_finished_at := v_now;
    ELSE
        v_next_status := 'queued'; v_next_run_at := v_now + make_interval(secs => LEAST(3600, (POWER(2, GREATEST(v_job.attempts, 1))::integer * 15))); v_finished_at := NULL;
    END IF;

    UPDATE public.merchant_sync_jobs
    SET status = v_next_status, next_run_at = v_next_run_at, lease_owner = NULL, lease_expires_at = NULL,
        locked_at = NULL, finished_at = v_finished_at, error_message = v_clean_error
    WHERE id = p_job_id AND status = 'running' AND lease_owner = p_lease_owner
      AND fencing_token = p_fencing_token AND lease_expires_at IS NOT NULL AND lease_expires_at > v_now;
    GET DIAGNOSTICS v_job_rows = ROW_COUNT;
    IF v_job_rows <> 1 THEN RAISE EXCEPTION 'Falha ao atualizar merchant_sync_jobs: alteração concorrente ou expiração de lease detectada.'; END IF;

    UPDATE public.merchant_integrations SET last_error = v_clean_error
    WHERE provider = v_job.provider AND last_fencing_token <= p_fencing_token;

    RETURN jsonb_build_object('updated', true, 'next_status', v_next_status, 'next_run_at', v_next_run_at, 'fencing_token', p_fencing_token, 'rows_updated', v_job_rows);
END;
$$;

-- 7. Preserve strict service_role-only ACLs
REVOKE ALL ON FUNCTION public.claim_merchant_sync_job(TEXT, TEXT, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_merchant_sync_job(TEXT, TEXT, TEXT, INTEGER) TO service_role;

REVOKE ALL ON FUNCTION public.renew_merchant_sync_lease(UUID, TEXT, BIGINT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.renew_merchant_sync_lease(UUID, TEXT, BIGINT, INTEGER) TO service_role;

REVOKE ALL ON FUNCTION public.commit_merchant_readonly_sync_result(UUID, TEXT, BIGINT, TEXT, JSONB, JSONB, JSONB, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commit_merchant_readonly_sync_result(UUID, TEXT, BIGINT, TEXT, JSONB, JSONB, JSONB, JSONB) TO service_role;

REVOKE ALL ON FUNCTION public.fail_merchant_sync_job(UUID, TEXT, BIGINT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fail_merchant_sync_job(UUID, TEXT, BIGINT, TEXT) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
