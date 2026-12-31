export const BRAND_NAME = 'Gringa Style';
export const BRAND_SUFFIX = ` | ${BRAND_NAME}`;
export const MAX_SEO_TITLE_LENGTH = 60;
export const MAX_SEO_DESCRIPTION_LENGTH = 155;

const TRAILING_DANGLING_TOKENS = new Set([
    'a',
    'as',
    'o',
    'os',
    'e',
    'ou',
    'de',
    'da',
    'do',
    'das',
    'dos',
    'em',
    'no',
    'na',
    'nos',
    'nas',
    'com',
    'sem',
    'para',
    'por',
    'p/',
    '&',
    '+',
    '-',
    '–',
    '—',
    '|',
    '/',
    ':',
    ';',
    ',',
]);

const TITLE_CLAUSE_SEPARATORS = [' & ', ' + ', ' - ', ' – ', ' — ', ' | '];

/**
 * Remove conectores, preposições e pontuação solta ao final de um trecho truncado.
 */
export function stripTrailingDanglingTokens(text: string): string {
    let current = text.replace(/[-–—|/:;,\s]+$/g, '').trim();
    const parts = current.split(/\s+/).filter(Boolean);

    while (parts.length > 1) {
        const last = parts[parts.length - 1].toLowerCase().replace(/[.,;:!?]+$/g, '');
        if (!last || TRAILING_DANGLING_TOKENS.has(last)) {
            parts.pop();
        } else {
            break;
        }
    }

    current = parts.join(' ').replace(/[-–—|/:;,\s]+$/g, '').trim();
    return current;
}

/**
 * Normaliza o nome do produto para uso em meta tags SEO, evitando duplicação da marca
 * quando "Gringa Style" aparece no meio ou nas pontas sem destruir collabs (ex: "Gringa Style & Oudopanda").
 */
export function normalizeProductNameForSEO(nome: string): {
    cleanName: string;
    brandAlreadyInName: boolean;
} {
    const base = (nome || '').split('---')[0].replace(/\s+/g, ' ').trim();
    if (!base) {
        return { cleanName: '', brandAlreadyInName: false };
    }

    const isCollab =
        /\bgringa\s+style\b\s*(?:&|x|\+|\/)\s*\S|\S\s*(?:&|x|\+|\/)\s*\bgringa\s+style\b/i.test(base);
    if (isCollab) {
        return { cleanName: base, brandAlreadyInName: true };
    }

    const stripped = base
        .replace(/\s*[|\-–—]\s*gringa\s+style\s*$/i, '')
        .replace(/^\s*gringa\s+style\s*[|\-–—]\s*/i, '')
        .replace(/\s+\bgringa\s+style\b\s*[-–—|]\s+/gi, ' ')
        .replace(/\bgringa\s+style\b/gi, ' ')
        .replace(/\s*[-–—|]\s*[-–—|]\s*/g, ' - ')
        .replace(/^[\s\-–—|,;:]+|[\s\-–—|,;:]+$/g, '')
        .replace(/\s+/g, ' ')
        .trim();

    if (stripped.length < 3) {
        return {
            cleanName: base,
            brandAlreadyInName: /\bgringa\s+style\b/i.test(base),
        };
    }

    return { cleanName: stripped, brandAlreadyInName: false };
}

/**
 * Trunca texto respeitando limites de palavra e removendo conectores finais soltos antes de anexar "…".
 */
export function truncateAtWord(text: string, max = MAX_SEO_DESCRIPTION_LENGTH): string {
    const normalized = (text || '').replace(/\s+/g, ' ').trim();
    if (normalized.length <= max) return normalized;

    const limit = Math.max(1, max - 1);
    const lastSpace = normalized.lastIndexOf(' ', limit);
    const rawCut = lastSpace > 0 ? normalized.slice(0, lastSpace) : normalized.slice(0, limit);
    const cleaned = stripTrailingDanglingTokens(rawCut);
    const finalCut = cleaned || rawCut.trimEnd();
    return `${finalCut}…`;
}

/**
 * Reduz o título para caber no limite da SERP priorizando cortes naturais em separadores de cláusula
 * ou limite de palavra, sem reticências nem palavras cortadas ao meio.
 */
export function truncateTitleText(text: string, maxLength: number): string {
    const normalized = (text || '').replace(/\s+/g, ' ').trim();
    if (normalized.length <= maxLength) return normalized;

    const minClauseLength = Math.max(24, Math.floor(maxLength * 0.6));
    let bestClausePrefix = '';

    for (const sep of TITLE_CLAUSE_SEPARATORS) {
        let searchFrom = 0;
        while (searchFrom < normalized.length) {
            const idx = normalized.indexOf(sep, searchFrom);
            if (idx === -1) break;
            if (idx >= minClauseLength && idx <= maxLength) {
                const candidate = stripTrailingDanglingTokens(normalized.slice(0, idx));
                if (candidate.length > bestClausePrefix.length && candidate.length <= maxLength) {
                    bestClausePrefix = candidate;
                }
            }
            searchFrom = idx + sep.length;
        }
    }

    if (bestClausePrefix) {
        return bestClausePrefix;
    }

    const lastSpace = normalized.lastIndexOf(' ', maxLength);
    if (lastSpace > 0) {
        const cleaned = stripTrailingDanglingTokens(normalized.slice(0, lastSpace));
        if (cleaned) return cleaned;
    }

    return normalized.slice(0, maxLength).trimEnd();
}

/**
 * Formata o título SEO respeitando o limite de 60 caracteres da SERP do Google sem cortar palavras ou duplicar a marca.
 */
export function formatSEOTitle(
    nome: string,
    precoFormatado: string,
    emEstoque: boolean,
    prontaEntrega: boolean
): string {
    const { cleanName, brandAlreadyInName } = normalizeProductNameForSEO(nome);
    if (!cleanName) return BRAND_NAME;

    const suffix = brandAlreadyInName ? '' : BRAND_SUFFIX;
    const estoqueBadge = !emEstoque
        ? 'Indisponível'
        : prontaEntrega
          ? 'Pronta Entrega'
          : 'Sob Encomenda';

    if (!emEstoque) {
        const unavailableWithBadge = `${cleanName} | ${estoqueBadge}${suffix}`;
        if (unavailableWithBadge.length <= MAX_SEO_TITLE_LENGTH) return unavailableWithBadge;
    }

    if (emEstoque && prontaEntrega && precoFormatado) {
        const readyWithPrice = `${cleanName} - R$ ${precoFormatado} | Pronta Entrega${suffix}`;
        if (readyWithPrice.length <= MAX_SEO_TITLE_LENGTH) return readyWithPrice;
    }

    if (emEstoque && precoFormatado) {
        const candidateWithPrice = `${cleanName} - R$ ${precoFormatado}${suffix}`;
        if (candidateWithPrice.length <= MAX_SEO_TITLE_LENGTH) return candidateWithPrice;
    }

    const candidateWithBadge = `${cleanName} | ${estoqueBadge}${suffix}`;
    if (candidateWithBadge.length <= MAX_SEO_TITLE_LENGTH) return candidateWithBadge;

    const candidatePlain = `${cleanName}${suffix}`;
    if (candidatePlain.length <= MAX_SEO_TITLE_LENGTH) return candidatePlain;

    const maxNameLen = Math.max(10, MAX_SEO_TITLE_LENGTH - suffix.length);
    return `${truncateTitleText(cleanName, maxNameLen)}${suffix}`;
}

/**
 * Formata a meta description do produto com nome limpo, preço, condições comerciais e resumo sem corte artificial.
 */
export function formatSEODescription(params: {
    nome: string;
    precoFormatado: string;
    estoqueTexto: string;
    descricao?: string | null;
    maxLength?: number;
}): string {
    const maxLength = params.maxLength ?? MAX_SEO_DESCRIPTION_LENGTH;
    const { cleanName } = normalizeProductNameForSEO(params.nome);
    const displayName =
        cleanName.length > 48
            ? truncateTitleText(cleanName, 48)
            : cleanName || (params.nome || '').trim();

    const descricaoLimpa = (params.descricao ?? '')
        .replace(/<[^>]*>?/gm, '')
        .replace(/\s+/g, ' ')
        .trim();

    const lead = params.precoFormatado ? `${displayName} por R$ ${params.precoFormatado}.` : `${displayName}.`;
    const commercialFull = `${params.estoqueTexto}, PIX com desconto e até 12x no cartão.`;
    const base = `${lead} ${commercialFull}`.replace(/\s+/g, ' ').trim();

    if (base.length <= maxLength) {
        if (descricaoLimpa && maxLength - base.length >= 30) {
            return truncateAtWord(`${base} ${descricaoLimpa}`, maxLength);
        }
        return base;
    }

    const shortBase = `${lead} ${params.estoqueTexto}, PIX com desconto e até 12x.`.replace(/\s+/g, ' ').trim();
    if (shortBase.length <= maxLength) {
        return shortBase;
    }

    return truncateAtWord(shortBase, maxLength);
}
