import { slugify } from './slugify.ts';

export const VARIANT_QUERY_PARAM = 'variante';

/**
 * Gera o slug estável da opção de variante usado tanto no ID da oferta (`14-p`)
 * quanto no parâmetro de URL (`?variante=p`).
 */
export function buildVariantQuerySlug(option: string, fallbackIndex = 0): string {
    return slugify(option) || `v${fallbackIndex + 1}`;
}

/**
 * Anexa `?variante=<slug>` à URL base do produto para abrir a página com a opção pré-selecionada.
 */
export function buildVariantProductUrl(baseLink: string, option: string, fallbackIndex = 0): string {
    const variantSlug = buildVariantQuerySlug(option, fallbackIndex);
    try {
        const url = new URL(baseLink);
        url.searchParams.set(VARIANT_QUERY_PARAM, variantSlug);
        return url.toString();
    } catch {
        const [pathWithoutHash, hash] = baseLink.split('#', 2);
        const separator = pathWithoutHash.includes('?') ? '&' : '?';
        const updated = `${pathWithoutHash}${separator}${VARIANT_QUERY_PARAM}=${encodeURIComponent(variantSlug)}`;
        return hash !== undefined ? `${updated}#${hash}` : updated;
    }
}

/**
 * Resolve qual opção exata de `variants.opcoes` deve ser pré-selecionada a partir do query param `?variante=`.
 * Faz fallback seguro para a primeira opção válida quando ausente ou inválida.
 */
export function resolveVariantOptionFromQuery(
    options: readonly string[] | null | undefined,
    rawQueryValue: string | null | undefined
): string {
    if (!Array.isArray(options) || options.length === 0) {
        return '';
    }

    const validOptions = options.filter((opt): opt is string => typeof opt === 'string' && opt.trim().length > 0);
    if (validOptions.length === 0) {
        return '';
    }

    const trimmedQuery = typeof rawQueryValue === 'string' ? rawQueryValue.trim() : '';
    if (!trimmedQuery) {
        return validOptions[0];
    }

    const lowerQuery = trimmedQuery.toLowerCase();
    const exactMatch = validOptions.find((opt) => opt.trim().toLowerCase() === lowerQuery);
    if (exactMatch) {
        return exactMatch;
    }

    const querySlug = slugify(trimmedQuery);
    if (querySlug) {
        const slugMatch = validOptions.find((opt) => slugify(opt) === querySlug);
        if (slugMatch) {
            return slugMatch;
        }
    }

    return validOptions[0];
}

export interface VariantWithOptionalImages {
    tipo?: string | null;
    opcoes?: unknown[] | null;
    imagens?: Record<string, string> | null;
}

const SIZE_ONLY_VARIANT_TYPES = new Set([
    'tamanho',
    'tamanhos',
    'size',
    'sizes',
    'numeracao',
    'numeração',
]);

const MODEL_AND_SIZE_SUFFIX_REGEX = /^(.+?)\s*-\s*(P|M|G|GG|XG|XGG|EXG)$/i;

function normalizeVariantType(tipo?: string | null): string {
    return typeof tipo === 'string' ? tipo.trim().toLowerCase() : '';
}

export function isSizeOnlyVariantType(tipo?: string | null): boolean {
    return SIZE_ONLY_VARIANT_TYPES.has(normalizeVariantType(tipo));
}

export function isVisualVariantType(tipo?: string | null): boolean {
    const normalized = normalizeVariantType(tipo);
    return normalized.length > 0 && !SIZE_ONLY_VARIANT_TYPES.has(normalized);
}

export function isModelAndSizeVariantType(tipo?: string | null): boolean {
    return normalizeVariantType(tipo) === 'modelo e tamanho';
}

export function extractVariantVisualKey(tipo: string | null | undefined, option: string): string {
    const trimmed = option.trim();
    if (!trimmed) return '';
    if (isModelAndSizeVariantType(tipo)) {
        const match = trimmed.match(MODEL_AND_SIZE_SUFFIX_REGEX);
        if (match) {
            return match[1].trim();
        }
    }
    return trimmed;
}

export function getUniqueVisualVariantKeys(
    variants?: Pick<VariantWithOptionalImages, 'tipo' | 'opcoes'> | null
): string[] {
    if (!variants || !isVisualVariantType(variants.tipo) || !Array.isArray(variants.opcoes)) {
        return [];
    }

    const uniqueKeys: string[] = [];
    const seen = new Set<string>();

    for (const rawOption of variants.opcoes) {
        if (typeof rawOption !== 'string') continue;
        const visualKey = extractVariantVisualKey(variants.tipo, rawOption);
        if (!visualKey) continue;
        const dedupeKey = slugify(visualKey) || visualKey.toLowerCase();
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        uniqueKeys.push(visualKey);
    }

    return uniqueKeys;
}

function findMappedImageByCandidate(
    imageMap: Record<string, string>,
    candidate: string
): string | null {
    const trimmedCandidate = candidate.trim();
    if (!trimmedCandidate) return null;

    if (Object.prototype.hasOwnProperty.call(imageMap, trimmedCandidate)) {
        const exact = imageMap[trimmedCandidate];
        if (typeof exact === 'string' && exact.trim()) {
            return exact.trim();
        }
    }

    const lowerCandidate = trimmedCandidate.toLowerCase();
    for (const [key, value] of Object.entries(imageMap)) {
        if (key.trim().toLowerCase() === lowerCandidate && typeof value === 'string' && value.trim()) {
            return value.trim();
        }
    }

    const candidateSlug = slugify(trimmedCandidate);
    if (candidateSlug) {
        for (const [key, value] of Object.entries(imageMap)) {
            if (slugify(key) === candidateSlug && typeof value === 'string' && value.trim()) {
                return value.trim();
            }
        }
    }

    return null;
}

export const PRODUCT_33_CONFIRMED_VARIANT_IMAGES: Readonly<Record<string, string>> = {
    'Vermelha (Mandala)':
        'https://pub-564d2f4b7a4d46f0a354513cc782519c.r2.dev/1793454537555-365d906c-1fe5-47a0-9fec-2b77278800a7.webp',
    'Azul (Abstrato)':
        'https://pub-564d2f4b7a4d46f0a354513cc782519c.r2.dev/1793454539347-250565a3-44e4-4d95-a8f2-eb76341fc195.webp',
    'Preta (Caveiras Mexicanas)':
        'https://pub-564d2f4b7a4d46f0a354513cc782519c.r2.dev/1793454540612-c002cbab-ba48-47f0-85d3-a653bcae0589.webp',
};

export const DEFAULT_CONFIRMED_VARIANT_IMAGES_BY_PRODUCT_ID: Readonly<
    Record<number, Readonly<Record<string, string>>>
> = {
    33: PRODUCT_33_CONFIRMED_VARIANT_IMAGES,
};

export function getEffectiveVariantImageMap(
    variants: VariantWithOptionalImages | null | undefined,
    productId?: number | string | null
): Record<string, string> {
    const numericId = productId !== undefined && productId !== null ? Number(productId) : NaN;
    const defaults = Number.isFinite(numericId)
        ? DEFAULT_CONFIRMED_VARIANT_IMAGES_BY_PRODUCT_ID[numericId]
        : undefined;
    const explicit =
        variants?.imagens && typeof variants.imagens === 'object' && !Array.isArray(variants.imagens)
            ? variants.imagens
            : undefined;

    return {
        ...(defaults ?? {}),
        ...(explicit ?? {}),
    };
}

export function resolveVariantImageUrl(
    variants: VariantWithOptionalImages | null | undefined,
    selectedOption: string | null | undefined,
    productId?: number | string | null
): string | null {
    if (typeof selectedOption !== 'string') {
        return null;
    }

    const trimmedOption = selectedOption.trim();
    if (!trimmedOption) return null;

    const visualKey = extractVariantVisualKey(variants?.tipo, trimmedOption);
    const candidates = visualKey && visualKey !== trimmedOption ? [trimmedOption, visualKey] : [trimmedOption];

    const explicitMap =
        variants?.imagens && typeof variants.imagens === 'object' && !Array.isArray(variants.imagens)
            ? variants.imagens
            : null;
    if (explicitMap) {
        for (const candidate of candidates) {
            const found = findMappedImageByCandidate(explicitMap, candidate);
            if (found) {
                return found;
            }
        }
    }

    const numericId = productId !== undefined && productId !== null ? Number(productId) : NaN;
    const defaultMap = Number.isFinite(numericId)
        ? DEFAULT_CONFIRMED_VARIANT_IMAGES_BY_PRODUCT_ID[numericId]
        : undefined;
    if (defaultMap) {
        for (const candidate of candidates) {
            const found = findMappedImageByCandidate(defaultMap, candidate);
            if (found) {
                return found;
            }
        }
    }

    return null;
}

export function sanitizeVariantImageMap(
    variants: Pick<VariantWithOptionalImages, 'tipo' | 'opcoes'>,
    rawImages?: Record<string, string> | null,
    allowedUrls?: readonly string[]
): Record<string, string> | undefined {
    if (!rawImages || typeof rawImages !== 'object' || Array.isArray(rawImages)) {
        return undefined;
    }

    const validVisualKeys = getUniqueVisualVariantKeys(variants);
    const validRawOptions = Array.isArray(variants.opcoes)
        ? variants.opcoes.filter((opt): opt is string => typeof opt === 'string' && opt.trim().length > 0).map((opt) => opt.trim())
        : [];
    const allowedUrlSet = allowedUrls ? new Set(allowedUrls.map((url) => url.trim()).filter(Boolean)) : null;

    const findCanonicalKey = (rawKey: string): string | null => {
        const trimmedKey = rawKey.trim();
        if (!trimmedKey) return null;

        const visualCandidate = extractVariantVisualKey(variants.tipo, trimmedKey);
        const candidates =
            visualCandidate && visualCandidate !== trimmedKey
                ? [trimmedKey, visualCandidate]
                : [trimmedKey];

        for (const candidate of candidates) {
            const lowerCandidate = candidate.toLowerCase();
            const slugCandidate = slugify(candidate);
            for (const visualKey of validVisualKeys) {
                if (
                    visualKey === candidate ||
                    visualKey.toLowerCase() === lowerCandidate ||
                    (slugCandidate && slugify(visualKey) === slugCandidate)
                ) {
                    return visualKey;
                }
            }
        }

        const lowerKey = trimmedKey.toLowerCase();
        const slugKey = slugify(trimmedKey);
        for (const opt of validRawOptions) {
            if (
                opt === trimmedKey ||
                opt.toLowerCase() === lowerKey ||
                (slugKey && slugify(opt) === slugKey)
            ) {
                return opt;
            }
        }

        return null;
    };

    const sanitized: Record<string, string> = {};
    for (const [rawKey, rawUrl] of Object.entries(rawImages)) {
        if (typeof rawUrl !== 'string') continue;
        const trimmedUrl = rawUrl.trim();
        if (!trimmedUrl) continue;
        if (allowedUrlSet && !allowedUrlSet.has(trimmedUrl)) continue;

        const canonicalKey = findCanonicalKey(rawKey);
        if (!canonicalKey) continue;

        sanitized[canonicalKey] = trimmedUrl;
    }

    return Object.keys(sanitized).length > 0 ? sanitized : undefined;
}
