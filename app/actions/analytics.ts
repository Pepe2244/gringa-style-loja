'use server';

import { cookies } from 'next/headers';
import { createSupabaseAdminClient } from '@/lib/supabase-admin';
import { ATTRIBUTION_CONSENT_COOKIE, ATTRIBUTION_CONSENT_REF } from '@/lib/merchant-rc/conversions/attribution';

export async function revokeMerchantAnalyticsAttribution(): Promise<void> {
    const cookieStore = await cookies();
    const reference = cookieStore.get(ATTRIBUTION_CONSENT_COOKIE)?.value ?? '';
    if (cookieStore.get('cookie-consent')?.value !== 'false' || !ATTRIBUTION_CONSENT_REF.test(reference)) return;
    try {
        const client = createSupabaseAdminClient();
        const { error } = await client.from('merchant_order_attribution').delete().eq('consent_ref', reference);
        if (!error) cookieStore.delete(ATTRIBUTION_CONSENT_COOKIE);
    } catch {
        // The browser can retry this request without affecting the preference.
    }
}
