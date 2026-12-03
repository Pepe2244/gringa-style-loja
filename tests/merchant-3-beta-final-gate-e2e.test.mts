import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    executeMerchantReadOnlySync,
    type MerchantSyncPersistenceAdapter,
} from '../lib/merchant-sync-executor.ts';
import { resolveMerchant3BetaFlags } from '../lib/merchant-intelligence/flags.ts';
import { calculateTechnicalHealth } from '../lib/merchant-intelligence/scoring/technical.ts';
import type { ProductScoringInput } from '../lib/merchant-intelligence/scoring/input.ts';
import {
    getOrFetchShippingQuote,
    type QuoteCacheStorage,
    type CachedQuoteEntry,
    type ShippingProviderAdapter,
} from '../lib/merchant-intelligence/shipping/index.ts';
import { planRetention, type RetentionItem } from '../lib/merchant-intelligence/history/snapshots.ts';
import {
    parseCacheInvalidationBody,
    parseRetentionMaintenanceBody,
    parseShippingQuoteRequestBody,
} from '../app/api/admin/merchant-intelligence/validation.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const CONTAINER_NAME = process.env.MERCHANT_BETA_PG_CONTAINER || 'beta-db-agent1';
const RESULT_PREFIX = 'RESULT_JSON:';
const PG_LOCK_PATH = path.join(os.tmpdir(), 'gringa-merchant-beta-pg-test.lock');

function sqlLiteral(value: string): string {
    return `'${value.replace(/'/g, "''")}'`;
}

function sqlJsonb(value: unknown): string {
    return `${sqlLiteral(JSON.stringify(value))}::jsonb`;
}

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
                // lock vanished; retry
            }
            if (Date.now() > deadline) {
                throw new Error('Timeout aguardando lock de exclusividade do container PostgreSQL beta-db-agent1.');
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

function assertPgReady(): void {
    const res = spawnSync(
        'docker',
        ['exec', '-i', CONTAINER_NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-t', '-A', '-c', 'SELECT 1;'],
        { encoding: 'utf8', timeout: 8000 }
    );
    if (res.error || res.status !== 0) {
        assert.fail(
            `PostgreSQL container ${CONTAINER_NAME} indisponível — falha obrigatória (sem skip silencioso): ${
                res.error?.message || res.stderr || res.stdout
            }`
        );
    }
}

function runPgSql(sql: string, timeoutMs = 20_000): string {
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
    if (res.error) {
        throw new Error(`Erro ao invocar docker exec: ${res.error.message}`);
    }
    if (res.status !== 0) {
        throw new Error(`psql falhou (exit ${res.status}):\nSTDERR: ${res.stderr}\nSTDOUT: ${res.stdout}`);
    }
    return res.stdout || '';
}

function runPgSqlAllowError(sql: string): { ok: boolean; stdout: string; stderr: string; status: number | null } {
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
        { input: sql, encoding: 'utf8', timeout: 20_000 }
    );
    return {
        ok: !res.error && res.status === 0,
        stdout: res.stdout || '',
        stderr: res.stderr || (res.error ? res.error.message : ''),
        status: res.status,
    };
}

function runPgJsonQuery<T>(sql: string): T {
    const out = runPgSql(sql);
    const line = out
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l.startsWith(RESULT_PREFIX));
    assert.ok(line, `Esperado marcador ${RESULT_PREFIX} na saída do psql. Saída:\n${out}`);
    return JSON.parse(line.slice(RESULT_PREFIX.length)) as T;
}

function spawnPgSession(sql: string): Promise<{ ok: boolean; stdout: string; stderr: string; code: number | null }> {
    return new Promise((resolve, reject) => {
        const child = spawn(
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
            { stdio: ['pipe', 'pipe', 'pipe'] }
        );
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (chunk: Buffer) => {
            stdout += chunk.toString('utf8');
        });
        child.stderr.on('data', (chunk: Buffer) => {
            stderr += chunk.toString('utf8');
        });
        child.on('error', reject);
        child.on('close', (code) => {
            resolve({ ok: code === 0, stdout, stderr, code });
        });
        child.stdin.write(sql);
        child.stdin.end();
    });
}

function createMemorySyncAdapter(
    localProducts: Array<{ id: number; nome: string }>,
    onCommit?: (scopes: unknown[]) => void
): MerchantSyncPersistenceAdapter {
    return {
        async getIntegration() {
            return {
                data: {
                    provider: 'google_merchant',
                    enabled: true,
                    sync_mode: 'xml_primary_api_readonly',
                    merchant_account_id: '5342198765',
                    config: { write_locked: true, alpha_readonly: true },
                    last_fencing_token: 1,
                    last_synced_account_id: '5342198765',
                },
                error: null,
            };
        },
        async enqueueJob() {
            return { data: { id: 'job-b02-1' }, error: null };
        },
        async claimJob() {
            return {
                data: [{ id: 'job-b02-1', attempts: 1, max_attempts: 3, fencing_token: 2, lease_owner: 'qa-worker' }],
                error: null,
            };
        },
        async renewLease() {
            return { data: true, error: null };
        },
        async listLocalProducts() {
            return { data: localProducts, error: null };
        },
        async commitSyncResult(params) {
            onCommit?.(params.p_reconciliation_scopes);
            return {
                data: {
                    committed: true,
                    final_status: params.p_final_status ?? 'succeeded',
                    statuses_upserted: params.p_statuses.length,
                    issues_upserted: params.p_issues.length,
                    issues_resolved: 0,
                    ignored_preserved: 0,
                    reconciliation_scopes_applied: params.p_reconciliation_scopes.length,
                    fencing_token: params.p_fencing_token,
                },
                error: null,
            };
        },
        async failJob() {
            return { data: { updated: true, next_status: 'failed' }, error: null };
        },
        async insertAuditLog() {
            return { error: null };
        },
    };
}

const BASE_SYNC_DEPS = {
    isFeatureEnabled: () => true,
    writeLocked: true,
    getAuthStatus: () => ({
        configured: true,
        source: 'json' as const,
        maskedClientEmail: 'qa***@project.iam.gserviceaccount.com',
        projectId: 'gringa-style',
        missingVars: [] as string[],
        error: null,
    }),
    getAccessToken: async () => 'qa-token',
    listDataSources: async () => [],
};

// ==============================================================================
// 1. B02 — Executor Protections (projected, malformed, incomplete pagination, partial coverage, duplicate offerIds)
// ==============================================================================
test('Final Gate B02: projected response, malformed entries, incomplete pagination, partial coverage & duplicate offerIds', async () => {
    const localProducts = [
        { id: 101, nome: 'Jaqueta A' },
        { id: 102, nome: 'Calca B' },
    ];

    // 1A. Projected response blocks reconciliation even when arrays are present
    let projectedScopes: unknown[] = ['sentinel'];
    const projectedRes = await executeMerchantReadOnlySync(
        createMemorySyncAdapter(localProducts, (scopes) => {
            projectedScopes = scopes;
        }),
        { actor: 'qa', trigger: 'admin_manual', leaseOwner: 'qa-worker' },
        {
            ...BASE_SYNC_DEPS,
            fetchProducts: async () => ({
                products: [
                    {
                        offerId: '101',
                        productStatus: {
                            destinationStatuses: [{ reportingContext: 'FREE_LISTINGS', approvedCountries: ['BR'] }],
                            itemLevelIssues: [],
                        },
                    },
                    {
                        offerId: '102',
                        productStatus: {
                            destinationStatuses: [{ reportingContext: 'FREE_LISTINGS', approvedCountries: ['BR'] }],
                            itemLevelIssues: [],
                        },
                    },
                ],
                pagesFetched: 1,
                complete: true,
                truncatedByMaxPages: false,
                responseProjected: true,
            }),
        }
    );
    assert.equal(projectedRes.status, 'partial');
    assert.ok(projectedRes.partialReasons.includes('RESPONSE_PROJECTED'));
    assert.equal(projectedRes.reconciliationApplied, false);
    assert.deepEqual(projectedScopes, []);

    // 1B. Malformed product entries (null, {}, missing offerId/name) counted & classify as partial
    const malformedRes = await executeMerchantReadOnlySync(
        createMemorySyncAdapter([{ id: 101, nome: 'Jaqueta A' }]),
        { actor: 'qa', trigger: 'admin_manual', leaseOwner: 'qa-worker' },
        {
            ...BASE_SYNC_DEPS,
            fetchProducts: async () => ({
                products: [
                    null as unknown as Record<string, unknown>,
                    {} as Record<string, unknown>,
                    { title: 'Sem offerId nem name' } as Record<string, unknown>,
                    {
                        offerId: '101',
                        productStatus: {
                            destinationStatuses: [{ reportingContext: 'FREE_LISTINGS', approvedCountries: ['BR'] }],
                            itemLevelIssues: [],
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
    assert.equal(malformedRes.malformedProductEntriesCount, 3);
    assert.equal(malformedRes.status, 'partial');
    assert.ok(malformedRes.partialReasons.includes('MALFORMED_PRODUCT_ENTRIES'));
    assert.equal(malformedRes.matchedLocalProducts, 1);

    // 1C. Incomplete pagination blocks reconciliation
    let incompleteScopes: unknown[] = ['sentinel'];
    const incompleteRes = await executeMerchantReadOnlySync(
        createMemorySyncAdapter(localProducts, (scopes) => {
            incompleteScopes = scopes;
        }),
        { actor: 'qa', trigger: 'admin_manual', leaseOwner: 'qa-worker' },
        {
            ...BASE_SYNC_DEPS,
            fetchProducts: async () => ({
                products: [
                    {
                        offerId: '101',
                        productStatus: {
                            destinationStatuses: [{ reportingContext: 'FREE_LISTINGS', approvedCountries: ['BR'] }],
                            itemLevelIssues: [],
                        },
                    },
                ],
                pagesFetched: 1,
                complete: false,
                truncatedByMaxPages: true,
                responseProjected: false,
            }),
        }
    );
    assert.equal(incompleteRes.status, 'partial');
    assert.ok(incompleteRes.partialReasons.includes('PAGINATION_INCOMPLETE'));
    assert.equal(incompleteRes.reconciliationApplied, false);
    assert.deepEqual(incompleteScopes, []);

    // 1D. Partial coverage with complete response (1 of 2 local products returned):
    // Response is complete -> succeeded, reconciles ONLY observed product 101 (never touches unobserved 102)
    let partialCovScopes: Array<{ produto_id?: number }> = [];
    const partialCovRes = await executeMerchantReadOnlySync(
        createMemorySyncAdapter(localProducts, (scopes) => {
            partialCovScopes = scopes as Array<{ produto_id?: number }>;
        }),
        { actor: 'qa', trigger: 'admin_manual', leaseOwner: 'qa-worker' },
        {
            ...BASE_SYNC_DEPS,
            fetchProducts: async () => ({
                products: [
                    {
                        offerId: '101',
                        productStatus: {
                            destinationStatuses: [{ reportingContext: 'FREE_LISTINGS', approvedCountries: ['BR'] }],
                            itemLevelIssues: [],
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
    assert.equal(partialCovRes.status, 'succeeded');
    assert.equal(partialCovRes.matchedLocalProducts, 1);
    assert.equal(partialCovRes.reconciliationApplied, true);
    assert.equal(partialCovScopes.length, 1);
    assert.equal(partialCovScopes[0]?.produto_id, 101);

    // 1E. Real duplicate offerIds counted & classify as partial
    const dupRes = await executeMerchantReadOnlySync(
        createMemorySyncAdapter([{ id: 101, nome: 'Jaqueta A' }]),
        { actor: 'qa', trigger: 'admin_manual', leaseOwner: 'qa-worker' },
        {
            ...BASE_SYNC_DEPS,
            fetchProducts: async () => ({
                products: [
                    {
                        offerId: '101',
                        productStatus: {
                            destinationStatuses: [{ reportingContext: 'FREE_LISTINGS', approvedCountries: ['BR'] }],
                            itemLevelIssues: [],
                        },
                    },
                    {
                        offerId: '101',
                        productStatus: {
                            destinationStatuses: [{ reportingContext: 'FREE_LISTINGS', approvedCountries: ['BR'] }],
                            itemLevelIssues: [],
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
    assert.equal(dupRes.duplicateOfferIdsCount, 1);
    assert.equal(dupRes.status, 'partial');
    assert.ok(dupRes.partialReasons.includes('DUPLICATE_OFFER_IDS'));
});

// ==============================================================================
// 2. B04 — Atomic Recalculation Rollback in Real PostgreSQL
// ==============================================================================
test('Final Gate B04 (Real PG): commit_merchant_intelligence_recalculation rolls back atomically on invalid recommendation', async () => {
    assertPgReady();
    await withPgProcessLock(async () => {
        const PROD_ID = 99204;
        const ACTOR = 'qa-agent4-b04-rollback';

        try {
            runPgSql(`
                INSERT INTO public.produtos (id, nome, preco, em_estoque, merchant_enabled)
                VALUES (${PROD_ID}, 'Produto B04 Rollback', 150.00, true, true)
                ON CONFLICT (id) DO UPDATE SET nome = EXCLUDED.nome;
                DELETE FROM public.product_health_scores WHERE produto_id = ${PROD_ID};
                DELETE FROM public.product_health_score_snapshots WHERE produto_id = ${PROD_ID};
                DELETE FROM public.optimization_suggestions WHERE produto_id = ${PROD_ID};
                DELETE FROM public.audit_logs WHERE actor = ${sqlLiteral(ACTOR)};
            `);

            const validScore = [
                {
                    produto_id: PROD_ID,
                    technical_formula_version: 'tech-v1.0',
                    technical_score: 88,
                    technical_status: 'available',
                    technical_coverage: 0.9,
                    confidence_formula_version: 'conf-v1.0',
                    confidence_score: 85,
                    confidence_status: 'available',
                    provisional_technical: false,
                    commercial_formula_version: 'comm-v1.0',
                    commercial_score: null,
                    commercial_status: 'insufficient_data',
                },
            ];
            const validSnapshot = [
                {
                    produto_id: PROD_ID,
                    captured_at: '2026-12-02T18:00:00Z',
                    content_hash: 'hash-b04-should-rollback',
                    technical_formula_version: 'tech-v1.0',
                    technical_score: 88,
                    technical_status: 'available',
                    confidence_formula_version: 'conf-v1.0',
                    confidence_score: 85,
                    confidence_status: 'available',
                    commercial_formula_version: 'comm-v1.0',
                    commercial_score: null,
                },
            ];
            const invalidRecommendation = [
                {
                    stable_key: `rec:${PROD_ID}:invalid_sev`,
                    rule_id: 'RULE_INVALID',
                    produto_id: PROD_ID,
                    category: 'INVALID_CATEGORY',
                    severity: 'INVALID_SEVERITY',
                    priority: 90,
                    source: 'rules_engine',
                    explanation: 'Should trigger check_violation rollback',
                    qualitative_impact: 'High',
                    effort: 'minutes',
                },
            ];

            const res = runPgSqlAllowError(`
                SELECT public.commit_merchant_intelligence_recalculation(
                    ${sqlLiteral(ACTOR)},
                    '2026-12-02T18:00:00Z'::timestamptz,
                    ${sqlJsonb(validScore)},
                    ${sqlJsonb(validSnapshot)},
                    ${sqlJsonb(invalidRecommendation)},
                    ARRAY[${PROD_ID}]::bigint[]
                );
            `);

            assert.equal(res.ok, false, 'RPC deve lançar exceção ao violar CHECK constraint de recomendação');
            assert.match(res.stderr, /check constraint|violates check/i);

            const counts = runPgJsonQuery<{
                scores: number;
                snapshots: number;
                suggestions: number;
                audits: number;
            }>(`
                SELECT '${RESULT_PREFIX}' || jsonb_build_object(
                    'scores', (SELECT count(*)::integer FROM public.product_health_scores WHERE produto_id = ${PROD_ID}),
                    'snapshots', (SELECT count(*)::integer FROM public.product_health_score_snapshots WHERE produto_id = ${PROD_ID}),
                    'suggestions', (SELECT count(*)::integer FROM public.optimization_suggestions WHERE produto_id = ${PROD_ID}),
                    'audits', (SELECT count(*)::integer FROM public.audit_logs WHERE actor = ${sqlLiteral(ACTOR)})
                )::text;
            `);

            assert.equal(counts.scores, 0, '0 rows em product_health_scores após rollback');
            assert.equal(counts.snapshots, 0, '0 rows em product_health_score_snapshots após rollback');
            assert.equal(counts.suggestions, 0, '0 rows em optimization_suggestions após rollback');
            assert.equal(counts.audits, 0, '0 rows em audit_logs após rollback');
        } finally {
            runPgSql(`
                DELETE FROM public.audit_logs WHERE actor = ${sqlLiteral(ACTOR)};
                DELETE FROM public.optimization_suggestions WHERE produto_id = ${PROD_ID};
                DELETE FROM public.product_health_score_snapshots WHERE produto_id = ${PROD_ID};
                DELETE FROM public.product_health_scores WHERE produto_id = ${PROD_ID};
                DELETE FROM public.produtos WHERE id = ${PROD_ID};
            `);
        }
    });
});

// ==============================================================================
// 3. B05 & B10 — Multi-Connection Real PostgreSQL Concurrency (2 independent psql sessions)
// ==============================================================================
test('Final Gate B05 & B10 (Real Multi-Connection PG): concurrent dedup, A->B->A evolution & human decision vs recalculation race', async () => {
    assertPgReady();
    await withPgProcessLock(async () => {
        const PROD_ID = 99205;
        const ACTOR = 'qa-agent4-b05-b10';
        const STABLE_KEY = `rec:${PROD_ID}:missing_gtin_concurrent`;
        const IGNORE_REASON = 'Justificativa valida concorrente';

        const makeScore = (scoreVal: number) => [
            {
                produto_id: PROD_ID,
                technical_formula_version: 'tech-v1.0',
                technical_score: scoreVal,
                technical_status: 'available',
                technical_coverage: 0.9,
                confidence_formula_version: 'conf-v1.0',
                confidence_score: 85,
                confidence_status: 'available',
                provisional_technical: false,
                commercial_formula_version: 'comm-v1.0',
                commercial_score: null,
                commercial_status: 'insufficient_data',
            },
        ];

        const makeSnapshot = (hash: string, capturedAt: string, scoreVal: number) => [
            {
                produto_id: PROD_ID,
                captured_at: capturedAt,
                content_hash: hash,
                technical_formula_version: 'tech-v1.0',
                technical_score: scoreVal,
                technical_status: 'available',
                confidence_formula_version: 'conf-v1.0',
                confidence_score: 85,
                confidence_status: 'available',
                commercial_formula_version: 'comm-v1.0',
                commercial_score: null,
            },
        ];

        try {
            runPgSql(`
                INSERT INTO public.produtos (id, nome, preco, em_estoque, merchant_enabled)
                VALUES (${PROD_ID}, 'Produto B05 B10 Concurrency', 220.00, true, true)
                ON CONFLICT (id) DO UPDATE SET nome = EXCLUDED.nome;
                DELETE FROM public.optimization_suggestions WHERE produto_id = ${PROD_ID};
                DELETE FROM public.product_health_score_snapshots WHERE produto_id = ${PROD_ID};
                DELETE FROM public.product_health_scores WHERE produto_id = ${PROD_ID};
                DELETE FROM public.audit_logs WHERE actor IN (${sqlLiteral(ACTOR)}, 'admin-qa4-concurrent');
            `);

            // Test A: TWO concurrent psql sessions calling commit_merchant_intelligence_recalculation with SAME content_hash
            const sqlSameHash = `
                SELECT '${RESULT_PREFIX}' || public.commit_merchant_intelligence_recalculation(
                    ${sqlLiteral(ACTOR)},
                    '2026-12-02T19:00:00Z'::timestamptz,
                    ${sqlJsonb(makeScore(80))},
                    ${sqlJsonb(makeSnapshot('hash_A', '2026-12-02T19:00:00Z', 80))},
                    '[]'::jsonb,
                    ARRAY[]::bigint[]
                )::text;
            `;
            const [s1, s2] = await Promise.all([spawnPgSession(sqlSameHash), spawnPgSession(sqlSameHash)]);
            assert.equal(s1.ok, true, `Sessao 1 falhou: ${s1.stderr}`);
            assert.equal(s2.ok, true, `Sessao 2 falhou: ${s2.stderr}`);

            const parseSessionJson = (stdout: string) => {
                const line = stdout
                    .split(/\r?\n/)
                    .map((l) => l.trim())
                    .find((l) => l.startsWith(RESULT_PREFIX));
                assert.ok(line, `Esperado ${RESULT_PREFIX} em: ${stdout}`);
                return JSON.parse(line.slice(RESULT_PREFIX.length)) as {
                    committed: boolean;
                    snapshots_created: number;
                    snapshots_deduplicated: number;
                };
            };

            const r1 = parseSessionJson(s1.stdout);
            const r2 = parseSessionJson(s2.stdout);
            assert.equal(r1.committed, true);
            assert.equal(r2.committed, true);
            assert.equal(r1.snapshots_created + r2.snapshots_created, 1, 'Exatamente 1 snapshot criado entre 2 sessoes concorrentes');
            assert.equal(r1.snapshots_deduplicated + r2.snapshots_deduplicated, 1, 'Exatamente 1 snapshot deduplicado pelo advisory lock');

            const snapCountA = runPgJsonQuery<number>(`
                SELECT '${RESULT_PREFIX}' || count(*)::text
                FROM public.product_health_score_snapshots
                WHERE produto_id = ${PROD_ID};
            `);
            assert.equal(snapCountA, 1, 'ZERO duplicatas em product_health_score_snapshots');

            // Test B: Legitimate A -> B -> A evolution (hash_A already exists -> insert hash_B -> insert hash_A again)
            runPgSql(`
                SELECT public.commit_merchant_intelligence_recalculation(
                    ${sqlLiteral(ACTOR)},
                    '2026-12-02T19:05:00Z'::timestamptz,
                    ${sqlJsonb(makeScore(70))},
                    ${sqlJsonb(makeSnapshot('hash_B', '2026-12-02T19:05:00Z', 70))},
                    '[]'::jsonb,
                    ARRAY[]::bigint[]
                );
                SELECT public.commit_merchant_intelligence_recalculation(
                    ${sqlLiteral(ACTOR)},
                    '2026-12-02T19:10:00Z'::timestamptz,
                    ${sqlJsonb(makeScore(80))},
                    ${sqlJsonb(makeSnapshot('hash_A', '2026-12-02T19:10:00Z', 80))},
                    '[]'::jsonb,
                    ARRAY[]::bigint[]
                );
            `);

            const hashes = runPgJsonQuery<string[]>(`
                SELECT '${RESULT_PREFIX}' || jsonb_agg(content_hash ORDER BY captured_at ASC, id ASC)::text
                FROM public.product_health_score_snapshots
                WHERE produto_id = ${PROD_ID};
            `);
            assert.deepEqual(hashes, ['hash_A', 'hash_B', 'hash_A'], 'Evolucao A -> B -> A deve preservar 3 snapshots em ordem cronologica');

            // Test C: Concurrent human decision (ignored) vs recalculation (finding still open)
            runPgSql(`
                INSERT INTO public.optimization_suggestions (
                    stable_key, rule_id, produto_id, category, severity, priority,
                    state, source, explanation, qualitative_impact, effort
                ) VALUES (
                    ${sqlLiteral(STABLE_KEY)},
                    'MISSING_GTIN',
                    ${PROD_ID},
                    'identifiers',
                    'high',
                    80,
                    'open',
                    'rules_engine',
                    'Produto sem GTIN valido',
                    'Alta',
                    'minutes'
                );
            `);

            const findingOpenPayload = [
                {
                    stable_key: STABLE_KEY,
                    rule_id: 'MISSING_GTIN',
                    produto_id: PROD_ID,
                    category: 'identifiers',
                    severity: 'high',
                    priority: 80,
                    source: 'rules_engine',
                    explanation: 'Produto sem GTIN valido (recalculado)',
                    qualitative_impact: 'Alta',
                    effort: 'minutes',
                },
            ];

            const sqlHumanDecision = `
                SELECT '${RESULT_PREFIX}' || public.admin_transition_optimization_suggestion(
                    ${sqlLiteral(STABLE_KEY)},
                    'ignored',
                    'admin-qa4-concurrent',
                    ${sqlLiteral(IGNORE_REASON)}
                )::text;
            `;
            const sqlRecalcRace = `
                SELECT pg_sleep(0.05);
                SELECT '${RESULT_PREFIX}' || public.commit_merchant_intelligence_recalculation(
                    ${sqlLiteral(ACTOR)},
                    '2026-12-02T19:15:00Z'::timestamptz,
                    ${sqlJsonb(makeScore(80))},
                    '[]'::jsonb,
                    ${sqlJsonb(findingOpenPayload)},
                    ARRAY[${PROD_ID}]::bigint[]
                )::text;
            `;

            const [humanRes, recalcRes] = await Promise.all([
                spawnPgSession(sqlHumanDecision),
                spawnPgSession(sqlRecalcRace),
            ]);
            assert.equal(humanRes.ok, true, `Sessao decisao humana falhou: ${humanRes.stderr}`);
            assert.equal(recalcRes.ok, true, `Sessao recalculo concorrente falhou: ${recalcRes.stderr}`);

            const recAfterRace = runPgJsonQuery<{
                state: string;
                ignore_reason: string | null;
                ignored_by: string | null;
            }>(`
                SELECT '${RESULT_PREFIX}' || jsonb_build_object(
                    'state', state,
                    'ignore_reason', ignore_reason,
                    'ignored_by', ignored_by
                )::text
                FROM public.optimization_suggestions
                WHERE stable_key = ${sqlLiteral(STABLE_KEY)};
            `);

            assert.equal(recAfterRace.state, 'ignored', 'Estado ignored DEVE ser 100% preservado sob concorrencia');
            assert.equal(recAfterRace.ignore_reason, IGNORE_REASON, 'ignore_reason DEVE ser 100% preservado sob concorrencia');
            assert.equal(recAfterRace.ignored_by, 'admin-qa4-concurrent');
        } finally {
            runPgSql(`
                DELETE FROM public.audit_logs WHERE actor IN (${sqlLiteral(ACTOR)}, 'admin-qa4-concurrent');
                DELETE FROM public.optimization_suggestions WHERE produto_id = ${PROD_ID};
                DELETE FROM public.product_health_score_snapshots WHERE produto_id = ${PROD_ID};
                DELETE FROM public.product_health_scores WHERE produto_id = ${PROD_ID};
                DELETE FROM public.produtos WHERE id = ${PROD_ID};
            `);
        }
    });
});

// ==============================================================================
// 4. B03 — Operational Shipping Quote Cache (Validation + Real PG shipping_quotes lifecycle)
// ==============================================================================
test('Final Gate B03 (Real PG): shipping quote validation + full cache lifecycle in public.shipping_quotes', async () => {
    // 4A. Validation checks
    const validBr = parseShippingQuoteRequestBody({
        productId: 28,
        destinationPostalCode: '01310-100',
        country: 'br',
        provider: 'superfrete',
    });
    assert.equal(validBr.ok, true);
    if (validBr.ok) {
        assert.equal(validBr.value.destinationPostalCode, '01310100');
        assert.equal(validBr.value.country, 'BR');
    }

    const badCep = parseShippingQuoteRequestBody({
        productId: 28,
        destinationPostalCode: '1234',
        country: 'BR',
        provider: 'superfrete',
    });
    assert.equal(badCep.ok, false);

    const badCountry = parseShippingQuoteRequestBody({
        productId: 28,
        destinationPostalCode: '01310100',
        country: 'BRAZIL',
        provider: 'correios',
    });
    assert.equal(badCountry.ok, false);

    const superFreteIntl = parseShippingQuoteRequestBody({
        productId: 28,
        destinationPostalCode: '10001',
        country: 'US',
        provider: 'superfrete',
    });
    assert.equal(superFreteIntl.ok, false);

    const badProvider = parseShippingQuoteRequestBody({
        productId: 28,
        destinationPostalCode: '01310100',
        country: 'BR',
        provider: 'fedex',
    });
    assert.equal(badProvider.ok, false);

    const validInv = parseCacheInvalidationBody({ action: 'invalidate', provider: 'superfrete', expiredOnly: false });
    assert.equal(validInv.ok, true);
    const badInv = parseCacheInvalidationBody({ action: 'delete_all' });
    assert.equal(badInv.ok, false);

    // 4B. Full operational cache lifecycle backed by real public.shipping_quotes in beta-db-agent1
    assertPgReady();
    await withPgProcessLock(async () => {
        const keyPrefix = 'qa-b03-';
        const pgStorage: QuoteCacheStorage = {
            async get(key: string): Promise<CachedQuoteEntry | null> {
                return runPgJsonQuery<CachedQuoteEntry | null>(`
                    SELECT '${RESULT_PREFIX}' || COALESCE(
                        (SELECT jsonb_build_object(
                            'key', cache_key,
                            'provider', provider,
                            'status', status,
                            'source', source,
                            'options', options,
                            'failureKind', failure_kind,
                            'configVersion', config_version,
                            'fetchedAt', to_char(fetched_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                            'expiresAt', to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
                        )::text
                        FROM public.shipping_quotes
                        WHERE cache_key = ${sqlLiteral(keyPrefix + key)}),
                        'null'
                    );
                `);
            },
            async put(entry: CachedQuoteEntry): Promise<void> {
                runPgSql(`
                    INSERT INTO public.shipping_quotes (
                        cache_key, provider, status, source, options, failure_kind, config_version, fetched_at, expires_at
                    ) VALUES (
                        ${sqlLiteral(keyPrefix + entry.key)},
                        ${sqlLiteral(entry.provider)},
                        ${sqlLiteral(entry.status)},
                        ${sqlLiteral(entry.source)},
                        ${sqlJsonb(entry.options)},
                        ${entry.failureKind ? sqlLiteral(entry.failureKind) : 'NULL'},
                        ${sqlLiteral(entry.configVersion)},
                        ${sqlLiteral(entry.fetchedAt)}::timestamptz,
                        ${sqlLiteral(entry.expiresAt)}::timestamptz
                    )
                    ON CONFLICT (cache_key) DO UPDATE SET
                        provider = EXCLUDED.provider,
                        status = EXCLUDED.status,
                        source = EXCLUDED.source,
                        options = EXCLUDED.options,
                        failure_kind = EXCLUDED.failure_kind,
                        config_version = EXCLUDED.config_version,
                        fetched_at = EXCLUDED.fetched_at,
                        expires_at = EXCLUDED.expires_at;
                `);
            },
            async invalidate(selector): Promise<number> {
                const clauses: string[] = [`cache_key LIKE ${sqlLiteral(keyPrefix + '%')}`];
                if (selector.key !== undefined) clauses.push(`cache_key = ${sqlLiteral(keyPrefix + selector.key)}`);
                if (selector.provider !== undefined) clauses.push(`provider = ${sqlLiteral(selector.provider)}`);
                if (selector.configVersionNot !== undefined) {
                    clauses.push(`config_version <> ${sqlLiteral(selector.configVersionNot)}`);
                }
                if (selector.expiredBefore !== undefined) {
                    clauses.push(`expires_at < ${sqlLiteral(selector.expiredBefore)}::timestamptz`);
                }
                return runPgJsonQuery<number>(`
                    WITH deleted AS (
                        DELETE FROM public.shipping_quotes
                        WHERE ${clauses.join(' AND ')}
                        RETURNING cache_key
                    )
                    SELECT '${RESULT_PREFIX}' || count(*)::text FROM deleted;
                `);
            },
        };

        try {
            runPgSql(`DELETE FROM public.shipping_quotes WHERE cache_key LIKE ${sqlLiteral(keyPrefix + '%')};`);

            let providerCalls = 0;
            let forceFail503 = false;
            const adapter: ShippingProviderAdapter = {
                id: 'superfrete',
                async quote() {
                    providerCalls += 1;
                    if (forceFail503) {
                        return {
                            ok: false,
                            provider: 'superfrete',
                            kind: 'http_5xx',
                            httpStatus: 503,
                            message: 'Service Unavailable',
                        };
                    }
                    return {
                        ok: true,
                        provider: 'superfrete',
                        httpStatus: 200,
                        options: [
                            {
                                serviceCode: 'PAC',
                                serviceName: 'PAC',
                                priceBrl: 29.9,
                                transitDays: 6,
                                transitMinDays: 5,
                                transitMaxDays: 8,
                                carrier: 'Correios',
                            },
                        ],
                    };
                },
            };

            const baseKeyInput = {
                provider: 'superfrete',
                originPostalCode: '01001000',
                destinationPostalCode: '01310100',
                country: 'BR',
                weightKg: 0.5,
                lengthCm: 25,
                widthCm: 20,
                heightCm: 10,
                configVersion: 'cfg-v1',
            };
            const baseRequest = {
                originPostalCode: '01001000',
                destinationPostalCode: '01310100',
                country: 'BR',
                weightKg: 0.5,
                lengthCm: 25,
                widthCm: 20,
                heightCm: 10,
            };

            // 1. Cache miss -> persisted in shipping_quotes
            const miss1 = await getOrFetchShippingQuote({
                keyInput: baseKeyInput,
                request: baseRequest,
                adapter,
                storage: pgStorage,
                nowIso: '2026-12-02T10:00:00.000Z',
            });
            assert.equal(miss1.cacheHit, false);
            assert.equal(miss1.isOfficialQuote, true);
            assert.equal(miss1.entry.source, 'calculated_provider');
            assert.equal(providerCalls, 1);

            // 2. Cache hit -> no provider call
            const hit1 = await getOrFetchShippingQuote({
                keyInput: baseKeyInput,
                request: baseRequest,
                adapter,
                storage: pgStorage,
                nowIso: '2026-12-02T10:10:00.000Z',
            });
            assert.equal(hit1.cacheHit, true);
            assert.equal(hit1.isOfficialQuote, true);
            assert.equal(providerCalls, 1);

            // 3. Expiry -> cache miss
            const expiredMiss = await getOrFetchShippingQuote({
                keyInput: baseKeyInput,
                request: baseRequest,
                adapter,
                storage: pgStorage,
                nowIso: '2026-12-02T11:00:00.000Z',
            });
            assert.equal(expiredMiss.cacheHit, false);
            assert.equal(providerCalls, 2);

            // 4. configVersion invalidation -> deletes old entries in PG
            const removed = await pgStorage.invalidate({ configVersionNot: 'cfg-v2' });
            assert.equal(removed, 1);

            // 5. Provider 503 failure -> falls back to estimated_fallback (isOfficialQuote: false, NEVER official)
            forceFail503 = true;
            const fallbackRes = await getOrFetchShippingQuote({
                keyInput: { ...baseKeyInput, configVersion: 'cfg-v2' },
                request: baseRequest,
                adapter,
                storage: pgStorage,
                nowIso: '2026-12-02T11:05:00.000Z',
                fallbackOptions: [
                    {
                        serviceCode: 'EST',
                        serviceName: 'Estimativa Regional',
                        priceBrl: 34.0,
                        transitDays: 8,
                        transitMinDays: 6,
                        transitMaxDays: 10,
                        carrier: null,
                    },
                ],
            });
            assert.equal(fallbackRes.cacheHit, false);
            assert.equal(fallbackRes.isOfficialQuote, false);
            assert.equal(fallbackRes.entry.source, 'estimated_fallback');
            assert.equal(fallbackRes.entry.status, 'failure');
            assert.equal(fallbackRes.entry.failureKind, 'http_5xx');

            // Verify persisted row in PostgreSQL is strictly estimated_fallback
            const pgRow = runPgJsonQuery<{ source: string; status: string; failure_kind: string }>(`
                SELECT '${RESULT_PREFIX}' || jsonb_build_object(
                    'source', source,
                    'status', status,
                    'failure_kind', failure_kind
                )::text
                FROM public.shipping_quotes
                WHERE cache_key = ${sqlLiteral(keyPrefix + fallbackRes.entry.key)};
            `);
            assert.equal(pgRow.source, 'estimated_fallback');
            assert.equal(pgRow.status, 'failure');
            assert.equal(pgRow.failure_kind, 'http_5xx');
        } finally {
            runPgSql(`DELETE FROM public.shipping_quotes WHERE cache_key LIKE ${sqlLiteral(keyPrefix + '%')};`);
        }
    });
});

// ==============================================================================
// 5. B07 — Promotional Fields inicio_promocao / fim_promocao
// ==============================================================================
test('Final Gate B07: promotional windows (future, active, expired, open-ended, inconsistent) & service.ts column names', () => {
    const nowIso = '2026-12-02T12:00:00Z';

    const makeInput = (overrides: Partial<ProductScoringInput['catalog']>): ProductScoringInput => ({
        productId: 500,
        catalog: {
            name: 'Jaqueta Gringa Premium',
            slug: 'jaqueta-gringa-premium',
            description: 'Jaqueta importada de alta qualidade com acabamento reforcado e forro termico.',
            price: 200,
            promoPrice: null,
            promoStart: null,
            promoEnd: null,
            inStock: true,
            availability: 'in_stock',
            imageCount: 4,
            hasMainImage: true,
            googleProductCategory: 'Apparel & Accessories > Clothing > Outerwear',
            productType: 'Jaquetas',
            condition: 'new',
            brand: 'Gringa Style',
            gtin: '7891234567895',
            mpn: 'GS-500',
            identifierExists: true,
            color: 'Preto',
            size: 'M',
            gender: 'male',
            ageGroup: 'adult',
            material: 'Algodao',
            requiresApparelAttributes: true,
            createdAt: '2026-12-01T10:00:00Z',
            updatedAt: '2026-12-02T10:00:00Z',
            ...overrides,
        },
        google: {
            approval: 'approved',
            associated: true,
            responseComplete: true,
            issuesObserved: true,
            issues: [],
            observedAt: '2026-12-02T11:00:00Z',
        },
        shipping: null,
        shippingObservedAt: null,
        seoSchema: null,
        consistency: null,
    });

    const getPromoEvidence = (res: ReturnType<typeof calculateTechnicalHealth>) =>
        res.evidence.find((e) => e.id === 'price_availability.promo_consistency');

    // Future promo (start > now)
    const futureRes = calculateTechnicalHealth(
        makeInput({ promoPrice: 149.9, promoStart: '2026-12-10T00:00:00Z', promoEnd: '2026-12-20T00:00:00Z' }),
        nowIso
    );
    assert.equal(getPromoEvidence(futureRes)?.state, 'confirmed');
    assert.match(getPromoEvidence(futureRes)?.detail || '', /agendada|futuro/i);

    // Active promo (start <= now <= end)
    const activeRes = calculateTechnicalHealth(
        makeInput({ promoPrice: 149.9, promoStart: '2026-12-01T00:00:00Z', promoEnd: '2026-12-10T00:00:00Z' }),
        nowIso
    );
    assert.equal(getPromoEvidence(activeRes)?.state, 'confirmed');
    assert.match(getPromoEvidence(activeRes)?.detail || '', /ativa/i);

    // Expired promo (end < now)
    const expiredRes = calculateTechnicalHealth(
        makeInput({ promoPrice: 149.9, promoStart: '2026-11-01T00:00:00Z', promoEnd: '2026-11-30T00:00:00Z' }),
        nowIso
    );
    assert.equal(getPromoEvidence(expiredRes)?.state, 'not_applicable');
    assert.ok(expiredRes.notApplicableCriteria.includes('price_availability.promo_expired'));

    // Open-ended promo (promoPrice < price, no start/end)
    const openEndedRes = calculateTechnicalHealth(
        makeInput({ promoPrice: 159.9, promoStart: null, promoEnd: null }),
        nowIso
    );
    assert.equal(getPromoEvidence(openEndedRes)?.state, 'confirmed');

    // Inconsistent promo: promoPrice >= price
    const badPriceRes = calculateTechnicalHealth(
        makeInput({ promoPrice: 250, promoStart: '2026-12-01T00:00:00Z', promoEnd: '2026-12-10T00:00:00Z' }),
        nowIso
    );
    assert.equal(getPromoEvidence(badPriceRes)?.state, 'invalid');

    // Inconsistent promo: end <= start
    const badDatesRes = calculateTechnicalHealth(
        makeInput({ promoPrice: 149.9, promoStart: '2026-12-10T00:00:00Z', promoEnd: '2026-12-05T00:00:00Z' }),
        nowIso
    );
    assert.equal(getPromoEvidence(badDatesRes)?.state, 'invalid');

    // Static verification on service.ts
    const serviceSource = fs.readFileSync(
        path.join(ROOT_DIR, 'lib', 'merchant-intelligence', 'service.ts'),
        'utf8'
    );
    assert.ok(serviceSource.includes('inicio_promocao'), 'service.ts deve usar inicio_promocao');
    assert.ok(serviceSource.includes('fim_promocao'), 'service.ts deve usar fim_promocao');
    assert.equal(serviceSource.includes('promocao_inicio'), false, 'service.ts NAO pode referenciar promocao_inicio');
    assert.equal(serviceSource.includes('promocao_fim'), false, 'service.ts NAO pode referenciar promocao_fim');
});

// ==============================================================================
// 6. B08 — Query Error Propagation & Unknown/Stale Scoring
// ==============================================================================
test('Final Gate B08: service.ts checks .error on all 9 Supabase tables, guards reconciledProductIds, and scoring preserves unknown/stale semantics', () => {
    const serviceSource = fs.readFileSync(
        path.join(ROOT_DIR, 'lib', 'merchant-intelligence', 'service.ts'),
        'utf8'
    );

    const requiredTables = [
        'produtos',
        'shipping_policies',
        'merchant_product_status',
        'merchant_issues',
        'merchant_integrations',
        'merchant_sync_jobs',
        'product_health_scores',
        'optimization_suggestions',
        'shipping_quotes',
    ];
    for (const table of requiredTables) {
        assert.ok(serviceSource.includes(`.from('${table}')`), `service.ts deve consultar tabela ${table}`);
    }

    // Verify F04 per-recommendation evidence guard replaces coarse allSourcesHealthy check
    assert.match(serviceSource, /collectResolvableRecommendationKeys/);
    assert.match(serviceSource, /p_resolvable_stable_keys:\s*resolvableStableKeysList/);
    assert.match(serviceSource, /productsRes\.error/);
    assert.match(serviceSource, /policiesRes\.error/);
    assert.match(serviceSource, /statusRes\.error/);
    assert.match(serviceSource, /issuesRes\.error/);
    assert.match(serviceSource, /integrationRes\.error/);
    assert.match(serviceSource, /latestSyncJobRes\.error/);
    assert.match(serviceSource, /scoresRes\.error/);
    assert.match(serviceSource, /suggestionsRes\.error/);
    assert.match(serviceSource, /quotesRes\.error/);

    // Scoring with unknown (null) vs stale data
    const nowIso = '2026-12-02T12:00:00Z';
    const unknownAndStale = calculateTechnicalHealth(
        {
            productId: 600,
            catalog: {
                name: 'Produto Parcial',
                slug: 'produto-parcial',
                description: null,
                price: 120,
                promoPrice: null,
                promoStart: null,
                promoEnd: null,
                inStock: null,
                availability: null,
                imageCount: 1,
                hasMainImage: true,
                googleProductCategory: null,
                productType: null,
                condition: 'new',
                brand: 'Gringa',
                gtin: null,
                mpn: null,
                identifierExists: null,
                color: null,
                size: null,
                gender: null,
                ageGroup: null,
                material: null,
                requiresApparelAttributes: false,
                createdAt: '2025-01-01T00:00:00Z',
                updatedAt: '2025-01-01T00:00:00Z', // stale
            },
            google: {
                approval: 'approved',
                associated: true,
                responseComplete: true,
                issuesObserved: true,
                issues: [],
                observedAt: '2026-10-01T00:00:00Z', // stale (> GOOGLE_STALE_HOURS)
            },
            shipping: null,
            shippingObservedAt: null,
            seoSchema: null,
            consistency: null,
        },
        nowIso
    );

    assert.ok(unknownAndStale.unknownFields.includes('catalog.availability'), 'Campo null deve ir para unknownFields');
    assert.ok(
        unknownAndStale.evidence.some((e) => e.id === 'google_status.approval' && e.state === 'stale'),
        'Evidencia antiga deve ser classificada como stale (nunca 0)'
    );
    assert.ok(unknownAndStale.score !== null && unknownAndStale.score > 0, 'Desconhecido/stale nao zera nota');
});

// ==============================================================================
// 7. B09 — Operational Retention in Real PostgreSQL + planRetention + parseRetentionMaintenanceBody
// ==============================================================================
test('Final Gate B09 (Real PG): cleanup_merchant_3_beta_retention, planRetention & parseRetentionMaintenanceBody', async () => {
    // 7A. parseRetentionMaintenanceBody
    assert.deepEqual(parseRetentionMaintenanceBody(undefined), { ok: true, value: { dryRun: false } });
    assert.deepEqual(parseRetentionMaintenanceBody({ dryRun: true, quoteGraceHours: 48, snapshotMaxDays: 180 }), {
        ok: true,
        value: { dryRun: true, quoteGraceHours: 48, snapshotMaxDays: 180 },
    });
    assert.equal(parseRetentionMaintenanceBody({ dryRun: 'yes' }).ok, false);
    assert.equal(parseRetentionMaintenanceBody({ quoteGraceHours: 0 }).ok, false);
    assert.equal(parseRetentionMaintenanceBody({ quoteGraceHours: 999 }).ok, false);
    assert.equal(parseRetentionMaintenanceBody({ snapshotMaxDays: 3 }).ok, false);
    assert.equal(parseRetentionMaintenanceBody({ snapshotMaxDays: 4000 }).ok, false);

    // 7B. planRetention pure deterministic check
    const retentionItems: RetentionItem[] = [
        { id: 's-old-v1', productId: 1, capturedAt: '2025-01-01T00:00:00Z', technicalFormulaVersion: 'v1', confidenceFormulaVersion: 'c1' },
        { id: 's-old-v1-dup', productId: 1, capturedAt: '2025-01-02T00:00:00Z', technicalFormulaVersion: 'v1', confidenceFormulaVersion: 'c1' },
        { id: 's-recent-1', productId: 1, capturedAt: '2026-12-01T10:00:00Z', technicalFormulaVersion: 'v2', confidenceFormulaVersion: 'c1' },
        { id: 's-recent-2', productId: 1, capturedAt: '2026-12-02T10:00:00Z', technicalFormulaVersion: 'v2', confidenceFormulaVersion: 'c1' },
    ];
    const plan = planRetention(retentionItems, '2026-12-02T12:00:00Z', {
        keepLatest: 1,
        dailyDays: 2,
        weeklyWeeks: 1,
        keepFormulaBoundaries: true,
    });
    assert.ok(plan.keep.includes('s-old-v1'), 'Primeiro snapshot da formula v1 (boundary) deve ser mantido');
    assert.ok(plan.keep.includes('s-recent-2'), 'Snapshot mais recente deve ser mantido');
    assert.ok(plan.remove.includes('s-old-v1-dup'), 'Snapshot redundante fora da janela deve ser removido');

    // 7C. Real PostgreSQL cleanup_merchant_3_beta_retention(24, 90)
    assertPgReady();
    await withPgProcessLock(async () => {
        const PROD_ID = 99209;
        const Q_EXPIRED = 'qa-b09-expired-48h';
        const Q_BOUNDARY = 'qa-b09-boundary-2h';
        const Q_FRESH = 'qa-b09-fresh-future';

        try {
            runPgSql(`
                INSERT INTO public.produtos (id, nome, preco, em_estoque, merchant_enabled)
                VALUES (${PROD_ID}, 'Produto B09 Retention', 199.00, true, true)
                ON CONFLICT (id) DO UPDATE SET nome = EXCLUDED.nome;

                DELETE FROM public.shipping_quotes WHERE cache_key IN (${sqlLiteral(Q_EXPIRED)}, ${sqlLiteral(Q_BOUNDARY)}, ${sqlLiteral(Q_FRESH)});
                DELETE FROM public.product_health_score_snapshots WHERE produto_id = ${PROD_ID};

                INSERT INTO public.shipping_quotes (cache_key, provider, status, source, options, config_version, fetched_at, expires_at)
                VALUES
                    (${sqlLiteral(Q_EXPIRED)}, 'superfrete', 'ok', 'calculated_provider', '[]'::jsonb, 'v1', now() - interval '50 hours', now() - interval '48 hours'),
                    (${sqlLiteral(Q_BOUNDARY)}, 'superfrete', 'ok', 'calculated_provider', '[]'::jsonb, 'v1', now() - interval '3 hours', now() - interval '2 hours'),
                    (${sqlLiteral(Q_FRESH)}, 'superfrete', 'ok', 'calculated_provider', '[]'::jsonb, 'v1', now(), now() + interval '1 hour');

                INSERT INTO public.product_health_score_snapshots (
                    produto_id, captured_at, content_hash,
                    technical_formula_version, technical_score, technical_status,
                    confidence_formula_version, confidence_score, confidence_status,
                    commercial_formula_version, commercial_score
                ) VALUES
                    (${PROD_ID}, now() - interval '120 days', 'snap-old-120d', 'v1', 70, 'available', 'c1', 80, 'available', 'm1', NULL),
                    (${PROD_ID}, now() - interval '5 days', 'snap-fresh-5d', 'v1', 85, 'available', 'c1', 90, 'available', 'm1', NULL);
            `);

            const cleanupRes = runPgJsonQuery<{
                shipping_quotes_deleted: number;
                snapshots_deleted: number;
                quote_grace_hours: number;
                snapshot_max_days: number;
            }>(`
                SELECT '${RESULT_PREFIX}' || public.cleanup_merchant_3_beta_retention(24, 90)::text;
            `);

            assert.ok(cleanupRes.shipping_quotes_deleted >= 1);
            assert.ok(cleanupRes.snapshots_deleted >= 1);
            assert.equal(cleanupRes.quote_grace_hours, 24);
            assert.equal(cleanupRes.snapshot_max_days, 90);

            const remaining = runPgJsonQuery<{ quotes: string[]; snaps: string[] }>(`
                SELECT '${RESULT_PREFIX}' || jsonb_build_object(
                    'quotes', COALESCE((SELECT jsonb_agg(cache_key ORDER BY cache_key) FROM public.shipping_quotes WHERE cache_key IN (${sqlLiteral(Q_EXPIRED)}, ${sqlLiteral(Q_BOUNDARY)}, ${sqlLiteral(Q_FRESH)})), '[]'::jsonb),
                    'snaps', COALESCE((SELECT jsonb_agg(content_hash ORDER BY content_hash) FROM public.product_health_score_snapshots WHERE produto_id = ${PROD_ID}), '[]'::jsonb)
                )::text;
            `);

            assert.deepEqual(remaining.quotes, [Q_BOUNDARY, Q_FRESH], 'Apenas cotacao expirada >24h deve ser removida; boundary e fresh preservadas');
            assert.deepEqual(remaining.snaps, ['snap-fresh-5d'], 'Snapshot >90d removido e snapshot recente preservado');
        } finally {
            runPgSql(`
                DELETE FROM public.shipping_quotes WHERE cache_key IN (${sqlLiteral(Q_EXPIRED)}, ${sqlLiteral(Q_BOUNDARY)}, ${sqlLiteral(Q_FRESH)});
                DELETE FROM public.product_health_score_snapshots WHERE produto_id = ${PROD_ID};
                DELETE FROM public.produtos WHERE id = ${PROD_ID};
            `);
        }
    });
});

// ==============================================================================
// 8. B11 & Dark Launch & Security Guards across all 9 routes
// ==============================================================================
test('Final Gate B11: all administrative routes are guarded and POST routes enforce isSameOrigin', () => {
    const defaultFlags = resolveMerchant3BetaFlags({});
    assert.equal(defaultFlags.intelligenceEnabled, false);
    assert.equal(defaultFlags.shippingQuoteCacheEnabled, false);
    assert.equal(defaultFlags.writeLocked, true);
    assert.equal(defaultFlags.cronEnabled, false);
    assert.equal(defaultFlags.aiEnabled, false);

    const sharedSource = fs.readFileSync(
        path.join(ROOT_DIR, 'app', 'api', 'admin', 'merchant-intelligence', 'shared.ts'),
        'utf8'
    );
    assert.match(sharedSource, /503,\s*'beta_disabled'/);
    assert.match(sharedSource, /isAdminAuthenticated/);

    const routesDir = path.join(ROOT_DIR, 'app', 'api', 'admin', 'merchant-intelligence');
    const allRoutes: string[] = [];
    const walk = (dir: string) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) walk(full);
            else if (entry.name === 'route.ts') allRoutes.push(full);
        }
    };
    walk(routesDir);

    const originalRoutes = [
        'logistics/route.ts', 'logistics/quote/route.ts', 'maintenance/retention/route.ts',
        'overview/route.ts', 'products/route.ts', 'products/[id]/route.ts', 'recalculate/route.ts',
        'recommendations/route.ts', 'recommendations/transition/route.ts',
    ];
    const routePaths = new Set(allRoutes.map((file) => path.relative(routesDir, file).replace(/\\/g, '/')));
    for (const route of originalRoutes) assert.ok(routePaths.has(route), route);

    const postRoutesVerified: string[] = [];
    for (const routeFile of allRoutes) {
        const content = fs.readFileSync(routeFile, 'utf8');
        const rel = path.relative(routesDir, routeFile).replace(/\\/g, '/');
        assert.ok(content.includes('guardIntelligenceRequest()'), `Rota ${rel} DEVE chamar guardIntelligenceRequest()`);
        if (/export\s+async\s+function\s+POST\b/.test(content)) {
            assert.ok(content.includes('isSameOrigin('), `Rota POST ${rel} DEVE validar isSameOrigin()`);
            postRoutesVerified.push(rel);
        }
    }

    assert.deepEqual(
        postRoutesVerified.filter((route) => originalRoutes.includes(route)).sort(),
        [
            'logistics/quote/route.ts',
            'maintenance/retention/route.ts',
            'recalculate/route.ts',
            'recommendations/transition/route.ts',
        ],
        'Todas as 4 rotas POST devem impor isSameOrigin'
    );
});

// ==============================================================================
// 9. Rollback -> Alpha.4.1 compatibility -> Clean Beta re-apply in Real PostgreSQL
// ==============================================================================
test('Final Gate Rollback & Re-apply (Real PG): rollback -> Alpha.4.1 commit_merchant_readonly_sync_result works -> Beta re-applies cleanly', async () => {
    assertPgReady();
    await withPgProcessLock(async () => {
        const rollbackSql = fs.readFileSync(
            path.join(ROOT_DIR, 'supabase', 'rollbacks', '20261208000000_merchant_3_0_beta_intelligence_rollback.sql'),
            'utf8'
        );
        const betaMigrationSql = fs.readFileSync(
            path.join(ROOT_DIR, 'supabase', 'migrations', '20261208000000_merchant_3_0_beta_intelligence.sql'),
            'utf8'
        );

        try {
            // 1. Apply Level 3 rollback
            runPgSql(rollbackSql, 30_000);

            const afterRollback = runPgJsonQuery<{
                beta_tables_count: number;
                has_country_col: boolean;
                alpha41_commit_result: { committed: boolean; issues_resolved: number };
            }>(`
                BEGIN;
                SET LOCAL lock_timeout = '5s';

                INSERT INTO public.produtos (id, nome, preco, em_estoque, merchant_enabled)
                VALUES (99299, 'Alpha41 Compat Product', 100.00, true, true)
                ON CONFLICT (id) DO NOTHING;

                UPDATE public.merchant_integrations
                SET enabled = true,
                    sync_mode = 'xml_primary_api_readonly',
                    merchant_account_id = '111111111',
                    last_synced_account_id = NULL,
                    last_fencing_token = 0,
                    config = jsonb_build_object('write_locked', true, 'alpha_readonly', true)
                WHERE provider = 'google_merchant';

                INSERT INTO public.merchant_issues (
                    produto_id, scope_key, account_id, reporting_context, issue_key,
                    source, code, severity, title, status, fencing_token
                ) VALUES (
                    99299, '99299', '111111111', 'FREE_LISTINGS', '111111111::99299::free_listings::general::alpha_compat',
                    'google_merchant_api', 'alpha_compat', 'warning', 'Alpha compat', 'open', 0
                );

                INSERT INTO public.merchant_sync_jobs (provider, job_type, idempotency_key, status, payload)
                VALUES ('google_merchant', 'readonly_pull', 'alpha41-compat-rollback-test', 'queued', '{"account_id":"111111111"}'::jsonb);

                CREATE TEMP TABLE _res (payload jsonb);
                DO $$
                DECLARE
                    v_job public.merchant_sync_jobs%ROWTYPE;
                    v_commit JSONB;
                    v_beta_tables INTEGER;
                    v_has_country BOOLEAN;
                BEGIN
                    SELECT count(*)::integer INTO v_beta_tables
                    FROM information_schema.tables
                    WHERE table_schema = 'public'
                      AND table_name IN ('product_health_scores', 'product_health_score_snapshots', 'shipping_quotes', 'optimization_suggestions');

                    SELECT EXISTS (
                        SELECT 1 FROM information_schema.columns
                        WHERE table_schema = 'public' AND table_name = 'merchant_issues' AND column_name = 'country'
                    ) INTO v_has_country;

                    SELECT * INTO v_job FROM public.claim_merchant_sync_job('google_merchant', 'readonly_pull', 'worker-alpha41', 120);
                    v_commit := public.commit_merchant_readonly_sync_result(
                        v_job.id, 'worker-alpha41', v_job.fencing_token, '111111111',
                        '[]'::jsonb,
                        '[]'::jsonb,
                        '[{"account_id":"111111111","produto_id":99299,"scope_key":"99299","reporting_context":"FREE_LISTINGS"}]'::jsonb,
                        '{"alpha41_compat":true}'::jsonb,
                        'succeeded'
                    );

                    INSERT INTO _res VALUES (jsonb_build_object(
                        'beta_tables_count', v_beta_tables,
                        'has_country_col', v_has_country,
                        'alpha41_commit_result', v_commit
                    ));
                END $$;
                SELECT '${RESULT_PREFIX}' || payload::text FROM _res;
                ROLLBACK;
            `);

            assert.equal(afterRollback.beta_tables_count, 0, 'Rollback deve remover todas as 4 tabelas Beta');
            assert.equal(afterRollback.has_country_col, false, 'Rollback deve remover merchant_issues.country');
            assert.equal(afterRollback.alpha41_commit_result.committed, true, 'Alpha.4.1 commit deve funcionar apos rollback');
            assert.equal(afterRollback.alpha41_commit_result.issues_resolved, 1, 'Alpha.4.1 reconciliacao deve resolver issue apos rollback');
        } finally {
            // 2. Always re-apply Beta migration cleanly
            runPgSql(betaMigrationSql, 30_000);
        }

        // 3. Verify Beta schema & RPCs are cleanly restored
        const afterReapply = runPgJsonQuery<{
            beta_tables_count: number;
            has_country_col: boolean;
            beta_rpcs_count: number;
        }>(`
            SELECT '${RESULT_PREFIX}' || jsonb_build_object(
                'beta_tables_count', (
                    SELECT count(*)::integer FROM information_schema.tables
                    WHERE table_schema = 'public'
                      AND table_name IN ('product_health_scores', 'product_health_score_snapshots', 'shipping_quotes', 'optimization_suggestions')
                ),
                'has_country_col', EXISTS (
                    SELECT 1 FROM information_schema.columns
                    WHERE table_schema = 'public' AND table_name = 'merchant_issues' AND column_name = 'country'
                ),
                'beta_rpcs_count', (
                    SELECT count(*)::integer FROM pg_proc p
                    JOIN pg_namespace n ON n.oid = p.pronamespace
                    WHERE n.nspname = 'public'
                      AND p.proname IN (
                          'admin_transition_optimization_suggestion',
                          'cleanup_merchant_3_beta_retention',
                          'commit_merchant_readonly_sync_result',
                          'commit_merchant_intelligence_recalculation'
                      )
                )
            )::text;
        `);

        assert.equal(afterReapply.beta_tables_count, 4);
        assert.equal(afterReapply.has_country_col, true);
        assert.equal(afterReapply.beta_rpcs_count, 4);
    });
});
