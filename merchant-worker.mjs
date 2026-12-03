import handler from './.open-next/worker.js';
import { dispatchMerchantCron } from './lib/merchant-rc/schedule.ts';

export * from './.open-next/worker.js';

const merchantWorker = {
    fetch: handler.fetch,
    async scheduled(event, env, ctx) {
        await dispatchMerchantCron(event, env, (request) => handler.fetch(request, env, ctx));
    },
};

export default merchantWorker;
