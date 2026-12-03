import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { ADMIN_SESSION_COOKIE, createAdminSessionToken } from '../lib/admin-session-core.ts';

const stage = resolve(process.argv[2] ?? '');
const enabledFixture = process.argv.includes('--rc-enabled');
const app = join(stage, 'node_modules', 'next', 'dist', 'bin', 'next');
if (!existsSync(join(stage, '.next', 'BUILD_ID')) || !existsSync(join(stage, 'qa-network.cjs'))) throw new Error('Passe o caminho QA_STAGE de um build isolado.');
const socket = createServer();
await new Promise((resolvePort) => socket.listen(0, '127.0.0.1', resolvePort));
const port = socket.address().port;
await new Promise((resolveClose) => socket.close(resolveClose));
const origin = 'http://127.0.0.1:' + port;
const smokeGuard = join(stage, 'qa-smoke-network.cjs');
writeFileSync(smokeGuard, `
require('./qa-network.cjs');
const guarded = globalThis.fetch;
globalThis.fetch = function(input, options) {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (url.origin === 'http://127.0.0.1:1' && url.pathname === '/rest/v1/produtos'
        && url.searchParams.get('slug') === 'eq.qa-produto-fixture') {
        const product = { id: 991001, nome: 'Produto de teste isolado', slug: 'qa-produto-fixture', preco: 100,
            em_estoque: true, descricao: 'Fixture local', imagens: [], media_urls: [], categoria_id: null,
            created_at: '2026-01-01T00:00:00Z' };
        const headers = new Headers(options?.headers ?? input.headers);
        const single = headers.get('accept')?.includes('vnd.pgrst.object');
        return Promise.resolve(new Response(JSON.stringify(single ? product : [product]), {
            headers: { 'content-type': 'application/json' },
        }));
    }
    return guarded(input, options);
};
`);
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(PATH|PATHEXT|SystemRoot|SystemDrive|ComSpec|WINDIR|TEMP|TMP|OS|USERPROFILE|APPDATA|LOCALAPPDATA)$/i.test(key)));
Object.assign(env, {
    NEXT_TELEMETRY_DISABLED: '1',
    NODE_OPTIONS: '--require "' + smokeGuard.replaceAll('\\', '/') + '"',
    NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:1',
    NEXT_PUBLIC_SUPABASE_ANON_KEY: 'qa-anon-placeholder',
    SUPABASE_SERVICE_ROLE_KEY: 'qa-supabase-service-fixture',
    NEXT_PUBLIC_SITE_URL: 'https://example.invalid',
    NEXT_PUBLIC_PIX_KEY: 'qa-pix-placeholder',
    ADMIN_PASSWORD: 'qa-smoke-admin-fixture',
    MERCHANT_3_BETA_ENABLED: 'true',
    ...(enabledFixture ? { MERCHANT_3_RC_ENABLED: 'true', MERCHANT_3_RC_MERCHANT_REPORTS_ENABLED: 'true' } : {}),
});
const child = spawn(process.execPath, [app, 'start', '-H', '127.0.0.1', '-p', String(port)], {
    cwd: stage, env, stdio: ['ignore', 'inherit', 'inherit'],
});
try {
    let ready = false;
    for (let attempt = 0; attempt < 40 && child.exitCode === null; attempt++) {
        try { ready = (await fetch(origin, { signal: AbortSignal.timeout(2000) })).ok; } catch {}
        if (ready) break;
        await delay(250);
    }
    assert.equal(ready, true, 'Servidor Next isolado indisponível');
    const paths = ['/', '/loja', '/rifa', '/acompanhar-rifa', '/gs-servicos-industriais', '/carrinho', '/admin', '/sitemap.xml', '/api/google-feed'];
    for (const path of paths) {
        const response = await fetch(origin + path, { signal: AbortSignal.timeout(15_000) });
        assert.equal(response.status, 200, path);
        if (path === '/api/google-feed') assert.match(await response.text(), /<rss/);
        else if (path === '/sitemap.xml') assert.match(await response.text(), /<urlset/);
        else await response.body?.cancel();
        console.log(path + ' HTTP ' + response.status);
    }
    const product = await fetch(origin + '/produto/qa-produto-fixture');
    assert.equal(product.status, 200);
    const productHtml = await product.text();
    assert.match(productHtml, /Produto de teste isolado/);
    assert.match(productHtml, /application\/ld\+json/);
    assert.match(productHtml, /"@type":"Product"/);
    console.log('/produto/qa-produto-fixture HTTP 200 · Schema.org Product encontrado');
    const missing = await fetch(origin + '/produto/qa-produto-inexistente');
    assert.equal(missing.status, 404);
    await missing.body?.cancel();
    console.log('/produto/qa-produto-inexistente HTTP 404');
    const route = '/api/admin/merchant-intelligence/rc';
    const blocked = await fetch(origin + route + '?view=status');
    assert.equal(blocked.status, 401);
    const cookie = ADMIN_SESSION_COOKIE + '=' + await createAdminSessionToken(env);
    const status = await fetch(origin + route + '?view=status', { headers: { cookie } });
    assert.equal(status.status, 200);
    const rcStatus = (await status.json()).data;
    if (enabledFixture) {
        assert.equal(rcStatus.enabled, true);
        assert.equal(rcStatus.flags.cron, false);
        assert.equal(rcStatus.flags.publicLogistics, false);
        const reports = rcStatus.integrations.find((item) => item.source === 'merchant_reports');
        assert.equal(reports.enabled, true);
        assert.equal(reports.configured, false);
        const dryRun = await fetch(origin + route, {
            method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'collect', source: 'merchant_reports', dataset: 'daily',
                startDate: '2026-11-01', endDate: '2026-11-02', dryRun: true }),
        });
        assert.equal(dryRun.status, 200);
        const outcome = (await dryRun.json()).data;
        assert.equal(outcome.state, 'unconfigured');
        assert.equal(outcome.calls, 0);
        console.log('API administrativa · RC ativa · fonte sem configuração · coleta simulada sem chamadas');
    } else {
        assert.deepEqual(rcStatus, { enabled: false });
        console.log('API administrativa · 401 sem sessão · RC desligada com sessão');
    }
    const invalidOrigin = await fetch(origin + route, { method: 'POST', headers: { cookie, origin: 'https://example.invalid' } });
    assert.equal(invalidOrigin.status, 403);
    const cron = await fetch(origin + '/api/cron/merchant-rc', { method: 'POST' });
    assert.equal(cron.status, 503);
    console.log('POST administrativo · 403 origem divergente · Cron 503 desativado');
} finally {
    child.kill();
}
