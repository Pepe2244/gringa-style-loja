-- ==============================================================================
-- Rollback: 20261208000000_merchant_3_0_beta_intelligence_rollback.sql
-- ==============================================================================
-- WARNING — DESTRUCTIVE LEVEL 3 DDL ROLLBACK! READ BEFORE EXECUTING!
--
-- Gringa Style Merchant 3.0 Beta follows a 3-Level Rollback Strategy:
--
--   [LEVEL 1 — INSTANT, ZERO DATA LOSS]
--     Set environment variable / feature flag: MERCHANT_3_BETA_ENABLED=false
--     Immediately disables Beta UI, routes, and recalculation jobs while
--     preserving 100% of Beta tables, scores, snapshots, and admin decisions.
--
--   [LEVEL 2 — CODE REVERT, ZERO DATA LOSS]
--     Revert application deployment to Alpha.4.1.
--     The Beta schema is strictly additive and commit_merchant_readonly_sync_result
--     keeps the exact Alpha.4.1 signature and legacy (country IS NULL) behavior,
--     so Alpha.4.1 runs safely against this schema without dropping any data.
--
--   [LEVEL 3 — DESTRUCTIVE DDL ROLLBACK (THIS SCRIPT)]
--     PERMANENTLY DROPS all Beta tables (product_health_scores,
--     product_health_score_snapshots, shipping_quotes, optimization_suggestions),
--     all Beta RPCs, and public.merchant_issues.country.
--     ALL Beta intelligence data and human acknowledge/ignore decisions WILL BE LOST.
--     >>> EXECUTE ONLY AFTER TAKING AND VERIFYING A FULL DATABASE BACKUP! <<<
--
-- Guarantees of this script:
--   - Transactional, idempotent, lock_timeout = 5s, statement_timeout = 30s.
--   - Restores public.commit_merchant_readonly_sync_result to its exact Alpha.4.1
--     implementation (without referencing merchant_issues.country) BEFORE dropping
--     the country column so Alpha.4.1 continues working immediately after rollback.
--   - Preserves 100% of Alpha.4 tables, rows, other RPCs, RLS policies, and ACLs.
-- ==============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- ==============================================================================
-- 1. RESTORE public.commit_merchant_readonly_sync_result TO ALPHA.4.1
--    Must execute BEFORE dropping public.merchant_issues.country.
-- ==============================================================================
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

REVOKE ALL ON FUNCTION public.commit_merchant_readonly_sync_result(UUID, TEXT, BIGINT, TEXT, JSONB, JSONB, JSONB, JSONB, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commit_merchant_readonly_sync_result(UUID, TEXT, BIGINT, TEXT, JSONB, JSONB, JSONB, JSONB, TEXT) TO service_role;

-- ==============================================================================
-- 2. DROP BETA RPCs & SEQUENCES
-- ==============================================================================
DROP FUNCTION IF EXISTS public.commit_merchant_intelligence_recalculation(TEXT, TIMESTAMPTZ, JSONB, JSONB, JSONB, BIGINT[], BIGINT, TEXT[]);
DROP FUNCTION IF EXISTS public.commit_merchant_intelligence_recalculation(TEXT, TIMESTAMPTZ, JSONB, JSONB, JSONB, BIGINT[]);
DROP FUNCTION IF EXISTS public.begin_merchant_intelligence_recalculation();
DROP FUNCTION IF EXISTS public.admin_transition_optimization_suggestion(TEXT, TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.run_merchant_3_beta_retention_maintenance(TEXT, BOOLEAN, INTEGER, INTEGER, INTEGER, INTEGER, INTEGER, BOOLEAN);
DROP FUNCTION IF EXISTS public.cleanup_merchant_3_beta_retention(INTEGER, INTEGER);
DROP SEQUENCE IF EXISTS public.merchant_intelligence_recalc_seq;

-- ==============================================================================
-- 3. DROP BETA TABLES (triggers & policies cascade automatically with table drop)
-- ==============================================================================
DROP TABLE IF EXISTS public.optimization_suggestions;
DROP TABLE IF EXISTS public.shipping_quotes;
DROP TABLE IF EXISTS public.product_health_score_snapshots;
DROP TABLE IF EXISTS public.product_health_scores;

-- ==============================================================================
-- 4. REMOVE ADDITIVE A01 COUNTRY INDEX, CONSTRAINT, AND COLUMN FROM merchant_issues
-- ==============================================================================
DROP INDEX IF EXISTS public.idx_merchant_issues_account_prod_ctx_country;
ALTER TABLE public.merchant_issues
    DROP CONSTRAINT IF EXISTS chk_merchant_issues_country;
ALTER TABLE public.merchant_issues
    DROP COLUMN IF EXISTS country;

NOTIFY pgrst, 'reload schema';

COMMIT;
