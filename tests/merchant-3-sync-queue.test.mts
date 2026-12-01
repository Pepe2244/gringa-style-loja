import test from 'node:test';
import assert from 'node:assert/strict';
import {
    buildIssueScopeKey,
    buildMerchantIssueKey,
    buildSyncIdempotencyKey,
    computeExponentialBackoffMs,
    evaluateIssueReconciliationEligibility,
    isJobLeaseExpired,
    isMerchant3AlphaFeatureEnabled,
    resolveJobFailureTransition,
    sanitizeAuditState,
} from '../lib/merchant-sync-core.ts';

test('computeExponentialBackoffMs scales exponentially with ceiling', () => {
    assert.equal(computeExponentialBackoffMs(1), 30000);
    assert.equal(computeExponentialBackoffMs(2), 60000);
    assert.equal(computeExponentialBackoffMs(3), 120000);
    assert.equal(computeExponentialBackoffMs(10), 3600000);
});

test('isJobLeaseExpired detects stale leases and handles missing or valid leases safely', () => {
    const now = Date.parse('2026-12-01T15:00:00.000Z');
    assert.equal(isJobLeaseExpired('2026-12-01T14:59:59.000Z', now), true);
    assert.equal(isJobLeaseExpired('2026-12-01T15:02:00.000Z', now), false);
    assert.equal(isJobLeaseExpired(null, now), false);
});

test('resolveJobFailureTransition retries queued jobs before moving to dead_letter', () => {
    const nowMs = Date.parse('2026-12-01T15:00:00.000Z');

    const retry1 = resolveJobFailureTransition({
        attempts: 1,
        maxAttempts: 3,
        nowMs,
        errorMessage: 'Timeout Google API',
    });
    assert.equal(retry1.nextStatus, 'queued');
    assert.equal(retry1.backoffMs, 30000);
    assert.equal(retry1.nextRunAt, '2026-12-01T15:00:30.000Z');

    const finalFail = resolveJobFailureTransition({
        attempts: 3,
        maxAttempts: 3,
        nowMs,
        errorMessage: 'HTTP 403 Permission denied',
    });
    assert.equal(finalFail.nextStatus, 'dead_letter');
    assert.equal(finalFail.finishedAt, '2026-12-01T15:00:00.000Z');
});

test('buildIssueScopeKey and buildSyncIdempotencyKey enforce deterministic keys', () => {
    assert.equal(buildIssueScopeKey(35), '35');
    assert.equal(buildIssueScopeKey(null), 'global');
    assert.equal(buildIssueScopeKey(undefined), 'global');

    const key = buildSyncIdempotencyKey('google_merchant', 'readonly_pull', '2026-12-01T15');
    assert.equal(key, 'google_merchant:readonly_pull:2026-12-01t15');
});

test('sanitizeAuditState strips nested credentials, tokens and private keys', () => {
    const dirty = {
        merchant_account_id: '123456',
        access_token: 'ya29.supersecret',
        nested: {
            private_key: '-----BEGIN PRIVATE KEY-----\nSECRET\n-----END PRIVATE KEY-----',
            cron_secret: 'abc123',
            safe_note: 'ok',
        },
        rawTokenValue: 'ya29.inline_token',
    };

    const clean = sanitizeAuditState(dirty);
    assert.equal(clean.merchant_account_id, '123456');
    assert.equal(clean.access_token, '[REDACTED]');
    assert.equal(clean.nested.private_key, '[REDACTED]');
    assert.equal(clean.nested.cron_secret, '[REDACTED]');
    assert.equal(clean.nested.safe_note, 'ok');
    assert.equal(clean.rawTokenValue, '[REDACTED]');
});

test('isMerchant3AlphaFeatureEnabled stays disabled by default in production until explicitly enabled', () => {
    assert.equal(isMerchant3AlphaFeatureEnabled({ NODE_ENV: 'production' }), false);
    assert.equal(
        isMerchant3AlphaFeatureEnabled({ NODE_ENV: 'production', MERCHANT_3_ALPHA_ENABLED: 'false' }),
        false
    );
    assert.equal(
        isMerchant3AlphaFeatureEnabled({ NODE_ENV: 'production', MERCHANT_3_ALPHA_ENABLED: 'true' }),
        true
    );
    assert.equal(
        isMerchant3AlphaFeatureEnabled({ NODE_ENV: 'production', MERCHANT_3_ALPHA_ENABLED: '1' }),
        true
    );
    assert.equal(isMerchant3AlphaFeatureEnabled({ NODE_ENV: 'development' }), true);
    assert.equal(
        isMerchant3AlphaFeatureEnabled({ NODE_ENV: 'development', MERCHANT_3_ALPHA_ENABLED: 'false' }),
        false
    );
});

test('evaluateIssueReconciliationEligibility blocks auto-resolution on incomplete pagination, empty response, unmatched items or account switch', () => {
    assert.equal(
        evaluateIssueReconciliationEligibility({
            paginationComplete: false,
            truncatedByMaxPages: true,
            googleProductsCount: 22,
            matchedLocalProductsCount: 22,
            localActiveProductsCount: 22,
            currentAccountId: '123456',
            previousAccountId: '123456',
        }).allowReconciliation,
        false
    );

    assert.equal(
        evaluateIssueReconciliationEligibility({
            paginationComplete: true,
            truncatedByMaxPages: false,
            googleProductsCount: 0,
            matchedLocalProductsCount: 0,
            localActiveProductsCount: 22,
            currentAccountId: '123456',
            previousAccountId: '123456',
        }).allowReconciliation,
        false
    );

    assert.equal(
        evaluateIssueReconciliationEligibility({
            paginationComplete: true,
            truncatedByMaxPages: false,
            googleProductsCount: 22,
            matchedLocalProductsCount: 0,
            localActiveProductsCount: 22,
            currentAccountId: '123456',
            previousAccountId: '123456',
        }).allowReconciliation,
        false
    );

    assert.equal(
        evaluateIssueReconciliationEligibility({
            paginationComplete: true,
            truncatedByMaxPages: false,
            googleProductsCount: 10,
            matchedLocalProductsCount: 8,
            localActiveProductsCount: 22,
            currentAccountId: '123456',
            previousAccountId: '123456',
        }).allowReconciliation,
        false
    );

    assert.equal(
        evaluateIssueReconciliationEligibility({
            paginationComplete: true,
            truncatedByMaxPages: false,
            googleProductsCount: 22,
            matchedLocalProductsCount: 22,
            localActiveProductsCount: 22,
            currentAccountId: '999999',
            previousAccountId: '123456',
        }).allowReconciliation,
        false
    );

    assert.equal(
        evaluateIssueReconciliationEligibility({
            paginationComplete: true,
            truncatedByMaxPages: false,
            googleProductsCount: 22,
            matchedLocalProductsCount: 22,
            localActiveProductsCount: 22,
            currentAccountId: '123456',
            previousAccountId: '123456',
        }).allowReconciliation,
        true
    );

    const k1 = buildMerchantIssueKey({
        accountId: '123456',
        scopeKey: '35',
        reportingContext: 'SHOPPING_ADS',
        attribute: 'shipping',
        code: 'missing_shipping',
    });
    const k2 = buildMerchantIssueKey({
        accountId: '123456',
        scopeKey: '35',
        reportingContext: 'FREE_LISTINGS',
        attribute: 'shipping',
        code: 'missing_shipping',
    });
    assert.notEqual(k1, k2);
});
