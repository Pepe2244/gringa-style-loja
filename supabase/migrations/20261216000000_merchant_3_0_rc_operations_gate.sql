BEGIN;

CREATE TABLE public.merchant_rc_collection_budget (
    job_id uuid PRIMARY KEY REFERENCES public.merchant_rc_metric_jobs(id) ON DELETE CASCADE,
    source text NOT NULL,
    property text NOT NULL,
    fence bigint NOT NULL CHECK (fence > 0),
    reserved_calls integer NOT NULL CHECK (reserved_calls BETWEEN 2 AND 35),
    actual_calls integer CHECK (actual_calls BETWEEN 0 AND reserved_calls),
    reserved_at timestamptz NOT NULL,
    expires_at timestamptz NOT NULL CHECK (expires_at > reserved_at),
    settled_at timestamptz,
    CHECK ((settled_at IS NULL) = (actual_calls IS NULL))
);
CREATE INDEX merchant_rc_collection_budget_charged
    ON public.merchant_rc_collection_budget ((coalesce(settled_at, expires_at)));

CREATE TABLE public.merchant_rc_scheduler_slots (
    slot_at timestamptz PRIMARY KEY,
    task text NOT NULL CHECK (task IN ('collect', 'official_sync', 'recalculate', 'conversions', 'retention', 'beta_retention', 'alerts')),
    claim_id uuid NOT NULL,
    lease_expires_at timestamptz NOT NULL,
    completed_at timestamptz,
    outcome boolean,
    CHECK ((completed_at IS NULL) = (outcome IS NULL))
);

ALTER TABLE public.merchant_rc_collection_budget ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.merchant_rc_scheduler_slots ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.merchant_rc_collection_budget, public.merchant_rc_scheduler_slots
    FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.reserve_merchant_rc_metric_collection(
    p_source text, p_dataset text, p_property text, p_version integer, p_start_date date, p_end_date date,
    p_calls integer
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    v_now timestamptz;
    v_lease jsonb;
    v_counts record;
    v_source_minute integer;
    v_source_hour integer;
    v_source_day integer;
BEGIN
    IF current_setting('role', true) NOT IN ('none', 'service_role') THEN
        RAISE EXCEPTION 'ROLE_REQUIRED' USING ERRCODE = '42501';
    END IF;
    IF p_calls IS NULL OR p_calls NOT BETWEEN 2 AND 35 OR p_source IS NULL
       OR p_source NOT IN ('merchant_reports', 'search_console', 'ga4')
       OR p_property IS NULL OR length(btrim(p_property)) NOT BETWEEN 1 AND 512 THEN
        RAISE EXCEPTION 'INVALID_METRIC_BUDGET' USING ERRCODE = '22023';
    END IF;

    -- Reserve every possible outgoing call in one transaction. No per-call RPC is needed.
    PERFORM pg_advisory_xact_lock(71230, 3);
    v_now := clock_timestamp();

    DELETE FROM public.merchant_rc_collection_budget
        WHERE coalesce(settled_at, expires_at) < v_now - interval '2 days';

    SELECT
        count(*) FILTER (WHERE settled_at IS NULL AND expires_at > v_now) AS active,
        count(*) FILTER (WHERE settled_at IS NULL AND expires_at > v_now AND source = p_source AND property = p_property) AS active_property,
        coalesce(sum(units) FILTER (WHERE charged_at > v_now - interval '1 minute'), 0) AS global_minute,
        coalesce(sum(units) FILTER (WHERE charged_at > v_now - interval '1 hour'), 0) AS global_hour,
        coalesce(sum(units), 0) AS global_day,
        coalesce(sum(units) FILTER (WHERE source = p_source AND charged_at > v_now - interval '1 minute'), 0) AS source_minute,
        coalesce(sum(units) FILTER (WHERE source = p_source AND charged_at > v_now - interval '1 hour'), 0) AS source_hour,
        coalesce(sum(units) FILTER (WHERE source = p_source), 0) AS source_day,
        coalesce(sum(units) FILTER (WHERE source = p_source AND property = p_property AND charged_at > v_now - interval '1 minute'), 0) AS property_minute,
        coalesce(sum(units) FILTER (WHERE source = p_source AND property = p_property AND charged_at > v_now - interval '1 hour'), 0) AS property_hour,
        coalesce(sum(units) FILTER (WHERE source = p_source AND property = p_property), 0) AS property_day
    INTO v_counts
    FROM (
        SELECT source, property, settled_at, expires_at,
               coalesce(actual_calls, reserved_calls) AS units,
               coalesce(settled_at, expires_at) AS charged_at
        FROM public.merchant_rc_collection_budget
        WHERE coalesce(settled_at, expires_at) > v_now - interval '1 day'
    ) AS chargeable;

    IF v_counts.active >= 2 OR v_counts.active_property >= 1 THEN
        RETURN jsonb_build_object('state', 'busy', 'retry_after_seconds', 90);
    END IF;

    v_source_minute := CASE WHEN p_source = 'search_console' THEN 35 ELSE 70 END;
    v_source_hour := CASE WHEN p_source = 'search_console' THEN 70 ELSE 105 END;
    v_source_day := CASE WHEN p_source = 'search_console' THEN 210 ELSE 350 END;
    IF v_counts.global_day + p_calls > 840 OR v_counts.source_day + p_calls > v_source_day
        OR v_counts.property_day + p_calls > 175 THEN
        RETURN jsonb_build_object('state', 'budget_exhausted', 'retry_after_seconds', 86490);
    END IF;
    IF v_counts.global_hour + p_calls > 210 OR v_counts.source_hour + p_calls > v_source_hour
        OR v_counts.property_hour + p_calls > 70 THEN
        RETURN jsonb_build_object('state', 'budget_exhausted', 'retry_after_seconds', 3690);
    END IF;
    IF v_counts.global_minute + p_calls > 70 OR v_counts.source_minute + p_calls > v_source_minute
        OR v_counts.property_minute + p_calls > 35 THEN
        RETURN jsonb_build_object('state', 'budget_exhausted', 'retry_after_seconds', 150);
    END IF;

    v_lease := public.begin_merchant_rc_metric_collection(p_source, p_dataset, p_property, p_version, p_start_date, p_end_date);
    IF v_lease IS NULL THEN RETURN jsonb_build_object('state', 'busy', 'retry_after_seconds', 90); END IF;

    v_now := clock_timestamp();
    UPDATE public.merchant_rc_metric_jobs SET lease_expires_at = v_now + interval '90 seconds'
        WHERE id = (v_lease->>'job_id')::uuid;
    INSERT INTO public.merchant_rc_collection_budget(job_id, source, property, fence, reserved_calls, reserved_at, expires_at)
    VALUES ((v_lease->>'job_id')::uuid, p_source, p_property, (v_lease->>'fence')::bigint,
        p_calls, v_now, v_now + interval '90 seconds');
    RETURN v_lease || jsonb_build_object('state', 'reserved', 'reserved_calls', p_calls);
END;
$$;

CREATE FUNCTION public.finish_merchant_rc_budgeted_collection(
    p_job_id uuid, p_fence bigint, p_state text, p_rows jsonb, p_coverage jsonb, p_calls integer, p_error_code text
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    v_lease public.merchant_rc_collection_budget%ROWTYPE;
    v_published boolean;
    v_now timestamptz;
BEGIN
    IF current_setting('role', true) NOT IN ('none', 'service_role') THEN
        RAISE EXCEPTION 'ROLE_REQUIRED' USING ERRCODE = '42501';
    END IF;
    PERFORM pg_advisory_xact_lock(71230, 3);
    SELECT * INTO v_lease FROM public.merchant_rc_collection_budget
        WHERE job_id = p_job_id AND fence = p_fence FOR UPDATE;
    IF NOT FOUND THEN RETURN false; END IF;
    IF p_calls IS NULL OR p_calls NOT BETWEEN 0 AND v_lease.reserved_calls THEN
        RAISE EXCEPTION 'INVALID_METRIC_BUDGET_SETTLEMENT' USING ERRCODE = '22023';
    END IF;

    v_now := clock_timestamp();
    IF v_lease.settled_at IS NOT NULL THEN
        RETURN v_lease.actual_calls = p_calls AND EXISTS (
            SELECT 1 FROM public.merchant_rc_metric_jobs WHERE id = p_job_id AND state = p_state
        );
    END IF;
    IF v_lease.expires_at <= v_now THEN
        -- Outcome unknown. Keep the entire reservation charged through the accounting windows.
        RETURN false;
    END IF;

    v_published := public.finish_merchant_rc_metric_collection(
        p_job_id, p_fence, p_state, p_rows, p_coverage, p_calls, p_error_code
    );
    UPDATE public.merchant_rc_collection_budget SET actual_calls = p_calls, settled_at = v_now
        WHERE job_id = p_job_id;
    RETURN v_published;
END;
$$;

CREATE FUNCTION public.claim_merchant_rc_scheduler_slot(p_slot_at timestamptz, p_task text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    v_now timestamptz;
    v_token uuid;
BEGIN
    IF current_setting('role', true) NOT IN ('none', 'service_role') THEN
        RAISE EXCEPTION 'ROLE_REQUIRED' USING ERRCODE = '42501';
    END IF;
    PERFORM pg_advisory_xact_lock(71230, 4);
    v_now := clock_timestamp();
    IF p_slot_at IS NULL OR p_slot_at <> date_trunc('hour', p_slot_at, 'UTC')
       OR p_slot_at < v_now - interval '2 hours' OR p_slot_at > v_now + interval '1 minute'
       OR p_task IS NULL
       OR p_task NOT IN ('collect', 'official_sync', 'recalculate', 'conversions', 'retention', 'beta_retention', 'alerts') THEN
        RAISE EXCEPTION 'INVALID_SCHEDULER_SLOT' USING ERRCODE = '22023';
    END IF;

    DELETE FROM public.merchant_rc_scheduler_slots WHERE slot_at < v_now - interval '7 days';
    IF EXISTS (SELECT 1 FROM public.merchant_rc_scheduler_slots
        WHERE slot_at <> p_slot_at AND completed_at IS NULL AND lease_expires_at > v_now) THEN
        RETURN NULL;
    END IF;
    INSERT INTO public.merchant_rc_scheduler_slots AS existing (slot_at, task, claim_id, lease_expires_at)
    VALUES (p_slot_at, p_task, gen_random_uuid(), v_now + interval '15 minutes')
    ON CONFLICT (slot_at) DO UPDATE SET claim_id = excluded.claim_id, lease_expires_at = excluded.lease_expires_at
        WHERE existing.task = excluded.task AND existing.completed_at IS NULL
            AND existing.lease_expires_at <= v_now
        RETURNING claim_id INTO v_token;
    RETURN v_token;
END;
$$;

CREATE FUNCTION public.finish_merchant_rc_scheduler_slot(p_slot_at timestamptz, p_claim_id uuid, p_outcome boolean)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    IF current_setting('role', true) NOT IN ('none', 'service_role') THEN
        RAISE EXCEPTION 'ROLE_REQUIRED' USING ERRCODE = '42501';
    END IF;
    IF p_outcome IS NULL THEN RAISE EXCEPTION 'INVALID_SCHEDULER_OUTCOME' USING ERRCODE = '22023'; END IF;
    UPDATE public.merchant_rc_scheduler_slots SET completed_at = clock_timestamp(), outcome = p_outcome
    WHERE slot_at = p_slot_at AND claim_id = p_claim_id AND completed_at IS NULL AND lease_expires_at > clock_timestamp();
    RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.reserve_merchant_rc_metric_collection(text, text, text, integer, date, date, integer),
    public.finish_merchant_rc_budgeted_collection(uuid, bigint, text, jsonb, jsonb, integer, text),
    public.claim_merchant_rc_scheduler_slot(timestamptz, text),
    public.finish_merchant_rc_scheduler_slot(timestamptz, uuid, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reserve_merchant_rc_metric_collection(text, text, text, integer, date, date, integer),
    public.finish_merchant_rc_budgeted_collection(uuid, bigint, text, jsonb, jsonb, integer, text),
    public.claim_merchant_rc_scheduler_slot(timestamptz, text),
    public.finish_merchant_rc_scheduler_slot(timestamptz, uuid, boolean) TO service_role;

COMMIT;
