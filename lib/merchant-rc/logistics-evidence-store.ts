import type { SupabaseClient } from '@supabase/supabase-js';
import { resolveMerchantRcFlags } from './flags.ts';
import { resolvePackage, validProductId, type LogisticsEvidence } from './logistics-evidence.ts';

export type ApprovedLogisticsByProduct = Record<string, LogisticsEvidence[]>;
type ResolvedPackage = NonNullable<ReturnType<typeof resolvePackage>>;

export function asApprovedLogistics(value: unknown): ApprovedLogisticsByProduct {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('logistics_evidence_unavailable');
    return value as ApprovedLogisticsByProduct;
}

export async function readApprovedLogistics(client: SupabaseClient, productIds?: readonly number[]) {
    if (productIds?.length === 0) return {};
    const { data, error } = await client.rpc('read_merchant_rc_approved_logistics', { p_product_ids: productIds ?? null });
    if (error) throw new Error('logistics_evidence_unavailable');
    return asApprovedLogistics(data);
}

export function resolvePublicLogisticsPackage(client: SupabaseClient, id: number): Promise<ResolvedPackage | null>;
export function resolvePublicLogisticsPackage(client: SupabaseClient, ids: readonly number[]): Promise<ReadonlyMap<number, ResolvedPackage>>;
export async function resolvePublicLogisticsPackage(
    client: SupabaseClient,
    input: number | readonly number[],
): Promise<ResolvedPackage | ReadonlyMap<number, ResolvedPackage> | null> {
    const packages = new Map<number, ResolvedPackage>();
    const ids = typeof input === 'number' ? [input] : input;
    if (resolveMerchantRcFlags().publicLogistics && ids.length <= 99 && ids.every(validProductId)) {
        const approved = await readApprovedLogistics(client, ids);
        for (const id of ids) {
            const resolved = resolvePackage(approved[id] ?? [], true);
            if (resolved) packages.set(id, resolved);
        }
    }
    return typeof input === 'number' ? packages.get(input) ?? null : packages;
}
