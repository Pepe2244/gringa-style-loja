BEGIN;
DROP FUNCTION IF EXISTS public.release_merchant_rc_shipping_call(uuid);
DROP FUNCTION IF EXISTS public.claim_merchant_rc_shipping_call(text,text,integer);
DROP FUNCTION IF EXISTS public.transition_merchant_rc_logistics(uuid,integer,text,text);
DROP FUNCTION IF EXISTS public.import_merchant_rc_logistics(uuid,jsonb);
DROP TABLE IF EXISTS public.merchant_rc_shipping_call_budget;
DROP TABLE IF EXISTS public.merchant_rc_logistics_evidence;
COMMIT;
