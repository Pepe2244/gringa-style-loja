import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const enabled = process.env.MERCHANT_RC_CONVERSION_PG === '1';
const container = process.env.MERCHANT_RC_CONVERSION_PG_CONTAINER ?? 'gringa-merchant-rc-pg';
assert.ok(['gringa-merchant-rc-pg', 'gringa-merchant-gate1-candidate', 'gringa-merchant-gate1-verify'].includes(container));
const args = ['exec', '-i', container, 'psql', '-X', '-U', 'postgres', '-d', 'merchant_rc_sales', '-At', '-v', 'ON_ERROR_STOP=1'];

function sql(query: string) {
    const result = spawnSync('docker', args, { input: query, encoding: 'utf8', timeout: 12000 });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
}

function projectSql(path: string) {
    return readFileSync(new URL(path, import.meta.url), 'utf8');
}

test('PostgreSQL outbox applies ACLs, transactional idempotence, attribution, fencing, expiry, reconciliation and revenue', { skip: !enabled }, () => {
    const result = sql(`
BEGIN;
DO $$ BEGIN
    IF current_database() <> 'merchant_rc_sales' THEN RAISE EXCEPTION 'invalid test database'; END IF;
    IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.merchant_conversion_outbox'::regclass)
       OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.merchant_conversion_audit'::regclass)
       OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.merchant_order_attribution'::regclass)
       OR has_table_privilege('anon','public.merchant_conversion_outbox','SELECT')
       OR has_table_privilege('authenticated','public.merchant_order_attribution','SELECT')
       OR has_function_privilege('authenticated','public.merchant_conversion_admin(text,text,numeric)','EXECUTE')
       OR has_function_privilege('anon','public.merchant_conversion_claim(text,boolean)','EXECUTE') THEN
        RAISE EXCEPTION 'ACL or RLS failure';
    END IF;
END $$;
SET LOCAL ROLE service_role;
INSERT INTO public.pedidos (id, codigo_pedido, total, frete, itens)
    SELECT id, 'GS-PGQA-' || id, 50, 10, '[{"produto_id": 1,"quantidade": 1,"preco_unitario": 40}]'::jsonb
      FROM generate_series(89001, 89004) id;
INSERT INTO public.merchant_order_attribution(order_id, consent_ref, ga4_client_id)
    SELECT id, '46035278-63d1-493b-b5b6-a8fcdaeadbb6'::uuid, '1234.5678' FROM generate_series(89001, 89003) id;
DO $$ DECLARE
    first_receipt jsonb;
    job jsonb;
    ts date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
    BEGIN
        BEGIN
            PERFORM public.merchant_conversion_admin('GS-PGQA-89001','confirm',49.99);
            RAISE EXCEPTION 'false payment passed';
        EXCEPTION WHEN invalid_parameter_value THEN NULL;
        END;
        first_receipt := public.merchant_conversion_admin('GS-PGQA-89001','confirm',50);
        IF first_receipt IS DISTINCT FROM public.merchant_conversion_admin('GS-PGQA-89001','confirm',50)
           OR (SELECT count(*) FROM public.merchant_conversion_audit WHERE order_id=89001) <> 1
           OR (SELECT status_pagamento FROM public.pedidos WHERE id=89001) <> 'pago'
           OR (public.merchant_conversion_revenue(ts,ts)->>'confirmedRevenue')::numeric <> 50 THEN
            RAISE EXCEPTION 'non-atomic or duplicate confirmation';
        END IF;
        IF public.merchant_conversion_claim('GS-PGQA-89001',true) IS DISTINCT FROM '{"eligible":true}'::jsonb
           OR (SELECT attempts FROM public.merchant_conversion_outbox WHERE order_id=89001) <> 0 THEN
            RAISE EXCEPTION 'dry run changed state';
        END IF;
        job := public.merchant_conversion_claim('GS-PGQA-89001',false);
        IF job->>'transactionId' IS DISTINCT FROM first_receipt->>'transactionId'
           OR public.merchant_conversion_claim('GS-PGQA-89001',false) IS NOT NULL
           OR public.merchant_conversion_advance(89001,99,'validated') IS DISTINCT FROM false
           OR public.merchant_conversion_advance(89001,1,'validated') IS DISTINCT FROM true
           OR public.merchant_conversion_advance(89001,1,'sent') IS DISTINCT FROM true
           OR public.merchant_conversion_advance(89001,1,'accepted_transport') IS DISTINCT FROM true THEN
            RAISE EXCEPTION 'claim or transport fencing failure';
        END IF;
        IF public.merchant_conversion_admin('GS-PGQA-89001','observe')->>'status' IS DISTINCT FROM 'observed' THEN
            RAISE EXCEPTION 'observed state not registered';
        END IF;
        PERFORM public.merchant_conversion_admin('GS-PGQA-89001','cancel');
        IF (public.merchant_conversion_revenue(ts,ts)->>'confirmedRevenue')::numeric <> 0 THEN
            RAISE EXCEPTION 'cancelled revenue reported';
        END IF;

        PERFORM public.merchant_conversion_admin('GS-PGQA-89002','confirm',50);
        PERFORM public.merchant_conversion_claim('GS-PGQA-89002',false);
        PERFORM public.merchant_conversion_advance(89002,1,'validated');
        PERFORM public.merchant_conversion_advance(89002,1,'sent');
        UPDATE public.merchant_conversion_outbox SET lease_until=now()-interval '1 second' WHERE order_id=89002;
        job := public.merchant_conversion_claim('GS-PGQA-89002',false);
        IF job IS NOT NULL OR (SELECT status FROM public.merchant_conversion_outbox WHERE order_id=89002) IS DISTINCT FROM 'unknown'
           OR public.merchant_conversion_advance(89002,1,'accepted_transport') IS DISTINCT FROM false THEN
            RAISE EXCEPTION 'expired dispatch could be duplicated';
        END IF;
        IF public.merchant_conversion_admin('GS-PGQA-89002','resolve_unverified')->>'status' IS DISTINCT FROM 'dead_letter' THEN
            RAISE EXCEPTION 'unverified dispatch not reconciled';
        END IF;

        PERFORM public.merchant_conversion_admin('GS-PGQA-89003','confirm',50);
        PERFORM public.merchant_conversion_claim('GS-PGQA-89003',false);
        DELETE FROM public.merchant_order_attribution WHERE order_id=89003;
        IF public.merchant_conversion_advance(89003,1,'validated') IS DISTINCT FROM false THEN
            RAISE EXCEPTION 'revoked consent accepted by the dispatch fence';
        END IF;
        IF (SELECT status FROM public.merchant_conversion_outbox WHERE order_id=89003) IS DISTINCT FROM 'ineligible'
           OR public.merchant_conversion_admin('GS-PGQA-89004','confirm',50)->>'status' IS DISTINCT FROM 'ineligible' THEN
            RAISE EXCEPTION 'missing or revoked consent permitted transmission';
        END IF;
    END $$;
ROLLBACK;
SELECT 'conversion-contract-ok';
`);
    assert.match(result, /conversion-contract-ok$/);
});

test('PostgreSQL parallel processors use skip locked and cannot claim the same sale', { skip: !enabled }, async () => {
    const setup = `SET ROLE service_role;
INSERT INTO public.pedidos (id, codigo_pedido, total, frete, itens)
VALUES (89999,'GS-PGQA-89999',40,0,'[{"produto_id": 1,"quantidade": 1,"preco_unitario": 40}]');
INSERT INTO public.merchant_order_attribution(order_id,consent_ref,ga4_client_id)
VALUES (89999,'46035278-63d1-493b-b5b6-a8fcdaeadbb6','1234.5678');
SELECT public.merchant_conversion_admin('GS-PGQA-89999','confirm',40);`;
    sql(setup);
    const holder = spawn('docker', args, { stdio: ['pipe', 'pipe', 'pipe'] });
    holder.stdout.resume();
    holder.stderr.resume();
    const closed = new Promise<number | null>(resolve => holder.once('close', resolve));
    holder.stdin.end(`BEGIN; SET LOCAL ROLE service_role;
        SELECT public.merchant_conversion_claim('GS-PGQA-89999',false);
        SELECT pg_advisory_xact_lock(102999); SELECT pg_sleep(4); ROLLBACK;`);
    try {
        let marker = false;
        for (let attempt = 0; attempt < 12 && !marker; attempt++) {
            marker = sql("SELECT EXISTS (SELECT 1 FROM pg_locks WHERE locktype='advisory' AND objid=102999 AND granted);") === 't';
            if (!marker) await new Promise(resolve => setTimeout(resolve, 80));
        }
        assert.equal(marker, true, 'the first transaction must hold the row');
        assert.match(sql("SET ROLE service_role; SELECT public.merchant_conversion_claim('GS-PGQA-89999',false) IS NULL;"), /\bt$/);
        assert.equal(await closed, 0);
        assert.match(sql("SET ROLE service_role; BEGIN; SELECT public.merchant_conversion_claim('GS-PGQA-89999',false) IS NOT NULL; ROLLBACK;"), /\bt\r?\nROLLBACK$/);
    } finally {
        await closed;
        sql('DELETE FROM public.merchant_conversion_audit WHERE order_id=89999; DELETE FROM public.merchant_conversion_outbox WHERE order_id=89999; DELETE FROM public.pedidos WHERE id=89999;');
    }
});

test('PostgreSQL rollback preserves the original commercial table and the migration reapplies', { skip: !enabled }, () => {
    sql(projectSql('../supabase/rollbacks/20261210000000_merchant_3_0_conversion_outbox_rollback.sql'));
    try {
        assert.equal(sql("SELECT to_regclass('public.pedidos') IS NOT NULL AND to_regclass('public.merchant_conversion_outbox') IS NULL;"), 't');
    } finally {
        sql(projectSql('../supabase/migrations/20261210000000_merchant_3_0_conversion_outbox.sql'));
    }
});
