import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { MERCHANT_RC_CRON_EXPRESSION } from '../lib/merchant-rc/schedule.ts';

const fixture = `
let last = null;
export class DOQueueHandler {}
export default {
    fetch(request) {
        const url = new URL(request.url);
        if (url.pathname !== '/api/cron/merchant-rc') {
            return Response.json({ handler: 'opennext-fixture', last });
        }
        if (request.method !== 'POST' || !request.headers.get('authorization')?.startsWith('Bearer ')) {
            return new Response(null, { status: 401 });
        }
        return request.json().then(body => {
            last = { scheduledAt: body.scheduledAt, pathname: url.pathname };
            return Response.json({ success: true });
        });
    }
};
`;
const result = await build({
    entryPoints: ['merchant-worker.mjs'],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    write: false,
    metafile: true,
    plugins: [{
        name: 'opennext-handler-fixture',
        setup(plugin) {
            plugin.onResolve({ filter: /^\.\/\.open-next\/worker\.js$/ }, () => ({ path: 'opennext', namespace: 'qa' }));
            plugin.onLoad({ filter: /.*/, namespace: 'qa' }, () => ({ contents: fixture, loader: 'js' }));
        },
    }],
});
assert.ok(Object.values(result.metafile.outputs)[0].exports.includes('DOQueueHandler'));
const worker = new Miniflare({ ...convertV4MiniflareOptions({
    cf: false, telemetry: { enabled: false },
    workers: [{
        name: 'merchant-rc-fixture', modules: true, script: result.outputFiles[0].text,
        compatibilityDate: '2026-10-12',
        bindings: {
            MERCHANT_3_BETA_ENABLED: 'true', MERCHANT_3_STABLE_ENABLED: 'true',
            MERCHANT_3_RC_AUTOMATION_ENABLED: 'true', MERCHANT_3_RC_CRON_ENABLED: 'true',
            MERCHANT_3_RC_CRON_SECRET: 'synthetic-local-schedule-secret-qa',
        },
        outboundService: () => new Response(null, { status: 502 }),
    }],
}), enableDevRegistry: false });
try {
    const local = await worker.getWorker();
    const start = await worker.dispatchFetch('https://example.invalid/');
    assert.deepEqual(await start.json(), { handler: 'opennext-fixture', last: null });
    const time = new Date('2026-12-03T20:00:00Z');
    await local.scheduled({ scheduledTime: time, cron: '* * * * *' });
    const ignored = await worker.dispatchFetch('https://example.invalid/');
    assert.equal((await ignored.json()).last, null);
    const receipt = await local.scheduled({ scheduledTime: time, cron: MERCHANT_RC_CRON_EXPRESSION });
    assert.equal(receipt.outcome, 'ok');
    const dispatched = await worker.dispatchFetch('https://example.invalid/');
    assert.deepEqual((await dispatched.json()).last, { scheduledAt: +time, pathname: '/api/cron/merchant-rc' });
    console.log('workerd local · adaptador scheduled executado · fetch e export nomeado preservados · handler OpenNext simulado');
} finally {
    await worker.dispose();
}
