import assert from 'node:assert/strict';
import test from 'node:test';
import {
    DEFAULT_QUOTE_CACHE_TTL,
    assessProviderAvailability,
    buildShippingQuoteCacheKey,
    createCorreiosAdapter,
    createMemoryQuoteCacheStorage,
    createSuperFreteAdapter,
    diagnoseProductShipping,
    getOrFetchShippingQuote,
    isCachedQuoteValid,
    type FetchLike,
    type NormalizedQuoteOption,
    type ProductShippingInput,
    type ProviderQuoteRequest,
    type ShippingPolicyInput,
    type ShippingQuoteCacheKeyInput,
} from '../lib/merchant-intelligence/shipping/index.ts';

const NOW = '2026-12-02T15:00:00.000Z';

const BASE_KEY_INPUT: ShippingQuoteCacheKeyInput = {
    provider: 'superfrete',
    originPostalCode: '18207-185',
    destinationPostalCode: '01310-100',
    country: 'BR',
    weightKg: 0.85,
    lengthCm: 28,
    widthCm: 22,
    heightCm: 18,
    serviceCodes: ['1', '2'],
    insuredValueCents: 0,
    packagingType: 'box',
    configVersion: 'cfg-v1',
};

const BASE_QUOTE_REQUEST: ProviderQuoteRequest = {
    originPostalCode: '18207185',
    destinationPostalCode: '01310100',
    country: 'BR',
    weightKg: 0.85,
    lengthCm: 28,
    widthCm: 22,
    heightCm: 18,
    serviceCodes: ['1', '2'],
};

const FALLBACK_OPTIONS: NormalizedQuoteOption[] = [
    {
        serviceCode: '1',
        serviceName: 'PAC (estimado)',
        priceBrl: 23.9,
        transitDays: 5,
        transitMinDays: 3,
        transitMaxDays: 5,
        carrier: 'Correios',
    },
];

// ============================================================================
// 1. Diagnóstico: Peso e dimensões (missing vs invalid, nunca inventa)
// ============================================================================

test('diagnoseProductShipping: separa campos ausentes de campos inválidos e nunca inventa medidas', () => {
    const product: ProductShippingInput = {
        id: 101,
        nome: 'Máscara de Solda Pro',
        weight: null,
        shipping_length: 0,
        shipping_width: -12,
        shipping_height: '',
        shipping_mode: 'calculated',
    };

    const diag = diagnoseProductShipping(product, [], { nowIso: NOW });

    assert.equal(diag.weightKg, null);
    assert.deepEqual(diag.dimensionsCm, { length: null, width: null, height: null });
    assert.ok(diag.missingFields.includes('weight'));
    assert.ok(diag.missingFields.includes('shipping_height'));
    assert.ok(!diag.missingFields.includes('shipping_length'));
    assert.ok(!diag.missingFields.includes('shipping_width'));

    assert.ok(diag.invalidFields.includes('shipping_length'));
    assert.ok(diag.invalidFields.includes('shipping_width'));
    assert.ok(!diag.invalidFields.includes('weight'));

    assert.equal(diag.hasRealPackage, false);
    assert.equal(diag.checkoutWouldInventPackage, true);
    assert.equal(diag.quoteReliability, 'estimated_inputs');
    assert.equal(diag.isCalculated, true);
    assert.equal(diag.isFree, false);
    assert.equal(diag.isManual, false);
});

test('diagnoseProductShipping: pacote real completo em modo calculated permite cotação oficial', () => {
    const product: ProductShippingInput = {
        id: 102,
        weight: '1,25',
        shipping_length: '30',
        shipping_width: 24,
        shipping_height: 20,
        shipping_mode: 'calculated',
    };

    const diag = diagnoseProductShipping(product, [], {
        nowIso: NOW,
        providerStatus: 'configured',
    });

    assert.equal(diag.weightKg, 1.25);
    assert.deepEqual(diag.dimensionsCm, { length: 30, width: 24, height: 20 });
    assert.deepEqual(diag.missingFields, []);
    assert.deepEqual(diag.invalidFields, []);
    assert.equal(diag.hasRealPackage, true);
    assert.equal(diag.checkoutWouldInventPackage, false);
    assert.equal(diag.quoteReliability, 'official_possible');
    assert.equal(diag.rateOrigin, 'calculated_provider');
    assert.equal(diag.deadlineOrigin, 'provider');
    assert.equal(diag.providerStatus, 'configured');
});

// ============================================================================
// 2. Separação estrita entre tempo de produção (handling) e trânsito (transit)
// ============================================================================

test('diagnoseProductShipping: separa tempo de produção/manuseio do tempo de trânsito', () => {
    const product: ProductShippingInput = {
        id: 103,
        weight: 0.9,
        shipping_length: 25,
        shipping_width: 20,
        shipping_height: 15,
        shipping_mode: 'fixed',
        shipping_rate: 29.9,
        min_handling_time: 2,
        max_handling_time: 4,
        min_transit_time: 3,
        max_transit_time: 7,
    };

    const diag = diagnoseProductShipping(product, [], { nowIso: NOW });

    assert.equal(diag.productionTimeSeparatedFromTransit, true);
    assert.deepEqual(diag.handlingTimeDays, { min: 2, max: 4 });
    assert.deepEqual(diag.transitTime, { minDays: 3, maxDays: 7, origin: 'product' });
    assert.equal(diag.deadlineOrigin, 'product');
});

test('diagnoseProductShipping: detecta faixas invertidas (min > max) em handling e transit', () => {
    const product: ProductShippingInput = {
        id: 104,
        weight: 0.9,
        shipping_length: 25,
        shipping_width: 20,
        shipping_height: 15,
        shipping_mode: 'fixed',
        shipping_rate: 25,
        min_handling_time: 5,
        max_handling_time: 2,
        min_transit_time: 10,
        max_transit_time: 4,
    };

    const diag = diagnoseProductShipping(product, [], { nowIso: NOW });

    assert.ok(diag.invalidFields.includes('handling_time_range'));
    assert.ok(diag.invalidFields.includes('transit_time_range'));
    assert.deepEqual(diag.handlingTimeDays, { min: null, max: null });
    assert.deepEqual(diag.transitTime, { minDays: null, maxDays: null, origin: 'none' });
});

// ============================================================================
// 3. Políticas regionais, política inativa e política não encontrada
// ============================================================================

test('diagnoseProductShipping: resolve política por label e avalia cobertura regional', () => {
    const policies: ShippingPolicyInput[] = [
        {
            id: 'pol-regional-1',
            name: 'Política Regional Brasil',
            shipping_label: 'frete_regional_br',
            shipping_mode: 'fixed',
            default_rate: 35,
            default_min_transit_time: null,
            default_max_transit_time: null,
            active: true,
            regional_rates: [
                { region: 'SP', rate: 19.9, min_transit_time: 2, max_transit_time: 4, notes: 'Capital e interior' },
                { region: 'RJ', rate: '29,90', min_transit_time: 4, max_transit_time: 6 },
                { region: 'NE', rate: -5, min_transit_time: 8, max_transit_time: 3 },
            ],
        },
    ];

    const product: ProductShippingInput = {
        id: 105,
        weight: 1.0,
        shipping_length: 26,
        shipping_width: 20,
        shipping_height: 16,
        shipping_label: 'FRETE_REGIONAL_BR',
    };

    const diag = diagnoseProductShipping(product, policies, { nowIso: NOW });

    assert.equal(diag.policyResolved, true);
    assert.equal(diag.policyIssue, null);
    assert.equal(diag.policyId, 'pol-regional-1');
    assert.equal(diag.resolvedMode, 'fixed');
    assert.equal(diag.modeOrigin, 'policy');
    assert.equal(diag.effectiveRate, 35);
    assert.equal(diag.regionalCoverage.length, 3);
    assert.equal(diag.regionalCoverage[0].valid, true);
    assert.equal(diag.regionalCoverage[1].valid, true);
    assert.equal(diag.regionalCoverage[1].rate, 29.9);
    assert.equal(diag.regionalCoverage[2].valid, false);
    assert.deepEqual(diag.transitTime, { minDays: 2, maxDays: 6, origin: 'regional_policy' });
    assert.equal(diag.deadlineOrigin, 'regional_policy');
});

test('diagnoseProductShipping: detecta política inativa e não a aplica como ativa', () => {
    const policiesById = new Map<string, ShippingPolicyInput>([
        [
            'pol-old',
            {
                id: 'pol-old',
                shipping_label: 'antiga',
                shipping_mode: 'free',
                default_rate: 0,
                default_min_transit_time: 3,
                default_max_transit_time: 5,
                active: false,
            },
        ],
    ]);

    const diag = diagnoseProductShipping(
        {
            id: 106,
            weight: 0.5,
            shipping_length: 24,
            shipping_width: 16,
            shipping_height: 15,
            shipping_policy_id: 'pol-old',
        },
        { byId: policiesById },
        { nowIso: NOW }
    );

    assert.equal(diag.policyResolved, false);
    assert.equal(diag.policyIssue, 'inactive');
    assert.equal(diag.resolvedMode, null);
    assert.equal(diag.isFree, false);
});

test('diagnoseProductShipping: detecta política inexistente (not_found)', () => {
    const diag = diagnoseProductShipping(
        {
            id: 107,
            weight: 0.5,
            shipping_length: 24,
            shipping_width: 16,
            shipping_height: 15,
            shipping_policy_id: 'pol-missing',
        },
        [],
        { nowIso: NOW }
    );

    assert.equal(diag.policyResolved, false);
    assert.equal(diag.policyIssue, 'not_found');
    assert.equal(diag.resolvedMode, null);
});

// ============================================================================
// 4. Frete manual != frete grátis & fallback != cotação oficial
// ============================================================================

test('diagnoseProductShipping: frete manual NUNCA é confundido com frete grátis', () => {
    const diag = diagnoseProductShipping(
        {
            id: 108,
            weight: 1.5,
            shipping_length: 30,
            shipping_width: 20,
            shipping_height: 15,
            shipping_mode: 'manual',
            shipping_rate: 0,
        },
        [],
        { nowIso: NOW }
    );

    assert.equal(diag.resolvedMode, 'manual');
    assert.equal(diag.isManual, true);
    assert.equal(diag.isFree, false);
    assert.equal(diag.isCalculated, false);
    assert.equal(diag.effectiveRate, null);
    assert.equal(diag.rateOrigin, 'manual_policy');
});

test('diagnoseProductShipping: frete grátis explícito (modo free ou taxa fixa 0 verificada)', () => {
    const freeMode = diagnoseProductShipping(
        {
            id: 109,
            weight: 0.5,
            shipping_length: 24,
            shipping_width: 16,
            shipping_height: 15,
            shipping_mode: 'free',
        },
        [],
        { nowIso: NOW }
    );
    assert.equal(freeMode.isFree, true);
    assert.equal(freeMode.isManual, false);
    assert.equal(freeMode.effectiveRate, 0);
    assert.equal(freeMode.rateOrigin, 'free_policy');

    const fixedZero = diagnoseProductShipping(
        {
            id: 110,
            weight: 0.5,
            shipping_length: 24,
            shipping_width: 16,
            shipping_height: 15,
            shipping_mode: 'fixed',
            shipping_rate: 0,
        },
        [],
        { nowIso: NOW }
    );
    assert.equal(fixedZero.isFree, true);
    assert.equal(fixedZero.effectiveRate, 0);
    assert.equal(fixedZero.rateOrigin, 'fixed_policy');

    const fixedMissingRate = diagnoseProductShipping(
        {
            id: 111,
            weight: 0.5,
            shipping_length: 24,
            shipping_width: 16,
            shipping_height: 15,
            shipping_mode: 'fixed',
            shipping_rate: null,
        },
        [],
        { nowIso: NOW }
    );
    assert.equal(fixedMissingRate.isFree, false);
    assert.equal(fixedMissingRate.effectiveRate, null);
    assert.equal(fixedMissingRate.rateOrigin, 'unknown');
    assert.ok(fixedMissingRate.missingFields.includes('shipping_rate'));
});

test('diagnoseProductShipping: fallback em uso nunca é marcado como cotação oficial', () => {
    const diag = diagnoseProductShipping(
        {
            id: 112,
            weight: 1.0,
            shipping_length: 28,
            shipping_width: 22,
            shipping_height: 18,
            shipping_mode: 'calculated',
        },
        [],
        { nowIso: NOW, quoteFallbackInUse: true }
    );

    assert.equal(diag.isCalculated, true);
    assert.equal(diag.isFallback, true);
    assert.equal(diag.rateOrigin, 'estimated_fallback');
    assert.equal(diag.deadlineOrigin, 'estimated_fallback');
    assert.equal(diag.quoteReliability, 'estimated_inputs');
});

// ============================================================================
// 5. Chave de cache: determinística, livre de PII, sensível a CEP completo e parâmetros
// ============================================================================

test('buildShippingQuoteCacheKey: formato esperado, determinismo, PII-free e sensibilidade total', () => {
    const baseKey = buildShippingQuoteCacheKey(BASE_KEY_INPUT);
    assert.match(baseKey, /^sq:superfrete:cfg-v1:[0-9a-f]{32}$/);

    // Sem PII (CEPs não aparecem na chave)
    assert.ok(!baseKey.includes('01310100'));
    assert.ok(!baseKey.includes('01310'));
    assert.ok(!baseKey.includes('18207185'));

    // Normalização de CEP com/sem hífen e ordem de serviceCodes gera a MESMA chave
    const sameKey = buildShippingQuoteCacheKey({
        ...BASE_KEY_INPUT,
        originPostalCode: '18207185',
        destinationPostalCode: '01310100',
        serviceCodes: ['2', '1', '1'],
    });
    assert.equal(sameKey, baseKey);

    // CEP completo (NUNCA trunca para prefixo): mesmo prefixo 01310, sufixo diferente -> chaves diferentes
    const diffSuffixCep = buildShippingQuoteCacheKey({
        ...BASE_KEY_INPUT,
        destinationPostalCode: '01310-200',
    });
    assert.notEqual(diffSuffixCep, baseKey);

    // Sensibilidade a cada parâmetro tarifário
    assert.notEqual(
        buildShippingQuoteCacheKey({ ...BASE_KEY_INPUT, originPostalCode: '18207-186' }),
        baseKey
    );
    assert.notEqual(buildShippingQuoteCacheKey({ ...BASE_KEY_INPUT, weightKg: 0.9 }), baseKey);
    assert.notEqual(buildShippingQuoteCacheKey({ ...BASE_KEY_INPUT, lengthCm: 29 }), baseKey);
    assert.notEqual(buildShippingQuoteCacheKey({ ...BASE_KEY_INPUT, widthCm: 23 }), baseKey);
    assert.notEqual(buildShippingQuoteCacheKey({ ...BASE_KEY_INPUT, heightCm: 19 }), baseKey);
    assert.notEqual(buildShippingQuoteCacheKey({ ...BASE_KEY_INPUT, serviceCodes: ['1'] }), baseKey);
    assert.notEqual(
        buildShippingQuoteCacheKey({ ...BASE_KEY_INPUT, insuredValueCents: 15000 }),
        baseKey
    );
    assert.notEqual(
        buildShippingQuoteCacheKey({ ...BASE_KEY_INPUT, packagingType: 'envelope' }),
        baseKey
    );
    assert.notEqual(
        buildShippingQuoteCacheKey({ ...BASE_KEY_INPUT, configVersion: 'cfg-v2' }),
        baseKey
    );
});

// ============================================================================
// 6. Cache de cotações: hit, expiração, configVersion e fallback nunca oficial
// ============================================================================

test('getOrFetchShippingQuote: cache hit, expiração por TTL e invalidação por configVersion', async () => {
    const storage = createMemoryQuoteCacheStorage();
    let calls = 0;

    const adapter = createSuperFreteAdapter({
        token: 'sf-test-token',
        fetchImpl: async () => {
            calls += 1;
            return {
                ok: true,
                status: 200,
                json: async () => [
                    {
                        id: 1,
                        name: 'PAC',
                        price: '24.50',
                        delivery_time: 5,
                        delivery_range: { min: 4, max: 6 },
                        company: { name: 'Correios' },
                    },
                ],
            };
        },
    });

    // 1. Miss -> busca no provedor
    const first = await getOrFetchShippingQuote({
        keyInput: BASE_KEY_INPUT,
        request: BASE_QUOTE_REQUEST,
        adapter,
        storage,
        nowIso: '2026-12-02T15:00:00.000Z',
    });
    assert.equal(calls, 1);
    assert.equal(first.cacheHit, false);
    assert.equal(first.isOfficialQuote, true);
    assert.equal(first.entry.source, 'calculated_provider');
    assert.equal(first.entry.status, 'ok');
    assert.equal(
        Date.parse(first.entry.expiresAt) - Date.parse(first.entry.fetchedAt),
        DEFAULT_QUOTE_CACHE_TTL.successSeconds * 1000
    );

    // 2. Hit dentro do TTL
    const second = await getOrFetchShippingQuote({
        keyInput: BASE_KEY_INPUT,
        request: BASE_QUOTE_REQUEST,
        adapter,
        storage,
        nowIso: '2026-12-02T15:10:00.000Z',
    });
    assert.equal(calls, 1);
    assert.equal(second.cacheHit, true);
    assert.equal(second.isOfficialQuote, true);

    // 3. Expirado após 30 minutos -> busca novamente
    assert.equal(
        isCachedQuoteValid(first.entry, 'cfg-v1', '2026-12-02T15:30:01.000Z'),
        false
    );
    const third = await getOrFetchShippingQuote({
        keyInput: BASE_KEY_INPUT,
        request: BASE_QUOTE_REQUEST,
        adapter,
        storage,
        nowIso: '2026-12-02T15:31:00.000Z',
    });
    assert.equal(calls, 2);
    assert.equal(third.cacheHit, false);

    // 4. configVersion diferente invalida entrada anterior
    assert.equal(
        isCachedQuoteValid(third.entry, 'cfg-v2', '2026-12-02T15:32:00.000Z'),
        false
    );
    const removed = await storage.invalidate({ configVersionNot: 'cfg-v2' });
    assert.equal(removed, 1);
});

test('getOrFetchShippingQuote: fallback em falha é SEMPRE estimated_fallback e isOfficialQuote=false', async () => {
    const storage = createMemoryQuoteCacheStorage();
    let calls = 0;

    const failingAdapter = createSuperFreteAdapter({
        token: 'sf-test-token',
        fetchImpl: async () => {
            calls += 1;
            return { ok: false, status: 503, json: async () => ({ error: 'unavailable' }) };
        },
    });

    const first = await getOrFetchShippingQuote({
        keyInput: BASE_KEY_INPUT,
        request: BASE_QUOTE_REQUEST,
        adapter: failingAdapter,
        storage,
        nowIso: '2026-12-02T15:00:00.000Z',
        fallbackOptions: FALLBACK_OPTIONS,
    });

    assert.equal(calls, 1);
    assert.equal(first.cacheHit, false);
    assert.equal(first.isOfficialQuote, false);
    assert.equal(first.entry.source, 'estimated_fallback');
    assert.equal(first.entry.status, 'failure');
    assert.equal(first.entry.failureKind, 'http_5xx');
    assert.equal(first.entry.options.length, 1);
    assert.equal(
        Date.parse(first.entry.expiresAt) - Date.parse(first.entry.fetchedAt),
        DEFAULT_QUOTE_CACHE_TTL.failureSeconds * 1000
    );

    // Mesmo em cache hit, fallback continua NÃO oficial
    const second = await getOrFetchShippingQuote({
        keyInput: BASE_KEY_INPUT,
        request: BASE_QUOTE_REQUEST,
        adapter: failingAdapter,
        storage,
        nowIso: '2026-12-02T15:01:00.000Z',
        fallbackOptions: FALLBACK_OPTIONS,
    });
    assert.equal(calls, 1);
    assert.equal(second.cacheHit, true);
    assert.equal(second.isOfficialQuote, false);
    assert.equal(second.entry.source, 'estimated_fallback');
});

// ============================================================================
// 7. Adaptador SuperFrete: fixtures realistas (sem rede real)
// ============================================================================

test('createSuperFreteAdapter: normaliza resposta válida e NÃO inventa prazo ausente', async () => {
    const fetchImpl: FetchLike = async () => ({
        ok: true,
        status: 200,
        json: async () => [
            {
                id: 1,
                name: 'PAC',
                price: '26,90',
                delivery_time: 6,
                delivery_range: { min: 5, max: 7 },
                company: { name: 'Correios' },
                has_error: false,
            },
            {
                id: 2,
                name: 'SEDEX',
                price: '41.00',
                // delivery_time propositalmente ausente -> deve virar null
                company: { name: 'Correios' },
                has_error: false,
            },
            {
                id: 3,
                name: 'Jadlog',
                price: '30.00',
                has_error: true,
            },
        ],
    });

    const adapter = createSuperFreteAdapter({ token: 'sf-valid', fetchImpl });
    const res = await adapter.quote(BASE_QUOTE_REQUEST);

    assert.equal(res.ok, true);
    if (res.ok) {
        assert.equal(res.options.length, 2);
        assert.equal(res.options[0].priceBrl, 26.9);
        assert.equal(res.options[0].transitDays, 6);
        assert.equal(res.options[0].transitMinDays, 5);
        assert.equal(res.options[0].transitMaxDays, 7);
        assert.equal(res.options[1].priceBrl, 41);
        assert.equal(res.options[1].transitDays, null);
        assert.equal(res.options[1].transitMinDays, null);
        assert.equal(res.options[1].transitMaxDays, null);
    }
});

test('createSuperFreteAdapter: taxonomia de falhas (not_configured, auth, 5xx, timeout, malformed, empty)', async () => {
    const notConfigured = createSuperFreteAdapter({
        token: '',
        fetchImpl: async () => {
            throw new Error('should not call fetch');
        },
    });
    const r0 = await notConfigured.quote(BASE_QUOTE_REQUEST);
    assert.equal(r0.ok, false);
    if (!r0.ok) assert.equal(r0.kind, 'not_configured');

    const authFail = createSuperFreteAdapter({
        token: 'bad',
        fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({}) }),
    });
    const r1 = await authFail.quote(BASE_QUOTE_REQUEST);
    assert.equal(r1.ok, false);
    if (!r1.ok) {
        assert.equal(r1.kind, 'auth');
        assert.equal(r1.httpStatus, 401);
    }

    const serverFail = createSuperFreteAdapter({
        token: 'ok',
        fetchImpl: async () => ({ ok: false, status: 502, json: async () => ({}) }),
    });
    const r2 = await serverFail.quote(BASE_QUOTE_REQUEST);
    assert.equal(r2.ok, false);
    if (!r2.ok) assert.equal(r2.kind, 'http_5xx');

    const timeoutFail = createSuperFreteAdapter({
        token: 'ok',
        timeoutMs: 25,
        fetchImpl: async (_url, init) =>
            new Promise((_resolve, reject) => {
                init.signal?.addEventListener('abort', () => {
                    const err = new Error('aborted');
                    err.name = 'AbortError';
                    reject(err);
                });
            }),
    });
    const r3 = await timeoutFail.quote(BASE_QUOTE_REQUEST);
    assert.equal(r3.ok, false);
    if (!r3.ok) assert.equal(r3.kind, 'timeout');

    const malformedFail = createSuperFreteAdapter({
        token: 'ok',
        fetchImpl: async () => ({
            ok: true,
            status: 200,
            json: async () => {
                throw new SyntaxError('Unexpected token');
            },
        }),
    });
    const r4 = await malformedFail.quote(BASE_QUOTE_REQUEST);
    assert.equal(r4.ok, false);
    if (!r4.ok) assert.equal(r4.kind, 'malformed');

    const emptyFail = createSuperFreteAdapter({
        token: 'ok',
        fetchImpl: async () => ({ ok: true, status: 200, json: async () => [] }),
    });
    const r5 = await emptyFail.quote(BASE_QUOTE_REQUEST);
    assert.equal(r5.ok, false);
    if (!r5.ok) assert.equal(r5.kind, 'empty_options');
});

// ============================================================================
// 8. Adaptador Correios internacional: fixtures realistas
// ============================================================================

test('createCorreiosAdapter: normaliza cotação internacional sem inventar prazo de 20 dias', async () => {
    const intlReq: ProviderQuoteRequest = {
        ...BASE_QUOTE_REQUEST,
        country: 'US',
        destinationPostalCode: '10001',
        serviceCodes: ['45209', '45110'],
    };

    const adapter = createCorreiosAdapter({
        token: 'correios-token',
        postingCard: '0071234567',
        fetchImpl: async (_url, init) => {
            const parsed = JSON.parse(init.body) as { coServico: string };
            if (parsed.coServico === '45209') {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({ pcFinal: '315,40', prazoEntrega: '18' }),
                };
            }
            return {
                ok: true,
                status: 200,
                // prazoEntrega ausente -> deve ficar null (nunca 20!)
                json: async () => ({ vlTotal: '420.00' }),
            };
        },
    });

    const res = await adapter.quote(intlReq);
    assert.equal(res.ok, true);
    if (res.ok) {
        assert.equal(res.options.length, 2);
        assert.equal(res.options[0].serviceCode, '45209');
        assert.equal(res.options[0].priceBrl, 315.4);
        assert.equal(res.options[0].transitDays, 18);
        assert.equal(res.options[1].serviceCode, '45110');
        assert.equal(res.options[1].priceBrl, 420);
        assert.equal(res.options[1].transitDays, null);
    }
});

test('createCorreiosAdapter: taxonomia de falhas (not_configured, auth, 5xx, malformed, empty)', async () => {
    const intlReq: ProviderQuoteRequest = {
        ...BASE_QUOTE_REQUEST,
        country: 'PT',
        destinationPostalCode: '1000-001',
        serviceCodes: ['45209'],
    };

    const unconfigured = createCorreiosAdapter({
        token: null,
        fetchImpl: async () => {
            throw new Error('should not call');
        },
    });
    const r0 = await unconfigured.quote(intlReq);
    assert.equal(r0.ok, false);
    if (!r0.ok) assert.equal(r0.kind, 'not_configured');

    const authErr = createCorreiosAdapter({
        token: 'expired',
        fetchImpl: async () => ({ ok: false, status: 403, json: async () => ({}) }),
    });
    const r1 = await authErr.quote(intlReq);
    assert.equal(r1.ok, false);
    if (!r1.ok) assert.equal(r1.kind, 'auth');

    const err5xx = createCorreiosAdapter({
        token: 'ok',
        fetchImpl: async () => ({ ok: false, status: 500, json: async () => ({}) }),
    });
    const r2 = await err5xx.quote(intlReq);
    assert.equal(r2.ok, false);
    if (!r2.ok) assert.equal(r2.kind, 'http_5xx');

    const malformed = createCorreiosAdapter({
        token: 'ok',
        fetchImpl: async () => ({ ok: true, status: 200, json: async () => 'unexpected' }),
    });
    const r3 = await malformed.quote(intlReq);
    assert.equal(r3.ok, false);
    if (!r3.ok) assert.equal(r3.kind, 'malformed');

    const empty = createCorreiosAdapter({
        token: 'ok',
        fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({}) }),
    });
    const r4 = await empty.quote(intlReq);
    assert.equal(r4.ok, false);
    if (!r4.ok) assert.equal(r4.kind, 'empty_options');
});

// ============================================================================
// 9. Honestidade na disponibilidade do provedor (configured != proven live)
// ============================================================================

test('assessProviderAvailability: token configurado NÃO comprova saúde ativa do provedor', () => {
    const unconf = assessProviderAvailability({ tokenConfigured: false });
    assert.equal(unconf.status, 'unconfigured');

    const confOnly = assessProviderAvailability({ tokenConfigured: true });
    assert.equal(confOnly.status, 'configured');
    assert.match(confOnly.note, /não comprova saúde/i);

    const degradedAuth = assessProviderAvailability({
        tokenConfigured: true,
        lastQuoteStatus: 'failure',
        lastFailureKind: 'auth',
    });
    assert.equal(degradedAuth.status, 'degraded');

    const okRecent = assessProviderAvailability({
        tokenConfigured: true,
        lastQuoteStatus: 'ok',
        lastFailureKind: null,
    });
    assert.equal(okRecent.status, 'configured');
    assert.match(okRecent.note, /não prova saúde em tempo real/i);
});
