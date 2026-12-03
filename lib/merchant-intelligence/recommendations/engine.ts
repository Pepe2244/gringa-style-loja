/**
 * Merchant 3.0 Beta — Motor de Recomendações Determinístico (puro, sem I/O, Workers-safe).
 *
 * Princípios:
 * - Nunca altera o catálogo local ou feeds (somente leitura / geração de achados).
 * - Nunca inventa percentuais de impacto em vendas, cliques ou ranqueamento.
 * - Preserva decisões humanas (acknowledged / ignored) entre execuções.
 * - Idempotente e determinístico em ordenação, deduplicação e chaves estáveis.
 */
import type {
    Recommendation,
    RecommendationEffort,
    RecommendationSeverity,
    RecommendationState,
} from '../types.ts';
import { stableHash128 } from '../history/hash.ts';
import type { RecommendationRuleInput, StoredRecommendation } from './rule-input.ts';
import { RULES, type RecommendationRule } from './rules.ts';

export const STABLE_KEY_PATTERN = /^[A-Za-z0-9:_.\-|]{1,200}$/;
export const STABLE_KEY_MAX_LENGTH = 200;
export const MIN_IGNORE_REASON_LENGTH = 10;
export const MAX_IGNORE_REASON_LENGTH = 500;

export const SEVERITY_BASE_PRIORITY: Readonly<Record<RecommendationSeverity, number>> = {
    critical: 100,
    high: 75,
    medium: 50,
    low: 25,
    info: 10,
};

export const EFFORT_PRIORITY_BONUS: Readonly<Record<RecommendationEffort, number>> = {
    minutes: 15,
    hours: 8,
    days: 2,
    unknown: 0,
};

const SEVERITY_RANK: Readonly<Record<RecommendationSeverity, number>> = {
    info: 1,
    low: 2,
    medium: 3,
    high: 4,
    critical: 5,
};

function sanitizeSegment(raw: string, fallback: string): string {
    const cleaned = raw
        .trim()
        .replace(/[^A-Za-z0-9_.\-|]+/g, '_')
        .replace(/^_+|_+$/g, '');
    return cleaned.length > 0 ? cleaned : fallback;
}

/**
 * Constrói uma chave estável determinística que atende estritamente `/^[A-Za-z0-9:_.\-|]{1,200}$/`.
 * Formato padrão: `rec:${productId}:${cleanRuleId}:${cleanScope}`.
 * Se exceder 200 caracteres, trunca com sufixo determinístico `stableHash128`.
 */
export function buildRecommendationStableKey(productId: number, ruleId: string, scopeKey: string): string {
    const safeProductId = Number.isFinite(productId) ? String(Math.trunc(productId)) : '0';
    const cleanProductId = sanitizeSegment(safeProductId, '0');
    const cleanRuleId = sanitizeSegment(ruleId, 'rule');
    const cleanScope = sanitizeSegment(scopeKey, 'scope');
    const rawKey = `rec:${cleanProductId}:${cleanRuleId}:${cleanScope}`;

    if (rawKey.length <= STABLE_KEY_MAX_LENGTH) {
        return rawKey;
    }

    const suffix = stableHash128(`${productId}|${ruleId}|${scopeKey}`);
    const prefixMax = STABLE_KEY_MAX_LENGTH - suffix.length - 1; // reserva 1 char para ':'
    const prefix = rawKey.slice(0, prefixMax).replace(/:+$/, '');
    return `${prefix}:${suffix}`;
}

/**
 * Calcula prioridade determinística (maior = mais urgente).
 * Base por severidade (critical=100, high=75, medium=50, low=25, info=10)
 * + bônus de esforço (minutes=+15, hours=+8, days=+2, unknown=+0).
 */
export function computeRecommendationPriority(
    severity: RecommendationSeverity,
    effort: RecommendationEffort,
): number {
    return SEVERITY_BASE_PRIORITY[severity] + EFFORT_PRIORITY_BONUS[effort];
}

function compareRecommendations(a: Pick<Recommendation, 'priority' | 'stableKey'>, b: Pick<Recommendation, 'priority' | 'stableKey'>): number {
    return b.priority - a.priority || a.stableKey.localeCompare(b.stableKey);
}

/**
 * Avalia todas as regras aplicáveis, deduplica por `stableKey` e ordena deterministicamente
 * por `priority DESC, stableKey ASC`.
 */
export function evaluateRecommendations(
    input: RecommendationRuleInput,
    nowIso: string,
    rules: readonly RecommendationRule[] = RULES,
): Recommendation[] {
    const parsedNow = Date.parse(nowIso);
    const nowMs = Number.isNaN(parsedNow) ? 0 : parsedNow;
    const byKey = new Map<string, Recommendation>();

    for (const rule of rules) {
        const findings = rule.evaluate(input, nowMs);
        for (const f of findings) {
            const stableKey = buildRecommendationStableKey(input.productId, rule.ruleId, f.scopeKey);
            const priority = computeRecommendationPriority(f.severity, f.effort);
            const candidate: Recommendation = {
                stableKey,
                ruleId: rule.ruleId,
                productId: input.productId,
                category: rule.category,
                severity: f.severity,
                priority,
                state: 'open',
                source: f.source,
                evidence: f.evidence.map((e) => ({ ...e })),
                explanation: f.explanation,
                qualitativeImpact: f.qualitativeImpact,
                effort: f.effort,
                firstDetectedAt: nowIso,
                updatedAt: nowIso,
                acknowledgedAt: null,
                acknowledgedBy: null,
                ignoredAt: null,
                ignoredBy: null,
                ignoreReason: null,
                resolvedAt: null,
            };

            const existing = byKey.get(stableKey);
            if (!existing || candidate.priority > existing.priority) {
                byKey.set(stableKey, candidate);
            }
        }
    }

    return Array.from(byKey.values()).sort(compareRecommendations);
}

export interface ReconcileRecommendationsParams {
    current: readonly Recommendation[];
    existing: readonly StoredRecommendation[];
    nowIso: string;
    /**
     * F04: Optional set of stableKeys whose resolution is proven by sufficient evidence.
     * When omitted (legacy callers), absent open/acknowledged recommendations resolve as before.
     * When provided, ONLY keys in this set auto-resolve; others are preserved untouched.
     */
    resolvableStableKeys?: ReadonlySet<string>;
}

export interface ReconcileRecommendationsResult {
    merged: StoredRecommendation[];
    created: StoredRecommendation[];
    resolved: StoredRecommendation[];
    reopened: StoredRecommendation[];
    preserved: StoredRecommendation[];
}

function cloneStored(rec: StoredRecommendation): StoredRecommendation {
    return {
        ...rec,
        evidence: rec.evidence.map((e) => ({ ...e })),
    };
}

/**
 * Reconcilia recomendações recém-avaliadas com o histórico persistido.
 *
 * Garantias:
 * - Idempotente e deduplicada por `stableKey`.
 * - Preserva decisões humanas: `acknowledged` permanece `acknowledged`; `ignored` permanece `ignored`
 *   (nunca descarta `ignoreReason` silenciosamente; se severidade escalar acima de `ignoredAtSeverity`,
 *   registra nota explícita mantendo a decisão humana).
 * - Quando um achado desaparece: `open`/`acknowledged` transita para `resolved` (`resolvedAt = nowIso`);
 *   `ignored` permanece preservado; `resolved` já encerrado permanece preservado sem duplicação.
 * - Quando um achado previamente `resolved` reaparece: reabre para `open` e incrementa `reopenCount`.
 */
export function reconcileRecommendations(params: ReconcileRecommendationsParams): ReconcileRecommendationsResult {
    const { current, existing, nowIso, resolvableStableKeys } = params;

    const currentByKey = new Map<string, Recommendation>();
    for (const rec of current) {
        const prev = currentByKey.get(rec.stableKey);
        if (!prev || rec.priority > prev.priority) {
            currentByKey.set(rec.stableKey, rec);
        }
    }

    const existingByKey = new Map<string, StoredRecommendation>();
    for (const rec of existing) {
        const prev = existingByKey.get(rec.stableKey);
        if (!prev || Date.parse(rec.updatedAt) >= Date.parse(prev.updatedAt)) {
            existingByKey.set(rec.stableKey, rec);
        }
    }

    const merged: StoredRecommendation[] = [];
    const created: StoredRecommendation[] = [];
    const resolved: StoredRecommendation[] = [];
    const reopened: StoredRecommendation[] = [];
    const preserved: StoredRecommendation[] = [];

    for (const [key, cur] of currentByKey.entries()) {
        const prev = existingByKey.get(key);

        if (!prev) {
            const item: StoredRecommendation = {
                ...cur,
                evidence: cur.evidence.map((e) => ({ ...e })),
                state: 'open',
                firstDetectedAt: cur.firstDetectedAt || nowIso,
                updatedAt: nowIso,
                acknowledgedAt: null,
                acknowledgedBy: null,
                ignoredAt: null,
                ignoredBy: null,
                ignoreReason: null,
                resolvedAt: null,
                ignoredAtSeverity: null,
                note: null,
                reopenCount: 0,
            };
            created.push(item);
            merged.push(item);
            continue;
        }

        const refreshedBase: StoredRecommendation = {
            ...prev,
            ruleId: cur.ruleId,
            productId: cur.productId,
            category: cur.category,
            severity: cur.severity,
            priority: cur.priority,
            source: cur.source,
            evidence: cur.evidence.map((e) => ({ ...e })),
            explanation: cur.explanation,
            qualitativeImpact: cur.qualitativeImpact,
            effort: cur.effort,
            firstDetectedAt: prev.firstDetectedAt,
            updatedAt: nowIso,
            reopenCount: prev.reopenCount ?? 0,
        };

        if (prev.state === 'resolved') {
            const nextReopenCount = (prev.reopenCount ?? 0) + 1;
            const item: StoredRecommendation = {
                ...refreshedBase,
                state: 'open',
                resolvedAt: null,
                acknowledgedAt: null,
                acknowledgedBy: null,
                ignoredAt: null,
                ignoredBy: null,
                ignoreReason: null,
                ignoredAtSeverity: null,
                reopenCount: nextReopenCount,
                note: `Reaberta em ${nowIso} após nova detecção (ocorrência #${nextReopenCount}).`,
            };
            reopened.push(item);
            merged.push(item);
            continue;
        }

        if (prev.state === 'ignored') {
            const baselineSeverity = prev.ignoredAtSeverity ?? prev.severity;
            const escalated = SEVERITY_RANK[cur.severity] > SEVERITY_RANK[baselineSeverity];
            const escalationNote = escalated
                ? `Severidade escalou de ${baselineSeverity} para ${cur.severity} em ${nowIso}; decisão de ignorar preservada para revisão humana.`
                : prev.note ?? null;
            const item: StoredRecommendation = {
                ...refreshedBase,
                state: 'ignored',
                resolvedAt: null,
                ignoredAt: prev.ignoredAt,
                ignoredBy: prev.ignoredBy,
                ignoreReason: prev.ignoreReason,
                ignoredAtSeverity: baselineSeverity,
                note: escalationNote,
            };
            preserved.push(item);
            merged.push(item);
            continue;
        }

        if (prev.state === 'acknowledged') {
            const item: StoredRecommendation = {
                ...refreshedBase,
                state: 'acknowledged',
                resolvedAt: null,
                acknowledgedAt: prev.acknowledgedAt,
                acknowledgedBy: prev.acknowledgedBy,
                note: prev.note ?? null,
            };
            preserved.push(item);
            merged.push(item);
            continue;
        }

        // prev.state === 'open'
        const item: StoredRecommendation = {
            ...refreshedBase,
            state: 'open',
            resolvedAt: null,
            note: prev.note ?? null,
        };
        preserved.push(item);
        merged.push(item);
    }

    for (const [key, prev] of existingByKey.entries()) {
        if (currentByKey.has(key)) continue;

        if (prev.state === 'open' || prev.state === 'acknowledged') {
            if (resolvableStableKeys && !resolvableStableKeys.has(key)) {
                // F04: Evidence insufficient / stale / not re-evaluated — preserve open/acknowledged state.
                const item = cloneStored(prev);
                preserved.push(item);
                merged.push(item);
                continue;
            }
            const item: StoredRecommendation = {
                ...cloneStored(prev),
                state: 'resolved',
                resolvedAt: nowIso,
                updatedAt: nowIso,
                reopenCount: prev.reopenCount ?? 0,
            };
            resolved.push(item);
            merged.push(item);
            continue;
        }

        // 'ignored' e 'resolved' permanecem preservados quando o achado não está presente.
        const item = cloneStored(prev);
        preserved.push(item);
        merged.push(item);
    }

    merged.sort(compareRecommendations);
    created.sort(compareRecommendations);
    resolved.sort(compareRecommendations);
    reopened.sort(compareRecommendations);
    preserved.sort(compareRecommendations);

    return { merged, created, resolved, reopened, preserved };
}

export interface TransitionRecommendationStateResult {
    next: StoredRecommendation;
    previousState: RecommendationState;
    changed: boolean;
}

/**
 * Executa transição humana auditada de estado de uma recomendação.
 * Exige justificativa com pelo menos `MIN_IGNORE_REASON_LENGTH` (10) caracteres para `to === 'ignored'`.
 */
export function transitionRecommendationState(
    existing: StoredRecommendation,
    to: RecommendationState,
    actor: string,
    nowIso: string,
    reason?: string,
): TransitionRecommendationStateResult {
    const cleanActor = actor.trim();
    if (!cleanActor) {
        throw new Error('Ator obrigatório para transição de estado da recomendação.');
    }

    const trimmedReason = typeof reason === 'string' ? reason.trim() : '';
    if (to === 'ignored') {
        if (trimmedReason.length < MIN_IGNORE_REASON_LENGTH) {
            throw new Error(
                `Justificativa obrigatória para ignorar (mínimo de ${MIN_IGNORE_REASON_LENGTH} caracteres).`,
            );
        }
        if (trimmedReason.length > MAX_IGNORE_REASON_LENGTH) {
            throw new Error(
                `Justificativa muito longa (máximo de ${MAX_IGNORE_REASON_LENGTH} caracteres).`,
            );
        }
    }

    const previousState = existing.state;
    if (previousState === to) {
        return {
            next: cloneStored(existing),
            previousState,
            changed: false,
        };
    }

    const base = cloneStored(existing);

    if (to === 'acknowledged') {
        return {
            previousState,
            changed: true,
            next: {
                ...base,
                state: 'acknowledged',
                acknowledgedAt: nowIso,
                acknowledgedBy: cleanActor,
                ignoredAt: null,
                ignoredBy: null,
                ignoreReason: null,
                ignoredAtSeverity: null,
                resolvedAt: null,
                updatedAt: nowIso,
                note: trimmedReason || base.note || null,
            },
        };
    }

    if (to === 'ignored') {
        return {
            previousState,
            changed: true,
            next: {
                ...base,
                state: 'ignored',
                ignoredAt: nowIso,
                ignoredBy: cleanActor,
                ignoreReason: trimmedReason,
                ignoredAtSeverity: base.severity,
                resolvedAt: null,
                updatedAt: nowIso,
            },
        };
    }

    if (to === 'resolved') {
        return {
            previousState,
            changed: true,
            next: {
                ...base,
                state: 'resolved',
                resolvedAt: nowIso,
                updatedAt: nowIso,
                note: trimmedReason || base.note || null,
            },
        };
    }

    // to === 'open'
    const reopenCount = previousState === 'resolved' ? (base.reopenCount ?? 0) + 1 : base.reopenCount ?? 0;
    return {
        previousState,
        changed: true,
        next: {
            ...base,
            state: 'open',
            acknowledgedAt: null,
            acknowledgedBy: null,
            ignoredAt: null,
            ignoredBy: null,
            ignoreReason: null,
            ignoredAtSeverity: null,
            resolvedAt: null,
            updatedAt: nowIso,
            reopenCount,
            note: trimmedReason || (previousState === 'resolved' ? `Reaberta manualmente por ${cleanActor} em ${nowIso}.` : null),
        },
    };
}

/* ───────────── Extensão futura — Merchant 3.1 AI (apenas tipos/interface no Beta) ───────────── */

export interface RecommendationEnrichmentContext {
    productId: number;
    productName?: string | null;
    locale?: string;
}

export interface RecommendationEnrichmentPatch {
    explanation?: string;
    qualitativeImpact?: string;
    suggestedSteps?: string[];
    enricherId: string;
    enrichedAt: string;
}

/**
 * Contrato extensível para enriquecimento opcional no Merchant 3.1 (ex.: camada de IA).
 * No Merchant 3.0 Beta existe apenas como interface — sem chamadas externas ou dependências de LLM.
 */
export interface RecommendationEnricher {
    readonly id: string;
    enrich(
        recommendations: readonly Recommendation[],
        context: RecommendationEnrichmentContext,
    ): Promise<ReadonlyMap<string, RecommendationEnrichmentPatch>>;
}
