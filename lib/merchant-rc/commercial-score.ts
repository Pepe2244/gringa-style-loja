import type {
    CommercialComponentId, CommercialFormulaEvidence, CommercialPerformanceMetrics, CommercialPerformanceResult, Recommendation,
} from '../merchant-intelligence/types.ts';

type Coverage = NonNullable<NonNullable<CommercialPerformanceMetrics['coverage']>['merchant_reports']>;
interface Traffic { product_id: number; recent: boolean; impressions: number; clicks: number; observed_days: number }
interface Analytics { product_id: number; views: number; cart: number; checkout: number }
interface Seo { product_id: number; recent: boolean; impressions: number; position: number | null }
interface Sale { product_id: number; confirmed: number }
export interface CommercialEvidence {
    start: string;
    end: string;
    coverage: Partial<Record<'merchant_reports' | 'search_console' | 'ga4', Coverage>>;
    traffic: Traffic[];
    ga4: Analytics[];
    seo: Seo[];
    sales: Sale[];
}
interface CatalogMember { id: number; createdAt: string | null; categoryId?: number | null; price?: number | null }

export const RC_COMMERCIAL_FORMULA_VERSION = 'merchant-comm-2.1';
const LIMITS = { days: 21, impressions: 100, priorImpressions: 100, views: 50, maturity: 28, peers: 4 };
const WEIGHTS: Record<CommercialComponentId, number> = { ctr: 45, trend: 20, cart: 20, category: 15 };
const COMPONENT_IDS = Object.keys(WEIGHTS) as CommercialComponentId[];
const DAY_MS = 86_400_000;
const clamp = (value: number) => Math.max(0, Math.min(100, value));
const scope = 'BR · Online · Orgânico';

function usable(coverage: Coverage | undefined) {
    // The database counts and aggregates only dates collected after their consolidation threshold.
    return !!coverage && coverage.current_days >= LIMITS.days;
}

const cohortKey = (product: CatalogMember) => product.categoryId && product.price && product.price > 0
    ? product.categoryId + ':' + Math.floor(Math.log2(product.price)) : null;

export function calculateRcCommercial(evidence: CommercialEvidence, catalog: readonly CatalogMember[], nowIso: string) {
    const now = Date.parse(nowIso);
    const merchant = evidence.coverage.merchant_reports;
    const ga4 = evidence.coverage.ga4;
    const seo = evidence.coverage.search_console;
    const current = new Map(evidence.traffic.filter((row) => row.recent).map((row) => [row.product_id, row]));
    const previous = new Map(evidence.traffic.filter((row) => !row.recent).map((row) => [row.product_id, row]));
    const engagement = new Map(evidence.ga4.map((row) => [row.product_id, row]));
    const sales = new Map(evidence.sales.map((row) => [row.product_id, row.confirmed]));
    const seoNow = new Map(evidence.seo.filter((row) => row.recent).map((row) => [row.product_id, row]));
    const seoBefore = new Map(evidence.seo.filter((row) => !row.recent).map((row) => [row.product_id, row]));
    const peers = new Map<string, { id: number; ctr: number }[]>();
    for (const product of catalog) {
        const row = current.get(product.id);
        const key = cohortKey(product);
        const mature = product.createdAt && now - Date.parse(product.createdAt) >= LIMITS.maturity * DAY_MS;
        if (!usable(merchant) || !key || !mature || !row || row.impressions < LIMITS.impressions || row.observed_days < LIMITS.days) continue;
        const items = peers.get(key) ?? [];
        items.push({ id: product.id, ctr: row.clicks / row.impressions });
        peers.set(key, items);
    }

    return new Map(catalog.map((product) => {
        const row = current.get(product.id);
        const older = previous.get(product.id);
        const ga = usable(ga4) ? engagement.get(product.id) : undefined;
        const productAge = product.createdAt ? (now - Date.parse(product.createdAt)) / DAY_MS : null;
        const isNewProduct = productAge !== null && productAge >= 0 && productAge < LIMITS.maturity;
        const eligible = usable(merchant) && row && row.observed_days >= LIMITS.days && row.impressions >= LIMITS.impressions;
        const ctr = row && row.impressions > 0 ? row.clicks / row.impressions : null;
        const trend = eligible && older && (merchant?.prior_days ?? 0) >= LIMITS.days && older.observed_days >= LIMITS.days &&
            older.impressions >= LIMITS.priorImpressions
            ? (row.impressions / row.observed_days) / (older.impressions / older.observed_days) - 1 : null;
        const cohort = (peers.get(cohortKey(product) ?? '') ?? []).filter((peer) => peer.id !== product.id);
        const relative = ctr !== null && cohort.length >= LIMITS.peers
            ? 100 * cohort.reduce((sum, peer) => sum + (ctr > peer.ctr ? 1 : ctr === peer.ctr ? 0.5 : 0), 0) / cohort.length : null;
        const metrics: CommercialPerformanceMetrics = {
            impressions: row?.impressions ?? null, clicks: row?.clicks ?? null, ctr,
            verifiedConversions: sales.get(product.id) ?? null,
            productViews: ga?.views ?? null, addToCarts: ga?.cart ?? null, checkoutStarts: ga?.checkout ?? null,
            exposureDays: row?.observed_days ?? null, trendDelta: trend,
            sources: [...(row ? ['merchant_reports'] : []), ...(ga ? ['ga4'] : []), ...(sales.has(product.id) ? ['confirmed_orders'] : [])],
            observedAt: merchant?.collected_at ?? null,
            coverage: evidence.coverage, periodStart: evidence.start, periodEnd: evidence.end, cohortSize: cohort.length,
        };
        const components = eligible && ctr !== null && !isNewProduct && productAge !== null ? {
            ctr: clamp(ctr / 0.03 * 100),
            trend: trend === null ? null : clamp(50 + 50 * trend),
            cart: ga && ga.views >= LIMITS.views ? clamp(ga.cart / ga.views / 0.08 * 100) : null,
            category: relative,
        } : null;
        const selected = COMPONENT_IDS.filter((id) => components?.[id] != null);
        const weight = selected.reduce((sum, id) => sum + WEIGHTS[id], 0);
        const total = selected.reduce((sum, id) => sum + (components?.[id] ?? 0) * WEIGHTS[id], 0);
        const observedMetricDays = row?.observed_days ?? 0;
        const descriptions: Record<CommercialComponentId, { evidence: string; limitation: string }> = {
            ctr: {
                evidence: row ? `${row.clicks} cliques e ${row.impressions} impressões em ${observedMetricDays} dias observados do Merchant.`
                    : 'Sem observações consolidadas do produto no Merchant.',
                limitation: 'Exige pelo menos 21 dias consolidados observados e 100 impressões no escopo orgânico BR.',
            },
            trend: {
                evidence: row && older ? `${observedMetricDays} dias atuais e ${older.observed_days} dias anteriores com impressões observadas.`
                    : 'Faltam observações em uma das janelas de comparação.',
                limitation: 'Compara médias diárias de janelas de 28 dias. Exige 21 dias observados e 100 impressões em cada janela.',
            },
            cart: {
                evidence: ga ? `${ga.cart} adições ao carrinho e ${ga.views} visualizações de itens no GA4 consolidado.`
                    : 'Sem evidência consolidada de itens elegível no GA4.',
                limitation: 'Exige 21 dias publicados e consolidados e pelo menos 50 visualizações de itens.',
            },
            category: {
                evidence: `${cohort.length} pares elegíveis na categoria e faixa de preço do produto.`,
                limitation: 'Exige pelo menos quatro pares, com idade e cobertura de impressões elegíveis.',
            },
        };
        const formulaEvidence: CommercialFormulaEvidence = {
            quality: weight === 0 ? 'insufficient' : weight === 100 ? 'complete' : 'provisional',
            nominalCoverage: weight,
            componentSet: selected.length ? selected.join('+') : null,
            components: COMPONENT_IDS.map((id) => ({
                id, score: components?.[id] ?? null, nominalWeight: WEIGHTS[id],
                effectiveWeight: selected.includes(id) ? 100 * WEIGHTS[id] / weight : 0,
                ...descriptions[id],
            })),
        };
        metrics.formulaEvidence = formulaEvidence;
        const score = weight ? Math.round(total / weight) : null;
        const commercial: CommercialPerformanceResult = {
            formulaVersion: RC_COMMERCIAL_FORMULA_VERSION,
            calculatedAt: nowIso, status: score === null ? 'insufficient_data' : 'available',
            score, reason: formulaEvidence.quality === 'provisional' ? 'Cobertura parcial dos componentes da fórmula.'
                : score !== null ? null : isNewProduct ? 'Produto com menos de 28 dias de catálogo.'
                    : 'Performance requer idade conhecida, pelo menos 21 dias consolidados observados e 100 impressões no mesmo escopo.',
            isNewProduct, metricsUsed: metrics, futureIntegrations: [],
        };
        return [product.id, {
            commercial, traffic: eligible ? row : undefined, ga, seoCurrent: usable(seo) ? seoNow.get(product.id) : undefined,
            seoPrevious: usable(seo) && (seo?.prior_days ?? 0) >= LIMITS.days ? seoBefore.get(product.id) : undefined,
            prior: trend === null ? undefined : older,
        }] as const;
    }));
}

type CommercialFinding = ReturnType<typeof calculateRcCommercial> extends Map<number, infer Value> ? Value : never;

export function findRcCommercialRecommendations(productId: number, data: CommercialFinding, technical: number | null, nowIso: string): Recommendation[] {
    const { traffic, ga, seoCurrent, seoPrevious, prior } = data;
    const { metricsUsed } = data.commercial;
    const recommendations: Recommendation[] = [];
    const add = (rule: string, source: string, detail: string, explanation: string, impact: string, observedAt: string | null, severe = false) => {
        recommendations.push({
            productId, stableKey: 'merchant_rc:' + rule + ':' + productId, ruleId: 'merchant_rc_' + rule,
            category: source === 'search_console' ? 'seo' : 'commercial_attributes',
            severity: severe ? 'high' : 'medium', priority: severe ? 75 : 50, state: 'open', source,
            evidence: [{ id: rule, source, state: 'confirmed', dimension: 'commercial_attributes', credit: null, observedAt,
                detail: metricsUsed.periodStart + ' a ' + metricsUsed.periodEnd + ' · ' + detail }],
            explanation, qualitativeImpact: impact, effort: 'hours', firstDetectedAt: nowIso, updatedAt: nowIso,
            acknowledgedAt: null, acknowledgedBy: null, ignoredAt: null, ignoredBy: null, ignoreReason: null, resolvedAt: null,
        });
    };
    if (data.commercial.isNewProduct) return recommendations;
    const observed = metricsUsed.observedAt ?? null;
    if (traffic && traffic.impressions >= 500 && (metricsUsed.ctr ?? 1) < 0.01) {
        add('low_ctr', 'merchant_reports', scope + ' · ' + traffic.impressions + ' impressões em ' + traffic.observed_days + ' dias · CTR abaixo de 1%.',
            'Revise a correspondência entre o anúncio orgânico, a imagem e a oferta exibida.', 'Pode melhorar a proporção de cliques orgânicos.', observed, true);
    }
    if (traffic && traffic.impressions <= 250 && (metricsUsed.ctr ?? 0) >= 0.03) {
        add('limited_visibility', 'merchant_reports', scope + ' · ' + traffic.impressions + ' impressões em ' + traffic.observed_days + ' dias · CTR de pelo menos 3%.',
            'Investigue relevância e cobertura da oferta para ampliar a visibilidade.', 'Pode ampliar a exposição de uma oferta com cliques observados.', observed);
    }
    if (traffic && technical !== null && technical >= 85 && traffic.impressions < 200) {
        add('technical_visibility_gap', 'merchant_reports', scope + ' · Saúde Técnica ' + technical + ' · ' + traffic.impressions + ' impressões.',
            'Compare a cobertura da oferta e a demanda da categoria.', 'Ajuda a priorizar oportunidades de visibilidade.', observed);
    }
    if (traffic && technical !== null && technical < 60 && traffic.impressions >= 500 && (metricsUsed.ctr ?? 0) >= 0.03) {
        add('catalog_underperformance_risk', 'merchant_reports', scope + ' · Saúde Técnica ' + technical + ' · CTR de pelo menos 3%.',
            'Priorize as pendências cadastrais desta oferta com tráfego observado.', 'Pode preservar a qualidade da exposição conquistada.', observed);
    }
    if (ga && ga.views >= 100 && ga.cart / ga.views < 0.02) {
        add('view_cart_gap', 'ga4', ga.views + ' visualizações de itens · ' + ga.cart + ' adições · somente sessões medidas pelo GA4.',
            'Investigue atritos entre a página e a adição ao carrinho.', 'Pode melhorar o avanço no funil.', metricsUsed.coverage?.ga4?.collected_at ?? null);
    }
    if (ga && ga.cart >= 50 && ga.checkout / ga.cart < 0.2) {
        add('cart_checkout_gap', 'ga4', ga.cart + ' itens adicionados · ' + ga.checkout + ' no checkout · contagens de item, sem coorte individual.',
            'Investigue o intervalo entre carrinho e início do checkout.', 'Pode melhorar o avanço no funil.', metricsUsed.coverage?.ga4?.collected_at ?? null);
    }
    if (traffic && prior && prior.impressions >= 300 && (metricsUsed.trendDelta ?? 0) <= -0.5) {
        add('visibility_decline', 'merchant_reports', scope + ' · queda de pelo menos 50% na média diária entre janelas equivalentes.',
            'Verifique elegibilidade, disponibilidade e demanda.', 'Pode recuperar visibilidade orgânica.', observed, true);
    }
    if (seoCurrent?.position != null && seoPrevious?.position != null && seoPrevious.impressions >= 100 &&
        seoCurrent.impressions >= 1.3 * seoPrevious.impressions && seoCurrent.position - seoPrevious.position >= 3) {
        add('position_expansion', 'search_console', 'Impressões cresceram pelo menos 30% com queda de três posições ponderadas. Linhas detalhadas podem ser omitidas.',
            'Revise as consultas e páginas que contribuíram para a mudança.', 'Ajuda a identificar expansão para consultas menos bem posicionadas.',
            metricsUsed.coverage?.search_console?.collected_at ?? null);
    }
    return recommendations;
}
