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
    resolveMerchantPilotExpandProductIds,
} from '../lib/merchant-xml.ts';
import {
    buildVariantProductUrl,
    resolveVariantOptionFromQuery,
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
