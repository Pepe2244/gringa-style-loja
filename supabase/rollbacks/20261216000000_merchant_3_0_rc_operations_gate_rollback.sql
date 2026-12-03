BEGIN;
DROP FUNCTION public.finish_merchant_rc_scheduler_slot(timestamptz, uuid, boolean);
DROP FUNCTION public.claim_merchant_rc_scheduler_slot(timestamptz, text);
DROP FUNCTION public.finish_merchant_rc_budgeted_collection(uuid, bigint, text, jsonb, jsonb, integer, text);
DROP FUNCTION public.reserve_merchant_rc_metric_collection(text, text, text, integer, date, date, integer);
DROP TABLE public.merchant_rc_scheduler_slots, public.merchant_rc_collection_budget;
COMMIT;
