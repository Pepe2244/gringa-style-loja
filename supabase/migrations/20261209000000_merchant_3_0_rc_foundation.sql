BEGIN;

CREATE TABLE public.merchant_rc_metric_streams (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    source text NOT NULL CHECK (source IN ('merchant_reports', 'search_console', 'ga4')),
    dataset text NOT NULL CHECK (dataset ~ '^[a-z][a-z0-9_]{0,63}$'),
    property text NOT NULL CHECK (length(property) BETWEEN 1 AND 512),
    version integer NOT NULL CHECK (version BETWEEN 1 AND 1000000),
    fence bigint NOT NULL DEFAULT 0 CHECK (fence >= 0),
    active_job_id uuid,
    last_attempt_at timestamptz,
    last_complete_at timestamptz,
    last_complete_start date,
    last_complete_end date,
    UNIQUE (source, dataset, property, version)
);

CREATE TABLE public.merchant_rc_metric_jobs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    stream_id bigint NOT NULL REFERENCES public.merchant_rc_metric_streams(id) ON DELETE CASCADE,
    fence bigint NOT NULL CHECK (fence > 0),
    start_date date NOT NULL,
    end_date date NOT NULL CHECK (end_date - start_date BETWEEN 0 AND 89),
    state text NOT NULL DEFAULT 'running' CHECK (state IN (
        'running', 'succeeded', 'partial', 'failed', 'no_access', 'unsupported', 'expired'
    )),
    started_at timestamptz NOT NULL,
    lease_expires_at timestamptz NOT NULL CHECK (lease_expires_at > started_at),
    finished_at timestamptz,
    reported_rows integer NOT NULL DEFAULT 0 CHECK (reported_rows BETWEEN 0 AND 10000),
    calls integer NOT NULL DEFAULT 0 CHECK (calls BETWEEN 0 AND 1000),
    coverage jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (
        jsonb_typeof(coverage) = 'object' AND octet_length(coverage::text) <= 4096
    ),
    error_code text CHECK (error_code ~ '^[A-Za-z0-9_]{1,64}$'),
    CHECK ((state = 'running') = (finished_at IS NULL)),
    UNIQUE (stream_id, fence)
);

CREATE INDEX merchant_rc_metric_jobs_finished_idx
    ON public.merchant_rc_metric_jobs (finished_at) WHERE finished_at IS NOT NULL;

-- An empty published day records coverage, not a numeric zero.
CREATE TABLE public.merchant_rc_metric_days (
    stream_id bigint NOT NULL REFERENCES public.merchant_rc_metric_streams(id) ON DELETE CASCADE,
    date date NOT NULL,
    published_fence bigint NOT NULL CHECK (published_fence > 0),
    collected_at timestamptz NOT NULL,
    coverage jsonb NOT NULL CHECK (jsonb_typeof(coverage) = 'object'),
    PRIMARY KEY (stream_id, date)
);

CREATE TABLE public.merchant_rc_metric_rows (
    stream_id bigint NOT NULL,
    date date NOT NULL,
    dimensions jsonb NOT NULL CHECK (jsonb_typeof(dimensions) = 'object'),
    dimension_key bytea NOT NULL CHECK (octet_length(dimension_key) = 32),
    metrics jsonb NOT NULL CHECK (jsonb_typeof(metrics) = 'object'),
    product_id bigint REFERENCES public.produtos(id) ON DELETE SET NULL,
    PRIMARY KEY (stream_id, date, dimension_key),
    FOREIGN KEY (stream_id, date) REFERENCES public.merchant_rc_metric_days(stream_id, date) ON DELETE CASCADE
);

CREATE INDEX merchant_rc_metric_rows_product_idx
    ON public.merchant_rc_metric_rows (product_id, date DESC) WHERE product_id IS NOT NULL;

CREATE TABLE public.merchant_rc_product_identities (
    account_id text NOT NULL CHECK (account_id ~ '^[0-9]{1,24}$'),
    merchant_resource text NOT NULL CHECK (length(merchant_resource) BETWEEN 1 AND 512),
    offer_id text NOT NULL CHECK (length(offer_id) BETWEEN 1 AND 256),
    language text NOT NULL CHECK (language ~ '^[a-z]{2,3}$'),
    feed_label text NOT NULL CHECK (length(feed_label) BETWEEN 1 AND 32),
    market text NOT NULL CHECK (market ~ '^[A-Z]{2}$'),
    store_type text NOT NULL CHECK (store_type IN ('ONLINE_STORE', 'LOCAL_STORES')),
    marketing_method text NOT NULL CHECK (marketing_method IN ('ORGANIC', 'ADS')),
    product_id bigint NOT NULL REFERENCES public.produtos(id) ON DELETE CASCADE,
    validated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    PRIMARY KEY (account_id, merchant_resource, market, store_type, marketing_method)
);

CREATE INDEX merchant_rc_product_identities_offer_idx ON public.merchant_rc_product_identities
    (account_id, offer_id, market, marketing_method, feed_label, language);

ALTER TABLE public.merchant_rc_metric_streams ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.merchant_rc_metric_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.merchant_rc_metric_days ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.merchant_rc_metric_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.merchant_rc_product_identities ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.merchant_rc_metric_streams, public.merchant_rc_metric_jobs,
    public.merchant_rc_metric_days, public.merchant_rc_metric_rows, public.merchant_rc_product_identities
    FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.merchant_rc_metric_streams, public.merchant_rc_metric_jobs,
    public.merchant_rc_metric_days, public.merchant_rc_metric_rows, public.merchant_rc_product_identities
    TO service_role;
REVOKE ALL ON SEQUENCE public.merchant_rc_metric_streams_id_seq FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.begin_merchant_rc_metric_collection(
    p_source text, p_dataset text, p_property text, p_version integer, p_start_date date, p_end_date date
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_stream public.merchant_rc_metric_streams%ROWTYPE;
    v_job public.merchant_rc_metric_jobs%ROWTYPE;
    v_now timestamptz;
BEGIN
    IF current_setting('role', true) NOT IN ('none', 'service_role') THEN
        RAISE EXCEPTION 'ROLE_REQUIRED' USING ERRCODE = '42501';
    END IF;
    IF p_source IS NULL OR p_source NOT IN ('merchant_reports', 'search_console', 'ga4')
       OR p_dataset IS NULL OR p_dataset !~ '^[a-z][a-z0-9_]{0,63}$'
       OR p_property IS NULL OR length(btrim(p_property)) NOT BETWEEN 1 AND 512
       OR (p_source = 'merchant_reports' AND p_property !~ '^[0-9]{1,24}$')
       OR (p_source = 'ga4' AND p_property !~ '^(properties/)?[0-9]{1,24}$')
       OR (p_source = 'search_console' AND p_property !~ '^(sc-domain:[^/?#[:space:]]+|https?://[^?#[:space:]]+)$')
       OR p_version IS NULL OR p_version NOT BETWEEN 1 AND 1000000
       OR p_start_date IS NULL OR p_end_date IS NULL
       OR p_start_date < DATE '2000-01-01' OR p_end_date > current_date
       OR p_end_date - p_start_date NOT BETWEEN 0 AND 89 THEN
        RAISE EXCEPTION 'INVALID_METRIC_COLLECTION' USING ERRCODE = '22023';
    END IF;

    INSERT INTO public.merchant_rc_metric_streams (source, dataset, property, version)
    VALUES (p_source, p_dataset, p_property, p_version)
    ON CONFLICT (source, dataset, property, version) DO NOTHING;

    SELECT * INTO STRICT v_stream FROM public.merchant_rc_metric_streams
    WHERE source = p_source AND dataset = p_dataset AND property = p_property AND version = p_version
    FOR UPDATE;

    v_now := clock_timestamp();
    IF v_stream.active_job_id IS NOT NULL THEN
        SELECT * INTO STRICT v_job FROM public.merchant_rc_metric_jobs WHERE id = v_stream.active_job_id;
        IF v_job.state = 'running' AND v_job.lease_expires_at > v_now THEN
            RETURN NULL;
        END IF;
        UPDATE public.merchant_rc_metric_jobs
        SET state = 'expired', finished_at = v_now, error_code = 'LEASE_EXPIRED'
        WHERE id = v_job.id AND state = 'running';
    END IF;

    INSERT INTO public.merchant_rc_metric_jobs (stream_id, fence, start_date, end_date, started_at, lease_expires_at)
    VALUES (v_stream.id, v_stream.fence + 1, p_start_date, p_end_date, v_now, v_now + INTERVAL '10 minutes')
    RETURNING * INTO v_job;

    UPDATE public.merchant_rc_metric_streams
    SET fence = v_job.fence, active_job_id = v_job.id, last_attempt_at = v_now
    WHERE id = v_stream.id;

    RETURN jsonb_build_object('job_id', v_job.id, 'fence', v_job.fence);
END;
$$;

CREATE FUNCTION public.finish_merchant_rc_metric_collection(
    p_job_id uuid, p_fence bigint, p_state text, p_rows jsonb DEFAULT '[]'::jsonb,
    p_coverage jsonb DEFAULT '{}'::jsonb, p_calls integer DEFAULT 0, p_error_code text DEFAULT NULL
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_job public.merchant_rc_metric_jobs%ROWTYPE;
    v_stream public.merchant_rc_metric_streams%ROWTYPE;
    v_now timestamptz;
BEGIN
    IF current_setting('role', true) NOT IN ('none', 'service_role') THEN
        RAISE EXCEPTION 'ROLE_REQUIRED' USING ERRCODE = '42501';
    END IF;
    IF p_job_id IS NULL OR p_fence IS NULL OR p_fence <= 0
       OR p_state IS NULL OR p_state NOT IN ('succeeded', 'partial', 'failed', 'no_access', 'unsupported')
       OR jsonb_typeof(p_rows) IS DISTINCT FROM 'array'
       OR jsonb_typeof(p_coverage) IS DISTINCT FROM 'object'
       OR p_calls IS NULL OR p_calls NOT BETWEEN 0 AND 1000
       OR octet_length(p_coverage::text) > 4096
       OR (p_error_code IS NOT NULL AND p_error_code !~ '^[A-Za-z0-9_]{1,64}$') THEN
        RAISE EXCEPTION 'INVALID_METRIC_RESULT' USING ERRCODE = '22023';
    END IF;
    IF jsonb_array_length(p_rows) > 10000 OR octet_length(p_rows::text) > 8000000 THEN
        RAISE EXCEPTION 'METRIC_RESULT_LIMIT' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_job FROM public.merchant_rc_metric_jobs WHERE id = p_job_id;
    IF NOT FOUND OR v_job.fence <> p_fence THEN
        RETURN false;
    END IF;
    SELECT * INTO STRICT v_stream FROM public.merchant_rc_metric_streams WHERE id = v_job.stream_id FOR UPDATE;
    SELECT * INTO STRICT v_job FROM public.merchant_rc_metric_jobs WHERE id = p_job_id;
    IF v_job.state = p_state AND v_stream.fence = p_fence THEN
        RETURN true;
    END IF;
    v_now := clock_timestamp();
    IF v_stream.active_job_id IS DISTINCT FROM p_job_id OR v_stream.fence <> p_fence
       OR v_job.state <> 'running' OR v_job.lease_expires_at <= v_now THEN
        RETURN false;
    END IF;

    IF p_state = 'succeeded' THEN
        IF EXISTS (
            SELECT 1 FROM jsonb_array_elements(p_rows) AS r(value)
            WHERE jsonb_typeof(r.value) <> 'object'
               OR jsonb_typeof(r.value->'date') IS DISTINCT FROM 'string'
               OR (r.value->>'date') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
               OR (r.value->>'date')::date NOT BETWEEN v_job.start_date AND v_job.end_date
               OR jsonb_typeof(r.value->'dimensions') IS DISTINCT FROM 'object'
               OR jsonb_typeof(r.value->'metrics') IS DISTINCT FROM 'object'
               OR octet_length((r.value->'dimensions')::text) > 8192
               OR octet_length((r.value->'metrics')::text) > 4096
        ) THEN
            RAISE EXCEPTION 'INVALID_METRIC_ROW' USING ERRCODE = '22023';
        END IF;
        IF EXISTS (
            SELECT 1 FROM jsonb_array_elements(p_rows) AS r(value)
            CROSS JOIN LATERAL jsonb_each(r.value->'dimensions') AS d(name, val)
            WHERE jsonb_typeof(d.val) <> 'string'
        ) OR EXISTS (
            SELECT 1 FROM jsonb_array_elements(p_rows) AS r(value)
            CROSS JOIN LATERAL jsonb_each(r.value->'metrics') AS m(name, val)
            WHERE jsonb_typeof(m.val) NOT IN ('number', 'null')
        ) THEN
            RAISE EXCEPTION 'INVALID_METRIC_VALUE' USING ERRCODE = '22023';
        END IF;

        DELETE FROM public.merchant_rc_metric_days
        WHERE stream_id = v_stream.id AND date BETWEEN v_job.start_date AND v_job.end_date;

        INSERT INTO public.merchant_rc_metric_days (stream_id, date, published_fence, collected_at, coverage)
        SELECT v_stream.id, v_job.start_date + n, p_fence, v_now, p_coverage
        FROM generate_series(0, v_job.end_date - v_job.start_date) AS n;

        INSERT INTO public.merchant_rc_metric_rows (stream_id, date, dimensions, dimension_key, metrics, product_id)
        SELECT v_stream.id, r.date, r.dimensions, sha256(convert_to(r.dimensions::text, 'UTF8')), r.metrics, r."productId"
        FROM jsonb_to_recordset(p_rows) AS r(date date, dimensions jsonb, metrics jsonb, "productId" bigint);
    END IF;

    UPDATE public.merchant_rc_metric_jobs
    SET state = p_state, finished_at = v_now, reported_rows = jsonb_array_length(p_rows),
        calls = p_calls, coverage = p_coverage, error_code = p_error_code
    WHERE id = p_job_id;

    UPDATE public.merchant_rc_metric_streams
    SET active_job_id = NULL,
        last_complete_at = CASE WHEN p_state = 'succeeded' THEN v_now ELSE last_complete_at END,
        last_complete_start = CASE WHEN p_state = 'succeeded' THEN v_job.start_date ELSE last_complete_start END,
        last_complete_end = CASE WHEN p_state = 'succeeded' THEN v_job.end_date ELSE last_complete_end END
    WHERE id = v_stream.id;

    RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.begin_merchant_rc_metric_collection(text, text, text, integer, date, date)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finish_merchant_rc_metric_collection(uuid, bigint, text, jsonb, jsonb, integer, text)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.begin_merchant_rc_metric_collection(text, text, text, integer, date, date)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.finish_merchant_rc_metric_collection(uuid, bigint, text, jsonb, jsonb, integer, text)
    TO service_role;

COMMIT;
