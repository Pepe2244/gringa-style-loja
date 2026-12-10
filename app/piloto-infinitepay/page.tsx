import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getNationalFallback } from '@/lib/shipping-rates';
import { resolveInfinitePayPilotConfig } from '@/lib/infinitepay/config';
import { getPilotRuntime } from '@/lib/infinitepay/pilot-runtime';
import { PILOT_CATALOG_PRODUCTS } from '@/lib/infinitepay/pilot-store';
import PilotCheckoutClient from './PilotCheckoutClient';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
    title: 'Piloto Local InfinitePay',
    robots: {
        index: false,
        follow: false,
    },
};

function readParam(value: string | string[] | undefined): string {
    if (typeof value === 'string') return value;
    if (Array.isArray(value) && typeof value[0] === 'string') return value[0];
    return '';
}

export default async function PilotoInfinitePayPage({
    searchParams,
}: {
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const config = resolveInfinitePayPilotConfig();
    if (!config.enabled) {
        notFound();
    }

    const params = await searchParams;
    const runtime = getPilotRuntime();
    const initialOrders = await runtime.repository.listOrders();

    return (
        <PilotCheckoutClient
            initialMode={runtime.mode}
            handleConfigured={Boolean(runtime.handle)}
            apiKeyConfigured={runtime.apiKeyConfigured}
            products={PILOT_CATALOG_PRODUCTS}
            defaultShippingOptions={getNationalFallback('18207185', 0.8)}
            initialOrders={initialOrders}
            redirectParams={{
                order_nsu: readParam(params.order_nsu),
                transaction_nsu: readParam(params.transaction_nsu),
                slug: readParam(params.slug) || readParam(params.invoice_slug),
                capture_method: readParam(params.capture_method),
                receipt_url: readParam(params.receipt_url),
            }}
        />
    );
}
