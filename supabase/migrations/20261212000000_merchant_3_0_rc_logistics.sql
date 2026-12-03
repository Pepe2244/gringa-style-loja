BEGIN;

CREATE TABLE public.merchant_rc_logistics_evidence (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    import_id uuid NOT NULL,
    product_id bigint NOT NULL REFERENCES public.produtos(id) ON DELETE CASCADE,
    attribute text NOT NULL CHECK (attribute IN (
        'product_weight','product_length','product_width','product_height',
        'package_weight','package_length','package_width','package_height',
        'production_min','production_max','dispatch_min','dispatch_max','transit_min','transit_max'
    )),
    provenance text NOT NULL CHECK (provenance IN (
        'measured','manufacturer_verified','retailer_reference','base_product_reference','estimated','unknown'
    )),
    quantity numeric(14,5),
    unit text,
    canonical_value numeric GENERATED ALWAYS AS (
        CASE unit WHEN 'g' THEN quantity / 1000 WHEN 'mm' THEN quantity / 10
        ELSE quantity END
    ) STORED,
    source text NOT NULL CHECK (length(btrim(source)) BETWEEN 1 AND 180),
    reference text CHECK (reference IS NULL OR length(btrim(reference)) BETWEEN 1 AND 500),
    obtained_on date NOT NULL CHECK (obtained_on >= date '1900-01-01'),
    base_product text CHECK (base_product IS NULL OR length(btrim(base_product)) BETWEEN 1 AND 180),
    measurement_method text CHECK (measurement_method IS NULL OR length(btrim(measurement_method)) BETWEEN 1 AND 160),
    notes text CHECK (notes IS NULL OR length(btrim(notes)) BETWEEN 1 AND 800),
    state text NOT NULL DEFAULT 'draft' CHECK (state IN ('draft','in_review','approved','rejected','superseded')),
    revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    validated_at timestamptz,
    confirmed_by text,
    UNIQUE (import_id, product_id, attribute),
    CHECK ((
        (provenance = 'unknown' AND quantity IS NULL AND unit IS NULL)
        OR (provenance <> 'unknown' AND quantity IS NOT NULL AND unit IS NOT NULL AND (
            (attribute LIKE '%_weight' AND ((unit = 'kg' AND quantity BETWEEN 0.001 AND 5000) OR (unit = 'g' AND quantity BETWEEN 1 AND 5000000)))
            OR (attribute ~ '_(length|width|height)$' AND ((unit = 'cm' AND quantity BETWEEN 0.1 AND 10000) OR (unit = 'mm' AND quantity BETWEEN 1 AND 100000)))
            OR (attribute ~ '_(min|max)$' AND unit = 'business_day' AND quantity BETWEEN 0 AND 365 AND quantity = trunc(quantity))
        ))
    ) IS TRUE),
    CHECK (provenance <> 'base_product_reference' OR base_product IS NOT NULL),
    CHECK (provenance <> 'measured' OR measurement_method IS NOT NULL),
    CHECK (provenance <> 'manufacturer_verified' OR reference IS NOT NULL),
    CHECK ((state IN ('approved','superseded')) = (validated_at IS NOT NULL AND confirmed_by IS NOT NULL)),
    CHECK (state NOT IN ('approved','superseded') OR provenance IN ('measured','manufacturer_verified'))
);

CREATE UNIQUE INDEX merchant_rc_logistics_one_approved
ON public.merchant_rc_logistics_evidence (product_id, attribute) WHERE state = 'approved';
CREATE INDEX merchant_rc_logistics_product_history
ON public.merchant_rc_logistics_evidence (product_id, created_at DESC, id DESC);

ALTER TABLE public.merchant_rc_logistics_evidence ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.merchant_rc_logistics_evidence FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON public.merchant_rc_logistics_evidence TO service_role;

CREATE FUNCTION public.import_merchant_rc_logistics(p_import_id uuid, p_rows jsonb)
RETURNS integer
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_count integer;
BEGIN
    IF current_user <> 'service_role' THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501'; END IF;
    IF p_import_id IS NULL OR jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'invalid_matrix' USING ERRCODE = '22023';
    END IF;
    v_count := jsonb_array_length(p_rows);
    IF v_count NOT BETWEEN 1 AND 40 OR octet_length(p_rows::text) > 75000 THEN
        RAISE EXCEPTION 'invalid_matrix' USING ERRCODE = '22023';
    END IF;

    -- Keep a request id bound to the original batch, including partial or altered retries.
    PERFORM pg_advisory_xact_lock(hashtextextended('merchant_rc_logistics_import:' || p_import_id::text, 0));
    IF EXISTS (SELECT 1 FROM public.merchant_rc_logistics_evidence WHERE import_id = p_import_id) THEN
        IF (SELECT count(*) FROM public.merchant_rc_logistics_evidence WHERE import_id = p_import_id) <> v_count
            OR EXISTS (
                SELECT FROM jsonb_to_recordset(p_rows) AS incoming(
                    product_id bigint, attribute text, provenance text, quantity numeric, unit text,
                    source text, reference text, obtained_on date, base_product text, measurement_method text, notes text
                ) WHERE NOT EXISTS (
                    SELECT FROM public.merchant_rc_logistics_evidence existing
                    WHERE existing.import_id = p_import_id AND
                        ROW(existing.product_id, existing.attribute, existing.provenance, existing.quantity,
                            existing.unit, existing.source, existing.reference, existing.obtained_on,
                            existing.base_product, existing.measurement_method, existing.notes)
                        IS NOT DISTINCT FROM incoming
                )
            ) OR (SELECT count(DISTINCT (r->>'product_id',r->>'attribute')) FROM jsonb_array_elements(p_rows) r) <> v_count
        THEN RAISE EXCEPTION 'matrix_conflict' USING ERRCODE = '23505'; END IF;
        RETURN v_count;
    END IF;

    INSERT INTO public.merchant_rc_logistics_evidence (
        import_id, product_id, attribute, provenance, quantity, unit, source, reference,
        obtained_on, base_product, measurement_method, notes
    )
    SELECT p_import_id, incoming.*
    FROM jsonb_to_recordset(p_rows) AS incoming(
        product_id bigint, attribute text, provenance text, quantity numeric, unit text,
        source text, reference text, obtained_on date, base_product text, measurement_method text, notes text
    ) WHERE obtained_on <= CURRENT_DATE;
    IF NOT FOUND OR (SELECT count(*) FROM public.merchant_rc_logistics_evidence WHERE import_id = p_import_id) <> v_count THEN
        RAISE EXCEPTION 'invalid_matrix' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.audit_logs(actor,action,entity_type,entity_id,metadata)
    VALUES ('admin_session','merchant_rc_logistics_import','merchant_rc_logistics',p_import_id::text,jsonb_build_object('rows',v_count));
    RETURN v_count;
END;
$$;

CREATE FUNCTION public.transition_merchant_rc_logistics(
    p_id uuid, p_expected_revision integer, p_state text, p_confirmed_by text DEFAULT NULL
) RETURNS boolean
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_product bigint;
    v_row public.merchant_rc_logistics_evidence%ROWTYPE;
    v_superseded uuid;
    v_counterpart text;
    v_counterpart_value numeric;
BEGIN
    IF current_user <> 'service_role' THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501'; END IF;
    IF p_id IS NULL OR p_expected_revision IS NULL OR p_expected_revision < 1
        OR p_state IS NULL OR p_state NOT IN ('in_review','approved','rejected')
    THEN RAISE EXCEPTION 'invalid_transition' USING ERRCODE = '22023'; END IF;
    SELECT product_id INTO v_product FROM public.merchant_rc_logistics_evidence WHERE id = p_id;
    IF NOT FOUND THEN RETURN false; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('merchant_rc_logistics_product:' || v_product::text, 0));
    SELECT * INTO v_row FROM public.merchant_rc_logistics_evidence WHERE id = p_id FOR UPDATE;
    IF NOT FOUND OR v_row.revision <> p_expected_revision OR NOT (
        (v_row.state = 'draft' AND p_state IN ('in_review','rejected'))
        OR (v_row.state = 'in_review' AND p_state IN ('approved','rejected'))
    ) THEN RETURN false; END IF;

    IF p_state = 'approved' THEN
        IF v_row.provenance NOT IN ('measured','manufacturer_verified') OR length(btrim(coalesce(p_confirmed_by,''))) NOT BETWEEN 2 AND 80 THEN
            RAISE EXCEPTION 'approval_requires_verified_evidence' USING ERRCODE = '22023';
        END IF;
        IF v_row.attribute ~ '_(min|max)$' THEN
            v_counterpart := CASE WHEN v_row.attribute LIKE '%_min' THEN replace(v_row.attribute, '_min','_max')
                ELSE replace(v_row.attribute,'_max','_min') END;
        ELSIF v_row.attribute = 'package_weight' THEN
            v_counterpart := 'product_weight';
        ELSIF v_row.attribute = 'product_weight' THEN
            v_counterpart := 'package_weight';
        END IF;
        IF v_counterpart IS NOT NULL THEN
            SELECT canonical_value INTO v_counterpart_value FROM public.merchant_rc_logistics_evidence
            WHERE product_id = v_product AND attribute = v_counterpart AND state = 'approved';
            IF (v_row.attribute LIKE '%_min' OR v_row.attribute = 'product_weight') AND v_row.canonical_value > v_counterpart_value
                OR (v_row.attribute LIKE '%_max' OR v_row.attribute = 'package_weight') AND v_row.canonical_value < v_counterpart_value
            THEN RAISE EXCEPTION 'inconsistent_evidence' USING ERRCODE = '22023'; END IF;
        END IF;
        UPDATE public.merchant_rc_logistics_evidence SET state = 'superseded', revision = revision + 1
        WHERE product_id = v_product AND attribute = v_row.attribute AND state = 'approved'
        RETURNING id INTO v_superseded;
    END IF;
    UPDATE public.merchant_rc_logistics_evidence
    SET state = p_state, revision = revision + 1,
        validated_at = CASE WHEN p_state = 'approved' THEN clock_timestamp() END,
        confirmed_by = CASE WHEN p_state = 'approved' THEN btrim(p_confirmed_by) END
    WHERE id = p_id;
    INSERT INTO public.audit_logs(actor,action,entity_type,entity_id,before_state,after_state,metadata)
    VALUES ('admin_session','merchant_rc_logistics_transition','merchant_rc_logistics',p_id::text,
        jsonb_build_object('state',v_row.state,'revision',v_row.revision),
        jsonb_build_object('state',p_state,'revision',v_row.revision + 1),
        jsonb_build_object('product_id',v_product,'attribute',v_row.attribute,'superseded',v_superseded));
    RETURN true;
END;
$$;

-- Tracked per invocation for global enforcement, composite cost reflects Correios service fan-out.
CREATE TABLE public.merchant_rc_shipping_call_budget (
    lease_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    cache_key text NOT NULL CHECK (length(cache_key) BETWEEN 1 AND 200),
    provider text NOT NULL CHECK (provider IN ('superfrete','correios')),
    calls integer NOT NULL CHECK (calls BETWEEN 1 AND 3),
    claimed_at timestamptz NOT NULL,
    expires_at timestamptz NOT NULL,
    released_at timestamptz
);
CREATE INDEX merchant_rc_shipping_budget_claimed ON public.merchant_rc_shipping_call_budget (claimed_at);
CREATE INDEX merchant_rc_shipping_budget_key ON public.merchant_rc_shipping_call_budget (cache_key, expires_at) WHERE released_at IS NULL;
ALTER TABLE public.merchant_rc_shipping_call_budget ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.merchant_rc_shipping_call_budget FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.merchant_rc_shipping_call_budget TO service_role;

CREATE FUNCTION public.claim_merchant_rc_shipping_call(
    p_key text, p_provider text, p_calls integer
) RETURNS jsonb
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_now timestamptz;
    v_lease uuid;
    v_minute integer;
    v_hour integer;
    v_global integer;
    v_minute_limit integer;
    v_hour_limit integer;
BEGIN
    IF current_user <> 'service_role' THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501'; END IF;
    IF p_key IS NULL OR p_key !~ '^sq:(superfrete|correios):[a-zA-Z0-9._-]{1,120}:[a-zA-Z0-9]{1,64}$'
        OR p_provider IS NULL OR p_provider NOT IN ('superfrete','correios')
        OR split_part(p_key,':',2) <> p_provider OR p_calls IS NULL OR p_calls NOT BETWEEN 1 AND 3
        OR (p_provider = 'superfrete' AND p_calls <> 1)
    THEN RAISE EXCEPTION 'invalid_call_claim' USING ERRCODE = '22023'; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('merchant_rc_shipping_calls',0));
    v_now := clock_timestamp();
    DELETE FROM public.merchant_rc_shipping_call_budget WHERE claimed_at < v_now - interval '24 hours';
    IF EXISTS (SELECT FROM public.merchant_rc_shipping_call_budget WHERE cache_key = p_key
        AND released_at IS NULL AND expires_at > v_now) THEN
        RETURN jsonb_build_object('state','busy');
    END IF;
    SELECT coalesce(sum(calls) FILTER (WHERE provider = p_provider AND claimed_at > v_now - interval '1 minute'),0),
        coalesce(sum(calls) FILTER (WHERE provider = p_provider AND claimed_at > v_now - interval '1 hour'),0),
        coalesce(sum(calls) FILTER (WHERE claimed_at > v_now - interval '1 hour'),0)
    INTO v_minute,v_hour,v_global FROM public.merchant_rc_shipping_call_budget
    WHERE claimed_at > v_now - interval '1 hour';
    v_minute_limit := CASE WHEN p_provider = 'superfrete' THEN 10 ELSE 6 END;
    v_hour_limit := CASE WHEN p_provider = 'superfrete' THEN 100 ELSE 60 END;
    IF v_global + p_calls > 120 OR v_hour + p_calls > v_hour_limit OR v_minute + p_calls > v_minute_limit THEN
        RETURN jsonb_build_object('state','budget');
    END IF;
    INSERT INTO public.merchant_rc_shipping_call_budget(cache_key,provider,calls,claimed_at,expires_at)
    VALUES (p_key,p_provider,p_calls,v_now,v_now + interval '45 seconds') RETURNING lease_id INTO v_lease;
    RETURN jsonb_build_object('state','claimed','id',v_lease);
END;
$$;

CREATE FUNCTION public.release_merchant_rc_shipping_call(p_lease_id uuid) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    IF current_user <> 'service_role' THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501'; END IF;
    UPDATE public.merchant_rc_shipping_call_budget SET released_at = clock_timestamp()
    WHERE lease_id = p_lease_id AND released_at IS NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.import_merchant_rc_logistics(uuid,jsonb),
    public.transition_merchant_rc_logistics(uuid,integer,text,text),
    public.claim_merchant_rc_shipping_call(text,text,integer),
    public.release_merchant_rc_shipping_call(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.import_merchant_rc_logistics(uuid,jsonb),
    public.transition_merchant_rc_logistics(uuid,integer,text,text),
    public.claim_merchant_rc_shipping_call(text,text,integer),
    public.release_merchant_rc_shipping_call(uuid) TO service_role;

COMMIT;
