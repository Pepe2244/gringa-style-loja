import type { SupabaseClient } from '@supabase/supabase-js';

const FAILED_STATES = new Set([
    'failed', 'partial', 'budget_exhausted', 'stale_lease', 'busy', 'unconfigured', 'no_access', 'unsupported',
    'failure', 'unknown', 'dead_letter', 'transport_uncertain',
]);

function completed(result: unknown): boolean {
    if (typeof result !== 'object' || result === null) return false;
    const outcome = result as Record<string, unknown>;
    return outcome.success !== false && outcome.committed !== false &&
        !FAILED_STATES.has(String(outcome.state)) && !FAILED_STATES.has(String(outcome.status)) &&
        !FAILED_STATES.has(String(outcome.finalStatus));
}

export async function executeMerchantScheduledSlot(
    client: Pick<SupabaseClient, 'rpc'>, slotAt: string, task: string, execute: () => Promise<unknown>,
) {
    const claim = await client.rpc('claim_merchant_rc_scheduler_slot', { p_slot_at: slotAt, p_task: task });
    if (claim.error) throw new Error('MERCHANT_RC_SCHEDULER_CLAIM_FAILED');
    if (claim.data === null) return { state: 'skipped', outcome: true } as const;
    if (typeof claim.data !== 'string') throw new Error('MERCHANT_RC_SCHEDULER_CLAIM_INVALID');

    let result: unknown;
    let outcome = false;
    try {
        result = await execute();
        outcome = completed(result);
    } finally {
        const finish = await client.rpc('finish_merchant_rc_scheduler_slot', {
            p_slot_at: slotAt, p_claim_id: claim.data, p_outcome: outcome,
        });
        if (finish.error || finish.data !== true) throw new Error('MERCHANT_RC_SCHEDULER_SETTLEMENT_FAILED');
    }
    return { state: 'finished', outcome, result } as const;
}
