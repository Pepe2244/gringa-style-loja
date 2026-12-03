/**
 * Merchant 3.0 Beta — Agente 3 (Shipping Intelligence): Adaptadores de provedores de frete.
 * Puro, compatível com Cloudflare Workers (fetch injetado), taxonomia explícita de falhas.
 * Nunca inventa prazos de entrega quando ausentes na resposta do provedor.
 */
import type { ShippingDiagnostic } from '../types.ts';
import type {
    FetchResponseLike,
    NormalizedQuoteOption,
    ProviderAdapterConfig,
    ProviderFailureKind,
    ProviderId,
    ProviderQuoteRequest,
    ProviderQuoteResult,
    ShippingProviderAdapter,
} from './types.ts';

const DEFAULT_SUPERFRETE_URL = 'https://api.superfrete.com/api/v0/calculator';
const DEFAULT_CORREIOS_URL = 'https://api.correios.com.br/preco/v1/internacional';
const DEFAULT_SUPERFRETE_TIMEOUT_MS = 6000;
const DEFAULT_CORREIOS_TIMEOUT_MS = 5000;

const CORREIOS_DEFAULT_SERVICES: ReadonlyArray<{ code: string; name: string }> = [
    { code: '45209', name: 'Exporta Fácil Econômico' },
    { code: '45110', name: 'Exporta Fácil Expresso (EMS)' },
];

const CORREIOS_SERVICE_NAMES: Record<string, string> = {
    '45209': 'Exporta Fácil Econômico',
    '45110': 'Exporta Fácil Expresso (EMS)',
};

const CORREIOS_COUNTRY_CODES: Record<string, string> = {
    US: '249',
    PT: '620',
    DE: '276',
    ES: '724',
    FR: '250',
    IT: '380',
    GB: '826',
    NL: '528',
    BE: '056',
    AR: '032',
    CL: '152',
    MX: '484',
    JP: '392',
    AU: '036',
    CA: '124',
    INT: '249',
};

function parsePriceBrl(raw: unknown): number | null {
    if (raw === null || raw === undefined) return null;
    if (typeof raw === 'string' && raw.trim() === '') return null;
    const value = Number(String(raw).trim().replace(',', '.'));
    return Number.isFinite(value) && value >= 0 ? Number(value.toFixed(2)) : null;
}

function parseTransitDays(raw: unknown): number | null {
    if (raw === null || raw === undefined) return null;
    if (typeof raw === 'string' && raw.trim() === '') return null;
    const value = Number(String(raw).trim());
    if (!Number.isFinite(value) || value < 0 || !Number.isInteger(value)) return null;
    return value;
}

function classifyHttpStatus(status: number): ProviderFailureKind {
    if (status === 401 || status === 403) return 'auth';
    if (status >= 500) return 'http_5xx';
    return 'http_4xx';
}

function isAbortError(error: unknown, signalAborted: boolean): boolean {
    if (signalAborted) return true;
    if (!error || typeof error !== 'object') return false;
    const name = (error as { name?: unknown }).name;
    return name === 'AbortError' || name === 'TimeoutError';
}

async function fetchJsonWithTimeout(
    config: ProviderAdapterConfig,
    url: string,
    headers: Record<string, string>,
    body: string,
    defaultTimeoutMs: number,
    provider: ProviderId
): Promise<
    | { ok: true; httpStatus: number; data: unknown }
    | { ok: false; kind: ProviderFailureKind; httpStatus?: number; message: string }
> {
    const timeoutMs = config.timeoutMs ?? defaultTimeoutMs;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;

    if (timeoutMs > 0) {
        timer = setTimeout(() => controller.abort(), timeoutMs);
    }

    let response: FetchResponseLike;
    try {
        response = await config.fetchImpl(url, {
            method: 'POST',
            headers,
            body,
            signal: controller.signal,
        });
    } catch (error) {
        if (isAbortError(error, controller.signal.aborted)) {
            return {
                ok: false,
                kind: 'timeout',
                message: `Tempo limite excedido (${timeoutMs}ms) ao consultar ${provider}.`,
            };
        }
        return {
            ok: false,
            kind: 'network',
            message:
                error instanceof Error
                    ? `Erro de rede em ${provider}: ${error.message}`
                    : `Erro de rede ao consultar ${provider}.`,
        };
    } finally {
        if (timer !== undefined) clearTimeout(timer);
    }

    if (!response.ok) {
        const kind = classifyHttpStatus(response.status);
        return {
            ok: false,
            kind,
            httpStatus: response.status,
            message: `Provedor ${provider} respondeu HTTP ${response.status} (${kind}).`,
        };
    }

    try {
        const data = await response.json();
        return { ok: true, httpStatus: response.status, data };
    } catch {
        return {
            ok: false,
            kind: 'malformed',
            httpStatus: response.status,
            message: `Resposta JSON malformada recebida de ${provider}.`,
        };
    }
}

function extractSuperFreteList(data: unknown): unknown[] | null {
    if (Array.isArray(data)) return data;
    if (data && typeof data === 'object') {
        const obj = data as Record<string, unknown>;
        if (Array.isArray(obj.data)) return obj.data;
        if (Array.isArray(obj.services)) return obj.services;
        if (Array.isArray(obj.options)) return obj.options;
        if ('price' in obj || 'custom_price' in obj) return [obj];
    }
    return null;
}

function normalizeSuperFreteOption(raw: unknown): NormalizedQuoteOption | null {
    if (!raw || typeof raw !== 'object') return null;
    const item = raw as Record<string, unknown>;
    if (item.has_error === true) return null;
    if (typeof item.error === 'string' && item.error.trim().length > 0) return null;

    const priceBrl = parsePriceBrl(item.custom_price ?? item.price);
    if (priceBrl === null) return null;

    const serviceCode = String(item.id ?? item.service_code ?? item.code ?? '').trim();
    const serviceName = String(item.name ?? item.service_name ?? serviceCode).trim();
    if (!serviceCode && !serviceName) return null;

    const transitDays = parseTransitDays(item.custom_delivery_time ?? item.delivery_time);

    const rangeObj =
        (item.custom_delivery_range && typeof item.custom_delivery_range === 'object'
            ? (item.custom_delivery_range as Record<string, unknown>)
            : null) ??
        (item.delivery_range && typeof item.delivery_range === 'object'
            ? (item.delivery_range as Record<string, unknown>)
            : null);

    let transitMinDays = rangeObj ? parseTransitDays(rangeObj.min) : null;
    let transitMaxDays = rangeObj ? parseTransitDays(rangeObj.max) : null;
    if (transitMinDays !== null && transitMaxDays !== null && transitMinDays > transitMaxDays) {
        transitMinDays = null;
        transitMaxDays = null;
    }

    const company =
        item.company && typeof item.company === 'object'
            ? (item.company as Record<string, unknown>)
            : null;
    const carrier =
        typeof company?.name === 'string' && company.name.trim() ? company.name.trim() : null;

    return {
        serviceCode: serviceCode || serviceName,
        serviceName: serviceName || serviceCode,
        priceBrl,
        transitDays,
        transitMinDays,
        transitMaxDays,
        carrier,
    };
}

export function createSuperFreteAdapter(config: ProviderAdapterConfig): ShippingProviderAdapter {
    return {
        id: 'superfrete',
        async quote(request: ProviderQuoteRequest): Promise<ProviderQuoteResult> {
            const token = config.token?.trim();
            if (!token) {
                return {
                    ok: false,
                    provider: 'superfrete',
                    kind: 'not_configured',
                    message: 'Token da SuperFrete não configurado.',
                };
            }

            const url = config.baseUrl ?? DEFAULT_SUPERFRETE_URL;
            const services =
                request.serviceCodes && request.serviceCodes.length > 0
                    ? request.serviceCodes.map((c) => c.trim()).filter(Boolean).join(',')
                    : '1,2';
            const insuredValueBrl =
                request.insuredValueCents && request.insuredValueCents > 0
                    ? Number((request.insuredValueCents / 100).toFixed(2))
                    : 0;

            const body = JSON.stringify({
                from: { postal_code: request.originPostalCode.replace(/\D/g, '') },
                to: { postal_code: request.destinationPostalCode.replace(/\D/g, '') },
                services,
                options: {
                    own_hand: false,
                    receipt: false,
                    insurance_value: insuredValueBrl,
                    use_insurance_value: insuredValueBrl > 0,
                },
                package: {
                    weight: request.weightKg,
                    length: request.lengthCm,
                    height: request.heightCm,
                    width: request.widthCm,
                },
            });

            const res = await fetchJsonWithTimeout(
                config,
                url,
                {
                    Accept: 'application/json',
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                    'User-Agent': config.userAgent ?? 'GringaStyle MerchantIntelligence 3.0',
                },
                body,
                DEFAULT_SUPERFRETE_TIMEOUT_MS,
                'superfrete'
            );

            if (!res.ok) {
                return {
                    ok: false,
                    provider: 'superfrete',
                    kind: res.kind,
                    httpStatus: res.httpStatus,
                    message: res.message,
                };
            }

            const list = extractSuperFreteList(res.data);
            if (list === null) {
                return {
                    ok: false,
                    provider: 'superfrete',
                    kind: 'malformed',
                    httpStatus: res.httpStatus,
                    message: 'Formato inesperado na resposta da SuperFrete.',
                };
            }

            const options = list
                .map((item) => normalizeSuperFreteOption(item))
                .filter((opt): opt is NormalizedQuoteOption => opt !== null);

            if (options.length === 0) {
                return {
                    ok: false,
                    provider: 'superfrete',
                    kind: 'empty_options',
                    httpStatus: res.httpStatus,
                    message: 'SuperFrete não retornou opções válidas para o destino.',
                };
            }

            return {
                ok: true,
                provider: 'superfrete',
                options,
                httpStatus: res.httpStatus,
            };
        },
    };
}

const FAILURE_PRIORITY: ReadonlyArray<ProviderFailureKind> = [
    'auth',
    'timeout',
    'http_5xx',
    'http_4xx',
    'network',
    'malformed',
    'empty_options',
    'not_configured',
];

export function createCorreiosAdapter(config: ProviderAdapterConfig): ShippingProviderAdapter {
    return {
        id: 'correios',
        async quote(request: ProviderQuoteRequest): Promise<ProviderQuoteResult> {
            const token = config.token?.trim();
            if (!token) {
                return {
                    ok: false,
                    provider: 'correios',
                    kind: 'not_configured',
                    message: 'Token dos Correios não configurado.',
                };
            }

            const url = config.baseUrl ?? DEFAULT_CORREIOS_URL;
            const countryKey = request.country.trim().toUpperCase();
            const coPaisDestino = CORREIOS_COUNTRY_CODES[countryKey] ?? CORREIOS_COUNTRY_CODES.INT;

            const services =
                request.serviceCodes && request.serviceCodes.length > 0
                    ? request.serviceCodes
                          .map((code) => code.trim())
                          .filter(Boolean)
                          .map((code) => ({
                              code,
                              name: CORREIOS_SERVICE_NAMES[code] ?? `Correios ${code}`,
                          }))
                    : CORREIOS_DEFAULT_SERVICES;

            const options: NormalizedQuoteOption[] = [];
            const failures: Array<{ kind: ProviderFailureKind; httpStatus?: number; message: string }> = [];
            let successHttpStatus = 200;

            for (const service of services) {
                const body = JSON.stringify({
                    coPaisDestino,
                    nuCepOrigem: request.originPostalCode.replace(/\D/g, ''),
                    nuCartaoPostagem: config.postingCard ?? '',
                    psObjeto: String(Math.round(request.weightKg * 1000)),
                    tpObjeto: '2',
                    comprimento: String(request.lengthCm),
                    largura: String(request.widthCm),
                    altura: String(request.heightCm),
                    coServico: service.code,
                });

                const res = await fetchJsonWithTimeout(
                    config,
                    url,
                    {
                        Accept: 'application/json',
                        'Content-Type': 'application/json',
                        Authorization: `Bearer ${token}`,
                    },
                    body,
                    DEFAULT_CORREIOS_TIMEOUT_MS,
                    'correios'
                );

                if (!res.ok) {
                    failures.push({ kind: res.kind, httpStatus: res.httpStatus, message: res.message });
                    continue;
                }

                if (!res.data || typeof res.data !== 'object' || Array.isArray(res.data)) {
                    failures.push({
                        kind: 'malformed',
                        httpStatus: res.httpStatus,
                        message: `Resposta malformada dos Correios para serviço ${service.code}.`,
                    });
                    continue;
                }

                const payload = res.data as Record<string, unknown>;
                const priceBrl = parsePriceBrl(payload.pcFinal ?? payload.vlTotal ?? payload.preco);
                if (priceBrl === null) {
                    failures.push({
                        kind: 'empty_options',
                        httpStatus: res.httpStatus,
                        message: `Correios não retornou preço válido para serviço ${service.code}.`,
                    });
                    continue;
                }

                // Nunca inventar prazo de entrega (ex.: 20 dias) quando ausente
                const transitDays = parseTransitDays(payload.prazoEntrega ?? payload.nuPrazoEntrega);
                const transitMinDays = parseTransitDays(payload.prazoMinimo);
                const transitMaxDays = parseTransitDays(payload.prazoMaximo);

                successHttpStatus = res.httpStatus;
                options.push({
                    serviceCode: service.code,
                    serviceName: service.name,
                    priceBrl,
                    transitDays,
                    transitMinDays:
                        transitMinDays !== null && transitMaxDays !== null && transitMinDays > transitMaxDays
                            ? null
                            : transitMinDays,
                    transitMaxDays:
                        transitMinDays !== null && transitMaxDays !== null && transitMinDays > transitMaxDays
                            ? null
                            : transitMaxDays,
                    carrier: 'Correios',
                });
            }

            if (options.length > 0) {
                return {
                    ok: true,
                    provider: 'correios',
                    options,
                    httpStatus: successHttpStatus,
                };
            }

            const chosenFailure =
                FAILURE_PRIORITY.map((kind) => failures.find((f) => f.kind === kind)).find(Boolean) ?? {
                    kind: 'empty_options' as ProviderFailureKind,
                    message: 'Correios não retornou opções válidas.',
                };

            return {
                ok: false,
                provider: 'correios',
                kind: chosenFailure.kind,
                httpStatus: chosenFailure.httpStatus,
                message: chosenFailure.message,
            };
        },
    };
}

export function assessProviderAvailability(params: {
    tokenConfigured: boolean;
    lastQuoteStatus?: string | null;
    lastFailureKind?: ProviderFailureKind | null;
}): { status: ShippingDiagnostic['providerStatus']; note: string } {
    if (!params.tokenConfigured) {
        return {
            status: 'unconfigured',
            note: 'Credencial/token do provedor não está configurada; cotações reais não estão disponíveis.',
        };
    }

    const degradedFailures: ReadonlySet<ProviderFailureKind> = new Set([
        'auth',
        'timeout',
        'network',
        'http_5xx',
        'http_4xx',
        'malformed',
    ]);

    if (
        (params.lastFailureKind && degradedFailures.has(params.lastFailureKind)) ||
        params.lastQuoteStatus === 'failure'
    ) {
        return {
            status: 'degraded',
            note: `Token configurado, mas a última cotação falhou (${params.lastFailureKind ?? 'failure'}); provedor em estado degradado.`,
        };
    }

    if (params.lastQuoteStatus === 'ok') {
        return {
            status: 'configured',
            note: 'Token configurado e última cotação bem-sucedida (reflete a última tentativa observada, não prova saúde em tempo real).',
        };
    }

    return {
        status: 'configured',
        note: 'Token configurado, mas possuir credencial configurada não comprova saúde nem conectividade ativa do provedor sem uma cotação bem-sucedida.',
    };
}
