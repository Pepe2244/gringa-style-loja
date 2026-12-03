import { resolveMerchant3BetaFlags } from '../merchant-intelligence/flags.ts';
import { resolveMerchantRcFlags } from './flags.ts';

export const MERCHANT_RC_CRON_EXPRESSION = '0 * * * *';
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

type Env = Record<string, string | undefined>;
type CollectionSource = 'merchant_reports' | 'search_console' | 'ga4';
type MaintenanceTask = 'official_sync' | 'recalculate' | 'conversions' | 'retention' | 'alerts';

interface ScheduledCollection {
    task: 'collect';
    source: CollectionSource;
    dataset: string;
    lag: number;
    days: number;
}

const COLLECTIONS: Partial<Record<number, ScheduledCollection>> = {
    13: { task: 'collect', source: 'search_console', dataset: 'daily', lag: 4, days: 7 },
    14: { task: 'collect', source: 'search_console', dataset: 'pages', lag: 4, days: 7 },
    15: { task: 'collect', source: 'merchant_reports', dataset: 'daily', lag: 7, days: 7 },
    16: { task: 'collect', source: 'merchant_reports', dataset: 'product', lag: 7, days: 7 },
    17: { task: 'collect', source: 'ga4', dataset: 'daily', lag: 3, days: 7 },
    18: { task: 'collect', source: 'ga4', dataset: 'events', lag: 3, days: 7 },
    19: { task: 'collect', source: 'ga4', dataset: 'items', lag: 3, days: 7 },
};

function enabledCollection(source: CollectionSource, env: Env): boolean {
    const flags = resolveMerchantRcFlags(env);
    if (source === 'search_console') return flags.searchConsole;
    return source === 'merchant_reports' ? flags.merchantReports : flags.ga4Data;
}

export function merchantCronSecret(env: Env): string | null {
    const secret = env.MERCHANT_3_RC_CRON_SECRET?.trim() ?? '';
    return /^[^\s]{32,256}$/.test(secret) ? secret : null;
}

export function canRunMerchantCron(env: Env) {
    return resolveMerchantRcFlags(env).cron && resolveMerchant3BetaFlags(env).intelligenceEnabled;
}

export function resolveMerchantCronOperation(scheduledTime: number, env: Env) {
    if (!Number.isSafeInteger(scheduledTime) || scheduledTime < 0 || scheduledTime > 8_640_000_000_000_000 ||
        scheduledTime % HOUR_MS !== 0 || !canRunMerchantCron(env)) return null;
    const scheduled = new Date(scheduledTime);
    const hour = scheduled.getUTCHours();
    const dryRun = env.MERCHANT_3_RC_CRON_DRY_RUN !== 'false';
    const collection = COLLECTIONS[hour];
    if (collection) {
        if (!enabledCollection(collection.source, env)) return null;
        const end = scheduledTime - collection.lag * DAY_MS;
        const start = end - (collection.days - 1) * DAY_MS;
        return {
            task: collection.task, source: collection.source, dataset: collection.dataset, dryRun,
            startDate: new Date(start).toISOString().slice(0, 10), endDate: new Date(end).toISOString().slice(0, 10),
        };
    }

    let task: MaintenanceTask | undefined;
    if (hour === 8) task = 'official_sync';
    if (hour === 20) task = 'recalculate';
    if (hour === 21) task = 'alerts';
    if (hour === 22 && scheduled.getUTCDay() === 0) task = 'retention';
    if (!task && resolveMerchantRcFlags(env).purchaseSend) task = 'conversions';
    return task ? { task, dryRun } : null;
}

export async function dispatchMerchantCron(
    event: { cron: string; scheduledTime: number },
    env: Env,
    handle: (request: Request) => Promise<Response> | Response,
) {
    if (event.cron !== MERCHANT_RC_CRON_EXPRESSION || !resolveMerchantCronOperation(event.scheduledTime, env)) return;
    const secret = merchantCronSecret(env);
    if (!secret) throw new Error('merchant_rc_schedule_secret_unavailable');
    const response = await handle(new Request('https://merchant-rc.internal/api/cron/merchant-rc', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + secret, 'Content-Type': 'application/json' },
        body: JSON.stringify({ scheduledAt: event.scheduledTime }),
    }));
    await response.body?.cancel();
    if (!response.ok) throw new Error('merchant_rc_scheduled_dispatch_failed_' + response.status);
}
