import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
    calculateProductScores,
    emptyConsistency,
    type ProductScoringInput,
} from '../lib/merchant-intelligence/scoring/index.ts';
import {
    diagnoseProductShipping,
    createMemoryQuoteCacheStorage,
    getOrFetchShippingQuote,
    createSuperFreteAdapter,
    buildShippingQuoteCacheKey,
} from '../lib/merchant-intelligence/shipping/index.ts';
import {
    buildSnapshot,
    compareSnapshots,
    shouldCreateSnapshot,
    planRetention,
} from '../lib/merchant-intelligence/history/index.ts';
import {
    evaluateRecommendations,
    reconcileRecommendations,
    transitionRecommendationState,
} from '../lib/merchant-intelligence/recommendations/index.ts';
import { resolveMerchant3BetaFlags } from '../lib/merchant-intelligence/flags.ts';

const ROOT = process.cwd();
const NOW = '2026-12-02T15:00:00.000Z';

test('Beta Gate — End-to-end pure pipeline: missing data, new product, provisional score, promotional price, logistics failure & formula change', async () => {
    // 1. New product (5 days old) with missing weight/dimensions & inconsistent promo price
    const shipping = diagnoseProductShipping(
        {
            id: 501,
            nome: 'Máscara Nova Beta',
            weight: null,
            shipping_length: null,
            shipping_width: null,
            shipping_height: null,
            shipping_mode: 'calculated',
            min_handling_time: 2,
            max_handling_time: 5,
        },
        [],
        { nowIso: NOW, quoteFallbackInUse: true }
    );

    assert.equal(shipping.hasRealPackage, false);
    assert.equal(shipping.checkoutWouldInventPackage, true);
    assert.equal(shipping.isFallback, true);
    assert.equal(shipping.productionTimeSeparatedFromTransit, true);

    const scoringInput: ProductScoringInput = {
        productId: 501,
        catalog: {
            name: 'Máscara Nova Beta',
            slug: 'mascara-nova-beta',
            description: 'Descrição curta',
            price: 300,
            promoPrice: 350, // invalid: promo >= normal price
            promoStart: '2026-12-01T00:00:00.000Z',
            promoEnd: '2026-12-10T00:00:00.000Z',
            inStock: true,
            availability: 'in_stock',
            imageCount: 1,
            hasMainImage: true,
            googleProductCategory: 'Business & Industrial > Welding',
            productType: 'Máscaras',
            condition: 'new',
            brand: 'Gringa Style',
            gtin: null,
            mpn: null,
            identifierExists: null,
            color: null,
            size: null,
            gender: null,
            ageGroup: null,
            material: null,
            requiresApparelAttributes: false,
            createdAt: '2026-11-27T12:00:00.000Z', // 5 days old -> new product
            updatedAt: NOW,
        },
        google: null, // unknown Google status (never scored as 0)
        shipping,
        shippingObservedAt: NOW,
        seoSchema: null,
        consistency: emptyConsistency(),
    };

    const scores = calculateProductScores(
        scoringInput,
        { impressions: 25, clicks: 3, whatsappClicksExcluded: 40, exposureDays: 5 },
        NOW
    );

    // Commercial performance MUST NOT penalize new product & MUST NOT count WhatsApp clicks as sales
    assert.equal(scores.commercial.status, 'insufficient_data');
    assert.equal(scores.commercial.isNewProduct, true);
    assert.equal(scores.commercial.score, null);
    assert.deepEqual(scores.commercial.futureIntegrations, ['merchant_reports', 'search_console', 'ga4']);

    // Recommendations fire for missing weight, missing dimensions, fallback, and inconsistent promo price
    const recs = evaluateRecommendations(
        {
            productId: 501,
            productName: 'Máscara Nova Beta',
            identifiers: { gtin: null, gtinValid: null, mpn: null, brand: 'Gringa Style', identifierExists: null },
            pricing: { price: 300, salePrice: 350, pixPrice: null },
            stock: { inStock: true, quantity: 5, availabilityMismatch: null },
            missingCommercialAttributes: [],
            seo: { titleLength: 17, descriptionLength: 15, imageCount: 1 },
            schemaOrgIssues: null,
            shipping,
            merchantStatus: 'not_synced',
            merchantIssues: [],
            technical: scores.technical,
            confidence: scores.confidence,
            commerceReadiness: null,
            dataObservedAt: null,
        },
        NOW
    );

    const ruleIds = new Set(recs.map((r) => r.ruleId));
    assert.ok(ruleIds.has('logistics.weight_missing'));
    assert.ok(ruleIds.has('logistics.dimensions_missing'));
    assert.ok(ruleIds.has('logistics.fallback_in_use'));
    assert.ok(ruleIds.has('pricing.promo_inconsistent'));

    // Human ignore decision preserved across reconciliation
    const targetRec = recs.find((r) => r.ruleId === 'logistics.fallback_in_use')!;
    const ignored = transitionRecommendationState(
        targetRec,
        'ignored',
        'admin',
        NOW,
        'Fallback temporário enquanto aguardamos pesagem física do lote.'
    );
    const reconciled = reconcileRecommendations({
        current: recs,
        existing: [ignored.next],
        nowIso: '2026-12-03T15:00:00.000Z',
    });
    const preserved = reconciled.merged.find((r) => r.stableKey === targetRec.stableKey);
    assert.equal(preserved?.state, 'ignored');
    assert.match(preserved?.ignoreReason ?? '', /pesagem física/);

    // Snapshot deduplication & formula change protection
    const snap1 = await buildSnapshot(
        {
            productId: 501,
            technical: scores.technical,
            confidence: scores.confidence,
            commercial: scores.commercial,
            recommendationKeys: recs.map((r) => r.stableKey),
        },
        NOW
    );
    const snap1Later = await buildSnapshot(
        {
            productId: 501,
            technical: { ...scores.technical, calculatedAt: '2026-12-03T15:00:00.000Z' },
            confidence: { ...scores.confidence, calculatedAt: '2026-12-03T15:00:00.000Z' },
            commercial: { ...scores.commercial, calculatedAt: '2026-12-03T15:00:00.000Z' },
            recommendationKeys: recs.map((r) => r.stableKey),
        },
        '2026-12-03T15:00:00.000Z'
    );
    assert.equal(shouldCreateSnapshot(snap1, snap1Later).create, false);

    const snapV2 = {
        ...snap1Later,
        technicalFormulaVersion: 'beta-tech-2.0',
        technicalScore: 95,
    };
    const cmp = compareSnapshots(snap1, snapV2);
    assert.equal(cmp.trend, 'formula_changed');
    assert.equal(cmp.formulaChanged, true);
    assert.equal(cmp.scoreDelta, null);

    // Retention planner keeps formula boundary
    const retention = planRetention(
        [
            {
                id: 's1',
                productId: 501,
                capturedAt: '2026-01-01T00:00:00.000Z',
                technicalFormulaVersion: 'beta-tech-1.0',
                confidenceFormulaVersion: 'beta-conf-1.0',
            },
            {
                id: 's2',
                productId: 501,
                capturedAt: NOW,
                technicalFormulaVersion: 'beta-tech-2.0',
                confidenceFormulaVersion: 'beta-conf-1.0',
            },
        ],
        NOW
    );
    assert.ok(retention.keep.includes('s1'));
    assert.ok(retention.keep.includes('s2'));
});

test('Beta Gate — Logistics provider failure falls back transparently and never claims official quote', async () => {
    const storage = createMemoryQuoteCacheStorage();
    const failingAdapter = createSuperFreteAdapter({
        token: 'synthetic-test-token',
        fetchImpl: async () => ({
            ok: false,
            status: 503,
            json: async () => ({ message: 'Service Unavailable' }),
        }),
    });

    const keyInput = {
        provider: 'superfrete',
        originPostalCode: '18207185',
        destinationPostalCode: '01310100',
        country: 'BR',
        weightKg: 0.7,
        lengthCm: 30,
        widthCm: 25,
        heightCm: 20,
        configVersion: 'v1',
    };
    const key = buildShippingQuoteCacheKey(keyInput);
    assert.ok(key.startsWith('sq:superfrete:v1:'));

    const res = await getOrFetchShippingQuote({
        keyInput,
        request: {
            originPostalCode: '18207185',
            destinationPostalCode: '01310100',
            country: 'BR',
            weightKg: 0.7,
            lengthCm: 30,
            widthCm: 25,
            heightCm: 20,
        },
        adapter: failingAdapter,
        storage,
        nowIso: NOW,
        fallbackOptions: [
            {
                serviceCode: 'PAC',
                serviceName: 'PAC (est.)',
                priceBrl: 23.9,
                transitDays: 5,
                transitMinDays: 3,
                transitMaxDays: 5,
                carrier: 'Correios',
            },
        ],
    });

    assert.equal(res.isOfficialQuote, false);
    assert.equal(res.entry.source, 'estimated_fallback');
    assert.equal(res.entry.failureKind, 'http_5xx');
});

test('Beta Gate — Governance invariants: zero historical migration edits, zero feed edits, read-only & cron-off enforced', () => {
    const flags = resolveMerchant3BetaFlags({ MERCHANT_3_BETA_ENABLED: 'true' });
    assert.equal(flags.intelligenceEnabled, true);
    assert.equal(flags.writeLocked, true);
    assert.equal(flags.cronEnabled, false);
    assert.equal(flags.aiEnabled, false);

    // Ensure no historical migration or XML feed was modified
    const diffProtected = execFileSync(
        'git',
        [
            'diff',
            '--name-only',
            'HEAD',
            '--',
            'supabase/migrations/20261005000100_secure_admin_rls.sql',
            'supabase/migrations/20261006000100_atomic_raffle_operations.sql',
            'supabase/migrations/20261014000100_fix_raffle_multi_prize_draw.sql',
            'supabase/migrations/20261117000000_promotional_pricing_and_campaign_discounts.sql',
            'supabase/migrations/20261129000000_produtos_updated_at.sql',
            'supabase/migrations/20261130000000_merchant_2_0_commercial_fields.sql',
            'supabase/migrations/20261130120000_security_hotfix_1_0.sql',
            'supabase/migrations/20261201000000_merchant_2_1_logistics_and_policies.sql',
            'supabase/migrations/20261205000000_merchant_3_0_alpha_core.sql',
            'supabase/migrations/20261206000000_merchant_3_0_alpha4_stability.sql',
            'supabase/migrations/20261207000000_security_hotfix_1_2_storage.sql',
            'app/api/google-feed',
            'lib/merchant.ts',
            'lib/merchant-xml.ts',
        ],
        { encoding: 'utf8' }
    ).trim();
    assert.equal(diffProtected, '', `Arquivos protegidos foram alterados: ${diffProtected}`);
    const baseWrangler = execFileSync('git', ['show', '4f2f8efa2025bc11b6b25272cfb1db6278090942:wrangler.jsonc'], {
        encoding: 'utf8',
    }).replaceAll('\r\n', '\n').trim();
    const wrangler = fs.readFileSync(path.join(ROOT, 'wrangler.jsonc'), 'utf8').replaceAll('\r\n', '\n').trim();
    assert.equal(wrangler, baseWrangler.replace('"main": ".open-next/worker.js"', '"main": "merchant-worker.mjs"'));

    // Ensure Beta migration & rollback exist
    assert.equal(
        fs.existsSync(path.join(ROOT, 'supabase/migrations/20261208000000_merchant_3_0_beta_intelligence.sql')),
        true
    );
    assert.equal(
        fs.existsSync(path.join(ROOT, 'supabase/rollbacks/20261208000000_merchant_3_0_beta_intelligence_rollback.sql')),
        true
    );
});
