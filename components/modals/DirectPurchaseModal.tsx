'use client';

import { useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import { Product, ProductVariant } from '@/types';
import Modal from '@/components/Modal';
import { useToast } from '@/context/ToastContext';
import Image from 'next/image';
import { buildStorageUrl, buildWhatsAppUrl } from '@/lib/site-config';
import { getProxiedImageUrl } from '@/utils/imageUrl';
import { getUnitPrice } from '@/lib/checkout-pricing';
import { resolveProductPurchaseEligibility, type MerchantProductInput } from '@/lib/merchant';
import { createOrderRecord } from '@/app/actions/checkout';
import { formatCpf, isValidCpf } from '@/lib/validation';
import { trackBeginCheckout } from '@/utils/analytics';

const BLUR_DATA_URL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

const resolveOriginalUrl = (path: string) => {
    if (!path) return '';
    if (path.startsWith('http') || path.startsWith('/')) return getProxiedImageUrl(path);
    return getProxiedImageUrl(buildStorageUrl(path));
};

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

interface DirectPurchaseModalProps {
    isOpen: boolean;
    onClose: () => void;
    product: Product | null;
    initialVariant?: { tipo: string; opcao: string } | null;
}

export default function DirectPurchaseModal({
    isOpen,
    onClose,
    product,
    initialVariant
}: DirectPurchaseModalProps) {
    const { showToast } = useToast();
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
    const [installments, setInstallments] = useState('1x');
    const [selectedVariant, setSelectedVariant] = useState<{ tipo: string; opcao: string } | null>(null);
    const [isCheckingOut, setIsCheckingOut] = useState(false);
    const [allowManualAddress, setAllowManualAddress] = useState(false);

    const isCheckingOutRef = useRef(false);
    const hasTrackedBeginCheckoutRef = useRef(false);
    const cepAbortControllerRef = useRef<AbortController | null>(null);
    const shippingAbortControllerRef = useRef<AbortController | null>(null);

    useEffect(() => {
        return () => {
            cepAbortControllerRef.current?.abort();
            shippingAbortControllerRef.current?.abort();
        };
    }, []);

    // Effect to reset state and handle variants when product opens
    useEffect(() => {
        if (!isOpen) {
            hasTrackedBeginCheckoutRef.current = false;
            cepAbortControllerRef.current?.abort();
            shippingAbortControllerRef.current?.abort();
            setLoadingCep(false);
            setLoadingShipping(false);
            return;
        }
        if (isOpen && product) {
            if (!hasTrackedBeginCheckoutRef.current) {
                hasTrackedBeginCheckoutRef.current = true;
                const initialUnitPrice = getUnitPrice(
                    {
                        id: product.id,
                        preco: product.preco,
                        preco_promocional: product.preco_promocional,
                        preco_pix: product.preco_pix,
                        em_estoque: product.em_estoque,
                        inicio_promocao: product.inicio_promocao,
                        fim_promocao: product.fim_promocao,
                    },
                    'pix'
                );
                trackBeginCheckout({
                    value: initialUnitPrice,
                    label: 'compra_rapida',
                    items: [{
                        item_id: product.id,
                        item_name: product.nome,
                        price: initialUnitPrice,
                        quantity: 1,
                    }],
                });
            }
            setClientName('');
            setClientCpf('');
            setPaymentMethod('PIX');
            setInstallments('1x');
            setAllowManualAddress(false);

            // Handle Variant Logic
            const variants = product.variants as unknown as ProductVariant;
            if (initialVariant) {
                setSelectedVariant(initialVariant);
            } else if (variants && variants.opcoes && variants.opcoes.length > 0) {
                // Auto-select first variant if none provided
                setSelectedVariant({ tipo: variants.tipo, opcao: variants.opcoes[0] });
            } else {
                setSelectedVariant(null);
            }
        }
    }, [isOpen, product, initialVariant]);

    const eligibility = product ? resolveProductPurchaseEligibility(product as unknown as MerchantProductInput) : null;

    if (!product) return null;

    const getPrecoFinal = (p: Product) => {
        return getUnitPrice(
            {
                id: p.id,
                preco: p.preco,
                preco_promocional: p.preco_promocional,
                preco_pix: p.preco_pix,
                em_estoque: p.em_estoque,
                inicio_promocao: p.inicio_promocao,
                fim_promocao: p.fim_promocao,
            },
            paymentMethod === 'PIX' ? 'pix' : 'cartao_credito'
        );
    };

    const calcularFrete = async (postalCode: string, selectedCountry: string) => {
        if (!postalCode) return;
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
                    product_id: product.id
                })
            });
            if (!shipRes.ok) {
                const errData = await shipRes.json().catch(() => null);
                showToast(errData?.error || 'Não foi possível calcular o frete.', 'error');
                return;
            }
            const shipData = await shipRes.json();
            if (Array.isArray(shipData) && shipData.length > 0) {
                setShippingOptions(shipData);
                setSelectedShipping(shipData[0]); 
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

    const handleDirectPurchase = async () => {
        if (isCheckingOutRef.current) return;
        if (eligibility && !eligibility.purchasable) {
            showToast(eligibility.reason || 'Este produto não está disponível para compra no momento.', 'error');
            return;
        }
        if (!clientName.trim()) {
            showToast('Por favor, preencha seu nome.', 'error');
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
            showToast('Por favor, preencha o número do endereço.', 'error');
            return;
        }
        if (country !== 'BR' && cep.length > 0 && cep.length < 3) {
            showToast('Informe um código postal válido.', 'error');
            return;
        }
        if (country !== 'BR' && cep.length >= 3 && (!endereco.rua || !endereco.numero || !endereco.cidade || !endereco.estado)) {
            showToast('Por favor, preencha o endereço completo para envio internacional.', 'error');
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

        try {
            const totalResponse = await fetch('/api/calculate-total', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    itens: [{
                        produto_id: product.id,
                        quantidade: 1,
                        variante: selectedVariant,
                    }],
                    metodo_pagamento: paymentMethod,
                }),
            });
            const quote = await totalResponse.json();
            if (!totalResponse.ok) throw new Error(quote.error || 'Não foi possível validar o produto.');

            const hasShippingAddress = country === 'BR' ? cep.length === 8 : cep.length >= 3;
            let currentShipping = selectedShipping;
            if (hasShippingAddress && selectedShipping) {
                const shippingResponse = await fetch('/api/shipping', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ to_postal_code: cep, country, product_id: product.id }),
                });
                const shippingQuote = await shippingResponse.json();
                if (!shippingResponse.ok) throw new Error(shippingQuote.error || 'Não foi possível validar o frete.');
                const options: ShippingOption[] = Array.isArray(shippingQuote)
                    ? shippingQuote
                    : shippingQuote.options || [];
                currentShipping = options.find((option) => String(option.id) === String(selectedShipping.id)) || null;
                if (!currentShipping) {
                    setShippingOptions(options);
                    setSelectedShipping(null);
                    throw new Error('O frete selecionado mudou. Escolha uma opção atualizada e tente novamente.');
                }
                const displayedShippingPrice = parseShippingPrice(selectedShipping);
                const updatedShippingPrice = parseShippingPrice(currentShipping);
                if (updatedShippingPrice === null) {
                    setShippingOptions(options);
                    setSelectedShipping(null);
                    throw new Error('O frete selecionado retornou um valor inválido. Escolha outra opção.');
                }
                if (displayedShippingPrice === null || Math.abs(displayedShippingPrice - updatedShippingPrice) > 0.009) {
                    setShippingOptions(options);
                    setSelectedShipping(currentShipping);
                    throw new Error(
                        `O valor do frete foi atualizado para R$ ${updatedShippingPrice.toFixed(2).replace('.', ',')}. Confira o novo total e tente novamente.`
                    );
                }
            }

            const quotedItem = quote.itens?.[0];
            if (!quotedItem) throw new Error('Não foi possível obter o preço atualizado do produto.');
            const productPrice = Number(quotedItem.total_item);
            const shippingAmount = currentShipping
                ? (parseShippingPrice(currentShipping) ?? 0)
                : 0;
            const finalTotal = Number(quote.total) + shippingAmount;
            const formatCurrency = (value: number) => value.toFixed(2).replace('.', ',');

            // Registra o pedido no banco de dados
            const orderResult = await createOrderRecord({
                clienteNome: clientName,
                clienteCpf: clientCpf.trim() || undefined,
                enderecoEntrega: hasShippingAddress ? {
                    ...endereco,
                    cep,
                    pais: country === 'BR' ? 'Brasil' : country,
                    freteEscolhido: currentShipping?.name,
                    prazoDias: currentShipping ? (currentShipping.custom_delivery_time ?? currentShipping.delivery_time) : undefined,
                } : null,
                itens: [{
                    produto_id: product.id,
                    nome: quotedItem.nome,
                    quantidade: 1,
                    preco_unitario: Number(quotedItem.preco_unitario),
                    total_item: productPrice,
                    variante: selectedVariant,
                }],
                subtotal: productPrice,
                desconto: 0,
                frete: shippingAmount,
                total: finalTotal,
                metodoPagamento: paymentMethod === 'Cartão de Crédito' ? `Cartão de Crédito (${installments})` : 'PIX',
            });

            if (!orderResult.success) {
                throw new Error(orderResult.error || 'Não foi possível registrar o pedido.');
            }

            const orderIdentifier = orderResult.codigoPedido || '';
            const analyticsItems = [{
                item_id: product.id,
                item_name: quotedItem.nome,
                price: Number(quotedItem.preco_unitario),
                quantity: 1,
                variant: selectedVariant ? `${selectedVariant.tipo}: ${selectedVariant.opcao}` : undefined,
            }];

            if (typeof window !== 'undefined') {
                if (typeof (window as any).trackAnalyticsEvent === 'function') {
                    (window as any).trackAnalyticsEvent({
                        event: 'conversion',
                        category: 'ecommerce',
                        action: 'purchase',
                        label: orderIdentifier || 'compra_rapida',
                        value: finalTotal,
                        customParameters: {
                            currency: 'BRL',
                            transaction_id: orderIdentifier,
                            shipping: shippingAmount,
                            items: analyticsItems,
                        },
                    });
                } else if (typeof (window as any).gtag === 'function') {
                    (window as any).gtag('event', 'purchase', {
                        transaction_id: orderIdentifier,
                        value: finalTotal,
                        currency: 'BRL',
                        shipping: shippingAmount,
                        items: analyticsItems,
                    });
                }
            }

            let message = `Olá, Gringa Style! 👋\n\nMeu nome é *${clientName}* e eu gostaria de comprar este item${orderIdentifier ? ` (*${orderIdentifier}*)` : ''}:\n`;
            if (clientCpf.trim()) {
                message += `📄 *${country === 'BR' ? 'CPF' : 'Documento'}:* ${clientCpf.trim()}\n`;
            }
            message += `\n*Produto:* ${quotedItem.nome}`;
            if (selectedVariant) message += `\n*Opção:* ${selectedVariant.tipo}: ${selectedVariant.opcao}`;
            message += `\n*Valor:* R$ ${formatCurrency(productPrice)}\n\n`;
            message += paymentMethod === 'Cartão de Crédito'
                ? `*Pagamento:* ${paymentMethod} em ${installments}\n\n`
                : `*Pagamento:* ${paymentMethod}\n\n`;

            if (hasShippingAddress) {
                message += `📍 *Endereço de Entrega*\n`;
                message += `País: ${country === 'BR' ? 'Brasil' : country}\n`;
                message += `${endereco.rua}, Nº ${endereco.numero}\n`;
                if (endereco.complemento) message += `Comp: ${endereco.complemento}\n`;
                message += `${endereco.bairro} - ${endereco.cidade}/${endereco.estado}\n`;
                message += `Postal Code/CEP: ${cep}\n`;
                if (currentShipping) {
                    const deliveryTime = currentShipping.custom_delivery_time ?? currentShipping.delivery_time;
                    const estimate = currentShipping.is_estimate ? ' — estimativa, confirmar no WhatsApp' : '';
                    message += `*Frete Escolhido:* ${currentShipping.name} (${deliveryTime} dias) - R$ ${formatCurrency(shippingAmount)}${estimate}\n`;
                }
            } else {
                message += `📍 *Entrega:* (Endereço não informado; frete a confirmar)\n`;
            }

            if (currentShipping) {
                message += `\n*TOTAL${currentShipping.is_estimate ? ' ESTIMADO' : ''}:* R$ ${formatCurrency(finalTotal)}\n\n`;
            } else {
                message += `\n*Subtotal do produto:* R$ ${formatCurrency(finalTotal)} (frete a confirmar no WhatsApp)\n\n`;
            }
            message += `Aguardo as instruções finais!`;

            const whatsappUrl = buildWhatsAppUrl(message);
            window.location.assign(whatsappUrl);
            onClose();
        } catch (error) {
            showToast(error instanceof Error ? error.message : 'Não foi possível validar o pedido.', 'error');
        } finally {
            isCheckingOutRef.current = false;
            setIsCheckingOut(false);
        }
    };

    const variants = product.variants as unknown as ProductVariant;
    const hasVariants = variants && variants.opcoes && variants.opcoes.length > 0;

    return (
        <Modal isOpen={isOpen} onClose={onClose} className="modal-compra-direta" ariaLabel="Finalizar Pedido">
            <div style={{ opacity: 1, transform: 'scale(1)', transition: 'opacity 0.3s ease, transform 0.3s ease' }}>
                <h2 className="modal-titulo">Finalizar Pedido</h2>
            <div id="modal-compra-resumo-produto">
                <div style={{ display: 'flex', gap: '15px', alignItems: 'center' }}>
                    <div style={{ position: 'relative', width: '80px', height: '80px', borderRadius: '5px', overflow: 'hidden', flexShrink: 0 }}>
                        <Image
                            src={resolveOriginalUrl((product.media_urls || product.imagens)?.find(u => !u.includes('.mp4')) || '/imagens/logo_gringa_style.png')}
                            alt={product.nome}
                            fill
                            sizes="80px"
                            style={{ objectFit: 'cover' }}
                            placeholder="blur"
                            blurDataURL={BLUR_DATA_URL}
                        />
                    </div>
                    <div>
                        <h3>{product.nome}</h3>
                        {selectedVariant && (
                            <p style={{ fontSize: '0.9rem', color: '#a1a1aa', marginTop: '4px' }}>
                                {selectedVariant.tipo}: {selectedVariant.opcao}
                            </p>
                        )}
                        <p style={{ fontSize: '1.2rem', fontWeight: 'bold', color: 'var(--cor-destaque)', marginTop: '4px' }}>
                            R$ {getPrecoFinal(product).toFixed(2).replace('.', ',')}
                        </p>
                        {paymentMethod === 'PIX' && product.preco_pix && product.preco_pix > 0 && (
                            <p style={{ fontSize: '0.85rem', color: '#fff', margin: '4px 0 0', fontWeight: '700' }}>Preço PIX</p>
                        )}
                        {eligibility?.isPreorder && eligibility.availabilityDate && (
                            <p style={{ fontSize: '0.85rem', color: '#93c5fd', margin: '6px 0 0', fontWeight: '600' }}>
                                Pré-venda — previsão: {new Date(eligibility.availabilityDate).toLocaleDateString('pt-BR', { timeZone: 'UTC' })}
                            </p>
                        )}
                        {eligibility?.isBackorder && eligibility.availabilityDate && (
                            <p style={{ fontSize: '0.85rem', color: '#ffb347', margin: '6px 0 0', fontWeight: '600' }}>
                                Em reposição — previsão: {new Date(eligibility.availabilityDate).toLocaleDateString('pt-BR', { timeZone: 'UTC' })}
                            </p>
                        )}
                    </div>
                </div>
            </div>

            {eligibility && !eligibility.purchasable && (
                <div
                    role="alert"
                    style={{
                        marginTop: '14px',
                        padding: '12px 14px',
                        borderRadius: '8px',
                        backgroundColor: 'rgba(220, 53, 69, 0.14)',
                        border: '1px solid #dc3545',
                        color: '#ffb3b3',
                        fontSize: '0.9rem',
                        lineHeight: 1.45,
                    }}
                >
                    <strong style={{ display: 'block', color: '#ff6b6b', marginBottom: '2px' }}>
                        {eligibility.label}
                    </strong>
                    <span>{eligibility.reason || 'Este produto não está disponível para compra no momento.'}</span>
                </div>
            )}

            {hasVariants && (
                <div className="campo-variante" style={{ marginTop: '15px', marginBottom: '15px' }}>
                    <label htmlFor="modal-variante-select" style={{ display: 'block', marginBottom: '5px', fontWeight: '500' }}>
                        Escolha {variants.tipo}:
                    </label>
                    <select
                        id="modal-variante-select"
                        className="select-pagamento" // Reusing styling
                        value={selectedVariant?.opcao || ''}
                        onChange={(e) => setSelectedVariant({ tipo: variants.tipo, opcao: e.target.value })}
                        style={{ width: '100%' }}
                    >
                        {variants.opcoes.map(opt => (
                            <option key={opt} value={opt}>{opt}</option>
                        ))}
                    </select>
                </div>
            )}

            <div className="campo-cliente" style={{ marginTop: hasVariants ? '0' : '15px' }}>
                <label htmlFor="modal-nome-cliente">Seu Nome Completo</label>
                <input
                    type="text"
                    id="modal-nome-cliente"
                    className="input-cliente"
                    placeholder="Digite seu nome"
                    value={clientName}
                    onChange={(e) => setClientName(e.target.value)}
                    required
                />
            </div>

            <div className="campo-cliente" style={{ marginTop: '10px' }}>
                <label htmlFor="modal-cpf-cliente">
                    {country === 'BR' ? 'CPF do Comprador' : 'Documento / ID (Opcional)'}
                </label>
                <input
                    type="text"
                    id="modal-cpf-cliente"
                    className="input-cliente"
                    placeholder={country === 'BR' ? "000.000.000-00" : "Passaporte / Tax ID"}
                    maxLength={country === 'BR' ? 14 : 30}
                    value={clientCpf}
                    onChange={handleCpfChange}
                    required={country === 'BR'}
                />
            </div>

            <div className="endereco-container" style={{ marginTop: '15px', padding: '15px', background: 'rgba(255,255,255,0.03)', borderRadius: '8px', border: '1px solid #333' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
                    <label htmlFor="modal-cep" style={{ fontWeight: 'bold' }}>CEP de Entrega (Opcional)</label>
                    {loadingCep && <span style={{ fontSize: '0.8rem', color: 'var(--cor-destaque)' }}>Buscando...</span>}
                </div>
                <div style={{ display: 'flex', gap: '8px', marginBottom: '10px', width: '100%', minWidth: 0 }}>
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
                        className="select-pagamento"
                        style={{ flex: '0 0 120px', minWidth: '120px', padding: '10px' }}
                    >
                        <option value="BR">🇧🇷 Brasil</option>
                        <option value="US">🇺🇸 USA</option>
                        <option value="PT">🇵🇹 Portugal</option>
                        <option value="INT">Outro País</option>
                    </select>
                    <input
                        type="text"
                        id="modal-cep"
                        className="input-cliente"
                        placeholder={country === 'BR' ? "00000000" : "Postal Code"}
                        maxLength={country === 'BR' ? 8 : 20}
                        value={cep}
                        onChange={handleCepChange}
                        onBlur={() => {
                            if (country !== 'BR' && cep.length >= 3) {
                                calcularFrete(cep, country);
                            }
                        }}
                        style={{ flex: 1, minWidth: 0, margin: 0 }}
                    />
                </div>

                {(country === 'BR' ? cep.length === 8 : cep.length >= 3) && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginTop: '5px' }}>
                        <input type="text" aria-label="Rua ou Avenida" className="input-cliente" placeholder="Rua / Avenida" value={endereco.rua} onChange={e => setEndereco({...endereco, rua: e.target.value})} />
                        <div style={{ display: 'flex', gap: '10px' }}>
                            <input type="text" aria-label="Número do endereço" className="input-cliente" placeholder="Número" value={endereco.numero} onChange={e => setEndereco({...endereco, numero: e.target.value})} style={{ width: '80px' }} required />
                            <input type="text" aria-label="Complemento" className="input-cliente" placeholder="Complemento" value={endereco.complemento} onChange={e => setEndereco({...endereco, complemento: e.target.value})} style={{ flex: 1 }} />
                        </div>
                        <input type="text" aria-label="Bairro" className="input-cliente" placeholder="Bairro" value={endereco.bairro} onChange={e => setEndereco({...endereco, bairro: e.target.value})} />
                        <div style={{ display: 'flex', gap: '10px' }}>
                            <input type="text" aria-label="Cidade" className="input-cliente" placeholder="Cidade" value={endereco.cidade} onChange={e => setEndereco({...endereco, cidade: e.target.value})} style={{ flex: 2 }} readOnly={country === 'BR' && !allowManualAddress} />
                            <input type="text" aria-label={country === 'BR' ? 'Estado (UF)' : 'Estado ou Província'} className="input-cliente" placeholder={country === 'BR' ? "UF" : "Estado"} value={endereco.estado} onChange={e => setEndereco({...endereco, estado: e.target.value})} style={{ flex: 1 }} readOnly={country === 'BR' && !allowManualAddress} />
                        </div>
                        
                        <div role="status" aria-live="polite" style={{ marginTop: '10px' }}>
                            {loadingShipping ? (
                                <div style={{ color: '#aaa', fontSize: '0.9rem' }}>Calculando frete...</div>
                            ) : shippingOptions.length > 0 ? (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                    <p style={{ margin: '0 0 5px 0', fontSize: '0.9rem', color: '#aaa' }}>Fretes disponíveis:</p>
                                    {shippingOptions.map((option) => {
                                        const priceValue = parseShippingPrice(option);
                                        const days = option.custom_delivery_time ?? option.delivery_time;
                                        return (
                                            <label key={option.id} style={{ display: 'flex', alignItems: 'center', gap: '10px', background: '#111', padding: '10px', borderRadius: '6px', cursor: 'pointer', border: selectedShipping?.id === option.id ? '1px solid var(--cor-destaque)' : '1px solid #333' }}>
                                                <input 
                                                    type="radio" 
                                                    name="shipping_option_modal" 
                                                    checked={selectedShipping?.id === option.id}
                                                    onChange={() => setSelectedShipping(option)}
                                                />
                                                <div style={{ display: 'flex', justifyContent: 'space-between', width: '100%', alignItems: 'center' }}>
                                                    <div>
                                                        <strong style={{ color: 'white', fontSize: '0.9rem' }}>{option.name}</strong>
                                                        <div style={{ fontSize: '0.75rem', color: '#a1a1aa' }}>Até {days} dias úteis</div>
                                                        {option.is_estimate && <div style={{ fontSize: '0.75rem', color: '#d6b36a' }}>Estimativa; confirmar no WhatsApp</div>}
                                                    </div>
                                                    <div style={{ fontWeight: 'bold', color: 'var(--cor-destaque)', fontSize: '0.9rem' }}>
                                                        {priceValue !== null ? `R$ ${priceValue.toFixed(2).replace('.', ',')}` : 'A confirmar'}
                                                    </div>
                                                </div>
                                            </label>
                                        )
                                    })}
                                </div>
                            ) : !loadingShipping && endereco.cidade ? (
                                <div style={{ color: '#ff4444', fontSize: '0.85rem' }}>Não foi possível calcular o frete online. O vendedor informará.</div>
                            ) : null}
                        </div>
                    </div>
                )}
            </div>

            <div className="resumo-pagamento">
                <label htmlFor="modal-forma-pagamento">Forma de Pagamento</label>
                <select
                    id="modal-forma-pagamento"
                    className="select-pagamento"
                    value={paymentMethod}
                    onChange={(e) => setPaymentMethod(e.target.value)}
                >
                    <option value="PIX">PIX</option>
                    <option value="Cartão de Crédito">Cartão de Crédito</option>
                </select>
            </div>

            {paymentMethod === 'Cartão de Crédito' && (
                <div className="resumo-pagamento">
                    <label htmlFor="modal-numero-parcelas">Parcelas</label>
                    <select
                        id="modal-numero-parcelas"
                        className="select-pagamento"
                        value={installments}
                        onChange={(e) => setInstallments(e.target.value)}
                    >
                        <option value="1x">1x (à vista)</option>
                        <option value="2x">2x</option>
                        <option value="3x">3x</option>
                        <option value="12x">12x</option>
                    </select>
                </div>
            )}

            <button
                type="button"
                className="btn btn-finalizar"
                onClick={handleDirectPurchase}
                disabled={isCheckingOut || (eligibility ? !eligibility.purchasable : false)}
                style={{
                    marginTop: '20px',
                    opacity: eligibility && !eligibility.purchasable ? 0.5 : 1,
                    cursor: eligibility && !eligibility.purchasable ? 'not-allowed' : undefined,
                }}
            >
                {eligibility && !eligibility.purchasable
                    ? 'Produto Indisponível'
                    : (isCheckingOut ? 'Validando pedido...' : 'Confirmar Pedido no WhatsApp')}
            </button>
            <p style={{ marginTop: '14px', fontSize: '0.78rem', color: '#a1a1aa', textAlign: 'center', lineHeight: '1.4' }}>
                Compra protegida conforme nossa{' '}
                <Link href="/privacidade" style={{ color: '#aaa', textDecoration: 'underline' }}>Política de Privacidade</Link>
                {' '}e garantia legal de{' '}
                <Link href="/devolucao-e-reembolso" style={{ color: '#aaa', textDecoration: 'underline' }}>Devolução e Reembolso</Link>.
            </p>
            </div>
        </Modal>
    );
}
