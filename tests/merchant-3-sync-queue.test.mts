import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
    buildGranularReconciliationPlan,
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

test('Alpha.3 buildGranularReconciliationPlan reconciles only observed mapped (product, context) scopes and blocks unsafe conditions', () => {
    // 1. Partial response: only product 28 observed with SHOPPING_ADS; product 35 absent -> only 28/SHOPPING_ADS emitted
    const partialPlan = buildGranularReconciliationPlan({
        hasApiErrors: false,
        paginationComplete: true,
        truncatedByMaxPages: false,
        currentAccountId: '123456',
        previousAccountId: '123456',
        googleProductsCount: 1,
        localActiveProductsCount: 22,
        observations: [
            { produtoId: 28, hasProductStatus: true, hasCompleteItemLevelIssues: true, reportingContexts: ['SHOPPING_ADS'] },
            { produtoId: null, hasProductStatus: true, hasCompleteItemLevelIssues: true, reportingContexts: ['SHOPPING_ADS'] },
            { produtoId: 35, hasProductStatus: false, hasCompleteItemLevelIssues: false, reportingContexts: ['SHOPPING_ADS'] },
            { produtoId: 30, hasProductStatus: true, hasCompleteItemLevelIssues: false, reportingContexts: ['SHOPPING_ADS'] },
        ],
    });
    assert.equal(partialPlan.eligible, true);
    assert.deepEqual(partialPlan.scopes, [
        {
            account_id: '123456',
            scope_key: '28',
            produto_id: 28,
            reporting_context: 'SHOPPING_ADS',
        },
    ]);

    // 2. API errors block all reconciliation
    const apiErrPlan = buildGranularReconciliationPlan({
        hasApiErrors: true,
        paginationComplete: true,
        truncatedByMaxPages: false,
        currentAccountId: '123456',
        previousAccountId: '123456',
        googleProductsCount: 1,
        localActiveProductsCount: 1,
        observations: [{ produtoId: 28, hasProductStatus: true, reportingContexts: ['SHOPPING_ADS'] }],
    });
    assert.equal(apiErrPlan.eligible, false);
    assert.deepEqual(apiErrPlan.scopes, []);

    // 3. Incomplete pagination / truncatedByMaxPages blocks all reconciliation
    const truncatedPlan = buildGranularReconciliationPlan({
        hasApiErrors: false,
        paginationComplete: false,
        truncatedByMaxPages: true,
        currentAccountId: '123456',
        previousAccountId: '123456',
        googleProductsCount: 1,
        localActiveProductsCount: 1,
        observations: [{ produtoId: 28, hasProductStatus: true, reportingContexts: ['SHOPPING_ADS'] }],
    });
    assert.equal(truncatedPlan.eligible, false);
    assert.deepEqual(truncatedPlan.scopes, []);

    // 4. Account switch blocks all reconciliation
    const switchPlan = buildGranularReconciliationPlan({
        hasApiErrors: false,
        paginationComplete: true,
        truncatedByMaxPages: false,
        currentAccountId: '999999',
        previousAccountId: '123456',
        googleProductsCount: 1,
        localActiveProductsCount: 1,
        observations: [{ produtoId: 28, hasProductStatus: true, hasCompleteItemLevelIssues: true, reportingContexts: ['SHOPPING_ADS'] }],
    });
    assert.equal(switchPlan.eligible, false);
    assert.deepEqual(switchPlan.scopes, []);

    // 5. Multi-variante onde uma variante esta sem itemLevelIssues bloqueia reconciliacao do produto inteiro
    const mixedVariantPlan = buildGranularReconciliationPlan({
        hasApiErrors: false,
        paginationComplete: true,
        truncatedByMaxPages: false,
        currentAccountId: '123456',
        previousAccountId: '123456',
        googleProductsCount: 2,
        localActiveProductsCount: 1,
        observations: [
            { produtoId: 14, hasProductStatus: true, hasCompleteItemLevelIssues: true, reportingContexts: ['SHOPPING_ADS'] },
            { produtoId: 14, hasProductStatus: true, hasCompleteItemLevelIssues: false, reportingContexts: ['SHOPPING_ADS'] },
        ],
    });
    assert.equal(mixedVariantPlan.eligible, false);
    assert.deepEqual(mixedVariantPlan.scopes, []);
});

test('Alpha.3 SQL migration enforces lease expiration in fail_merchant_sync_job, clock_timestamp() post-lock, timezone-safe TIMESTAMPTZ, and granular scopes', () => {
    const sql = fs.readFileSync(
        path.join(process.cwd(), 'supabase', 'migrations', '20261205000000_merchant_3_0_alpha_core.sql'),
        'utf8'
    );
    assert.match(sql, /v_job\.lease_expires_at IS NULL OR v_job\.lease_expires_at <= v_now/);
    assert.match(sql, /clock_timestamp\(\)/);
    assert.doesNotMatch(sql, /timezone\('utc'::text,\s*clock_timestamp\(\)\)/i);
    assert.doesNotMatch(sql, /timezone\('utc'::text,\s*now\(\)\)/i);
    assert.match(sql, /SET LOCAL lock_timeout = '5s';/);
    assert.match(sql, /SET LOCAL statement_timeout = '30s';/);
    assert.match(sql, /p_reconciliation_scopes JSONB DEFAULT '\[\]'::jsonb/);
    assert.doesNotMatch(sql, /CREATE OR REPLACE FUNCTION public\.commit_merchant_readonly_sync_result[\s\S]*?p_allow_issue_reconciliation/i);
    assert.match(sql, /SET search_path = public, pg_temp/);
});
