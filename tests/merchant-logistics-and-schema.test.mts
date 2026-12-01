import assert from 'node:assert/strict';
import test from 'node:test';
import {
    INTERNAL_MERCHANT_ONLY_COLUMNS,
    resolveMerchantOffer,
    resolveMerchantShipping,
    resolveProductShippingPolicy,
    stripInternalMerchantFields,
    validateMerchantCatalog,
    validateMerchantProduct,
    type MerchantProductInput,
    type ShippingPolicyRecord,
} from '../lib/merchant.ts';
import {
    buildConditionalShippingDetails,
    buildMerchantReturnPolicy,
    buildProductJsonLd,
    isPersonalizedCustomProduct,
} from '../lib/merchant-schema.ts';
import {
    buildGoogleMerchantFeedXml,
    buildGoogleMerchantItemXml,
} from '../lib/merchant-xml.ts';
import { PRONTA_ENTREGA_TAG } from '../utils/productAvailability.ts';

const SITE_URL = 'https://gringastylebr.com.br';
const FIXED_NOW = Date.parse('2026-11-15T12:00:00Z');
const REFERENCE_DATE = '2026-10-01T00:00:00Z';

function createLogisticsProduct(overrides: Partial<MerchantProductInput> = {}): MerchantProductInput {
    return {
        id: 200,
        nome: 'Tocha TIG WP-26 Profissional Gringa Style',
        slug: 'tocha-tig-wp-26-profissional-gringa-style',
        descricao: 'Tocha TIG ergonômica para soldagem industrial de alta performance e durabilidade.',
        preco: 350,
        categoria_id: 2,
        categoriaNome: 'Tochas TIG',
        em_estoque: true,
        tags: [PRONTA_ENTREGA_TAG],
        imagens: ['https://cdn.example.com/tocha-200.webp'],
        brand: 'Gringa Style',
        mpn: 'GS-TIG-200',
        shipping_label: 'gringa_padrao',
        weight: 1.25,
        shipping_length: 35,
        shipping_width: 22,
        shipping_height: 12,
        min_handling_time: 1,
        max_handling_time: 2,
        merchant_enabled: true,
        ...overrides,
    };
}

test('shipping_mode=manual omits offers.shippingDetails and <g:shipping> while preserving handling time, weight and dimensions', () => {
    const product = createLogisticsProduct({
        shipping_mode: 'manual',
        shipping_rate: null,
        min_handling_time: 2,
        max_handling_time: 4,
        weight: 1.5,
        shipping_length: 40,
        shipping_width: 25,
        shipping_height: 14,
    });

    const diag = validateMerchantProduct(product, { siteUrl: SITE_URL, now: FIXED_NOW });
    assert.equal(diag.status, 'valid');
    assert.equal(diag.eligibleForFeed, true);
    assert.equal(diag.resolved.shippingMode, 'manual');
    assert.equal(diag.resolved.canEmitShippingDetails, false);
    assert.equal(diag.resolved.shippingRate, null);
    assert.equal(diag.resolved.minHandlingTime, 2);
    assert.equal(diag.resolved.maxHandlingTime, 4);
    assert.equal(buildConditionalShippingDetails(diag.resolved), null);

    const jsonLd = buildProductJsonLd(product, {
        siteUrl: SITE_URL,
        referenceDate: REFERENCE_DATE,
        now: FIXED_NOW,
    });
    const offers = jsonLd.offers as Record<string, unknown>;
    assert.equal(Object.hasOwn(offers, 'shippingDetails'), false);

    const xml = buildGoogleMerchantItemXml(product, { siteUrl: SITE_URL, now: FIXED_NOW });
    assert.ok(xml);
    assert.doesNotMatch(xml, /<g:shipping>/);
    assert.match(xml, /<g:min_handling_time>2<\/g:min_handling_time>/);
    assert.match(xml, /<g:max_handling_time>4<\/g:max_handling_time>/);
    assert.match(xml, /<g:shipping_weight>1\.500 kg<\/g:shipping_weight>/);
    assert.match(xml, /<g:shipping_length>40\.00 cm<\/g:shipping_length>/);
    assert.match(xml, /<g:shipping_width>25\.00 cm<\/g:shipping_width>/);
    assert.match(xml, /<g:shipping_height>14\.00 cm<\/g:shipping_height>/);
});

test('shipping_mode=fixed with shipping_rate=39.9 and transitTime=3..7 emits complete JSON-LD shippingDetails and XML <g:shipping>', () => {
    const product = createLogisticsProduct({
        shipping_mode: 'fixed',
        shipping_rate: 39.9,
        min_transit_time: 3,
        max_transit_time: 7,
        min_handling_time: 1,
        max_handling_time: 2,
    });

    const diag = validateMerchantProduct(product, { siteUrl: SITE_URL, now: FIXED_NOW });
    assert.equal(diag.status, 'valid');
    assert.equal(diag.eligibleForFeed, true);
    assert.equal(diag.resolved.canEmitShippingDetails, true);
    assert.equal(diag.resolved.shippingRate, 39.9);
    assert.equal(diag.resolved.hasCompleteTransitTime, true);

    const jsonLd = buildProductJsonLd(product, {
        siteUrl: SITE_URL,
        referenceDate: REFERENCE_DATE,
        now: FIXED_NOW,
    });
    const offers = jsonLd.offers as Record<string, unknown>;
    const shippingDetails = offers.shippingDetails as Record<string, unknown>;
    assert.ok(shippingDetails);
    assert.equal(shippingDetails['@type'], 'OfferShippingDetails');
    assert.deepEqual(shippingDetails.shippingRate, {
        '@type': 'MonetaryAmount',
        value: '39.90',
        currency: 'BRL',
    });
    assert.deepEqual(shippingDetails.shippingDestination, {
        '@type': 'DefinedRegion',
        addressCountry: 'BR',
    });
    assert.deepEqual(shippingDetails.deliveryTime, {
        '@type': 'ShippingDeliveryTime',
        handlingTime: {
            '@type': 'QuantitativeValue',
            minValue: 1,
            maxValue: 2,
            unitCode: 'd',
        },
        transitTime: {
            '@type': 'QuantitativeValue',
            minValue: 3,
            maxValue: 7,
            unitCode: 'd',
        },
    });

    const xml = buildGoogleMerchantItemXml(product, { siteUrl: SITE_URL, now: FIXED_NOW });
    assert.ok(xml);
    assert.match(xml, /<g:shipping>/);
    assert.match(xml, /<g:country>BR<\/g:country>/);
    assert.match(xml, /<g:service>Frete Fixo<\/g:service>/);
    assert.match(xml, /<g:price>39\.90 BRL<\/g:price>/);
    assert.match(xml, /<g:min_transit_time>3<\/g:min_transit_time>/);
    assert.match(xml, /<g:max_transit_time>7<\/g:max_transit_time>/);
});

test('shipping_mode=fixed without shipping_rate or policy default_rate triggers INVALID_SHIPPING_RATE and excludes item from XML', () => {
    const product = createLogisticsProduct({
        shipping_mode: 'fixed',
        shipping_rate: null,
    });

    const diag = validateMerchantProduct(product, { siteUrl: SITE_URL, now: FIXED_NOW });
    assert.equal(diag.eligibleForFeed, false);
    assert.equal(diag.status, 'error');
    assert.equal(diag.resolved.invalidShippingRate, true);
    assert.equal(diag.resolved.canEmitShippingDetails, false);
    assert.ok(diag.errors.some((issue) => issue.code === 'INVALID_SHIPPING_RATE'));

    assert.equal(buildGoogleMerchantItemXml(product, { siteUrl: SITE_URL, now: FIXED_NOW }), null);

    const feed = buildGoogleMerchantFeedXml([product], { siteUrl: SITE_URL, now: FIXED_NOW });
    assert.equal(feed.itemCount, 0);
    assert.equal(feed.diagnostic.errorCount, 1);

    const jsonLd = buildProductJsonLd(product, {
        siteUrl: SITE_URL,
        referenceDate: REFERENCE_DATE,
        now: FIXED_NOW,
    });
    const offers = jsonLd.offers as Record<string, unknown>;
    assert.equal(Object.hasOwn(offers, 'shippingDetails'), false);
});

test('shipping_mode=free emits 0.00 BRL in JSON-LD and XML, and omits transitTime when transit bounds are null', () => {
    const freeNoTransit = createLogisticsProduct({
        shipping_mode: 'free',
        shipping_rate: null,
        min_transit_time: null,
        max_transit_time: null,
    });

    const diag = validateMerchantProduct(freeNoTransit, { siteUrl: SITE_URL, now: FIXED_NOW });
    assert.equal(diag.status, 'valid');
    assert.equal(diag.resolved.canEmitShippingDetails, true);
    assert.equal(diag.resolved.shippingRate, 0);
    assert.equal(diag.resolved.hasCompleteTransitTime, false);

    const jsonLd = buildProductJsonLd(freeNoTransit, {
        siteUrl: SITE_URL,
        referenceDate: REFERENCE_DATE,
        now: FIXED_NOW,
    });
    const offers = jsonLd.offers as Record<string, unknown>;
    const shippingDetails = offers.shippingDetails as Record<string, unknown>;
    assert.ok(shippingDetails);
    assert.deepEqual(shippingDetails.shippingRate, {
        '@type': 'MonetaryAmount',
        value: '0.00',
        currency: 'BRL',
    });
    const deliveryTime = shippingDetails.deliveryTime as Record<string, unknown>;
    assert.deepEqual(deliveryTime.handlingTime, {
        '@type': 'QuantitativeValue',
        minValue: 1,
        maxValue: 2,
        unitCode: 'd',
    });
    assert.equal(Object.hasOwn(deliveryTime, 'transitTime'), false);

    const xmlNoTransit = buildGoogleMerchantItemXml(freeNoTransit, { siteUrl: SITE_URL, now: FIXED_NOW });
    assert.ok(xmlNoTransit);
    assert.match(xmlNoTransit, /<g:shipping>/);
    assert.match(xmlNoTransit, /<g:service>Frete Grátis<\/g:service>/);
    assert.match(xmlNoTransit, /<g:price>0\.00 BRL<\/g:price>/);
    assert.doesNotMatch(xmlNoTransit, /<g:min_transit_time>/);
    assert.doesNotMatch(xmlNoTransit, /<g:max_transit_time>/);

    // When transit bounds are present, free mode includes them in both JSON-LD and XML
    const freeWithTransit = createLogisticsProduct({
        shipping_mode: 'free',
        min_transit_time: 2,
        max_transit_time: 5,
    });
    const jsonLdWithTransit = buildProductJsonLd(freeWithTransit, {
        siteUrl: SITE_URL,
        referenceDate: REFERENCE_DATE,
        now: FIXED_NOW,
    });
    const offersWithTransit = jsonLdWithTransit.offers as Record<string, unknown>;
    const detailsWithTransit = offersWithTransit.shippingDetails as Record<string, unknown>;
    const dtWithTransit = detailsWithTransit.deliveryTime as Record<string, unknown>;
    assert.deepEqual(dtWithTransit.transitTime, {
        '@type': 'QuantitativeValue',
        minValue: 2,
        maxValue: 5,
        unitCode: 'd',
    });

    const xmlWithTransit = buildGoogleMerchantItemXml(freeWithTransit, { siteUrl: SITE_URL, now: FIXED_NOW });
    assert.ok(xmlWithTransit);
    assert.match(xmlWithTransit, /<g:min_transit_time>2<\/g:min_transit_time>/);
    assert.match(xmlWithTransit, /<g:max_transit_time>5<\/g:max_transit_time>/);
});

test('shipping_mode=calculated omits offers.shippingDetails and <g:shipping> while emitting real weight and dimensions', () => {
    const product = createLogisticsProduct({
        shipping_mode: 'calculated',
        weight: 2.345,
        shipping_length: 42.5,
        shipping_width: 30,
        shipping_height: 18.25,
    });

    const diag = validateMerchantProduct(product, { siteUrl: SITE_URL, now: FIXED_NOW });
    assert.equal(diag.status, 'valid');
    assert.equal(diag.eligibleForFeed, true);
    assert.equal(diag.resolved.shippingMode, 'calculated');
    assert.equal(diag.resolved.canEmitShippingDetails, false);
    assert.equal(diag.resolved.shippingRate, null);

    const jsonLd = buildProductJsonLd(product, {
        siteUrl: SITE_URL,
        referenceDate: REFERENCE_DATE,
        now: FIXED_NOW,
    });
    const offers = jsonLd.offers as Record<string, unknown>;
    assert.equal(Object.hasOwn(offers, 'shippingDetails'), false);

    const xml = buildGoogleMerchantItemXml(product, { siteUrl: SITE_URL, now: FIXED_NOW });
    assert.ok(xml);
    assert.doesNotMatch(xml, /<g:shipping>/);
    assert.match(xml, /<g:shipping_weight>2\.345 kg<\/g:shipping_weight>/);
    assert.match(xml, /<g:shipping_length>42\.50 cm<\/g:shipping_length>/);
    assert.match(xml, /<g:shipping_width>30\.00 cm<\/g:shipping_width>/);
    assert.match(xml, /<g:shipping_height>18\.25 cm<\/g:shipping_height>/);
});

test('shipping policy inheritance applies via shipping_policy_id and shipping_label, and explicit product fields override policy defaults', () => {
    const fixedPolicy: ShippingPolicyRecord = {
        id: 'pol-fixed-sp',
        name: 'Frete Fixo Sudeste',
        shipping_label: 'frete_fixo_sudeste',
        shipping_mode: 'fixed',
        default_rate: 29.9,
        default_min_transit_time: 2,
        default_max_transit_time: 6,
        active: true,
    };

    const freePolicy: ShippingPolicyRecord = {
        id: 'pol-free-nacional',
        name: 'Frete Grátis Nacional',
        shipping_label: 'frete_gratis_nacional',
        shipping_mode: 'free',
        default_rate: 0,
        default_min_transit_time: 4,
        default_max_transit_time: 9,
        active: true,
    };

    const inactivePolicy: ShippingPolicyRecord = {
        id: 'pol-inactive',
        name: 'Política Inativa',
        shipping_label: 'inativa',
        shipping_mode: 'fixed',
        default_rate: 99.9,
        default_min_transit_time: 10,
        default_max_transit_time: 20,
        active: false,
    };

    const policiesById = new Map<string, ShippingPolicyRecord>([
        [fixedPolicy.id, fixedPolicy],
        [freePolicy.id, freePolicy],
        [inactivePolicy.id, inactivePolicy],
    ]);
    const policiesByLabel = new Map<string, ShippingPolicyRecord>([
        [fixedPolicy.shipping_label, fixedPolicy],
        [freePolicy.shipping_label, freePolicy],
        [inactivePolicy.shipping_label, inactivePolicy],
    ]);

    // 1. Inherits via shipping_policy_id
    const byIdProduct = createLogisticsProduct({
        id: 301,
        shipping_policy_id: 'pol-fixed-sp',
        shipping_label: null,
        shipping_mode: null,
        shipping_rate: null,
        min_transit_time: null,
        max_transit_time: null,
    });

    // 2. Inherits via shipping_label
    const byLabelProduct = createLogisticsProduct({
        id: 302,
        shipping_policy_id: null,
        shipping_label: 'frete_gratis_nacional',
        shipping_mode: null,
        shipping_rate: null,
        min_transit_time: null,
        max_transit_time: null,
    });

    // 3. Explicit product fields override policy defaults
    const overrideProduct = createLogisticsProduct({
        id: 303,
        shipping_policy_id: 'pol-fixed-sp',
        shipping_label: 'frete_fixo_sudeste',
        shipping_mode: 'fixed',
        shipping_rate: 49.5,
        min_transit_time: 1,
        max_transit_time: 3,
    });

    // 4. Inactive policy is ignored (falls back to manual)
    const inactiveProduct = createLogisticsProduct({
        id: 304,
        shipping_policy_id: 'pol-inactive',
        shipping_label: null,
        shipping_mode: null,
    });

    const resolvedPolicyFor304 = resolveProductShippingPolicy(inactiveProduct, {
        shippingPoliciesById: policiesById,
        shippingPoliciesByLabel: policiesByLabel,
    });
    assert.equal(resolvedPolicyFor304, null);

    const catalog = validateMerchantCatalog(
        [byIdProduct, byLabelProduct, overrideProduct, inactiveProduct],
        {
            siteUrl: SITE_URL,
            now: FIXED_NOW,
            shippingPoliciesById: policiesById,
            shippingPoliciesByLabel: policiesByLabel,
        }
    );

    const diag301 = catalog.items[0];
    assert.equal(diag301.status, 'valid');
    assert.equal(diag301.resolved.shippingPolicyId, 'pol-fixed-sp');
    assert.equal(diag301.resolved.shippingLabel, 'frete_fixo_sudeste');
    assert.equal(diag301.resolved.shippingMode, 'fixed');
    assert.equal(diag301.resolved.shippingRate, 29.9);
    assert.equal(diag301.resolved.minTransitTime, 2);
    assert.equal(diag301.resolved.maxTransitTime, 6);
    assert.equal(diag301.resolved.canEmitShippingDetails, true);

    const diag302 = catalog.items[1];
    assert.equal(diag302.status, 'valid');
    assert.equal(diag302.resolved.shippingPolicyId, 'pol-free-nacional');
    assert.equal(diag302.resolved.shippingLabel, 'frete_gratis_nacional');
    assert.equal(diag302.resolved.shippingMode, 'free');
    assert.equal(diag302.resolved.shippingRate, 0);
    assert.equal(diag302.resolved.minTransitTime, 4);
    assert.equal(diag302.resolved.maxTransitTime, 9);

    const diag303 = catalog.items[2];
    assert.equal(diag303.status, 'valid');
    assert.equal(diag303.resolved.shippingMode, 'fixed');
    assert.equal(diag303.resolved.shippingRate, 49.5);
    assert.equal(diag303.resolved.minTransitTime, 1);
    assert.equal(diag303.resolved.maxTransitTime, 3);

    const diag304 = catalog.items[3];
    assert.equal(diag304.resolved.shippingMode, 'manual');
    assert.equal(diag304.resolved.canEmitShippingDetails, false);

    // JSON-LD respects passed shippingPolicy
    const jsonLd301 = buildProductJsonLd(byIdProduct, {
        siteUrl: SITE_URL,
        referenceDate: REFERENCE_DATE,
        shippingPolicy: fixedPolicy,
        now: FIXED_NOW,
    });
    const offers301 = jsonLd301.offers as Record<string, unknown>;
    const details301 = offers301.shippingDetails as Record<string, unknown>;
    assert.deepEqual(details301.shippingRate, {
        '@type': 'MonetaryAmount',
        value: '29.90',
        currency: 'BRL',
    });

    // Feed XML propagates inherited policy rates and transit times
    const feed = buildGoogleMerchantFeedXml([byIdProduct, byLabelProduct, overrideProduct], {
        siteUrl: SITE_URL,
        now: FIXED_NOW,
        shippingPoliciesById: policiesById,
        shippingPoliciesByLabel: policiesByLabel,
    });
    assert.equal(feed.itemCount, 3);
    assert.match(feed.xml, /<g:price>29\.90 BRL<\/g:price>/);
    assert.match(feed.xml, /<g:price>0\.00 BRL<\/g:price>/);
    assert.match(feed.xml, /<g:price>49\.50 BRL<\/g:price>/);
});

test('invalid transit time (min_transit_time > max_transit_time) and invalid dimensions (<= 0) trigger errors and exclude XML', () => {
    const badTransit = createLogisticsProduct({
        id: 401,
        shipping_mode: 'fixed',
        shipping_rate: 25,
        min_transit_time: 8,
        max_transit_time: 3,
    });

    const transitDiag = validateMerchantProduct(badTransit, { siteUrl: SITE_URL, now: FIXED_NOW });
    assert.equal(transitDiag.eligibleForFeed, false);
    assert.equal(transitDiag.status, 'error');
    assert.equal(transitDiag.resolved.invalidTransitTime, true);
    assert.equal(transitDiag.resolved.hasCompleteTransitTime, false);
    assert.ok(transitDiag.errors.some((issue) => issue.code === 'INVALID_TRANSIT_TIME'));
    assert.equal(buildGoogleMerchantItemXml(badTransit, { siteUrl: SITE_URL, now: FIXED_NOW }), null);

    // JSON-LD must not emit invalid transitTime
    const badTransitJsonLd = buildProductJsonLd(badTransit, {
        siteUrl: SITE_URL,
        referenceDate: REFERENCE_DATE,
        now: FIXED_NOW,
    });
    const badTransitDelivery = (
        (badTransitJsonLd.offers as Record<string, unknown>).shippingDetails as Record<string, unknown>
    ).deliveryTime as Record<string, unknown>;
    assert.equal(Object.hasOwn(badTransitDelivery, 'transitTime'), false);

    for (const badDim of [0, -5] as const) {
        const badDimensions = createLogisticsProduct({
            id: 402,
            shipping_length: badDim,
        });
        const shipping = resolveMerchantShipping(badDimensions);
        assert.equal(shipping.invalidDimensions, true);

        const dimDiag = validateMerchantProduct(badDimensions, { siteUrl: SITE_URL, now: FIXED_NOW });
        assert.equal(dimDiag.eligibleForFeed, false);
        assert.equal(dimDiag.status, 'error');
        assert.ok(dimDiag.errors.some((issue) => issue.code === 'INVALID_DIMENSIONS'));
        assert.equal(buildGoogleMerchantItemXml(badDimensions, { siteUrl: SITE_URL, now: FIXED_NOW }), null);
    }
});

test('return policy alignment (/devolucao-e-reembolso Section 1 vs Section 3) differentiates custom masks (ID 28, ID 31) from apparel (ID 14)', () => {
    const maskCouro28 = createLogisticsProduct({
        id: 28,
        nome: 'Máscara de Solda Personalizada Gringa Style - Couro Legítimo & Alta Performance',
        slug: 'mascara-de-solda-personalizada-gringa-style-couro-legitimo-alta-performance',
        categoriaNome: 'Máscaras de Solda',
        tags: ['couro', 'personalizada'],
        pronta_entrega: false,
        custom_label_0: 'mascaras',
        custom_label_4: 'sob_encomenda',
        min_handling_time: 5,
        max_handling_time: 10,
        mpn: null,
        gtin: null,
        identifier_exists: false,
    });

    const maskSandCroco31 = createLogisticsProduct({
        id: 31,
        nome: 'Máscara de Solda Gringa Style - Linha Sand Croco',
        slug: 'mascara-de-solda-gringa-style-linha-sand-croco',
        categoriaNome: 'Máscaras de Solda',
        tags: ['sand croco', 'couro'],
        pronta_entrega: false,
        custom_label_0: 'mascaras',
        custom_label_4: 'sob_encomenda',
        min_handling_time: 5,
        max_handling_time: 10,
        mpn: null,
        gtin: null,
        identifier_exists: false,
    });

    const camiseta14 = createLogisticsProduct({
        id: 14,
        nome: 'Camiseta Gringa Style Artist Series - Estampas Exclusivas Autorais',
        slug: 'camiseta-gringa-style-artist-series-estampas-exclusivas-autorais',
        categoriaNome: 'Vestuário',
        tags: [PRONTA_ENTREGA_TAG],
        pronta_entrega: true,
        custom_label_0: 'vestuario',
        gender: 'unisex',
        age_group: 'adult',
        color: 'Preto',
        size: 'G',
        mpn: null,
        gtin: null,
        identifier_exists: false,
    });

    assert.equal(isPersonalizedCustomProduct(maskCouro28), true);
    assert.equal(isPersonalizedCustomProduct(maskSandCroco31), true);
    assert.equal(isPersonalizedCustomProduct(camiseta14), false);

    // Mask accessories (carneira / lente) must NOT be classified as non-returnable custom masks
    const lensAccessory = createLogisticsProduct({
        id: 95,
        nome: 'Lente Automática Lake Michigan',
        categoriaNome: 'Lentes',
        tags: ['personalizada'],
        pronta_entrega: false,
        custom_label_0: 'lentes',
    });
    assert.equal(isPersonalizedCustomProduct(lensAccessory), false);

    for (const customMask of [maskCouro28, maskSandCroco31]) {
        const policy = buildMerchantReturnPolicy(customMask, SITE_URL);
        assert.equal(policy['@type'], 'MerchantReturnPolicy');
        assert.equal(policy.applicableCountry, 'BR');
        assert.equal(policy.returnPolicyCategory, 'https://schema.org/MerchantReturnNotPermitted');
        assert.equal(policy.merchantReturnLink, `${SITE_URL}/devolucao-e-reembolso`);
        assert.equal(Object.hasOwn(policy, 'returnFees'), false);
        assert.equal(Object.hasOwn(policy, 'merchantReturnDays'), false);
        assert.equal(Object.hasOwn(policy, 'returnMethod'), false);

        const jsonLd = buildProductJsonLd(customMask, {
            siteUrl: SITE_URL,
            referenceDate: REFERENCE_DATE,
            now: FIXED_NOW,
        });
        const offers = jsonLd.offers as Record<string, unknown>;
        const embeddedPolicy = offers.hasMerchantReturnPolicy as Record<string, unknown>;
        assert.equal(embeddedPolicy.returnPolicyCategory, 'https://schema.org/MerchantReturnNotPermitted');
        assert.equal(Object.hasOwn(embeddedPolicy, 'returnFees'), false);
    }

    const apparelPolicy = buildMerchantReturnPolicy(camiseta14, SITE_URL);
    assert.deepEqual(apparelPolicy, {
        '@type': 'MerchantReturnPolicy',
        applicableCountry: 'BR',
        returnPolicyCategory: 'https://schema.org/MerchantReturnFiniteReturnWindow',
        merchantReturnDays: 7,
        returnMethod: 'https://schema.org/ReturnByMail',
        returnFees: 'https://schema.org/FreeReturn',
        merchantReturnLink: `${SITE_URL}/devolucao-e-reembolso`,
    });

    const jsonLd14 = buildProductJsonLd(camiseta14, {
        siteUrl: SITE_URL,
        referenceDate: REFERENCE_DATE,
        now: FIXED_NOW,
    });
    const offers14 = jsonLd14.offers as Record<string, unknown>;
    assert.deepEqual(offers14.hasMerchantReturnPolicy, apparelPolicy);
});

test('priority products (ID 28, ID 31, ID 14) preserve canonical URLs, XML/JSON-LD promo pricing consistency, and never fabricate gtin/mpn', () => {
    const priorityProducts: Array<{
        product: MerchantProductInput;
        expectedUrl: string;
        expectedListPrice: string;
        expectedSalePrice: string;
    }> = [
        {
            product: createLogisticsProduct({
                id: 28,
                nome: 'Máscara de Solda Personalizada Gringa Style - Couro Legítimo & Alta Performance',
                // Legacy DB slug must normalize to the canonical URL
                slug: 'mscara-de-solda-personalizada-gringa-style---couro-legtimo--alta-performance',
                categoriaNome: 'Máscaras de Solda',
                preco: 899.9,
                preco_promocional: 799.9,
                inicio_promocao: '2026-11-10T00:00:00Z',
                fim_promocao: '2026-11-25T23:59:59Z',
                tags: ['couro'],
                pronta_entrega: false,
                custom_label_0: 'mascaras',
                custom_label_4: 'sob_encomenda',
                shipping_mode: 'calculated',
                brand: 'Gringa Style',
                gtin: null,
                mpn: null,
                identifier_exists: false,
            }),
            expectedUrl: `${SITE_URL}/produto/mascara-de-solda-personalizada-gringa-style-couro-legitimo-alta-performance`,
            expectedListPrice: '899.90',
            expectedSalePrice: '799.90',
        },
        {
            product: createLogisticsProduct({
                id: 31,
                nome: 'Máscara de Solda Gringa Style - Linha Sand Croco',
                slug: 'mscara-de-solda-gringa-style---croco-green--sand',
                categoriaNome: 'Máscaras de Solda',
                preco: 950,
                preco_promocional: 849.9,
                inicio_promocao: '2026-11-10T00:00:00Z',
                fim_promocao: '2026-11-25T23:59:59Z',
                tags: ['sand croco'],
                pronta_entrega: false,
                custom_label_0: 'mascaras',
                custom_label_4: 'sob_encomenda',
                shipping_mode: 'fixed',
                shipping_rate: 39.9,
                min_transit_time: 3,
                max_transit_time: 7,
                brand: 'Gringa Style',
                gtin: null,
                mpn: null,
                identifier_exists: false,
            }),
            expectedUrl: `${SITE_URL}/produto/mascara-de-solda-gringa-style-linha-sand-croco`,
            expectedListPrice: '950.00',
            expectedSalePrice: '849.90',
        },
        {
            product: createLogisticsProduct({
                id: 14,
                nome: 'Camiseta Gringa Style Artist Series - Estampas Exclusivas Autorais',
                slug: 'camiseta-gringa-style-artist-series---estampas-exclusivas-autorais',
                categoriaNome: 'Vestuário',
                preco: 149.9,
                preco_promocional: 119.9,
                inicio_promocao: '2026-11-10T00:00:00Z',
                fim_promocao: '2026-11-25T23:59:59Z',
                tags: [PRONTA_ENTREGA_TAG],
                pronta_entrega: true,
                custom_label_0: 'vestuario',
                gender: 'unisex',
                age_group: 'adult',
                color: 'Preto',
                size: 'M',
                shipping_mode: 'free',
                min_transit_time: 2,
                max_transit_time: 5,
                brand: 'Gringa Style',
                gtin: null,
                mpn: null,
                identifier_exists: false,
            }),
            expectedUrl: `${SITE_URL}/produto/camiseta-gringa-style-artist-series-estampas-exclusivas-autorais`,
            expectedListPrice: '149.90',
            expectedSalePrice: '119.90',
        },
    ];

    for (const { product, expectedUrl, expectedListPrice, expectedSalePrice } of priorityProducts) {
        const resolved = resolveMerchantOffer(product, { siteUrl: SITE_URL, now: FIXED_NOW });
        assert.equal(resolved.link, expectedUrl);
        assert.equal(resolved.gtin, null);
        assert.equal(resolved.mpn, null);

        const xml = buildGoogleMerchantItemXml(product, { siteUrl: SITE_URL, now: FIXED_NOW });
        assert.ok(xml);
        assert.match(xml, new RegExp(`<g:id>${product.id}</g:id>`));
        assert.match(xml, new RegExp(`<g:link>${expectedUrl}</g:link>`));
        assert.match(xml, new RegExp(`<g:price>${expectedListPrice} BRL</g:price>`));
        assert.match(xml, new RegExp(`<g:sale_price>${expectedSalePrice} BRL</g:sale_price>`));
        assert.match(xml, /<g:identifier_exists>no<\/g:identifier_exists>/);
        assert.doesNotMatch(xml, /<g:gtin>/);
        assert.doesNotMatch(xml, /<g:mpn>/);

        const jsonLd = buildProductJsonLd(product, {
            siteUrl: SITE_URL,
            referenceDate: REFERENCE_DATE,
            now: FIXED_NOW,
        });
        assert.equal(jsonLd.sku, String(product.id));
        assert.equal(jsonLd.url, expectedUrl);
        assert.equal(Object.hasOwn(jsonLd, 'gtin'), false);
        assert.equal(Object.hasOwn(jsonLd, 'gtin13'), false);
        assert.equal(Object.hasOwn(jsonLd, 'mpn'), false);

        const offers = jsonLd.offers as Record<string, unknown>;
        assert.equal(offers.url, expectedUrl);
        assert.equal(offers.price, expectedSalePrice);
        assert.equal(offers.priceValidUntil, '2026-11-25');
        assert.deepEqual(offers.priceSpecification, [
            {
                '@type': 'UnitPriceSpecification',
                price: expectedListPrice,
                priceCurrency: 'BRL',
                priceType: 'https://schema.org/ListPrice',
            },
            {
                '@type': 'UnitPriceSpecification',
                price: expectedSalePrice,
                priceCurrency: 'BRL',
                priceType: 'https://schema.org/SalePrice',
            },
        ]);
    }
});

test('stripInternalMerchantFields strips internal Merchant/policy fields while preserving public shipping and physical fields', () => {
    const rawProduct = {
        id: 500,
        nome: 'Máscara de Solda Gringa Style Couro',
        preco: 799.9,
        // Internal fields that MUST be stripped
        shipping_policy_id: 'pol-fixed-sp',
        shipping_label: 'frete_fixo_sudeste',
        merchant_enabled: true,
        merchant_title: 'Título Interno SEO Merchant',
        merchant_description: 'Descrição Interna Exclusiva Feed',
        custom_label_0: 'mascaras',
        custom_label_1: 'margem_alta',
        custom_label_2: 'solda_tig',
        custom_label_3: 'prioridade_1',
        custom_label_4: 'sob_encomenda',
        // Public shipping & physical fields that MUST be preserved
        shipping_mode: 'fixed',
        shipping_rate: 39.9,
        shipping_length: 34.5,
        shipping_width: 26,
        shipping_height: 24,
        min_transit_time: 3,
        max_transit_time: 7,
        weight: 0.85,
    };

    const sanitized = stripInternalMerchantFields(rawProduct);

    const expectedStripped = [
        'shipping_policy_id',
        'shipping_label',
        'merchant_enabled',
        'merchant_title',
        'merchant_description',
        'custom_label_0',
        'custom_label_1',
        'custom_label_2',
        'custom_label_3',
        'custom_label_4',
    ] as const;

    for (const field of expectedStripped) {
        assert.ok((INTERNAL_MERCHANT_ONLY_COLUMNS as readonly string[]).includes(field));
        assert.equal(Object.hasOwn(sanitized, field), false, `Expected ${field} to be stripped`);
    }

    assert.equal(sanitized.shipping_mode, 'fixed');
    assert.equal(sanitized.shipping_rate, 39.9);
    assert.equal(sanitized.shipping_length, 34.5);
    assert.equal(sanitized.shipping_width, 26);
    assert.equal(sanitized.shipping_height, 24);
    assert.equal(sanitized.min_transit_time, 3);
    assert.equal(sanitized.max_transit_time, 7);
    assert.equal(sanitized.weight, 0.85);

    // Must not mutate source object
    assert.equal(rawProduct.shipping_policy_id, 'pol-fixed-sp');
    assert.equal(rawProduct.shipping_label, 'frete_fixo_sudeste');
    assert.equal(rawProduct.merchant_enabled, true);
});
