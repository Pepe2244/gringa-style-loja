import assert from 'node:assert/strict';
import test from 'node:test';
import { parseCheckoutAttribution } from '../lib/merchant-rc/conversions/attribution.ts';
import { processPurchase, purchasePayload, type ConversionClaim, type ConversionRepository } from '../lib/merchant-rc/conversions/measurement.ts';

const now = Date.parse('2026-12-03T15:00:00Z');
const claim: ConversionClaim = {
    orderId: '1', transactionId: 'df775e76-2cf9-48f9-80be-6f1e9d8cc9e4',
    confirmedAt: '2026-12-03T14:40:00Z', amount: 93.12, shipping: 13.12,
    items: [{ item_id: 48, quantity: 3, price: 12.32, nome: 'internal-only' }, { item_id: '12', quantity: 7, price: 12.99 }],
    clientId: '1234.5678', sessionId: 1796304000, fence: 1, attempts: 1,
};
const config = { measurementId: 'G-FIXTURE1234', apiSecret: 'fixture-secret' };

const validationResponse = () => Response.json({ validationMessages: [] });

function fixture(fetcher: typeof fetch, stateResults: boolean[] = []) {
    const states: string[] = [];
    const repository: ConversionRepository = {
        async claim(_orderCode, dryRun) { return dryRun ? { eligible: true } : claim; },
        async advance(_claim, state) {
            states.push(state);
            return stateResults.shift() ?? true;
        },
    };
    return { states, run: (dryRun = false) => processPurchase(repository, { dryRun, config, fetcher, now: () => now }) };
}

test('purchase value uses exact discounted item amounts, stable ID and explicit privacy allowlist', () => {
    const result = purchasePayload(claim, now);
    assert.ok(result.body);
    const params = result.body.events[0].params;
    assert.equal(params.value, 80);
    assert.equal(params.shipping, 13.12);
    assert.equal(params.transaction_id, claim.transactionId);
    assert.equal(params.items.reduce((sum, item) => sum + Math.round(item.price * 100) * item.quantity, 0), 8000);
    assert.equal(JSON.stringify(result).includes('internal-only'), false);
    assert.deepEqual(result.body.consent, { ad_user_data: 'DENIED', ad_personalization: 'DENIED' });
});

test('missing identity, invalid item and expired timestamp have explicit states', () => {
    assert.equal(purchasePayload({ ...claim, clientId: null }, now).error, 'attribution_unavailable');
    assert.equal(purchasePayload({ ...claim, items: [{ item_id: 'invalid', quantity: 1, price: 1 }] }, now).error, 'invalid_payload');
    assert.equal(purchasePayload(claim, now + 72 * 60 * 60 * 1000).error, 'outside_window');
    assert.equal(purchasePayload({ ...claim, sessionId: 1 }, now).body?.events[0].params.session_id, undefined);
});

test('attribution permits only explicit fields and rejects malformed identity, emails and digit sequences', () => {
    assert.equal(parseCheckoutAttribution({ ga4_client_id: 'example@example.com' }), null);
    assert.deepEqual(parseCheckoutAttribution({
        ga4_client_id: '1234.5678', session_id: 123, utm_campaign: 'campaign_9',
        utm_source: 'user@example.com', utm_medium: '1199999-9999', cliente_nome: 'Fixture',
    }), { ga4_client_id: '1234.5678', session_id: 123, utm_campaign: 'campaign_9' });
});

test('dry run leaves both transport and state transitions untouched', async () => {
    const integration = fixture(async () => assert.fail('unexpected network call'));
    assert.equal((await integration.run(true)).status, 'eligible');
    assert.deepEqual(integration.states, []);
});

test('local validation, debug and production transport are distinct from observed ingestion', async () => {
    const paths: string[] = [];
    const integration = fixture(async (input, init) => {
        const url = new URL(String(input));
        paths.push(url.pathname);
        assert.equal(url.origin, 'https://www.google-analytics.com');
        const body = JSON.parse(String(init?.body));
        assert.equal(body.events[0].params.transaction_id, claim.transactionId);
        assert.equal(init?.redirect, 'error');
        return url.pathname.startsWith('/debug/') ? validationResponse() : new Response(null, { status: 204 });
    });
    assert.equal((await integration.run()).status, 'accepted_transport');
    assert.deepEqual(integration.states, ['validated', 'sent', 'accepted_transport']);
    assert.deepEqual(paths, ['/debug/mp/collect', '/mp/collect']);
});

test('validation errors, rate limits and malformed JSON do not reach production transport', async () => {
    for (const [response, expected] of [
        [new Response(null, { status: 401 }), 'dead_letter'], [new Response(null, { status: 403 }), 'dead_letter'],
        [new Response(null, { status: 404 }), 'dead_letter'], [new Response(null, { status: 429 }), 'failure'],
        [new Response(null, { status: 503 }), 'failure'], [new Response('bad JSON'), 'failure'],
        [Response.json({ validationMessages: [{ description: 'Fixture' }] }), 'dead_letter'],
    ] as const) {
        const integration = fixture(async input => {
            assert.equal(new URL(String(input)).pathname, '/debug/mp/collect');
            return response;
        });
        assert.equal((await integration.run()).status, expected);
        assert.deepEqual(integration.states, ['validated', expected]);
    }
});

test('transport timeout, throttling and 5xx go to unknown without a second attempt', async () => {
    for (const status of [null, 429, 503]) {
        const paths: string[] = [];
        const integration = fixture(async input => {
            const path = new URL(String(input)).pathname;
            paths.push(path);
            if (path.startsWith('/debug/')) return validationResponse();
            if (status === null) throw new DOMException('mock timeout', 'TimeoutError');
            return new Response(null, { status });
        });
        assert.equal((await integration.run()).status, 'unknown');
        assert.deepEqual(integration.states, ['validated', 'sent', 'unknown']);
        assert.deepEqual(paths, ['/debug/mp/collect', '/mp/collect']);
    }
});

test('loss of the fence prevents a transport request even after successful validation', async () => {
    const integration = fixture(async input => {
        assert.equal(new URL(String(input)).pathname, '/debug/mp/collect');
        return validationResponse();
    }, [true, false]);
    assert.equal((await integration.run()).status, 'lease_lost');
    assert.deepEqual(integration.states, ['validated', 'sent']);
});
