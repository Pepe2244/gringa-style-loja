import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';

const integrationGate = process.argv.includes('--integration-gate');
const pg = integrationGate ? 'gringa-merchant-gate1-candidate' : 'gringa-merchant-rc-pg17-final';
const namePrefix = pg + '-';
const authName = namePrefix + 'auth';
const restName = namePrefix + 'postgrest';
const secret = randomBytes(48).toString('hex');
const containers = [];
const fixtureEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(PATH|PATHEXT|SystemRoot|SystemDrive|ComSpec|WINDIR|TEMP|TMP|OS|USERPROFILE|APPDATA|LOCALAPPDATA)$/i.test(key)));
function docker(args) {
    try {
        return execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 25_000 }).trim();
    } catch (error) {
        const detail = (error.stderr?.split('\n')[0] || 'falha sem detalhe').replaceAll(secret, '<SYNTHETIC-SECRET>');
        throw new Error('Docker ' + args[0] + ': ' + detail);
    }
}
function requireIsolation() {
    if (docker(['inspect', '-f', '{{.HostConfig.NetworkMode}}', pg]) !== 'none') {
        throw new Error('O PostgreSQL da RC deve existir e estar sem rede.');
    }
    docker(['exec', pg, 'curl', '--version']);
}
function start(name, env, image) {
    docker(['run', '--pull', 'never', '--detach', '--rm', '--name', name, '--network', 'container:' + pg,
        ...Object.entries(env).flatMap(([key, value]) => ['--env', key + '=' + value]), image]);
    containers.push(name);
}
function jwt(role) {
    const head = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({
        role, iss: 'supabase', aud: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600,
    })).toString('base64url');
    return head + '.' + payload + '.' + createHmac('sha256', secret).update(head + '.' + payload).digest('base64url');
}
const tunnel = createServer(async (req, res) => {
    try {
        const url = new URL(req.url, 'http://127.0.0.1');
        const match = /^\/(rest|auth)\/v1(\/.*)?$/.exec(url.pathname);
        if (!match) { res.writeHead(404).end(); return; }
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = Buffer.concat(chunks);
        const target = 'http://127.0.0.1:' + (match[1] === 'rest' ? '3000' : '9999') + (match[2] ?? '/') + url.search;
        const allowed = new Set(['apikey', 'authorization', 'content-type', 'accept', 'prefer', 'range',
            'range-unit', 'content-profile', 'accept-profile', 'x-client-info']);
        const headers = Object.entries(req.headers).flatMap(([key, value]) =>
            allowed.has(key) && typeof value === 'string' ? ['-H', key + ': ' + value] : []);
        const child = spawn('docker', ['exec', '-i', pg, 'curl', '--silent', '--show-error', '--include',
            '--max-time', '12', '-X', req.method, ...headers, ...(body.length ? ['--data-binary', '@-'] : []), target],
        { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
        child.stdin.on('error', () => {});
        child.stdin.end(body);
        const output = [];
        child.stdout.on('data', (chunk) => output.push(chunk));
        child.on('error', () => res.writeHead(502).end());
        child.on('close', (status) => {
            if (res.headersSent || res.writableEnded) return;
            if (status !== 0) { res.writeHead(502).end(); return; }
            const bytes = Buffer.concat(output);
            const split = bytes.indexOf('\r\n\r\n');
            if (split < 0) { res.writeHead(502).end(); return; }
            const [statusLine, ...rest] = bytes.subarray(0, split).toString('utf8').split('\r\n');
            for (const line of rest) {
                const colon = line.indexOf(':');
                const name = line.slice(0, colon).toLowerCase();
                if (colon >= 0 && !['content-length', 'transfer-encoding', 'connection'].includes(name)) {
                    res.setHeader(name, line.slice(colon + 1).trim());
                }
            }
            res.writeHead(Number(statusLine.split(' ')[1]) || 502).end(bytes.subarray(split + 4));
        });
    } catch {
        res.writeHead(502).end();
    }
});
try {
    requireIsolation();
    await new Promise((resolve) => tunnel.listen(0, '127.0.0.1', resolve));
    const apiUrl = 'http://127.0.0.1:' + tunnel.address().port;
    start(authName, {
        GOTRUE_API_HOST: '127.0.0.1', GOTRUE_API_PORT: '9999',
        GOTRUE_DB_DRIVER: 'postgres', GOTRUE_DB_DATABASE_URL: 'postgresql://supabase_auth_admin@127.0.0.1:5432/postgres?sslmode=disable',
        GOTRUE_DB_NAMESPACE: 'auth', GOTRUE_SITE_URL: apiUrl, API_EXTERNAL_URL: apiUrl,
        GOTRUE_JWT_SECRET: secret, GOTRUE_JWT_ADMIN_ROLES: 'service_role', GOTRUE_JWT_AUD: 'authenticated',
        GOTRUE_JWT_DEFAULT_GROUP_NAME: 'authenticated', GOTRUE_MAILER_AUTOCONFIRM: 'true', GOTRUE_LOG_LEVEL: 'error',
    }, 'public.ecr.aws/supabase/gotrue:v2.199.0');
    start(restName, {
        PGRST_DB_URI: 'postgresql://authenticator@127.0.0.1:5432/postgres?sslmode=disable',
        PGRST_DB_SCHEMAS: 'public', PGRST_DB_ANON_ROLE: 'anon', PGRST_JWT_SECRET: secret,
        PGRST_SERVER_HOST: '127.0.0.1', PGRST_SERVER_PORT: '3000',
    }, 'public.ecr.aws/supabase/postgrest:v16.6');
    let ready = false;
    for (let i = 0; i < 40; i++) {
        try {
            const [auth, rest] = await Promise.all([fetch(apiUrl + '/auth/v1/health'), fetch(apiUrl + '/rest/v1/')]);
            if (auth.ok && rest.ok) { ready = true; break; }
        } catch {}
        await delay(500);
    }
    if (!ready) {
        for (const container of containers) {
            const info = spawnSync('docker', ['inspect', '-f', '{{.State.Status}} {{.State.ExitCode}}', container], { encoding: 'utf8' });
            console.error(container + ' ' + (info.stdout?.trim() || 'encerrado'));
        }
        throw new Error('GoTrue ou PostgREST não ficaram prontos no PostgreSQL sem rede.');
    }
    const env = {
        ...fixtureEnv, MERCHANT_RC_ISOLATED_QA: '1', MERCHANT_RC_PG_CONTAINER: pg,
        HOMOLOG_SUPABASE_URL: apiUrl, HOMOLOG_SUPABASE_ANON_KEY: jwt('anon'), HOMOLOG_SUPABASE_SERVICE_ROLE_KEY: jwt('service_role'),
    };
    const standalone = process.argv.includes('--standalone');
    if (!standalone) {
        Object.assign(env, {
            MERCHANT_BETA_PG_CONTAINER: integrationGate ? 'gringa-merchant-gate1-legacy' : 'gringa-merchant-rc-pg17',
            MERCHANT_RC_CONVERSION_PG: '1',
            MERCHANT_RC_CONVERSION_PG_CONTAINER: integrationGate ? pg : 'gringa-merchant-rc-pg',
        });
    }
    const files = standalone ? ['tests/security-hotfix-1-0-db-integration.test.mts'] : ['tests/*.test.mts'];
    const child = spawn(process.execPath, ['--test', '--test-reporter=tap', ...files], { env, stdio: 'inherit' });
    const exitCode = await new Promise((resolve) => {
        child.on('error', () => resolve(1));
        child.on('exit', resolve);
    });
    process.exitCode = exitCode ?? 1;
} catch (error) {
    console.error(error.message.split('\n')[0]);
    process.exitCode = 1;
} finally {
    tunnel.close();
    for (const container of containers.reverse()) spawnSync('docker', ['stop', container], { stdio: 'ignore' });
}
