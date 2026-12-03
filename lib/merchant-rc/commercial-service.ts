import type { SupabaseClient } from '@supabase/supabase-js';
import { getCollectorConfig } from './collectors.ts';
import { resolveMerchantRcFlags } from './flags.ts';
import { calculateRcCommercial, type CommercialEvidence } from './commercial-score.ts';

export async function loadRcCommercial(
    client: SupabaseClient,
    catalog: Parameters<typeof calculateRcCommercial>[1],
    nowIso: string,
    merchantAccountId: string | null | undefined,
) {
    const flags = resolveMerchantRcFlags();
    if (!flags.enabled) return null;
    const merchant = flags.merchantReports ? getCollectorConfig('merchant_reports', process.env, merchantAccountId).property : null;
    const ga4 = flags.ga4Data ? getCollectorConfig('ga4').property : null;
    const search = flags.searchConsole ? getCollectorConfig('search_console').property : null;
    const endDate = new Date(Date.parse(nowIso) - 3 * 86_400_000).toISOString().slice(0, 10);
    const { data, error } = await client.rpc('read_merchant_rc_commercial_evidence', {
        p_merchant: merchant, p_ga4: ga4, p_search: search, p_end: endDate, p_sales: flags.conversions,
    });
    if (error || !data) throw new Error('Não foi possível ler as evidências comerciais da Merchant RC.');
    return calculateRcCommercial(data as CommercialEvidence, catalog, nowIso);
}
