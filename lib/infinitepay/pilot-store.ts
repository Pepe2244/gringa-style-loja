import fs from 'node:fs';
import path from 'node:path';
import type { CheckoutItem } from '../checkout-pricing.ts';
import {
    estimateItemWeightKg,
    getNationalFallback,
    parseShippingOptionPrice,
    type ShippingQuoteOption,
} from '../shipping-rates.ts';
import { PILOT_ZERO_SHIPPING_LABEL } from './pricing.ts';
import {
    PilotCheckoutError,
    type PilotCatalogProduct,
    type PilotOrderRecord,
    type PilotOrderRepository,
    type PilotPaymentConfirmation,
} from './types.ts';

export { PILOT_ZERO_SHIPPING_LABEL };

export const PILOT_PIX_TEST_PRODUCT_ID = 999;

export const PILOT_CATALOG_PRODUCTS: PilotCatalogProduct[] = [
    {
        id: 101,
        nome: 'Boné Gringa Style Classic Aba Curva',
        preco: 89.9,
        preco_promocional: null,
        preco_pix: 84.9,
        em_estoque: true,
        weight: 0.3,
        variants: null,
    },
    {
        id: 102,
        nome: 'Luva de Soldador TIG Couro Premium',
        preco: 149.9,
        preco_promocional: 129.9,
        preco_pix: 124.9,
        em_estoque: true,
        weight: 0.35,
        variants: null,
    },
    {
        id: 103,
        nome: 'Camiseta Gringa Style Edição Soldador',
        preco: 119.9,
        preco_promocional: null,
        preco_pix: 110.0,
        em_estoque: true,
        weight: 0.3,
        variants: {
            tipo: 'Tamanho',
            opcoes: ['P', 'M', 'G', 'GG'],
        },
    },
    {
        id: PILOT_PIX_TEST_PRODUCT_ID,
        nome: 'Teste Pix R$ 1,90',
        preco: 2.0,
        preco_promocional: null,
        preco_pix: 1.9,
        em_estoque: true,
        weight: 0.3,
        variants: null,
        pilot_zero_shipping: true,
        max_quantity: 1,
        temporary_pilot_only: true,
    },
];

export interface ResolvedPilotShipping {
    cep: string;
    frete: number;
    freteEscolhido: string;
    prazoDias: number;
    options: ShippingQuoteOption[];
}

export function resolveKnownPilotShipping(params: {
    cep: string;
    freteEscolhido: string;
    items: CheckoutItem[];
    products: PilotCatalogProduct[];
}): ResolvedPilotShipping {
    const cleanCep = (params.cep || '').replace(/\D/g, '');
    if (cleanCep.length !== 8) {
        throw new PilotCheckoutError('CEP de destino inválido. Informe 8 dígitos.', 400);
    }

    const chosenName = (params.freteEscolhido || '').trim();
    if (!chosenName) {
        throw new PilotCheckoutError('Selecione uma opção de frete conhecida.', 400);
    }

    const productMap = new Map(params.products.map((product) => [product.id, product]));
    const isSingleZeroShippingPilotOrder =
        params.items.length === 1 &&
        params.items[0].quantidade === 1 &&
        productMap.get(params.items[0].produto_id)?.pilot_zero_shipping === true;

    if (isSingleZeroShippingPilotOrder) {
        if (chosenName !== PILOT_ZERO_SHIPPING_LABEL) {
            throw new PilotCheckoutError(
                `O item temporário de teste exige a opção "${PILOT_ZERO_SHIPPING_LABEL}".`,
                400
            );
        }
        return {
            cep: cleanCep,
            frete: 0,
            freteEscolhido: PILOT_ZERO_SHIPPING_LABEL,
            prazoDias: 0,
            options: [
                {
                    id: 0,
                    name: PILOT_ZERO_SHIPPING_LABEL,
                    price: '0.00',
                    delivery_time: 0,
                    is_estimate: false,
                },
            ],
        };
    }

    let totalWeight = 0;
    for (const item of params.items) {
        const product = productMap.get(item.produto_id);
        const unitWeight =
            typeof product?.weight === 'number' && Number.isFinite(product.weight) && product.weight > 0
                ? product.weight
                : estimateItemWeightKg(product?.nome || '');
        totalWeight += unitWeight * item.quantidade;
    }

    const normalizedWeight = Math.min(30, Math.max(0.3, totalWeight || 0.8));
    const options = getNationalFallback(cleanCep, normalizedWeight);
    const matched = options.find((option) => option.name === chosenName);
    const parsedPrice = parseShippingOptionPrice(matched);

    if (!matched || parsedPrice === null) {
        throw new PilotCheckoutError(
            'A opção de frete selecionada não é válida para este CEP no piloto.',
            400
        );
    }

    return {
        cep: cleanCep,
        frete: Math.round(parsedPrice * 100) / 100,
        freteEscolhido: matched.name,
        prazoDias: matched.delivery_time,
        options,
    };
}

function cloneOrder(order: PilotOrderRecord): PilotOrderRecord {
    return structuredClone(order);
}

export function createMemoryOrderRepository(
    initialOrders: PilotOrderRecord[] = []
): PilotOrderRepository {
    const store = new Map<string, PilotOrderRecord>(
        initialOrders.map((order) => [order.codigo_pedido, cloneOrder(order)])
    );

    return {
        async createPendingOrder(order: PilotOrderRecord): Promise<PilotOrderRecord> {
            if (store.has(order.codigo_pedido)) {
                throw new PilotCheckoutError('Pedido já registrado com este order_nsu.', 409);
            }
            const copy = cloneOrder(order);
            store.set(copy.codigo_pedido, copy);
            return cloneOrder(copy);
        },

        async attachCheckoutLink(
            orderNsu: string,
            link: { checkoutUrl: string; slug: string | null }
        ): Promise<PilotOrderRecord> {
            const existing = store.get(orderNsu);
            if (!existing) {
                throw new PilotCheckoutError('Pedido não encontrado para anexar link.', 404);
            }
            const updated: PilotOrderRecord = {
                ...cloneOrder(existing),
                checkout_url: link.checkoutUrl,
                infinitepay_slug: link.slug,
                updated_at: new Date().toISOString(),
            };
            store.set(orderNsu, updated);
            return cloneOrder(updated);
        },

        async findOrderByNsu(orderNsu: string): Promise<PilotOrderRecord | null> {
            const existing = store.get(orderNsu);
            return existing ? cloneOrder(existing) : null;
        },

        async markOrderPaid(
            orderNsu: string,
            confirmation: PilotPaymentConfirmation
        ): Promise<PilotOrderRecord> {
            const existing = store.get(orderNsu);
            if (!existing) {
                throw new PilotCheckoutError('Pedido não encontrado.', 404);
            }
            if (existing.status_pagamento === 'cancelado') {
                throw new PilotCheckoutError('Pedido cancelado não pode ser marcado como pago.', 409);
            }
            const updated: PilotOrderRecord = {
                ...cloneOrder(existing),
                status_pagamento: 'pago',
                infinitepay_slug: confirmation.slug || existing.infinitepay_slug,
                payment_confirmation: { ...confirmation },
                updated_at: new Date().toISOString(),
            };
            store.set(orderNsu, updated);
            return cloneOrder(updated);
        },

        async listOrders(): Promise<PilotOrderRecord[]> {
            return Array.from(store.values())
                .map(cloneOrder)
                .sort((a, b) => b.created_at.localeCompare(a.created_at));
        },
    };
}

export function createLocalFileOrderRepository(filePath: string): PilotOrderRepository {
    const resolvedPath = path.resolve(filePath);

    const readAll = (): PilotOrderRecord[] => {
        if (!fs.existsSync(resolvedPath)) return [];
        const raw = fs.readFileSync(resolvedPath, 'utf8').trim();
        if (!raw) return [];
        const parsed = JSON.parse(raw) as unknown;
        if (!Array.isArray(parsed)) return [];
        return parsed as PilotOrderRecord[];
    };

    const writeAll = (orders: PilotOrderRecord[]): void => {
        const dir = path.dirname(resolvedPath);
        fs.mkdirSync(dir, { recursive: true });
        const tmpPath = `${resolvedPath}.${process.pid}.${Date.now()}.tmp`;
        fs.writeFileSync(tmpPath, JSON.stringify(orders, null, 2), 'utf8');
        fs.renameSync(tmpPath, resolvedPath);
    };

    return {
        async createPendingOrder(order: PilotOrderRecord): Promise<PilotOrderRecord> {
            const orders = readAll();
            if (orders.some((item) => item.codigo_pedido === order.codigo_pedido)) {
                throw new PilotCheckoutError('Pedido já registrado com este order_nsu.', 409);
            }
            const copy = cloneOrder(order);
            orders.push(copy);
            writeAll(orders);
            return cloneOrder(copy);
        },

        async attachCheckoutLink(
            orderNsu: string,
            link: { checkoutUrl: string; slug: string | null }
        ): Promise<PilotOrderRecord> {
            const orders = readAll();
            const index = orders.findIndex((item) => item.codigo_pedido === orderNsu);
            if (index === -1) {
                throw new PilotCheckoutError('Pedido não encontrado para anexar link.', 404);
            }
            const updated: PilotOrderRecord = {
                ...cloneOrder(orders[index]),
                checkout_url: link.checkoutUrl,
                infinitepay_slug: link.slug,
                updated_at: new Date().toISOString(),
            };
            orders[index] = updated;
            writeAll(orders);
            return cloneOrder(updated);
        },

        async findOrderByNsu(orderNsu: string): Promise<PilotOrderRecord | null> {
            const found = readAll().find((item) => item.codigo_pedido === orderNsu);
            return found ? cloneOrder(found) : null;
        },

        async markOrderPaid(
            orderNsu: string,
            confirmation: PilotPaymentConfirmation
        ): Promise<PilotOrderRecord> {
            const orders = readAll();
            const index = orders.findIndex((item) => item.codigo_pedido === orderNsu);
            if (index === -1) {
                throw new PilotCheckoutError('Pedido não encontrado.', 404);
            }
            if (orders[index].status_pagamento === 'cancelado') {
                throw new PilotCheckoutError('Pedido cancelado não pode ser marcado como pago.', 409);
            }
            const updated: PilotOrderRecord = {
                ...cloneOrder(orders[index]),
                status_pagamento: 'pago',
                infinitepay_slug: confirmation.slug || orders[index].infinitepay_slug,
                payment_confirmation: { ...confirmation },
                updated_at: new Date().toISOString(),
            };
            orders[index] = updated;
            writeAll(orders);
            return cloneOrder(updated);
        },

        async listOrders(): Promise<PilotOrderRecord[]> {
            return readAll()
                .map(cloneOrder)
                .sort((a, b) => b.created_at.localeCompare(a.created_at));
        },
    };
}
