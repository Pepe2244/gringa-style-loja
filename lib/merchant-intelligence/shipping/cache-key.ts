/**
 * Merchant 3.0 Beta — Agente 3 (Shipping Intelligence): Chave de cache de cotações.
 * Determinística, livre de PII no texto da chave (CEPs entram apenas no hash),
 * sensível a todos os parâmetros que afetam tarifa (incluindo CEP completo, nunca prefixo).
 */
import { canonicalJson, stableHash128 } from '../history/hash.ts';
import type { ShippingQuoteCacheKeyInput } from '../types.ts';

function normalizePostalCode(postalCode: string): string {
    return postalCode.trim().replace(/[\s-]+/g, '').toUpperCase();
}

function normalizeNumber(value: number): number {
    if (!Number.isFinite(value)) return Number.NaN;
    return Number(value.toFixed(4));
}

function sanitizeSegment(value: string): string {
    const cleaned = value.trim().replace(/[^a-zA-Z0-9._-]+/g, '_');
    return cleaned || 'unknown';
}

export function buildShippingQuoteCacheKey(input: ShippingQuoteCacheKeyInput): string {
    const provider = input.provider.trim().toLowerCase();
    const configVersion = input.configVersion.trim();
    const country = input.country.trim().toUpperCase();

    const serviceCodes = Array.isArray(input.serviceCodes)
        ? Array.from(
              new Set(
                  input.serviceCodes
                      .map((code) => code.trim())
                      .filter((code) => code.length > 0)
              )
          ).sort()
        : [];

    const insuredValueCents =
        input.insuredValueCents === null || input.insuredValueCents === undefined
            ? 0
            : Number.isFinite(input.insuredValueCents)
              ? Math.round(input.insuredValueCents)
              : Number.NaN;

    const packagingType =
        typeof input.packagingType === 'string' && input.packagingType.trim().length > 0
            ? input.packagingType.trim().toLowerCase()
            : null;

    const canonicalPayload = {
        provider,
        originPostalCode: normalizePostalCode(input.originPostalCode),
        destinationPostalCode: normalizePostalCode(input.destinationPostalCode),
        country,
        weightKg: normalizeNumber(input.weightKg),
        lengthCm: normalizeNumber(input.lengthCm),
        widthCm: normalizeNumber(input.widthCm),
        heightCm: normalizeNumber(input.heightCm),
        serviceCodes,
        insuredValueCents,
        packagingType,
        configVersion,
    };

    const hash = stableHash128(canonicalJson(canonicalPayload));
    return `sq:${sanitizeSegment(provider)}:${sanitizeSegment(configVersion)}:${hash}`;
}
