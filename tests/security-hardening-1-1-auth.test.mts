import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isValidAdminPassword } from '../lib/admin-password.ts';
import {
  ADMIN_SESSION_COOKIE,
  ADMIN_SESSION_MAX_AGE,
  createAdminSessionToken,
  getAdminSigningMaterial,
  verifyAdminSessionToken,
} from '../lib/admin-session-core.ts';
import {
  checkAdminLoginRateLimit,
  clearLocalAdminLoginAttempts,
  extractClientIP,
  resetAllLocalAdminLoginAttempts,
} from '../lib/admin-rate-limit.ts';

const ROOT = process.cwd();

function readProjectFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

test('Hardening 1.1 Auth: falha segura quando ADMIN_PASSWORD esta ausente ou vazia', async () => {
  for (const env of [{}, { ADMIN_PASSWORD: '' }, { ADMIN_PASSWORD: '   ' }, { ADMIN_SESSION_SECRET: 'only-secret' }]) {
    assert.equal(getAdminSigningMaterial(env), null);
    assert.equal(isValidAdminPassword('qualquer', env), false);
    assert.equal(isValidAdminPassword('', env), false);
    await assert.rejects(() => createAdminSessionToken(env), /ADMIN_PASSWORD não configurada/);
    assert.equal(await verifyAdminSessionToken('abc.def', env), false);
  }
});

test('Hardening 1.1 Auth: comparacao de senha valida formato, tamanho e igualdade em tempo constante', () => {
  const env = { ADMIN_PASSWORD: 'S3nh@Forte!2026' };

  assert.equal(isValidAdminPassword('S3nh@Forte!2026', env), true);
  assert.equal(isValidAdminPassword('  S3nh@Forte!2026  ', env), true);
  assert.equal(isValidAdminPassword('errada', env), false);
  assert.equal(isValidAdminPassword('', env), false);
  assert.equal(isValidAdminPassword('   ', env), false);
  assert.equal(isValidAdminPassword(null, env), false);
  assert.equal(isValidAdminPassword(123456, env), false);
  assert.equal(isValidAdminPassword('x'.repeat(1025), env), false);
});

test('Hardening 1.1 Auth: sessao HMAC v2 valida assinatura, expiracao e invalida apos rotacao de ADMIN_PASSWORD ou ADMIN_SESSION_SECRET', async () => {
  const now = 1_800_000_000_000;
  const envV1 = {
    ADMIN_PASSWORD: 'OldAdminPassword#1',
    ADMIN_SESSION_SECRET: 'SessionSecret#1',
  };

  const token = await createAdminSessionToken(envV1, now);
  assert.equal(await verifyAdminSessionToken(token, envV1, now + 1000), true);

  // Expirada
  assert.equal(
    await verifyAdminSessionToken(token, envV1, now + ADMIN_SESSION_MAX_AGE * 1000 + 1),
    false
  );

  // Adulterada
  const [payload, sig] = token.split('.');
  assert.equal(await verifyAdminSessionToken(`${payload}.tampered_${sig.slice(9)}`, envV1, now + 1000), false);
  assert.equal(await verifyAdminSessionToken(undefined, envV1, now), false);

  // Rotacao de ADMIN_PASSWORD invalida sessoes existentes mesmo mantendo ADMIN_SESSION_SECRET
  const envRotatedPassword = {
    ADMIN_PASSWORD: 'NewAdminPassword#2',
    ADMIN_SESSION_SECRET: 'SessionSecret#1',
  };
  assert.equal(await verifyAdminSessionToken(token, envRotatedPassword, now + 1000), false);

  // Rotacao de ADMIN_SESSION_SECRET invalida sessoes existentes mesmo mantendo ADMIN_PASSWORD
  const envRotatedSecret = {
    ADMIN_PASSWORD: 'OldAdminPassword#1',
    ADMIN_SESSION_SECRET: 'SessionSecret#2',
  };
  assert.equal(await verifyAdminSessionToken(token, envRotatedSecret, now + 1000), false);

  // Sem ADMIN_SESSION_SECRET tambem funciona e invalida na rotacao de ADMIN_PASSWORD
  const envPwdOnly = { ADMIN_PASSWORD: 'OnlyPassword#1' };
  const pwdOnlyToken = await createAdminSessionToken(envPwdOnly, now);
  assert.equal(await verifyAdminSessionToken(pwdOnlyToken, envPwdOnly, now + 1000), true);
  assert.equal(
    await verifyAdminSessionToken(pwdOnlyToken, { ADMIN_PASSWORD: 'OnlyPassword#2' }, now + 1000),
    false
  );
});

test('Hardening 1.1 Auth: rate limiting de login e extracao segura de IP bloqueiam forca bruta', async () => {
  resetAllLocalAdminLoginAttempts();
  const baseNow = 1_800_000_000_000;
  const ip = '203.0.113.42';

  for (let i = 0; i < 5; i++) {
    const res = await checkAdminLoginRateLimit(ip, {}, baseNow + i * 1000);
    assert.equal(res.allowed, true);
  }

  const blocked = await checkAdminLoginRateLimit(ip, {}, baseNow + 6000);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSeconds > 0);

  clearLocalAdminLoginAttempts(ip);
  const afterClear = await checkAdminLoginRateLimit(ip, {}, baseNow + 7000);
  assert.equal(afterClear.allowed, true);

  // Extracao de IP prioriza cf-connecting-ip > x-real-ip > ultimo hop de x-forwarded-for
  assert.equal(
    extractClientIP((h) => ({ 'cf-connecting-ip': '198.51.100.1', 'x-forwarded-for': '1.2.3.4, 5.6.7.8' }[h] ?? null)),
    '198.51.100.1'
  );
  assert.equal(
    extractClientIP((h) => ({ 'x-forwarded-for': '1.2.3.4, 198.51.100.9' }[h] ?? null)),
    '198.51.100.9'
  );
});

test('Hardening 1.1 Infra & Auth: arquivos de auth, wrangler.jsonc, build.cjs e placeholders estao seguros', () => {
  const wrangler = readProjectFile('wrangler.jsonc');
  assert.doesNotMatch(wrangler, /"ADMIN_PASSWORD"\s*:/);
  assert.doesNotMatch(wrangler, /"ADMIN_SESSION_SECRET"\s*:/);
  assert.doesNotMatch(wrangler, /"SUPABASE_SERVICE_ROLE_KEY"\s*:/);
  assert.doesNotMatch(wrangler, /"R2_ACCESS_KEY_ID"\s*:/);
  assert.doesNotMatch(wrangler, /"R2_SECRET_ACCESS_KEY"\s*:/);
  assert.doesNotMatch(wrangler, /"SUPERFRETE_TOKEN"\s*:/);
  assert.match(wrangler, /"keep_vars"\s*:\s*true/);
  assert.match(wrangler, /"binding"\s*:\s*"ASSETS"/);
  assert.match(wrangler, /"binding"\s*:\s*"IMAGES"/);
  assert.match(wrangler, /"binding"\s*:\s*"WORKER_SELF_REFERENCE"/);
  assert.match(wrangler, /"binding"\s*:\s*"NEXT_INC_CACHE_R2_BUCKET"/);

  const gitignore = readProjectFile('.gitignore');
  assert.match(gitignore, /^\.dev\.vars$/m);
  assert.match(gitignore, /^!\.dev\.vars\.example$/m);
  assert.match(gitignore, /^\.env\*$/m);
  assert.match(gitignore, /^!\.env\.example$/m);

  const buildScript = readProjectFile('scripts/build.cjs');
  assert.match(buildScript, /startsWith\(["']NEXT_PUBLIC_["']\)/);

  for (const exampleFile of ['.env.example', '.dev.vars.example']) {
    const content = readProjectFile(exampleFile);
    assert.doesNotMatch(content, /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/);
    assert.match(content, /ADMIN_PASSWORD=/);
    assert.match(content, /SUPABASE_SERVICE_ROLE_KEY=/);
    assert.match(content, /R2_ACCESS_KEY_ID=/);
    assert.match(content, /R2_SECRET_ACCESS_KEY=/);
    assert.match(content, /SUPERFRETE_TOKEN=/);
  }

  const loginRoute = readProjectFile('app/api/admin/login/route.ts');
  assert.match(loginRoute, /checkAdminLoginRateLimit/);
  assert.match(loginRoute, /Cache-Control.*no-store/);

  const middleware = readProjectFile('middleware.ts');
  assert.match(middleware, /ADMIN_SESSION_COOKIE/);
  assert.match(middleware, /verifyAdminSessionToken.*from '@\/lib\/admin-session-core'/);
  assert.match(middleware, /'\/api\/indexnow'/);

  const adminAuth = readProjectFile('lib/admin-auth.ts');
  assert.match(adminAuth, /httpOnly:\s*true/);
  assert.match(adminAuth, /sameSite:\s*'strict'/);
  assert.match(adminAuth, /secure:\s*process\.env\.NODE_ENV === 'production'/);
  assert.equal(ADMIN_SESSION_COOKIE, 'admin_session');

  const paymentAccess = readProjectFile('lib/payment-access.ts');
  assert.match(paymentAccess, /PAYMENT_ACCESS_SECRET \|\| process\.env\.SUPABASE_SERVICE_ROLE_KEY/);

  const supabaseAdmin = readProjectFile('lib/supabase-admin.ts');
  assert.match(supabaseAdmin, /NEXT_PUBLIC_SUPABASE_URL\?\.trim\(\)/);
  assert.match(supabaseAdmin, /SUPABASE_SERVICE_ROLE_KEY\?\.trim\(\)/);
});
