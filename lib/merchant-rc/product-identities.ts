import type { SupabaseClient } from '@supabase/supabase-js';
import type { MerchantProductIdentity } from './collector-contract.ts';

type StatusRow = {
    produto_id: number;
    google_product_name: string | null;
    google_offer_id: string;
    fencing_token: number;
    destination_statuses: unknown;
    raw_status_summary: { contentLanguage?: string; feedLabel?: string } | null;
};
type IdentityRow = {
    account_id: string; merchant_resource: string; offer_id: string; market: string;
    store_type: MerchantProductIdentity['storeType']; marketing_method: string; product_id: number;
};
const destinations = {
    FREE_LISTINGS: ['ONLINE_STORE', 'ORGANIC'],
    FREE_LOCAL_LISTINGS: ['LOCAL_STORES', 'ORGANIC'],
    SHOPPING_ADS: ['ONLINE_STORE', 'ADS'],
    LOCAL_INVENTORY_ADS: ['LOCAL_STORES', 'ADS'],
} as const;

function observedIdentities(rows: StatusRow[], accountId: string): MerchantProductIdentity[] {
    const prefix = 'accounts/' + accountId + '/products/';
    return rows.flatMap((row) => {
        const productName = row.google_product_name;
        const summary = row.raw_status_summary;
        if (!productName?.startsWith(prefix) || !row.google_offer_id ||
            !summary?.contentLanguage || !summary.feedLabel || !Array.isArray(row.destination_statuses)) return [];
        const parts = productName.slice(prefix.length).split('~');
        if (parts.length < 3 || parts.slice(-3, -1).join('~') !== summary.contentLanguage + '~' + summary.feedLabel ||
            parts.at(-1) !== row.google_offer_id) return [];
        return row.destination_statuses.flatMap((entry) => {
            const context = entry?.reportingContext as keyof typeof destinations;
            if (!Object.hasOwn(destinations, context)) return [];
            const [storeType, marketingMethod] = destinations[context];
            const countries = new Set<string>();
            for (const field of ['approvedCountries', 'disapprovedCountries', 'pendingCountries']) {
                if (Array.isArray(entry[field])) for (const value of entry[field]) {
                    if (typeof value === 'string' && /^[A-Z]{2}$/.test(value)) countries.add(value);
                }
            }
            return [...countries].map((country) => ({
                accountId, productName, offerId: row.google_offer_id, country, storeType, marketingMethod, productId: row.produto_id,
            }));
        });
    });
}

export async function readMerchantProductIdentities(client: SupabaseClient, accountId: string) {
    const countLimit = 1000;
    const [validated, observed, sync] = await Promise.all([
        client.from('merchant_rc_product_identities')
            .select('account_id,merchant_resource,offer_id,market,store_type,marketing_method,product_id', { count: 'exact' })
            .eq('account_id', accountId).limit(countLimit),
        client.from('merchant_product_status')
            .select('produto_id,google_product_name,google_offer_id,fencing_token,destination_statuses,raw_status_summary', { count: 'exact' })
            .eq('account_id', accountId).gte('last_google_sync_at', new Date(Date.now() - 14 * 86_400_000).toISOString())
            .limit(countLimit),
        client.from('merchant_sync_jobs').select('status,fencing_token,result_summary')
            .eq('provider', 'google_merchant').eq('job_type', 'readonly_pull')
            .in('status', ['succeeded', 'partial']).eq('result_summary->>accountId', accountId)
            .order('finished_at', { ascending: false }).limit(1).maybeSingle(),
    ]);
    if (validated.error || observed.error || sync.error || (validated.count ?? 0) > countLimit || (observed.count ?? 0) > countLimit) {
        throw new Error('merchant_identity_lookup_incomplete');
    }
    const complete = sync.data?.status === 'succeeded' && sync.data.result_summary?.responseComplete === true &&
        sync.data.result_summary?.duplicateOfferIdsCount === 0;
    const identities: MerchantProductIdentity[] = [
        ...((validated.data ?? []) as IdentityRow[]).map((row) => ({
            accountId: row.account_id, productName: row.merchant_resource, offerId: row.offer_id, country: row.market,
            storeType: row.store_type, marketingMethod: row.marketing_method, productId: row.product_id,
        })),
        ...observedIdentities(complete ? ((observed.data ?? []) as StatusRow[]).filter((row) => row.fencing_token === sync.data?.fencing_token) : [], accountId),
    ];
    return [...new Map(identities.map((row) => [
        JSON.stringify([row.productName, row.country, row.storeType, row.marketingMethod, row.productId]), row,
    ])).values()];
}
