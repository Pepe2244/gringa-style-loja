import 'server-only';
import path from 'node:path';
import { NextResponse } from 'next/server';
import {
    createHttpInfinitePayClient,
    createMockInfinitePayClient,
    type MockInfinitePayClient,
} from './client.ts';
import { isLocalPilotHost, resolveInfinitePayPilotConfig } from './config.ts';
import { createLocalFileOrderRepository } from './pilot-store.ts';
import {
    PilotCheckoutError,
    type InfinitePayClient,
    type PilotMode,
    type PilotOrderRepository,
} from './types.ts';

function resolvePilotOrdersFile(): string {
    const subdirs = ['.temp', 'infinitepay-pilot-orders.json'];
    return path.resolve(process.cwd(), ...subdirs);
}

const globalForPilot = globalThis as typeof globalThis & {
    __infinitePayPilotMockClient?: MockInfinitePayClient;
};

export interface PilotRuntime {
    mode: PilotMode;
    handle: string | null;
    apiKeyConfigured: boolean;
    client: InfinitePayClient;
    mockClient: MockInfinitePayClient | null;
    repository: PilotOrderRepository;
}

export function guardLocalPilotRequest(request: Request): NextResponse | null {
    const config = resolveInfinitePayPilotConfig();
    if (!config.enabled) {
        return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }

    let host = request.headers.get('host');
    if (!host) {
        try {
            host = new URL(request.url).host;
        } catch {
            host = null;
        }
    }

    if (!isLocalPilotHost(host)) {
        return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }

    return null;
}

export function getPilotRuntime(): PilotRuntime {
    const config = resolveInfinitePayPilotConfig();
    const repository = createLocalFileOrderRepository(resolvePilotOrdersFile());

    if (config.mode === 'live') {
        const client = createHttpInfinitePayClient({
            handle: config.handle,
            apiKey: config.apiKey,
            baseUrl: config.baseUrl,
        });
        return {
            mode: 'live',
            handle: config.handle,
            apiKeyConfigured: Boolean(config.apiKey),
            client,
            mockClient: null,
            repository,
        };
    }

    if (!globalForPilot.__infinitePayPilotMockClient) {
        globalForPilot.__infinitePayPilotMockClient = createMockInfinitePayClient({
            defaultHandle: config.handle ?? 'piloto_mock',
            defaultScenario: 'pending',
        });
    }

    return {
        mode: 'mock',
        handle: config.handle ?? 'piloto_mock',
        apiKeyConfigured: Boolean(config.apiKey),
        client: globalForPilot.__infinitePayPilotMockClient,
        mockClient: globalForPilot.__infinitePayPilotMockClient,
        repository,
    };
}

export function pilotJsonResponse(data: unknown, status = 200): NextResponse {
    return NextResponse.json(data, {
        status,
        headers: {
            'Cache-Control': 'no-store',
        },
    });
}

export function pilotErrorResponse(error: unknown): NextResponse {
    if (error instanceof PilotCheckoutError) {
        return pilotJsonResponse({ error: error.message }, error.status);
    }
    const message = error instanceof Error ? error.message : 'Erro interno no piloto local.';
    const isClientValidation = /carrinho|item|quantidade|método|opção|produto/i.test(message);
    return pilotJsonResponse(
        { error: isClientValidation ? message : 'Erro interno no piloto local.' },
        isClientValidation ? 400 : 500
    );
}
