BEGIN;

CREATE TABLE public.merchant_order_attribution (
    order_id bigint PRIMARY KEY REFERENCES public.pedidos(id) ON DELETE CASCADE,
    consent_ref uuid NOT NULL,
    ga4_client_id text NOT NULL CHECK (ga4_client_id ~ '^[0-9]{1,20}\.[0-9]{1,20}$'),
    session_id bigint CHECK (session_id BETWEEN 1 AND 9999999999),
    utm_source text,
    utm_medium text,
    utm_campaign text,
    utm_content text,
    utm_term text,
    captured_at timestamptz NOT NULL DEFAULT now(),
    CHECK (coalesce(utm_source, '') ~ '^[A-Za-z0-9_-]{0,80}$'
       AND coalesce(utm_medium, '') ~ '^[A-Za-z0-9_-]{0,80}$'
       AND coalesce(utm_campaign, '') ~ '^[A-Za-z0-9_-]{0,80}$'
       AND coalesce(utm_content, '') ~ '^[A-Za-z0-9_-]{0,80}$'
       AND coalesce(utm_term, '') ~ '^[A-Za-z0-9_-]{0,80}$')
);
CREATE INDEX merchant_order_attribution_consent_idx ON public.merchant_order_attribution (consent_ref);

CREATE TABLE public.merchant_conversion_outbox (
    order_id bigint PRIMARY KEY REFERENCES public.pedidos(id) ON DELETE RESTRICT,
    transaction_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
    confirmed_at timestamptz NOT NULL DEFAULT now(),
    cancelled_at timestamptz,
    amount numeric(10,2) NOT NULL CHECK (amount > 0 AND amount <= 99999999.99),
    shipping numeric(10,2) NOT NULL CHECK (shipping >= 0 AND shipping <= amount),
    items jsonb NOT NULL CHECK (jsonb_typeof(items) = 'array'),
    status text NOT NULL CHECK (status IN (
        'pending', 'validated', 'sent', 'accepted_transport', 'failure', 'observed', 'unknown',
        'dead_letter', 'ineligible', 'cancelled'
    )),
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
    fence integer NOT NULL DEFAULT 0 CHECK (fence >= 0),
    lease_until timestamptz,
    next_attempt_at timestamptz NOT NULL DEFAULT now(),
    last_error text CHECK (last_error IN ('invalid_payload', 'attribution_unavailable', 'validation_unavailable',
        'validation_rejected', 'transport_rejected', 'transport_ambiguous', 'lease_expired', 'outside_window')),
    validated_at timestamptz,
    sent_at timestamptz,
    transport_accepted_at timestamptz,
    observed_at timestamptz,
    updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK (cancelled_at IS NULL OR cancelled_at >= confirmed_at)
);

CREATE INDEX merchant_conversion_outbox_work_idx ON public.merchant_conversion_outbox (next_attempt_at, order_id)
    WHERE status IN ('pending', 'failure', 'validated', 'sent') AND cancelled_at IS NULL;
CREATE INDEX merchant_conversion_outbox_revenue_idx ON public.merchant_conversion_outbox (confirmed_at, order_id)
    WHERE cancelled_at IS NULL;

CREATE TABLE public.merchant_conversion_audit (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id bigint NOT NULL REFERENCES public.merchant_conversion_outbox(order_id) ON DELETE RESTRICT,
    action text NOT NULL CHECK (action IN ('confirmed', 'cancelled', 'observed', 'resolved_unverified')),
    recorded_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX merchant_conversion_audit_order_idx ON public.merchant_conversion_audit (order_id, recorded_at);

ALTER TABLE public.merchant_order_attribution ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.merchant_conversion_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.merchant_conversion_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.merchant_order_attribution, public.merchant_conversion_outbox, public.merchant_conversion_audit
    FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON public.merchant_order_attribution TO service_role;
GRANT UPDATE (consent_ref) ON public.merchant_order_attribution TO service_role;
GRANT SELECT, INSERT, UPDATE ON public.merchant_conversion_outbox TO service_role;
GRANT SELECT, INSERT ON public.merchant_conversion_audit TO service_role;
CREATE POLICY merchant_order_attribution_service ON public.merchant_order_attribution TO service_role USING (true) WITH CHECK (true);
CREATE POLICY merchant_conversion_outbox_service ON public.merchant_conversion_outbox TO service_role USING (true) WITH CHECK (true);
CREATE POLICY merchant_conversion_audit_service ON public.merchant_conversion_audit TO service_role USING (true) WITH CHECK (true);

CREATE FUNCTION public.merchant_conversion_admin(p_code text, p_action text, p_paid_amount numeric DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
    v_order record;
    v_event public.merchant_conversion_outbox%ROWTYPE;
    v_items jsonb;
    v_action text;
BEGIN
    IF current_user <> 'service_role' THEN RAISE insufficient_privilege; END IF;
    IF p_code IS NULL OR p_code !~ '^GS-[A-Z0-9]+-[A-Z0-9]+$' OR length(p_code) > 64
       OR p_action IS NULL OR p_action NOT IN ('confirm', 'cancel', 'observe', 'resolve_unverified') THEN
        RAISE invalid_parameter_value;
    END IF;
    SELECT id, status_pagamento, itens, total, frete INTO STRICT v_order
      FROM public.pedidos WHERE codigo_pedido = p_code FOR UPDATE;
    SELECT * INTO v_event FROM public.merchant_conversion_outbox WHERE order_id = v_order.id FOR UPDATE;

    IF p_action = 'confirm' THEN
        IF p_paid_amount IS NULL OR p_paid_amount <= 0 OR p_paid_amount <> v_order.total
           OR v_order.total > 99999999.99 OR coalesce(v_order.frete, 0) NOT BETWEEN 0 AND v_order.total THEN
            RAISE EXCEPTION 'paid_amount_mismatch' USING ERRCODE = '22023';
        END IF;
        IF v_order.status_pagamento = 'cancelado' OR v_event.cancelled_at IS NOT NULL THEN
            RAISE EXCEPTION 'order_cancelled' USING ERRCODE = '55000';
        END IF;
        IF v_event.order_id IS NULL THEN
            IF v_order.status_pagamento NOT IN ('pendente', 'pago') THEN
                RAISE EXCEPTION 'order_status_conflict' USING ERRCODE = '55000';
            END IF;
            -- Apenas identificador de catálogo, quantidade e preço. Nenhum texto do cliente.
            SELECT coalesce(jsonb_agg(jsonb_build_object(
                'item_id', CASE WHEN item->>'produto_id' ~ '^[1-9][0-9]{0,18}$' THEN item->>'produto_id' END,
                'quantity', CASE WHEN jsonb_typeof(item->'quantidade') = 'number' THEN item->'quantidade' END,
                'price', CASE WHEN jsonb_typeof(item->'preco_unitario') = 'number' THEN item->'preco_unitario' END
            ) ORDER BY ord), '[]'::jsonb) INTO v_items
              FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_order.itens) = 'array' THEN v_order.itens ELSE '[]'::jsonb END) WITH ORDINALITY a(item, ord)
             WHERE ord <= 101;
            INSERT INTO public.merchant_conversion_outbox (order_id, amount, shipping, items, status)
            VALUES (v_order.id, v_order.total, coalesce(v_order.frete, 0), v_items,
                CASE WHEN EXISTS (SELECT 1 FROM public.merchant_order_attribution WHERE order_id = v_order.id)
                    THEN 'pending' ELSE 'ineligible' END)
            RETURNING * INTO v_event;
            UPDATE public.pedidos SET status_pagamento = 'pago' WHERE id = v_order.id;
            v_action := 'confirmed';
        END IF;
    ELSIF v_event.order_id IS NULL THEN
        RAISE no_data_found;
    ELSIF p_action = 'cancel' AND v_event.cancelled_at IS NULL THEN
        UPDATE public.pedidos SET status_pagamento = 'cancelado' WHERE id = v_order.id;
        UPDATE public.merchant_conversion_outbox
           SET cancelled_at = now(),
               status = CASE WHEN status = 'sent' THEN 'unknown'
                             WHEN status IN ('accepted_transport', 'observed', 'unknown') THEN status
                             ELSE 'cancelled' END,
               lease_until = NULL, fence = fence + 1, updated_at = now()
         WHERE order_id = v_order.id RETURNING * INTO v_event;
        v_action := 'cancelled';
    ELSIF p_action = 'observe' AND v_event.status IN ('unknown', 'accepted_transport') THEN
        UPDATE public.merchant_conversion_outbox SET status = 'observed', observed_at = now(), updated_at = now()
         WHERE order_id = v_order.id RETURNING * INTO v_event;
        v_action := 'observed';
    ELSIF p_action = 'resolve_unverified' AND v_event.status IN ('unknown', 'accepted_transport') THEN
        UPDATE public.merchant_conversion_outbox SET status = 'dead_letter', updated_at = now()
         WHERE order_id = v_order.id RETURNING * INTO v_event;
        v_action := 'resolved_unverified';
    ELSIF (p_action = 'observe' AND v_event.status <> 'observed')
       OR (p_action = 'resolve_unverified' AND v_event.status <> 'dead_letter') THEN
        RAISE EXCEPTION 'reconciliation_status_conflict' USING ERRCODE = '55000';
    END IF;

    IF v_action IS NOT NULL THEN
        INSERT INTO public.merchant_conversion_audit (order_id, action) VALUES (v_order.id, v_action);
    END IF;
    RETURN jsonb_build_object('orderCode', p_code, 'confirmedAt', v_event.confirmed_at,
        'cancelledAt', v_event.cancelled_at, 'amount', v_event.amount, 'status', v_event.status,
        'transactionId', v_event.transaction_id, 'attempts', v_event.attempts);
END;
$$;

CREATE FUNCTION public.merchant_conversion_claim(p_order_code text DEFAULT NULL, p_dry_run boolean DEFAULT true)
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

CREATE FUNCTION public.merchant_conversion_advance(p_order_id bigint, p_fence integer, p_status text, p_error text DEFAULT NULL)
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

CREATE FUNCTION public.merchant_conversion_revenue(p_start date, p_end date)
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

REVOKE ALL ON FUNCTION public.merchant_conversion_admin(text, text, numeric),
    public.merchant_conversion_claim(text, boolean), public.merchant_conversion_advance(bigint, integer, text, text),
    public.merchant_conversion_revenue(date, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.merchant_conversion_admin(text, text, numeric),
    public.merchant_conversion_claim(text, boolean), public.merchant_conversion_advance(bigint, integer, text, text),
    public.merchant_conversion_revenue(date, date) TO service_role;

COMMIT;
