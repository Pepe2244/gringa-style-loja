import assert from 'node:assert/strict';
import test from 'node:test';
import {
    flushPendingEvents, trackEvent, trackMerchantFunnelEvent,
    trackBeginCheckout,
    trackSelectItem,
} from '../utils/analytics.ts';

test.beforeEach(() => {
    Object.defineProperty(globalThis, 'document', { configurable: true, value: { cookie: 'cookie-consent=true' } });
});
test.afterEach(() => {
    Reflect.deleteProperty(globalThis, 'document');
});

test('trackSelectItem routes through trackAnalyticsEvent with select_item and avoids double gtag calls', () => {
    const originalWindow = (globalThis as any).window;
    const analyticsCalls: any[] = [];
    const gtagCalls: any[] = [];

    (globalThis as any).window = {
        trackAnalyticsEvent: (ev: any) => analyticsCalls.push(ev),
        gtag: (...args: any[]) => gtagCalls.push(args),
    };

    try {
        trackSelectItem(28, 'Máscara Couro Legítimo', 450, 'Máscaras');
        assert.equal(analyticsCalls.length, 1);
        assert.equal(gtagCalls.length, 0);
        assert.equal(analyticsCalls[0].event, 'select_item');
        assert.equal(analyticsCalls[0].action, 'select_item');
        assert.equal(analyticsCalls[0].category, 'ecommerce');
        assert.equal(analyticsCalls[0].label, '28');
        assert.equal(analyticsCalls[0].value, 450);
        assert.equal(analyticsCalls[0].customParameters.currency, 'BRL');
        assert.deepEqual(analyticsCalls[0].customParameters.items, [
            {
                item_id: '28',
                item_name: 'Máscara Couro Legítimo',
                item_category: 'Máscaras',
                price: 450,
            },
        ]);
    } finally {
        if (originalWindow === undefined) {
            delete (globalThis as any).window;
        } else {
            (globalThis as any).window = originalWindow;
        }
    }
});

test('trackSelectItem queues in a consented browser before the tag loads and flushes once', () => {
    const originalWindow = (globalThis as any).window;
    const gtagCalls: any[] = [];

    (globalThis as any).window = {};

    try {
        trackSelectItem(34, 'Carneira Exclusiva', 250);

        (globalThis as any).window = {
            gtag: (...args: any[]) => gtagCalls.push(args),
        };

        flushPendingEvents();
        flushPendingEvents();

        assert.equal(gtagCalls.length, 1);
        assert.equal(gtagCalls[0][0], 'event');
        assert.equal(gtagCalls[0][1], 'select_item');
        assert.equal(gtagCalls[0][2].currency, 'BRL');
        assert.deepEqual(gtagCalls[0][2].items, [
            {
                item_id: '34',
                item_name: 'Carneira Exclusiva',
                price: 250,
            },
        ]);
    } finally {
        if (originalWindow === undefined) {
            delete (globalThis as any).window;
        } else {
            (globalThis as any).window = originalWindow;
        }
    }
});

test('SSR and denial discard events and the browser never emits purchase', () => {
    const calls: unknown[][] = [];
    delete (globalThis as any).window;
    trackSelectItem(1, 'Catálogo');
    (globalThis as any).window = { gtag: (...args: unknown[]) => calls.push(args), merchantFunnelEnabled: true };
    try {
        flushPendingEvents();
        trackEvent('purchase', { transaction_id: 'invalid' });
        document.cookie = 'cookie-consent=false';
        trackMerchantFunnelEvent('whatsapp_click', 'checkout_carrinho');
        assert.equal(calls.length, 0);
        document.cookie = 'cookie-consent=true';
        trackMerchantFunnelEvent('generate_lead', 'checkout_carrinho');
        trackMerchantFunnelEvent('whatsapp_click', 'checkout_carrinho');
        assert.deepEqual(calls.map(call => call[1]), ['generate_lead', 'whatsapp_click']);
    } finally {
        delete (globalThis as any).window;
    }
});

test('trackBeginCheckout emits begin_checkout with value and items once', () => {
    const originalWindow = (globalThis as any).window;
    const analyticsCalls: any[] = [];

    (globalThis as any).window = {
        trackAnalyticsEvent: (ev: any) => analyticsCalls.push(ev),
    };

    try {
        trackBeginCheckout({
            value: 328.9,
            label: 'checkout_carrinho',
            items: [
                {
                    item_id: 23,
                    item_name: 'Óculos Steelflex Neon',
                    price: 75,
                    quantity: 2,
                },
            ],
        });

        assert.equal(analyticsCalls.length, 1);
        assert.equal(analyticsCalls[0].event, 'begin_checkout');
        assert.equal(analyticsCalls[0].action, 'begin_checkout');
        assert.equal(analyticsCalls[0].category, 'ecommerce');
        assert.equal(analyticsCalls[0].label, 'checkout_carrinho');
        assert.equal(analyticsCalls[0].value, 328.9);
        assert.equal(analyticsCalls[0].customParameters.currency, 'BRL');
        assert.equal(analyticsCalls[0].customParameters.items.length, 1);
    } finally {
        if (originalWindow === undefined) {
            delete (globalThis as any).window;
        } else {
            (globalThis as any).window = originalWindow;
        }
    }
});
