import {
    hasMerchantApiFieldProjection,
    hasMerchantApiFieldProjectionHeader,
} from '../../merchant-api-client.ts';

export * from './coverage.ts';
export * from './country.ts';

/**
 * Merchant 3.0 Beta (Agent 4) — A03: unified field-projection / field-mask detector.
 * Returns true if either the request URL/query params or request headers carry a field projection.
 */
export function isProjectedMerchantRequest(
    pathOrUrl: string,
    headers?: Record<string, unknown> | Headers | null
): boolean {
    return hasMerchantApiFieldProjection(pathOrUrl) || hasMerchantApiFieldProjectionHeader(headers);
}
