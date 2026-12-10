import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
    createHttpInfinitePayClient,
    createMockInfinitePayClient,
} from '../lib/infinitepay/client.ts';
import {
    isLocalPilotHost,
    resolveInfinitePayPilotConfig,
    sanitizeInfinitePayHandle,
} from '../lib/infinitepay/config.ts';
import {
    computeInfinitePayDiscountCents,
    computeInfinitePayDiscountedTotalCents,
    confirmInfinitePayPilotPayment,
    createInfinitePayPilotCheckout,
    deriveCatalogPixDiscountPercent,
} from '../lib/infinitepay/pilot-service.ts';
import {
    PILOT_CATALOG_PRODUCTS,
    PILOT_PIX_TEST_PRODUCT_ID,
    PILOT_ZERO_SHIPPING_LABEL,
    createLocalFileOrderRepository,
    createMemoryOrderRepository,
    resolveKnownPilotShipping,
} from '../lib/infinitepay/pilot-store.ts';
import { PilotCheckoutError } from '../lib/infinitepay/types.ts';

const ROOT = process.cwd();

test('calculates server-side total with known shipping, ignores tampered prices, and sums items in cents', async () => {
    const repository = createMemoryOrderRepository();
    const client = createMockInfinitePayClient({ defaultHandle: 'gringastyle_teste' });

    const expectedShipping = resolveKnownPilotShipping({
        cep: '18207-185',
        freteEscolhido: 'PAC (Correios)',
        items: [{ produto_id: 101, quantidade: 2 }],
        products: PILOT_CATALOG_PRODUCTS,
    });

    const result = await createInfinitePayPilotCheckout(
        {
            clienteNome: 'João Soldador',
            clienteTelefone: '(15) 99809-2548',
            clienteEmail: 'joao@exemplo.com.br',
            enderecoEntrega: {
                cep: '18207-185',
                freteEscolhido: 'PAC (Correios)',
                rua: 'Rua Teste',
                numero: '100',
            },
            // Campos adulterados propositalmente não existem no contrato ou não devem afetar o total
            itens: [
                {
                    produto_id: 101,
                    quantidade: 2,
                    preco_unitario: 0.01,
                    total: 0.02,
                },
            ],
            metodoPagamento: 'pix',
            freteEsperado: expectedShipping.frete,
            redirectUrl: 'http://localhost:3000/piloto-infinitepay',
        },
        {
            mode: 'mock',
            handle: 'gringastyle_teste',
            client,
            repository,
            now: () => 1_765_000_000_000,
        }
    );

    // Mesmo passando metodoPagamento='pix', o link InfinitePay usa sempre o preço-base de cartão (R$ 89,90)
    // para que o cartão de crédito nunca herde o preço de Pix: 2 * 89,90 = 179,80 + PAC SP (23,90) = 203,70
    assert.equal(result.order.subtotal, 179.8);
    assert.equal(result.order.frete, 23.9);
    assert.equal(result.order.total, 203.7);
    assert.equal(result.order.total_cents, 20370);
    assert.equal(result.order.base_card_total_cents, 20370);
    assert.equal(result.order.metodo_pagamento, 'pix_ou_cartao');
    assert.equal(result.order.status_pagamento, 'pendente');
    assert.ok(result.checkoutUrl.startsWith('https://checkout.infinitepay.io/mock/'));
    assert.equal(result.order.checkout_url, result.checkoutUrl);
    assert.equal(result.order.infinitepay_slug, result.slug);

    const payloadSumCents = result.infinitePayPayload.items.reduce(
        (acc, item) => acc + item.quantity * item.price,
        0
    );
    assert.equal(payloadSumCents, result.order.total_cents);
    assert.equal(result.infinitePayPayload.items.length, 2);
    assert.equal(result.infinitePayPayload.items[0].price, 8990);
    assert.equal(result.infinitePayPayload.items[1].description, 'Frete - PAC (Correios)');
    assert.equal(result.infinitePayPayload.items[1].price, 2390);
});

test('enforces variants, stock, and rejects mismatched freteEsperado', async () => {
    const repository = createMemoryOrderRepository();
    const client = createMockInfinitePayClient();

    await assert.rejects(
        () =>
            createInfinitePayPilotCheckout(
                {
                    clienteNome: 'Maria Teste',
                    clienteTelefone: '15999998888',
                    enderecoEntrega: { cep: '18207185', freteEscolhido: 'PAC (Correios)' },
                    itens: [{ produto_id: 103, quantidade: 1 }],
                    metodoPagamento: 'cartao_credito',
                },
                { mode: 'mock', handle: 'piloto_mock', client, repository }
            ),
        (err: unknown) => err instanceof PilotCheckoutError && err.status === 400
    );

    await assert.rejects(
        () =>
            createInfinitePayPilotCheckout(
                {
                    clienteNome: 'Maria Teste',
                    clienteTelefone: '15999998888',
                    enderecoEntrega: { cep: '18207185', freteEscolhido: 'SEDEX (Correios)' },
                    itens: [
                        {
                            produto_id: 103,
                            quantidade: 1,
                            variante: { tipo: 'Tamanho', opcao: 'M' },
                        },
                    ],
                    metodoPagamento: 'cartao_credito',
                    freteEsperado: 5.0,
                },
                { mode: 'mock', handle: 'piloto_mock', client, repository }
            ),
        (err: unknown) => err instanceof PilotCheckoutError && err.status === 409
    );

    await assert.rejects(
        () =>
            createInfinitePayPilotCheckout(
                {
                    clienteNome: 'Maria Teste',
                    clienteTelefone: '15999998888',
                    enderecoEntrega: { cep: '18207185', freteEscolhido: 'PAC (Correios)' },
                    itens: [{ produto_id: 101, quantidade: 1 }],
                },
                {
                    mode: 'mock',
                    handle: 'piloto_mock',
                    client,
                    repository,
                    getProductsByIds: () => [{ ...PILOT_CATALOG_PRODUCTS[0], em_estoque: false }],
                }
            ),
        (err: unknown) => err instanceof PilotCheckoutError && err.status === 409
    );
});

test('keeps order pendente when payment_check is unpaid, fails, throws, or mismatches amount', async () => {
    const repository = createMemoryOrderRepository();
    const client = createMockInfinitePayClient();

    const created = await createInfinitePayPilotCheckout(
        {
            clienteNome: 'Carlos Solda',
            clienteTelefone: '15998092548',
            enderecoEntrega: { cep: '18207185', freteEscolhido: 'PAC (Correios)' },
            itens: [{ produto_id: 102, quantidade: 1 }],
            metodoPagamento: 'pix',
        },
        { mode: 'mock', handle: 'piloto_mock', client, repository }
    );

    const orderNsu = created.order.codigo_pedido;
    const slug = created.slug!;

    // 1. paid: false -> stays pendente
    client.setScenario(orderNsu, 'pending');
    const pendingRes = await confirmInfinitePayPilotPayment(
        { orderNsu, transactionNsu: 'tx-1', slug },
        { handle: 'piloto_mock', client, repository }
    );
    assert.equal(pendingRes.paid, false);
    assert.equal(pendingRes.reason, 'not_paid');
    assert.equal(pendingRes.order.status_pagamento, 'pendente');

    // 2. amount_mismatch -> stays pendente
    client.setScenario(orderNsu, 'amount_mismatch');
    const mismatchRes = await confirmInfinitePayPilotPayment(
        { orderNsu, transactionNsu: 'tx-2', slug },
        { handle: 'piloto_mock', client, repository }
    );
    assert.equal(mismatchRes.paid, false);
    assert.equal(mismatchRes.reason, 'amount_mismatch');
    assert.equal(mismatchRes.order.status_pagamento, 'pendente');

    // 3. API throws -> stays pendente
    client.setScenario(orderNsu, 'api_error');
    await assert.rejects(
        () =>
            confirmInfinitePayPilotPayment(
                { orderNsu, transactionNsu: 'tx-3', slug },
                { handle: 'piloto_mock', client, repository }
            ),
        (err: unknown) => err instanceof PilotCheckoutError && err.status === 502
    );

    const persisted = await repository.findOrderByNsu(orderNsu);
    assert.equal(persisted?.status_pagamento, 'pendente');
    assert.equal(persisted?.payment_confirmation, null);
});

test('marks order pago ONLY after payment_check confirms pix or credit_card, and enforces idempotency', async () => {
    const repository = createMemoryOrderRepository();
    const client = createMockInfinitePayClient();

    // Pix confirmation (base sempre R$ 89,90 + R$ 23,90 = R$ 113,80)
    const pixOrder = await createInfinitePayPilotCheckout(
        {
            clienteNome: 'Ana Pix',
            clienteTelefone: '15998092548',
            enderecoEntrega: { cep: '18207185', freteEscolhido: 'PAC (Correios)' },
            itens: [{ produto_id: 101, quantidade: 1 }],
            metodoPagamento: 'pix',
        },
        { mode: 'mock', handle: 'piloto_mock', client, repository }
    );
    assert.equal(pixOrder.order.total, 113.8);
    assert.equal(pixOrder.order.total_cents, 11380);

    client.setScenario(pixOrder.order.codigo_pedido, 'paid_pix');
    const confirmedPix = await confirmInfinitePayPilotPayment(
        {
            orderNsu: pixOrder.order.codigo_pedido,
            transactionNsu: 'uuid-pix-001',
            slug: pixOrder.slug!,
            receiptUrl: 'https://comprovante.infinitepay.io/pix-001',
        },
        { handle: 'piloto_mock', client, repository }
    );

    assert.equal(confirmedPix.paid, true);
    assert.equal(confirmedPix.alreadyPaid, false);
    assert.equal(confirmedPix.reason, 'confirmed');
    assert.equal(confirmedPix.paymentCheck?.capture_method, 'pix');
    assert.equal(confirmedPix.paymentCheck?.amount, 11380);
    assert.equal(confirmedPix.paymentCheck?.paid_amount, 11380);
    assert.equal(confirmedPix.order.status_pagamento, 'pago');
    assert.equal(confirmedPix.order.payment_confirmation?.capture_method, 'pix');
    assert.equal(confirmedPix.order.payment_confirmation?.installments, 1);

    // Idempotent repeat with same transaction_nsu
    const repeat = await confirmInfinitePayPilotPayment(
        {
            orderNsu: pixOrder.order.codigo_pedido,
            transactionNsu: 'uuid-pix-001',
            slug: pixOrder.slug!,
        },
        { handle: 'piloto_mock', client, repository }
    );
    assert.equal(repeat.paid, true);
    assert.equal(repeat.alreadyPaid, true);
    assert.equal(repeat.reason, 'already_paid');

    // Different transaction_nsu on already paid order -> 409
    await assert.rejects(
        () =>
            confirmInfinitePayPilotPayment(
                {
                    orderNsu: pixOrder.order.codigo_pedido,
                    transactionNsu: 'uuid-pix-other',
                    slug: pixOrder.slug!,
                },
                { handle: 'piloto_mock', client, repository }
            ),
        (err: unknown) => err instanceof PilotCheckoutError && err.status === 409
    );

    // Credit card with installments and paid_amount >= amount (surcharge)
    const cardOrder = await createInfinitePayPilotCheckout(
        {
            clienteNome: 'Bruno Cartão',
            clienteTelefone: '15998092548',
            enderecoEntrega: { cep: '18207185', freteEscolhido: 'SEDEX (Correios)' },
            itens: [{ produto_id: 101, quantidade: 1 }],
            metodoPagamento: 'cartao_credito',
        },
        { mode: 'mock', handle: 'piloto_mock', client, repository }
    );
    assert.equal(cardOrder.order.total, 117.8);
    assert.equal(cardOrder.order.total_cents, 11780);
    client.setScenario(cardOrder.order.codigo_pedido, 'paid_credit_card');
    const confirmedCard = await confirmInfinitePayPilotPayment(
        {
            orderNsu: cardOrder.order.codigo_pedido,
            transactionNsu: 'uuid-card-002',
            slug: cardOrder.slug!,
        },
        { handle: 'piloto_mock', client, repository }
    );
    assert.equal(confirmedCard.paid, true);
    assert.equal(confirmedCard.order.status_pagamento, 'pago');
    assert.equal(confirmedCard.order.payment_confirmation?.capture_method, 'credit_card');
    assert.equal(confirmedCard.order.payment_confirmation?.installments, 3);
    assert.equal(confirmedCard.paymentCheck?.amount, 11780);
    assert.equal(confirmedCard.paymentCheck?.paid_amount, 11880);
    assert.ok(
        (confirmedCard.order.payment_confirmation?.paid_amount_cents ?? 0) >
            confirmedCard.order.total_cents
    );
});

test('supports Pix-only discount via options.discounts.pix while preventing credit card underpayment and legacy Pix->Card mismatch', async () => {
    const repository = createMemoryOrderRepository();
    const client = createMockInfinitePayClient();

    // 1. Pix com 5% via options.discounts.pix: items continuam em R$ 113,80 (11380 centavos)
    const fixedNow = 1_765_000_000_000;
    const pixDiscountOrder = await createInfinitePayPilotCheckout(
        {
            clienteNome: 'Lucas Desconto Pix',
            clienteTelefone: '15998092548',
            enderecoEntrega: { cep: '18207185', freteEscolhido: 'PAC (Correios)' },
            itens: [{ produto_id: 101, quantidade: 1 }],
            pixDiscountPercent: 5,
        },
        {
            mode: 'mock',
            handle: 'piloto_mock',
            apiKeyConfigured: true,
            client,
            repository,
            now: () => fixedNow,
        }
    );
    assert.equal(pixDiscountOrder.order.total_cents, 11380);
    assert.equal(pixDiscountOrder.order.base_card_total_cents, 11380);
    assert.equal(pixDiscountOrder.infinitePayPayload.items[0].price, 8990);
    assert.deepEqual(pixDiscountOrder.infinitePayPayload.options, {
        single_payment: true,
        valid_until: new Date(fixedNow + 30 * 60_000).toISOString(),
        payment_methods_enabled: ['credit_card', 'pix'],
        discounts: { pix: 5 },
    });

    client.setScenario(pixDiscountOrder.order.codigo_pedido, 'paid_pix');
    const confirmedPixDiscount = await confirmInfinitePayPilotPayment(
        {
            orderNsu: pixDiscountOrder.order.codigo_pedido,
            transactionNsu: 'tx-pix-5pct',
            slug: pixDiscountOrder.slug!,
        },
        { handle: 'piloto_mock', client, repository }
    );
    assert.equal(confirmedPixDiscount.paid, true);
    assert.equal(confirmedPixDiscount.order.status_pagamento, 'pago');
    assert.equal(confirmedPixDiscount.paymentCheck?.capture_method, 'pix');
    assert.equal(confirmedPixDiscount.paymentCheck?.paid_amount, 10811);

    // 2. Cartão que pagou menos que a base de cartão é rejeitado mesmo com desconto Pix configurado
    const cardBlockedOrder = await createInfinitePayPilotCheckout(
        {
            clienteNome: 'Cartão Abaixo Base',
            clienteTelefone: '15998092548',
            enderecoEntrega: { cep: '18207185', freteEscolhido: 'PAC (Correios)' },
            itens: [{ produto_id: 101, quantidade: 1 }],
            pixDiscountPercent: 5,
        },
        { mode: 'mock', handle: 'piloto_mock', apiKeyConfigured: true, client, repository }
    );
    client.setScenario(cardBlockedOrder.order.codigo_pedido, 'card_underpaid');
    const cardUnderpaidRes = await confirmInfinitePayPilotPayment(
        {
            orderNsu: cardBlockedOrder.order.codigo_pedido,
            transactionNsu: 'tx-card-underpaid',
            slug: cardBlockedOrder.slug!,
        },
        { handle: 'piloto_mock', client, repository }
    );
    assert.equal(cardUnderpaidRes.paid, false);
    assert.equal(cardUnderpaidRes.reason, 'amount_mismatch');
    assert.equal(cardUnderpaidRes.order.status_pagamento, 'pendente');

    // 3. Em modo live sem API Key, desconto via options falha fechado (400)
    await assert.rejects(
        () =>
            createInfinitePayPilotCheckout(
                {
                    clienteNome: 'Live Sem Chave',
                    clienteTelefone: '15998092548',
                    enderecoEntrega: { cep: '18207185', freteEscolhido: 'PAC (Correios)' },
                    itens: [{ produto_id: 101, quantidade: 1 }],
                    pixDiscountPercent: 5,
                },
                { mode: 'live', handle: 'loja_teste_handle', apiKeyConfigured: false, client, repository }
            ),
        (err: unknown) => err instanceof PilotCheckoutError && err.status === 400
    );

    // 4. Pedido legado salvo com metodo_pagamento='pix' sem base_card_total_cents recusa credit_card
    const legacyRepo = createMemoryOrderRepository([
        {
            codigo_pedido: 'GS-PILOT-LEGACY-PIX-1',
            created_at: '2026-12-09T18:00:00.000Z',
            updated_at: '2026-12-09T18:00:00.000Z',
            mode: 'mock',
            cliente_nome: 'Legado Pix',
            cliente_email: null,
            cliente_telefone: '15998092548',
            endereco_entrega: {
                cep: '18207185',
                freteEscolhido: 'PAC (Correios)',
                prazoDias: 5,
            },
            itens: [
                {
                    produto_id: 101,
                    nome: 'Boné',
                    quantidade: 1,
                    preco_unitario: 84.9,
                    total_item: 84.9,
                },
            ],
            subtotal: 84.9,
            desconto: 0,
            frete: 23.9,
            total: 108.8,
            total_cents: 10880,
            metodo_pagamento: 'pix',
            status_pagamento: 'pendente',
            checkout_url: 'https://checkout.infinitepay.io/mock/x',
            infinitepay_slug: 'mock-slug-legacy',
            payment_confirmation: null,
        },
    ]);
    client.seedLink({
        orderNsu: 'GS-PILOT-LEGACY-PIX-1',
        slug: 'mock-slug-legacy',
        url: 'https://checkout.infinitepay.io/mock/x',
        amountCents: 10880,
        handle: 'piloto_mock',
    });
    client.setScenario('GS-PILOT-LEGACY-PIX-1', 'paid_credit_card');
    const legacyMismatch = await confirmInfinitePayPilotPayment(
        {
            orderNsu: 'GS-PILOT-LEGACY-PIX-1',
            transactionNsu: 'tx-legacy-card',
            slug: 'mock-slug-legacy',
        },
        { handle: 'piloto_mock', client, repository: legacyRepo }
    );
    assert.equal(legacyMismatch.paid, false);
    assert.equal(legacyMismatch.reason, 'payment_method_mismatch');
    assert.equal(legacyMismatch.order.status_pagamento, 'pendente');
});

test('blocks payment confirmation on cancelled orders', async () => {
    const repository = createMemoryOrderRepository([
        {
            codigo_pedido: 'GS-PILOT-CANCELLED-1',
            created_at: '2026-12-09T18:00:00.000Z',
            updated_at: '2026-12-09T18:00:00.000Z',
            mode: 'mock',
            cliente_nome: 'Cancelado',
            cliente_email: null,
            cliente_telefone: '15998092548',
            endereco_entrega: {
                cep: '18207185',
                freteEscolhido: 'PAC (Correios)',
                prazoDias: 5,
            },
            itens: [
                {
                    produto_id: 101,
                    nome: 'Boné',
                    quantidade: 1,
                    preco_unitario: 84.9,
                    total_item: 84.9,
                },
            ],
            subtotal: 84.9,
            desconto: 0,
            frete: 23.9,
            total: 108.8,
            total_cents: 10880,
            metodo_pagamento: 'pix',
            status_pagamento: 'cancelado',
            checkout_url: 'https://checkout.infinitepay.io/mock/x',
            infinitepay_slug: 'mock-slug',
            payment_confirmation: null,
        },
    ]);
    const client = createMockInfinitePayClient();

    await assert.rejects(
        () =>
            confirmInfinitePayPilotPayment(
                {
                    orderNsu: 'GS-PILOT-CANCELLED-1',
                    transactionNsu: 'tx-cancel',
                    slug: 'mock-slug',
                },
                { handle: 'piloto_mock', client, repository }
            ),
        (err: unknown) => err instanceof PilotCheckoutError && err.status === 409
    );
});

test('HTTP InfinitePay client sends exact endpoints, strips $ from handle, forwards optional X-Api-Key, and validates responses', async () => {
    const calls: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];

    const mockFetch: typeof fetch = async (input, init) => {
        const url = String(input);
        const headers = (init?.headers as Record<string, string>) ?? {};
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        calls.push({ url, headers, body });

        if (url.endsWith('/links')) {
            return new Response(
                JSON.stringify({
                    url: 'https://checkout.infinitepay.io/loja_teste_handle/abc123',
                    slug: 'abc123',
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
        }

        if (url.endsWith('/payment_check')) {
            return new Response(
                JSON.stringify({
                    success: true,
                    paid: true,
                    amount: 10880,
                    paid_amount: 10880,
                    installments: 1,
                    capture_method: 'pix',
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
        }

        return new Response('Not Found', { status: 404 });
    };

    const client = createHttpInfinitePayClient({
        handle: '$loja_teste_handle',
        apiKey: 'inchk_test_key',
        fetchFn: mockFetch,
    });

    const link = await client.createCheckoutLink({
        items: [{ quantity: 1, price: 10880, description: 'Boné + Frete' }],
        order_nsu: 'GS-PILOT-HTTP-1',
        redirect_url: 'http://localhost:3000/piloto-infinitepay',
    });

    assert.equal(link.url, 'https://checkout.infinitepay.io/loja_teste_handle/abc123');
    assert.equal(link.slug, 'abc123');

    const check = await client.checkPayment({
        order_nsu: 'GS-PILOT-HTTP-1',
        transaction_nsu: 'tx-http-1',
        slug: 'abc123',
    });

    assert.equal(check.paid, true);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, 'https://api.checkout.infinitepay.io/links');
    assert.equal(calls[0].body.handle, 'loja_teste_handle');
    assert.equal(calls[0].headers['X-Api-Key'], 'inchk_test_key');
    assert.equal(calls[1].url, 'https://api.checkout.infinitepay.io/payment_check');
    assert.equal(calls[1].body.handle, 'loja_teste_handle');
    assert.equal(calls[1].body.slug, 'abc123');

    // Rejects non-HTTPS checkout links and HTTP errors
    const badClient = createHttpInfinitePayClient({
        handle: 'loja_teste_handle',
        fetchFn: async () =>
            new Response(JSON.stringify({ url: 'http://insecure.example.com/pay' }), {
                status: 200,
            }),
    });
    await assert.rejects(
        () =>
            badClient.createCheckoutLink({
                items: [{ quantity: 1, price: 1000, description: 'Teste' }],
                order_nsu: 'GS-PILOT-BAD-URL',
            }),
        (err: unknown) => err instanceof PilotCheckoutError && err.status === 502
    );

    // Works with apiKey alone (no handle) and forwards X-Api-Key + options
    const apiKeyOnlyCalls: Array<{ headers: Record<string, string>; body: Record<string, unknown> }> = [];
    const apiKeyOnlyClient = createHttpInfinitePayClient({
        apiKey: 'inchk_only_key',
        fetchFn: async (_input, init) => {
            apiKeyOnlyCalls.push({
                headers: (init?.headers as Record<string, string>) ?? {},
                body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
            });
            return new Response(
                JSON.stringify({ url: 'https://checkout.infinitepay.io/loja/key-only', slug: 'key-only' }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
        },
    });
    const apiKeyOnlyLink = await apiKeyOnlyClient.createCheckoutLink({
        items: [{ quantity: 1, price: 11380, description: 'Boné + PAC' }],
        order_nsu: 'GS-PILOT-KEY-ONLY',
        options: {
            single_payment: true,
            valid_until: '2026-12-09T20:00:00.000Z',
            payment_methods_enabled: ['credit_card', 'pix'],
            discounts: { pix: 4.39 },
        },
    });
    assert.equal(apiKeyOnlyLink.url, 'https://checkout.infinitepay.io/loja/key-only');
    assert.equal(apiKeyOnlyCalls[0].headers['X-Api-Key'], 'inchk_only_key');
    assert.equal(apiKeyOnlyCalls[0].body.handle, undefined);
    assert.deepEqual(apiKeyOnlyCalls[0].body.options, {
        single_payment: true,
        valid_until: '2026-12-09T20:00:00.000Z',
        payment_methods_enabled: ['credit_card', 'pix'],
        discounts: { pix: 4.39 },
    });
});

test('local file order repository persists pending -> paid transitions across reloads', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ip-pilot-store-'));
    const storeFile = path.join(tmpDir, 'orders.json');

    try {
        const repoA = createLocalFileOrderRepository(storeFile);
        const client = createMockInfinitePayClient();

        const created = await createInfinitePayPilotCheckout(
            {
                clienteNome: 'Persistência Local',
                clienteTelefone: '15998092548',
                enderecoEntrega: { cep: '18207185', freteEscolhido: 'PAC (Correios)' },
                itens: [{ produto_id: 101, quantidade: 1 }],
                metodoPagamento: 'pix',
            },
            { mode: 'mock', handle: 'piloto_mock', client, repository: repoA }
        );

        const repoB = createLocalFileOrderRepository(storeFile);
        const loadedBefore = await repoB.findOrderByNsu(created.order.codigo_pedido);
        assert.equal(loadedBefore?.status_pagamento, 'pendente');

        client.setScenario(created.order.codigo_pedido, 'paid_pix');
        await confirmInfinitePayPilotPayment(
            {
                orderNsu: created.order.codigo_pedido,
                transactionNsu: 'tx-persist-1',
                slug: created.slug!,
            },
            { handle: 'piloto_mock', client, repository: repoB }
        );

        const repoC = createLocalFileOrderRepository(storeFile);
        const loadedAfter = await repoC.findOrderByNsu(created.order.codigo_pedido);
        assert.equal(loadedAfter?.status_pagamento, 'pago');
        assert.equal(loadedAfter?.payment_confirmation?.transaction_nsu, 'tx-persist-1');
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('production isolation guard and WhatsApp checkout preservation', () => {
    assert.equal(sanitizeInfinitePayHandle('$loja_teste_handle'), 'loja_teste_handle');
    assert.equal(sanitizeInfinitePayHandle('bad handle!'), null);

    // Disabled unconditionally in production
    assert.equal(
        resolveInfinitePayPilotConfig({
            NODE_ENV: 'production',
            INFINITEPAY_PILOT_ENABLED: 'true',
        }).enabled,
        false
    );

    // Localhost check blocks production hostnames
    assert.equal(isLocalPilotHost('localhost:3000'), true);
    assert.equal(isLocalPilotHost('127.0.0.1:3000'), true);
    assert.equal(isLocalPilotHost('[::1]:3000'), true);
    assert.equal(isLocalPilotHost('gringastylebr.com.br'), false);
    assert.equal(isLocalPilotHost('www.gringastylebr.com.br'), false);

    // Fluxo legado do WhatsApp e infraestrutura publicada preservados
    const untouchedDiff = execFileSync(
        'git',
        [
            'diff',
            '--name-only',
            'main',
            '--',
            'app/actions/checkout.ts',
            'wrangler.jsonc',
        ],
        { cwd: ROOT, encoding: 'utf8' }
    ).trim();
    assert.equal(untouchedDiff, '');

    const cartSource = fs.readFileSync(path.join(ROOT, 'app/carrinho/page.tsx'), 'utf8');
    assert.match(cartSource, /FINALIZAR PEDIDO NO ZAP/);
    assert.match(cartSource, /createOrderRecord/);

    // .env.example never stores a real InfinitePay API key
    const envExample = fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8');
    assert.doesNotMatch(envExample, /^\s*INFINITEPAY_API_KEY=\S+/m);
});

test('preserves exact catalog Pix price (R$ 108,80) and Card base (R$ 113,80) with fixed shipping (R$ 23,90)', async () => {
    const repository = createMemoryOrderRepository();
    const client = createMockInfinitePayClient();
    const fixedNow = 1_765_000_000_000;
    const expectedValidUntil = new Date(fixedNow + 30 * 60_000).toISOString();

    // Resultados empíricos confirmados no checkout real da InfinitePay (truncamento de centavos):
    // 4,39% de R$ 113,80 (11380) -> -R$ 4,99 (499) -> R$ 108,81 (10881)
    // 4,40% de R$ 113,80 (11380) -> -R$ 5,00 (500) -> R$ 108,80 (10880)
    assert.equal(computeInfinitePayDiscountCents(11380, 4.39), 499);
    assert.equal(computeInfinitePayDiscountedTotalCents(11380, 4.39), 10881);
    assert.equal(computeInfinitePayDiscountCents(11380, 4.4), 500);
    assert.equal(computeInfinitePayDiscountedTotalCents(11380, 4.4), 10880);
    assert.equal(deriveCatalogPixDiscountPercent(11380, 10880), 4.4);

    // 1. Pedido para conferir Pix preservado (Boné R$ 84,90 Pix / R$ 89,90 Cartão + PAC R$ 23,90)
    const pixOrder = await createInfinitePayPilotCheckout(
        {
            clienteNome: 'Pedro Pix Exato',
            clienteTelefone: '15998092548',
            enderecoEntrega: { cep: '01001-000', freteEscolhido: 'PAC (Correios)' },
            itens: [{ produto_id: 101, quantidade: 1 }],
            preserveCatalogPixPrice: true,
        },
        {
            mode: 'mock',
            handle: 'piloto_mock',
            apiKeyConfigured: true,
            client,
            repository,
            now: () => fixedNow,
        }
    );

    assert.equal(pixOrder.order.subtotal, 89.9);
    assert.equal(pixOrder.order.pix_subtotal, 84.9);
    assert.equal(pixOrder.order.frete, 23.9);
    assert.equal(pixOrder.order.total, 113.8);
    assert.equal(pixOrder.order.total_cents, 11380);
    assert.equal(pixOrder.order.base_card_total_cents, 11380);
    assert.equal(pixOrder.order.expected_pix_total_cents, 10880);
    assert.equal(pixOrder.order.single_payment, true);
    assert.equal(pixOrder.order.valid_until, expectedValidUntil);
    assert.equal(pixOrder.infinitePayPayload.options?.single_payment, true);
    assert.equal(pixOrder.infinitePayPayload.options?.valid_until, expectedValidUntil);
    assert.equal(pixOrder.infinitePayPayload.options?.discounts?.pix, 4.4);
    assert.equal(
        pixOrder.infinitePayPayload.items.reduce((acc, item) => acc + item.quantity * item.price, 0),
        11380
    );

    // Desconto ingênuo de 5% sobre o total (R$ 108,11 = 10811 centavos) NÃO pode quitar o pedido
    const naive5PctClient = {
        ...client,
        async checkPayment() {
            return {
                success: true,
                paid: true,
                amount: 11380,
                paid_amount: 10811,
                installments: 1,
                capture_method: 'pix',
            };
        },
    };
    const overDiscounted = await confirmInfinitePayPilotPayment(
        {
            orderNsu: pixOrder.order.codigo_pedido,
            transactionNsu: 'tx-pix-10811',
            slug: pixOrder.slug!,
        },
        { handle: 'piloto_mock', client: naive5PctClient, repository }
    );
    assert.equal(overDiscounted.paid, false);
    assert.equal(overDiscounted.reason, 'amount_mismatch');
    assert.equal(overDiscounted.order.status_pagamento, 'pendente');

    // Pix no valor exato preservado (R$ 108,80 = 10880 centavos) confirma como pago
    client.setScenario(pixOrder.order.codigo_pedido, 'paid_pix');
    const confirmedPix = await confirmInfinitePayPilotPayment(
        {
            orderNsu: pixOrder.order.codigo_pedido,
            transactionNsu: 'tx-pix-10880',
            slug: pixOrder.slug!,
        },
        { handle: 'piloto_mock', client, repository }
    );
    assert.equal(confirmedPix.paid, true);
    assert.equal(confirmedPix.order.status_pagamento, 'pago');
    assert.equal(confirmedPix.paymentCheck?.capture_method, 'pix');
    assert.equal(confirmedPix.paymentCheck?.amount, 11380);
    assert.equal(confirmedPix.paymentCheck?.paid_amount, 10880);
    assert.equal(confirmedPix.order.payment_confirmation?.paid_amount_cents, 10880);

    // 2. Pedido equivalente no Cartão (mesmo Boné, CEP 01001-000 e PAC R$ 23,90)
    const cardOrder = await createInfinitePayPilotCheckout(
        {
            clienteNome: 'Pedro Cartão Exato',
            clienteTelefone: '15998092548',
            enderecoEntrega: { cep: '01001-000', freteEscolhido: 'PAC (Correios)' },
            itens: [{ produto_id: 101, quantidade: 1 }],
            preserveCatalogPixPrice: true,
        },
        { mode: 'mock', handle: 'piloto_mock', apiKeyConfigured: true, client, repository }
    );
    assert.equal(cardOrder.order.frete, 23.9);
    assert.equal(cardOrder.order.total, 113.8);
    assert.equal(cardOrder.order.total_cents, 11380);
    assert.equal(cardOrder.order.base_card_total_cents, 11380);

    // Cartão pagando R$ 108,80 (preço de Pix) é recusado
    const cardPayingPixPriceClient = {
        ...client,
        async checkPayment() {
            return {
                success: true,
                paid: true,
                amount: 11380,
                paid_amount: 10880,
                installments: 1,
                capture_method: 'credit_card',
            };
        },
    };
    const rejectedCardAtPixPrice = await confirmInfinitePayPilotPayment(
        {
            orderNsu: cardOrder.order.codigo_pedido,
            transactionNsu: 'tx-card-10880',
            slug: cardOrder.slug!,
        },
        { handle: 'piloto_mock', client: cardPayingPixPriceClient, repository }
    );
    assert.equal(rejectedCardAtPixPrice.paid, false);
    assert.equal(rejectedCardAtPixPrice.reason, 'amount_mismatch');
    assert.equal(rejectedCardAtPixPrice.order.status_pagamento, 'pendente');

    // Cartão na base correta (R$ 113,80 + eventual acréscimo de parcelamento) confirma como pago
    client.setScenario(cardOrder.order.codigo_pedido, 'paid_credit_card');
    const confirmedCard = await confirmInfinitePayPilotPayment(
        {
            orderNsu: cardOrder.order.codigo_pedido,
            transactionNsu: 'tx-card-11380',
            slug: cardOrder.slug!,
        },
        { handle: 'piloto_mock', client, repository }
    );
    assert.equal(confirmedCard.paid, true);
    assert.equal(confirmedCard.order.status_pagamento, 'pago');
    assert.equal(confirmedCard.paymentCheck?.capture_method, 'credit_card');
    assert.equal(confirmedCard.paymentCheck?.amount, 11380);
    assert.equal(confirmedCard.paymentCheck?.paid_amount, 11480);
    assert.equal(confirmedCard.paymentCheck?.installments, 3);
});

test('supports manual 4.39%/4.40% override and calculates dynamic per-cart percentages while failing closed when exact Pix is unreachable', async () => {
    const repository = createMemoryOrderRepository();
    const client = createMockInfinitePayClient();
    const fixedNow = 1_765_000_000_000;
    const expectedValidUntil = new Date(fixedNow + 30 * 60_000).toISOString();

    // 1. Mock client reproduz exatamente o truncamento real: 4,39% -> 10881 e 4,40% -> 10880
    const order439 = await createInfinitePayPilotCheckout(
        {
            clienteNome: 'Pedro Teste 4.39',
            clienteTelefone: '15998092548',
            enderecoEntrega: { cep: '01001-000', freteEscolhido: 'PAC (Correios)' },
            itens: [{ produto_id: 101, quantidade: 1 }],
            preserveCatalogPixPrice: false,
            pixDiscountPercent: 4.39,
        },
        {
            mode: 'mock',
            handle: 'piloto_mock',
            apiKeyConfigured: true,
            client,
            repository,
            now: () => fixedNow,
        }
    );
    client.setScenario(order439.order.codigo_pedido, 'paid_pix');
    const check439 = await confirmInfinitePayPilotPayment(
        {
            orderNsu: order439.order.codigo_pedido,
            transactionNsu: 'tx-439-pix',
            slug: order439.slug!,
        },
        { handle: 'piloto_mock', client, repository }
    );
    assert.equal(check439.paymentCheck?.paid_amount, 10881);

    const orderResult = await createInfinitePayPilotCheckout(
        {
            clienteNome: 'Pedro Teste 4.40',
            clienteTelefone: '15998092548',
            enderecoEntrega: { cep: '01001-000', freteEscolhido: 'PAC (Correios)' },
            itens: [{ produto_id: 101, quantidade: 1 }],
            preserveCatalogPixPrice: false,
            pixDiscountPercent: 4.4,
        },
        {
            mode: 'mock',
            handle: 'piloto_mock',
            apiKeyConfigured: true,
            client,
            repository,
            now: () => fixedNow + 1,
        }
    );

    assert.equal(orderResult.order.frete, 23.9);
    assert.equal(orderResult.order.total, 113.8);
    assert.equal(orderResult.order.total_cents, 11380);
    assert.deepEqual(orderResult.infinitePayPayload.options, {
        single_payment: true,
        valid_until: new Date(fixedNow + 1 + 30 * 60_000).toISOString(),
        payment_methods_enabled: ['credit_card', 'pix'],
        discounts: { pix: 4.4 },
    });

    client.setScenario(orderResult.order.codigo_pedido, 'paid_pix');
    const pixOk = await confirmInfinitePayPilotPayment(
        {
            orderNsu: orderResult.order.codigo_pedido,
            transactionNsu: 'tx-440-pix',
            slug: orderResult.slug!,
        },
        { handle: 'piloto_mock', client, repository }
    );
    assert.equal(pixOk.paid, true);
    assert.equal(pixOk.order.status_pagamento, 'pago');
    assert.equal(pixOk.paymentCheck?.paid_amount, 10880);
    assert.equal(pixOk.order.payment_confirmation?.paid_amount_cents, 10880);

    // 2. Outro carrinho (Camiseta #103 R$ 119,90 / Pix R$ 110,00 + PAC R$ 23,90):
    // Não fixa 4,40%: calcula 6,89% dinamicamente para fechar exatamente em R$ 133,90 (13390)
    assert.equal(deriveCatalogPixDiscountPercent(14380, 13390), 6.89);
    assert.equal(computeInfinitePayDiscountedTotalCents(14380, 6.89), 13390);
    const shirtOrder = await createInfinitePayPilotCheckout(
        {
            clienteNome: 'Pedro Camiseta Dinâmica',
            clienteTelefone: '15998092548',
            enderecoEntrega: { cep: '01001-000', freteEscolhido: 'PAC (Correios)' },
            itens: [
                {
                    produto_id: 103,
                    quantidade: 1,
                    variante: { tipo: 'Tamanho', opcao: 'M' },
                },
            ],
            preserveCatalogPixPrice: true,
        },
        {
            mode: 'mock',
            handle: 'piloto_mock',
            apiKeyConfigured: true,
            client,
            repository,
            now: () => fixedNow + 2,
        }
    );
    assert.equal(shirtOrder.order.total_cents, 14380);
    assert.equal(shirtOrder.order.expected_pix_total_cents, 13390);
    assert.equal(shirtOrder.infinitePayPayload.options?.discounts?.pix, 6.89);
    client.setScenario(shirtOrder.order.codigo_pedido, 'paid_pix');
    const shirtPaid = await confirmInfinitePayPilotPayment(
        {
            orderNsu: shirtOrder.order.codigo_pedido,
            transactionNsu: 'tx-shirt-pix',
            slug: shirtOrder.slug!,
        },
        { handle: 'piloto_mock', client, repository }
    );
    assert.equal(shirtPaid.paid, true);
    assert.equal(shirtPaid.paymentCheck?.paid_amount, 13390);

    // 3. Carrinho onde nenhum percentual de 2 casas fecha o Pix exato (Luva #102 R$ 129,90 / Pix R$ 124,90 + PAC R$ 23,90):
    // 15380 -> 14880 (3,25% dá 14881; 3,26% dá 14879): falha fechado sem criar pedido nem gerar link
    assert.equal(computeInfinitePayDiscountedTotalCents(15380, 3.25), 14881);
    assert.equal(computeInfinitePayDiscountedTotalCents(15380, 3.26), 14879);
    assert.equal(deriveCatalogPixDiscountPercent(15380, 14880), null);

    const isolatedRepo = createMemoryOrderRepository();
    let linkCalls = 0;
    const spyClient = {
        ...client,
        async createCheckoutLink(...args: Parameters<typeof client.createCheckoutLink>) {
            linkCalls += 1;
            return client.createCheckoutLink(...args);
        },
    };
    await assert.rejects(
        () =>
            createInfinitePayPilotCheckout(
                {
                    clienteNome: 'Pedro Falha Fechada',
                    clienteTelefone: '15998092548',
                    enderecoEntrega: { cep: '01001-000', freteEscolhido: 'PAC (Correios)' },
                    itens: [{ produto_id: 102, quantidade: 1 }],
                    preserveCatalogPixPrice: true,
                },
                {
                    mode: 'mock',
                    handle: 'piloto_mock',
                    apiKeyConfigured: true,
                    client: spyClient,
                    repository: isolatedRepo,
                    now: () => fixedNow + 3,
                }
            ),
        (err: unknown) => err instanceof PilotCheckoutError && err.status === 422
    );
    assert.equal(linkCalls, 0);
    assert.equal((await isolatedRepo.listOrders()).length, 0);

    // 4. Cartão tentando pagar R$ 108,80 continua bloqueado
    const cardTestOrder = await createInfinitePayPilotCheckout(
        {
            clienteNome: 'Pedro Teste Cartão 4.40',
            clienteTelefone: '15998092548',
            enderecoEntrega: { cep: '01001-000', freteEscolhido: 'PAC (Correios)' },
            itens: [{ produto_id: 101, quantidade: 1 }],
            preserveCatalogPixPrice: false,
            pixDiscountPercent: 4.4,
        },
        {
            mode: 'mock',
            handle: 'piloto_mock',
            apiKeyConfigured: true,
            client,
            repository,
            now: () => fixedNow + 4,
        }
    );
    assert.equal(cardTestOrder.infinitePayPayload.options?.valid_until, new Date(fixedNow + 4 + 30 * 60_000).toISOString());
    assert.equal(expectedValidUntil.length > 0, true);
    const cardAt10880Client = {
        ...client,
        async checkPayment() {
            return {
                success: true,
                paid: true,
                amount: 11380,
                paid_amount: 10880,
                installments: 1,
                capture_method: 'credit_card',
            };
        },
    };
    const cardBlocked = await confirmInfinitePayPilotPayment(
        {
            orderNsu: cardTestOrder.order.codigo_pedido,
            transactionNsu: 'tx-440-card-blocked',
            slug: cardTestOrder.slug!,
        },
        { handle: 'piloto_mock', client: cardAt10880Client, repository }
    );
    assert.equal(cardBlocked.paid, false);
    assert.equal(cardBlocked.reason, 'amount_mismatch');
    assert.equal(cardBlocked.order.status_pagamento, 'pendente');
});

test('supports temporary pilot item "Teste Pix R$ 1,90" (200 cents base, 190 cents Pix, zero shipping, 5% Pix discount, strict check)', async () => {
    const repository = createMemoryOrderRepository();
    const client = createMockInfinitePayClient();
    const fixedNow = 1_765_000_000_000;
    const expectedValidUntil = new Date(fixedNow + 30 * 60_000).toISOString();

    const created = await createInfinitePayPilotCheckout(
        {
            clienteNome: 'Pedro Piloto 1,90',
            clienteTelefone: '15998092548',
            enderecoEntrega: {
                cep: '01001-000',
                freteEscolhido: PILOT_ZERO_SHIPPING_LABEL,
            },
            itens: [{ produto_id: PILOT_PIX_TEST_PRODUCT_ID, quantidade: 1 }],
            preserveCatalogPixPrice: true,
        },
        {
            mode: 'mock',
            handle: 'piloto_mock',
            apiKeyConfigured: true,
            client,
            repository,
            now: () => fixedNow,
        }
    );

    assert.equal(created.order.subtotal, 2);
    assert.equal(created.order.pix_subtotal, 1.9);
    assert.equal(created.order.frete, 0);
    assert.equal(created.order.total, 2);
    assert.equal(created.order.total_cents, 200);
    assert.equal(created.order.base_card_total_cents, 200);
    assert.equal(created.order.expected_pix_total_cents, 190);
    assert.equal(created.order.single_payment, true);
    assert.equal(created.order.valid_until, expectedValidUntil);
    assert.equal(created.order.status_pagamento, 'pendente');
    assert.deepEqual(created.infinitePayPayload.items, [
        {
            quantity: 1,
            price: 200,
            description: 'Teste Pix R$ 1,90',
        },
    ]);
    assert.deepEqual(created.infinitePayPayload.options, {
        single_payment: true,
        valid_until: expectedValidUntil,
        payment_methods_enabled: ['credit_card', 'pix'],
        discounts: { pix: 5 },
    });

    // Quantidade > 1, mistura com produto normal, ou frete grátis em produto normal são bloqueados
    await assert.rejects(
        () =>
            createInfinitePayPilotCheckout(
                {
                    clienteNome: 'Pedro',
                    clienteTelefone: '15998092548',
                    enderecoEntrega: { cep: '01001-000', freteEscolhido: PILOT_ZERO_SHIPPING_LABEL },
                    itens: [{ produto_id: PILOT_PIX_TEST_PRODUCT_ID, quantidade: 2 }],
                    preserveCatalogPixPrice: true,
                },
                { mode: 'mock', handle: 'piloto_mock', apiKeyConfigured: true, client, repository }
            ),
        (err: unknown) => err instanceof PilotCheckoutError && err.status === 400
    );

    await assert.rejects(
        () =>
            createInfinitePayPilotCheckout(
                {
                    clienteNome: 'Pedro',
                    clienteTelefone: '15998092548',
                    enderecoEntrega: { cep: '01001-000', freteEscolhido: PILOT_ZERO_SHIPPING_LABEL },
                    itens: [
                        { produto_id: PILOT_PIX_TEST_PRODUCT_ID, quantidade: 1 },
                        { produto_id: 101, quantidade: 1 },
                    ],
                    preserveCatalogPixPrice: true,
                },
                { mode: 'mock', handle: 'piloto_mock', apiKeyConfigured: true, client, repository }
            ),
        (err: unknown) => err instanceof PilotCheckoutError && err.status === 400
    );

    await assert.rejects(
        () =>
            createInfinitePayPilotCheckout(
                {
                    clienteNome: 'Pedro',
                    clienteTelefone: '15998092548',
                    enderecoEntrega: { cep: '01001-000', freteEscolhido: PILOT_ZERO_SHIPPING_LABEL },
                    itens: [{ produto_id: 101, quantidade: 1 }],
                    preserveCatalogPixPrice: true,
                },
                { mode: 'mock', handle: 'piloto_mock', apiKeyConfigured: true, client, repository }
            ),
        (err: unknown) => err instanceof PilotCheckoutError && err.status === 400
    );

    // Validação estrita mantida: 189 centavos no Pix e 190 no cartão continuam pendentes
    const underpaidPixClient = {
        ...client,
        async checkPayment() {
            return {
                success: true,
                paid: true,
                amount: 200,
                paid_amount: 189,
                installments: 1,
                capture_method: 'pix',
            };
        },
    };
    const underpaidPix = await confirmInfinitePayPilotPayment(
        {
            orderNsu: created.order.codigo_pedido,
            transactionNsu: 'tx-189',
            slug: created.slug!,
        },
        { handle: 'piloto_mock', client: underpaidPixClient, repository }
    );
    assert.equal(underpaidPix.paid, false);
    assert.equal(underpaidPix.reason, 'amount_mismatch');
    assert.equal(underpaidPix.order.status_pagamento, 'pendente');

    const cardAt190Client = {
        ...client,
        async checkPayment() {
            return {
                success: true,
                paid: true,
                amount: 200,
                paid_amount: 190,
                installments: 1,
                capture_method: 'credit_card',
            };
        },
    };
    const cardBlocked = await confirmInfinitePayPilotPayment(
        {
            orderNsu: created.order.codigo_pedido,
            transactionNsu: 'tx-card-190',
            slug: created.slug!,
        },
        { handle: 'piloto_mock', client: cardAt190Client, repository }
    );
    assert.equal(cardBlocked.paid, false);
    assert.equal(cardBlocked.reason, 'amount_mismatch');
    assert.equal(cardBlocked.order.status_pagamento, 'pendente');

    // Pix legítimo em 190 centavos (amount: 200, paid_amount: 190) confirma como pago
    client.setScenario(created.order.codigo_pedido, 'paid_pix');
    const confirmed = await confirmInfinitePayPilotPayment(
        {
            orderNsu: created.order.codigo_pedido,
            transactionNsu: 'tx-pix-190',
            slug: created.slug!,
        },
        { handle: 'piloto_mock', client, repository }
    );
    assert.equal(confirmed.paid, true);
    assert.equal(confirmed.order.status_pagamento, 'pago');
    assert.equal(confirmed.paymentCheck?.capture_method, 'pix');
    assert.equal(confirmed.paymentCheck?.amount, 200);
    assert.equal(confirmed.paymentCheck?.paid_amount, 190);
    assert.equal(confirmed.order.payment_confirmation?.amount_cents, 200);
    assert.equal(confirmed.order.payment_confirmation?.paid_amount_cents, 190);
});
