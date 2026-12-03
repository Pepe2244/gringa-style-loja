import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
    DEFAULT_LIST_LIMIT,
    MAX_IGNORE_REASON_LENGTH,
    MAX_LIST_LIMIT,
    MIN_IGNORE_REASON_LENGTH,
    isMissingTablesError,
    isSameOrigin,
    parseProductId,
    parseRankingQuery,
    parseRecommendationsQuery,
    parseTransitionBody,
} from '../app/api/admin/merchant-intelligence/validation.ts';
import { resolveMerchant3BetaFlags } from '../lib/merchant-intelligence/flags.ts';

test('parseProductId accepts valid positive integer strings and rejects invalid inputs', () => {
    assert.equal(parseProductId('1'), 1);
    assert.equal(parseProductId('42'), 42);
    assert.equal(parseProductId('999999999999'), 999999999999);

    assert.equal(parseProductId('0'), null);
    assert.equal(parseProductId('-5'), null);
    assert.equal(parseProductId('12.5'), null);
    assert.equal(parseProductId('abc'), null);
    assert.equal(parseProductId('12abc'), null);
    assert.equal(parseProductId(''), null);
    assert.equal(parseProductId(null), null);
    assert.equal(parseProductId(undefined), null);
    assert.equal(parseProductId('1234567890123'), null);
});

test('parseRankingQuery validates defaults and bounds', () => {
    const empty = parseRankingQuery(new URLSearchParams());
    assert.deepEqual(empty, { ok: true, value: { limit: DEFAULT_LIST_LIMIT, offset: 0 } });

    const valid = parseRankingQuery(new URLSearchParams({ limit: '50', offset: '100' }));
    assert.deepEqual(valid, { ok: true, value: { limit: 50, offset: 100 } });

    const maxValid = parseRankingQuery(new URLSearchParams({ limit: String(MAX_LIST_LIMIT), offset: '0' }));
    assert.deepEqual(maxValid, { ok: true, value: { limit: MAX_LIST_LIMIT, offset: 0 } });

    const zeroLimit = parseRankingQuery(new URLSearchParams({ limit: '0' }));
    assert.equal(zeroLimit.ok, false);

    const overLimit = parseRankingQuery(new URLSearchParams({ limit: String(MAX_LIST_LIMIT + 1) }));
    assert.equal(overLimit.ok, false);

    const badOffset = parseRankingQuery(new URLSearchParams({ offset: '-1' }));
    assert.equal(badOffset.ok, false);

    const nonNumeric = parseRankingQuery(new URLSearchParams({ limit: 'abc' }));
    assert.equal(nonNumeric.ok, false);
});

test('parseRecommendationsQuery validates optional filters and rejects invalid enums', () => {
    const defaults = parseRecommendationsQuery(new URLSearchParams());
    assert.deepEqual(defaults, { ok: true, value: { limit: DEFAULT_LIST_LIMIT } });

    const full = parseRecommendationsQuery(
        new URLSearchParams({
            state: 'open',
            severity: 'critical',
            category: 'logistics',
            productId: '27',
            limit: '25',
        })
    );
    assert.deepEqual(full, {
        ok: true,
        value: {
            limit: 25,
            state: 'open',
            severity: 'critical',
            category: 'logistics',
            productId: 27,
        },
    });

    assert.equal(parseRecommendationsQuery(new URLSearchParams({ state: 'deleted' })).ok, false);
    assert.equal(parseRecommendationsQuery(new URLSearchParams({ severity: 'blocker' })).ok, false);
    assert.equal(parseRecommendationsQuery(new URLSearchParams({ category: 'unknown_cat' })).ok, false);
    assert.equal(parseRecommendationsQuery(new URLSearchParams({ productId: '0' })).ok, false);
    assert.equal(parseRecommendationsQuery(new URLSearchParams({ limit: '5000' })).ok, false);
});

test('parseTransitionBody enforces stableKey, state, and ignore reason length rules', () => {
    assert.deepEqual(
        parseTransitionBody({ stableKey: 'rec:27:missing_gtin', to: 'acknowledged' }),
        { ok: true, value: { stableKey: 'rec:27:missing_gtin', to: 'acknowledged' } }
    );

    assert.deepEqual(
        parseTransitionBody({ stableKey: 'rec:27:missing_gtin', to: 'open' }),
        { ok: true, value: { stableKey: 'rec:27:missing_gtin', to: 'open' } }
    );

    const validIgnoreReason = 'Produto artesanal sem código GTIN oficial do fabricante.';
    assert.deepEqual(
        parseTransitionBody({
            stableKey: 'rec:27:missing_gtin',
            to: 'ignored',
            reason: `  ${validIgnoreReason}  `,
        }),
        {
            ok: true,
            value: {
                stableKey: 'rec:27:missing_gtin',
                to: 'ignored',
                reason: validIgnoreReason,
            },
        }
    );

    // Ignore reason < 10 chars rejected
    const shortReason = parseTransitionBody({
        stableKey: 'rec:27:missing_gtin',
        to: 'ignored',
        reason: 'a'.repeat(MIN_IGNORE_REASON_LENGTH - 1),
    });
    assert.equal(shortReason.ok, false);

    // Whitespace-only ignore reason rejected
    const blankReason = parseTransitionBody({
        stableKey: 'rec:27:missing_gtin',
        to: 'ignored',
        reason: '               ',
    });
    assert.equal(blankReason.ok, false);

    // Reason > 500 chars rejected
    const longReason = parseTransitionBody({
        stableKey: 'rec:27:missing_gtin',
        to: 'ignored',
        reason: 'x'.repeat(MAX_IGNORE_REASON_LENGTH + 1),
    });
    assert.equal(longReason.ok, false);

    // Invalid state rejected
    assert.equal(
        parseTransitionBody({ stableKey: 'rec:27:missing_gtin', to: 'archived' }).ok,
        false
    );

    // Invalid stableKey rejected
    assert.equal(
        parseTransitionBody({ stableKey: 'bad key with spaces; DROP TABLE', to: 'open' }).ok,
        false
    );
    assert.equal(parseTransitionBody({ stableKey: '', to: 'open' }).ok, false);

    // Non-object body rejected
    assert.equal(parseTransitionBody(null).ok, false);
    assert.equal(parseTransitionBody([]).ok, false);
    assert.equal(parseTransitionBody('invalid').ok, false);
});

test('isMissingTablesError detects Postgres/PostgREST missing relation errors only', () => {
    assert.equal(isMissingTablesError('ERROR: relation "merchant_product_snapshots" does not exist (42P01)'), true);
    assert.equal(isMissingTablesError('PGRST205: Could not find the table in the schema cache'), true);
    assert.equal(isMissingTablesError('PGRST204 column/table missing'), true);
    assert.equal(isMissingTablesError('Connection timeout to upstream database'), false);
    assert.equal(isMissingTablesError('Unauthorized'), false);
});

test('isSameOrigin validates Origin header against Host header', () => {
    assert.equal(isSameOrigin(null, 'gringastyle.com.br'), true);
    assert.equal(isSameOrigin('https://gringastyle.com.br', 'gringastyle.com.br'), true);
    assert.equal(isSameOrigin('http://localhost:3000', 'localhost:3000'), true);
    assert.equal(isSameOrigin('https://evil.example', 'gringastyle.com.br'), false);
    assert.equal(isSameOrigin('https://gringastyle.com.br', null), false);
    assert.equal(isSameOrigin('not-a-valid-url', 'gringastyle.com.br'), false);
});

test('resolveMerchant3BetaFlags is fail-closed by default and enforces immutable safety guardrails', () => {
    const defaultFlags = resolveMerchant3BetaFlags({});
    assert.deepEqual(defaultFlags, {
        intelligenceEnabled: false,
        shippingQuoteCacheEnabled: false,
        writeLocked: true,
        cronEnabled: false,
        aiEnabled: false,
    });

    const enabledFlags = resolveMerchant3BetaFlags({
        MERCHANT_3_BETA_ENABLED: 'true',
    });
    assert.deepEqual(enabledFlags, {
        intelligenceEnabled: true,
        shippingQuoteCacheEnabled: true,
        writeLocked: true,
        cronEnabled: false,
        aiEnabled: false,
    });

    const cacheDisabled = resolveMerchant3BetaFlags({
        MERCHANT_3_BETA_ENABLED: '1',
        MERCHANT_3_BETA_SHIPPING_CACHE_ENABLED: 'false',
    });
    assert.equal(cacheDisabled.intelligenceEnabled, true);
    assert.equal(cacheDisabled.shippingQuoteCacheEnabled, false);
    assert.equal(cacheDisabled.writeLocked, true);
    assert.equal(cacheDisabled.cronEnabled, false);
    assert.equal(cacheDisabled.aiEnabled, false);
});

test('Admin UI components contain no demo/mock metrics, no auto-mutation of catalog, and preserve existing tabs', () => {
    const uiDir = path.resolve(process.cwd(), 'components/admin/merchant-intelligence');
    const expectedFiles = [
        'ui-helpers.tsx',
        'OverviewSection.tsx',
        'ProductRankingSection.tsx',
        'ProductDetailModal.tsx',
        'LogisticsCenterSection.tsx',
        'RecommendationsCenterSection.tsx',
        'MerchantIntelligenceCenter.tsx',
    ];

    const forbiddenPatterns = [
        /\bMOCK_[A-Z0-9_]+\b/,
        /\bDEMO_[A-Z0-9_]+\b/,
        /\bFAKE_[A-Z0-9_]+\b/,
        /\bSAMPLE_DATA\b/,
        /\bdummyData\b/,
        /\bbulkUpdateProductLogistics\b/,
        /\bsaveShippingPolicy\b/,
        /\.from\(\s*['"]products['"]\s*\)\s*\.(update|upsert|delete)/,
    ];

    for (const file of expectedFiles) {
        const fullPath = path.join(uiDir, file);
        assert.equal(fs.existsSync(fullPath), true, `Expected component file to exist: ${file}`);
        const content = fs.readFileSync(fullPath, 'utf8');
        for (const pattern of forbiddenPatterns) {
            assert.equal(
                pattern.test(content),
                false,
                `Forbidden pattern ${pattern} matched in ${file}`
            );
        }
    }

    const recommendationsSource = fs.readFileSync(
        path.join(uiDir, 'RecommendationsCenterSection.tsx'),
        'utf8'
    );
    assert.equal(
        recommendationsSource.includes('Nenhuma recomendação altera automaticamente preços, estoque ou dados comerciais.'),
        true,
        'RecommendationsCenterSection must display the read-only commercial safety notice'
    );

    const diagnosticsManagerSource = fs.readFileSync(
        path.resolve(process.cwd(), 'components/admin/MerchantDiagnosticsManager.tsx'),
        'utf8'
    );
    assert.equal(
        diagnosticsManagerSource.includes("'diagnostico' | 'logistica' | 'merchant3' | 'intelligence'"),
        true,
        'MerchantDiagnosticsManager must include intelligence tab while preserving existing tabs'
    );
    assert.equal(
        diagnosticsManagerSource.includes('Intelligence Center (Beta)'),
        true,
        'MerchantDiagnosticsManager must render Intelligence Center (Beta) tab button'
    );
    assert.equal(
        diagnosticsManagerSource.includes('<MerchantIntelligenceCenter onEditProduct={onEditProduct} />'),
        true,
        'MerchantDiagnosticsManager must render MerchantIntelligenceCenter with onEditProduct'
    );
});
