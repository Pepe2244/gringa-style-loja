import assert from 'node:assert/strict';
import test from 'node:test';
import { getUnitPriceWithCampaign, type ActiveCampaignForPricing } from '../lib/checkout-pricing.ts';
import {
    resolveMerchantAvailability,
    resolveMerchantHandlingTime,
    resolveMerchantPricing,
    resolveMerchantShipping,
    validateMerchantProduct,
    type MerchantProductInput,
} from '../lib/merchant.ts';
import { buildGoogleMerchantItemXml } from '../lib/merchant-xml.ts';

const FIXED_NOW = Date.parse('2026-11-15T12:00:00Z');

function createBaseProduct(overrides: Partial<MerchantProductInput> = {}): MerchantProductInput {
    return {
        id: 10,
        nome: 'Tocha TIG WP-26 Profissional Alta Amperagem',
        descricao: 'Tocha TIG ergonômica para soldagem industrial de alta performance.',
        preco: 350,
        categoria_id: 2,
        categoriaNome: 'Tochas TIG',
        em_estoque: true,
        imagens: ['https://cdn.example.com/tocha-10.webp'],
        brand: 'Gringa Style',
        mpn: 'TIG-WP26',
        weight: 1.2,
        merchant_enabled: true,
        ...overrides,
    };
}

test('regular price with active scheduled promotion emits sale_price and ISO UTC sale_price_effective_date', () => {
    const product = createBaseProduct({
        preco: 350,
        preco_promocional: 279.9,
        inicio_promocao: '2026-11-10T00:00:00.000Z',
        fim_promocao: '2026-11-20T23:59:59.000Z',
    });

    const pricing = resolveMerchantPricing(product, null, FIXED_NOW);
    assert.equal(pricing.regularPrice, 350);
    assert.equal(pricing.salePrice, 279.9);
    assert.equal(pricing.effectivePrice, 279.9);
    assert.equal(pricing.salePriceEffectiveDate, '2026-11-10T00:00:00Z/2026-11-20T23:59:59Z');

    const xml = buildGoogleMerchantItemXml(product, { now: FIXED_NOW });
    assert.ok(xml);
    assert.match(xml, /<g:price>350\.00 BRL<\/g:price>/);
    assert.match(xml, /<g:sale_price>279\.90 BRL<\/g:sale_price>/);
    assert.match(xml, /<g:sale_price_effective_date>2026-11-10T00:00:00Z\/2026-11-20T23:59:59Z<\/g:sale_price_effective_date>/);
});

test('expired or future promotion omits sale_price and sale_price_effective_date', () => {
    const expiredProduct = createBaseProduct({
        preco: 350,
        preco_promocional: 280,
        inicio_promocao: '2026-11-01T00:00:00Z',
        fim_promocao: '2026-11-10T23:59:59Z',
    });
    const expiredPricing = resolveMerchantPricing(expiredProduct, null, FIXED_NOW);
    assert.equal(expiredPricing.salePrice, null);
    assert.equal(expiredPricing.salePriceEffectiveDate, null);

    const expiredXml = buildGoogleMerchantItemXml(expiredProduct, { now: FIXED_NOW });
    assert.ok(expiredXml);
    assert.match(expiredXml, /<g:price>350\.00 BRL<\/g:price>/);
    assert.doesNotMatch(expiredXml, /<g:sale_price>/);
    assert.doesNotMatch(expiredXml, /<g:sale_price_effective_date>/);

    const futureProduct = createBaseProduct({
        preco: 350,
        preco_promocional: 280,
        inicio_promocao: '2026-11-20T00:00:00Z',
        fim_promocao: '2026-11-30T23:59:59Z',
    });
    const futurePricing = resolveMerchantPricing(futureProduct, null, FIXED_NOW);
    assert.equal(futurePricing.salePrice, null);
    assert.equal(futurePricing.salePriceEffectiveDate, null);

    const futureXml = buildGoogleMerchantItemXml(futureProduct, { now: FIXED_NOW });
    assert.ok(futureXml);
    assert.doesNotMatch(futureXml, /<g:sale_price>/);
});

test('invalid promotion (preco_promocional >= preco or <= 0) triggers INVALID_SALE_PRICE and excludes item from XML', () => {
    const equalPromo = createBaseProduct({
        preco: 200,
        preco_promocional: 200,
    });
    const equalDiag = validateMerchantProduct(equalPromo, { now: FIXED_NOW });
    assert.equal(equalDiag.eligibleForFeed, false);
    assert.ok(equalDiag.errors.some((issue) => issue.code === 'INVALID_SALE_PRICE'));
    assert.equal(buildGoogleMerchantItemXml(equalPromo, { now: FIXED_NOW }), null);

    const higherPromo = createBaseProduct({
        preco: 200,
        preco_promocional: 250,
    });
    const higherDiag = validateMerchantProduct(higherPromo, { now: FIXED_NOW });
    assert.ok(higherDiag.errors.some((issue) => issue.code === 'INVALID_SALE_PRICE'));
    assert.equal(buildGoogleMerchantItemXml(higherPromo, { now: FIXED_NOW }), null);

    const zeroPromo = createBaseProduct({
        preco: 200,
        preco_promocional: 0,
    });
    const zeroDiag = validateMerchantProduct(zeroPromo, { now: FIXED_NOW });
    assert.ok(zeroDiag.errors.some((issue) => issue.code === 'INVALID_SALE_PRICE'));
    assert.equal(buildGoogleMerchantItemXml(zeroPromo, { now: FIXED_NOW }), null);
});

test('active campaign (aplicar_em_todos and produtos_descontos with preco_fixo, percentual, fixo) matches getUnitPriceWithCampaign', () => {
    const campaign: ActiveCampaignForPricing = {
        id: 99,
        data_inicio: '2026-11-01T00:00:00Z',
        data_fim: '2026-11-30T23:59:59Z',
        tipo_desconto: 'percentual',
        valor_desconto: 10,
        aplicar_em_todos: true,
        produtos_descontos: [
            { produto_id: 101, tipo: 'preco_fixo', valor: 199.9 },
            { produto_id: 102, tipo: 'percentual', valor: 25 },
            { produto_id: 103, tipo: 'fixo', valor: 60 },
        ],
    };

    const cases: MerchantProductInput[] = [
        createBaseProduct({ id: 101, preco: 300 }), // preco_fixo -> 199.90
        createBaseProduct({ id: 102, preco: 200 }), // percentual 25% -> 150.00
        createBaseProduct({ id: 103, preco: 200 }), // fixo 60 -> 140.00
        createBaseProduct({ id: 104, preco: 100 }), // aplicar_em_todos 10% -> 90.00
    ];

    for (const product of cases) {
        const expected = getUnitPriceWithCampaign(
            {
                id: Number(product.id),
                preco: Number(product.preco),
                preco_promocional: null,
                preco_pix: null,
                em_estoque: true,
            },
            'cartao_credito',
            campaign,
            FIXED_NOW
        );

        const resolved = resolveMerchantPricing(product, campaign, FIXED_NOW);
        assert.equal(resolved.effectivePrice, expected);
        assert.equal(resolved.salePrice, expected);
        assert.equal(resolved.salePriceEffectiveDate, '2026-11-01T00:00:00Z/2026-11-30T23:59:59Z');

        const xml = buildGoogleMerchantItemXml(product, { activeCampaign: campaign, now: FIXED_NOW });
        assert.ok(xml);
        assert.match(xml, new RegExp(`<g:sale_price>${expected.toFixed(2)} BRL</g:sale_price>`));
    }
});

test('lower preco_pix does NOT override feed price/sale_price and flags PIX_PRICE_DIFFERS_FROM_FEED warning', () => {
    const product = createBaseProduct({
        preco: 400,
        preco_promocional: 350,
        preco_pix: 310,
    });

    const diagnostic = validateMerchantProduct(product, { now: FIXED_NOW });
    assert.equal(diagnostic.eligibleForFeed, true);
    assert.equal(diagnostic.resolved.regularPrice, 400);
    assert.equal(diagnostic.resolved.salePrice, 350);
    assert.equal(diagnostic.resolved.effectivePrice, 350);
    assert.equal(diagnostic.resolved.pixPrice, 310);
    assert.equal(diagnostic.resolved.pixPriceDiffersFromFeed, true);
    assert.ok(diagnostic.warnings.some((issue) => issue.code === 'PIX_PRICE_DIFFERS_FROM_FEED'));

    const xml = buildGoogleMerchantItemXml(product, { now: FIXED_NOW });
    assert.ok(xml);
    assert.match(xml, /<g:price>400\.00 BRL<\/g:price>/);
    assert.match(xml, /<g:sale_price>350\.00 BRL<\/g:sale_price>/);
    assert.doesNotMatch(xml, /310\.00 BRL/);
});

test('availability rules: em_estoque=false forces out_of_stock, detects INCONSISTENT_AVAILABILITY, and handles preorder dates', () => {
    const madeToOrderInStock = createBaseProduct({
        em_estoque: true,
        availability: 'in_stock',
        availability_date: null,
        min_handling_time: 5,
        max_handling_time: 10,
        tags: ['sob encomenda', 'personalizado'],
        custom_label_4: 'sob_encomenda',
    });
    const madeToOrderAvail = resolveMerchantAvailability(madeToOrderInStock, FIXED_NOW);
    assert.equal(madeToOrderAvail.availability, 'in_stock');
    assert.equal(madeToOrderAvail.manufacturingMode, 'sob_encomenda');
    assert.equal(madeToOrderAvail.availabilityDate, null);
    const madeToOrderXml = buildGoogleMerchantItemXml(madeToOrderInStock, { now: FIXED_NOW });
    assert.ok(madeToOrderXml);
    assert.match(madeToOrderXml, /<g:availability>in_stock<\/g:availability>/);
    assert.match(madeToOrderXml, /<g:min_handling_time>5<\/g:min_handling_time>/);
    assert.match(madeToOrderXml, /<g:max_handling_time>10<\/g:max_handling_time>/);
    assert.doesNotMatch(madeToOrderXml, /<g:availability_date>/);

    const outOfStockConsistent = createBaseProduct({
        em_estoque: false,
        availability: null,
    });
    const resOut = resolveMerchantAvailability(outOfStockConsistent);
    assert.equal(resOut.availability, 'out_of_stock');
    assert.equal(resOut.inconsistentWithStock, false);

    const outOfStockConflict = createBaseProduct({
        em_estoque: false,
        availability: 'in_stock',
    });
    const diagConflict = validateMerchantProduct(outOfStockConflict, { now: FIXED_NOW });
    assert.equal(diagConflict.resolved.availability, 'out_of_stock');
    assert.equal(diagConflict.resolved.inconsistentWithStock, true);
    assert.ok(diagConflict.errors.some((issue) => issue.code === 'INCONSISTENT_AVAILABILITY'));
    assert.equal(buildGoogleMerchantItemXml(outOfStockConflict, { now: FIXED_NOW }), null);

    const preorderValid = createBaseProduct({
        em_estoque: true,
        availability: 'preorder',
        availability_date: '2026-12-01T10:00:00.000Z',
    });
    const preorderXml = buildGoogleMerchantItemXml(preorderValid, { now: FIXED_NOW });
    assert.ok(preorderXml);
    assert.match(preorderXml, /<g:availability>preorder<\/g:availability>/);
    assert.match(preorderXml, /<g:availability_date>2026-12-01T10:00:00Z<\/g:availability_date>/);

    const preorderMissingDate = createBaseProduct({
        em_estoque: true,
        availability: 'preorder',
        availability_date: null,
    });
    const diagPreorder = validateMerchantProduct(preorderMissingDate, { now: FIXED_NOW });
    assert.ok(diagPreorder.errors.some((issue) => issue.code === 'MISSING_PREORDER_DATE'));
    assert.equal(buildGoogleMerchantItemXml(preorderMissingDate, { now: FIXED_NOW }), null);

    const backorderValid = createBaseProduct({
        em_estoque: false,
        availability: 'backorder',
        availability_date: '2026-12-05T10:00:00.000Z',
    });
    const backorderAvail = resolveMerchantAvailability(backorderValid, FIXED_NOW);
    assert.equal(backorderAvail.availability, 'backorder');
    assert.equal(backorderAvail.availabilityDateExpired, false);
    const backorderXml = buildGoogleMerchantItemXml(backorderValid, { now: FIXED_NOW });
    assert.ok(backorderXml);
    assert.match(backorderXml, /<g:availability>backorder<\/g:availability>/);
    assert.match(backorderXml, /<g:availability_date>2026-12-05T10:00:00Z<\/g:availability_date>/);

    const backorderMissingDate = createBaseProduct({
        em_estoque: false,
        availability: 'backorder',
        availability_date: null,
    });
    const diagBackorder = validateMerchantProduct(backorderMissingDate, { now: FIXED_NOW });
    assert.ok(diagBackorder.errors.some((issue) => issue.code === 'MISSING_BACKORDER_DATE'));
    assert.equal(buildGoogleMerchantItemXml(backorderMissingDate, { now: FIXED_NOW }), null);

    for (const availability of ['preorder', 'backorder'] as const) {
        const expiredAvailProduct = createBaseProduct({
            em_estoque: false,
            availability,
            availability_date: '2026-11-01T10:00:00.000Z',
        });
        const expiredAvail = resolveMerchantAvailability(expiredAvailProduct, FIXED_NOW);
        assert.equal(expiredAvail.availabilityDateExpired, true);
        const expiredDiag = validateMerchantProduct(expiredAvailProduct, { now: FIXED_NOW });
        assert.ok(expiredDiag.warnings.some((issue) => issue.code === 'EXPIRED_AVAILABILITY_DATE'));
    }
});

test('logistics: handling time, INVALID_HANDLING_TIME, shipping_weight, shipping_label and MISSING_SHIPPING_LABEL warning', () => {
    // Custom handling time + explicit weight + no shipping_label
    const customHandling = createBaseProduct({
        min_handling_time: 2,
        max_handling_time: 4,
        weight: 5,
        shipping_label: null,
    });
    const handling = resolveMerchantHandlingTime(customHandling);
    assert.equal(handling.minHandlingTime, 2);
    assert.equal(handling.maxHandlingTime, 4);
    assert.equal(handling.invalidHandlingTime, false);

    const shippingHeavy = resolveMerchantShipping(customHandling);
    assert.equal(shippingHeavy.shippingWeightKg, 5);
    assert.equal(shippingHeavy.effectiveWeightKg, 5);
    assert.equal(shippingHeavy.shippingLabel, null);
    assert.equal(shippingHeavy.usesMerchantShippingPolicy, true);

    const diagMissingLabel = validateMerchantProduct(customHandling, { now: FIXED_NOW });
    assert.equal(diagMissingLabel.eligibleForFeed, true);
    assert.ok(diagMissingLabel.warnings.some((issue) => issue.code === 'MISSING_SHIPPING_LABEL'));

    const xmlHeavy = buildGoogleMerchantItemXml(customHandling, { now: FIXED_NOW });
    assert.ok(xmlHeavy);
    assert.match(xmlHeavy, /<g:min_handling_time>2<\/g:min_handling_time>/);
    assert.match(xmlHeavy, /<g:max_handling_time>4<\/g:max_handling_time>/);
    assert.match(xmlHeavy, /<g:shipping_weight>5\.000 kg<\/g:shipping_weight>/);
    assert.doesNotMatch(xmlHeavy, /<g:shipping_label>/);
    assert.doesNotMatch(xmlHeavy, /<g:shipping>/);

    // Explicit shipping_label suppresses MISSING_SHIPPING_LABEL and omits <g:shipping>
    const withShippingLabel = createBaseProduct({
        weight: 1.5,
        shipping_label: 'frete_gratis_sul_sudeste',
    });
    const diagWithLabel = validateMerchantProduct(withShippingLabel, { now: FIXED_NOW });
    assert.equal(
        diagWithLabel.warnings.some((issue) => issue.code === 'MISSING_SHIPPING_LABEL'),
        false
    );

    const xmlLabel = buildGoogleMerchantItemXml(withShippingLabel, { now: FIXED_NOW });
    assert.ok(xmlLabel);
    assert.match(xmlLabel, /<g:shipping_weight>1\.500 kg<\/g:shipping_weight>/);
    assert.match(xmlLabel, /<g:shipping_label>frete_gratis_sul_sudeste<\/g:shipping_label>/);
    assert.doesNotMatch(xmlLabel, /<g:shipping>/);

    // min > max handling time triggers INVALID_HANDLING_TIME error and excludes item
    const invalidHandling = createBaseProduct({
        min_handling_time: 7,
        max_handling_time: 3,
    });
    const diagInvalidHandling = validateMerchantProduct(invalidHandling, { now: FIXED_NOW });
    assert.ok(diagInvalidHandling.errors.some((issue) => issue.code === 'INVALID_HANDLING_TIME'));
    assert.equal(buildGoogleMerchantItemXml(invalidHandling, { now: FIXED_NOW }), null);
});
