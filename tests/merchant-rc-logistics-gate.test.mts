import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import * as nodeModule from 'node:module';
import { createInterface } from 'node:readline';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isolatedPsql, qaContainer } from '../scripts/verify-merchant-rc-postgres.mjs';
import { packageFields } from '../lib/merchant-rc/logistics-evidence.ts';

type ResolveHookContext = { parentURL?: string };
type NextResolve = (specifier: string, context: ResolveHookContext) => unknown;
const registerHooks = (nodeModule as unknown as {
    registerHooks?: (hooks: {
        resolve: (specifier: string, context: ResolveHookContext, nextResolve: NextResolve) => unknown;
    }) => void;
}).registerHooks;

const root = new URL('../', import.meta.url);
registerHooks?.({
    resolve(specifier, context, nextResolve) {
        if (specifier === 'server-only') return nextResolve('data:text/javascript,export{}', context);
        const isAlias = specifier.startsWith('@/');
        if (isAlias || (specifier.startsWith('.') && context.parentURL?.startsWith(root.href))) {
            const location = isAlias ? new URL(specifier.slice(2), root) : new URL(specifier, context.parentURL);
            for (const suffix of ['', '.ts', '/index.ts']) {
                const candidate = new URL(location.href + suffix);
                if (existsSync(candidate) && candidate.pathname.endsWith('.ts')) return nextResolve(candidate.href, context);
            }
        }
        return nextResolve(specifier, context);
    },
});

const setFlags = (enabled: boolean) => {
    process.env.MERCHANT_3_BETA_ENABLED = 'true';
    process.env.MERCHANT_3_STABLE_ENABLED = enabled ? 'true' : '';
    process.env.MERCHANT_3_RC_CANONICAL_LOGISTICS_ENABLED = 'true';
    process.env.MERCHANT_3_RC_PUBLIC_LOGISTICS_ENABLED = 'true';
    delete process.env.MERCHANT_3_RC_KILL_SWITCH;
};

const syntheticEvidence = (id: number) => packageFields.map((attribute, index) => ({
    id: `${id}-${index}`, attribute, revision: 3, state: 'approved', provenance: 'measured',
    canonical_value: [0.65, 29, 21, 17][index],
}));

test('RC01/RC02: o mesmo quoteShipping conecta resolução canônica e distingue tarifa estimada sob a flag', async (t) => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://supabase-fixture.invalid';
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'mock-anon-for-logistics-tests';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'mock-admin-for-logistics-tests';
    process.env.SUPERFRETE_TOKEN = 'mock-carrier-for-logistics-tests';
    process.env.SHIPPING_ORIGIN_CEP = '18207185';
    process.env.SHIPPING_MASKS_ORIGIN_CEP = '18207185';
    let approved: Record<string, ReturnType<typeof syntheticEvidence>> = { '1': syntheticEvidence(1) };
    let providerFails = false;
    let evidenceFails = false;
    let evidenceReads = 0;
    const providerPackages: unknown[] = [];
    const products = [
        { id: 1, nome: 'Produto teste', weight: null, shipping_length: null, shipping_width: null, shipping_height: null },
        { id: 2, nome: 'Máscara de solda fixture', weight: null, shipping_length: null, shipping_width: null, shipping_height: null },
    ];
    t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        if (url.host === 'api.superfrete.com') {
            providerPackages.push(JSON.parse(String(init?.body)).package);
            return providerFails ? new Response('', { status: 503 }) : Response.json([{ id: 1, name: 'PAC', price: '12.50', delivery_time: 3 }]);
        }
        assert.equal(url.host, 'supabase-fixture.invalid');
        if (url.pathname.endsWith('/produtos')) {
            const filter = url.searchParams.get('id') ?? '';
            return Response.json(filter.startsWith('eq.') ? products.filter((row) => row.id === Number(filter.slice(3))) : products);
        }
        if (url.pathname.endsWith('/read_merchant_rc_approved_logistics')) {
            evidenceReads++;
            return evidenceFails ? Response.json({ message: 'unavailable' }, { status: 503 }) : Response.json(approved);
        }
        if (url.pathname.endsWith('/claim_merchant_rc_shipping_call')) return Response.json({ state: 'claimed', id: 'mock-lease' });
        if (url.pathname.endsWith('/release_merchant_rc_shipping_call')) return new Response(null, { status: 204 });
        assert.fail(`Requisição inesperada ${url.pathname}`);
    });

    setFlags(false);
    const { quoteShipping } = await import('../lib/shipping.ts');
    const input = { product_id: 1, country: 'BR', to_postal_code: '01001000' };
    const legacy = (await quoteShipping(input))[0];
    assert.equal(legacy.is_estimate, false);
    assert.equal(legacy.shipping_quote_kind, undefined);
    assert.equal(evidenceReads, 0);

    setFlags(true);
    const confirmed = (await quoteShipping(input))[0];
    assert.equal(evidenceReads, 1);
    assert.deepEqual(providerPackages.at(-1), { weight: 0.65, length: 29, width: 21, height: 17 });
    assert.equal(confirmed.is_estimate, false);
    assert.equal(confirmed.shipping_quote_kind, 'confirmed_package');
    assert.equal(confirmed.tariff_source, 'superfrete');

    // Checkout uses items. Duplicate lines are aggregated and stacking stays hypothetical.
    const { product_id: _single, ...destination } = input;
    const stacked = (await quoteShipping({ ...destination, items: [
        { produto_id: 1, quantidade: 1 }, { produto_id: 1, quantidade: 2 },
    ] }))[0];
    assert.deepEqual(providerPackages.at(-1), { weight: 0.65 * 3, length: 29, width: 21, height: 51 });
    assert.equal(stacked.shipping_quote_kind, 'hypothetical_package');
    assert.equal(stacked.package_source, 'assembled_packages');
    assert.equal(stacked.is_estimate, true);

    approved = {};
    const hypothetical = (await quoteShipping(input))[0];
    assert.equal(hypothetical.tariff_source, 'superfrete');
    assert.equal(hypothetical.shipping_quote_kind, 'hypothetical_package');
    assert.equal(hypothetical.package_source, 'estimated_catalog_weight');
    assert.equal(hypothetical.is_estimate, true);

    evidenceFails = true;
    const attempts = providerPackages.length;
    const unavailable = (await quoteShipping(input))[0];
    assert.equal(unavailable.tariff_source, 'fallback');
    assert.equal(unavailable.package_reliability, 'unknown');
    assert.equal(providerPackages.length, attempts);
    evidenceFails = false;

    approved = { '1': syntheticEvidence(1) };
    providerFails = true;
    const fallback = (await quoteShipping(input))[0];
    assert.equal(fallback.package_reliability, 'confirmed');
    assert.equal(fallback.shipping_quote_kind, 'estimated_fallback');
    assert.equal(fallback.is_estimate, true);

    process.env.SHIPPING_MASKS_ORIGIN_CEP = '01004000';
    const beforeManual = providerPackages.length;
    await assert.rejects(quoteShipping({ ...destination, product_ids: [1, 2] }), { status: 422 });
    await assert.rejects(quoteShipping({ ...destination, items: [{ produto_id: 1, quantidade: 40 }] }), { status: 422 });
    assert.equal(providerPackages.length, beforeManual);
});

const sqlLiteral = (value: string) => "'" + value.replaceAll("'", "''") + "'";
function sqlArgument(value: unknown) {
    if (value == null) return 'NULL';
    if (typeof value === 'boolean') return value ? 'true' : 'false';
    if (typeof value === 'string') return sqlLiteral(value);
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    return sqlLiteral(JSON.stringify(value)) + '::jsonb';
}

test('RC03 PostgreSQL: recálculo real resolve e reabre recomendações depois de aprovação e revogação', {
    skip: !process.env.MERCHANT_RC_PG_CONTAINER,
}, async () => {
    assert.equal(isolatedPsql("SELECT to_regprocedure('public.revoke_merchant_rc_logistics(uuid,integer,text,text)') IS NOT NULL;"), 't');
    const acl = isolatedPsql(`SELECT has_function_privilege('anon','read_merchant_rc_approved_logistics(bigint[])','EXECUTE'),
        has_function_privilege('authenticated','revoke_merchant_rc_logistics(uuid,integer,text,text)','EXECUTE'),
        has_function_privilege('service_role','read_merchant_rc_recalc_logistics_evidence()','EXECUTE');`);
    assert.equal(acl, 'f|f|t');

    const psql = spawn('docker', ['exec', '-i', qaContainer, 'psql', '-X', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-Atq']);
    const output = createInterface({ input: psql.stdout })[Symbol.asyncIterator]();
    let sqlErrors = '';
    psql.stderr.on('data', (chunk: Buffer) => { sqlErrors += chunk.toString(); });
    let command = 0;
    const sql = async (statement: string) => {
        const end = `logistics_qa_end_${++command}`;
        psql.stdin.write(`${statement}\nSELECT '${end}';\n`);
        const lines: string[] = [];
        for (;;) {
            const line = await output.next();
            if (line.done) throw new Error(sqlErrors || 'PostgreSQL terminou sem confirmar comando.');
            if (line.value === end) return lines.join('\n');
            lines.push(line.value);
        }
    };
    try {
        setFlags(true);
        delete process.env.MERCHANT_3_RC_MERCHANT_REPORTS_ENABLED;
        const { recalculateMerchantIntelligence } = await import('../lib/merchant-intelligence/service.ts');
        const id = Number(await sql(`BEGIN;
            INSERT INTO public.produtos(nome,preco,shipping_mode) VALUES ('Fixture logística RC03',25,'calculated') RETURNING id;
            SET LOCAL ROLE service_role;`));
        assert.ok(Number.isSafeInteger(id) && id > 0);
        const allowed = new Set([
            'begin_merchant_intelligence_recalculation',
            'read_merchant_rc_recalc_logistics_evidence',
            'read_merchant_rc_commercial_evidence',
            'commit_merchant_rc_recalculation',
        ]);
        const client = { rpc: async (name: string, args: Record<string, unknown> = {}) => {
            assert.ok(allowed.has(name), `RPC inesperado ${name}`);
            const parameters = Object.entries(args).map(([key, value]) => {
                assert.match(key, /^p_[a-z0-9_]+$/);
                if (key === 'p_reconciled_product_ids') return `${key} => ARRAY[${(value as number[]).map(sqlArgument)}]::bigint[]`;
                if (key === 'p_resolvable_stable_keys') return `${key} => ARRAY[${(value as string[]).map(sqlArgument)}]::text[]`;
                if (key === 'p_end') return `${key} => ${sqlArgument(value)}::date`;
                return `${key} => ${sqlArgument(value)}`;
            });
            return { data: JSON.parse(await sql(`SELECT public.${name}(${parameters.join(',')});`)), error: null };
        } } as unknown as SupabaseClient;
        const recalc = async () => {
            const res = await recalculateMerchantIntelligence(client, 'rc_logistics_qa');
            assert.equal(res.committed, true, JSON.stringify(res));
        };
        const states = () => sql(`SELECT string_agg(rule_id || ':' || state, ',' ORDER BY rule_id)
            FROM public.optimization_suggestions WHERE produto_id = ${id}
            AND rule_id IN ('logistics.dimensions_missing','logistics.weight_missing');`);
        const open = 'logistics.dimensions_missing:open,logistics.weight_missing:open';
        const resolved = 'logistics.dimensions_missing:resolved,logistics.weight_missing:resolved';
        await recalc();
        assert.equal(await states(), open);

        const batch = packageFields.map((attribute, index) => ({ product_id: id, attribute, quantity: [650, 29, 21, 17][index],
            unit: index === 0 ? 'g' : 'cm', provenance: 'measured', source: 'Fixture sintética RC03',
            measurement_method: 'Fixture de teste', obtained_on: '2026-01-01' }));
        await sql(`SELECT public.import_merchant_rc_logistics(gen_random_uuid(),${sqlArgument(batch)});`);
        await sql(`SELECT public.transition_merchant_rc_logistics(id,revision,'in_review') FROM public.merchant_rc_logistics_evidence WHERE product_id = ${id};`);
        await recalc();
        assert.equal(await states(), open);
        await sql(`SELECT public.transition_merchant_rc_logistics(id,revision,'approved','QA') FROM public.merchant_rc_logistics_evidence WHERE product_id = ${id};`);
        await recalc();
        assert.equal(await states(), resolved);
        const measured = await sql(`SELECT confidence_components::text || '|' || dimensions::text FROM public.product_health_scores WHERE produto_id = ${id};`);

        const revision = Number(await sql("SELECT public.read_merchant_rc_recalc_logistics_evidence()->>'revision';"));
        assert.equal(await sql(`SELECT public.revoke_merchant_rc_logistics(id,revision,'QA','Fixture invalidada') FROM public.merchant_rc_logistics_evidence
            WHERE product_id = ${id} AND attribute = 'package_weight';`), 't');
        assert.equal(await sql(`SELECT public.revoke_merchant_rc_logistics(id,revision-1,'QA','Replay obsoleto') FROM public.merchant_rc_logistics_evidence
            WHERE product_id = ${id} AND attribute = 'package_weight';`), 'f');
        assert.ok(Number(await sql("SELECT public.read_merchant_rc_recalc_logistics_evidence()->>'revision';")) > revision);
        await recalc();
        assert.equal(await states(), 'logistics.dimensions_missing:resolved,logistics.weight_missing:open');
        assert.notEqual(await sql(`SELECT confidence_components::text || '|' || dimensions::text FROM public.product_health_scores WHERE produto_id = ${id};`), measured);
        assert.equal(await sql(`SELECT count(*) FROM public.audit_logs WHERE action = 'merchant_rc_logistics_revoke' AND metadata->>'product_id' = '${id}';`), '1');
        await sql('ROLLBACK;');
    } finally {
        psql.stdin.end();
    }
});
