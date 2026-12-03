import type { CollectedMetricRow } from './collector-contract.ts';

export function summarizeSearchRows(rows: readonly CollectedMetricRow[]) {
    const clicks = rows.every((row) => row.metrics.clicks != null) && rows.length > 0
        ? rows.reduce((sum, row) => sum + row.metrics.clicks!, 0) : null;
    const impressions = rows.every((row) => row.metrics.impressions != null) && rows.length > 0
        ? rows.reduce((sum, row) => sum + row.metrics.impressions!, 0) : null;
    const position = impressions && rows.every((row) => row.metrics.impressions === 0 || row.metrics.position != null)
        ? rows.reduce((sum, row) => sum + (row.metrics.impressions ?? 0) * (row.metrics.position ?? 0), 0) / impressions : null;
    return { clicks, impressions, ctr: impressions && clicks !== null ? clicks / impressions : null, position };
}

export function classifySearchPage(page: string) {
    try {
        const parsed = new URL(page);
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
        const path = parsed.pathname.replace(/\/+$/, '') || '/';
        const kind = /^\/(?:produto|categoria)(?:\/|$)|^\/loja$/.test(path)
            ? 'commercial' : 'institutional';
        return { scheme: parsed.protocol.slice(0, -1), kind, canonicalCandidate: `${parsed.hostname.replace(/^www\./, '')}${path}` };
    } catch { return null; }
}

function group<T>(values: readonly T[], key: (value: T) => string | undefined) {
    const groups = new Map<string, T[]>();
    for (const value of values) {
        const name = key(value);
        if (!name) continue;
        const existing = groups.get(name);
        if (existing) existing.push(value);
        else groups.set(name, [value]);
    }
    return groups;
}

export function searchTrend(rows: readonly CollectedMetricRow[], granularity: 'daily' | 'weekly' | 'monthly') {
    return [...group(rows, (row) => {
        if (granularity === 'daily') return row.date;
        if (granularity === 'monthly') return row.date.slice(0, 7);
        const date = new Date(`${row.date}T00:00:00Z`);
        date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
        return date.toISOString().slice(0, 10);
    })].sort(([left], [right]) => left.localeCompare(right)).map(([period, groupRows]) => ({
        period, observedDays: groupRows.length, ...summarizeSearchRows(groupRows),
    }));
}

export interface SearchEvidence {
    daily?: readonly CollectedMetricRow[];
    previousDaily?: readonly CollectedMetricRow[];
    pages?: readonly CollectedMetricRow[];
    previousPages?: readonly CollectedMetricRow[];
    queries?: readonly CollectedMetricRow[];
    queryPages?: readonly CollectedMetricRow[];
    catalogPages?: readonly string[];
}

export function analyzeSearchConsole(evidence: SearchEvidence) {
    const totals = summarizeSearchRows(evidence.daily ?? []);
    const previous = summarizeSearchRows(evidence.previousDaily ?? []);
    const queries = [...group(evidence.queries ?? [], (row) => row.dimensions.query)]
        .map(([query, rows]) => ({ query, ...summarizeSearchRows(rows) }));
    const opportunities = queries.flatMap((query) => {
        if (query.impressions === null || query.impressions < 100 || query.ctr === null) return [];
        const reasons: string[] = [];
        if (totals.ctr !== null && query.ctr < totals.ctr * 0.5) reasons.push('ctr_below_property_observed');
        if (query.position !== null && query.position >= 5 && query.position <= 20) reasons.push('position_5_to_20');
        return reasons.length ? [{ ...query, reasons }] : [];
    }).sort((a, b) => (b.impressions ?? 0) - (a.impressions ?? 0)).slice(0, 25);

    const currentPages = group(evidence.pages ?? [], (row) => row.dimensions.page);
    const olderPages = group(evidence.previousPages ?? [], (row) => row.dimensions.page);
    const pageChanges = [...currentPages].map(([page, rows]) => {
        const current = summarizeSearchRows(rows);
        const older = summarizeSearchRows(olderPages.get(page) ?? []);
        const impressionsChange = current.impressions === null || older.impressions === null || older.impressions < 50
            ? null : (current.impressions - older.impressions) / older.impressions;
        return { page, ...classifySearchPage(page), current, previous: older, impressionsChange };
    }).sort((a, b) => Math.abs(b.impressionsChange ?? 0) - Math.abs(a.impressionsChange ?? 0));

    const pageVariants = [...group(pageChanges, (item) => item.canonicalCandidate)]
        .flatMap(([candidate, pages]) => pages.length > 1 ? [{ candidate, pages: pages.map((item) => item.page) }] : []);

    const cannibalizationHypotheses = [...group(evidence.queryPages ?? [], (row) => row.dimensions.query)]
        .flatMap(([query, rows]) => {
            const pages = [...group(rows, (row) => row.dimensions.page)]
                .map(([page, pageRows]) => ({ page, ...summarizeSearchRows(pageRows) }))
                .filter((page) => classifySearchPage(page.page)?.kind === 'commercial' && (page.impressions ?? 0) >= 50)
                .sort((a, b) => (b.impressions ?? 0) - (a.impressions ?? 0))
                .slice(0, 5);
            if (new Set(pages.map((page) => classifySearchPage(page.page)?.canonicalCandidate)).size < 2) return [];
            return [{ query, pages, state: 'hypothesis' as const }];
        }).slice(0, 25);
    const observedCanonicalPages = new Set([...currentPages.keys()]
        .map((page) => classifySearchPage(page)?.canonicalCandidate));
    const pagesWithoutObservedVisibility = evidence.pages === undefined ? null : (evidence.catalogPages ?? []).filter((page) => {
        const candidate = classifySearchPage(page)?.canonicalCandidate;
        return candidate ? !observedCanonicalPages.has(candidate) : !currentPages.has(page);
    });

    return {
        totals, previous, opportunities, pageChanges, pageVariants, cannibalizationHypotheses, pagesWithoutObservedVisibility,
        trends: {
            daily: searchTrend(evidence.daily ?? [], 'daily'),
            weekly: searchTrend(evidence.daily ?? [], 'weekly'),
            monthly: searchTrend(evidence.daily ?? [], 'monthly'),
        },
        coverage: 'provider_observed',
        interpretation: 'anonymous_queries_and_unreturned_rows_are_not_measured',
    };
}
