import assert from 'node:assert/strict';
import test from 'node:test';
import {
    validateMerchantCatalog,
    validateMerchantProduct,
    type MerchantProductInput,
} from '../lib/merchant.ts';

const FIXED_NOW = Date.parse('2026-11-15T12:00:00Z');

function createHealthyProduct(overrides: Partial<MerchantProductInput> = {}): MerchantProductInput {
    return {
        id: 1,
        nome: 'Óculos de Segurança Steelflex Neon',
        descricao: 'Óculos de proteção ocular com lente antirrisco e design esportivo.',
        preco: 89.9,
        categoria_id: 3,
        categoriaNome: 'Óculos de Proteção',
        em_estoque: true,
        imagens: ['https://cdn.example.com/oculos-1.webp'],
        brand: 'Steelflex',
        mpn: 'SF-NEON-01',
        shipping_label: 'gringa_padrao',
        weight: 0.25,
        shipping_length: 18,
        shipping_width: 12,
        shipping_height: 8,
        merchant_enabled: true,
        ...overrides,
    };
}

test('DUPLICATE_ID detection across catalog flags subsequent duplicate IDs as error', () => {
    const first = createHealthyProduct({ id: 50 });
    const duplicate = createHealthyProduct({
        id: 50,
        nome: 'Óculos de Segurança Steelflex Fumê',
    });

    const catalog = validateMerchantCatalog([first, duplicate], { now: FIXED_NOW });

    assert.equal(catalog.totalProducts, 2);
    assert.equal(catalog.items[0].status, 'valid');
    assert.equal(catalog.items[0].eligibleForFeed, true);
    assert.equal(catalog.items[1].status, 'error');
    assert.equal(catalog.items[1].eligibleForFeed, false);
    assert.ok(catalog.items[1].errors.some((issue) => issue.code === 'DUPLICATE_ID'));
    assert.equal(catalog.issueCounts.DUPLICATE_ID, 1);
});

test('quality and completeness warnings are detected accurately', () => {
    // TITLE_TOO_LONG (> 150 chars) & TITLE_PROMOTIONAL_OR_CAPS
    const longTitle = `${'Máscara de Solda Profissional Gringa Style '.repeat(4)}Extra`;
    assert.ok(longTitle.length > 150);
    const diagLongTitle = validateMerchantProduct(
        createHealthyProduct({
            merchant_title: longTitle,
        }),
        { now: FIXED_NOW }
    );
    assert.ok(diagLongTitle.warnings.some((issue) => issue.code === 'TITLE_TOO_LONG'));

    const diagPromoTitle = validateMerchantProduct(
        createHealthyProduct({
            merchant_title: 'Óculos de Proteção PROMOÇÃO Frete Grátis!!!',
        }),
        { now: FIXED_NOW }
    );
    assert.ok(diagPromoTitle.warnings.some((issue) => issue.code === 'TITLE_PROMOTIONAL_OR_CAPS'));

    const diagCapsTitle = validateMerchantProduct(
        createHealthyProduct({
            merchant_title: 'OCULOS DE PROTECAO INDUSTRIAL',
        }),
        { now: FIXED_NOW }
    );
    assert.ok(diagCapsTitle.warnings.some((issue) => issue.code === 'TITLE_PROMOTIONAL_OR_CAPS'));

    // INCOMPLETE_DESCRIPTION (< 30 chars)
    const diagShortDesc = validateMerchantProduct(
        createHealthyProduct({
            nome: 'Lente TIG',
            descricao: 'Curta',
            merchant_description: null,
        }),
        { now: FIXED_NOW }
    );
    assert.ok(diagShortDesc.warnings.some((issue) => issue.code === 'INCOMPLETE_DESCRIPTION'));

    // INCOMPLETE_APPAREL_ATTRIBUTES (Apparel category missing gender/age_group/color/size)
    const apparelMissing = createHealthyProduct({
        id: 60,
        nome: 'Camisa de Soldador Gringa Style',
        categoriaNome: 'Vestuário',
        gender: null,
        age_group: null,
        color: null,
        size: null,
    });
    const diagApparelMissing = validateMerchantProduct(apparelMissing, { now: FIXED_NOW });
    assert.ok(diagApparelMissing.warnings.some((issue) => issue.code === 'INCOMPLETE_APPAREL_ATTRIBUTES'));

    const apparelComplete = createHealthyProduct({
        id: 61,
        nome: 'Camisa de Soldador Gringa Style',
        categoriaNome: 'Vestuário',
        gender: 'unisex',
        age_group: 'adult',
        color: 'Preto',
        size: 'G',
    });
    const diagApparelComplete = validateMerchantProduct(apparelComplete, { now: FIXED_NOW });
    assert.equal(
        diagApparelComplete.warnings.some((issue) => issue.code === 'INCOMPLETE_APPAREL_ATTRIBUTES'),
        false
    );

    // MISSING_BRAND, MISSING_CATEGORY, INCOMPLETE_VARIANTS, MISSING_WEIGHT, MISSING_DIMENSIONS, MISSING_SHIPPING_LABEL, UNVERIFIED_IDENTIFIERS
    const multiWarningProduct = createHealthyProduct({
        id: 70,
        brand: null,
        marca: null,
        mpn: null,
        gtin: null,
        identifier_exists: null,
        categoria_id: null,
        categoriaNome: null,
        categorias: null,
        google_product_category: null,
        product_type: null,
        variants: { tipo: 'Tamanho', opcoes: ['M', 'G'] },
        item_group_id: null,
        shipping_label: null,
        weight: null,
        shipping_length: null,
        shipping_width: null,
        shipping_height: null,
    });
    const diagMulti = validateMerchantProduct(multiWarningProduct, { now: FIXED_NOW });
    const warningCodes = new Set(diagMulti.warnings.map((issue) => issue.code));
    assert.ok(warningCodes.has('MISSING_BRAND'));
    assert.ok(warningCodes.has('MISSING_CATEGORY'));
    assert.ok(warningCodes.has('INCOMPLETE_VARIANTS'));
    assert.ok(warningCodes.has('MISSING_WEIGHT'));
    assert.ok(warningCodes.has('MISSING_DIMENSIONS'));
    assert.ok(warningCodes.has('MISSING_SHIPPING_LABEL'));
    assert.ok(warningCodes.has('UNVERIFIED_IDENTIFIERS'));

    // Partial dimensions (missing height) also flags MISSING_DIMENSIONS
    const partialDimensionsProduct = createHealthyProduct({
        id: 71,
        shipping_height: null,
    });
    const diagPartialDims = validateMerchantProduct(partialDimensionsProduct, { now: FIXED_NOW });
    assert.equal(diagPartialDims.status, 'warning');
    assert.ok(diagPartialDims.warnings.some((issue) => issue.code === 'MISSING_DIMENSIONS'));
});

test('MerchantCatalogDiagnostic returns exact summary counts across valid, warning, error and disabled items', () => {
    const validItem = createHealthyProduct({ id: 1 });
    const warningItem = createHealthyProduct({
        id: 2,
        brand: null,
        weight: null,
        shipping_length: null,
        shipping_width: null,
        shipping_height: null,
        shipping_label: null,
    });
    const errorItem = createHealthyProduct({ id: 3, imagens: [], media_urls: [] });
    const disabledItem = createHealthyProduct({ id: 4, merchant_enabled: false });
    const duplicateErrorItem = createHealthyProduct({ id: 1 });

    const catalog = validateMerchantCatalog(
        [validItem, warningItem, errorItem, disabledItem, duplicateErrorItem],
        { now: FIXED_NOW }
    );

    assert.equal(catalog.generatedAt, new Date(FIXED_NOW).toISOString());
    assert.equal(catalog.totalProducts, 5);
    assert.equal(catalog.validCount, 1);
    assert.equal(catalog.warningCount, 1);
    assert.equal(catalog.errorCount, 2);
    assert.equal(catalog.disabledCount, 1);
    assert.equal(catalog.eligibleCount, 2); // validItem + warningItem

    assert.equal(catalog.issueCounts.MISSING_BRAND, 1);
    assert.equal(catalog.issueCounts.MISSING_WEIGHT, 1);
    assert.equal(catalog.issueCounts.MISSING_DIMENSIONS, 1);
    assert.equal(catalog.issueCounts.MISSING_SHIPPING_LABEL, 1);
    assert.equal(catalog.issueCounts.UNVERIFIED_IDENTIFIERS, 1);
    assert.equal(catalog.issueCounts.MISSING_MAIN_IMAGE, 1);
    assert.equal(catalog.issueCounts.MERCHANT_DISABLED, 1);
    assert.equal(catalog.issueCounts.DUPLICATE_ID, 1);
});

test('availability_date diagnostics emit MISSING_BACKORDER_DATE error and EXPIRED_AVAILABILITY_DATE warning', () => {
    const missingBackorderDate = createHealthyProduct({
        id: 80,
        em_estoque: false,
        availability: 'backorder',
        availability_date: null,
    });
    const expiredPreorder = createHealthyProduct({
        id: 81,
        em_estoque: false,
        availability: 'preorder',
        availability_date: '2026-11-01T10:00:00.000Z',
    });
    const expiredBackorder = createHealthyProduct({
        id: 82,
        em_estoque: false,
        availability: 'backorder',
        availability_date: '2026-11-05T10:00:00.000Z',
    });

    const catalog = validateMerchantCatalog(
        [missingBackorderDate, expiredPreorder, expiredBackorder],
        { now: FIXED_NOW }
    );

    assert.equal(catalog.errorCount, 1);
    assert.equal(catalog.warningCount, 2);
    assert.equal(catalog.eligibleCount, 2);
    assert.equal(catalog.issueCounts.MISSING_BACKORDER_DATE, 1);
    assert.equal(catalog.issueCounts.EXPIRED_AVAILABILITY_DATE, 2);

    assert.ok(catalog.items[0].errors.some((issue) => issue.code === 'MISSING_BACKORDER_DATE'));
    assert.ok(catalog.items[1].warnings.some((issue) => issue.code === 'EXPIRED_AVAILABILITY_DATE'));
    assert.ok(catalog.items[2].warnings.some((issue) => issue.code === 'EXPIRED_AVAILABILITY_DATE'));
});
