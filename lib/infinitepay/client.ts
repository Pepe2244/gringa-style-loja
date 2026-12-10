import {
    INFINITEPAY_DEFAULT_BASE_URL,
    sanitizeInfinitePayHandle,
} from './config.ts';
import { computeInfinitePayDiscountedTotalCents } from './pricing.ts';
import {
    PilotCheckoutError,
    type InfinitePayClient,
    type InfinitePayCreateLinkRequest,
    type InfinitePayCreateLinkResponse,
    type InfinitePayMockScenario,
    type InfinitePayPaymentCheckRequest,
    type InfinitePayPaymentCheckResponse,
} from './types.ts';

export { INFINITEPAY_DEFAULT_BASE_URL };

export interface HttpInfinitePayClientOptions {
    handle?: string | null;
    apiKey?: string | null;
    baseUrl?: string;
    timeoutMs?: number;
    fetchFn?: typeof fetch;
}

export interface MockInfinitePayLinkMetadata {
    orderNsu: string;
    slug: string;
    url: string;
    amountCents: number;
    handle: string;
    pixDiscountPercent?: number;
}

export interface MockInfinitePayClient extends InfinitePayClient {
    setScenario(orderNsu: string, scenario: InfinitePayMockScenario): void;
    getScenario(orderNsu: string): InfinitePayMockScenario;
    getLinkMetadata(orderNsu: string): MockInfinitePayLinkMetadata | null;
    seedLink(metadata: MockInfinitePayLinkMetadata): void;
}

function normalizeUrl(rawBaseUrl?: string): string {
    return (rawBaseUrl?.trim() || INFINITEPAY_DEFAULT_BASE_URL).replace(/\/+$/, '');
}

async function parseJsonResponse(res: Response): Promise<unknown> {
    const text = await res.text();
    if (!text) return null;
    try {
        return JSON.parse(text);
    } catch {
        throw new PilotCheckoutError('Resposta inválida da API InfinitePay.', 502);
    }
}

function extractApiErrorMessage(data: unknown, status: number): string {
    if (data && typeof data === 'object') {
        const obj = data as Record<string, unknown>;
        const msg = obj.message ?? obj.error ?? obj.detail;
        if (typeof msg === 'string' && msg.trim()) {
            return `InfinitePay (${status}): ${msg.trim()}`;
        }
    }
    return `Erro na comunicação com a InfinitePay (HTTP ${status}).`;
}

export function createHttpInfinitePayClient(
    options: HttpInfinitePayClientOptions
): InfinitePayClient {
    const configuredHandle = sanitizeInfinitePayHandle(options.handle);
    const apiKey = options.apiKey?.trim() || null;

    if (!configuredHandle && !apiKey) {
        throw new PilotCheckoutError(
            'Configure INFINITEPAY_HANDLE (sem $) ou INFINITEPAY_API_KEY para o modo live.',
            500
        );
    }

    const baseUrl = normalizeUrl(options.baseUrl);
    const timeoutMs = options.timeoutMs ?? 10_000;
    const fetchImpl = options.fetchFn ?? fetch;

    const buildHeaders = (): Record<string, string> => {
        const headers: Record<string, string> = {
            Accept: 'application/json',
            'Content-Type': 'application/json',
        };
        if (apiKey) {
            headers['X-Api-Key'] = apiKey;
        }
        return headers;
    };

    const resolveEffectiveHandle = (payloadHandle?: string): string | undefined => {
        const fromPayload = sanitizeInfinitePayHandle(payloadHandle);
        if (fromPayload) return fromPayload;
        if (configuredHandle) return configuredHandle;
        return undefined;
    };

    const postJson = async (endpoint: string, body: Record<string, unknown>): Promise<unknown> => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const response = await fetchImpl(`${baseUrl}${endpoint}`, {
                method: 'POST',
                headers: buildHeaders(),
                body: JSON.stringify(body),
                cache: 'no-store',
                signal: controller.signal,
            });
            const data = await parseJsonResponse(response);
            if (!response.ok) {
                throw new PilotCheckoutError(extractApiErrorMessage(data, response.status), 502);
            }
            return data;
        } catch (err) {
            if (err instanceof PilotCheckoutError) throw err;
            if (err instanceof Error && err.name === 'AbortError') {
                throw new PilotCheckoutError('Timeout ao consultar a API InfinitePay.', 504);
            }
            throw new PilotCheckoutError(
                err instanceof Error ? `Falha ao conectar à InfinitePay: ${err.message}` : 'Falha ao conectar à InfinitePay.',
                502
            );
        } finally {
            clearTimeout(timer);
        }
    };

    return {
        async createCheckoutLink(
            payload: InfinitePayCreateLinkRequest
        ): Promise<InfinitePayCreateLinkResponse> {
            const effectiveHandle = resolveEffectiveHandle(payload.handle);
            if (!effectiveHandle && !apiKey) {
                throw new PilotCheckoutError(
                    'InfinitePay handle é obrigatória quando não há API Key.',
                    400
                );
            }
            if (payload.options && !apiKey) {
                throw new PilotCheckoutError(
                    'Opções avançadas (como desconto por método) exigem INFINITEPAY_API_KEY.',
                    400
                );
            }

            const requestBody: Record<string, unknown> = {
                ...(effectiveHandle ? { handle: effectiveHandle } : {}),
                items: payload.items,
                order_nsu: payload.order_nsu,
                ...(payload.redirect_url ? { redirect_url: payload.redirect_url } : {}),
                ...(payload.webhook_url ? { webhook_url: payload.webhook_url } : {}),
                ...(payload.customer ? { customer: payload.customer } : {}),
                ...(payload.address ? { address: payload.address } : {}),
                ...(payload.options ? { options: payload.options } : {}),
            };

            const data = await postJson('/links', requestBody);
            if (!data || typeof data !== 'object') {
                throw new PilotCheckoutError('Resposta inválida ao gerar link da InfinitePay.', 502);
            }
            const record = data as Record<string, unknown>;
            if (typeof record.url !== 'string' || !record.url.startsWith('https://')) {
                throw new PilotCheckoutError('InfinitePay não retornou uma URL HTTPS válida.', 502);
            }

            return {
                url: record.url,
                ...(typeof record.slug === 'string' && record.slug.trim()
                    ? { slug: record.slug.trim() }
                    : {}),
            };
        },

        async checkPayment(
            payload: InfinitePayPaymentCheckRequest
        ): Promise<InfinitePayPaymentCheckResponse> {
            const effectiveHandle = resolveEffectiveHandle(payload.handle);
            if (!effectiveHandle && !apiKey) {
                throw new PilotCheckoutError(
                    'InfinitePay handle é obrigatória para consultar payment_check.',
                    400
                );
            }

            const requestBody: Record<string, unknown> = {
                ...(effectiveHandle ? { handle: effectiveHandle } : {}),
                order_nsu: payload.order_nsu,
                transaction_nsu: payload.transaction_nsu,
                slug: payload.slug,
            };

            const data = await postJson('/payment_check', requestBody);
            if (!data || typeof data !== 'object') {
                throw new PilotCheckoutError('Resposta inválida de payment_check.', 502);
            }

            const record = data as Record<string, unknown>;
            if (typeof record.success !== 'boolean' || typeof record.paid !== 'boolean') {
                throw new PilotCheckoutError(
                    'Resposta incompleta de payment_check da InfinitePay.',
                    502
                );
            }

            return {
                success: record.success,
                paid: record.paid,
                amount: typeof record.amount === 'number' ? record.amount : 0,
                paid_amount: typeof record.paid_amount === 'number' ? record.paid_amount : 0,
                ...(typeof record.installments === 'number'
                    ? { installments: record.installments }
                    : {}),
                ...(typeof record.capture_method === 'string'
                    ? { capture_method: record.capture_method }
                    : {}),
            };
        },
    };
}

export function createMockInfinitePayClient(options?: {
    defaultHandle?: string;
    defaultScenario?: InfinitePayMockScenario;
}): MockInfinitePayClient {
    const defaultHandle = sanitizeInfinitePayHandle(options?.defaultHandle) ?? 'piloto_mock';
    const defaultScenario: InfinitePayMockScenario = options?.defaultScenario ?? 'pending';
    const links = new Map<string, MockInfinitePayLinkMetadata>();
    const scenarios = new Map<string, InfinitePayMockScenario>();

    return {
        setScenario(orderNsu: string, scenario: InfinitePayMockScenario) {
            scenarios.set(orderNsu, scenario);
        },

        getScenario(orderNsu: string): InfinitePayMockScenario {
            return scenarios.get(orderNsu) ?? defaultScenario;
        },

        getLinkMetadata(orderNsu: string): MockInfinitePayLinkMetadata | null {
            const found = links.get(orderNsu);
            return found ? { ...found } : null;
        },

        seedLink(metadata: MockInfinitePayLinkMetadata) {
            links.set(metadata.orderNsu, { ...metadata });
        },

        async createCheckoutLink(
            payload: InfinitePayCreateLinkRequest
        ): Promise<InfinitePayCreateLinkResponse> {
            if (!Array.isArray(payload.items) || payload.items.length < 1) {
                throw new PilotCheckoutError('O checkout precisa de pelo menos 1 item.', 400);
            }
            if (!payload.order_nsu || !payload.order_nsu.trim()) {
                throw new PilotCheckoutError('order_nsu é obrigatório.', 400);
            }

            let amountCents = 0;
            for (const item of payload.items) {
                if (
                    !Number.isSafeInteger(item.quantity) ||
                    item.quantity < 1 ||
                    !Number.isSafeInteger(item.price) ||
                    item.price <= 0 ||
                    !item.description.trim()
                ) {
                    throw new PilotCheckoutError('Item inválido para checkout InfinitePay.', 400);
                }
                amountCents += item.quantity * item.price;
            }

            const handle = sanitizeInfinitePayHandle(payload.handle) ?? defaultHandle;
            const slug = `mock-slug-${payload.order_nsu.toLowerCase()}`;
            const url = `https://checkout.infinitepay.io/mock/${encodeURIComponent(handle)}/${encodeURIComponent(slug)}?order_nsu=${encodeURIComponent(payload.order_nsu)}`;
            const pixDiscountPercent = payload.options?.discounts?.pix ?? 0;

            links.set(payload.order_nsu, {
                orderNsu: payload.order_nsu,
                slug,
                url,
                amountCents,
                handle,
                pixDiscountPercent,
            });

            return { url, slug };
        },

        async checkPayment(
            payload: InfinitePayPaymentCheckRequest
        ): Promise<InfinitePayPaymentCheckResponse> {
            const stored = links.get(payload.order_nsu);
            if (!stored) {
                throw new PilotCheckoutError(
                    `Link simulado não encontrado para order_nsu ${payload.order_nsu}.`,
                    404
                );
            }
            if (payload.slug.trim() !== stored.slug) {
                throw new PilotCheckoutError(
                    'Slug informado não corresponde ao link simulado gerado.',
                    400
                );
            }

            const scenario = scenarios.get(payload.order_nsu) ?? defaultScenario;
            const amount = stored.amountCents;
            const pixDiscountPercent = stored.pixDiscountPercent ?? 0;

            switch (scenario) {
                case 'pending':
                    return {
                        success: true,
                        paid: false,
                        amount,
                        paid_amount: 0,
                        installments: 0,
                    };
                case 'paid_pix': {
                    const paidAmount =
                        pixDiscountPercent > 0
                            ? computeInfinitePayDiscountedTotalCents(amount, pixDiscountPercent)
                            : amount;
                    return {
                        success: true,
                        paid: true,
                        amount,
                        paid_amount: paidAmount,
                        installments: 1,
                        capture_method: 'pix',
                    };
                }
                case 'paid_credit_card':
                    return {
                        success: true,
                        paid: true,
                        amount,
                        paid_amount: amount + 100,
                        installments: 3,
                        capture_method: 'credit_card',
                    };
                case 'card_underpaid':
                    return {
                        success: true,
                        paid: true,
                        amount,
                        paid_amount: Math.max(1, amount - 500),
                        installments: 1,
                        capture_method: 'credit_card',
                    };
                case 'amount_mismatch':
                    return {
                        success: true,
                        paid: true,
                        amount: Math.max(1, amount - 100),
                        paid_amount: Math.max(1, amount - 100),
                        installments: 1,
                        capture_method: 'pix',
                    };
                case 'api_error':
                    throw new PilotCheckoutError(
                        'Erro simulado da API InfinitePay (502 Bad Gateway).',
                        502
                    );
            }
        },
    };
}
