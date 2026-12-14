import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveInfinitePayStoreConfig } from '../lib/infinitepay/config.ts';
import {
    auditCatalogOnlineShippingEligibility,
    validateOnlineCheckoutShipping,
    type ApprovedLogisticsMap,
    type LiveSuperFreteQuoteFetcher,
    type ProductShippingDimensionsInput,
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
} from '../lib/infinitepay/types.ts';
import type { CheckoutItem } from '../lib/checkout-pricing.ts';
import type { LogisticsEvidence } from '../lib/merchant-rc/logistics-evidence.ts';

const VALID_CPF = '52998224725';

type ExampleProduct = StorePricedProduct & ProductShippingDimensionsInput;

function makeApprovedBoxEvidence(
    productId: number,
    box: { weightKg: number; lengthCm: number; widthCm: number; heightCm: number },
    overrides?: Partial<LogisticsEvidence>
): LogisticsEvidence[] {
    const entries: Array<[LogisticsEvidence['attribute'], number]> = [
        ['package_weight', box.weightKg],
        ['package_length', box.lengthCm],
        ['package_width', box.widthCm],
        ['package_height', box.heightCm],
    ];
    return entries.map(([attribute, value], idx) => ({
        id: `ev-${productId}-${idx + 1}`,
        attribute,
        state: 'approved',
        provenance: 'measured',
        revision: 1,
        canonical_value: value,
        ...overrides,
    }));
}

const SAMPLE_CALCULATED_ITEM_A: ExampleProduct = {
    id: 7001,
    nome: 'Item Exemplo A (Calculado + Caixa Medida)',
    preco: 89.9,
    preco_promocional: null,
    preco_pix: 84.9,
    em_estoque: true,
    // Números do catálogo diferentes da evidência aprovada para provar que a cotação usa a evidência
    weight: 0.99,
    shipping_length: 99,
    shipping_width: 99,
    shipping_height: 99,
    shipping_mode: 'calculated',
};

const SAMPLE_CALCULATED_ITEM_B: ExampleProduct = {
    id: 7002,
    nome: 'Item Exemplo B (Calculado + Caixa Medida)',
    preco: 150,
    preco_promocional: null,
    preco_pix: null,
    em_estoque: true,
    weight: 0.4,
    shipping_length: 25,
    shipping_width: 20,
    shipping_height: 15,
    shipping_mode: 'calculated',
};

const SAMPLE_MANUAL_WITH_POSITIVE_NUMS: ExampleProduct = {
    id: 7003,
    nome: 'Item Exemplo Manual (Com Números Positivos e Evidência)',
    preco: 120,
    preco_promocional: null,
    preco_pix: null,
    em_estoque: true,
    weight: 0.5,
    shipping_length: 30,
    shipping_width: 25,
    shipping_height: 10,
    shipping_mode: 'manual',
};

const SAMPLE_CALCULATED_UNAPPROVED: ExampleProduct = {
    id: 7004,
    nome: 'Item Exemplo Calculado (Só Números no Catálogo, Sem Aprovação)',
    preco: 200,
    preco_promocional: null,
    preco_pix: null,
    em_estoque: true,
    weight: 0.45,
    shipping_length: 26,
    shipping_width: 21,
    shipping_height: 12,
    shipping_mode: 'calculated',
};

const VALID_ADDRESS = {
    pais: 'Brasil',
    cep: '01001-000',
    rua: 'Praça da Sé',
    numero: '100',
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

async function runApprovalGateCheckout(params: {
    items: CheckoutItem[];
    products: ExampleProduct[];
    approvedLogistics?: ApprovedLogisticsMap;
    loadApprovedLogistics?: (productIds: number[]) => Promise<ApprovedLogisticsMap>;
    fetchLiveQuotes: LiveSuperFreteQuoteFetcher;
}) {
    const config = buildEnabledConfig();
    const repository = createMemoryStoreOrderRepository();
    const createCalls: InfinitePayCreateLinkRequest[] = [];
    const client: InfinitePayClient = {
        async createCheckoutLink(payload) {
            createCalls.push(structuredClone(payload));
            return { url: 'https://checkout.infinitepay.io/loja_teste_handle/jrGateTest1' };
        },
        async checkPayment() {
            return { success: true, paid: true, amount: 0, paid_amount: 0 };
        },
    };

    const productsMap = new Map<number, ProductShippingDimensionsInput>(
        params.products.map((p) => [p.id, p])
    );

    const shippingRes = await validateOnlineCheckoutShipping({
        items: params.items,
        products: productsMap,
        enderecoEntrega: VALID_ADDRESS,
        requestedServiceId: 1,
        requestedServiceName: VALID_ADDRESS.freteEscolhido,
        confirmedShippingCents: 2390,
        approvedLogistics: params.approvedLogistics,
        loadApprovedLogistics: params.loadApprovedLogistics,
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
            clienteNome: 'Comprador Exemplo',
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
        generateOrderNsu: () => 'GS-GATE-TEST-1',
    });

    return { shippingRes, checkoutRes, repository, createCalls };
}

test('New Case 1: approved physical package + shipping_mode=calculated advances using approved evidence dimensions', async () => {
    const sentPackages: unknown[] = [];
    const approvedLogistics: ApprovedLogisticsMap = {
        '7001': makeApprovedBoxEvidence(7001, {
            weightKg: 0.25,
            lengthCm: 25,
            widthCm: 20,
            heightCm: 15,
        }),
    };

    const res = await runApprovalGateCheckout({
        items: [{ produto_id: 7001, quantidade: 1 }],
        products: [SAMPLE_CALCULATED_ITEM_A],
        approvedLogistics,
        fetchLiveQuotes: async ({ pkg }) => {
            sentPackages.push(pkg);
            return [
                { id: 1, name: 'PAC (Correios)', price: '23.90', delivery_time: 5, is_estimate: false },
            ];
        },
    });

    assert.equal(res.shippingRes.ok, true);
    assert.ok(res.checkoutRes && res.checkoutRes.status === 'link_created');
    assert.equal(res.createCalls.length, 1);
    assert.equal(sentPackages.length, 1);

    // SuperFrete recebeu a caixa aprovada (0.25kg / 25x20x15), nunca os 99cm do cadastro sem aprovação
    assert.deepEqual(sentPackages[0], {
        origin_cep: '18207185',
        weight_kg: 0.25,
        length_cm: 25,
        width_cm: 20,
        height_cm: 15,
        dimension_sum_cm: 60,
        total_units: 1,
        packing_strategy: 'single_unit_approved_box',
        evidence_provenance: ['ev-7001-1:1', 'ev-7001-2:1', 'ev-7001-3:1', 'ev-7001-4:1'],
        items: [
            {
                produto_id: 7001,
                nome: SAMPLE_CALCULATED_ITEM_A.nome,
                quantidade: 1,
                weight_kg: 0.25,
                length_cm: 25,
                width_cm: 20,
                height_cm: 15,
            },
        ],
    });

    const saved = await res.repository.getOrderByNsu('GS-GATE-TEST-1');
    assert.equal(saved?.status_pagamento, 'pendente');
    assert.equal(res.checkoutRes.pricing.pixDiscountPercent, 4.4);
});

test('New Case 2: manual shipping_mode or unapproved physical measurement blocks for WhatsApp before order/link', async () => {
    let superFreteCalls = 0;

    // 2A. Produto em shipping_mode='manual' é bloqueado mesmo tendo medidas positivas e evidência aprovada
    const manualRes = await runApprovalGateCheckout({
        items: [{ produto_id: 7003, quantidade: 1 }],
        products: [SAMPLE_MANUAL_WITH_POSITIVE_NUMS],
        approvedLogistics: {
            '7003': makeApprovedBoxEvidence(7003, {
                weightKg: 0.5,
                lengthCm: 30,
                widthCm: 25,
                heightCm: 10,
            }),
        },
        fetchLiveQuotes: async () => {
            superFreteCalls++;
            return [];
        },
    });
    assert.equal(manualRes.shippingRes.ok, false);
    if (!manualRes.shippingRes.ok && manualRes.shippingRes.kind === 'fallback_whatsapp') {
        assert.equal(manualRes.shippingRes.httpStatus, 422);
        assert.equal(manualRes.shippingRes.fallbackToWhatsApp, true);
        assert.equal(manualRes.shippingRes.reason, 'shipping_mode_manual');
    } else {
        assert.fail('Esperado fallback WhatsApp por shipping_mode=manual');
    }
    assert.equal(superFreteCalls, 0);
    assert.equal(manualRes.repository.listOrders().length, 0);
    assert.equal(manualRes.createCalls.length, 0);

    // 2B. Produto calculated com medidas positivas no cadastro, mas sem evidência aprovada (ausente / in_review / estimated)
    const unapprovedCases: Array<{ label: string; evidence: ApprovedLogisticsMap }> = [
        { label: 'Sem evidência registrada', evidence: {} },
        {
            label: 'Evidência apenas in_review',
            evidence: {
                '7004': makeApprovedBoxEvidence(
                    7004,
                    { weightKg: 0.45, lengthCm: 26, widthCm: 21, heightCm: 12 },
                    { state: 'in_review' }
                ),
            },
        },
        {
            label: 'Evidência approved mas provenance=estimated',
            evidence: {
                '7004': makeApprovedBoxEvidence(
                    7004,
                    { weightKg: 0.45, lengthCm: 26, widthCm: 21, heightCm: 12 },
                    { provenance: 'estimated' }
                ),
            },
        },
        {
            label: 'Evidência approved igual ao placeholder 0.3 / 16x11x2',
            evidence: {
                '7004': makeApprovedBoxEvidence(7004, {
                    weightKg: 0.3,
                    lengthCm: 16,
                    widthCm: 11,
                    heightCm: 2,
                }),
            },
        },
    ];

    for (const c of unapprovedCases) {
        const res = await runApprovalGateCheckout({
            items: [{ produto_id: 7004, quantidade: 1 }],
            products: [SAMPLE_CALCULATED_UNAPPROVED],
            approvedLogistics: c.evidence,
            fetchLiveQuotes: async () => {
                superFreteCalls++;
                return [];
            },
        });
        assert.equal(res.shippingRes.ok, false, c.label);
        if (!res.shippingRes.ok && res.shippingRes.kind === 'fallback_whatsapp') {
            assert.equal(res.shippingRes.httpStatus, 422, c.label);
            assert.equal(res.shippingRes.fallbackToWhatsApp, true, c.label);
            assert.equal(res.shippingRes.reason, 'unapproved_package_measurement', c.label);
        } else {
            assert.fail(`Esperado bloqueio por ausência de medição física aprovada em: ${c.label}`);
        }
        assert.equal(superFreteCalls, 0, c.label);
        assert.equal(res.repository.listOrders().length, 0, c.label);
        assert.equal(res.createCalls.length, 0, c.label);
    }

    // 2C. Falha ao consultar evidências no servidor falha fechado em 503 sem cair em medidas do catálogo
    const loaderErrorRes = await runApprovalGateCheckout({
        items: [{ produto_id: 7001, quantidade: 1 }],
        products: [SAMPLE_CALCULATED_ITEM_A],
        loadApprovedLogistics: async () => {
            throw new Error('RPC read_merchant_rc_approved_logistics indisponível');
        },
        fetchLiveQuotes: async () => {
            superFreteCalls++;
            return [];
        },
    });
    assert.equal(loaderErrorRes.shippingRes.ok, false);
    if (!loaderErrorRes.shippingRes.ok && loaderErrorRes.shippingRes.kind === 'fallback_whatsapp') {
        assert.equal(loaderErrorRes.shippingRes.httpStatus, 503);
        assert.equal(loaderErrorRes.shippingRes.reason, 'logistics_evidence_unavailable');
    } else {
        assert.fail('Esperado fallback 503 em falha da evidência logística');
    }
    assert.equal(superFreteCalls, 0);
    assert.equal(loaderErrorRes.repository.listOrders().length, 0);
    assert.equal(loaderErrorRes.createCalls.length, 0);
});

test('New Case 3: multi-unit or mixed combination without validated combination box is blocked for WhatsApp (and audit never auto-approves)', async () => {
    let superFreteCalls = 0;
    const approvedBoth: ApprovedLogisticsMap = {
        '7001': makeApprovedBoxEvidence(7001, {
            weightKg: 0.25,
            lengthCm: 25,
            widthCm: 20,
            heightCm: 15,
        }),
        '7002': makeApprovedBoxEvidence(7002, {
            weightKg: 0.4,
            lengthCm: 25,
            widthCm: 20,
            heightCm: 15,
        }),
    };

    // 3A. 2 unidades do mesmo item aprovado + calculated sem caixa combinada validada
    const multiUnitRes = await runApprovalGateCheckout({
        items: [{ produto_id: 7001, quantidade: 2 }],
        products: [SAMPLE_CALCULATED_ITEM_A],
        approvedLogistics: approvedBoth,
        fetchLiveQuotes: async () => {
            superFreteCalls++;
            return [];
        },
    });
    assert.equal(multiUnitRes.shippingRes.ok, false);
    if (!multiUnitRes.shippingRes.ok && multiUnitRes.shippingRes.kind === 'fallback_whatsapp') {
        assert.equal(multiUnitRes.shippingRes.httpStatus, 422);
        assert.equal(multiUnitRes.shippingRes.fallbackToWhatsApp, true);
        assert.equal(multiUnitRes.shippingRes.reason, 'unvalidated_combination_box');
    } else {
        assert.fail('Esperado bloqueio de múltiplas unidades sem caixa validada');
    }
    assert.equal(superFreteCalls, 0);
    assert.equal(multiUnitRes.repository.listOrders().length, 0);
    assert.equal(multiUnitRes.createCalls.length, 0);

    // 3B. Carrinho misto com 2 itens diferentes (ambos aprovados + calculated) sem caixa combinada validada
    const mixedRes = await runApprovalGateCheckout({
        items: [
            { produto_id: 7001, quantidade: 1 },
            { produto_id: 7002, quantidade: 1 },
        ],
        products: [SAMPLE_CALCULATED_ITEM_A, SAMPLE_CALCULATED_ITEM_B],
        approvedLogistics: approvedBoth,
        fetchLiveQuotes: async () => {
            superFreteCalls++;
            return [];
        },
    });
    assert.equal(mixedRes.shippingRes.ok, false);
    if (!mixedRes.shippingRes.ok && mixedRes.shippingRes.kind === 'fallback_whatsapp') {
        assert.equal(mixedRes.shippingRes.httpStatus, 422);
        assert.equal(mixedRes.shippingRes.fallbackToWhatsApp, true);
        assert.equal(mixedRes.shippingRes.reason, 'unvalidated_combination_box');
    } else {
        assert.fail('Esperado bloqueio de carrinho misto sem caixa validada');
    }
    assert.equal(superFreteCalls, 0);
    assert.equal(mixedRes.repository.listOrders().length, 0);
    assert.equal(mixedRes.createCalls.length, 0);

    // 3C. Auditoria sem aprovações não aprova nenhum item automaticamente mesmo com medidas positivas
    const auditWithoutApprovals = auditCatalogOnlineShippingEligibility([
        SAMPLE_CALCULATED_ITEM_A,
        SAMPLE_MANUAL_WITH_POSITIVE_NUMS,
        SAMPLE_CALCULATED_UNAPPROVED,
    ]);
    assert.equal(auditWithoutApprovals.eligible.length, 0);
    assert.equal(auditWithoutApprovals.blocked.length, 3);
});
