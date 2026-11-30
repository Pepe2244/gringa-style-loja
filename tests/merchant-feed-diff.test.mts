import assert from 'node:assert/strict';
import test from 'node:test';
import type { ActiveCampaignForPricing } from '../lib/checkout-pricing.ts';
import {
    INTERNAL_MERCHANT_ONLY_COLUMNS,
    resolveMerchantPricing,
    stripInternalMerchantFields,
    type MerchantProductInput,
} from '../lib/merchant.ts';
import {
    compareLegacyAndModernFeeds,
    parseFeedXmlItemIds,
} from '../lib/merchant-diff.ts';
import { buildGoogleMerchantFeedXml } from '../lib/merchant-xml.ts';

const SITE_URL = 'https://gringastylebr.com.br';
const FIXED_NOW = Date.parse('2026-11-15T12:00:00Z');

function createLegacyActiveProduct(overrides: Partial<MerchantProductInput> = {}): MerchantProductInput {
    return {
        id: 35,
        nome: 'Máscara em Couro Tradicional',
        slug: 'mascara-em-couro-tradicional',
        descricao: 'Máscara de solda artesanal em couro bovino legítimo.',
        preco: 389.9,
        categoria_id: 1,
        categoriaNome: 'Máscaras de Solda',
        em_estoque: true,
        imagens: ['https://cdn.example.com/mascara-couro-35.webp'],
        // Campos Merchant 2.0 vazios/nulos como no catálogo legado
        brand: null,
        gtin: null,
        mpn: null,
        identifier_exists: null,
        shipping_label: null,
        weight: null,
        availability: null,
        ...overrides,
    };
}

test('legacy active product with empty Merchant 2.0 fields is NOT blocked and preserves exact <g:id> (idPreservationRate === 100)', () => {
    const legacyProduct = createLegacyActiveProduct({ id: 35 });

    const feed = buildGoogleMerchantFeedXml([legacyProduct], {
        siteUrl: SITE_URL,
        now: FIXED_NOW,
    });
    assert.equal(feed.itemCount, 1);
    assert.deepEqual(parseFeedXmlItemIds(feed.xml), ['35']);

    const diff = compareLegacyAndModernFeeds([legacyProduct], {
        siteUrl: SITE_URL,
        now: FIXED_NOW,
    });

    assert.equal(diff.legacyCount, 1);
    assert.equal(diff.modernCount, 1);
    assert.equal(diff.preservedCount, 1);
    assert.equal(diff.idPreservationRate, 100);
    assert.equal(diff.blockedByValidation.length, 0);
    assert.equal(diff.removedByDisable.length, 0);
});

test('compareLegacyAndModernFeeds detects added, removedByDisable, blockedByValidation, and modified field-by-field diff', () => {
    const campaign: ActiveCampaignForPricing = {
        id: 50,
        data_inicio: '2026-11-10T00:00:00Z',
        data_fim: '2026-11-20T23:59:59Z',
        tipo_desconto: 'percentual',
        valor_desconto: 10,
        aplicar_em_todos: false,
        produtos_aplicaveis: [10],
    };

    const modifiedItem = createLegacyActiveProduct({
        id: 10,
        nome: 'Máscara em Couro Edição Especial',
        preco: 400,
        em_estoque: true,
        marca: null,
        brand: 'Bracol',
        mpn: 'BRC-010',
        availability: 'preorder',
        availability_date: '2026-12-05T12:00:00Z',
        shipping_label: 'gringa_padrao',
        weight: 0.8,
    });

    const addedOutOfStock = createLegacyActiveProduct({
        id: 20,
        nome: 'Avental de Raspa Longo',
        em_estoque: false,
        availability: null,
    });

    const addedPreorder = createLegacyActiveProduct({
        id: 21,
        nome: 'Jaqueta de Soldador Couro',
        em_estoque: false,
        availability: 'preorder',
        availability_date: '2026-12-10T00:00:00Z',
    });

    const disabledItem = createLegacyActiveProduct({
        id: 30,
        nome: 'Lente Escura 10',
        em_estoque: true,
        merchant_enabled: false,
    });

    const invalidGtinItem = createLegacyActiveProduct({
        id: 40,
        nome: 'Óculos de Proteção Inválido',
        em_estoque: true,
        gtin: '7891000315508', // wrong check digit
    });

    const invalidPromoItem = createLegacyActiveProduct({
        id: 41,
        nome: 'Tocha TIG Promo Inválida',
        em_estoque: true,
        preco: 200,
        preco_promocional: 200,
    });

    const diff = compareLegacyAndModernFeeds(
        [modifiedItem, addedOutOfStock, addedPreorder, disabledItem, invalidGtinItem, invalidPromoItem],
        {
            siteUrl: SITE_URL,
            activeCampaign: campaign,
            now: FIXED_NOW,
        }
    );

    // Added (absent in legacy because em_estoque !== true)
    assert.deepEqual(
        diff.added.map((item) => ({ id: item.id, availability: item.availability })),
        [
            { id: '20', availability: 'out_of_stock' },
            { id: '21', availability: 'preorder' },
        ]
    );

    // Removed by disable (present in legacy because em_estoque === true, disabled in 2.0)
    assert.deepEqual(
        diff.removedByDisable.map((item) => item.id),
        ['30']
    );

    // Blocked by validation
    assert.equal(diff.blockedByValidation.length, 2);
    const blockedGtin = diff.blockedByValidation.find((item) => item.id === '40');
    const blockedPromo = diff.blockedByValidation.find((item) => item.id === '41');
    assert.ok(blockedGtin?.codes.includes('INVALID_GTIN'));
    assert.ok(blockedPromo?.codes.includes('INVALID_SALE_PRICE'));

    // Modified field-by-field diff
    assert.equal(diff.modified.length, 1);
    const mod = diff.modified[0];
    assert.equal(mod.id, '10');
    const changeByField = new Map(mod.changes.map((c) => [c.field, c]));
    assert.deepEqual(changeByField.get('brand'), {
        field: 'brand',
        before: 'Gringa Style',
        after: 'Bracol',
    });
    assert.deepEqual(changeByField.get('availability'), {
        field: 'availability',
        before: 'in_stock',
        after: 'preorder',
    });
    assert.deepEqual(changeByField.get('sale_price'), {
        field: 'sale_price',
        before: null,
        after: '360.00',
    });
});

test('parseFeedXmlItemIds extracts all <g:id> values in order and handles empty XML', () => {
    assert.deepEqual(parseFeedXmlItemIds(''), []);

    const p1 = createLegacyActiveProduct({ id: 101 });
    const p2 = createLegacyActiveProduct({
        id: 102,
        item_group_id: 'GRP-102',
        variants: { tipo: 'Tamanho', opcoes: ['P', 'M'] },
    });

    const feed = buildGoogleMerchantFeedXml([p1, p2], {
        siteUrl: SITE_URL,
        now: FIXED_NOW,
        expandVariants: true,
    });

    assert.deepEqual(parseFeedXmlItemIds(feed.xml), ['101', '102-p', '102-m']);
});

test('stripInternalMerchantFields removes internal-only Merchant columns while preserving public catalog fields', () => {
    const rawProduct = {
        id: 77,
        nome: 'Máscara Automática Digital',
        preco: 650,
        preco_promocional: 590,
        brand: 'Gringa Style',
        gtin: '7891000315507',
        availability: 'in_stock',
        weight: 0.65,
        color: 'Preto',
        size: 'Único',
        merchant_enabled: true,
        merchant_title: 'Máscara Digital Gringa Style Interna',
        merchant_description: 'Descrição exclusiva do feed Google Merchant',
        shipping_label: 'frete_gratis_sudeste',
        custom_label_0: 'margem_alta',
        custom_label_1: 'bestseller',
        custom_label_2: 'solda_tig',
        custom_label_3: 'q4_2026',
        custom_label_4: 'campanha_a',
    };

    const sanitized = stripInternalMerchantFields(rawProduct);

    // All internal-only columns must be removed
    for (const col of INTERNAL_MERCHANT_ONLY_COLUMNS) {
        assert.equal(Object.hasOwn(sanitized, col), false, `Expected ${col} to be stripped`);
    }

    // Public catalog fields must be preserved
    assert.equal(sanitized.id, 77);
    assert.equal(sanitized.nome, 'Máscara Automática Digital');
    assert.equal(sanitized.preco, 650);
    assert.equal(sanitized.preco_promocional, 590);
    assert.equal(sanitized.brand, 'Gringa Style');
    assert.equal(sanitized.gtin, '7891000315507');
    assert.equal(sanitized.availability, 'in_stock');
    assert.equal(sanitized.weight, 0.65);
    assert.equal(sanitized.color, 'Preto');
    assert.equal(sanitized.size, 'Único');

    // Original object must not be mutated
    assert.equal(rawProduct.merchant_enabled, true);
    assert.equal(rawProduct.custom_label_0, 'margem_alta');
});

test('scheduled product promotion and active campaign start and expire automatically when advancing now', () => {
    const beforeStart = Date.parse('2026-11-09T23:59:59Z');
    const duringWindow = Date.parse('2026-11-15T12:00:00Z');
    const afterEnd = Date.parse('2026-11-21T00:00:01Z');

    // 1. Scheduled product promotion
    const promoProduct = createLegacyActiveProduct({
        id: 201,
        preco: 500,
        preco_promocional: 399.9,
        inicio_promocao: '2026-11-10T00:00:00Z',
        fim_promocao: '2026-11-20T23:59:59Z',
    });

    const promoBefore = resolveMerchantPricing(promoProduct, null, beforeStart);
    assert.equal(promoBefore.regularPrice, 500);
    assert.equal(promoBefore.salePrice, null);
    assert.equal(promoBefore.effectivePrice, 500);

    const promoDuring = resolveMerchantPricing(promoProduct, null, duringWindow);
    assert.equal(promoDuring.salePrice, 399.9);
    assert.equal(promoDuring.effectivePrice, 399.9);
    assert.equal(promoDuring.salePriceEffectiveDate, '2026-11-10T00:00:00Z/2026-11-20T23:59:59Z');

    const promoAfter = resolveMerchantPricing(promoProduct, null, afterEnd);
    assert.equal(promoAfter.salePrice, null);
    assert.equal(promoAfter.effectivePrice, 500);

    const feedBefore = buildGoogleMerchantFeedXml([promoProduct], { siteUrl: SITE_URL, now: beforeStart });
    assert.doesNotMatch(feedBefore.xml, /<g:sale_price>/);

    const feedDuring = buildGoogleMerchantFeedXml([promoProduct], { siteUrl: SITE_URL, now: duringWindow });
    assert.match(feedDuring.xml, /<g:sale_price>399\.90 BRL<\/g:sale_price>/);

    const feedAfter = buildGoogleMerchantFeedXml([promoProduct], { siteUrl: SITE_URL, now: afterEnd });
    assert.doesNotMatch(feedAfter.xml, /<g:sale_price>/);

    // 2. Active campaign timing
    const regularProduct = createLegacyActiveProduct({
        id: 202,
        preco: 300,
        preco_promocional: null,
    });
    const campaign: ActiveCampaignForPricing = {
        id: 77,
        data_inicio: '2026-11-10T00:00:00Z',
        data_fim: '2026-11-20T23:59:59Z',
        tipo_desconto: 'percentual',
        valor_desconto: 20,
        aplicar_em_todos: true,
    };

    const campBefore = resolveMerchantPricing(regularProduct, campaign, beforeStart);
    assert.equal(campBefore.salePrice, null);
    assert.equal(campBefore.effectivePrice, 300);

    const campDuring = resolveMerchantPricing(regularProduct, campaign, duringWindow);
    assert.equal(campDuring.salePrice, 240);
    assert.equal(campDuring.effectivePrice, 240);
    assert.equal(campDuring.salePriceEffectiveDate, '2026-11-10T00:00:00Z/2026-11-20T23:59:59Z');

    const campAfter = resolveMerchantPricing(regularProduct, campaign, afterEnd);
    assert.equal(campAfter.salePrice, null);
    assert.equal(campAfter.effectivePrice, 300);

    const campFeedBefore = buildGoogleMerchantFeedXml([regularProduct], {
        siteUrl: SITE_URL,
        activeCampaign: campaign,
        now: beforeStart,
    });
    assert.doesNotMatch(campFeedBefore.xml, /<g:sale_price>/);

    const campFeedDuring = buildGoogleMerchantFeedXml([regularProduct], {
        siteUrl: SITE_URL,
        activeCampaign: campaign,
        now: duringWindow,
    });
    assert.match(campFeedDuring.xml, /<g:sale_price>240\.00 BRL<\/g:sale_price>/);

    const campFeedAfter = buildGoogleMerchantFeedXml([regularProduct], {
        siteUrl: SITE_URL,
        activeCampaign: campaign,
        now: afterEnd,
    });
    assert.doesNotMatch(campFeedAfter.xml, /<g:sale_price>/);
});
