import { diagnoseProductShipping } from '../merchant-intelligence/shipping/diagnostic.ts';
import type { ProductShippingInput, ShippingPolicyLookup } from '../merchant-intelligence/shipping/types.ts';
import type { ApprovedLogisticsByProduct } from './logistics-evidence-store.ts';
import { projectApprovedLogistics } from './logistics-evidence.ts';

export function diagnoseApprovedLogistics(
    product: ProductShippingInput,
    policies: ShippingPolicyLookup,
    nowIso: string,
    approvedLogistics?: ApprovedLogisticsByProduct,
) {
    const projection = approvedLogistics ? projectApprovedLogistics(product, approvedLogistics[product.id] ?? []) : product;
    const diagnostic = diagnoseProductShipping(projection, policies, { nowIso });
    if (approvedLogistics) {
        diagnostic.notes.push(diagnostic.hasRealPackage
            ? 'Peso e dimensões da embalagem vêm de evidências logísticas aprovadas.'
            : 'A embalagem ainda tem atributos sem evidência logística aprovada.');
    }
    return diagnostic;
}
