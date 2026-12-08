import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { isDateWithinRange, type ActiveCampaignForPricing } from '../lib/checkout-pricing.ts';
import {
    cleanMerchantText,
    PUBLIC_PRODUCT_COLUMNS,
    PUBLIC_PRODUCT_COLUMNS_LEGACY,
    type MerchantProductInput,
    type ShippingPolicyRecord,
} from '../lib/merchant.ts';
import {
    buildGoogleMerchantFeedXml,
    MERCHANT_VALIDATED_VARIANT_PRODUCT_IDS,
    resolveMerchantExpandVariantProductIds,
} from '../lib/merchant-xml.ts';
import { buildVariantQuerySlug, resolveVariantOptionFromQuery } from '../utils/variantSelection.ts';

dotenv.config({ path: '.env.local', quiet: true });

const LIVE_FEED_URL = 'https://gringastylebr.com.br/api/google-feed';

function isColumnMissingError(error: any): boolean {
    return Boolean(
        error &&
            (error.code === '42703' ||
                (typeof error.message === 'string' && error.message.toLowerCase().includes('does not exist')))
    );
}

function isMissingTableOrSchemaError(error: any): boolean {
    if (!error) return false;
    if (isColumnMissingError(error)) return true;
    const code = typeof error.code === 'string' ? error.code : '';
    if (code === '42P01' || code === 'PGRST205') return true;
    const message = `${error.message ?? ''} ${error.details ?? ''}`.toLowerCase();
    return message.includes('does not exist') || message.includes('could not find the table') || message.includes('schema cache');
}

async function fetchActiveCampaignReadOnly(db: SupabaseClient): Promise<ActiveCampaignForPricing | null> {
    let { data: config, error: configError } = await db
        .from('configuracoes_site_publica')
        .select('campanha_ativa_id')
        .limit(1)
        .maybeSingle();

    if (configError && isMissingTableOrSchemaError(configError)) {
        const fallback = await db.from('configuracoes_site').select('campanha_ativa_id').limit(1).maybeSingle();
        config = fallback.data;
        configError = fallback.error;
    }

    if (configError || !config?.campanha_ativa_id) {
        return null;
    }

    const { data: camp, error: campError } = await db
        .from('campanhas')
        .select('*')
        .eq('id', config.campanha_ativa_id)
        .maybeSingle();

    if (campError || !camp || !isDateWithinRange(camp.data_inicio, camp.data_fim, Date.now())) {
        return null;
    }

    return {
        id: camp.id,
        data_inicio: camp.data_inicio,
        data_fim: camp.data_fim,
        tipo_desconto: camp.tipo_desconto,
        valor_desconto: camp.valor_desconto,
        produtos_aplicaveis: camp.produtos_aplicaveis,
        aplicar_em_todos: camp.aplicar_em_todos,
        produtos_descontos: (camp.produtos_descontos as ActiveCampaignForPricing['produtos_descontos']) ?? null,
    };
}

function extractTagValue(itemXml: string, tag: string): string | null {
    const match = itemXml.match(new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`));
    return match ? match[1] : null;
}

function extractItemsById(xml: string): Array<{ id: string; xml: string }> {
    const normalized = xml.replaceAll('\r\n', '\n');
    const matches = [...normalized.matchAll(/        <item>[\s\S]*?<\/item>/g)];
    return matches.map((m) => {
        const block = m[0];
        const id = extractTagValue(block, 'g:id') ?? '';
        return { id, xml: block };
    });
}

async function main() {
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    const key = serviceRoleKey || anonKey;

    if (!supabaseUrl || !key) {
        throw new Error('Variáveis NEXT_PUBLIC_SUPABASE_URL e chave Supabase ausentes em .env.local.');
    }

    const db = createClient(supabaseUrl, key, {
        auth: { persistSession: false, autoRefreshToken: false },
    });

    const PAGE_SIZE = 1000;
    const produtos: MerchantProductInput[] = [];
    let from = 0;

    while (true) {
        let { data, error } = await db
            .from('produtos')
            .select(serviceRoleKey ? '*, categorias ( nome )' : `${PUBLIC_PRODUCT_COLUMNS}, categorias ( nome )`)
            .order('id', { ascending: true })
            .range(from, from + PAGE_SIZE - 1);

        if (!serviceRoleKey && error && isColumnMissingError(error)) {
            const fallback = await db
                .from('produtos')
                .select(`${PUBLIC_PRODUCT_COLUMNS_LEGACY}, categorias ( nome )`)
                .order('id', { ascending: true })
                .range(from, from + PAGE_SIZE - 1);
            data = fallback.data as any;
            error = fallback.error;
        }

        if (error) {
            throw error;
        }

        if (!data || data.length === 0) break;
        produtos.push(...(data as unknown as MerchantProductInput[]));
        if (data.length < PAGE_SIZE) break;
        from += PAGE_SIZE;
    }

    const shippingPoliciesPromise = serviceRoleKey
        ? db.from('shipping_policies').select('*').eq('active', true)
        : Promise.resolve({ data: [] as ShippingPolicyRecord[], error: null });

    const [activeCampaign, shippingPoliciesResult, liveResponse] = await Promise.all([
        fetchActiveCampaignReadOnly(db),
        shippingPoliciesPromise,
        fetch(LIVE_FEED_URL),
    ]);

    assert.equal(liveResponse.status, 200, `Esperado HTTP 200 de ${LIVE_FEED_URL}, recebido ${liveResponse.status}`);
    const liveProdXml = await liveResponse.text();

    let shippingPolicies: ShippingPolicyRecord[] = [];
    if (shippingPoliciesResult.error) {
        if (!isMissingTableOrSchemaError(shippingPoliciesResult.error)) {
            throw shippingPoliciesResult.error;
        }
    } else if (Array.isArray(shippingPoliciesResult.data)) {
        shippingPolicies = shippingPoliciesResult.data as ShippingPolicyRecord[];
    }

    const shippingPoliciesById = new Map<string, ShippingPolicyRecord>();
    const shippingPoliciesByLabel = new Map<string, ShippingPolicyRecord>();
    for (const policy of shippingPolicies) {
        const id = cleanMerchantText(policy?.id);
        if (id) shippingPoliciesById.set(id, policy);
        const label = cleanMerchantText(policy?.shipping_label);
        if (label) shippingPoliciesByLabel.set(label, policy);
    }

    const siteUrl = (process.env.NEXT_PUBLIC_SITE_URL || 'https://gringastylebr.com.br').trim().replace(/\/+$/, '');
    const now = Date.now();

    const baseline = buildGoogleMerchantFeedXml(produtos, {
        siteUrl,
        activeCampaign,
        expandVariants: false,
        expandVariantProductIds: resolveMerchantExpandVariantProductIds(undefined),
        shippingPoliciesById,
        shippingPoliciesByLabel,
        now,
    });

    const pilot14 = buildGoogleMerchantFeedXml(produtos, {
        siteUrl,
        activeCampaign,
        expandVariants: false,
        expandVariantProductIds: resolveMerchantExpandVariantProductIds('14'),
        shippingPoliciesById,
        shippingPoliciesByLabel,
        now,
    });

    const generalValidated = buildGoogleMerchantFeedXml(produtos, {
        siteUrl,
        activeCampaign,
        expandVariants: false,
        expandVariantProductIds: resolveMerchantExpandVariantProductIds('validated'),
        shippingPoliciesById,
        shippingPoliciesByLabel,
        now,
    });

    const tempDir = path.resolve('.temp');
    fs.mkdirSync(tempDir, { recursive: true });
    const baselinePath = path.join(tempDir, 'google-feed-baseline.xml');
    const pilotPath = path.join(tempDir, 'google-feed-pilot-14.xml');
    const generalPath = path.join(tempDir, 'google-feed-general-validated.xml');
    fs.writeFileSync(baselinePath, baseline.xml, 'utf8');
    fs.writeFileSync(pilotPath, pilot14.xml, 'utf8');
    fs.writeFileSync(generalPath, generalValidated.xml, 'utf8');

    const liveItems = extractItemsById(liveProdXml);
    const baselineItems = extractItemsById(baseline.xml);
    const pilotItems = extractItemsById(pilot14.xml);
    const generalItems = extractItemsById(generalValidated.xml);

    assert.equal(liveItems.length, 28, `Esperado 28 itens no feed de produção, recebido ${liveItems.length}`);
    assert.equal(pilotItems.length, 28, `Esperado 28 itens no modo piloto 14, recebido ${pilotItems.length}`);
    assert.equal(baselineItems.length, 22, `Esperado 22 itens no baseline, recebido ${baselineItems.length}`);
    assert.equal(generalItems.length, 86, `Esperado 86 itens na expansão geral, recebido ${generalItems.length}`);

    // Verificar IDs únicos, comprimento <= 50 e formato [a-z0-9-]+
    const seenGeneralIds = new Set<string>();
    let maxIdLength = 0;
    for (const item of generalItems) {
        assert.ok(item.id.length > 0, 'Item sem <g:id>');
        assert.ok(item.id.length <= 50, `<g:id> excede 50 caracteres: ${item.id} (${item.id.length})`);
        assert.match(item.id, /^[a-z0-9-]+$/, `<g:id> fora do padrão ASCII lowercase: ${item.id}`);
        assert.equal(seenGeneralIds.has(item.id), false, `ID duplicado na expansão geral: ${item.id}`);
        seenGeneralIds.add(item.id);
        if (item.id.length > maxIdLength) {
            maxIdLength = item.id.length;
        }
    }

    // Verificar ausência de IDs-pai dos 10 grupos validados
    const validatedIdSet = new Set<number>(MERCHANT_VALIDATED_VARIANT_PRODUCT_IDS);
    for (const parentId of MERCHANT_VALIDATED_VARIANT_PRODUCT_IDS) {
        assert.equal(
            seenGeneralIds.has(String(parentId)),
            false,
            `Item-pai <g:id>${parentId}</g:id> não pode permanecer na expansão geral.`
        );
    }

    // Comparar 7/7 ofertas do ID 14 e 12/12 itens simples byte a byte com a produção ao vivo
    const live14Items = liveItems.filter((item) => item.id.startsWith('14-'));
    const general14Items = generalItems.filter((item) => item.id.startsWith('14-'));
    assert.equal(live14Items.length, 7);
    assert.equal(general14Items.length, 7);

    let identical14Count = 0;
    for (let i = 0; i < live14Items.length; i += 1) {
        assert.equal(general14Items[i].id, live14Items[i].id, `ID divergente no piloto 14 índice ${i}`);
        assert.equal(
            general14Items[i].xml,
            live14Items[i].xml,
            `Oferta ${live14Items[i].id} diverge byte a byte da produção.`
        );
        identical14Count += 1;
    }

    const simpleProducts = produtos.filter((p) => p.merchant_enabled !== false && !validatedIdSet.has(Number(p.id)));
    assert.equal(simpleProducts.length, 12, `Esperado 12 itens simples, encontrado ${simpleProducts.length}`);

    let identicalSimpleCount = 0;
    for (const simple of simpleProducts) {
        const sid = String(simple.id);
        const liveItem = liveItems.find((item) => item.id === sid);
        const generalItem = generalItems.find((item) => item.id === sid);
        assert.ok(liveItem, `Item simples ${sid} ausente na produção.`);
        assert.ok(generalItem, `Item simples ${sid} ausente na expansão geral.`);
        assert.equal(generalItem.xml, liveItem.xml, `Item simples ${sid} diverge byte a byte da produção.`);
        identicalSimpleCount += 1;
    }

    // Verificar os 10 grupos validados, round-trip de ?variante=, ausência de gtin/mpn e tuplas distintas
    const groupReports: Array<{
        productId: number;
        itemGroupId: string;
        tipo: string;
        offerCount: number;
        sampleIds: string[];
        hasParentSizeLeak: string | null;
        offersWithoutColor: number;
    }> = [];

    let totalExpandedOffers = 0;
    let totalVerifiedLinks = 0;

    for (const productId of MERCHANT_VALIDATED_VARIANT_PRODUCT_IDS) {
        const product = produtos.find((p) => Number(p.id) === productId);
        assert.ok(product, `Produto validado ID ${productId} ausente no Supabase.`);
        const expectedGroupId = `gs-${productId}`;
        assert.equal(cleanMerchantText(product.item_group_id), expectedGroupId);

        const options = Array.isArray(product.variants?.opcoes)
            ? product.variants.opcoes.map((o) => cleanMerchantText(String(o ?? ''))).filter(Boolean)
            : [];
        assert.ok(options.length > 1, `Produto ${productId} precisa de >1 opção.`);

        const groupOffers = generalItems.filter((item) => item.id.startsWith(`${productId}-`));
        assert.equal(groupOffers.length, options.length, `Contagem incorreta para grupo ${productId}`);

        const tuples = new Set<string>();
        let offersWithoutColor = 0;

        options.forEach((opt, idx) => {
            const slug = buildVariantQuerySlug(opt, idx);
            const expectedOfferId = `${productId}-${slug}`;
            const offer = groupOffers.find((entry) => entry.id === expectedOfferId);
            assert.ok(offer, `Oferta esperada ${expectedOfferId} ausente.`);

            const itemGroupId = extractTagValue(offer.xml, 'g:item_group_id');
            const link = extractTagValue(offer.xml, 'g:link');
            const gtin = extractTagValue(offer.xml, 'g:gtin');
            const mpn = extractTagValue(offer.xml, 'g:mpn');
            const size = extractTagValue(offer.xml, 'g:size');
            const color = extractTagValue(offer.xml, 'g:color');
            const pattern = extractTagValue(offer.xml, 'g:pattern');
            const variantOptionMatch = offer.xml.match(
                /<g:variant_option>\s*<g:name>([^<]+)<\/g:name>\s*<g:value>([^<]+)<\/g:value>\s*<\/g:variant_option>/
            );
            const variantOption = variantOptionMatch ? `${variantOptionMatch[1]}:${variantOptionMatch[2]}` : null;

            if (productId === 32) {
                assert.equal(color, null, `Cabo #32 (${expectedOfferId}) não deve emitir <g:color> parcial.`);
                assert.equal(pattern, null, `Cabo #32 (${expectedOfferId}) não deve emitir <g:pattern>.`);
                assert.ok(variantOption?.startsWith('Tema:'), `Cabo #32 (${expectedOfferId}) deve emitir variant_option Tema.`);
            }

            assert.equal(itemGroupId, expectedGroupId);
            assert.equal(gtin, null, `Oferta expandida ${expectedOfferId} não deve emitir gtin do pai.`);
            assert.equal(mpn, null, `Oferta expandida ${expectedOfferId} não deve emitir mpn do pai.`);
            assert.ok(link, `Oferta ${expectedOfferId} sem <g:link>.`);

            const parsedUrl = new URL(link);
            const queryParam = parsedUrl.searchParams.get('variante');
            assert.equal(queryParam, slug);
            const resolvedOption = resolveVariantOptionFromQuery(options, queryParam);
            assert.equal(
                resolvedOption,
                opt,
                `Link ${link} resolveu para "${resolvedOption}" em vez de "${opt}"`
            );
            totalVerifiedLinks += 1;

            if (!color && !variantOption) {
                offersWithoutColor += 1;
            }

            const tuple = `${size ?? ''}|${color ?? ''}|${pattern ?? ''}|${variantOption ?? ''}`;
            assert.equal(tuples.has(tuple), false, `Tupla duplicada no grupo ${productId}: ${tuple}`);
            tuples.add(tuple);
        });

        totalExpandedOffers += groupOffers.length;
        const parentSize = cleanMerchantText(product.size) || null;
        const firstOfferSize = extractTagValue(groupOffers[0].xml, 'g:size');
        const hasParentSizeLeak =
            parentSize && firstOfferSize === parentSize && /[,/]/.test(parentSize) ? parentSize : null;

        groupReports.push({
            productId,
            itemGroupId: expectedGroupId,
            tipo: cleanMerchantText(product.variants?.tipo),
            offerCount: groupOffers.length,
            sampleIds: groupOffers.slice(0, 3).map((o) => o.id),
            hasParentSizeLeak,
            offersWithoutColor,
        });
    }

    assert.equal(totalExpandedOffers, 74);
    assert.equal(totalVerifiedLinks, 74);
    assert.equal(totalExpandedOffers + identicalSimpleCount, generalItems.length);

    console.log('=== Prévia Expansão Geral Validada (Google Merchant XML) ===');
    console.log(`Catálogo Supabase: ${produtos.length} produtos`);
    console.log(`Produção ao vivo (${LIVE_FEED_URL}): ${liveItems.length} itens`);
    console.log(`Baseline (off):    ${baselineItems.length} itens -> ${path.relative(process.cwd(), baselinePath)}`);
    console.log(`Piloto (14):       ${pilotItems.length} itens -> ${path.relative(process.cwd(), pilotPath)}`);
    console.log(`Geral (validated): ${generalItems.length} itens (${totalExpandedOffers} variantes em 10 grupos + ${identicalSimpleCount} simples) -> ${path.relative(process.cwd(), generalPath)}`);
    console.log(`ID 14 byte-a-byte idêntico à produção: ${identical14Count}/7`);
    console.log(`Itens simples byte-a-byte idênticos à produção: ${identicalSimpleCount}/12`);
    console.log(`Links ?variante= validados (round-trip exato): ${totalVerifiedLinks}/74`);
    console.log(`IDs únicos: ${seenGeneralIds.size}/${generalItems.length} (máx. ${maxIdLength} caracteres)`);
    console.log('\nGrupos expandidos:');
    for (const g of groupReports) {
        console.log(
            `  - ID ${g.productId} (${g.itemGroupId}) | tipo="${g.tipo}" | ofertas=${g.offerCount} | exemplos=${g.sampleIds.join(', ')}${g.hasParentSizeLeak ? ` | size_pai_preservado="${g.hasParentSizeLeak}"` : ''}${g.offersWithoutColor > 0 ? ` | sem_color=${g.offersWithoutColor}` : ''}`
        );
    }
}

main().catch((error) => {
    console.error('Falha ao gerar/validar prévia da expansão geral:', error);
    process.exit(1);
});
