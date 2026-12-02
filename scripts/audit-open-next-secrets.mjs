#!/usr/bin/env node
/**
 * Automated OpenNext bundle secret gate (P01).
 * Scans generated `.open-next` artifacts (including `cloudflare/next-env.mjs`,
 * `worker.js`, `assets/`, `server-functions/`, and `middleware/`) and fails
 * non-zero if any private environment value, non-NEXT_PUBLIC_ variable in
 * `next-env.mjs`, private key block, OAuth token, or service_role JWT appears.
 *
 * Security rule: NEVER prints actual secret values to stdout or stderr.
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const TRACKED_PRIVATE_ENV_KEYS = [
    'ADMIN_PASSWORD',
    'ADMIN_SESSION_SECRET',
    'SUPABASE_SERVICE_ROLE_KEY',
    'R2_ACCESS_KEY_ID',
    'R2_SECRET_ACCESS_KEY',
    'R2_ACCOUNT_ID',
    'R2_BUCKET_NAME',
    'SUPERFRETE_TOKEN',
    'GOOGLE_SERVICE_ACCOUNT_JSON',
    'GOOGLE_PRIVATE_KEY',
    'CRON_SECRET',
    'UPSTASH_REDIS_REST_TOKEN',
    'UPSTASH_REDIS_REST_URL',
    'CORREIOS_TOKEN',
    'CORREIOS_CARTAO',
    'VAPID_PRIVATE_KEY',
];

const DEFAULT_ENV_FILES = ['.env', '.env.local', '.env.production', '.env.production.local', '.dev.vars'];
const SCANNABLE_EXTENSIONS = /\.(js|mjs|cjs|html|css|txt|json|rsc|map)$/i;

const HIGH_RISK_PATTERNS = [
    {
        name: 'PEM_PRIVATE_KEY',
        regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----(?:\\n|\r?\n)[A-Za-z0-9+/=\\n\r\s]{8,}?-----END [A-Z ]*PRIVATE KEY-----/,
    },
    { name: 'SUPABASE_SECRET_KEY', regex: /\bsb_secret_[A-Za-z0-9_-]{12,}\b/ },
    { name: 'GOOGLE_OAUTH_ACCESS_TOKEN', regex: /\bya29\.[A-Za-z0-9_-]{20,}\b/ },
];

const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{10,}\.([A-Za-z0-9_-]{10,})\.[A-Za-z0-9_-]{10,}\b/g;

function decodeBase64UrlJson(segment) {
    try {
        const padded = segment.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (segment.length % 4)) % 4);
        const decoded = Buffer.from(padded, 'base64').toString('utf8');
        return JSON.parse(decoded);
    } catch {
        return null;
    }
}

export function collectPrivateSecretsFromSources({ cwd = process.cwd(), envFiles = DEFAULT_ENV_FILES, env = process.env } = {}) {
    const secretMap = new Map();

    const addCandidate = (key, rawVal) => {
        if (!key || typeof rawVal !== 'string') return;
        const k = key.trim();
        if (!k || k.startsWith('NEXT_PUBLIC_') || k === 'PORT' || k === 'NODE_ENV') return;
        const v = rawVal.trim();
        if (v.length < 6) return;
        if (v === 'true' || v === 'false') return;
        if (!secretMap.has(k)) {
            secretMap.set(k, v);
        }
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
            addCandidate(key, val);
        }
    }

    for (const key of TRACKED_PRIVATE_ENV_KEYS) {
        if (typeof env[key] === 'string') {
            addCandidate(key, env[key]);
        }
    }

    return Array.from(secretMap.entries()).map(([key, value]) => ({ key, value }));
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

function walkFiles(dir, out = []) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            walkFiles(full, out);
        } else if (SCANNABLE_EXTENSIONS.test(entry.name)) {
            out.push(full);
        }
    }
    return out;
}

export async function auditBundleDirectory({
    bundleDir = path.resolve(process.cwd(), '.open-next'),
    cwd = process.cwd(),
    envFiles = DEFAULT_ENV_FILES,
    env = process.env,
} = {}) {
    if (!fs.existsSync(bundleDir)) {
        throw new Error(`Diretório de build não encontrado para auditoria: ${bundleDir}`);
    }

    const secrets = collectPrivateSecretsFromSources({ cwd, envFiles, env });
    const files = walkFiles(bundleDir);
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

    for (const file of files) {
        const relFile = path.relative(bundleDir, file);
        const content = fs.readFileSync(file, 'utf8');

        for (const secret of secrets) {
            if (content.includes(secret.value)) {
                findings.push({
                    type: 'SECRET_VALUE_MATCH',
                    label: secret.key,
                    file: relFile,
                });
            }
        }

        for (const pattern of HIGH_RISK_PATTERNS) {
            if (pattern.regex.test(content)) {
                findings.push({
                    type: 'HIGH_RISK_PATTERN',
                    label: pattern.name,
                    file: relFile,
                });
            }
        }

        JWT_PATTERN.lastIndex = 0;
        let jwtMatch;
        while ((jwtMatch = JWT_PATTERN.exec(content)) !== null) {
            const payload = decodeBase64UrlJson(jwtMatch[1]);
            if (payload && payload.role === 'service_role') {
                findings.push({
                    type: 'HIGH_RISK_PATTERN',
                    label: 'SERVICE_ROLE_JWT',
                    file: relFile,
                });
                break;
            }
        }
    }

    return {
        bundleDir,
        filesScanned: files.length,
        secretsChecked: secrets.length,
        nextEnvExists: nextEnvAudit.exists,
        nextEnvKeys: nextEnvAudit.inspectedModes,
        leakHits: findings.length,
        findings,
    };
}

function parseCliArgs(argv) {
    const args = {
        bundleDir: path.resolve(process.cwd(), '.open-next'),
        envFiles: [...DEFAULT_ENV_FILES],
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
            });

            if (opts.json) {
                console.log(JSON.stringify(report, null, 2));
            } else {
                console.log(`[AuditBundle] FILES_SCANNED: ${report.filesScanned}`);
                console.log(`[AuditBundle] SECRETS_CHECKED: ${report.secretsChecked}`);
                console.log(`[AuditBundle] NEXT_ENV_KEYS: ${JSON.stringify(report.nextEnvKeys)}`);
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
