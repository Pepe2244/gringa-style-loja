'use server';

import { cookies } from 'next/headers';
import { createSupabaseAdminClient } from '@/lib/supabase-admin';
import { resolveMerchantRcFlags } from '@/lib/merchant-rc/flags';
import { ATTRIBUTION_CONSENT_COOKIE, ATTRIBUTION_CONSENT_REF, parseCheckoutAttribution } from '@/lib/merchant-rc/conversions/attribution';
import { isValidCpf } from '@/lib/validation';
import {
    aggregateCartItems,
    calculateCouponDiscount,
    getUnitPriceWithCampaign,
    normalizePaymentMethod,
    roundCurrency,
    type CouponForCheckout,
    type PricedProduct,
} from '@/lib/checkout-pricing';
import { getActiveCampaign } from '@/lib/campaign-service';
import { resolveProductPurchaseEligibility } from '@/lib/merchant';
import { isColumnMissingError } from '@/lib/product-service';
import {
    quoteShipping,
    parseShippingOptionPrice,
    ShippingInputError,
    type ShippingQuoteOption,
} from '@/lib/shipping';

export interface CreateOrderInput {
    clienteNome: string;
    clienteCpf?: string;
    clienteTelefone?: string;
    clienteEmail?: string;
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
        cpf?: string;
    } | null;
    itens: Array<{
        produto_id: number;
        nome: string;
        quantidade: number;
        preco_unitario: number;
        total_item: number;
        variante?: { tipo: string; opcao: string } | null;
    }>;
    subtotal: number;
    desconto: number;
    frete: number;
    total: number;
    metodoPagamento: string;
    cupomCodigo?: string | null;
    analyticsAttribution?: unknown;
}

/**
 * Incrementa com segurança o contador de utilizações de um cupom
 * quando um pedido é concluído/encaminhado ao checkout.
 * Função estritamente interna ao servidor (não exposta como Server Action pública).
 */
async function incrementCouponUsageInternal(couponCode: string) {
    if (!couponCode || typeof couponCode !== 'string') {
        return { success: false, error: 'Código inválido.' };
    }
    const cleanCode = couponCode.toUpperCase().trim();
    if (!cleanCode || !/^[\p{L}\p{N}_-]{1,64}$/u.test(cleanCode)) {
        return { success: false, error: 'Código de cupom em formato inválido.' };
    }

    try {
        const client = createSupabaseAdminClient();
        const { data: rpcResult, error: rpcError } = await client.rpc('increment_coupon_usage', {
            p_codigo: cleanCode
        });

        if (!rpcError && rpcResult && typeof rpcResult === 'object') {
            const res = rpcResult as { success?: boolean; error?: string; count?: number };
            return { success: res.success ?? false, error: res.error, count: res.count };
        }

        // Fallback direto caso a RPC ainda não esteja disponível no banco
        // Compatível tanto com schema de produção (usos_atuais, limite_uso) quanto schema consolidado
        const { data: coupon, error } = await client
            .from('cupons')
            .select('id, usos_atuais, limite_uso, ativo, data_validade')
            .eq('codigo', cleanCode)
            .maybeSingle();

        if (error || !coupon) {
            return { success: false, error: error?.message || 'Cupom não encontrado.' };
        }

        if (coupon.ativo === false) {
            return { success: false, error: 'Este cupom está inativo.' };
        }

        if (coupon.data_validade) {
            const expiration = Date.parse(coupon.data_validade);
            if (!Number.isFinite(expiration) || expiration < Date.now()) {
                return { success: false, error: 'Este cupom está expirado.' };
            }
        }

        const usageLimit = (coupon as any).limite_uso ?? (coupon as any).limite_usos ?? null;
        const currentUses = (coupon as any).usos_atuais ?? (coupon as any).quantidade_usos ?? 0;

        if (usageLimit !== null && usageLimit > 0 && currentUses >= usageLimit) {
            return { success: false, error: 'Limite de utilização do cupom atingido.' };
        }

        const nextCount = currentUses + 1;

        let query = client
            .from('cupons')
            .update({
                usos_atuais: nextCount,
            })
            .eq('id', coupon.id);

        if (usageLimit !== null && usageLimit > 0) {
            query = query.or(`usos_atuais.is.null,usos_atuais.lte.${currentUses}`);
        }

        const { data: updatedRows, error: updateError } = await query.select('id');
        if (updateError) throw updateError;
        if (!updatedRows || updatedRows.length === 0) {
            return { success: false, error: 'Limite de utilização do cupom atingido.' };
        }

        return { success: true, count: nextCount };
    } catch (err: any) {
        console.error('[Checkout] Erro ao incrementar uso de cupom:', err);
        return { success: false, error: err.message };
    }
}

/**
 * Cria o registro do pedido no banco de dados Supabase (tabela pedidos)
 * e aciona atomicamente o incremento do cupom caso utilizado.
 */
export async function createOrderRecord(input: CreateOrderInput): Promise<{ success: boolean; codigoPedido: string; error?: string }> {
    const randomSuffix = Math.random().toString(36).substring(2, 7).toUpperCase();
    const codigoPedido = `GS-${Date.now().toString(36).toUpperCase()}-${randomSuffix}`;

    try {
        const client = createSupabaseAdminClient();
        const nomeCliente = (input.clienteNome || 'Cliente WhatsApp').trim().slice(0, 150);
        const telefoneCliente = (input.clienteTelefone || '').trim().slice(0, 40) || 'Não informado';
        const emailCliente = (input.clienteEmail || '').trim().slice(0, 150) || null;

        const aggregatedItems = aggregateCartItems(input.itens);
        const basePaymentMethod = (input.metodoPagamento || 'PIX').replace(/\s*\(.*\)\s*$/, '').trim();
        const paymentMethod = normalizePaymentMethod(basePaymentMethod);

        const productIds = Array.from(new Set(aggregatedItems.map((item) => item.produto_id)));
        let { data: products, error: productsError } = await client
            .from('produtos')
            .select('id, nome, preco, preco_promocional, preco_pix, inicio_promocao, fim_promocao, em_estoque, availability, availability_date, variants')
            .in('id', productIds);

        if (productsError && isColumnMissingError(productsError)) {
            const fallback = await client
                .from('produtos')
                .select('id, nome, preco, preco_promocional, preco_pix, em_estoque, variants')
                .in('id', productIds);
            products = fallback.data as any;
            productsError = fallback.error;
        }

        if (productsError) {
            console.error('[Checkout] Erro ao consultar produtos para validação do pedido:', productsError);
            return { success: false, codigoPedido, error: 'Erro ao validar produtos do pedido.' };
        }
        if (!products || products.length !== productIds.length) {
            return { success: false, codigoPedido, error: 'Um ou mais produtos não estão disponíveis.' };
        }
        const unavailableEntry = products
            .map((p) => ({ product: p, eligibility: resolveProductPurchaseEligibility(p) }))
            .find((entry) => !entry.eligibility.purchasable);
        if (unavailableEntry) {
            return {
                success: false,
                codigoPedido,
                error: unavailableEntry.eligibility.reason
                    ? `${unavailableEntry.product.nome}: ${unavailableEntry.eligibility.reason}`
                    : 'Um ou mais produtos estão indisponíveis no momento.',
            };
        }

        const activeCampaign = await getActiveCampaign();

        const productMap = new Map((products as Array<PricedProduct & { nome: string; variants?: unknown }>).map((p) => [p.id, p]));
        const validatedItems = aggregatedItems.map((item) => {
            const product = productMap.get(item.produto_id);
            if (!product) {
                throw new Error('Um ou mais produtos não estão disponíveis.');
            }
            const rawVariants = product.variants;
            const variants = rawVariants && typeof rawVariants === 'object' && !Array.isArray(rawVariants)
                ? rawVariants as { tipo?: unknown; opcoes?: unknown }
                : null;
            const options = variants && Array.isArray(variants.opcoes) ? variants.opcoes : [];
            if (options.length > 0) {
                if (
                    !item.variante ||
                    item.variante.tipo !== variants?.tipo ||
                    !options.includes(item.variante.opcao)
                ) {
                    throw new Error(`Selecione uma opção válida para o produto ${product.nome}.`);
                }
            } else if (item.variante) {
                throw new Error(`O produto ${product.nome} não possui opções selecionáveis.`);
            }
            const unitPrice = roundCurrency(getUnitPriceWithCampaign(product, paymentMethod, activeCampaign));
            return {
                produto_id: item.produto_id,
                nome: product.nome,
                quantidade: item.quantidade,
                preco_unitario: unitPrice,
                total_item: roundCurrency(unitPrice * item.quantidade),
                ...(item.variante ? { variante: item.variante } : {}),
            };
        });

        const serverSubtotal = roundCurrency(validatedItems.reduce((sum, item) => sum + item.total_item, 0));

        let serverDiscount = 0;
        const cleanCouponCode = input.cupomCodigo ? input.cupomCodigo.toUpperCase().trim() : null;
        if (cleanCouponCode) {
            if (!/^[\p{L}\p{N}_-]{1,64}$/u.test(cleanCouponCode)) {
                return { success: false, codigoPedido, error: 'Código de cupom inválido.' };
            }
            const { data: coupon, error: couponError } = await client
                .from('cupons')
                .select('*')
                .eq('codigo', cleanCouponCode)
                .maybeSingle();

            if (couponError) {
                console.error('[Checkout] Erro ao consultar cupom:', couponError);
                return { success: false, codigoPedido, error: 'Erro ao validar cupom.' };
            }
            if (!coupon) {
                return { success: false, codigoPedido, error: 'Cupom não encontrado.' };
            }

            const calculation = calculateCouponDiscount(
                coupon as CouponForCheckout,
                aggregatedItems,
                products as PricedProduct[],
                paymentMethod,
                activeCampaign,
            );
            serverDiscount = roundCurrency(calculation.discount);
        }

        const parsedFrete = Number(input.frete);
        if (!Number.isFinite(parsedFrete) || parsedFrete < 0 || parsedFrete > 10_000) {
            return { success: false, codigoPedido, error: 'Valor de frete inválido.' };
        }

        // O frete é sempre recalculado no servidor: o valor vindo do navegador
        // serve apenas para detectar divergência com o que o cliente viu.
        let serverFrete = 0;
        const freteEscolhido = input.enderecoEntrega?.freteEscolhido?.trim();
        const cepEntrega = input.enderecoEntrega?.cep?.trim();
        if (freteEscolhido && cepEntrega) {
            let shippingOptions: ShippingQuoteOption[];
            try {
                shippingOptions = await quoteShipping({
                    to_postal_code: cepEntrega,
                    country: input.enderecoEntrega?.pais || 'BR',
                    items: aggregatedItems.map((item) => ({ produto_id: item.produto_id, quantidade: item.quantidade })),
                });
            } catch (shippingError) {
                if (shippingError instanceof ShippingInputError) {
                    return { success: false, codigoPedido, error: shippingError.message };
                }
                throw shippingError;
            }
            const matchedOption = shippingOptions.find((option) => option.name === freteEscolhido);
            const matchedPrice = parseShippingOptionPrice(matchedOption);
            if (!matchedOption || matchedPrice === null) {
                return { success: false, codigoPedido, error: 'O frete selecionado mudou. Recalcule o frete e tente novamente.' };
            }
            serverFrete = roundCurrency(matchedPrice);
            if (Math.abs(serverFrete - roundCurrency(parsedFrete)) > 0.009) {
                return {
                    success: false,
                    codigoPedido,
                    error: `O valor do frete foi atualizado para R$ ${serverFrete.toFixed(2).replace('.', ',')}. Recalcule o frete e tente novamente.`,
                };
            }
        } else if (parsedFrete > 0) {
            return { success: false, codigoPedido, error: 'Selecione uma opção de frete válida.' };
        }
        const serverTotal = roundCurrency(Math.max(0, serverSubtotal - serverDiscount) + serverFrete);

        const isInternational = Boolean(
            input.enderecoEntrega?.pais &&
            input.enderecoEntrega.pais.trim().toLowerCase() !== 'brasil' &&
            input.enderecoEntrega.pais.trim().toUpperCase() !== 'BR'
        );
        const trimmedCpf = input.clienteCpf ? input.clienteCpf.trim().slice(0, 30) : '';
        if (trimmedCpf && !isInternational && !isValidCpf(trimmedCpf)) {
            return { success: false, codigoPedido, error: 'CPF inválido.' };
        }

        const enderecoEntrega = input.enderecoEntrega
            ? { ...input.enderecoEntrega, ...(trimmedCpf ? { cpf: trimmedCpf } : {}) }
            : (trimmedCpf ? { cpf: trimmedCpf } : null);

        const payload = {
            codigo_pedido: codigoPedido,
            cliente_nome: nomeCliente,
            cliente_email: emailCliente,
            cliente_telefone: telefoneCliente,
            endereco_entrega: enderecoEntrega,
            itens: validatedItems,
            subtotal: serverSubtotal,
            desconto: serverDiscount,
            frete: serverFrete,
            total: serverTotal,
            metodo_pagamento: input.metodoPagamento || 'PIX',
            status_pagamento: 'pendente',
            cupom_aplicado: cleanCouponCode,
        };

        const { error: insertError } = await client.from('pedidos').insert(payload);
        if (insertError) {
            console.error('[Checkout] Falha ao registrar pedido na tabela pedidos:', insertError);
            return { success: false, codigoPedido, error: insertError.message || 'Erro ao registrar pedido.' };
        }

        if (resolveMerchantRcFlags().conversions && input.analyticsAttribution) {
            try {
                const attribution = parseCheckoutAttribution(input.analyticsAttribution);
                const cookieStore = await cookies();
                if (attribution && cookieStore.get('cookie-consent')?.value === 'true') {
                    const { data: order } = await client.from('pedidos').select('id').eq('codigo_pedido', codigoPedido).single();
                    if (order) {
                        const existing = cookieStore.get(ATTRIBUTION_CONSENT_COOKIE)?.value ?? '';
                        const consentRef = ATTRIBUTION_CONSENT_REF.test(existing) ? existing : crypto.randomUUID();
                        cookieStore.set(ATTRIBUTION_CONSENT_COOKIE, consentRef, {
                            path: '/', httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 365 * 86_400,
                        });
                        await client.from('merchant_order_attribution').insert({ order_id: order.id, consent_ref: consentRef, ...attribution });
                    }
                }
            } catch {
                // Uma indisponibilidade de analytics não interrompe o pedido ou encaminhamento.
            }
        }

        // Se houver cupom aplicado, incrementa seu contador no banco
        if (cleanCouponCode) {
            const incResult = await incrementCouponUsageInternal(cleanCouponCode);
            if (!incResult.success) {
                console.error('[Checkout] Falha ao registrar uso de cupom:', {
                    codigoPedido,
                    cupom: cleanCouponCode,
                    error: incResult.error,
                });
            }
        }

        return { success: true, codigoPedido };
    } catch (err: any) {
        console.error('[Checkout] Erro inesperado ao criar registro de pedido:', err);
        return { success: false, codigoPedido, error: err?.message || 'Erro inesperado ao criar registro de pedido.' };
    }
}
