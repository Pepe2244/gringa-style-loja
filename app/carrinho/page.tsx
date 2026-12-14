'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { supabase } from '@/lib/supabase';
import { Product, CartItem } from '@/types';
import { isProductPromoActive } from '@/lib/checkout-pricing';
import {
    PUBLIC_PRODUCT_COLUMNS,
    PUBLIC_PRODUCT_COLUMNS_LEGACY,
    resolveProductPurchaseEligibility,
    stripInternalMerchantFields,
    type MerchantProductInput,
} from '@/lib/merchant';
import { isColumnMissingError } from '@/lib/product-service';
import { Trash2, ShoppingCart, ShieldCheck, Truck } from 'lucide-react';
import { useToast } from '@/context/ToastContext';
import { useCartStore, CartState } from '@/store/useCartStore';
import { getProxiedImageUrl } from '@/utils/imageUrl';
import { getCanonicalProductSlug } from '@/utils/slugify';
import { buildWhatsAppUrl } from '@/lib/site-config';
import { createOrderRecord } from '@/app/actions/checkout';
import { formatCpf, isValidCpf } from '@/lib/validation';
import { trackBeginCheckout, trackEvent, trackMerchantFunnelEvent } from '@/utils/analytics';
import { checkoutAnalyticsAttribution } from '@/utils/analytics-attribution';
import { motion, AnimatePresence } from 'framer-motion';

interface ShippingOption {
    id: number;
    name: string;
    price: string | number;
    custom_price?: string | number;
    custom_delivery_time?: number;
    delivery_time: number;
    is_estimate?: boolean;
}

const parseShippingPrice = (option: ShippingOption | null | undefined): number | null => {
    if (!option) return null;
    const parsed = parseFloat(String(option.custom_price ?? option.price));
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
};

const formatAvailabilityDate = (isoDate: string): string => {
    const parsed = new Date(isoDate);
    if (Number.isNaN(parsed.getTime())) return isoDate;
    return parsed.toLocaleDateString('pt-BR', { timeZone: 'UTC' });
};

export default function CartPage() {
    const { showToast } = useToast();
    const items = useCartStore((state: CartState) => state.items);
    const updateQuantity = useCartStore((state: CartState) => state.updateQuantity);
    const removeItem = useCartStore((state: CartState) => state.removeItem);

    const [products, setProducts] = useState<Product[]>([]);
    const [loading, setLoading] = useState(true);

    const [couponCode, setCouponCode] = useState('');
    const [appliedCoupon, setAppliedCoupon] = useState<any>(null);
    const [couponMessage, setCouponMessage] = useState<{ text: string; type: 'success' | 'error' } | null>(null);
    const [validatingCoupon, setValidatingCoupon] = useState(false);

    const [clientName, setClientName] = useState('');
    const [clientCpf, setClientCpf] = useState('');
    const [cep, setCep] = useState('');
    const [country, setCountry] = useState('BR');
    const [loadingCep, setLoadingCep] = useState(false);
    const [endereco, setEndereco] = useState({ rua: '', numero: '', complemento: '', bairro: '', cidade: '', estado: '' });
    
    const [shippingOptions, setShippingOptions] = useState<ShippingOption[]>([]);
    const [selectedShipping, setSelectedShipping] = useState<ShippingOption | null>(null);
    const [loadingShipping, setLoadingShipping] = useState(false);

    const [paymentMethod, setPaymentMethod] = useState('PIX');
    const hasTrackedViewCartRef = useRef(false);
    const hasTrackedBeginCheckoutRef = useRef(false);
    const [installments, setInstallments] = useState('1x');
    const [itemToDelete, setItemToDelete] = useState<number | null>(null);
    const [focusedInput, setFocusedInput] = useState<string | null>(null);

    const [isCheckingOut, setIsCheckingOut] = useState(false);
    const [infinitePayEnabled, setInfinitePayEnabled] = useState(false);
    const [isInfinitePayLoading, setIsInfinitePayLoading] = useState(false);
    const [infinitePayEmail, setInfinitePayEmail] = useState('');
    const [infinitePayPhone, setInfinitePayPhone] = useState('');
    const [infinitePayFallbackMsg, setInfinitePayFallbackMsg] = useState<string | null>(null);
    const [infinitePayReconfirmMsg, setInfinitePayReconfirmMsg] = useState<string | null>(null);
    const [infinitePayConfirmedQuote, setInfinitePayConfirmedQuote] = useState<{
        fingerprint: string;
        shippingCents: number;
        cardTotalCents: number;
        pixTotalCents: number;
        serviceName: string;
        deliveryTimeDays: number;
    } | null>(null);
    const [infinitePayReturnStatus, setInfinitePayReturnStatus] = useState<{
        type: 'success' | 'info' | 'error';
        message: string;
    } | null>(null);
    const [mounted, setMounted] = useState(false);
    const [allowManualAddress, setAllowManualAddress] = useState(false);
    const [qtyDrafts, setQtyDrafts] = useState<Record<number, string>>({});

    const isCheckingOutRef = useRef(false);
    const skipNextQuoteResetRef = useRef(false);
    const cepAbortControllerRef = useRef<AbortController | null>(null);
    const shippingAbortControllerRef = useRef<AbortController | null>(null);
    const keepItemBtnRef = useRef<HTMLButtonElement>(null);
    const deleteModalPrevFocusRef = useRef<HTMLElement | null>(null);

    useEffect(() => {
        if (itemToDelete === null) return;
        deleteModalPrevFocusRef.current = document.activeElement as HTMLElement | null;
        const focusTimer = window.requestAnimationFrame(() => {
            keepItemBtnRef.current?.focus();
        });
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                setItemToDelete(null);
            }
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => {
            window.cancelAnimationFrame(focusTimer);
            window.removeEventListener('keydown', handleKeyDown);
            deleteModalPrevFocusRef.current?.focus();
        };
    }, [itemToDelete]);

    useEffect(() => {
        setMounted(true);
        return () => {
            cepAbortControllerRef.current?.abort();
            shippingAbortControllerRef.current?.abort();
        };
    }, []);

    useEffect(() => {
        let active = true;
        fetch('/api/checkout/infinitepay', { cache: 'no-store' })
            .then((res) => (res.ok ? res.json() : { enabled: false }))
            .then((data) => {
                if (active && Boolean(data?.enabled)) {
                    setInfinitePayEnabled(true);
                }
            })
            .catch(() => {
                // Falha ao consultar feature flag mantém botão online oculto (fail-closed)
            });

        const params = new URLSearchParams(window.location.search);
        if (params.get('infinitepay_return') === '1') {
            const orderNsu = params.get('order_nsu') || '';
            const slug = params.get('slug') || '';
            const transactionNsu = params.get('transaction_nsu') || '';
            const receiptUrl = params.get('receipt_url') || undefined;
            if (orderNsu && slug && transactionNsu) {
                fetch('/api/checkout/infinitepay/confirm', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        order_nsu: orderNsu,
                        slug,
                        transaction_nsu: transactionNsu,
                        receipt_url: receiptUrl,
                    }),
                })
                    .then(async (res) => {
                        const data = await res.json();
                        if (!active) return;
                        if (res.ok && (data?.settled || data?.alreadyPaid)) {
                            setInfinitePayReturnStatus({
                                type: 'success',
                                message: `Pagamento confirmado para o pedido ${data.orderNsu}!`,
                            });
                        } else if (res.ok) {
                            setInfinitePayReturnStatus({
                                type: 'info',
                                message: `Pedido ${orderNsu} ainda aguarda confirmação do pagamento.`,
                            });
                        } else {
                            setInfinitePayReturnStatus({
                                type: 'error',
                                message: data?.error || 'Não foi possível confirmar o retorno do pagamento.',
                            });
                        }
                    })
                    .catch(() => {
                        if (active) {
                            setInfinitePayReturnStatus({
                                type: 'error',
                                message: 'Erro de conexão ao confirmar pagamento.',
                            });
                        }
                    });
            }
        }
        return () => {
            active = false;
        };
    }, []);

    useEffect(() => {
        const fetchCartData = async () => {
            setLoading(true);
            try {
                if (items.length > 0) {
                    const productIds = items.map((item) => item.produto_id);
                    let { data, error } = await supabase
                        .from('produtos')
                        .select(PUBLIC_PRODUCT_COLUMNS)
                        .in('id', productIds);

                    if (error && isColumnMissingError(error)) {
                        const fallback = await supabase
                            .from('produtos')
                            .select(PUBLIC_PRODUCT_COLUMNS_LEGACY)
                            .in('id', productIds);
                        data = fallback.data as any;
                        error = fallback.error;
                    }

                    if (error) {
                        console.error('Erro ao carregar produtos do carrinho:', error);
                        showToast('Erro ao carregar produtos do carrinho.', 'error');
                    } else if (data) {
                        const sanitizedProducts = (data as unknown as Product[]).map((prod) =>
                            stripInternalMerchantFields(prod as unknown as Record<string, any>) as unknown as Product
                        );
                        setProducts(sanitizedProducts);
                        const foundIds = new Set(sanitizedProducts.map((p: Product) => p.id));
                        const missingIndices: number[] = [];
                        items.forEach((item, idx) => {
                            if (!foundIds.has(item.produto_id)) {
                                missingIndices.push(idx);
                            }
                        });
                        if (missingIndices.length > 0) {
                            for (let i = missingIndices.length - 1; i >= 0; i--) {
                                removeItem(missingIndices[i]);
                            }
                            showToast('Alguns itens indisponíveis foram removidos do carrinho.', 'error');
                        }
                    }
                } else {
                    setProducts([]);
                }
            } catch (error) {
                console.error('Erro inesperado ao carregar carrinho:', error);
                showToast('Erro ao carregar produtos do carrinho.', 'error');
            } finally {
                setLoading(false);
            }
        };

        fetchCartData();
    }, [items, removeItem, showToast]);

    const handleUpdateQuantity = (index: number, newQuantity: number) => {
        const clampedQuantity = Math.max(1, Math.min(99, newQuantity));
        updateQuantity(index, clampedQuantity);

        if (appliedCoupon) {
            setAppliedCoupon(null);
            setCouponMessage({ text: 'Carrinho alterado. Aplique o cupom novamente.', type: 'error' });
        }

        const hasValidCep = country === 'BR' ? cep.length === 8 : cep.length >= 3;
        if (hasValidCep) {
            calcularFrete(cep, country, useCartStore.getState().items);
        } else {
            setShippingOptions([]);
            setSelectedShipping(null);
        }
    };

    const getPrecoFinal = useCallback((p: Product) => {
        const promoActive = isProductPromoActive(p);
        const promoPrice = (promoActive && p.preco_promocional && p.preco_promocional > 0 && p.preco_promocional < p.preco)
            ? p.preco_promocional
            : p.preco;

        if (paymentMethod === 'PIX' && p.preco_pix && p.preco_pix > 0 && p.preco_pix < p.preco) {
            return Math.min(p.preco_pix, promoPrice);
        }
        return promoPrice;
    }, [paymentMethod]);

    const removeTrackedItem = (index: number) => {
        const removed = useCartStore.getState().items[index];
        removeItem(index);
        const product = products.find(item => item.id === removed?.produto_id);
        if (removed && product) {
            trackMerchantFunnelEvent('remove_from_cart', 'checkout_carrinho', [{
                item_id: String(product.id), item_name: product.nome, quantity: removed.quantidade,
                price: getPrecoFinal(product), item_variant: removed.variante?.opcao,
            }]);
        }
    };

    const confirmDelete = () => {
        if (itemToDelete === null) return;

        removeTrackedItem(itemToDelete);
        setItemToDelete(null);
        setQtyDrafts({});

        if (appliedCoupon) {
            setAppliedCoupon(null);
            setCouponMessage({ text: 'Carrinho alterado. Aplique o cupom novamente.', type: 'error' });
        }

        const nextItems = useCartStore.getState().items;
        const hasValidCep = country === 'BR' ? cep.length === 8 : cep.length >= 3;
        if (hasValidCep && nextItems.length > 0) {
            calcularFrete(cep, country, nextItems);
        } else {
            setShippingOptions([]);
            setSelectedShipping(null);
        }
    };

    const calculateSubtotal = useCallback(() => {
        return items.reduce((total, item) => {
            const product = products.find(p => p.id === item.produto_id);
            return product ? total + (getPrecoFinal(product) * item.quantidade) : total;
        }, 0);
    }, [items, products, getPrecoFinal]);

    const calculateTotal = useCallback(() => {
        const subtotal = calculateSubtotal();
        let discount = 0;
        if (appliedCoupon) {
            discount = appliedCoupon.desconto_calculado;
            if (discount > subtotal) discount = subtotal;
        }
        
        let shippingCost = 0;
        if (selectedShipping) {
            shippingCost = parseShippingPrice(selectedShipping) ?? 0;
        }

        return subtotal - discount + shippingCost;
    }, [calculateSubtotal, appliedCoupon, selectedShipping]);

    const totalCalculado = calculateTotal();

    useEffect(() => {
        if (hasTrackedViewCartRef.current || items.length === 0 || products.length === 0 || typeof window === 'undefined') {
            return;
        }
        hasTrackedViewCartRef.current = true;
        const currentTotal = calculateTotal();
        const gtagItems = items.map(item => {
            const product = products.find(p => p.id === item.produto_id);
            return {
                item_id: item.produto_id,
                item_name: product?.nome || 'Produto',
                price: product ? getPrecoFinal(product) : 0,
                quantity: item.quantidade,
                item_variant: item.variante?.opcao
            };
        });

        trackEvent('view_cart', {
            currency: 'BRL',
            value: currentTotal,
            items: gtagItems
        });
    }, [products, items, calculateTotal, getPrecoFinal]);

    const triggerBeginCheckoutOnce = useCallback(() => {
        if (hasTrackedBeginCheckoutRef.current || items.length === 0 || products.length === 0) return;
        hasTrackedBeginCheckoutRef.current = true;
        trackBeginCheckout({
            value: calculateTotal(),
            label: 'checkout_carrinho',
            items: items.map(item => {
                const product = products.find(p => p.id === item.produto_id);
                return {
                    item_id: item.produto_id,
                    item_name: product?.nome || 'Produto',
                    price: product ? getPrecoFinal(product) : 0,
                    quantity: item.quantidade,
                    item_variant: item.variante?.opcao,
                };
            }),
        });
    }, [items, products, calculateTotal, getPrecoFinal]);

    const calcularFrete = async (postalCode: string, selectedCountry: string, cartItemsOverride?: CartItem[]) => {
        if (!postalCode) return;
        const currentItems = cartItemsOverride ?? useCartStore.getState().items;
        if (currentItems.length === 0) {
            setShippingOptions([]);
            setSelectedShipping(null);
            return;
        }

        shippingAbortControllerRef.current?.abort();
        const controller = new AbortController();
        shippingAbortControllerRef.current = controller;

        setLoadingShipping(true);
        setShippingOptions([]);
        setSelectedShipping(null);
        try {
            const shipRes = await fetch('/api/shipping', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                signal: controller.signal,
                body: JSON.stringify({
                    to_postal_code: postalCode,
                    country: selectedCountry,
                    product_ids: currentItems.map(i => i.produto_id),
                    items: currentItems.map(i => ({ produto_id: i.produto_id, quantidade: i.quantidade }))
                })
            });
            if (!shipRes.ok) {
                const errData = await shipRes.json().catch(() => null);
                showToast(errData?.error || 'Não foi possível calcular o frete.', 'error');
                return;
            }
            const shipData = await shipRes.json();
            if (controller.signal.aborted) return;
            if (Array.isArray(shipData) && shipData.length > 0) {
                setShippingOptions(shipData);
                setSelectedShipping(shipData[0]);
                trackMerchantFunnelEvent('shipping_quote', 'checkout_carrinho');
            } else {
                showToast('Nenhuma opção de frete disponível para este CEP.', 'error');
            }
        } catch (e) {
            if (e instanceof Error && e.name === 'AbortError') return;
            console.error('Erro ao calcular frete:', e);
            showToast('Erro ao calcular o frete. Tente novamente.', 'error');
        } finally {
            if (shippingAbortControllerRef.current === controller) {
                setLoadingShipping(false);
            }
        }
    };

    const handleCepChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
        if (country === 'BR') {
            let value = e.target.value.replace(/\D/g, '');
            if (value.length > 8) value = value.slice(0, 8);
            setCep(value);

            if (value.length < 8) {
                cepAbortControllerRef.current?.abort();
                shippingAbortControllerRef.current?.abort();
                setLoadingCep(false);
                setAllowManualAddress(false);
                setShippingOptions([]);
                setSelectedShipping(null);
            }

            if (value.length === 8) {
                cepAbortControllerRef.current?.abort();
                const controller = new AbortController();
                cepAbortControllerRef.current = controller;

                setLoadingCep(true);
                setAllowManualAddress(false);
                try {
                    const res = await fetch(`https://viacep.com.br/ws/${value}/json/`, {
                        signal: controller.signal,
                    });
                    if (!res.ok) throw new Error('Falha na consulta do CEP');
                    const data = await res.json();
                    if (!data.erro) {
                        setEndereco(prev => ({
                            ...prev,
                            rua: data.logradouro || '',
                            bairro: data.bairro || '',
                            cidade: data.localidade || '',
                            estado: data.uf || ''
                        }));
                        setAllowManualAddress(!data.localidade || !data.uf);
                        calcularFrete(value, 'BR');
                    } else {
                        setAllowManualAddress(true);
                        showToast('CEP não encontrado. Preencha Cidade e UF manualmente.', 'error');
                        calcularFrete(value, 'BR');
                    }
                } catch (error) {
                    if (error instanceof Error && error.name === 'AbortError') return;
                    setAllowManualAddress(true);
                    showToast('Erro ao buscar CEP. Preencha Cidade e UF manualmente.', 'error');
                    calcularFrete(value, 'BR');
                } finally {
                    if (cepAbortControllerRef.current === controller) {
                        setLoadingCep(false);
                    }
                }
            }
        } else {
            setCep(e.target.value);
        }
    };

    const handleCpfChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        if (country === 'BR') {
            setClientCpf(formatCpf(e.target.value));
        } else {
            setClientCpf(e.target.value.slice(0, 30));
        }
    };

    const handleApplyCoupon = useCallback(async () => {
        if (!couponCode.trim()) {
            setCouponMessage({ text: 'Digite um código de cupom.', type: 'error' });
            return;
        }

        setValidatingCoupon(true);
        setCouponMessage(null);

        const itemsToValidate = items.map(item => {
            const product = products.find(p => p.id === item.produto_id);
            return {
                produto_id: item.produto_id,
                quantidade: item.quantidade,
                preco_unitario: product ? getPrecoFinal(product) : 0,
                variante: item.variante || null
            };
        });

        try {
            const response = await fetch('/api/validate-coupon', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    codigo_cupom: couponCode.toUpperCase(),
                    itens_carrinho: itemsToValidate,
                    metodo_pagamento: paymentMethod
                })
            });

            const data = await response.json().catch(() => null);

            if (!response.ok || !data) {
                setAppliedCoupon(null);
                setCouponMessage({ text: data?.mensagem || 'Erro ao validar cupom.', type: 'error' });
                return;
            }

            if (data.valido) {
                setAppliedCoupon(data.cupom);
                setCouponMessage({ text: data.mensagem, type: 'success' });
            } else {
                setAppliedCoupon(null);
                setCouponMessage({ text: data.mensagem, type: 'error' });
            }
        } catch (error) {
            console.error('Error validating coupon:', error);
            setAppliedCoupon(null);
            setCouponMessage({ text: 'Erro ao validar cupom.', type: 'error' });
        } finally {
            setValidatingCoupon(false);
        }
    }, [couponCode, items, products, paymentMethod, getPrecoFinal]);

    const prevPaymentMethodRef = useRef(paymentMethod);
    useEffect(() => {
        if (prevPaymentMethodRef.current !== paymentMethod) {
            prevPaymentMethodRef.current = paymentMethod;
            if (appliedCoupon) {
                if (appliedCoupon.metodo_pagamento_restrito) {
                    const metodoExigido = appliedCoupon.metodo_pagamento_restrito === 'pix' ? 'PIX' : 'Cartão de Crédito';
                    if (paymentMethod !== metodoExigido) {
                        setAppliedCoupon(null);
                        setCouponMessage({ text: `O cupom ${appliedCoupon.codigo} é válido apenas para ${metodoExigido}.`, type: 'error' });
                        return;
                    }
                }
                if (couponCode.trim()) {
                    handleApplyCoupon();
                }
            }
        }
    }, [paymentMethod, appliedCoupon, couponCode, handleApplyCoupon]);

    const unavailableCartItems = items
        .map((item) => {
            const product = products.find((p) => p.id === item.produto_id);
            if (!product) return null;
            const eligibility = resolveProductPurchaseEligibility(product as unknown as MerchantProductInput);
            return eligibility.purchasable ? null : { item, product, eligibility };
        })
        .filter((entry): entry is { item: CartItem; product: Product; eligibility: ReturnType<typeof resolveProductPurchaseEligibility> } => Boolean(entry));
    const hasUnavailableItems = unavailableCartItems.length > 0;

    const handleCheckout = async () => {
        if (isCheckingOutRef.current) return;
        if (hasUnavailableItems) {
            const firstIssue = unavailableCartItems[0];
            showToast(
                firstIssue.eligibility.reason
                    ? `${firstIssue.product.nome}: ${firstIssue.eligibility.reason}`
                    : 'Remova os itens indisponíveis antes de finalizar o pedido.',
                'error'
            );
            return;
        }
        triggerBeginCheckoutOnce();

        if (!clientName.trim()) {
            showToast('Por favor, preencha seu nome para finalizar.', 'error');
            return;
        }
        if (country === 'BR') {
            if (!clientCpf.trim()) {
                showToast('Por favor, informe seu CPF para emissão e envio.', 'error');
                return;
            }
            if (!isValidCpf(clientCpf)) {
                showToast('Por favor, informe um CPF válido.', 'error');
                return;
            }
        }
        if (country === 'BR' && cep.length > 0 && cep.length !== 8) {
            showToast('Informe um CEP válido de 8 dígitos.', 'error');
            return;
        }
        if (country === 'BR' && cep.length === 8 && (!endereco.rua || !endereco.numero)) {
            showToast('Por favor, preencha o número do seu endereço.', 'error');
            return;
        }
        if (country !== 'BR' && cep.length > 0 && cep.length < 3) {
            showToast('Informe um código postal válido.', 'error');
            return;
        }
        if (country !== 'BR' && cep.length >= 3 && (!endereco.rua || !endereco.numero || !endereco.cidade || !endereco.estado)) {
            showToast('Por favor, preencha seu endereço completo para envios internacionais.', 'error');
            return;
        }
        if ((country === 'BR' ? cep.length === 8 : cep.length >= 3) && !selectedShipping) {
            showToast(shippingOptions.length > 0
                ? 'Por favor, selecione uma opção de frete.'
                : 'Calcule e selecione uma opção de frete antes de continuar.', 'error');
            return;
        }

        isCheckingOutRef.current = true;
        setIsCheckingOut(true);
        const cartSnapshot = JSON.stringify(items);

        try {
            const totalResponse = await fetch('/api/calculate-total', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    itens: items,
                    metodo_pagamento: paymentMethod,
                    codigo_cupom: appliedCoupon?.codigo || undefined,
                }),
            });
            const quote = await totalResponse.json();
            if (!totalResponse.ok) throw new Error(quote.error || 'Não foi possível validar os produtos.');

            const hasShippingAddress = country === 'BR' ? cep.length === 8 : cep.length >= 3;
            let currentShipping = selectedShipping;
            if (hasShippingAddress && selectedShipping) {
                const shippingResponse = await fetch('/api/shipping', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ 
                        to_postal_code: cep, 
                        country,
                        product_ids: items.map(i => i.produto_id),
                        items: items.map(i => ({ produto_id: i.produto_id, quantidade: i.quantidade }))
                    }),
                });
                const shippingQuote = await shippingResponse.json();
                if (!shippingResponse.ok) throw new Error(shippingQuote.error || 'Não foi possível validar o frete.');
                const currentOptions: ShippingOption[] = Array.isArray(shippingQuote)
                    ? shippingQuote
                    : shippingQuote.options || [];
                currentShipping = currentOptions.find(
                    (option: ShippingOption) => String(option.id) === String(selectedShipping.id),
                ) || null;
                if (!currentShipping) {
                    setSelectedShipping(null);
                    setShippingOptions(currentOptions);
                    throw new Error('O frete selecionado mudou. Escolha uma opção atualizada e tente novamente.');
                }
                const displayedShippingPrice = parseShippingPrice(selectedShipping);
                const updatedShippingPrice = parseShippingPrice(currentShipping);
                if (updatedShippingPrice === null) {
                    setSelectedShipping(null);
                    setShippingOptions(currentOptions);
                    throw new Error('O frete selecionado retornou um valor inválido. Escolha outra opção.');
                }
                if (displayedShippingPrice === null || Math.abs(displayedShippingPrice - updatedShippingPrice) > 0.009) {
                    setShippingOptions(currentOptions);
                    setSelectedShipping(currentShipping);
                    throw new Error(
                        `O valor do frete foi atualizado para R$ ${updatedShippingPrice.toFixed(2).replace('.', ',')}. Confira o novo total e tente novamente.`
                    );
                }
            }
            if (JSON.stringify(useCartStore.getState().items) !== cartSnapshot) {
                throw new Error('O carrinho foi alterado durante a validação. Confira os itens e tente novamente.');
            }

            const subtotal = Number(quote.subtotal);
            const discountAmount = Number(quote.desconto);
            const shippingAmount = currentShipping
                ? (parseShippingPrice(currentShipping) ?? 0)
                : 0;
            const finalTotal = Number(quote.total) + shippingAmount;
            const quoteItems = quote.itens as Array<CartItem & { nome: string; preco_unitario: number; total_item: number }>;
            const analyticsItems = quoteItems.map((item) => ({
                item_id: item.produto_id,
                item_name: item.nome,
                price: item.preco_unitario,
                quantity: item.quantidade,
            }));

            // Registra o pedido no banco de dados e incrementa o uso do cupom caso utilizado
            const orderResult = await createOrderRecord({
                analyticsAttribution: checkoutAnalyticsAttribution(),
                clienteNome: clientName,
                clienteCpf: clientCpf.trim() || undefined,
                enderecoEntrega: hasShippingAddress ? {
                    ...endereco,
                    cep,
                    pais: country === 'BR' ? 'Brasil' : country,
                    freteEscolhido: currentShipping?.name,
                    prazoDias: currentShipping ? (currentShipping.custom_delivery_time ?? currentShipping.delivery_time) : undefined,
                } : null,
                itens: quoteItems.map(item => ({
                    produto_id: item.produto_id,
                    nome: item.nome,
                    quantidade: item.quantidade,
                    preco_unitario: item.preco_unitario,
                    total_item: item.total_item,
                    variante: item.variante,
                })),
                subtotal,
                desconto: discountAmount,
                frete: shippingAmount,
                total: finalTotal,
                metodoPagamento: paymentMethod === 'Cartão de Crédito' ? `Cartão de Crédito (${installments})` : 'PIX',
                cupomCodigo: quote.cupom || appliedCoupon?.codigo || null,
            });

            if (!orderResult.success) {
                throw new Error(orderResult.error || 'Não foi possível registrar o pedido.');
            }

            const orderIdentifier = orderResult.codigoPedido || '';

            trackMerchantFunnelEvent('generate_lead', 'checkout_carrinho', analyticsItems);

            const formatCurrency = (value: number) => value.toFixed(2).replace('.', ',');
            let message = `Olá, Gringa Style! 👋\n\nMeu nome é *${clientName}* e eu gostaria de finalizar meu pedido${orderIdentifier ? ` (*${orderIdentifier}*)` : ''}:\n`;
            if (clientCpf.trim()) {
                message += `📄 *${country === 'BR' ? 'CPF' : 'Documento'}:* ${clientCpf.trim()}\n`;
            }
            message += `\n🛒 *Itens:*\n`;
            quoteItems.forEach((item) => {
                const variantInfo = item.variante ? ` (${item.variante.tipo}: ${item.variante.opcao})` : '';
                message += `• ${item.quantidade}x ${item.nome}${variantInfo} - R$ ${formatCurrency(item.total_item)}\n`;
            });
            message += '\n';

            if (hasShippingAddress) {
                message += `📍 *Endereço de Entrega:*\n`;
                message += `País: ${country === 'BR' ? 'Brasil' : country}\n`;
                message += `${endereco.rua}, Nº ${endereco.numero}\n`;
                if (endereco.complemento) message += `Comp: ${endereco.complemento}\n`;
                message += `${endereco.bairro} - ${endereco.cidade}/${endereco.estado}\n`;
                message += `Postal Code/CEP: ${cep}\n`;
                if (currentShipping) {
                    const deliveryTime = currentShipping.custom_delivery_time ?? currentShipping.delivery_time;
                    const estimateNote = currentShipping.is_estimate ? ' — estimativa, confirmar no WhatsApp' : '';
                    message += `*Frete Escolhido:* ${currentShipping.name} (${deliveryTime} dias) - R$ ${formatCurrency(shippingAmount)}${estimateNote}\n\n`;
                }
            } else {
                message += `📍 *Entrega:* (Endereço não informado)\n\n`;
            }

            message += `💳 *Pagamento:* ${paymentMethod}`;
            if (paymentMethod === 'Cartão de Crédito') message += ` em ${installments}`;
            message += `\n\n`;
            message += `📊 *Resumo de Valores:*\n`;
            message += `• Subtotal: R$ ${formatCurrency(subtotal)}\n`;
            if (currentShipping) message += `• Frete${currentShipping.is_estimate ? ' estimado' : ''}: R$ ${formatCurrency(shippingAmount)}\n`;
            if (!currentShipping) message += `• Frete: a confirmar no WhatsApp\n`;
            if (discountAmount > 0) message += `• Desconto (${quote.cupom}): - R$ ${formatCurrency(discountAmount)}\n`;
            const totalIsEstimate = !currentShipping || currentShipping.is_estimate;
            message += `\n💰 *TOTAL${totalIsEstimate ? ' ESTIMADO' : ''}: R$ ${formatCurrency(finalTotal)}*\n\n`;
            message += `Aguardo as instruções finais!`;

            const whatsappUrl = buildWhatsAppUrl(message);
            trackMerchantFunnelEvent('whatsapp_click', 'checkout_carrinho');
            window.location.href = whatsappUrl;
        } catch (error) {
            showToast(error instanceof Error ? error.message : 'Não foi possível validar o pedido.', 'error');
        } finally {
            isCheckingOutRef.current = false;
            setIsCheckingOut(false);
        }
    };

    useEffect(() => {
        if (skipNextQuoteResetRef.current) {
            skipNextQuoteResetRef.current = false;
            return;
        }
        setInfinitePayConfirmedQuote(null);
        setInfinitePayReconfirmMsg(null);
        setInfinitePayFallbackMsg(null);
    }, [cep, country, items, appliedCoupon, selectedShipping]);

    const handleInfinitePayCheckout = async () => {
        if (!infinitePayEnabled || isInfinitePayLoading || isCheckingOutRef.current) return;
        setInfinitePayFallbackMsg(null);

        if (items.length === 0) return;
        if (hasUnavailableItems) {
            showToast('Remova os itens indisponíveis antes de continuar.', 'error');
            return;
        }
        if (!clientName.trim()) {
            showToast('Por favor, preencha seu nome para continuar.', 'error');
            return;
        }
        if (!infinitePayEmail.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(infinitePayEmail.trim())) {
            showToast('Informe um e-mail válido para o pagamento online.', 'error');
            return;
        }
        if (country !== 'BR') {
            setInfinitePayFallbackMsg(
                'O pagamento online atende apenas envios nacionais via PAC ou SEDEX. Conclua envios internacionais pelo WhatsApp.'
            );
            return;
        }
        if (!clientCpf.trim() || !isValidCpf(clientCpf)) {
            showToast('Informe um CPF válido para continuar.', 'error');
            return;
        }
        const cleanCep = cep.replace(/\D/g, '');
        if (
            cleanCep.length !== 8 ||
            !endereco.rua.trim() ||
            !endereco.numero.trim() ||
            !endereco.bairro.trim() ||
            !endereco.cidade.trim() ||
            !/^[A-Za-z]{2}$/.test(endereco.estado.trim())
        ) {
            setInfinitePayFallbackMsg(
                'Preencha CEP (8 dígitos), rua, número, bairro, cidade e UF completos para calcular o frete do pagamento online.'
            );
            return;
        }
        if (!selectedShipping || selectedShipping.is_estimate) {
            setInfinitePayFallbackMsg(
                selectedShipping?.is_estimate
                    ? 'Este CEP está com frete estimado e precisa de confirmação antes do pagamento online.'
                    : 'Calcule e selecione uma opção nacional PAC ou SEDEX antes de pagar online.'
            );
            return;
        }

        const shippingAmount = parseShippingPrice(selectedShipping);
        if (shippingAmount === null || shippingAmount <= 0) {
            setInfinitePayFallbackMsg(
                'Frete confirmado ausente ou zerado. Recalcule o frete PAC/SEDEX ou finalize pelo WhatsApp.'
            );
            return;
        }

        const confirmedShippingCents =
            infinitePayConfirmedQuote?.shippingCents ?? Math.round(shippingAmount * 100);

        isCheckingOutRef.current = true;
        setIsInfinitePayLoading(true);
        try {
            const response = await fetch('/api/checkout/infinitepay', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    itens: items,
                    clienteNome: clientName.trim(),
                    clienteEmail: infinitePayEmail.trim(),
                    clienteTelefone: infinitePayPhone.trim(),
                    clienteCpf: clientCpf.trim() || undefined,
                    cupomCodigo: appliedCoupon?.codigo || null,
                    frete: Number((confirmedShippingCents / 100).toFixed(2)),
                    freteConfirmadoCentavos: confirmedShippingCents,
                    freteServicoId: selectedShipping.id,
                    ...(infinitePayConfirmedQuote
                        ? {
                              shippingQuoteFingerprint: infinitePayConfirmedQuote.fingerprint,
                              totalConfirmadoCentavos: infinitePayConfirmedQuote.cardTotalCents,
                              pixTotalConfirmadoCentavos: infinitePayConfirmedQuote.pixTotalCents,
                          }
                        : {}),
                    enderecoEntrega: {
                        ...endereco,
                        cep: cleanCep,
                        pais: 'Brasil',
                        freteEscolhido:
                            infinitePayConfirmedQuote?.serviceName ?? selectedShipping.name,
                        prazoDias:
                            infinitePayConfirmedQuote?.deliveryTimeDays ??
                            (selectedShipping.custom_delivery_time ??
                                selectedShipping.delivery_time),
                    },
                }),
            });

            const data = await response.json();
            if (response.status === 409 && data?.reconfirmationRequired && data?.updatedShipping) {
                const updated = data.updatedShipping as {
                    id: number;
                    name: string;
                    priceReais: number;
                    priceCents: number;
                    deliveryTimeDays: number;
                    fingerprint: string;
                };
                const rawAvailable = Array.isArray(data.availableShippingOptions)
                    ? (data.availableShippingOptions as Array<{
                          id: number;
                          name: string;
                          priceReais: number;
                          deliveryTimeDays: number;
                      }>)
                    : [];
                const mappedOptions: ShippingOption[] = rawAvailable.map((opt) => ({
                    id: opt.id,
                    name: opt.name,
                    price: opt.priceReais.toFixed(2),
                    delivery_time: opt.deliveryTimeDays,
                    is_estimate: false,
                }));
                const nextSelected =
                    mappedOptions.find((opt) => opt.id === updated.id) ?? {
                        id: updated.id,
                        name: updated.name,
                        price: updated.priceReais.toFixed(2),
                        delivery_time: updated.deliveryTimeDays,
                        is_estimate: false,
                    };

                skipNextQuoteResetRef.current = true;
                if (mappedOptions.length > 0) {
                    setShippingOptions(mappedOptions);
                }
                setSelectedShipping(nextSelected);

                const cardTotalCents = Number(data.expectedCardTotalCents ?? 0);
                const pixTotalCents = Number(data.expectedPixTotalCents ?? cardTotalCents);
                setInfinitePayConfirmedQuote({
                    fingerprint: updated.fingerprint,
                    shippingCents: updated.priceCents,
                    cardTotalCents,
                    pixTotalCents,
                    serviceName: updated.name,
                    deliveryTimeDays: updated.deliveryTimeDays,
                });

                const msg =
                    data.message ||
                    `O frete foi atualizado para R$ ${updated.priceReais.toFixed(2).replace('.', ',')}. Confira o novo total e clique novamente para confirmar.`;
                setInfinitePayReconfirmMsg(msg);
                showToast(msg, 'info');
                return;
            }
            if (data?.fallbackToWhatsApp) {
                setInfinitePayConfirmedQuote(null);
                setInfinitePayReconfirmMsg(null);
                const msg =
                    data.message ||
                    'Este carrinho deve ser finalizado pelo WhatsApp para preservar o preço exato de Pix e frete.';
                setInfinitePayFallbackMsg(msg);
                showToast(msg, 'info');
                return;
            }
            if (!response.ok) {
                throw new Error(data?.error || 'Não foi possível gerar o link InfinitePay.');
            }
            if (typeof data?.checkoutUrl === 'string' && data.checkoutUrl) {
                window.location.href = data.checkoutUrl;
                return;
            }
            throw new Error('Link de pagamento não retornado pelo servidor.');
        } catch (error) {
            showToast(
                error instanceof Error ? error.message : 'Erro ao iniciar pagamento online.',
                'error'
            );
        } finally {
            isCheckingOutRef.current = false;
            setIsInfinitePayLoading(false);
        }
    };

    if (!mounted || (loading && items.length > 0 && products.length === 0)) {
        return (
            <div style={{ width: '100%', maxWidth: '1200px', margin: '0 auto', padding: '40px 15px', boxSizing: 'border-box' }}>
                <div style={{ background: '#333', borderRadius: '8px', height: '40px', width: '40%', marginBottom: '30px', animation: 'pulse 1.5s infinite ease-in-out' }} />
                <div style={{ display: 'flex', gap: '30px', flexWrap: 'wrap' }}>
                    <div style={{ flex: '1 1 60%', display: 'flex', flexDirection: 'column', gap: '16px' }}>
                        {[1, 2].map(i => (
                            <div key={i} style={{ background: '#1a1a1a', borderRadius: '8px', height: '120px', animation: 'pulse 1.5s infinite ease-in-out' }} />
                        ))}
                    </div>
                    <div style={{ flex: '1 1 300px', background: '#111', borderRadius: '10px', height: '400px', animation: 'pulse 1.5s infinite ease-in-out' }} />
                </div>
                <style>{`@keyframes pulse { 0%,100%{opacity:.6} 50%{opacity:.25} }`}</style>
            </div>
        );
    }

    if (items.length === 0) {
        return (
            <div className="container" id="carrinho-vazio-container" style={{ textAlign: 'center', padding: '80px 0', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center' }}>
                <ShoppingCart size={80} style={{ color: '#555', marginBottom: '25px' }} />
                <h2 style={{ fontSize: '2rem', marginBottom: '15px' }}>Seu carrinho está vazio</h2>
                <p style={{ color: '#aaa', marginBottom: '30px', fontSize: '1.1rem' }}>Sua próxima compra Gringa Style está esperando por você.</p>
                <Link href="/loja" className="btn btn-adicionar" style={{ padding: '15px 30px', fontSize: '1.1rem', borderRadius: '6px', textDecoration: 'none' }}>
                    Explorar Produtos
                </Link>
            </div>
        );
    }

    return (
        <div style={{ width: '100%', maxWidth: '1200px', margin: '0 auto', padding: '40px 15px', boxSizing: 'border-box' }}>
            <section style={{ marginBottom: '20px', padding: '16px 18px', borderRadius: '12px', backgroundColor: '#141414', border: '1px solid #2a2a2a' }}>
                <div style={{ fontWeight: 800, color: 'white', marginBottom: '4px' }}>Seu carrinho está quase pronto</div>
                <div style={{ color: '#ccc', lineHeight: 1.6 }}>
                    Você tem {items.length} item{items.length > 1 ? 's' : ''} selecionado{items.length > 1 ? 's' : ''}. Finalize agora para garantir sua compra sem perder tempo.
                </div>
            </section>
            <h1 className="titulo-secao" style={{ borderBottom: '1px solid #333', paddingBottom: '15px', marginBottom: '30px' }}>Finalizar Compra</h1>

            {hasUnavailableItems && (
                <div
                    role="alert"
                    style={{
                        marginBottom: '20px',
                        padding: '16px 18px',
                        borderRadius: '10px',
                        backgroundColor: 'rgba(220, 53, 69, 0.14)',
                        border: '1px solid #dc3545',
                        color: '#ffb3b3',
                    }}
                >
                    <strong style={{ display: 'block', color: '#ff6b6b', marginBottom: '4px' }}>
                        {unavailableCartItems.length === 1
                            ? 'Há 1 item indisponível no seu carrinho'
                            : `Há ${unavailableCartItems.length} itens indisponíveis no seu carrinho`}
                    </strong>
                    <span style={{ fontSize: '0.92rem', lineHeight: 1.5 }}>
                        Remova {unavailableCartItems.length === 1 ? 'o item indisponível' : 'os itens indisponíveis'} para liberar a finalização do pedido.
                    </span>
                </div>
            )}

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '30px', alignItems: 'flex-start', width: '100%' }}>
                <div style={{ flex: '1 1 60%', minWidth: '300px', maxWidth: '100%', display: 'flex', flexDirection: 'column', gap: '20px' }}>
                    <AnimatePresence>
                        {items.map((item, index) => {
                        const product = products.find(p => p.id === item.produto_id);
                        if (!product) {
                            if (loading) return null;
                            return (
                                <motion.div
                                    key={`missing-${item.produto_id}-${index}`}
                                    initial={{ opacity: 1, x: 0 }}
                                    exit={{ opacity: 0, x: -100, transition: { duration: 0.2 } }}
                                    style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '15px', backgroundColor: '#2a1515', padding: '15px', borderRadius: '8px', border: '1px solid #662222', width: '100%', boxSizing: 'border-box' }}
                                >
                                    <div style={{ color: '#ffb3b3', fontSize: '0.95rem' }}>
                                        Este item (ID #{item.produto_id}) não está mais disponível.
                                    </div>
                                    <button
                                        onClick={() => removeTrackedItem(index)}
                                        style={{ padding: '8px 14px', borderRadius: '6px', border: 'none', backgroundColor: '#dc3545', color: 'white', cursor: 'pointer', fontWeight: 'bold', flexShrink: 0 }}
                                    >
                                        Remover
                                    </button>
                                </motion.div>
                            );
                        }

                        const mediaUrls = Array.isArray(product.media_urls) ? product.media_urls : (Array.isArray(product.imagens) ? product.imagens : []);
                        const foundImg = mediaUrls.find((url: string) => url && typeof url === 'string' && !url.includes('.mp4'));
                        const imageUrl = foundImg || '/imagens/logo_gringa_style.png';
                        const eligibility = resolveProductPurchaseEligibility(product as unknown as MerchantProductInput);

                        return (
                            <motion.div 
                                key={`${item.produto_id}-${index}`}
                                initial={{ opacity: 1, x: 0 }}
                                exit={{ opacity: 0, x: -100, transition: { duration: 0.2 } }}
                                style={{ display: 'flex', gap: '15px', backgroundColor: '#1a1a1a', padding: '15px', borderRadius: '8px', border: eligibility.purchasable ? '1px solid #333' : '1px solid #dc3545', position: 'relative', width: '100%', boxSizing: 'border-box' }}
                            >
                                <div style={{ width: '100px', height: '100px', flexShrink: 0 }}>
                                    <Link href={`/produto/${getCanonicalProductSlug(product)}`}>
                                        <Image
                                            src={getProxiedImageUrl(imageUrl)}
                                            alt={product.nome}
                                            width={100}
                                            height={100}
                                            style={{ objectFit: 'cover', borderRadius: '6px', width: '100%', height: '100%' }}
                                        />
                                    </Link>
                                </div>

                                <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
                                    <div style={{ overflow: 'hidden' }}>
                                        <Link href={`/produto/${getCanonicalProductSlug(product)}`} style={{ fontWeight: 'bold', fontSize: '1.1rem', color: 'white', textDecoration: 'none', display: 'block', paddingRight: '25px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                            {product.nome}
                                        </Link>
                                        {item.variante && (
                                            <p style={{ fontSize: '0.85rem', color: '#aaa', marginTop: '4px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                                {item.variante.tipo}: {item.variante.opcao}
                                            </p>
                                        )}
                                        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', marginTop: '6px' }}>
                                            {!eligibility.purchasable ? (
                                                <span style={{ display: 'inline-block', padding: '2px 8px', borderRadius: '4px', fontSize: '0.75rem', fontWeight: 700, backgroundColor: '#dc3545', color: '#fff', textTransform: 'uppercase' }}>
                                                    Fora de Estoque
                                                </span>
                                            ) : eligibility.isPreorder ? (
                                                <span style={{ display: 'inline-block', padding: '2px 8px', borderRadius: '4px', fontSize: '0.75rem', fontWeight: 700, backgroundColor: 'rgba(15, 23, 42, 0.92)', color: '#93c5fd', border: '1px solid rgba(96, 165, 250, 0.65)', textTransform: 'uppercase' }}>
                                                    {eligibility.availabilityDate
                                                        ? `Pré-venda · previsão ${formatAvailabilityDate(eligibility.availabilityDate)}`
                                                        : 'Pré-venda'}
                                                </span>
                                            ) : eligibility.isBackorder ? (
                                                <span style={{ display: 'inline-block', padding: '2px 8px', borderRadius: '4px', fontSize: '0.75rem', fontWeight: 700, backgroundColor: 'rgba(20, 12, 0, 0.92)', color: '#ffb347', border: '1px solid rgba(255, 165, 0, 0.6)', textTransform: 'uppercase' }}>
                                                    {eligibility.availabilityDate
                                                        ? `Em reposição · previsão ${formatAvailabilityDate(eligibility.availabilityDate)}`
                                                        : 'Em reposição'}
                                                </span>
                                            ) : eligibility.manufacturingMode === 'sob_encomenda' ? (
                                                <span style={{ display: 'inline-block', padding: '2px 8px', borderRadius: '4px', fontSize: '0.75rem', fontWeight: 700, backgroundColor: 'rgba(20, 12, 0, 0.92)', color: '#ffb347', border: '1px solid rgba(255, 165, 0, 0.6)', textTransform: 'uppercase' }}>
                                                    Sob Encomenda
                                                </span>
                                            ) : null}
                                            {!eligibility.purchasable && eligibility.reason && (
                                                <span style={{ fontSize: '0.8rem', color: '#ff8a8a' }}>
                                                    {eligibility.reason}
                                                </span>
                                            )}
                                        </div>
                                    </div>

                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '10px', gap: '10px', flexWrap: 'wrap' }}>
                                        <div style={{ display: 'flex', alignItems: 'center', backgroundColor: '#000', borderRadius: '4px', border: '1px solid #444', flexShrink: 0 }}>
                                            <button 
                                                type="button"
                                                aria-label={`Diminuir quantidade de ${product.nome}`}
                                                onClick={() => {
                                                    setQtyDrafts(prev => {
                                                        const next = { ...prev };
                                                        delete next[index];
                                                        return next;
                                                    });
                                                    handleUpdateQuantity(index, Math.max(1, item.quantidade - 1));
                                                }}
                                                style={{ background: 'none', border: 'none', color: '#fff', padding: '5px 12px', cursor: 'pointer', fontSize: '1.2rem' }}
                                            >-</button>
                                            <input
                                                type="number"
                                                aria-label={`Quantidade de ${product.nome}`}
                                                value={qtyDrafts[index] ?? String(item.quantidade)}
                                                min="1"
                                                max="99"
                                                onChange={(e) => {
                                                    const raw = e.target.value;
                                                    setQtyDrafts(prev => ({ ...prev, [index]: raw }));
                                                    const parsed = parseInt(raw, 10);
                                                    if (!Number.isNaN(parsed) && parsed >= 1 && parsed <= 99) {
                                                        handleUpdateQuantity(index, parsed);
                                                    }
                                                }}
                                                onBlur={() => {
                                                    const raw = qtyDrafts[index];
                                                    setQtyDrafts(prev => {
                                                        const next = { ...prev };
                                                        delete next[index];
                                                        return next;
                                                    });
                                                    if (raw !== undefined) {
                                                        const parsed = parseInt(raw, 10);
                                                        const clamped = Number.isNaN(parsed) ? 1 : Math.max(1, Math.min(99, parsed));
                                                        if (clamped !== item.quantidade) {
                                                            handleUpdateQuantity(index, clamped);
                                                        }
                                                    }
                                                }}
                                                style={{ width: '36px', textAlign: 'center', background: 'transparent', border: 'none', color: 'white', fontWeight: 'bold', MozAppearance: 'textfield' }}
                                            />
                                            <button 
                                                type="button"
                                                aria-label={`Aumentar quantidade de ${product.nome}`}
                                                onClick={() => {
                                                    setQtyDrafts(prev => {
                                                        const next = { ...prev };
                                                        delete next[index];
                                                        return next;
                                                    });
                                                    handleUpdateQuantity(index, Math.min(99, item.quantidade + 1));
                                                }}
                                                disabled={item.quantidade >= 99}
                                                style={{ background: 'none', border: 'none', color: '#fff', padding: '5px 12px', cursor: item.quantidade >= 99 ? 'not-allowed' : 'pointer', fontSize: '1.2rem', opacity: item.quantidade >= 99 ? 0.4 : 1 }}
                                            >+</button>
                                        </div>
                                        <div style={{ fontWeight: 'bold', fontSize: '1.2rem', color: 'var(--cor-destaque)', whiteSpace: 'nowrap' }}>
                                            R$ {(getPrecoFinal(product) * item.quantidade).toFixed(2).replace('.', ',')}
                                        </div>
                                    </div>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => setItemToDelete(index)}
                                    aria-label={`Remover ${product.nome} do carrinho`}
                                    title="Remover item"
                                    style={{ position: 'absolute', top: '15px', right: '15px', background: 'none', border: 'none', color: '#a1a1aa', cursor: 'pointer' }}
                                >
                                    <Trash2 size={20} />
                                </button>
                            </motion.div>
                        );
                    })}
                    </AnimatePresence>
                </div>

                <div
                    onFocusCapture={triggerBeginCheckoutOnce}
                    style={{ flex: '1 1 350px', maxWidth: '100%', background: '#111', padding: '25px', borderRadius: '10px', border: '1px solid #333', position: 'sticky', top: '20px', boxSizing: 'border-box' }}
                >
                    
                    <div style={{ marginBottom: '15px' }}>
                        <label htmlFor="cart-client-name" style={{ display: 'block', marginBottom: '5px', color: '#ccc', fontSize: '0.9rem' }}>Seu Nome Completo</label>
                        <motion.div
                            animate={{ boxShadow: focusedInput === 'name' ? '0 0 10px rgba(255, 165, 0, 0.3)' : '0 0 0px rgba(255, 165, 0, 0)' }}
                            transition={{ duration: 0.2 }}
                            style={{ borderRadius: '6px' }}
                        >
                            <input
                                id="cart-client-name"
                                type="text"
                                placeholder="Para quem será o pedido?"
                                value={clientName}
                                onChange={(e) => setClientName(e.target.value)}
                                onFocus={() => setFocusedInput('name')}
                                onBlur={() => setFocusedInput(null)}
                                style={{ width: '100%', padding: '12px', borderRadius: '6px', border: '1px solid #555', background: '#222', color: 'white', boxSizing: 'border-box' }}
                            />
                        </motion.div>
                    </div>

                    <div style={{ marginBottom: '15px' }}>
                        <label htmlFor="cart-client-cpf" style={{ display: 'block', marginBottom: '5px', color: '#ccc', fontSize: '0.9rem' }}>
                            {country === 'BR' ? 'CPF do Comprador' : 'Documento / ID (Opcional)'}
                        </label>
                        <motion.div
                            animate={{ boxShadow: focusedInput === 'cpf' ? '0 0 10px rgba(255, 165, 0, 0.3)' : '0 0 0px rgba(255, 165, 0, 0)' }}
                            transition={{ duration: 0.2 }}
                            style={{ borderRadius: '6px' }}
                        >
                            <input
                                id="cart-client-cpf"
                                type="text"
                                placeholder={country === 'BR' ? "000.000.000-00" : "Passaporte / Tax ID"}
                                maxLength={country === 'BR' ? 14 : 30}
                                value={clientCpf}
                                onChange={handleCpfChange}
                                onFocus={() => setFocusedInput('cpf')}
                                onBlur={() => setFocusedInput(null)}
                                style={{ width: '100%', padding: '12px', borderRadius: '6px', border: '1px solid #555', background: '#222', color: 'white', boxSizing: 'border-box' }}
                            />
                        </motion.div>
                    </div>

                    <div style={{ marginBottom: '15px', background: 'rgba(255,255,255,0.03)', padding: '15px', borderRadius: '8px', border: '1px solid #333' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '5px' }}>
                            <label htmlFor="cart-cep" style={{ color: '#ccc', fontSize: '0.9rem' }}>CEP de Entrega (Opcional)</label>
                            {loadingCep && <span role="status" aria-live="polite" style={{ fontSize: '0.8rem', color: '#25D366' }}>Buscando...</span>}
                        </div>
                        <div style={{ display: 'flex', gap: '8px', marginBottom: '10px', minWidth: 0 }}>
                            <select
                                aria-label="País de entrega"
                                value={country}
                                onChange={(e) => {
                                    const nextCountry = e.target.value;
                                    cepAbortControllerRef.current?.abort();
                                    shippingAbortControllerRef.current?.abort();
                                    setLoadingCep(false);
                                    setLoadingShipping(false);
                                    setAllowManualAddress(false);
                                    setCountry(nextCountry);
                                    setCep('');
                                    setShippingOptions([]);
                                    setSelectedShipping(null);
                                    setEndereco({ rua: '', numero: '', complemento: '', bairro: '', cidade: '', estado: '' });
                                    if (nextCountry === 'BR' && clientCpf) {
                                        setClientCpf(formatCpf(clientCpf));
                                    }
                                }}
                                style={{ flexShrink: 0, padding: '10px', borderRadius: '6px', border: '1px solid #555', background: '#222', color: 'white' }}
                            >
                                <option value="BR">🇧🇷 Brasil</option>
                                <option value="US">🇺🇸 USA</option>
                                <option value="PT">🇵🇹 Portugal</option>
                                <option value="INT">🌍 Outro País</option>
                            </select>
                            <input
                                id="cart-cep"
                                type="text"
                                placeholder={country === 'BR' ? "00000000" : "Postal Code"}
                                maxLength={country === 'BR' ? 8 : 20}
                                value={cep}
                                onChange={handleCepChange}
                                onBlur={() => {
                                    if (country !== 'BR' && cep.length >= 3) {
                                        calcularFrete(cep, country);
                                    }
                                }}
                                style={{ flex: 1, minWidth: 0, padding: '10px', borderRadius: '6px', border: '1px solid #555', background: '#222', color: 'white', boxSizing: 'border-box' }}
                            />
                        </div>
                        {(country === 'BR' ? cep.length === 8 : cep.length >= 3) && (
                            <motion.div 
                                initial={{ opacity: 0, y: -10 }}
                                animate={{ opacity: 1, y: 0 }}
                                transition={{ duration: 0.3 }}
                                style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}
                            >
                                <input type="text" aria-label="Rua ou Avenida" placeholder="Rua / Avenida" value={endereco.rua} onChange={e => setEndereco({...endereco, rua: e.target.value})} style={{ width: '100%', padding: '10px', borderRadius: '6px', border: '1px solid #444', background: '#111', color: 'white', boxSizing: 'border-box' }} />
                                <div style={{ display: 'flex', gap: '8px', width: '100%' }}>
                                    <input type="text" aria-label="Número do endereço" placeholder="Número" value={endereco.numero} onChange={e => setEndereco({...endereco, numero: e.target.value})} style={{ width: '80px', flexShrink: 0, padding: '10px', borderRadius: '6px', border: '1px solid #444', background: '#111', color: 'white', boxSizing: 'border-box' }} required />
                                    <input type="text" aria-label="Complemento" placeholder="Complemento" value={endereco.complemento} onChange={e => setEndereco({...endereco, complemento: e.target.value})} style={{ flex: 1, minWidth: 0, padding: '10px', borderRadius: '6px', border: '1px solid #444', background: '#111', color: 'white', boxSizing: 'border-box' }} />
                                </div>
                                <input type="text" aria-label="Bairro" placeholder="Bairro" value={endereco.bairro} onChange={e => setEndereco({...endereco, bairro: e.target.value})} style={{ width: '100%', padding: '10px', borderRadius: '6px', border: '1px solid #444', background: '#111', color: 'white', boxSizing: 'border-box' }} />
                                <div style={{ display: 'flex', gap: '8px', width: '100%' }}>
                                    <input type="text" aria-label="Cidade" placeholder="Cidade" value={endereco.cidade} onChange={e => setEndereco({...endereco, cidade: e.target.value})} style={{ flex: 1, minWidth: 0, padding: '10px', borderRadius: '6px', border: '1px solid #444', background: '#111', color: country === 'BR' && !allowManualAddress ? '#ccc' : 'white', boxSizing: 'border-box' }} readOnly={country === 'BR' && !allowManualAddress} />
                                    <input type="text" aria-label={country === 'BR' ? 'Estado (UF)' : 'Estado ou Província'} placeholder={country === 'BR' ? "UF" : "Estado"} value={endereco.estado} onChange={e => setEndereco({...endereco, estado: e.target.value})} style={{ width: '90px', flexShrink: 0, padding: '10px', borderRadius: '6px', border: '1px solid #444', background: '#111', color: country === 'BR' && !allowManualAddress ? '#ccc' : 'white', textAlign: 'center', boxSizing: 'border-box' }} readOnly={country === 'BR' && !allowManualAddress} />
                                </div>
                                
                                <div role="status" aria-live="polite" style={{ marginTop: '15px' }}>
                                    {loadingShipping ? (
                                        <div style={{ color: '#aaa', fontSize: '0.9rem' }}>Calculando opções de frete...</div>
                                    ) : shippingOptions.length > 0 ? (
                                        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                                            <p style={{ margin: '0 0 5px 0', fontSize: '0.9rem', color: '#aaa' }}>Selecione o Frete:</p>
                                            {shippingOptions.map((option) => {
                                                const priceValue = parseShippingPrice(option);
                                                const days = option.custom_delivery_time ?? option.delivery_time;
                                                return (
                                                    <label key={option.id} style={{ display: 'flex', alignItems: 'center', gap: '10px', background: '#1a1a1a', padding: '10px', borderRadius: '6px', cursor: 'pointer', border: selectedShipping?.id === option.id ? '1px solid var(--cor-destaque)' : '1px solid #333' }}>
                                                        <input 
                                                            type="radio" 
                                                            name="shipping_option" 
                                                            checked={selectedShipping?.id === option.id}
                                                            onChange={() => setSelectedShipping(option)}
                                                        />
                                                        <div style={{ display: 'flex', justifyContent: 'space-between', width: '100%', alignItems: 'center' }}>
                                                            <div>
                                                                <strong style={{ color: 'white' }}>{option.name}</strong>
                                                                <div style={{ fontSize: '0.8rem', color: '#a1a1aa' }}>Até {days} dias úteis</div>
                                                                {option.is_estimate && <div style={{ fontSize: '0.75rem', color: '#d6b36a' }}>Estimativa; confirmar no WhatsApp</div>}
                                                            </div>
                                                            <div style={{ fontWeight: 'bold', color: 'var(--cor-destaque)' }}>
                                                                {priceValue !== null ? `R$ ${priceValue.toFixed(2).replace('.', ',')}` : 'A confirmar'}
                                                            </div>
                                                        </div>
                                                    </label>
                                                )
                                            })}
                                        </div>
                                    ) : !loadingShipping && endereco.cidade ? (
                                        <div style={{ color: '#ff4444', fontSize: '0.9rem' }}>Não foi possível calcular o frete automaticamente. O vendedor informará o valor.</div>
                                    ) : null}
                                </div>
                            </motion.div>
                        )}
                    </div>

                    <div style={{ marginBottom: '15px' }}>
                        <label htmlFor="cart-payment-method" style={{ display: 'block', marginBottom: '5px', color: '#ccc', fontSize: '0.9rem' }}>Forma de Pagamento</label>
                        <select
                            id="cart-payment-method"
                            value={paymentMethod}
                            onChange={(e) => setPaymentMethod(e.target.value)}
                            style={{ width: '100%', padding: '12px', borderRadius: '6px', border: '1px solid #555', background: '#222', color: 'white', boxSizing: 'border-box' }}
                        >
                            <option value="PIX">PIX (Aprovação Imediata)</option>
                            <option value="Cartão de Crédito">Cartão de Crédito</option>
                        </select>
                    </div>

                    {paymentMethod === 'Cartão de Crédito' && (
                        <div style={{ marginBottom: '20px' }}>
                            <label htmlFor="cart-installments" style={{ display: 'block', marginBottom: '5px', color: '#ccc', fontSize: '0.9rem' }}>Parcelas</label>
                            <select
                                id="cart-installments"
                                value={installments}
                                onChange={(e) => setInstallments(e.target.value)}
                                style={{ width: '100%', padding: '12px', borderRadius: '6px', border: '1px solid #555', background: '#222', color: 'white', boxSizing: 'border-box' }}
                            >
                                <option value="1x">1x </option>
                                <option value="2x">2x </option>
                                <option value="3x">3x </option>
                                <option value="12x">Em até 12x</option>
                            </select>
                        </div>
                    )}

                    <div style={{ margin: '20px 0' }}>
                        <div style={{ display: 'flex', gap: '10px' }}>
                            <input
                                type="text"
                                aria-label="Código de cupom de desconto"
                                placeholder="Tem um cupom?"
                                value={couponCode}
                                onChange={(e) => setCouponCode(e.target.value)}
                                disabled={!!appliedCoupon}
                                style={{ flex: 1, minWidth: 0, padding: '10px', borderRadius: '6px', border: '1px solid #555', background: '#222', color: 'white', boxSizing: 'border-box' }}
                            />
                            <button
                                type="button"
                                onClick={appliedCoupon ? () => { setAppliedCoupon(null); setCouponCode(''); setCouponMessage(null); } : handleApplyCoupon}
                                disabled={validatingCoupon}
                                style={{
                                    padding: '10px 20px',
                                    borderRadius: '6px',
                                    border: 'none',
                                    background: appliedCoupon ? '#dc3545' : '#444',
                                    color: 'white',
                                    cursor: 'pointer',
                                    fontWeight: 'bold',
                                    whiteSpace: 'nowrap'
                                }}
                            >
                                {validatingCoupon ? '...' : (appliedCoupon ? 'Remover' : 'Aplicar')}
                            </button>
                        </div>
                        {couponMessage && (
                            <p role="status" aria-live="polite" style={{ fontSize: '0.85em', marginTop: '8px', color: couponMessage.type === 'error' ? '#ff4444' : '#00ff88' }}>
                                {couponMessage.text}
                            </p>
                        )}
                    </div>

                    <div style={{ height: '1px', backgroundColor: '#333', margin: '25px 0' }} />

                    <h2 style={{ fontSize: '1.3rem', marginTop: 0, marginBottom: '20px', borderBottom: '1px solid #333', paddingBottom: '10px' }}>Resumo Final do Pedido</h2>

                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '10px', color: '#ccc' }}>
                        <span>Subtotal ({items.length} itens)</span>
                        <span style={{ whiteSpace: 'nowrap' }}>R$ {calculateSubtotal().toFixed(2).replace('.', ',')}</span>
                    </div>

                    {appliedCoupon && (
                        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '10px', color: '#00ff88' }}>
                            <span>Desconto ({appliedCoupon.codigo})</span>
                            <span style={{ whiteSpace: 'nowrap' }}>- R$ {appliedCoupon.desconto_calculado.toFixed(2).replace('.', ',')}</span>
                        </div>
                    )}

                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '10px', color: '#ccc' }}>
                        <span>Frete</span>
                        <span style={{ whiteSpace: 'nowrap' }}>
                            {selectedShipping
                                ? (() => {
                                    const priceValue = parseShippingPrice(selectedShipping);
                                    return priceValue !== null
                                        ? `+ R$ ${priceValue.toFixed(2).replace('.', ',')}`
                                        : 'A confirmar';
                                })()
                                : 'A calcular'}
                        </span>
                    </div>

                    <div style={{ display: 'flex', justifyContent: 'space-between', margin: '25px 0', fontSize: '1.8rem', fontWeight: '900', color: 'white', alignItems: 'center' }}>
                        <span>Total</span>
                        <span style={{ whiteSpace: 'nowrap' }}>R$ {totalCalculado.toFixed(2).replace('.', ',')}</span>
                    </div>

                    <motion.button
                        onClick={handleCheckout}
                        disabled={isCheckingOut || hasUnavailableItems}
                        whileHover={hasUnavailableItems ? undefined : { scale: 1.02, boxShadow: '0 8px 20px rgba(37, 211, 102, 0.5)' }}
                        whileTap={hasUnavailableItems ? undefined : { scale: 0.98 }}
                        style={{
                            width: '100%',
                            padding: '18px',
                            background: '#25D366', 
                            color: '#052e16',
                            border: 'none',
                            borderRadius: '6px',
                            fontSize: '1.1rem',
                            fontWeight: 'bold',
                            cursor: hasUnavailableItems ? 'not-allowed' : (isCheckingOut ? 'wait' : 'pointer'),
                            opacity: (isCheckingOut || hasUnavailableItems) ? 0.55 : 1,
                            textTransform: 'uppercase',
                            boxShadow: '0 4px 15px rgba(37, 211, 102, 0.3)',
                            boxSizing: 'border-box'
                        }}
                    >
                        {hasUnavailableItems
                            ? 'REMOVA ITENS INDISPONÍVEIS'
                            : (isCheckingOut ? 'VALIDANDO PEDIDO...' : 'FINALIZAR PEDIDO NO ZAP')}
                    </motion.button>

                    {infinitePayReturnStatus && (
                        <div
                            role="status"
                            style={{
                                marginTop: '12px',
                                padding: '12px',
                                borderRadius: '6px',
                                border: '1px solid #444',
                                backgroundColor:
                                    infinitePayReturnStatus.type === 'success'
                                        ? 'rgba(40, 167, 69, 0.15)'
                                        : infinitePayReturnStatus.type === 'error'
                                            ? 'rgba(220, 53, 69, 0.15)'
                                            : 'rgba(255, 193, 7, 0.12)',
                                color: '#f4f4f5',
                                fontSize: '0.85rem',
                                lineHeight: '1.4',
                            }}
                        >
                            {infinitePayReturnStatus.message}
                        </div>
                    )}

                    {infinitePayEnabled && (
                        <div
                            style={{
                                marginTop: '14px',
                                paddingTop: '14px',
                                borderTop: '1px solid #333',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: '10px',
                            }}
                        >
                            <input
                                type="email"
                                value={infinitePayEmail}
                                onChange={(e) => setInfinitePayEmail(e.target.value)}
                                placeholder="E-mail para pagamento online (InfinitePay)"
                                aria-label="E-mail para pagamento online"
                                style={{
                                    width: '100%',
                                    padding: '10px 12px',
                                    borderRadius: '6px',
                                    border: '1px solid #444',
                                    backgroundColor: '#1a1a1a',
                                    color: '#fff',
                                    fontSize: '0.9rem',
                                    boxSizing: 'border-box',
                                }}
                            />
                            <input
                                type="tel"
                                value={infinitePayPhone}
                                onChange={(e) => setInfinitePayPhone(e.target.value)}
                                placeholder="WhatsApp / Telefone (opcional)"
                                aria-label="Telefone para pagamento online"
                                style={{
                                    width: '100%',
                                    padding: '10px 12px',
                                    borderRadius: '6px',
                                    border: '1px solid #444',
                                    backgroundColor: '#1a1a1a',
                                    color: '#fff',
                                    fontSize: '0.9rem',
                                    boxSizing: 'border-box',
                                }}
                            />
                            {infinitePayReconfirmMsg && (
                                <div
                                    role="status"
                                    style={{
                                        padding: '10px 12px',
                                        borderRadius: '6px',
                                        border: '1px solid #38bdf8',
                                        backgroundColor: 'rgba(56, 189, 248, 0.12)',
                                        color: '#e0f2fe',
                                        fontSize: '0.82rem',
                                        lineHeight: '1.4',
                                    }}
                                >
                                    {infinitePayReconfirmMsg}
                                </div>
                            )}
                            {infinitePayFallbackMsg && (
                                <div
                                    role="alert"
                                    style={{
                                        padding: '10px 12px',
                                        borderRadius: '6px',
                                        border: '1px solid #f59e0b',
                                        backgroundColor: 'rgba(245, 158, 11, 0.12)',
                                        color: '#fde68a',
                                        fontSize: '0.82rem',
                                        lineHeight: '1.4',
                                    }}
                                >
                                    {infinitePayFallbackMsg} Use o botão{' '}
                                    <strong>FINALIZAR PEDIDO NO ZAP</strong> acima para manter o valor exato.
                                </div>
                            )}
                            <button
                                type="button"
                                onClick={handleInfinitePayCheckout}
                                disabled={isInfinitePayLoading || isCheckingOut || hasUnavailableItems}
                                style={{
                                    width: '100%',
                                    padding: '14px',
                                    backgroundColor: '#2563eb',
                                    color: '#ffffff',
                                    border: 'none',
                                    borderRadius: '6px',
                                    fontSize: '0.95rem',
                                    fontWeight: 'bold',
                                    cursor:
                                        isInfinitePayLoading || isCheckingOut || hasUnavailableItems
                                            ? 'not-allowed'
                                            : 'pointer',
                                    opacity:
                                        isInfinitePayLoading || isCheckingOut || hasUnavailableItems
                                            ? 0.65
                                            : 1,
                                    boxSizing: 'border-box',
                                }}
                            >
                                {isInfinitePayLoading
                                    ? 'GERANDO LINK INFINITEPAY...'
                                    : infinitePayConfirmedQuote
                                      ? 'CONFIRMAR NOVO TOTAL E PAGAR ONLINE'
                                      : 'PAGAR ONLINE (PIX / CARTÃO)'}
                            </button>
                        </div>
                    )}

                    <div style={{ display: 'flex', justifyContent: 'space-around', marginTop: '20px', color: '#a1a1aa' }}>
                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '5px', fontSize: '0.75rem' }}>
                            <ShieldCheck size={20} color="#28a745" /> <span>Compra Segura</span>
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '5px', fontSize: '0.75rem' }}>
                            <Truck size={20} color="var(--cor-destaque)" /> <span>Envio Rápido</span>
                        </div>
                    </div>
                    <p style={{ marginTop: '16px', fontSize: '0.78rem', color: '#a1a1aa', textAlign: 'center', lineHeight: '1.4' }}>
                        Seus dados estão protegidos pela nossa{' '}
                        <Link href="/privacidade" style={{ color: '#aaa', textDecoration: 'underline' }}>Política de Privacidade</Link>
                        . Garantia legal com direito de{' '}
                        <Link href="/devolucao-e-reembolso" style={{ color: '#aaa', textDecoration: 'underline' }}>Devolução e Reembolso</Link>.
                    </p>
                </div>
            </div>

            {itemToDelete !== null && (
                <div
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="cart-delete-dialog-title"
                    onClick={(e) => {
                        if (e.target === e.currentTarget) setItemToDelete(null);
                    }}
                    style={{
                    position: 'fixed', top: 0, left: 0, width: '100%', height: '100%',
                    backgroundColor: 'rgba(0,0,0,0.8)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 1000
                }}>
                    <div style={{
                        backgroundColor: '#222', padding: '30px', borderRadius: '10px', maxWidth: '400px', width: '90%', textAlign: 'center', border: '1px solid #444', boxSizing: 'border-box'
                    }}>
                        <h2 id="cart-delete-dialog-title" style={{ marginBottom: '15px', color: 'white', fontSize: '1.5rem' }}>Remover Item?</h2>
                        <p style={{ marginBottom: '25px', color: '#ccc' }}>Tem certeza que deseja apagar este item do carrinho?</p>
                        <div style={{ display: 'flex', gap: '15px', justifyContent: 'center', flexWrap: 'wrap' }}>
                            <button
                                ref={keepItemBtnRef}
                                type="button"
                                onClick={() => setItemToDelete(null)}
                                style={{ padding: '12px 25px', borderRadius: '6px', border: 'none', backgroundColor: '#444', color: 'white', cursor: 'pointer', fontWeight: 'bold' }}
                            >
                                Manter Item
                            </button>
                            <button
                                type="button"
                                onClick={confirmDelete}
                                style={{ padding: '12px 25px', borderRadius: '6px', border: 'none', backgroundColor: '#dc3545', color: 'white', cursor: 'pointer', fontWeight: 'bold' }}
                            >
                                Sim, Remover
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
