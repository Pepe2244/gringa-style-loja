export const ADMIN_SESSION_COOKIE = 'admin_session';
export const ADMIN_SESSION_MAX_AGE = 60 * 60 * 24 * 7;

export type AdminEnv = Record<string, string | undefined>;

function resolveEnv(env?: AdminEnv): AdminEnv {
  return env ?? (typeof process !== 'undefined' ? process.env : {});
}

function uint8ArrayToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToUint8Array(base64Url: string): Uint8Array | null {
  try {
    const base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
    const padLength = (4 - (base64.length % 4)) % 4;
    const padded = base64 + '='.repeat(padLength);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

/**
 * Combines ADMIN_PASSWORD and optional ADMIN_SESSION_SECRET so rotating either
 * immediately invalidates all previously issued admin sessions, and missing
 * ADMIN_PASSWORD always fails closed.
 */
export function getAdminSigningMaterial(env?: AdminEnv): string | null {
  const source = resolveEnv(env);
  const adminPassword = source.ADMIN_PASSWORD?.trim() || '';
  if (!adminPassword) return null;

  const sessionSecret = source.ADMIN_SESSION_SECRET?.trim() || '';
  return sessionSecret ? `v2:${sessionSecret}:${adminPassword}` : `v2::${adminPassword}`;
}

async function importHmacKey(secret: string, usage: 'sign' | 'verify'): Promise<CryptoKey> {
  const encoder = new TextEncoder();
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    [usage]
  );
}

export async function createAdminSessionToken(
  env?: AdminEnv,
  nowMs: number = Date.now()
): Promise<string> {
  const secret = getAdminSigningMaterial(env);
  if (!secret) {
    throw new Error('ADMIN_PASSWORD não configurada no servidor.');
  }

  const encoder = new TextEncoder();
  const payloadObj = {
    v: 2,
    expiresAt: nowMs + ADMIN_SESSION_MAX_AGE * 1000,
    nonce: crypto.randomUUID(),
  };
  const payload = uint8ArrayToBase64Url(encoder.encode(JSON.stringify(payloadObj)));
  const key = await importHmacKey(secret, 'sign');
  const sigBuffer = await crypto.subtle.sign('HMAC', key, encoder.encode(payload));
  const signature = uint8ArrayToBase64Url(new Uint8Array(sigBuffer));

  return `${payload}.${signature}`;
}

export async function verifyAdminSessionToken(
  token: string | undefined | null,
  env?: AdminEnv,
  nowMs: number = Date.now()
): Promise<boolean> {
  if (typeof token !== 'string' || !token || token.length > 2048) return false;

  const secret = getAdminSigningMaterial(env);
  if (!secret) return false;

  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [payload, signature] = parts;
  if (!payload || !signature) return false;

  const sigBytes = base64UrlToUint8Array(signature);
  if (!sigBytes) return false;

  try {
    const encoder = new TextEncoder();
    const key = await importHmacKey(secret, 'verify');
    const isValidSig = await crypto.subtle.verify(
      'HMAC',
      key,
      sigBytes as BufferSource,
      encoder.encode(payload)
    );
    if (!isValidSig) return false;

    const payloadBytes = base64UrlToUint8Array(payload);
    if (!payloadBytes) return false;

    const session = JSON.parse(new TextDecoder().decode(payloadBytes)) as {
      v?: unknown;
      expiresAt?: unknown;
      nonce?: unknown;
    };

    return (
      session.v === 2 &&
      typeof session.expiresAt === 'number' &&
      Number.isFinite(session.expiresAt) &&
      session.expiresAt > nowMs &&
      session.expiresAt <= nowMs + ADMIN_SESSION_MAX_AGE * 1000 + 60_000 &&
      typeof session.nonce === 'string' &&
      session.nonce.length >= 16
    );
  } catch {
    return false;
  }
}
