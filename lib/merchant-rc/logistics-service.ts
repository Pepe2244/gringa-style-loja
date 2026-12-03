import 'server-only';

import type { SupabaseClient } from '@supabase/supabase-js';
import { getShippingFallback } from '@/lib/shipping-rates';
import { createSupabaseQuoteCacheStorage } from '@/lib/merchant-intelligence/service';
import {
    buildShippingQuoteCacheKey, createCorreiosAdapter, createMemoryQuoteCacheStorage, createSuperFreteAdapter,
    defaultInFlightQuoteDeduplicator, getOrFetchShippingQuote, type ProviderId,
} from '@/lib/merchant-intelligence/shipping';
import { stableHash128, canonicalJson } from '@/lib/merchant-intelligence/history/hash';
import { resolveMerchantRcFlags } from './flags';
import { logisticsText, packageFields, resolvePackage, validProductId, type LogisticsEvidence } from './logistics-evidence';

export { resolvePublicLogisticsPackage } from './logistics-evidence-store';

export async function readLogisticsSpecifications(client: SupabaseClient, id: number, before?: string) {
    let query = client.from('merchant_rc_logistics_evidence').select('*')
        .eq('product_id', id).order('created_at', { ascending: false }).order('id', { ascending: false }).limit(51);
    if (before) query = query.lt('created_at', before);
    const [product, history, accepted, preliminary] = await Promise.all([
        client.from('produtos').select('id,nome,preco,peso,comprimento,largura,altura,shipping_policy_id,shipping_label').eq('id', id).maybeSingle(),
        query,
        client.from('merchant_rc_logistics_evidence').select('id,attribute,state,provenance,revision,canonical_value')
            .eq('product_id', id).eq('state', 'approved').in('attribute', packageFields),
        client.from('merchant_rc_logistics_evidence').select('id,attribute,state,provenance,revision,canonical_value')
            .eq('product_id', id).in('state', ['draft', 'in_review']).in('attribute', packageFields)
            .not('canonical_value', 'is', null).order('created_at', { ascending: false }).order('id', { ascending: false }).limit(100),
    ]);
    if (product.error || history.error || accepted.error || preliminary.error) throw new Error('logistics_read_failed');
    if (!product.data) return null;
    const rows = history.data ?? [];
    const legacy = product.data;
    return {
        product: legacy, evidence: rows.slice(0, 50), nextBefore: rows.length > 50 ? rows[49].created_at : null,
        approved: resolvePackage((accepted.data ?? []) as LogisticsEvidence[], true),
        preliminary: resolvePackage((preliminary.data ?? []) as LogisticsEvidence[], false),
        diagnostics: {
            legacyDimensionsMatchGenericDefaults: Number(legacy.peso) === 0.3 && Number(legacy.comprimento) === 16 &&
                Number(legacy.largura) === 11 && Number(legacy.altura) === 2,
            approvedAttributes: (accepted.data ?? []).map(({ attribute }) => attribute),
            preliminaryAttributes: [...new Set((preliminary.data ?? []).map(({ attribute }) => attribute))],
            importedLegacyValues: false,
        },
    };
}

const cleanPostal = (value: unknown) => typeof value === 'string' ? value.trim().replace(/[ -]/g, '').toUpperCase() : '';
export async function quoteLogistics(client: SupabaseClient, input: Record<string, unknown>) {
    const flags = resolveMerchantRcFlags();
    if (!flags.canonicalLogistics || !validProductId(input.productId)) return { state: 'invalid_input' };
    const mode = input.mode;
    const provider = input.provider;
    const country = logisticsText(input.country, 2)?.toUpperCase() ?? 'BR';
    const target = cleanPostal(input.destinationPostalCode);
    const origin = cleanPostal(input.originPostalCode || process.env.SHIPPING_ORIGIN_CEP);
    if (!['simulation', 'official', 'fallback', 'manual'].includes(String(mode)) ||
        !['superfrete', 'correios'].includes(String(provider)) ||
        !/^[A-Z]{2}$/.test(country) || !(country === 'BR' ? /^\d{8}$/ : /^[A-Z0-9]{3,12}$/).test(target)) {
        return { state: 'invalid_input' };
    }
    const specs = await readLogisticsSpecifications(client, input.productId);
    if (!specs) return { state: 'not_found' };
    if (mode === 'manual') {
        const price = input.manualPrice;
        const transitDays = input.manualTransitDays;
        if (typeof price !== 'number' || !Number.isFinite(price) || price < 0 || price > 100000 ||
            (transitDays !== null && (!Number.isSafeInteger(transitDays) || Number(transitDays) < 0 || Number(transitDays) > 365))) {
            return { state: 'invalid_input' };
        }
        return { state: 'manual', isOfficial: false, options: [{ priceBrl: price, transitDays }], cache: 'none' };
    }
    if (mode === 'fallback') {
        return { state: 'estimated_fallback', isOfficial: false, options: getShippingFallback(country, target, specs.approved?.weightKg), cache: 'none' };
    }
    if (mode === 'simulation') {
        if (!specs.preliminary) return { state: 'preliminary_package_missing', isOfficial: false };
        return {
            state: 'simulation', isOfficial: false, preliminary: specs.preliminary, approved: specs.approved,
            options: getShippingFallback(country, target, specs.preliminary.weightKg), cache: 'none',
        };
    }
    if (!specs.approved) return { state: 'approved_package_missing', isOfficial: false };
    if (!/^\d{8}$/.test(origin) || (provider === 'superfrete' ? country !== 'BR' : country === 'BR')) {
        return { state: 'provider_scope_invalid', isOfficial: false };
    }

    const policy = client.from('shipping_policies').select('id,shipping_label,updated_at,active');
    const policyResponse = specs.product.shipping_policy_id
        ? await policy.eq('id', specs.product.shipping_policy_id).maybeSingle()
        : specs.product.shipping_label ? await policy.eq('shipping_label', specs.product.shipping_label).maybeSingle() : null;
    if (policyResponse?.error) throw new Error('shipping_policy_unavailable');
    if ((specs.product.shipping_policy_id || specs.product.shipping_label) && !policyResponse?.data?.active) {
        return { state: 'shipping_policy_invalid', isOfficial: false };
    }
    const fetchImpl: typeof fetch = (url, init) => fetch(url, { ...init, redirect: 'error' });
    const adapter = provider === 'superfrete'
        ? createSuperFreteAdapter({ fetchImpl, token: process.env.SUPERFRETE_TOKEN, timeoutMs: 5000 })
        : createCorreiosAdapter({ fetchImpl, token: process.env.CORREIOS_TOKEN, timeoutMs: 5000, postingCard: process.env.CORREIOS_CARTAO_POSTAGEM });
    const { provenance: proof, ...measurements } = specs.approved;
    const request = {
        ...measurements, country, originPostalCode: origin, destinationPostalCode: target,
        insuredValueCents: Math.round(Number(specs.product.preco) * 100) || 0,
    };
    const configVersion = 'rc-official-' + stableHash128(canonicalJson([
        process.env.SHIPPING_CONFIG_VERSION ?? 'v1', policyResponse?.data ?? null, proof,
    ]));
    const keyInput = { ...request, provider: provider as ProviderId, configVersion };
    const key = buildShippingQuoteCacheKey(keyInput);
    const storage = flags.shippingCache ? createSupabaseQuoteCacheStorage(client) : createMemoryQuoteCacheStorage();
    const current = await storage.get(key);
    if (current && Date.parse(current.expiresAt) > Date.now()) {
        const official = current.status === 'ok' && current.source === 'calculated_provider' && current.options.length > 0;
        return { state: official ? 'official' : current.status, isOfficial: official, options: current.options,
            cache: 'hit', failure: current.failureKind };
    }
    const { data: lease, error: leaseError } = await client.rpc('claim_merchant_rc_shipping_call', {
        p_key: key, p_provider: provider, p_calls: provider === 'superfrete' ? 1 : 3,
    });
    if (leaseError) throw new Error('shipping_budget_unavailable');
    if (lease?.state !== 'claimed' || typeof lease.id !== 'string') {
        return { state: lease?.state === 'busy' ? 'busy' : 'budget', isOfficial: false };
    }
    try {
        const response = await getOrFetchShippingQuote({
            keyInput, request, adapter, storage, inFlight: defaultInFlightQuoteDeduplicator,
        });
        return { state: response.isOfficialQuote ? 'official' : response.entry.status, isOfficial: response.isOfficialQuote,
            options: response.entry.options, cache: response.cacheHit ? 'hit' : flags.shippingCache ? 'miss' : 'none',
            failure: response.entry.failureKind };
    } finally {
        await client.rpc('release_merchant_rc_shipping_call', { p_lease_id: lease.id });
    }
}
