import {
    aggregateCartItems,
    getUnitPriceWithCampaign,
    normalizePaymentMethod,
    roundCurrency,
    type CheckoutItem,
} from '../checkout-pricing.ts';
import {
    PILOT_CATALOG_PRODUCTS,
    resolveKnownPilotShipping,
    type ResolvedPilotShipping,
} from './pilot-store.ts';
import {
    computeInfinitePayDiscountCents,
    computeInfinitePayDiscountedTotalCents,
    deriveCatalogPixDiscountPercent,
} from './pricing.ts';
import {
    PilotCheckoutError,
    type InfinitePayAddress,
    type InfinitePayClient,
    type InfinitePayCreateLinkRequest,
    type InfinitePayCustomer,
    type InfinitePayLineItem,
    type InfinitePayPaymentCheckResponse,
    type PilotCatalogProduct,
    type PilotMode,
    type PilotOrderItem,
    type PilotOrderRecord,
    type PilotOrderRepository,
    type PilotPaymentConfirmation,
} from './types.ts';

export interface CreatePilotCheckoutInput {
    clienteNome: string;
    clienteTelefone: string;
    clienteEmail?: string | null;
    enderecoEntrega: {
        cep: string;
        freteEscolhido: string;
        rua?: string;
        numero?: string;
        complemento?: string;
        bairro?: string;
        cidade?: string;
        estado?: string;
    };
    itens: unknown;
    metodoPagamento?: string;
    pixDiscountPercent?: number | null;
    preserveCatalogPixPrice?: boolean;
    singlePayment?: boolean;
    validUntilMinutes?: number;
    freteEsperado?: number | null;
    redirectUrl?: string | null;
}

export const DEFAULT_PILOT_LINK_TTL_MINUTES = 30;

export interface CreatePilotCheckoutDeps {
    mode: PilotMode;
    handle: string | null;
    apiKeyConfigured?: boolean;
    client: InfinitePayClient;
    repository: PilotOrderRepository;
    getProductsByIds?: (ids: number[]) => Promise<PilotCatalogProduct[]> | PilotCatalogProduct[];
    resolveShipping?: (params: {
        cep: string;
        freteEscolhido: string;
        items: CheckoutItem[];
        products: PilotCatalogProduct[];
    }) => Promise<ResolvedPilotShipping> | ResolvedPilotShipping;
    now?: () => number;
}

export interface CreatePilotCheckoutResult {
    order: PilotOrderRecord;
    checkoutUrl: string;
    slug: string | null;
    infinitePayPayload: InfinitePayCreateLinkRequest;
    mode: PilotMode;
}

export interface ConfirmPilotPaymentInput {
    orderNsu: string;
    transactionNsu: string;
    slug: string;
    receiptUrl?: string | null;
}

export interface ConfirmPilotPaymentDeps {
    handle: string | null;
    client: InfinitePayClient;
    repository: PilotOrderRepository;
    now?: () => number;
}

export interface ConfirmPilotPaymentResult {
    paid: boolean;
    alreadyPaid: boolean;
    reason: 'confirmed' | 'already_paid' | 'not_paid' | 'amount_mismatch' | 'payment_method_mismatch';
    order: PilotOrderRecord;
    paymentCheck: InfinitePayPaymentCheckResponse | null;
}

export function toCents(amountReais: number): number {
    if (!Number.isFinite(amountReais)) {
        throw new PilotCheckoutError('Valor monetário inválido.', 400);
    }
    return Math.round(amountReais * 100);
}

export {
    computeInfinitePayDiscountCents,
    computeInfinitePayDiscountedTotalCents,
    deriveCatalogPixDiscountPercent,
};

export function generatePilotOrderNsu(nowMs = Date.now()): string {
    const suffix = Math.random().toString(36).substring(2, 7).toUpperCase();
    return `GS-PILOT-${nowMs.toString(36).toUpperCase()}-${suffix}`;
}

function defaultGetProductsByIds(ids: number[]): PilotCatalogProduct[] {
    const idSet = new Set(ids);
    return PILOT_CATALOG_PRODUCTS.filter((product) => idSet.has(product.id));
}

function sanitizeOptionalText(value: string | null | undefined, maxLen = 150): string | undefined {
    if (typeof value !== 'string') return undefined;
    const trimmed = value.trim().slice(0, maxLen);
    return trimmed || undefined;
}

function sanitizePhoneE164(raw: string): string | undefined {
    const digits = raw.replace(/\D/g, '');
    if (digits.length < 10 || digits.length > 13) return undefined;
    return digits.startsWith('55') ? `+${digits}` : `+55${digits}`;
}

function sanitizeReceiptUrl(raw: string | null | undefined): string | null {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
            return parsed.toString();
        }
    } catch {
        return null;
    }
    return null;
}

export async function createInfinitePayPilotCheckout(
    input: CreatePilotCheckoutInput,
    deps: CreatePilotCheckoutDeps
): Promise<CreatePilotCheckoutResult> {
    const nomeCliente = typeof input.clienteNome === 'string' ? input.clienteNome.trim().slice(0, 150) : '';
    if (!nomeCliente || nomeCliente.length < 2) {
        throw new PilotCheckoutError('Informe o nome do cliente.', 400);
    }

    const telefoneCliente =
        typeof input.clienteTelefone === 'string' ? input.clienteTelefone.trim().slice(0, 40) : '';
    if (!telefoneCliente || telefoneCliente.replace(/\D/g, '').length < 8) {
        throw new PilotCheckoutError('Informe um telefone válido para o cliente.', 400);
    }

    const emailCliente =
        typeof input.clienteEmail === 'string' && input.clienteEmail.trim()
            ? input.clienteEmail.trim().slice(0, 150)
            : null;
    if (emailCliente && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailCliente)) {
        throw new PilotCheckoutError('E-mail do cliente inválido.', 400);
    }

    if (!input.enderecoEntrega || typeof input.enderecoEntrega !== 'object') {
        throw new PilotCheckoutError('Informe o endereço e o frete do pedido.', 400);
    }

    const aggregatedItems = aggregateCartItems(input.itens);
    if (input.metodoPagamento !== undefined && input.metodoPagamento !== 'pix_ou_cartao') {
        normalizePaymentMethod(input.metodoPagamento);
    }

    const preserveCatalogPixPrice = input.preserveCatalogPixPrice === true;
    const rawDiscount = input.pixDiscountPercent;
    let pixDiscountPercent = 0;
    if (!preserveCatalogPixPrice && rawDiscount !== undefined && rawDiscount !== null && rawDiscount !== 0) {
        const parsedDiscount = Number(rawDiscount);
        if (!Number.isFinite(parsedDiscount) || parsedDiscount <= 0 || parsedDiscount >= 100) {
            throw new PilotCheckoutError('Desconto Pix deve estar entre 0 e 100%.', 400);
        }
        pixDiscountPercent = Math.round(parsedDiscount * 100) / 100;
    }

    if (deps.mode === 'live' && !deps.apiKeyConfigured && pixDiscountPercent > 0) {
        throw new PilotCheckoutError(
            'Desconto exclusivo no Pix via API exige INFINITEPAY_API_KEY no modo live.',
            400
        );
    }

    const rawTtlMinutes = input.validUntilMinutes ?? DEFAULT_PILOT_LINK_TTL_MINUTES;
    const validUntilMinutes = Number(rawTtlMinutes);
    if (!Number.isFinite(validUntilMinutes) || validUntilMinutes < 5 || validUntilMinutes > 1440) {
        throw new PilotCheckoutError(
            'Validade do link deve estar entre 5 minutos e 24 horas (1440 minutos).',
            400
        );
    }

    const canUseAdvancedOptions = deps.mode === 'mock' || deps.apiKeyConfigured === true;
    const singlePayment = canUseAdvancedOptions ? (input.singlePayment ?? true) : false;

    const productIds = Array.from(new Set(aggregatedItems.map((item) => item.produto_id)));
    const getProducts = deps.getProductsByIds ?? defaultGetProductsByIds;
    const products = await getProducts(productIds);
    const productMap = new Map(products.map((product) => [product.id, product]));

    if (productMap.size !== productIds.length) {
        throw new PilotCheckoutError('Um ou mais produtos não existem no catálogo do piloto.', 400);
    }

    const nowMs = deps.now ? deps.now() : Date.now();
    const hasZeroShippingPilotItem = aggregatedItems.some(
        (item) => productMap.get(item.produto_id)?.pilot_zero_shipping === true
    );
    if (hasZeroShippingPilotItem && aggregatedItems.length > 1) {
        throw new PilotCheckoutError(
            'O item temporário de teste deve ser pedido isoladamente (1 item).',
            400
        );
    }

    const validatedItems: PilotOrderItem[] = aggregatedItems.map((item) => {
        const product = productMap.get(item.produto_id);
        if (!product) {
            throw new PilotCheckoutError('Produto não encontrado.', 400);
        }
        if (!product.em_estoque) {
            throw new PilotCheckoutError(`Produto ${product.nome} está sem estoque.`, 409);
        }
        if (product.max_quantity != null && item.quantidade > product.max_quantity) {
            throw new PilotCheckoutError(
                `O item ${product.nome} permite no máximo ${product.max_quantity} unidade por pedido.`,
                400
            );
        }

        const options = Array.isArray(product.variants?.opcoes) ? product.variants.opcoes : [];
        if (options.length > 0) {
            if (
                !item.variante ||
                item.variante.tipo !== product.variants?.tipo ||
                !options.includes(item.variante.opcao)
            ) {
                throw new PilotCheckoutError(
                    `Selecione uma opção válida para o produto ${product.nome}.`,
                    400
                );
            }
        } else if (item.variante) {
            throw new PilotCheckoutError(
                `O produto ${product.nome} não possui opções selecionáveis.`,
                400
            );
        }

        // Preço-base do link InfinitePay é sempre o de cartão/padrão para o cartão nunca herdar preço de Pix.
        const unitPrice = roundCurrency(
            getUnitPriceWithCampaign(product, 'cartao_credito', null, nowMs)
        );
        return {
            produto_id: item.produto_id,
            nome: product.nome,
            quantidade: item.quantidade,
            preco_unitario: unitPrice,
            total_item: roundCurrency(unitPrice * item.quantidade),
            ...(item.variante ? { variante: item.variante } : {}),
        };
    });

    const subtotal = roundCurrency(
        validatedItems.reduce((sum, item) => sum + item.total_item, 0)
    );
    const pixSubtotal = roundCurrency(
        aggregatedItems.reduce((sum, item) => {
            const product = productMap.get(item.produto_id)!;
            const unitPixPrice = roundCurrency(
                getUnitPriceWithCampaign(product, 'pix', null, nowMs)
            );
            return sum + roundCurrency(unitPixPrice * item.quantidade);
        }, 0)
    );

    const shippingResolver = deps.resolveShipping ?? resolveKnownPilotShipping;
    const shipping = await shippingResolver({
        cep: input.enderecoEntrega.cep,
        freteEscolhido: input.enderecoEntrega.freteEscolhido,
        items: aggregatedItems,
        products,
    });

    if (input.freteEsperado !== undefined && input.freteEsperado !== null) {
        const expected = Number(input.freteEsperado);
        if (!Number.isFinite(expected) || expected < 0) {
            throw new PilotCheckoutError('Valor de frete esperado inválido.', 400);
        }
        if (Math.abs(shipping.frete - roundCurrency(expected)) > 0.009) {
            throw new PilotCheckoutError(
                `O frete calculado no servidor é R$ ${shipping.frete.toFixed(2).replace('.', ',')}. Recalcule antes de continuar.`,
                409
            );
        }
    }

    const total = roundCurrency(subtotal + shipping.frete);
    const totalCents = toCents(total);
    if (totalCents <= 0) {
        throw new PilotCheckoutError('Total do pedido deve ser maior que zero.', 400);
    }

    const catalogPixTotalCents = toCents(roundCurrency(pixSubtotal + shipping.frete));
    if (preserveCatalogPixPrice) {
        const derived = deriveCatalogPixDiscountPercent(totalCents, catalogPixTotalCents);
        if (derived === null) {
            throw new PilotCheckoutError(
                'Não é possível reproduzir exatamente o preço Pix do catálogo neste carrinho via desconto percentual de 2 casas na InfinitePay. O link com desconto não foi gerado.',
                422
            );
        }
        pixDiscountPercent = derived;
        if (deps.mode === 'live' && !deps.apiKeyConfigured && pixDiscountPercent > 0) {
            throw new PilotCheckoutError(
                'Preservar preço Pix do catálogo na InfinitePay exige INFINITEPAY_API_KEY no modo live.',
                400
            );
        }
    }

    const expectedPixTotalCents = preserveCatalogPixPrice
        ? catalogPixTotalCents
        : pixDiscountPercent > 0
          ? computeInfinitePayDiscountedTotalCents(totalCents, pixDiscountPercent)
          : totalCents;

    const infinitePayItems: InfinitePayLineItem[] = validatedItems.map((item) => ({
        quantity: item.quantidade,
        price: toCents(item.preco_unitario),
        description: item.variante
            ? `${item.nome} (${item.variante.tipo}: ${item.variante.opcao})`
            : item.nome,
    }));

    const freteCents = toCents(shipping.frete);
    if (freteCents > 0) {
        infinitePayItems.push({
            quantity: 1,
            price: freteCents,
            description: `Frete - ${shipping.freteEscolhido}`,
        });
    }

    const itemsSumCents = infinitePayItems.reduce(
        (sum, item) => sum + item.quantity * item.price,
        0
    );
    if (itemsSumCents !== totalCents) {
        throw new PilotCheckoutError(
            'Divergência interna de centavos ao montar payload da InfinitePay.',
            500
        );
    }

    const orderNsu = generatePilotOrderNsu(nowMs);
    const createdAtIso = new Date(nowMs).toISOString();
    const validUntil = canUseAdvancedOptions
        ? new Date(nowMs + Math.round(validUntilMinutes * 60_000)).toISOString()
        : null;

    const pendingOrder: PilotOrderRecord = {
        codigo_pedido: orderNsu,
        created_at: createdAtIso,
        updated_at: createdAtIso,
        mode: deps.mode,
        cliente_nome: nomeCliente,
        cliente_email: emailCliente,
        cliente_telefone: telefoneCliente,
        endereco_entrega: {
            cep: shipping.cep,
            freteEscolhido: shipping.freteEscolhido,
            prazoDias: shipping.prazoDias,
            ...(sanitizeOptionalText(input.enderecoEntrega.rua)
                ? { rua: sanitizeOptionalText(input.enderecoEntrega.rua) }
                : {}),
            ...(sanitizeOptionalText(input.enderecoEntrega.numero, 30)
                ? { numero: sanitizeOptionalText(input.enderecoEntrega.numero, 30) }
                : {}),
            ...(sanitizeOptionalText(input.enderecoEntrega.complemento, 100)
                ? { complemento: sanitizeOptionalText(input.enderecoEntrega.complemento, 100) }
                : {}),
            ...(sanitizeOptionalText(input.enderecoEntrega.bairro, 100)
                ? { bairro: sanitizeOptionalText(input.enderecoEntrega.bairro, 100) }
                : {}),
            ...(sanitizeOptionalText(input.enderecoEntrega.cidade, 100)
                ? { cidade: sanitizeOptionalText(input.enderecoEntrega.cidade, 100) }
                : {}),
            ...(sanitizeOptionalText(input.enderecoEntrega.estado, 20)
                ? { estado: sanitizeOptionalText(input.enderecoEntrega.estado, 20) }
                : {}),
        },
        itens: validatedItems,
        subtotal,
        pix_subtotal: pixSubtotal,
        desconto: 0,
        frete: shipping.frete,
        total,
        total_cents: totalCents,
        base_card_total_cents: totalCents,
        pix_discount_percent: pixDiscountPercent,
        expected_pix_total_cents: expectedPixTotalCents,
        single_payment: singlePayment,
        valid_until: validUntil,
        metodo_pagamento: 'pix_ou_cartao',
        status_pagamento: 'pendente',
        checkout_url: null,
        infinitepay_slug: null,
        payment_confirmation: null,
    };

    await deps.repository.createPendingOrder(pendingOrder);

    const customer: InfinitePayCustomer = {
        name: nomeCliente,
        ...(emailCliente ? { email: emailCliente } : {}),
        ...(sanitizePhoneE164(telefoneCliente)
            ? { phone_number: sanitizePhoneE164(telefoneCliente) }
            : {}),
    };

    const address: InfinitePayAddress | undefined =
        pendingOrder.endereco_entrega.rua || pendingOrder.endereco_entrega.cep
            ? {
                  cep: shipping.cep,
                  ...(pendingOrder.endereco_entrega.rua
                      ? { street: pendingOrder.endereco_entrega.rua }
                      : {}),
                  ...(pendingOrder.endereco_entrega.bairro
                      ? { neighborhood: pendingOrder.endereco_entrega.bairro }
                      : {}),
                  ...(pendingOrder.endereco_entrega.numero
                      ? { number: pendingOrder.endereco_entrega.numero }
                      : {}),
                  ...(pendingOrder.endereco_entrega.complemento
                      ? { complement: pendingOrder.endereco_entrega.complemento }
                      : {}),
              }
            : undefined;

    const infinitePayPayload: InfinitePayCreateLinkRequest = {
        ...(deps.handle ? { handle: deps.handle } : {}),
        items: infinitePayItems,
        order_nsu: orderNsu,
        ...(sanitizeOptionalText(input.redirectUrl, 500)
            ? { redirect_url: sanitizeOptionalText(input.redirectUrl, 500) }
            : {}),
        customer,
        ...(address ? { address } : {}),
        ...(canUseAdvancedOptions
            ? {
                  options: {
                      single_payment: singlePayment,
                      ...(validUntil ? { valid_until: validUntil } : {}),
                      payment_methods_enabled: ['credit_card', 'pix'] as Array<'credit_card' | 'pix'>,
                      ...(pixDiscountPercent > 0 ? { discounts: { pix: pixDiscountPercent } } : {}),
                  },
              }
            : {}),
    };

    const link = await deps.client.createCheckoutLink(infinitePayPayload);
    const updatedOrder = await deps.repository.attachCheckoutLink(orderNsu, {
        checkoutUrl: link.url,
        slug: link.slug ?? null,
    });

    return {
        order: updatedOrder,
        checkoutUrl: link.url,
        slug: link.slug ?? null,
        infinitePayPayload,
        mode: deps.mode,
    };
}

export async function confirmInfinitePayPilotPayment(
    input: ConfirmPilotPaymentInput,
    deps: ConfirmPilotPaymentDeps
): Promise<ConfirmPilotPaymentResult> {
    const orderNsu = typeof input.orderNsu === 'string' ? input.orderNsu.trim() : '';
    const transactionNsu =
        typeof input.transactionNsu === 'string' ? input.transactionNsu.trim() : '';
    const slug = typeof input.slug === 'string' ? input.slug.trim() : '';

    if (
        !orderNsu ||
        orderNsu.length > 128 ||
        !transactionNsu ||
        transactionNsu.length > 128 ||
        !slug ||
        slug.length > 128
    ) {
        throw new PilotCheckoutError(
            'orderNsu, transactionNsu e slug são obrigatórios para payment_check.',
            400
        );
    }

    const order = await deps.repository.findOrderByNsu(orderNsu);
    if (!order) {
        throw new PilotCheckoutError('Pedido não encontrado.', 404);
    }

    if (order.status_pagamento === 'cancelado') {
        throw new PilotCheckoutError('Pedido cancelado não pode ser marcado como pago.', 409);
    }

    if (order.status_pagamento === 'pago') {
        if (order.payment_confirmation?.transaction_nsu === transactionNsu) {
            return {
                paid: true,
                alreadyPaid: true,
                reason: 'already_paid',
                order,
                paymentCheck: null,
            };
        }
        throw new PilotCheckoutError('Pedido já foi confirmado com outra transação.', 409);
    }

    const check = await deps.client.checkPayment({
        ...(deps.handle ? { handle: deps.handle } : {}),
        order_nsu: orderNsu,
        transaction_nsu: transactionNsu,
        slug,
    });

    if (!check.success || !check.paid) {
        return {
            paid: false,
            alreadyPaid: false,
            reason: 'not_paid',
            order,
            paymentCheck: check,
        };
    }

    if (
        !Number.isSafeInteger(check.amount) ||
        check.amount !== order.total_cents ||
        !Number.isSafeInteger(check.paid_amount)
    ) {
        return {
            paid: false,
            alreadyPaid: false,
            reason: 'amount_mismatch',
            order,
            paymentCheck: check,
        };
    }

    const cardBaseCents = order.base_card_total_cents ?? order.total_cents;
    const pixFloorCents = order.expected_pix_total_cents ?? order.total_cents;

    if (check.capture_method === 'credit_card') {
        if (order.metodo_pagamento === 'pix' && order.base_card_total_cents == null) {
            return {
                paid: false,
                alreadyPaid: false,
                reason: 'payment_method_mismatch',
                order,
                paymentCheck: check,
            };
        }
        if (check.paid_amount < cardBaseCents) {
            return {
                paid: false,
                alreadyPaid: false,
                reason: 'amount_mismatch',
                order,
                paymentCheck: check,
            };
        }
    } else if (check.capture_method === 'pix') {
        if (check.paid_amount < pixFloorCents) {
            return {
                paid: false,
                alreadyPaid: false,
                reason: 'amount_mismatch',
                order,
                paymentCheck: check,
            };
        }
    } else if (check.paid_amount < cardBaseCents) {
        return {
            paid: false,
            alreadyPaid: false,
            reason: 'amount_mismatch',
            order,
            paymentCheck: check,
        };
    }

    const confirmedAt = new Date(deps.now ? deps.now() : Date.now()).toISOString();
    const confirmation: PilotPaymentConfirmation = {
        transaction_nsu: transactionNsu,
        slug,
        capture_method: check.capture_method ?? null,
        installments: typeof check.installments === 'number' ? check.installments : null,
        amount_cents: check.amount,
        paid_amount_cents: check.paid_amount,
        receipt_url: sanitizeReceiptUrl(input.receiptUrl),
        confirmed_at: confirmedAt,
    };

    const paidOrder = await deps.repository.markOrderPaid(orderNsu, confirmation);

    return {
        paid: true,
        alreadyPaid: false,
        reason: 'confirmed',
        order: paidOrder,
        paymentCheck: check,
    };
}
