import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import test from 'node:test';
import { isolatedPsql, qaContainer } from '../scripts/verify-merchant-rc-postgres.mjs';

const options = { skip: process.env.MERCHANT_RC_PG_CONTAINER ? false : 'Exige PostgreSQL isolado da operação.' };
const transactions = (sql: string) => isolatedPsql('BEGIN; ' + sql + ' ROLLBACK;');

test('Final Gate PostgreSQL: orçamento reserva por propriedade, fonte e concorrência, e liquida tentativas reais', options, () => {
    assert.equal(transactions(`
        SET LOCAL ROLE service_role;
        DO $test$
        DECLARE
            search_job jsonb;
            ga_job jsonb;
            decision jsonb;
        BEGIN
            search_job := public.reserve_merchant_rc_metric_collection('search_console', 'daily', 'sc-domain:qa-gate-a.invalid', 1, current_date - 5, current_date - 4, 35);
            IF search_job->>'state' <> 'reserved' THEN RAISE EXCEPTION 'search reserve'; END IF;
            decision := public.reserve_merchant_rc_metric_collection('search_console', 'pages', 'sc-domain:qa-gate-a.invalid', 1, current_date - 5, current_date - 4, 2);
            IF decision->>'state' <> 'busy' THEN RAISE EXCEPTION 'overlap property'; END IF;
            decision := public.reserve_merchant_rc_metric_collection('search_console', 'daily', 'sc-domain:qa-gate-b.invalid', 1, current_date - 5, current_date - 4, 2);
            IF decision->>'state' <> 'budget_exhausted' THEN RAISE EXCEPTION 'source cap bypassed'; END IF;
            ga_job := public.reserve_merchant_rc_metric_collection('ga4', 'daily', '967801046', 1, current_date - 5, current_date - 4, 35);
            IF ga_job->>'state' <> 'reserved' THEN RAISE EXCEPTION 'ga reserve'; END IF;
            decision := public.reserve_merchant_rc_metric_collection('merchant_reports', 'daily', '967801047', 1, current_date - 5, current_date - 4, 2);
            IF decision->>'state' <> 'busy' THEN RAISE EXCEPTION 'global concurrency'; END IF;
            IF public.finish_merchant_rc_budgeted_collection((search_job->>'job_id')::uuid, 2, 'failed', '[]', '{}', 0, 'qa') THEN
                RAISE EXCEPTION 'wrong fence accepted';
            END IF;
            IF NOT public.finish_merchant_rc_budgeted_collection((search_job->>'job_id')::uuid, 1, 'failed', '[]', '{}', 3, 'qa') THEN
                RAISE EXCEPTION 'settlement rejected';
            END IF;
            IF NOT public.finish_merchant_rc_budgeted_collection((search_job->>'job_id')::uuid, 1, 'failed', '[]', '{}', 3, 'qa') THEN
                RAISE EXCEPTION 'settlement replay rejected';
            END IF;
            IF public.finish_merchant_rc_budgeted_collection((search_job->>'job_id')::uuid, 1, 'failed', '[]', '{}', 4, 'qa') THEN
                RAISE EXCEPTION 'settlement changed charge';
            END IF;
            decision := public.reserve_merchant_rc_metric_collection('search_console', 'pages', 'sc-domain:qa-gate-a.invalid', 1, current_date - 5, current_date - 4, 35);
            IF decision->>'state' <> 'budget_exhausted' THEN RAISE EXCEPTION 'actual previous usage ignored'; END IF;
            decision := public.reserve_merchant_rc_metric_collection('merchant_reports', 'daily', '967801047', 1, current_date - 5, current_date - 4, 30);
            IF decision->>'state' <> 'reserved' THEN RAISE EXCEPTION 'unused reservation was not returned'; END IF;
        END $test$; SELECT 'ok';
    `), 'ok');
});

test('Final Gate PostgreSQL: lease expirado preserva consumo desconhecido e recupera o stream com fence novo', options, () => {
    assert.equal(transactions(`
        DO $test$
        DECLARE
            old_job jsonb;
            next_job jsonb;
            old_id uuid;
        BEGIN
            old_job := public.reserve_merchant_rc_metric_collection('ga4', 'daily', '967801048', 1, current_date - 5, current_date - 4, 35);
            old_id := (old_job->>'job_id')::uuid;
            IF old_id IS NULL THEN RAISE EXCEPTION 'job not reserved'; END IF;
            UPDATE public.merchant_rc_collection_budget SET reserved_at = clock_timestamp() - interval '120 seconds',
                expires_at = clock_timestamp() - interval '30 seconds' WHERE job_id = old_id;
            UPDATE public.merchant_rc_metric_jobs SET started_at = clock_timestamp() - interval '120 seconds',
                lease_expires_at = clock_timestamp() - interval '30 seconds' WHERE id = old_id;
            IF public.finish_merchant_rc_budgeted_collection(old_id, 1, 'succeeded', '[]', '{}', 0, null) THEN
                RAISE EXCEPTION 'expired lease accepted';
            END IF;
            next_job := public.reserve_merchant_rc_metric_collection('ga4', 'daily', '967801048', 1, current_date - 5, current_date - 4, 35);
            IF next_job->>'state' <> 'budget_exhausted' THEN RAISE EXCEPTION 'unknown consumption lost'; END IF;
            UPDATE public.merchant_rc_collection_budget SET reserved_at = clock_timestamp() - interval '180 seconds',
                expires_at = clock_timestamp() - interval '90 seconds' WHERE job_id = old_id;
            next_job := public.reserve_merchant_rc_metric_collection('ga4', 'daily', '967801048', 1, current_date - 5, current_date - 4, 35);
            IF next_job->>'state' <> 'reserved' OR next_job->>'fence' <> '2' THEN RAISE EXCEPTION 'old stream not recovered'; END IF;
        END $test$; SELECT 'ok';
    `), 'ok');
});

test('Final Gate PostgreSQL: slots idempotentes e tabelas/RPCs protegidos por RLS e ACL', options, () => {
    assert.equal(transactions(`
        DO $test$
        DECLARE
            slot_at timestamptz := date_trunc('hour', clock_timestamp(), 'UTC');
            lease uuid;
            new_lease uuid;
        BEGIN
            IF has_function_privilege('anon', 'public.reserve_merchant_rc_metric_collection(text,text,text,integer,date,date,integer)', 'EXECUTE')
                OR has_function_privilege('authenticated', 'public.claim_merchant_rc_scheduler_slot(timestamptz,text)', 'EXECUTE')
                OR has_table_privilege('service_role', 'public.merchant_rc_collection_budget', 'SELECT')
                OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.merchant_rc_scheduler_slots'::regclass)
                OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.merchant_rc_collection_budget'::regclass) THEN
                RAISE EXCEPTION 'ACL or RLS budget';
            END IF;
            lease := public.claim_merchant_rc_scheduler_slot(slot_at, 'collect');
            IF lease IS NULL OR public.claim_merchant_rc_scheduler_slot(slot_at, 'collect') IS NOT NULL
                OR public.claim_merchant_rc_scheduler_slot(slot_at - interval '1 hour', 'alerts') IS NOT NULL THEN
                RAISE EXCEPTION 'slot overlap';
            END IF;
            UPDATE public.merchant_rc_scheduler_slots s SET lease_expires_at = clock_timestamp() - interval '1 second'
                WHERE s.slot_at = date_trunc('hour', clock_timestamp(), 'UTC');
            new_lease := public.claim_merchant_rc_scheduler_slot(slot_at, 'collect');
            IF new_lease IS NULL OR lease = new_lease OR public.finish_merchant_rc_scheduler_slot(slot_at, lease, true)
                OR NOT public.finish_merchant_rc_scheduler_slot(slot_at, new_lease, true)
                OR public.claim_merchant_rc_scheduler_slot(slot_at, 'collect') IS NOT NULL THEN
                RAISE EXCEPTION 'slot fencing';
            END IF;
        END $test$; SELECT 'ok';
    `), 'ok');
});

function liveSession(sql: string): Promise<string> {
    return new Promise((resolve, reject) => {
        const child = spawn('docker', ['exec', '-i', qaContainer, 'psql', '-X', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-Atq']);
        const timer = setTimeout(() => child.kill(), 25_000);
        let output = '';
        let errors = '';
        child.stdout.setEncoding('utf8').on('data', (chunk: string) => { output += chunk; });
        child.stderr.setEncoding('utf8').on('data', (chunk: string) => { errors += chunk; });
        child.on('error', (error) => { clearTimeout(timer); reject(error); });
        child.on('close', (status) => {
            clearTimeout(timer);
            if (status === 0) resolve(output.trim()); else reject(new Error(errors.trim() || 'PostgreSQL concorrente indisponível'));
        });
        child.stdin.end(sql);
    });
}

test('Final Gate PostgreSQL: transações concorrentes de datasets distintos disputam a mesma cota de propriedade', options, async () => {
    // isolatedPsql also requires the operation-specific container with outbound networking disabled.
    const property = isolatedPsql("SELECT '99' || floor(random() * 100000000)::bigint;");
    assert.match(property, /^99\d{1,8}$/);
    try {
        const results = await Promise.all(['daily', 'items'].map((dataset) => liveSession(`
            BEGIN;
            SET LOCAL ROLE service_role;
            SELECT public.reserve_merchant_rc_metric_collection('ga4', '${dataset}', '${property}', 1,
                current_date - 5, current_date - 4, 35)->>'state';
            SELECT pg_sleep(0.2);
            COMMIT;
        `)));
        assert.deepEqual(results.sort(), ['busy', 'reserved']);
    } finally {
        isolatedPsql(`DELETE FROM public.merchant_rc_metric_streams WHERE source = 'ga4' AND property = '${property}';`);
    }
});
