import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

const root = process.cwd();
const previousStage = process.argv[2];
const target = previousStage ? realpathSync(previousStage) : mkdtempSync(join(tmpdir(), 'merchant-rc-build-'));
if (previousStage && (dirname(target).toLowerCase() !== realpathSync(tmpdir()).toLowerCase() ||
    !/^merchant-rc-build-[a-z0-9]+$/i.test(basename(target)) || !existsSync(join(target, 'qa-network.cjs')))) {
    throw new Error('O diretório de reexecução precisa ser uma pasta temporária criada por este verificador.');
}
const names = [...new Set(execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8' }).split('\0').filter(Boolean))];
for (const name of names) {
    if (/^(?:\.env(?!\.example$)|\.dev\.vars|\.aws[\\/]|\.agents[\\/]|\.codex[\\/]|build[\\/]|reports[\\/])/.test(name)) continue;
    const source = join(root, name);
    if (!existsSync(source) || !statSync(source).isFile()) continue;
    const destination = join(target, name);
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, readFileSync(source));
}
console.log('QA_STAGE=' + target);
// Keep native dependency paths inside the isolated project for the OpenNext tracer.
if (!previousStage && process.platform === 'win32') {
    const copy = spawnSync('robocopy.exe', [join(root, 'node_modules'), join(target, 'node_modules'),
        '/E', '/MT:24', '/R:0', '/W:0', '/NJS', '/NJH', '/NFL', '/NDL', '/NP', '/XJ', '/XD', '.cache'], { stdio: 'inherit' });
    if (copy.error || copy.status === null || copy.status >= 8) throw new Error('Falha ao copiar dependências isoladas.');
} else if (!previousStage) {
    cpSync(join(root, 'node_modules'), join(target, 'node_modules'), {
        recursive: true, filter: (file) => !/(?:^|[\\/])\.cache$/.test(file),
    });
}

const guard = join(target, 'qa-network.cjs');
writeFileSync(guard, `
const allowed = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const originalFetch = globalThis.fetch;
globalThis.fetch = function(input, options) {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (url.origin === 'http://127.0.0.1:1') {
        return Promise.resolve(new Response('[]', { headers: { 'content-type': 'application/json' } }));
    }
    if (!allowed.has(url.hostname)) return Promise.reject(new Error('QA blocked non-local network request'));
    return originalFetch(input, options);
};
`);
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(PATH|PATHEXT|SystemRoot|SystemDrive|ComSpec|WINDIR|TEMP|TMP|NUMBER_OF_PROCESSORS|OS|PROCESSOR_ARCHITECTURE|USERPROFILE|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA)$/i.test(key)));
Object.assign(env, {
    NEXT_TELEMETRY_DISABLED: '1',
    WRANGLER_SEND_METRICS: 'false',
    NODE_OPTIONS: '--require "' + guard.replaceAll('\\', '/') + '"',
    NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:1',
    NEXT_PUBLIC_SUPABASE_ANON_KEY: 'qa-anon-placeholder',
    NEXT_PUBLIC_PIX_KEY: 'qa-pix-placeholder',
    NEXT_PUBLIC_SITE_URL: 'https://example.invalid',
});
const options = { cwd: target, env, stdio: 'inherit' };
const command = process.platform === 'win32'
    ? spawn('cmd.exe', ['/d', '/s', '/c', 'npm.cmd run build'], options)
    : spawn('npm', ['run', 'build'], options);
command.on('error', (error) => { console.error(error.message); process.exitCode = 1; });
command.on('exit', (code) => { process.exitCode = code ?? 1; });
