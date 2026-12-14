import {
    aggregateCartItems,
    calculateCouponDiscount,
    getUnitPriceWithCampaign,
    roundCurrency,
    type ActiveCampaignForPricing,
    type CheckoutItem,
    type CouponForCheckout,
    type PricedProduct,
} from '../checkout-pricing.ts';
import { isValidCpf } from '../validation.ts';
import {
    computeInfinitePayDiscountedTotalCents,
    deriveCatalogPixDiscountPercent,
} from './pricing.ts';
import type { InfinitePayStoreCheckoutConfig } from './config.ts';
import type { QuotedPackageData } from './shipping-validation.ts';
import type {
    InfinitePayClient,
    InfinitePayCreateLinkRequest,
    InfinitePayLineItem,
} from './types.ts';

export class StoreCheckoutError extends Error {
    status: number;

    constructor(message: string, status = 400) {
        super(message);
        this.name = 'StoreCheckoutError';
        this.status = status;
    }
}

export interface StorePricedProduct extends PricedProduct {
    nome: string;
    em_estoque: boolean;
}

export interface StoreShippingSelection {
    name: string;
    priceCents: number;
    isEstimate: boolean;
    prazoDias?: number | null;
    carrier?: string | null;
    serviceCode?: '1' | '2' | null;
    tariffSource?: 'superfrete' | 'explicit_rule' | 'fallback' | null;
    freeShippingRule?: string | null;
    quotedPackage?: QuotedPackageData | null;
}

export interface StoreQuotedShippingMetadata {
    carrier: string;
    service_code: '1' | '2' | null;
    service_name: string;
    price_cents: number;
    price_reais: number;
    delivery_time_days: number | null;
    tariff_source: 'superfrete' | 'explicit_rule' | 'fallback';
    free_shipping_rule: string | null;
    quoted_package: QuotedPackageData | null;
    quoted_at: string;
}

export interface StoreInfinitePayMetadata {
    provider: 'infinitepay';
    order_nsu: string;
    link_url: string;
    short_code: string | null;
    expected_card_total_cents: number;
    expected_pix_total_cents: number;
    expected_shipping_cents: number;
    expected_card_subtotal_cents: number;
    expected_pix_subtotal_cents: number;
    pix_discount_percent: number | null;
    single_payment: boolean;
    valid_until: string;
    confirmed_transaction_nsu?: string | null;
    confirmed_invoice_slug?: string | null;
    confirmed_receipt_url?: string | null;
    confirmed_capture_method?: string | null;
    confirmed_amount_cents?: number | null;
    confirmed_paid_amount_cents?: number | null;
    confirmed_installments?: number | null;
    confirmed_source?: 'webhook' | 'return' | null;
    confirmed_at?: string | null;
    last_check_status?: string | null;
    last_check_reason?: string | null;
    last_checked_at?: string | null;
}

export interface StoreOrderItemRecord {
    produto_id: number;
    nome: string;
    quantidade: number;
    preco_unitario: number;
    total_item: number;
    variante?: { tipo: string; opcao: string } | null;
}

export interface StoreOrderRecord {
    id?: number;
    created_at?: string;
    codigo_pedido: string;
    cliente_nome: string;
    cliente_email: string;
    cliente_telefone: string;
    endereco_entrega: Record<string, unknown>;
    itens: StoreOrderItemRecord[];
    subtotal: number;
    desconto: number;
    frete: number;
    total: number;
    metodo_pagamento: string;
    status_pagamento: string;
    cupom_aplicado: string | null;
}

export interface StoreOrderSettlement {
    transaction_nsu: string;
    invoice_slug: string;
    receipt_url: string | null;
    capture_method: 'pix' | 'credit_card';
    amount: number;
    paid_amount: number;
    installments: number | null;
    source: 'webhook' | 'return';
    confirmed_at: string;
}

export interface StoreOrderVerificationAttempt {
    status: string;
    reason: string;
    checkedAt: string;
}

export interface StoreOrderRepository {
    createPendingOrder(record: StoreOrderRecord): Promise<StoreOrderRecord>;
    getOrderByNsu(orderNsu: string): Promise<StoreOrderRecord | null>;
    markOrderPaidIfPending(
        orderNsu: string,
        settlement: StoreOrderSettlement
    ): Promise<{ updated: boolean; order: StoreOrderRecord | null }>;
    recordVerificationAttempt(
        orderNsu: string,
        attempt: StoreOrderVerificationAttempt
    ): Promise<void>;
}

export interface StorePricingEvaluation {
    eligible: boolean;
    fallbackToWhatsApp: boolean;
    reason:
        | 'ok_with_pix_discount'
        | 'ok_same_price'
        | 'shipping_estimate'
        | 'shipping_not_confirmed'
        | 'below_minimum_amount'
        | 'pix_discount_unrepresentable'
        | 'api_key_required_for_pix_discount'
        | 'pix_higher_than_card';
    message: string;
    cardSubtotalCents: number;
    pixSubtotalCents: number;
    cardDiscountCents: number;
    pixDiscountCents: number;
    shippingCents: number;
    expectedCardTotalCents: number;
    expectedPixTotalCents: number;
    pixDiscountPercent: number | null;
    lineItems: StoreOrderItemRecord[];
}

export interface CreateStoreCheckoutInput {
    items: unknown;
    clienteNome: string;
    clienteEmail: string;
    clienteTelefone: string;
    clienteCpf?: string;
    cupomCodigo?: string | null;
    enderecoEntrega?: {
        rua?: string;
        numero?: string;
        complemento?: string;
        bairro?: string;
        cidade?: string;
        estado?: string;
        cep?: string;
        pais?: string;
        freteEscolhido?: string;
        prazoDias?: number;
    } | null;
}

export type CreateStoreCheckoutResult =
    | {
          status: 'link_created';
          fallbackToWhatsApp: false;
          orderNsu: string;
          checkoutUrl: string;
          validUntil: string;
          singlePayment: true;
          pricing: StorePricingEvaluation;
          order: StoreOrderRecord;
      }
    | {
          status: 'fallback_whatsapp';
          fallbackToWhatsApp: true;
          reason: StorePricingEvaluation['reason'];
          message: string;
          pricing: StorePricingEvaluation;
      };

export interface InfinitePayWebhookPayload {
    order_nsu: string;
    transaction_nsu: string;
    invoice_slug: string;
    receipt_url: string | null;
    capture_method: string | null;
    amount: number | null;
    paid_amount: number | null;
    installments: number | null;
}

export interface ConfirmStorePaymentResult {
    settled: boolean;
    alreadyPaid: boolean;
    duplicate: boolean;
    conflict: boolean;
    reason: string;
    order: StoreOrderRecord;
    checkResponse?: {
        success: boolean;
        paid: boolean;
        amount: number;
        paid_amount: number;
        installments: number | null;
        capture_method: string;
    };
}

export function toStoreCents(valueReais: number): number {
    if (!Number.isFinite(valueReais) || valueReais < 0) {
        throw new StoreCheckoutError('Valor monetário inválido.', 400);
    }
    return Math.round(valueReais * 100);
}

export function extractShortCodeFromCheckoutUrl(url: string): string | null {
    try {
        const parsed = new URL(url);
        const segments = parsed.pathname.split('/').filter(Boolean);
        return segments.length > 0 ? segments[segments.length - 1] : null;
    } catch {
        return null;
    }
}

export function extractStoreInfinitePayMetadata(
    order: StoreOrderRecord | null | undefined
): StoreInfinitePayMetadata | null {
    if (!order || !order.endereco_entrega || typeof order.endereco_entrega !== 'object') {
        return null;
    }
    const raw = (order.endereco_entrega as Record<string, unknown>).infinitepay_checkout;
    if (!raw || typeof raw !== 'object') return null;
    const meta = raw as Record<string, unknown>;
    if (meta.provider !== 'infinitepay' || typeof meta.order_nsu !== 'string') {
        return null;
    }
    return meta as unknown as StoreInfinitePayMetadata;
}

export function applySettlementToEndereco(
    enderecoEntrega: Record<string, unknown>,
    settlement: StoreOrderSettlement
): Record<string, unknown> {
    const existingMeta =
        enderecoEntrega.infinitepay_checkout &&
        typeof enderecoEntrega.infinitepay_checkout === 'object'
            ? (enderecoEntrega.infinitepay_checkout as Record<string, unknown>)
            : {};

    return {
        ...enderecoEntrega,
        infinitepay_checkout: {
            ...existingMeta,
            confirmed_transaction_nsu: settlement.transaction_nsu,
            confirmed_invoice_slug: settlement.invoice_slug,
            confirmed_receipt_url: settlement.receipt_url,
            confirmed_capture_method: settlement.capture_method,
            confirmed_amount_cents: settlement.amount,
            confirmed_paid_amount_cents: settlement.paid_amount,
            confirmed_installments: settlement.installments,
            confirmed_source: settlement.source,
            confirmed_at: settlement.confirmed_at,
            last_check_status: 'paid',
            last_check_reason: 'confirmed',
            last_checked_at: settlement.confirmed_at,
        },
    };
}

export function createMemoryStoreOrderRepository(
    initialOrders: StoreOrderRecord[] = []
): StoreOrderRepository & { listOrders(): StoreOrderRecord[] } {
    const orders = new Map<string, StoreOrderRecord>();
    let nextId = 1;

    for (const order of initialOrders) {
        orders.set(order.codigo_pedido, structuredClone(order));
    }

    return {
        async createPendingOrder(record: StoreOrderRecord): Promise<StoreOrderRecord> {
            if (orders.has(record.codigo_pedido)) {
                throw new StoreCheckoutError('Pedido duplicado.', 409);
            }
            const stored: StoreOrderRecord = {
                ...structuredClone(record),
                id: record.id ?? nextId++,
                created_at: record.created_at ?? new Date().toISOString(),
            };
            orders.set(stored.codigo_pedido, stored);
            return structuredClone(stored);
        },

        async getOrderByNsu(orderNsu: string): Promise<StoreOrderRecord | null> {
            const found = orders.get(orderNsu);
            return found ? structuredClone(found) : null;
        },

        async markOrderPaidIfPending(
            orderNsu: string,
            settlement: StoreOrderSettlement
        ): Promise<{ updated: boolean; order: StoreOrderRecord | null }> {
            const existing = orders.get(orderNsu);
            if (!existing) {
                return { updated: false, order: null };
            }
            if (existing.status_pagamento !== 'pendente') {
                return { updated: false, order: structuredClone(existing) };
            }

            const updatedOrder: StoreOrderRecord = {
                ...structuredClone(existing),
                status_pagamento: 'pago',
                endereco_entrega: applySettlementToEndereco(existing.endereco_entrega, settlement),
            };
            orders.set(orderNsu, updatedOrder);
            return { updated: true, order: structuredClone(updatedOrder) };
        },

        async recordVerificationAttempt(
            orderNsu: string,
            attempt: StoreOrderVerificationAttempt
        ): Promise<void> {
            const existing = orders.get(orderNsu);
            if (!existing) return;
            const currentEndereco = existing.endereco_entrega ?? {};
            const currentMeta =
                currentEndereco.infinitepay_checkout &&
                typeof currentEndereco.infinitepay_checkout === 'object'
                    ? (currentEndereco.infinitepay_checkout as Record<string, unknown>)
                    : {};
            existing.endereco_entrega = {
                ...currentEndereco,
                infinitepay_checkout: {
                    ...currentMeta,
                    last_check_status: attempt.status,
                    last_check_reason: attempt.reason,
                    last_checked_at: attempt.checkedAt,
                },
            };
        },

        listOrders(): StoreOrderRecord[] {
            return Array.from(orders.values()).map((order) => structuredClone(order));
        },
    };
}

export function evaluateInfinitePayCartPricing(params: {
    items: CheckoutItem[];
    products: StorePricedProduct[];
    campaign?: ActiveCampaignForPricing | null;
    coupon?: CouponForCheckout | null;
    shipping: StoreShippingSelection;
    hasApiKey: boolean;
    now?: number;
}): StorePricingEvaluation {
    const now = params.now ?? Date.now();
    const productById = new Map(params.products.map((product) => [product.id, product]));

    let cardSubtotalCents = 0;
    let pixSubtotalCents = 0;
    const lineItems: StoreOrderItemRecord[] = [];

    for (const item of params.items) {
        const product = productById.get(item.produto_id);
        if (!product) {
            throw new StoreCheckoutError('Um ou mais produtos não estão disponíveis.', 400);
        }

        const cardUnit = getUnitPriceWithCampaign(product, 'cartao_credito', params.campaign, now);
        const pixUnit = getUnitPriceWithCampaign(product, 'pix', params.campaign, now);

        const cardUnitCents = toStoreCents(cardUnit);
        const pixUnitCents = toStoreCents(pixUnit);

        cardSubtotalCents += cardUnitCents * item.quantidade;
        pixSubtotalCents += pixUnitCents * item.quantidade;

        lineItems.push({
            produto_id: item.produto_id,
            nome: product.nome,
            quantidade: item.quantidade,
            preco_unitario: cardUnit,
            total_item: roundCurrency(cardUnit * item.quantidade),
            ...(item.variante ? { variante: item.variante } : {}),
        });
    }

    let cardDiscountCents = 0;
    let pixDiscountCents = 0;
    if (params.coupon) {
        const cardCoupon = calculateCouponDiscount(
            params.coupon,
            params.items,
            params.products,
            'cartao_credito',
            params.campaign,
            now
        );
        const pixCoupon = calculateCouponDiscount(
            params.coupon,
            params.items,
            params.products,
            'pix',
            params.campaign,
            now
        );
        cardDiscountCents = toStoreCents(cardCoupon.discount);
        pixDiscountCents = toStoreCents(pixCoupon.discount);
    }

    const cardProductsNetCents = Math.max(0, cardSubtotalCents - cardDiscountCents);
    const pixProductsNetCents = Math.max(0, pixSubtotalCents - pixDiscountCents);
    const shippingCents = Math.max(0, Math.round(params.shipping.priceCents));

    const expectedCardTotalCents = cardProductsNetCents + shippingCents;
    const expectedPixTotalCents = pixProductsNetCents + shippingCents;

    const baseResult = {
        cardSubtotalCents,
        pixSubtotalCents,
        cardDiscountCents,
        pixDiscountCents,
        shippingCents,
        expectedCardTotalCents,
        expectedPixTotalCents,
        lineItems,
    };

    if (params.shipping.isEstimate || params.shipping.tariffSource === 'fallback') {
        return {
            ...baseResult,
            eligible: false,
            fallbackToWhatsApp: true,
            reason: 'shipping_estimate',
            message:
                'O frete está em modo estimado e precisa de confirmação antes do pagamento online. Conclua pelo WhatsApp para manter o valor exato.',
            pixDiscountPercent: null,
        };
    }

    if (shippingCents <= 0 && !params.shipping.freeShippingRule) {
        return {
            ...baseResult,
            eligible: false,
            fallbackToWhatsApp: true,
            reason: 'shipping_not_confirmed',
            message:
                'O frete precisa ser validado por PAC ou SEDEX antes da cobrança online. Calcule o frete ou conclua pelo WhatsApp.',
            pixDiscountPercent: null,
        };
    }

    if (expectedCardTotalCents < 100 || expectedPixTotalCents < 100) {
        return {
            ...baseResult,
            eligible: false,
            fallbackToWhatsApp: true,
            reason: 'below_minimum_amount',
            message:
                'O valor mínimo para pagamento online na InfinitePay é R$ 1,00. Conclua seu pedido pelo WhatsApp.',
            pixDiscountPercent: null,
        };
    }

    if (expectedPixTotalCents > expectedCardTotalCents) {
        return {
            ...baseResult,
            eligible: false,
            fallbackToWhatsApp: true,
            reason: 'pix_higher_than_card',
            message:
                'O total no Pix está acima do cartão para este carrinho. Conclua seu pedido pelo WhatsApp.',
            pixDiscountPercent: null,
        };
    }

    if (expectedPixTotalCents === expectedCardTotalCents) {
        return {
            ...baseResult,
            eligible: true,
            fallbackToWhatsApp: false,
            reason: 'ok_same_price',
            message: 'Checkout online pronto sem diferença entre Pix e cartão.',
            pixDiscountPercent: null,
        };
    }

    if (!params.hasApiKey) {
        return {
            ...baseResult,
            eligible: false,
            fallbackToWhatsApp: true,
            reason: 'api_key_required_for_pix_discount',
            message:
                'O desconto exato do Pix exige autenticação avançada no servidor. Conclua pelo WhatsApp para garantir o preço Pix do catálogo.',
            pixDiscountPercent: null,
        };
    }

    const derivedPercent = deriveCatalogPixDiscountPercent(
        expectedCardTotalCents,
        expectedPixTotalCents
    );

    if (
        derivedPercent === null ||
        computeInfinitePayDiscountedTotalCents(expectedCardTotalCents, derivedPercent) !==
            expectedPixTotalCents
    ) {
        return {
            ...baseResult,
            eligible: false,
            fallbackToWhatsApp: true,
            reason: 'pix_discount_unrepresentable',
            message:
                'Não foi possível representar exatamente o preço Pix deste carrinho no link automático. Finalize pelo WhatsApp para manter o valor exato de Pix e frete.',
            pixDiscountPercent: null,
        };
    }

    return {
        ...baseResult,
        eligible: true,
        fallbackToWhatsApp: false,
        reason: 'ok_with_pix_discount',
        message: 'Checkout online pronto com preservação exata do preço Pix e do frete.',
        pixDiscountPercent: derivedPercent,
    };
}

function buildInfinitePayLineItems(
    pricing: StorePricingEvaluation,
    shippingName: string
): InfinitePayLineItem[] {
    const items: InfinitePayLineItem[] = [];

    if (pricing.cardDiscountCents === 0) {
        for (const item of pricing.lineItems) {
            const unitCents = toStoreCents(item.preco_unitario);
            const variantLabel = item.variante ? ` (${item.variante.opcao})` : '';
            items.push({
                quantity: item.quantidade,
                price: unitCents,
                description: `${item.nome}${variantLabel}`.slice(0, 120),
            });
        }
    } else {
        const netProductsCents = Math.max(
            0,
            pricing.cardSubtotalCents - pricing.cardDiscountCents
        );
        if (netProductsCents > 0) {
            items.push({
                quantity: 1,
                price: netProductsCents,
                description: 'Produtos Gringa Style (com cupom)',
            });
        }
    }

    if (pricing.shippingCents > 0) {
        items.push({
            quantity: 1,
            price: pricing.shippingCents,
            description: `Frete: ${shippingName}`.slice(0, 120),
        });
    }

    const totalSum = items.reduce((sum, item) => sum + item.quantity * item.price, 0);
    if (totalSum !== pricing.expectedCardTotalCents || items.length === 0) {
        throw new StoreCheckoutError(
            'Divergência ao montar itens do checkout InfinitePay.',
            500
        );
    }

    return items;
}

export async function createStoreInfinitePayCheckout(params: {
    input: CreateStoreCheckoutInput;
    config: InfinitePayStoreCheckoutConfig;
    repository: StoreOrderRepository;
    client: InfinitePayClient;
    products: StorePricedProduct[];
    campaign?: ActiveCampaignForPricing | null;
    coupon?: CouponForCheckout | null;
    shipping: StoreShippingSelection;
    redirectOrigin?: string | null;
    now?: number;
    generateOrderNsu?: () => string;
}): Promise<CreateStoreCheckoutResult> {
    if (!params.config.enabled || !params.config.apiKey || !params.config.webhookUrl) {
        throw new StoreCheckoutError(
            'Checkout online InfinitePay indisponível: verifique flag, API Key no servidor e webhook HTTPS.',
            503
        );
    }

    const now = params.now ?? Date.now();
    const clienteNome = params.input.clienteNome?.trim() || '';
    const clienteEmail = params.input.clienteEmail?.trim() || '';
    const clienteTelefone = params.input.clienteTelefone?.trim() || '';

    if (!clienteNome) {
        throw new StoreCheckoutError('Nome do cliente é obrigatório.', 400);
    }
    if (!clienteEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clienteEmail)) {
        throw new StoreCheckoutError('E-mail válido é obrigatório para pagamento online.', 400);
    }

    const isInternational = Boolean(
        params.input.enderecoEntrega?.pais &&
            params.input.enderecoEntrega.pais.trim().toLowerCase() !== 'brasil' &&
            params.input.enderecoEntrega.pais.trim().toUpperCase() !== 'BR'
    );
    const trimmedCpf = params.input.clienteCpf?.trim().slice(0, 30) || '';
    if (trimmedCpf && !isInternational && !isValidCpf(trimmedCpf)) {
        throw new StoreCheckoutError('CPF inválido.', 400);
    }

    let aggregatedItems: CheckoutItem[];
    try {
        aggregatedItems = aggregateCartItems(params.input.items);
    } catch (error) {
        throw new StoreCheckoutError(
            error instanceof Error ? error.message : 'Itens do carrinho inválidos.',
            400
        );
    }

    const pricing = evaluateInfinitePayCartPricing({
        items: aggregatedItems,
        products: params.products,
        campaign: params.campaign,
        coupon: params.coupon,
        shipping: params.shipping,
        hasApiKey: Boolean(params.config.apiKey),
        now,
    });

    if (!pricing.eligible) {
        return {
            status: 'fallback_whatsapp',
            fallbackToWhatsApp: true,
            reason: pricing.reason,
            message: pricing.message,
            pricing,
        };
    }

    const randomSuffix = Math.random().toString(36).substring(2, 7).toUpperCase();
    const orderNsu =
        params.generateOrderNsu?.() ?? `GS-${now.toString(36).toUpperCase()}-${randomSuffix}`;
    const validUntil = new Date(now + 30 * 60_000).toISOString();

    const linkItems = buildInfinitePayLineItems(pricing, params.shipping.name);
    let redirectUrl: string | undefined;
    if (params.redirectOrigin) {
        try {
            const parsedOrigin = new URL(params.redirectOrigin);
            if (parsedOrigin.protocol === 'http:' || parsedOrigin.protocol === 'https:') {
                redirectUrl = `${parsedOrigin.origin}/carrinho?infinitepay_return=1`;
            }
        } catch {
            redirectUrl = undefined;
        }
    }

    const createPayload: InfinitePayCreateLinkRequest = {
        ...(params.config.handle ? { handle: params.config.handle } : {}),
        items: linkItems,
        order_nsu: orderNsu,
        ...(redirectUrl ? { redirect_url: redirectUrl } : {}),
        ...(params.config.webhookUrl ? { webhook_url: params.config.webhookUrl } : {}),
        customer: {
            name: clienteNome,
            email: clienteEmail,
            ...(clienteTelefone ? { phone_number: clienteTelefone } : {}),
        },
        options: {
            single_payment: true,
            valid_until: validUntil,
            payment_methods_enabled: ['credit_card', 'pix'],
            ...(pricing.pixDiscountPercent !== null
                ? { discounts: { pix: pricing.pixDiscountPercent } }
                : {}),
        },
    };

    const linkResponse = await params.client.createCheckoutLink(createPayload);
    const shortCode = extractShortCodeFromCheckoutUrl(linkResponse.url);

    const metadata: StoreInfinitePayMetadata = {
        provider: 'infinitepay',
        order_nsu: orderNsu,
        link_url: linkResponse.url,
        short_code: shortCode,
        expected_card_total_cents: pricing.expectedCardTotalCents,
        expected_pix_total_cents: pricing.expectedPixTotalCents,
        expected_shipping_cents: pricing.shippingCents,
        expected_card_subtotal_cents: pricing.cardSubtotalCents,
        expected_pix_subtotal_cents: pricing.pixSubtotalCents,
        pix_discount_percent: pricing.pixDiscountPercent,
        single_payment: true,
        valid_until: validUntil,
    };

    const quotedShippingMeta: StoreQuotedShippingMetadata = {
        carrier: params.shipping.carrier || (params.shipping.freeShippingRule ? 'Regra Explícita' : 'Correios'),
        service_code: params.shipping.serviceCode ?? null,
        service_name: params.shipping.name,
        price_cents: pricing.shippingCents,
        price_reais: roundCurrency(pricing.shippingCents / 100),
        delivery_time_days: params.shipping.prazoDias ?? null,
        tariff_source:
            params.shipping.tariffSource ??
            (params.shipping.freeShippingRule ? 'explicit_rule' : 'superfrete'),
        free_shipping_rule: params.shipping.freeShippingRule ?? null,
        quoted_package: params.shipping.quotedPackage ?? null,
        quoted_at: new Date(now).toISOString(),
    };

    const orderRecord: StoreOrderRecord = {
        codigo_pedido: orderNsu,
        cliente_nome: clienteNome,
        cliente_email: clienteEmail,
        cliente_telefone: clienteTelefone || 'Não informado',
        endereco_entrega: {
            ...(params.input.enderecoEntrega ?? {}),
            ...(trimmedCpf ? { cpf: trimmedCpf } : {}),
            freteEscolhido: params.shipping.name,
            ...(params.shipping.prazoDias != null ? { prazoDias: params.shipping.prazoDias } : {}),
            frete_cotado: quotedShippingMeta,
            infinitepay_checkout: metadata,
        },
        itens: pricing.lineItems,
        subtotal: roundCurrency(pricing.cardSubtotalCents / 100),
        desconto: roundCurrency(pricing.cardDiscountCents / 100),
        frete: roundCurrency(pricing.shippingCents / 100),
        total: roundCurrency(pricing.expectedCardTotalCents / 100),
        metodo_pagamento: 'INFINITEPAY',
        status_pagamento: 'pendente',
        cupom_aplicado: params.coupon?.codigo ? params.coupon.codigo.toUpperCase().trim() : null,
    };

    const persisted = await params.repository.createPendingOrder(orderRecord);

    return {
        status: 'link_created',
        fallbackToWhatsApp: false,
        orderNsu,
        checkoutUrl: linkResponse.url,
        validUntil,
        singlePayment: true,
        pricing,
        order: persisted,
    };
}

export function parseInfinitePayWebhookPayload(raw: unknown): InfinitePayWebhookPayload {
    if (!raw || typeof raw !== 'object') {
        throw new StoreCheckoutError('Payload do webhook inválido.', 400);
    }

    const body = raw as Record<string, unknown>;
    const orderNsu = typeof body.order_nsu === 'string' ? body.order_nsu.trim() : '';
    const transactionNsu =
        typeof body.transaction_nsu === 'string' ? body.transaction_nsu.trim() : '';
    const invoiceSlug = typeof body.invoice_slug === 'string' ? body.invoice_slug.trim() : '';

    if (!orderNsu || !transactionNsu || !invoiceSlug) {
        throw new StoreCheckoutError(
            'Webhook InfinitePay sem order_nsu, transaction_nsu ou invoice_slug.',
            400
        );
    }

    const receiptUrl =
        typeof body.receipt_url === 'string' && body.receipt_url.trim()
            ? body.receipt_url.trim()
            : null;
    const captureMethod =
        typeof body.capture_method === 'string' && body.capture_method.trim()
            ? body.capture_method.trim().toLowerCase()
            : null;
    const amount = typeof body.amount === 'number' && Number.isFinite(body.amount) ? body.amount : null;
    const paidAmount =
        typeof body.paid_amount === 'number' && Number.isFinite(body.paid_amount)
            ? body.paid_amount
            : null;
    const installments =
        typeof body.installments === 'number' && Number.isFinite(body.installments)
            ? body.installments
            : null;

    return {
        order_nsu: orderNsu,
        transaction_nsu: transactionNsu,
        invoice_slug: invoiceSlug,
        receipt_url: receiptUrl,
        capture_method: captureMethod,
        amount,
        paid_amount: paidAmount,
        installments,
    };
}

export async function confirmStoreInfinitePayTransaction(params: {
    repository: StoreOrderRepository;
    client: InfinitePayClient;
    config: InfinitePayStoreCheckoutConfig;
    orderNsu: string;
    slug: string;
    transactionNsu: string;
    receiptUrl?: string | null;
    source: 'webhook' | 'return';
    now?: number;
}): Promise<ConfirmStorePaymentResult> {
    const orderNsu = params.orderNsu.trim();
    const slug = params.slug.trim();
    const transactionNsu = params.transactionNsu.trim();
    const nowIso = new Date(params.now ?? Date.now()).toISOString();

    if (!orderNsu || !slug || !transactionNsu) {
        throw new StoreCheckoutError(
            'Parâmetros obrigatórios ausentes para payment_check (order_nsu, slug, transaction_nsu).',
            400
        );
    }

    const order = await params.repository.getOrderByNsu(orderNsu);
    if (!order) {
        throw new StoreCheckoutError(`Pedido ${orderNsu} não encontrado.`, 404);
    }

    const metadata = extractStoreInfinitePayMetadata(order);
    if (!metadata) {
        throw new StoreCheckoutError(
            `Pedido ${orderNsu} não possui metadados de checkout InfinitePay.`,
            400
        );
    }

    if (metadata.short_code && slug === metadata.short_code) {
        await params.repository.recordVerificationAttempt(orderNsu, {
            status: 'rejected',
            reason: 'short_link_code_rejected',
            checkedAt: nowIso,
        });
        throw new StoreCheckoutError(
            'Não é permitido usar o código do link curto no lugar do slug/invoice_slug da transação.',
            400
        );
    }

    if (order.status_pagamento === 'pago') {
        if (
            metadata.confirmed_transaction_nsu &&
            metadata.confirmed_transaction_nsu !== transactionNsu
        ) {
            throw new StoreCheckoutError(
                `Pedido ${orderNsu} já foi pago com outra transação (${metadata.confirmed_transaction_nsu}).`,
                409
            );
        }

        return {
            settled: false,
            alreadyPaid: true,
            duplicate: true,
            conflict: false,
            reason: 'already_paid_idempotent',
            order,
        };
    }

    const checkResp = await params.client.checkPayment({
        ...(params.config.handle ? { handle: params.config.handle } : {}),
        order_nsu: orderNsu,
        transaction_nsu: transactionNsu,
        slug,
    });

    const captureMethod = (checkResp.capture_method || '').trim().toLowerCase();
    const checkSummary = {
        success: Boolean(checkResp.success),
        paid: Boolean(checkResp.paid),
        amount: checkResp.amount,
        paid_amount: checkResp.paid_amount,
        installments: checkResp.installments ?? null,
        capture_method: captureMethod,
    };

    if (!checkResp.success || !checkResp.paid) {
        await params.repository.recordVerificationAttempt(orderNsu, {
            status: 'pendente',
            reason: 'payment_not_paid',
            checkedAt: nowIso,
        });
        return {
            settled: false,
            alreadyPaid: false,
            duplicate: false,
            conflict: false,
            reason: 'payment_not_paid',
            order,
            checkResponse: checkSummary,
        };
    }

    if (captureMethod !== 'pix' && captureMethod !== 'credit_card') {
        await params.repository.recordVerificationAttempt(orderNsu, {
            status: 'pendente',
            reason: `unsupported_capture_method:${captureMethod || 'unknown'}`,
            checkedAt: nowIso,
        });
        return {
            settled: false,
            alreadyPaid: false,
            duplicate: false,
            conflict: false,
            reason: 'unsupported_capture_method',
            order,
            checkResponse: checkSummary,
        };
    }

    const expectedCardCents = metadata.expected_card_total_cents;
    const expectedPixCents = metadata.expected_pix_total_cents;

    const amountMatchesBase = checkResp.amount === expectedCardCents;
    const paidMatchesMethod =
        captureMethod === 'pix'
            ? checkResp.paid_amount === expectedPixCents
            : checkResp.paid_amount >= expectedCardCents;

    if (!amountMatchesBase || !paidMatchesMethod) {
        const reason = !amountMatchesBase ? 'base_amount_mismatch' : 'paid_amount_mismatch';
        await params.repository.recordVerificationAttempt(orderNsu, {
            status: 'pendente',
            reason: `${reason}:amount=${checkResp.amount},paid=${checkResp.paid_amount}`,
            checkedAt: nowIso,
        });
        return {
            settled: false,
            alreadyPaid: false,
            duplicate: false,
            conflict: false,
            reason,
            order,
            checkResponse: checkSummary,
        };
    }

    const settlement: StoreOrderSettlement = {
        transaction_nsu: transactionNsu,
        invoice_slug: slug,
        receipt_url: params.receiptUrl?.trim() || null,
        capture_method: captureMethod,
        amount: checkResp.amount,
        paid_amount: checkResp.paid_amount,
        installments: checkResp.installments ?? null,
        source: params.source,
        confirmed_at: nowIso,
    };

    const transition = await params.repository.markOrderPaidIfPending(orderNsu, settlement);
    const latestOrder = transition.order ?? (await params.repository.getOrderByNsu(orderNsu)) ?? order;

    if (!transition.updated) {
        const latestMeta = extractStoreInfinitePayMetadata(latestOrder);
        if (
            latestMeta?.confirmed_transaction_nsu &&
            latestMeta.confirmed_transaction_nsu !== transactionNsu
        ) {
            return {
                settled: false,
                alreadyPaid: true,
                duplicate: false,
                conflict: true,
                reason: 'concurrent_conflicting_transaction',
                order: latestOrder,
                checkResponse: checkSummary,
            };
        }

        return {
            settled: false,
            alreadyPaid: true,
            duplicate: true,
            conflict: false,
            reason: 'concurrent_duplicate_ignored',
            order: latestOrder,
            checkResponse: checkSummary,
        };
    }

    return {
        settled: true,
        alreadyPaid: false,
        duplicate: false,
        conflict: false,
        reason: 'confirmed',
        order: latestOrder,
        checkResponse: checkSummary,
    };
}

export async function processInfinitePayWebhook(params: {
    rawPayload: unknown;
    repository: StoreOrderRepository;
    client: InfinitePayClient;
    config: InfinitePayStoreCheckoutConfig;
    now?: number;
}): Promise<{
    httpStatus: 200 | 400;
    body: {
        received: boolean;
        settled: boolean;
        duplicate: boolean;
        conflict: boolean;
        reason: string;
        orderNsu?: string;
        statusPagamento?: string;
    };
}> {
    if (!params.config.canConfirmPayments) {
        return {
            httpStatus: 400,
            body: {
                received: false,
                settled: false,
                duplicate: false,
                conflict: false,
                reason: 'confirmation_unconfigured',
            },
        };
    }

    let webhook: InfinitePayWebhookPayload;
    try {
        webhook = parseInfinitePayWebhookPayload(params.rawPayload);
    } catch (error) {
        return {
            httpStatus: 400,
            body: {
                received: false,
                settled: false,
                duplicate: false,
                conflict: false,
                reason: error instanceof Error ? error.message : 'invalid_payload',
            },
        };
    }

    try {
        const result = await confirmStoreInfinitePayTransaction({
            repository: params.repository,
            client: params.client,
            config: params.config,
            orderNsu: webhook.order_nsu,
            slug: webhook.invoice_slug,
            transactionNsu: webhook.transaction_nsu,
            receiptUrl: webhook.receipt_url,
            source: 'webhook',
            now: params.now,
        });

        const okToAcknowledge = result.settled || result.duplicate;
        return {
            httpStatus: okToAcknowledge ? 200 : 400,
            body: {
                received: okToAcknowledge,
                settled: result.settled,
                duplicate: result.duplicate,
                conflict: result.conflict,
                reason: result.reason,
                orderNsu: result.order.codigo_pedido,
                statusPagamento: result.order.status_pagamento,
            },
        };
    } catch (error) {
        return {
            httpStatus: 400,
            body: {
                received: false,
                settled: false,
                duplicate: false,
                conflict: error instanceof StoreCheckoutError && error.status === 409,
                reason: error instanceof Error ? error.message : 'webhook_confirmation_error',
                orderNsu: webhook.order_nsu,
            },
        };
    }
}
