export const PILOT_ZERO_SHIPPING_LABEL = 'Frete grátis (teste piloto)';

export function computeInfinitePayDiscountCents(
    totalCents: number,
    discountPercent: number
): number {
    if (
        !Number.isSafeInteger(totalCents) ||
        totalCents <= 0 ||
        !Number.isFinite(discountPercent) ||
        discountPercent <= 0 ||
        discountPercent >= 100
    ) {
        return 0;
    }

    const basisPoints = Math.round(discountPercent * 100);
    if (basisPoints <= 0 || basisPoints >= 10_000) {
        return 0;
    }

    // InfinitePay trunca frações de centavo no cálculo do desconto percentual:
    // ex.: 11380 * 4,39% = 499,582 -> 499 centavos (R$ 108,81);
    //      11380 * 4,40% = 500,720 -> 500 centavos (R$ 108,80).
    return Math.floor((totalCents * basisPoints) / 10_000);
}

export function computeInfinitePayDiscountedTotalCents(
    totalCents: number,
    discountPercent: number
): number {
    return totalCents - computeInfinitePayDiscountCents(totalCents, discountPercent);
}

export function deriveCatalogPixDiscountPercent(
    cardTotalCents: number,
    pixTotalCents: number
): number | null {
    if (
        !Number.isSafeInteger(cardTotalCents) ||
        !Number.isSafeInteger(pixTotalCents) ||
        cardTotalCents <= 0 ||
        pixTotalCents <= 0 ||
        pixTotalCents > cardTotalCents
    ) {
        return null;
    }

    if (pixTotalCents === cardTotalCents) {
        return 0;
    }

    const targetDiscountCents = cardTotalCents - pixTotalCents;
    const basisPoints = Math.floor(
        (targetDiscountCents * 10_000 + cardTotalCents - 1) / cardTotalCents
    );

    if (basisPoints < 1 || basisPoints > 9999) {
        return null;
    }

    if (Math.floor((cardTotalCents * basisPoints) / 10_000) !== targetDiscountCents) {
        return null;
    }

    return basisPoints / 100;
}
