import assert from 'node:assert/strict';
import test from 'node:test';
import {
    mapAvailabilityToSchemaOrg,
    resolveManufacturingMode,
    resolveMerchantAvailability,
    resolveProductPurchaseEligibility,
    validateMerchantProduct,
    type MerchantProductInput,
} from '../lib/merchant.ts';
import { buildGoogleMerchantItemXml } from '../lib/merchant-xml.ts';
import { PRONTA_ENTREGA_TAG } from '../utils/productAvailability.ts';

const FIXED_NOW = Date.parse('2026-11-15T12:00:00Z');
const FUTURE_DATE = '2026-12-10T15:00:00.000Z';
const PAST_DATE = '2026-11-01T10:00:00.000Z';

function createBaseProduct(overrides: Partial<MerchantProductInput> = {}): MerchantProductInput {
    return {
        id: 88,
        nome: 'Luva de Soldador TIG Couro Premium',
        descricao: 'Luva confeccionada em couro macio com alta sensibilidade térmica para solda TIG.',
        preco: 149.9,
        categoria_id: 4,
        categoriaNome: 'Luvas de Solda',
        em_estoque: true,
        imagens: ['https://cdn.example.com/luva-88.webp'],
        brand: 'Gringa Style',
        mpn: 'GS-088',
        shipping_label: 'gringa_padrao',
        weight: 0.4,
        shipping_length: 30,
        shipping_width: 16,
        shipping_height: 6,
        merchant_enabled: true,
        ...overrides,
    };
}

test('em_estoque=true with availability=out_of_stock blocks purchase and flags inconsistentWithStock', () => {
    const product = createBaseProduct({
        em_estoque: true,
        availability: 'out_of_stock',
    });

    const eligibility = resolveProductPurchaseEligibility(product);
    assert.equal(eligibility.purchasable, false);
    assert.equal(eligibility.availability, 'out_of_stock');
    assert.equal(eligibility.inconsistentWithStock, true);
    assert.equal(eligibility.isPreorder, false);
    assert.equal(eligibility.isBackorder, false);
    assert.equal(eligibility.label, 'Fora de Estoque');

    const merchantAvail = resolveMerchantAvailability(product);
    assert.equal(merchantAvail.availability, eligibility.availability);
    assert.equal(merchantAvail.inconsistentWithStock, true);

    const diagnostic = validateMerchantProduct(product, { now: FIXED_NOW });
    assert.equal(diagnostic.eligibleForFeed, false);
    assert.ok(diagnostic.errors.some((issue) => issue.code === 'INCONSISTENT_AVAILABILITY'));
    assert.equal(buildGoogleMerchantItemXml(product, { now: FIXED_NOW }), null);
});

test('em_estoque=false with availability=preorder and valid availability_date allows purchase as preorder', () => {
    const product = createBaseProduct({
        em_estoque: false,
        availability: 'preorder',
        availability_date: FUTURE_DATE,
    });

    const eligibility = resolveProductPurchaseEligibility(product, FIXED_NOW);
    assert.equal(eligibility.purchasable, true);
    assert.equal(eligibility.availability, 'preorder');
    assert.equal(eligibility.availabilityDate, '2026-12-10T15:00:00Z');
    assert.equal(eligibility.isPreorder, true);
    assert.equal(eligibility.isBackorder, false);
    assert.equal(eligibility.inconsistentWithStock, false);
    assert.equal(eligibility.availabilityDateExpired, false);
    assert.equal(eligibility.reason, null);
    assert.equal(eligibility.label, 'Pré-venda');

    const xml = buildGoogleMerchantItemXml(product, { now: FIXED_NOW });
    assert.ok(xml);
    assert.match(xml, /<g:availability>preorder<\/g:availability>/);
    assert.match(xml, /<g:availability_date>2026-12-10T15:00:00Z<\/g:availability_date>/);
});

test('availability=preorder without valid availability_date blocks purchase and excludes XML', () => {
    const missingDate = createBaseProduct({
        em_estoque: false,
        availability: 'preorder',
        availability_date: null,
    });

    const eligibilityMissing = resolveProductPurchaseEligibility(missingDate);
    assert.equal(eligibilityMissing.purchasable, false);
    assert.equal(eligibilityMissing.availability, 'preorder');
    assert.equal(eligibilityMissing.availabilityDate, null);
    assert.equal(eligibilityMissing.isPreorder, true);
    assert.ok(eligibilityMissing.reason);

    const invalidDate = createBaseProduct({
        em_estoque: false,
        availability: 'preorder',
        availability_date: 'data-invalida',
    });

    const eligibilityInvalid = resolveProductPurchaseEligibility(invalidDate);
    assert.equal(eligibilityInvalid.purchasable, false);
    assert.equal(eligibilityInvalid.availabilityDate, null);

    const diag = validateMerchantProduct(missingDate, { now: FIXED_NOW });
    assert.equal(diag.eligibleForFeed, false);
    assert.ok(diag.errors.some((issue) => issue.code === 'MISSING_PREORDER_DATE'));
    assert.equal(buildGoogleMerchantItemXml(missingDate, { now: FIXED_NOW }), null);
});

test('em_estoque=false with availability=backorder requires availability_date for purchase and XML', () => {
    const product = createBaseProduct({
        em_estoque: false,
        availability: 'backorder',
        availability_date: FUTURE_DATE,
    });

    const eligibility = resolveProductPurchaseEligibility(product, FIXED_NOW);
    assert.equal(eligibility.purchasable, true);
    assert.equal(eligibility.availability, 'backorder');
    assert.equal(eligibility.availabilityDate, '2026-12-10T15:00:00Z');
    assert.equal(eligibility.isBackorder, true);
    assert.equal(eligibility.isPreorder, false);
    assert.equal(eligibility.inconsistentWithStock, false);
    assert.equal(eligibility.availabilityDateExpired, false);
    assert.equal(eligibility.reason, null);
    assert.equal(eligibility.label, 'Em reposição');

    const xml = buildGoogleMerchantItemXml(product, { now: FIXED_NOW });
    assert.ok(xml);
    assert.match(xml, /<g:availability>backorder<\/g:availability>/);
    assert.match(xml, /<g:availability_date>2026-12-10T15:00:00Z<\/g:availability_date>/);

    const withoutDate = createBaseProduct({
        em_estoque: false,
        availability: 'backorder',
        availability_date: null,
    });
    const eligibilityWithoutDate = resolveProductPurchaseEligibility(withoutDate, FIXED_NOW);
    assert.equal(eligibilityWithoutDate.purchasable, false);
    assert.equal(eligibilityWithoutDate.availability, 'backorder');
    assert.equal(eligibilityWithoutDate.availabilityDate, null);
    assert.equal(eligibilityWithoutDate.isBackorder, true);
    assert.equal(eligibilityWithoutDate.inconsistentWithStock, false);
    assert.equal(eligibilityWithoutDate.availabilityDateExpired, false);
    assert.ok(eligibilityWithoutDate.reason);

    const diagWithoutDate = validateMerchantProduct(withoutDate, { now: FIXED_NOW });
    assert.equal(diagWithoutDate.eligibleForFeed, false);
    assert.ok(diagWithoutDate.errors.some((issue) => issue.code === 'MISSING_BACKORDER_DATE'));
    assert.equal(buildGoogleMerchantItemXml(withoutDate, { now: FIXED_NOW }), null);
});

test('expired availability_date flags availabilityDateExpired=true and EXPIRED_AVAILABILITY_DATE warning on preorder and backorder', () => {
    for (const availability of ['preorder', 'backorder'] as const) {
        const expiredProduct = createBaseProduct({
            em_estoque: false,
            availability,
            availability_date: PAST_DATE,
        });

        const eligibility = resolveProductPurchaseEligibility(expiredProduct, FIXED_NOW);
        assert.equal(eligibility.availability, availability);
        assert.equal(eligibility.availabilityDateExpired, true);

        const merchantAvail = resolveMerchantAvailability(expiredProduct, FIXED_NOW);
        assert.equal(merchantAvail.availabilityDateExpired, true);

        const diag = validateMerchantProduct(expiredProduct, { now: FIXED_NOW });
        assert.equal(diag.resolved.availabilityDateExpired, true);
        assert.ok(diag.warnings.some((issue) => issue.code === 'EXPIRED_AVAILABILITY_DATE'));
    }
});

test('em_estoque=false with availability=in_stock blocks purchase and resolves out_of_stock with inconsistency', () => {
    const product = createBaseProduct({
        em_estoque: false,
        availability: 'in_stock',
    });

    const eligibility = resolveProductPurchaseEligibility(product);
    assert.equal(eligibility.purchasable, false);
    assert.equal(eligibility.availability, 'out_of_stock');
    assert.equal(eligibility.inconsistentWithStock, true);
    assert.equal(eligibility.isPreorder, false);
    assert.equal(eligibility.isBackorder, false);
    assert.equal(eligibility.label, 'Fora de Estoque');
});

test('em_estoque=true with availability=null is purchasable in_stock with Pronta Entrega vs Sob Encomenda label', () => {
    const prontaEntregaByTag = createBaseProduct({
        em_estoque: true,
        availability: null,
        tags: [PRONTA_ENTREGA_TAG],
    });
    const resPronta = resolveProductPurchaseEligibility(prontaEntregaByTag);
    assert.equal(resPronta.purchasable, true);
    assert.equal(resPronta.availability, 'in_stock');
    assert.equal(resPronta.inconsistentWithStock, false);
    assert.equal(resPronta.label, 'Pronta Entrega');

    const sobEncomenda = createBaseProduct({
        em_estoque: true,
        availability: null,
        tags: ['couro'],
        pronta_entrega: false,
    });
    const resSobEncomenda = resolveProductPurchaseEligibility(sobEncomenda);
    assert.equal(resSobEncomenda.purchasable, true);
    assert.equal(resSobEncomenda.availability, 'in_stock');
    assert.equal(resSobEncomenda.manufacturingMode, 'sob_encomenda');
    assert.equal(resSobEncomenda.isBackorder, false);
    assert.equal(resSobEncomenda.inconsistentWithStock, false);
    assert.equal(resSobEncomenda.label, 'Sob Encomenda');
});

test('made-to-order and custom products stay in_stock with handling time and never emit backorder or fictitious dates', () => {
    const customMask = createBaseProduct({
        id: 35,
        nome: 'Máscara de Solda Personalizada Gringa Style modelo 2027',
        em_estoque: true,
        availability: 'in_stock',
        availability_date: FUTURE_DATE, // residual date must not leak into in_stock
        min_handling_time: 5,
        max_handling_time: 10,
        tags: ['mascara personalizada', 'couro'],
        custom_label_4: 'sob_encomenda',
    });

    assert.equal(resolveManufacturingMode(customMask), 'sob_encomenda');

    const eligibility = resolveProductPurchaseEligibility(customMask, FIXED_NOW);
    assert.equal(eligibility.purchasable, true);
    assert.equal(eligibility.availability, 'in_stock');
    assert.equal(eligibility.availabilityDate, null);
    assert.equal(eligibility.isBackorder, false);
    assert.equal(eligibility.isPreorder, false);
    assert.equal(eligibility.manufacturingMode, 'sob_encomenda');
    assert.equal(eligibility.label, 'Sob Encomenda');

    const diag = validateMerchantProduct(customMask, { now: FIXED_NOW });
    assert.equal(diag.status, 'valid');
    assert.equal(diag.warnings.length, 0);
    assert.equal(diag.eligibleForFeed, true);
    assert.equal(diag.resolved.availability, 'in_stock');
    assert.equal(diag.resolved.availabilityDate, null);
    assert.equal(diag.resolved.availabilitySchemaOrg, mapAvailabilityToSchemaOrg('in_stock'));
    assert.equal(diag.resolved.minHandlingTime, 5);
    assert.equal(diag.resolved.maxHandlingTime, 10);

    const xml = buildGoogleMerchantItemXml(customMask, { now: FIXED_NOW });
    assert.ok(xml);
    assert.match(xml, /<g:availability>in_stock<\/g:availability>/);
    assert.match(xml, /<g:min_handling_time>5<\/g:min_handling_time>/);
    assert.match(xml, /<g:max_handling_time>10<\/g:max_handling_time>/);
    assert.doesNotMatch(xml, /<g:availability>backorder<\/g:availability>/);
    assert.doesNotMatch(xml, /<g:availability_date>/);
});

test('parity between resolveProductPurchaseEligibility, resolveMerchantAvailability and XML <g:availability>', () => {
    const eligibleCases: MerchantProductInput[] = [
        createBaseProduct({ id: 1, em_estoque: true, availability: null }),
        createBaseProduct({ id: 2, em_estoque: false, availability: null }),
        createBaseProduct({
            id: 3,
            em_estoque: false,
            availability: 'preorder',
            availability_date: FUTURE_DATE,
        }),
        createBaseProduct({
            id: 4,
            em_estoque: false,
            availability: 'backorder',
            availability_date: FUTURE_DATE,
        }),
    ];

    for (const product of eligibleCases) {
        const eligibility = resolveProductPurchaseEligibility(product, FIXED_NOW);
        const merchantAvail = resolveMerchantAvailability(product, FIXED_NOW);
        const xml = buildGoogleMerchantItemXml(product, { now: FIXED_NOW });

        assert.equal(merchantAvail.availability, eligibility.availability);
        assert.equal(merchantAvail.availabilityDate, eligibility.availabilityDate);
        assert.equal(merchantAvail.inconsistentWithStock, eligibility.inconsistentWithStock);
        assert.equal(merchantAvail.availabilityDateExpired, eligibility.availabilityDateExpired);
        assert.ok(xml, `Expected XML for product ${product.id}`);
        assert.match(xml, new RegExp(`<g:availability>${eligibility.availability}</g:availability>`));
    }

    const blockedCases: MerchantProductInput[] = [
        createBaseProduct({ id: 5, em_estoque: true, availability: 'out_of_stock' }),
        createBaseProduct({ id: 6, em_estoque: false, availability: 'in_stock' }),
        createBaseProduct({ id: 7, em_estoque: false, availability: 'preorder', availability_date: null }),
        createBaseProduct({ id: 8, em_estoque: false, availability: 'backorder', availability_date: null }),
    ];

    for (const product of blockedCases) {
        const eligibility = resolveProductPurchaseEligibility(product, FIXED_NOW);
        const merchantAvail = resolveMerchantAvailability(product, FIXED_NOW);
        assert.equal(merchantAvail.availability, eligibility.availability);
        assert.equal(merchantAvail.inconsistentWithStock, eligibility.inconsistentWithStock);
        assert.equal(merchantAvail.availabilityDateExpired, eligibility.availabilityDateExpired);
        assert.equal(buildGoogleMerchantItemXml(product, { now: FIXED_NOW }), null);
    }
});

test('omitting shipping dimensions flags MISSING_DIMENSIONS warning while keeping item eligible and purchasable', () => {
    const productWithoutDims = createBaseProduct({
        id: 89,
        shipping_length: null,
        shipping_width: null,
        shipping_height: null,
    });

    const eligibility = resolveProductPurchaseEligibility(productWithoutDims, FIXED_NOW);
    assert.equal(eligibility.purchasable, true);
    assert.equal(eligibility.availability, 'in_stock');

    const diag = validateMerchantProduct(productWithoutDims, { now: FIXED_NOW });
    assert.equal(diag.status, 'warning');
    assert.equal(diag.eligibleForFeed, true);
    assert.equal(diag.resolved.hasDimensions, false);
    assert.ok(diag.warnings.some((issue) => issue.code === 'MISSING_DIMENSIONS'));
});
