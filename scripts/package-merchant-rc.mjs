import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { auditBundleDirectory, isForbiddenZipEntry } from './audit-open-next-secrets.mjs';
import { buildZipBuffer, readDeliveryZip } from './delivery-zip.mjs';

const root = process.cwd();
const integrationGate = process.argv.includes('--integration-gate');
const release = integrationGate ? 'merchant-3.0-rc-stable-final-gate-1-0' : 'merchant-3.0-rc-stable';
const output = integrationGate ? join(root, 'build', 'deliverables', 'integration-final-gate-1-0') : join(root, 'build', 'deliverables');
const git = (args) => execFileSync('git', ['-c', 'core.safecrlf=false', ...args], { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
const baseCommit = process.argv.slice(2).find((arg) => arg !== '--integration-gate') ?? '4f2f8efa2025bc11b6b25272cfb1db6278090942';
if (!/^[a-f0-9]{40}$/.test(baseCommit)) throw new Error('Informe o hash completo do commit-base.');
git(['cat-file', '-e', baseCommit + '^{commit}']);

const disallowed = /(?:^|\/)(?:node_modules|\.next|\.open-next|\.wrangler|\.git|\.temp|\.codex|\.agents|\.aws|coverage|build)(?:\/|$)|\.(?:tsbuildinfo|log|zip)$/i;
const listed = (args) => git(args).split('\0').filter(Boolean);
const eligible = (name) => !disallowed.test(name) && !isForbiddenZipEntry(name);
const workspace = (name) => {
    const file = join(root, name);
    return eligible(name) && existsSync(file) && lstatSync(file).isFile();
};
const tracked = listed(['ls-files', '-z', '--cached']);
const untracked = listed(['ls-files', '-z', '--others', '--exclude-standard']);
const changed = listed(['diff', '--no-renames', '--name-only', '-z', baseCommit, '--']);
const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const set = (items) => [...new Set(items)].sort();
const toEntry = (name) => ({ name, content: readFileSync(join(root, name)) });
const allEntries = set([...tracked, ...untracked]).filter(workspace).map(toEntry);
const workspaceSnapshot = new Map(allEntries.map(({ name, content }) => [name, content]));
const files = set([...changed, ...untracked]).filter(eligible);
const changedEntries = files.filter((name) => workspaceSnapshot.has(name)).map((name) => ({ name, content: workspaceSnapshot.get(name) }));
const removed = files.filter((file) => !workspaceSnapshot.has(file));
let previousCandidate;
if (integrationGate) {
    const previousZip = readFileSync(join(root, 'build', 'deliverables', 'merchant-3.0-rc-stable-full.zip'));
    const previousTree = readDeliveryZip(previousZip);
    const changedSinceCandidate = set([...previousTree.keys(), ...workspaceSnapshot.keys()])
        .filter((name) => !previousTree.get(name)?.equals(workspaceSnapshot.get(name) ?? Buffer.alloc(0)) ||
            previousTree.has(name) !== workspaceSnapshot.has(name));
    const modifiedMigrations = changedSinceCandidate.filter((name) =>
        /^supabase\/(migrations|rollbacks)\//.test(name) && previousTree.has(name));
    if (modifiedMigrations.length) throw new Error('Migration ou rollback anterior divergente: ' + modifiedMigrations.join(', '));
    previousCandidate = { fullZipSha256: sha256(previousZip), changedFiles: changedSinceCandidate };
}
const review = {
    release: integrationGate ? release : release + '-candidate',
    baseCommit,
    files: changedEntries.map(({ name, content }) => ({
        path: name, bytes: content.length, sha256: sha256(content),
    })),
    removed,
    ...(integrationGate ? {
        previousCandidate,
        fullInventory: allEntries.map(({ name, content }) => ({ path: name, bytes: content.length, sha256: sha256(content) })),
        generatedOrLocalFilesExcluded: ['opencode.json', 'next-env.d.ts'],
        historicalManifestsIncludedAsSource: ['reports/SHA256SUMS-MERCHANT-3-BETA-FINAL-GATE-1-1.txt'],
    } : {}),
};
const manifest = Buffer.from(JSON.stringify(review, null, 2) + '\n');
const artifacts = [
    { name: release + '-full.zip', content: buildZipBuffer(allEntries), entries: allEntries },
    { name: release + '-patch.zip', content: buildZipBuffer([
        ...changedEntries, { name: 'PATCH-MANIFEST.json', content: manifest },
    ]), entries: [...changedEntries, { name: 'PATCH-MANIFEST.json', content: manifest }] },
];
mkdirSync(output, { recursive: true });
const emptyAuditDir = join(output, 'zip-scan');
mkdirSync(emptyAuditDir, { recursive: true });
const auditLines = [];
async function auditArtifact({ name, content, entries }) {
    const location = join(output, name);
    writeFileSync(location, content);
    const stored = readDeliveryZip(readFileSync(location));
    if (stored.size !== entries.length || entries.some((entry) => !stored.get(entry.name)?.equals(entry.content))) {
        throw new Error('Conteúdo do ZIP diverge da árvore empacotada: ' + name);
    }
    const report = await auditBundleDirectory({
        bundleDir: emptyAuditDir, zipPath: location, wranglerPath: join(root, 'wrangler.jsonc'),
        ...(integrationGate ? { env: {}, envFiles: [], explicitOnly: true } : {}),
    });
    if (report.leakHits || report.zipAudit?.uninspectedEntries) {
        throw new Error('Falha na auditoria de ' + name + ': ' + JSON.stringify(report.findings.map(({ file, label }) => ({ file, label }))));
    }
    const line = name + ' · ' + report.zipAudit?.entriesScanned + ' entradas auditadas · ' + content.length + ' bytes · CRC, conteúdo e segredos aprovados';
    auditLines.push(line);
    console.log(line);
}
for (const artifact of artifacts) await auditArtifact(artifact);

if (integrationGate) {
    const evidenceDir = join(output, 'logs');
    mkdirSync(evidenceDir, { recursive: true });
    const privatePaths = [[root, '<WORKSPACE>'], [tmpdir(), '<TEMP>'], [homedir(), '<HOME>']];
    const rawDir = join(root, 'build', 'merchant-gate1-qa');
    const evidence = readdirSync(rawDir).filter((file) => /^[a-z0-9-]+\.log$/.test(file)).sort()
        .map((name) => {
            const raw = readFileSync(join(rawDir, name));
            let log = raw[0] === 0xff && raw[1] === 0xfe ? raw.subarray(2).toString('utf16le') : raw.toString('utf8');
            for (const [path, replacement] of privatePaths) {
                for (const form of [path, path.replaceAll('\\', '/'), path.replaceAll('\\', '\\\\')]) {
                    log = log.replaceAll(form, replacement);
                }
            }
            log = log.replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '<JWT-REDACTED>');
            return { name, content: Buffer.from(log, 'utf8') };
        });
    evidence.push({ name: 'auditoria-artefatos.log', content: Buffer.from(auditLines.join('\n') + '\n') });
    const artifact = { name: release + '-evidence.zip', content: buildZipBuffer(evidence), entries: evidence };
    await auditArtifact(artifact);
    artifacts.push(artifact);
    for (const entry of evidence) writeFileSync(join(evidenceDir, entry.name), entry.content);
    writeFileSync(join(output, 'AUDITORIA-ARTEFATOS.txt'), auditLines.join('\n') + '\n');
}

writeFileSync(join(output, 'PATCH-MANIFEST.json'), manifest);
writeFileSync(join(output, 'ARQUIVOS-MODIFICADOS.txt'), ['Base ' + baseCommit,
    ...review.files.map(({ path }) => path), ...removed.map((path) => 'REMOVIDO ' + path), '',
].join('\n'));
const migrations = changedEntries.filter(({ name }) => /^supabase\/(?:migrations|rollbacks)\//.test(name));
const checksumLines = [
    ...artifacts.map(({ name, content }) => sha256(content) + '  ' + name),
    sha256(manifest) + '  PATCH-MANIFEST.json',
    ...migrations.map(({ name, content }) => sha256(content) + '  ' + relative(output, join(root, name)).split(sep).join('/')),
];
writeFileSync(join(output, 'SHA256SUMS.txt'), checksumLines.join('\n') + '\n');
