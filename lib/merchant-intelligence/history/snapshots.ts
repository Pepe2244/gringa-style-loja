/**
 * Merchant 3.0 Beta — snapshots históricos, comparação e retenção (puro/determinístico).
 */
import type { ProductSnapshotInput, SnapshotTrend } from '../types.ts';
import { commercialComparison } from '../../merchant-rc/commercial-comparability.ts';
import { canonicalJson, sha256Hex } from './hash.ts';

/** Variação mínima (pontos) para considerar melhora/piora. */
export const TREND_EPSILON = 1;

export interface ProductSnapshot {
    productId: number;
    capturedAt: string; // ISO
    contentHash: string;
    technicalFormulaVersion: string;
    technicalScore: number | null;
    technicalStatus: string;
    confidenceFormulaVersion: string;
    confidenceScore: number | null;
    confidenceStatus: string;
    commercialFormulaVersion: string;
    commercialScore: number | null;
    recommendationKeys: string[]; // ordenadas
    /** Payload completo opcional (persistência decide). */
    payload: ProductSnapshotInput;
}

/** Conteúdo canônico: exclui campos voláteis (calculatedAt, observedAt, capturedAt). */
export function snapshotContent(input: ProductSnapshotInput): unknown {
    return {
        productId: input.productId,
        technical: {
            formulaVersion: input.technical.formulaVersion,
            status: input.technical.status,
            score: input.technical.score,
            coverage: input.technical.coverage,
            dimensions: [...input.technical.dimensions]
                .map((d) => ({ id: d.id, score: d.score, coverage: d.coverage, effectiveWeight: d.effectiveWeight }))
                .sort((a, b) => a.id.localeCompare(b.id)),
        },
        confidence: {
            formulaVersion: input.confidence.formulaVersion,
            status: input.confidence.status,
            score: input.confidence.score,
            provisionalTechnical: input.confidence.provisionalTechnical,
        },
        commercial: {
            formulaVersion: input.commercial.formulaVersion,
            status: input.commercial.status,
            score: input.commercial.score,
            comparison: commercialComparison(input.commercial.formulaVersion, input.commercial.metricsUsed) ?? undefined,
        },
        recommendationKeys: [...input.recommendationKeys].sort(),
    };
}

export async function contentHash(input: ProductSnapshotInput): Promise<string> {
    return sha256Hex(canonicalJson(snapshotContent(input)));
}

export async function buildSnapshot(input: ProductSnapshotInput, capturedAt: string): Promise<ProductSnapshot> {
    return {
        productId: input.productId,
        capturedAt,
        contentHash: await contentHash(input),
        technicalFormulaVersion: input.technical.formulaVersion,
        technicalScore: input.technical.score,
        technicalStatus: input.technical.status,
        confidenceFormulaVersion: input.confidence.formulaVersion,
        confidenceScore: input.confidence.score,
        confidenceStatus: input.confidence.status,
        commercialFormulaVersion: input.commercial.formulaVersion,
        commercialScore: input.commercial.score,
        recommendationKeys: [...input.recommendationKeys].sort(),
        payload: input,
    };
}

export interface SnapshotDecision {
    create: boolean;
    reason: 'first' | 'content_changed' | 'identical_hash';
}

/** Dedupe: não cria novo snapshot quando o hash do conteúdo é idêntico ao mais recente. */
export function shouldCreateSnapshot(
    latest: Pick<ProductSnapshot, 'contentHash'> | null | undefined,
    candidate: Pick<ProductSnapshot, 'contentHash'>,
): SnapshotDecision {
    if (!latest) return { create: true, reason: 'first' };
    if (latest.contentHash === candidate.contentHash) return { create: false, reason: 'identical_hash' };
    return { create: true, reason: 'content_changed' };
}

export interface SnapshotComparison {
    trend: SnapshotTrend;
    /** null quando first, formula_changed ou algum score é null. */
    scoreDelta: number | null;
    confidenceDelta: number | null;
    formulaChanged: boolean;
}

function delta(a: number | null, b: number | null): number | null {
    return a === null || b === null ? null : Math.round((b - a) * 100) / 100;
}

/**
 * Compara dois snapshots. Fórmulas diferentes NUNCA são comparadas diretamente:
 * resultado é `formula_changed` sem deltas. Tendência baseia-se no score técnico.
 */
export function compareSnapshots(
    previous: ProductSnapshot | null | undefined,
    current: ProductSnapshot,
    epsilon: number = TREND_EPSILON,
): SnapshotComparison {
    if (!previous) return { trend: 'first', scoreDelta: null, confidenceDelta: null, formulaChanged: false };
    const formulaChanged =
        previous.technicalFormulaVersion !== current.technicalFormulaVersion ||
        previous.confidenceFormulaVersion !== current.confidenceFormulaVersion;
    if (formulaChanged) {
        return { trend: 'formula_changed', scoreDelta: null, confidenceDelta: null, formulaChanged: true };
    }
    const scoreDelta = delta(previous.technicalScore, current.technicalScore);
    const confidenceDelta = delta(previous.confidenceScore, current.confidenceScore);
    let trend: SnapshotTrend = 'unchanged';
    if (scoreDelta !== null) {
        if (scoreDelta >= epsilon) trend = 'improved';
        else if (scoreDelta <= -epsilon) trend = 'regressed';
    }
    return { trend, scoreDelta, confidenceDelta, formulaChanged: false };
}

/* ───────────── Retenção (free tier) ───────────── */

export interface RetentionConfig {
    /** Últimos N snapshots por produto: sempre mantidos. */
    keepLatest: number;
    /** Janela diária: mantém o último snapshot de cada dia UTC. */
    dailyDays: number;
    /** Janela semanal: mantém o último snapshot de cada semana (blocos de 7 dias UTC). */
    weeklyWeeks: number;
    /** Mantém o primeiro snapshot de cada versão de fórmula (marco de mudança). */
    keepFormulaBoundaries: boolean;
}

export const DEFAULT_RETENTION: RetentionConfig = {
    keepLatest: 5,
    dailyDays: 14,
    weeklyWeeks: 12,
    keepFormulaBoundaries: true,
};

export interface RetentionItem {
    id: string | number;
    productId: number;
    capturedAt: string;
    technicalFormulaVersion: string;
    confidenceFormulaVersion: string;
}

export interface RetentionPlan {
    keep: Array<string | number>;
    remove: Array<string | number>;
}

const DAY_MS = 86_400_000;

/**
 * Planejador determinístico. Por produto: mantém últimos N + último de cada dia (janela diária)
 * + último de cada semana (janela semanal) + primeiro de cada versão de fórmula. Resto é removido.
 * Estimativa de volume: ver docs/merchant-3-beta-recommendation-engine.md (≈31 linhas/produto no pior caso).
 */
export function planRetention(
    items: RetentionItem[],
    now: string,
    config: RetentionConfig = DEFAULT_RETENTION,
): RetentionPlan {
    const nowMs = Date.parse(now);
    const byProduct = new Map<number, RetentionItem[]>();
    for (const it of items) {
        const arr = byProduct.get(it.productId) ?? [];
        arr.push(it);
        byProduct.set(it.productId, arr);
    }
    const keep = new Set<string | number>();
    for (const list of byProduct.values()) {
        // mais recente primeiro; desempate por id (determinístico)
        const sorted = [...list].sort(
            (a, b) => Date.parse(b.capturedAt) - Date.parse(a.capturedAt) || String(b.id).localeCompare(String(a.id)),
        );
        sorted.slice(0, Math.max(0, config.keepLatest)).forEach((s) => keep.add(s.id));
        const seenDay = new Set<number>();
        const seenWeek = new Set<number>();
        for (const s of sorted) {
            const t = Date.parse(s.capturedAt);
            const ageDays = Math.floor((nowMs - t) / DAY_MS);
            if (ageDays < 0) continue;
            const dayBucket = Math.floor(t / DAY_MS);
            const weekBucket = Math.floor(dayBucket / 7);
            if (ageDays < config.dailyDays && !seenDay.has(dayBucket)) {
                seenDay.add(dayBucket);
                keep.add(s.id);
            }
            if (ageDays < config.weeklyWeeks * 7 && !seenWeek.has(weekBucket)) {
                seenWeek.add(weekBucket);
                keep.add(s.id);
            }
        }
        if (config.keepFormulaBoundaries) {
            const seenFormula = new Set<string>();
            for (const s of [...sorted].reverse()) {
                const k = `${s.technicalFormulaVersion}|${s.confidenceFormulaVersion}`;
                if (!seenFormula.has(k)) {
                    seenFormula.add(k);
                    keep.add(s.id);
                }
            }
        }
    }
    const keepArr: Array<string | number> = [];
    const removeArr: Array<string | number> = [];
    for (const it of [...items].sort((a, b) => String(a.id).localeCompare(String(b.id)))) {
        (keep.has(it.id) ? keepArr : removeArr).push(it.id);
    }
    return { keep: keepArr, remove: removeArr };
}
