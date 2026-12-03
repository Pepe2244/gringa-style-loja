BEGIN;
DROP FUNCTION public.finish_merchant_rc_metric_collection(uuid, bigint, text, jsonb, jsonb, integer, text);
DROP FUNCTION public.begin_merchant_rc_metric_collection(text, text, text, integer, date, date);
DROP TABLE public.merchant_rc_product_identities, public.merchant_rc_metric_rows,
    public.merchant_rc_metric_days, public.merchant_rc_metric_jobs, public.merchant_rc_metric_streams;
COMMIT;
