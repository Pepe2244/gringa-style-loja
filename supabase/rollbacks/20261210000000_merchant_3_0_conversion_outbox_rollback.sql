-- Disable both conversion flags, stop any local processing and back up the three tables first.
-- Confirmed/cancelled statuses on pedidos are commercial facts and remain in place.
BEGIN;
DROP FUNCTION public.merchant_conversion_revenue(date, date);
DROP FUNCTION public.merchant_conversion_advance(bigint, integer, text, text);
DROP FUNCTION public.merchant_conversion_claim(text, boolean);
DROP FUNCTION public.merchant_conversion_admin(text, text, numeric);
DROP TABLE public.merchant_conversion_audit;
DROP TABLE public.merchant_conversion_outbox;
DROP TABLE public.merchant_order_attribution;
COMMIT;
