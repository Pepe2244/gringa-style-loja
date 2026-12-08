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
import { buildGoogleMerchantFeedXml } from '../lib/merchant-xml.ts';
import { getCanonicalProductSlug } from '../utils/slugify.ts';
import { buildVariantQuerySlug } from '../utils/variantSelection.ts';

dotenv.config({ path: '.env.local', quiet: true });

const TARGET_PRODUCT_ID = 14;
const EXPECTED_OPTIONS = ['P', 'M', 'G', 'GG', 'XG', 'XGG', 'EXG'] as const;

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
    const matches = [...xml.matchAll(/        <item>[\s\S]*?<\/item>/g)];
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

    const [activeCampaign, shippingPoliciesResult] = await Promise.all([
        fetchActiveCampaignReadOnly(db),
        shippingPoliciesPromise,
    ]);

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

    const targetProduct = produtos.find((p) => Number(p.id) === TARGET_PRODUCT_ID);
    assert.ok(targetProduct, `Produto ID ${TARGET_PRODUCT_ID} não encontrado no catálogo.`);
    assert.equal(
        cleanMerchantText(targetProduct.item_group_id),
        'gs-14',
        `Esperado item_group_id = gs-14 para produto ${TARGET_PRODUCT_ID}.`
    );

    const actualOptions = Array.isArray(targetProduct.variants?.opcoes)
        ? targetProduct.variants.opcoes.map((opt) => cleanMerchantText(String(opt ?? ''))).filter(Boolean)
        : [];
    assert.deepEqual(
        actualOptions,
        [...EXPECTED_OPTIONS],
        `Opções inesperadas para produto ${TARGET_PRODUCT_ID}: ${JSON.stringify(actualOptions)}`
    );

    const siteUrl = (process.env.NEXT_PUBLIC_SITE_URL || 'https://gringastylebr.com.br').trim().replace(/\/+$/, '');
    const now = Date.now();

    const baseline = buildGoogleMerchantFeedXml(produtos, {
        siteUrl,
        activeCampaign,
        expandVariants: false,
        shippingPoliciesById,
        shippingPoliciesByLabel,
        now,
    });

    const pilot = buildGoogleMerchantFeedXml(produtos, {
        siteUrl,
        activeCampaign,
        expandVariants: false,
        expandVariantProductIds: [TARGET_PRODUCT_ID],
        shippingPoliciesById,
        shippingPoliciesByLabel,
        now,
    });

    const tempDir = path.resolve('.temp');
    fs.mkdirSync(tempDir, { recursive: true });
    const baselinePath = path.join(tempDir, 'google-feed-baseline.xml');
    const pilotPath = path.join(tempDir, 'google-feed-pilot-14.xml');
    fs.writeFileSync(baselinePath, baseline.xml, 'utf8');
    fs.writeFileSync(pilotPath, pilot.xml, 'utf8');

    const baselineItems = extractItemsById(baseline.xml);
    const pilotItems = extractItemsById(pilot.xml);

    assert.equal(baselineItems.length, baseline.itemCount);
    assert.equal(pilotItems.length, pilot.itemCount);
    assert.equal(
        baseline.itemCount + EXPECTED_OPTIONS.length - 1,
        pilot.itemCount,
        'Contagem do piloto deve ser baseline - 1 + 7 ofertas.'
    );

    const baselineItem14 = baselineItems.find((item) => item.id === '14');
    assert.ok(baselineItem14, 'Baseline deve conter <g:id>14</g:id>.');
    assert.equal(
        pilotItems.some((item) => item.id === '14'),
        false,
        'Piloto não deve conter o item genérico <g:id>14</g:id>.'
    );

    const baselinePrice = extractTagValue(baselineItem14.xml, 'g:price');
    const baselineAvailability = extractTagValue(baselineItem14.xml, 'g:availability');
    const canonicalSlug = getCanonicalProductSlug({
        id: targetProduct.id,
        nome: targetProduct.nome,
        slug: targetProduct.slug,
    });

    const pilotExpanded14 = pilotItems.filter((item) => item.id.startsWith('14-'));
    assert.equal(pilotExpanded14.length, EXPECTED_OPTIONS.length, 'Piloto deve conter exatamente 7 ofertas 14-*.');

    const offerSummary = EXPECTED_OPTIONS.map((option, index) => {
        const optionSlug = buildVariantQuerySlug(option, index);
        const expectedId = `14-${optionSlug}`;
        const item = pilotExpanded14.find((entry) => entry.id === expectedId);
        assert.ok(item, `Oferta ${expectedId} ausente no XML piloto.`);

        const itemGroupId = extractTagValue(item.xml, 'g:item_group_id');
        const size = extractTagValue(item.xml, 'g:size');
        const link = extractTagValue(item.xml, 'g:link');
        const price = extractTagValue(item.xml, 'g:price');
        const availability = extractTagValue(item.xml, 'g:availability');

        assert.equal(itemGroupId, 'gs-14');
        assert.equal(size, option);
        assert.equal(link, `${siteUrl}/produto/${canonicalSlug}?variante=${optionSlug}`);
        assert.equal(price, baselinePrice);
        assert.equal(availability, baselineAvailability);

        return { id: expectedId, size, itemGroupId, price, availability, link };
    });

    const baselineOtherItems = baselineItems.filter((item) => item.id !== '14');
    const pilotOtherItems = pilotItems.filter((item) => !item.id.startsWith('14-'));
    assert.equal(baselineOtherItems.length, pilotOtherItems.length);

    let identicalOtherCount = 0;
    for (let i = 0; i < baselineOtherItems.length; i += 1) {
        assert.equal(
            pilotOtherItems[i].id,
            baselineOtherItems[i].id,
            `Ordem/ID divergente nos demais produtos no índice ${i}.`
        );
        assert.equal(
            pilotOtherItems[i].xml,
            baselineOtherItems[i].xml,
            `XML divergente para produto ${baselineOtherItems[i].id}.`
        );
        identicalOtherCount += 1;
    }

    console.log('=== Piloto XML Artist Series (ID 14) ===');
    console.log(`Catálogo lido: ${produtos.length} produtos`);
    console.log(`Baseline XML: ${baseline.itemCount} itens -> ${path.relative(process.cwd(), baselinePath)}`);
    console.log(`Piloto XML:   ${pilot.itemCount} itens -> ${path.relative(process.cwd(), pilotPath)}`);
    console.log(`Demais produtos byte-a-byte idênticos: ${identicalOtherCount}/${baselineOtherItems.length}`);
    console.log('Ofertas geradas para ID 14:');
    for (const offer of offerSummary) {
        console.log(
            `  - ${offer.id} | size=${offer.size} | group=${offer.itemGroupId} | ${offer.price} | ${offer.availability} | ${offer.link}`
        );
    }
}

main().catch((error) => {
    console.error('Falha ao gerar XML piloto do ID 14:', error);
    process.exit(1);
});
