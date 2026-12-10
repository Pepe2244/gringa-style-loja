import { getNationalFallback } from '@/lib/shipping-rates';
import { createInfinitePayPilotCheckout } from '@/lib/infinitepay/pilot-service';
import {
    getPilotRuntime,
    guardLocalPilotRequest,
    pilotErrorResponse,
    pilotJsonResponse,
} from '@/lib/infinitepay/pilot-runtime';
import { PILOT_CATALOG_PRODUCTS } from '@/lib/infinitepay/pilot-store';
import { PilotCheckoutError } from '@/lib/infinitepay/types';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
    const blocked = guardLocalPilotRequest(request);
    if (blocked) return blocked;

    try {
        const runtime = getPilotRuntime();
        return pilotJsonResponse({
            mode: runtime.mode,
            handleConfigured: Boolean(runtime.handle),
            apiKeyConfigured: runtime.apiKeyConfigured,
            products: PILOT_CATALOG_PRODUCTS,
            defaultShippingOptions: getNationalFallback('18207185', 0.8),
        });
    } catch (error) {
        return pilotErrorResponse(error);
    }
}

export async function POST(request: Request) {
    const blocked = guardLocalPilotRequest(request);
    if (blocked) return blocked;

    try {
        const body: unknown = await request.json().catch(() => null);
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
            throw new PilotCheckoutError('Payload JSON inválido.', 400);
        }

        const payload = body as Record<string, unknown>;
        const runtime = getPilotRuntime();
        const origin = new URL(request.url).origin;
        const redirectUrl =
            typeof payload.redirectUrl === 'string' && payload.redirectUrl.trim()
                ? payload.redirectUrl.trim()
                : `${origin}/piloto-infinitepay`;

        const result = await createInfinitePayPilotCheckout(
            {
                clienteNome: typeof payload.clienteNome === 'string' ? payload.clienteNome : '',
                clienteTelefone:
                    typeof payload.clienteTelefone === 'string' ? payload.clienteTelefone : '',
                clienteEmail:
                    typeof payload.clienteEmail === 'string' ? payload.clienteEmail : null,
                enderecoEntrega:
                    payload.enderecoEntrega && typeof payload.enderecoEntrega === 'object'
                        ? (payload.enderecoEntrega as {
                              cep: string;
                              freteEscolhido: string;
                              rua?: string;
                              numero?: string;
                              complemento?: string;
                              bairro?: string;
                              cidade?: string;
                              estado?: string;
                          })
                        : { cep: '', freteEscolhido: '' },
                itens: payload.itens,
                metodoPagamento:
                    typeof payload.metodoPagamento === 'string'
                        ? payload.metodoPagamento
                        : undefined,
                pixDiscountPercent:
                    payload.pixDiscountPercent != null ? Number(payload.pixDiscountPercent) : 0,
                preserveCatalogPixPrice: payload.preserveCatalogPixPrice === true,
                singlePayment:
                    typeof payload.singlePayment === 'boolean' ? payload.singlePayment : true,
                validUntilMinutes:
                    payload.validUntilMinutes != null
                        ? Number(payload.validUntilMinutes)
                        : undefined,
                freteEsperado:
                    payload.freteEsperado != null ? Number(payload.freteEsperado) : undefined,
                redirectUrl,
            },
            {
                mode: runtime.mode,
                handle: runtime.handle,
                apiKeyConfigured: runtime.apiKeyConfigured,
                client: runtime.client,
                repository: runtime.repository,
            }
        );

        return pilotJsonResponse(result, 201);
    } catch (error) {
        return pilotErrorResponse(error);
    }
}
