#!/usr/bin/env node
/**
 * Builds the two logically independent delivery ZIP packages in `build/deliverables/`:
 *   1. gringa-style-loja-security-hotfix-1-2-rev-1-1.zip (Security Hotfix 1.2 standalone)
 *   2. gringa-style-loja-infra-security-final-gate-1-1.zip (Full Infrastructure Final Gate repository snapshot)
 *
 * Strictly excludes `.git`, `node_modules`, `.next`, `.open-next`, `.wrangler`, `build`, `.temp`,
 * `supabase/.temp`, secrets (`.env*` except `.env.example`, `.dev.vars*`), dumps, backups, and ZIPs.
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { isForbiddenZipEntry } from './audit-open-next-secrets.mjs';

const ROOT = process.cwd();
const OUT_DIR = path.join(ROOT, 'build', 'deliverables');

const HOTFIX_1_2_FILES = [
    'supabase/migrations/20261207000000_security_hotfix_1_2_storage.sql',
    'supabase/rollbacks/20261207000000_security_hotfix_1_2_storage_rollback.sql',
    'scripts/verify-security-hotfix-1-2.sql',
    'scripts/verify-hotfix-1-2.mjs',
    'docs/security/storage-hardening-runbook.md',
    'docs/security/storage-security-audit.md',
    'reports/SHA256SUMS-HOTFIX-1-2.txt',
];

const EXCLUDED_DIRS = new Set(['.git', 'node_modules', '.next', '.open-next', '.wrangler', 'build', '.temp']);

function buildZipBuffer(fileRelPaths) {
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    const sorted = [...fileRelPaths].sort();
    for (const rel of sorted) {
        const posixRel = rel.replace(/\\/g, '/');
        if (isForbiddenZipEntry(posixRel)) {
            throw new Error(`Recusado incluir entrada proibida no ZIP: ${posixRel}`);
        }
        const full = path.join(ROOT, posixRel);
        const rawBuf = fs.readFileSync(full);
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

function writeDeliverable(filename, files) {
    for (const f of files) {
        if (!fs.existsSync(path.join(ROOT, f))) {
            throw new Error(`Arquivo ausente para pacote ${filename}: ${f}`);
        }
    }
    const zipBuf = buildZipBuffer(files);
    const outPath = path.join(OUT_DIR, filename);
    fs.writeFileSync(outPath, zipBuf);
    const sha256 = createHash('sha256').update(zipBuf).digest('hex').toUpperCase();
    return {
        filename,
        path: outPath,
        entries: files.length,
        bytes: zipBuf.length,
        sha256,
    };
}

function main() {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    const pkg1 = writeDeliverable('gringa-style-loja-security-hotfix-1-2-rev-1-1.zip', HOTFIX_1_2_FILES);
    const repoFiles = collectRepoFiles();
    const pkg2 = writeDeliverable('gringa-style-loja-infra-security-final-gate-1-1.zip', repoFiles);
    console.log(JSON.stringify({ packages: [pkg1, pkg2] }, null, 2));
}

main();
