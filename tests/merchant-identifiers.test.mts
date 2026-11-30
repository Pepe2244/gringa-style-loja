import assert from 'node:assert/strict';
import test from 'node:test';
import {
    isValidGtin,
    resolveMerchantIdentifiers,
    validateMerchantProduct,
    type MerchantProductInput,
} from '../lib/merchant.ts';
import { buildGoogleMerchantItemXml } from '../lib/merchant-xml.ts';

const FIXED_NOW = Date.parse('2026-11-15T12:00:00Z');

function createBaseProduct(overrides: Partial<MerchantProductInput> = {}): MerchantProductInput {
    return {
        id: 35,
        nome: 'Máscara de Solda Profissional Gringa Style',
        descricao: 'Máscara de solda automática profissional com alta resistência e conforto.',
        preco: 499.9,
        categoria_id: 1,
        categoriaNome: 'Máscaras de Solda',
        em_estoque: true,
        imagens: ['https://cdn.example.com/mascara-35.webp'],
        weight: 0.7,
        merchant_enabled: true,
        ...overrides,
    };
}

test('isValidGtin validates GTIN-8, GTIN-12, GTIN-13 and GTIN-14 with GS1 Mod-10 check digit', () => {
    // Valid GTINs
    assert.equal(isValidGtin('96385074'), true); // GTIN-8
    assert.equal(isValidGtin('036000291452'), true); // GTIN-12
    assert.equal(isValidGtin('7891000315507'), true); // EAN-13
    assert.equal(isValidGtin('10012345678902'), true); // GTIN-14
    assert.equal(isValidGtin('  7891000315507  '), true); // trimmed whitespace

    // Wrong check digit
    assert.equal(isValidGtin('7891000315508'), false);
    assert.equal(isValidGtin('96385075'), false);
    assert.equal(isValidGtin('036000291453'), false);
    assert.equal(isValidGtin('10012345678903'), false);

    // Non-digits
    assert.equal(isValidGtin('789100031550A'), false);
    assert.equal(isValidGtin('789-1000-315507'), false);
    assert.equal(isValidGtin('abcdefgh'), false);

    // Wrong lengths (7, 15, empty/nullish)
    assert.equal(isValidGtin('1234567'), false);
    assert.equal(isValidGtin('123456789012345'), false);
    assert.equal(isValidGtin(''), false);
    assert.equal(isValidGtin(null), false);
    assert.equal(isValidGtin(undefined), false);
});

test('self-manufactured item emits brand, mpn and identifier_exists=yes without gtin', () => {
    const product = createBaseProduct({
        brand: 'Gringa Style',
        mpn: 'GS-035',
        identifier_exists: true,
    });

    const diagnostic = validateMerchantProduct(product, { now: FIXED_NOW });
    assert.equal(diagnostic.eligibleForFeed, true);
    assert.equal(diagnostic.errors.length, 0);
    assert.equal(diagnostic.resolved.brand, 'Gringa Style');
    assert.equal(diagnostic.resolved.mpn, 'GS-035');
    assert.equal(diagnostic.resolved.gtin, null);
    assert.equal(diagnostic.resolved.identifierExists, 'yes');

    const xml = buildGoogleMerchantItemXml(product, { now: FIXED_NOW });
    assert.ok(xml);
    assert.match(xml, /<g:brand>Gringa Style<\/g:brand>/);
    assert.match(xml, /<g:mpn>GS-035<\/g:mpn>/);
    assert.match(xml, /<g:identifier_exists>yes<\/g:identifier_exists>/);
    assert.doesNotMatch(xml, /<g:gtin>/);
});

test('third-party resale emits brand, gtin, mpn and identifier_exists=yes', () => {
    const product = createBaseProduct({
        id: 40,
        nome: 'Bota de Segurança Detroit Pro Bracol',
        brand: 'Bracol',
        gtin: '7891000315507',
        mpn: '4045B',
        gender: 'unisex',
        age_group: 'adult',
        color: 'Preto',
        size: '41',
    });

    const diagnostic = validateMerchantProduct(product, { now: FIXED_NOW });
    assert.equal(diagnostic.eligibleForFeed, true);
    assert.equal(diagnostic.errors.length, 0);
    assert.equal(diagnostic.resolved.brand, 'Bracol');
    assert.equal(diagnostic.resolved.gtin, '7891000315507');
    assert.equal(diagnostic.resolved.mpn, '4045B');
    assert.equal(diagnostic.resolved.identifierExists, 'yes');

    const xml = buildGoogleMerchantItemXml(product, { now: FIXED_NOW });
    assert.ok(xml);
    assert.match(xml, /<g:brand>Bracol<\/g:brand>/);
    assert.match(xml, /<g:gtin>7891000315507<\/g:gtin>/);
    assert.match(xml, /<g:mpn>4045B<\/g:mpn>/);
    assert.match(xml, /<g:identifier_exists>yes<\/g:identifier_exists>/);
});

test('unverified legacy product without brand, gtin, mpn or identifier_exists resolves null, omits tag and flags UNVERIFIED_IDENTIFIERS', () => {
    const product = createBaseProduct({
        brand: null,
        marca: null,
        gtin: null,
        gtin13: null,
        codigo_barras: null,
        mpn: null,
        identifier_exists: null,
    });

    const resolvedIds = resolveMerchantIdentifiers(product);
    assert.equal(resolvedIds.brand, null);
    assert.equal(resolvedIds.gtin, null);
    assert.equal(resolvedIds.mpn, null);
    assert.equal(resolvedIds.identifierExists, null);
    assert.equal(resolvedIds.inconsistentIdentifiers, false);

    const diagnostic = validateMerchantProduct(product, { now: FIXED_NOW });
    assert.equal(diagnostic.eligibleForFeed, true);
    assert.equal(diagnostic.errors.length, 0);
    assert.ok(diagnostic.warnings.some((issue) => issue.code === 'MISSING_BRAND'));
    assert.ok(diagnostic.warnings.some((issue) => issue.code === 'UNVERIFIED_IDENTIFIERS'));

    const xml = buildGoogleMerchantItemXml(product, { now: FIXED_NOW });
    assert.ok(xml);
    assert.doesNotMatch(xml, /<g:identifier_exists>/);
    assert.doesNotMatch(xml, /<g:brand>/);
    assert.doesNotMatch(xml, /<g:gtin>/);
    assert.doesNotMatch(xml, /<g:mpn>/);
});

test('explicit identifier_exists=false emits <g:identifier_exists>no</g:identifier_exists> without UNVERIFIED_IDENTIFIERS warning', () => {
    const product = createBaseProduct({
        brand: 'Gringa Style',
        gtin: null,
        mpn: null,
        identifier_exists: false,
        shipping_label: 'gringa_padrao',
    });

    const resolvedIds = resolveMerchantIdentifiers(product);
    assert.equal(resolvedIds.identifierExists, 'no');
    assert.equal(resolvedIds.inconsistentIdentifiers, false);

    const diagnostic = validateMerchantProduct(product, { now: FIXED_NOW });
    assert.equal(diagnostic.eligibleForFeed, true);
    assert.equal(diagnostic.errors.length, 0);
    assert.equal(
        diagnostic.warnings.some((issue) => issue.code === 'UNVERIFIED_IDENTIFIERS'),
        false
    );

    const xml = buildGoogleMerchantItemXml(product, { now: FIXED_NOW });
    assert.ok(xml);
    assert.match(xml, /<g:identifier_exists>no<\/g:identifier_exists>/);
    assert.doesNotMatch(xml, /<g:gtin>/);
    assert.doesNotMatch(xml, /<g:mpn>/);
});

test('conflict with identifier_exists=false alongside gtin or mpn triggers INCONSISTENT_IDENTIFIERS and returns null XML', () => {
    const conflictWithGtin = createBaseProduct({
        identifier_exists: false,
        gtin: '7891000315507',
    });

    const diagGtin = validateMerchantProduct(conflictWithGtin, { now: FIXED_NOW });
    assert.equal(diagGtin.status, 'error');
    assert.equal(diagGtin.eligibleForFeed, false);
    assert.ok(diagGtin.errors.some((issue) => issue.code === 'INCONSISTENT_IDENTIFIERS'));
    assert.equal(buildGoogleMerchantItemXml(conflictWithGtin, { now: FIXED_NOW }), null);

    const conflictWithMpn = createBaseProduct({
        brand: 'Gringa Style',
        mpn: 'GS-035',
        identifier_exists: false,
    });

    const diagMpn = validateMerchantProduct(conflictWithMpn, { now: FIXED_NOW });
    assert.equal(diagMpn.status, 'error');
    assert.equal(diagMpn.eligibleForFeed, false);
    assert.ok(diagMpn.errors.some((issue) => issue.code === 'INCONSISTENT_IDENTIFIERS'));
    assert.equal(buildGoogleMerchantItemXml(conflictWithMpn, { now: FIXED_NOW }), null);
});

test('identifier_exists=true without valid gtin or brand+mpn and invalid GTIN format report errors and exclude XML', () => {
    const missingIds = createBaseProduct({
        brand: 'Gringa Style',
        mpn: null,
        gtin: null,
        identifier_exists: true,
    });

    const diagMissing = validateMerchantProduct(missingIds, { now: FIXED_NOW });
    assert.ok(diagMissing.errors.some((issue) => issue.code === 'INCONSISTENT_IDENTIFIERS'));
    assert.equal(buildGoogleMerchantItemXml(missingIds, { now: FIXED_NOW }), null);

    const badGtinProduct = createBaseProduct({
        brand: 'Bracol',
        gtin: '7891000315508',
    });

    const diagBadGtin = validateMerchantProduct(badGtinProduct, { now: FIXED_NOW });
    assert.ok(diagBadGtin.errors.some((issue) => issue.code === 'INVALID_GTIN'));
    assert.equal(buildGoogleMerchantItemXml(badGtinProduct, { now: FIXED_NOW }), null);
});
