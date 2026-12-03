BEGIN;
DROP FUNCTION public.read_merchant_rc_commercial_evidence(text, text, text, date, boolean);
DROP TRIGGER merchant_rc_sales_revision ON public.merchant_conversion_outbox;
COMMIT;
