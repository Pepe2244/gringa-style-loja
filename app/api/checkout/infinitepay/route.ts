import { NextResponse } from 'next/server';
import { getActiveCampaign } from '@/lib/campaign-service';
import {
    aggregateCartItems,
    type CouponForCheckout,
} from '@/lib/checkout-pricing';
import { createHttpInfinitePayClient } from '@/lib/infinitepay/client';
import { resolveInfinitePayStoreConfig } from '@/lib/infinitepay/config';
import {
    DEFAULT_ONLINE_ORIGIN_CEP,
    normalizeCepDigits,
    validateOnlineCheckoutShipping,
    type ProductShippingDimensionsInput,
} from '@/lib/infinitepay/shipping-validation';
import {
    createStoreInfinitePayCheckout,
    evaluateInfinitePayCartPricing,
    StoreCheckoutError,
    type StorePricedProduct,
} from '@/lib/infinitepay/store-checkout';
import { createSupabaseStoreOrderRepository } from '@/lib/infinitepay/supabase-order-repo';
import { createLiveSuperFreteQuoteFetcher } from '@/lib/infinitepay/superfrete-live';
import { PilotCheckoutError } from '@/lib/infinitepay/types';
import { resolveProductPurchaseEligibility } from '@/lib/merchant';
import { readApprovedLogistics } from '@/lib/merchant-rc/logistics-evidence-store';
import { isColumnMissingError } from '@/lib/product-service';
import { createSupabaseAdminClient } from '@/lib/supabase-admin';

export const dynamic = 'force-dynamic';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' };

export async function GET() {
    const config = resolveInfinitePayStoreConfig(process.env);
    return NextResponse.json(
        { enabled: config.enabled },
        { status: 200, headers: NO_STORE_HEADERS }
    );
}

export async function POST(request: Request) {
    try {
        const config = resolveInfinitePayStoreConfig(process.env);
        if (!config.enabled) {
            return NextResponse.json(
                { error: 'Checkout online InfinitePay desativado neste ambiente.' },
                { status: 503, headers: NO_STORE_HEADERS }
            );
        }

        let body: unknown;
        try {
            body = await request.json();
        } catch {
            return NextResponse.json(
                { error: 'Corpo da requisição inválido.' },
                { status: 400, headers: NO_STORE_HEADERS }
            );
        }

        if (!body || typeof body !== 'object' || Array.isArray(body)) {
            return NextResponse.json(
                { error: 'Dados do checkout inválidos.' },
                { status: 400, headers: NO_STORE_HEADERS }
            );
        }

        const input = body as Record<string, unknown>;
        const aggregatedItems = aggregateCartItems(input.itens);

        const adminClient = createSupabaseAdminClient();
        const productIds = Array.from(new Set(aggregatedItems.map((item) => item.produto_id)));

        let { data: products, error: productsError } = await adminClient
            .from('produtos')
            .select(
                'id, nome, preco, preco_promocional, preco_pix, inicio_promocao, fim_promocao, em_estoque, availability, availability_date, variants, weight, shipping_length, shipping_width, shipping_height, shipping_mode, shipping_rate'
            )
            .in('id', productIds);

        if (productsError && isColumnMissingError(productsError)) {
            const fallback = await adminClient
                .from('produtos')
                .select(
                    'id, nome, preco, preco_promocional, preco_pix, em_estoque, variants, weight, shipping_length, shipping_width, shipping_height'
                )
                .in('id', productIds);
            products = fallback.data as typeof products;
            productsError = fallback.error;
        }

        if (productsError && isColumnMissingError(productsError)) {
            const minimalFallback = await adminClient
                .from('produtos')
                .select('id, nome, preco, preco_promocional, preco_pix, em_estoque, variants')
                .in('id', productIds);
            products = minimalFallback.data as typeof products;
            productsError = minimalFallback.error;
        }

        if (productsError) {
            console.error('[InfinitePay Checkout] Erro ao consultar produtos:', productsError);
            return NextResponse.json(
                { error: 'Erro ao validar produtos do pedido.' },
                { status: 500, headers: NO_STORE_HEADERS }
            );
        }

        if (!products || products.length !== productIds.length) {
            return NextResponse.json(
                { error: 'Um ou mais produtos não estão disponíveis.' },
                { status: 400, headers: NO_STORE_HEADERS }
            );
        }

        const unavailableEntry = products
            .map((product) => ({ product, eligibility: resolveProductPurchaseEligibility(product) }))
            .find((entry) => !entry.eligibility.purchasable);

        if (unavailableEntry) {
            return NextResponse.json(
                {
                    error: unavailableEntry.eligibility.reason
                        ? `${unavailableEntry.product.nome}: ${unavailableEntry.eligibility.reason}`
                        : 'Um ou mais produtos estão indisponíveis no momento.',
                },
                { status: 409, headers: NO_STORE_HEADERS }
            );
        }

        const productMap = new Map(
            (products as Array<StorePricedProduct & { variants?: unknown }>).map((p) => [p.id, p])
        );
        for (const item of aggregatedItems) {
            const product = productMap.get(item.produto_id);
            if (!product) {
                return NextResponse.json(
                    { error: 'Um ou mais produtos não estão disponíveis.' },
                    { status: 400, headers: NO_STORE_HEADERS }
                );
            }
            const rawVariants = product.variants;
            const variants =
                rawVariants && typeof rawVariants === 'object' && !Array.isArray(rawVariants)
                    ? (rawVariants as { tipo?: unknown; opcoes?: unknown })
                    : null;
            const options = variants && Array.isArray(variants.opcoes) ? variants.opcoes : [];
            if (options.length > 0) {
                if (
                    !item.variante ||
                    item.variante.tipo !== variants?.tipo ||
                    !options.includes(item.variante.opcao)
                ) {
                    return NextResponse.json(
                        { error: `Selecione uma opção válida para o produto ${product.nome}.` },
                        { status: 400, headers: NO_STORE_HEADERS }
                    );
                }
            } else if (item.variante) {
                return NextResponse.json(
                    { error: `O produto ${product.nome} não possui opções selecionáveis.` },
                    { status: 400, headers: NO_STORE_HEADERS }
                );
            }
        }

        const activeCampaign = await getActiveCampaign();

        let couponRecord: CouponForCheckout | null = null;
        const cleanCouponCode =
            typeof input.cupomCodigo === 'string' && input.cupomCodigo.trim()
                ? input.cupomCodigo.toUpperCase().trim()
                : null;
        if (cleanCouponCode) {
            if (!/^[\p{L}\p{N}_-]{1,64}$/u.test(cleanCouponCode)) {
                return NextResponse.json(
                    { error: 'Código de cupom inválido.' },
                    { status: 400, headers: NO_STORE_HEADERS }
                );
            }

            const { data: coupon, error: couponError } = await adminClient
                .from('cupons')
                .select('*')
                .eq('codigo', cleanCouponCode)
                .maybeSingle();

            if (couponError) {
                console.error('[InfinitePay Checkout] Erro ao consultar cupom:', couponError);
                return NextResponse.json(
                    { error: 'Erro ao validar cupom.' },
                    { status: 500, headers: NO_STORE_HEADERS }
                );
            }
            if (!coupon) {
                return NextResponse.json(
                    { error: 'Cupom não encontrado.' },
                    { status: 400, headers: NO_STORE_HEADERS }
                );
            }
            couponRecord = coupon as CouponForCheckout;
        }

        const rawEndereco =
            input.enderecoEntrega &&
            typeof input.enderecoEntrega === 'object' &&
            !Array.isArray(input.enderecoEntrega)
                ? (input.enderecoEntrega as Record<string, unknown>)
                : null;

        const parsedFreteReais =
            input.frete != null && Number.isFinite(Number(input.frete))
                ? Number(input.frete)
                : null;
        const confirmedShippingCents =
            input.freteConfirmadoCentavos != null &&
            Number.isFinite(Number(input.freteConfirmadoCentavos))
                ? Math.round(Number(input.freteConfirmadoCentavos))
                : parsedFreteReais !== null
                  ? Math.round(parsedFreteReais * 100)
                  : null;
        const confirmedCardTotalCents =
            input.totalConfirmadoCentavos != null &&
            Number.isFinite(Number(input.totalConfirmadoCentavos))
                ? Math.round(Number(input.totalConfirmadoCentavos))
                : null;
        const confirmedPixTotalCents =
            input.pixTotalConfirmadoCentavos != null &&
            Number.isFinite(Number(input.pixTotalConfirmadoCentavos))
                ? Math.round(Number(input.pixTotalConfirmadoCentavos))
                : null;
        const shippingQuoteFingerprint =
            typeof input.shippingQuoteFingerprint === 'string'
                ? input.shippingQuoteFingerprint
                : null;

        const shippingProductsMap = new Map<number, ProductShippingDimensionsInput>(
            (products as unknown as ProductShippingDimensionsInput[]).map((p) => [p.id, p])
        );
        const standardOriginCep =
            normalizeCepDigits(process.env.SHIPPING_ORIGIN_CEP) || DEFAULT_ONLINE_ORIGIN_CEP;
        const masksOriginCep =
            normalizeCepDigits(process.env.SHIPPING_MASKS_ORIGIN_CEP) || standardOriginCep;

        const shippingValidation = await validateOnlineCheckoutShipping({
            items: aggregatedItems,
            products: shippingProductsMap,
            enderecoEntrega: rawEndereco,
            requestedServiceId: input.freteServicoId,
            requestedServiceName: rawEndereco?.freteEscolhido,
            confirmedShippingCents,
            confirmedCardTotalCents,
            confirmedPixTotalCents,
            shippingQuoteFingerprint,
            loadApprovedLogistics: (ids) => readApprovedLogistics(adminClient, ids),
            fetchLiveQuotes: createLiveSuperFreteQuoteFetcher({
                token: process.env.SUPERFRETE_TOKEN,
            }),
            standardOriginCep,
            masksOriginCep,
            evaluateTotalsForShipping: (candidate) => {
                const evaluation = evaluateInfinitePayCartPricing({
                    items: aggregatedItems,
                    products: products as StorePricedProduct[],
                    campaign: activeCampaign,
                    coupon: couponRecord,
                    shipping: {
                        name: candidate.name,
                        priceCents: candidate.priceCents,
                        isEstimate: false,
                        prazoDias: candidate.deliveryTimeDays,
                        carrier: 'Correios',
                        serviceCode: candidate.serviceCode,
                        tariffSource: 'superfrete',
                    },
                    hasApiKey: Boolean(config.apiKey),
                });
                return {
                    expectedCardTotalCents: evaluation.expectedCardTotalCents,
                    expectedPixTotalCents: evaluation.expectedPixTotalCents,
                    fallbackToWhatsApp: evaluation.fallbackToWhatsApp,
                    message: evaluation.message,
                };
            },
        });

        if (!shippingValidation.ok) {
            if (shippingValidation.kind === 'reconfirmation_required') {
                return NextResponse.json(
                    {
                        status: 'reconfirmation_required',
                        reconfirmationRequired: true,
                        fallbackToWhatsApp: false,
                        reason: shippingValidation.reason,
                        message: shippingValidation.message,
                        updatedShipping: shippingValidation.updatedShipping,
                        availableShippingOptions: shippingValidation.availableOptions,
                        expectedCardTotalCents: shippingValidation.expectedCardTotalCents,
                        expectedPixTotalCents: shippingValidation.expectedPixTotalCents,
                    },
                    { status: shippingValidation.httpStatus, headers: NO_STORE_HEADERS }
                );
            }

            return NextResponse.json(
                {
                    status: 'fallback_whatsapp',
                    fallbackToWhatsApp: true,
                    reason: shippingValidation.reason,
                    message: shippingValidation.message,
                    ...(shippingValidation.blockedProducts
                        ? { blockedProducts: shippingValidation.blockedProducts }
                        : {}),
                },
                { status: shippingValidation.httpStatus, headers: NO_STORE_HEADERS }
            );
        }

        const validatedAddress = shippingValidation.address;
        const validatedShipping = shippingValidation.shipping;

        const originHeader = request.headers.get('origin') || new URL(request.url).origin;

        const client = createHttpInfinitePayClient({
            handle: config.handle,
            apiKey: config.apiKey,
            baseUrl: config.baseUrl,
        });
        const repository = createSupabaseStoreOrderRepository();

        const result = await createStoreInfinitePayCheckout({
            input: {
                items: aggregatedItems,
                clienteNome: typeof input.clienteNome === 'string' ? input.clienteNome : '',
                clienteEmail: typeof input.clienteEmail === 'string' ? input.clienteEmail : '',
                clienteTelefone:
                    typeof input.clienteTelefone === 'string' ? input.clienteTelefone : '',
                clienteCpf: typeof input.clienteCpf === 'string' ? input.clienteCpf : undefined,
                cupomCodigo: cleanCouponCode,
                enderecoEntrega: {
                    rua: validatedAddress.rua,
                    numero: validatedAddress.numero,
                    complemento: validatedAddress.complemento,
                    bairro: validatedAddress.bairro,
                    cidade: validatedAddress.cidade,
                    estado: validatedAddress.estado,
                    cep: validatedAddress.cep,
                    pais: 'Brasil',
                    freteEscolhido: validatedShipping.serviceName,
                    prazoDias: validatedShipping.deliveryTimeDays,
                },
            },
            config,
            repository,
            client,
            products: products as StorePricedProduct[],
            campaign: activeCampaign,
            coupon: couponRecord,
            shipping: {
                name: validatedShipping.serviceName,
                priceCents: validatedShipping.priceCents,
                isEstimate: false,
                prazoDias: validatedShipping.deliveryTimeDays,
                carrier: validatedShipping.carrier,
                serviceCode: validatedShipping.serviceCode,
                tariffSource: validatedShipping.tariffSource,
                quotedPackage: validatedShipping.quotedPackage,
            },
            redirectOrigin: originHeader,
        });

        if (result.fallbackToWhatsApp) {
            return NextResponse.json(
                {
                    status: 'fallback_whatsapp',
                    fallbackToWhatsApp: true,
                    reason: result.reason,
                    message: result.message,
                    expectedCardTotalCents: result.pricing.expectedCardTotalCents,
                    expectedPixTotalCents: result.pricing.expectedPixTotalCents,
                },
                { status: 200, headers: NO_STORE_HEADERS }
            );
        }

        return NextResponse.json(
            {
                status: 'link_created',
                fallbackToWhatsApp: false,
                orderNsu: result.orderNsu,
                checkoutUrl: result.checkoutUrl,
                validUntil: result.validUntil,
                singlePayment: result.singlePayment,
                expectedCardTotalCents: result.pricing.expectedCardTotalCents,
                expectedPixTotalCents: result.pricing.expectedPixTotalCents,
                pixDiscountPercent: result.pricing.pixDiscountPercent,
            },
            { status: 201, headers: NO_STORE_HEADERS }
        );
    } catch (error) {
        if (error instanceof StoreCheckoutError || error instanceof PilotCheckoutError) {
            return NextResponse.json(
                { error: error.message },
                { status: error.status, headers: NO_STORE_HEADERS }
            );
        }
        if (error instanceof Error && error.message) {
            const isDomainValidation =
                error.message.includes('carrinho') ||
                error.message.includes('Item') ||
                error.message.includes('cupom') ||
                error.message.includes('Cupom');
            if (isDomainValidation) {
                return NextResponse.json(
                    { error: error.message },
                    { status: 400, headers: NO_STORE_HEADERS }
                );
            }
        }
        console.error('[InfinitePay Checkout] Erro inesperado:', error);
        return NextResponse.json(
            { error: 'Erro interno ao gerar link InfinitePay.' },
            { status: 500, headers: NO_STORE_HEADERS }
        );
    }
}
