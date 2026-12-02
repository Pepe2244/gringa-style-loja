#!/usr/bin/env node
/**
 * Automated OpenNext bundle, config, and delivery-ZIP secret gate (Infrastructure & Security Final Gate 1.0).
 *
 * Capabilities:
 *   - Discovers ALL non-NEXT_PUBLIC_ secret candidates across `.env`, `.env.local`,
 *     `.env.production`, `.env.production.local`, `.dev.vars`, `--env-file`, and `process.env`
 *     WITHOUT deduplicating conflicting values under the same key.
 *   - Explicitly tracks: ADMIN_PASSWORD, ADMIN_SESSION_SECRET, PAYMENT_ACCESS_SECRET,
 *     SUPABASE_SERVICE_ROLE_KEY, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, SUPERFRETE_TOKEN,
 *     GOOGLE_SERVICE_ACCOUNT_JSON, GOOGLE_SA_CLIENT_EMAIL, GOOGLE_SA_PRIVATE_KEY,
 *     GOOGLE_PRIVATE_KEY, GA4_MP_API_SECRET, CRON_SECRET, GEMINI_API_KEY,
 *     PUSH_WEBHOOK_SECRET, UPSTASH_REDIS_REST_TOKEN, UPSTASH_REDIS_REST_URL, CORREIOS_TOKEN,
 *     CORREIOS_CARTAO, VAPID_PRIVATE_KEY, plus dynamic secret-like keys in process.env.
 *   - S01: Scans `.open-next/` text files, extensionless files, `.gz`/`.br` payloads, AND raw binary
 *     buffers (`.png`, `.wasm`, `.bin`, `.ico`, `.woff2`, etc.) + `--zip` binary entries for literal
 *     known secret values (`SECRET_VALUE_MATCH`), keeping literal vs pattern coverage strictly separated.
 *   - S02: Applies `HIGH_RISK_PATTERN` / `SERVICE_ROLE_JWT` checks across ALL text files including
 *     `docs/` and `tests/`, exempting ONLY exact audited synthetic fixture strings in `--zip` mode.
 *   - S03: Normalizes ZIP entry paths and blocks case-insensitively forbidden `.env*`, dumps, backups,
 *     private keys/keystores (`.pem`, `.key`, `.p12`, `.pfx`, `.jks`, etc.), private history CSVs,
 *     local DB files, and unauthorized nested compressed archives.
 *
 * Security invariant: NEVER prints actual secret values to stdout or stderr.
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import zlib from 'node:zlib';

export const TRACKED_PRIVATE_ENV_KEYS = [
    'ADMIN_PASSWORD',
    'ADMIN_SESSION_SECRET',
    'PAYMENT_ACCESS_SECRET',
    'SUPABASE_SERVICE_ROLE_KEY',
    'R2_ACCESS_KEY_ID',
    'R2_SECRET_ACCESS_KEY',
    'SUPERFRETE_TOKEN',
    'GOOGLE_SERVICE_ACCOUNT_JSON',
    'GOOGLE_SA_CLIENT_EMAIL',
    'GOOGLE_SA_PRIVATE_KEY',
    'GOOGLE_PRIVATE_KEY',
    'GA4_MP_API_SECRET',
    'CRON_SECRET',
    'GEMINI_API_KEY',
    'PUSH_WEBHOOK_SECRET',
    'UPSTASH_REDIS_REST_TOKEN',
    'UPSTASH_REDIS_REST_URL',
    'CORREIOS_TOKEN',
    'CORREIOS_CARTAO',
    'VAPID_PRIVATE_KEY',
];

const DEFAULT_ENV_FILES = ['.env', '.env.local', '.env.production', '.env.production.local', '.dev.vars'];
const SCANNABLE_EXTENSIONS = new Set([
    '.js',
    '.mjs',
    '.cjs',
    '.ts',
    '.tsx',
    '.mts',
    '.cts',
    '.html',
    '.htm',
    '.css',
    '.txt',
    '.json',
    '.jsonc',
    '.rsc',
    '.map',
    '.xml',
    '.svg',
    '.toml',
    '.yaml',
    '.yml',
    '.md',
    '.sql',
]);
const BINARY_EXTENSIONS = new Set([
    '.png',
    '.jpg',
    '.jpeg',
    '.webp',
    '.avif',
    '.gif',
    '.ico',
    '.woff',
    '.woff2',
    '.ttf',
    '.otf',
    '.eot',
    '.wasm',
    '.node',
    '.exe',
    '.dll',
    '.bin',
    '.zip',
    '.pdf',
]);

const DYNAMIC_SECRET_KEY_REGEX = /(SECRET|PASSWORD|TOKEN|PRIVATE_KEY|API_KEY|SERVICE_ROLE|ACCESS_KEY|CLIENT_SECRET|WEBHOOK)/i;
const IGNORED_SYSTEM_KEYS = new Set([
    'PORT',
    'NODE_ENV',
    'SESSIONNAME',
    'APPDATA',
    'LOCALAPPDATA',
    'USERPROFILE',
    'PROMPT',
    'COMSPEC',
    'PATHEXT',
    'PSMODULEPATH',
    'NPM_CONFIG_PREFIX',
    'R2_ACCOUNT_ID',
    'R2_BUCKET_NAME',
]);

const HIGH_RISK_PATTERNS = [
    {
        name: 'PEM_PRIVATE_KEY',
        regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----(?:\\+n|\r?\n)[A-Za-z0-9+/=\\n\r\s]{8,}?-----END [A-Z ]*PRIVATE KEY-----/g,
    },
    { name: 'SUPABASE_SECRET_KEY', regex: /\bsb_secret_[A-Za-z0-9_-]{12,}\b/g },
    { name: 'GOOGLE_OAUTH_ACCESS_TOKEN', regex: /\bya29\.[A-Za-z0-9_-]{20,}\b/g },
];

const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{10,}\.([A-Za-z0-9_-]{10,})\.[A-Za-z0-9_-]{10,}\b/g;

// S02: Strict per-occurrence allowlist for exact audited synthetic test/doc fixtures ONLY (never blanket directories)
const PEM_HDR = '-----BEGIN ' + 'PRIVATE KEY-----';
const PEM_FTR = '-----END ' + 'PRIVATE KEY-----';
export const KNOWN_SYNTHETIC_FIXTURES = [
    {
        file: 'docs/merchant-3-0-google-cloud-setup.md',
        patternName: 'PEM_PRIVATE_KEY',
        exactValue: `${PEM_HDR}\\nEXEMPLO\\n${PEM_FTR}`,
    },
    {
        file: 'tests/merchant-3-sync-queue.test.mts',
        patternName: 'PEM_PRIVATE_KEY',
        exactValue: `${PEM_HDR}\\nSECRET\\n${PEM_FTR}`,
    },
    {
        file: 'tests/merchant-3-alpha4-stability.test.mts',
        patternName: 'SUPABASE_SECRET_KEY',
        exactValue: 'sb_secret_' + 'SyntheticTokenValue123456',
    },
    {
        file: 'tests/merchant-3-alpha4-stability.test.mts',
        patternName: 'PEM_PRIVATE_KEY',
        exactValue: `${PEM_HDR}\\\\nMIIEvQIBADANBg==\\\\n${PEM_FTR}`,
    },
];

// S03: Forbidden entry rules for delivery ZIPs (applied on normalized lowercase forward-slash paths)
const FORBIDDEN_ZIP_EXACT_FILENAMES = new Set(['migration_history_original.csv']);
const FORBIDDEN_ZIP_PATTERNS = [
    /(^|\/)\.env(\..*)?$/i,
    /(^|\/)\.dev\.vars(\..*)?$/i,
    /\.(dump|dmp|backup|bak|bkp)$/i,
    /(pg_dump|gringa_recovery|pos_alpha|pre_alpha).*\.sql$/i,
    /\.(pem|key|p12|pfx|jks|keystore|pkcs12|p8|ppk|der)$/i,
    /(^|\/)(id_rsa|id_ed25519)(\..*)?$/i,
    /(^|\/).*service[-_]account.*\.json$/i,
    /(^|\/).*(migration_history|schema_migrations).*\.csv$/i,
    /\.(db|sqlite|sqlite3|wal|shm)$/i,
    /(^|\/)\.wrangler\/state(\/|$)/i,
    /\.(zip|tar|tgz|gz|bz2|xz|7z|rar)$/i,
];
const ALLOWED_ENV_EXAMPLES = /(^|\/)\.(env|dev\.vars)\.example$/i;

export function normalizeArchiveEntryPath(entryName) {
    return String(entryName || '')
        .replace(/\\/g, '/')
        .replace(/^(\.\/)+/, '')
        .replace(/^\/+/, '')
        .trim();
}

export function isForbiddenZipEntry(entryName) {
    const normalized = normalizeArchiveEntryPath(entryName);
    if (!normalized || normalized.endsWith('/')) return false;
    if (ALLOWED_ENV_EXAMPLES.test(normalized)) return false;
    const base = path.posix.basename(normalized).toLowerCase();
    if (FORBIDDEN_ZIP_EXACT_FILENAMES.has(base)) return true;
    return FORBIDDEN_ZIP_PATTERNS.some((rx) => rx.test(normalized));
}

function isKnownSyntheticFixtureMatch(normalizedPath, patternName, matchedText) {
    if (!normalizedPath) return false;
    return KNOWN_SYNTHETIC_FIXTURES.some(
        (fixture) =>
            fixture.file === normalizedPath &&
            fixture.patternName === patternName &&
            fixture.exactValue === matchedText
    );
}

function decodeBase64UrlJson(segment) {
    try {
        const padded = segment.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (segment.length % 4)) % 4);
        const decoded = Buffer.from(padded, 'base64').toString('utf8');
        return JSON.parse(decoded);
    } catch {
        return null;
    }
}

export function collectPrivateSecretsFromSources({
    cwd = process.cwd(),
    envFiles = DEFAULT_ENV_FILES,
    env = process.env,
    explicitOnly = false,
} = {}) {
    // Keeps EVERY conflicting value under the same key across multiple files/process.env
    const seenPairs = new Set();
    const collected = [];

    const addCandidate = (key, rawVal, sourceLabel) => {
        if (!key || typeof rawVal !== 'string') return;
        const k = key.trim();
        if (!k || k.startsWith('NEXT_PUBLIC_') || IGNORED_SYSTEM_KEYS.has(k.toUpperCase())) return;
        const v = rawVal.trim();
        if (v.length < 6) return;
        if (v === 'true' || v === 'false') return;
        const pairKey = `${k}\0${v}`;
        if (seenPairs.has(pairKey)) return;
        seenPairs.add(pairKey);
        collected.push({ key: k, value: v, source: sourceLabel });
    };

    for (const rel of envFiles) {
        const full = path.isAbsolute(rel) ? rel : path.join(cwd, rel);
        if (!fs.existsSync(full)) continue;
        const content = fs.readFileSync(full, 'utf8');
        for (const line of content.split(/\r?\n/)) {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith('#')) continue;
            const eq = trimmed.indexOf('=');
            if (eq <= 0) continue;
            const key = trimmed.slice(0, eq).trim();
            let val = trimmed.slice(eq + 1).trim();
            if (
                (val.startsWith('"') && val.endsWith('"')) ||
                (val.startsWith("'") && val.endsWith("'"))
            ) {
                val = val.slice(1, -1);
            }
            addCandidate(key, val, `file:${path.basename(full)}`);
        }
    }

    for (const key of TRACKED_PRIVATE_ENV_KEYS) {
        if (typeof env[key] === 'string') {
            addCandidate(key, env[key], 'process.env');
        }
    }

    if (!explicitOnly) {
        for (const [key, val] of Object.entries(env)) {
            if (typeof val === 'string' && DYNAMIC_SECRET_KEY_REGEX.test(key)) {
                addCandidate(key, val, 'process.env:dynamic');
            }
        }
    }

    return collected;
}

export async function auditNextEnvModule(nextEnvPath) {
    const findings = [];
    const inspectedModes = {};

    if (!fs.existsSync(nextEnvPath)) {
        return { exists: false, inspectedModes, findings };
    }

    try {
        const modUrl = `${pathToFileURL(path.resolve(nextEnvPath)).href}?audit=${Date.now()}`;
        const mod = await import(modUrl);
        for (const mode of ['production', 'development', 'test']) {
            const obj = mod[mode];
            if (!obj || typeof obj !== 'object') continue;
            const keys = Object.keys(obj);
            inspectedModes[mode] = keys;
            for (const key of keys) {
                if (!key.startsWith('NEXT_PUBLIC_')) {
                    findings.push({
                        type: 'NEXT_ENV_PRIVATE_KEY',
                        label: `${mode}.${key}`,
                        file: nextEnvPath,
                    });
                }
            }
        }
    } catch {
        findings.push({
            type: 'NEXT_ENV_UNPARSEABLE',
            label: 'module_import_error',
            file: nextEnvPath,
        });
    }

    return { exists: true, inspectedModes, findings };
}

export function auditWranglerVars(wranglerPath) {
    const findings = [];
    const publicVars = [];
    if (!fs.existsSync(wranglerPath)) {
        return { exists: false, publicVars, findings };
    }
    const content = fs.readFileSync(wranglerPath, 'utf8');
    const varsMatch = content.match(/"vars"\s*:\s*\{([\s\S]*?)\}/);
    if (varsMatch) {
        const pairRegex = /"([A-Za-z0-9_]+)"\s*:\s*"([^"]*)"/g;
        let m;
        while ((m = pairRegex.exec(varsMatch[1])) !== null) {
            const key = m[1];
            if (key.startsWith('NEXT_PUBLIC_') || key === 'R2_ACCOUNT_ID') {
                publicVars.push(key);
            } else if (DYNAMIC_SECRET_KEY_REGEX.test(key)) {
                findings.push({
                    type: 'WRANGLER_PRIVATE_VAR',
                    label: key,
                    file: path.basename(wranglerPath),
                });
            }
        }
    }
    return { exists: true, publicVars, findings };
}

function scanBufferForLiteralSecrets(buf, relFile, secrets, findings) {
    if (!buf || buf.length === 0 || secrets.length === 0) return;
    for (const secret of secrets) {
        const utf8Needle = Buffer.from(secret.value, 'utf8');
        let matched = utf8Needle.length > 0 && buf.indexOf(utf8Needle) !== -1;
        if (!matched && secret.value.length >= 8) {
            const utf16Needle = Buffer.from(secret.value, 'utf16le');
            matched = utf16Needle.length > 0 && buf.indexOf(utf16Needle) !== -1;
        }
        if (matched) {
            findings.push({
                type: 'SECRET_VALUE_MATCH',
                label: `${secret.key} (${secret.source}) [binary-literal]`,
                file: relFile,
            });
        }
    }
}

function scanTextContent(content, relFile, secrets, findings, { allowKnownSyntheticFixtures = false, normalizedPath = null } = {}) {
    for (const secret of secrets) {
        if (content.includes(secret.value)) {
            findings.push({
                type: 'SECRET_VALUE_MATCH',
                label: `${secret.key} (${secret.source})`,
                file: relFile,
            });
        }
    }

    for (const pattern of HIGH_RISK_PATTERNS) {
        const rx = new RegExp(pattern.regex.source, pattern.regex.flags);
        for (const match of content.matchAll(rx)) {
            const matchedText = match[0];
            if (allowKnownSyntheticFixtures && isKnownSyntheticFixtureMatch(normalizedPath, pattern.name, matchedText)) {
                continue;
            }
            findings.push({
                type: 'HIGH_RISK_PATTERN',
                label: pattern.name,
                file: relFile,
            });
            break;
        }
    }

    const jwtRx = new RegExp(JWT_PATTERN.source, JWT_PATTERN.flags);
    for (const jwtMatch of content.matchAll(jwtRx)) {
        const payload = decodeBase64UrlJson(jwtMatch[1]);
        if (payload && payload.role === 'service_role') {
            if (allowKnownSyntheticFixtures && isKnownSyntheticFixtureMatch(normalizedPath, 'SERVICE_ROLE_JWT', jwtMatch[0])) {
                continue;
            }
            findings.push({
                type: 'HIGH_RISK_PATTERN',
                label: 'SERVICE_ROLE_JWT',
                file: relFile,
            });
            break;
        }
    }
}

function isProbablyUtf8Text(buf) {
    if (!buf || buf.length === 0) return false;
    const sampleLen = Math.min(buf.length, 4096);
    for (let i = 0; i < sampleLen; i += 1) {
        if (buf[i] === 0) return false;
    }
    return true;
}

function classifyAndWalk(
    dir,
    out = { textFiles: [], binaryFiles: [], compressedFiles: [], binaryExtensions: new Set() }
) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            classifyAndWalk(full, out);
            continue;
        }
        const ext = path.extname(entry.name).toLowerCase();
        if (ext === '.gz' || ext === '.br') {
            out.compressedFiles.push({ path: full, ext });
        } else if (SCANNABLE_EXTENSIONS.has(ext)) {
            out.textFiles.push(full);
        } else if (BINARY_EXTENSIONS.has(ext)) {
            out.binaryFiles.push(full);
            out.binaryExtensions.add(ext);
        } else {
            const buf = fs.readFileSync(full);
            if (isProbablyUtf8Text(buf)) {
                out.textFiles.push(full);
            } else {
                out.binaryFiles.push(full);
                out.binaryExtensions.add(ext || '<extensionless-binary>');
            }
        }
    }
    return out;
}

export function auditZipArchive(zipPath, secrets) {
    const buf = fs.readFileSync(zipPath);
    const findings = [];
    let entriesScanned = 0;
    let textEntriesScanned = 0;
    let binaryEntriesLiteralScanned = 0;
    let patternSkippedBinaryEntries = 0;
    let uninspectedEntries = 0;

    // Locate End of Central Directory record (0x06054b50)
    let eocdOffset = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i -= 1) {
        if (buf.readUInt32LE(i) === 0x06054b50) {
            eocdOffset = i;
            break;
        }
    }
    if (eocdOffset < 0) {
        throw new Error(`Arquivo ZIP inválido ou truncado: ${zipPath}`);
    }

    const totalEntries = buf.readUInt16LE(eocdOffset + 10);
    const cdOffset = buf.readUInt32LE(eocdOffset + 16);
    let ptr = cdOffset;

    for (let i = 0; i < totalEntries; i += 1) {
        if (buf.readUInt32LE(ptr) !== 0x02014b50) {
            throw new Error('Central directory header inválido ao auditar ZIP.');
        }
        const gpFlag = buf.readUInt16LE(ptr + 8);
        const compressionMethod = buf.readUInt16LE(ptr + 10);
        const compressedSize = buf.readUInt32LE(ptr + 20);
        const nameLen = buf.readUInt16LE(ptr + 28);
        const extraLen = buf.readUInt16LE(ptr + 30);
        const commentLen = buf.readUInt16LE(ptr + 32);
        const localHeaderOffset = buf.readUInt32LE(ptr + 42);
        const entryName = buf.subarray(ptr + 46, ptr + 46 + nameLen).toString('utf8');
        const normalizedEntry = normalizeArchiveEntryPath(entryName);
        ptr += 46 + nameLen + extraLen + commentLen;

        if (!normalizedEntry || normalizedEntry.endsWith('/')) continue;

        if (isForbiddenZipEntry(normalizedEntry)) {
            findings.push({
                type: 'FORBIDDEN_ZIP_ENTRY',
                label: normalizedEntry,
                file: path.basename(zipPath),
            });
        }

        const isEncrypted = (gpFlag & 0x0001) !== 0;
        if (isEncrypted || (compressionMethod !== 0 && compressionMethod !== 8)) {
            uninspectedEntries += 1;
            findings.push({
                type: 'UNINSPECTABLE_ZIP_ENTRY',
                label: isEncrypted ? 'encrypted_entry' : `unsupported_method_${compressionMethod}`,
                file: `zip:${normalizedEntry}`,
            });
            continue;
        }

        const lhNameLen = buf.readUInt16LE(localHeaderOffset + 26);
        const lhExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
        const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
        const compressedData = buf.subarray(dataStart, dataStart + compressedSize);

        let rawContent = null;
        try {
            rawContent = compressionMethod === 0 ? compressedData : zlib.inflateRawSync(compressedData);
        } catch {
            uninspectedEntries += 1;
            findings.push({
                type: 'UNINSPECTABLE_ZIP_ENTRY',
                label: 'inflate_error',
                file: `zip:${normalizedEntry}`,
            });
            continue;
        }

        entriesScanned += 1;
        if (isProbablyUtf8Text(rawContent)) {
            textEntriesScanned += 1;
            scanTextContent(rawContent.toString('utf8'), `zip:${normalizedEntry}`, secrets, findings, {
                allowKnownSyntheticFixtures: true,
                normalizedPath: normalizedEntry,
            });
        } else {
            binaryEntriesLiteralScanned += 1;
            patternSkippedBinaryEntries += 1;
            scanBufferForLiteralSecrets(rawContent, `zip:${normalizedEntry}`, secrets, findings);
        }
    }

    return {
        entriesScanned,
        textEntriesScanned,
        binaryEntriesLiteralScanned,
        patternSkippedBinaryEntries,
        uninspectedEntries,
        findings,
    };
}

export async function auditBundleDirectory({
    bundleDir = path.resolve(process.cwd(), '.open-next'),
    cwd = process.cwd(),
    envFiles = DEFAULT_ENV_FILES,
    env = process.env,
    wranglerPath = path.resolve(cwd, 'wrangler.jsonc'),
    zipPath = null,
    explicitOnly = false,
} = {}) {
    if (!fs.existsSync(bundleDir)) {
        throw new Error(`Diretório de build não encontrado para auditoria: ${bundleDir}`);
    }

    const secrets = collectPrivateSecretsFromSources({ cwd, envFiles, env, explicitOnly });
    const walked = classifyAndWalk(bundleDir);
    const findings = [];

    const nextEnvPath = path.join(bundleDir, 'cloudflare', 'next-env.mjs');
    const nextEnvAudit = await auditNextEnvModule(nextEnvPath);
    for (const f of nextEnvAudit.findings) {
        findings.push({
            type: f.type,
            label: f.label,
            file: path.relative(bundleDir, f.file) || 'cloudflare/next-env.mjs',
        });
    }

    const wranglerAudit = auditWranglerVars(wranglerPath);
    for (const f of wranglerAudit.findings) {
        findings.push(f);
    }

    for (const file of walked.textFiles) {
        const relFile = path.relative(bundleDir, file);
        const content = fs.readFileSync(file, 'utf8');
        scanTextContent(content, relFile, secrets, findings, { allowKnownSyntheticFixtures: false });
    }

    // S01: Scan raw binary buffers directly for known private literal values
    let literalBinaryFilesScanned = 0;
    let patternSkippedBinaryFiles = 0;
    for (const binFile of walked.binaryFiles) {
        const relFile = path.relative(bundleDir, binFile);
        const binBuf = fs.readFileSync(binFile);
        scanBufferForLiteralSecrets(binBuf, relFile, secrets, findings);
        literalBinaryFilesScanned += 1;
        patternSkippedBinaryFiles += 1;
    }

    let compressedTextScanned = 0;
    let uninspectedFiles = 0;
    for (const item of walked.compressedFiles) {
        const relFile = path.relative(bundleDir, item.path);
        try {
            const raw = fs.readFileSync(item.path);
            const decompressed = item.ext === '.gz' ? zlib.gunzipSync(raw) : zlib.brotliDecompressSync(raw);
            if (isProbablyUtf8Text(decompressed)) {
                compressedTextScanned += 1;
                scanTextContent(decompressed.toString('utf8'), relFile, secrets, findings, {
                    allowKnownSyntheticFixtures: false,
                });
            } else {
                literalBinaryFilesScanned += 1;
                patternSkippedBinaryFiles += 1;
                scanBufferForLiteralSecrets(decompressed, relFile, secrets, findings);
            }
        } catch {
            uninspectedFiles += 1;
            findings.push({
                type: 'UNINSPECTABLE_COMPRESSED_FILE',
                label: item.ext,
                file: relFile,
            });
        }
    }

    let zipReport = null;
    if (zipPath) {
        zipReport = auditZipArchive(zipPath, secrets);
        for (const f of zipReport.findings) {
            findings.push(f);
        }
    }

    return {
        bundleDir,
        filesScanned: walked.textFiles.length + compressedTextScanned,
        textFilesScanned: walked.textFiles.length + compressedTextScanned,
        compressedScanned: walked.compressedFiles.length - uninspectedFiles,
        literalBinaryFilesScanned,
        patternSkippedBinaryFiles,
        uninspectedFiles,
        binaryExtensionsLiteralScanned: Array.from(walked.binaryExtensions).sort(),
        secretsChecked: secrets.length,
        uniqueSecretKeysChecked: Array.from(new Set(secrets.map((s) => s.key))).sort(),
        nextEnvExists: nextEnvAudit.exists,
        nextEnvKeys: nextEnvAudit.inspectedModes,
        wranglerPublicVars: wranglerAudit.publicVars,
        zipAudit: zipReport
            ? {
                  entriesScanned: zipReport.entriesScanned,
                  textEntriesScanned: zipReport.textEntriesScanned,
                  binaryEntriesLiteralScanned: zipReport.binaryEntriesLiteralScanned,
                  patternSkippedBinaryEntries: zipReport.patternSkippedBinaryEntries,
                  uninspectedEntries: zipReport.uninspectedEntries,
              }
            : null,
        leakHits: findings.length,
        findings,
    };
}

function parseCliArgs(argv) {
    const args = {
        bundleDir: path.resolve(process.cwd(), '.open-next'),
        envFiles: [...DEFAULT_ENV_FILES],
        wranglerPath: path.resolve(process.cwd(), 'wrangler.jsonc'),
        zipPath: null,
        explicitOnly: false,
        json: false,
    };
    for (let i = 0; i < argv.length; i += 1) {
        const token = argv[i];
        if (token === '--dir' && argv[i + 1]) {
            args.bundleDir = path.resolve(process.cwd(), argv[i + 1]);
            i += 1;
        } else if (token === '--env-file' && argv[i + 1]) {
            args.envFiles.push(argv[i + 1]);
            i += 1;
        } else if (token === '--wrangler' && argv[i + 1]) {
            args.wranglerPath = path.resolve(process.cwd(), argv[i + 1]);
            i += 1;
        } else if (token === '--zip' && argv[i + 1]) {
            args.zipPath = path.resolve(process.cwd(), argv[i + 1]);
            i += 1;
        } else if (token === '--explicit-only') {
            args.explicitOnly = true;
        } else if (token === '--json') {
            args.json = true;
        }
    }
    return args;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    (async () => {
        try {
            const opts = parseCliArgs(process.argv.slice(2));
            const report = await auditBundleDirectory({
                bundleDir: opts.bundleDir,
                envFiles: opts.envFiles,
                wranglerPath: opts.wranglerPath,
                zipPath: opts.zipPath,
                explicitOnly: opts.explicitOnly,
            });

            if (opts.json) {
                console.log(JSON.stringify(report, null, 2));
            } else {
                console.log(
                    `[AuditBundle] TEXT_SCANNED: ${report.textFilesScanned} (compressed: ${report.compressedScanned}), BINARY_LITERAL_SCANNED: ${report.literalBinaryFilesScanned} (pattern_skipped: ${report.patternSkippedBinaryFiles}, uninspected: ${report.uninspectedFiles})`
                );
                console.log(`[AuditBundle] SECRETS_CHECKED: ${report.secretsChecked} (${report.uniqueSecretKeysChecked.length} chaves distintas)`);
                console.log(`[AuditBundle] NEXT_ENV_KEYS: ${JSON.stringify(report.nextEnvKeys)}`);
                if (report.zipAudit) {
                    console.log(
                        `[AuditBundle] ZIP_SCANNED: ${report.zipAudit.entriesScanned} (text: ${report.zipAudit.textEntriesScanned}, binary_literal: ${report.zipAudit.binaryEntriesLiteralScanned}, pattern_skipped_binary: ${report.zipAudit.patternSkippedBinaryEntries}, uninspected: ${report.zipAudit.uninspectedEntries})`
                    );
                }
                console.log(`[AuditBundle] LEAK_HITS: ${report.leakHits}`);
                if (report.leakHits > 0) {
                    for (const finding of report.findings) {
                        console.error(`[AuditBundle] VIOLATION [${finding.type}] ${finding.label} -> ${finding.file}`);
                    }
                } else {
                    console.log('[AuditBundle] STATUS: PASS (0 segredos privados nos artefatos)');
                }
            }

            if (report.leakHits > 0) {
                process.exit(1);
            }
        } catch (err) {
            console.error('[AuditBundle] ERRO:', err instanceof Error ? err.message : String(err));
            process.exit(1);
        }
    })();
}
