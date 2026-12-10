import { confirmInfinitePayPilotPayment } from '@/lib/infinitepay/pilot-service';
import {
    getPilotRuntime,
    guardLocalPilotRequest,
    pilotErrorResponse,
    pilotJsonResponse,
} from '@/lib/infinitepay/pilot-runtime';
import {
    PilotCheckoutError,
    type InfinitePayMockScenario,
} from '@/lib/infinitepay/types';

export const dynamic = 'force-dynamic';

const VALID_MOCK_SCENARIOS = new Set<InfinitePayMockScenario>([
    'pending',
    'paid_pix',
    'paid_credit_card',
    'card_underpaid',
    'amount_mismatch',
    'api_error',
]);

export async function POST(request: Request) {
    const blocked = guardLocalPilotRequest(request);
    if (blocked) return blocked;

    try {
        const body: unknown = await request.json().catch(() => null);
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
            throw new PilotCheckoutError('Payload JSON inválido.', 400);
        }

        const payload = body as Record<string, unknown>;
        const orderNsu = typeof payload.orderNsu === 'string' ? payload.orderNsu.trim() : '';
        const transactionNsu =
            typeof payload.transactionNsu === 'string' ? payload.transactionNsu.trim() : '';
        const slug = typeof payload.slug === 'string' ? payload.slug.trim() : '';
        const receiptUrl = typeof payload.receiptUrl === 'string' ? payload.receiptUrl.trim() : null;

        const runtime = getPilotRuntime();

        if (runtime.mode === 'mock' && runtime.mockClient && orderNsu) {
            const existingOrder = await runtime.repository.findOrderByNsu(orderNsu);
            if (existingOrder && !runtime.mockClient.getLinkMetadata(orderNsu)) {
                runtime.mockClient.seedLink({
                    orderNsu,
                    slug: existingOrder.infinitepay_slug || slug,
                    url: existingOrder.checkout_url || '',
                    amountCents: existingOrder.total_cents,
                    handle: runtime.handle || 'piloto_mock',
                    pixDiscountPercent: existingOrder.pix_discount_percent ?? 0,
                });
            }

            if (
                typeof payload.mockScenario === 'string' &&
                VALID_MOCK_SCENARIOS.has(payload.mockScenario as InfinitePayMockScenario)
            ) {
                runtime.mockClient.setScenario(
                    orderNsu,
                    payload.mockScenario as InfinitePayMockScenario
                );
            }
        }

        const result = await confirmInfinitePayPilotPayment(
            {
                orderNsu,
                transactionNsu,
                slug,
                receiptUrl,
            },
            {
                handle: runtime.handle,
                client: runtime.client,
                repository: runtime.repository,
            }
        );

        return pilotJsonResponse(result);
    } catch (error) {
        return pilotErrorResponse(error);
    }
}
