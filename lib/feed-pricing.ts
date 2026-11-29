export function buildSalePriceEffectiveDate(
    inicio?: string | null,
    fim?: string | null,
    now = Date.now()
): string | null {
    if (!fim) return null;
    const end = new Date(fim);
    if (Number.isNaN(end.getTime())) return null;

    let start: Date;
    if (inicio) {
        const parsedStart = new Date(inicio);
        if (Number.isNaN(parsedStart.getTime())) return null;
        start = parsedStart;
    } else {
        start = new Date(now);
        if (Number.isNaN(start.getTime())) return null;
    }

    if (end.getTime() <= start.getTime()) return null;

    const formatIso = (d: Date) => `${d.toISOString().split('.')[0]}Z`;
    return `${formatIso(start)}/${formatIso(end)}`;
}
