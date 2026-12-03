import {
    estimateItemWeightKg, getShippingFallback, isMaskName, ShippingInputError,
    type ShippingQuoteOption,
} from '../shipping-rates.ts';

export interface CanonicalCartLine { productId: number; quantity: number }
export interface CanonicalPackage { weightKg: number; lengthCm: number; widthCm: number; heightCm: number }
export interface CarrierPackage { weight: number; length: number; width: number; height: number; originCep: string }

export class ManualShippingRequired extends ShippingInputError {
    constructor() {
        super('O frete deste pedido precisa de cotação manual pelo WhatsApp.', 422);
    }
}

/** The public API and checkout submit the same cart as items, IDs, or a single ID. */
export function parseCanonicalCart(input: { items?: unknown; product_ids?: unknown; product_id?: unknown }) {
    let rows: unknown[];
    if (Array.isArray(input.items) && input.items.length > 0) rows = input.items;
    else if (Array.isArray(input.product_ids) && input.product_ids.length > 0) {
        rows = input.product_ids.map((produto_id: unknown) => ({ produto_id, quantidade: 1 }));
    } else if (input.product_id != null) rows = [{ produto_id: input.product_id, quantidade: 1 }];
    else throw new ManualShippingRequired();

    if (rows.length > 99) throw new ManualShippingRequired();
    const quantities = new Map<number, number>();
    let total = 0;
    for (const row of rows) {
        if (!row || typeof row !== 'object' || Array.isArray(row)) throw new ShippingInputError('Item inválido para cotação.');
        const { produto_id: productId, quantidade = 1 } = row as Record<string, unknown>;
        if (typeof productId !== 'number' || !Number.isSafeInteger(productId) || productId < 1 ||
            typeof quantidade !== 'number' || !Number.isSafeInteger(quantidade) || quantidade < 1) {
            throw new ShippingInputError('Produto ou quantidade inválida para cotação.');
        }
        total += quantidade;
        if (total > 99) throw new ManualShippingRequired();
        quantities.set(productId, (quantities.get(productId) ?? 0) + quantidade);
    }
    return Array.from(quantities, ([productId, quantity]) => ({ productId, quantity }));
}

type PackageSource = 'approved_evidence' | 'estimated_catalog_weight' | 'assembled_packages';
export interface PublicPackagePlan { parcel: CarrierPackage; source: PackageSource; confirmed: boolean }

export function planPublicPackage(
    cart: readonly CanonicalCartLine[],
    products: readonly { id: number; nome: string | null }[],
    approved: ReadonlyMap<number, CanonicalPackage>,
    origins: { standard: string; masks: string },
): PublicPackagePlan {
    const names = new Map(products.map((product) => [product.id, product.nome]));
    const postingOrigins = new Set<string>();
    let units = 0;
    let suppliedPackageCount = 0;
    let weight = 0;
    let length = 0;
    let width = 0;
    let height = 0;

    for (const { productId, quantity } of cart) {
        if (!names.has(productId)) throw new ShippingInputError('Produto não encontrado.', 404);
        const name = names.get(productId) ?? '';
        postingOrigins.add(isMaskName(name) ? origins.masks : origins.standard);
        units += quantity;
        const pkg = approved.get(productId);
        if (pkg) {
            suppliedPackageCount += quantity;
            weight += pkg.weightKg * quantity;
            length = Math.max(length, pkg.lengthCm);
            width = Math.max(width, pkg.widthCm);
            height += pkg.heightCm * quantity;
        } else {
            const estimatedWeight = estimateItemWeightKg(name);
            if (name.trim() === '' || !Number.isFinite(estimatedWeight) || estimatedWeight <= 0) throw new ManualShippingRequired();
            weight += estimatedWeight * quantity;
            length = Math.max(length, Math.round(20 + estimatedWeight * 3));
            width = Math.max(width, Math.round(15 + estimatedWeight * 2));
            height += Math.max(15, Math.round(15 + estimatedWeight * 2)) * quantity;
        }
    }

    const [originCep] = postingOrigins;
    if (postingOrigins.size !== 1 || !/^\d{8}$/.test(originCep)) throw new ManualShippingRequired();

    // Conservative storefront envelope. Over-limit shipments require a packing decision.
    const parcel = {
        weight: Math.max(0.3, weight),
        length: Math.max(24, Math.ceil(length)),
        width: Math.max(16, Math.ceil(width)),
        height: Math.max(15, Math.ceil(height)),
        originCep,
    };
    if (parcel.weight > 30 || Math.max(parcel.length, parcel.width, parcel.height) > 100 ||
        parcel.length + parcel.width + parcel.height > 200) throw new ManualShippingRequired();

    const source: PackageSource = suppliedPackageCount < units ? 'estimated_catalog_weight'
        : units > 1 ? 'assembled_packages' : 'approved_evidence';
    const confirmed = units === 1 && suppliedPackageCount === 1 && parcel.weight === weight &&
        parcel.length === length && parcel.width === width && parcel.height === height;
    return { parcel, source, confirmed };
}

export function annotatePublicShipping(options: ShippingQuoteOption[], provider: 'superfrete' | 'correios', plan: PublicPackagePlan | null) {
    return options.map((option) => {
        const providerAnswered = option.is_estimate === false;
        const confirmed = Boolean(plan?.confirmed);
        return {
            ...option,
            is_estimate: !providerAnswered || !confirmed,
            tariff_source: providerAnswered ? provider : 'fallback',
            package_source: plan?.source ?? 'unknown',
            package_reliability: plan ? confirmed ? 'confirmed' : 'hypothetical' : 'unknown',
            shipping_quote_kind: providerAnswered
                ? confirmed ? 'confirmed_package' : 'hypothetical_package'
                : 'estimated_fallback',
        };
    });
}

export function publicShippingFallback(country: string, postal: string, plan: PublicPackagePlan | null = null) {
    return annotatePublicShipping(getShippingFallback(country, postal, plan?.parcel.weight),
        country === 'BR' ? 'superfrete' : 'correios', plan);
}
