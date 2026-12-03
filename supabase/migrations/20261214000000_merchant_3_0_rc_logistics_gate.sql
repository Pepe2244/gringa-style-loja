BEGIN;

ALTER TABLE public.merchant_rc_logistics_evidence
    ADD COLUMN revoked_at timestamptz,
    ADD COLUMN revoked_by text,
    ADD COLUMN revocation_reason text,
    ADD CONSTRAINT merchant_rc_logistics_revocation_metadata CHECK ((
        (revoked_at IS NULL AND revoked_by IS NULL AND revocation_reason IS NULL) OR
        (state = 'superseded' AND revoked_at >= validated_at AND
         length(btrim(revoked_by)) BETWEEN 2 AND 80 AND length(btrim(revocation_reason)) BETWEEN 3 AND 400)
    ) IS TRUE);

CREATE TRIGGER merchant_rc_logistics_revision
AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON public.merchant_rc_logistics_evidence
FOR EACH STATEMENT EXECUTE FUNCTION public.merchant_rc_bump_evidence_revision();

CREATE FUNCTION public.read_merchant_rc_approved_logistics(p_product_ids bigint[] DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $$
    SELECT coalesce(jsonb_object_agg(product_id, evidence), '{}'::jsonb)
    FROM (
        SELECT product_id, jsonb_agg(jsonb_build_object(
            'id', id, 'attribute', attribute, 'state', state, 'provenance', provenance,
            'revision', revision, 'canonical_value', canonical_value
        ) ORDER BY attribute) AS evidence
        FROM public.merchant_rc_logistics_evidence
        WHERE state = 'approved' AND (p_product_ids IS NULL OR product_id = ANY(p_product_ids))
        GROUP BY product_id
    ) approved;
$$;

CREATE FUNCTION public.read_merchant_rc_recalc_logistics_evidence()
RETURNS jsonb LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $$
    SELECT public.read_merchant_rc_recalc_evidence() || jsonb_build_object(
        'approvedLogistics', public.read_merchant_rc_approved_logistics()
    );
$$;

CREATE FUNCTION public.revoke_merchant_rc_logistics(
    p_id uuid, p_expected_revision integer, p_reviewer text, p_reason text
) RETURNS boolean LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_product bigint;
    v_attribute text;
BEGIN
    IF current_user <> 'service_role' THEN
        RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
    END IF;
    IF p_id IS NULL OR p_expected_revision IS NULL OR p_expected_revision < 1 OR
        p_reviewer IS NULL OR length(btrim(p_reviewer)) NOT BETWEEN 2 AND 80 OR
        p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 3 AND 400
    THEN RAISE EXCEPTION 'invalid_revocation' USING ERRCODE = '22023'; END IF;

    SELECT product_id INTO v_product FROM public.merchant_rc_logistics_evidence WHERE id = p_id;
    IF NOT FOUND THEN RETURN false; END IF;
    -- Serialize with approval and keep revocation separate from replacement in the history.
    PERFORM pg_advisory_xact_lock(hashtextextended('merchant_rc_logistics_product:' || v_product::text, 0));
    UPDATE public.merchant_rc_logistics_evidence
    SET state = 'superseded', revision = revision + 1,
        revoked_at = clock_timestamp(), revoked_by = btrim(p_reviewer), revocation_reason = btrim(p_reason)
    WHERE id = p_id AND state = 'approved' AND revision = p_expected_revision
    RETURNING attribute INTO v_attribute;
    IF NOT FOUND THEN RETURN false; END IF;

    INSERT INTO public.audit_logs(actor,action,entity_type,entity_id,before_state,after_state,metadata)
    VALUES ('admin_session','merchant_rc_logistics_revoke','merchant_rc_logistics',p_id::text,
        jsonb_build_object('state','approved','revision',p_expected_revision),
        jsonb_build_object('state','revoked','revision',p_expected_revision + 1),
        jsonb_build_object('product_id',v_product,'attribute',v_attribute));
    RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.read_merchant_rc_approved_logistics(bigint[]),
    public.read_merchant_rc_recalc_logistics_evidence(), public.revoke_merchant_rc_logistics(uuid,integer,text,text)
FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_merchant_rc_approved_logistics(bigint[]),
    public.read_merchant_rc_recalc_logistics_evidence(), public.revoke_merchant_rc_logistics(uuid,integer,text,text)
TO service_role;

COMMIT;
