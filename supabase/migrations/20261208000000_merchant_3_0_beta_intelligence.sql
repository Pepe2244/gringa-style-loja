-- Migration: 20261208000000_merchant_3_0_beta_intelligence.sql
-- Description: Merchant 3.0 Beta — Catalog Intelligence, Score Snapshots, Shipping Quote Cache,
--              Optimization Suggestions Lifecycle & Additive A01 Country Scope on merchant_issues.
--              1. Creates public.product_health_scores (3-axis scoring: technical, confidence, commercial)
--              2. Creates public.product_health_score_snapshots (historical score snapshots with content hash)
--              3. Creates public.shipping_quotes (PII-free canonical cache for shipping quotes)
--              4. Creates public.optimization_suggestions (prioritized actionable catalog recommendations)
--              5. Adds additive A01 country column, ISO-2 check constraint, and composite index on public.merchant_issues
--              6. Enforces strict RLS + service_role-only table privileges & policies on all 4 new tables
--              7. Adds/Upgrades service_role-only SECURITY DEFINER RPCs:
--                 - public.admin_transition_optimization_suggestion
--                 - public.cleanup_merchant_3_beta_retention
--                 - public.run_merchant_3_beta_retention_maintenance (F05 transactional audited retention)
--                 - public.begin_merchant_intelligence_recalculation (F01 monotonic generation allocator)
--                 - public.commit_merchant_readonly_sync_result (B01/F02 country persistence & safe country-scoped reconciliation)
--                 - public.commit_merchant_intelligence_recalculation (B04/B05/B10/F01/F04 atomic generation-fenced recalculation)
-- Note: Fully transactional, idempotent, and preserves 100% of Alpha.3/Alpha.4 tables, data, and RLS.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- ==============================================================================
-- 1. public.product_health_scores
-- ==============================================================================
CREATE TABLE IF NOT EXISTS public.product_health_scores (
    produto_id BIGINT PRIMARY KEY REFERENCES public.produtos(id) ON DELETE CASCADE,
    technical_formula_version TEXT NOT NULL,
    technical_score NUMERIC(5,2),
    technical_status TEXT NOT NULL,
    technical_coverage NUMERIC(5,4) NOT NULL DEFAULT 0,
    confidence_formula_version TEXT NOT NULL,
    confidence_score NUMERIC(5,2),
    confidence_status TEXT NOT NULL,
    provisional_technical BOOLEAN NOT NULL DEFAULT false,
    provisional_reason TEXT,
    commercial_formula_version TEXT NOT NULL,
    commercial_score NUMERIC(5,2),
    commercial_status TEXT NOT NULL,
    commercial_reason TEXT,
    dimensions JSONB NOT NULL DEFAULT '[]'::jsonb,
    confidence_components JSONB NOT NULL DEFAULT '[]'::jsonb,
    commercial_metrics JSONB NOT NULL DEFAULT '{}'::jsonb,
    evidence JSONB NOT NULL DEFAULT '[]'::jsonb,
    loss_reasons JSONB NOT NULL DEFAULT '[]'::jsonb,
    unknown_fields JSONB NOT NULL DEFAULT '[]'::jsonb,
    not_applicable_criteria JSONB NOT NULL DEFAULT '[]'::jsonb,
    recalc_generation BIGINT NOT NULL DEFAULT 0,
    calculated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_product_health_scores_technical_status
        CHECK (technical_status IN ('available', 'provisional', 'unavailable')),
    CONSTRAINT chk_product_health_scores_confidence_status
        CHECK (confidence_status IN ('available', 'provisional', 'unavailable')),
    CONSTRAINT chk_product_health_scores_commercial_status
        CHECK (commercial_status IN ('available', 'insufficient_data')),
    CONSTRAINT chk_product_health_scores_technical_score_range
        CHECK (technical_score IS NULL OR (technical_score >= 0 AND technical_score <= 100)),
    CONSTRAINT chk_product_health_scores_confidence_score_range
        CHECK (confidence_score IS NULL OR (confidence_score >= 0 AND confidence_score <= 100)),
    CONSTRAINT chk_product_health_scores_commercial_score_range
        CHECK (commercial_score IS NULL OR (commercial_score >= 0 AND commercial_score <= 100)),
    CONSTRAINT chk_product_health_scores_technical_coverage_range
        CHECK (technical_coverage >= 0 AND technical_coverage <= 1)
);

CREATE INDEX IF NOT EXISTS idx_product_health_scores_technical_status
    ON public.product_health_scores (technical_status, technical_score);

CREATE INDEX IF NOT EXISTS idx_product_health_scores_calculated_at
    ON public.product_health_scores (calculated_at DESC);

ALTER TABLE public.product_health_scores
    ADD COLUMN IF NOT EXISTS recalc_generation BIGINT NOT NULL DEFAULT 0;

CREATE SEQUENCE IF NOT EXISTS public.merchant_intelligence_recalc_seq
    AS BIGINT
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

DROP TRIGGER IF EXISTS trg_product_health_scores_updated_at ON public.product_health_scores;
CREATE TRIGGER trg_product_health_scores_updated_at
    BEFORE UPDATE ON public.product_health_scores
    FOR EACH ROW
    EXECUTE FUNCTION public.set_merchant_3_updated_at();

-- ==============================================================================
-- 2. public.product_health_score_snapshots
-- ==============================================================================
CREATE TABLE IF NOT EXISTS public.product_health_score_snapshots (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    produto_id BIGINT NOT NULL REFERENCES public.produtos(id) ON DELETE CASCADE,
    captured_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    content_hash TEXT NOT NULL,
    technical_formula_version TEXT NOT NULL,
    technical_score NUMERIC(5,2),
    technical_status TEXT NOT NULL,
    confidence_formula_version TEXT NOT NULL,
    confidence_score NUMERIC(5,2),
    confidence_status TEXT NOT NULL,
    commercial_formula_version TEXT NOT NULL,
    commercial_score NUMERIC(5,2),
    recommendation_keys JSONB NOT NULL DEFAULT '[]'::jsonb,
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    recalc_generation BIGINT NOT NULL DEFAULT 0,
    CONSTRAINT chk_product_health_score_snapshots_technical_status
        CHECK (technical_status IN ('available', 'provisional', 'unavailable')),
    CONSTRAINT chk_product_health_score_snapshots_confidence_status
        CHECK (confidence_status IN ('available', 'provisional', 'unavailable'))
);

CREATE INDEX IF NOT EXISTS idx_product_health_score_snapshots_produto_captured
    ON public.product_health_score_snapshots (produto_id, captured_at DESC);

CREATE INDEX IF NOT EXISTS idx_product_health_score_snapshots_produto_hash
    ON public.product_health_score_snapshots (produto_id, content_hash);

ALTER TABLE public.product_health_score_snapshots
    ADD COLUMN IF NOT EXISTS recalc_generation BIGINT NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_product_health_score_snapshots_produto_gen
    ON public.product_health_score_snapshots (produto_id, recalc_generation DESC, captured_at DESC, id DESC);

-- ==============================================================================
-- 3. public.shipping_quotes (no personal data; canonical/hashed cache_key only)
-- ==============================================================================
CREATE TABLE IF NOT EXISTS public.shipping_quotes (
    cache_key TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    status TEXT NOT NULL,
    source TEXT NOT NULL,
    options JSONB NOT NULL DEFAULT '[]'::jsonb,
    failure_kind TEXT,
    config_version TEXT NOT NULL,
    fetched_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_shipping_quotes_status
        CHECK (status IN ('ok', 'failure', 'empty')),
    CONSTRAINT chk_shipping_quotes_source
        CHECK (source IN ('calculated_provider', 'estimated_fallback'))
);

CREATE INDEX IF NOT EXISTS idx_shipping_quotes_expires_at
    ON public.shipping_quotes (expires_at);

CREATE INDEX IF NOT EXISTS idx_shipping_quotes_provider_config
    ON public.shipping_quotes (provider, config_version);

DROP TRIGGER IF EXISTS trg_shipping_quotes_updated_at ON public.shipping_quotes;
CREATE TRIGGER trg_shipping_quotes_updated_at
    BEFORE UPDATE ON public.shipping_quotes
    FOR EACH ROW
    EXECUTE FUNCTION public.set_merchant_3_updated_at();

-- ==============================================================================
-- 4. public.optimization_suggestions
-- ==============================================================================
CREATE TABLE IF NOT EXISTS public.optimization_suggestions (
    stable_key TEXT PRIMARY KEY,
    rule_id TEXT NOT NULL,
    produto_id BIGINT NOT NULL REFERENCES public.produtos(id) ON DELETE CASCADE,
    category TEXT NOT NULL,
    severity TEXT NOT NULL,
    priority INTEGER NOT NULL DEFAULT 0,
    state TEXT NOT NULL DEFAULT 'open',
    source TEXT NOT NULL,
    evidence JSONB NOT NULL DEFAULT '[]'::jsonb,
    explanation TEXT NOT NULL,
    qualitative_impact TEXT NOT NULL,
    effort TEXT NOT NULL DEFAULT 'unknown',
    first_detected_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    acknowledged_at TIMESTAMPTZ,
    acknowledged_by TEXT,
    ignored_at TIMESTAMPTZ,
    ignored_by TEXT,
    ignore_reason TEXT,
    ignored_at_severity TEXT,
    resolved_at TIMESTAMPTZ,
    note TEXT,
    reopen_count INTEGER NOT NULL DEFAULT 0,
    recalc_generation BIGINT NOT NULL DEFAULT 0,
    CONSTRAINT chk_optimization_suggestions_category
        CHECK (category IN (
            'identifiers',
            'logistics',
            'pricing',
            'stock',
            'commercial_attributes',
            'seo',
            'schema_org',
            'merchant_center',
            'data_quality',
            'commerce_readiness'
        )),
    CONSTRAINT chk_optimization_suggestions_severity
        CHECK (severity IN ('critical', 'high', 'medium', 'low', 'info')),
    CONSTRAINT chk_optimization_suggestions_state
        CHECK (state IN ('open', 'acknowledged', 'ignored', 'resolved')),
    CONSTRAINT chk_optimization_suggestions_effort
        CHECK (effort IN ('minutes', 'hours', 'days', 'unknown')),
    CONSTRAINT chk_optimization_suggestions_reopen_count
        CHECK (reopen_count >= 0)
);

CREATE INDEX IF NOT EXISTS idx_optimization_suggestions_produto_state
    ON public.optimization_suggestions (produto_id, state);

CREATE INDEX IF NOT EXISTS idx_optimization_suggestions_state_priority
    ON public.optimization_suggestions (state, priority DESC);

CREATE INDEX IF NOT EXISTS idx_optimization_suggestions_category_severity
    ON public.optimization_suggestions (category, severity);

ALTER TABLE public.optimization_suggestions
    ADD COLUMN IF NOT EXISTS recalc_generation BIGINT NOT NULL DEFAULT 0;

DROP TRIGGER IF EXISTS trg_optimization_suggestions_updated_at ON public.optimization_suggestions;
CREATE TRIGGER trg_optimization_suggestions_updated_at
    BEFORE UPDATE ON public.optimization_suggestions
    FOR EACH ROW
    EXECUTE FUNCTION public.set_merchant_3_updated_at();

-- ==============================================================================
-- 5. ADDITIVE A01 COLUMN ON public.merchant_issues (ISO 3166-1 alpha-2 country)
-- ==============================================================================
ALTER TABLE public.merchant_issues
    ADD COLUMN IF NOT EXISTS country TEXT;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'chk_merchant_issues_country'
          AND conrelid = 'public.merchant_issues'::regclass
    ) THEN
        ALTER TABLE public.merchant_issues
            ADD CONSTRAINT chk_merchant_issues_country
            CHECK (country IS NULL OR country ~ '^[A-Z]{2}$');
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_merchant_issues_account_prod_ctx_country
    ON public.merchant_issues (account_id, produto_id, reporting_context, country);

-- ==============================================================================
-- 6. STRICT RLS & LEAST-PRIVILEGE ACLs (SERVICE_ROLE ONLY)
-- ==============================================================================
ALTER TABLE public.product_health_scores ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_health_score_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shipping_quotes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.optimization_suggestions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.product_health_scores FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.product_health_score_snapshots FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.shipping_quotes FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.optimization_suggestions FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.product_health_scores TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.product_health_score_snapshots TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.shipping_quotes TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.optimization_suggestions TO service_role;

REVOKE ALL ON SEQUENCE public.merchant_intelligence_recalc_seq FROM PUBLIC, anon, authenticated;
GRANT USAGE, SELECT ON SEQUENCE public.merchant_intelligence_recalc_seq TO service_role;

DROP POLICY IF EXISTS "product_health_scores_service_role_only" ON public.product_health_scores;
CREATE POLICY "product_health_scores_service_role_only"
    ON public.product_health_scores
    FOR ALL
    TO service_role
    USING (true)
    WITH CHECK (true);

DROP POLICY IF EXISTS "product_health_score_snapshots_service_role_only" ON public.product_health_score_snapshots;
CREATE POLICY "product_health_score_snapshots_service_role_only"
    ON public.product_health_score_snapshots
    FOR ALL
    TO service_role
    USING (true)
    WITH CHECK (true);

DROP POLICY IF EXISTS "shipping_quotes_service_role_only" ON public.shipping_quotes;
CREATE POLICY "shipping_quotes_service_role_only"
    ON public.shipping_quotes
    FOR ALL
    TO service_role
    USING (true)
    WITH CHECK (true);

DROP POLICY IF EXISTS "optimization_suggestions_service_role_only" ON public.optimization_suggestions;
CREATE POLICY "optimization_suggestions_service_role_only"
    ON public.optimization_suggestions
    FOR ALL
    TO service_role
    USING (true)
    WITH CHECK (true);

-- ==============================================================================
-- 7. HELPER RPC 1: AUDITED OPTIMIZATION SUGGESTION LIFECYCLE TRANSITION
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.admin_transition_optimization_suggestion(
    p_stable_key TEXT,
    p_to_state TEXT,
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
    v_row public.optimization_suggestions%ROWTYPE;
    v_clean_key TEXT := NULLIF(btrim(p_stable_key), '');
    v_clean_state TEXT := NULLIF(btrim(p_to_state), '');
    v_clean_actor TEXT := LEFT(COALESCE(NULLIF(btrim(p_actor), ''), ''), 120);
    v_clean_reason TEXT := LEFT(NULLIF(btrim(p_reason), ''), 500);
    v_new_reopen_count INTEGER;
    v_before_state JSONB;
    v_after_state JSONB;
    v_metadata JSONB;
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

    IF v_clean_key IS NULL OR v_clean_actor = '' THEN
        RAISE EXCEPTION 'Parâmetros inválidos para transição de sugestão de otimização.'
            USING ERRCODE = '22023';
    END IF;

    IF v_clean_state IS NULL OR v_clean_state NOT IN ('open', 'acknowledged', 'ignored', 'resolved') THEN
        RAISE EXCEPTION 'Estado de destino inválido para sugestão de otimização: %', COALESCE(p_to_state, 'NULL')
            USING ERRCODE = '22023';
    END IF;

    IF v_clean_state = 'ignored' AND length(btrim(COALESCE(p_reason, ''))) < 10 THEN
        RAISE EXCEPTION 'Justificativa obrigatória com pelo menos 10 caracteres ao ignorar sugestão.'
            USING ERRCODE = '22023';
    END IF;

    SELECT *
    INTO v_row
    FROM public.optimization_suggestions
    WHERE stable_key = v_clean_key
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Sugestão de otimização não encontrada: %', v_clean_key
            USING ERRCODE = 'P0002';
    END IF;

    IF v_row.state = v_clean_state THEN
        RETURN jsonb_build_object(
            'updated', false,
            'stable_key', v_row.stable_key,
            'state', v_row.state,
            'reopen_count', v_row.reopen_count,
            'reason', 'NO_STATE_CHANGE'
        );
    END IF;

    v_new_reopen_count := CASE
        WHEN v_clean_state = 'open' AND v_row.state IN ('ignored', 'resolved') THEN v_row.reopen_count + 1
        ELSE v_row.reopen_count
    END;

    UPDATE public.optimization_suggestions
    SET
        state = v_clean_state,
        acknowledged_at = CASE WHEN v_clean_state = 'acknowledged' THEN v_now ELSE acknowledged_at END,
        acknowledged_by = CASE WHEN v_clean_state = 'acknowledged' THEN v_clean_actor ELSE acknowledged_by END,
        ignored_at = CASE WHEN v_clean_state = 'ignored' THEN v_now ELSE ignored_at END,
        ignored_by = CASE WHEN v_clean_state = 'ignored' THEN v_clean_actor ELSE ignored_by END,
        ignore_reason = CASE WHEN v_clean_state = 'ignored' THEN v_clean_reason ELSE ignore_reason END,
        ignored_at_severity = CASE WHEN v_clean_state = 'ignored' THEN v_row.severity ELSE ignored_at_severity END,
        resolved_at = CASE
            WHEN v_clean_state = 'resolved' THEN v_now
            WHEN v_clean_state = 'open' THEN NULL
            ELSE resolved_at
        END,
        note = CASE
            WHEN v_clean_state <> 'ignored' AND v_clean_reason IS NOT NULL THEN v_clean_reason
            ELSE note
        END,
        reopen_count = v_new_reopen_count
    WHERE stable_key = v_clean_key;

    v_before_state := jsonb_build_object(
        'state', v_row.state,
        'severity', v_row.severity,
        'reopen_count', v_row.reopen_count,
        'acknowledged_at', v_row.acknowledged_at,
        'ignored_at', v_row.ignored_at,
        'resolved_at', v_row.resolved_at
    );
    v_after_state := jsonb_build_object(
        'state', v_clean_state,
        'reopen_count', v_new_reopen_count,
        'reason', v_clean_reason,
        'transitioned_at', v_now
    );
    v_metadata := jsonb_build_object(
        'rule_id', v_row.rule_id,
        'produto_id', v_row.produto_id,
        'category', v_row.category,
        'source', v_row.source
    );

    IF to_regclass('public.merchant_audit_logs') IS NOT NULL THEN
        EXECUTE '
            INSERT INTO public.merchant_audit_logs (
                actor, action, entity_type, entity_id, before_state, after_state, metadata
            ) VALUES ($1, $2, $3, $4, $5, $6, $7)
        '
        USING
            v_clean_actor,
            'optimization_suggestion_state_transition',
            'optimization_suggestions',
            v_clean_key,
            v_before_state,
            v_after_state,
            v_metadata;
    ELSIF to_regclass('public.audit_logs') IS NOT NULL THEN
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
            'optimization_suggestion_state_transition',
            'optimization_suggestions',
            v_clean_key,
            v_before_state,
            v_after_state,
            v_metadata
        );
    END IF;

    RETURN jsonb_build_object(
        'updated', true,
        'stable_key', v_row.stable_key,
        'previous_state', v_row.state,
        'state', v_clean_state,
        'reopen_count', v_new_reopen_count
    );
END;
$$;

-- ==============================================================================
-- 8. HELPER RPC 2: BETA DATA RETENTION CLEANUP (SHIPPING QUOTES + SNAPSHOTS)
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.cleanup_merchant_3_beta_retention(
    p_quote_grace_hours INTEGER DEFAULT 24,
    p_snapshot_max_days INTEGER DEFAULT 90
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
    v_grace_hours INTEGER := GREATEST(1, LEAST(720, COALESCE(p_quote_grace_hours, 24)));
    v_snapshot_days INTEGER := GREATEST(7, LEAST(3650, COALESCE(p_snapshot_max_days, 90)));
    v_quotes_cutoff TIMESTAMPTZ;
    v_snapshots_cutoff TIMESTAMPTZ;
    v_quotes_deleted INTEGER := 0;
    v_snapshots_deleted INTEGER := 0;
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

    v_quotes_cutoff := v_now - make_interval(hours => v_grace_hours);
    v_snapshots_cutoff := v_now - make_interval(days => v_snapshot_days);

    -- Serialize with run_merchant_3_beta_retention_maintenance
    PERFORM pg_advisory_xact_lock(hashtext('merchant_3_beta:retention'));

    DELETE FROM public.shipping_quotes
    WHERE expires_at < v_quotes_cutoff;
    GET DIAGNOSTICS v_quotes_deleted = ROW_COUNT;

    DELETE FROM public.product_health_score_snapshots
    WHERE captured_at < v_snapshots_cutoff;
    GET DIAGNOSTICS v_snapshots_deleted = ROW_COUNT;

    RETURN jsonb_build_object(
        'shipping_quotes_deleted', v_quotes_deleted,
        'snapshots_deleted', v_snapshots_deleted,
        'quote_grace_hours', v_grace_hours,
        'snapshot_max_days', v_snapshot_days,
        'executed_at', v_now
    );
END;
$$;

-- ==============================================================================
-- 8B. HELPER RPC 2B (F05): TRANSACTIONAL, DB-SIDE, AUDITED RETENTION MAINTENANCE
--     Evaluates all snapshots directly in PostgreSQL (no 1000-row PostgREST cap),
--     preserves keepLatest + formula version boundaries, applies daily/weekly
--     windows and snapshot_max_days, reflects all criteria in dry-run (including
--     expired shipping quotes), and executes atomically with audit_logs.
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.run_merchant_3_beta_retention_maintenance(
    p_actor TEXT DEFAULT 'admin',
    p_dry_run BOOLEAN DEFAULT false,
    p_quote_grace_hours INTEGER DEFAULT 24,
    p_snapshot_max_days INTEGER DEFAULT 3650,
    p_keep_latest INTEGER DEFAULT 5,
    p_daily_days INTEGER DEFAULT 14,
    p_weekly_weeks INTEGER DEFAULT 12,
    p_keep_formula_boundaries BOOLEAN DEFAULT true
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
    v_clean_actor TEXT := LEFT(COALESCE(NULLIF(btrim(p_actor), ''), 'admin'), 120);
    v_dry_run BOOLEAN := COALESCE(p_dry_run, false);
    v_grace_hours INTEGER := GREATEST(1, LEAST(720, COALESCE(p_quote_grace_hours, 24)));
    v_snapshot_days INTEGER := GREATEST(7, LEAST(3650, COALESCE(p_snapshot_max_days, 3650)));
    v_keep_latest INTEGER := GREATEST(1, LEAST(100, COALESCE(p_keep_latest, 5)));
    v_daily_days INTEGER := GREATEST(1, LEAST(365, COALESCE(p_daily_days, 14)));
    v_weekly_weeks INTEGER := GREATEST(1, LEAST(104, COALESCE(p_weekly_weeks, 12)));
    v_keep_formula_boundaries BOOLEAN := COALESCE(p_keep_formula_boundaries, true);
    v_quotes_cutoff TIMESTAMPTZ;
    v_snapshots_cutoff TIMESTAMPTZ;
    v_snapshots_evaluated INTEGER := 0;
    v_snapshots_kept INTEGER := 0;
    v_snapshots_protected INTEGER := 0;
    v_snapshots_planned INTEGER := 0;
    v_snapshots_deleted INTEGER := 0;
    v_quotes_planned INTEGER := 0;
    v_quotes_deleted INTEGER := 0;
    v_remove_ids UUID[] := ARRAY[]::UUID[];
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

    -- Serialize concurrent retention runs atomically
    PERFORM pg_advisory_xact_lock(hashtext('merchant_3_beta:retention'));

    v_quotes_cutoff := v_now - make_interval(hours => v_grace_hours);
    v_snapshots_cutoff := v_now - make_interval(days => v_snapshot_days);

    WITH ranked AS (
        SELECT
            s.id,
            s.produto_id,
            s.captured_at,
            row_number() OVER (
                PARTITION BY s.produto_id
                ORDER BY s.captured_at DESC, s.id DESC
            ) AS rn_latest,
            floor(extract(epoch FROM (v_now - s.captured_at)) / 86400.0)::bigint AS age_days,
            row_number() OVER (
                PARTITION BY s.produto_id, floor(extract(epoch FROM s.captured_at) / 86400.0)::bigint
                ORDER BY s.captured_at DESC, s.id DESC
            ) AS rn_day,
            row_number() OVER (
                PARTITION BY s.produto_id, floor(floor(extract(epoch FROM s.captured_at) / 86400.0) / 7.0)::bigint
                ORDER BY s.captured_at DESC, s.id DESC
            ) AS rn_week,
            row_number() OVER (
                PARTITION BY s.produto_id, s.technical_formula_version, s.confidence_formula_version
                ORDER BY s.captured_at ASC, s.id ASC
            ) AS rn_formula_first
        FROM public.product_health_score_snapshots AS s
    ),
    classified AS (
        SELECT
            r.id,
            (
                r.rn_latest <= v_keep_latest
                OR (v_keep_formula_boundaries AND r.rn_formula_first = 1)
            ) AS is_protected,
            (
                (r.age_days >= 0 AND r.age_days < v_daily_days AND r.rn_day = 1)
                OR (r.age_days >= 0 AND r.age_days < (v_weekly_weeks * 7) AND r.rn_week = 1)
            ) AS in_retention_window,
            (r.captured_at >= v_snapshots_cutoff) AS within_max_days
        FROM ranked AS r
    ),
    decisions AS (
        SELECT
            c.id,
            c.is_protected,
            (c.is_protected OR (c.in_retention_window AND c.within_max_days)) AS should_keep
        FROM classified AS c
    )
    SELECT
        count(*)::integer,
        count(*) FILTER (WHERE should_keep)::integer,
        count(*) FILTER (WHERE is_protected)::integer,
        count(*) FILTER (WHERE NOT should_keep)::integer,
        COALESCE(array_agg(id) FILTER (WHERE NOT should_keep), ARRAY[]::UUID[])
    INTO
        v_snapshots_evaluated,
        v_snapshots_kept,
        v_snapshots_protected,
        v_snapshots_planned,
        v_remove_ids
    FROM decisions;

    SELECT count(*)::integer
    INTO v_quotes_planned
    FROM public.shipping_quotes
    WHERE expires_at < v_quotes_cutoff;

    IF NOT v_dry_run THEN
        IF COALESCE(array_length(v_remove_ids, 1), 0) > 0 THEN
            DELETE FROM public.product_health_score_snapshots
            WHERE id = ANY(v_remove_ids);
            GET DIAGNOSTICS v_snapshots_deleted = ROW_COUNT;
        END IF;

        DELETE FROM public.shipping_quotes
        WHERE expires_at < v_quotes_cutoff;
        GET DIAGNOSTICS v_quotes_deleted = ROW_COUNT;

        IF to_regclass('public.audit_logs') IS NOT NULL THEN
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
                'merchant_beta_retention_maintenance',
                'merchant_intelligence',
                to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                NULL,
                jsonb_build_object(
                    'snapshots_evaluated', v_snapshots_evaluated,
                    'snapshots_kept', v_snapshots_kept,
                    'snapshots_protected', v_snapshots_protected,
                    'snapshots_planned_for_removal', v_snapshots_planned,
                    'snapshots_deleted', v_snapshots_deleted,
                    'expired_quotes_planned_for_removal', v_quotes_planned,
                    'shipping_quotes_deleted', v_quotes_deleted,
                    'executed_at', v_now
                ),
                jsonb_build_object(
                    'dry_run', false,
                    'quote_grace_hours', v_grace_hours,
                    'snapshot_max_days', v_snapshot_days,
                    'keep_latest', v_keep_latest,
                    'daily_days', v_daily_days,
                    'weekly_weeks', v_weekly_weeks,
                    'keep_formula_boundaries', v_keep_formula_boundaries
                )
            );
        END IF;
    END IF;

    RETURN jsonb_build_object(
        'dry_run', v_dry_run,
        'actor', v_clean_actor,
        'executed_at', v_now,
        'snapshots_evaluated', v_snapshots_evaluated,
        'snapshots_kept', v_snapshots_kept,
        'snapshots_protected', v_snapshots_protected,
        'snapshots_planned_for_removal', v_snapshots_planned,
        'snapshots_deleted', v_snapshots_deleted,
        'expired_quotes_planned_for_removal', v_quotes_planned,
        'shipping_quotes_deleted', v_quotes_deleted,
        'quote_grace_hours', v_grace_hours,
        'snapshot_max_days', v_snapshot_days
    );
END;
$$;

-- ==============================================================================
-- 9. UPGRADED RPC (B01): COMMIT MERCHANT READONLY SYNC RESULT (COUNTRY-AWARE)
--    Preserves 100% of Alpha.4.1 signature, guards, lock order, fencing, lease
--    checks, P02 source check, ignored preservation, and legacy NULL-country scope.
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

    -- B01: Optional ISO 3166-1 alpha-2 country validation on incoming issues
    IF EXISTS (
        SELECT 1
        FROM jsonb_array_elements(COALESCE(p_issues, '[]'::jsonb)) AS elem
        WHERE NULLIF(upper(btrim(elem->>'country')), '') IS NOT NULL
          AND upper(btrim(elem->>'country')) !~ '^[A-Z]{2}$'
    ) THEN
        RETURN jsonb_build_object(
            'committed', false,
            'reason', 'INVALID_ISSUE_COUNTRY_PAYLOAD'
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

    -- 4.2. Upsert issues (with B01 country persistence) preserving 'ignored' status & flagging severity changes
    INSERT INTO public.merchant_issues (
        produto_id,
        scope_key,
        account_id,
        reporting_context,
        country,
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
        NULLIF(upper(btrim(elem->>'country')), ''),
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
        country = EXCLUDED.country,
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

    -- 4.3. Granular issue reconciliation ONLY for observed (account_id, produto_id, scope_key, reporting_context, country)
    -- B01/F02:
    --   - Beta-aware scopes (JSON object contains 'country' key): MUST carry a valid ISO-2 country.
    --     Explicit {"country": null} or blank country is REJECTED and NEVER authorizes closing country IS NULL issues.
    --   - Alpha.4.1 legacy caller compatibility (JSON object omits 'country' key completely during dark launch / rollback):
    --     resolves ONLY mi.country IS NULL (never touches country-scoped Beta issues).
    -- Never closes ignored, global, unmapped, cross-account, cross-country, or unobserved issues.
    IF jsonb_array_length(COALESCE(p_reconciliation_scopes, '[]'::jsonb)) > 0 THEN
        WITH valid_scopes AS (
            SELECT DISTINCT
                btrim(elem->>'account_id') AS account_id,
                (elem->>'produto_id')::integer AS produto_id,
                btrim(elem->>'scope_key') AS scope_key,
                btrim(elem->>'reporting_context') AS reporting_context,
                NULLIF(upper(btrim(elem->>'country')), '') AS country,
                (NOT (elem ? 'country')) AS is_legacy_alpha_scope
            FROM jsonb_array_elements(p_reconciliation_scopes) AS elem
            WHERE NULLIF(btrim(elem->>'account_id'), '') = v_clean_account_id
              AND NULLIF(btrim(elem->>'produto_id'), '') ~ '^[0-9]+$'
              AND (elem->>'produto_id')::integer > 0
              AND NULLIF(btrim(elem->>'scope_key'), '') = (elem->>'produto_id')::text
              AND NULLIF(btrim(elem->>'reporting_context'), '') IS NOT NULL
              AND upper(btrim(elem->>'reporting_context')) <> 'GENERAL'
              AND (
                  (NOT (elem ? 'country'))
                  OR (NULLIF(upper(btrim(elem->>'country')), '') ~ '^[A-Z]{2}$')
              )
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
                    AND (
                        (vs.country IS NOT NULL AND mi.country = vs.country)
                        OR (vs.is_legacy_alpha_scope AND vs.country IS NULL AND mi.country IS NULL)
                    )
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
-- 10A. HELPER RPC 3A (F01): MONOTONIC RECALCULATION GENERATION ALLOCATOR
--      Issues a strictly monotonic PostgreSQL sequence generation BEFORE data
--      reads so concurrent recalculations are temporally ordered independent of
--      client clocks.
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.begin_merchant_intelligence_recalculation()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_raw_claims TEXT;
    v_jwt_role TEXT;
    v_pg_role TEXT;
    v_generation BIGINT;
    v_started_at TIMESTAMPTZ := clock_timestamp();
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

    v_generation := nextval('public.merchant_intelligence_recalc_seq');

    RETURN jsonb_build_object(
        'generation', v_generation,
        'started_at', v_started_at
    );
END;
$$;

-- ==============================================================================
-- 10. HELPER RPC 3 (B04 + B05 + B10 + F01 + F04): ATOMIC INTELLIGENCE RECALCULATION COMMIT
--     Serializes concurrent recalculations via advisory xact lock, enforces
--     strict monotonic generation fencing (F01) rejecting stale recalculations
--     atomically across scores, snapshots, recommendations, auto-resolutions,
--     and audit_logs, deduplicates consecutive snapshots (preserving A -> B -> A),
--     preserves ignored/acknowledged recommendations with severity escalation notes,
--     reopens resolved recommendations on recurrence, resolves stale open/ack rows
--     only for evidence-proven resolvable keys (F04), and logs an audit entry atomically.
-- ==============================================================================
DROP FUNCTION IF EXISTS public.commit_merchant_intelligence_recalculation(TEXT, TIMESTAMPTZ, JSONB, JSONB, JSONB, BIGINT[]);

CREATE OR REPLACE FUNCTION public.commit_merchant_intelligence_recalculation(
    p_actor TEXT,
    p_calculated_at TIMESTAMPTZ,
    p_scores JSONB,
    p_snapshots JSONB,
    p_recommendations JSONB,
    p_reconciled_product_ids BIGINT[] DEFAULT ARRAY[]::BIGINT[],
    p_recalc_generation BIGINT DEFAULT NULL,
    p_resolvable_stable_keys TEXT[] DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_raw_claims TEXT;
    v_jwt_role TEXT;
    v_pg_role TEXT;
    v_clean_actor TEXT := LEFT(COALESCE(NULLIF(btrim(p_actor), ''), ''), 120);
    v_server_now TIMESTAMPTZ := clock_timestamp();
    v_calculated_at TIMESTAMPTZ := COALESCE(p_calculated_at, v_server_now);
    v_current_max_gen BIGINT := 0;
    v_generation BIGINT;
    v_elem JSONB;
    v_pid BIGINT;
    v_candidate_hash TEXT;
    v_latest_hash TEXT;
    v_stable_key TEXT;
    v_incoming_keys TEXT[] := ARRAY[]::TEXT[];
    v_scores_upserted INTEGER := 0;
    v_snapshots_created INTEGER := 0;
    v_snapshots_deduplicated INTEGER := 0;
    v_recommendations_upserted INTEGER := 0;
    v_recommendations_resolved INTEGER := 0;
    v_row_count INTEGER := 0;
BEGIN
    -- Strict service_role-only guard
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

    -- Input validation
    IF v_clean_actor = '' THEN
        RAISE EXCEPTION 'Parâmetro p_actor obrigatório em commit_merchant_intelligence_recalculation.'
            USING ERRCODE = '22023';
    END IF;

    IF p_recalc_generation IS NOT NULL AND p_recalc_generation <= 0 THEN
        RAISE EXCEPTION 'Parâmetro p_recalc_generation deve ser positivo em commit_merchant_intelligence_recalculation.'
            USING ERRCODE = '22023';
    END IF;

    IF p_scores IS NULL OR jsonb_typeof(p_scores) <> 'array'
       OR p_snapshots IS NULL OR jsonb_typeof(p_snapshots) <> 'array'
       OR p_recommendations IS NULL OR jsonb_typeof(p_recommendations) <> 'array' THEN
        RAISE EXCEPTION 'Payloads p_scores, p_snapshots e p_recommendations devem ser arrays JSONB.'
            USING ERRCODE = '22023';
    END IF;

    IF jsonb_array_length(p_scores) > 2000
       OR jsonb_array_length(p_snapshots) > 2000
       OR jsonb_array_length(p_recommendations) > 2000 THEN
        RAISE EXCEPTION 'Limite máximo de 2000 elementos por array excedido em commit_merchant_intelligence_recalculation.'
            USING ERRCODE = '22023';
    END IF;

    -- Serialize concurrent recalculations atomically
    PERFORM pg_advisory_xact_lock(hashtext('merchant_3_beta:recalculate'));

    -- F01: Authoritative monotonic generation fencing (independent of client clock)
    SELECT GREATEST(
        COALESCE((SELECT MAX(recalc_generation) FROM public.product_health_scores), 0),
        COALESCE((SELECT MAX(recalc_generation) FROM public.product_health_score_snapshots), 0),
        COALESCE((SELECT MAX(recalc_generation) FROM public.optimization_suggestions), 0)
    )
    INTO v_current_max_gen;

    IF p_recalc_generation IS NOT NULL THEN
        IF p_recalc_generation <= v_current_max_gen THEN
            -- Atomic full rejection: zero writes to scores, snapshots, recommendations, resolutions, or audit_logs
            RETURN jsonb_build_object(
                'committed', false,
                'rejected', true,
                'reason', 'STALE_RECALCULATION_GENERATION',
                'requested_generation', p_recalc_generation,
                'current_generation', v_current_max_gen,
                'recalc_generation', v_current_max_gen,
                'scores_upserted', 0,
                'snapshots_created', 0,
                'snapshots_deduplicated', 0,
                'recommendations_upserted', 0,
                'recommendations_resolved', 0,
                'calculated_at', v_server_now
            );
        END IF;
        v_generation := p_recalc_generation;
    ELSE
        v_generation := GREATEST(v_current_max_gen + 1, nextval('public.merchant_intelligence_recalc_seq'));
    END IF;

    -- 1. Upsert product_health_scores (generation-fenced; any invalid element/FK/constraint rolls back entire tx)
    FOR v_elem IN SELECT value FROM jsonb_array_elements(p_scores)
    LOOP
        IF jsonb_typeof(v_elem) <> 'object' THEN
            RAISE EXCEPTION 'Elemento inválido em p_scores: objeto JSON esperado.'
                USING ERRCODE = '22023';
        END IF;

        INSERT INTO public.product_health_scores (
            produto_id,
            technical_formula_version,
            technical_score,
            technical_status,
            technical_coverage,
            confidence_formula_version,
            confidence_score,
            confidence_status,
            provisional_technical,
            provisional_reason,
            commercial_formula_version,
            commercial_score,
            commercial_status,
            commercial_reason,
            dimensions,
            confidence_components,
            commercial_metrics,
            evidence,
            loss_reasons,
            unknown_fields,
            not_applicable_criteria,
            recalc_generation,
            calculated_at,
            updated_at
        )
        VALUES (
            (v_elem->>'produto_id')::bigint,
            NULLIF(btrim(v_elem->>'technical_formula_version'), ''),
            CASE WHEN NULLIF(btrim(v_elem->>'technical_score'), '') IS NULL THEN NULL ELSE (v_elem->>'technical_score')::numeric(5,2) END,
            NULLIF(btrim(v_elem->>'technical_status'), ''),
            COALESCE(NULLIF(btrim(v_elem->>'technical_coverage'), '')::numeric(5,4), 0),
            NULLIF(btrim(v_elem->>'confidence_formula_version'), ''),
            CASE WHEN NULLIF(btrim(v_elem->>'confidence_score'), '') IS NULL THEN NULL ELSE (v_elem->>'confidence_score')::numeric(5,2) END,
            NULLIF(btrim(v_elem->>'confidence_status'), ''),
            COALESCE((v_elem->>'provisional_technical')::boolean, false),
            NULLIF(v_elem->>'provisional_reason', ''),
            NULLIF(btrim(v_elem->>'commercial_formula_version'), ''),
            CASE WHEN NULLIF(btrim(v_elem->>'commercial_score'), '') IS NULL THEN NULL ELSE (v_elem->>'commercial_score')::numeric(5,2) END,
            NULLIF(btrim(v_elem->>'commercial_status'), ''),
            NULLIF(v_elem->>'commercial_reason', ''),
            COALESCE(v_elem->'dimensions', '[]'::jsonb),
            COALESCE(v_elem->'confidence_components', '[]'::jsonb),
            COALESCE(v_elem->'commercial_metrics', '{}'::jsonb),
            COALESCE(v_elem->'evidence', '[]'::jsonb),
            COALESCE(v_elem->'loss_reasons', '[]'::jsonb),
            COALESCE(v_elem->'unknown_fields', '[]'::jsonb),
            COALESCE(v_elem->'not_applicable_criteria', '[]'::jsonb),
            v_generation,
            COALESCE(NULLIF(btrim(v_elem->>'calculated_at'), '')::timestamptz, v_calculated_at),
            v_server_now
        )
        ON CONFLICT (produto_id) DO UPDATE
        SET
            technical_formula_version = EXCLUDED.technical_formula_version,
            technical_score = EXCLUDED.technical_score,
            technical_status = EXCLUDED.technical_status,
            technical_coverage = EXCLUDED.technical_coverage,
            confidence_formula_version = EXCLUDED.confidence_formula_version,
            confidence_score = EXCLUDED.confidence_score,
            confidence_status = EXCLUDED.confidence_status,
            provisional_technical = EXCLUDED.provisional_technical,
            provisional_reason = EXCLUDED.provisional_reason,
            commercial_formula_version = EXCLUDED.commercial_formula_version,
            commercial_score = EXCLUDED.commercial_score,
            commercial_status = EXCLUDED.commercial_status,
            commercial_reason = EXCLUDED.commercial_reason,
            dimensions = EXCLUDED.dimensions,
            confidence_components = EXCLUDED.confidence_components,
            commercial_metrics = EXCLUDED.commercial_metrics,
            evidence = EXCLUDED.evidence,
            loss_reasons = EXCLUDED.loss_reasons,
            unknown_fields = EXCLUDED.unknown_fields,
            not_applicable_criteria = EXCLUDED.not_applicable_criteria,
            recalc_generation = EXCLUDED.recalc_generation,
            calculated_at = EXCLUDED.calculated_at,
            updated_at = v_server_now
        WHERE public.product_health_scores.recalc_generation < EXCLUDED.recalc_generation;

        GET DIAGNOSTICS v_row_count = ROW_COUNT;
        v_scores_upserted := v_scores_upserted + v_row_count;
    END LOOP;

    -- 2. Atomic snapshot deduplication (B10 + F01): ordered by recalc_generation DESC, captured_at DESC, id DESC
    --    Prevents concurrent duplicates while preserving legitimate A -> B -> A history transitions.
    FOR v_elem IN SELECT value FROM jsonb_array_elements(p_snapshots)
    LOOP
        IF jsonb_typeof(v_elem) <> 'object' THEN
            RAISE EXCEPTION 'Elemento inválido em p_snapshots: objeto JSON esperado.'
                USING ERRCODE = '22023';
        END IF;

        v_pid := (v_elem->>'produto_id')::bigint;
        v_candidate_hash := NULLIF(btrim(v_elem->>'content_hash'), '');

        IF v_pid IS NULL OR v_candidate_hash IS NULL THEN
            RAISE EXCEPTION 'Snapshot inválido: produto_id e content_hash são obrigatórios.'
                USING ERRCODE = '22023';
        END IF;

        v_latest_hash := NULL;
        SELECT s.content_hash
        INTO v_latest_hash
        FROM public.product_health_score_snapshots AS s
        WHERE s.produto_id = v_pid
        ORDER BY s.recalc_generation DESC, s.captured_at DESC, s.id DESC
        LIMIT 1;

        IF v_latest_hash IS DISTINCT FROM v_candidate_hash THEN
            INSERT INTO public.product_health_score_snapshots (
                produto_id,
                captured_at,
                content_hash,
                technical_formula_version,
                technical_score,
                technical_status,
                confidence_formula_version,
                confidence_score,
                confidence_status,
                commercial_formula_version,
                commercial_score,
                recommendation_keys,
                payload,
                recalc_generation
            )
            VALUES (
                v_pid,
                COALESCE(NULLIF(btrim(v_elem->>'captured_at'), '')::timestamptz, v_calculated_at),
                v_candidate_hash,
                NULLIF(btrim(v_elem->>'technical_formula_version'), ''),
                CASE WHEN NULLIF(btrim(v_elem->>'technical_score'), '') IS NULL THEN NULL ELSE (v_elem->>'technical_score')::numeric(5,2) END,
                NULLIF(btrim(v_elem->>'technical_status'), ''),
                NULLIF(btrim(v_elem->>'confidence_formula_version'), ''),
                CASE WHEN NULLIF(btrim(v_elem->>'confidence_score'), '') IS NULL THEN NULL ELSE (v_elem->>'confidence_score')::numeric(5,2) END,
                NULLIF(btrim(v_elem->>'confidence_status'), ''),
                NULLIF(btrim(v_elem->>'commercial_formula_version'), ''),
                CASE WHEN NULLIF(btrim(v_elem->>'commercial_score'), '') IS NULL THEN NULL ELSE (v_elem->>'commercial_score')::numeric(5,2) END,
                COALESCE(v_elem->'recommendation_keys', '[]'::jsonb),
                COALESCE(v_elem->'payload', '{}'::jsonb),
                v_generation
            );
            v_snapshots_created := v_snapshots_created + 1;
        ELSE
            v_snapshots_deduplicated := v_snapshots_deduplicated + 1;
        END IF;
    END LOOP;

    -- 3. Concurrency-safe, generation-fenced recommendation upsert (B05 + F01)
    FOR v_elem IN SELECT value FROM jsonb_array_elements(p_recommendations)
    LOOP
        IF jsonb_typeof(v_elem) <> 'object' THEN
            RAISE EXCEPTION 'Elemento inválido em p_recommendations: objeto JSON esperado.'
                USING ERRCODE = '22023';
        END IF;

        v_stable_key := NULLIF(btrim(v_elem->>'stable_key'), '');
        IF v_stable_key IS NULL THEN
            RAISE EXCEPTION 'Recomendação inválida: stable_key obrigatório.'
                USING ERRCODE = '22023';
        END IF;

        v_incoming_keys := array_append(v_incoming_keys, v_stable_key);

        INSERT INTO public.optimization_suggestions (
            stable_key,
            rule_id,
            produto_id,
            category,
            severity,
            priority,
            state,
            source,
            evidence,
            explanation,
            qualitative_impact,
            effort,
            first_detected_at,
            recalc_generation,
            updated_at
        )
        VALUES (
            v_stable_key,
            NULLIF(btrim(v_elem->>'rule_id'), ''),
            (v_elem->>'produto_id')::bigint,
            NULLIF(btrim(v_elem->>'category'), ''),
            NULLIF(btrim(v_elem->>'severity'), ''),
            COALESCE((v_elem->>'priority')::integer, 0),
            'open',
            NULLIF(btrim(v_elem->>'source'), ''),
            COALESCE(v_elem->'evidence', '[]'::jsonb),
            NULLIF(v_elem->>'explanation', ''),
            NULLIF(v_elem->>'qualitative_impact', ''),
            COALESCE(NULLIF(btrim(v_elem->>'effort'), ''), 'unknown'),
            COALESCE(NULLIF(btrim(v_elem->>'first_detected_at'), '')::timestamptz, v_calculated_at),
            v_generation,
            v_server_now
        )
        ON CONFLICT (stable_key) DO UPDATE
        SET
            rule_id = EXCLUDED.rule_id,
            produto_id = EXCLUDED.produto_id,
            category = EXCLUDED.category,
            source = EXCLUDED.source,
            severity = EXCLUDED.severity,
            priority = EXCLUDED.priority,
            evidence = EXCLUDED.evidence,
            explanation = EXCLUDED.explanation,
            qualitative_impact = EXCLUDED.qualitative_impact,
            effort = EXCLUDED.effort,
            recalc_generation = EXCLUDED.recalc_generation,
            state = CASE
                WHEN public.optimization_suggestions.state IN ('ignored', 'acknowledged')
                THEN public.optimization_suggestions.state
                ELSE 'open'
            END,
            resolved_at = CASE
                WHEN public.optimization_suggestions.state = 'resolved' THEN NULL
                ELSE public.optimization_suggestions.resolved_at
            END,
            reopen_count = CASE
                WHEN public.optimization_suggestions.state = 'resolved'
                THEN COALESCE(public.optimization_suggestions.reopen_count, 0) + 1
                ELSE public.optimization_suggestions.reopen_count
            END,
            note = CASE
                WHEN public.optimization_suggestions.state = 'ignored'
                 AND (
                     CASE EXCLUDED.severity
                         WHEN 'critical' THEN 5
                         WHEN 'high' THEN 4
                         WHEN 'medium' THEN 3
                         WHEN 'low' THEN 2
                         WHEN 'info' THEN 1
                         ELSE 0
                     END
                     >
                     CASE COALESCE(public.optimization_suggestions.ignored_at_severity, public.optimization_suggestions.severity)
                         WHEN 'critical' THEN 5
                         WHEN 'high' THEN 4
                         WHEN 'medium' THEN 3
                         WHEN 'low' THEN 2
                         WHEN 'info' THEN 1
                         ELSE 0
                     END
                 )
                THEN 'Severidade escalou após decisão de ignorar (' || COALESCE(public.optimization_suggestions.ignored_at_severity, public.optimization_suggestions.severity) || ' -> ' || EXCLUDED.severity || ').'
                WHEN public.optimization_suggestions.state = 'resolved'
                THEN 'Reaberta automaticamente: achado voltou a ocorrer.'
                ELSE public.optimization_suggestions.note
            END,
            updated_at = v_server_now
        WHERE public.optimization_suggestions.recalc_generation < EXCLUDED.recalc_generation;

        GET DIAGNOSTICS v_row_count = ROW_COUNT;
        v_recommendations_upserted := v_recommendations_upserted + v_row_count;
    END LOOP;

    -- 4. Resolve stale open/acknowledged recommendations ONLY for evidence-proven keys (F04)
    --    Never touches ignored rows or rows from a newer generation.
    IF p_resolvable_stable_keys IS NOT NULL THEN
        IF COALESCE(array_length(p_resolvable_stable_keys, 1), 0) > 0 THEN
            UPDATE public.optimization_suggestions AS os
            SET
                state = 'resolved',
                resolved_at = v_server_now,
                recalc_generation = v_generation,
                updated_at = v_server_now
            WHERE os.stable_key = ANY(p_resolvable_stable_keys)
              AND os.state IN ('open', 'acknowledged')
              AND os.recalc_generation < v_generation
              AND NOT (os.stable_key = ANY(v_incoming_keys));

            GET DIAGNOSTICS v_recommendations_resolved = ROW_COUNT;
        END IF;
    ELSIF COALESCE(array_length(p_reconciled_product_ids, 1), 0) > 0 THEN
        UPDATE public.optimization_suggestions AS os
        SET
            state = 'resolved',
            resolved_at = v_server_now,
            recalc_generation = v_generation,
            updated_at = v_server_now
        WHERE os.produto_id = ANY(p_reconciled_product_ids)
          AND os.state IN ('open', 'acknowledged')
          AND os.recalc_generation < v_generation
          AND NOT (os.stable_key = ANY(v_incoming_keys));

        GET DIAGNOSTICS v_recommendations_resolved = ROW_COUNT;
    END IF;

    -- 5. Audit log entry (only written on committed generation)
    IF to_regclass('public.audit_logs') IS NOT NULL THEN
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
            'merchant_beta_recalculate',
            'merchant_intelligence',
            to_char(v_server_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
            NULL,
            jsonb_build_object(
                'recalc_generation', v_generation,
                'scores_upserted', v_scores_upserted,
                'snapshots_created', v_snapshots_created,
                'snapshots_deduplicated', v_snapshots_deduplicated,
                'recommendations_upserted', v_recommendations_upserted,
                'recommendations_resolved', v_recommendations_resolved,
                'calculated_at', v_server_now
            ),
            jsonb_build_object(
                'reconciled_product_count', COALESCE(array_length(p_reconciled_product_ids, 1), 0),
                'resolvable_keys_count', CASE WHEN p_resolvable_stable_keys IS NOT NULL THEN COALESCE(array_length(p_resolvable_stable_keys, 1), 0) ELSE NULL END,
                'resolution_mode', CASE WHEN p_resolvable_stable_keys IS NOT NULL THEN 'per_recommendation_evidence' ELSE 'product_ids_legacy' END
            )
        );
    END IF;

    RETURN jsonb_build_object(
        'committed', true,
        'rejected', false,
        'recalc_generation', v_generation,
        'scores_upserted', v_scores_upserted,
        'snapshots_created', v_snapshots_created,
        'snapshots_deduplicated', v_snapshots_deduplicated,
        'recommendations_upserted', v_recommendations_upserted,
        'recommendations_resolved', v_recommendations_resolved,
        'calculated_at', v_server_now
    );
END;
$$;

-- ==============================================================================
-- 11. STRICT RPC ACLs (SERVICE_ROLE ONLY) & COMMENTS
-- ==============================================================================
REVOKE ALL ON FUNCTION public.admin_transition_optimization_suggestion(TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_transition_optimization_suggestion(TEXT, TEXT, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.cleanup_merchant_3_beta_retention(INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_merchant_3_beta_retention(INTEGER, INTEGER) TO service_role;

REVOKE ALL ON FUNCTION public.run_merchant_3_beta_retention_maintenance(TEXT, BOOLEAN, INTEGER, INTEGER, INTEGER, INTEGER, INTEGER, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.run_merchant_3_beta_retention_maintenance(TEXT, BOOLEAN, INTEGER, INTEGER, INTEGER, INTEGER, INTEGER, BOOLEAN) TO service_role;

REVOKE ALL ON FUNCTION public.begin_merchant_intelligence_recalculation() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.begin_merchant_intelligence_recalculation() TO service_role;

REVOKE ALL ON FUNCTION public.commit_merchant_readonly_sync_result(UUID, TEXT, BIGINT, TEXT, JSONB, JSONB, JSONB, JSONB, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commit_merchant_readonly_sync_result(UUID, TEXT, BIGINT, TEXT, JSONB, JSONB, JSONB, JSONB, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.commit_merchant_intelligence_recalculation(TEXT, TIMESTAMPTZ, JSONB, JSONB, JSONB, BIGINT[], BIGINT, TEXT[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commit_merchant_intelligence_recalculation(TEXT, TIMESTAMPTZ, JSONB, JSONB, JSONB, BIGINT[], BIGINT, TEXT[]) TO service_role;

COMMENT ON TABLE public.product_health_scores IS '[Merchant 3.0 Beta] Three-axis catalog intelligence health score per product (technical, confidence, commercial)';
COMMENT ON TABLE public.product_health_score_snapshots IS '[Merchant 3.0 Beta] Historical product health score snapshots keyed by produto_id and content_hash';
COMMENT ON TABLE public.shipping_quotes IS '[Merchant 3.0 Beta] PII-free shipping quote cache keyed by canonical/hashed cache_key';
COMMENT ON TABLE public.optimization_suggestions IS '[Merchant 3.0 Beta] Prioritized catalog optimization suggestions with audited lifecycle transitions';
COMMENT ON COLUMN public.merchant_issues.country IS '[Merchant 3.0 Beta A01] Optional ISO 3166-1 alpha-2 country code for regional Merchant Center issues';

NOTIFY pgrst, 'reload schema';

COMMIT;
