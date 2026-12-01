import {
    validateMerchantCatalog,
    type MerchantProductInput,
    type ShippingPolicyRecord,
} from './merchant.ts';

export type CommerceReadinessStatus = 'ready' | 'warning' | 'blocked';

export type CheckoutFlowMode = 'whatsapp_assisted' | 'online_gateway';

export interface CommerceReadinessCheck {
    id:
        | 'online_checkout'
        | 'price_transparency'
        | 'shipping_disclosure'
        | 'return_policy_alignment'
        | 'availability_and_handling'
        | 'brand_and_identifiers'
        | 'https_and_store_policies';
    title: string;
    status: CommerceReadinessStatus;
    impact: 'shopping_ads' | 'free_listings' | 'both';
    summary: string;
    recommendation: string;
    affectedCount: number;
}

export interface CommerceReadinessReport {
    evaluatedAt: string;
    checkoutFlowMode: CheckoutFlowMode;
    overallScore: number;
    freeListingsReadiness: CommerceReadinessStatus;
    shoppingAdsReadiness: CommerceReadinessStatus;
    totalProducts: number;
    eligibleFeedCount: number;
    manualShippingCount: number;
    checks: CommerceReadinessCheck[];
}

export interface EvaluateCommerceReadinessOptions {
    products: MerchantProductInput[];
    shippingPolicies?: ShippingPolicyRecord[];
    checkoutFlowMode?: CheckoutFlowMode;
    appUrl?: string;
    hasReturnPolicyPage?: boolean;
    hasPrivacyPolicyPage?: boolean;
    hasContactPage?: boolean;
    now?: Date;
}

export function evaluateCommerceReadiness(
    options: EvaluateCommerceReadinessOptions
): CommerceReadinessReport {
    const now = options.now ?? new Date();
    const checkoutFlowMode: CheckoutFlowMode = options.checkoutFlowMode ?? 'whatsapp_assisted';
    const appUrl = (options.appUrl || 'https://gringastylebr.com.br').trim();
    const hasHttpsCanonical = appUrl.startsWith('https://');
    const hasReturnPolicyPage = options.hasReturnPolicyPage ?? true;
    const hasPrivacyPolicyPage = options.hasPrivacyPolicyPage ?? true;
    const hasContactPage = options.hasContactPage ?? true;

    const policies = options.shippingPolicies ?? [];
    const shippingPoliciesById = new Map<string, ShippingPolicyRecord>();
    const shippingPoliciesByLabel = new Map<string, ShippingPolicyRecord>();
    for (const policy of policies) {
        if (policy.id) shippingPoliciesById.set(policy.id, policy);
        if (policy.shipping_label) shippingPoliciesByLabel.set(policy.shipping_label, policy);
    }

    const catalogDiagnostic = validateMerchantCatalog(options.products, {
        now: now.getTime(),
        shippingPoliciesById,
        shippingPoliciesByLabel,
    });

    const activeItems = catalogDiagnostic.items.filter((item) => item.merchantEnabled);
    const totalActive = activeItems.length;

    const pixDivergentCount = activeItems.filter((item) => item.resolved.pixPriceDiffersFromFeed).length;
    const invalidPriceCount = activeItems.filter((item) =>
        item.issues.some((issue) => issue.code === 'INVALID_PRICE' || issue.code === 'INVALID_SALE_PRICE')
    ).length;

    const manualShippingCount = activeItems.filter(
        (item) => item.resolved.shippingMode === 'manual'
    ).length;
    const incompleteShippingCount = activeItems.filter((item) =>
        item.issues.some(
            (issue) =>
                issue.code === 'INVALID_SHIPPING_RATE' ||
                issue.code === 'INVALID_TRANSIT_TIME' ||
                issue.code === 'INVALID_DIMENSIONS'
        )
    ).length;
    const missingDimensionsOrWeightCount = activeItems.filter((item) =>
        item.issues.some((issue) => issue.code === 'MISSING_WEIGHT' || issue.code === 'MISSING_DIMENSIONS')
    ).length;

    const availabilityErrorCount = activeItems.filter((item) =>
        item.issues.some(
            (issue) =>
                issue.code === 'INCONSISTENT_AVAILABILITY' ||
                issue.code === 'MISSING_BACKORDER_DATE' ||
                issue.code === 'MISSING_PREORDER_DATE' ||
                issue.code === 'INVALID_HANDLING_TIME'
        )
    ).length;

    const missingOrUnverifiedIdentifiersCount = activeItems.filter((item) =>
        item.issues.some(
            (issue) =>
                issue.code === 'INCONSISTENT_IDENTIFIERS' ||
                issue.code === 'INVALID_GTIN' ||
                issue.code === 'UNVERIFIED_IDENTIFIERS' ||
                issue.code === 'MISSING_BRAND'
        )
    ).length;

    const checks: CommerceReadinessCheck[] = [
        checkoutFlowMode === 'whatsapp_assisted'
            ? {
                  id: 'online_checkout',
                  title: 'Finalização de compra online direta',
                  status: 'blocked',
                  impact: 'shopping_ads',
                  affectedCount: totalActive,
                  summary:
                      'O fluxo atual registra o pedido e direciona o pagamento para atendimento via WhatsApp. Isso atende à operação assistida atual, mas infringe a política do Google Shopping Ads que exige conclusão de pagamento online no site.',
                  recommendation:
                      'Antes de investir em Shopping Ads pagos, manter o WhatsApp como canal opcional e disponibilizar checkout online direto (ex.: Pix automático/cartão no site) sem remover o histórico atual.',
              }
            : {
                  id: 'online_checkout',
                  title: 'Finalização de compra online direta',
                  status: 'ready',
                  impact: 'shopping_ads',
                  affectedCount: 0,
                  summary: 'Fluxo de checkout online direto habilitado para conclusão no próprio site.',
                  recommendation: 'Monitorar taxa de conclusão e consistência com o feed XML.',
              },
        {
            id: 'price_transparency',
            title: 'Transparência e consistência de preços (BRL)',
            status:
                invalidPriceCount > 0
                    ? 'blocked'
                    : pixDivergentCount > 0
                      ? 'warning'
                      : 'ready',
            impact: 'both',
            affectedCount: invalidPriceCount > 0 ? invalidPriceCount : pixDivergentCount,
            summary:
                invalidPriceCount > 0
                    ? `${invalidPriceCount} produto(s) com preço inválido ou divergente no diagnóstico comercial.`
                    : pixDivergentCount > 0
                      ? `${pixDivergentCount} produto(s) possuem preço PIX menor que o valor padrão publicado no feed/Schema.`
                      : 'Preços do feed XML e Schema.org consistentes com o catálogo.',
            recommendation:
                pixDivergentCount > 0
                    ? 'Garantir que o valor publicado no feed XML corresponda ao valor principal exibido na página do produto e que eventual desconto no PIX esteja claro como condição de pagamento.'
                    : 'Manter validação automática de promoções programadas.',
        },
        {
            id: 'shipping_disclosure',
            title: 'Divulgação de frete e realidade logística',
            status:
                incompleteShippingCount > 0
                    ? 'blocked'
                    : manualShippingCount > 0 || missingDimensionsOrWeightCount > 0
                      ? 'warning'
                      : 'ready',
            impact: 'both',
            affectedCount:
                incompleteShippingCount > 0
                    ? incompleteShippingCount
                    : Math.max(manualShippingCount, missingDimensionsOrWeightCount),
            summary:
                incompleteShippingCount > 0
                    ? `${incompleteShippingCount} produto(s) com erro de tarifa, prazo de trânsito ou dimensões inválidas.`
                    : manualShippingCount > 0
                      ? `${manualShippingCount} produto(s) operam com frete em cotação manual (Schema.org e XML omitem tarifa incompleta intencionalmente, preservando transparência sem inventar valores).`
                      : 'Todos os produtos ativos possuem modalidade logística completa sem valores fictícios.',
            recommendation:
                'Para campanhas pagas futuras no Google Shopping, configurar tabela regional validada no Merchant Center (ou SuperFrete validado) mantendo cotação manual onde necessário.',
        },
        {
            id: 'return_policy_alignment',
            title: 'Alinhamento da política de devolução e reembolso',
            status: hasReturnPolicyPage ? 'ready' : 'blocked',
            impact: 'both',
            affectedCount: hasReturnPolicyPage ? 0 : totalActive,
            summary: hasReturnPolicyPage
                ? 'Schema.org diferencia automaticamente itens elegíveis (7 dias — arrependimento) das 4 máscaras personalizadas sob encomenda (devolução apenas por defeito/vício, conforme /devolucao-e-reembolso).'
                : 'Página de política de devolução não confirmada.',
            recommendation:
                'Manter alinhamento entre /devolucao-e-reembolso e política cadastrada no painel do Google Merchant Center.',
        },
        {
            id: 'availability_and_handling',
            title: 'Disponibilidade comercial e prazo de fabricação',
            status: availabilityErrorCount > 0 ? 'blocked' : 'ready',
            impact: 'both',
            affectedCount: availabilityErrorCount,
            summary:
                availabilityErrorCount > 0
                    ? `${availabilityErrorCount} produto(s) com inconsistência entre estoque real, modalidade Sob Encomenda e availability_date.`
                    : 'Separação entre fabricação sob encomenda (in_stock + handling_time) e backorder/preorder consistente em todo o catálogo.',
            recommendation:
                'Preservar a regra atual sem gerar datas fictícias de disponibilidade.',
        },
        {
            id: 'brand_and_identifiers',
            title: 'Marca, GTIN, MPN e integridade cadastral',
            status:
                missingOrUnverifiedIdentifiersCount > 0 ? 'warning' : 'ready',
            impact: 'both',
            affectedCount: missingOrUnverifiedIdentifiersCount,
            summary:
                missingOrUnverifiedIdentifiersCount > 0
                    ? `${missingOrUnverifiedIdentifiersCount} produto(s) ainda possuem marca ou identificadores pendentes de revisão cadastral.`
                    : 'Marca e identificadores comerciais verificados sem dados inventados.',
            recommendation:
                'Preencher GTIN/EAN real apenas quando existir no produto físico; manter MPN real e identifier_exists conforme matriz.',
        },
        {
            id: 'https_and_store_policies',
            title: 'Domínio canônico HTTPS e páginas institucionais',
            status:
                hasHttpsCanonical && hasPrivacyPolicyPage && hasContactPage ? 'ready' : 'blocked',
            impact: 'both',
            affectedCount:
                hasHttpsCanonical && hasPrivacyPolicyPage && hasContactPage ? 0 : 1,
            summary:
                hasHttpsCanonical && hasPrivacyPolicyPage && hasContactPage
                    ? `Domínio canônico ${appUrl} em HTTPS com páginas institucionais de privacidade, troca/devolução e contato ativas.`
                    : 'Domínio HTTPS ou página institucional obrigatória pendente.',
            recommendation:
                'Manter URLs canônicas, sitemap e dados de contato do rodapé sincronizados com a conta do Merchant Center.',
        },
    ];

    const weights: Record<CommerceReadinessCheck['status'], number> = {
        ready: 100,
        warning: 65,
        blocked: 20,
    };

    const overallScore = Math.round(
        checks.reduce((acc, item) => acc + weights[item.status], 0) / checks.length
    );

    const resolveOverallForImpact = (impactFilter: 'free_listings' | 'shopping_ads'): CommerceReadinessStatus => {
        const relevant = checks.filter(
            (check) => check.impact === 'both' || check.impact === impactFilter
        );
        if (relevant.some((check) => check.status === 'blocked')) return 'blocked';
        if (relevant.some((check) => check.status === 'warning')) return 'warning';
        return 'ready';
    };

    return {
        evaluatedAt: now.toISOString(),
        checkoutFlowMode,
        overallScore,
        freeListingsReadiness: resolveOverallForImpact('free_listings'),
        shoppingAdsReadiness: resolveOverallForImpact('shopping_ads'),
        totalProducts: catalogDiagnostic.totalProducts,
        eligibleFeedCount: catalogDiagnostic.eligibleCount,
        manualShippingCount,
        checks,
    };
}
