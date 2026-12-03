import assert from 'node:assert/strict';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createBudgetedGoogleFetch } from '../lib/merchant-rc/collection-budget.ts';
import { dispatchMerchantCron, MERCHANT_RC_CRON_EXPRESSION, resolveMerchantCronOperation } from '../lib/merchant-rc/schedule.ts';
import { executeMerchantScheduledSlot } from '../lib/merchant-rc/scheduler-store.ts';

const env = {
    MERCHANT_3_RC_CRON_ENABLED: 'true', MERCHANT_3_STABLE_ENABLED: 'true',
    MERCHANT_3_RC_AUTOMATION_ENABLED: 'true', MERCHANT_3_BETA_ENABLED: 'true',
    MERCHANT_3_RC_SEARCH_CONSOLE_ENABLED: 'true', MERCHANT_3_RC_CRON_SECRET: 'synthetic-cron-fixture-0123456789',
};
const slot = Date.parse('2026-12-03T13:00:00Z');

test('cron records UTC window and reprocesses source days with disabled sources and dry-run respected', () => {
    assert.deepEqual(resolveMerchantCronOperation(slot, env), {
        task: 'collect', source: 'search_console', dataset: 'daily', dryRun: true,
        startDate: '2026-11-23', endDate: '2026-11-29',
    });
    assert.equal(resolveMerchantCronOperation(slot, { ...env, MERCHANT_3_RC_SEARCH_CONSOLE_ENABLED: 'false' }), null);
    assert.equal(resolveMerchantCronOperation(slot, { ...env, MERCHANT_3_RC_KILL_SWITCH: 'true' }), null);
    assert.equal(resolveMerchantCronOperation(slot + 30 * 60_000, env), null);
    assert.equal(resolveMerchantCronOperation(slot, { ...env, MERCHANT_3_RC_CRON_DRY_RUN: 'false' })?.dryRun, false);
    assert.equal(resolveMerchantCronOperation(Date.parse('2026-12-03T12:00:00Z'), env), null);
});

test('scheduled handler sends one authenticated request to the injected worker fetch only', async () => {
    const events: Request[] = [];
    const worker = (request: Request) => {
        events.push(request);
        return Response.json({ success: true });
    };
    await dispatchMerchantCron({ cron: 'unused', scheduledTime: slot }, env, worker);
    await dispatchMerchantCron({ cron: MERCHANT_RC_CRON_EXPRESSION, scheduledTime: slot }, {}, worker);
    assert.equal(events.length, 0);
    await dispatchMerchantCron({ cron: MERCHANT_RC_CRON_EXPRESSION, scheduledTime: slot }, env, worker);
    assert.equal(events.length, 1);
    assert.equal(events[0].method, 'POST');
    assert.equal(new URL(events[0].url).pathname, '/api/cron/merchant-rc');
    assert.equal(events[0].headers.get('authorization'), 'Bearer ' + env.MERCHANT_3_RC_CRON_SECRET);
    assert.deepEqual(await events[0].json(), { scheduledAt: slot });
    await assert.rejects(dispatchMerchantCron({ cron: MERCHANT_RC_CRON_EXPRESSION, scheduledTime: slot },
        { ...env, MERCHANT_3_RC_CRON_SECRET: 'short' }, worker), /schedule_secret_unavailable/);
    await assert.rejects(dispatchMerchantCron({ cron: MERCHANT_RC_CRON_EXPRESSION, scheduledTime: slot },
        env, () => new Response(null, { status: 503 })), /scheduled_dispatch_failed_503/);
});

test('scheduled lease denies duplicate execution and settles partial and thrown operation results on the database', async () => {
    const calls: Array<[string, Record<string, unknown>]> = [];
    let duplicate = false;
    const database = {
        async rpc(name: string, args: Record<string, unknown>) {
            calls.push([name, args]);
            const data = name === 'claim_merchant_rc_scheduler_slot' ? (duplicate ? null : 'qa-lease') : true;
            return { data, error: null };
        },
    } as unknown as Pick<SupabaseClient, 'rpc'>;
    const date = new Date(slot).toISOString();
    const partial = await executeMerchantScheduledSlot(database, date, 'collect', async () => ({ state: 'partial' }));
    assert.equal(partial.outcome, false);
    assert.equal(calls[1][1].p_outcome, false);
    await assert.rejects(executeMerchantScheduledSlot(database, date, 'collect', async () => { throw new Error('test_error'); }), /test_error/);
    assert.equal(calls[3][1].p_outcome, false);
    duplicate = true;
    const ignored = await executeMerchantScheduledSlot(database, date, 'collect', async () => assert.fail('duplicate'));
    assert.deepEqual(ignored, { state: 'skipped', outcome: true });
    assert.equal(calls.length, 5);
});

test('Google call budget counts each transmitted token or retry attempt and blocks outgoing calls after its lease', async () => {
    let calls = 0;
    const transport: typeof fetch = async (_input, init) => {
        calls++;
        assert.ok(init?.signal);
        assert.equal(init?.redirect, 'error');
        if (calls === 1) throw new Error('mock network failure');
        return new Response();
    };
    const budget = createBudgetedGoogleFetch(2, 15_000, transport);
    await assert.rejects(budget.fetch('https://example.invalid/token'), /mock network failure/);
    await budget.fetch('https://example.invalid/test');
    await assert.rejects(budget.fetch('https://example.invalid/retry'), /request_budget/);
    assert.equal(budget.calls(), 2);
    assert.equal(calls, 2);
    const expired = createBudgetedGoogleFetch(35, 0, transport);
    await assert.rejects(expired.fetch('https://example.invalid/token'), /deadline/);
    assert.equal(expired.calls(), 0);
});
