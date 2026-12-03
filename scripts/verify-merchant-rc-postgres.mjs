import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const qaContainer = process.env.MERCHANT_RC_PG_CONTAINER ?? 'gringa-merchant-rc-pg17';

export function isolatedPsql(sql, database = 'postgres', role = 'postgres') {
    if (!/^gringa-merchant-(?:rc-pg(?:17(?:-final)?)?|gate1-(?:candidate|legacy|verify))$/.test(qaContainer) || !/^(postgres|merchant_rc_[a-z0-9_]+)$/.test(database) || !['postgres', 'supabase_admin'].includes(role)) {
        throw new Error('O teste exige o container PostgreSQL isolado desta operação.');
    }
    const network = execFileSync('docker', ['inspect', '-f', '{{.HostConfig.NetworkMode}}', qaContainer], { encoding: 'utf8' }).trim();
    if (network !== 'none') throw new Error('O container de QA precisa estar sem rede.');
    return execFileSync('docker', ['exec', '-i', qaContainer, 'psql', '-X', '-U', role, '-d', database, '-v', 'ON_ERROR_STOP=1', '-Atq'], {
        input: sql, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout: 90_000,
        stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();
}

const migrationDir = new URL('../supabase/migrations/', import.meta.url);
const file = (path) => readFileSync(new URL(path, import.meta.url), 'utf8').replace(/^\uFEFF/, '');
export const rcMigrations = readdirSync(migrationDir).filter((name) => name >= '20261209000000' && name.endsWith('.sql')).sort();
function run(path) {
    isolatedPsql(file(path));
    console.log('Aplicada ' + path);
}
function setup() {
    if (isolatedPsql("SELECT to_regclass('public.produtos');")) {
        throw new Error('A inicialização exige um banco isolado novo.');
    }
    run('../supabase/baseline-candidates/alpha3_baseline_candidate.sql');
    run('../supabase/migrations/20261206000000_merchant_3_0_alpha4_stability.sql');
    setupStorage();
}
function setupStorage() {
    isolatedPsql('GRANT CREATE ON SCHEMA storage TO postgres;', 'postgres', 'supabase_admin');
    // Storage API não integra este container sem rede. Criamos apenas a fixture dos quatro buckets privados
    // para exercitar os invariantes e privilégios do SQL histórico.
    isolatedPsql(`
        CREATE TABLE storage.buckets (id text PRIMARY KEY, name text NOT NULL, public boolean NOT NULL);
        CREATE TABLE storage.objects (id uuid PRIMARY KEY, bucket_id text REFERENCES storage.buckets(id));
        ALTER TABLE storage.buckets ENABLE ROW LEVEL SECURITY;
        ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
        INSERT INTO storage.buckets(id, name, public)
        SELECT name, name, false FROM unnest(ARRAY['Banners-campanhas', 'gringa-style-produtos', 'imagens-premios', 'imagens-rifas']) name;
    `);
    run('../supabase/migrations/20261207000000_security_hotfix_1_2_storage.sql');
    run('../supabase/migrations/20261208000000_merchant_3_0_beta_intelligence.sql');
}
const gateMigrationStart = '20261214000000';
function applyRc(migrations = rcMigrations) {
    for (const name of migrations) run('../supabase/migrations/' + name);
}
function prepareSales() {
    if (!['gringa-merchant-gate1-candidate', 'gringa-merchant-gate1-verify'].includes(qaContainer)) throw new Error('Use o banco descartável da candidata Final Gate.');
    isolatedPsql('CREATE DATABASE merchant_rc_sales TEMPLATE template0;');
    // The outbox regression supplies synthetic orders and drops/reapplies its own migration.
    // A separate database prevents those tests from mutating the full candidate schema.
    isolatedPsql(`
        CREATE TABLE public.pedidos (
            id bigint PRIMARY KEY, codigo_pedido text UNIQUE, total numeric(10,2) NOT NULL,
            frete numeric(10,2) DEFAULT 0, itens jsonb NOT NULL,
            status_pagamento text NOT NULL DEFAULT 'pendente'
        );
        GRANT SELECT, INSERT, UPDATE ON public.pedidos TO service_role;
    `, 'merchant_rc_sales');
    isolatedPsql(file('../supabase/migrations/20261210000000_merchant_3_0_conversion_outbox.sql'), 'merchant_rc_sales');
    console.log('Outbox isolada preparada em merchant_rc_sales');
}
function rollbackRc() {
    const rollbacks = readdirSync(new URL('../supabase/rollbacks/', import.meta.url));
    for (const name of [...rcMigrations].reverse()) {
        const rollback = rollbacks.find((candidate) => candidate.startsWith(name.slice(0, 14) + '_'));
        if (!rollback) throw new Error('Rollback ausente para ' + name);
        run('../supabase/rollbacks/' + rollback);
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        if (process.argv[2] === 'baseline') setup();
        else if (process.argv[2] === 'storage') setupStorage();
        else if (process.argv[2] === 'apply') applyRc();
        else if (process.argv[2] === 'apply-rc-baseline') applyRc(rcMigrations.filter((name) => name < gateMigrationStart));
        else if (process.argv[2] === 'apply-integration-gate') applyRc(rcMigrations.filter((name) => name >= gateMigrationStart));
        else if (process.argv[2] === 'prepare-sales') prepareSales();
        else if (process.argv[2] === 'rollback') rollbackRc();
        else throw new Error('Selecione baseline, apply ou rollback no ambiente de QA.');
    } catch (error) {
        console.error(error.stderr || error.message);
        process.exitCode = 1;
    }
}
