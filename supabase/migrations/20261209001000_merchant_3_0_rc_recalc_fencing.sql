BEGIN;

CREATE TABLE public.merchant_rc_recalc_state (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    allocated_generation bigint NOT NULL CHECK (allocated_generation >= 0),
    committed_generation bigint NOT NULL CHECK (committed_generation BETWEEN 0 AND allocated_generation),
    evidence_revision bigint NOT NULL DEFAULT 0 CHECK (evidence_revision >= 0)
);
ALTER TABLE public.merchant_rc_recalc_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.merchant_rc_recalc_state FROM PUBLIC, anon, authenticated, service_role;

-- Initialize under the Beta fence, including successful commits against an empty catalog.
SELECT pg_advisory_xact_lock(hashtext('merchant_3_beta:recalculate'));
WITH baseline AS (
    SELECT GREATEST(
        (SELECT max(recalc_generation) FROM public.product_health_scores),
        (SELECT max(recalc_generation) FROM public.product_health_score_snapshots),
        (SELECT max(recalc_generation) FROM public.optimization_suggestions),
        (SELECT max((after_state->>'recalc_generation')::bigint) FROM public.audit_logs
         WHERE action = 'merchant_beta_recalculate'
           AND after_state->>'recalc_generation' ~ '^[0-9]{1,18}$'),
        0
    ) AS generation
)
INSERT INTO public.merchant_rc_recalc_state (allocated_generation, committed_generation)
SELECT greatest(baseline.generation, seq.last_value), baseline.generation
FROM baseline CROSS JOIN public.merchant_intelligence_recalc_seq AS seq;

CREATE FUNCTION public.merchant_rc_bump_evidence_revision()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    UPDATE public.merchant_rc_recalc_state SET evidence_revision = evidence_revision + 1 WHERE singleton;
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.merchant_rc_bump_evidence_revision() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER merchant_rc_catalog_revision AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON public.produtos
FOR EACH STATEMENT EXECUTE FUNCTION public.merchant_rc_bump_evidence_revision();
CREATE TRIGGER merchant_rc_categories_revision AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON public.categorias
FOR EACH STATEMENT EXECUTE FUNCTION public.merchant_rc_bump_evidence_revision();
CREATE TRIGGER merchant_rc_shipping_revision AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON public.shipping_policies
FOR EACH STATEMENT EXECUTE FUNCTION public.merchant_rc_bump_evidence_revision();
CREATE TRIGGER merchant_rc_status_revision AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON public.merchant_product_status
FOR EACH STATEMENT EXECUTE FUNCTION public.merchant_rc_bump_evidence_revision();
CREATE TRIGGER merchant_rc_issues_revision AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON public.merchant_issues
FOR EACH STATEMENT EXECUTE FUNCTION public.merchant_rc_bump_evidence_revision();
CREATE TRIGGER merchant_rc_integration_revision AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON public.merchant_integrations
FOR EACH STATEMENT EXECUTE FUNCTION public.merchant_rc_bump_evidence_revision();
CREATE TRIGGER merchant_rc_sync_revision AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON public.merchant_sync_jobs
FOR EACH STATEMENT EXECUTE FUNCTION public.merchant_rc_bump_evidence_revision();
CREATE TRIGGER merchant_rc_metrics_revision AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON public.merchant_rc_metric_days
FOR EACH STATEMENT EXECUTE FUNCTION public.merchant_rc_bump_evidence_revision();
CREATE TRIGGER merchant_rc_identity_revision AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON public.merchant_rc_product_identities
FOR EACH STATEMENT EXECUTE FUNCTION public.merchant_rc_bump_evidence_revision();

CREATE FUNCTION public.read_merchant_rc_recalc_evidence()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
    SELECT jsonb_build_object(
        'revision', st.evidence_revision,
        'products', (SELECT coalesce(jsonb_agg(to_jsonb(p) || jsonb_build_object(
            'categorias', CASE WHEN c.id IS NULL THEN NULL ELSE jsonb_build_object('nome', c.nome) END
        ) ORDER BY p.id), '[]'::jsonb) FROM public.produtos p LEFT JOIN public.categorias c ON p.categoria_id = c.id),
        'policies', (SELECT coalesce(jsonb_agg(to_jsonb(p) ORDER BY p.shipping_label), '[]'::jsonb)
                     FROM public.shipping_policies p),
        'statuses', (SELECT coalesce(jsonb_agg(jsonb_build_object(
            'produto_id', s.produto_id, 'google_offer_id', s.google_offer_id, 'approval_status', s.approval_status,
            'destination_statuses', s.destination_statuses, 'item_issues_count', s.item_issues_count,
            'last_google_sync_at', s.last_google_sync_at
        )), '[]'::jsonb) FROM public.merchant_product_status s),
        'issues', (SELECT coalesce(jsonb_agg(jsonb_build_object(
            'id', i.id, 'produto_id', i.produto_id, 'reporting_context', i.reporting_context, 'country', i.country,
            'code', i.code, 'severity', i.severity, 'attribute', i.attribute, 'title', i.title, 'detail', i.detail,
            'status', i.status
        )), '[]'::jsonb) FROM public.merchant_issues i),
        'integration', (SELECT to_jsonb(i) - 'config' FROM public.merchant_integrations i WHERE provider = 'google_merchant'),
        'latestSyncJob', (SELECT jsonb_build_object(
            'id', id, 'status', status, 'finished_at', finished_at, 'result_summary', result_summary
        ) FROM public.merchant_sync_jobs
          WHERE provider = 'google_merchant' AND job_type = 'readonly_pull' AND status IN ('succeeded', 'partial')
          ORDER BY finished_at DESC, id DESC LIMIT 1),
        'suggestions', (SELECT coalesce(jsonb_agg(to_jsonb(s)), '[]'::jsonb) FROM public.optimization_suggestions s)
    )
    FROM public.merchant_rc_recalc_state st WHERE singleton;
$$;

-- Preserve the historical calculation and its administrative decision logic.
ALTER FUNCTION public.begin_merchant_intelligence_recalculation() RENAME TO merchant_beta_begin_recalc_internal;
ALTER FUNCTION public.commit_merchant_intelligence_recalculation(text, timestamptz, jsonb, jsonb, jsonb, bigint[], bigint, text[])
    RENAME TO merchant_beta_commit_recalc_internal;
REVOKE ALL ON FUNCTION public.merchant_beta_begin_recalc_internal() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.merchant_beta_commit_recalc_internal(text, timestamptz, jsonb, jsonb, jsonb, bigint[], bigint, text[])
    FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.begin_merchant_intelligence_recalculation()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_generation bigint;
BEGIN
    IF current_setting('role', true) NOT IN ('none', 'service_role', 'postgres', 'supabase_admin') THEN
        RAISE EXCEPTION 'ROLE_REQUIRED' USING ERRCODE = '42501';
    END IF;

    UPDATE public.merchant_rc_recalc_state
    SET allocated_generation = allocated_generation + 1
    WHERE singleton RETURNING allocated_generation INTO STRICT v_generation;
    RETURN jsonb_build_object('generation', v_generation, 'started_at', clock_timestamp());
END;
$$;

CREATE FUNCTION public.merchant_rc_commit_recalc_internal(
    p_actor text, p_calculated_at timestamptz, p_scores jsonb, p_snapshots jsonb, p_recommendations jsonb,
    p_reconciled_product_ids bigint[], p_recalc_generation bigint, p_resolvable_stable_keys text[], p_evidence_revision bigint
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_state public.merchant_rc_recalc_state%ROWTYPE;
    v_generation bigint;
    v_result jsonb;
    v_reason text;
BEGIN
    IF p_recalc_generation IS NOT NULL AND p_recalc_generation <= 0 THEN
        RAISE EXCEPTION 'INVALID_GENERATION' USING ERRCODE = '22023';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtext('merchant_3_beta:recalculate'));
    SELECT * INTO STRICT v_state FROM public.merchant_rc_recalc_state WHERE singleton FOR UPDATE;
    v_generation := coalesce(p_recalc_generation, v_state.allocated_generation + 1);

    IF v_generation <= v_state.committed_generation THEN
        v_reason := 'STALE_RECALCULATION_GENERATION';
    ELSIF p_evidence_revision IS NOT NULL AND p_evidence_revision <> v_state.evidence_revision THEN
        v_reason := 'RECALCULATION_EVIDENCE_CHANGED';
    END IF;
    IF v_reason IS NOT NULL THEN
        RETURN jsonb_build_object(
            'committed', false, 'rejected', true, 'reason', v_reason, 'requested_generation', v_generation,
            'current_generation', v_state.committed_generation, 'recalc_generation', v_state.committed_generation,
            'scores_upserted', 0, 'snapshots_created', 0, 'snapshots_deduplicated', 0,
            'recommendations_upserted', 0, 'recommendations_resolved', 0, 'calculated_at', clock_timestamp()
        );
    END IF;

    v_result := public.merchant_beta_commit_recalc_internal(
        p_actor, p_calculated_at, p_scores, p_snapshots, p_recommendations,
        p_reconciled_product_ids, v_generation, p_resolvable_stable_keys
    );
    IF v_result->>'committed' = 'true' THEN
        UPDATE public.merchant_rc_recalc_state
        SET allocated_generation = greatest(allocated_generation, v_generation), committed_generation = v_generation
        WHERE singleton;
    END IF;
    RETURN v_result;
END;
$$;

CREATE FUNCTION public.commit_merchant_intelligence_recalculation(
    p_actor text, p_calculated_at timestamptz, p_scores jsonb, p_snapshots jsonb, p_recommendations jsonb,
    p_reconciled_product_ids bigint[] DEFAULT ARRAY[]::bigint[], p_recalc_generation bigint DEFAULT NULL,
    p_resolvable_stable_keys text[] DEFAULT NULL
) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
    SELECT public.merchant_rc_commit_recalc_internal(
        p_actor, p_calculated_at, p_scores, p_snapshots, p_recommendations,
        p_reconciled_product_ids, p_recalc_generation, p_resolvable_stable_keys, NULL
    );
$$;

CREATE FUNCTION public.commit_merchant_rc_recalculation(
    p_actor text, p_calculated_at timestamptz, p_scores jsonb, p_snapshots jsonb, p_recommendations jsonb,
    p_reconciled_product_ids bigint[], p_recalc_generation bigint, p_resolvable_stable_keys text[], p_evidence_revision bigint
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    IF p_evidence_revision IS NULL OR p_evidence_revision < 0 OR p_recalc_generation IS NULL THEN
        RAISE EXCEPTION 'MISSING_EVIDENCE_REVISION' USING ERRCODE = '22023';
    END IF;
    RETURN public.merchant_rc_commit_recalc_internal(
        p_actor, p_calculated_at, p_scores, p_snapshots, p_recommendations,
        p_reconciled_product_ids, p_recalc_generation, p_resolvable_stable_keys, p_evidence_revision
    );
END;
$$;

REVOKE ALL ON FUNCTION public.merchant_rc_commit_recalc_internal(text, timestamptz, jsonb, jsonb, jsonb, bigint[], bigint, text[], bigint)
    FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.read_merchant_rc_recalc_evidence(), public.begin_merchant_intelligence_recalculation(),
    public.commit_merchant_intelligence_recalculation(text, timestamptz, jsonb, jsonb, jsonb, bigint[], bigint, text[]),
    public.commit_merchant_rc_recalculation(text, timestamptz, jsonb, jsonb, jsonb, bigint[], bigint, text[], bigint)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.read_merchant_rc_recalc_evidence(), public.begin_merchant_intelligence_recalculation(),
    public.commit_merchant_intelligence_recalculation(text, timestamptz, jsonb, jsonb, jsonb, bigint[], bigint, text[]),
    public.commit_merchant_rc_recalculation(text, timestamptz, jsonb, jsonb, jsonb, bigint[], bigint, text[], bigint)
    TO service_role;

COMMIT;
