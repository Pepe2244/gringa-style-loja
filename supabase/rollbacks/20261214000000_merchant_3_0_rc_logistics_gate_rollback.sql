BEGIN;
DROP FUNCTION IF EXISTS public.revoke_merchant_rc_logistics(uuid,integer,text,text);
DROP FUNCTION IF EXISTS public.read_merchant_rc_recalc_logistics_evidence();
DROP FUNCTION IF EXISTS public.read_merchant_rc_approved_logistics(bigint[]);
DROP TRIGGER IF EXISTS merchant_rc_logistics_revision ON public.merchant_rc_logistics_evidence;
ALTER TABLE public.merchant_rc_logistics_evidence
    DROP CONSTRAINT IF EXISTS merchant_rc_logistics_revocation_metadata,
    DROP COLUMN IF EXISTS revocation_reason,
    DROP COLUMN IF EXISTS revoked_by,
    DROP COLUMN IF EXISTS revoked_at;
COMMIT;
