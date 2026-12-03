/**
 * Merchant 3.0 Beta — hashing/canonical JSON (puro, Workers-safe).
 * - canonicalJson: serialização estável (chaves ordenadas, sem undefined).
 * - sha256Hex: Web Crypto (async) — usado em contentHash de snapshots.
 * - stableHash128: hash síncrono determinístico (NÃO criptográfico) — usado em stableKey.
 */

export function canonicalJson(value: unknown): string {
    if (value === null || typeof value !== 'object') {
        if (typeof value === 'number' && !Number.isFinite(value)) return 'null';
        if (value === undefined) return 'null';
        return JSON.stringify(value);
    }
    if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

export async function sha256Hex(input: string): Promise<string> {
    const data = new TextEncoder().encode(input);
    const digest = await globalThis.crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** 128 bits (4 lanes FNV-1a/murmur-like). Determinístico, síncrono, não criptográfico. */
export function stableHash128(input: string): string {
    const seeds = [0x811c9dc5, 0x1b873593, 0xcc9e2d51, 0x85ebca6b];
    const lanes = seeds.map((s) => s >>> 0);
    for (let i = 0; i < input.length; i++) {
        const c = input.charCodeAt(i);
        for (let l = 0; l < 4; l++) {
            let h = lanes[l] ^ (c + l * 131);
            h = Math.imul(h, 0x01000193 + l * 2);
            h ^= h >>> 13;
            lanes[l] = h >>> 0;
        }
    }
    for (let l = 0; l < 4; l++) {
        let h = lanes[l] ^ (lanes[(l + 1) % 4] >>> 7);
        h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
        h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
        lanes[l] = (h ^ (h >>> 16)) >>> 0;
    }
    return lanes.map((n) => n.toString(16).padStart(8, '0')).join('');
}
