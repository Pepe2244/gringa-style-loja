BEGIN;

ALTER TABLE public.merchant_rc_metric_rows
    ADD COLUMN dimension_search text GENERATED ALWAYS AS (dimensions::text) STORED;

CREATE TABLE public.merchant_rc_operational_alerts (
    alert_key text PRIMARY KEY,
    kind text NOT NULL,
    severity text NOT NULL CHECK (severity IN ('high', 'medium', 'low')),
    evidence jsonb NOT NULL CHECK (jsonb_typeof(evidence) = 'object'),
    first_seen_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    last_seen_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    resolved_at timestamptz
);

ALTER TABLE public.merchant_rc_operational_alerts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.merchant_rc_operational_alerts FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.merchant_rc_operational_alerts TO service_role;

CREATE FUNCTION public.evaluate_merchant_rc_alerts(p_dry_run boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    v_findings jsonb;
BEGIN
    IF current_setting('role') <> 'service_role' THEN RAISE insufficient_privilege; END IF;
    IF p_dry_run IS NULL THEN RAISE invalid_parameter_value; END IF;
    IF NOT pg_try_advisory_xact_lock(71230, 1) THEN RETURN jsonb_build_object('state', 'busy'); END IF;
    WITH recent_jobs AS (
        SELECT stream_id, state, reported_rows, calls,
               row_number() OVER (PARTITION BY stream_id ORDER BY fence DESC) AS rank
        FROM public.merchant_rc_metric_jobs
        WHERE finished_at >= now() - interval '14 days'
    ), findings AS (
        SELECT 'failures:' || stream_id AS alert_key, 'collection_failures' AS kind, 'high' AS severity,
            jsonb_build_object('streamId', stream_id, 'attempts', count(*)) AS evidence
        FROM recent_jobs WHERE rank <= 3 AND state IN ('failed', 'expired', 'no_access')
        GROUP BY stream_id HAVING count(*) >= 3
        UNION ALL
        SELECT 'stale:' || id, 'stale_source', 'medium',
            jsonb_build_object('streamId', id, 'source', source, 'dataset', dataset, 'lastComplete', last_complete_at)
        FROM public.merchant_rc_metric_streams WHERE last_attempt_at IS NOT NULL
            AND coalesce(last_complete_at, last_attempt_at) < now() - interval '4 days'
        UNION ALL
        SELECT 'decline:' || s.id, 'performance_decline', 'high',
            jsonb_build_object('streamId', s.id, 'currentImpressions', traffic.current_impressions,
                               'priorImpressions', traffic.prior_impressions)
        FROM public.merchant_rc_metric_streams s
        CROSS JOIN LATERAL (
            SELECT sum((r.metrics->>'impressions')::numeric) FILTER (WHERE r.date > current_date - 10) AS current_impressions,
                   sum((r.metrics->>'impressions')::numeric) FILTER (WHERE r.date <= current_date - 10) AS prior_impressions,
                   count(DISTINCT r.date) AS observed_days
            FROM public.merchant_rc_metric_rows r
            WHERE r.stream_id = s.id AND r.date BETWEEN current_date - 16 AND current_date - 3
              AND jsonb_typeof(r.metrics->'impressions') = 'number'
              AND (s.source = 'search_console' OR r.dimensions @> '{"marketingMethod":"ORGANIC","storeType":"ONLINE_STORE","customerCountryCode":"BR"}')
        ) traffic
        WHERE s.dataset = 'daily' AND s.source IN ('merchant_reports', 'search_console')
          AND s.last_complete_at >= now() - interval '4 days' AND traffic.observed_days = 14
          AND traffic.prior_impressions >= 500 AND traffic.current_impressions <= traffic.prior_impressions * 0.6
        UNION ALL
        SELECT 'coverage:' || stream_id, 'partial_coverage', 'medium', jsonb_build_object('streamId', stream_id)
        FROM recent_jobs WHERE rank = 1 AND state = 'partial'
        UNION ALL
        SELECT 'budget:' || stream_id, 'call_budget', 'medium', jsonb_build_object('streamId', stream_id, 'calls', calls)
        FROM recent_jobs WHERE rank = 1 AND calls >= 33
        UNION ALL
        SELECT 'disapproved:' || produto_id, 'google_disapproval', 'high', jsonb_build_object('productId', produto_id)
        FROM public.merchant_product_status WHERE approval_status = 'disapproved'
            AND last_google_sync_at >= now() - interval '4 days' GROUP BY produto_id
        UNION ALL
        SELECT 'catalog:' || produto_id, 'catalog_divergence', 'medium', jsonb_build_object('productId', produto_id)
        FROM public.merchant_issues WHERE status = 'open' AND source IN ('local_audit', 'commerce_readiness')
            AND produto_id IS NOT NULL AND last_seen_at >= now() - interval '4 days'
        GROUP BY produto_id
        UNION ALL
        SELECT 'conversions:pending', 'stalled_conversion', 'high', jsonb_build_object('count', count(*))
        FROM public.merchant_conversion_outbox
        WHERE cancelled_at IS NULL AND status IN ('pending', 'failure', 'unknown', 'dead_letter')
          AND confirmed_at < now() - interval '1 day' HAVING count(*) > 0
        UNION ALL
        SELECT 'logistics:' || produto_id, 'logistics_gaps', 'medium', jsonb_build_object('productId', produto_id)
        FROM public.optimization_suggestions
        WHERE state = 'open' AND category = 'logistics' AND severity = 'high' AND produto_id IS NOT NULL
        GROUP BY produto_id
    )
    SELECT coalesce(jsonb_agg(to_jsonb(findings)), '[]'::jsonb) INTO v_findings FROM findings;

    IF NOT p_dry_run THEN
        INSERT INTO public.merchant_rc_operational_alerts AS alert (alert_key, kind, severity, evidence)
        SELECT alert_key, kind, severity, evidence FROM jsonb_to_recordset(v_findings)
            AS finding(alert_key text, kind text, severity text, evidence jsonb)
        ON CONFLICT (alert_key) DO UPDATE SET
            evidence = excluded.evidence, severity = excluded.severity,
            last_seen_at = now(), resolved_at = null;
        UPDATE public.merchant_rc_operational_alerts a SET resolved_at = now()
        WHERE resolved_at IS NULL
          AND a.kind IN ('stalled_conversion', 'stale_source', 'partial_coverage', 'call_budget', 'collection_failures')
          AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_findings) f WHERE f->>'alert_key' = a.alert_key);
    END IF;
    RETURN jsonb_build_object('state', CASE WHEN p_dry_run THEN 'planned' ELSE 'succeeded' END,
                              'count', jsonb_array_length(v_findings));
END $$;

CREATE FUNCTION public.run_merchant_rc_retention(p_dry_run boolean, p_metric_days integer, p_job_days integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    v_days bigint;
    v_jobs bigint;
BEGIN
    IF current_setting('role') <> 'service_role' THEN RAISE insufficient_privilege; END IF;
    IF p_dry_run IS NULL OR p_metric_days IS NULL OR p_metric_days NOT BETWEEN 180 AND 3650
       OR p_job_days IS NULL OR p_job_days NOT BETWEEN 30 AND 3650 THEN RAISE invalid_parameter_value; END IF;
    IF NOT pg_try_advisory_xact_lock(71230, 2) THEN RETURN jsonb_build_object('state', 'busy'); END IF;

    IF p_dry_run THEN
        SELECT count(*) INTO v_days FROM public.merchant_rc_metric_days WHERE date < current_date - p_metric_days;
        SELECT count(*) INTO v_jobs FROM public.merchant_rc_metric_jobs WHERE finished_at < now() - make_interval(days => p_job_days);
    ELSE
        DELETE FROM public.merchant_rc_metric_days WHERE date < current_date - p_metric_days;
        GET DIAGNOSTICS v_days = ROW_COUNT;
        DELETE FROM public.merchant_rc_metric_jobs WHERE finished_at < now() - make_interval(days => p_job_days);
        GET DIAGNOSTICS v_jobs = ROW_COUNT;
        INSERT INTO public.audit_logs(actor, action, entity_type, entity_id, metadata)
        VALUES ('merchant_ops', 'rc_retention', 'merchant_metrics', 'rc', jsonb_build_object('days', v_days, 'jobs', v_jobs));
    END IF;
    RETURN jsonb_build_object('state', CASE WHEN p_dry_run THEN 'planned' ELSE 'succeeded' END,
                              'days', v_days, 'jobs', v_jobs);
END $$;

CREATE FUNCTION public.read_merchant_rc_operations()
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
    SELECT jsonb_build_object(
        'streams', coalesce((
            SELECT jsonb_agg(to_jsonb(s)) FROM (
                SELECT source, dataset, version, last_attempt_at, last_complete_at, last_complete_end,
                       active_job_id IS NOT NULL AS active
                FROM public.merchant_rc_metric_streams ORDER BY last_attempt_at DESC NULLS LAST LIMIT 100
            ) s
        ), '[]'::jsonb),
        'jobs', coalesce((
            SELECT jsonb_agg(to_jsonb(j)) FROM (
                SELECT s.source, s.dataset, j.id, j.state, j.start_date, j.end_date, j.started_at,
                       j.finished_at, j.reported_rows, j.calls, j.coverage, j.error_code,
                       extract(epoch FROM j.finished_at - j.started_at) * 1000 AS latency_ms
                FROM public.merchant_rc_metric_jobs j JOIN public.merchant_rc_metric_streams s ON s.id = j.stream_id
                ORDER BY j.started_at DESC LIMIT 50
            ) j
        ), '[]'::jsonb),
        'alerts', coalesce((
            SELECT jsonb_agg(to_jsonb(a)) FROM (
                SELECT * FROM public.merchant_rc_operational_alerts ORDER BY resolved_at NULLS FIRST, last_seen_at DESC LIMIT 100
            ) a
        ), '[]'::jsonb),
        'audit', coalesce((
            SELECT jsonb_agg(to_jsonb(a)) FROM (
                SELECT action, entity_type, created_at FROM public.audit_logs
                WHERE entity_type IN ('merchant_metrics', 'merchant_intelligence', 'merchant_integration', 'merchant_sync_job')
                ORDER BY created_at DESC LIMIT 50
            ) a
        ), '[]'::jsonb)
    );
$$;

REVOKE ALL ON FUNCTION public.evaluate_merchant_rc_alerts(boolean),
    public.run_merchant_rc_retention(boolean, integer, integer), public.read_merchant_rc_operations()
FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.evaluate_merchant_rc_alerts(boolean),
    public.run_merchant_rc_retention(boolean, integer, integer), public.read_merchant_rc_operations()
TO service_role;

CREATE FUNCTION public.read_merchant_rc_product_ranking(p_property text, p_starts date, p_ends date)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
    SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.clicks DESC, r.impressions DESC, r.product_id), '[]'::jsonb)
    FROM (
        SELECT m.product_id, p.nome AS name, count(DISTINCT m.date) AS observed_days,
               sum((m.metrics->>'clicks')::numeric) AS clicks, sum((m.metrics->>'impressions')::numeric) AS impressions
        FROM public.merchant_rc_metric_rows m
        JOIN public.merchant_rc_metric_streams s ON s.id = m.stream_id
        JOIN public.produtos p ON p.id = m.product_id
        WHERE s.source = 'merchant_reports' AND s.dataset = 'product' AND s.version = 1 AND s.property = p_property
          AND p_ends - p_starts BETWEEN 0 AND 89 AND m.date BETWEEN p_starts AND p_ends
          AND m.dimensions @> '{"marketingMethod":"ORGANIC","storeType":"ONLINE_STORE","customerCountryCode":"BR"}'
          AND jsonb_typeof(m.metrics->'clicks') = 'number' AND jsonb_typeof(m.metrics->'impressions') = 'number'
        GROUP BY m.product_id, p.nome
        ORDER BY clicks DESC, impressions DESC, m.product_id LIMIT 100
    ) r;
$$;
REVOKE ALL ON FUNCTION public.read_merchant_rc_product_ranking(text, date, date) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_merchant_rc_product_ranking(text, date, date) TO service_role;

COMMIT;
