import type { CommercialFormulaEvidence, CommercialPerformanceMetrics } from '../merchant-intelligence/types.ts';

export interface CommercialComparison {
    formulaVersion: string;
    periodStart: string;
    periodEnd: string;
    componentSet: string;
    nominalCoverage: number;
}

export function commercialComparison(
    formulaVersion: string,
    metrics: CommercialPerformanceMetrics | null | undefined,
): CommercialComparison | null {
    const formula = metrics?.formulaEvidence;
    if (!metrics?.periodStart || !metrics.periodEnd || !formula?.componentSet || !formula.nominalCoverage) return null;
    return {
        formulaVersion, periodStart: metrics.periodStart, periodEnd: metrics.periodEnd,
        componentSet: formula.componentSet, nominalCoverage: formula.nominalCoverage,
    };
}

export function isRcCommercialFormula(version: string) {
    return version === 'merchant-comm-2.0' || version === 'merchant-comm-2.1';
}

export function compareCommercialPeriods(previous: CommercialComparison | null, current: CommercialComparison | null): boolean {
    if (!previous || !current || previous.formulaVersion !== current.formulaVersion
        || previous.componentSet !== current.componentSet || previous.nominalCoverage !== current.nominalCoverage
        || previous.periodEnd >= current.periodStart) return false;
    return Date.parse(previous.periodEnd) - Date.parse(previous.periodStart)
        === Date.parse(current.periodEnd) - Date.parse(current.periodStart);
}

export function commercialComparisonGroup(comparison: CommercialComparison | null): string {
    if (!comparison) return '';
    return [comparison.formulaVersion, comparison.periodStart, comparison.periodEnd, comparison.componentSet,
        comparison.nominalCoverage].join(':');
}

export const COMMERCIAL_COMPONENT_LABELS: Record<CommercialFormulaEvidence['components'][number]['id'], string> = {
    ctr: 'CTR no Merchant',
    trend: 'Tendência de impressões',
    cart: 'Adição ao carrinho no GA4',
    category: 'Desempenho relativo na categoria',
};
