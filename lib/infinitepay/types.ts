import type { PaymentMethod, PricedProduct } from '../checkout-pricing.ts';

export class PilotCheckoutError extends Error {
    status: number;

    constructor(message: string, status = 400) {
        super(message);
        this.name = 'PilotCheckoutError';
        this.status = status;
    }
}

export interface InfinitePayLineItem {
    quantity: number;
    price: number;
    description: string;
}

export interface InfinitePayCustomer {
    name?: string;
    email?: string;
    phone_number?: string;
}

export interface InfinitePayAddress {
    cep?: string;
    street?: string;
    neighborhood?: string;
    number?: string;
    complement?: string;
}

export interface InfinitePayLinkOptions {
    assured_installments?: number;
    require_delivery_address?: boolean;
    single_payment?: boolean;
    valid_until?: string;
    payment_methods_enabled?: Array<'credit_card' | 'pix'>;
    discounts?: {
        pix?: number;
        credit_card?: number;
    };
}

export interface InfinitePayCreateLinkRequest {
    handle?: string;
    items: InfinitePayLineItem[];
    order_nsu: string;
    redirect_url?: string;
    webhook_url?: string;
    customer?: InfinitePayCustomer;
    address?: InfinitePayAddress;
    options?: InfinitePayLinkOptions;
}

export interface InfinitePayCreateLinkResponse {
    url: string;
    slug?: string;
}

export interface InfinitePayPaymentCheckRequest {
    handle?: string;
    order_nsu: string;
    transaction_nsu: string;
    slug: string;
}

export interface InfinitePayPaymentCheckResponse {
    success: boolean;
    paid: boolean;
    amount: number;
    paid_amount: number;
    installments?: number;
    capture_method?: string;
}

export interface InfinitePayClient {
    createCheckoutLink(payload: InfinitePayCreateLinkRequest): Promise<InfinitePayCreateLinkResponse>;
    checkPayment(payload: InfinitePayPaymentCheckRequest): Promise<InfinitePayPaymentCheckResponse>;
}

export type InfinitePayMockScenario =
    | 'pending'
    | 'paid_pix'
    | 'paid_credit_card'
    | 'card_underpaid'
    | 'amount_mismatch'
    | 'api_error';

export type PilotMode = 'mock' | 'live';

export interface InfinitePayPilotConfig {
    enabled: boolean;
    mode: PilotMode;
    handle: string | null;
    apiKey: string | null;
    baseUrl: string;
}

export interface PilotCatalogProduct extends PricedProduct {
    nome: string;
    variants?: { tipo: string; opcoes: string[] } | null;
    weight?: number | null;
    pilot_zero_shipping?: boolean;
    max_quantity?: number;
    temporary_pilot_only?: boolean;
}

export interface PilotOrderItem {
    produto_id: number;
    nome: string;
    quantidade: number;
    preco_unitario: number;
    total_item: number;
    variante?: { tipo: string; opcao: string } | null;
}

export interface PilotOrderShippingAddress {
    cep: string;
    freteEscolhido: string;
    prazoDias: number;
    rua?: string;
    numero?: string;
    complemento?: string;
    bairro?: string;
    cidade?: string;
    estado?: string;
}

export interface PilotPaymentConfirmation {
    transaction_nsu: string;
    slug: string;
    capture_method: string | null;
    installments: number | null;
    amount_cents: number;
    paid_amount_cents: number;
    receipt_url: string | null;
    confirmed_at: string;
}

export type PilotOrderPaymentStatus = 'pendente' | 'pago' | 'cancelado';

export interface PilotOrderRecord {
    codigo_pedido: string;
    created_at: string;
    updated_at: string;
    mode: PilotMode;
    cliente_nome: string;
    cliente_email: string | null;
    cliente_telefone: string;
    endereco_entrega: PilotOrderShippingAddress;
    itens: PilotOrderItem[];
    subtotal: number;
    pix_subtotal?: number;
    desconto: number;
    frete: number;
    total: number;
    total_cents: number;
    base_card_total_cents?: number;
    pix_discount_percent?: number;
    expected_pix_total_cents?: number;
    single_payment?: boolean;
    valid_until?: string | null;
    metodo_pagamento: 'pix_ou_cartao' | PaymentMethod;
    status_pagamento: PilotOrderPaymentStatus;
    checkout_url: string | null;
    infinitepay_slug: string | null;
    payment_confirmation: PilotPaymentConfirmation | null;
}

export interface PilotOrderRepository {
    createPendingOrder(order: PilotOrderRecord): Promise<PilotOrderRecord>;
    attachCheckoutLink(
        orderNsu: string,
        link: { checkoutUrl: string; slug: string | null }
    ): Promise<PilotOrderRecord>;
    findOrderByNsu(orderNsu: string): Promise<PilotOrderRecord | null>;
    markOrderPaid(
        orderNsu: string,
        confirmation: PilotPaymentConfirmation
    ): Promise<PilotOrderRecord>;
    listOrders(): Promise<PilotOrderRecord[]>;
}
