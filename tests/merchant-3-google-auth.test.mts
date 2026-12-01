import test from 'node:test';
import assert from 'node:assert/strict';
import {
    buildOAuthCacheKey,
    createInMemoryGoogleTokenCache,
    getGoogleAccessToken,
    getGoogleAuthConfigStatus,
    parseGoogleServiceAccountFromEnv,
    redactSensitiveText,
    signServiceAccountJwt,
    type GoogleServiceAccountCredentials,
} from '../lib/google-auth.ts';

async function generateEphemeralRsaPair() {
    const keyPair = await crypto.subtle.generateKey(
        {
            name: 'RSASSA-PKCS1-v1_5',
            modulusLength: 2048,
            publicExponent: new Uint8Array([1, 0, 1]),
            hash: 'SHA-256',
        },
        true,
        ['sign', 'verify']
    );

    const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', keyPair.privateKey));
    const b64 = Buffer.from(pkcs8).toString('base64');
    const lines = b64.match(/.{1,64}/g)?.join('\n') || b64;
    const privateKeyPem = `-----BEGIN PRIVATE KEY-----\n${lines}\n-----END PRIVATE KEY-----`;

    return {
        privateKeyPem,
        publicKey: keyPair.publicKey,
    };
}

function base64UrlDecode(segment: string): Uint8Array {
    const base64 = segment.replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    return new Uint8Array(Buffer.from(padded, 'base64'));
}

test('signServiceAccountJwt creates verifiable RS256 JWT using Web Crypto', async () => {
    const { privateKeyPem, publicKey } = await generateEphemeralRsaPair();
    const creds: GoogleServiceAccountCredentials = {
        clientEmail: 'merchant-sync@gringa-test.iam.gserviceaccount.com',
        privateKeyPem,
        privateKeyId: 'key-123',
        tokenUri: 'https://oauth2.googleapis.com/token',
        source: 'json',
    };

    const jwt = await signServiceAccountJwt({
        credentials: creds,
        scopes: ['https://www.googleapis.com/auth/content'],
        nowSeconds: 1700000000,
    });

    const parts = jwt.split('.');
    assert.equal(parts.length, 3);

    const header = JSON.parse(Buffer.from(base64UrlDecode(parts[0])).toString('utf8'));
    const claims = JSON.parse(Buffer.from(base64UrlDecode(parts[1])).toString('utf8'));

    assert.equal(header.alg, 'RS256');
    assert.equal(header.kid, 'key-123');
    assert.equal(claims.iss, creds.clientEmail);
    assert.equal(claims.scope, 'https://www.googleapis.com/auth/content');
    assert.equal(claims.exp, 1700003600);

    const isVerified = await crypto.subtle.verify(
        'RSASSA-PKCS1-v1_5',
        publicKey,
        base64UrlDecode(parts[2]) as BufferSource,
        new TextEncoder().encode(`${parts[0]}.${parts[1]}`)
    );
    assert.equal(isVerified, true);
});

test('buildOAuthCacheKey isolates tokens by clientEmail and scope set regardless of scope order', async () => {
    const keyA1 = await buildOAuthCacheKey('sa-a@test.iam.gserviceaccount.com', [
        'https://www.googleapis.com/auth/webmasters.readonly',
        'https://www.googleapis.com/auth/content',
    ]);
    const keyA2 = await buildOAuthCacheKey('SA-A@test.iam.gserviceaccount.com', [
        'https://www.googleapis.com/auth/content',
        'https://www.googleapis.com/auth/webmasters.readonly',
    ]);
    const keyB = await buildOAuthCacheKey('sa-b@test.iam.gserviceaccount.com', [
        'https://www.googleapis.com/auth/content',
        'https://www.googleapis.com/auth/webmasters.readonly',
    ]);
    const keyScopeDiff = await buildOAuthCacheKey('sa-a@test.iam.gserviceaccount.com', [
        'https://www.googleapis.com/auth/content',
    ]);

    assert.equal(keyA1, keyA2);
    assert.notEqual(keyA1, keyB);
    assert.notEqual(keyA1, keyScopeDiff);
});

test('getGoogleAccessToken caches token per scope/identity and never leaks secrets on error', async () => {
    const { privateKeyPem } = await generateEphemeralRsaPair();
    const creds: GoogleServiceAccountCredentials = {
        clientEmail: 'sync@gringa-test.iam.gserviceaccount.com',
        privateKeyPem,
        tokenUri: 'https://oauth2.googleapis.com/token',
        source: 'split_env',
    };

    let currentNow = 1700000000;
    const cache = createInMemoryGoogleTokenCache(() => currentNow);
    let fetchCalls = 0;

    const mockFetch: typeof fetch = async () => {
        fetchCalls += 1;
        return new Response(
            JSON.stringify({
                access_token: `ya29.mock_token_${fetchCalls}`,
                expires_in: 3600,
                token_type: 'Bearer',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
    };

    const first = await getGoogleAccessToken({
        scopes: ['https://www.googleapis.com/auth/content'],
        credentials: creds,
        cache,
        fetchImpl: mockFetch,
        nowSeconds: currentNow,
    });
    assert.equal(first.cached, false);
    assert.equal(first.accessToken, 'ya29.mock_token_1');
    assert.equal(fetchCalls, 1);

    currentNow = 1700000100;
    const second = await getGoogleAccessToken({
        scopes: ['https://www.googleapis.com/auth/content'],
        credentials: creds,
        cache,
        fetchImpl: mockFetch,
        nowSeconds: currentNow,
    });
    assert.equal(second.cached, true);
    assert.equal(second.accessToken, 'ya29.mock_token_1');
    assert.equal(fetchCalls, 1);

    // Different scope MUST hit OAuth exchange cleanly without reusing the first token
    const third = await getGoogleAccessToken({
        scopes: ['https://www.googleapis.com/auth/analytics.readonly'],
        credentials: creds,
        cache,
        fetchImpl: mockFetch,
        nowSeconds: currentNow,
    });
    assert.equal(third.cached, false);
    assert.equal(third.accessToken, 'ya29.mock_token_2');
    assert.equal(fetchCalls, 2);

    const redacted = redactSensitiveText(
        `Bearer ya29.secret_abc ${privateKeyPem}`
    );
    assert.equal(redacted.includes('ya29.secret_abc'), false);
    assert.equal(redacted.includes('BEGIN PRIVATE KEY'), false);
});

test('getGoogleAuthConfigStatus masks identity and rejects malformed JSON without exposing raw key', () => {
    const valid = getGoogleAuthConfigStatus({
        GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify({
            client_email: 'merchant-bot@gringa.iam.gserviceaccount.com',
            private_key: '-----BEGIN PRIVATE KEY-----\nABC\n-----END PRIVATE KEY-----',
            project_id: 'gringa-prod',
        }),
    });
    assert.equal(valid.configured, true);
    assert.equal(valid.maskedClientEmail, 'mer***@gringa.iam.gserviceaccount.com');
    assert.equal(valid.projectId, 'gringa-prod');

    const invalid = getGoogleAuthConfigStatus({
        GOOGLE_SERVICE_ACCOUNT_JSON: '{invalid-json',
    });
    assert.equal(invalid.configured, false);
    assert.ok(invalid.error);

    const parsedSplit = parseGoogleServiceAccountFromEnv({
        GOOGLE_SA_CLIENT_EMAIL: 'split@gringa.iam.gserviceaccount.com',
        GOOGLE_SA_PRIVATE_KEY: '-----BEGIN PRIVATE KEY-----\\nXYZ\\n-----END PRIVATE KEY-----',
    });
    assert.ok(parsedSplit);
    assert.equal(parsedSplit.privateKeyPem.includes('\nXYZ\n'), true);
});
