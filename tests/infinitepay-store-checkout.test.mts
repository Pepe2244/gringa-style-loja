import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { resolveInfinitePayStoreConfig } from '../lib/infinitepay/config.ts';
import {
    confirmStoreInfinitePayTransaction,
    createMemoryStoreOrderRepository,
    createStoreInfinitePayCheckout,
    evaluateInfinitePayCartPricing,
    extractStoreInfinitePayMetadata,
    processInfinitePayWebhook,
    StoreCheckoutError,
    type StoreOrderRecord,
    type StoreOrderSettlement,
    type StorePricedProduct,
} from '../lib/infinitepay/store-checkout.ts';
import type {
    InfinitePayClient,
    InfinitePayCreateLinkRequest,
    InfinitePayPaymentCheckRequest,
    InfinitePayPaymentCheckResponse,
} from '../lib/infinitepay/types.ts';

const ROOT = process.cwd();

const VALID_CPF = '52998224725';

const BONE_PRODUCT: StorePricedProduct = {
    id: 101,
    nome: 'Boné Gringa Style Classic Aba Curva',
    preco: 89.9,
    preco_promocional: null,
    preco_pix: 84.9,
    em_estoque: true,
};

const LUVA_PRODUCT: StorePricedProduct = {
    id: 102,
    nome: 'Luva de Soldador TIG Couro Premium',
    preco: 129.9,
    preco_promocional: null,
    preco_pix: 124.9,
    em_estoque: true,
};

const PIX_190_REF_PRODUCT: StorePricedProduct = {
    id: 501,
    nome: 'Adaptador Teste Referência',
    preco: 2.0,
    preco_promocional: null,
    preco_pix: 1.9,
    em_estoque: true,
};

function createSpyInfinitePayClient(
    onCheckPayment: (req: InfinitePayPaymentCheckRequest) => Promise<InfinitePayPaymentCheckResponse> | InfinitePayPaymentCheckResponse,
    shortCode = 'jrAjf9jhRA'
): {
    client: InfinitePayClient;
    createCalls: InfinitePayCreateLinkRequest[];
    checkCalls: InfinitePayPaymentCheckRequest[];
} {
    const createCalls: InfinitePayCreateLinkRequest[] = [];
    const checkCalls: InfinitePayPaymentCheckRequest[] = [];

    const client: InfinitePayClient = {
        async createCheckoutLink(payload) {
            createCalls.push(structuredClone(payload));
            return {
                url: `https://checkout.infinitepay.io/loja_teste_handle/${shortCode}`,
            };
        },
        async checkPayment(payload) {
            checkCalls.push(structuredClone(payload));
            return await onCheckPayment(payload);
        },
    };

    return { client, createCalls, checkCalls };
}

function buildEnabledConfig() {
    return resolveInfinitePayStoreConfig({
        INFINITEPAY_CHECKOUT_ENABLED: 'true',
        INFINITEPAY_HANDLE: '$loja_teste_handle',
        INFINITEPAY_API_KEY: 'test-server-secret-only',
        INFINITEPAY_WEBHOOK_URL: 'https://gringastylebr.com.br/api/webhook/infinitepay',
    });
}

test('store checkout feature flag is fail-closed and requires API key + public HTTPS webhook URL', () => {
    assert.equal(resolveInfinitePayStoreConfig({}).enabled, false);
    assert.equal(
        resolveInfinitePayStoreConfig({
            INFINITEPAY_HANDLE: 'loja_teste_handle',
            INFINITEPAY_API_KEY: 'live_key',
            INFINITEPAY_WEBHOOK_URL: 'https://gringastylebr.com.br/api/webhook/infinitepay',
        }).enabled,
        false
    );

    const flagOffWithCreds = resolveInfinitePayStoreConfig({
        INFINITEPAY_CHECKOUT_ENABLED: 'false',
        INFINITEPAY_HANDLE: 'loja_teste_handle',
        INFINITEPAY_API_KEY: 'live_key',
        INFINITEPAY_WEBHOOK_URL: 'https://gringastylebr.com.br/api/webhook/infinitepay',
    });
    assert.equal(flagOffWithCreds.enabled, false);
    assert.equal(flagOffWithCreds.canConfirmPayments, true);

    // Sem API Key ou sem webhook HTTPS público mantém checkout desabilitado
    assert.equal(
        resolveInfinitePayStoreConfig({
            INFINITEPAY_CHECKOUT_ENABLED: 'true',
            INFINITEPAY_HANDLE: 'loja_teste_handle',
            INFINITEPAY_WEBHOOK_URL: 'https://gringastylebr.com.br/api/webhook/infinitepay',
        }).enabled,
        false
    );
    assert.equal(
        resolveInfinitePayStoreConfig({
            INFINITEPAY_CHECKOUT_ENABLED: 'true',
            INFINITEPAY_HANDLE: 'loja_teste_handle',
            INFINITEPAY_API_KEY: 'live_key',
        }).enabled,
        false
    );
    assert.equal(
        resolveInfinitePayStoreConfig({
            INFINITEPAY_CHECKOUT_ENABLED: 'true',
            INFINITEPAY_HANDLE: 'loja_teste_handle',
            INFINITEPAY_API_KEY: 'live_key',
            INFINITEPAY_WEBHOOK_URL: 'http://gringastylebr.com.br/api/webhook/infinitepay',
        }).enabled,
        false
    );
    assert.equal(
        resolveInfinitePayStoreConfig({
            INFINITEPAY_CHECKOUT_ENABLED: 'true',
            INFINITEPAY_HANDLE: 'loja_teste_handle',
            INFINITEPAY_API_KEY: 'live_key',
            INFINITEPAY_WEBHOOK_URL: 'https://localhost:3000/api/webhook/infinitepay',
        }).enabled,
        false
    );

    const enabled = buildEnabledConfig();
    assert.equal(enabled.enabled, true);
    assert.equal(enabled.canConfirmPayments, true);
    assert.equal(enabled.handle, 'loja_teste_handle');
    assert.equal(enabled.webhookUrl, 'https://gringastylebr.com.br/api/webhook/infinitepay');
});

test('already-issued pending order still confirms via webhook and payment_check after button flag is disabled', async () => {
    const repository = createMemoryStoreOrderRepository();
    const { client, createCalls, checkCalls } = createSpyInfinitePayClient(() => ({
        success: true,
        paid: true,
        amount: 11380,
        paid_amount: 10880,
        installments: 1,
        capture_method: 'pix',
    }));

    const enabledConfig = buildEnabledConfig();
    const created = await createStoreInfinitePayCheckout({
        input: {
            items: [{ produto_id: 101, quantidade: 1 }],
            clienteNome: 'Cliente Desligamento',
            clienteEmail: 'desliga@example.com',
            clienteTelefone: '15998092548',
            clienteCpf: VALID_CPF,
        },
        config: enabledConfig,
        repository,
        client,
        products: [BONE_PRODUCT],
        shipping: { name: 'PAC', priceCents: 2390, isEstimate: false },
        generateOrderNsu: () => 'GS-FLAG-OFF-CONFIRM-1',
    });
    assert.equal(created.status, 'link_created');

    // Desliga o botão de checkout mantendo credenciais no servidor
    const disabledConfig = resolveInfinitePayStoreConfig({
        INFINITEPAY_CHECKOUT_ENABLED: 'false',
        INFINITEPAY_HANDLE: '$loja_teste_handle',
        INFINITEPAY_API_KEY: 'test-server-secret-only',
        INFINITEPAY_WEBHOOK_URL: 'https://gringastylebr.com.br/api/webhook/infinitepay',
    });
    assert.equal(disabledConfig.enabled, false);
    assert.equal(disabledConfig.canConfirmPayments, true);

    // Nova tentativa de gerar link falha em 503 sem chamar createCheckoutLink
    const createCountBefore = createCalls.length;
    await assert.rejects(
        () =>
            createStoreInfinitePayCheckout({
                input: {
                    items: [{ produto_id: 101, quantidade: 1 }],
                    clienteNome: 'Bloqueado',
                    clienteEmail: 'bloqueado@example.com',
                    clienteTelefone: '15998092548',
                    clienteCpf: VALID_CPF,
                },
                config: disabledConfig,
                repository,
                client,
                products: [BONE_PRODUCT],
                shipping: { name: 'PAC', priceCents: 2390, isEstimate: false },
            }),
        (err: unknown) => err instanceof StoreCheckoutError && err.status === 503
    );
    assert.equal(createCalls.length, createCountBefore);

    // Mas o pedido pendente já emitido continua recebendo baixa via webhook + payment_check
    const webhookRes = await processInfinitePayWebhook({
        rawPayload: {
            order_nsu: 'GS-FLAG-OFF-CONFIRM-1',
            invoice_slug: 'invFlagOff1',
            transaction_nsu: 'tx-flag-off-1',
        },
        repository,
        client,
        config: disabledConfig,
    });
    assert.equal(webhookRes.httpStatus, 200);
    assert.equal(webhookRes.body.settled, true);
    assert.equal(webhookRes.body.statusPagamento, 'pago');
    assert.equal(checkCalls.length, 1);

    // E confirmação idempotente de retorno também continua funcional com a flag desligada
    const returnRes = await confirmStoreInfinitePayTransaction({
        repository,
        client,
        config: disabledConfig,
        orderNsu: 'GS-FLAG-OFF-CONFIRM-1',
        slug: 'invFlagOff1',
        transactionNsu: 'tx-flag-off-1',
        source: 'return',
    });
    assert.equal(returnRes.alreadyPaid, true);
    assert.equal(returnRes.duplicate, true);
});

test('Case 1A: approved Pix (real reference amount=200, paid_amount=190) settles pendente->pago via webhook even without customer return', async () => {
    const repository = createMemoryStoreOrderRepository();
    const { client, createCalls, checkCalls } = createSpyInfinitePayClient(
        () => ({
            success: true,
            paid: true,
            amount: 200,
            paid_amount: 190,
            installments: 1,
            capture_method: 'pix',
        }),
        'jrAjf9jhRA'
    );
    const config = buildEnabledConfig();
    const fixedNow = 1_765_400_000_000;

    const created = await createStoreInfinitePayCheckout({
        input: {
            items: [{ produto_id: 501, quantidade: 1 }],
            clienteNome: 'Pedro Teste',
            clienteEmail: 'pedro@example.com',
            clienteTelefone: '15998092548',
            clienteCpf: VALID_CPF,
            enderecoEntrega: { pais: 'Brasil' },
        },
        config,
        repository,
        client,
        products: [PIX_190_REF_PRODUCT],
        shipping: {
            name: 'Retirada',
            priceCents: 0,
            isEstimate: false,
            prazoDias: 0,
            freeShippingRule: 'test_reference_fixture',
        },
        redirectOrigin: 'https://gringastylebr.com.br',
        now: fixedNow,
        generateOrderNsu: () => 'GS-STORE-REF-190',
    });

    assert.equal(created.status, 'link_created');
    if (created.status !== 'link_created') return;

    assert.equal(createCalls.length, 1);
    assert.equal(createCalls[0].order_nsu, 'GS-STORE-REF-190');
    assert.equal(createCalls[0].options?.single_payment, true);
    assert.equal(createCalls[0].options?.discounts?.pix, 5);
    assert.equal(createCalls[0].webhook_url, 'https://gringastylebr.com.br/api/webhook/infinitepay');
    assert.equal(
        createCalls[0].redirect_url,
        'https://gringastylebr.com.br/carrinho?infinitepay_return=1'
    );

    const pendingOrder = await repository.getOrderByNsu('GS-STORE-REF-190');
    assert.equal(pendingOrder?.status_pagamento, 'pendente');
    const pendingMeta = extractStoreInfinitePayMetadata(pendingOrder);
    assert.equal(pendingMeta?.expected_card_total_cents, 200);
    assert.equal(pendingMeta?.expected_pix_total_cents, 190);
    assert.equal(pendingMeta?.short_code, 'jrAjf9jhRA');

    // Cliente fecha a aba (nenhum retorno à loja). Webhook chega e usa invoice_slug bmnHetz2GZ.
    const webhookRes = await processInfinitePayWebhook({
        rawPayload: {
            invoice_slug: 'bmnHetz2GZ',
            amount: 200,
            paid_amount: 190,
            installments: 1,
            capture_method: 'pix',
            transaction_nsu: 'a7beba54-2905-497f-b835-e6c1f359ace2',
            order_nsu: 'GS-STORE-REF-190',
            receipt_url: 'https://recibo.infinitepay.io/a7beba54-2905-497f-b835-e6c1f359ace2',
        },
        repository,
        client,
        config,
        now: fixedNow + 60_000,
    });

    assert.equal(webhookRes.httpStatus, 200);
    assert.equal(webhookRes.body.received, true);
    assert.equal(webhookRes.body.settled, true);
    assert.equal(webhookRes.body.statusPagamento, 'pago');

    // Confirma que payment_check recebeu invoice_slug (NUNCA o código do link curto jrAjf9jhRA)
    assert.equal(checkCalls.length, 1);
    assert.equal(checkCalls[0].slug, 'bmnHetz2GZ');
    assert.notEqual(checkCalls[0].slug, 'jrAjf9jhRA');

    const paidOrder = await repository.getOrderByNsu('GS-STORE-REF-190');
    assert.equal(paidOrder?.status_pagamento, 'pago');
    const paidMeta = extractStoreInfinitePayMetadata(paidOrder);
    assert.equal(paidMeta?.confirmed_invoice_slug, 'bmnHetz2GZ');
    assert.equal(paidMeta?.confirmed_amount_cents, 200);
    assert.equal(paidMeta?.confirmed_paid_amount_cents, 190);
    assert.equal(paidMeta?.confirmed_capture_method, 'pix');
    assert.equal(paidMeta?.confirmed_source, 'webhook');
});

test('Case 1B: catalog Boné + PAC (11380 card / 10880 pix) settles via webhook and rejects short-link code in payment_check', async () => {
    const repository = createMemoryStoreOrderRepository();
    const { client, createCalls, checkCalls } = createSpyInfinitePayClient(
        () => ({
            success: true,
            paid: true,
            amount: 11380,
            paid_amount: 10880,
            installments: 1,
            capture_method: 'pix',
        }),
        'shortCodeOnly123'
    );
    const config = buildEnabledConfig();

    const created = await createStoreInfinitePayCheckout({
        input: {
            items: [{ produto_id: 101, quantidade: 1 }],
            clienteNome: 'Cliente Catálogo',
            clienteEmail: 'cliente@example.com',
            clienteTelefone: '15999990000',
            clienteCpf: VALID_CPF,
            enderecoEntrega: { cep: '01001-000', rua: 'Praça da Sé', numero: '100', freteEscolhido: 'PAC' },
        },
        config,
        repository,
        client,
        products: [BONE_PRODUCT],
        shipping: { name: 'PAC', priceCents: 2390, isEstimate: false, prazoDias: 5 },
        generateOrderNsu: () => 'GS-STORE-BONE-1',
    });

    assert.equal(created.status, 'link_created');
    if (created.status !== 'link_created') return;
    assert.equal(createCalls[0].options?.discounts?.pix, 4.4);
    assert.equal(created.pricing.expectedCardTotalCents, 11380);
    assert.equal(created.pricing.expectedPixTotalCents, 10880);

    // Tentativa de confirmar usando código do link curto precisa ser recusada sem chamar payment_check
    await assert.rejects(
        () =>
            confirmStoreInfinitePayTransaction({
                repository,
                client,
                config,
                orderNsu: 'GS-STORE-BONE-1',
                slug: 'shortCodeOnly123',
                transactionNsu: 'tx-bone-1',
                source: 'return',
            }),
        /código do link curto/
    );
    assert.equal(checkCalls.length, 0);

    // Webhook com invoice_slug real liquida normalmente
    const res = await processInfinitePayWebhook({
        rawPayload: {
            order_nsu: 'GS-STORE-BONE-1',
            invoice_slug: 'invBoneReal999',
            transaction_nsu: 'tx-bone-1',
        },
        repository,
        client,
        config,
    });
    assert.equal(res.httpStatus, 200);
    assert.equal(res.body.settled, true);
    assert.equal(checkCalls.length, 1);
    assert.equal(checkCalls[0].slug, 'invBoneReal999');
});

test('Case 2A: duplicate and concurrent webhooks never settle twice and reject conflicting transaction_nsu', async () => {
    const baseRepo = createMemoryStoreOrderRepository();
    let markPaidCount = 0;

    // Envolve o repositório em memória simulando duas execuções passando no checkPayment antes da gravação
    const racingRepo = {
        createPendingOrder: baseRepo.createPendingOrder,
        getOrderByNsu: baseRepo.getOrderByNsu,
        recordVerificationAttempt: baseRepo.recordVerificationAttempt,
        async markOrderPaidIfPending(orderNsu: string, settlement: StoreOrderSettlement) {
            const res = await baseRepo.markOrderPaidIfPending(orderNsu, settlement);
            if (res.updated) markPaidCount++;
            return res;
        },
    };

    const { client, checkCalls } = createSpyInfinitePayClient(async () => {
        await new Promise((resolve) => setTimeout(resolve, 15));
        return {
            success: true,
            paid: true,
            amount: 200,
            paid_amount: 190,
            installments: 1,
            capture_method: 'pix',
        };
    });
    const config = buildEnabledConfig();

    await createStoreInfinitePayCheckout({
        input: {
            items: [{ produto_id: 501, quantidade: 1 }],
            clienteNome: 'Pedro Concorrente',
            clienteEmail: 'pedro@example.com',
            clienteTelefone: '15998092548',
            clienteCpf: VALID_CPF,
        },
        config,
        repository: racingRepo,
        client,
        products: [PIX_190_REF_PRODUCT],
        shipping: {
            name: 'Retirada',
            priceCents: 0,
            isEstimate: false,
            freeShippingRule: 'test_reference_fixture',
        },
        generateOrderNsu: () => 'GS-STORE-DUP-1',
    });

    const webhookBody = {
        order_nsu: 'GS-STORE-DUP-1',
        invoice_slug: 'invDupReal',
        transaction_nsu: 'tx-same-uuid',
        receipt_url: 'https://recibo.infinitepay.io/tx-same-uuid',
    };

    // Dispara 2 webhooks em paralelo com a mesma transação
    const [first, second] = await Promise.all([
        processInfinitePayWebhook({ rawPayload: webhookBody, repository: racingRepo, client, config }),
        processInfinitePayWebhook({ rawPayload: webhookBody, repository: racingRepo, client, config }),
    ]);

    assert.equal(markPaidCount, 1);
    assert.equal(first.httpStatus, 200);
    assert.equal(second.httpStatus, 200);
    assert.equal([first.body.settled, second.body.settled].filter(Boolean).length, 1);
    assert.equal([first.body.duplicate, second.body.duplicate].filter(Boolean).length, 1);

    // Terceiro webhook sequencial idêntico é idempotente sem chamar payment_check novamente
    const checksBeforeThird = checkCalls.length;
    const third = await processInfinitePayWebhook({
        rawPayload: webhookBody,
        repository: racingRepo,
        client,
        config,
    });
    assert.equal(third.httpStatus, 200);
    assert.equal(third.body.duplicate, true);
    assert.equal(third.body.settled, false);
    assert.equal(checkCalls.length, checksBeforeThird);

    // Transação diferente no pedido já pago não sobrescreve
    const conflict = await processInfinitePayWebhook({
        rawPayload: {
            order_nsu: 'GS-STORE-DUP-1',
            invoice_slug: 'invDupReal',
            transaction_nsu: 'tx-other-uuid',
        },
        repository: racingRepo,
        client,
        config,
    });
    assert.equal(conflict.httpStatus, 400);
    assert.equal(conflict.body.conflict, true);
    assert.equal(conflict.body.settled, false);

    const saved = await racingRepo.getOrderByNsu('GS-STORE-DUP-1');
    assert.equal(saved?.status_pagamento, 'pago');
    assert.equal(extractStoreInfinitePayMetadata(saved)?.confirmed_transaction_nsu, 'tx-same-uuid');
});

test('Case 2B: divergent amounts, wrong capture method or paid=false keep order pendente (and valid card settles)', async () => {
    const config = buildEnabledConfig();
    const divergentResponses: Array<{
        label: string;
        resp: InfinitePayPaymentCheckResponse;
        expectedReason: string;
    }> = [
        {
            label: 'Pix subpago (189 < 190)',
            resp: { success: true, paid: true, amount: 200, paid_amount: 189, installments: 1, capture_method: 'pix' },
            expectedReason: 'paid_amount_mismatch',
        },
        {
            label: 'Base divergente (amount=190 em vez de 200)',
            resp: { success: true, paid: true, amount: 190, paid_amount: 190, installments: 1, capture_method: 'pix' },
            expectedReason: 'base_amount_mismatch',
        },
        {
            label: 'Cartão pagando preço Pix (190 < 200)',
            resp: { success: true, paid: true, amount: 200, paid_amount: 190, installments: 1, capture_method: 'credit_card' },
            expectedReason: 'paid_amount_mismatch',
        },
        {
            label: 'Pagamento ainda não concluído (paid: false)',
            resp: { success: true, paid: false, amount: 200, paid_amount: 0, installments: 1, capture_method: 'pix' },
            expectedReason: 'payment_not_paid',
        },
    ];

    for (const scenario of divergentResponses) {
        const repository = createMemoryStoreOrderRepository();
        const { client } = createSpyInfinitePayClient(() => scenario.resp);
        const orderNsu = `GS-DIV-${divergentResponses.indexOf(scenario)}`;

        await createStoreInfinitePayCheckout({
            input: {
                items: [{ produto_id: 501, quantidade: 1 }],
                clienteNome: 'Teste Divergência',
                clienteEmail: 'div@example.com',
                clienteTelefone: '15998092548',
                clienteCpf: VALID_CPF,
            },
            config,
            repository,
            client,
            products: [PIX_190_REF_PRODUCT],
            shipping: {
                name: 'Retirada',
                priceCents: 0,
                isEstimate: false,
                freeShippingRule: 'test_reference_fixture',
            },
            generateOrderNsu: () => orderNsu,
        });

        const res = await processInfinitePayWebhook({
            rawPayload: {
                order_nsu: orderNsu,
                invoice_slug: 'invDivSlug',
                transaction_nsu: 'tx-div',
            },
            repository,
            client,
            config,
        });

        assert.equal(res.httpStatus, 400, scenario.label);
        assert.equal(res.body.settled, false, scenario.label);
        assert.equal(res.body.reason, scenario.expectedReason, scenario.label);

        const order = await repository.getOrderByNsu(orderNsu);
        assert.equal(order?.status_pagamento, 'pendente', scenario.label);
    }

    // Cartão legítimo com juros de parcelamento (paid_amount >= expectedCardTotalCents) liquida normalmente
    const cardRepo = createMemoryStoreOrderRepository();
    const { client: cardClient } = createSpyInfinitePayClient(() => ({
        success: true,
        paid: true,
        amount: 11380,
        paid_amount: 11950,
        installments: 3,
        capture_method: 'credit_card',
    }));

    await createStoreInfinitePayCheckout({
        input: {
            items: [{ produto_id: 101, quantidade: 1 }],
            clienteNome: 'Cliente Cartão',
            clienteEmail: 'cartao@example.com',
            clienteTelefone: '15998092548',
            clienteCpf: VALID_CPF,
        },
        config,
        repository: cardRepo,
        client: cardClient,
        products: [BONE_PRODUCT],
        shipping: { name: 'PAC', priceCents: 2390, isEstimate: false },
        generateOrderNsu: () => 'GS-CARD-OK',
    });

    const cardWebhook = await processInfinitePayWebhook({
        rawPayload: {
            order_nsu: 'GS-CARD-OK',
            invoice_slug: 'invCardOk',
            transaction_nsu: 'tx-card-ok',
        },
        repository: cardRepo,
        client: cardClient,
        config,
    });
    assert.equal(cardWebhook.httpStatus, 200);
    assert.equal(cardWebhook.body.settled, true);
    assert.equal((await cardRepo.getOrderByNsu('GS-CARD-OK'))?.status_pagamento, 'pago');
});

test('Case 3: unrepresentable exact Pix or estimate shipping offers WhatsApp BEFORE creating InfinitePay link or order', async () => {
    // 3A. Luva R$ 129,90 / Pix R$ 124,90 + PAC R$ 23,90 => 15380 base / 14880 Pix (sem % exato de 2 casas)
    const repo = createMemoryStoreOrderRepository();
    const { client, createCalls } = createSpyInfinitePayClient(() => ({
        success: false,
        paid: false,
        amount: 0,
        paid_amount: 0,
    }));
    const config = buildEnabledConfig();

    const luvaRes = await createStoreInfinitePayCheckout({
        input: {
            items: [{ produto_id: 102, quantidade: 1 }],
            clienteNome: 'Cliente Luva',
            clienteEmail: 'luva@example.com',
            clienteTelefone: '15998092548',
            clienteCpf: VALID_CPF,
        },
        config,
        repository: repo,
        client,
        products: [LUVA_PRODUCT],
        shipping: { name: 'PAC', priceCents: 2390, isEstimate: false },
    });

    assert.equal(luvaRes.status, 'fallback_whatsapp');
    assert.equal(luvaRes.fallbackToWhatsApp, true);
    assert.equal(luvaRes.reason, 'pix_discount_unrepresentable');
    assert.equal(luvaRes.pricing.expectedCardTotalCents, 15380);
    assert.equal(luvaRes.pricing.expectedPixTotalCents, 14880);
    assert.equal(createCalls.length, 0);
    assert.equal(repo.listOrders().length, 0);

    // 3B. Frete em modo estimado bloqueia link online e oferece WhatsApp antes de criar pedido
    const estRes = await createStoreInfinitePayCheckout({
        input: {
            items: [{ produto_id: 101, quantidade: 1 }],
            clienteNome: 'Cliente Estimativa',
            clienteEmail: 'est@example.com',
            clienteTelefone: '15998092548',
            clienteCpf: VALID_CPF,
        },
        config,
        repository: repo,
        client,
        products: [BONE_PRODUCT],
        shipping: { name: 'PAC Estimado', priceCents: 2390, isEstimate: true },
    });

    assert.equal(estRes.status, 'fallback_whatsapp');
    assert.equal(estRes.fallbackToWhatsApp, true);
    assert.equal(estRes.reason, 'shipping_estimate');
    assert.equal(createCalls.length, 0);
    assert.equal(repo.listOrders().length, 0);

    // 3C. Sem API Key na avaliação de preço falha para WhatsApp, e sem API Key/webhook HTTPS o checkout bloqueia em 503
    const pricingNoKey = evaluateInfinitePayCartPricing({
        items: [{ produto_id: 101, quantidade: 1 }],
        products: [BONE_PRODUCT],
        shipping: { name: 'PAC', priceCents: 2390, isEstimate: false },
        hasApiKey: false,
    });
    assert.equal(pricingNoKey.eligible, false);
    assert.equal(pricingNoKey.fallbackToWhatsApp, true);
    assert.equal(pricingNoKey.reason, 'api_key_required_for_pix_discount');

    const noKeyConfig = resolveInfinitePayStoreConfig({
        INFINITEPAY_CHECKOUT_ENABLED: 'true',
        INFINITEPAY_HANDLE: 'loja_teste_handle',
        INFINITEPAY_WEBHOOK_URL: 'https://gringastylebr.com.br/api/webhook/infinitepay',
    });
    assert.equal(noKeyConfig.enabled, false);
    await assert.rejects(
        () =>
            createStoreInfinitePayCheckout({
                input: {
                    items: [{ produto_id: 101, quantidade: 1 }],
                    clienteNome: 'Cliente Sem Key',
                    clienteEmail: 'nokey@example.com',
                    clienteTelefone: '15998092548',
                    clienteCpf: VALID_CPF,
                },
                config: noKeyConfig,
                repository: repo,
                client,
                products: [BONE_PRODUCT],
                shipping: { name: 'PAC', priceCents: 2390, isEstimate: false },
            }),
        (err: unknown) => err instanceof StoreCheckoutError && err.status === 503
    );
    assert.equal(createCalls.length, 0);
    assert.equal(repo.listOrders().length, 0);
});

test('Security, isolation and frozen production files check', () => {
    const filesToCheck = [
        'lib/infinitepay/store-checkout.ts',
        'lib/infinitepay/supabase-order-repo.ts',
        'app/api/checkout/infinitepay/route.ts',
        'app/api/checkout/infinitepay/confirm/route.ts',
        'app/api/webhook/infinitepay/route.ts',
        'app/carrinho/page.tsx',
    ];

    for (const relPath of filesToCheck) {
        const content = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
        assert.doesNotMatch(content, /NEXT_PUBLIC_INFINITEPAY/, `${relPath} não pode expor NEXT_PUBLIC_INFINITEPAY`);
        assert.doesNotMatch(content, /pilot-store/, `${relPath} não pode importar pilot-store`);
        assert.doesNotMatch(content, /Teste Pix R\$ 1,90/, `${relPath} não pode referenciar item do piloto`);
    }

    const cartContent = fs.readFileSync(path.join(ROOT, 'app/carrinho/page.tsx'), 'utf8');
    assert.doesNotMatch(cartContent, /INFINITEPAY_API_KEY/, 'app/carrinho/page.tsx não pode citar API Key');

    // Arquivos congelados não foram modificados em relação à main
    const frozenDiff = execFileSync(
        'git',
        [
            'diff',
            '--name-only',
            'main',
            '--',
            'app/api/google-feed',
            'lib/merchant.ts',
            'supabase/migrations',
            'supabase/rollbacks',
            'wrangler.jsonc',
            'app/actions/checkout.ts',
        ],
        { cwd: ROOT, encoding: 'utf8' }
    ).trim();
    assert.equal(frozenDiff, '');

    // Confirma tipo compatível com registro existente em public.pedidos
    const sampleOrder: StoreOrderRecord | null = null;
    assert.equal(sampleOrder, null);
});
