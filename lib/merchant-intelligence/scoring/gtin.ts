/** Validação pura de GTIN (GTIN-8/12/13/14, dígito verificador GS1). */
export function normalizeGtin(raw: string | null | undefined): string | null {
    if (raw == null) return null;
    const digits = String(raw).replace(/[\s-]/g, '');
    return digits === '' ? null : digits;
}

export function isValidGtin(raw: string | null | undefined): boolean {
    const gtin = normalizeGtin(raw);
    if (!gtin || !/^\d+$/.test(gtin)) return false;
    if (![8, 12, 13, 14].includes(gtin.length)) return false;
    if (/^0+$/.test(gtin)) return false;
    const digits = gtin.split('').map(Number);
    const check = digits.pop() as number;
    let sum = 0;
    for (let i = digits.length - 1, pos = 0; i >= 0; i--, pos++) {
        sum += digits[i] * (pos % 2 === 0 ? 3 : 1);
    }
    return (10 - (sum % 10)) % 10 === check;
}
