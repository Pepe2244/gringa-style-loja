export const packageFields = ['package_weight', 'package_length', 'package_width', 'package_height'] as const;
const attributes = new Set([
    ...packageFields, 'product_weight', 'product_length', 'product_width', 'product_height',
    'production_min', 'production_max', 'dispatch_min', 'dispatch_max', 'transit_min', 'transit_max',
]);
const provenance = new Set(['measured', 'manufacturer_verified', 'retailer_reference', 'base_product_reference', 'estimated', 'unknown']);
export const validUuid = (id: unknown): id is string => typeof id === 'string' && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id);
export const validProductId = (id: unknown): id is number => typeof id === 'number' && Number.isSafeInteger(id) && id > 0;
export const logisticsText = (value: unknown, max: number) => typeof value === 'string' && value.trim().length <= max ? value.trim() || null : null;
const record = (value: unknown): Record<string, unknown> | null =>
    value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const sourceValue = (row: Record<string, unknown>, name: string, max: number) => logisticsText(row[name], max);

export function parseLogisticsMatrix(value: unknown) {
    if (!Array.isArray(value) || value.length < 1 || value.length > 40) return null;
    const rows = [];
    for (const raw of value) {
        const row = record(raw);
        if (!row || !validProductId(row.productId) || typeof row.attribute !== 'string' || !attributes.has(row.attribute)
            || typeof row.provenance !== 'string' || !provenance.has(row.provenance)) return null;
        const source = sourceValue(row, 'source', 180);
        const obtainedOn = sourceValue(row, 'obtainedOn', 10);
        const unit = sourceValue(row, 'unit', 16);
        const quantity = row.quantity ?? null;
        if (!source || !obtainedOn || !/^\d{4}-\d{2}-\d{2}$/.test(obtainedOn)
            || typeof quantity === 'number' && !Number.isFinite(quantity)
            || quantity !== null && typeof quantity !== 'number') return null;
        const reference = sourceValue(row, 'reference', 500);
        const baseProduct = sourceValue(row, 'baseProduct', 180);
        const method = sourceValue(row, 'measurementMethod', 160);
        if ((row.provenance === 'base_product_reference' && !baseProduct) ||
            (row.provenance === 'measured' && !method) || (row.provenance === 'manufacturer_verified' && !reference)) return null;
        rows.push({
            product_id: row.productId, attribute: row.attribute, provenance: row.provenance,
            quantity, unit, source, reference, obtained_on: obtainedOn, base_product: baseProduct,
            measurement_method: method, notes: sourceValue(row, 'notes', 800),
        });
    }
    return rows;
}

export interface LogisticsEvidence {
    id: string; attribute: string; state: string; provenance: string; revision: number;
    canonical_value: number | string | null;
}
function packageCandidates(evidence: LogisticsEvidence[], approved: boolean) {
    return evidence.filter((row) => approved
        ? isApprovedLogisticsEvidence(row)
        : ['draft', 'in_review'].includes(row.state) && row.canonical_value != null);
}

export function isApprovedLogisticsEvidence(row: LogisticsEvidence) {
    return row.state === 'approved' && ['measured', 'manufacturer_verified'].includes(row.provenance);
}

export function resolvePackage(evidence: LogisticsEvidence[], approved: boolean) {
    const candidates = packageCandidates(evidence, approved);
    const selected = packageFields.map((key) => candidates.find(({ attribute }) => attribute === key));
    const [weightKg, lengthCm, widthCm, heightCm] = selected.map((row) => Number(row?.canonical_value));
    if ([weightKg, lengthCm, widthCm, heightCm].some((value) => !Number.isFinite(value) || value <= 0)) return null;
    if (weightKg === 0.3 && lengthCm === 16 && widthCm === 11 && heightCm === 2) return null;
    return { weightKg, lengthCm, widthCm, heightCm, provenance: selected.map((row) => row?.id + ':' + row?.revision) };
}

export function projectApprovedLogistics<T extends object>(product: T, evidence: LogisticsEvidence[]) {
    const approved = evidence.filter(isApprovedLogisticsEvidence);
    const value = (attribute: string) => {
        const row = approved.find((candidate) => candidate.attribute === attribute);
        if (row?.canonical_value == null) return null;
        const number = Number(row.canonical_value);
        return Number.isFinite(number) && number >= 0 ? number : null;
    };
    const weight = value('package_weight');
    const length = value('package_length');
    const width = value('package_width');
    const height = value('package_height');
    const genericPackage = weight === 0.3 && length === 16 && width === 11 && height === 2;
    const handling = (bound: 'min' | 'max') => {
        const production = value('production_' + bound);
        const dispatch = value('dispatch_' + bound);
        return production === null || dispatch === null ? null : production + dispatch;
    };
    const minHandling = handling('min');
    const maxHandling = handling('max');
    const handlingComplete = minHandling !== null && maxHandling !== null;
    return {
        ...product,
        weight: genericPackage || !weight ? null : weight,
        shipping_length: genericPackage || !length ? null : length,
        shipping_width: genericPackage || !width ? null : width,
        shipping_height: genericPackage || !height ? null : height,
        ...(handlingComplete ? { min_handling_time: minHandling, max_handling_time: maxHandling } : {}),
        min_transit_time: value('transit_min'),
        max_transit_time: value('transit_max'),
    };
}
