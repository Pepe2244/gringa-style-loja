import {
    getPilotRuntime,
    guardLocalPilotRequest,
    pilotErrorResponse,
    pilotJsonResponse,
} from '@/lib/infinitepay/pilot-runtime';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
    const blocked = guardLocalPilotRequest(request);
    if (blocked) return blocked;

    try {
        const runtime = getPilotRuntime();
        const orders = await runtime.repository.listOrders();
        return pilotJsonResponse({
            mode: runtime.mode,
            orders,
        });
    } catch (error) {
        return pilotErrorResponse(error);
    }
}
