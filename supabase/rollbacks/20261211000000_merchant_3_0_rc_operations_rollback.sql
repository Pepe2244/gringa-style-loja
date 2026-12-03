BEGIN;
DROP FUNCTION public.read_merchant_rc_operations();
DROP FUNCTION IF EXISTS public.read_merchant_rc_product_ranking(text, date, date);
DROP FUNCTION public.run_merchant_rc_retention(boolean, integer, integer);
DROP FUNCTION public.evaluate_merchant_rc_alerts(boolean);
DROP TABLE public.merchant_rc_operational_alerts;
ALTER TABLE public.merchant_rc_metric_rows DROP COLUMN dimension_search;
COMMIT;
