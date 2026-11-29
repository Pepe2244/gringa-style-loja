import assert from 'node:assert/strict';
import test from 'node:test';
import { buildSalePriceEffectiveDate } from '../lib/feed-pricing.ts';

test('buildSalePriceEffectiveDate returns null when fim is missing', () => {
    assert.equal(buildSalePriceEffectiveDate('2026-11-01T00:00:00Z', null), null);
    assert.equal(buildSalePriceEffectiveDate(undefined, undefined), null);
    assert.equal(buildSalePriceEffectiveDate(null, ''), null);
});

test('buildSalePriceEffectiveDate formats start and end when both dates are valid', () => {
    const result = buildSalePriceEffectiveDate('2026-11-01T03:00:00.000Z', '2026-11-30T23:59:59.500Z');
    assert.equal(result, '2026-11-01T03:00:00Z/2026-11-30T23:59:59Z');
});

test('buildSalePriceEffectiveDate uses now as start when only fim is provided', () => {
    const now = Date.UTC(2026, 10, 15, 12, 30, 0);
    const result = buildSalePriceEffectiveDate(null, '2026-11-20T00:00:00Z', now);
    assert.equal(result, '2026-11-15T12:30:00Z/2026-11-20T00:00:00Z');
});

test('buildSalePriceEffectiveDate returns null when fim is at or before start', () => {
    assert.equal(
        buildSalePriceEffectiveDate('2026-11-20T00:00:00Z', '2026-11-19T23:59:59Z'),
        null
    );
    assert.equal(
        buildSalePriceEffectiveDate('2026-11-20T00:00:00Z', '2026-11-20T00:00:00Z'),
        null
    );
    const now = Date.UTC(2026, 10, 21, 0, 0, 0);
    assert.equal(buildSalePriceEffectiveDate(null, '2026-11-20T00:00:00Z', now), null);
});

test('buildSalePriceEffectiveDate returns null for invalid dates', () => {
    assert.equal(buildSalePriceEffectiveDate('2026-11-01T00:00:00Z', 'not-a-date'), null);
    assert.equal(buildSalePriceEffectiveDate('not-a-date', '2026-11-30T00:00:00Z'), null);
});
