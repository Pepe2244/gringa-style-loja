BEGIN;
CREATE OR REPLACE FUNCTION public.merchant_conversion_claim(p_order_code text DEFAULT NULL, p_dry_run boolean DEFAULT true)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE v_event public.merchant_conversion_outbox%ROWTYPE;
DECLARE v_attribution public.merchant_order_attribution%ROWTYPE;
BEGIN
    IF current_user <> 'service_role' THEN RAISE insufficient_privilege; END IF;
    IF p_dry_run IS NULL OR (p_order_code IS NOT NULL AND (p_order_code !~ '^GS-[A-Z0-9]+-[A-Z0-9]+$' OR length(p_order_code) > 64)) THEN
        RAISE invalid_parameter_value;
    END IF;
    -- A validação é recuperável. Uma transmissão já iniciada é ambígua e exige reconciliação.
    IF NOT p_dry_run THEN
        WITH expired AS (
            SELECT order_id FROM public.merchant_conversion_outbox
             WHERE lease_until <= now() AND status IN ('pending', 'failure', 'validated', 'sent')
               AND (p_order_code IS NULL OR order_id = (SELECT id FROM public.pedidos WHERE codigo_pedido = p_order_code))
             ORDER BY lease_until LIMIT 25 FOR UPDATE SKIP LOCKED
        )
        UPDATE public.merchant_conversion_outbox c
           SET status = CASE WHEN c.status = 'sent' THEN 'unknown' WHEN attempts >= 5 THEN 'dead_letter' ELSE 'failure' END,
               last_error = 'lease_expired', lease_until = NULL, fence = fence + 1, updated_at = now()
          FROM expired WHERE c.order_id = expired.order_id;
    END IF;

    SELECT c.* INTO v_event FROM public.merchant_conversion_outbox c
     JOIN public.pedidos p ON p.id = c.order_id
     WHERE (p_order_code IS NULL OR p.codigo_pedido = p_order_code)
       AND p.status_pagamento = 'pago' AND c.cancelled_at IS NULL AND c.status IN ('pending', 'failure', 'validated')
       AND c.attempts < 5 AND c.next_attempt_at <= now() AND (c.lease_until IS NULL OR c.lease_until <= now())
     ORDER BY c.next_attempt_at, c.order_id LIMIT 1 FOR UPDATE OF c SKIP LOCKED;
    IF NOT FOUND THEN RETURN NULL; END IF;
    IF p_dry_run THEN RETURN jsonb_build_object('eligible', true); END IF;

    UPDATE public.merchant_conversion_outbox SET lease_until = now() + interval '60 seconds',
        attempts = attempts + 1, fence = fence + 1, updated_at = now()
     WHERE order_id = v_event.order_id RETURNING * INTO v_event;
    SELECT * INTO v_attribution FROM public.merchant_order_attribution WHERE order_id = v_event.order_id;
    RETURN jsonb_build_object('orderId', v_event.order_id::text, 'transactionId', v_event.transaction_id,
        'confirmedAt', v_event.confirmed_at, 'amount', v_event.amount, 'shipping', v_event.shipping,
        'items', v_event.items, 'clientId', v_attribution.ga4_client_id, 'sessionId', v_attribution.session_id,
        'fence', v_event.fence, 'attempts', v_event.attempts);
END;
$$;

CREATE OR REPLACE FUNCTION public.merchant_conversion_advance(p_order_id bigint, p_fence integer, p_status text, p_error text DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE v_event public.merchant_conversion_outbox%ROWTYPE;
BEGIN
    IF current_user <> 'service_role' THEN RAISE insufficient_privilege; END IF;
    IF p_order_id IS NULL OR p_order_id <= 0 OR p_fence IS NULL OR p_fence <= 0 OR p_status IS NULL
       OR p_status NOT IN ('validated', 'sent', 'accepted_transport', 'failure', 'unknown', 'dead_letter', 'ineligible') THEN
        RAISE invalid_parameter_value;
    END IF;
    SELECT * INTO v_event FROM public.merchant_conversion_outbox
     WHERE order_id = p_order_id AND fence = p_fence AND lease_until > now() AND cancelled_at IS NULL FOR UPDATE;
    IF NOT FOUND THEN RETURN false; END IF;
    IF p_status IN ('validated', 'sent') THEN
        PERFORM 1 FROM public.merchant_order_attribution WHERE order_id = p_order_id FOR KEY SHARE;
        IF NOT FOUND THEN
            UPDATE public.merchant_conversion_outbox SET status = 'ineligible', lease_until = NULL,
                last_error = 'attribution_unavailable', updated_at = now() WHERE order_id = p_order_id;
            RETURN false;
        END IF;
    END IF;
    IF NOT ((p_status IN ('validated', 'failure', 'dead_letter', 'ineligible') AND v_event.status IN ('pending', 'failure', 'validated'))
         OR (p_status = 'sent' AND v_event.status = 'validated')
         OR (p_status IN ('accepted_transport', 'unknown', 'dead_letter') AND v_event.status = 'sent')) THEN
        RETURN false;
    END IF;
    UPDATE public.merchant_conversion_outbox SET
        status = CASE WHEN p_status = 'failure' AND attempts >= 5 THEN 'dead_letter' ELSE p_status END,
        last_error = p_error,
        validated_at = CASE WHEN p_status = 'validated' THEN now() ELSE validated_at END,
        sent_at = CASE WHEN p_status = 'sent' THEN now() ELSE sent_at END,
        transport_accepted_at = CASE WHEN p_status = 'accepted_transport' THEN now() ELSE transport_accepted_at END,
        lease_until = CASE WHEN p_status IN ('validated', 'sent') THEN lease_until ELSE NULL END,
        next_attempt_at = CASE WHEN p_status = 'failure' THEN now() + (power(2, attempts) * 30 + floor(random() * 30)) * interval '1 second' ELSE next_attempt_at END,
        updated_at = now() WHERE order_id = p_order_id;
    RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.merchant_conversion_revenue(p_start date, p_end date)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
    IF current_user <> 'service_role' THEN RAISE insufficient_privilege; END IF;
    IF p_start IS NULL OR p_end IS NULL OR p_end < p_start OR p_end - p_start > 365 THEN RAISE invalid_parameter_value; END IF;
    RETURN (SELECT jsonb_build_object('confirmedSales', count(*), 'confirmedRevenue', coalesce(sum(c.amount), 0),
          'currency', 'BRL', 'source', 'admin_confirmed_orders', 'timeZone', 'America/Sao_Paulo')
        FROM public.merchant_conversion_outbox c JOIN public.pedidos p ON p.id = c.order_id
       WHERE c.cancelled_at IS NULL AND p.status_pagamento = 'pago'
         AND c.confirmed_at >= p_start::timestamp AT TIME ZONE 'America/Sao_Paulo'
         AND c.confirmed_at < (p_end + 1)::timestamp AT TIME ZONE 'America/Sao_Paulo');
END;
$$;

CREATE OR REPLACE FUNCTION public.read_merchant_rc_commercial_evidence(p_merchant text, p_ga4 text, p_search text, p_end date, p_sales boolean)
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
DROP TRIGGER merchant_rc_order_payment_revision ON public.pedidos;
DROP VIEW public.merchant_rc_confirmed_sales;
DROP FUNCTION public.read_merchant_rc_metric_period(text, text, text, integer, date, date, integer, integer, bigint, text, boolean, text[]);
DROP FUNCTION public.merchant_rc_metric_maturity_at(text, text, date, jsonb);
COMMIT;
