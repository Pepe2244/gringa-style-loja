import assert from 'node:assert/strict';
import test from 'node:test';
import { isolatedPsql } from '../scripts/verify-merchant-rc-postgres.mjs';

const skip = !process.env.MERCHANT_RC_PG_CONTAINER;
const transactions = (sql: string) => isolatedPsql('BEGIN; SET LOCAL ROLE service_role; ' + sql + ' ROLLBACK;');
const options = { skip: skip ? 'Defina MERCHANT_RC_PG_CONTAINER para executar contra o PostgreSQL isolado.' : false };

test('RC PostgreSQL: novas tabelas usam RLS e ACL reserva leitura de relatórios e operação', options, () => {
    const result = isolatedPsql(`
        SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind = 'r'
          AND (c.relname LIKE 'merchant_rc_%' OR c.relname IN ('merchant_order_attribution', 'merchant_conversion_outbox', 'merchant_conversion_audit'))
          AND (NOT c.relrowsecurity OR has_table_privilege('anon', c.oid, 'SELECT')
            OR has_table_privilege('authenticated', c.oid, 'INSERT'));
        SELECT has_function_privilege('anon','public.read_merchant_rc_operations()','EXECUTE'),
               has_function_privilege('authenticated','public.run_merchant_rc_retention(boolean,integer,integer)','EXECUTE'),
               has_function_privilege('service_role','public.read_merchant_rc_operations()','EXECUTE');
    `);
    assert.equal(result, '0\nf|f|t');
});

test('RC PostgreSQL: publicação idempotente, falha preserva métricas e retenção dry-run mantém histórico', options, () => {
    const result = transactions(`
        DO $body$
        DECLARE
            v_lease jsonb;
            v_second jsonb;
            v_day date := current_date - 460;
            v_rows jsonb := jsonb_build_array(jsonb_build_object('date', v_day::text,
                'dimensions', jsonb_build_object('campaign', 'QA isolated'),
                'metrics', jsonb_build_object('sessions', 0)));
        BEGIN
            v_lease := public.begin_merchant_rc_metric_collection('ga4', 'daily', '99999999', 1, v_day, v_day);
            IF public.begin_merchant_rc_metric_collection('ga4', 'daily', '99999999', 1, v_day, v_day) IS NOT NULL THEN
                RAISE EXCEPTION 'lease overlap';
            END IF;
            IF NOT public.finish_merchant_rc_metric_collection((v_lease->>'job_id')::uuid, (v_lease->>'fence')::bigint,
                'succeeded', v_rows, '{}', 2, null) THEN RAISE EXCEPTION 'publication failed'; END IF;
            v_second := public.begin_merchant_rc_metric_collection('ga4', 'daily', '99999999', 1, v_day, v_day);
            IF (v_second->>'fence')::bigint <= (v_lease->>'fence')::bigint THEN RAISE EXCEPTION 'non-monotonic fence'; END IF;
            IF public.finish_merchant_rc_metric_collection((v_lease->>'job_id')::uuid, (v_lease->>'fence')::bigint,
                'succeeded', v_rows, '{}', 2, null) THEN RAISE EXCEPTION 'stale lease accepted'; END IF;
            PERFORM public.finish_merchant_rc_metric_collection((v_second->>'job_id')::uuid, (v_second->>'fence')::bigint,
                'failed', '[]', '{}', 1, 'qa_failure');
            IF (public.run_merchant_rc_retention(true, 400, 90)->>'days')::int < 1 THEN RAISE EXCEPTION 'dry-run failed'; END IF;
            IF (SELECT count(*) FROM public.merchant_rc_metric_rows r JOIN public.merchant_rc_metric_streams s ON r.stream_id = s.id
                WHERE s.property = '99999999' AND r.metrics->>'sessions' = '0') <> 1 THEN RAISE EXCEPTION 'preserved zero lost'; END IF;
            PERFORM public.run_merchant_rc_retention(false, 400, 90);
            IF EXISTS (SELECT FROM public.merchant_rc_metric_rows r JOIN public.merchant_rc_metric_streams s ON r.stream_id = s.id
                WHERE s.property = '99999999') THEN RAISE EXCEPTION 'metric retention did not cascade'; END IF;
        END
        $body$;
        SELECT 'ok';
    `);
    assert.equal(result, 'ok');
});

test('RC PostgreSQL: avaliação operacional e leitura comercial executam SQL com service_role', options, () => {
    const result = transactions(`
        SELECT public.evaluate_merchant_rc_alerts(true)->>'state';
        SELECT public.evaluate_merchant_rc_alerts(false)->>'state';
        SELECT jsonb_typeof(public.read_merchant_rc_operations()->'jobs');
        SELECT jsonb_typeof(public.read_merchant_rc_commercial_evidence(null, null, null, current_date - 3, true)->'traffic');
    `);
    assert.equal(result, 'planned\nsucceeded\narray\narray');
});

test('RC PostgreSQL: matriz logística idempotente, revisão consistente e lease concorrente por chave', options, () => {
    const result = transactions(`
        DO $body$
        DECLARE
            v_id bigint;
            v_evidence uuid;
            v_import uuid := gen_random_uuid();
            v_claim jsonb;
            v_rows jsonb;
            v_key text := 'sq:superfrete:rc-qa:' || replace(gen_random_uuid()::text, '-', '');
        BEGIN
            INSERT INTO public.produtos (nome, preco) VALUES ('QA logistics isolated', 10) RETURNING id INTO v_id;
            v_rows := jsonb_build_array(jsonb_build_object('product_id', v_id,
                'attribute', 'package_weight', 'provenance', 'measured', 'quantity', 550, 'unit', 'g',
                'source', 'Medida sintética SQL', 'measurement_method', 'Fixture',
                'obtained_on', current_date));
            IF public.import_merchant_rc_logistics(v_import, v_rows) <> 1 THEN RAISE EXCEPTION 'matrix import'; END IF;
            IF public.import_merchant_rc_logistics(v_import, v_rows) <> 1 THEN RAISE EXCEPTION 'matrix replay'; END IF;
            SELECT id INTO STRICT v_evidence FROM public.merchant_rc_logistics_evidence WHERE import_id = v_import;
            IF NOT public.transition_merchant_rc_logistics(v_evidence, 1, 'in_review') THEN RAISE EXCEPTION 'review'; END IF;
            IF public.transition_merchant_rc_logistics(v_evidence, 1, 'approved', 'QA') THEN RAISE EXCEPTION 'stale revision'; END IF;
            IF NOT public.transition_merchant_rc_logistics(v_evidence, 2, 'approved', 'QA') THEN RAISE EXCEPTION 'approve'; END IF;
            IF (SELECT canonical_value FROM public.merchant_rc_logistics_evidence WHERE id = v_evidence) <> 0.55
            THEN RAISE EXCEPTION 'unit not normalized'; END IF;
            v_claim := public.claim_merchant_rc_shipping_call(v_key, 'superfrete', 1);
            IF v_claim->>'state' <> 'claimed' THEN RAISE EXCEPTION 'shipping lease claim'; END IF;
            IF public.claim_merchant_rc_shipping_call(v_key, 'superfrete', 1)->>'state' <> 'busy' THEN RAISE EXCEPTION 'shipping lease overlap'; END IF;
            PERFORM public.release_merchant_rc_shipping_call((v_claim->>'id')::uuid);
        END
        $body$;
        SELECT 'ok';
    `);
    assert.equal(result, 'ok');
});

test('RC PostgreSQL: o fence persiste para catálogo vazio e a revisão rejeita evidência alterada', options, () => {
    const result = transactions(`
        DO $body$
        DECLARE
            v_first jsonb := public.begin_merchant_intelligence_recalculation();
            v_second jsonb := public.begin_merchant_intelligence_recalculation();
            v_third jsonb;
            v_revision bigint := (public.read_merchant_rc_recalc_evidence()->>'revision')::bigint;
            v_committed jsonb;
        BEGIN
            v_committed := public.commit_merchant_rc_recalculation('rc_qa', now(), '[]', '[]', '[]',
                ARRAY[]::bigint[], (v_second->>'generation')::bigint, ARRAY[]::text[], v_revision);
            IF v_committed->>'committed' <> 'true' THEN RAISE EXCEPTION 'empty commit failed %', v_committed; END IF;
            v_committed := public.commit_merchant_rc_recalculation('rc_qa', now(), '[]', '[]', '[]',
                ARRAY[]::bigint[], (v_first->>'generation')::bigint, ARRAY[]::text[], v_revision);
            IF v_committed->>'reason' <> 'STALE_RECALCULATION_GENERATION' THEN RAISE EXCEPTION 'old generation accepted'; END IF;
            v_third := public.begin_merchant_intelligence_recalculation();
            INSERT INTO public.produtos (nome, preco) VALUES ('QA recalc isolated', 10);
            v_committed := public.commit_merchant_rc_recalculation('rc_qa', now(), '[]', '[]', '[]',
                ARRAY[]::bigint[], (v_third->>'generation')::bigint, ARRAY[]::text[], v_revision);
            IF v_committed->>'reason' <> 'RECALCULATION_EVIDENCE_CHANGED' THEN RAISE EXCEPTION 'old evidence accepted'; END IF;
        END
        $body$;
        SELECT 'ok';
    `);
    assert.equal(result, 'ok');
});
