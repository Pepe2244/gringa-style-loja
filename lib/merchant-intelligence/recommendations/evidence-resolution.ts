/**
 * Merchant 3.0 Beta (Final Gate 1.1 — F04):
 * Per-recommendation / per-rule evidence-based resolution eligibility evaluator.
 *
 * Pure, deterministic, Workers-safe.
 * Absence of query errors or absence of findings does NOT prove a problem is resolved
 * unless the specific evidence required by that rule is present, healthy, fresh,
 * complete, and covers the relevant product/context/country.
 */
import type { NormalizedGoogleStatus, RecommendationRuleInput, StoredRecommendation } from './rule-input.ts';

export type RecommendationEvidenceStatus =
    | 'problem_confirmed'
    | 'proven_resolved'
    | 'not_reevaluated'
    | 'evidence_unknown'
    | 'evidence_stale';

export interface RecommendationSourceHealth {
    policiesQueryFailed: boolean;
    statusQueryFailed: boolean;
    issuesQueryFailed: boolean;
    integrationQueryFailed: boolean;
    syncJobsQueryFailed: boolean;
}

export interface ProductGoogleSyncEvidence {
    /** Product row exists in merchant_product_status. */
    hasProductStatus: boolean;
    approvalStatus: NormalizedGoogleStatus;
    /** ISO timestamp of last_google_sync_at for this product. */
    observedAt: string | null;
    /** Observed reporting contexts from destination_statuses (e.g. FREE_LISTINGS). */
    observedContexts: readonly string[];
    /** Observed ISO-2 countries from destination_statuses (e.g. BR). */
    observedCountries: readonly string[];
    /** Last readonly_pull sync job status ('succeeded' | 'partial' | ...). */
    lastSyncJobStatus: string | null;
    /** Whether the last sync job completed cleanly without truncation/projection/malformed entries. */
    responseComplete: boolean | null;
    /** Count of malformed product entries in the last sync job (null = unknown). */
    malformedEntriesInLastSync: number | null;
    /** Max age in days before Google evidence is considered stale (default 7). */
    staleAfterDays?: number;
}

export interface RecommendationEvidenceContext {
    nowIso: string;
    productPresentInCatalog: boolean;
    health: RecommendationSourceHealth;
    googleSync: ProductGoogleSyncEvidence;
    ruleInput: RecommendationRuleInput;
}

export interface RecommendationResolutionDecision {
    stableKey: string;
    ruleId: string;
    status: RecommendationEvidenceStatus;
    canAutoResolve: boolean;
    reason: string;
}

const DAY_MS = 86_400_000;

function isFreshTimestamp(observedAt: string | null | undefined, nowMs: number, maxDays: number): boolean | null {
    if (!observedAt) return null;
    const obsMs = Date.parse(observedAt);
    if (!Number.isFinite(obsMs) || !Number.isFinite(nowMs)) return null;
    const ageDays = Math.floor((nowMs - obsMs) / DAY_MS);
    return ageDays >= 0 && ageDays < maxDays;
}

function evaluateGoogleEvidence(
    ctx: RecommendationEvidenceContext,
    requireDestinationContext: boolean
): { ok: true } | { ok: false; status: 'evidence_unknown' | 'evidence_stale'; reason: string } {
    const { health, googleSync } = ctx;

    if (
        health.statusQueryFailed ||
        health.issuesQueryFailed ||
        health.integrationQueryFailed ||
        health.syncJobsQueryFailed
    ) {
        return {
            ok: false,
            status: 'evidence_unknown',
            reason: 'Falha ao consultar fontes do Google Merchant (status, issues, integração ou sync jobs).',
        };
    }

    if (
        !googleSync.hasProductStatus ||
        googleSync.approvalStatus === 'not_synced' ||
        googleSync.approvalStatus === 'unknown'
    ) {
        return {
            ok: false,
            status: 'evidence_unknown',
            reason: 'Produto ausente ou sem status conhecido em merchant_product_status.',
        };
    }

    if (
        googleSync.responseComplete !== true ||
        googleSync.lastSyncJobStatus !== 'succeeded' ||
        (googleSync.malformedEntriesInLastSync ?? 0) > 0
    ) {
        return {
            ok: false,
            status: 'evidence_stale',
            reason: 'Último job de sincronização incompleto, parcial ou com entradas malformadas.',
        };
    }

    const nowMs = Date.parse(ctx.nowIso);
    const maxDays = googleSync.staleAfterDays ?? ctx.ruleInput.staleAfterDays ?? 7;
    const fresh = isFreshTimestamp(googleSync.observedAt, nowMs, maxDays);
    if (fresh === null) {
        return {
            ok: false,
            status: 'evidence_unknown',
            reason: 'Timestamp de observação do Google Merchant ausente ou inválido.',
        };
    }
    if (!fresh) {
        return {
            ok: false,
            status: 'evidence_stale',
            reason: `Evidência do Google Merchant desatualizada (limite de ${maxDays} dias).`,
        };
    }

    if (requireDestinationContext) {
        if (googleSync.observedContexts.length === 0 || googleSync.observedCountries.length === 0) {
            return {
                ok: false,
                status: 'evidence_unknown',
                reason: 'Contexto de exibição ou país não observado em destination_statuses para comprovar resolução.',
            };
        }
    }

    return { ok: true };
}

/**
 * Evaluates whether a single existing recommendation can be safely auto-resolved
 * when it did not fire in the current rule evaluation pass.
 */
export function evaluateRecommendationResolutionEligibility(
    existing: StoredRecommendation,
    currentStableKeys: ReadonlySet<string>,
    ctx: RecommendationEvidenceContext
): RecommendationResolutionDecision {
    const { stableKey, ruleId } = existing;

    if (currentStableKeys.has(stableKey)) {
        return {
            stableKey,
            ruleId,
            status: 'problem_confirmed',
            canAutoResolve: false,
            reason: 'Achado confirmado na avaliação atual.',
        };
    }

    // Human-ignored or already-resolved recommendations are never auto-resolved.
    if (existing.state === 'ignored' || existing.state === 'resolved') {
        return {
            stableKey,
            ruleId,
            status: 'not_reevaluated',
            canAutoResolve: false,
            reason: `Estado atual (${existing.state}) preservado sem auto-resolução.`,
        };
    }

    if (!ctx.productPresentInCatalog) {
        return {
            stableKey,
            ruleId,
            status: 'evidence_unknown',
            canAutoResolve: false,
            reason: 'Produto ausente no catálogo avaliado.',
        };
    }

    const input = ctx.ruleInput;

    // 1. Local catalog rules (identifiers, pricing, stock.out_of_stock, commercial_attributes, seo)
    switch (ruleId) {
        case 'identifiers.gtin_missing':
        case 'identifiers.gtin_invalid':
        case 'identifiers.mpn_missing':
        case 'identifiers.brand_missing':
            return {
                stableKey,
                ruleId,
                status: 'proven_resolved',
                canAutoResolve: true,
                reason: 'Identificadores avaliados diretamente no catálogo local.',
            };

        case 'pricing.invalid_price':
        case 'pricing.promo_inconsistent':
            if (input.pricing.price === null) {
                return {
                    stableKey,
                    ruleId,
                    status: 'evidence_unknown',
                    canAutoResolve: false,
                    reason: 'Preço do produto desconhecido (null); impossível comprovar resolução.',
                };
            }
            return {
                stableKey,
                ruleId,
                status: 'proven_resolved',
                canAutoResolve: true,
                reason: 'Preço avaliado diretamente no catálogo local.',
            };

        case 'stock.out_of_stock':
            if (input.stock.inStock === null) {
                return {
                    stableKey,
                    ruleId,
                    status: 'evidence_unknown',
                    canAutoResolve: false,
                    reason: 'Disponibilidade local desconhecida (null).',
                };
            }
            return {
                stableKey,
                ruleId,
                status: 'proven_resolved',
                canAutoResolve: true,
                reason: 'Disponibilidade avaliada diretamente no catálogo local.',
            };

        case 'stock.invalid_quantity':
            if (input.stock.quantity === null) {
                return {
                    stableKey,
                    ruleId,
                    status: 'not_reevaluated',
                    canAutoResolve: false,
                    reason: 'Quantidade numérica de estoque não foi avaliada neste ciclo.',
                };
            }
            return {
                stableKey,
                ruleId,
                status: 'proven_resolved',
                canAutoResolve: true,
                reason: 'Quantidade em estoque validada.',
            };

        case 'stock.availability_mismatch':
            if (input.stock.availabilityMismatch === null) {
                return {
                    stableKey,
                    ruleId,
                    status: 'not_reevaluated',
                    canAutoResolve: false,
                    reason: 'Comparação de disponibilidade local × Merchant não foi reavaliada neste ciclo.',
                };
            }
            {
                const googleCheck = evaluateGoogleEvidence(ctx, false);
                if (!googleCheck.ok) {
                    return {
                        stableKey,
                        ruleId,
                        status: googleCheck.status,
                        canAutoResolve: false,
                        reason: googleCheck.reason,
                    };
                }
            }
            return {
                stableKey,
                ruleId,
                status: 'proven_resolved',
                canAutoResolve: true,
                reason: 'Disponibilidade local × Merchant comprovadamente consistente.',
            };

        case 'commercial_attributes.missing':
            if (input.missingCommercialAttributes === null) {
                return {
                    stableKey,
                    ruleId,
                    status: 'not_reevaluated',
                    canAutoResolve: false,
                    reason: 'Atributos comerciais não foram reavaliados neste ciclo.',
                };
            }
            return {
                stableKey,
                ruleId,
                status: 'proven_resolved',
                canAutoResolve: true,
                reason: 'Atributos comerciais avaliados no catálogo local.',
            };

        case 'seo.title_short':
            if (input.seo.titleLength === null) {
                return {
                    stableKey,
                    ruleId,
                    status: 'evidence_unknown',
                    canAutoResolve: false,
                    reason: 'Tamanho do título desconhecido.',
                };
            }
            return {
                stableKey,
                ruleId,
                status: 'proven_resolved',
                canAutoResolve: true,
                reason: 'Título avaliado no catálogo local.',
            };

        case 'seo.description_short':
            if (input.seo.descriptionLength === null) {
                return {
                    stableKey,
                    ruleId,
                    status: 'evidence_unknown',
                    canAutoResolve: false,
                    reason: 'Tamanho da descrição desconhecido.',
                };
            }
            return {
                stableKey,
                ruleId,
                status: 'proven_resolved',
                canAutoResolve: true,
                reason: 'Descrição avaliada no catálogo local.',
            };

        case 'seo.image_missing':
            if (input.seo.imageCount === null) {
                return {
                    stableKey,
                    ruleId,
                    status: 'evidence_unknown',
                    canAutoResolve: false,
                    reason: 'Contagem de imagens desconhecida.',
                };
            }
            return {
                stableKey,
                ruleId,
                status: 'proven_resolved',
                canAutoResolve: true,
                reason: 'Imagens avaliadas no catálogo local.',
            };

        // 2. Logistics / shipping rules
        case 'logistics.weight_missing':
        case 'logistics.dimensions_missing':
        case 'logistics.invalid_fields':
        case 'logistics.manual_shipping':
        case 'logistics.fallback_in_use':
            if (ctx.health.policiesQueryFailed) {
                return {
                    stableKey,
                    ruleId,
                    status: 'evidence_unknown',
                    canAutoResolve: false,
                    reason: 'Consulta de shipping_policies falhou; evidência logística indisponível.',
                };
            }
            if (input.shipping === null) {
                return {
                    stableKey,
                    ruleId,
                    status: 'not_reevaluated',
                    canAutoResolve: false,
                    reason: 'Diagnóstico logístico não foi avaliado neste ciclo.',
                };
            }
            return {
                stableKey,
                ruleId,
                status: 'proven_resolved',
                canAutoResolve: true,
                reason: 'Diagnóstico logístico completo e saudável.',
            };

        // 3. External / deferred evaluators (never auto-resolved when null)
        case 'schema_org.issues':
            if (input.schemaOrgIssues === null) {
                return {
                    stableKey,
                    ruleId,
                    status: 'not_reevaluated',
                    canAutoResolve: false,
                    reason: 'Auditoria schema.org não foi executada neste ciclo.',
                };
            }
            return {
                stableKey,
                ruleId,
                status: 'proven_resolved',
                canAutoResolve: true,
                reason: 'Auditoria schema.org reavaliada sem achados.',
            };

        case 'commerce_readiness.blockers':
            if (input.commerceReadiness === null || input.commerceReadiness.ready === null) {
                return {
                    stableKey,
                    ruleId,
                    status: 'not_reevaluated',
                    canAutoResolve: false,
                    reason: 'Commerce readiness por produto não foi reavaliado neste ciclo.',
                };
            }
            return {
                stableKey,
                ruleId,
                status: 'proven_resolved',
                canAutoResolve: true,
                reason: 'Commerce readiness reavaliado sem bloqueios.',
            };

        // 4. Google Merchant Center status & freshness rules
        case 'merchant_center.disapproved':
        case 'merchant_center.limited':
        case 'merchant_center.pending': {
            const googleCheck = evaluateGoogleEvidence(ctx, true);
            if (!googleCheck.ok) {
                return {
                    stableKey,
                    ruleId,
                    status: googleCheck.status,
                    canAutoResolve: false,
                    reason: googleCheck.reason,
                };
            }
            return {
                stableKey,
                ruleId,
                status: 'proven_resolved',
                canAutoResolve: true,
                reason: 'Evidência Google Merchant fresca, completa e com contexto/país observados.',
            };
        }

        case 'data_quality.stale': {
            const googleCheck = evaluateGoogleEvidence(ctx, false);
            if (!googleCheck.ok) {
                return {
                    stableKey,
                    ruleId,
                    status: googleCheck.status,
                    canAutoResolve: false,
                    reason: googleCheck.reason,
                };
            }
            return {
                stableKey,
                ruleId,
                status: 'proven_resolved',
                canAutoResolve: true,
                reason: 'Dados do Google Merchant atualizados e completos.',
            };
        }

        case 'data_quality.low_confidence':
            if (
                ctx.health.policiesQueryFailed ||
                ctx.health.statusQueryFailed ||
                ctx.health.issuesQueryFailed ||
                input.confidence === null ||
                input.confidence.score === null
            ) {
                return {
                    stableKey,
                    ruleId,
                    status: 'evidence_unknown',
                    canAutoResolve: false,
                    reason: 'Confiança dos dados não pôde ser comprovada devido a falhas ou ausência de score.',
                };
            }
            return {
                stableKey,
                ruleId,
                status: 'proven_resolved',
                canAutoResolve: true,
                reason: 'Score de confiança reavaliado acima do limiar com fontes saudáveis.',
            };

        default:
            return {
                stableKey,
                ruleId,
                status: 'not_reevaluated',
                canAutoResolve: false,
                reason: `Regra '${ruleId}' sem contrato de evidência comprovada para auto-resolução.`,
            };
    }
}

/**
 * Evaluates all existing recommendations for one product and returns the exact set
 * of stableKeys whose resolution is proven by sufficient evidence, along with per-item decisions.
 */
export function collectResolvableRecommendationKeys(
    existingForProduct: readonly StoredRecommendation[],
    currentStableKeys: ReadonlySet<string>,
    ctx: RecommendationEvidenceContext
): {
    resolvableKeys: Set<string>;
    decisions: RecommendationResolutionDecision[];
} {
    const resolvableKeys = new Set<string>();
    const decisions: RecommendationResolutionDecision[] = [];

    for (const rec of existingForProduct) {
        const decision = evaluateRecommendationResolutionEligibility(rec, currentStableKeys, ctx);
        decisions.push(decision);
        if (decision.canAutoResolve) {
            resolvableKeys.add(rec.stableKey);
        }
    }

    return { resolvableKeys, decisions };
}
