BEGIN;
SELECT pg_advisory_xact_lock(hashtext('merchant_3_beta:recalculate'));
SELECT setval(
    'public.merchant_intelligence_recalc_seq',
    greatest(
        (SELECT allocated_generation FROM public.merchant_rc_recalc_state WHERE singleton),
        (SELECT last_value FROM public.merchant_intelligence_recalc_seq)
    )
);
DROP FUNCTION public.read_merchant_rc_recalc_evidence();
DROP FUNCTION public.begin_merchant_intelligence_recalculation();
DROP FUNCTION public.commit_merchant_rc_recalculation(text, timestamptz, jsonb, jsonb, jsonb, bigint[], bigint, text[], bigint);
DROP FUNCTION public.commit_merchant_intelligence_recalculation(text, timestamptz, jsonb, jsonb, jsonb, bigint[], bigint, text[]);
DROP FUNCTION public.merchant_rc_commit_recalc_internal(text, timestamptz, jsonb, jsonb, jsonb, bigint[], bigint, text[], bigint);
ALTER FUNCTION public.merchant_beta_begin_recalc_internal() RENAME TO begin_merchant_intelligence_recalculation;
ALTER FUNCTION public.merchant_beta_commit_recalc_internal(text, timestamptz, jsonb, jsonb, jsonb, bigint[], bigint, text[])
    RENAME TO commit_merchant_intelligence_recalculation;
GRANT EXECUTE ON FUNCTION public.begin_merchant_intelligence_recalculation(),
    public.commit_merchant_intelligence_recalculation(text, timestamptz, jsonb, jsonb, jsonb, bigint[], bigint, text[])
    TO service_role;
DROP TRIGGER merchant_rc_catalog_revision ON public.produtos;
DROP TRIGGER merchant_rc_categories_revision ON public.categorias;
DROP TRIGGER merchant_rc_shipping_revision ON public.shipping_policies;
DROP TRIGGER merchant_rc_status_revision ON public.merchant_product_status;
DROP TRIGGER merchant_rc_issues_revision ON public.merchant_issues;
DROP TRIGGER merchant_rc_integration_revision ON public.merchant_integrations;
DROP TRIGGER merchant_rc_sync_revision ON public.merchant_sync_jobs;
DROP TRIGGER merchant_rc_metrics_revision ON public.merchant_rc_metric_days;
DROP TRIGGER merchant_rc_identity_revision ON public.merchant_rc_product_identities;
DROP FUNCTION public.merchant_rc_bump_evidence_revision();
DROP TABLE public.merchant_rc_recalc_state;
COMMIT;
