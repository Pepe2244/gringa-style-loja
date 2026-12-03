import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import zlib from 'node:zlib';

const ROOT = process.cwd();
const AUDIT_SCRIPT = path.join(ROOT, 'scripts', 'audit-open-next-secrets.mjs');

function readProjectFile(relPath: string): string {
    return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function createMinimalZip(entries: Array<{ name: string; content: Buffer | string; deflate?: boolean }>): Buffer {
    const localParts: Buffer[] = [];
    const centralParts: Buffer[] = [];
    let offset = 0;

    for (const entry of entries) {
        const nameBuf = Buffer.from(entry.name, 'utf8');
        const rawBuf = Buffer.isBuffer(entry.content) ? entry.content : Buffer.from(entry.content, 'utf8');
        const useDeflate = entry.deflate === true;
        const compressed = useDeflate ? zlib.deflateRawSync(rawBuf) : rawBuf;
        const method = useDeflate ? 8 : 0;
        const crc = zlib.crc32(rawBuf) >>> 0;

        const localHeader = Buffer.alloc(30);
        localHeader.writeUInt32LE(0x04034b50, 0);
        localHeader.writeUInt16LE(20, 4);
        localHeader.writeUInt16LE(0, 6);
        localHeader.writeUInt16LE(method, 8);
        localHeader.writeUInt16LE(0, 10);
        localHeader.writeUInt16LE(0, 12);
        localHeader.writeUInt32LE(crc, 14);
        localHeader.writeUInt32LE(compressed.length, 18);
        localHeader.writeUInt32LE(rawBuf.length, 22);
        localHeader.writeUInt16LE(nameBuf.length, 26);
        localHeader.writeUInt16LE(0, 28);

        localParts.push(localHeader, nameBuf, compressed);

        const centralHeader = Buffer.alloc(46);
        centralHeader.writeUInt32LE(0x02014b50, 0);
        centralHeader.writeUInt16LE(20, 4);
        centralHeader.writeUInt16LE(20, 6);
        centralHeader.writeUInt16LE(0, 8);
        centralHeader.writeUInt16LE(method, 10);
        centralHeader.writeUInt16LE(0, 12);
        centralHeader.writeUInt16LE(0, 14);
        centralHeader.writeUInt32LE(crc, 16);
        centralHeader.writeUInt32LE(compressed.length, 20);
        centralHeader.writeUInt32LE(rawBuf.length, 24);
        centralHeader.writeUInt16LE(nameBuf.length, 28);
        centralHeader.writeUInt16LE(0, 30);
        centralHeader.writeUInt16LE(0, 32);
        centralHeader.writeUInt16LE(0, 34);
        centralHeader.writeUInt16LE(0, 36);
        centralHeader.writeUInt32LE(0, 38);
        centralHeader.writeUInt32LE(offset, 42);

        centralParts.push(centralHeader, nameBuf);
        offset += localHeader.length + nameBuf.length + compressed.length;
    }

    const centralBuf = Buffer.concat(centralParts);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(centralBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    eocd.writeUInt16LE(0, 20);

    return Buffer.concat([...localParts, centralBuf, eocd]);
}

function makeFakeServiceRoleJwt(): string {
    const h = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const p = Buffer.from(JSON.stringify({ iss: 'supabase', role: 'service_role', exp: 9999999999 })).toString('base64url');
    return `${h}.${p}.synthetic_signature_1234567890`;
}

test('Infra Gate: auditor de segredos detecta PAYMENT_ACCESS_SECRET, GOOGLE_SA_PRIVATE_KEY, GA4_MP_API_SECRET, GEMINI_API_KEY, valores conflitantes, sem extensao e .gz/.br', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fg-audit-'));
    try {
        const cleanBundle = path.join(tmp, 'clean-bundle');
        fs.mkdirSync(path.join(cleanBundle, 'cloudflare'), { recursive: true });
        fs.writeFileSync(
            path.join(cleanBundle, 'cloudflare', 'next-env.mjs'),
            'export const production = {"NEXT_PUBLIC_SUPABASE_URL":"https://example.supabase.co","NEXT_PUBLIC_PIX_KEY":"12345678900"};\nexport const development = {};\nexport const test = {};\n'
        );
        fs.writeFileSync(path.join(cleanBundle, 'BUILD_ID'), 'build-id-123456');
        fs.writeFileSync(path.join(cleanBundle, 'asset.txt.gz'), zlib.gzipSync(Buffer.from('safe compressed content')));
        fs.writeFileSync(path.join(cleanBundle, 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02]));

        const envFileA = path.join(tmp, '.env.first');
        const envFileB = path.join(tmp, '.env.second');
        const paySecretFile = 'SYNTH_PAY_FILE_SECRET_001';
        const paySecretEnv = 'SYNTH_PAY_ENV_CONFLICT_002';
        const ga4Secret = 'SYNTH_GA4_MP_SECRET_003';
        const geminiKey = 'SYNTH_GEMINI_API_KEY_004';
        const saPrivateKey = 'SYNTH_GOOGLE_SA_PRIV_KEY_005';

        fs.writeFileSync(envFileA, `PAYMENT_ACCESS_SECRET=${paySecretFile}\nGA4_MP_API_SECRET=${ga4Secret}\n`);
        fs.writeFileSync(envFileB, `PAYMENT_ACCESS_SECRET=${paySecretEnv}\nGEMINI_API_KEY=${geminiKey}\nGOOGLE_SA_PRIVATE_KEY=${saPrivateKey}\n`);

        // 1. Clean bundle + clean binary pass
        const okRes = spawnSync(
            process.execPath,
            [AUDIT_SCRIPT, '--dir', cleanBundle, '--env-file', envFileA, '--env-file', envFileB, '--explicit-only', '--json'],
            { encoding: 'utf8', env: { ...process.env, PAYMENT_ACCESS_SECRET: paySecretEnv } }
        );
        assert.equal(okRes.status, 0, `Bundle limpo deveria passar: ${okRes.stderr}`);
        const okReport = JSON.parse(okRes.stdout);
        assert.equal(okReport.leakHits, 0);
        assert.equal(okReport.literalBinaryFilesScanned, 1);

        // 2. Dirty bundle with conflict + extensionless + .gz
        const dirtyBundle = path.join(tmp, 'dirty-bundle');
        fs.mkdirSync(path.join(dirtyBundle, 'cloudflare'), { recursive: true });
        fs.writeFileSync(
            path.join(dirtyBundle, 'cloudflare', 'next-env.mjs'),
            'export const production = {"NEXT_PUBLIC_SUPABASE_URL":"https://example.supabase.co"};\nexport const development = {};\nexport const test = {};\n'
        );
        fs.writeFileSync(path.join(dirtyBundle, 'extensionless-chunk'), `conflict=${paySecretFile} key=${geminiKey}`);
        fs.writeFileSync(path.join(dirtyBundle, 'env-conflict.js'), `envOnly=${paySecretEnv} sa=${saPrivateKey}`);
        fs.writeFileSync(path.join(dirtyBundle, 'trace.json.gz'), zlib.gzipSync(Buffer.from(`ga4=${ga4Secret}`)));

        const failRes = spawnSync(
            process.execPath,
            [AUDIT_SCRIPT, '--dir', dirtyBundle, '--env-file', envFileA, '--env-file', envFileB, '--explicit-only'],
            { encoding: 'utf8' }
        );
        assert.equal(failRes.status, 1);
        const logs = `${failRes.stdout}\n${failRes.stderr}`;
        assert.match(logs, /PAYMENT_ACCESS_SECRET/);
        assert.match(logs, /GEMINI_API_KEY/);
        assert.match(logs, /GOOGLE_SA_PRIVATE_KEY/);
        assert.match(logs, /GA4_MP_API_SECRET/);
        assert.doesNotMatch(logs, new RegExp(`${paySecretFile}|${paySecretEnv}|${ga4Secret}|${geminiKey}|${saPrivateKey}`));
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test('Infra Gate (S01/S02/S03): auditor verifica literais em binarios, remove isencao generica de docs/tests e bloqueia arquivos proibidos no ZIP', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fg-audit-s-'));
    try {
        const cleanBundle = path.join(tmp, 'bundle');
        fs.mkdirSync(path.join(cleanBundle, 'cloudflare'), { recursive: true });
        fs.writeFileSync(path.join(cleanBundle, 'cloudflare', 'next-env.mjs'), 'export const production = {};\nexport const development = {};\nexport const test = {};\n');

        const secretVal = 'SYNTH_BINARY_PAYLOAD_SECRET_999';
        const envFile = path.join(tmp, '.env.test');
        fs.writeFileSync(envFile, `PAYMENT_ACCESS_SECRET=${secretVal}\n`);

        // S01: Literal inside binary .wasm in bundle AND binary .bin in ZIP
        const binBundle = path.join(tmp, 'bin-bundle');
        fs.mkdirSync(path.join(binBundle, 'cloudflare'), { recursive: true });
        fs.writeFileSync(path.join(binBundle, 'cloudflare', 'next-env.mjs'), 'export const production = {};\nexport const development = {};\nexport const test = {};\n');
        fs.writeFileSync(path.join(binBundle, 'module.wasm'), Buffer.concat([Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x00]), Buffer.from(secretVal)]));

        const binFail = spawnSync(
            process.execPath,
            [AUDIT_SCRIPT, '--dir', binBundle, '--env-file', envFile, '--explicit-only'],
            { encoding: 'utf8' }
        );
        assert.equal(binFail.status, 1, 'S01: segredo literal em buffer binario .wasm deve falhar');
        assert.match(`${binFail.stdout}\n${binFail.stderr}`, /SECRET_VALUE_MATCH.*binary-literal/);
        assert.doesNotMatch(`${binFail.stdout}\n${binFail.stderr}`, new RegExp(secretVal));

        const binZipPath = path.join(tmp, 'bin-leak.zip');
        fs.writeFileSync(
            binZipPath,
            createMinimalZip([
                { name: 'assets/raw.bin', content: Buffer.concat([Buffer.from([0x00, 0xff, 0x00]), Buffer.from(secretVal)]), deflate: true },
            ])
        );
        const binZipFail = spawnSync(
            process.execPath,
            [AUDIT_SCRIPT, '--dir', cleanBundle, '--env-file', envFile, '--zip', binZipPath, '--explicit-only'],
            { encoding: 'utf8' }
        );
        assert.equal(binZipFail.status, 1, 'S01: segredo literal em entrada binaria de ZIP deve falhar');
        assert.match(`${binZipFail.stdout}\n${binZipFail.stderr}`, /zip:assets\/raw\.bin/);

        // S02: Real service_role JWT or unknown sb_secret inside docs/ or tests/ MUST fail, while exact audited synthetic fixtures pass
        const pemHdr = '-----BEGIN ' + 'PRIVATE KEY-----';
        const pemFtr = '-----END ' + 'PRIVATE KEY-----';
        const sbPrefix = 'sb_secret_';
        const docsLeakZip = path.join(tmp, 'docs-leak.zip');
        fs.writeFileSync(
            docsLeakZip,
            createMinimalZip([
                { name: 'docs/merchant-3-0-google-cloud-setup.md', content: `private_key="${pemHdr}\\nEXEMPLO\\n${pemFtr}"` },
                { name: 'docs/unapproved.md', content: `leak=${makeFakeServiceRoleJwt()}` },
                { name: 'tests/unapproved.test.mts', content: `const k = "${sbPrefix}RealUnauthorizedToken12345";` },
            ])
        );
        const s02Fail = spawnSync(
            process.execPath,
            [AUDIT_SCRIPT, '--dir', cleanBundle, '--zip', docsLeakZip, '--explicit-only', '--json'],
            { encoding: 'utf8' }
        );
        assert.equal(s02Fail.status, 1, 'S02: padroes nao autorizados em docs/ e tests/ devem falhar');
        const s02Report = JSON.parse(s02Fail.stdout);
        assert.ok(s02Report.findings.some((f: { file: string; label: string }) => f.file === 'zip:docs/unapproved.md' && f.label === 'SERVICE_ROLE_JWT'));
        assert.ok(s02Report.findings.some((f: { file: string; label: string }) => f.file === 'zip:tests/unapproved.test.mts' && f.label === 'SUPABASE_SECRET_KEY'));

        // Exact audited synthetic fixtures only -> PASS
        const s02CleanZip = path.join(tmp, 'docs-clean.zip');
        fs.writeFileSync(
            s02CleanZip,
            createMinimalZip([
                { name: 'docs/merchant-3-0-google-cloud-setup.md', content: `private_key="${pemHdr}\\nEXEMPLO\\n${pemFtr}"` },
                { name: 'tests/merchant-3-sync-queue.test.mts', content: `private_key: '${pemHdr}\\nSECRET\\n${pemFtr}'` },
                { name: 'tests/merchant-3-alpha4-stability.test.mts', content: `const s = '${sbPrefix}SyntheticTokenValue123456';` },
                { name: '.env.example', content: 'NEXT_PUBLIC_SUPABASE_URL=https://example.supabase.co\n' },
                { name: 'assets/clean.bin', content: Buffer.from([0x00, 0x01, 0x02, 0x03]) },
            ])
        );
        const s02Pass = spawnSync(
            process.execPath,
            [AUDIT_SCRIPT, '--dir', cleanBundle, '--zip', s02CleanZip, '--explicit-only', '--json'],
            { encoding: 'utf8' }
        );
        assert.equal(s02Pass.status, 0, `Fixtures sinteticas exatas + .env.example + binario limpo devem passar: ${s02Pass.stdout}`);
        const s02CleanReport = JSON.parse(s02Pass.stdout);
        assert.equal(s02CleanReport.zipAudit.binaryEntriesLiteralScanned, 1);

        // S03: Forbidden ZIP entries (case-insensitive & Windows backslashes)
        const s03Zip = path.join(tmp, 'forbidden.zip');
        const forbiddenNames = [
            'Backups\\PROD.DUMP',
            'db/snap.BACKUP',
            'certs/client.PFX',
            'certs/trust.P12',
            'certs/store.JKS',
            'ops/MIGRATION_HISTORY_ORIGINAL.CSV',
            'tmp/local.SQLITE3',
            'nested/inner.ZIP',
        ];
        fs.writeFileSync(
            s03Zip,
            createMinimalZip(forbiddenNames.map((name) => ({ name, content: 'placeholder' })))
        );
        const s03Fail = spawnSync(
            process.execPath,
            [AUDIT_SCRIPT, '--dir', cleanBundle, '--zip', s03Zip, '--explicit-only', '--json'],
            { encoding: 'utf8' }
        );
        assert.equal(s03Fail.status, 1, 'S03: entradas proibidas devem disparar FORBIDDEN_ZIP_ENTRY');
        const s03Report = JSON.parse(s03Fail.stdout);
        const flagged = new Set(
            s03Report.findings
                .filter((f: { type: string }) => f.type === 'FORBIDDEN_ZIP_ENTRY')
                .map((f: { label: string }) => f.label)
        );
        assert.equal(flagged.size, forbiddenNames.length);
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test('Infra Gate: Security Hotfix 1.2 SQL e Rollback implementam H01/H02/H03 e nao mutam storage.buckets', () => {
    const hotfixSql = readProjectFile('supabase/migrations/20261207000000_security_hotfix_1_2_storage.sql');
    assert.match(hotfixSql, /^BEGIN;/m);
    assert.match(hotfixSql, /^COMMIT;/m);
    assert.match(hotfixSql, /SET LOCAL lock_timeout = '5s';/);
    assert.match(hotfixSql, /SET LOCAL statement_timeout = '30s';/);
    assert.match(hotfixSql, /DROP POLICY IF EXISTS "Noem 1vp4it5_0" ON storage\.objects;/);
    assert.match(hotfixSql, /DROP POLICY IF EXISTS "Public Access" ON storage\.objects;/);
    assert.match(hotfixSql, /DROP POLICY IF EXISTS "Autenticados gerenciam arquivos" ON storage\.objects;/);
    assert.match(hotfixSql, /REVOKE TRUNCATE, REFERENCES, TRIGGER, MAINTAIN/);
    // H01
    assert.match(hotfixSql, /has_table_privilege\(/);
    assert.match(hotfixSql, /has_any_column_privilege\(/);
    assert.match(hotfixSql, /RAISE EXCEPTION 'Hotfix 1\.2 abortado \(H01\)/);
    // H02 (no direct UPDATE on storage.buckets)
    assert.doesNotMatch(hotfixSql, /UPDATE\s+storage\.buckets/i);
    assert.match(hotfixSql, /RAISE EXCEPTION 'Hotfix 1\.2 abortado \(H02\)/);
    // H03 (no wildcard DROP POLICY loop)
    assert.doesNotMatch(hotfixSql, /DROP\s+POLICY\s+IF\s+EXISTS\s+%I/i);
    assert.match(hotfixSql, /RAISE EXCEPTION 'Hotfix 1\.2 abortado \(H03\)/);
    // Safety invariants
    assert.doesNotMatch(hotfixSql, /DELETE\s+FROM\s+storage\.objects/i);
    assert.doesNotMatch(hotfixSql, /DROP\s+TABLE\s+storage/i);
    assert.doesNotMatch(hotfixSql, /UPDATE\s+public\.merchant_integrations/i);

    const rollbackSql = readProjectFile('supabase/rollbacks/20261207000000_security_hotfix_1_2_storage_rollback.sql');
    const rollbackExecSql = rollbackSql.replace(/--.*$/gm, '');
    assert.doesNotMatch(rollbackExecSql, /UPDATE\s+storage\.buckets/i);
    assert.match(rollbackExecSql, /has_table_privilege\(/);
    assert.doesNotMatch(rollbackExecSql, /CREATE\s+POLICY/i);
    assert.doesNotMatch(rollbackExecSql, /Noem/i);
    assert.doesNotMatch(rollbackExecSql, /USING\s*\(\s*true\s*\)/i);
    assert.doesNotMatch(rollbackExecSql, /WITH\s+CHECK\s*\(\s*true\s*\)/i);
});

test('Infra Gate: Alpha.4 congelada, historico genuino de 12 migrations alinhado e baseline fora de supabase/migrations/', () => {
    const sha256 = (rel: string) =>
        createHash('sha256').update(fs.readFileSync(path.join(ROOT, rel))).digest('hex').toUpperCase();

    assert.equal(sha256('supabase/migrations/20261205000000_merchant_3_0_alpha_core.sql'), 'AF61CB9EC3239FC09240EA06462AA2B459CDF64C644C314809F4664AED137B3C');
    assert.equal(sha256('supabase/migrations/20261206000000_merchant_3_0_alpha4_stability.sql'), '9CA0C0EC5097142D4F3FEAA74C847E1B7366AA677B1608964D6132E42C5780BA');
    assert.equal(sha256('supabase/rollbacks/20261206000000_merchant_3_0_alpha4_stability_rollback.sql'), '9C1E42A509D08D0B32EB06553006E785399CEBDF670D3CAE75C3DFED7E6948AD');

    const diffFrozen = execFileSync(
        'git',
        [
            'diff',
            '--name-only',
            'HEAD',
            '--',
            'supabase/migrations/20261130120000_security_hotfix_1_0.sql',
            'supabase/migrations/20261201000000_merchant_2_1_logistics_and_policies.sql',
            'supabase/migrations/20261205000000_merchant_3_0_alpha_core.sql',
            'supabase/migrations/20261206000000_merchant_3_0_alpha4_stability.sql',
            'supabase/rollbacks/20261206000000_merchant_3_0_alpha4_stability_rollback.sql',
            'app/api/google-feed',
            'lib/merchant.ts',
        ],
        { encoding: 'utf8' }
    ).trim();
    assert.equal(diffFrozen, '');

    // Baseline and archived 20261030 stay outside supabase/migrations/
    assert.equal(fs.existsSync(path.join(ROOT, 'supabase', 'baseline-candidates', 'alpha3_baseline_candidate.sql')), true);
    assert.equal(fs.existsSync(path.join(ROOT, 'supabase', 'migration-archive', '20261030000000_consolidated_schema_and_policies.sql')), true);

    const activeMigrations = fs.readdirSync(path.join(ROOT, 'supabase', 'migrations')).sort();
    const baseline = '4f2f8efa2025bc11b6b25272cfb1db6278090942';
    const original = execFileSync('git', ['ls-tree', '--name-only', baseline + ':supabase/migrations'], { encoding: 'utf8' })
        .trim().split(/\r?\n/).sort();
    assert.equal(original.length, 12);
    assert.deepEqual(activeMigrations.filter((name) => name <= original.at(-1)!), original);
    const historicalDiff = execFileSync('git', ['diff', '--name-only', baseline, '--',
        ...original.map((name) => 'supabase/migrations/' + name)], { encoding: 'utf8' }).trim();
    assert.equal(historicalDiff, '');
    const rollbacks = fs.readdirSync(path.join(ROOT, 'supabase', 'rollbacks'));
    for (const name of activeMigrations.slice(original.length)) {
        assert.ok(/^\d{14}_[a-z0-9_]+\.sql$/.test(name));
        assert.ok(rollbacks.some((rollback) => rollback.startsWith(name.slice(0, 14) + '_')));
    }
    assert.equal(activeMigrations.includes('alpha3_baseline_candidate.sql'), false);
    assert.equal(activeMigrations.includes('20261030000000_consolidated_schema_and_policies.sql'), false);
    assert.equal(activeMigrations.includes('20261005000100_secure_admin_rls.sql'), true);
    assert.equal(activeMigrations.includes('20261006000100_atomic_raffle_operations.sql'), true);
    assert.equal(activeMigrations.includes('20261014000100_fix_raffle_multi_prize_draw.sql'), true);
    assert.equal(activeMigrations.includes('20261207000000_security_hotfix_1_2_storage.sql'), true);
    assert.equal(activeMigrations.includes('20261208000000_merchant_3_0_beta_intelligence.sql'), true);

    const baselineSql = readProjectFile('supabase/baseline-candidates/alpha3_baseline_candidate.sql');
    assert.doesNotMatch(baselineSql, /sb_secret_|ya29\.|-----BEGIN [A-Z ]*PRIVATE KEY-----/);
    assert.doesNotMatch(baselineSql, /FOR ROLE supabase_admin\s+IN SCHEMA public\s+GRANT/i);
    assert.doesNotMatch(baselineSql, /INSERT\s+INTO\s+storage\.buckets/i);
    assert.match(baselineSql, /ALTER PUBLICATION supabase_realtime ADD TABLE public\.rifas;/);
});
