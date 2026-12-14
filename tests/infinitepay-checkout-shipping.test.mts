import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { resolveInfinitePayStoreConfig } from '../lib/infinitepay/config.ts';
import {
    auditCatalogOnlineShippingEligibility,
    validateOnlineCheckoutShipping,
    type ApprovedLogisticsMap,
    type LiveSuperFreteQuoteFetcher,
    type ProductShippingDimensionsInput,
    type ValidatedCombinationBoxInput,
} from '../lib/infinitepay/shipping-validation.ts';
import {
    createMemoryStoreOrderRepository,
    createStoreInfinitePayCheckout,
    evaluateInfinitePayCartPricing,
    type StorePricedProduct,
} from '../lib/infinitepay/store-checkout.ts';
import type {
    InfinitePayClient,
    InfinitePayCreateLinkRequest,
    InfinitePayPaymentCheckRequest,
} from '../lib/infinitepay/types.ts';
import type { CheckoutItem } from '../lib/checkout-pricing.ts';
import type { LogisticsEvidence } from '../lib/merchant-rc/logistics-evidence.ts';

const ROOT = process.cwd();
const VALID_CPF = '52998224725';

type FixtureProduct = StorePricedProduct & ProductShippingDimensionsInput;

function makeFixtureEvidence(
    productId: number,
    dims: { weightKg: number; lengthCm: number; widthCm: number; heightCm: number }
): LogisticsEvidence[] {
    return [
        { id: `fx-${productId}-w`, attribute: 'package_weight', state: 'approved', provenance: 'measured', revision: 1, canonical_value: dims.weightKg },
        { id: `fx-${productId}-l`, attribute: 'package_length', state: 'approved', provenance: 'measured', revision: 1, canonical_value: dims.lengthCm },
        { id: `fx-${productId}-wi`, attribute: 'package_width', state: 'approved', provenance: 'measured', revision: 1, canonical_value: dims.widthCm },
        { id: `fx-${productId}-h`, attribute: 'package_height', state: 'approved', provenance: 'measured', revision: 1, canonical_value: dims.heightCm },
    ];
}

// Fixtures sintéticos para validar limites e regras de cobrança sem alterar produtos reais
const PROD_14_CAMISETA: FixtureProduct = {
    id: 14,
    nome: 'Camiseta Exemplo Grade Autorais',
    preco: 120,
    preco_promocional: null,
    preco_pix: null,
    em_estoque: true,
    weight: 0.3,
    shipping_length: 30,
    shipping_width: 25,
    shipping_height: 5,
    shipping_mode: 'calculated',
};

const PROD_15_BONE_PIX_DIFF: FixtureProduct = {
    id: 15,
    nome: 'Boné Exemplo Pix',
    preco: 89.9,
    preco_promocional: null,
    preco_pix: 84.9,
    em_estoque: true,
    weight: 0.25,
    shipping_length: 25,
    shipping_width: 20,
    shipping_height: 15,
    shipping_mode: 'calculated',
};

const PROD_32_BELOW_MIN_WIDTH: FixtureProduct = {
    id: 32,
    nome: 'Cabo Exemplo Largura Abaixo Mínimo',
    preco: 120,
    preco_promocional: null,
    preco_pix: null,
    em_estoque: true,
    weight: 0.2,
    shipping_length: 20,
    shipping_width: 10, // Abaixo do mínimo oficial dos Correios (11 cm)
    shipping_height: 8,
    shipping_mode: 'calculated',
};

const PROD_33_MASCARA_CALDEIRA: FixtureProduct = {
    id: 33,
    nome: 'Máscara Exemplo Caldeira',
    preco: 450,
    preco_promocional: null,
    preco_pix: null,
    em_estoque: true,
    weight: 0.5,
    shipping_length: 25,
    shipping_width: 20,
    shipping_height: 15,
    shipping_mode: 'calculated',
};

const PROD_MISSING_DIMS: FixtureProduct = {
    id: 901,
    nome: 'Item Sem Medidas Reais',
    preco: 100,
    preco_promocional: null,
    preco_pix: null,
    em_estoque: true,
    weight: 0.5,
    shipping_length: null,
    shipping_width: null,
    shipping_height: null,
    shipping_mode: 'calculated',
};

const PROD_PLACEHOLDER_DIMS: FixtureProduct = {
    id: 902,
    nome: 'Item Com Placeholder Genérico',
    preco: 100,
    preco_promocional: null,
    preco_pix: null,
    em_estoque: true,
    weight: 0.3,
    shipping_length: 16,
    shipping_width: 11,
    shipping_height: 2,
    shipping_mode: 'calculated',
};

const APPROVED_FIXTURE_MAP: ApprovedLogisticsMap = {
    '14': makeFixtureEvidence(14, { weightKg: 0.3, lengthCm: 30, widthCm: 25, heightCm: 5 }),
    '15': makeFixtureEvidence(15, { weightKg: 0.25, lengthCm: 25, widthCm: 20, heightCm: 15 }),
    '32': makeFixtureEvidence(32, { weightKg: 0.2, lengthCm: 20, widthCm: 10, heightCm: 8 }),
    '33': makeFixtureEvidence(33, { weightKg: 0.5, lengthCm: 25, widthCm: 20, heightCm: 15 }),
    '902': makeFixtureEvidence(902, { weightKg: 0.3, lengthCm: 16, widthCm: 11, heightCm: 2 }),
};

const VALID_ADDRESS = {
    pais: 'Brasil',
    cep: '01001-000',
    rua: 'Praça da Sé',
    numero: '100',
    complemento: 'Sala 2',
    bairro: 'Sé',
    cidade: 'São Paulo',
    estado: 'SP',
    freteEscolhido: 'PAC (Correios)',
};

function buildEnabledConfig() {
    return resolveInfinitePayStoreConfig({
        INFINITEPAY_CHECKOUT_ENABLED: 'true',
        INFINITEPAY_HANDLE: '$loja_teste_handle',
        INFINITEPAY_API_KEY: 'test-server-secret-only',
        INFINITEPAY_WEBHOOK_URL: 'https://gringastylebr.com.br/api/webhook/infinitepay',
    });
}

function createSpyClient() {
    const createCalls: InfinitePayCreateLinkRequest[] = [];
    const checkCalls: InfinitePayPaymentCheckRequest[] = [];
    const client: InfinitePayClient = {
        async createCheckoutLink(payload) {
            createCalls.push(structuredClone(payload));
            return { url: 'https://checkout.infinitepay.io/loja_teste_handle/jrShipTest1' };
        },
        async checkPayment(payload) {
            checkCalls.push(structuredClone(payload));
            return {
                success: true,
                paid: true,
                amount: 0,
                paid_amount: 0,
                installments: 1,
                capture_method: 'pix',
            };
        },
    };
    return { client, createCalls, checkCalls };
}

async function runOnlineShippingAndCheckout(params: {
    items: CheckoutItem[];
    products: FixtureProduct[];
    enderecoEntrega: Record<string, unknown> | null | undefined;
    requestedServiceId?: unknown;
    confirmedShippingCents?: number | null;
    confirmedCardTotalCents?: number | null;
    confirmedPixTotalCents?: number | null;
    shippingQuoteFingerprint?: string | null;
    approvedLogistics?: ApprovedLogisticsMap;
    validatedCombinationBox?: ValidatedCombinationBoxInput | null;
    fetchLiveQuotes: LiveSuperFreteQuoteFetcher;
}) {
    const config = buildEnabledConfig();
    const repository = createMemoryStoreOrderRepository();
    const { client, createCalls } = createSpyClient();
    const productsMap = new Map<number, ProductShippingDimensionsInput>(
        params.products.map((p) => [p.id, p])
    );

    const shippingRes = await validateOnlineCheckoutShipping({
        items: params.items,
        products: productsMap,
        enderecoEntrega: params.enderecoEntrega,
        requestedServiceId: params.requestedServiceId,
        requestedServiceName: params.enderecoEntrega?.freteEscolhido,
        confirmedShippingCents: params.confirmedShippingCents,
        confirmedCardTotalCents: params.confirmedCardTotalCents,
        confirmedPixTotalCents: params.confirmedPixTotalCents,
        shippingQuoteFingerprint: params.shippingQuoteFingerprint,
        approvedLogistics: params.approvedLogistics ?? APPROVED_FIXTURE_MAP,
        validatedCombinationBox: params.validatedCombinationBox,
        fetchLiveQuotes: params.fetchLiveQuotes,
        evaluateTotalsForShipping: (candidate) => {
            const ev = evaluateInfinitePayCartPricing({
                items: params.items,
                products: params.products,
                shipping: {
                    name: candidate.name,
                    priceCents: candidate.priceCents,
                    isEstimate: false,
                    prazoDias: candidate.deliveryTimeDays,
                    carrier: 'Correios',
                    serviceCode: candidate.serviceCode,
                    tariffSource: 'superfrete',
                },
                hasApiKey: Boolean(config.apiKey),
            });
            return {
                expectedCardTotalCents: ev.expectedCardTotalCents,
                expectedPixTotalCents: ev.expectedPixTotalCents,
                fallbackToWhatsApp: ev.fallbackToWhatsApp,
                message: ev.message,
            };
        },
    });

    if (!shippingRes.ok) {
        return { shippingRes, checkoutRes: null, repository, createCalls };
    }

    const checkoutRes = await createStoreInfinitePayCheckout({
        input: {
            items: params.items,
            clienteNome: 'Comprador Teste',
            clienteEmail: 'comprador@example.com',
            clienteTelefone: '15998092548',
            clienteCpf: VALID_CPF,
            enderecoEntrega: {
                ...shippingRes.address,
                freteEscolhido: shippingRes.shipping.serviceName,
                prazoDias: shippingRes.shipping.deliveryTimeDays,
            },
        },
        config,
        repository,
        client,
        products: params.products,
        shipping: {
            name: shippingRes.shipping.serviceName,
            priceCents: shippingRes.shipping.priceCents,
            isEstimate: false,
            prazoDias: shippingRes.shipping.deliveryTimeDays,
            carrier: shippingRes.shipping.carrier,
            serviceCode: shippingRes.shipping.serviceCode,
            tariffSource: shippingRes.shipping.tariffSource,
            quotedPackage: shippingRes.shipping.quotedPackage,
        },
        redirectOrigin: 'https://gringastylebr.com.br',
        generateOrderNsu: () => 'GS-SHIP-TEST-1',
    });

    return { shippingRes, checkoutRes, repository, createCalls };
}

test('Scenario 1: single item with approved dimensions validates PAC/SEDEX, persists package metadata, and preserves Pix discount', async () => {
    const quotedPackages: unknown[] = [];
    const { shippingRes, checkoutRes, repository, createCalls } = await runOnlineShippingAndCheckout({
        items: [{ produto_id: 15, quantidade: 1 }],
        products: [PROD_15_BONE_PIX_DIFF],
        enderecoEntrega: VALID_ADDRESS,
        requestedServiceId: 1,
        confirmedShippingCents: 2390,
        fetchLiveQuotes: async ({ pkg }) => {
            quotedPackages.push(pkg);
            return [
                { id: 1, name: 'PAC (Correios)', price: '23.90', delivery_time: 5, is_estimate: false },
                { id: 2, name: 'SEDEX (Correios)', price: '27.90', delivery_time: 1, is_estimate: false },
            ];
        },
    });

    assert.equal(shippingRes.ok, true);
    assert.equal(quotedPackages.length, 1);
    assert.deepEqual(quotedPackages[0], {
        origin_cep: '18207185',
        weight_kg: 0.25,
        length_cm: 25,
        width_cm: 20,
        height_cm: 15,
        dimension_sum_cm: 60,
        total_units: 1,
        packing_strategy: 'single_unit_approved_box',
        evidence_provenance: ['fx-15-w:1', 'fx-15-l:1', 'fx-15-wi:1', 'fx-15-h:1'],
        items: [
            {
                produto_id: 15,
                nome: PROD_15_BONE_PIX_DIFF.nome,
                quantidade: 1,
                weight_kg: 0.25,
                length_cm: 25,
                width_cm: 20,
                height_cm: 15,
            },
        ],
    });

    assert.ok(checkoutRes && checkoutRes.status === 'link_created');
    assert.equal(checkoutRes.pricing.expectedCardTotalCents, 11380);
    assert.equal(checkoutRes.pricing.expectedPixTotalCents, 10880);
    assert.equal(checkoutRes.pricing.pixDiscountPercent, 4.4);
    assert.equal(createCalls.length, 1);
    assert.equal(createCalls[0].options?.discounts?.pix, 4.4);

    const saved = await repository.getOrderByNsu('GS-SHIP-TEST-1');
    assert.ok(saved);
    assert.equal(saved.status_pagamento, 'pendente');
    assert.equal(saved.frete, 23.9);
    const freteCotado = saved.endereco_entrega.frete_cotado as Record<string, unknown>;
    assert.equal(freteCotado.carrier, 'Correios');
    assert.equal(freteCotado.service_code, '1');
    assert.equal(freteCotado.service_name, 'PAC (Correios)');
    assert.equal(freteCotado.price_cents, 2390);
    assert.equal(freteCotado.tariff_source, 'superfrete');
    assert.deepEqual(freteCotado.quoted_package, quotedPackages[0]);
});

test('Scenario 2: mixed cart / multi-unit uses validated combination box when supplied and blocks out-of-limits or unverified dimensions', async () => {
    // 2A. Carrinho misto com caixa combinada validada explicitamente
    let carrierCalls = 0;
    const mixedOk = await runOnlineShippingAndCheckout({
        items: [
            { produto_id: 14, quantidade: 2 },
            { produto_id: 33, quantidade: 1 },
        ],
        products: [PROD_14_CAMISETA, PROD_33_MASCARA_CALDEIRA],
        enderecoEntrega: { ...VALID_ADDRESS, freteEscolhido: 'SEDEX (Correios)' },
        requestedServiceId: 2,
        confirmedShippingCents: 3990,
        validatedCombinationBox: {
            weightKg: 1.1,
            lengthCm: 30,
            widthCm: 25,
            heightCm: 25,
            provenance: ['combo-box-1:1'],
        },
        fetchLiveQuotes: async ({ pkg }) => {
            carrierCalls++;
            assert.equal(pkg.weight_kg, 1.1);
            assert.equal(pkg.length_cm, 30);
            assert.equal(pkg.width_cm, 25);
            assert.equal(pkg.height_cm, 25);
            assert.equal(pkg.dimension_sum_cm, 80);
            assert.equal(pkg.packing_strategy, 'validated_combination_box');
            assert.equal(pkg.total_units, 3);
            return [
                { id: 1, name: 'PAC (Correios)', price: '28.00', delivery_time: 6, is_estimate: false },
                { id: 2, name: 'SEDEX (Correios)', price: '39.90', delivery_time: 2, is_estimate: false },
            ];
        },
    });
    assert.equal(carrierCalls, 1);
    assert.equal(mixedOk.shippingRes.ok, true);
    assert.equal(mixedOk.checkoutRes?.status, 'link_created');

    // 2B. Caixa combinada acima do limite Correios (> 100 cm ou > 30 kg) -> package_out_of_limits
    const overHeight = await runOnlineShippingAndCheckout({
        items: [{ produto_id: 14, quantidade: 2 }],
        products: [PROD_14_CAMISETA],
        enderecoEntrega: VALID_ADDRESS,
        confirmedShippingCents: 3500,
        validatedCombinationBox: {
            weightKg: 4,
            lengthCm: 30,
            widthCm: 27,
            heightCm: 120,
        },
        fetchLiveQuotes: async () => {
            assert.fail('Não deveria consultar SuperFrete acima de 100 cm');
        },
    });
    assert.equal(overHeight.shippingRes.ok, false);
    if (!overHeight.shippingRes.ok && overHeight.shippingRes.kind === 'fallback_whatsapp') {
        assert.equal(overHeight.shippingRes.reason, 'package_out_of_limits');
        assert.equal(overHeight.shippingRes.httpStatus, 422);
    } else {
        assert.fail('Esperado bloqueio por pacote fora do limite (altura 120 cm)');
    }
    assert.equal(overHeight.createCalls.length, 0);
    assert.equal(overHeight.repository.listOrders().length, 0);

    // 2C. Largura < 11 cm (#32), placeholder (0.3, 16x11x2) e ausência de evidência aprovada (#901)
    for (const badProduct of [PROD_32_BELOW_MIN_WIDTH, PROD_MISSING_DIMS, PROD_PLACEHOLDER_DIMS]) {
        const res = await runOnlineShippingAndCheckout({
            items: [{ produto_id: badProduct.id, quantidade: 1 }],
            products: [badProduct],
            enderecoEntrega: VALID_ADDRESS,
            confirmedShippingCents: 2000,
            fetchLiveQuotes: async () => {
                assert.fail(`Não deveria consultar SuperFrete para produto bloqueado ${badProduct.id}`);
            },
        });
        assert.equal(res.shippingRes.ok, false);
        assert.equal(res.createCalls.length, 0);
        assert.equal(res.repository.listOrders().length, 0);
        if (!res.shippingRes.ok && res.shippingRes.kind === 'fallback_whatsapp') {
            assert.equal(res.shippingRes.httpStatus, 422);
            assert.equal(res.shippingRes.blockedProducts?.[0]?.produto_id, badProduct.id);
        } else {
            assert.fail(`Esperado fallback por medidas bloqueadas no item ${badProduct.id}`);
        }
    }
});

test('Scenario 3: missing shipping, zero freight without explicit rule, incomplete address, or non-PAC/SEDEX creates zero orders/links', async () => {
    const noFreteCases: Array<{
        label: string;
        endereco: Record<string, unknown> | null;
        confirmedShippingCents: number | null;
        expectedReason: string;
    }> = [
        {
            label: 'Sem endereço e sem frete',
            endereco: null,
            confirmedShippingCents: 0,
            expectedReason: 'address_incomplete',
        },
        {
            label: 'Endereço internacional',
            endereco: { ...VALID_ADDRESS, pais: 'US', cep: '10001' },
            confirmedShippingCents: 32000,
            expectedReason: 'international_shipping_whatsapp',
        },
        {
            label: 'Endereço incompleto (sem número e UF)',
            endereco: { cep: '01001000', rua: 'Praça da Sé', bairro: 'Sé', cidade: 'São Paulo', freteEscolhido: 'PAC (Correios)' },
            confirmedShippingCents: 2390,
            expectedReason: 'address_incomplete',
        },
        {
            label: 'Serviço Retirada / não-PAC/SEDEX',
            endereco: { ...VALID_ADDRESS, freteEscolhido: 'Retirada' },
            confirmedShippingCents: 0,
            expectedReason: 'shipping_required',
        },
        {
            label: 'Frete zerado sem regra explícita',
            endereco: VALID_ADDRESS,
            confirmedShippingCents: 0,
            expectedReason: 'shipping_required',
        },
    ];

    for (const c of noFreteCases) {
        const res = await runOnlineShippingAndCheckout({
            items: [{ produto_id: 14, quantidade: 1 }],
            products: [PROD_14_CAMISETA],
            enderecoEntrega: c.endereco,
            confirmedShippingCents: c.confirmedShippingCents,
            fetchLiveQuotes: async () => [
                { id: 1, name: 'PAC (Correios)', price: '23.90', delivery_time: 5, is_estimate: false },
            ],
        });
        assert.equal(res.shippingRes.ok, false, c.label);
        if (!res.shippingRes.ok && res.shippingRes.kind === 'fallback_whatsapp') {
            assert.equal(res.shippingRes.fallbackToWhatsApp, true, c.label);
            assert.equal(res.shippingRes.reason, c.expectedReason, c.label);
        } else {
            assert.fail(`Esperado fallback WhatsApp em: ${c.label}`);
        }
        assert.equal(res.createCalls.length, 0, c.label);
        assert.equal(res.repository.listOrders().length, 0, c.label);
    }

    const zeroEval = evaluateInfinitePayCartPricing({
        items: [{ produto_id: 14, quantidade: 1 }],
        products: [PROD_14_CAMISETA],
        shipping: { name: 'PAC (Correios)', priceCents: 0, isEstimate: false },
        hasApiKey: true,
    });
    assert.equal(zeroEval.eligible, false);
    assert.equal(zeroEval.fallbackToWhatsApp, true);
    assert.equal(zeroEval.reason, 'shipping_not_confirmed');
});

test('Scenario 4: tariff change or cart/CEP change forces 409 reconfirmation before creating order or link', async () => {
    const liveQuotes: LiveSuperFreteQuoteFetcher = async () => [
        { id: 1, name: 'PAC (Correios)', price: '26.40', delivery_time: 5, is_estimate: false },
        { id: 2, name: 'SEDEX (Correios)', price: '31.90', delivery_time: 1, is_estimate: false },
    ];

    const changed = await runOnlineShippingAndCheckout({
        items: [{ produto_id: 15, quantidade: 1 }],
        products: [PROD_15_BONE_PIX_DIFF],
        enderecoEntrega: VALID_ADDRESS,
        requestedServiceId: 1,
        confirmedShippingCents: 2390,
        fetchLiveQuotes: liveQuotes,
    });

    assert.equal(changed.shippingRes.ok, false);
    assert.equal(changed.createCalls.length, 0);
    assert.equal(changed.repository.listOrders().length, 0);
    if (!changed.shippingRes.ok && changed.shippingRes.kind === 'reconfirmation_required') {
        assert.equal(changed.shippingRes.httpStatus, 409);
        assert.equal(changed.shippingRes.updatedShipping.priceCents, 2640);
        assert.equal(changed.shippingRes.expectedCardTotalCents, 11630);
        assert.equal(changed.shippingRes.expectedPixTotalCents, 11130);

        const staleFingerprintAfterCepChange = await runOnlineShippingAndCheckout({
            items: [{ produto_id: 15, quantidade: 1 }],
            products: [PROD_15_BONE_PIX_DIFF],
            enderecoEntrega: { ...VALID_ADDRESS, cep: '18207-185' },
            requestedServiceId: 1,
            confirmedShippingCents: 2640,
            shippingQuoteFingerprint: changed.shippingRes.updatedShipping.fingerprint,
            confirmedCardTotalCents: changed.shippingRes.expectedCardTotalCents,
            confirmedPixTotalCents: changed.shippingRes.expectedPixTotalCents,
            fetchLiveQuotes: liveQuotes,
        });
        assert.equal(staleFingerprintAfterCepChange.shippingRes.ok, false);
        assert.equal(
            !staleFingerprintAfterCepChange.shippingRes.ok &&
                staleFingerprintAfterCepChange.shippingRes.kind,
            'reconfirmation_required'
        );
        assert.equal(staleFingerprintAfterCepChange.createCalls.length, 0);

        const confirmed = await runOnlineShippingAndCheckout({
            items: [{ produto_id: 15, quantidade: 1 }],
            products: [PROD_15_BONE_PIX_DIFF],
            enderecoEntrega: VALID_ADDRESS,
            requestedServiceId: 1,
            confirmedShippingCents: changed.shippingRes.updatedShipping.priceCents,
            shippingQuoteFingerprint: changed.shippingRes.updatedShipping.fingerprint,
            confirmedCardTotalCents: changed.shippingRes.expectedCardTotalCents,
            confirmedPixTotalCents: changed.shippingRes.expectedPixTotalCents,
            fetchLiveQuotes: liveQuotes,
        });
        assert.equal(confirmed.shippingRes.ok, true);
        assert.equal(confirmed.checkoutRes?.status, 'link_created');
        assert.equal(confirmed.createCalls.length, 1);
    } else {
        assert.fail('Esperado 409 reconfirmation_required na mudança de tarifa');
    }
});

test('Scenario 5: SuperFrete failure or estimated quote falls back cleanly to WhatsApp without creating order or link', async () => {
    const failureFetchers: Array<{ label: string; fetcher: LiveSuperFreteQuoteFetcher }> = [
        {
            label: 'Erro/timeout SuperFrete',
            fetcher: async () => {
                throw new Error('SuperFrete 503');
            },
        },
        {
            label: 'Lista vazia',
            fetcher: async () => [],
        },
        {
            label: 'Opção marcada com has_error',
            fetcher: async () => [
                { id: 1, name: 'PAC (Correios)', price: '23.90', delivery_time: 5, is_estimate: false, has_error: true },
            ],
        },
        {
            label: 'Opção estimada (nunca aceita no checkout online)',
            fetcher: async () => [
                { id: 1, name: 'PAC (Correios)', price: '23.90', delivery_time: 5, is_estimate: true },
            ],
        },
    ];

    for (const f of failureFetchers) {
        const res = await runOnlineShippingAndCheckout({
            items: [{ produto_id: 14, quantidade: 1 }],
            products: [PROD_14_CAMISETA],
            enderecoEntrega: VALID_ADDRESS,
            requestedServiceId: 1,
            confirmedShippingCents: 2390,
            fetchLiveQuotes: f.fetcher,
        });

        assert.equal(res.shippingRes.ok, false, f.label);
        if (!res.shippingRes.ok && res.shippingRes.kind === 'fallback_whatsapp') {
            assert.equal(res.shippingRes.httpStatus, 503, f.label);
            assert.equal(res.shippingRes.fallbackToWhatsApp, true, f.label);
            assert.equal(res.shippingRes.reason, 'carrier_unavailable', f.label);
        } else {
            assert.fail(`Esperado 503 carrier_unavailable em: ${f.label}`);
        }
        assert.equal(res.createCalls.length, 0, f.label);
        assert.equal(res.repository.listOrders().length, 0, f.label);
    }
});

test('Catalog audit helper and frozen main files verification', () => {
    const audit = auditCatalogOnlineShippingEligibility(
        [PROD_14_CAMISETA, PROD_32_BELOW_MIN_WIDTH, PROD_MISSING_DIMS, PROD_PLACEHOLDER_DIMS],
        APPROVED_FIXTURE_MAP
    );
    assert.deepEqual(
        audit.eligible.map((p) => p.id),
        [14]
    );
    assert.deepEqual(
        audit.blocked.map((p) => p.id),
        [32, 901, 902]
    );

    const frozenDiff = execFileSync(
        'git',
        [
            'diff',
            '--name-only',
            'main',
            '--',
            'app/actions/checkout.ts',
            'lib/shipping.ts',
            'lib/merchant-rc',
            'app/api/google-feed',
            'lib/merchant.ts',
            'lib/merchant-xml.ts',
            'supabase/migrations',
            'supabase/rollbacks',
            'wrangler.jsonc',
        ],
        { cwd: ROOT, encoding: 'utf8' }
    ).trim();
    assert.equal(frozenDiff, '');

    const configEnvOff = resolveInfinitePayStoreConfig({
        INFINITEPAY_HANDLE: 'loja_teste_handle',
        INFINITEPAY_API_KEY: 'test-server-secret-only',
        INFINITEPAY_WEBHOOK_URL: 'https://gringastylebr.com.br/api/webhook/infinitepay',
    });
    assert.equal(configEnvOff.enabled, false);
    assert.equal(fs.existsSync(path.join(ROOT, 'wrangler.homolog.jsonc')), false);
});
