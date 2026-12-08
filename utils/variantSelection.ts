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
