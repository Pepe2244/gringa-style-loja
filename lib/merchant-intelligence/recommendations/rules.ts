/**
 * Merchant 3.0 Beta — registro de regras determinísticas.
 * Impacto SEMPRE qualitativo. Nenhuma regra altera catálogo (funções puras).
 */
import type {
    EvidenceItem,
    EvidenceState,
    RecommendationCategory,
    RecommendationEffort,
    RecommendationSeverity,
    ScoreDimensionId,
} from '../types.ts';
import type { RecommendationRuleInput } from './rule-input.ts';

export interface RuleFinding {
    /** Parte do escopo da chave estável (ex.: "gtin"). */
    scopeKey: string;
    severity: RecommendationSeverity;
    evidence: EvidenceItem[];
    source: string;
    explanation: string; // pt-BR
    qualitativeImpact: string; // pt-BR, sem percentuais
    effort: RecommendationEffort;
}

export interface RecommendationRule {
    ruleId: string;
    category: RecommendationCategory;
    evaluate(input: RecommendationRuleInput, nowMs: number): RuleFinding[];
}

const DIMENSION: Record<RecommendationCategory, ScoreDimensionId> = {
    identifiers: 'identifiers',
    logistics: 'logistics',
    pricing: 'price_availability',
    stock: 'price_availability',
    commercial_attributes: 'commercial_attributes',
    seo: 'seo_schema',
    schema_org: 'seo_schema',
    merchant_center: 'google_status',
    data_quality: 'google_status',
    commerce_readiness: 'google_status',
};

function ev(
    cat: RecommendationCategory,
    id: string,
    state: EvidenceState,
    detail: string,
    source: string,
    observedAt: string | null = null,
): EvidenceItem {
    return { id, dimension: DIMENSION[cat], state, credit: state === 'invalid' ? 0 : null, source, observedAt, detail };
}

const isBlank = (s: string | null | undefined) => s === null || s === undefined || s.trim() === '';
const SRC = 'local_catalog';

function finding(
    cat: RecommendationCategory,
    scopeKey: string,
    severity: RecommendationSeverity,
    evidence: EvidenceItem,
    explanation: string,
    impact: string,
    effort: RecommendationEffort,
    source: string = SRC,
): RuleFinding {
    return { scopeKey, severity, evidence: [evidence], source, explanation, qualitativeImpact: impact, effort };
}

export const RULES: RecommendationRule[] = [
    /* identifiers */
    {
        ruleId: 'identifiers.gtin_missing',
        category: 'identifiers',
        evaluate: (i) => {
            if (i.identifiers.identifierExists === false || !isBlank(i.identifiers.gtin)) return [];
            return [finding('identifiers', 'gtin', 'medium', ev('identifiers', 'identifiers.gtin', 'invalid', 'GTIN ausente.', SRC),
                'O produto não possui GTIN informado. Se ele existir, cadastre o código; se não existir, marque como sem identificador.',
                'Pode reduzir a elegibilidade e a qualidade da correspondência no Merchant Center.', 'minutes')];
        },
    },
    {
        ruleId: 'identifiers.gtin_invalid',
        category: 'identifiers',
        evaluate: (i) => {
            if (isBlank(i.identifiers.gtin) || i.identifiers.gtinValid !== false) return [];
            return [finding('identifiers', 'gtin', 'high', ev('identifiers', 'identifiers.gtin', 'invalid', 'GTIN informado com dígito verificador/formato inválido.', SRC),
                'O GTIN informado é inválido. Corrija o código conforme a embalagem do produto.',
                'GTIN inválido costuma causar reprovação do produto no Merchant Center.', 'minutes')];
        },
    },
    {
        ruleId: 'identifiers.mpn_missing',
        category: 'identifiers',
        evaluate: (i) => {
            if (i.identifiers.identifierExists === false || !isBlank(i.identifiers.mpn) || !isBlank(i.identifiers.gtin)) return [];
            return [finding('identifiers', 'mpn', 'low', ev('identifiers', 'identifiers.mpn', 'invalid', 'MPN ausente e sem GTIN.', SRC),
                'Sem GTIN, informe o MPN (código do fabricante) para identificar o produto.',
                'Melhora a identificação do produto quando não há GTIN.', 'minutes')];
        },
    },
    {
        ruleId: 'identifiers.brand_missing',
        category: 'identifiers',
        evaluate: (i) => {
            if (!isBlank(i.identifiers.brand)) return [];
            return [finding('identifiers', 'brand', 'medium', ev('identifiers', 'identifiers.brand', 'invalid', 'Marca ausente.', SRC),
                'Informe a marca do produto.', 'Marca é atributo esperado pelo Merchant Center para a maioria das categorias.', 'minutes')];
        },
    },
    /* logistics */
    {
        ruleId: 'logistics.weight_missing',
        category: 'logistics',
        evaluate: (i) => {
            const s = i.shipping;
            if (!s || (s.weightKg !== null && !s.missingFields.includes('weightKg'))) return [];
            return [finding('logistics', 'weight', 'high', ev('logistics', 'logistics.weight', 'invalid', 'Peso ausente no cadastro.', 'shipping_policy'),
                'Cadastre o peso do produto. O sistema não inventa peso para cotação.',
                'Sem peso não é possível cotar frete confiável.', 'minutes', 'shipping_policy')];
        },
    },
    {
        ruleId: 'logistics.dimensions_missing',
        category: 'logistics',
        evaluate: (i) => {
            const s = i.shipping;
            if (!s) return [];
            const d = s.dimensionsCm;
            const missing = [d.length, d.width, d.height].some((v) => v === null) || s.missingFields.some((f) => /dimension|length|width|height/i.test(f));
            if (!missing) return [];
            return [finding('logistics', 'dimensions', 'high', ev('logistics', 'logistics.dimensions', 'invalid', 'Dimensões (C×L×A) incompletas.', 'shipping_policy'),
                'Cadastre comprimento, largura e altura da embalagem.',
                'Sem dimensões a cotação de frete fica imprecisa ou indisponível.', 'minutes', 'shipping_policy')];
        },
    },
    {
        ruleId: 'logistics.invalid_fields',
        category: 'logistics',
        evaluate: (i) => {
            const s = i.shipping;
            if (!s || s.invalidFields.length === 0) return [];
            return [finding('logistics', 'invalid_fields', 'medium', ev('logistics', 'logistics.invalid_fields', 'invalid', `Campos inválidos: ${[...s.invalidFields].sort().join(', ')}.`, 'shipping_policy'),
                'Há campos logísticos com valores inválidos. Revise os dados de frete do produto.',
                'Valores inválidos impedem cotação confiável.', 'minutes', 'shipping_policy')];
        },
    },
    {
        ruleId: 'logistics.manual_shipping',
        category: 'logistics',
        evaluate: (i) => {
            const s = i.shipping;
            if (!s || !s.isManual) return [];
            return [finding('logistics', 'manual', 'low', ev('logistics', 'logistics.manual', 'confirmed', `Frete manual${s.policyLabel ? ` (${s.policyLabel})` : ''}. Manual não é o mesmo que grátis.`, 'shipping_policy'),
                'O frete deste produto é manual (definido por política), não cotado por transportadora.',
                'Pode divergir do custo real de envio; avalie migrar para cotação calculada.', 'hours', 'shipping_policy')];
        },
    },
    {
        ruleId: 'logistics.fallback_in_use',
        category: 'logistics',
        evaluate: (i) => {
            const s = i.shipping;
            if (!s || !s.isFallback) return [];
            return [finding('logistics', 'fallback', 'medium', ev('logistics', 'logistics.fallback', 'invalid', 'Estimativa de fallback em uso; não é cotação oficial.', 'shipping_policy'),
                'O frete exibido é uma estimativa de contingência, não uma cotação oficial.',
                'Estimativas podem divergir do valor real e afetar confiança do cliente.', 'hours', 'shipping_policy')];
        },
    },
    /* pricing */
    {
        ruleId: 'pricing.invalid_price',
        category: 'pricing',
        evaluate: (i) => {
            const p = i.pricing.price;
            if (p === null || (Number.isFinite(p) && p > 0)) return [];
            return [finding('pricing', 'price', 'critical', ev('pricing', 'pricing.price', 'invalid', 'Preço zerado, negativo ou não numérico.', SRC),
                'O preço do produto é inválido. Corrija antes de publicar.',
                'Produtos com preço inválido são reprovados e podem gerar vendas incorretas.', 'minutes')];
        },
    },
    {
        ruleId: 'pricing.promo_inconsistent',
        category: 'pricing',
        evaluate: (i) => {
            const { price, salePrice, pixPrice } = i.pricing;
            const out: RuleFinding[] = [];
            if (price !== null && price > 0 && salePrice !== null && salePrice >= price) {
                out.push(finding('pricing', 'sale_price', 'high', ev('pricing', 'pricing.sale_price', 'invalid', 'Preço promocional maior ou igual ao preço normal.', SRC),
                    'O preço promocional deve ser menor que o preço normal.',
                    'Promoção inconsistente pode ser reprovada no Merchant Center.', 'minutes'));
            }
            if (price !== null && price > 0 && pixPrice !== null && pixPrice > price) {
                out.push(finding('pricing', 'pix_price', 'medium', ev('pricing', 'pricing.pix_price', 'invalid', 'Preço Pix maior que o preço normal.', SRC),
                    'O preço no Pix não pode ser maior que o preço normal.',
                    'Inconsistência de preço reduz a confiança do cliente.', 'minutes'));
            }
            return out;
        },
    },
    /* stock */
    {
        ruleId: 'stock.availability_mismatch',
        category: 'stock',
        evaluate: (i) => {
            if (i.stock.availabilityMismatch !== true) return [];
            return [finding('stock', 'availability', 'high', ev('stock', 'stock.availability', 'invalid', 'Disponibilidade local diverge do Merchant Center/feed.', 'merchant_api'),
                'A disponibilidade informada ao Google diverge do estoque local. Sincronize.',
                'Divergência de disponibilidade pode reprovar o produto e frustrar clientes.', 'minutes', 'merchant_api')];
        },
    },
    {
        ruleId: 'stock.out_of_stock',
        category: 'stock',
        evaluate: (i) => {
            if (i.stock.inStock !== false) return [];
            return [finding('stock', 'out_of_stock', 'info', ev('stock', 'stock.in_stock', 'confirmed', 'Produto sem estoque.', SRC),
                'Produto sem estoque. Reponha ou mantenha como indisponível.',
                'Produto indisponível não gera conversão.', 'unknown')];
        },
    },
    {
        ruleId: 'stock.invalid_quantity',
        category: 'stock',
        evaluate: (i) => {
            const q = i.stock.quantity;
            if (q === null || (Number.isInteger(q) && q >= 0)) return [];
            return [finding('stock', 'quantity', 'medium', ev('stock', 'stock.quantity', 'invalid', 'Quantidade em estoque inválida.', SRC),
                'A quantidade em estoque é inválida (negativa ou fracionada).', 'Pode causar venda sem estoque.', 'minutes')];
        },
    },
    /* commercial attributes */
    {
        ruleId: 'commercial_attributes.missing',
        category: 'commercial_attributes',
        evaluate: (i) => {
            const m = i.missingCommercialAttributes;
            if (!m || m.length === 0) return [];
            const list = [...m].sort();
            return [finding('commercial_attributes', 'attributes', list.length >= 3 ? 'medium' : 'low',
                ev('commercial_attributes', 'commercial_attributes.missing', 'invalid', `Atributos ausentes: ${list.join(', ')}.`, SRC),
                `Preencha os atributos comerciais ausentes: ${list.join(', ')}.`,
                'Atributos completos melhoram a relevância e a elegibilidade em buscas e filtros.', 'hours')];
        },
    },
    /* seo */
    {
        ruleId: 'seo.title_short',
        category: 'seo',
        evaluate: (i) => {
            const t = i.seo.titleLength;
            if (t === null || t >= 20) return [];
            return [finding('seo', 'title', 'low', ev('seo', 'seo.title', 'invalid', `Título com ${t} caracteres (mínimo recomendado: 20).`, SRC),
                'O título é curto. Inclua tipo de produto, marca e características principais.',
                'Títulos descritivos ajudam a correspondência com buscas.', 'minutes')];
        },
    },
    {
        ruleId: 'seo.description_short',
        category: 'seo',
        evaluate: (i) => {
            const t = i.seo.descriptionLength;
            if (t === null || t >= 80) return [];
            return [finding('seo', 'description', 'low', ev('seo', 'seo.description', 'invalid', `Descrição com ${t} caracteres (mínimo recomendado: 80).`, SRC),
                'A descrição é curta. Detalhe material, uso e diferenciais.',
                'Descrições completas melhoram a compreensão do produto por clientes e buscadores.', 'minutes')];
        },
    },
    {
        ruleId: 'seo.image_missing',
        category: 'seo',
        evaluate: (i) => {
            const c = i.seo.imageCount;
            if (c === null || c > 0) return [];
            return [finding('seo', 'image', 'high', ev('seo', 'seo.image', 'invalid', 'Nenhuma imagem cadastrada.', SRC),
                'Cadastre ao menos uma imagem do produto.', 'Produto sem imagem não é elegível no Merchant Center.', 'minutes')];
        },
    },
    /* schema.org */
    {
        ruleId: 'schema_org.issues',
        category: 'schema_org',
        evaluate: (i) => {
            const s = i.schemaOrgIssues;
            if (!s || s.length === 0) return [];
            const list = [...s].sort();
            return [finding('schema_org', 'product_markup', 'medium', ev('schema_org', 'schema_org.product', 'invalid', `Problemas no markup Product: ${list.join('; ')}.`, 'page_markup'),
                'O markup schema.org do produto tem problemas. Corrija para manter consistência com o feed.',
                'Markup inconsistente reduz a elegibilidade a resultados enriquecidos.', 'hours', 'page_markup')];
        },
    },
    /* merchant center */
    {
        ruleId: 'merchant_center.disapproved',
        category: 'merchant_center',
        evaluate: (i) => {
            if (i.merchantStatus !== 'disapproved') return [];
            const codes = i.merchantIssues.map((x) => x.code).sort().join(', ') || 'sem detalhes';
            return [finding('merchant_center', 'status', 'critical', ev('merchant_center', 'merchant_center.status', 'invalid', `Reprovado. Problemas: ${codes}.`, 'merchant_api'),
                'O produto está reprovado no Merchant Center. Resolva os problemas listados.',
                'Produto reprovado não é exibido nas superfícies do Google.', 'unknown', 'merchant_api')];
        },
    },
    {
        ruleId: 'merchant_center.limited',
        category: 'merchant_center',
        evaluate: (i) => {
            if (i.merchantStatus !== 'limited') return [];
            const codes = i.merchantIssues.map((x) => x.code).sort().join(', ') || 'sem detalhes';
            return [finding('merchant_center', 'status', 'high', ev('merchant_center', 'merchant_center.status', 'invalid', `Desempenho limitado. Problemas: ${codes}.`, 'merchant_api'),
                'O produto tem exibição limitada no Merchant Center. Resolva os problemas listados.',
                'Exibição limitada reduz o alcance do produto.', 'unknown', 'merchant_api')];
        },
    },
    {
        ruleId: 'merchant_center.pending',
        category: 'merchant_center',
        evaluate: (i) => {
            if (i.merchantStatus !== 'pending') return [];
            return [finding('merchant_center', 'status', 'info', ev('merchant_center', 'merchant_center.status', 'unknown', 'Revisão pendente.', 'merchant_api'),
                'O produto aguarda revisão do Merchant Center. Nenhuma ação é necessária por enquanto.',
                'Resultado ainda desconhecido; reavalie após a revisão.', 'unknown', 'merchant_api')];
        },
    },
    /* data quality */
    {
        ruleId: 'data_quality.stale',
        category: 'data_quality',
        evaluate: (i, nowMs) => {
            if (!i.dataObservedAt) return [];
            const t = Date.parse(i.dataObservedAt);
            if (Number.isNaN(t)) return [];
            const days = i.staleAfterDays ?? 7;
            const age = Math.floor((nowMs - t) / 86_400_000);
            if (age < days) return [];
            return [finding('data_quality', 'freshness', 'medium', ev('data_quality', 'data_quality.freshness', 'stale', `Dados observados há ${age} dias (limite: ${days}).`, 'merchant_api', i.dataObservedAt),
                'Os dados deste produto estão desatualizados. Execute uma nova sincronização.',
                'Diagnósticos baseados em dados velhos podem estar incorretos.', 'minutes', 'merchant_api')];
        },
    },
    {
        ruleId: 'data_quality.low_confidence',
        category: 'data_quality',
        evaluate: (i) => {
            const c = i.confidence;
            if (!c) return [];
            const low = (c.score !== null && c.score < 50) || c.provisionalTechnical;
            if (!low) return [];
            return [finding('data_quality', 'confidence', 'medium', ev('data_quality', 'data_quality.confidence', 'unknown', c.provisionalTechnical ? 'Score técnico provisório por baixa confiança.' : `Confiança dos dados baixa (${c.score}).`, 'score_engine'),
                'A confiança nos dados é baixa. Complete e valide os dados antes de confiar no score.',
                'O score técnico pode não refletir a realidade enquanto a confiança for baixa.', 'hours', 'score_engine')];
        },
    },
    /* commerce readiness */
    {
        ruleId: 'commerce_readiness.blockers',
        category: 'commerce_readiness',
        evaluate: (i) => {
            const r = i.commerceReadiness;
            if (!r || r.ready !== false || r.blockers.length === 0) return [];
            const list = [...r.blockers].sort();
            return [finding('commerce_readiness', 'readiness', 'high', ev('commerce_readiness', 'commerce_readiness.blockers', 'invalid', `Bloqueios: ${list.join('; ')}.`, 'commerce_readiness'),
                `O produto não está pronto para venda: ${list.join('; ')}.`,
                'Bloqueios impedem a venda ou a publicação correta do produto.', 'hours', 'commerce_readiness')];
        },
    },
];
