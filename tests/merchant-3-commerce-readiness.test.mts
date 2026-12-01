import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCommerceReadiness } from '../lib/merchant-commerce-readiness.ts';
import type { MerchantProductInput } from '../lib/merchant.ts';

function makeSampleProduct(overrides: Partial<MerchantProductInput> = {}): MerchantProductInput {
    return {
        id: 28,
        nome: 'Máscara de Solda Customizada Gringa Style',
        slug: 'mascara-de-solda-customizada',
        descricao: 'Máscara de solda artesanal confeccionada em couro legítimo com acabamento reforçado.',
        preco: 499.9,
        preco_pix: null,
        em_estoque: true,
        tags: [],
        imagens: ['https://gringastylebr.com.br/imagens/mascara.webp'],
        media_urls: ['https://gringastylebr.com.br/imagens/mascara.webp'],
        brand: 'Gringa Style',
        mpn: 'GS-028',
        identifier_exists: true,
        condition: 'new',
        google_product_category: 'Hardware > Tools > Welding Masks',
        product_type: 'Máscaras de Solda',
        merchant_enabled: true,
        availability: 'in_stock',
        min_handling_time: 7,
        max_handling_time: 10,
        weight: 1.2,
        shipping_mode: 'manual',
        shipping_length: 30,
        shipping_width: 26,
        shipping_height: 24,
        ...overrides,
    };
}

test('evaluateCommerceReadiness flags WhatsApp checkout as Shopping Ads blocker while keeping catalog intact', () => {
    const product = makeSampleProduct();
    const originalMode = product.shipping_mode;

    const report = evaluateCommerceReadiness({
        products: [product],
        checkoutFlowMode: 'whatsapp_assisted',
        appUrl: 'https://gringastylebr.com.br',
    });

    assert.equal(report.totalProducts, 1);
    assert.equal(report.eligibleFeedCount, 1);
    assert.equal(report.manualShippingCount, 1);
    assert.equal(report.shoppingAdsReadiness, 'blocked');
    assert.equal(report.freeListingsReadiness, 'warning');

    const checkoutCheck = report.checks.find((c) => c.id === 'online_checkout');
    assert.equal(checkoutCheck?.status, 'blocked');
    assert.equal(product.shipping_mode, originalMode);
});

test('evaluateCommerceReadiness reaches ready when online gateway and fixed/free shipping are complete', () => {
    const product = makeSampleProduct({
        shipping_mode: 'fixed',
        shipping_rate: 35,
        min_transit_time: 3,
        max_transit_time: 7,
    });

    const report = evaluateCommerceReadiness({
        products: [product],
        checkoutFlowMode: 'online_gateway',
        appUrl: 'https://gringastylebr.com.br',
    });

    assert.equal(report.shoppingAdsReadiness, 'ready');
    assert.equal(report.freeListingsReadiness, 'ready');
    assert.equal(report.overallScore, 100);
});
