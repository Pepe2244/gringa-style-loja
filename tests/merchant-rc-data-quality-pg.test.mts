import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import test from 'node:test';
import { isolatedPsql, qaContainer } from '../scripts/verify-merchant-rc-postgres.mjs';

const options = { skip: !process.env.MERCHANT_RC_PG_CONTAINER };
const transaction = (query: string) => isolatedPsql('BEGIN; ' + query + ' ROLLBACK;');

test('Final Gate RC04 PostgreSQL: scoped publication, attempts, maturity and filtered rows', options, () => {
    const result = transaction(`
        DO $$ DECLARE
            v_stream bigint;
            old_day date := current_date - 60;
            new_day date := current_date - 7;
        BEGIN
            INSERT INTO public.merchant_rc_metric_streams(source,dataset,property,version,fence,last_complete_at,last_complete_start,last_complete_end)
            VALUES ('search_console','daily','qa-report.test',1,3,now(),new_day,new_day) RETURNING id INTO v_stream;
            INSERT INTO public.merchant_rc_metric_days (stream_id,date,published_fence,collected_at,coverage)
            VALUES (v_stream,old_day,1,(old_day + 5)::timestamp AT TIME ZONE 'UTC','{}'),
                   (v_stream,old_day+1,1,(old_day + 2)::timestamp AT TIME ZONE 'UTC','{}'),
                   (v_stream,new_day,3,now(),'{}');
            INSERT INTO public.merchant_rc_metric_rows(stream_id,date,dimension_key,dimensions,metrics)
            VALUES (v_stream,old_day,sha256(convert_to('a','UTF8')),'{"query":"QA literal_%" }','{"clicks":2}'),
                   (v_stream,old_day+1,sha256(convert_to('b','UTF8')),'{"query":"QA premature"}','{"clicks":100}');
            INSERT INTO public.merchant_rc_metric_jobs(stream_id,fence,start_date,end_date,state,started_at,lease_expires_at,finished_at)
            VALUES (v_stream,2,old_day+1,old_day+1,'partial',now()-interval '1 day',now(),now()),
                   (v_stream,3,new_day,new_day,'succeeded',now(),now()+interval '1 minute',now());
        END $$;
        SET LOCAL ROLE service_role;
        DO $$ DECLARE
            old_day date := current_date - 60;
            hist jsonb := public.read_merchant_rc_metric_period('search_console','daily','qa-report.test',1,
                old_day,old_day,1,20,NULL,'literal_%',true,NULL);
            overlap jsonb := public.read_merchant_rc_metric_period('search_console','daily','qa-report.test',1,
                old_day,old_day+1,1,20,NULL,NULL,true,NULL);
        BEGIN
            IF (hist->>'daysConsolidated')::integer <> 1 OR hist->>'latestCollectedOn' <> old_day::text
               OR (hist->>'lastCompleteAt')::timestamptz >= now() - interval '50 days'
               OR (hist->>'total')::integer <> 1 OR hist->'rows'->0->>'quality' <> 'consolidated'
               OR hist->>'lastState' IS NOT NULL THEN RAISE EXCEPTION 'historical coverage or scope mismatch'; END IF;
            IF (overlap->>'daysConsolidated')::integer <> 1 OR (overlap->>'daysStale')::integer <> 1
               OR (overlap->>'daysObserved')::integer <> 2 OR overlap->>'lastState' <> 'partial'
               OR overlap->'rows'->0->>'quality' <> 'reprocess' THEN RAISE EXCEPTION 'overlap or consolidation mismatch'; END IF;
            IF public.merchant_rc_metric_maturity_at('search_console','provisional_daily',old_day,'{}') IS NOT NULL
               OR public.merchant_rc_metric_maturity_at('ga4','daily',date '2026-11-08','{"timezone":"America/Sao_Paulo"}') <>
                    '2026-11-11 03:00:00+00'::timestamptz
               OR public.merchant_rc_metric_maturity_at('merchant_reports','organic_conversions',date '2026-11-08','{}') <>
                    '2026-11-16 12:00:00+00'::timestamptz THEN RAISE EXCEPTION 'source-specific maturity mismatch'; END IF;
        END $$;
        SELECT 'scoped period ok';
    `);
    assert.equal(result, 'scoped period ok');
});

test('Final Gate RC04 PostgreSQL: a newer publication cannot validate immature commercial rows', options, () => {
    const result = transaction(`
        DO $$ DECLARE
            v_stream bigint; v_product bigint; d date;
            cutoff date := current_date - 6;
        BEGIN
            INSERT INTO public.produtos(nome,preco) VALUES ('QA consolidated product',35) RETURNING id INTO v_product;
            INSERT INTO public.merchant_rc_metric_streams(source,dataset,property,version) VALUES
            ('merchant_reports','product','800091511',1) RETURNING id INTO v_stream;
            FOR d IN SELECT cutoff - offset_day FROM generate_series(0,27) offset_day LOOP
                INSERT INTO public.merchant_rc_metric_days(stream_id,date,published_fence,collected_at,coverage) VALUES
                (v_stream,d,1,CASE WHEN d >= cutoff - 20 THEN now() ELSE d::timestamp AT TIME ZONE 'UTC' END,'{}');
                INSERT INTO public.merchant_rc_metric_rows(stream_id,date,product_id,dimension_key,dimensions,metrics) VALUES
                (v_stream,d,v_product,sha256(convert_to('qa-id','UTF8')),
                    '{"marketingMethod":"ORGANIC","storeType":"ONLINE_STORE","customerCountryCode":"BR"}',
                    jsonb_build_object('impressions',CASE WHEN d >= cutoff - 20 THEN 20 ELSE 10000 END,'clicks',1));
            END LOOP;
        END $$;
        SET LOCAL ROLE service_role;
        DO $$ DECLARE
            report jsonb := public.read_merchant_rc_commercial_evidence('800091511',null,null,current_date-6,false);
        BEGIN
            IF (report->'coverage'->'merchant_reports'->>'current_days')::int <> 21
               OR (report->'coverage'->'merchant_reports'->>'current_published_days')::int <> 28
               OR (report->'traffic'->0->>'impressions')::int <> 420
               OR (report->'traffic'->0->>'observed_days')::int <> 21 THEN
                RAISE EXCEPTION 'stale metric rows entered commercial score input';
            END IF;
        END $$;
        SELECT 'eligible metric rows ok';
    `);
    assert.equal(result, 'eligible metric rows ok');
});

const setupOrder = (orderCode: string) => `
    SET LOCAL ROLE service_role;
    DO $$ DECLARE
        v_product bigint; v_order bigint;
    BEGIN
        INSERT INTO public.produtos(nome,preco) VALUES ('QA confirmed sale',40) RETURNING id INTO v_product;
        INSERT INTO public.pedidos(codigo_pedido,cliente_nome,cliente_telefone,itens,subtotal,total,metodo_pagamento)
        VALUES ('${orderCode}','QA','00000000',jsonb_build_array(jsonb_build_object('produto_id',v_product,'quantidade',1,'preco_unitario',40)),
            40,40,'pix') RETURNING id INTO v_order;
        INSERT INTO public.merchant_order_attribution(order_id,consent_ref,ga4_client_id) VALUES (v_order,gen_random_uuid(),'1234.5678');
        PERFORM public.merchant_conversion_admin('${orderCode}','confirm',40);
        PERFORM public.merchant_conversion_claim('${orderCode}',false);
    END $$;
`;

test('Final Gate RC07 PostgreSQL: revenue, product conversion and transport honor payment and cancellation', options, () => {
    const orderCode = 'GS-QAGATE-15007';
    const result = transaction(`
        ${setupOrder(orderCode)}
        DO $$ DECLARE
            v_order bigint := (SELECT id FROM public.pedidos WHERE codigo_pedido='${orderCode}');
            today_sp date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
            v_product bigint := (SELECT (itens->0->>'produto_id')::bigint FROM public.pedidos WHERE id=v_order);
            v_revision bigint;
            confirmed_sales bigint := (public.merchant_conversion_revenue(today_sp,today_sp)->>'confirmedSales')::bigint;
        BEGIN
            IF NOT EXISTS (
                SELECT 1 FROM jsonb_array_elements(public.read_merchant_rc_commercial_evidence(null,null,null,today_sp,true)->'sales') s
                WHERE (s->>'product_id')::bigint = v_product AND (s->>'confirmed')::int = 1
            ) THEN RAISE EXCEPTION 'missing product conversion'; END IF;
            v_revision := (public.read_merchant_rc_recalc_evidence()->>'revision')::bigint;
            UPDATE public.pedidos SET status_pagamento='pendente' WHERE id=v_order;
            IF (public.merchant_conversion_revenue(today_sp,today_sp)->>'confirmedSales')::bigint <> confirmed_sales-1
               OR EXISTS (SELECT 1 FROM jsonb_array_elements(public.read_merchant_rc_commercial_evidence(null,null,null,today_sp,true)->'sales') s
                   WHERE (s->>'product_id')::bigint = v_product)
               OR public.merchant_conversion_advance(v_order,1,'validated')
               OR (public.read_merchant_rc_recalc_evidence()->>'revision')::bigint <= v_revision THEN
                RAISE EXCEPTION 'payment change led to divergent commercial evidence or an authorized transmission';
            END IF;
            UPDATE public.pedidos SET status_pagamento='pago' WHERE id=v_order;
            IF NOT public.merchant_conversion_advance(v_order,1,'validated') THEN
                RAISE EXCEPTION 'paid order should validate before cancellation';
            END IF;
            UPDATE public.pedidos SET status_pagamento='pendente' WHERE id=v_order;
            IF public.merchant_conversion_advance(v_order,1,'sent') THEN
                RAISE EXCEPTION 'old validation authorized dispatch after payment changed';
            END IF;
            UPDATE public.pedidos SET status_pagamento='pago' WHERE id=v_order;
            PERFORM public.merchant_conversion_admin('${orderCode}','cancel');
            UPDATE public.pedidos SET status_pagamento='pago' WHERE id=v_order;
            IF EXISTS (SELECT 1 FROM public.merchant_rc_confirmed_sales WHERE order_id=v_order)
               OR public.merchant_conversion_advance(v_order,1,'sent')
               OR public.merchant_conversion_claim('${orderCode}',true) IS NOT NULL THEN
                RAISE EXCEPTION 'reconciled cancelled order revived';
            END IF;
        END $$;
        SELECT 'confirmed sales ok';
    `);
    assert.equal(result, 'confirmed sales ok');
});

test('Final Gate RC07 PostgreSQL: concurrent payment modification blocks stale dispatch', options, async () => {
    const orderCode = 'GS-QAGATE-15008';
    // isolatedPsql validates the expected container name and network mode before setup.
    const orderId = isolatedPsql(`BEGIN;${setupOrder(orderCode)} COMMIT;
        SELECT id FROM public.pedidos WHERE codigo_pedido='${orderCode}';`);
    assert.match(orderId, /^\d+$/);
    const holder = spawn('docker', ['exec', '-i', qaContainer, 'psql', '-X', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-Atq']);
    holder.stdout.resume();
    holder.stderr.resume();
    const closed = new Promise<number | null>((resolve, reject) => {
        holder.once('error', reject);
        holder.once('close', resolve);
    });
    holder.stdin.end(`BEGIN; SET LOCAL ROLE service_role;
        UPDATE public.pedidos SET status_pagamento='pendente' WHERE id=${orderId};
        SELECT pg_advisory_xact_lock(1500822); SELECT pg_sleep(4); COMMIT;`);
    try {
        let held = false;
        for (let attempt = 0; attempt < 12 && !held; attempt++) {
            held = isolatedPsql("SELECT EXISTS (SELECT 1 FROM pg_locks WHERE locktype='advisory' AND objid=1500822 AND granted);") === 't';
            if (!held) await new Promise((resolve) => setTimeout(resolve, 80));
        }
        assert.equal(held, true);
        assert.equal(isolatedPsql(`SET ROLE service_role; SELECT public.merchant_conversion_advance(${orderId},1,'validated');`), 'f');
        assert.equal(await closed, 0);
    } finally {
        await closed;
        isolatedPsql(`BEGIN;
            DELETE FROM public.merchant_conversion_audit WHERE order_id=${orderId};
            DELETE FROM public.merchant_conversion_outbox WHERE order_id=${orderId};
            WITH test_product AS (DELETE FROM public.pedidos WHERE id=${orderId} RETURNING (itens->0->>'produto_id')::bigint AS id)
            DELETE FROM public.produtos WHERE id IN (SELECT id FROM test_product);
            COMMIT;`);
    }
});
