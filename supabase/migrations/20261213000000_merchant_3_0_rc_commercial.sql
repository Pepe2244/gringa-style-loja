BEGIN;

CREATE TRIGGER merchant_rc_sales_revision AFTER INSERT OR UPDATE OF cancelled_at OR DELETE ON public.merchant_conversion_outbox
FOR EACH STATEMENT EXECUTE FUNCTION public.merchant_rc_bump_evidence_revision();

CREATE FUNCTION public.read_merchant_rc_commercial_evidence(p_merchant text, p_ga4 text, p_search text, p_end date, p_sales boolean)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    v_payload jsonb;
BEGIN
    IF current_user <> 'service_role' THEN RAISE insufficient_privilege; END IF;
    IF p_end IS NULL OR p_end NOT BETWEEN current_date - 30 AND current_date OR p_sales IS NULL
       OR (p_merchant IS NOT NULL AND p_merchant !~ '^[0-9]{4,20}$')
       OR (p_ga4 IS NOT NULL AND p_ga4 !~ '^[0-9]{4,20}$')
       OR length(coalesce(p_search, '')) > 512 THEN RAISE invalid_parameter_value; END IF;

    WITH selection AS (
        SELECT id, source, last_complete_at FROM public.merchant_rc_metric_streams WHERE version = 1 AND
            ((source = 'merchant_reports' AND dataset = 'product' AND property = p_merchant) OR
             (source = 'ga4' AND dataset = 'items' AND property = p_ga4) OR
             (source = 'search_console' AND dataset = 'pages' AND property = p_search))
    ), coverage AS (
        SELECT s.id, s.source, count(*) FILTER (WHERE d.date > p_end - 28) AS current_days,
               count(*) FILTER (WHERE d.date <= p_end - 28) AS prior_days,
               max(d.collected_at) FILTER (WHERE d.date > p_end - 28) AS collected_at
        FROM selection s JOIN public.merchant_rc_metric_days d ON d.stream_id = s.id
        WHERE d.date BETWEEN p_end - 55 AND p_end GROUP BY s.id, s.source
    ), merchant AS (
        SELECT r.product_id, r.date > p_end - 28 AS recent, sum((r.metrics->>'impressions')::numeric) AS impressions,
            sum((r.metrics->>'clicks')::numeric) AS clicks, count(DISTINCT r.date) AS observed_days
        FROM selection s JOIN public.merchant_rc_metric_rows r ON r.stream_id = s.id
        WHERE s.source = 'merchant_reports' AND r.date BETWEEN p_end - 55 AND p_end
          AND r.product_id IS NOT NULL AND r.dimensions @> '{"marketingMethod":"ORGANIC","storeType":"ONLINE_STORE","customerCountryCode":"BR"}'
          AND jsonb_typeof(r.metrics->'impressions') = 'number' AND jsonb_typeof(r.metrics->'clicks') = 'number'
        GROUP BY r.product_id, r.date > p_end - 28
    ), ga AS (
        SELECT p.id AS product_id, sum((r.metrics->>'itemsViewed')::numeric) AS views,
            sum((r.metrics->>'itemsAddedToCart')::numeric) AS cart, sum((r.metrics->>'itemsCheckedOut')::numeric) AS checkout
        FROM selection s JOIN public.merchant_rc_metric_rows r ON r.stream_id = s.id
        JOIN public.produtos p ON p.id::text = r.dimensions->>'itemId'
        WHERE s.source = 'ga4' AND r.date BETWEEN p_end - 27 AND p_end
          AND jsonb_typeof(r.metrics->'itemsViewed') = 'number' AND jsonb_typeof(r.metrics->'itemsAddedToCart') = 'number'
          AND jsonb_typeof(r.metrics->'itemsCheckedOut') = 'number'
        GROUP BY p.id
    ), seo AS (
        SELECT p.id AS product_id, r.date > p_end - 28 AS recent,
            sum((r.metrics->>'impressions')::numeric) AS impressions,
            sum((r.metrics->>'position')::numeric * (r.metrics->>'impressions')::numeric) /
                nullif(sum((r.metrics->>'impressions')::numeric), 0) AS position
        FROM selection s JOIN public.merchant_rc_metric_rows r ON r.stream_id = s.id
        JOIN public.produtos p ON replace(r.dimensions->>'page', 'https://gringastylebr.com.br/produto/', '') = p.slug
        WHERE s.source = 'search_console' AND r.date BETWEEN p_end - 55 AND p_end
          AND r.dimensions->>'page' LIKE 'https://gringastylebr.com.br/produto/%'
          AND jsonb_typeof(r.metrics->'impressions') = 'number' AND jsonb_typeof(r.metrics->'position') = 'number'
        GROUP BY p.id, r.date > p_end - 28
    ), sales AS (
        SELECT p.id AS product_id, count(DISTINCT o.order_id) AS confirmed
        FROM public.merchant_conversion_outbox o CROSS JOIN LATERAL jsonb_array_elements(o.items) line
        JOIN public.produtos p ON p.id::text = line->>'item_id'
        WHERE p_sales AND o.cancelled_at IS NULL
          AND o.confirmed_at >= ((p_end - 27)::timestamp AT TIME ZONE 'America/Sao_Paulo')
          AND o.confirmed_at < ((p_end + 1)::timestamp AT TIME ZONE 'America/Sao_Paulo')
        GROUP BY p.id
    )
    SELECT jsonb_build_object(
        'start', p_end - 27, 'end', p_end,
        'coverage', coalesce((SELECT jsonb_object_agg(c.source, to_jsonb(c) - 'id' - 'source') FROM coverage c), '{}'::jsonb),
        'traffic', coalesce((SELECT jsonb_agg(to_jsonb(m)) FROM merchant m), '[]'::jsonb),
        'ga4', coalesce((SELECT jsonb_agg(to_jsonb(g)) FROM ga g), '[]'::jsonb),
        'seo', coalesce((SELECT jsonb_agg(to_jsonb(s)) FROM seo s), '[]'::jsonb),
        'sales', coalesce((SELECT jsonb_agg(to_jsonb(o)) FROM sales o), '[]'::jsonb)
    ) INTO v_payload;
    RETURN v_payload;
END $$;

REVOKE ALL ON FUNCTION public.read_merchant_rc_commercial_evidence(text, text, text, date, boolean)
FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_merchant_rc_commercial_evidence(text, text, text, date, boolean) TO service_role;

COMMIT;
