import assert from 'node:assert/strict';
import test from 'node:test';
import {
    cleanMerchantText,
    formatMerchantImageUrl,
    mapAvailabilityToSchemaOrg,
    mapConditionToSchemaOrg,
    resolveMerchantImages,
    validateMerchantProduct,
    type MerchantProductInput,
} from '../lib/merchant.ts';
import {
    buildGoogleMerchantFeedXml,
    buildGoogleMerchantItemXml,
    escapeXml,
    MERCHANT_VALIDATED_VARIANT_PRODUCT_IDS,
    resolveMerchantExpandVariantProductIds,
    resolveMerchantPilotExpandProductIds,
} from '../lib/merchant-xml.ts';
import {
    buildVariantProductUrl,
    extractVariantVisualKey,
    getUniqueVisualVariantKeys,
    PRODUCT_33_CONFIRMED_VARIANT_IMAGES,
    resolveVariantImageUrl,
    resolveVariantOptionFromQuery,
    sanitizeVariantImageMap,
} from '../utils/variantSelection.ts';

const FIXED_NOW = Date.parse('2026-11-15T12:00:00Z');
const SITE_URL = 'https://gringastylebr.com.br';

function createBaseProduct(overrides: Partial<MerchantProductInput> = {}): MerchantProductInput {
    return {
        id: 35,
        nome: 'Máscara de Solda Gringa Style Couro Legítimo',
        slug: 'mascara-de-solda-gringa-style-couro-legitimo',
        descricao: 'Máscara de solda confeccionada em couro legítimo com proteção UV/IR.',
        preco: 599.9,
        categoria_id: 1,
        categoriaNome: 'Máscaras de Solda',
        em_estoque: true,
        imagens: ['https://cdn.example.com/mascara-main.webp'],
        brand: 'Gringa Style',
        mpn: 'GS-035',
        weight: 0.7,
        merchant_enabled: true,
        ...overrides,
    };
}

test('buildGoogleMerchantFeedXml generates valid RSS 2.0 envelope with Google namespace', () => {
    const product = createBaseProduct();
    const feed = buildGoogleMerchantFeedXml([product], {
        siteUrl: SITE_URL,
        now: FIXED_NOW,
    });

    assert.equal(feed.itemCount, 1);
    assert.equal(feed.diagnostic.totalProducts, 1);
    assert.equal(feed.diagnostic.eligibleCount, 1);
    assert.ok(feed.xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
    assert.match(feed.xml, /<rss xmlns:g="http:\/\/base\.google\.com\/ns\/1\.0" version="2\.0">/);
    assert.match(feed.xml, /<channel>/);
    assert.match(feed.xml, /<title>Gringa Style<\/title>/);
    assert.match(feed.xml, /<link>https:\/\/gringastylebr\.com\.br<\/link>/);
    assert.match(feed.xml, /<\/channel>\s*<\/rss>$/);
});

test('escapeXml and cleanMerchantText sanitize XML reserved chars, control chars, HTML tags and entities', () => {
    const rawUnsafe = 'A < B > C & "D" \'E\'\x00\x07\x0B\x1F';
    assert.equal(escapeXml(rawUnsafe), 'A &lt; B &gt; C &amp; &quot;D&quot; &apos;E&apos;');

    const htmlInput = '<p>Prote&ccedil;&atilde;o&nbsp;t&eacute;rmica &amp; estilo</p><br/><strong>100% Couro</strong>';
    assert.equal(cleanMerchantText(htmlInput), 'Proteção térmica & estilo 100% Couro');

    const product = createBaseProduct({
        merchant_title: 'Máscara &amp; Lente "Pro" <Solda>\x00',
        merchant_description: '<p>Prote&ccedil;&atilde;o&nbsp;para soldador &apos;TIG&apos; com vis&atilde;o ampla.</p>',
    });

    const xml = buildGoogleMerchantItemXml(product, { siteUrl: SITE_URL, now: FIXED_NOW });
    assert.ok(xml);
    assert.match(xml, /<g:title>Máscara &amp; Lente &quot;Pro&quot; <\/g:title>/) ;
    assert.match(xml, /<g:description>Proteção para soldador &apos;TIG&apos; com visão ampla\.<\/g:description>/);
    assert.doesNotMatch(xml, /\x00/);
});

test('excludes merchant_enabled=false products and includes em_estoque=false as out_of_stock', () => {
    const disabledProduct = createBaseProduct({
        id: 1,
        merchant_enabled: false,
    });
    const outOfStockProduct = createBaseProduct({
        id: 2,
        em_estoque: false,
        merchant_enabled: true,
    });

    const feed = buildGoogleMerchantFeedXml([disabledProduct, outOfStockProduct], {
        siteUrl: SITE_URL,
        now: FIXED_NOW,
    });

    assert.equal(feed.itemCount, 1);
    assert.equal(feed.diagnostic.disabledCount, 1);
    assert.equal(feed.diagnostic.eligibleCount, 1);
    assert.doesNotMatch(feed.xml, /<g:id>1<\/g:id>/);
    assert.match(feed.xml, /<g:id>2<\/g:id>/);
    assert.match(feed.xml, /<g:availability>out_of_stock<\/g:availability>/);
});

test('preserves exact <g:id>35</g:id> when no item_group_id expansion is configured', () => {
    const productWithoutGroup = createBaseProduct({
        id: 35,
        item_group_id: null,
        variants: { tipo: 'Tamanho', opcoes: ['P', 'M', 'G'] },
    });

    const feed = buildGoogleMerchantFeedXml([productWithoutGroup], {
        siteUrl: SITE_URL,
        now: FIXED_NOW,
    });

    assert.equal(feed.itemCount, 1);
    assert.match(feed.xml, /<g:id>35<\/g:id>/);
    assert.doesNotMatch(feed.xml, /<g:id>35-p<\/g:id>/);
    assert.doesNotMatch(feed.xml, /<g:item_group_id>/);
});

test('preserves single <g:id>42</g:id> by default even when item_group_id and variants are configured', () => {
    const shirtProduct = createBaseProduct({
        id: 42,
        nome: 'Camisa de Soldador Gringa Style Retardante a Chamas',
        slug: 'camisa-de-soldador-gringa-style',
        categoriaNome: 'Vestuário',
        item_group_id: 'GS-CAMISA-42',
        gtin: '7891000315507',
        mpn: 'GS-042',
        gender: 'male',
        age_group: 'adult',
        color: 'Preto',
        variants: { tipo: 'Tamanho', opcoes: ['P', 'M', 'G'] },
    });

    const singleItemXml = buildGoogleMerchantItemXml(shirtProduct, {
        siteUrl: SITE_URL,
        now: FIXED_NOW,
    });
    assert.ok(singleItemXml);
    assert.match(singleItemXml, /<g:id>42<\/g:id>/);
    assert.doesNotMatch(singleItemXml, /<g:id>42-p<\/g:id>/);

    const feedDefault = buildGoogleMerchantFeedXml([shirtProduct], {
        siteUrl: SITE_URL,
        now: FIXED_NOW,
    });
    assert.equal(feedDefault.itemCount, 1);
    assert.match(feedDefault.xml, /<g:id>42<\/g:id>/);
    assert.match(feedDefault.xml, /<g:item_group_id>GS-CAMISA-42<\/g:item_group_id>/);
    assert.match(feedDefault.xml, /<g:gtin>7891000315507<\/g:gtin>/);
    assert.match(feedDefault.xml, /<g:mpn>GS-042<\/g:mpn>/);
    assert.doesNotMatch(feedDefault.xml, /<g:id>42-p<\/g:id>/);

    const feedExplicitFalse = buildGoogleMerchantFeedXml([shirtProduct], {
        siteUrl: SITE_URL,
        now: FIXED_NOW,
        expandVariants: false,
    });
    assert.equal(feedExplicitFalse.itemCount, 1);
    assert.match(feedExplicitFalse.xml, /<g:id>42<\/g:id>/);
});

test('expands structured variants when expandVariants=true, item_group_id is set and variants has multiple options, omitting parent gtin/mpn', () => {
    const shirtProduct = createBaseProduct({
        id: 42,
        nome: 'Camisa de Soldador Gringa Style Retardante a Chamas',
        slug: 'camisa-de-soldador-gringa-style',
        categoriaNome: 'Vestuário',
        item_group_id: 'GS-CAMISA-42',
        gtin: '7891000315507',
        mpn: 'GS-042',
        gender: 'male',
        age_group: 'adult',
        color: 'Preto',
        variants: { tipo: 'Tamanho', opcoes: ['P', 'M', 'G'] },
    });

    const expandedItemXml = buildGoogleMerchantItemXml(shirtProduct, {
        siteUrl: SITE_URL,
        now: FIXED_NOW,
        expandVariants: true,
    });
    assert.ok(expandedItemXml);
    assert.match(expandedItemXml, /<g:id>42-p<\/g:id>/);
    assert.match(expandedItemXml, /<g:id>42-m<\/g:id>/);
    assert.match(expandedItemXml, /<g:id>42-g<\/g:id>/);
    assert.doesNotMatch(expandedItemXml, /<g:gtin>/);
    assert.doesNotMatch(expandedItemXml, /<g:mpn>/);

    const feed = buildGoogleMerchantFeedXml([shirtProduct], {
        siteUrl: SITE_URL,
        now: FIXED_NOW,
        expandVariants: true,
    });

    assert.equal(feed.itemCount, 3);
    assert.match(feed.xml, /<g:id>42-p<\/g:id>/);
    assert.match(feed.xml, /<g:id>42-m<\/g:id>/);
    assert.match(feed.xml, /<g:id>42-g<\/g:id>/);

    const groupMatches = feed.xml.match(/<g:item_group_id>GS-CAMISA-42<\/g:item_group_id>/g) ?? [];
    assert.equal(groupMatches.length, 3);
    assert.match(feed.xml, /<g:size>P<\/g:size>/);
    assert.match(feed.xml, /<g:size>M<\/g:size>/);
    assert.match(feed.xml, /<g:size>G<\/g:size>/);
    assert.match(
        feed.xml,
        /<g:link>https:\/\/gringastylebr\.com\.br\/produto\/camisa-de-soldador-gringa-style\?variante=p<\/g:link>/
    );
    assert.match(
        feed.xml,
        /<g:link>https:\/\/gringastylebr\.com\.br\/produto\/camisa-de-soldador-gringa-style\?variante=m<\/g:link>/
    );
    assert.match(
        feed.xml,
        /<g:link>https:\/\/gringastylebr\.com\.br\/produto\/camisa-de-soldador-gringa-style\?variante=g<\/g:link>/
    );
    assert.doesNotMatch(feed.xml, /<g:gtin>/);
    assert.doesNotMatch(feed.xml, /<g:mpn>/);
});

test('selectively expands Artist Series (ID 14) into 7 size offers with gs-14 and ?variante= links without changing other products', () => {
    const artistSeries = createBaseProduct({
        id: 14,
        nome: 'Camiseta Gringa Style Artist Series - Estampas Exclusivas Autorais',
        slug: 'camiseta-gringa-style-artist-series-estampas-exclusivas-autorais',
        categoriaNome: 'Vestuário',
        preco: 120,
        em_estoque: true,
        availability: 'in_stock',
        item_group_id: 'gs-14',
        size: 'P, M, G',
        color: 'colorido',
        gender: 'unisex',
        age_group: 'adult',
        mpn: null,
        gtin: null,
        variants: { tipo: 'Tamanho', opcoes: ['P', 'M', 'G', 'GG', 'XG', 'XGG', 'EXG'] },
    });
    const otherVariantProduct = createBaseProduct({
        id: 6,
        nome: 'Camisa de Soldador Gringa Style Manga Longa',
        slug: 'camisa-de-soldador-gringa-style-manga-longa',
        categoriaNome: 'Vestuário',
        item_group_id: 'gs-6',
        color: 'Preto',
        variants: { tipo: 'Cor', opcoes: ['Preto', 'Azul', 'Verde'] },
    });
    const singleProduct = createBaseProduct({
        id: 35,
        item_group_id: null,
        variants: null,
    });

    const catalog = [otherVariantProduct, artistSeries, singleProduct];

    const baseline = buildGoogleMerchantFeedXml(catalog, {
        siteUrl: SITE_URL,
        now: FIXED_NOW,
        expandVariants: false,
    });
    assert.equal(baseline.itemCount, 3);
    assert.match(baseline.xml, /<g:id>14<\/g:id>/);

    const pilot = buildGoogleMerchantFeedXml(catalog, {
        siteUrl: SITE_URL,
        now: FIXED_NOW,
        expandVariants: false,
        expandVariantProductIds: [14],
    });
    assert.equal(pilot.itemCount, 9);
    assert.doesNotMatch(pilot.xml, /<g:id>14<\/g:id>/);

    // Outros produtos permanecem sem expansão
    assert.match(pilot.xml, /<g:id>6<\/g:id>/);
    assert.doesNotMatch(pilot.xml, /<g:id>6-preto<\/g:id>/);
    assert.match(pilot.xml, /<g:id>35<\/g:id>/);

    const expectedSizes = [
        { slug: 'p', size: 'P' },
        { slug: 'm', size: 'M' },
        { slug: 'g', size: 'G' },
        { slug: 'gg', size: 'GG' },
        { slug: 'xg', size: 'XG' },
        { slug: 'xgg', size: 'XGG' },
        { slug: 'exg', size: 'EXG' },
    ];

    const itemBlocks = [...pilot.xml.matchAll(/<item>[\s\S]*?<\/item>/g)].map((m) => m[0]);
    const expandedItems = itemBlocks.filter((block) => /<g:id>14-/.test(block));
    assert.equal(expandedItems.length, 7);

    for (const { slug, size } of expectedSizes) {
        const block = expandedItems.find((b) => b.includes(`<g:id>14-${slug}</g:id>`));
        assert.ok(block, `Expected item 14-${slug}`);
        assert.match(block, /<g:item_group_id>gs-14<\/g:item_group_id>/);
        assert.match(block, new RegExp(`<g:size>${size}</g:size>`));
        assert.match(
            block,
            new RegExp(
                `<g:link>https://gringastylebr\\.com\\.br/produto/camiseta-gringa-style-artist-series-estampas-exclusivas-autorais\\?variante=${slug}</g:link>`
            )
        );
        assert.match(block, /<g:price>120\.00 BRL<\/g:price>/);
        assert.match(block, /<g:availability>in_stock<\/g:availability>/);
    }
});

test('resolveVariantOptionFromQuery and buildVariantProductUrl match case-insensitive/slugified query params and fall back safely', () => {
    const options = ['P', 'M', 'G', 'GG', 'XG', 'XGG', 'EXG'];
    assert.equal(resolveVariantOptionFromQuery(options, 'm'), 'M');
    assert.equal(resolveVariantOptionFromQuery(options, 'M'), 'M');
    assert.equal(resolveVariantOptionFromQuery(options, 'xgg'), 'XGG');
    assert.equal(resolveVariantOptionFromQuery(options, 'exg'), 'EXG');
    assert.equal(resolveVariantOptionFromQuery(options, null), 'P');
    assert.equal(resolveVariantOptionFromQuery(options, ''), 'P');
    assert.equal(resolveVariantOptionFromQuery(options, 'inexistente'), 'P');
    assert.equal(resolveVariantOptionFromQuery([], 'm'), '');

    assert.equal(
        buildVariantProductUrl(
            'https://gringastylebr.com.br/produto/camiseta-gringa-style-artist-series-estampas-exclusivas-autorais',
            'XGG'
        ),
        'https://gringastylebr.com.br/produto/camiseta-gringa-style-artist-series-estampas-exclusivas-autorais?variante=xgg'
    );
});

test('resolveMerchantPilotExpandProductIds enables [14] only when MERCHANT_EXPAND_VARIANT_IDS is exactly "14"', () => {
    assert.deepEqual(resolveMerchantPilotExpandProductIds('14'), [14]);

    for (const rawValue of [undefined, null, '', ' ', ' 14 ', '014', '6', '14,6', 'true']) {
        assert.equal(resolveMerchantPilotExpandProductIds(rawValue), undefined);
    }
});

test('resolveMerchantExpandVariantProductIds supports pilot "14", scoped "validated" [14,22,24,33] and rejects any other value', () => {
    assert.deepEqual(resolveMerchantExpandVariantProductIds('14'), [14]);
    assert.deepEqual(resolveMerchantExpandVariantProductIds('validated'), [14, 22, 24, 33]);
    assert.deepEqual(resolveMerchantExpandVariantProductIds('validated'), [...MERCHANT_VALIDATED_VARIANT_PRODUCT_IDS]);

    for (const rawValue of [
        undefined,
        null,
        '',
        ' ',
        ' 14 ',
        ' validated ',
        'true',
        'all',
        '*',
        '6',
        '8',
        '12',
        '13',
        '31',
        '32',
        '14,22,24,33',
        '15',
        '19',
        '014',
    ]) {
        assert.equal(resolveMerchantExpandVariantProductIds(rawValue), undefined);
    }
});

test('expands color variants including plural tipo="cores" (ID 12) and preserves parent pattern', () => {
    const cap12 = createBaseProduct({
        id: 12,
        nome: 'Boné Snapback Gringa Style - Bordado 3D em Alto Relevo',
        slug: 'bone-snapback-gringa-style-bordado-3d-em-alto-relevo',
        merchant_title: 'Boné Snapback Gringa Style em Sarja com Bordado 3D',
        preco: 100,
        item_group_id: 'gs-12',
        color: 'colorido',
        size: 'P, M, G',
        pattern: 'Bordado 3D',
        gender: 'unisex',
        age_group: 'adult',
        variants: { tipo: 'cores', opcoes: ['Preto', 'Branco', 'Cinza', 'Azul'] },
    });

    const feed = buildGoogleMerchantFeedXml([cap12], {
        siteUrl: SITE_URL,
        now: FIXED_NOW,
        expandVariantProductIds: [12],
    });

    assert.equal(feed.itemCount, 4);
    assert.doesNotMatch(feed.xml, /<g:id>12<\/g:id>/);

    for (const [slug, color] of [
        ['preto', 'Preto'],
        ['branco', 'Branco'],
        ['cinza', 'Cinza'],
        ['azul', 'Azul'],
    ]) {
        const block = feed.xml.match(new RegExp(`<item>[\\s\\S]*?<g:id>12-${slug}<\\/g:id>[\\s\\S]*?<\\/item>`))?.[0];
        assert.ok(block, `Expected 12-${slug}`);
        assert.match(block, /<g:item_group_id>gs-12<\/g:item_group_id>/);
        assert.match(block, new RegExp(`<g:color>${color}<\\/g:color>`));
        assert.match(block, /<g:pattern>Bordado 3D<\/g:pattern>/);
        assert.match(block, /<g:size>P, M, G<\/g:size>/);
        assert.match(
            block,
            new RegExp(`<g:link>https://gringastylebr\\.com\\.br/produto/bone-snapback-gringa-style-bordado-3d-em-alto-relevo\\?variante=${slug}<\\/g:link>`)
        );
    }
});

test('explicitly maps ID 13 (Modelo e Tamanho) into 28 unique (pattern, size) offers without keeping "P, M G"', () => {
    const models = ['Magenta', 'True Color', 'Ice Blue', 'Luck Michigan'];
    const sizes = ['P', 'M', 'G', 'GG', 'XG', 'XGG', 'EXG'];
    const options = models.flatMap((m) => sizes.map((s) => `${m} - ${s}`));

    const product13 = createBaseProduct({
        id: 13,
        nome: 'Camiseta Gringa Style & Oudopanda - Premium Edição Soldador',
        slug: 'camiseta-gringa-style-oudopanda-premium-edicao-soldador',
        merchant_title: 'Camiseta Gringa Style & Oudopanda em Algodão Penteado',
        preco: 85,
        item_group_id: 'gs-13',
        color: 'colorido',
        size: 'P, M G',
        pattern: 'oudopanda',
        gender: 'unisex',
        age_group: 'adult',
        variants: { tipo: 'Modelo e Tamanho', opcoes: options },
    });

    const feed = buildGoogleMerchantFeedXml([product13], {
        siteUrl: SITE_URL,
        now: FIXED_NOW,
        expandVariantProductIds: [13],
    });

    assert.equal(feed.itemCount, 28);
    assert.doesNotMatch(feed.xml, /<g:id>13<\/g:id>/);
    assert.doesNotMatch(feed.xml, /<g:size>P, M G<\/g:size>/);

    const blocks = [...feed.xml.matchAll(/<item>[\s\S]*?<\/item>/g)].map((m) => m[0]);
    const seenIds = new Set<string>();
    const seenTuples = new Set<string>();

    for (const block of blocks) {
        const id = block.match(/<g:id>([^<]+)<\/g:id>/)?.[1] ?? '';
        const pattern = block.match(/<g:pattern>([^<]+)<\/g:pattern>/)?.[1] ?? '';
        const size = block.match(/<g:size>([^<]+)<\/g:size>/)?.[1] ?? '';
        const link = block.match(/<g:link>([^<]+)<\/g:link>/)?.[1] ?? '';
        const querySlug = new URL(link).searchParams.get('variante');

        assert.ok(id.startsWith('13-'));
        assert.equal(seenIds.has(id), false);
        seenIds.add(id);

        assert.ok(models.includes(pattern), `Unexpected pattern: ${pattern}`);
        assert.ok(sizes.includes(size), `Unexpected size: ${size}`);
        const tuple = `${pattern}|${size}`;
        assert.equal(seenTuples.has(tuple), false);
        seenTuples.add(tuple);

        assert.equal(resolveVariantOptionFromQuery(options, querySlug), `${pattern} - ${size}`);
    }

    assert.ok(seenIds.has('13-magenta-p'));
    assert.ok(seenIds.has('13-luck-michigan-exg'));
});

test('maps ID 32 (Modelo / Tema) uniformly via variant_option Tema without partial color/pattern, and keeps pattern on ID 33', () => {
    const product32Options = [
        'Dragon Ball (Laranja)',
        'Coringa (Roxo)',
        'Serpente (Verde).',
        'One Piece (Pirata)',
        'Portal Dimensional',
        'Rick and Morty (Consumível)',
        'Pokébola',
        'Tubulação Industrial (Verde/Azul)',
    ];
    const product32 = createBaseProduct({
        id: 32,
        nome: 'Cabo de Tocha TIG Personalizado - Alta Resistência & Ergonomia',
        slug: 'cabo-de-tocha-tig-personalizado-alta-resistencia-ergonomia',
        merchant_title: 'Cabo Personalizado para Tocha de Soldagem TIG Gringa Style',
        preco: 120,
        item_group_id: 'gs-32',
        color: null,
        size: null,
        pattern: null,
        variants: { tipo: 'Modelo / Tema', opcoes: product32Options },
    });

    const product33Options = [
        'Vermelha (Mandala)',
        'Azul (Abstrato)',
        'Preta (Caveiras Mexicanas)',
    ];
    const product33 = createBaseProduct({
        id: 33,
        nome: 'Máscara de Caldeira Gringa Style - Especial para Parede de Caldeiraria',
        slug: 'mascara-de-caldeira-gringa-style-especial-para-parede-de-caldeiraria',
        merchant_title: 'Máscara de Solda Compacta Gringa Style para Caldeiraria',
        preco: 500,
        preco_promocional: 450,
        item_group_id: 'gs-33',
        color: null,
        size: null,
        pattern: null,
        variants: { tipo: 'Cor / Estampa', opcoes: product33Options },
    });

    const feed = buildGoogleMerchantFeedXml([product32, product33], {
        siteUrl: SITE_URL,
        now: FIXED_NOW,
        expandVariantProductIds: [32, 33],
    });

    assert.equal(feed.itemCount, 11);
    const blocks = [...feed.xml.matchAll(/<item>[\s\S]*?<\/item>/g)].map((m) => m[0]);

    const expectedProduct32Themes: Array<[string, string]> = [
        ['dragon-ball-laranja', 'Dragon Ball (Laranja)'],
        ['coringa-roxo', 'Coringa (Roxo)'],
        ['serpente-verde', 'Serpente (Verde)'],
        ['one-piece-pirata', 'One Piece (Pirata)'],
        ['portal-dimensional', 'Portal Dimensional'],
        ['rick-and-morty-consumivel', 'Rick and Morty (Consumível)'],
        ['pokebola', 'Pokébola'],
        ['tubulacao-industrial-verde-azul', 'Tubulação Industrial (Verde/Azul)'],
    ];

    for (const [slug, expectedThemeValue] of expectedProduct32Themes) {
        const b = blocks.find((item) => item.includes(`<g:id>32-${slug}</g:id>`));
        assert.ok(b, `Expected 32-${slug}`);
        assert.match(
            b,
            /<g:item_group_title>Cabo Personalizado para Tocha de Soldagem TIG Gringa Style<\/g:item_group_title>/
        );
        assert.match(b, /<g:variant_option>\s*<g:name>Tema<\/g:name>\s*<g:value>[^<]+<\/g:value>\s*<\/g:variant_option>/);
        assert.ok(b.includes(`<g:value>${expectedThemeValue}</g:value>`), `Expected Tema=${expectedThemeValue}`);
        assert.doesNotMatch(b, /<g:color>/);
        assert.doesNotMatch(b, /<g:pattern>/);
    }

    const block32Serpente = blocks.find((b) => b.includes('<g:id>32-serpente-verde</g:id>'));
    assert.ok(block32Serpente);
    assert.match(block32Serpente, /<g:title>Cabo Personalizado para Tocha de Soldagem TIG Gringa Style - Serpente \(Verde\)<\/g:title>/);
    assert.equal(resolveVariantOptionFromQuery(product32Options, 'serpente-verde'), 'Serpente (Verde).');

    for (const [slug, color, pattern] of [
        ['vermelha-mandala', 'Vermelha', 'Mandala'],
        ['azul-abstrato', 'Azul', 'Abstrato'],
        ['preta-caveiras-mexicanas', 'Preta', 'Caveiras Mexicanas'],
    ]) {
        const b = blocks.find((item) => item.includes(`<g:id>33-${slug}</g:id>`));
        assert.ok(b, `Expected 33-${slug}`);
        assert.match(b, new RegExp(`<g:color>${color}<\\/g:color>`));
        assert.match(b, new RegExp(`<g:pattern>${pattern}<\\/g:pattern>`));
        assert.doesNotMatch(b, /\(\(/);
    }
});

test('visual variant photo helpers deduplicate model keys, resolve mapped URLs without gallery fallback, and sanitize removed URLs', () => {
    assert.deepEqual(
        getUniqueVisualVariantKeys({ tipo: 'Tamanho', opcoes: ['P', 'M', 'G'] }),
        []
    );
    assert.equal(extractVariantVisualKey('Modelo e Tamanho', 'Luck Michigan - EXG'), 'Luck Michigan');

    const modelOptions = [
        'Magenta - P',
        'Magenta - M',
        'True Color - P',
        'Ice Blue - P',
        'Luck Michigan - EXG',
    ];
    assert.deepEqual(
        getUniqueVisualVariantKeys({ tipo: 'Modelo e Tamanho', opcoes: modelOptions }),
        ['Magenta', 'True Color', 'Ice Blue', 'Luck Michigan']
    );

    const mappedVariants = {
        tipo: 'Modelo e Tamanho',
        opcoes: modelOptions,
        imagens: {
            Magenta: 'https://cdn.example.com/magenta.webp',
        },
    };
    assert.equal(resolveVariantImageUrl(mappedVariants, 'Magenta - P'), 'https://cdn.example.com/magenta.webp');
    assert.equal(resolveVariantImageUrl(mappedVariants, 'Magenta - M'), 'https://cdn.example.com/magenta.webp');
    assert.equal(resolveVariantImageUrl(mappedVariants, 'Ice Blue - P'), null);
    assert.equal(resolveVariantImageUrl({ tipo: 'Cor', opcoes: ['Preto', 'Branco'] }, 'Preto'), null);

    const sanitized = sanitizeVariantImageMap(
        { tipo: 'Modelo e Tamanho', opcoes: modelOptions },
        {
            'Magenta - P': 'https://cdn.example.com/magenta.webp',
            'Ice Blue': 'https://cdn.example.com/removed.webp',
            Inexistente: 'https://cdn.example.com/magenta.webp',
        },
        ['https://cdn.example.com/magenta.webp']
    );
    assert.deepEqual(sanitized, { Magenta: 'https://cdn.example.com/magenta.webp' });
});

test('XML feed uses mapped variant image as g:image_link and keeps parent image for unmapped options', () => {
    const heroImg = 'https://cdn.example.com/hero.webp';
    const magentaImg = 'https://cdn.example.com/magenta.webp';
    const galleryExtra = 'https://cdn.example.com/extra.webp';

    const product13 = createBaseProduct({
        id: 13,
        nome: 'Camiseta Gringa Style & Oudopanda - Premium Edição Soldador',
        slug: 'camiseta-gringa-style-oudopanda-premium-edicao-soldador',
        preco: 85,
        item_group_id: 'gs-13',
        imagens: [heroImg, magentaImg, galleryExtra],
        variants: {
            tipo: 'Modelo e Tamanho',
            opcoes: ['Magenta - P', 'Magenta - M', 'Ice Blue - P'],
            imagens: {
                Magenta: magentaImg,
            },
        } as MerchantProductInput['variants'],
    });

    const feed = buildGoogleMerchantFeedXml([product13], {
        siteUrl: SITE_URL,
        now: FIXED_NOW,
        expandVariantProductIds: [13],
    });

    const blocks = [...feed.xml.matchAll(/<item>[\s\S]*?<\/item>/g)].map((m) => m[0]);
    for (const mappedId of ['13-magenta-p', '13-magenta-m']) {
        const block = blocks.find((b) => b.includes(`<g:id>${mappedId}</g:id>`));
        assert.ok(block, `Expected ${mappedId}`);
        assert.match(block, /<g:image_link>https:\/\/cdn\.example\.com\/magenta\.webp<\/g:image_link>/);
        assert.match(block, /<g:additional_image_link>https:\/\/cdn\.example\.com\/hero\.webp<\/g:additional_image_link>/);
        assert.match(block, /<g:additional_image_link>https:\/\/cdn\.example\.com\/extra\.webp<\/g:additional_image_link>/);
        assert.doesNotMatch(block, /<g:additional_image_link>https:\/\/cdn\.example\.com\/magenta\.webp<\/g:additional_image_link>/);
    }

    const unmappedBlock = blocks.find((b) => b.includes('<g:id>13-ice-blue-p</g:id>'));
    assert.ok(unmappedBlock);
    assert.match(unmappedBlock, /<g:image_link>https:\/\/cdn\.example\.com\/hero\.webp<\/g:image_link>/);
});

test('Product #33 under "validated" uses confirmed Fotos 1/2/3 with zero additional_image_link and excludes promo photo #13', () => {
    const foto1 = PRODUCT_33_CONFIRMED_VARIANT_IMAGES['Vermelha (Mandala)'];
    const foto2 = PRODUCT_33_CONFIRMED_VARIANT_IMAGES['Azul (Abstrato)'];
    const foto3 = PRODUCT_33_CONFIRMED_VARIANT_IMAGES['Preta (Caveiras Mexicanas)'];
    const promoFoto13 = 'https://pub-564d2f4b7a4d46f0a354513cc782519c.r2.dev/1793454628937-IMG_3128.webp';

    const product33 = createBaseProduct({
        id: 33,
        nome: 'Máscara de Caldeira Gringa Style - Especial para Parede de Caldeiraria',
        slug: 'mascara-de-caldeira-gringa-style-especial-para-parede-de-caldeiraria',
        merchant_title: 'Máscara de Solda Compacta Gringa Style para Caldeiraria',
        preco: 500,
        preco_promocional: 450,
        item_group_id: 'gs-33',
        imagens: [foto1, foto2, foto3, promoFoto13],
        media_urls: [foto1, foto2, foto3, promoFoto13],
        variants: {
            tipo: 'Cor / Estampa',
            opcoes: ['Vermelha (Mandala)', 'Azul (Abstrato)', 'Preta (Caveiras Mexicanas)'],
        },
    });

    const feed = buildGoogleMerchantFeedXml([product33], {
        siteUrl: SITE_URL,
        now: FIXED_NOW,
        expandVariantProductIds: resolveMerchantExpandVariantProductIds('validated'),
    });

    assert.equal(feed.itemCount, 3);
    assert.doesNotMatch(feed.xml, /<g:id>33<\/g:id>/);
    assert.doesNotMatch(feed.xml, /<g:additional_image_link>/);
    assert.doesNotMatch(feed.xml, /1793454628937-IMG_3128\.webp/);

    const blocks = [...feed.xml.matchAll(/<item>[\s\S]*?<\/item>/g)].map((m) => m[0]);
    for (const [id, expectedImg, otherImgs] of [
        ['33-vermelha-mandala', foto1, [foto2, foto3]],
        ['33-azul-abstrato', foto2, [foto1, foto3]],
        ['33-preta-caveiras-mexicanas', foto3, [foto1, foto2]],
    ] as const) {
        const block = blocks.find((b) => b.includes(`<g:id>${id}</g:id>`));
        assert.ok(block, `Expected ${id}`);
        assert.ok(block.includes(`<g:image_link>${expectedImg}</g:image_link>`), `Expected image_link for ${id}`);
        for (const otherImg of otherImgs) {
            assert.equal(block.includes(otherImg), false, `Offer ${id} must not include ${otherImg}`);
        }
    }
});

test('generic variant image mapping excludes other variants mapped photos from additional_image_link while keeping neutral gallery photos', () => {
    const neutralImg = 'https://cdn.example.com/neutral-detail.webp';
    const redImg = 'https://cdn.example.com/red.webp';
    const blueImg = 'https://cdn.example.com/blue.webp';

    const product = createBaseProduct({
        id: 6,
        nome: 'Camisa Teste',
        slug: 'camisa-teste',
        item_group_id: 'gs-6',
        imagens: [redImg, blueImg, neutralImg],
        variants: {
            tipo: 'Cor',
            opcoes: ['Vermelha', 'Azul'],
            imagens: {
                Vermelha: redImg,
                Azul: blueImg,
            },
        } as MerchantProductInput['variants'],
    });

    const feed = buildGoogleMerchantFeedXml([product], {
        siteUrl: SITE_URL,
        now: FIXED_NOW,
        expandVariantProductIds: [6],
    });

    const blocks = [...feed.xml.matchAll(/<item>[\s\S]*?<\/item>/g)].map((m) => m[0]);
    const redBlock = blocks.find((b) => b.includes('<g:id>6-vermelha</g:id>'));
    assert.ok(redBlock);
    assert.ok(redBlock.includes(`<g:image_link>${redImg}</g:image_link>`));
    assert.ok(redBlock.includes(`<g:additional_image_link>${neutralImg}</g:additional_image_link>`));
    assert.equal(redBlock.includes(blueImg), false);
});

test('does not expand products outside [14, 22, 24, 33] when mode is "validated"', () => {
    const unexpanded = [
        createBaseProduct({
            id: 6,
            item_group_id: 'gs-6',
            variants: { tipo: 'Cor', opcoes: ['vermelha', 'Azul', 'Branca'] },
        }),
        createBaseProduct({
            id: 13,
            item_group_id: 'gs-13',
            variants: { tipo: 'Modelo e Tamanho', opcoes: ['Magenta - P', 'Magenta - M'] },
        }),
        createBaseProduct({
            id: 32,
            item_group_id: 'gs-32',
            variants: { tipo: 'Modelo / Tema', opcoes: ['Dragon Ball (Laranja)', 'Pokébola'] },
        }),
        createBaseProduct({
            id: 99,
            item_group_id: 'gs-99',
            variants: { tipo: 'Cor', opcoes: ['Preto', 'Branco'] },
        }),
    ];

    const feed = buildGoogleMerchantFeedXml(unexpanded, {
        siteUrl: SITE_URL,
        now: FIXED_NOW,
        expandVariantProductIds: resolveMerchantExpandVariantProductIds('validated'),
    });

    assert.equal(feed.itemCount, 4);
    assert.match(feed.xml, /<g:id>6<\/g:id>/);
    assert.match(feed.xml, /<g:id>13<\/g:id>/);
    assert.match(feed.xml, /<g:id>32<\/g:id>/);
    assert.match(feed.xml, /<g:id>99<\/g:id>/);
    assert.doesNotMatch(feed.xml, /<g:id>6-vermelha<\/g:id>/);
    assert.doesNotMatch(feed.xml, /<g:id>13-magenta-p<\/g:id>/);
    assert.doesNotMatch(feed.xml, /<g:id>32-pokebola<\/g:id>/);
    assert.doesNotMatch(feed.xml, /<g:id>99-preto<\/g:id>/);
});

test('merchant_image_url priority, video filtering and dead legacy Supabase URL rejection', () => {
    const deadLegacyUrl = 'https://tsilaaurmpahookyanbe.supabase.co/storage/v1/object/public/produtos/antiga.jpg';
    const videoUrl = 'https://cdn.example.com/demonstracao.mp4?v=1';
    const validMerchantImg = 'https://cdn.example.com/merchant-hero.webp';
    const validGalleryImg = 'https://cdn.example.com/gallery-1.webp';

    assert.equal(formatMerchantImageUrl(deadLegacyUrl, SITE_URL), null);
    assert.equal(formatMerchantImageUrl(videoUrl, SITE_URL), null);
    assert.equal(formatMerchantImageUrl('https://cdn.example.com/clip.webm', SITE_URL), null);

    const product = createBaseProduct({
        merchant_image_url: validMerchantImg,
        media_urls: [videoUrl, deadLegacyUrl, validGalleryImg],
        imagens: [validMerchantImg, 'https://cdn.example.com/gallery-2.webp'],
    });

    const images = resolveMerchantImages(product, SITE_URL);
    assert.equal(images.merchantImageInvalid, false);
    assert.equal(images.imageLink, validMerchantImg);
    assert.deepEqual(images.additionalImageLinks, [
        validGalleryImg,
        'https://cdn.example.com/gallery-2.webp',
    ]);

    const xml = buildGoogleMerchantItemXml(product, { siteUrl: SITE_URL, now: FIXED_NOW });
    assert.ok(xml);
    assert.match(xml, new RegExp(`<g:image_link>${validMerchantImg}</g:image_link>`));
    assert.doesNotMatch(xml, /tsilaaurmpahookyanbe\.supabase\.co/);
    assert.doesNotMatch(xml, /\.mp4/);

    const invalidMerchantImageProduct = createBaseProduct({
        merchant_image_url: deadLegacyUrl,
        imagens: [validGalleryImg],
    });
    const diagInvalid = validateMerchantProduct(invalidMerchantImageProduct, {
        siteUrl: SITE_URL,
        now: FIXED_NOW,
    });
    assert.equal(diagInvalid.resolved.merchantImageInvalid, true);
    assert.ok(diagInvalid.errors.some((issue) => issue.code === 'INVALID_MERCHANT_IMAGE_URL'));
    assert.equal(buildGoogleMerchantItemXml(invalidMerchantImageProduct, { siteUrl: SITE_URL, now: FIXED_NOW }), null);
});

test('Schema.org mappers map availability and condition values accurately', () => {
    assert.equal(mapAvailabilityToSchemaOrg('in_stock'), 'https://schema.org/InStock');
    assert.equal(mapAvailabilityToSchemaOrg('out_of_stock'), 'https://schema.org/OutOfStock');
    assert.equal(mapAvailabilityToSchemaOrg('preorder'), 'https://schema.org/PreOrder');
    assert.equal(mapAvailabilityToSchemaOrg('backorder'), 'https://schema.org/BackOrder');

    assert.equal(mapConditionToSchemaOrg('new'), 'https://schema.org/NewCondition');
    assert.equal(mapConditionToSchemaOrg('refurbished'), 'https://schema.org/RefurbishedCondition');
    assert.equal(mapConditionToSchemaOrg('used'), 'https://schema.org/UsedCondition');
});
