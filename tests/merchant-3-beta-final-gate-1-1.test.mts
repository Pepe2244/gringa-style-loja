import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
    executeMerchantReadOnlySync,
    type MerchantSyncPersistenceAdapter,
    type SyncClaimedJobRow,
    type SyncIntegrationRow,
} from '../lib/merchant-sync-executor.ts';
import { buildCountryReconciliationPlan } from '../lib/merchant-intelligence/reconciliation/country.ts';
import { buildGranularReconciliationPlan } from '../lib/merchant-sync-core.ts';
import {
    collectResolvableRecommendationKeys,
    evaluateRecommendationResolutionEligibility,
    reconcileRecommendations,
    type RecommendationEvidenceContext,
    type RecommendationRuleInput,
    type StoredRecommendation,
} from '../lib/merchant-intelligence/recommendations/index.ts';
import {
    checkAdminQuoteRouteRateLimit,
    checkProviderQuoteBudget,
    createCorreiosAdapter,
    createInFlightQuoteDeduplicator,
    createMemoryQuoteCacheStorage,
    createSuperFreteAdapter,
    getOrFetchShippingQuote,
    resetQuoteProtectionStateForTests,
    ShippingQuoteRateLimitError,
    type FetchLike,
    type ShippingProviderAdapter,
} from '../lib/merchant-intelligence/shipping/index.ts';

const CONTAINER_NAME = process.env.MERCHANT_BETA_PG_CONTAINER || 'beta-db-agent1';
const RESULT_PREFIX = 'RESULT_JSON:';
const PG_LOCK_PATH = path.join(os.tmpdir(), 'gringa-merchant-beta-pg-test.lock');

async function withPgProcessLock<T>(fn: () => Promise<T>): Promise<T> {
    const deadline = Date.now() + 90_000;
    let fd: number | null = null;
    while (fd === null) {
        try {
            fd = fs.openSync(PG_LOCK_PATH, 'wx');
            fs.writeFileSync(fd, `${process.pid}:${Date.now()}`);
        } catch (err) {
            const code = (err as NodeJS.ErrnoException)?.code;
            if (code !== 'EEXIST') throw err;
            try {
                const stat = fs.statSync(PG_LOCK_PATH);
                if (Date.now() - stat.mtimeMs > 120_000) {
                    fs.unlinkSync(PG_LOCK_PATH);
                    continue;
                }
            } catch {
                // lock vanished
            }
            if (Date.now() > deadline) {
                throw new Error(`Timeout aguardando lock de exclusividade do container PostgreSQL ${CONTAINER_NAME}.`);
            }
            await new Promise((r) => setTimeout(r, 50));
        }
    }
    try {
        return await fn();
    } finally {
        try {
            fs.closeSync(fd);
        } catch {
            // ignore
        }
        try {
            fs.unlinkSync(PG_LOCK_PATH);
        } catch {
            // ignore
        }
    }
}

function sqlLiteral(value: string): string {
    return `'${value.replace(/'/g, "''")}'`;
}

function sqlJsonb(value: unknown): string {
    return `${sqlLiteral(JSON.stringify(value))}::jsonb`;
}

function runPgSql(sql: string, timeoutMs = 25_000): string {
    const res = spawnSync(
        'docker',
        [
            'exec',
            '-i',
            CONTAINER_NAME,
            'psql',
            '-U',
            'postgres',
            '-d',
            'postgres',
            '-t',
            '-A',
            '-v',
            'ON_ERROR_STOP=1',
        ],
        { input: sql, encoding: 'utf8', timeout: timeoutMs }
    );
    if (res.error) throw new Error(`Erro ao invocar docker exec: ${res.error.message}`);
    if (res.status !== 0) {
        throw new Error(`psql falhou (exit ${res.status}):\nSTDERR: ${res.stderr}\nSTDOUT: ${res.stdout}`);
    }
    return res.stdout || '';
}

function runPgSqlAsync(sql: string): Promise<string> {
    return new Promise((resolve, reject) => {
        const child = spawn('docker', [
            'exec',
            '-i',
            CONTAINER_NAME,
            'psql',
            '-U',
            'postgres',
            '-d',
            'postgres',
            '-t',
            '-A',
            '-v',
            'ON_ERROR_STOP=1',
        ]);
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (chunk) => {
            stdout += String(chunk);
        });
        child.stderr.on('data', (chunk) => {
            stderr += String(chunk);
        });
        child.on('error', reject);
        child.on('close', (code) => {
            if (code !== 0) {
                reject(new Error(`psql async falhou (exit ${code}):\nSTDERR: ${stderr}\nSTDOUT: ${stdout}`));
                return;
            }
            resolve(stdout);
        });
        child.stdin.write(sql);
        child.stdin.end();
    });
}

function parsePgJson<T>(out: string): T {
    const line = out
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l.startsWith(RESULT_PREFIX));
    assert.ok(line, `Esperado marcador ${RESULT_PREFIX} na saída do psql. Saída:\n${out}`);
    return JSON.parse(line.slice(RESULT_PREFIX.length)) as T;
}

function runPgJsonQuery<T>(sql: string, timeoutMs = 25_000): T {
    return parsePgJson<T>(runPgSql(sql, timeoutMs));
}

function assertPgReady(): void {
    const res = spawnSync(
        'docker',
        ['exec', '-i', CONTAINER_NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-t', '-A', '-c', 'SELECT 1;'],
        { encoding: 'utf8', timeout: 8000 }
    );
    if (res.error || res.status !== 0) {
        assert.fail(
            `PostgreSQL container ${CONTAINER_NAME} indisponível — testes reais Gate 1.1 não podem ser ignorados.`
        );
    }
}

function buildScorePayload(produtoId: number, techScore: number, calculatedAt: string) {
    return {
        produto_id: produtoId,
        technical_formula_version: 'tech-v1.0',
        technical_score: techScore,
        technical_status: 'available',
        technical_coverage: 1,
        confidence_formula_version: 'conf-v1.0',
        confidence_score: 90,
        confidence_status: 'available',
        provisional_technical: false,
        provisional_reason: null,
        commercial_formula_version: 'comm-v1.0',
        commercial_score: null,
        commercial_status: 'insufficient_data',
        commercial_reason: 'Aguardando RC',
        dimensions: [],
        confidence_components: [],
        commercial_metrics: {},
        evidence: [],
        loss_reasons: [],
        unknown_fields: [],
        not_applicable_criteria: [],
        calculated_at: calculatedAt,
    };
}

function buildSnapPayload(produtoId: number, techScore: number, contentHash: string, capturedAt: string) {
    return {
        produto_id: produtoId,
        captured_at: capturedAt,
        content_hash: contentHash,
        technical_formula_version: 'tech-v1.0',
        technical_score: techScore,
        technical_status: 'available',
        confidence_formula_version: 'conf-v1.0',
        confidence_score: 90,
        confidence_status: 'available',
        commercial_formula_version: 'comm-v1.0',
        commercial_score: null,
        recommendation_keys: [],
        payload: { techScore },
    };
}

function buildRecPayload(produtoId: number, stableKey: string, ruleId: string, severity = 'high') {
    return {
        stable_key: stableKey,
        rule_id: ruleId,
        produto_id: produtoId,
        category: 'identifiers',
        severity,
        priority: 85,
        source: 'local_catalog',
        evidence: [],
        explanation: `Finding ${stableKey}`,
        qualitative_impact: 'Impacto qualitativo',
        effort: 'minutes',
    };
}

// ==============================================================================
// F01 — TEMPORAL ORDERING OF CONCURRENT RECALCULATIONS (2 REAL PG CONNECTIONS)
// ==============================================================================

test('Gate 1.1 F01 (Real PG, 2 connections): stale recalculation A rejected atomically after newer B persists, preserving A->B->A transitions', async () => {
    assertPgReady();

    await withPgProcessLock(async () => {
        const PROD_ID = 99301;
        const REC_A_KEY = `rec:${PROD_ID}:identifiers.gtin_missing:gtin`;
        const REC_B_KEY = `rec:${PROD_ID}:identifiers.brand_missing:brand`;

        try {
            runPgSql(`
                INSERT INTO public.produtos (id, nome, preco, em_estoque, merchant_enabled)
                VALUES (${PROD_ID}, 'Produto F01 Ordering', 199.90, true, true)
                ON CONFLICT (id) DO UPDATE SET nome = EXCLUDED.nome;

                DELETE FROM public.product_health_scores WHERE produto_id = ${PROD_ID};
                DELETE FROM public.product_health_score_snapshots WHERE produto_id = ${PROD_ID};
                DELETE FROM public.optimization_suggestions WHERE produto_id = ${PROD_ID};
                DELETE FROM public.audit_logs WHERE actor IN ('f01-worker-a', 'f01-worker-b', 'f01-worker-aba');
            `);

            // 1. Connection A begins recalculation first -> gets genA
            const beginA = parsePgJson<{ generation: number; started_at: string }>(
                await runPgSqlAsync(`SELECT '${RESULT_PREFIX}' || public.begin_merchant_intelligence_recalculation()::text;`)
            );

            // 2. Connection B begins recalculation later -> gets genB > genA
            const beginB = parsePgJson<{ generation: number; started_at: string }>(
                await runPgSqlAsync(`SELECT '${RESULT_PREFIX}' || public.begin_merchant_intelligence_recalculation()::text;`)
            );

            assert.ok(beginB.generation > beginA.generation, 'Geração B deve ser estritamente maior que A');

            // 3. Connection B persists FIRST (even with an OLDER client clock than A!)
            const clientClockB = '2026-12-01T10:00:00.000Z';
            const clientClockA = '2026-12-01T12:00:00.000Z'; // 2 hours in the future — must NOT override generation!

            const commitB = parsePgJson<{
                committed: boolean;
                rejected: boolean;
                recalc_generation: number;
                scores_upserted: number;
                snapshots_created: number;
                recommendations_upserted: number;
            }>(
                await runPgSqlAsync(`
                    SELECT '${RESULT_PREFIX}' || public.commit_merchant_intelligence_recalculation(
                        'f01-worker-b',
                        ${sqlLiteral(clientClockB)}::timestamptz,
                        ${sqlJsonb([buildScorePayload(PROD_ID, 92, clientClockB)])},
                        ${sqlJsonb([buildSnapPayload(PROD_ID, 92, 'hash-B', clientClockB)])},
                        ${sqlJsonb([buildRecPayload(PROD_ID, REC_B_KEY, 'identifiers.brand_missing')])},
                        ARRAY[${PROD_ID}]::bigint[],
                        ${beginB.generation}::bigint,
                        ARRAY[${sqlLiteral(REC_A_KEY)}]::text[]
                    )::text;
                `)
            );

            assert.equal(commitB.committed, true);
            assert.equal(commitB.rejected, false);
            assert.equal(commitB.recalc_generation, beginB.generation);
            assert.equal(commitB.scores_upserted, 1);
            assert.equal(commitB.snapshots_created, 1);
            assert.equal(commitB.recommendations_upserted, 1);

            // 4. Connection A tries to persist AFTER B (with genA < genB, even with future client clock)
            //    A attempts to overwrite score with 60, insert stale snapshot hash-A, upsert rec-A, and resolve rec-B!
            const commitA = parsePgJson<{
                committed: boolean;
                rejected: boolean;
                reason: string;
                requested_generation: number;
                current_generation: number;
                scores_upserted: number;
                snapshots_created: number;
                recommendations_upserted: number;
                recommendations_resolved: number;
            }>(
                await runPgSqlAsync(`
                    SELECT '${RESULT_PREFIX}' || public.commit_merchant_intelligence_recalculation(
                        'f01-worker-a',
                        ${sqlLiteral(clientClockA)}::timestamptz,
                        ${sqlJsonb([buildScorePayload(PROD_ID, 60, clientClockA)])},
                        ${sqlJsonb([buildSnapPayload(PROD_ID, 60, 'hash-A-stale', clientClockA)])},
                        ${sqlJsonb([buildRecPayload(PROD_ID, REC_A_KEY, 'identifiers.gtin_missing')])},
                        ARRAY[${PROD_ID}]::bigint[],
                        ${beginA.generation}::bigint,
                        ARRAY[${sqlLiteral(REC_B_KEY)}]::text[]
                    )::text;
                `)
            );

            assert.equal(commitA.committed, false);
            assert.equal(commitA.rejected, true);
            assert.equal(commitA.reason, 'STALE_RECALCULATION_GENERATION');
            assert.equal(commitA.requested_generation, beginA.generation);
            assert.equal(commitA.current_generation, beginB.generation);
            assert.equal(commitA.scores_upserted, 0);
            assert.equal(commitA.snapshots_created, 0);
            assert.equal(commitA.recommendations_upserted, 0);
            assert.equal(commitA.recommendations_resolved, 0);

            // 5. Verify DB state: B is 100% intact across scores, snapshots, recommendations, and audit_logs
            const stateAfterStaleA = runPgJsonQuery<{
                score: number;
                score_gen: number;
                snapshots: Array<{ content_hash: string; recalc_generation: number }>;
                recs: Array<{ stable_key: string; state: string; recalc_generation: number }>;
                audit_actors: string[];
            }>(`
                SELECT '${RESULT_PREFIX}' || jsonb_build_object(
                    'score', (SELECT technical_score::numeric FROM public.product_health_scores WHERE produto_id = ${PROD_ID}),
                    'score_gen', (SELECT recalc_generation FROM public.product_health_scores WHERE produto_id = ${PROD_ID}),
                    'snapshots', COALESCE((
                        SELECT jsonb_agg(jsonb_build_object('content_hash', content_hash, 'recalc_generation', recalc_generation) ORDER BY recalc_generation ASC)
                        FROM public.product_health_score_snapshots WHERE produto_id = ${PROD_ID}
                    ), '[]'::jsonb),
                    'recs', COALESCE((
                        SELECT jsonb_agg(jsonb_build_object('stable_key', stable_key, 'state', state, 'recalc_generation', recalc_generation) ORDER BY stable_key ASC)
                        FROM public.optimization_suggestions WHERE produto_id = ${PROD_ID}
                    ), '[]'::jsonb),
                    'audit_actors', COALESCE((
                        SELECT jsonb_agg(actor ORDER BY id ASC)
                        FROM public.audit_logs WHERE actor IN ('f01-worker-a', 'f01-worker-b')
                    ), '[]'::jsonb)
                )::text;
            `);

            assert.equal(Number(stateAfterStaleA.score), 92, 'Score de B não pode ser sobrescrito por A');
            assert.equal(stateAfterStaleA.score_gen, beginB.generation);
            assert.deepEqual(
                stateAfterStaleA.snapshots.map((s) => s.content_hash),
                ['hash-B'],
                'Snapshot obsoleto de A não pode ser inserido'
            );
            assert.deepEqual(
                stateAfterStaleA.recs.map((r) => ({ key: r.stable_key, state: r.state })),
                [{ key: REC_B_KEY, state: 'open' }],
                'Recomendação recente B deve permanecer open e rec-A obsoleta não pode ser inserida'
            );
            assert.deepEqual(stateAfterStaleA.audit_actors, ['f01-worker-b'], 'Auditoria não deve registrar commit de A rejeitado');

            // 6. Verify deduplication AND legitimate A -> B -> A transition with newer generations
            const beginC = parsePgJson<{ generation: number }>(
                await runPgSqlAsync(`SELECT '${RESULT_PREFIX}' || public.begin_merchant_intelligence_recalculation()::text;`)
            );
            const commitC = parsePgJson<{ snapshots_created: number; snapshots_deduplicated: number }>(
                await runPgSqlAsync(`
                    SELECT '${RESULT_PREFIX}' || public.commit_merchant_intelligence_recalculation(
                        'f01-worker-aba', now(),
                        ${sqlJsonb([buildScorePayload(PROD_ID, 92, new Date().toISOString())])},
                        ${sqlJsonb([buildSnapPayload(PROD_ID, 92, 'hash-B', new Date().toISOString())])},
                        '[]'::jsonb, ARRAY[]::bigint[], ${beginC.generation}::bigint, ARRAY[]::text[]
                    )::text;
                `)
            );
            assert.equal(commitC.snapshots_created, 0, 'Hash consecutivo idêntico (hash-B -> hash-B) deve ser deduplicado');
            assert.equal(commitC.snapshots_deduplicated, 1);

            const beginD = parsePgJson<{ generation: number }>(
                await runPgSqlAsync(`SELECT '${RESULT_PREFIX}' || public.begin_merchant_intelligence_recalculation()::text;`)
            );
            const commitD = parsePgJson<{ snapshots_created: number }>(
                await runPgSqlAsync(`
                    SELECT '${RESULT_PREFIX}' || public.commit_merchant_intelligence_recalculation(
                        'f01-worker-aba', now(),
                        ${sqlJsonb([buildScorePayload(PROD_ID, 75, new Date().toISOString())])},
                        ${sqlJsonb([buildSnapPayload(PROD_ID, 75, 'hash-C', new Date().toISOString())])},
                        '[]'::jsonb, ARRAY[]::bigint[], ${beginD.generation}::bigint, ARRAY[]::text[]
                    )::text;
                `)
            );
            assert.equal(commitD.snapshots_created, 1);

            const beginE = parsePgJson<{ generation: number }>(
                await runPgSqlAsync(`SELECT '${RESULT_PREFIX}' || public.begin_merchant_intelligence_recalculation()::text;`)
            );
            const commitE = parsePgJson<{ snapshots_created: number }>(
                await runPgSqlAsync(`
                    SELECT '${RESULT_PREFIX}' || public.commit_merchant_intelligence_recalculation(
                        'f01-worker-aba', now(),
                        ${sqlJsonb([buildScorePayload(PROD_ID, 92, new Date().toISOString())])},
                        ${sqlJsonb([buildSnapPayload(PROD_ID, 92, 'hash-B', new Date().toISOString())])},
                        '[]'::jsonb, ARRAY[]::bigint[], ${beginE.generation}::bigint, ARRAY[]::text[]
                    )::text;
                `)
            );
            assert.equal(commitE.snapshots_created, 1, 'Transição legítima hash-B -> hash-C -> hash-B deve ser preservada');
        } finally {
            runPgSql(`
                DELETE FROM public.audit_logs WHERE actor IN ('f01-worker-a', 'f01-worker-b', 'f01-worker-aba');
                DELETE FROM public.optimization_suggestions WHERE produto_id = ${PROD_ID};
                DELETE FROM public.product_health_score_snapshots WHERE produto_id = ${PROD_ID};
                DELETE FROM public.product_health_scores WHERE produto_id = ${PROD_ID};
                DELETE FROM public.produtos WHERE id = ${PROD_ID};
            `);
        }
    });
});

// ==============================================================================
// F02 & F03 — REAL EXECUTOR CONNECTED TO REAL POSTGRESQL RPC
// ==============================================================================

function createRealPgSyncAdapter(prodIds: number[], createdJobIds: string[]): MerchantSyncPersistenceAdapter {
    const idList = prodIds.join(',');
    return {
        async getIntegration() {
            const data = runPgJsonQuery<SyncIntegrationRow | null>(`
                SELECT '${RESULT_PREFIX}' || COALESCE(
                    (SELECT row_to_json(t)::text FROM (
                        SELECT provider, enabled, sync_mode, merchant_account_id, config, last_fencing_token, last_synced_account_id
                        FROM public.merchant_integrations
                        WHERE provider = 'google_merchant'
                        LIMIT 1
                    ) t),
                    'null'
                );
            `);
            return { data, error: null };
        },
        async enqueueJob(input) {
            const row = runPgJsonQuery<{ id: string }>(`
                WITH inserted AS (
                    INSERT INTO public.merchant_sync_jobs (
                        provider, job_type, idempotency_key, status, max_attempts, next_run_at, payload, created_by
                    ) VALUES (
                        ${sqlLiteral(input.provider)},
                        ${sqlLiteral(input.job_type)},
                        ${sqlLiteral(input.idempotency_key)},
                        ${sqlLiteral(input.status)},
                        ${input.max_attempts},
                        ${sqlLiteral(input.next_run_at)}::timestamptz,
                        ${sqlJsonb(input.payload)},
                        ${sqlLiteral(input.created_by)}
                    )
                    RETURNING id
                )
                SELECT '${RESULT_PREFIX}' || jsonb_build_object('id', id)::text FROM inserted;
            `);
            createdJobIds.push(row.id);
            return { data: row, error: null };
        },
        async claimJob(params) {
            const rows = runPgJsonQuery<SyncClaimedJobRow[]>(`
                SELECT '${RESULT_PREFIX}' || COALESCE(
                    (SELECT jsonb_agg(jsonb_build_object(
                        'id', j.id,
                        'attempts', j.attempts,
                        'max_attempts', j.max_attempts,
                        'fencing_token', j.fencing_token,
                        'lease_owner', j.lease_owner
                    ))::text
                    FROM public.claim_merchant_sync_job(
                        ${sqlLiteral(params.p_provider)},
                        ${sqlLiteral(params.p_job_type)},
                        ${sqlLiteral(params.p_lease_owner)},
                        ${params.p_lease_seconds}
                    ) AS j),
                    '[]'
                );
            `);
            return { data: rows, error: null };
        },
        async renewLease(params) {
            const renewed = runPgJsonQuery<boolean>(`
                SELECT '${RESULT_PREFIX}' || to_jsonb(
                    public.renew_merchant_sync_lease(
                        ${sqlLiteral(params.p_job_id)}::uuid,
                        ${sqlLiteral(params.p_lease_owner)},
                        ${params.p_fencing_token}::bigint,
                        ${params.p_lease_seconds}
                    )
                )::text;
            `);
            return { data: renewed, error: null };
        },
        async listLocalProducts() {
            const rows = runPgJsonQuery<Array<{ id: number; nome: string }>>(`
                SELECT '${RESULT_PREFIX}' || COALESCE(
                    (SELECT jsonb_agg(jsonb_build_object('id', id, 'nome', nome))::text
                     FROM public.produtos
                     WHERE id IN (${idList})),
                    '[]'
                );
            `);
            return { data: rows, error: null };
        },
        async commitSyncResult(params) {
            const res = runPgJsonQuery<{
                committed?: boolean;
                cancelled?: boolean;
                reason?: string;
                final_status?: 'succeeded' | 'partial';
                statuses_upserted?: number;
                issues_upserted?: number;
                issues_resolved?: number;
                ignored_preserved?: number;
                reconciliation_scopes_applied?: number;
                fencing_token?: number;
            }>(`
                SELECT '${RESULT_PREFIX}' || public.commit_merchant_readonly_sync_result(
                    ${sqlLiteral(params.p_job_id)}::uuid,
                    ${sqlLiteral(params.p_lease_owner)},
                    ${params.p_fencing_token}::bigint,
                    ${sqlLiteral(params.p_account_id)},
                    ${sqlJsonb(params.p_statuses)},
                    ${sqlJsonb(params.p_issues)},
                    ${sqlJsonb(params.p_reconciliation_scopes)},
                    ${sqlJsonb(params.p_result_summary)},
                    ${sqlLiteral(params.p_final_status ?? 'succeeded')}
                )::text;
            `);
            return { data: res, error: null };
        },
        async failJob(params) {
            const res = runPgJsonQuery<{ updated?: boolean; reason?: string; next_status?: string }>(`
                SELECT '${RESULT_PREFIX}' || public.fail_merchant_sync_job(
                    ${sqlLiteral(params.p_job_id)}::uuid,
                    ${sqlLiteral(params.p_lease_owner)},
                    ${params.p_fencing_token}::bigint,
                    ${sqlLiteral(params.p_error_message)},
                    ${params.p_terminal ? 'true' : 'false'}
                )::text;
            `);
            return { data: res, error: null };
        },
        async insertAuditLog(entry) {
            runPgSql(`
                INSERT INTO public.audit_logs (
                    actor, action, entity_type, entity_id, before_state, after_state, metadata
                ) VALUES (
                    ${sqlLiteral(entry.actor)},
                    ${sqlLiteral(entry.action)},
                    ${sqlLiteral(entry.entity_type)},
                    ${entry.entity_id ? sqlLiteral(entry.entity_id) : 'NULL'},
                    ${entry.before_state === null ? 'NULL' : sqlJsonb(entry.before_state)},
                    ${entry.after_state === null ? 'NULL' : sqlJsonb(entry.after_state)},
                    ${sqlJsonb(entry.metadata)}
                );
            `);
            return { error: null };
        },
    };
}

test('Gate 1.1 F02 (Real Executor + Real PG RPC): countryless observation never resolves NULL-country/global/ignored issues; explicit country:null rejected; Alpha.4.1 legacy scope preserved', async () => {
    assertPgReady();

    await withPgProcessLock(async () => {
        const PROD_ID = 99302;
        const ACCT = '111111111';
        const KEY_NULL = `${ACCT}::${PROD_ID}::free_listings::-::legacy_missing_gtin::google_merchant_api`;
        const KEY_BR = `${ACCT}::${PROD_ID}::free_listings::BR::shipping_br::google_merchant_api`;
        const KEY_GLOBAL = `${ACCT}::global::free_listings::-::account_policy::google_merchant_api`;
        const createdJobIds: string[] = [];

        const savedIntegration = runPgJsonQuery<{
            enabled: boolean;
            sync_mode: string;
            merchant_account_id: string | null;
            last_synced_account_id: string | null;
            last_fencing_token: number;
            last_complete_sync_at: string | null;
            last_sync_status: string | null;
            config: unknown;
        }>(`
            SELECT '${RESULT_PREFIX}' || jsonb_build_object(
                'enabled', enabled, 'sync_mode', sync_mode,
                'merchant_account_id', merchant_account_id,
                'last_synced_account_id', last_synced_account_id,
                'last_fencing_token', last_fencing_token,
                'last_complete_sync_at', last_complete_sync_at,
                'last_sync_status', last_sync_status, 'config', config
            )::text
            FROM public.merchant_integrations WHERE provider = 'google_merchant';
        `);

        try {
            runPgSql(`
                INSERT INTO public.produtos (id, nome, preco, em_estoque, merchant_enabled)
                VALUES (${PROD_ID}, 'Produto F02 Countryless', 180.00, true, true)
                ON CONFLICT (id) DO UPDATE SET nome = EXCLUDED.nome;

                DELETE FROM public.merchant_issues WHERE produto_id = ${PROD_ID} OR issue_key = ${sqlLiteral(KEY_GLOBAL)};
                DELETE FROM public.merchant_product_status WHERE produto_id = ${PROD_ID};

                UPDATE public.merchant_integrations
                SET enabled = true, sync_mode = 'xml_primary_api_readonly', merchant_account_id = '${ACCT}',
                    last_synced_account_id = NULL, last_fencing_token = 0,
                    config = jsonb_build_object('write_locked', true, 'alpha_readonly', true)
                WHERE provider = 'google_merchant';

                INSERT INTO public.merchant_issues (
                    produto_id, scope_key, account_id, reporting_context, country, issue_key,
                    source, code, severity, title, status, fencing_token
                ) VALUES
                    (${PROD_ID}, '${PROD_ID}', '${ACCT}', 'FREE_LISTINGS', NULL, ${sqlLiteral(KEY_NULL)},
                     'google_merchant_api', 'legacy_missing_gtin', 'warning', 'Legacy NULL country', 'open', 0),
                    (${PROD_ID}, '${PROD_ID}', '${ACCT}', 'FREE_LISTINGS', 'BR', ${sqlLiteral(KEY_BR)},
                     'google_merchant_api', 'shipping_br', 'warning', 'BR issue', 'open', 0),
                    (NULL, 'global', '${ACCT}', 'FREE_LISTINGS', NULL, ${sqlLiteral(KEY_GLOBAL)},
                     'google_merchant_api', 'account_policy', 'error', 'Global issue', 'open', 0);
            `);

            const adapter = createRealPgSyncAdapter([PROD_ID], createdJobIds);

            // 1. Beta operational executor receives destinationStatuses with NO observed countries
            const syncRes = await executeMerchantReadOnlySync(
                adapter,
                { actor: 'qa-f02', trigger: 'admin_manual', bucketKey: `f02-no-country-${Date.now()}`, leaseOwner: 'worker-f02' },
                {
                    isFeatureEnabled: () => true,
                    writeLocked: true,
                    getAuthStatus: () => ({
                        configured: true,
                        source: 'json' as const,
                        maskedClientEmail: 'qa***@project.iam.gserviceaccount.com',
                        projectId: 'gringa-style',
                        missingVars: [],
                        error: null,
                    }),
                    getAccessToken: async () => 'qa-dummy-token',
                    listDataSources: async () => [],
                    fetchProducts: async () => ({
                        products: [
                            {
                                name: `accounts/${ACCT}/products/online~pt~BR~${PROD_ID}`,
                                offerId: String(PROD_ID),
                                productStatus: {
                                    destinationStatuses: [
                                        {
                                            reportingContext: 'FREE_LISTINGS',
                                            // No countries observed!
                                            approvedCountries: [],
                                        },
                                    ],
                                },
                            },
                        ],
                        pagesFetched: 1,
                        complete: true,
                        truncatedByMaxPages: false,
                        responseProjected: false,
                    }),
                }
            );

            assert.equal(syncRes.reconciliationApplied, false, 'Ausência de país observado não deve autorizar reconciliação');
            assert.equal(syncRes.reconciliationScopesCount, 0);
            assert.equal(syncRes.issuesResolved, 0);

            // 2. Direct RPC check: explicit Beta payload with {"country": null} MUST NOT resolve NULL-country issue
            const explicitNullRpc = runPgJsonQuery<{
                explicit_null_scopes: number;
                explicit_null_resolved: number;
                null_status_after_explicit: string;
                legacy_alpha_scopes: number;
                legacy_alpha_resolved: number;
                null_status_after_legacy: string;
                br_status_after_legacy: string;
                global_status_after_legacy: string;
            }>(`
                CREATE TEMP TABLE _res (payload jsonb);
                DO $$
                DECLARE
                    v_j1 public.merchant_sync_jobs%ROWTYPE;
                    v_j2 public.merchant_sync_jobs%ROWTYPE;
                    v_c1 JSONB;
                    v_c2 JSONB;
                    v_s1 TEXT;
                    v_s2 TEXT;
                    v_sbr TEXT;
                    v_sglob TEXT;
                BEGIN
                    INSERT INTO public.merchant_sync_jobs (provider, job_type, idempotency_key, status, payload)
                    VALUES ('google_merchant', 'readonly_pull', 'f02-rpc-explicit-null', 'queued', '{"account_id":"${ACCT}"}'::jsonb);
                    SELECT * INTO v_j1 FROM public.claim_merchant_sync_job('google_merchant', 'readonly_pull', 'w-f02-1', 120);

                    v_c1 := public.commit_merchant_readonly_sync_result(
                        v_j1.id, 'w-f02-1', v_j1.fencing_token, '${ACCT}',
                        '[]'::jsonb, '[]'::jsonb,
                        '[{"account_id":"${ACCT}","produto_id":${PROD_ID},"scope_key":"${PROD_ID}","reporting_context":"FREE_LISTINGS","country":null}]'::jsonb,
                        '{}'::jsonb, 'succeeded'
                    );
                    SELECT status INTO v_s1 FROM public.merchant_issues WHERE issue_key = ${sqlLiteral(KEY_NULL)};

                    -- Now Alpha.4.1 legacy caller (omits 'country' key completely) during dark launch / rollback
                    INSERT INTO public.merchant_sync_jobs (provider, job_type, idempotency_key, status, payload)
                    VALUES ('google_merchant', 'readonly_pull', 'f02-rpc-legacy-alpha', 'queued', '{"account_id":"${ACCT}"}'::jsonb);
                    SELECT * INTO v_j2 FROM public.claim_merchant_sync_job('google_merchant', 'readonly_pull', 'w-f02-2', 120);

                    v_c2 := public.commit_merchant_readonly_sync_result(
                        v_j2.id, 'w-f02-2', v_j2.fencing_token, '${ACCT}',
                        '[]'::jsonb, '[]'::jsonb,
                        '[{"account_id":"${ACCT}","produto_id":${PROD_ID},"scope_key":"${PROD_ID}","reporting_context":"FREE_LISTINGS"}]'::jsonb,
                        '{}'::jsonb, 'succeeded'
                    );
                    SELECT status INTO v_s2 FROM public.merchant_issues WHERE issue_key = ${sqlLiteral(KEY_NULL)};
                    SELECT status INTO v_sbr FROM public.merchant_issues WHERE issue_key = ${sqlLiteral(KEY_BR)};
                    SELECT status INTO v_sglob FROM public.merchant_issues WHERE issue_key = ${sqlLiteral(KEY_GLOBAL)};

                    INSERT INTO _res VALUES (jsonb_build_object(
                        'explicit_null_scopes', (v_c1->>'reconciliation_scopes_applied')::integer,
                        'explicit_null_resolved', (v_c1->>'issues_resolved')::integer,
                        'null_status_after_explicit', v_s1,
                        'legacy_alpha_scopes', (v_c2->>'reconciliation_scopes_applied')::integer,
                        'legacy_alpha_resolved', (v_c2->>'issues_resolved')::integer,
                        'null_status_after_legacy', v_s2,
                        'br_status_after_legacy', v_sbr,
                        'global_status_after_legacy', v_sglob
                    ));
                END $$;
                SELECT '${RESULT_PREFIX}' || payload::text FROM _res;
            `);

            assert.equal(explicitNullRpc.explicit_null_scopes, 0, 'Payload Beta com country:null deve ser rejeitado');
            assert.equal(explicitNullRpc.explicit_null_resolved, 0);
            assert.equal(explicitNullRpc.null_status_after_explicit, 'open');

            assert.equal(explicitNullRpc.legacy_alpha_scopes, 1, 'Compatibilidade legada Alpha.4.1 (sem chave country) preservada');
            assert.equal(explicitNullRpc.legacy_alpha_resolved, 1);
            assert.equal(explicitNullRpc.null_status_after_legacy, 'resolved');
            assert.equal(explicitNullRpc.br_status_after_legacy, 'open', 'Issue BR Beta não pode ser fechada por caller legado Alpha.4.1');
            assert.equal(explicitNullRpc.global_status_after_legacy, 'open', 'Issue global nunca pode ser fechada');
        } finally {
            const jobFilter =
                createdJobIds.length > 0
                    ? `DELETE FROM public.audit_logs WHERE entity_id IN (${createdJobIds.map(sqlLiteral).join(',')});
                       DELETE FROM public.merchant_sync_jobs WHERE id IN (${createdJobIds.map((id) => `${sqlLiteral(id)}::uuid`).join(',')});`
                    : '';
            runPgSql(`
                ${jobFilter}
                DELETE FROM public.merchant_sync_jobs WHERE idempotency_key IN ('f02-rpc-explicit-null', 'f02-rpc-legacy-alpha');
                DELETE FROM public.audit_logs WHERE actor = 'qa-f02';
                DELETE FROM public.merchant_issues WHERE produto_id = ${PROD_ID} OR issue_key = ${sqlLiteral(KEY_GLOBAL)};
                DELETE FROM public.merchant_product_status WHERE produto_id = ${PROD_ID};
                DELETE FROM public.produtos WHERE id = ${PROD_ID};
                UPDATE public.merchant_integrations
                SET enabled = ${savedIntegration.enabled ? 'true' : 'false'},
                    sync_mode = ${sqlLiteral(savedIntegration.sync_mode)},
                    merchant_account_id = ${savedIntegration.merchant_account_id ? sqlLiteral(savedIntegration.merchant_account_id) : 'NULL'},
                    last_synced_account_id = ${savedIntegration.last_synced_account_id ? sqlLiteral(savedIntegration.last_synced_account_id) : 'NULL'},
                    last_fencing_token = ${savedIntegration.last_fencing_token},
                    last_complete_sync_at = ${savedIntegration.last_complete_sync_at ? `${sqlLiteral(savedIntegration.last_complete_sync_at)}::timestamptz` : 'NULL'},
                    last_sync_status = ${savedIntegration.last_sync_status ? sqlLiteral(savedIntegration.last_sync_status) : 'NULL'},
                    config = ${sqlJsonb(savedIntegration.config)}
                WHERE provider = 'google_merchant';
            `);
        }
    });
});

test('Gate 1.1 F03 (Real Executor + Real PG RPC): malformed entries & API errors block globally; duplicate offerId blocks ONLY affected product while allowing proven sibling to reconcile', async () => {
    assertPgReady();

    // Pure planner verification for F03
    const malformedCountryPlan = buildCountryReconciliationPlan({
        paginationComplete: true,
        truncatedByMaxPages: false,
        malformedProductEntriesCount: 1,
        currentAccountId: '111111111',
        googleProductsCount: 2,
        localActiveProductsCount: 2,
        observations: [
            {
                produtoId: 10,
                isCompleteObservation: true,
                destinations: [{ reportingContext: 'FREE_LISTINGS', approvedCountries: ['BR'] }],
                issues: [],
            },
        ],
    });
    assert.equal(malformedCountryPlan.eligible, false);
    assert.equal(malformedCountryPlan.scopes.length, 0);

    const malformedGranularPlan = buildGranularReconciliationPlan({
        paginationComplete: true,
        truncatedByMaxPages: false,
        malformedProductEntriesCount: 1,
        currentAccountId: '111111111',
        googleProductsCount: 2,
        localActiveProductsCount: 2,
        observations: [
            { produtoId: 10, hasProductStatus: true, hasCompleteItemLevelIssues: true, reportingContexts: ['FREE_LISTINGS'] },
        ],
    });
    assert.equal(malformedGranularPlan.eligible, false);

    // Real E2E against PostgreSQL
    await withPgProcessLock(async () => {
        const P1 = 99311;
        const P2 = 99312;
        const ACCT = '111111111';
        const KEY_P1_BR = `${ACCT}::${P1}::free_listings::BR::shipping_missing::google_merchant_api`;
        const KEY_P2_BR = `${ACCT}::${P2}::free_listings::BR::shipping_missing::google_merchant_api`;
        const createdJobIds: string[] = [];

        const savedIntegration = runPgJsonQuery<{
            enabled: boolean;
            sync_mode: string;
            merchant_account_id: string | null;
            last_synced_account_id: string | null;
            last_fencing_token: number;
            last_complete_sync_at: string | null;
            last_sync_status: string | null;
            config: unknown;
        }>(`
            SELECT '${RESULT_PREFIX}' || jsonb_build_object(
                'enabled', enabled, 'sync_mode', sync_mode,
                'merchant_account_id', merchant_account_id,
                'last_synced_account_id', last_synced_account_id,
                'last_fencing_token', last_fencing_token,
                'last_complete_sync_at', last_complete_sync_at,
                'last_sync_status', last_sync_status, 'config', config
            )::text
            FROM public.merchant_integrations WHERE provider = 'google_merchant';
        `);

        const resetSeed = () => {
            runPgSql(`
                INSERT INTO public.produtos (id, nome, preco, em_estoque, merchant_enabled)
                VALUES
                    (${P1}, 'Produto F03 P1', 150.00, true, true),
                    (${P2}, 'Produto F03 P2', 250.00, true, true)
                ON CONFLICT (id) DO UPDATE SET nome = EXCLUDED.nome;

                DELETE FROM public.merchant_issues WHERE produto_id IN (${P1}, ${P2});
                DELETE FROM public.merchant_product_status WHERE produto_id IN (${P1}, ${P2});

                UPDATE public.merchant_integrations
                SET enabled = true, sync_mode = 'xml_primary_api_readonly', merchant_account_id = '${ACCT}',
                    last_synced_account_id = NULL, last_fencing_token = 0,
                    config = jsonb_build_object('write_locked', true, 'alpha_readonly', true)
                WHERE provider = 'google_merchant';

                INSERT INTO public.merchant_issues (
                    produto_id, scope_key, account_id, reporting_context, country, issue_key,
                    source, code, severity, title, status, fencing_token
                ) VALUES
                    (${P1}, '${P1}', '${ACCT}', 'FREE_LISTINGS', 'BR', ${sqlLiteral(KEY_P1_BR)},
                     'google_merchant_api', 'shipping_missing', 'warning', 'P1 BR', 'open', 0),
                    (${P2}, '${P2}', '${ACCT}', 'FREE_LISTINGS', 'BR', ${sqlLiteral(KEY_P2_BR)},
                     'google_merchant_api', 'shipping_missing', 'warning', 'P2 BR', 'open', 0);
            `);
        };

        try {
            const adapter = createRealPgSyncAdapter([P1, P2], createdJobIds);
            const commonDeps = {
                isFeatureEnabled: () => true,
                writeLocked: true,
                getAuthStatus: () => ({
                    configured: true,
                    source: 'json' as const,
                    maskedClientEmail: 'qa***@project.iam.gserviceaccount.com',
                    projectId: 'gringa-style',
                    missingVars: [],
                    error: null,
                }),
                getAccessToken: async () => 'qa-dummy-token',
                listDataSources: async () => [],
            };

            // Case A: malformed product entry in response -> blocks ALL reconciliation, preserves P1 & P2 issues
            resetSeed();
            const resMalformed = await executeMerchantReadOnlySync(
                adapter,
                { actor: 'qa-f03', trigger: 'admin_manual', bucketKey: `f03-malformed-${Date.now()}`, leaseOwner: 'w-f03-a' },
                {
                    ...commonDeps,
                    fetchProducts: async () => ({
                        products: [
                            {
                                name: `accounts/${ACCT}/products/online~pt~BR~${P1}`,
                                offerId: String(P1),
                                productStatus: {
                                    destinationStatuses: [{ reportingContext: 'FREE_LISTINGS', approvedCountries: ['BR'] }],
                                },
                            },
                            // Malformed entry (no name/offerId)
                            {} as never,
                        ],
                        pagesFetched: 1,
                        complete: true,
                        truncatedByMaxPages: false,
                        responseProjected: false,
                    }),
                }
            );
            assert.equal(resMalformed.status, 'partial');
            assert.ok(resMalformed.partialReasons.includes('MALFORMED_PRODUCT_ENTRIES'));
            assert.equal(resMalformed.reconciliationApplied, false);
            assert.equal(resMalformed.issuesResolved, 0);

            // Case B: hasApiErrors: true on fetchProducts -> blocks reconciliation
            resetSeed();
            const resApiErr = await executeMerchantReadOnlySync(
                adapter,
                { actor: 'qa-f03', trigger: 'admin_manual', bucketKey: `f03-apierr-${Date.now()}`, leaseOwner: 'w-f03-b' },
                {
                    ...commonDeps,
                    fetchProducts: async () => ({
                        products: [
                            {
                                name: `accounts/${ACCT}/products/online~pt~BR~${P1}`,
                                offerId: String(P1),
                                productStatus: {
                                    destinationStatuses: [{ reportingContext: 'FREE_LISTINGS', approvedCountries: ['BR'] }],
                                },
                            },
                        ],
                        pagesFetched: 1,
                        complete: true,
                        truncatedByMaxPages: false,
                        responseProjected: false,
                        hasApiErrors: true,
                    }),
                }
            );
            assert.equal(resApiErr.reconciliationApplied, false);
            assert.equal(resApiErr.issuesResolved, 0);

            // Case C: Duplicate offerId on P1 + clean proven BR observation on P2 + non-terminal dataSources error
            //         P1 MUST stay open; P2 MUST resolve legitimately!
            resetSeed();
            const resPartialGranular = await executeMerchantReadOnlySync(
                adapter,
                { actor: 'qa-f03', trigger: 'admin_manual', bucketKey: `f03-dup-${Date.now()}`, leaseOwner: 'w-f03-c' },
                {
                    ...commonDeps,
                    listDataSources: async () => {
                        throw new Error('dataSources 503 transient');
                    },
                    fetchProducts: async () => ({
                        products: [
                            {
                                name: `accounts/${ACCT}/products/online~pt~BR~${P1}`,
                                offerId: String(P1),
                                productStatus: {
                                    destinationStatuses: [{ reportingContext: 'FREE_LISTINGS', approvedCountries: ['BR'] }],
                                },
                            },
                            {
                                name: `accounts/${ACCT}/products/online~pt~BR~${P1}`,
                                offerId: String(P1), // DUPLICATE offerId for P1!
                                productStatus: {
                                    destinationStatuses: [{ reportingContext: 'FREE_LISTINGS', approvedCountries: ['BR'] }],
                                },
                            },
                            {
                                name: `accounts/${ACCT}/products/online~pt~BR~${P2}`,
                                offerId: String(P2),
                                productStatus: {
                                    destinationStatuses: [{ reportingContext: 'FREE_LISTINGS', approvedCountries: ['BR'] }],
                                },
                            },
                        ],
                        pagesFetched: 1,
                        complete: true,
                        truncatedByMaxPages: false,
                        responseProjected: false,
                    }),
                }
            );

            assert.equal(resPartialGranular.status, 'partial');
            assert.ok(resPartialGranular.partialReasons.includes('DUPLICATE_OFFER_IDS'));
            assert.ok(resPartialGranular.partialReasons.includes('DATA_SOURCES_FETCH_FAILED'));
            assert.equal(resPartialGranular.reconciliationApplied, true);
            assert.equal(resPartialGranular.reconciliationScopesCount, 1, 'Apenas P2 comprovado deve reconciliar');
            assert.equal(resPartialGranular.issuesResolved, 1);

            const dbStatuses = runPgJsonQuery<Record<string, string>>(`
                SELECT '${RESULT_PREFIX}' || jsonb_object_agg(issue_key, status)::text
                FROM public.merchant_issues WHERE produto_id IN (${P1}, ${P2});
            `);
            assert.equal(dbStatuses[KEY_P1_BR], 'open', 'P1 com offerId duplicado DEVE preservar issue open');
            assert.equal(dbStatuses[KEY_P2_BR], 'resolved', 'P2 limpo e comprovado DEVE resolver legitimamente');
        } finally {
            const jobFilter =
                createdJobIds.length > 0
                    ? `DELETE FROM public.audit_logs WHERE entity_id IN (${createdJobIds.map(sqlLiteral).join(',')});
                       DELETE FROM public.merchant_sync_jobs WHERE id IN (${createdJobIds.map((id) => `${sqlLiteral(id)}::uuid`).join(',')});`
                    : '';
            runPgSql(`
                ${jobFilter}
                DELETE FROM public.audit_logs WHERE actor = 'qa-f03';
                DELETE FROM public.merchant_issues WHERE produto_id IN (${P1}, ${P2});
                DELETE FROM public.merchant_product_status WHERE produto_id IN (${P1}, ${P2});
                DELETE FROM public.produtos WHERE id IN (${P1}, ${P2});
                UPDATE public.merchant_integrations
                SET enabled = ${savedIntegration.enabled ? 'true' : 'false'},
                    sync_mode = ${sqlLiteral(savedIntegration.sync_mode)},
                    merchant_account_id = ${savedIntegration.merchant_account_id ? sqlLiteral(savedIntegration.merchant_account_id) : 'NULL'},
                    last_synced_account_id = ${savedIntegration.last_synced_account_id ? sqlLiteral(savedIntegration.last_synced_account_id) : 'NULL'},
                    last_fencing_token = ${savedIntegration.last_fencing_token},
                    last_complete_sync_at = ${savedIntegration.last_complete_sync_at ? `${sqlLiteral(savedIntegration.last_complete_sync_at)}::timestamptz` : 'NULL'},
                    last_sync_status = ${savedIntegration.last_sync_status ? sqlLiteral(savedIntegration.last_sync_status) : 'NULL'},
                    config = ${sqlJsonb(savedIntegration.config)}
                WHERE provider = 'google_merchant';
            `);
        }
    });
});

// ==============================================================================
// F04 — PER-RECOMMENDATION EVIDENCE RESOLUTION (5 STATES + REAL PG)
// ==============================================================================

test('Gate 1.1 F04 (Unit + Real PG): distinguishes confirmed, proven_resolved, not_reevaluated, evidence_unknown, evidence_stale & preserves human decisions', async () => {
    const nowIso = '2026-12-03T12:00:00.000Z';
    const baseRuleInput: RecommendationRuleInput = {
        productId: 99304,
        productName: 'Botina Texana',
        identifiers: { gtin: '7891234567895', gtinValid: true, mpn: 'M1', brand: 'Gringa', identifierExists: true },
        pricing: { price: 299.9, salePrice: null, pixPrice: 280 },
        stock: { inStock: true, quantity: null, availabilityMismatch: null },
        missingCommercialAttributes: [],
        seo: { titleLength: 40, descriptionLength: 120, imageCount: 3 },
        schemaOrgIssues: null, // NOT re-evaluated!
        shipping: null, // NOT re-evaluated (e.g. policies failed)
        merchantStatus: 'approved',
        merchantIssues: [],
        technical: null,
        confidence: null,
        commerceReadiness: null, // NOT re-evaluated!
        dataObservedAt: '2026-11-20T00:00:00.000Z', // 13 days old -> STALE!
    };

    const makeStored = (ruleId: string, scope: string, state: StoredRecommendation['state'] = 'open'): StoredRecommendation => ({
        stableKey: `rec:99304:${ruleId}:${scope}`,
        ruleId,
        productId: 99304,
        category: 'identifiers',
        severity: 'high',
        priority: 85,
        state,
        source: 'local_catalog',
        evidence: [],
        explanation: 'exp',
        qualitativeImpact: 'imp',
        effort: 'minutes',
        firstDetectedAt: '2026-11-01T00:00:00.000Z',
        updatedAt: '2026-11-01T00:00:00.000Z',
        acknowledgedAt: null,
        acknowledgedBy: null,
        ignoredAt: state === 'ignored' ? '2026-11-02T00:00:00.000Z' : null,
        ignoredBy: state === 'ignored' ? 'admin' : null,
        ignoreReason: state === 'ignored' ? 'Decisão operacional validada' : null,
        resolvedAt: null,
    });

    const ctxStale: RecommendationEvidenceContext = {
        nowIso,
        productPresentInCatalog: true,
        health: {
            policiesQueryFailed: true,
            statusQueryFailed: false,
            issuesQueryFailed: false,
            integrationQueryFailed: false,
            syncJobsQueryFailed: false,
        },
        googleSync: {
            hasProductStatus: true,
            approvalStatus: 'approved',
            observedAt: '2026-11-20T00:00:00.000Z', // stale (>7d)
            observedContexts: ['FREE_LISTINGS'],
            observedCountries: ['BR'],
            lastSyncJobStatus: 'succeeded',
            responseComplete: true,
            malformedEntriesInLastSync: 0,
        },
        ruleInput: baseRuleInput,
    };

    const recConfirmed = makeStored('identifiers.brand_missing', 'brand');
    const recCatalogFixed = makeStored('identifiers.gtin_missing', 'gtin');
    const recSchemaNotEval = makeStored('schema_org.issues', 'product_markup');
    const recLogisticsUnknown = makeStored('logistics.weight_missing', 'weight');
    const recGoogleStale = makeStored('merchant_center.disapproved', 'status');
    const recIgnored = makeStored('identifiers.mpn_missing', 'mpn', 'ignored');

    const currentKeys = new Set([recConfirmed.stableKey]);

    assert.equal(evaluateRecommendationResolutionEligibility(recConfirmed, currentKeys, ctxStale).status, 'problem_confirmed');
    assert.equal(evaluateRecommendationResolutionEligibility(recCatalogFixed, currentKeys, ctxStale).status, 'proven_resolved');
    assert.equal(evaluateRecommendationResolutionEligibility(recSchemaNotEval, currentKeys, ctxStale).status, 'not_reevaluated');
    assert.equal(evaluateRecommendationResolutionEligibility(recLogisticsUnknown, currentKeys, ctxStale).status, 'evidence_unknown');
    assert.equal(evaluateRecommendationResolutionEligibility(recGoogleStale, currentKeys, ctxStale).status, 'evidence_stale');

    // Also test unknown Google evidence (missing country/context or not_synced)
    const ctxNoContext: RecommendationEvidenceContext = {
        ...ctxStale,
        googleSync: { ...ctxStale.googleSync, observedAt: '2026-12-03T10:00:00.000Z', observedCountries: [] },
    };
    assert.equal(evaluateRecommendationResolutionEligibility(recGoogleStale, currentKeys, ctxNoContext).status, 'evidence_unknown');

    // Collect resolvable keys & reconcile
    const { resolvableKeys } = collectResolvableRecommendationKeys(
        [recConfirmed, recCatalogFixed, recSchemaNotEval, recLogisticsUnknown, recGoogleStale, recIgnored],
        currentKeys,
        ctxStale
    );
    assert.deepEqual(Array.from(resolvableKeys), [recCatalogFixed.stableKey]);

    const reconciled = reconcileRecommendations({
        current: [recConfirmed],
        existing: [recConfirmed, recCatalogFixed, recSchemaNotEval, recLogisticsUnknown, recGoogleStale, recIgnored],
        nowIso,
        resolvableStableKeys: resolvableKeys,
    });

    const stateByKey = new Map(reconciled.merged.map((r) => [r.stableKey, r.state]));
    assert.equal(stateByKey.get(recCatalogFixed.stableKey), 'resolved', 'Apenas recomendação com evidência comprovada resolve');
    assert.equal(stateByKey.get(recSchemaNotEval.stableKey), 'open', 'Não reavaliada deve permanecer open');
    assert.equal(stateByKey.get(recLogisticsUnknown.stableKey), 'open', 'Evidência desconhecida deve permanecer open');
    assert.equal(stateByKey.get(recGoogleStale.stableKey), 'open', 'Evidência desatualizada deve permanecer open');
    assert.equal(stateByKey.get(recIgnored.stableKey), 'ignored', 'Decisão humana ignored deve ser preservada');

    // Real PG verification of p_resolvable_stable_keys in commit_merchant_intelligence_recalculation
    assertPgReady();
    await withPgProcessLock(async () => {
        const PROD_ID = 99304;
        try {
            runPgSql(`
                INSERT INTO public.produtos (id, nome, preco, em_estoque, merchant_enabled)
                VALUES (${PROD_ID}, 'Produto F04 PG', 299.90, true, true)
                ON CONFLICT (id) DO UPDATE SET nome = EXCLUDED.nome;

                DELETE FROM public.optimization_suggestions WHERE produto_id = ${PROD_ID};
                DELETE FROM public.product_health_scores WHERE produto_id = ${PROD_ID};
                DELETE FROM public.product_health_score_snapshots WHERE produto_id = ${PROD_ID};

                INSERT INTO public.optimization_suggestions (
                    stable_key, rule_id, produto_id, category, severity, priority, state, source,
                    explanation, qualitative_impact, effort, ignored_by, ignore_reason
                ) VALUES
                    (${sqlLiteral(recCatalogFixed.stableKey)}, 'identifiers.gtin_missing', ${PROD_ID}, 'identifiers', 'medium', 65, 'open', 'local_catalog', 'e', 'i', 'minutes', NULL, NULL),
                    (${sqlLiteral(recGoogleStale.stableKey)}, 'merchant_center.disapproved', ${PROD_ID}, 'merchant_center', 'critical', 100, 'open', 'merchant_api', 'e', 'i', 'unknown', NULL, NULL),
                    (${sqlLiteral(recIgnored.stableKey)}, 'identifiers.mpn_missing', ${PROD_ID}, 'identifiers', 'low', 40, 'ignored', 'local_catalog', 'e', 'i', 'minutes', 'admin', 'Decisão humana preservada');
            `);

            const begin = runPgJsonQuery<{ generation: number }>(
                `SELECT '${RESULT_PREFIX}' || public.begin_merchant_intelligence_recalculation()::text;`
            );
            const commit = runPgJsonQuery<{ committed: boolean; recommendations_resolved: number }>(`
                SELECT '${RESULT_PREFIX}' || public.commit_merchant_intelligence_recalculation(
                    'qa-f04', now(), '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
                    ARRAY[${PROD_ID}]::bigint[],
                    ${begin.generation}::bigint,
                    ARRAY[${sqlLiteral(recCatalogFixed.stableKey)}]::text[]
                )::text;
            `);
            assert.equal(commit.committed, true);
            assert.equal(commit.recommendations_resolved, 1);

            const dbStates = runPgJsonQuery<Record<string, string>>(`
                SELECT '${RESULT_PREFIX}' || jsonb_object_agg(stable_key, state)::text
                FROM public.optimization_suggestions WHERE produto_id = ${PROD_ID};
            `);
            assert.equal(dbStates[recCatalogFixed.stableKey], 'resolved');
            assert.equal(dbStates[recGoogleStale.stableKey], 'open');
            assert.equal(dbStates[recIgnored.stableKey], 'ignored');
        } finally {
            runPgSql(`
                DELETE FROM public.audit_logs WHERE actor = 'qa-f04';
                DELETE FROM public.optimization_suggestions WHERE produto_id = ${PROD_ID};
                DELETE FROM public.product_health_score_snapshots WHERE produto_id = ${PROD_ID};
                DELETE FROM public.product_health_scores WHERE produto_id = ${PROD_ID};
                DELETE FROM public.produtos WHERE id = ${PROD_ID};
            `);
        }
    });
});

// ==============================================================================
// F05 — TRANSACTIONAL, HIGH-VOLUME, CONCURRENT, AUDITED RETENTION (REAL PG)
// ==============================================================================

test('Gate 1.1 F05 (Real PG): dry-run parity, >1000 snapshots volume, protected formula boundaries, induced rollback failure, and concurrent runs', async () => {
    assertPgReady();

    await withPgProcessLock(async () => {
        const PROD_ID = 99305;
        const Q_OLD_1 = 'qa-f05-expired-1';
        const Q_OLD_2 = 'qa-f05-expired-2';
        const Q_FRESH = 'qa-f05-fresh';

        try {
            // Seed > 1,100 snapshots (> Supabase 1000-row cap) across 2 formula versions + 3 quotes
            runPgSql(`
                INSERT INTO public.produtos (id, nome, preco, em_estoque, merchant_enabled)
                VALUES (${PROD_ID}, 'Produto F05 High Volume', 199.90, true, true)
                ON CONFLICT (id) DO UPDATE SET nome = EXCLUDED.nome;

                DELETE FROM public.product_health_score_snapshots WHERE produto_id = ${PROD_ID};
                DELETE FROM public.shipping_quotes WHERE cache_key IN (${sqlLiteral(Q_OLD_1)}, ${sqlLiteral(Q_OLD_2)}, ${sqlLiteral(Q_FRESH)});
                DELETE FROM public.audit_logs WHERE actor LIKE 'qa-f05%';

                -- 1100 old snapshots of formula v1/c1 (from 400 days ago, spaced 1 hour apart)
                -- The very first one (i=1) is the v1/c1 formula boundary and MUST be preserved even with snapshot_max_days=90!
                INSERT INTO public.product_health_score_snapshots (
                    produto_id, captured_at, content_hash,
                    technical_formula_version, technical_score, technical_status,
                    confidence_formula_version, confidence_score, confidence_status,
                    commercial_formula_version, commercial_score
                )
                SELECT
                    ${PROD_ID},
                    now() - interval '400 days' + make_interval(hours => g),
                    'f05-v1-hash-' || g,
                    'v1', 70, 'available', 'c1', 80, 'available', 'm1', NULL
                FROM generate_series(1, 1100) AS g;

                -- 6 recent snapshots of formula v2/c1 (within last 6 hours)
                -- Top 5 (keep_latest=5) AND first of v2/c1 (formula boundary) MUST all be preserved!
                INSERT INTO public.product_health_score_snapshots (
                    produto_id, captured_at, content_hash,
                    technical_formula_version, technical_score, technical_status,
                    confidence_formula_version, confidence_score, confidence_status,
                    commercial_formula_version, commercial_score
                )
                SELECT
                    ${PROD_ID},
                    now() - make_interval(hours => (7 - g)),
                    'f05-v2-hash-' || g,
                    'v2', 90, 'available', 'c1', 95, 'available', 'm1', NULL
                FROM generate_series(1, 6) AS g;

                INSERT INTO public.shipping_quotes (cache_key, provider, status, source, options, config_version, fetched_at, expires_at)
                VALUES
                    (${sqlLiteral(Q_OLD_1)}, 'superfrete', 'ok', 'calculated_provider', '[]'::jsonb, 'v1', now() - interval '60 hours', now() - interval '48 hours'),
                    (${sqlLiteral(Q_OLD_2)}, 'correios', 'failure', 'estimated_fallback', '[]'::jsonb, 'v1', now() - interval '40 hours', now() - interval '30 hours'),
                    (${sqlLiteral(Q_FRESH)}, 'superfrete', 'ok', 'calculated_provider', '[]'::jsonb, 'v1', now(), now() + interval '2 hours');
            `, 30_000);

            // 1. Dry-run reflects ALL effective deletion criteria (including >1000 snapshots AND expired quotes) without deleting anything
            const dryRunRes = runPgJsonQuery<{
                dry_run: boolean;
                snapshots_evaluated: number;
                snapshots_kept: number;
                snapshots_protected: number;
                snapshots_planned_for_removal: number;
                snapshots_deleted: number;
                expired_quotes_planned_for_removal: number;
                shipping_quotes_deleted: number;
            }>(`
                SELECT '${RESULT_PREFIX}' || public.run_merchant_3_beta_retention_maintenance(
                    'qa-f05-dry', true, 24, 90, 5, 14, 12, true
                )::text;
            `);

            assert.equal(dryRunRes.dry_run, true);
            assert.ok(dryRunRes.snapshots_evaluated >= 1106, 'Deve avaliar > 1000 snapshots sem truncamento');
            assert.ok(dryRunRes.snapshots_planned_for_removal >= 1099, 'Deve planejar remoção dos 1099 excedentes da v1');
            assert.equal(dryRunRes.snapshots_deleted, 0);
            assert.ok(dryRunRes.expired_quotes_planned_for_removal >= 2, 'Dry-run deve refletir cotações expiradas');
            assert.equal(dryRunRes.shipping_quotes_deleted, 0);

            // 2. Induced failure inside transaction rolls back BOTH snapshots & quotes & audit atomically
            const inducedRollback = runPgJsonQuery<{ snaps_after: number; quotes_after: number; audits_after: number }>(`
                CREATE TEMP TABLE _res (payload jsonb);
                DO $$
                BEGIN
                    BEGIN
                        PERFORM public.run_merchant_3_beta_retention_maintenance('qa-f05-fail', false, 24, 90, 5, 14, 12, true);
                        RAISE EXCEPTION 'INDUCED_RETENTION_FAILURE';
                    EXCEPTION
                        WHEN OTHERS THEN
                            IF SQLERRM <> 'INDUCED_RETENTION_FAILURE' THEN RAISE; END IF;
                    END;
                    INSERT INTO _res VALUES (jsonb_build_object(
                        'snaps_after', (SELECT count(*)::integer FROM public.product_health_score_snapshots WHERE produto_id = ${PROD_ID}),
                        'quotes_after', (SELECT count(*)::integer FROM public.shipping_quotes WHERE cache_key IN (${sqlLiteral(Q_OLD_1)}, ${sqlLiteral(Q_OLD_2)}, ${sqlLiteral(Q_FRESH)})),
                        'audits_after', (SELECT count(*)::integer FROM public.audit_logs WHERE actor = 'qa-f05-fail')
                    ));
                END $$;
                SELECT '${RESULT_PREFIX}' || payload::text FROM _res;
            `);
            assert.equal(inducedRollback.snaps_after, 1106, 'Falha induzida deve reverter exclusões de snapshots');
            assert.equal(inducedRollback.quotes_after, 3, 'Falha induzida deve reverter exclusões de cotações');
            assert.equal(inducedRollback.audits_after, 0, 'Falha induzida deve reverter audit_logs');

            // 3. Concurrency: TWO independent PostgreSQL connections execute retention simultaneously
            const [run1Raw, run2Raw] = await Promise.all([
                runPgSqlAsync(`
                    SELECT '${RESULT_PREFIX}' || public.run_merchant_3_beta_retention_maintenance(
                        'qa-f05-conc-1', false, 24, 90, 5, 14, 12, true
                    )::text;
                `),
                runPgSqlAsync(`
                    SELECT '${RESULT_PREFIX}' || public.run_merchant_3_beta_retention_maintenance(
                        'qa-f05-conc-2', false, 24, 90, 5, 14, 12, true
                    )::text;
                `),
            ]);

            const r1 = parsePgJson<{ snapshots_deleted: number; shipping_quotes_deleted: number }>(run1Raw);
            const r2 = parsePgJson<{ snapshots_deleted: number; shipping_quotes_deleted: number }>(run2Raw);

            // Exactly one deletes the planned rows, the second sees the clean post-retention state (no deadlock, no double delete)
            assert.equal(r1.snapshots_deleted + r2.snapshots_deleted, 1099);
            assert.equal(r1.shipping_quotes_deleted + r2.shipping_quotes_deleted, 2);

            // 4. Verify protected snapshots (v1 boundary + v2 boundary + keepLatest=5) and fresh quote survived + audit logged
            const postState = runPgJsonQuery<{
                remaining_hashes: string[];
                remaining_quotes: string[];
                audit_count: number;
            }>(`
                SELECT '${RESULT_PREFIX}' || jsonb_build_object(
                    'remaining_hashes', COALESCE((
                        SELECT jsonb_agg(content_hash ORDER BY captured_at ASC)
                        FROM public.product_health_score_snapshots WHERE produto_id = ${PROD_ID}
                    ), '[]'::jsonb),
                    'remaining_quotes', COALESCE((
                        SELECT jsonb_agg(cache_key ORDER BY cache_key ASC)
                        FROM public.shipping_quotes WHERE cache_key IN (${sqlLiteral(Q_OLD_1)}, ${sqlLiteral(Q_OLD_2)}, ${sqlLiteral(Q_FRESH)})
                    ), '[]'::jsonb),
                    'audit_count', (SELECT count(*)::integer FROM public.audit_logs WHERE actor IN ('qa-f05-conc-1', 'qa-f05-conc-2') AND action = 'merchant_beta_retention_maintenance')
                )::text;
            `);

            assert.equal(postState.remaining_hashes.length, 7, 'Deve preservar 1 boundary v1 + 1 boundary v2 + 5 recentes v2 = 7');
            assert.ok(postState.remaining_hashes.includes('f05-v1-hash-1'), 'Primeiro snapshot da fórmula v1 (boundary) DEVE ser preservado');
            assert.ok(postState.remaining_hashes.includes('f05-v2-hash-1'), 'Primeiro snapshot da fórmula v2 (boundary) DEVE ser preservado');
            assert.ok(postState.remaining_hashes.includes('f05-v2-hash-6'), 'Snapshot mais recente DEVE ser preservado');
            assert.deepEqual(postState.remaining_quotes, [Q_FRESH], 'Apenas cotação fresca deve permanecer');
            assert.equal(postState.audit_count, 2, 'Ambas execuções reais devem gerar trilha de auditoria');
        } finally {
            runPgSql(`
                DELETE FROM public.audit_logs WHERE actor LIKE 'qa-f05%';
                DELETE FROM public.shipping_quotes WHERE cache_key IN (${sqlLiteral(Q_OLD_1)}, ${sqlLiteral(Q_OLD_2)}, ${sqlLiteral(Q_FRESH)});
                DELETE FROM public.product_health_score_snapshots WHERE produto_id = ${PROD_ID};
                DELETE FROM public.produtos WHERE id = ${PROD_ID};
            `);
        }
    });
});

// ==============================================================================
// F06 — SHIPPING QUOTE PROTECTION (RATE LIMIT, PROVIDER BUDGET, DEDUP, FALLBACK)
// ==============================================================================

test('Gate 1.1 F06: admin route rate limit, per-provider budget, concurrent in-flight dedup, timeout/malformed/auth failure never official', async () => {
    resetQuoteProtectionStateForTests();

    const env = {
        MERCHANT_QUOTE_ROUTE_MAX_PER_MIN: '3',
        MERCHANT_QUOTE_SUPERFRETE_MAX_PER_MIN: '2',
        MERCHANT_QUOTE_SUPERFRETE_MAX_PER_HOUR: '5',
        MERCHANT_QUOTE_CORREIOS_MAX_PER_MIN: '1',
        MERCHANT_QUOTE_CORREIOS_MAX_PER_HOUR: '3',
    };
    const nowMs = Date.parse('2026-12-03T12:00:00.000Z');

    // 1. Admin route rate limit (3/min)
    assert.equal((await checkAdminQuoteRouteRateLimit('10.0.0.1', env, nowMs)).allowed, true);
    assert.equal((await checkAdminQuoteRouteRateLimit('10.0.0.1', env, nowMs + 100)).allowed, true);
    assert.equal((await checkAdminQuoteRouteRateLimit('10.0.0.1', env, nowMs + 200)).allowed, true);
    const blockedRoute = await checkAdminQuoteRouteRateLimit('10.0.0.1', env, nowMs + 300);
    assert.equal(blockedRoute.allowed, false);
    assert.equal(blockedRoute.scope, 'admin_route');
    assert.ok(blockedRoute.retryAfterSeconds >= 1);

    // 2. Concurrent in-flight deduplication (5 concurrent cache misses -> ONLY 1 provider call + 1 budget token!)
    resetQuoteProtectionStateForTests();
    let providerCalls = 0;
    let budgetCalls = 0;
    const storage = createMemoryQuoteCacheStorage();
    const inFlight = createInFlightQuoteDeduplicator();
    const slowAdapter: ShippingProviderAdapter = {
        id: 'superfrete',
        async quote() {
            providerCalls += 1;
            await new Promise((r) => setTimeout(r, 40));
            return {
                ok: true,
                provider: 'superfrete',
                httpStatus: 200,
                options: [
                    {
                        serviceCode: '1',
                        serviceName: 'PAC',
                        priceBrl: 29.9,
                        transitDays: 6,
                        transitMinDays: 5,
                        transitMaxDays: 7,
                        carrier: 'Correios',
                    },
                ],
            };
        },
    };

    const baseKeyInput = {
        provider: 'superfrete' as const,
        originPostalCode: '18207185',
        destinationPostalCode: '01310100',
        country: 'BR',
        weightKg: 1.2,
        lengthCm: 30,
        widthCm: 20,
        heightCm: 15,
        configVersion: 'v1_base',
    };
    const baseRequest = {
        originPostalCode: '18207185',
        destinationPostalCode: '01310100',
        country: 'BR',
        weightKg: 1.2,
        lengthCm: 30,
        widthCm: 20,
        heightCm: 15,
    };

    const concurrentResults = await Promise.all(
        Array.from({ length: 5 }, () =>
            getOrFetchShippingQuote({
                keyInput: baseKeyInput,
                request: baseRequest,
                adapter: slowAdapter,
                storage,
                nowIso: '2026-12-03T12:00:00.000Z',
                inFlight,
                beforeProviderFetch: async () => {
                    budgetCalls += 1;
                    return checkProviderQuoteBudget('superfrete', env, nowMs);
                },
            })
        )
    );

    assert.equal(providerCalls, 1, '5 chamadas concorrentes para mesma chave devem disparar apenas 1 chamada ao provedor');
    assert.equal(budgetCalls, 1, 'Apenas 1 token de orçamento do provedor deve ser consumido');
    assert.equal(concurrentResults.filter((r) => r.coalesced).length, 4);
    assert.ok(concurrentResults.every((r) => r.isOfficialQuote === true && r.entry.source === 'calculated_provider'));

    // 3. Cache hit does NOT burn provider budget!
    const cacheHitRes = await getOrFetchShippingQuote({
        keyInput: baseKeyInput,
        request: baseRequest,
        adapter: slowAdapter,
        storage,
        nowIso: '2026-12-03T12:05:00.000Z',
        inFlight,
        beforeProviderFetch: async () => {
            budgetCalls += 1;
            return checkProviderQuoteBudget('superfrete', env, nowMs + 5000);
        },
    });
    assert.equal(cacheHitRes.cacheHit, true);
    assert.equal(budgetCalls, 1, 'Cache hit não pode consumir orçamento do provedor');

    // 4. Per-provider minute budget triggers ShippingQuoteRateLimitError (429) on 3rd distinct cache miss (limit=2/min)
    await getOrFetchShippingQuote({
        keyInput: { ...baseKeyInput, destinationPostalCode: '20040020' },
        request: { ...baseRequest, destinationPostalCode: '20040020' },
        adapter: slowAdapter,
        storage,
        nowIso: '2026-12-03T12:00:01.000Z',
        inFlight,
        beforeProviderFetch: () => checkProviderQuoteBudget('superfrete', env, nowMs + 1000),
    });

    await assert.rejects(
        () =>
            getOrFetchShippingQuote({
                keyInput: { ...baseKeyInput, destinationPostalCode: '30130010' },
                request: { ...baseRequest, destinationPostalCode: '30130010' },
                adapter: slowAdapter,
                storage,
                nowIso: '2026-12-03T12:00:02.000Z',
                inFlight,
                beforeProviderFetch: () => checkProviderQuoteBudget('superfrete', env, nowMs + 2000),
            }),
        (err: unknown) => {
            assert.ok(err instanceof ShippingQuoteRateLimitError);
            assert.equal(err.status, 429);
            assert.equal(err.code, 'rate_limited');
            assert.equal(err.provider, 'superfrete');
            assert.ok(err.retryAfterSeconds >= 1);
            return true;
        }
    );

    // 5. Timeout, Malformed, Auth 401 -> NEVER presented as official quote (source='estimated_fallback', isOfficialQuote=false)
    const fallbackOpts = [
        { serviceCode: 'fb', serviceName: 'Estimativa', priceBrl: 45, transitDays: 10, transitMinDays: 8, transitMaxDays: 12, carrier: 'Estimativa' },
    ];

    const timeoutFetch: FetchLike = (_url, init) =>
        new Promise((_res, rej) => {
            init.signal?.addEventListener('abort', () => {
                const err = new Error('Aborted');
                err.name = 'AbortError';
                rej(err);
            });
        });
    const timeoutRes = await getOrFetchShippingQuote({
        keyInput: { ...baseKeyInput, destinationPostalCode: '40000001' },
        request: { ...baseRequest, destinationPostalCode: '40000001' },
        adapter: createSuperFreteAdapter({ fetchImpl: timeoutFetch, token: 'dummy-token', timeoutMs: 25 }),
        storage: createMemoryQuoteCacheStorage(),
        fallbackOptions: fallbackOpts,
    });
    assert.equal(timeoutRes.isOfficialQuote, false);
    assert.equal(timeoutRes.entry.source, 'estimated_fallback');
    assert.equal(timeoutRes.entry.failureKind, 'timeout');

    const malformedFetch: FetchLike = async () => ({
        ok: true,
        status: 200,
        json: async () => {
            throw new SyntaxError('Unexpected token');
        },
    });
    const malformedRes = await getOrFetchShippingQuote({
        keyInput: { ...baseKeyInput, destinationPostalCode: '40000002' },
        request: { ...baseRequest, destinationPostalCode: '40000002' },
        adapter: createSuperFreteAdapter({ fetchImpl: malformedFetch, token: 'dummy-token' }),
        storage: createMemoryQuoteCacheStorage(),
        fallbackOptions: fallbackOpts,
    });
    assert.equal(malformedRes.isOfficialQuote, false);
    assert.equal(malformedRes.entry.source, 'estimated_fallback');
    assert.equal(malformedRes.entry.failureKind, 'malformed');

    const authFailFetch: FetchLike = async () => ({ ok: false, status: 401, json: async () => ({}) });
    const authRes = await getOrFetchShippingQuote({
        keyInput: { ...baseKeyInput, provider: 'correios', country: 'US', destinationPostalCode: '10001' },
        request: { ...baseRequest, country: 'US', destinationPostalCode: '10001' },
        adapter: createCorreiosAdapter({ fetchImpl: authFailFetch, token: 'dummy-token' }),
        storage: createMemoryQuoteCacheStorage(),
        fallbackOptions: fallbackOpts,
    });
    assert.equal(authRes.isOfficialQuote, false);
    assert.equal(authRes.entry.source, 'estimated_fallback');
    assert.equal(authRes.entry.failureKind, 'auth');

    // 6. Verify admin route wires rate limit + 429 Retry-After and public checkout is untouched
    const routeSource = fs.readFileSync(
        path.join(process.cwd(), 'app/api/admin/merchant-intelligence/logistics/quote/route.ts'),
        'utf8'
    );
    assert.match(routeSource, /checkAdminQuoteRouteRateLimit/);
    assert.match(routeSource, /ShippingQuoteRateLimitError/);
    assert.match(routeSource, /Retry-After/);

    resetQuoteProtectionStateForTests();
});
