import assert from 'node:assert/strict';
import test from 'node:test';
import { packageFields, parseLogisticsMatrix, resolvePackage, type LogisticsEvidence } from '../lib/merchant-rc/logistics-evidence.ts';

const rows = (state: string, provenance: string, numbers: number[]): LogisticsEvidence[] => packageFields.map((attribute, index) => ({
    id: String(index), attribute, state, provenance, revision: 1, canonical_value: numbers[index],
}));

test('logistics rejects generic and incomplete measurements and prevents simulated evidence from becoming official', () => {
    assert.equal(resolvePackage(rows('approved', 'measured', [0.3, 16, 11, 2]), true), null);
    assert.equal(resolvePackage(rows('approved', 'measured', [0.5, 21, 16, 10]).slice(0, 3), true), null);
    assert.equal(resolvePackage(rows('approved', 'estimated', [0.5, 21, 16, 10]), true), null);
    assert.equal(resolvePackage(rows('draft', 'estimated', [0.5, 21, 16, 10]), true), null);
    assert.equal(resolvePackage(rows('draft', 'estimated', [0.5, 21, 16, 10]), false)?.weightKg, 0.5);
    assert.equal(resolvePackage(rows('approved', 'measured', [0.5, 21, 16, 10]), true)?.weightKg, 0.5);
});

test('logistics matrix requires method for measurement, reference for manufacturer and base description for reference evidence', () => {
    const base = { productId: 22, attribute: 'package_weight', quantity: 550, unit: 'g', source: 'QA', obtainedOn: '2026-12-02' };
    assert.equal(parseLogisticsMatrix([{ ...base, provenance: 'measured' }]), null);
    assert.equal(parseLogisticsMatrix([{ ...base, provenance: 'manufacturer_verified' }]), null);
    assert.equal(parseLogisticsMatrix([{ ...base, provenance: 'base_product_reference' }]), null);
    assert.equal(parseLogisticsMatrix([{ ...base, provenance: 'measured', measurementMethod: 'fixture' }])?.[0]?.quantity, 550);
    assert.equal(parseLogisticsMatrix([{ ...base, provenance: 'base_product_reference', baseProduct: 'fixture' }])?.[0]?.base_product, 'fixture');
});
