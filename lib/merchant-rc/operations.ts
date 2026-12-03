import 'server-only';

import { recalculateMerchantIntelligence, runManualRetentionMaintenance } from '@/lib/merchant-intelligence/service';
import { enqueueAndRunMerchantReadOnlySync } from '@/lib/merchant-sync-runner';
import { createSupabaseAdminClient } from '@/lib/supabase-admin';
import { parseReportRequest, runMetricCollection } from './collection-service';
import { processConversionOutbox } from './conversions/service';
import { resolveMerchantRcFlags } from './flags';

export const OPERATIONS = ['collect', 'official_sync', 'recalculate', 'conversions', 'retention', 'beta_retention', 'alerts'] as const;
type Task = typeof OPERATIONS[number];

export interface OperationInput {
    task: Task;
    dryRun: boolean;
    report: ReturnType<typeof parseReportRequest>;
    metricDays: number;
    jobDays: number;
}

export function parseOperation(raw: unknown): OperationInput | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const payload = raw as Record<string, unknown>;
    const task = payload.task as Task;
    if (!OPERATIONS.includes(task)) return null;
    const recentDays = payload.recentDays;
    const reportsThrough = Date.now() - 3 * 86_400_000;
    const recentRange = typeof recentDays === 'number' && Number.isInteger(recentDays) && recentDays >= 1 && recentDays <= 28 &&
        payload.startDate === undefined && payload.endDate === undefined ? {
            startDate: new Date(reportsThrough - (recentDays - 1) * 86_400_000).toISOString().slice(0, 10),
            endDate: new Date(reportsThrough).toISOString().slice(0, 10),
        } : {};
    const report = task === 'collect' ? parseReportRequest({ ...payload, ...recentRange }) : null;
    if (task === 'collect' && !report) return null;
    const metricDays = payload.metricDays ?? 400;
    const jobDays = payload.jobDays ?? 90;
    if (typeof metricDays !== 'number' || !Number.isInteger(metricDays) || metricDays < 180 || metricDays > 3650 ||
        typeof jobDays !== 'number' || !Number.isInteger(jobDays) || jobDays < 30 || jobDays > 3650) return null;
    return { task, dryRun: payload.dryRun !== false, report, metricDays, jobDays };
}

export async function executeOperation(
    client: ReturnType<typeof createSupabaseAdminClient>, input: OperationInput, trigger: 'admin_manual' | 'cron',
    scheduledAt?: string,
) {
    const flags = resolveMerchantRcFlags();
    if (!flags.automation || (trigger === 'cron' && !flags.cron)) return { state: 'disabled' };
    const actor = trigger === 'cron' ? 'cron_scheduler' : 'admin_session';
    switch (input.task) {
        case 'collect':
            if (input.report) return runMetricCollection(client, input.report, input.dryRun);
            throw new Error('missing_report');
        case 'official_sync':
            if (input.dryRun) return { state: 'planned', task: input.task };
            return enqueueAndRunMerchantReadOnlySync(client, {
                actor, trigger,
                bucketKey: trigger === 'cron' ? 'rc-' + (scheduledAt ?? new Date().toISOString()).slice(0, 13) : undefined,
            });
        case 'recalculate':
            if (input.dryRun) return { state: 'planned', task: input.task };
            return recalculateMerchantIntelligence(client, actor);
        case 'conversions':
            return processConversionOutbox({ dryRun: input.dryRun }, client);
        case 'beta_retention':
            return runManualRetentionMaintenance(client, actor, { dryRun: input.dryRun });
        case 'retention': {
            const { data, error } = await client.rpc('run_merchant_rc_retention', {
                p_dry_run: input.dryRun, p_metric_days: input.metricDays, p_job_days: input.jobDays,
            });
            if (error) throw new Error('rc_retention_failed');
            return data;
        }
        case 'alerts': {
            const { data, error } = await client.rpc('evaluate_merchant_rc_alerts', { p_dry_run: input.dryRun });
            if (error) throw new Error('rc_alert_evaluation_failed');
            return data;
        }
    }
}
