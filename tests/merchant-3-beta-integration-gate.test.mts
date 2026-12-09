import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
    calculateProductScores,
    emptyConsistency,
    type ProductScoringInput,
} from '../lib/merchant-intelligence/scoring/index.ts';
import {
    diagnoseProductShipping,
    createMemoryQuoteCacheStorage,
    getOrFetchShippingQuote,
    createSuperFreteAdapter,
    buildShippingQuoteCacheKey,
} from '../lib/merchant-intelligence/shipping/index.ts';
import {
    buildSnapshot,
    compareSnapshots,
    shouldCreateSnapshot,
    planRetention,
} from '../lib/merchant-intelligence/history/index.ts';
import {
    evaluateRecommendations,
    reconcileRecommendations,
    transitionRecommendationState,
} from '../lib/merchant-intelligence/recommendations/index.ts';
import { resolveMerchant3BetaFlags } from '../lib/merchant-intelligence/flags.ts';
import { buildGoogleMerchantFeedXml, resolveMerchantExpandVariantProductIds } from '../lib/merchant-xml.ts';
import type { MerchantProductInput } from '../lib/merchant.ts';

const ROOT = process.cwd();
const NOW = '2026-12-02T15:00:00.000Z';

test('Beta Gate — End-to-end pure pipeline: missing data, new product, provisional score, promotional price, logistics failure & formula change', async () => {
    // 1. New product (5 days old) with missing weight/dimensions & inconsistent promo price
    const shipping = diagnoseProductShipping(
        {
            id: 501,
            nome: 'Máscara Nova Beta',
            weight: null,
            shipping_length: null,
            shipping_width: null,
            shipping_height: null,
            shipping_mode: 'calculated',
            min_handling_time: 2,
            max_handling_time: 5,
        },
        [],
        { nowIso: NOW, quoteFallbackInUse: true }
    );

    assert.equal(shipping.hasRealPackage, false);
    assert.equal(shipping.checkoutWouldInventPackage, true);
    assert.equal(shipping.isFallback, true);
    assert.equal(shipping.productionTimeSeparatedFromTransit, true);

    const scoringInput: ProductScoringInput = {
        productId: 501,
        catalog: {
            name: 'Máscara Nova Beta',
            slug: 'mascara-nova-beta',
            description: 'Descrição curta',
            price: 300,
            promoPrice: 350, // invalid: promo >= normal price
            promoStart: '2026-12-01T00:00:00.000Z',
            promoEnd: '2026-12-10T00:00:00.000Z',
            inStock: true,
            availability: 'in_stock',
            imageCount: 1,
            hasMainImage: true,
            googleProductCategory: 'Business & Industrial > Welding',
            productType: 'Máscaras',
            condition: 'new',
            brand: 'Gringa Style',
            gtin: null,
            mpn: null,
            identifierExists: null,
            color: null,
            size: null,
            gender: null,
            ageGroup: null,
            material: null,
            requiresApparelAttributes: false,
            createdAt: '2026-11-27T12:00:00.000Z', // 5 days old -> new product
            updatedAt: NOW,
        },
        google: null, // unknown Google status (never scored as 0)
        shipping,
        shippingObservedAt: NOW,
        seoSchema: null,
        consistency: emptyConsistency(),
    };

    const scores = calculateProductScores(
        scoringInput,
        { impressions: 25, clicks: 3, whatsappClicksExcluded: 40, exposureDays: 5 },
        NOW
    );

    // Commercial performance MUST NOT penalize new product & MUST NOT count WhatsApp clicks as sales
    assert.equal(scores.commercial.status, 'insufficient_data');
    assert.equal(scores.commercial.isNewProduct, true);
    assert.equal(scores.commercial.score, null);
    assert.deepEqual(scores.commercial.futureIntegrations, ['merchant_reports', 'search_console', 'ga4']);

    // Recommendations fire for missing weight, missing dimensions, fallback, and inconsistent promo price
    const recs = evaluateRecommendations(
        {
            productId: 501,
            productName: 'Máscara Nova Beta',
            identifiers: { gtin: null, gtinValid: null, mpn: null, brand: 'Gringa Style', identifierExists: null },
            pricing: { price: 300, salePrice: 350, pixPrice: null },
            stock: { inStock: true, quantity: 5, availabilityMismatch: null },
            missingCommercialAttributes: [],
            seo: { titleLength: 17, descriptionLength: 15, imageCount: 1 },
            schemaOrgIssues: null,
            shipping,
            merchantStatus: 'not_synced',
            merchantIssues: [],
            technical: scores.technical,
            confidence: scores.confidence,
            commerceReadiness: null,
            dataObservedAt: null,
        },
        NOW
    );

    const ruleIds = new Set(recs.map((r) => r.ruleId));
    assert.ok(ruleIds.has('logistics.weight_missing'));
    assert.ok(ruleIds.has('logistics.dimensions_missing'));
    assert.ok(ruleIds.has('logistics.fallback_in_use'));
    assert.ok(ruleIds.has('pricing.promo_inconsistent'));

    // Human ignore decision preserved across reconciliation
    const targetRec = recs.find((r) => r.ruleId === 'logistics.fallback_in_use')!;
    const ignored = transitionRecommendationState(
        targetRec,
        'ignored',
        'admin',
        NOW,
        'Fallback temporário enquanto aguardamos pesagem física do lote.'
    );
    const reconciled = reconcileRecommendations({
        current: recs,
        existing: [ignored.next],
        nowIso: '2026-12-03T15:00:00.000Z',
    });
    const preserved = reconciled.merged.find((r) => r.stableKey === targetRec.stableKey);
    assert.equal(preserved?.state, 'ignored');
    assert.match(preserved?.ignoreReason ?? '', /pesagem física/);

    // Snapshot deduplication & formula change protection
    const snap1 = await buildSnapshot(
        {
            productId: 501,
            technical: scores.technical,
            confidence: scores.confidence,
            commercial: scores.commercial,
            recommendationKeys: recs.map((r) => r.stableKey),
        },
        NOW
    );
    const snap1Later = await buildSnapshot(
        {
            productId: 501,
            technical: { ...scores.technical, calculatedAt: '2026-12-03T15:00:00.000Z' },
            confidence: { ...scores.confidence, calculatedAt: '2026-12-03T15:00:00.000Z' },
            commercial: { ...scores.commercial, calculatedAt: '2026-12-03T15:00:00.000Z' },
            recommendationKeys: recs.map((r) => r.stableKey),
        },
        '2026-12-03T15:00:00.000Z'
    );
    assert.equal(shouldCreateSnapshot(snap1, snap1Later).create, false);

    const snapV2 = {
        ...snap1Later,
        technicalFormulaVersion: 'beta-tech-2.0',
        technicalScore: 95,
    };
    const cmp = compareSnapshots(snap1, snapV2);
    assert.equal(cmp.trend, 'formula_changed');
    assert.equal(cmp.formulaChanged, true);
    assert.equal(cmp.scoreDelta, null);

    // Retention planner keeps formula boundary
    const retention = planRetention(
        [
            {
                id: 's1',
                productId: 501,
                capturedAt: '2026-01-01T00:00:00.000Z',
                technicalFormulaVersion: 'beta-tech-1.0',
                confidenceFormulaVersion: 'beta-conf-1.0',
            },
            {
                id: 's2',
                productId: 501,
                capturedAt: NOW,
                technicalFormulaVersion: 'beta-tech-2.0',
                confidenceFormulaVersion: 'beta-conf-1.0',
            },
        ],
        NOW
    );
    assert.ok(retention.keep.includes('s1'));
    assert.ok(retention.keep.includes('s2'));
});

test('Beta Gate — Logistics provider failure falls back transparently and never claims official quote', async () => {
    const storage = createMemoryQuoteCacheStorage();
    const failingAdapter = createSuperFreteAdapter({
        token: 'synthetic-test-token',
        fetchImpl: async () => ({
            ok: false,
            status: 503,
            json: async () => ({ message: 'Service Unavailable' }),
        }),
    });

    const keyInput = {
        provider: 'superfrete',
        originPostalCode: '18207185',
        destinationPostalCode: '01310100',
        country: 'BR',
        weightKg: 0.7,
        lengthCm: 30,
        widthCm: 25,
        heightCm: 20,
        configVersion: 'v1',
    };
    const key = buildShippingQuoteCacheKey(keyInput);
    assert.ok(key.startsWith('sq:superfrete:v1:'));

    const res = await getOrFetchShippingQuote({
        keyInput,
        request: {
            originPostalCode: '18207185',
            destinationPostalCode: '01310100',
            country: 'BR',
            weightKg: 0.7,
            lengthCm: 30,
            widthCm: 25,
            heightCm: 20,
        },
        adapter: failingAdapter,
        storage,
        nowIso: NOW,
        fallbackOptions: [
            {
                serviceCode: 'PAC',
                serviceName: 'PAC (est.)',
                priceBrl: 23.9,
                transitDays: 5,
                transitMinDays: 3,
                transitMaxDays: 5,
                carrier: 'Correios',
            },
        ],
    });

    assert.equal(res.isOfficialQuote, false);
    assert.equal(res.entry.source, 'estimated_fallback');
    assert.equal(res.entry.failureKind, 'http_5xx');
});

test('Beta Gate — Governance invariants: zero historical migration edits, zero feed edits, read-only & cron-off enforced', () => {
    const flags = resolveMerchant3BetaFlags({ MERCHANT_3_BETA_ENABLED: 'true' });
    assert.equal(flags.intelligenceEnabled, true);
    assert.equal(flags.writeLocked, true);
    assert.equal(flags.cronEnabled, false);
    assert.equal(flags.aiEnabled, false);

    // Ensure no historical migration or XML feed was modified
    const diffProtected = execFileSync(
        'git',
        [
            'diff',
            '--name-only',
            'HEAD',
            '--',
            'supabase/migrations/20261005000100_secure_admin_rls.sql',
            'supabase/migrations/20261006000100_atomic_raffle_operations.sql',
            'supabase/migrations/20261014000100_fix_raffle_multi_prize_draw.sql',
            'supabase/migrations/20261117000000_promotional_pricing_and_campaign_discounts.sql',
            'supabase/migrations/20261129000000_produtos_updated_at.sql',
            'supabase/migrations/20261130000000_merchant_2_0_commercial_fields.sql',
            'supabase/migrations/20261130120000_security_hotfix_1_0.sql',
            'supabase/migrations/20261201000000_merchant_2_1_logistics_and_policies.sql',
            'supabase/migrations/20261205000000_merchant_3_0_alpha_core.sql',
            'supabase/migrations/20261206000000_merchant_3_0_alpha4_stability.sql',
            'supabase/migrations/20261207000000_security_hotfix_1_2_storage.sql',
            'lib/merchant.ts',
        ],
        { encoding: 'utf8' }
    ).trim();
    assert.equal(diffProtected, '', `Arquivos protegidos foram alterados: ${diffProtected}`);

    const publicFeedRoute = fs.readFileSync(path.join(ROOT, 'app/api/google-feed/route.ts'), 'utf8');
    assert.match(publicFeedRoute, /expandVariants:\s*false\b/);
    assert.match(
        publicFeedRoute,
        /resolveMerchantExpandVariantProductIds\(\s*process\.env\.MERCHANT_EXPAND_VARIANT_IDS\s*\)/
    );
    assert.doesNotMatch(publicFeedRoute, /searchParams/);
    const baseWrangler = execFileSync('git', ['show', '4f2f8efa2025bc11b6b25272cfb1db6278090942:wrangler.jsonc'], {
        encoding: 'utf8',
    }).replaceAll('\r\n', '\n').trim();
    const wrangler = fs.readFileSync(path.join(ROOT, 'wrangler.jsonc'), 'utf8').replaceAll('\r\n', '\n').trim();
    assert.equal(wrangler, baseWrangler.replace('"main": ".open-next/worker.js"', '"main": "merchant-worker.mjs"'));

    // Ensure Beta migration & rollback exist
    assert.equal(
        fs.existsSync(path.join(ROOT, 'supabase/migrations/20261208000000_merchant_3_0_beta_intelligence.sql')),
        true
    );
    assert.equal(
        fs.existsSync(path.join(ROOT, 'supabase/rollbacks/20261208000000_merchant_3_0_beta_intelligence_rollback.sql')),
        true
    );
});

test('Beta Gate — Merchant XML contract: default feed unchanged, pilot "14" and general "validated" modes stay scoped and deterministic', () => {
    const siteUrl = 'https://gringastylebr.com.br';
    const now = Date.parse(NOW);
    const simpleProducts: MerchantProductInput[] = [
        {
            id: 15,
            nome: 'Boné Gringa Style Classic Aba Curva - Casual Preto',
            slug: 'bone-gringa-style-classic-aba-curva-casual-preto',
            descricao: 'Boné clássico preto em sarja com aba curva.',
            preco: 80,
            categoria_id: 5,
            categoriaNome: 'Bonés',
            em_estoque: true,
            availability: 'in_stock',
            imagens: ['https://cdn.example.com/15.webp'],
            brand: 'Gringa Style',
            weight: 0.2,
            merchant_enabled: true,
            color: 'Preto',
            size: 'P, M, G',
            gender: 'unisex',
            age_group: 'adult',
        },
        {
            id: 99,
            nome: 'Produto Não Validado Com Variantes',
            slug: 'produto-nao-validado-com-variantes',
            descricao: 'Produto sintético fora da lista validada para garantir que não expanda.',
            preco: 250,
            categoria_id: 7,
            categoriaNome: 'Acessórios',
            em_estoque: true,
            availability: 'in_stock',
            imagens: ['https://cdn.example.com/99.webp'],
            brand: 'Gringa Style',
            weight: 0.4,
            merchant_enabled: true,
            item_group_id: 'gs-99',
            variants: { tipo: 'Cor', opcoes: ['Preto', 'Azul'] },
        },
        ...Array.from({ length: 10 }, (_, idx): MerchantProductInput => {
            const resolvedId = idx === 9 ? 35 : idx + 100;
            return {
                id: resolvedId,
                nome: `Equipamento Gringa Style ${resolvedId}`,
                slug: `equipamento-gringa-style-${resolvedId}`,
                descricao: `Descrição oficial do equipamento profissional ${resolvedId}.`,
                preco: 150 + resolvedId,
                categoria_id: 6,
                categoriaNome: 'Máscaras de Solda',
                em_estoque: true,
                availability: 'in_stock',
                imagens: [`https://cdn.example.com/${resolvedId}.webp`],
                brand: 'Gringa Style',
                mpn: `GS-${String(resolvedId).padStart(3, '0')}`,
                weight: 0.5,
                merchant_enabled: true,
            };
        }),
    ];

    const validatedVariantProducts: MerchantProductInput[] = [
        {
            id: 6,
            nome: 'Camisa de Soldador Gringa Style Manga Longa',
            slug: 'camisa-de-soldador-gringa-style-manga-longa-tecido-retardante-a-chamas',
            descricao: 'Camisa de soldador profissional com proteção térmica.',
            preco: 300,
            categoria_id: 4,
            categoriaNome: 'Vestuário',
            em_estoque: true,
            availability: 'in_stock',
            imagens: ['https://cdn.example.com/6.webp'],
            brand: 'Gringa Style',
            weight: 0.4,
            merchant_enabled: true,
            item_group_id: 'gs-6',
            color: 'colorida',
            size: 'P, M, G',
            gender: 'unisex',
            age_group: 'adult',
            variants: { tipo: 'Cor', opcoes: ['vermelha', 'Azul', 'Branca'] },
        },
        {
            id: 8,
            nome: 'Boné Gringa Style Aba Curva',
            slug: 'bone-gringa-style-aba-curva',
            descricao: 'Boné aba curva em sarja de algodão.',
            preco: 85,
            categoria_id: 5,
            categoriaNome: 'Bonés',
            em_estoque: true,
            availability: 'in_stock',
            imagens: ['https://cdn.example.com/8.webp'],
            brand: 'Gringa Style',
            weight: 0.2,
            merchant_enabled: true,
            item_group_id: 'gs-8',
            color: 'Colorido',
            size: 'P, M, G',
            gender: 'unisex',
            age_group: 'adult',
            variants: { tipo: 'Cor', opcoes: ['Preto', 'Branco', 'Cinza', 'Vermelho'] },
        },
        {
            id: 12,
            nome: 'Boné Snapback Gringa Style - Bordado 3D em Alto Relevo',
            slug: 'bone-snapback-gringa-style-bordado-3d-em-alto-relevo',
            descricao: 'Boné snapback com bordado 3D em alto relevo.',
            preco: 100,
            categoria_id: 5,
            categoriaNome: 'Bonés',
            em_estoque: true,
            availability: 'in_stock',
            imagens: ['https://cdn.example.com/12.webp'],
            brand: 'Gringa Style',
            weight: 0.2,
            merchant_enabled: true,
            item_group_id: 'gs-12',
            color: 'colorido',
            size: 'P, M, G',
            pattern: 'Bordado 3D',
            gender: 'unisex',
            age_group: 'adult',
            variants: { tipo: 'cores', opcoes: ['Preto', 'Branco', 'Cinza', 'Azul'] },
        },
        {
            id: 13,
            nome: 'Camiseta Gringa Style & Oudopanda - Premium Edição Soldador',
            slug: 'camiseta-gringa-style-oudopanda-premium-edicao-soldador',
            descricao: 'Camiseta Gringa Style & Oudopanda em algodão penteado.',
            preco: 85,
            categoria_id: 4,
            categoriaNome: 'Vestuário',
            em_estoque: true,
            availability: 'in_stock',
            imagens: ['https://cdn.example.com/13.webp'],
            brand: 'Gringa Style',
            weight: 0.3,
            merchant_enabled: true,
            item_group_id: 'gs-13',
            color: 'colorido',
            size: 'P, M G',
            pattern: 'oudopanda',
            gender: 'unisex',
            age_group: 'adult',
            variants: {
                tipo: 'Modelo e Tamanho',
                opcoes: ['Magenta - P', 'Magenta - M', 'True Color - P', 'Luck Michigan - EXG'],
                imagens: {
                    Magenta: 'https://cdn.example.com/13-magenta.webp',
                },
            } as MerchantProductInput['variants'],
        },
        {
            id: 14,
            nome: 'Camiseta Gringa Style Artist Series - Estampas Exclusivas Autorais',
            slug: 'camiseta-gringa-style-artist-series-estampas-exclusivas-autorais',
            descricao: 'Camiseta exclusiva Artist Series em algodão penteado.',
            preco: 120,
            categoria_id: 4,
            categoriaNome: 'Vestuário',
            em_estoque: true,
            availability: 'in_stock',
            imagens: ['https://cdn.example.com/14.webp'],
            brand: 'Gringa Style',
            weight: 0.3,
            merchant_enabled: true,
            item_group_id: 'gs-14',
            color: 'colorido',
            size: 'P, M, G',
            gender: 'unisex',
            age_group: 'adult',
            variants: { tipo: 'Tamanho', opcoes: ['P', 'M', 'G', 'GG', 'XG', 'XGG', 'EXG'] },
        },
        {
            id: 22,
            nome: 'Camisa gringa style - copa do mundo',
            slug: 'camisa-gringa-style-copa-do-mundo',
            descricao: 'Camiseta Copa do Mundo em algodão penteado.',
            preco: 150,
            preco_promocional: 120,
            categoria_id: 4,
            categoriaNome: 'Vestuário',
            em_estoque: true,
            availability: 'in_stock',
            imagens: ['https://cdn.example.com/22.webp'],
            brand: 'Gringa Style',
            weight: 0.3,
            merchant_enabled: true,
            item_group_id: 'gs-22',
            color: 'colorido',
            size: 'P, M, G',
            gender: 'unisex',
            age_group: 'adult',
            variants: { tipo: 'Tamanho', opcoes: ['P', 'M', 'G', 'GG', 'XG', 'XGG', 'EXG'] },
        },
        {
            id: 24,
            nome: 'Camiseta obra-prima TIG',
            slug: 'camiseta-obra-prima-tig',
            descricao: 'Camiseta Obra-Prima TIG em algodão penteado.',
            preco: 140,
            preco_promocional: 120,
            categoria_id: 4,
            categoriaNome: 'Vestuário',
            em_estoque: true,
            availability: 'in_stock',
            imagens: ['https://cdn.example.com/24.webp'],
            brand: 'Gringa Style',
            weight: 0.3,
            merchant_enabled: true,
            item_group_id: 'gs-24',
            color: 'Colorido',
            size: 'P, M, G',
            gender: 'unisex',
            age_group: 'adult',
            variants: { tipo: 'Tamanho', opcoes: ['P', 'M', 'G', 'GG', 'XG', 'XGG', 'EXG'] },
        },
        {
            id: 31,
            nome: 'Máscara de Solda Gringa Style - Linha Sand Croco',
            slug: 'mascara-de-solda-gringa-style-linha-sand-croco',
            descricao: 'Máscara de solda revestida em couro croco.',
            preco: 450,
            categoria_id: 6,
            categoriaNome: 'Máscaras de Solda',
            em_estoque: true,
            availability: 'in_stock',
            imagens: ['https://cdn.example.com/31.webp'],
            brand: 'Gringa Style',
            weight: 0.6,
            merchant_enabled: true,
            item_group_id: 'gs-31',
            color: 'Areia',
            pattern: 'Textura croco',
            variants: { tipo: 'Cor', opcoes: ['Croco tifanny', 'Croco Red', 'Croco Black'] },
        },
        {
            id: 32,
            nome: 'Cabo de Tocha TIG Personalizado - Alta Resistência & Ergonomia',
            slug: 'cabo-de-tocha-tig-personalizado-alta-resistencia-ergonomia',
            descricao: 'Cabo personalizado para tocha de soldagem TIG.',
            preco: 120,
            categoria_id: 7,
            categoriaNome: 'Acessórios',
            em_estoque: true,
            availability: 'in_stock',
            imagens: ['https://cdn.example.com/32.webp'],
            brand: 'Gringa Style',
            weight: 0.2,
            merchant_enabled: true,
            item_group_id: 'gs-32',
            variants: {
                tipo: 'Modelo / Tema',
                opcoes: ['Dragon Ball (Laranja)', 'Serpente (Verde).', 'One Piece (Pirata)', 'Pokébola'],
            },
        },
        {
            id: 33,
            nome: 'Máscara de Caldeira Gringa Style - Especial para Parede de Caldeiraria',
            slug: 'mascara-de-caldeira-gringa-style-especial-para-parede-de-caldeiraria',
            descricao: 'Máscara compacta de solda para caldeiraria.',
            preco: 500,
            preco_promocional: 450,
            categoria_id: 6,
            categoriaNome: 'Máscaras de Solda',
            em_estoque: true,
            availability: 'in_stock',
            imagens: [
                'https://pub-564d2f4b7a4d46f0a354513cc782519c.r2.dev/1793454537555-365d906c-1fe5-47a0-9fec-2b77278800a7.webp',
                'https://pub-564d2f4b7a4d46f0a354513cc782519c.r2.dev/1793454539347-250565a3-44e4-4d95-a8f2-eb76341fc195.webp',
                'https://pub-564d2f4b7a4d46f0a354513cc782519c.r2.dev/1793454540612-c002cbab-ba48-47f0-85d3-a653bcae0589.webp',
                'https://pub-564d2f4b7a4d46f0a354513cc782519c.r2.dev/1793454628937-IMG_3128.webp',
            ],
            brand: 'Gringa Style',
            weight: 0.5,
            merchant_enabled: true,
            item_group_id: 'gs-33',
            variants: {
                tipo: 'Cor / Estampa',
                opcoes: ['Vermelha (Mandala)', 'Azul (Abstrato)', 'Preta (Caveiras Mexicanas)'],
            },
        },
    ];

    const catalog: MerchantProductInput[] = [...validatedVariantProducts, ...simpleProducts];

    const baseline = buildGoogleMerchantFeedXml(catalog, {
        siteUrl,
        now,
        expandVariants: false,
    });
    assert.equal(baseline.itemCount, 22);
    assert.match(baseline.xml, /<g:id>14<\/g:id>/);
    assert.doesNotMatch(baseline.xml, /\?variante=/);
    assert.doesNotMatch(baseline.xml, /<g:id>14-p<\/g:id>/);
    assert.doesNotMatch(baseline.xml, /<g:id>6-vermelha<\/g:id>/);

    // Desligado (ausente, vazio ou qualquer valor inválido): XML idêntico ao baseline
    const offValues: Array<string | null | undefined> = [
        undefined,
        null,
        '',
        '   ',
        '6',
        '14,6',
        '014',
        'true',
        ' 14 ',
        '*',
        'all',
        ' validated ',
        '15',
        '19',
    ];
    for (const rawEnv of offValues) {
        const resolved = resolveMerchantExpandVariantProductIds(rawEnv);
        assert.equal(resolved, undefined);
        const offFeed = buildGoogleMerchantFeedXml(catalog, {
            siteUrl,
            now,
            expandVariants: false,
            expandVariantProductIds: resolved,
        });
        assert.equal(offFeed.itemCount, 22);
        assert.equal(offFeed.xml, baseline.xml);
    }

    // Piloto ("14"): somente ID 14 vira 7 ofertas e os outros 21 ficam intactos
    const pilotIds = resolveMerchantExpandVariantProductIds('14');
    assert.deepEqual(pilotIds, [14]);

    const pilot14 = buildGoogleMerchantFeedXml(catalog, {
        siteUrl,
        now,
        expandVariants: false,
        expandVariantProductIds: pilotIds,
    });

    assert.equal(pilot14.itemCount, 28);
    assert.doesNotMatch(pilot14.xml, /<g:id>14<\/g:id>/);

    const expectedSizes = [
        { slug: 'p', size: 'P' },
        { slug: 'm', size: 'M' },
        { slug: 'g', size: 'G' },
        { slug: 'gg', size: 'GG' },
        { slug: 'xg', size: 'XG' },
        { slug: 'xgg', size: 'XGG' },
        { slug: 'exg', size: 'EXG' },
    ];
    const pilotItems = [...pilot14.xml.matchAll(/        <item>[\s\S]*?<\/item>/g)].map((m) => m[0]);
    const baselineItems = [...baseline.xml.matchAll(/        <item>[\s\S]*?<\/item>/g)].map((m) => m[0]);

    for (const { slug, size } of expectedSizes) {
        const block = pilotItems.find((item) => item.includes(`<g:id>14-${slug}</g:id>`));
        assert.ok(block, `Expected expanded offer 14-${slug}`);
        assert.match(block, /<g:item_group_id>gs-14<\/g:item_group_id>/);
        assert.match(block, new RegExp(`<g:size>${size}</g:size>`));
        assert.match(
            block,
            new RegExp(
                `<g:link>https://gringastylebr\\.com\\.br/produto/camiseta-gringa-style-artist-series-estampas-exclusivas-autorais\\?variante=${slug}</g:link>`
            )
        );
    }

    const baselineOtherItems = baselineItems.filter((item) => !item.includes('<g:id>14</g:id>'));
    const pilotOtherItems = pilotItems.filter((item) => !/<g:id>14-/.test(item));
    assert.equal(baselineOtherItems.length, 21);
    assert.equal(pilotOtherItems.length, 21);
    for (let i = 0; i < 21; i += 1) {
        assert.equal(pilotOtherItems[i], baselineOtherItems[i]);
    }

    // Geral ("validated"): apenas os 4 grupos validados [14, 22, 24, 33] expandem; ID 14 e demais 18 itens ficam intactos
    const validatedIds = resolveMerchantExpandVariantProductIds('validated');
    assert.deepEqual(validatedIds, [14, 22, 24, 33]);

    const general = buildGoogleMerchantFeedXml(catalog, {
        siteUrl,
        now,
        expandVariants: false,
        expandVariantProductIds: validatedIds,
    });

    // 7 (ID 14) + 7 (ID 22) + 7 (ID 24) + 3 (ID 33) = 24 ofertas + 18 itens inalterados (6, 8, 12, 13, 31, 32 + 12 simples) = 42 itens
    assert.equal(general.itemCount, 42);
    const generalItems = [...general.xml.matchAll(/        <item>[\s\S]*?<\/item>/g)].map((m) => m[0]);
    const generalIds = generalItems.map((block) => block.match(/<g:id>([^<]+)<\/g:id>/)?.[1] ?? '');

    assert.equal(new Set(generalIds).size, generalIds.length);
    for (const parentId of validatedIds) {
        assert.equal(generalIds.includes(String(parentId)), false, `Parent ID ${parentId} must not be emitted`);
    }

    const pilot14Offers = pilotItems.filter((item) => /<g:id>14-/.test(item));
    const general14Offers = generalItems.filter((item) => /<g:id>14-/.test(item));
    assert.deepEqual(general14Offers, pilot14Offers);

    const unchangedProductIds = [
        6,
        8,
        12,
        13,
        31,
        32,
        ...simpleProducts.map((p) => Number(p.id)),
    ];
    assert.equal(unchangedProductIds.length, 18);
    for (const unchangedId of unchangedProductIds) {
        const baselineBlock = baselineItems.find((item) => item.includes(`<g:id>${unchangedId}</g:id>`));
        const generalBlock = generalItems.find((item) => item.includes(`<g:id>${unchangedId}</g:id>`));
        assert.ok(baselineBlock, `Missing baseline item ${unchangedId}`);
        assert.equal(generalBlock, baselineBlock, `Unexpanded item ${unchangedId} changed unexpectedly`);
    }
    assert.equal(generalIds.includes('99-preto'), false);

    // #33 usa fotos 1/2/3 confirmadas, sem additional_image_link e sem a foto #13 promocional
    const expected33Photos: Record<string, string> = {
        '33-vermelha-mandala':
            'https://pub-564d2f4b7a4d46f0a354513cc782519c.r2.dev/1793454537555-365d906c-1fe5-47a0-9fec-2b77278800a7.webp',
        '33-azul-abstrato':
            'https://pub-564d2f4b7a4d46f0a354513cc782519c.r2.dev/1793454539347-250565a3-44e4-4d95-a8f2-eb76341fc195.webp',
        '33-preta-caveiras-mexicanas':
            'https://pub-564d2f4b7a4d46f0a354513cc782519c.r2.dev/1793454540612-c002cbab-ba48-47f0-85d3-a653bcae0589.webp',
    };
    for (const [offerId, expectedImg] of Object.entries(expected33Photos)) {
        const block = generalItems.find((item) => item.includes(`<g:id>${offerId}</g:id>`));
        assert.ok(block, `Expected ${offerId}`);
        assert.ok(block.includes(`<g:image_link>${expectedImg}</g:image_link>`));
        assert.doesNotMatch(block, /<g:additional_image_link>/);
        assert.doesNotMatch(block, /1793454628937-IMG_3128\.webp/);
    }
});
