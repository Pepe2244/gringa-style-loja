import assert from 'node:assert/strict';
import test from 'node:test';
import {
    COMMERCIAL_FORMULA_VERSION,
    CONFIDENCE_FORMULA_VERSION,
    TECHNICAL_FORMULA_VERSION,
    type CommercialPerformanceMetrics,
    type ShippingDiagnostic,
} from '../lib/merchant-intelligence/types.ts';
import {
    COMMERCIAL_WEIGHTS,
    CONFIDENCE_WEIGHTS,
    GOOGLE_STALE_HOURS,
    HIGH_TECHNICAL_SCORE,
    LOW_CONFIDENCE_SCORE,
    SCHEMA_STALE_HOURS,
    SHIPPING_STALE_HOURS,
    STALE_EVIDENCE_FACTOR,
    TECHNICAL_WEIGHTS,
    calculateCommercialPerformance,
    calculateDataConfidence,
    calculateProductScores,
    calculateTechnicalHealth,
    emptyConsistency,
    weightsSumToOne,
    type ProductScoringInput,
} from '../lib/merchant-intelligence/scoring/index.ts';

const NOW = '2026-12-02T12:00:00Z';

function makeShipping(overrides: Partial<ShippingDiagnostic> = {}): ShippingDiagnostic {
    return {
        productId: 101,
        weightKg: 0.8,
        dimensionsCm: { length: 28, width: 22, height: 18 },
        missingFields: [],
        invalidFields: [],
        handlingTimeDays: { min: 1, max: 2 },
        policyLabel: 'Correios PAC/SEDEX',
        isManual: false,
        isFree: false,
        isCalculated: true,
        isFallback: false,
        rateOrigin: 'calculated_provider',
        deadlineOrigin: 'provider',
        regionalCoverage: [],
        providerStatus: 'configured',
        notes: [],
        ...overrides,
    };
}

function makeHealthyInput(overrides: Partial<ProductScoringInput> = {}): ProductScoringInput {
    return {
        productId: 101,
        catalog: {
            name: 'Máscara de Solda Automática Profissional Gringa Style',
            slug: 'mascara-solda-automatica-profissional',
            description:
                'Máscara de solda com escurecimento automático DIN 9-13, casco em poliamida de alta resistência e ajuste ergonômico para uso profissional.',
            price: 499.9,
            promoPrice: 449.9,
            promoStart: '2026-12-01T00:00:00Z',
            promoEnd: '2026-12-15T23:59:59Z',
            inStock: true,
            availability: 'in_stock',
            imageCount: 4,
            hasMainImage: true,
            googleProductCategory: 'Hardware > Tools > Welding Equipment',
            productType: 'EPI > Máscaras de Solda',
            condition: 'new',
            brand: 'Gringa Style',
            gtin: '7891000315507',
            mpn: 'GS-MS-001',
            identifierExists: true,
            color: null,
            size: null,
            gender: null,
            ageGroup: null,
            material: 'Poliamida',
            requiresApparelAttributes: false,
            createdAt: '2026-09-01T10:00:00Z',
            updatedAt: '2026-12-01T10:00:00Z',
        },
        google: {
            approval: 'approved',
            associated: true,
            responseComplete: true,
            issuesObserved: true,
            issues: [],
            observedAt: '2026-12-02T10:00:00Z',
        },
        shipping: makeShipping(),
        shippingObservedAt: '2026-12-02T09:00:00Z',
        seoSchema: {
            jsonLdProduct: true,
            jsonLdOfferValid: true,
            observedAt: '2026-12-01T12:00:00Z',
        },
        consistency: {
            priceMatchesGoogle: true,
            availabilityMatchesGoogle: true,
            titleMatchesGoogle: true,
            identifiersMatchGoogle: true,
            feedMatchesCatalog: true,
        },
        ...overrides,
    };
}

test('all configured weight tables sum to 1', () => {
    assert.equal(weightsSumToOne(TECHNICAL_WEIGHTS), true);
    assert.equal(weightsSumToOne(CONFIDENCE_WEIGHTS), true);
    assert.equal(weightsSumToOne(COMMERCIAL_WEIGHTS), true);
});

test('healthy product produces 100 technical score, 100 confidence, and is not provisional', () => {
    const input = makeHealthyInput();
    const result = calculateProductScores(input, null, NOW, ['rec:none']);

    assert.equal(result.technical.formulaVersion, TECHNICAL_FORMULA_VERSION);
    assert.equal(result.technical.calculatedAt, NOW);
    assert.equal(result.technical.status, 'available');
    assert.equal(result.technical.score, 100);
    assert.equal(result.technical.coverage, 1);
    assert.equal(result.technical.lossReasons.length, 0);
    assert.equal(result.technical.unknownFields.length, 0);
    assert.deepEqual(result.technical.recommendationKeys, ['rec:none']);
    assert.ok(result.technical.notApplicableCriteria.includes('commercial_attributes.apparel'));

    assert.equal(result.confidence.formulaVersion, CONFIDENCE_FORMULA_VERSION);
    assert.equal(result.confidence.status, 'available');
    assert.equal(result.confidence.score, 100);
    assert.equal(result.confidence.provisionalTechnical, false);
    assert.equal(result.confidence.provisionalReason, null);
    assert.equal(result.confidence.components.length, 8);
});

test('unknown != 0: null shipping and null seoSchema do not score as 0', () => {
    const input = makeHealthyInput({
        shipping: null,
        shippingObservedAt: null,
        seoSchema: null,
    });

    const tech = calculateTechnicalHealth(input, NOW);
    const logistics = tech.dimensions.find((d) => d.id === 'logistics')!;
    const seo = tech.dimensions.find((d) => d.id === 'seo_schema')!;

    assert.equal(logistics.status, 'unavailable');
    assert.equal(logistics.score, null);
    assert.equal(logistics.coverage, 0);
    assert.ok(logistics.unknownFields.includes('shipping.diagnostic'));

    // SEO catalog checks are 100, JSON-LD checks are unknown -> still score 100 on known checks
    assert.equal(seo.score, 100);
    assert.ok(seo.unknownFields.includes('seoSchema.jsonLdProduct'));
    assert.ok(seo.unknownFields.includes('seoSchema.jsonLdOfferValid'));

    // Overall remains 100 because unknown checks are excluded from denominator
    assert.equal(tech.score, 100);
    assert.equal(tech.status, 'available');
    assert.ok(tech.coverage < 1 && tech.coverage >= 0.6);
});

test('google pending/unknown approval and incomplete response absence are unknown, not 0', () => {
    const input = makeHealthyInput({
        google: {
            approval: 'pending',
            associated: false,
            responseComplete: false,
            issuesObserved: false,
            issues: [],
            observedAt: NOW,
        },
    });

    const tech = calculateTechnicalHealth(input, NOW);
    const gs = tech.dimensions.find((d) => d.id === 'google_status')!;
    assert.equal(gs.status, 'unavailable');
    assert.equal(gs.score, null);
    assert.ok(gs.unknownFields.includes('google.approval_pending'));
    assert.ok(gs.unknownFields.includes('google.associated'));
    assert.ok(gs.unknownFields.includes('google.issues'));

    // When responseComplete === true, associated === false IS invalid (credit 0)
    const completeAbsence = makeHealthyInput({
        google: {
            approval: 'disapproved',
            associated: false,
            responseComplete: true,
            issuesObserved: true,
            issues: [],
            observedAt: NOW,
        },
    });
    const tech2 = calculateTechnicalHealth(completeAbsence, NOW);
    const gs2 = tech2.dimensions.find((d) => d.id === 'google_status')!;
    assert.equal(gs2.status, 'available');
    assert.ok(gs2.score !== null && gs2.score < 50);
    assert.ok(gs2.lossReasons.some((r) => r.includes('reprovado')));
    assert.ok(gs2.lossReasons.some((r) => r.includes('não associado')));
});

test('stale evidence discounts effective weight by STALE_EVIDENCE_FACTOR (never 0)', () => {
    const staleGoogleTime = new Date(
        Date.parse(NOW) - (GOOGLE_STALE_HOURS + 5) * 3_600_000
    ).toISOString();
    const staleShippingTime = new Date(
        Date.parse(NOW) - (SHIPPING_STALE_HOURS + 10) * 3_600_000
    ).toISOString();
    const staleSchemaTime = new Date(
        Date.parse(NOW) - (SCHEMA_STALE_HOURS + 24) * 3_600_000
    ).toISOString();

    const input = makeHealthyInput({
        google: {
            approval: 'approved',
            associated: true,
            responseComplete: true,
            issuesObserved: true,
            issues: [],
            observedAt: staleGoogleTime,
        },
        shippingObservedAt: staleShippingTime,
        seoSchema: {
            jsonLdProduct: true,
            jsonLdOfferValid: true,
            observedAt: staleSchemaTime,
        },
    });

    const tech = calculateTechnicalHealth(input, NOW);
    const gs = tech.dimensions.find((d) => d.id === 'google_status')!;
    const log = tech.dimensions.find((d) => d.id === 'logistics')!;

    assert.equal(gs.score, 100);
    assert.ok(Math.abs(gs.coverage - STALE_EVIDENCE_FACTOR) < 1e-6);
    assert.equal(gs.status, 'provisional');
    assert.equal(log.score, 100);
    assert.ok(Math.abs(log.coverage - STALE_EVIDENCE_FACTOR) < 1e-6);
});

test('coverage thresholds: unavailable (< 0.3), provisional (0.3..0.6), available (>= 0.6)', () => {
    // Minimal unknown-heavy input -> coverage < 0.3 -> unavailable
    const almostEmpty: ProductScoringInput = {
        productId: 202,
        catalog: {
            name: null,
            slug: null,
            description: null,
            price: null,
            promoPrice: null,
            promoStart: null,
            promoEnd: null,
            inStock: null,
            availability: null,
            imageCount: 0,
            hasMainImage: false,
            googleProductCategory: null,
            productType: null,
            condition: null,
            brand: null,
            gtin: null,
            mpn: null,
            identifierExists: false, // identifiers -> not_applicable
            color: null,
            size: null,
            gender: null,
            ageGroup: null,
            material: null,
            requiresApparelAttributes: false,
            createdAt: '2026-01-01T00:00:00Z',
            updatedAt: '2026-01-01T00:00:00Z', // stale catalog (>90d)
        },
        google: null,
        shipping: null,
        shippingObservedAt: null,
        seoSchema: null,
        consistency: null,
    };

    // Make commercial_attributes & seo_schema also stale-discounted by having only price/availability unknown
    // Let's verify exact coverage and test both < 0.3 and 0.3..0.6 explicitly:
    const techUnavailable = calculateTechnicalHealth(
        {
            ...almostEmpty,
            catalog: {
                ...almostEmpty.catalog,
                name: 'Produto Teste Com Título Adequado',
                description: 'Descrição longa suficiente para testar cobertura baixa com dados desatualizados no catálogo.',
                slug: 'produto-teste',
                hasMainImage: true,
                imageCount: 2,
                googleProductCategory: 'Hardware',
                productType: 'Ferramentas',
            },
        },
        NOW
    );
    // google_status (0.25) = 0, logistics (0.20) = 0, price_availability (0.15) = 0, identifiers = N/A (excluded)
    // applicableNominalWeight = 0.90; commercial_attributes (~0.88 * 0.5 * 0.20) + seo_schema (~0.55 * 0.5 * 0.10) < 0.27 -> coverage < 0.30!
    assert.ok(techUnavailable.coverage < 0.3, `Expected coverage < 0.3, got ${techUnavailable.coverage}`);
    assert.equal(techUnavailable.status, 'unavailable');
    assert.equal(techUnavailable.score, null);

    // Provisional: google null (0.25) + shipping null (0.20) => remaining 0.55 (< 0.60, >= 0.30)
    const provisionalInput = makeHealthyInput({
        google: null,
        shipping: null,
        shippingObservedAt: null,
        seoSchema: null,
    });
    const techProv = calculateTechnicalHealth(provisionalInput, NOW);
    assert.ok(techProv.coverage >= 0.3 && techProv.coverage < 0.6, `Got coverage ${techProv.coverage}`);
    assert.equal(techProv.status, 'provisional');
    assert.equal(techProv.score, 100);
});

test('apparel attributes are only evaluated when requiresApparelAttributes is true', () => {
    const nonApparel = makeHealthyInput();
    nonApparel.catalog.requiresApparelAttributes = false;
    nonApparel.catalog.color = null;
    nonApparel.catalog.size = null;
    const t1 = calculateTechnicalHealth(nonApparel, NOW);
    assert.equal(t1.dimensions.find((d) => d.id === 'commercial_attributes')!.score, 100);

    const apparelMissing = makeHealthyInput();
    apparelMissing.catalog.requiresApparelAttributes = true;
    apparelMissing.catalog.color = 'Preto';
    apparelMissing.catalog.size = null;
    apparelMissing.catalog.gender = null;
    apparelMissing.catalog.ageGroup = null;
    const t2 = calculateTechnicalHealth(apparelMissing, NOW);
    const ca = t2.dimensions.find((d) => d.id === 'commercial_attributes')!;
    assert.ok(ca.score !== null && ca.score < 100);
    assert.ok(ca.lossReasons.some((r) => r.includes('tamanho')));
});

test('identifierExists === false marks GTIN and MPN as not_applicable without penalty', () => {
    const input = makeHealthyInput();
    input.catalog.identifierExists = false;
    input.catalog.gtin = null;
    input.catalog.mpn = null;
    input.catalog.brand = 'Artesanal';

    const tech = calculateTechnicalHealth(input, NOW);
    const ids = tech.dimensions.find((d) => d.id === 'identifiers')!;
    assert.equal(ids.score, 100);
    assert.ok(ids.notApplicableCriteria.includes('identifiers.gtin'));
    assert.ok(ids.notApplicableCriteria.includes('identifiers.mpn'));
});

test('invalid GTIN check digit is penalized in identifiers and confidence', () => {
    const input = makeHealthyInput();
    input.catalog.gtin = '7891000315508'; // wrong check digit

    const tech = calculateTechnicalHealth(input, NOW);
    const ids = tech.dimensions.find((d) => d.id === 'identifiers')!;
    assert.ok(ids.score !== null && ids.score < 70);
    assert.ok(ids.lossReasons.some((r) => r.includes('GTIN inválido')));

    const conf = calculateDataConfidence(input, tech, NOW);
    const idComp = conf.components.find((c) => c.id === 'identifier_quality')!;
    assert.equal(idComp.state, 'invalid');
    assert.equal(idComp.score, 50); // brand (30) + mpn (20), GTIN (0)
});

test('google issues are classified into their single target dimension without double penalizing google_status', () => {
    const input = makeHealthyInput({
        google: {
            approval: 'approved',
            associated: true,
            responseComplete: true,
            issuesObserved: true,
            issues: [
                { code: 'missing_shipping', severity: 'error', attribute: 'shipping' },
                { code: 'invalid_gtin', severity: 'error', attribute: 'gtin' },
            ],
            observedAt: NOW,
        },
    });

    const tech = calculateTechnicalHealth(input, NOW);
    const gs = tech.dimensions.find((d) => d.id === 'google_status')!;
    const log = tech.dimensions.find((d) => d.id === 'logistics')!;
    const ids = tech.dimensions.find((d) => d.id === 'identifiers')!;

    assert.equal(gs.score, 100);
    assert.ok(log.score !== null && log.score < 100);
    assert.ok(ids.score !== null && ids.score < 100);
});

test('logistics distinguishes manual vs free vs fallback and validates handling time', () => {
    const fallbackInput = makeHealthyInput({
        shipping: makeShipping({
            isCalculated: false,
            isFallback: true,
            rateOrigin: 'estimated_fallback',
            handlingTimeDays: { min: 3, max: 1 }, // invalid min > max
        }),
    });
    const tFallback = calculateTechnicalHealth(fallbackInput, NOW);
    const logFallback = tFallback.dimensions.find((d) => d.id === 'logistics')!;
    assert.ok(logFallback.score !== null && logFallback.score < 85);
    assert.ok(logFallback.lossReasons.some((r) => r.includes('fallback')));
    assert.ok(logFallback.lossReasons.some((r) => r.includes('manuseio')));

    const conflictInput = makeHealthyInput({
        shipping: makeShipping({
            isCalculated: false,
            isManual: true,
            isFree: true,
            rateOrigin: 'manual_policy',
        }),
    });
    const tConflict = calculateTechnicalHealth(conflictInput, NOW);
    const logConflict = tConflict.dimensions.find((d) => d.id === 'logistics')!;
    assert.ok(logConflict.lossReasons.some((r) => r.includes('manual não deve ser confundido com grátis')));
});

test('price_availability detects promo inconsistency and stock/availability mismatch', () => {
    const input = makeHealthyInput();
    input.catalog.promoPrice = 599.9; // >= regular price 499.9
    input.catalog.inStock = true;
    input.catalog.availability = 'out_of_stock';

    const tech = calculateTechnicalHealth(input, NOW);
    const pa = tech.dimensions.find((d) => d.id === 'price_availability')!;
    assert.ok(pa.score !== null && pa.score <= 50);
    assert.ok(pa.lossReasons.some((r) => r.includes('promocional')));
    assert.ok(pa.lossReasons.some((r) => r.includes('estoque')));
});

test('confidence flags provisionalTechnical when technical >= HIGH_TECHNICAL_SCORE and confidence < LOW_CONFIDENCE_SCORE', () => {
    const staleDate = '2025-01-01T00:00:00Z';
    const input = makeHealthyInput({
        catalog: {
            ...makeHealthyInput().catalog,
            gtin: null,
            mpn: null,
            brand: null,
            googleProductCategory: null,
            productType: null,
            updatedAt: staleDate,
        },
        google: {
            approval: 'approved',
            associated: true,
            responseComplete: true,
            issuesObserved: true,
            issues: [],
            observedAt: staleDate,
        },
        shipping: makeShipping({
            isCalculated: false,
            isFallback: true,
            rateOrigin: 'estimated_fallback',
            providerStatus: 'unconfigured',
            missingFields: ['height', 'width'],
            invalidFields: ['weight'],
        }),
        shippingObservedAt: staleDate,
        seoSchema: null,
        consistency: {
            priceMatchesGoogle: false,
            availabilityMatchesGoogle: false,
            titleMatchesGoogle: false,
            identifiersMatchGoogle: false,
            feedMatchesCatalog: false,
        },
    });

    const tech = calculateTechnicalHealth(input, NOW);
    // Ensure we test the exact threshold condition with a high technical score
    const highTech = { ...tech, score: Math.max(tech.score ?? 0, HIGH_TECHNICAL_SCORE + 5) };
    const conf = calculateDataConfidence(input, highTech, NOW);

    assert.ok(conf.score !== null && conf.score < LOW_CONFIDENCE_SCORE, `Expected conf < 60, got ${conf.score}`);
    assert.equal(conf.provisionalTechnical, true);
    assert.ok(conf.provisionalReason !== null && conf.provisionalReason.includes('provisório'));
});

test('commercial performance never penalizes new products (< 14 days)', () => {
    const recentCreatedAt = '2026-11-25T12:00:00Z'; // 7 days before NOW
    const res = calculateCommercialPerformance(
        { impressions: 500, clicks: 10, exposureDays: 7, verifiedConversions: 0 },
        recentCreatedAt,
        NOW
    );

    assert.equal(res.formulaVersion, COMMERCIAL_FORMULA_VERSION);
    assert.equal(res.status, 'insufficient_data');
    assert.equal(res.score, null);
    assert.equal(res.isNewProduct, true);
    assert.ok(res.reason && res.reason.includes('recém-cadastrado'));
    assert.deepEqual(res.futureIntegrations, ['merchant_reports', 'search_console', 'ga4']);
});

test('commercial performance returns insufficient_data when metrics are missing or below thresholds', () => {
    const oldCreatedAt = '2026-01-01T00:00:00Z';

    const noMetrics = calculateCommercialPerformance(null, oldCreatedAt, NOW);
    assert.equal(noMetrics.status, 'insufficient_data');
    assert.equal(noMetrics.score, null);
    assert.equal(noMetrics.isNewProduct, false);
    assert.ok(noMetrics.reason);

    const lowImpressions = calculateCommercialPerformance(
        { impressions: 40, clicks: 5, exposureDays: 30 },
        oldCreatedAt,
        NOW
    );
    assert.equal(lowImpressions.status, 'insufficient_data');
    assert.equal(lowImpressions.score, null);

    const lowExposure = calculateCommercialPerformance(
        { impressions: 500, clicks: 20, exposureDays: 10 },
        oldCreatedAt,
        NOW
    );
    assert.equal(lowExposure.status, 'insufficient_data');
    assert.equal(lowExposure.score, null);
});

test('commercial performance never counts whatsappClicksExcluded as conversions', () => {
    const oldCreatedAt = '2026-01-01T00:00:00Z';
    const baseMetrics: CommercialPerformanceMetrics = {
        impressions: 2000,
        clicks: 40, // CTR = 2% -> 100 pts
        verifiedConversions: 0, // 0% -> 0 pts
        trendDelta: 0, // neutral -> 50 pts
        exposureDays: 30,
        whatsappClicksExcluded: 0,
    };
    const withWhatsapp: CommercialPerformanceMetrics = {
        ...baseMetrics,
        whatsappClicksExcluded: 500,
    };

    const r1 = calculateCommercialPerformance(baseMetrics, oldCreatedAt, NOW);
    const r2 = calculateCommercialPerformance(withWhatsapp, oldCreatedAt, NOW);

    assert.equal(r1.status, 'available');
    assert.equal(r2.status, 'available');
    assert.equal(r1.score, r2.score);
    // Expected: 0.5*100 + 0.35*0 + 0.15*50 = 57.5 -> 58
    assert.equal(r1.score, 58);
    assert.equal(r2.metricsUsed.whatsappClicksExcluded, 500);
});

test('commercial performance calculates deterministic 0..100 score with full real evidence', () => {
    const oldCreatedAt = '2026-01-01T00:00:00Z';
    const res = calculateCommercialPerformance(
        {
            impressions: 5000,
            clicks: 100, // CTR = 0.02 -> 100
            verifiedConversions: 2, // Conv = 2/100 = 0.02 -> 100
            trendDelta: 1, // -> 100
            exposureDays: 30,
            sources: ['merchant_reports', 'ga4'],
        },
        oldCreatedAt,
        NOW
    );

    assert.equal(res.status, 'available');
    assert.equal(res.score, 100);
    assert.equal(res.reason, null);
    assert.equal(res.isNewProduct, false);
    assert.deepEqual(res.futureIntegrations, ['merchant_reports', 'search_console', 'ga4']);
});

test('scoring engine is strictly deterministic across repeated invocations', () => {
    const input = makeHealthyInput({ consistency: emptyConsistency() });
    const metrics: CommercialPerformanceMetrics = {
        impressions: 1000,
        clicks: 15,
        exposureDays: 21,
        trendDelta: 0.2,
    };

    const a = calculateProductScores(input, metrics, NOW, ['k1', 'k2']);
    const b = calculateProductScores(input, metrics, NOW, ['k1', 'k2']);

    assert.deepEqual(a, b);
});
