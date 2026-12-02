export const GOOGLE_MERCHANT_READONLY_SCOPES = [
    'https://www.googleapis.com/auth/content',
] as const;

const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const DEFAULT_TOKEN_TIMEOUT_MS = 8000;

export interface GoogleServiceAccountCredentials {
    clientEmail: string;
    privateKeyPem: string;
    privateKeyId?: string;
    projectId?: string;
    tokenUri: string;
    source: 'json' | 'split_env';
}

export interface GoogleAuthConfigStatus {
    configured: boolean;
    source: 'json' | 'split_env' | 'none';
    maskedClientEmail: string | null;
    projectId: string | null;
    missingVars: string[];
    error: string | null;
}

export interface GoogleAccessTokenCacheEntry {
    accessToken: string;
    expiresAtSeconds: number;
    scopeKey: string;
}

export interface GoogleAccessTokenCache {
    get(key: string): Promise<GoogleAccessTokenCacheEntry | null>;
    set(key: string, value: GoogleAccessTokenCacheEntry, ttlSeconds: number): Promise<void>;
}

export interface GoogleAccessTokenResult {
    accessToken: string;
    expiresAtSeconds: number;
    cacheKey: string;
    cached: boolean;
}

function getSubtleCrypto(): SubtleCrypto {
    if (!globalThis.crypto || !globalThis.crypto.subtle) {
        throw new Error('Web Crypto SubtleCrypto indisponível neste runtime.');
    }
    return globalThis.crypto.subtle;
}

function bytesToBase64Url(bytes: Uint8Array): string {
    let binary = '';
    for (let i = 0; i < bytes.length; i++) {
        binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function utf8ToBase64Url(value: string): string {
    return bytesToBase64Url(new TextEncoder().encode(value));
}

function decodeBase64ToBytes(base64: string): Uint8Array {
    const cleaned = base64.replace(/\s+/g, '');
    const binary = atob(cleaned);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
}

export function normalizePrivateKeyPem(rawKey: string): string {
    return rawKey.replace(/\\n/g, '\n').trim();
}

export function pemToPkcs8ArrayBuffer(pem: string): ArrayBuffer {
    const normalized = normalizePrivateKeyPem(pem);
    const match = normalized.match(/-----BEGIN PRIVATE KEY-----([\s\S]+?)-----END PRIVATE KEY-----/);
    if (!match || !match[1]) {
        throw new Error('Chave privada Google inválida (esperado formato PEM PKCS#8).');
    }
    const bytes = decodeBase64ToBytes(match[1]);
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

export function maskClientEmail(email: string): string {
    const trimmed = email.trim();
    const atIndex = trimmed.indexOf('@');
    if (atIndex <= 2) return '***';
    const local = trimmed.slice(0, atIndex);
    const domain = trimmed.slice(atIndex + 1);
    return `${local.slice(0, 3)}***@${domain}`;
}

export function redactSensitiveText(message: string): string {
    return message
        .replace(/-----BEGIN [A-Z ]+-----[\s\S]*?-----END [A-Z ]+-----/g, '[PRIVATE_KEY_REDACTED]')
        .replace(/eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '[JWT_REDACTED]')
        .replace(/sb_secret_[A-Za-z0-9_-]+/g, '[SB_SECRET_REDACTED]')
        .replace(/ya29\.[A-Za-z0-9\-_]+/g, '[OAUTH_TOKEN_REDACTED]')
        .replace(/Bearer\s+[A-Za-z0-9\-_.~+/]+=*/gi, 'Bearer [REDACTED]')
        .replace(/("(?:private_key|client_secret|access_token|refresh_token|password|secret)"\s*:\s*")[^"]*"/gi, '$1[REDACTED]"');
}

export function parseGoogleServiceAccountFromEnv(
    env: Record<string, string | undefined> = typeof process !== 'undefined' ? process.env : {}
): GoogleServiceAccountCredentials | null {
    const rawJson = env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim();
    if (rawJson) {
        let parsed: Record<string, unknown>;
        try {
            parsed = JSON.parse(rawJson) as Record<string, unknown>;
        } catch {
            throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON não contém um JSON válido.');
        }

        const clientEmail = typeof parsed.client_email === 'string' ? parsed.client_email.trim() : '';
        const privateKey = typeof parsed.private_key === 'string' ? normalizePrivateKeyPem(parsed.private_key) : '';
        if (!clientEmail || !privateKey) {
            throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON deve conter client_email e private_key válidos.');
        }

        return {
            clientEmail,
            privateKeyPem: privateKey,
            privateKeyId: typeof parsed.private_key_id === 'string' ? parsed.private_key_id.trim() : undefined,
            projectId: typeof parsed.project_id === 'string' ? parsed.project_id.trim() : undefined,
            tokenUri:
                typeof parsed.token_uri === 'string' && parsed.token_uri.startsWith('https://')
                    ? parsed.token_uri.trim()
                    : GOOGLE_TOKEN_ENDPOINT,
            source: 'json',
        };
    }

    const clientEmail = env.GOOGLE_SA_CLIENT_EMAIL?.trim() || '';
    const privateKeyRaw = env.GOOGLE_SA_PRIVATE_KEY?.trim() || '';
    if (clientEmail && privateKeyRaw) {
        return {
            clientEmail,
            privateKeyPem: normalizePrivateKeyPem(privateKeyRaw),
            projectId: env.GOOGLE_SA_PROJECT_ID?.trim() || undefined,
            tokenUri: GOOGLE_TOKEN_ENDPOINT,
            source: 'split_env',
        };
    }

    return null;
}

export function getGoogleAuthConfigStatus(
    env: Record<string, string | undefined> = typeof process !== 'undefined' ? process.env : {}
): GoogleAuthConfigStatus {
    try {
        const creds = parseGoogleServiceAccountFromEnv(env);
        if (!creds) {
            return {
                configured: false,
                source: 'none',
                maskedClientEmail: null,
                projectId: null,
                missingVars: ['GOOGLE_SERVICE_ACCOUNT_JSON (ou GOOGLE_SA_CLIENT_EMAIL + GOOGLE_SA_PRIVATE_KEY)'],
                error: null,
            };
        }

        return {
            configured: true,
            source: creds.source,
            maskedClientEmail: maskClientEmail(creds.clientEmail),
            projectId: creds.projectId || null,
            missingVars: [],
            error: null,
        };
    } catch (error) {
        return {
            configured: false,
            source: env.GOOGLE_SERVICE_ACCOUNT_JSON ? 'json' : 'split_env',
            maskedClientEmail: null,
            projectId: null,
            missingVars: [],
            error: redactSensitiveText(error instanceof Error ? error.message : 'Credencial Google inválida.'),
        };
    }
}

export function normalizeScopes(scopes: readonly string[]): string[] {
    return Array.from(
        new Set(
            scopes
                .map((scope) => scope.trim())
                .filter(Boolean)
        )
    ).sort();
}

export async function buildOAuthCacheKey(clientEmail: string, scopes: readonly string[]): Promise<string> {
    const normalizedEmail = clientEmail.trim().toLowerCase();
    const sortedScopes = normalizeScopes(scopes);
    if (!normalizedEmail || sortedScopes.length === 0) {
        throw new Error('Identidade e escopos são obrigatórios para isolar token OAuth.');
    }

    const material = `${normalizedEmail}::${sortedScopes.join(' ')}`;
    const digest = await getSubtleCrypto().digest('SHA-256', new TextEncoder().encode(material));
    const hashHex = Array.from(new Uint8Array(digest))
        .map((byte) => byte.toString(16).padStart(2, '0'))
        .join('')
        .slice(0, 32);

    return `gmc3:oauth:${hashHex}`;
}

export async function signServiceAccountJwt(params: {
    credentials: GoogleServiceAccountCredentials;
    scopes: readonly string[];
    nowSeconds?: number;
    ttlSeconds?: number;
}): Promise<string> {
    const sortedScopes = normalizeScopes(params.scopes);
    if (sortedScopes.length === 0) {
        throw new Error('Pelo menos um escopo OAuth Google é obrigatório.');
    }

    const iat = Math.floor(params.nowSeconds ?? Date.now() / 1000);
    const lifetime = Math.min(3600, Math.max(60, params.ttlSeconds ?? 3600));
    const exp = iat + lifetime;
    const aud = params.credentials.tokenUri || GOOGLE_TOKEN_ENDPOINT;

    const header = {
        alg: 'RS256',
        typ: 'JWT',
        ...(params.credentials.privateKeyId ? { kid: params.credentials.privateKeyId } : {}),
    };

    const claimSet = {
        iss: params.credentials.clientEmail,
        scope: sortedScopes.join(' '),
        aud,
        iat,
        exp,
    };

    const encodedHeader = utf8ToBase64Url(JSON.stringify(header));
    const encodedClaims = utf8ToBase64Url(JSON.stringify(claimSet));
    const unsignedJwt = `${encodedHeader}.${encodedClaims}`;

    const subtle = getSubtleCrypto();
    const pkcs8 = pemToPkcs8ArrayBuffer(params.credentials.privateKeyPem);
    const signingKey = await subtle.importKey(
        'pkcs8',
        pkcs8,
        {
            name: 'RSASSA-PKCS1-v1_5',
            hash: 'SHA-256',
        },
        false,
        ['sign']
    );

    const signatureBuffer = await subtle.sign(
        'RSASSA-PKCS1-v1_5',
        signingKey,
        new TextEncoder().encode(unsignedJwt)
    );

    const encodedSignature = bytesToBase64Url(new Uint8Array(signatureBuffer));
    return `${unsignedJwt}.${encodedSignature}`;
}

const fallbackMemoryCache = new Map<string, GoogleAccessTokenCacheEntry>();

export function createInMemoryGoogleTokenCache(
    nowSecondsProvider: () => number = () => Math.floor(Date.now() / 1000)
): GoogleAccessTokenCache {
    return {
        async get(key) {
            const entry = fallbackMemoryCache.get(key) || null;
            if (!entry) return null;
            if (entry.expiresAtSeconds <= Math.floor(nowSecondsProvider()) + 30) {
                fallbackMemoryCache.delete(key);
                return null;
            }
            return entry;
        },
        async set(key, value) {
            fallbackMemoryCache.set(key, value);
        },
    };
}

export async function getGoogleAccessToken(options: {
    scopes: readonly string[];
    credentials?: GoogleServiceAccountCredentials | null;
    env?: Record<string, string | undefined>;
    cache?: GoogleAccessTokenCache;
    fetchImpl?: typeof fetch;
    nowSeconds?: number;
    timeoutMs?: number;
}): Promise<GoogleAccessTokenResult> {
    const credentials = options.credentials ?? parseGoogleServiceAccountFromEnv(options.env);
    if (!credentials) {
        throw new Error('Credenciais de Conta de Serviço Google não configuradas no ambiente.');
    }

    const sortedScopes = normalizeScopes(options.scopes);
    const cacheKey = await buildOAuthCacheKey(credentials.clientEmail, sortedScopes);
    const cache = options.cache ?? createInMemoryGoogleTokenCache();
    const nowSeconds = Math.floor(options.nowSeconds ?? Date.now() / 1000);

    const cachedEntry = await cache.get(cacheKey);
    if (
        cachedEntry &&
        cachedEntry.scopeKey === cacheKey &&
        cachedEntry.expiresAtSeconds > nowSeconds + 60 &&
        cachedEntry.accessToken
    ) {
        return {
            accessToken: cachedEntry.accessToken,
            expiresAtSeconds: cachedEntry.expiresAtSeconds,
            cacheKey,
            cached: true,
        };
    }

    const assertion = await signServiceAccountJwt({
        credentials,
        scopes: sortedScopes,
        nowSeconds,
    });

    const fetchFn = options.fetchImpl ?? fetch;
    const tokenEndpoint = credentials.tokenUri || GOOGLE_TOKEN_ENDPOINT;
    const timeoutMs = Math.min(15000, Math.max(2000, options.timeoutMs ?? DEFAULT_TOKEN_TIMEOUT_MS));

    const body = new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion,
    });

    const response = await fetchFn(tokenEndpoint, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: body.toString(),
        signal: typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal ? AbortSignal.timeout(timeoutMs) : undefined,
        cache: 'no-store',
    });

    if (!response.ok) {
        const rawErr = await response.text().catch(() => '');
        throw new Error(
            `Falha na troca OAuth2 Google (HTTP ${response.status}): ${redactSensitiveText(rawErr).slice(0, 240)}`
        );
    }

    const data = (await response.json()) as {
        access_token?: unknown;
        expires_in?: unknown;
    };

    if (typeof data.access_token !== 'string' || !data.access_token) {
        throw new Error('Resposta OAuth2 Google sem access_token válido.');
    }

    const expiresIn = typeof data.expires_in === 'number' && Number.isFinite(data.expires_in) ? data.expires_in : 3600;
    const safeTtlSeconds = Math.min(3000, Math.max(60, Math.floor(expiresIn) - 300));
    const expiresAtSeconds = nowSeconds + safeTtlSeconds;

    await cache.set(
        cacheKey,
        {
            accessToken: data.access_token,
            expiresAtSeconds,
            scopeKey: cacheKey,
        },
        safeTtlSeconds
    );

    return {
        accessToken: data.access_token,
        expiresAtSeconds,
        cacheKey,
        cached: false,
    };
}
