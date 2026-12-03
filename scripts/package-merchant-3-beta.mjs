#!/usr/bin/env node
/**
 * Builds the two sanitized Merchant 3.0 Beta delivery ZIP packages in `build/deliverables/`:
 *   1. gringa-style-loja-merchant-3-beta-full.zip
 *   2. gringa-style-loja-merchant-3-beta-patch.zip (changed/created files vs baseline + PATCH-MANIFEST.json)
 *
 * Strictly excludes `.git`, `node_modules`, `.next`, `.open-next`, `.wrangler`, `build`, `.temp`,
 * `supabase/.temp`, secrets (`.env*` except `.env.example`, `.dev.vars*`), dumps, backups, and ZIPs.
 */

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { isForbiddenZipEntry } from './audit-open-next-secrets.mjs';

const ROOT = process.cwd();
const OUT_DIR = path.join(ROOT, 'build', 'deliverables');
const REPORTS_DIR = path.join(ROOT, 'reports');
const EXCLUDED_DIRS = new Set(['.git', 'node_modules', '.next', '.open-next', '.wrangler', 'build', '.temp']);

function sha256Buffer(buf) {
    return createHash('sha256').update(buf).digest('hex').toUpperCase();
}

function buildZipBuffer(entries) {
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    const sorted = [...entries].sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of sorted) {
        const posixRel = entry.name.replace(/\\/g, '/');
        if (isForbiddenZipEntry(posixRel)) {
            throw new Error(`Recusado incluir entrada proibida no ZIP: ${posixRel}`);
        }
        const rawBuf = entry.content;
        const nameBuf = Buffer.from(posixRel, 'utf8');
        const compressed = zlib.deflateRawSync(rawBuf);
        const useDeflate = compressed.length < rawBuf.length;
        const payload = useDeflate ? compressed : rawBuf;
        const method = useDeflate ? 8 : 0;
        const crc = zlib.crc32(rawBuf) >>> 0;

        const lh = Buffer.alloc(30);
        lh.writeUInt32LE(0x04034b50, 0);
        lh.writeUInt16LE(20, 4);
        lh.writeUInt16LE(0, 6);
        lh.writeUInt16LE(method, 8);
        lh.writeUInt16LE(0, 10);
        lh.writeUInt16LE(0, 12);
        lh.writeUInt32LE(crc, 14);
        lh.writeUInt32LE(payload.length, 18);
        lh.writeUInt32LE(rawBuf.length, 22);
        lh.writeUInt16LE(nameBuf.length, 26);
        lh.writeUInt16LE(0, 28);
        localParts.push(lh, nameBuf, payload);

        const ch = Buffer.alloc(46);
        ch.writeUInt32LE(0x02014b50, 0);
        ch.writeUInt16LE(20, 4);
        ch.writeUInt16LE(20, 6);
        ch.writeUInt16LE(0, 8);
        ch.writeUInt16LE(method, 10);
        ch.writeUInt16LE(0, 12);
        ch.writeUInt16LE(0, 14);
        ch.writeUInt32LE(crc, 16);
        ch.writeUInt32LE(payload.length, 20);
        ch.writeUInt32LE(rawBuf.length, 24);
        ch.writeUInt16LE(nameBuf.length, 28);
        ch.writeUInt16LE(0, 30);
        ch.writeUInt16LE(0, 32);
        ch.writeUInt16LE(0, 34);
        ch.writeUInt16LE(0, 36);
        ch.writeUInt32LE(0, 38);
        ch.writeUInt32LE(offset, 42);
        centralParts.push(ch, nameBuf);

        offset += lh.length + nameBuf.length + payload.length;
    }

    const centralBuf = Buffer.concat(centralParts);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(sorted.length, 8);
    eocd.writeUInt16LE(sorted.length, 10);
    eocd.writeUInt32LE(centralBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    eocd.writeUInt16LE(0, 20);

    return Buffer.concat([...localParts, centralBuf, eocd]);
}

function collectRepoFiles(dir = ROOT, out = []) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        const rel = path.relative(ROOT, full).replace(/\\/g, '/');
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
            if (EXCLUDED_DIRS.has(entry.name) || rel === 'supabase/.temp') continue;
            collectRepoFiles(full, out);
            continue;
        }
        if (!entry.isFile()) continue;
        if (rel.endsWith('.tsbuildinfo')) continue;
        if (isForbiddenZipEntry(rel)) continue;
        out.push(rel);
    }
    return out;
}

function collectChangedAndUntrackedFiles() {
    const modified = execFileSync('git', ['diff', '--name-only', 'HEAD'], { encoding: 'utf8' })
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
    const untracked = execFileSync('git', ['ls-files', '--others', '--exclude-standard'], { encoding: 'utf8' })
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);

    const unique = new Set([...modified, ...untracked]);
    const valid = [];
    for (const rel of unique) {
        const posix = rel.replace(/\\/g, '/');
        const top = posix.split('/')[0];
        if (EXCLUDED_DIRS.has(top) || posix.startsWith('supabase/.temp/')) continue;
        if (posix.endsWith('.tsbuildinfo')) continue;
        if (isForbiddenZipEntry(posix)) continue;
        const full = path.join(ROOT, posix);
        if (fs.existsSync(full) && fs.statSync(full).isFile()) {
            valid.push(posix);
        }
    }
    return valid.sort();
}

const baseCommit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.mkdirSync(REPORTS_DIR, { recursive: true });

// 1. Full package
const allFiles = collectRepoFiles();
const fullEntries = allFiles.map((rel) => ({
    name: rel,
    content: fs.readFileSync(path.join(ROOT, rel)),
}));
const fullZipBuf = buildZipBuffer(fullEntries);
const fullZipPath = path.join(OUT_DIR, 'gringa-style-loja-merchant-3-beta-final-gate-1-1-full.zip');
fs.writeFileSync(fullZipPath, fullZipBuf);

// 2. Patch package
const patchFiles = collectChangedAndUntrackedFiles();
const patchEntries = patchFiles.map((rel) => {
    const content = fs.readFileSync(path.join(ROOT, rel));
    return { name: rel, content, sha256: sha256Buffer(content), bytes: content.length };
});
const patchManifest = {
    release: 'merchant-3.0-beta-final-gate-1.1',
    baseCommit,
    generatedAt: new Date().toISOString(),
    fileCount: patchEntries.length,
    files: patchEntries.map((e) => ({ path: e.name, bytes: e.bytes, sha256: e.sha256 })),
};
const patchZipBuf = buildZipBuffer([
    ...patchEntries.map((e) => ({ name: e.name, content: e.content })),
    { name: 'PATCH-MANIFEST.json', content: Buffer.from(JSON.stringify(patchManifest, null, 2) + '\n', 'utf8') },
]);
const patchZipPath = path.join(OUT_DIR, 'gringa-style-loja-merchant-3-beta-final-gate-1-1-patch.zip');
fs.writeFileSync(patchZipPath, patchZipBuf);

// 3. SHA256 manifest
const migrationPath = 'supabase/migrations/20261208000000_merchant_3_0_beta_intelligence.sql';
const rollbackPath = 'supabase/rollbacks/20261208000000_merchant_3_0_beta_intelligence_rollback.sql';
const shaLines = [
    `${sha256Buffer(fullZipBuf)}  build/deliverables/gringa-style-loja-merchant-3-beta-final-gate-1-1-full.zip`,
    `${sha256Buffer(patchZipBuf)}  build/deliverables/gringa-style-loja-merchant-3-beta-final-gate-1-1-patch.zip`,
    `${sha256Buffer(fs.readFileSync(path.join(ROOT, migrationPath)))}  ${migrationPath}`,
    `${sha256Buffer(fs.readFileSync(path.join(ROOT, rollbackPath)))}  ${rollbackPath}`,
];
const shaFilePath = path.join(REPORTS_DIR, 'SHA256SUMS-MERCHANT-3-BETA-FINAL-GATE-1-1.txt');
fs.writeFileSync(shaFilePath, shaLines.join('\n') + '\n', 'utf8');

console.log(
    JSON.stringify(
        {
            baseCommit,
            fullZip: {
                path: 'build/deliverables/gringa-style-loja-merchant-3-beta-final-gate-1-1-full.zip',
                files: fullEntries.length,
                bytes: fullZipBuf.length,
                sha256: sha256Buffer(fullZipBuf),
            },
            patchZip: {
                path: 'build/deliverables/gringa-style-loja-merchant-3-beta-final-gate-1-1-patch.zip',
                files: patchEntries.length + 1,
                bytes: patchZipBuf.length,
                sha256: sha256Buffer(patchZipBuf),
            },
            shaManifest: 'reports/SHA256SUMS-MERCHANT-3-BETA-FINAL-GATE-1-1.txt',
        },
        null,
        2
    )
);
