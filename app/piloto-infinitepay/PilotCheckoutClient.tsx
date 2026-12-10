'use client';

import React, { useMemo, useState } from 'react';
import { getUnitPrice, roundCurrency } from '@/lib/checkout-pricing';
import {
    estimateItemWeightKg,
    getNationalFallback,
    parseShippingOptionPrice,
    type ShippingQuoteOption,
} from '@/lib/shipping-rates';
import {
    PILOT_ZERO_SHIPPING_LABEL,
    computeInfinitePayDiscountedTotalCents,
    deriveCatalogPixDiscountPercent,
} from '@/lib/infinitepay/pricing';
import type {
    InfinitePayCreateLinkRequest,
    InfinitePayMockScenario,
    InfinitePayPaymentCheckResponse,
    PilotCatalogProduct,
    PilotMode,
    PilotOrderRecord,
} from '@/lib/infinitepay/types';

interface RedirectParams {
    order_nsu: string;
    transaction_nsu: string;
    slug: string;
    capture_method: string;
    receipt_url: string;
}

interface PilotCheckoutClientProps {
    initialMode: PilotMode;
    handleConfigured: boolean;
    apiKeyConfigured: boolean;
    products: PilotCatalogProduct[];
    defaultShippingOptions: ShippingQuoteOption[];
    initialOrders: PilotOrderRecord[];
    redirectParams: RedirectParams;
}

function formatBrl(value: number): string {
    return value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

export default function PilotCheckoutClient({
    initialMode,
    handleConfigured,
    apiKeyConfigured,
    products,
    defaultShippingOptions,
    initialOrders,
    redirectParams,
}: PilotCheckoutClientProps) {
    const firstProduct = products[0];
    const [selectedProductId, setSelectedProductId] = useState<number>(firstProduct?.id ?? 101);
    const [quantity, setQuantity] = useState<number>(1);
    const [variantOption, setVariantOption] = useState<string>(
        firstProduct?.variants?.opcoes[0] ?? ''
    );
    const [pixPricingMode, setPixPricingMode] = useState<'catalog_pix' | 'manual_override' | 'none'>(
        initialMode === 'mock' || apiKeyConfigured ? 'catalog_pix' : 'none'
    );
    const [manualPixDiscount, setManualPixDiscount] = useState<string>('4.40');
    const [cep, setCep] = useState<string>('18207185');
    const [freteEscolhido, setFreteEscolhido] = useState<string>(
        defaultShippingOptions[0]?.name ?? 'PAC (Correios)'
    );
    const [clienteNome, setClienteNome] = useState<string>('Pedro Teste Piloto');
    const [clienteTelefone, setClienteTelefone] = useState<string>('15998092548');
    const [clienteEmail, setClienteEmail] = useState<string>('piloto@gringastylebr.com.br');

    const [orders, setOrders] = useState<PilotOrderRecord[]>(initialOrders);
    const [lastCheckoutPayload, setLastCheckoutPayload] =
        useState<InfinitePayCreateLinkRequest | null>(null);
    const [activeOrder, setActiveOrder] = useState<PilotOrderRecord | null>(
        () =>
            initialOrders.find((o) => o.codigo_pedido === redirectParams.order_nsu) ??
            initialOrders[0] ??
            null
    );

    const [confirmOrderNsu, setConfirmOrderNsu] = useState<string>(
        redirectParams.order_nsu || initialOrders[0]?.codigo_pedido || ''
    );
    const [confirmSlug, setConfirmSlug] = useState<string>(
        redirectParams.slug ||
            initialOrders.find((o) => o.codigo_pedido === redirectParams.order_nsu)
                ?.infinitepay_slug ||
            initialOrders[0]?.infinitepay_slug ||
            ''
    );
    const [confirmTransactionNsu, setConfirmTransactionNsu] = useState<string>(
        redirectParams.transaction_nsu || ''
    );
    const [confirmReceiptUrl, setConfirmReceiptUrl] = useState<string>(
        redirectParams.receipt_url || ''
    );

    const [isCreating, setIsCreating] = useState<boolean>(false);
    const [isConfirming, setIsConfirming] = useState<boolean>(false);
    const [errorMessage, setErrorMessage] = useState<string | null>(null);
    const [statusMessage, setStatusMessage] = useState<string | null>(null);
    const [lastCheckResponse, setLastCheckResponse] =
        useState<InfinitePayPaymentCheckResponse | null>(null);

    const selectedProduct = useMemo(
        () => products.find((p) => p.id === selectedProductId) ?? products[0],
        [products, selectedProductId]
    );

    const previewSummary = useMemo(() => {
        const cleanCep = cep.replace(/\D/g, '');
        const unitCardPrice = selectedProduct
            ? getUnitPrice(selectedProduct, 'cartao_credito')
            : 0;
        const unitPixPrice = selectedProduct ? getUnitPrice(selectedProduct, 'pix') : 0;
        const subtotal = roundCurrency(unitCardPrice * quantity);
        const pixSubtotal = roundCurrency(unitPixPrice * quantity);
        const unitWeight =
            typeof selectedProduct?.weight === 'number' && selectedProduct.weight > 0
                ? selectedProduct.weight
                : estimateItemWeightKg(selectedProduct?.nome || '');
        const totalWeight = Math.min(30, Math.max(0.3, unitWeight * quantity));
        const isZeroShippingPilotProduct = selectedProduct?.pilot_zero_shipping === true;
        const options = isZeroShippingPilotProduct
            ? [
                  {
                      id: 0,
                      name: PILOT_ZERO_SHIPPING_LABEL,
                      price: '0.00',
                      delivery_time: 0,
                      is_estimate: false,
                  },
              ]
            : cleanCep.length === 8
              ? getNationalFallback(cleanCep, totalWeight)
              : defaultShippingOptions;
        const matched = options.find((opt) => opt.name === freteEscolhido) ?? options[0];
        const frete = isZeroShippingPilotProduct ? 0 : (parseShippingOptionPrice(matched) ?? 0);
        const totalBase = roundCurrency(subtotal + frete);
        const totalBaseCents = Math.round(totalBase * 100);
        const catalogPixTotalCents = Math.round(roundCurrency(pixSubtotal + frete) * 100);
        const derivedCatalogPercent =
            pixPricingMode === 'catalog_pix'
                ? deriveCatalogPixDiscountPercent(totalBaseCents, catalogPixTotalCents)
                : null;
        const catalogPixExactUnsupported =
            pixPricingMode === 'catalog_pix' && derivedCatalogPercent === null;
        const manualPct = Number(manualPixDiscount.replace(',', '.'));
        const totalPixExpected =
            pixPricingMode === 'catalog_pix'
                ? catalogPixTotalCents / 100
                : pixPricingMode === 'manual_override'
                  ? computeInfinitePayDiscountedTotalCents(totalBaseCents, manualPct) / 100
                  : totalBase;
        const equivalentDiscountPercent =
            pixPricingMode === 'catalog_pix' && derivedCatalogPercent !== null
                ? derivedCatalogPercent
                : pixPricingMode === 'manual_override' &&
                    Number.isFinite(manualPct) &&
                    manualPct > 0 &&
                    manualPct < 100
                  ? Math.round(manualPct * 100) / 100
                  : 0;

        return {
            unitCardPrice,
            subtotal,
            pixSubtotal,
            frete,
            totalBase,
            totalPixExpected,
            equivalentDiscountPercent,
            catalogPixExactUnsupported,
            options,
            hasValidCep: cleanCep.length === 8,
        };
    }, [
        cep,
        defaultShippingOptions,
        freteEscolhido,
        manualPixDiscount,
        pixPricingMode,
        quantity,
        selectedProduct,
    ]);

    const handleProductChange = (nextId: number) => {
        setSelectedProductId(nextId);
        const found = products.find((p) => p.id === nextId);
        setVariantOption(found?.variants?.opcoes[0] ?? '');
        if (found?.pilot_zero_shipping) {
            setQuantity(1);
            setFreteEscolhido(PILOT_ZERO_SHIPPING_LABEL);
            if (initialMode === 'mock' || apiKeyConfigured) {
                setPixPricingMode('catalog_pix');
            }
        } else if (freteEscolhido === PILOT_ZERO_SHIPPING_LABEL) {
            setFreteEscolhido(defaultShippingOptions[0]?.name ?? 'PAC (Correios)');
        }
    };

    const refreshOrders = async () => {
        const res = await fetch('/api/pilot/infinitepay/orders', { cache: 'no-store' });
        if (!res.ok) return;
        const data = (await res.json()) as { orders?: PilotOrderRecord[] };
        if (Array.isArray(data.orders)) {
            setOrders(data.orders);
        }
    };

    const handleCreateOrder = async (e: React.FormEvent) => {
        e.preventDefault();
        setErrorMessage(null);
        setStatusMessage(null);
        setLastCheckResponse(null);
        setIsCreating(true);

        try {
            const itemPayload = {
                produto_id: selectedProduct.id,
                quantidade: quantity,
                ...(selectedProduct.variants
                    ? {
                          variante: {
                              tipo: selectedProduct.variants.tipo,
                              opcao: variantOption || selectedProduct.variants.opcoes[0],
                          },
                      }
                    : {}),
            };

            const manualPct = Number(manualPixDiscount.replace(',', '.'));
            const res = await fetch('/api/pilot/infinitepay/checkout', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    clienteNome,
                    clienteTelefone,
                    clienteEmail: clienteEmail || null,
                    enderecoEntrega: {
                        cep,
                        freteEscolhido,
                    },
                    itens: [itemPayload],
                    preserveCatalogPixPrice: pixPricingMode === 'catalog_pix',
                    ...(pixPricingMode === 'manual_override'
                        ? { pixDiscountPercent: manualPct }
                        : { pixDiscountPercent: 0 }),
                }),
            });

            const data = await res.json();
            if (!res.ok) {
                throw new Error(data.error || 'Falha ao criar pedido do piloto.');
            }

            const createdOrder = data.order as PilotOrderRecord;
            setActiveOrder(createdOrder);
            setLastCheckoutPayload(data.infinitePayPayload as InfinitePayCreateLinkRequest);
            setConfirmOrderNsu(createdOrder.codigo_pedido);
            setConfirmSlug(createdOrder.infinitepay_slug || '');
            setConfirmTransactionNsu(
                initialMode === 'mock'
                    ? `tx-mock-${createdOrder.codigo_pedido.toLowerCase()}`
                    : ''
            );
            setConfirmReceiptUrl('');
            setStatusMessage(
                `Pedido ${createdOrder.codigo_pedido} registrado como PENDENTE (base do link: ${formatBrl(createdOrder.total)}).`
            );
            await refreshOrders();
        } catch (err) {
            setErrorMessage(err instanceof Error ? err.message : 'Erro inesperado.');
        } finally {
            setIsCreating(false);
        }
    };

    const runPaymentCheck = async (mockScenario?: InfinitePayMockScenario) => {
        setErrorMessage(null);
        setStatusMessage(null);
        setIsConfirming(true);

        try {
            const effectiveTx =
                confirmTransactionNsu.trim() ||
                (initialMode === 'mock' && confirmOrderNsu
                    ? `tx-mock-${confirmOrderNsu.toLowerCase()}`
                    : '');

            const res = await fetch('/api/pilot/infinitepay/confirm', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    orderNsu: confirmOrderNsu.trim(),
                    transactionNsu: effectiveTx,
                    slug: confirmSlug.trim(),
                    receiptUrl: confirmReceiptUrl.trim() || null,
                    ...(initialMode === 'mock' && mockScenario ? { mockScenario } : {}),
                }),
            });

            const data = await res.json();
            if (!res.ok) {
                throw new Error(data.error || 'Erro ao consultar payment_check.');
            }

            if (!confirmTransactionNsu && effectiveTx) {
                setConfirmTransactionNsu(effectiveTx);
            }

            setLastCheckResponse(data.paymentCheck ?? null);
            const updatedOrder = data.order as PilotOrderRecord;
            setActiveOrder(updatedOrder);

            if (data.paid) {
                const methodLabel =
                    data.paymentCheck?.capture_method ||
                    updatedOrder.payment_confirmation?.capture_method ||
                    'desconhecido';
                setStatusMessage(
                    data.alreadyPaid
                        ? `Pedido ${updatedOrder.codigo_pedido} já estava confirmado como PAGO.`
                        : `Pagamento (${methodLabel}) confirmado via payment_check! Pedido ${updatedOrder.codigo_pedido} marcado como PAGO.`
                );
            } else if (data.reason === 'payment_method_mismatch') {
                setStatusMessage(
                    `Método incompatível: pedido legado com preço de Pix não pode ser quitado por cartão. Pedido ${updatedOrder.codigo_pedido} permanece PENDENTE.`
                );
            } else if (data.reason === 'amount_mismatch') {
                setStatusMessage(
                    `Divergência de valor detectada no payment_check. Pedido ${updatedOrder.codigo_pedido} permanece PENDENTE.`
                );
            } else {
                setStatusMessage(
                    `payment_check retornou não pago. Pedido ${updatedOrder.codigo_pedido} permanece PENDENTE.`
                );
            }

            await refreshOrders();
        } catch (err) {
            setErrorMessage(err instanceof Error ? err.message : 'Erro ao confirmar pagamento.');
        } finally {
            setIsConfirming(false);
        }
    };

    const loadOrderIntoPanel = (order: PilotOrderRecord) => {
        setActiveOrder(order);
        setConfirmOrderNsu(order.codigo_pedido);
        setConfirmSlug(order.infinitepay_slug || '');
        setConfirmTransactionNsu(
            order.payment_confirmation?.transaction_nsu ||
                (order.mode === 'mock' ? `tx-mock-${order.codigo_pedido.toLowerCase()}` : '')
        );
        setConfirmReceiptUrl(order.payment_confirmation?.receipt_url || '');
        setLastCheckResponse(null);
        setErrorMessage(null);
        setStatusMessage(null);
    };

    return (
        <main className="mx-auto max-w-5xl px-4 py-10 text-neutral-100">
            <div className="mb-8 rounded-xl border border-amber-500/40 bg-neutral-900/90 p-6">
                <div className="flex flex-wrap items-center justify-between gap-4">
                    <div>
                        <p className="text-xs font-semibold uppercase tracking-widest text-amber-400">
                            Ambiente Isolado Local — Sem Deploy / WhatsApp Preservado
                        </p>
                        <h1 className="mt-1 text-3xl font-bold text-white">
                            Piloto Checkout Integrado InfinitePay
                        </h1>
                        <p className="mt-2 text-sm text-neutral-300">
                            O link InfinitePay sempre aceita cartão e Pix, portanto os itens são
                            sempre enviados no preço-base de cartão/padrão (o cartão nunca herda
                            preço de Pix). O pedido nasce{' '}
                            <code className="rounded bg-neutral-800 px-1.5 py-0.5 text-amber-300">
                                pendente
                            </code>{' '}
                            e só muda para{' '}
                            <code className="rounded bg-neutral-800 px-1.5 py-0.5 text-emerald-300">
                                pago
                            </code>{' '}
                            após validação em{' '}
                            <code className="rounded bg-neutral-800 px-1.5 py-0.5 text-sky-300">
                                payment_check
                            </code>
                            .
                        </p>
                    </div>
                    <div className="flex flex-col items-end gap-1 text-xs">
                        <span
                            className={`rounded-full px-3 py-1 font-semibold uppercase ${
                                initialMode === 'mock'
                                    ? 'border border-sky-500/40 bg-sky-500/20 text-sky-300'
                                    : 'border border-emerald-500/40 bg-emerald-500/20 text-emerald-300'
                            }`}
                        >
                            Modo: {initialMode === 'mock' ? 'Simulado (Mock)' : 'Live InfinitePay'}
                        </span>
                        <span className="text-neutral-400">
                            Handle: {handleConfigured ? 'Configurada' : 'Não configurada'} | API Key:{' '}
                            {apiKeyConfigured ? 'Configurada' : 'Não usada'}
                        </span>
                    </div>
                </div>
            </div>

            {(redirectParams.order_nsu || redirectParams.slug || redirectParams.transaction_nsu) && (
                <div className="mb-6 rounded-lg border border-sky-500/40 bg-sky-950/40 p-4 text-sm text-sky-200">
                    <p>
                        Retorno da InfinitePay detectado na URL. Os parâmetros recebidos foram
                        preservados abaixo, mas o pedido só é marcado como pago após executar{' '}
                        <code>payment_check</code> no servidor:
                    </p>
                    <p className="mt-1 font-mono text-xs text-sky-100">
                        order_nsu: {redirectParams.order_nsu ? 'recebido' : 'ausente'} | slug:{' '}
                        {redirectParams.slug ? 'recebido' : 'ausente'} | transaction_nsu:{' '}
                        {redirectParams.transaction_nsu ? 'recebido' : 'ausente'}
                    </p>
                </div>
            )}

            {errorMessage && (
                <div className="mb-6 rounded-lg border border-red-500/50 bg-red-950/50 p-4 text-sm text-red-200">
                    {errorMessage}
                </div>
            )}

            {statusMessage && (
                <div className="mb-6 rounded-lg border border-emerald-500/50 bg-emerald-950/40 p-4 text-sm text-emerald-200">
                    {statusMessage}
                </div>
            )}

            <div className="grid gap-6 md:grid-cols-2">
                <section className="rounded-xl border border-neutral-800 bg-neutral-900 p-6">
                    <h2 className="mb-4 text-xl font-semibold text-white">
                        1. Criar Pedido Pendente + Link
                    </h2>
                    <form onSubmit={handleCreateOrder} className="space-y-4 text-sm">
                        <div>
                            <label className="mb-1 block text-neutral-300">Produto do Piloto</label>
                            <select
                                value={selectedProductId}
                                onChange={(e) => handleProductChange(Number(e.target.value))}
                                className="w-full rounded-lg border border-neutral-700 bg-neutral-950 px-3 py-2 text-white"
                            >
                                {products.map((product) => (
                                    <option key={product.id} value={product.id}>
                                        {product.nome} — Base cartão:{' '}
                                        {formatBrl(product.preco_promocional ?? product.preco)}
                                    </option>
                                ))}
                            </select>
                        </div>

                        {selectedProduct?.variants && (
                            <div>
                                <label className="mb-1 block text-neutral-300">
                                    {selectedProduct.variants.tipo}
                                </label>
                                <select
                                    value={variantOption}
                                    onChange={(e) => setVariantOption(e.target.value)}
                                    className="w-full rounded-lg border border-neutral-700 bg-neutral-950 px-3 py-2 text-white"
                                >
                                    {selectedProduct.variants.opcoes.map((opt) => (
                                        <option key={opt} value={opt}>
                                            {opt}
                                        </option>
                                    ))}
                                </select>
                            </div>
                        )}

                        <div className="grid grid-cols-2 gap-3">
                            <div>
                                <label className="mb-1 block text-neutral-300">Quantidade</label>
                                <input
                                    type="number"
                                    min={1}
                                    max={selectedProduct?.max_quantity ?? 10}
                                    disabled={selectedProduct?.max_quantity === 1}
                                    value={selectedProduct?.max_quantity === 1 ? 1 : quantity}
                                    onChange={(e) => {
                                        const cap = selectedProduct?.max_quantity ?? 10;
                                        setQuantity(
                                            Math.min(cap, Math.max(1, Number(e.target.value) || 1))
                                        );
                                    }}
                                    className="w-full rounded-lg border border-neutral-700 bg-neutral-950 px-3 py-2 text-white disabled:opacity-70"
                                />
                            </div>
                            <div>
                                <label className="mb-1 block text-neutral-300">
                                    Preço Pix InfinitePay
                                </label>
                                <select
                                    value={pixPricingMode}
                                    onChange={(e) => {
                                        const val = e.target.value;
                                        setPixPricingMode(
                                            val === 'catalog_pix' || val === 'manual_override'
                                                ? val
                                                : 'none'
                                        );
                                    }}
                                    className="w-full rounded-lg border border-neutral-700 bg-neutral-950 px-3 py-2 text-white"
                                >
                                    {(initialMode === 'mock' || apiKeyConfigured) && (
                                        <option value="catalog_pix">
                                            Preservar preço Pix do catálogo (frete integral)
                                        </option>
                                    )}
                                    {(initialMode === 'mock' || apiKeyConfigured) && (
                                        <option value="manual_override">
                                            Teste pontual: % manual só no Pix (ex.: 4,40%)
                                        </option>
                                    )}
                                    <option value="none">0% (Link básico sem API Key)</option>
                                </select>
                            </div>
                        </div>

                        {pixPricingMode === 'manual_override' && (
                            <div>
                                <label className="mb-1 block text-neutral-300">
                                    % manual só no Pix (teste pontual sem alterar catálogo)
                                </label>
                                <input
                                    type="number"
                                    step="0.01"
                                    min="0.01"
                                    max="99.99"
                                    value={manualPixDiscount}
                                    onChange={(e) => setManualPixDiscount(e.target.value)}
                                    className="w-full rounded-lg border border-neutral-700 bg-neutral-950 px-3 py-2 text-white"
                                />
                            </div>
                        )}

                        <div className="grid grid-cols-2 gap-3">
                            <div>
                                <label className="mb-1 block text-neutral-300">CEP</label>
                                <input
                                    type="text"
                                    value={cep}
                                    onChange={(e) => setCep(e.target.value)}
                                    className="w-full rounded-lg border border-neutral-700 bg-neutral-950 px-3 py-2 text-white"
                                />
                            </div>
                            <div>
                                <label className="mb-1 block text-neutral-300">Frete Conhecido</label>
                                <select
                                    value={freteEscolhido}
                                    onChange={(e) => setFreteEscolhido(e.target.value)}
                                    className="w-full rounded-lg border border-neutral-700 bg-neutral-950 px-3 py-2 text-white"
                                >
                                    {previewSummary.options.map((opt) => (
                                        <option key={opt.id} value={opt.name}>
                                            {opt.name}
                                        </option>
                                    ))}
                                </select>
                            </div>
                        </div>

                        <div className="rounded-lg border border-neutral-800 bg-neutral-950 p-3 text-xs text-neutral-300">
                            <p className="font-semibold text-neutral-100">
                                Prévia antes da cobrança (preço-base do link)
                            </p>
                            <p className="mt-1">
                                Produto (base cartão): {formatBrl(previewSummary.subtotal)} + Frete:{' '}
                                {formatBrl(previewSummary.frete)} ={' '}
                                <strong className="text-white">
                                    {formatBrl(previewSummary.totalBase)}
                                </strong>
                            </p>
                            <p className="mt-1 text-neutral-400">
                                Cartão: base {formatBrl(previewSummary.totalBase)} (antes de
                                eventuais taxas de parcelamento) | Pix esperado:{' '}
                                <strong className="text-emerald-300">
                                    {formatBrl(previewSummary.totalPixExpected)}
                                </strong>
                                {pixPricingMode === 'catalog_pix' &&
                                    !previewSummary.catalogPixExactUnsupported &&
                                    previewSummary.equivalentDiscountPercent > 0 &&
                                    ` (${previewSummary.equivalentDiscountPercent.toFixed(2).replace('.', ',')}% p/ manter frete integral)`}
                                {!previewSummary.hasValidCep && ' — informe um CEP de 8 dígitos'}
                            </p>
                            {previewSummary.catalogPixExactUnsupported && (
                                <p className="mt-1 font-medium text-amber-300">
                                    Atenção: nenhum percentual de 2 casas decimais reproduz
                                    exatamente o preço Pix deste carrinho na InfinitePay. O link
                                    com desconto será bloqueado (não gerado).
                                </p>
                            )}
                            {(initialMode === 'mock' || apiKeyConfigured) && (
                                <p className="mt-1 text-neutral-400">
                                    Uso único (<code>single_payment: true</code>) | Vencimento
                                    curto: 30 min (<code>valid_until</code>)
                                </p>
                            )}
                        </div>

                        <div>
                            <label className="mb-1 block text-neutral-300">Nome do Cliente</label>
                            <input
                                type="text"
                                value={clienteNome}
                                onChange={(e) => setClienteNome(e.target.value)}
                                className="w-full rounded-lg border border-neutral-700 bg-neutral-950 px-3 py-2 text-white"
                            />
                        </div>

                        <div className="grid grid-cols-2 gap-3">
                            <div>
                                <label className="mb-1 block text-neutral-300">Telefone</label>
                                <input
                                    type="text"
                                    value={clienteTelefone}
                                    onChange={(e) => setClienteTelefone(e.target.value)}
                                    className="w-full rounded-lg border border-neutral-700 bg-neutral-950 px-3 py-2 text-white"
                                />
                            </div>
                            <div>
                                <label className="mb-1 block text-neutral-300">E-mail</label>
                                <input
                                    type="email"
                                    value={clienteEmail}
                                    onChange={(e) => setClienteEmail(e.target.value)}
                                    className="w-full rounded-lg border border-neutral-700 bg-neutral-950 px-3 py-2 text-white"
                                />
                            </div>
                        </div>

                        <button
                            type="submit"
                            disabled={isCreating}
                            className="w-full rounded-lg bg-amber-500 px-4 py-2.5 font-semibold text-neutral-950 transition hover:bg-amber-400 disabled:opacity-50"
                        >
                            {isCreating
                                ? 'Calculando e gerando link...'
                                : 'Registrar Pedido Pendente e Gerar Link'}
                        </button>
                    </form>
                </section>

                <section className="rounded-xl border border-neutral-800 bg-neutral-900 p-6">
                    <h2 className="mb-4 text-xl font-semibold text-white">
                        2. Confirmar via payment_check
                    </h2>
                    <div className="space-y-3 text-sm">
                        <div>
                            <label className="mb-1 block text-neutral-300">order_nsu</label>
                            <input
                                type="text"
                                value={confirmOrderNsu}
                                onChange={(e) => setConfirmOrderNsu(e.target.value)}
                                placeholder="GS-PILOT-..."
                                className="w-full rounded-lg border border-neutral-700 bg-neutral-950 px-3 py-2 text-white"
                            />
                        </div>
                        <div>
                            <label className="mb-1 block text-neutral-300">
                                slug (fatura InfinitePay)
                            </label>
                            <input
                                type="text"
                                value={confirmSlug}
                                onChange={(e) => setConfirmSlug(e.target.value)}
                                placeholder="mock-slug-..."
                                className="w-full rounded-lg border border-neutral-700 bg-neutral-950 px-3 py-2 text-white"
                            />
                        </div>
                        <div>
                            <label className="mb-1 block text-neutral-300">transaction_nsu</label>
                            <input
                                type="text"
                                value={confirmTransactionNsu}
                                onChange={(e) => setConfirmTransactionNsu(e.target.value)}
                                placeholder="UUID da transação"
                                className="w-full rounded-lg border border-neutral-700 bg-neutral-950 px-3 py-2 text-white"
                            />
                        </div>
                        <div>
                            <label className="mb-1 block text-neutral-300">
                                receipt_url (opcional)
                            </label>
                            <input
                                type="text"
                                value={confirmReceiptUrl}
                                onChange={(e) => setConfirmReceiptUrl(e.target.value)}
                                placeholder="https://..."
                                className="w-full rounded-lg border border-neutral-700 bg-neutral-950 px-3 py-2 text-white"
                            />
                        </div>

                        {initialMode === 'mock' ? (
                            <div className="grid grid-cols-2 gap-2 pt-2">
                                <button
                                    type="button"
                                    disabled={isConfirming || !confirmOrderNsu}
                                    onClick={() => runPaymentCheck('pending')}
                                    className="rounded-lg border border-neutral-700 bg-neutral-800 px-3 py-2 text-xs font-medium text-neutral-200 hover:bg-neutral-700 disabled:opacity-50"
                                >
                                    Simular Pendente
                                </button>
                                <button
                                    type="button"
                                    disabled={isConfirming || !confirmOrderNsu}
                                    onClick={() => runPaymentCheck('paid_pix')}
                                    className="rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                                >
                                    Simular Pago (Pix)
                                </button>
                                <button
                                    type="button"
                                    disabled={isConfirming || !confirmOrderNsu}
                                    onClick={() => runPaymentCheck('paid_credit_card')}
                                    className="rounded-lg bg-emerald-700 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-600 disabled:opacity-50"
                                >
                                    Simular Pago (Cartão 3x)
                                </button>
                                <button
                                    type="button"
                                    disabled={isConfirming || !confirmOrderNsu}
                                    onClick={() => runPaymentCheck('amount_mismatch')}
                                    className="rounded-lg border border-amber-500/40 bg-amber-950/50 px-3 py-2 text-xs font-medium text-amber-200 hover:bg-amber-900/50 disabled:opacity-50"
                                >
                                    Simular Divergência
                                </button>
                            </div>
                        ) : (
                            <button
                                type="button"
                                disabled={
                                    isConfirming ||
                                    !confirmOrderNsu ||
                                    !confirmSlug ||
                                    !confirmTransactionNsu
                                }
                                onClick={() => runPaymentCheck()}
                                className="w-full rounded-lg bg-emerald-600 px-4 py-2.5 font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                            >
                                {isConfirming
                                    ? 'Consultando InfinitePay...'
                                    : 'Confirmar Pagamento com payment_check'}
                            </button>
                        )}
                    </div>

                    {activeOrder && (
                        <div className="mt-5 rounded-lg border border-neutral-800 bg-neutral-950 p-4 text-xs">
                            <div className="flex items-center justify-between">
                                <span className="font-semibold text-neutral-200">
                                    {activeOrder.codigo_pedido}
                                </span>
                                <span
                                    className={`rounded-full px-2.5 py-0.5 font-semibold uppercase ${
                                        activeOrder.status_pagamento === 'pago'
                                            ? 'bg-emerald-500/20 text-emerald-300'
                                            : 'bg-amber-500/20 text-amber-300'
                                    }`}
                                >
                                    {activeOrder.status_pagamento}
                                </span>
                            </div>
                            <p className="mt-2 text-neutral-400">
                                Subtotal Cartão: {formatBrl(activeOrder.subtotal)} | Frete (
                                {activeOrder.endereco_entrega.freteEscolhido}):{' '}
                                {formatBrl(activeOrder.frete)} | Total base Cartão:{' '}
                                <strong className="text-white">
                                    {formatBrl(activeOrder.total)}
                                </strong>{' '}
                                ({activeOrder.total_cents} centavos) | Pix esperado:{' '}
                                <strong className="text-emerald-300">
                                    {formatBrl(
                                        (activeOrder.expected_pix_total_cents ??
                                            activeOrder.total_cents) / 100
                                    )}
                                </strong>
                            </p>
                            {activeOrder.single_payment && (
                                <p className="mt-1 text-neutral-400">
                                    Uso único: Sim
                                    {activeOrder.valid_until
                                        ? ` | Válido até: ${new Date(activeOrder.valid_until).toLocaleString('pt-BR')}`
                                        : ''}
                                </p>
                            )}
                            {activeOrder.payment_confirmation && (
                                <p className="mt-1 text-emerald-300">
                                    Confirmado: {activeOrder.payment_confirmation.capture_method || 'n/a'}{' '}
                                    | amount: {activeOrder.payment_confirmation.amount_cents} centavos
                                    | paid_amount:{' '}
                                    {activeOrder.payment_confirmation.paid_amount_cents} centavos (
                                    {formatBrl(
                                        activeOrder.payment_confirmation.paid_amount_cents / 100
                                    )}
                                    )
                                </p>
                            )}
                            {activeOrder.checkout_url && (
                                <p className="mt-2 break-all text-sky-300">
                                    Link:{' '}
                                    <a
                                        href={activeOrder.checkout_url}
                                        target="_blank"
                                        rel="noreferrer"
                                        className="underline"
                                    >
                                        {activeOrder.checkout_url}
                                    </a>
                                </p>
                            )}
                            {lastCheckResponse && (
                                <div className="mt-3 space-y-2">
                                    <div className="rounded border border-neutral-700 bg-neutral-900 p-3 text-xs text-neutral-200">
                                        <p className="font-semibold text-white">
                                            Resultado do payment_check
                                        </p>
                                        <div className="mt-1.5 grid grid-cols-2 gap-x-4 gap-y-1">
                                            <span>
                                                success:{' '}
                                                <strong>{String(lastCheckResponse.success)}</strong>
                                            </span>
                                            <span>
                                                paid:{' '}
                                                <strong>{String(lastCheckResponse.paid)}</strong>
                                            </span>
                                            <span>
                                                capture_method:{' '}
                                                <strong>
                                                    {lastCheckResponse.capture_method ?? '—'}
                                                </strong>
                                            </span>
                                            <span>
                                                status final no piloto:{' '}
                                                <strong>{activeOrder.status_pagamento}</strong>
                                            </span>
                                            <span>
                                                amount:{' '}
                                                <strong>
                                                    {lastCheckResponse.amount} centavos (
                                                    {formatBrl(lastCheckResponse.amount / 100)})
                                                </strong>
                                            </span>
                                            <span>
                                                paid_amount:{' '}
                                                <strong>
                                                    {lastCheckResponse.paid_amount} centavos (
                                                    {formatBrl(lastCheckResponse.paid_amount / 100)})
                                                </strong>
                                            </span>
                                        </div>
                                    </div>
                                    <pre className="overflow-x-auto rounded bg-neutral-900 p-2 text-[11px] text-neutral-300">
                                        {JSON.stringify(lastCheckResponse, null, 2)}
                                    </pre>
                                </div>
                            )}
                            {lastCheckoutPayload && (
                                <details className="mt-3">
                                    <summary className="cursor-pointer text-neutral-400">
                                        Payload enviado para /links
                                    </summary>
                                    <pre className="mt-2 overflow-x-auto rounded bg-neutral-900 p-2 text-[11px] text-neutral-300">
                                        {JSON.stringify(lastCheckoutPayload, null, 2)}
                                    </pre>
                                </details>
                            )}
                        </div>
                    )}
                </section>
            </div>

            <section className="mt-8 rounded-xl border border-neutral-800 bg-neutral-900 p-6">
                <div className="mb-4 flex items-center justify-between">
                    <h2 className="text-xl font-semibold text-white">
                        Pedidos Locais do Piloto ({orders.length})
                    </h2>
                    <button
                        type="button"
                        onClick={refreshOrders}
                        className="rounded-lg border border-neutral-700 px-3 py-1.5 text-xs text-neutral-200 hover:bg-neutral-800"
                    >
                        Atualizar lista
                    </button>
                </div>

                {orders.length === 0 ? (
                    <p className="text-sm text-neutral-400">
                        Nenhum pedido criado neste piloto local ainda.
                    </p>
                ) : (
                    <div className="overflow-x-auto">
                        <table className="w-full text-left text-xs text-neutral-300">
                            <thead className="border-b border-neutral-800 text-neutral-400">
                                <tr>
                                    <th className="py-2 pr-3">order_nsu</th>
                                    <th className="py-2 pr-3">Status</th>
                                    <th className="py-2 pr-3">Captura</th>
                                    <th className="py-2 pr-3">Total Base</th>
                                    <th className="py-2 pr-3">Pago</th>
                                    <th className="py-2 pr-3">Frete</th>
                                    <th className="py-2 pr-3">Ação</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-neutral-800">
                                {orders.map((order) => (
                                    <tr key={order.codigo_pedido}>
                                        <td className="py-2.5 pr-3 font-mono text-white">
                                            {order.codigo_pedido}
                                        </td>
                                        <td className="py-2.5 pr-3">
                                            <span
                                                className={`rounded-full px-2 py-0.5 font-semibold uppercase ${
                                                    order.status_pagamento === 'pago'
                                                        ? 'bg-emerald-500/20 text-emerald-300'
                                                        : 'bg-amber-500/20 text-amber-300'
                                                }`}
                                            >
                                                {order.status_pagamento}
                                            </span>
                                        </td>
                                        <td className="py-2.5 pr-3">
                                            {order.payment_confirmation?.capture_method ?? '—'}
                                        </td>
                                        <td className="py-2.5 pr-3">{formatBrl(order.total)}</td>
                                        <td className="py-2.5 pr-3">
                                            {order.payment_confirmation
                                                ? formatBrl(
                                                      order.payment_confirmation.paid_amount_cents /
                                                          100
                                                  )
                                                : '—'}
                                        </td>
                                        <td className="py-2.5 pr-3">
                                            {order.endereco_entrega.freteEscolhido} (
                                            {formatBrl(order.frete)})
                                        </td>
                                        <td className="py-2.5 pr-3">
                                            <button
                                                type="button"
                                                onClick={() => loadOrderIntoPanel(order)}
                                                className="rounded border border-neutral-700 px-2.5 py-1 text-neutral-200 hover:bg-neutral-800"
                                            >
                                                Inspecionar / Check
                                            </button>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </section>
        </main>
    );
}
