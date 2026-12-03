import 'server-only';
import { supabase } from '@/lib/supabase';
import { siteConfig } from '@/lib/site-config';
import { createSupabaseAdminClient } from '@/lib/supabase-admin';
import { resolveMerchantRcFlags } from '@/lib/merchant-rc/flags';
import { resolvePublicLogisticsPackage } from '@/lib/merchant-rc/logistics-evidence-store';
import { buildShippingQuoteCacheKey } from '@/lib/merchant-intelligence/shipping/cache-key';
import {
    annotatePublicShipping,
    parseCanonicalCart,
    planPublicPackage,
    publicShippingFallback,
    type CarrierPackage,
} from '@/lib/merchant-rc/public-shipping';
import {
    getNationalFallback,
    getInternationalFallback,
    getShippingFallback,
    estimateItemWeightKg,
    isMaskName,
    normalizeShippingCountry,
    parseShippingOptionPrice,
    ShippingInputError,
    type ShippingQuoteOption,
} from '@/lib/shipping-rates';

export {
    getNationalFallback,
    getInternationalFallback,
    getShippingFallback,
    estimateItemWeightKg,
    isMaskName,
    normalizeShippingCountry,
    parseShippingOptionPrice,
    ShippingInputError,
    type ShippingQuoteOption,
};

const SUPERFRETE_URL = 'https://api.superfrete.com/api/v0/calculator';
// A SuperFrete exige User-Agent no formato "Nome e versão (email de contato)".
const SUPERFRETE_USER_AGENT = `GringaStyle Loja 1.0 (${siteConfig.supportEmail})`;

const ORIGIN_CEP = '18207185'; // Itapetininga Centro
const MASKS_ORIGIN_CEP = '18207185'; // Máscaras saem de Itapetininga/SP

const CORREIOS_SERVICOS = [
    { codigo: '45209', nome: 'Exporta Fácil Econômico' },
    { codigo: '45110', nome: 'Exporta Fácil Expresso (EMS)' },
];

const COUNTRY_CODES: Record<string, string> = {
    US: '249',
    PT: '620',
    DE: '276',
    ES: '724',
    FR: '250',
    IT: '380',
    GB: '826',
    NL: '528',
    BE: '056',
    AR: '032',
    CL: '152',
    MX: '484',
    JP: '392',
    AU: '036',
    CA: '124',
    INT: '249',
};

export interface ShippingQuoteInput {
    to_postal_code?: unknown;
    country?: unknown;
    product_id?: unknown;
    product_ids?: unknown;
    items?: unknown;
}

interface ShippingProductWeightRow {
    id: number;
    nome: string | null;
    weight?: number | null;
    shipping_length?: number | null;
    shipping_width?: number | null;
    shipping_height?: number | null;
}

function isColumnMissingError(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false;
    const err = error as { code?: unknown; message?: unknown };
    return Boolean(
        err.code === '42703' ||
            (typeof err.message === 'string' && err.message.toLowerCase().includes('does not exist'))
    );
}

function resolveProductWeightKg(product?: { nome?: string | null; weight?: number | null } | null): number {
    const explicitWeight = Number(product?.weight);
    if (Number.isFinite(explicitWeight) && explicitWeight > 0) {
        return explicitWeight;
    }
    return estimateItemWeightKg(product?.nome || '');
}

function getValidProductDimensions(
    product?: Pick<ShippingProductWeightRow, 'shipping_length' | 'shipping_width' | 'shipping_height'> | null
): { length: number; width: number; height: number } | null {
    const length = Number(product?.shipping_length);
    const width = Number(product?.shipping_width);
    const height = Number(product?.shipping_height);
    if (
        Number.isFinite(length) &&
        length > 0 &&
        Number.isFinite(width) &&
        width > 0 &&
        Number.isFinite(height) &&
        height > 0
    ) {
        return { length, width, height };
    }
    return null;
}

async function fetchProductsWeightByIds(ids: number[]): Promise<ShippingProductWeightRow[]> {
    const primary = await supabase
        .from('produtos')
        .select('id, nome, weight, shipping_length, shipping_width, shipping_height')
        .in('id', ids);

    if (!primary.error) {
        return (primary.data as ShippingProductWeightRow[] | null) || [];
    }

    if (isColumnMissingError(primary.error)) {
        const secondary = await supabase
            .from('produtos')
            .select('id, nome, weight')
            .in('id', ids);

        if (!secondary.error) {
            return (secondary.data as ShippingProductWeightRow[] | null) || [];
        }

        if (isColumnMissingError(secondary.error)) {
            const fallback = await supabase
                .from('produtos')
                .select('id, nome')
                .in('id', ids);

            if (fallback.error) throw fallback.error;
            return (fallback.data as ShippingProductWeightRow[] | null) || [];
        }

        throw secondary.error;
    }

    throw primary.error;
}

async function fetchProductWeightById(id: number): Promise<ShippingProductWeightRow | null> {
    const primary = await supabase
        .from('produtos')
        .select('id, nome, weight, shipping_length, shipping_width, shipping_height')
        .eq('id', id)
        .maybeSingle();

    if (!primary.error) {
        return (primary.data as ShippingProductWeightRow | null) ?? null;
    }

    if (isColumnMissingError(primary.error)) {
        const secondary = await supabase
            .from('produtos')
            .select('id, nome, weight')
            .eq('id', id)
            .maybeSingle();

        if (!secondary.error) {
            return (secondary.data as ShippingProductWeightRow | null) ?? null;
        }

        if (isColumnMissingError(secondary.error)) {
            const fallback = await supabase
                .from('produtos')
                .select('id, nome')
                .eq('id', id)
                .maybeSingle();

            if (fallback.error) throw fallback.error;
            return (fallback.data as ShippingProductWeightRow | null) ?? null;
        }

        throw secondary.error;
    }

    throw primary.error;
}

async function computePackage(input: ShippingQuoteInput) {
    let isMask = false;
    let totalCalculatedWeight = 0;
    let allItemsHaveRealDimensions = false;
    let maxLengthCm = 0;
    let maxWidthCm = 0;
    let totalHeightCm = 0;

    if (Array.isArray(input.items) && input.items.length > 0) {
        const validItems = input.items.filter(
            (item): item is { produto_id: number; quantidade?: number } =>
                typeof item === 'object' &&
                item !== null &&
                Number.isSafeInteger((item as { produto_id?: unknown }).produto_id) &&
                Number((item as { produto_id?: unknown }).produto_id) > 0
        );

        if (validItems.length > 0) {
            const ids = validItems.map(i => i.produto_id);
            let products: ShippingProductWeightRow[];
            try {
                products = await fetchProductsWeightByIds(ids);
            } catch (error) {
                console.error('[Shipping] Erro ao consultar produtos (items):', error);
                throw error;
            }

            const productMap = new Map(products.map(p => [p.id, p]));
            allItemsHaveRealDimensions = true;

            for (const item of validItems) {
                const prod = productMap.get(item.produto_id);
                const name = prod?.nome || '';
                if (isMaskName(name)) isMask = true;
                const qty = Math.max(1, Math.min(99, Number(item.quantidade) || 1));
                totalCalculatedWeight += resolveProductWeightKg(prod) * qty;

                const dims = getValidProductDimensions(prod);
                if (!dims) {
                    allItemsHaveRealDimensions = false;
                } else {
                    maxLengthCm = Math.max(maxLengthCm, dims.length);
                    maxWidthCm = Math.max(maxWidthCm, dims.width);
                    totalHeightCm += dims.height * qty;
                }
            }
        }
    } else if (Array.isArray(input.product_ids) && input.product_ids.length > 0) {
        const validIds = input.product_ids.filter((id: unknown) => Number.isSafeInteger(id) && Number(id) > 0);
        if (validIds.length > 0) {
            let products: ShippingProductWeightRow[];
            try {
                products = await fetchProductsWeightByIds(validIds);
            } catch (error) {
                console.error('[Shipping] Erro ao consultar produtos (product_ids):', error);
                throw error;
            }

            const productMap = new Map(products.map(p => [p.id, p]));
            allItemsHaveRealDimensions = products.length > 0;

            for (const id of validIds) {
                const p = productMap.get(id);
                if (isMaskName(p?.nome || '')) isMask = true;
                totalCalculatedWeight += resolveProductWeightKg(p);

                const dims = getValidProductDimensions(p);
                if (!dims) {
                    allItemsHaveRealDimensions = false;
                } else {
                    maxLengthCm = Math.max(maxLengthCm, dims.length);
                    maxWidthCm = Math.max(maxWidthCm, dims.width);
                    totalHeightCm += dims.height;
                }
            }
        }
    } else if (input.product_id != null) {
        if (!Number.isSafeInteger(input.product_id) || Number(input.product_id) <= 0) {
            throw new ShippingInputError('Produto inválido para cotação.');
        }
        const product = await fetchProductWeightById(Number(input.product_id));
        if (!product) throw new ShippingInputError('Produto não encontrado.', 404);
        isMask = isMaskName(product.nome || '');
        totalCalculatedWeight = resolveProductWeightKg(product);

        const dims = getValidProductDimensions(product);
        if (dims) {
            allItemsHaveRealDimensions = true;
            maxLengthCm = dims.length;
            maxWidthCm = dims.width;
            totalHeightCm = dims.height;
        }
    }

    const weight = Math.min(30.0, Math.max(0.30, totalCalculatedWeight || 0.80));
    // Mínimos dos Correios para caixa (PAC/SEDEX): C 24cm, L 16cm, A 15cm (mínimo operacional adotado) e limite máximo 100cm.
    const length = allItemsHaveRealDimensions
        ? Math.min(100, Math.max(24, Math.round(maxLengthCm)))
        : Math.min(60, Math.max(24, Math.round(20 + weight * 3)));
    const height = allItemsHaveRealDimensions
        ? Math.min(100, Math.max(15, Math.round(totalHeightCm)))
        : Math.min(60, Math.max(15, Math.round(15 + weight * 2)));
    const width = allItemsHaveRealDimensions
        ? Math.min(100, Math.max(16, Math.round(maxWidthCm)))
        : Math.min(60, Math.max(16, Math.round(15 + weight * 2)));

    return {
        weight,
        length,
        height,
        width,
        originCep: isMask ? MASKS_ORIGIN_CEP : ORIGIN_CEP,
    };
}

async function quoteNational(destinationCep: string, pkg: CarrierPackage): Promise<ShippingQuoteOption[]> {
    const token = process.env.SUPERFRETE_TOKEN || '';
    if (!token) return getNationalFallback(destinationCep, pkg.weight);

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 6000);

    try {
        const res = await fetch(SUPERFRETE_URL, {
            method: 'POST',
            headers: {
                Accept: 'application/json',
                'Content-Type': 'application/json',
                Authorization: `Bearer ${token}`,
                'User-Agent': SUPERFRETE_USER_AGENT,
            },
            signal: controller.signal,
            cache: 'no-store',
            body: JSON.stringify({
                from: { postal_code: pkg.originCep },
                to: { postal_code: destinationCep },
                services: '1,2', // 1 = PAC, 2 = SEDEX
                options: { own_hand: false, receipt: false, insurance_value: 0, use_insurance_value: false },
                package: { weight: pkg.weight, length: pkg.length, height: pkg.height, width: pkg.width },
            }),
        });

        if (!res.ok) {
            console.warn(`[Shipping] SuperFrete respondeu HTTP ${res.status}. Usando fallback inteligente por região.`);
            return getNationalFallback(destinationCep, pkg.weight);
        }

        const data: unknown = await res.json();
        const valid = Array.isArray(data)
            ? data.filter((option) =>
                option &&
                typeof option === 'object' &&
                !(option as { has_error?: unknown }).has_error &&
                parseShippingOptionPrice(option as { price?: unknown }) !== null
            )
            : [];

        if (valid.length === 0) {
            console.warn('[Shipping] SuperFrete sem opções válidas para o destino. Usando fallback inteligente por região.');
            return getNationalFallback(destinationCep, pkg.weight);
        }

        return valid.map((option) => ({ ...(option as ShippingQuoteOption), is_estimate: false }));
    } catch {
        console.warn('[Shipping] Timeout/Falha na SuperFrete. Acionando fallback inteligente por região.');
        return getNationalFallback(destinationCep, pkg.weight);
    } finally {
        clearTimeout(timeoutId);
    }
}

async function quoteInternational(country: string, pkg: CarrierPackage, canonical = false): Promise<ShippingQuoteOption[]> {
    const token = process.env.CORREIOS_TOKEN || '';
    const cartao = process.env.CORREIOS_CARTAO || '';
    if (!token) return getInternationalFallback();

    const coPaisDestino = COUNTRY_CODES[country] ?? COUNTRY_CODES.INT;

    const resultados = await Promise.all(
        CORREIOS_SERVICOS.map(async (servico, idx): Promise<ShippingQuoteOption | null> => {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 5000);
            try {
                const res = await fetch('https://api.correios.com.br/preco/v1/internacional', {
                    method: 'POST',
                    headers: {
                        Accept: 'application/json',
                        'Content-Type': 'application/json',
                        Authorization: `Bearer ${token}`,
                    },
                    signal: controller.signal,
                    cache: 'no-store',
                    body: JSON.stringify({
                        coPaisDestino,
                        nuCepOrigem: pkg.originCep,
                        nuCartaoPostagem: cartao,
                        psObjeto: Math.min(30000, Math.max(300, Math.round(pkg.weight * 1000))).toString(),
                        tpObjeto: '2',
                        comprimento: String(pkg.length),
                        largura: String(pkg.width),
                        altura: String(pkg.height),
                        coServico: servico.codigo,
                    }),
                });

                if (!res.ok) return null;
                const data = await res.json();
                const preco = data.pcFinal ?? data.vlTotal ?? data.preco;
                const prazo = data.prazoEntrega ?? data.nuPrazoEntrega ?? (canonical ? null : 20);
                if (!preco) return null;
                if (canonical && (parseShippingOptionPrice({ price: preco }) === null ||
                    prazo == null || !/^\d+$/.test(String(prazo)))) return null;

                return {
                    id: 991 + idx,
                    name: servico.nome,
                    is_estimate: false,
                    price: String(preco).replace(',', '.'),
                    delivery_time: parseInt(String(prazo), 10),
                };
            } catch {
                return null;
            } finally {
                clearTimeout(timeoutId);
            }
        })
    );

    const validos = resultados.filter((r): r is ShippingQuoteOption => r !== null);
    return validos.length > 0 ? validos : getInternationalFallback();
}

async function quoteCanonicalShipping(input: ShippingQuoteInput, country: string, postal: string) {
    const cart = parseCanonicalCart(input);
    const ids = cart.map(({ productId }) => productId);
    const provider = country === 'BR' ? 'superfrete' : 'correios';
    let plan = null;
    try {
        const client = createSupabaseAdminClient();
        const [products, approved] = await Promise.all([
            supabase.from('produtos').select('id,nome').in('id', ids),
            resolvePublicLogisticsPackage(client, ids),
        ]);
        if (products.error) return publicShippingFallback(country, postal);

        const standard = (process.env.SHIPPING_ORIGIN_CEP ?? ORIGIN_CEP).replace(/[ -]/g, '');
        const masks = (process.env.SHIPPING_MASKS_ORIGIN_CEP ?? standard).replace(/[ -]/g, '');
        plan = planPublicPackage(cart, products.data ?? [], approved, { standard, masks });
        const token = provider === 'superfrete' ? process.env.SUPERFRETE_TOKEN : process.env.CORREIOS_TOKEN;
        if (!token) return publicShippingFallback(country, postal, plan);

        const { parcel } = plan;
        const key = buildShippingQuoteCacheKey({
            configVersion: 'public-logistics-v1', provider, country, originPostalCode: parcel.originCep,
            destinationPostalCode: postal, weightKg: parcel.weight, lengthCm: parcel.length, widthCm: parcel.width,
            heightCm: parcel.height, serviceCodes: provider === 'superfrete' ? ['1', '2'] : CORREIOS_SERVICOS.map(({ codigo }) => codigo),
        });
        const { data: lease, error } = await client.rpc('claim_merchant_rc_shipping_call', {
            p_key: key, p_provider: provider, p_calls: provider === 'superfrete' ? 1 : CORREIOS_SERVICOS.length,
        });
        if (error || lease?.state !== 'claimed' || typeof lease.id !== 'string') {
            return publicShippingFallback(country, postal, plan);
        }
        try {
            const options = provider === 'superfrete' ? await quoteNational(postal, parcel) : await quoteInternational(country, parcel, true);
            return annotatePublicShipping(options, provider, plan);
        } finally {
            // A failed release still expires automatically. Retain a successfully returned tariff.
            await client.rpc('release_merchant_rc_shipping_call', { p_lease_id: lease.id }).then(undefined, () => undefined);
        }
    } catch (error) {
        if (error instanceof ShippingInputError) throw error;
        return publicShippingFallback(country, postal, plan);
    }
}

/**
 * Calcula as opções de frete. Lança ShippingInputError para entradas
 * inválidas; falhas de provedores externos retornam o fallback estimado.
 */
export async function quoteShipping(input: ShippingQuoteInput): Promise<ShippingQuoteOption[]> {
    const country = normalizeShippingCountry(input.country);
    const rawPostal = input.to_postal_code;
    const publicLogistics = resolveMerchantRcFlags().publicLogistics;

    if (typeof rawPostal !== 'string' || !rawPostal.trim()) {
        throw new ShippingInputError('CEP/Postal Code de destino não fornecido');
    }

    if (country === 'BR') {
        const cleanDestinationCep = rawPostal.replace(/\D/g, '');
        if (cleanDestinationCep.length !== 8) {
            throw new ShippingInputError('CEP de destino inválido');
        }
        if (publicLogistics) return quoteCanonicalShipping(input, country, cleanDestinationCep);
        const pkg = await computePackage(input);
        return quoteNational(cleanDestinationCep, pkg);
    }

    if (rawPostal.trim().length < 3) {
        throw new ShippingInputError('Código postal internacional inválido.');
    }
    if (publicLogistics) {
        const postal = rawPostal.trim().replace(/[ -]/g, '').toUpperCase();
        if (!/^[A-Z0-9]{3,12}$/.test(postal)) throw new ShippingInputError('Código postal internacional inválido.');
        return quoteCanonicalShipping(input, country, postal);
    }
    const pkg = await computePackage(input);
    return quoteInternational(country, pkg);
}
