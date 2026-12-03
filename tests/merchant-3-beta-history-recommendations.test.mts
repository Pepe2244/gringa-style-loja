import test from 'node:test';
import assert from 'node:assert/strict';

import {
    COMMERCIAL_FORMULA_VERSION,
    CONFIDENCE_FORMULA_VERSION,
    TECHNICAL_FORMULA_VERSION,
    type DataConfidenceResult,
    type ProductSnapshotInput,
    type RecommendationCategory,
    type ShippingDiagnostic,
    type TechnicalHealthResult,
} from '../lib/merchant-intelligence/types.ts';
import {
    DEFAULT_RETENTION,
    buildSnapshot,
    compareSnapshots,
    contentHash,
    planRetention,
    shouldCreateSnapshot,
    type RetentionItem,
} from '../lib/merchant-intelligence/history/index.ts';
import {
    MIN_IGNORE_REASON_LENGTH,
    RULES,
    STABLE_KEY_PATTERN,
    buildRecommendationStableKey,
    computeRecommendationPriority,
    evaluateRecommendations,
    reconcileRecommendations,
    transitionRecommendationState,
    type RecommendationRule,
    type RecommendationRuleInput,
    type StoredRecommendation,
} from '../lib/merchant-intelligence/recommendations/index.ts';

const NOW_ISO = '2026-06-15T12:00:00.000Z';

function makeTechnical(overrides: Partial<TechnicalHealthResult> = {}): TechnicalHealthResult {
    return {
        formulaVersion: TECHNICAL_FORMULA_VERSION,
        calculatedAt: '2026-06-15T10:00:00.000Z',
        status: 'available',
        score: 82,
        coverage: 0.9,
        dimensions: [
            {
                id: 'identifiers',
                weight: 0.2,
                effectiveWeight: 0.2,
                score: 90,
                coverage: 1,
                status: 'available',
                evidence: [
                    {
                        id: 'identifiers.gtin',
                        dimension: 'identifiers',
                        state: 'confirmed',
                        credit: 100,
                        source: 'local_catalog',
                        observedAt: '2026-06-15T09:00:00.000Z',
                        detail: 'GTIN válido',
                    },
                ],
                lossReasons: [],
                unknownFields: [],
                notApplicableCriteria: [],
            },
            {
                id: 'logistics',
                weight: 0.2,
                effectiveWeight: 0.2,
                score: 74,
                coverage: 0.8,
                status: 'available',
                evidence: [],
                lossReasons: [],
                unknownFields: [],
                notApplicableCriteria: [],
            },
        ],
        evidence: [],
        lossReasons: [],
        unknownFields: [],
        notApplicableCriteria: [],
        recommendationKeys: ['rec:101:seo.title_short:title'],
        ...overrides,
    };
}

function makeConfidence(overrides: Partial<DataConfidenceResult> = {}): DataConfidenceResult {
    return {
        formulaVersion: CONFIDENCE_FORMULA_VERSION,
        calculatedAt: '2026-06-15T10:00:00.000Z',
        status: 'available',
        score: 88,
        provisionalTechnical: false,
        provisionalReason: null,
        components: [],
        ...overrides,
    };
}

function makeSnapshotInput(overrides: Partial<ProductSnapshotInput> = {}): ProductSnapshotInput {
    return {
        productId: 101,
        technical: makeTechnical(),
        confidence: makeConfidence(),
        commercial: {
            formulaVersion: COMMERCIAL_FORMULA_VERSION,
            calculatedAt: '2026-06-15T10:00:00.000Z',
            status: 'insufficient_data',
            score: null,
            reason: 'Sem dados comerciais suficientes',
            isNewProduct: true,
            metricsUsed: {
                observedAt: '2026-06-15T08:00:00.000Z',
            },
            futureIntegrations: ['merchant_reports', 'search_console', 'ga4'],
        },
        recommendationKeys: ['rec:101:seo.title_short:title', 'rec:101:identifiers.brand_missing:brand'],
        ...overrides,
    };
}

function makeCleanShipping(overrides: Partial<ShippingDiagnostic> = {}): ShippingDiagnostic {
    return {
        productId: 101,
        weightKg: 0.5,
        dimensionsCm: { length: 20, width: 15, height: 10 },
        missingFields: [],
        invalidFields: [],
        handlingTimeDays: { min: 1, max: 2 },
        policyLabel: 'Correios',
        isManual: false,
        isFree: false,
        isCalculated: true,
        isFallback: false,
        rateOrigin: 'calculated_provider',
        deadlineOrigin: 'provider',
        regionalCoverage: [],
        providerStatus: 'configured',
        notes: [],
        ...overrides,
    };
}

function makeCleanRuleInput(overrides: Partial<RecommendationRuleInput> = {}): RecommendationRuleInput {
    return {
        productId: 101,
        productName: 'Camiseta Oversized Gringa Style Preta',
        identifiers: {
            gtin: '7891234567895',
            gtinValid: true,
            mpn: 'GS-001',
            brand: 'Gringa Style',
            identifierExists: true,
        },
        pricing: {
            price: 149.9,
            salePrice: 129.9,
            pixPrice: 119.9,
        },
        stock: {
            inStock: true,
            quantity: 12,
            availabilityMismatch: false,
        },
        missingCommercialAttributes: [],
        seo: {
            titleLength: 42,
            descriptionLength: 210,
            imageCount: 4,
        },
        schemaOrgIssues: [],
        shipping: makeCleanShipping(),
        merchantStatus: 'approved',
        merchantIssues: [],
        technical: makeTechnical(),
        confidence: makeConfidence(),
        commerceReadiness: { ready: true, blockers: [] },
        dataObservedAt: '2026-06-14T12:00:00.000Z',
        staleAfterDays: 7,
        ...overrides,
    };
}

/* ─────────────────────────── HISTORY & SNAPSHOTS ─────────────────────────── */

test('Snapshot contentHash é determinístico e ignora timestamps voláteis (calculatedAt, observedAt) e ordem', async () => {
    const base = makeSnapshotInput();
    const reorderedAndNewTimestamps = makeSnapshotInput({
        technical: makeTechnical({
            calculatedAt: '2026-06-16T23:59:59.000Z',
            dimensions: [...base.technical.dimensions].reverse().map((d) => ({
                ...d,
                evidence: d.evidence.map((e) => ({ ...e, observedAt: '2026-06-16T22:00:00.000Z' })),
            })),
        }),
        confidence: makeConfidence({
            calculatedAt: '2026-06-16T23:59:59.000Z',
        }),
        commercial: {
            ...base.commercial,
            calculatedAt: '2026-06-16T23:59:59.000Z',
            metricsUsed: { observedAt: '2026-06-16T21:00:00.000Z' },
        },
        recommendationKeys: [...base.recommendationKeys].reverse(),
    });

    const hashA = await contentHash(base);
    const hashB = await contentHash(reorderedAndNewTimestamps);
    assert.equal(hashA, hashB);
    assert.match(hashA, /^[0-9a-f]{64}$/);

    const changed = makeSnapshotInput({
        technical: makeTechnical({ score: 83 }),
    });
    const hashC = await contentHash(changed);
    assert.notEqual(hashA, hashC);
});

test('shouldCreateSnapshot deduplica corretamente (first, identical_hash, content_changed)', async () => {
    const snap1 = await buildSnapshot(makeSnapshotInput(), '2026-06-15T10:00:00.000Z');
    const snap2Same = await buildSnapshot(
        makeSnapshotInput({
            technical: makeTechnical({ calculatedAt: '2026-06-15T18:00:00.000Z' }),
        }),
        '2026-06-15T18:00:00.000Z',
    );
    const snap3Changed = await buildSnapshot(
        makeSnapshotInput({
            technical: makeTechnical({ score: 91 }),
        }),
        '2026-06-16T10:00:00.000Z',
    );

    assert.deepEqual(shouldCreateSnapshot(null, snap1), { create: true, reason: 'first' });
    assert.deepEqual(shouldCreateSnapshot(snap1, snap2Same), { create: false, reason: 'identical_hash' });
    assert.deepEqual(shouldCreateSnapshot(snap1, snap3Changed), { create: true, reason: 'content_changed' });
});

test('compareSnapshots cobre first, improved, regressed, unchanged e formula_changed com deltas null', async () => {
    const sBase = await buildSnapshot(
        makeSnapshotInput({
            technical: makeTechnical({ score: 70 }),
            confidence: makeConfidence({ score: 80 }),
        }),
        '2026-06-10T10:00:00.000Z',
    );

    assert.deepEqual(compareSnapshots(null, sBase), {
        trend: 'first',
        scoreDelta: null,
        confidenceDelta: null,
        formulaChanged: false,
    });

    const sImproved = await buildSnapshot(
        makeSnapshotInput({
            technical: makeTechnical({ score: 75 }),
            confidence: makeConfidence({ score: 84 }),
        }),
        '2026-06-11T10:00:00.000Z',
    );
    assert.deepEqual(compareSnapshots(sBase, sImproved), {
        trend: 'improved',
        scoreDelta: 5,
        confidenceDelta: 4,
        formulaChanged: false,
    });

    const sRegressed = await buildSnapshot(
        makeSnapshotInput({
            technical: makeTechnical({ score: 65 }),
            confidence: makeConfidence({ score: 78 }),
        }),
        '2026-06-12T10:00:00.000Z',
    );
    assert.deepEqual(compareSnapshots(sBase, sRegressed), {
        trend: 'regressed',
        scoreDelta: -5,
        confidenceDelta: -2,
        formulaChanged: false,
    });

    const sUnchanged = await buildSnapshot(
        makeSnapshotInput({
            technical: makeTechnical({ score: 70.5 }), // abaixo de TREND_EPSILON = 1
            confidence: makeConfidence({ score: 80 }),
        }),
        '2026-06-12T12:00:00.000Z',
    );
    assert.deepEqual(compareSnapshots(sBase, sUnchanged), {
        trend: 'unchanged',
        scoreDelta: 0.5,
        confidenceDelta: 0,
        formulaChanged: false,
    });

    const sNewFormula = await buildSnapshot(
        makeSnapshotInput({
            technical: makeTechnical({ formulaVersion: 'beta-tech-2.0', score: 95 }),
            confidence: makeConfidence({ score: 95 }),
        }),
        '2026-06-13T10:00:00.000Z',
    );
    assert.deepEqual(compareSnapshots(sBase, sNewFormula), {
        trend: 'formula_changed',
        scoreDelta: null,
        confidenceDelta: null,
        formulaChanged: true,
    });

    const sNewConfFormula = await buildSnapshot(
        makeSnapshotInput({
            confidence: makeConfidence({ formulaVersion: 'beta-conf-2.0', score: 99 }),
        }),
        '2026-06-14T10:00:00.000Z',
    );
    assert.deepEqual(compareSnapshots(sBase, sNewConfFormula), {
        trend: 'formula_changed',
        scoreDelta: null,
        confidenceDelta: null,
        formulaChanged: true,
    });
});

test('planRetention aplica keepLatest, janela diária, janela semanal e marcos de fórmula', () => {
    const now = '2026-06-15T12:00:00.000Z';
    const items: RetentionItem[] = [
        // 3 snapshots no mesmo dia recente (todos dentro de keepLatest=2? apenas 2 mais recentes)
        { id: 'd0-a', productId: 1, capturedAt: '2026-06-15T08:00:00.000Z', technicalFormulaVersion: 'v2', confidenceFormulaVersion: 'c1' },
        { id: 'd0-b', productId: 1, capturedAt: '2026-06-15T10:00:00.000Z', technicalFormulaVersion: 'v2', confidenceFormulaVersion: 'c1' },
        { id: 'd0-c', productId: 1, capturedAt: '2026-06-15T11:00:00.000Z', technicalFormulaVersion: 'v2', confidenceFormulaVersion: 'c1' },
        // 2 snapshots há 5 dias (dentro da janela diária=14): mantém o mais recente do dia (d5-b), remove d5-a
        { id: 'd5-a', productId: 1, capturedAt: '2026-06-10T09:00:00.000Z', technicalFormulaVersion: 'v2', confidenceFormulaVersion: 'c1' },
        { id: 'd5-b', productId: 1, capturedAt: '2026-06-10T18:00:00.000Z', technicalFormulaVersion: 'v2', confidenceFormulaVersion: 'c1' },
        // 2 snapshots na mesma semana antiga (há 30 e 31 dias — dentro de weeklyWeeks=12, fora de dailyDays=14)
        // 2026-05-15 (dayBucket 20588, weekBucket 2941) e 2026-05-16 (dayBucket 20589, weekBucket 2941)
        { id: 'w-old-1', productId: 1, capturedAt: '2026-05-15T10:00:00.000Z', technicalFormulaVersion: 'v2', confidenceFormulaVersion: 'c1' },
        { id: 'w-old-2', productId: 1, capturedAt: '2026-05-16T10:00:00.000Z', technicalFormulaVersion: 'v2', confidenceFormulaVersion: 'c1' },
        // Snapshot muito antigo (> 12 semanas), mas primeiro da fórmula v1 -> mantido por keepFormulaBoundaries
        { id: 'f-v1-first', productId: 1, capturedAt: '2025-12-01T10:00:00.000Z', technicalFormulaVersion: 'v1', confidenceFormulaVersion: 'c1' },
        // Segundo snapshot muito antigo da fórmula v1 -> removido
        { id: 'f-v1-second', productId: 1, capturedAt: '2025-12-05T10:00:00.000Z', technicalFormulaVersion: 'v1', confidenceFormulaVersion: 'c1' },
        // Outro produto (isolamento por productId)
        { id: 'p2-only', productId: 2, capturedAt: '2025-11-01T10:00:00.000Z', technicalFormulaVersion: 'v1', confidenceFormulaVersion: 'c1' },
    ];

    const plan = planRetention(items, now, {
        ...DEFAULT_RETENTION,
        keepLatest: 2,
        dailyDays: 14,
        weeklyWeeks: 12,
        keepFormulaBoundaries: true,
    });

    const kept = new Set(plan.keep);
    const removed = new Set(plan.remove);

    // keepLatest=2 mantém d0-c e d0-b; d0-a está no mesmo dia e fora de keepLatest -> removido
    assert.equal(kept.has('d0-c'), true);
    assert.equal(kept.has('d0-b'), true);
    assert.equal(removed.has('d0-a'), true);

    // janela diária: mantém d5-b, remove d5-a
    assert.equal(kept.has('d5-b'), true);
    assert.equal(removed.has('d5-a'), true);

    // janela semanal: w-old-2 é o último da semana; w-old-1 é o primeiro da fórmula v2 -> mantido como marco de fórmula!
    assert.equal(kept.has('w-old-2'), true);
    assert.equal(kept.has('w-old-1'), true);

    // marco de fórmula v1 mantido; segundo snapshot antigo de v1 removido
    assert.equal(kept.has('f-v1-first'), true);
    assert.equal(removed.has('f-v1-second'), true);

    // produto 2 isolado: mantido por keepLatest
    assert.equal(kept.has('p2-only'), true);

    // partição completa e sem sobreposição
    assert.equal(plan.keep.length + plan.remove.length, items.length);
});

/* ─────────────────────────── RECOMMENDATION ENGINE ─────────────────────────── */

test('computeRecommendationPriority calcula prioridade determinística exata', () => {
    assert.equal(computeRecommendationPriority('critical', 'minutes'), 115);
    assert.equal(computeRecommendationPriority('critical', 'hours'), 108);
    assert.equal(computeRecommendationPriority('critical', 'days'), 102);
    assert.equal(computeRecommendationPriority('critical', 'unknown'), 100);
    assert.equal(computeRecommendationPriority('high', 'minutes'), 90);
    assert.equal(computeRecommendationPriority('medium', 'hours'), 58);
    assert.equal(computeRecommendationPriority('low', 'days'), 27);
    assert.equal(computeRecommendationPriority('info', 'unknown'), 10);
});

test('buildRecommendationStableKey produz chaves válidas contra STABLE_KEY_PATTERN mesmo em entradas extremas', () => {
    const cases: Array<[number, string, string]> = [
        [101, 'identifiers.gtin_missing', 'gtin'],
        [42, 'rule com espaços / acentuação çã!', 'scope com #símbolos@estranhos'],
        [999, '', '   '],
        [7, 'very_long_rule_'.repeat(15), 'very_long_scope_'.repeat(15)],
    ];

    for (const [productId, ruleId, scopeKey] of cases) {
        const key1 = buildRecommendationStableKey(productId, ruleId, scopeKey);
        const key2 = buildRecommendationStableKey(productId, ruleId, scopeKey);
        assert.equal(key1, key2, 'stableKey deve ser determinística');
        assert.match(key1, STABLE_KEY_PATTERN, `stableKey inválida: ${key1}`);
        assert.ok(key1.length <= 200);
    }

    assert.equal(
        buildRecommendationStableKey(101, 'identifiers.gtin_missing', 'gtin'),
        'rec:101:identifiers.gtin_missing:gtin',
    );
});

test('evaluateRecommendations cobre todas as 10 categorias, respeita desconhecido (null), ordena e nunca inventa percentuais', () => {
    // Produto limpo não gera recomendações
    const cleanInput = makeCleanRuleInput();
    const cleanSnapshot = JSON.stringify(cleanInput);
    assert.deepEqual(evaluateRecommendations(cleanInput, NOW_ISO), []);
    assert.equal(JSON.stringify(cleanInput), cleanSnapshot, 'engine não pode mutar input');

    // Campos desconhecidos (null) não geram falsos positivos
    const unknownInput: RecommendationRuleInput = {
        productId: 202,
        identifiers: { gtin: '7891234567895', gtinValid: null, mpn: null, brand: 'Marca', identifierExists: true },
        pricing: { price: null, salePrice: null, pixPrice: null },
        stock: { inStock: null, quantity: null, availabilityMismatch: null },
        missingCommercialAttributes: null,
        seo: { titleLength: null, descriptionLength: null, imageCount: null },
        schemaOrgIssues: null,
        shipping: null,
        merchantStatus: 'unknown',
        merchantIssues: [],
        technical: null,
        confidence: null,
        commerceReadiness: null,
        dataObservedAt: null,
    };
    assert.deepEqual(evaluateRecommendations(unknownInput, NOW_ISO), []);

    // Dispara todas as 10 categorias
    const problemInput: RecommendationRuleInput = {
        productId: 303,
        productName: 'Camiseta',
        identifiers: {
            gtin: null,
            gtinValid: null,
            mpn: null,
            brand: '',
            identifierExists: true,
        },
        pricing: {
            price: 0,
            salePrice: null,
            pixPrice: null,
        },
        stock: {
            inStock: false,
            quantity: -3,
            availabilityMismatch: true,
        },
        missingCommercialAttributes: ['color', 'size', 'gender'],
        seo: {
            titleLength: 10,
            descriptionLength: 25,
            imageCount: 0,
        },
        schemaOrgIssues: ['missing_offers_price', 'missing_availability'],
        shipping: makeCleanShipping({
            productId: 303,
            weightKg: null,
            dimensionsCm: { length: null, width: 10, height: 5 },
            missingFields: ['weightKg', 'lengthCm'],
            invalidFields: ['handlingTimeDays'],
            isManual: true,
            isFallback: true,
        }),
        merchantStatus: 'disapproved',
        merchantIssues: [{ code: 'invalid_price' }],
        technical: makeTechnical({ score: 40 }),
        confidence: makeConfidence({ score: 35, provisionalTechnical: true }),
        commerceReadiness: { ready: false, blockers: ['missing_shipping_dimensions'] },
        dataObservedAt: '2026-05-01T12:00:00.000Z',
        staleAfterDays: 7,
    };

    const recs = evaluateRecommendations(problemInput, NOW_ISO);

    const expectedCategories: RecommendationCategory[] = [
        'identifiers',
        'logistics',
        'pricing',
        'stock',
        'commercial_attributes',
        'seo',
        'schema_org',
        'merchant_center',
        'data_quality',
        'commerce_readiness',
    ];
    const foundCategories = new Set(recs.map((r) => r.category));
    for (const cat of expectedCategories) {
        assert.equal(foundCategories.has(cat), true, `categoria ausente: ${cat}`);
    }

    // Todas as stableKeys válidas e ordenação determinística (priority DESC, stableKey ASC)
    for (let i = 0; i < recs.length; i++) {
        assert.match(recs[i].stableKey, STABLE_KEY_PATTERN);
        assert.equal(recs[i].state, 'open');
        if (i > 0) {
            const prev = recs[i - 1];
            const curr = recs[i];
            const ordered =
                prev.priority > curr.priority ||
                (prev.priority === curr.priority && prev.stableKey.localeCompare(curr.stableKey) <= 0);
            assert.equal(ordered, true, `ordenação violada entre ${prev.stableKey} e ${curr.stableKey}`);
        }
    }

    // Testa também regras alternativas (gtin_invalid, promo_inconsistent, merchant_center.limited/pending)
    const secondaryInputs: RecommendationRuleInput[] = [
        makeCleanRuleInput({
            identifiers: { gtin: '123456', gtinValid: false, mpn: 'M1', brand: 'B1', identifierExists: true },
            pricing: { price: 100, salePrice: 120, pixPrice: 110 },
            merchantStatus: 'limited',
            merchantIssues: [{ code: 'missing_gtin' }],
        }),
        makeCleanRuleInput({
            merchantStatus: 'pending',
        }),
    ];

    const allGenerated = [
        ...recs,
        ...secondaryInputs.flatMap((inp) => evaluateRecommendations(inp, NOW_ISO)),
    ];

    // Garante que TODAS as regras de RULES foram exercitadas e nenhuma tem percentual inventado em qualitativeImpact
    const triggeredRuleIds = new Set(allGenerated.map((r) => r.ruleId));
    for (const rule of RULES) {
        assert.equal(triggeredRuleIds.has(rule.ruleId), true, `regra não exercitada no teste: ${rule.ruleId}`);
    }

    const PERCENT_REGEX = /\d+\s*%/;
    for (const rec of allGenerated) {
        assert.equal(
            PERCENT_REGEX.test(rec.qualitativeImpact),
            false,
            `qualitativeImpact da regra ${rec.ruleId} não pode conter percentual: "${rec.qualitativeImpact}"`,
        );
    }
});

test('evaluateRecommendations deduplica stableKeys repetidas mantendo a maior prioridade', () => {
    const duplicateRules: RecommendationRule[] = [
        {
            ruleId: 'custom.dup',
            category: 'seo',
            evaluate: () => [
                {
                    scopeKey: 'same',
                    severity: 'low',
                    evidence: [],
                    source: 'local_catalog',
                    explanation: 'Baixa',
                    qualitativeImpact: 'Impacto qualitativo baixo.',
                    effort: 'hours',
                },
                {
                    scopeKey: 'same',
                    severity: 'high',
                    evidence: [],
                    source: 'local_catalog',
                    explanation: 'Alta',
                    qualitativeImpact: 'Impacto qualitativo alto.',
                    effort: 'minutes',
                },
            ],
        },
    ];

    const recs = evaluateRecommendations(makeCleanRuleInput(), NOW_ISO, duplicateRules);
    assert.equal(recs.length, 1);
    assert.equal(recs[0].severity, 'high');
    assert.equal(recs[0].priority, computeRecommendationPriority('high', 'minutes'));
});

test('reconcileRecommendations é idempotente e preserva decisões humanas (acknowledged, ignored, escalonamento, resolved, reopenCount)', () => {
    const input = makeCleanRuleInput({
        identifiers: { gtin: null, gtinValid: null, mpn: 'M1', brand: '', identifierExists: true },
        seo: { titleLength: 10, descriptionLength: 200, imageCount: 2 },
    });
    const t1 = '2026-06-15T10:00:00.000Z';
    const t2 = '2026-06-15T12:00:00.000Z';
    const t3 = '2026-06-15T14:00:00.000Z';
    const t4 = '2026-06-15T16:00:00.000Z';

    const eval1 = evaluateRecommendations(input, t1);
    assert.equal(eval1.length, 3); // gtin_missing, brand_missing, title_short

    // 1. Primeira reconciliação: cria todas
    const r1 = reconcileRecommendations({ current: eval1, existing: [], nowIso: t1 });
    assert.equal(r1.created.length, 3);
    assert.equal(r1.merged.length, 3);

    // Idempotência com mesmo nowIso
    const r1Repeat = reconcileRecommendations({ current: eval1, existing: r1.merged, nowIso: t1 });
    assert.equal(r1Repeat.created.length, 0);
    assert.equal(r1Repeat.resolved.length, 0);
    assert.equal(r1Repeat.reopened.length, 0);
    assert.deepEqual(r1Repeat.merged, r1.merged);

    // 2. Decisões humanas:
    // - brand_missing -> acknowledged
    // - title_short -> ignored (motivo válido >= 10 chars)
    // - gtin_missing -> continua open
    const byRule = new Map(r1.merged.map((m) => [m.ruleId, m]));
    const ackBrand = transitionRecommendationState(
        byRule.get('identifiers.brand_missing')!,
        'acknowledged',
        'admin@gringastyle.com',
        t2,
    ).next;
    const ignoredTitle = transitionRecommendationState(
        byRule.get('seo.title_short')!,
        'ignored',
        'admin@gringastyle.com',
        t2,
        'Título curto intencional por padrão da coleção cápsula.',
    ).next;
    const openGtin = byRule.get('identifiers.gtin_missing')!;

    const storedAfterHuman: StoredRecommendation[] = [ackBrand, ignoredTitle, openGtin];

    // 3. Reavaliação em t3:
    // - gtin_missing desaparece (resolvido!)
    // - brand_missing continua presente (acknowledged preservado!)
    // - title_short continua presente MAS escala de 'low' para 'high' (ignored preservado + nota de escalonamento!)
    const eval3 = [
        eval1.find((r) => r.ruleId === 'identifiers.brand_missing')!,
        {
            ...eval1.find((r) => r.ruleId === 'seo.title_short')!,
            severity: 'high' as const,
            priority: computeRecommendationPriority('high', 'minutes'),
        },
    ];
    const r3 = reconcileRecommendations({ current: eval3, existing: storedAfterHuman, nowIso: t3 });
    assert.equal(r3.created.length, 0);
    assert.equal(r3.resolved.length, 1);
    assert.equal(r3.resolved[0].ruleId, 'identifiers.gtin_missing');
    assert.equal(r3.resolved[0].state, 'resolved');
    assert.equal(r3.resolved[0].resolvedAt, t3);

    const r3ByRule = new Map(r3.merged.map((m) => [m.ruleId, m]));
    assert.equal(r3ByRule.get('identifiers.brand_missing')!.state, 'acknowledged');
    assert.equal(r3ByRule.get('identifiers.brand_missing')!.acknowledgedBy, 'admin@gringastyle.com');

    const titleAfterEscalation = r3ByRule.get('seo.title_short')!;
    assert.equal(titleAfterEscalation.state, 'ignored');
    assert.equal(titleAfterEscalation.ignoreReason, 'Título curto intencional por padrão da coleção cápsula.');
    assert.equal(titleAfterEscalation.ignoredAtSeverity, 'low');
    assert.match(titleAfterEscalation.note ?? '', /escalou de low para high/i);

    // 4. Reavaliação em t4:
    // - gtin_missing reaparece -> reabre para 'open' e incrementa reopenCount para 1
    // - title_short (ignored) desaparece -> permanece 'ignored' e preservado (NÃO transita para resolved)
    // - brand_missing (acknowledged) desaparece -> transita para 'resolved'
    const eval4 = [eval1.find((r) => r.ruleId === 'identifiers.gtin_missing')!];
    const r4 = reconcileRecommendations({ current: eval4, existing: r3.merged, nowIso: t4 });

    assert.equal(r4.reopened.length, 1);
    assert.equal(r4.reopened[0].ruleId, 'identifiers.gtin_missing');
    assert.equal(r4.reopened[0].state, 'open');
    assert.equal(r4.reopened[0].reopenCount, 1);
    assert.equal(r4.reopened[0].resolvedAt, null);

    assert.equal(r4.resolved.length, 1);
    assert.equal(r4.resolved[0].ruleId, 'identifiers.brand_missing');
    assert.equal(r4.resolved[0].state, 'resolved');
    assert.equal(r4.resolved[0].resolvedAt, t4);

    const r4ByRule = new Map(r4.merged.map((m) => [m.ruleId, m]));
    assert.equal(r4ByRule.get('seo.title_short')!.state, 'ignored');
    assert.equal(r4ByRule.get('seo.title_short')!.ignoreReason, 'Título curto intencional por padrão da coleção cápsula.');
});

test('transitionRecommendationState valida justificativa de ignore (>= 10 chars) e campos de auditoria', () => {
    const [rec] = evaluateRecommendations(
        makeCleanRuleInput({ identifiers: { gtin: null, gtinValid: null, mpn: 'M1', brand: 'B1', identifierExists: true } }),
        NOW_ISO,
    );
    const stored: StoredRecommendation = { ...rec, reopenCount: 0, note: null, ignoredAtSeverity: null };

    // Rejeita ator vazio
    assert.throws(
        () => transitionRecommendationState(stored, 'acknowledged', '   ', NOW_ISO),
        /Ator obrigatório/,
    );

    // Rejeita motivo ausente ou curto (< 10 chars)
    assert.throws(
        () => transitionRecommendationState(stored, 'ignored', 'pedro', NOW_ISO),
        new RegExp(`mínimo de ${MIN_IGNORE_REASON_LENGTH}`),
    );
    assert.throws(
        () => transitionRecommendationState(stored, 'ignored', 'pedro', NOW_ISO, '   curto   '),
        new RegExp(`mínimo de ${MIN_IGNORE_REASON_LENGTH}`),
    );

    // Aceita motivo válido e grava auditoria
    const ignored = transitionRecommendationState(
        stored,
        'ignored',
        'pedro',
        '2026-06-15T13:00:00.000Z',
        'Produto artesanal próprio sem código de barras GTIN.',
    );
    assert.equal(ignored.changed, true);
    assert.equal(ignored.previousState, 'open');
    assert.equal(ignored.next.state, 'ignored');
    assert.equal(ignored.next.ignoredBy, 'pedro');
    assert.equal(ignored.next.ignoredAt, '2026-06-15T13:00:00.000Z');
    assert.equal(ignored.next.ignoredAtSeverity, stored.severity);
    assert.equal(ignored.next.ignoreReason, 'Produto artesanal próprio sem código de barras GTIN.');
    assert.equal(stored.state, 'open', 'não deve mutar o registro original');

    // Transição para o mesmo estado retorna changed: false
    const noop = transitionRecommendationState(
        ignored.next,
        'ignored',
        'pedro',
        '2026-06-15T14:00:00.000Z',
        'Motivo válido repetido sem alterar estado.',
    );
    assert.equal(noop.changed, false);
    assert.equal(noop.previousState, 'ignored');
});
