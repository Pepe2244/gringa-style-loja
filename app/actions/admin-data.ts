'use server';

import { revalidatePath, revalidateTag, updateTag } from 'next/cache';
import { isAdminAuthenticated } from '@/lib/admin-auth';
import { getActiveCampaign } from '@/lib/campaign-service';
import { createSupabaseAdminClient } from '@/lib/supabase-admin';
import { clearProductServiceCache, isColumnMissingError } from '@/lib/product-service';
import { submitToIndexNow } from '@/lib/indexnow';
import {
    BRAZIL_SHIPPING_REGIONS,
    isValidGtin,
    MERCHANT_AGE_GROUPS,
    MERCHANT_AVAILABILITIES,
    MERCHANT_COLUMNS,
    MERCHANT_CONDITIONS,
    MERCHANT_GENDERS,
    MERCHANT_SHIPPING_MODES,
    validateMerchantCatalog,
    type MerchantCatalogDiagnostic,
    type MerchantProductInput,
    type MerchantShippingMode,
    type ShippingPolicyRecord,
    type ShippingPolicyRegionalRate,
} from '@/lib/merchant';
import {
    compareLegacyAndModernFeeds,
    type MerchantFeedDiffReport,
} from '@/lib/merchant-diff';
import {
    enqueueAndRunMerchantReadOnlySync,
    getMerchant3AlphaOverview,
    saveMerchantIntegrationSettings,
    transitionMerchantIssueStatus,
    type SaveIntegrationInput,
} from '@/lib/merchant-sync-runner';
import { siteConfig } from '@/lib/site-config';
import type { Product } from '@/types';
import type { Json } from '@/types/database.types';
import { applyProntaEntregaToTags } from '@/utils/productAvailability';
import { getCanonicalProductSlug } from '@/utils/slugify';

type AdminResult<T = undefined> =
    | { success: true; data: T }
    | { success: false; error: string; code?: string };

async function runAdmin<T>(operation: (client: ReturnType<typeof createSupabaseAdminClient>) => Promise<T>): Promise<AdminResult<T>> {
    if (!await isAdminAuthenticated()) return { success: false, error: 'Não autorizado.' };

    try {
        const data = await operation(createSupabaseAdminClient());
        return { success: true, data };
    } catch (error) {
        console.error('Erro em operação administrativa:', error);
        let errorMessage = 'Erro interno.';
        if (error instanceof Error) {
            errorMessage = error.message;
        } else if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') {
            errorMessage = error.message;
        }
        return {
            success: false,
            error: errorMessage,
            ...(error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? { code: error.code } : {})
        };
    }
}

function positiveId(value: number) {
    if (!Number.isSafeInteger(value) || value <= 0) throw new Error('Identificador inválido.');
    return value;
}

function record(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Dados inválidos.');
    return value as Record<string, unknown>;
}

function text(value: unknown, name: string, maxLength: number, allowEmpty = false): string {
    if (typeof value !== 'string' || value.length > maxLength || (!allowEmpty && !value.trim())) {
        throw new Error(`${name} inválido.`);
    }
    return value.trim();
}

function numberValue(value: unknown, name: string, min = 0, max = 1_000_000): number {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
        throw new Error(`${name} inválido.`);
    }
    return value;
}

function booleanValue(value: unknown, name: string): boolean {
    if (typeof value !== 'boolean') throw new Error(`${name} inválido.`);
    return value;
}

function safeUrl(value: unknown, name: string, optional = false): string | null {
    if (value == null && optional) return null;
    const input = text(value, name, 2048);
    if (input.startsWith('/') && !input.startsWith('//')) {
        return input;
    }
    let url: URL;
    try {
        url = new URL(input);
    } catch {
        throw new Error(`${name} inválido.`);
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error(`${name} deve usar HTTP ou HTTPS.`);
    return input;
}

function optionalDateIso(value: unknown, name: string): string | null {
    if (value == null) return null;
    if (typeof value !== 'string') throw new Error(`${name} inválida.`);
    const trimmed = value.trim();
    if (!trimmed) return null;
    const timestamp = Date.parse(trimmed);
    if (!Number.isFinite(timestamp)) {
        throw new Error(`${name} inválida.`);
    }
    return new Date(timestamp).toISOString();
}

function optionalText(value: unknown, name: string, maxLength: number): string | null {
    if (value == null) return null;
    if (typeof value !== 'string') throw new Error(`${name} inválido.`);
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (trimmed.length > maxLength) throw new Error(`${name} inválido.`);
    return trimmed;
}

function optionalEnum<T extends string>(value: unknown, name: string, allowed: readonly T[]): T | null {
    if (value == null) return null;
    if (typeof value !== 'string') throw new Error(`${name} inválido.`);
    const trimmed = value.trim().toLowerCase();
    if (!trimmed) return null;
    if (!(allowed as readonly string[]).includes(trimmed)) {
        throw new Error(`${name} inválido.`);
    }
    return trimmed as T;
}

function optionalInt(value: unknown, name: string, min: number, max: number): number | null {
    if (value == null) return null;
    if (typeof value === 'string' && !value.trim()) return null;
    if (typeof value !== 'number' && typeof value !== 'string') {
        throw new Error(`${name} inválido.`);
    }
    const num = typeof value === 'number' ? value : Number(value.trim());
    if (!Number.isInteger(num) || num < min || num > max) {
        throw new Error(`${name} inválido.`);
    }
    return num;
}

function optionalPositiveNumber(value: unknown, name: string, max: number): number | null {
    if (value == null) return null;
    if (typeof value === 'string' && !value.trim()) return null;
    if (typeof value !== 'number' && typeof value !== 'string') {
        throw new Error(`${name} inválido.`);
    }
    const num = typeof value === 'number' ? value : Number(value.trim());
    if (!Number.isFinite(num) || num <= 0 || num > max) {
        throw new Error(`${name} inválido.`);
    }
    return num;
}

function optionalNonNegativeNumber(value: unknown, name: string, max: number): number | null {
    if (value == null) return null;
    if (typeof value === 'string' && !value.trim()) return null;
    if (typeof value !== 'number' && typeof value !== 'string') {
        throw new Error(`${name} inválido.`);
    }
    const num = typeof value === 'number' ? value : Number(value.trim().replace(',', '.'));
    if (!Number.isFinite(num) || num < 0 || num > max) {
        throw new Error(`${name} inválido.`);
    }
    return Math.round(num * 100) / 100;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function optionalUuid(value: unknown, name: string): string | null {
    if (value == null) return null;
    if (typeof value !== 'string') throw new Error(`${name} inválido.`);
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (!UUID_REGEX.test(trimmed)) {
        throw new Error(`${name} inválido.`);
    }
    return trimmed.toLowerCase();
}

function optionalBoolean(value: unknown, name: string): boolean | null {
    if (value == null) return null;
    if (typeof value !== 'boolean') throw new Error(`${name} inválido.`);
    return value;
}

const VARIANT_VIDEO_URL_REGEX = /\.(mp4|webm|mov|ogg|avi|mkv)($|\?)/i;

function validateVariantImages(value: unknown): Record<string, string> | undefined {
    if (value == null) return undefined;
    if (typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('Mapa de imagens de variantes inválido.');
    }
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length > 50) {
        throw new Error('Mapa de imagens de variantes inválido.');
    }

    const sanitized: Record<string, string> = {};
    for (const [rawKey, rawUrl] of entries) {
        if (rawUrl == null || rawUrl === '') continue;
        const key = text(rawKey, 'Opção de imagem da variante', 100);
        if (typeof rawUrl !== 'string') {
            throw new Error('URL de imagem da variante inválida.');
        }
        const url = rawUrl.trim();
        if (!url) continue;
        if (
            url.length > 1000 ||
            (!url.startsWith('http://') && !url.startsWith('https://') && !url.startsWith('/')) ||
            VARIANT_VIDEO_URL_REGEX.test(url) ||
            /^(?:data|blob|javascript):/i.test(url)
        ) {
            throw new Error('URL de imagem da variante inválida.');
        }
        sanitized[key] = url;
    }

    return Object.keys(sanitized).length > 0 ? sanitized : undefined;
}

function validateVariants(value: unknown): { tipo: string; opcoes: string[]; imagens?: Record<string, string> } | null {
    if (value == null) return null;
    if (typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('Variantes inválidas.');
    }
    const obj = value as Record<string, unknown>;
    const tipo = text(obj.tipo, 'Tipo da variante', 80);
    if (!Array.isArray(obj.opcoes) || obj.opcoes.length === 0 || obj.opcoes.length > 50) {
        throw new Error('Opções de variante inválidas.');
    }
    const opcoes = obj.opcoes.map((opt) => text(opt, 'Opção de variante', 80));
    const imagens = validateVariantImages(obj.imagens);
    return imagens ? { tipo, opcoes, imagens } : { tipo, opcoes };
}

function isMissingRelationOrColumnError(error: unknown): boolean {
    if (isColumnMissingError(error)) return true;
    if (!error || typeof error !== 'object') return false;
    const err = error as { code?: unknown; message?: unknown; details?: unknown };
    const code = typeof err.code === 'string' ? err.code : '';
    if (code === '42703' || code === '42P01' || code === 'PGRST204' || code === 'PGRST205') {
        return true;
    }
    const combined = [err.message, err.details]
        .filter((part): part is string => typeof part === 'string')
        .join(' ')
        .toLowerCase();
    return (
        combined.includes('schema cache') ||
        combined.includes('does not exist') ||
        combined.includes('could not find')
    );
}

export type MerchantSchemaStatus = {
    ready: boolean;
    missingMigration: boolean;
    missingLogisticsMigration: boolean;
    missingColumns: string[];
    message: string;
};

const MERCHANT_SCHEMA_PROBE_COLUMNS = [
    'merchant_enabled',
    'brand',
    'availability',
    'availability_date',
    'custom_label_0',
] as const;

const MERCHANT_LOGISTICS_PROBE_COLUMNS = [
    'shipping_mode',
    'shipping_rate',
    'shipping_length',
    'min_transit_time',
    'shipping_policy_id',
] as const;

const MERCHANT_21_LOGISTICS_COLUMNS = [
    'shipping_mode',
    'shipping_rate',
    'shipping_length',
    'shipping_width',
    'shipping_height',
    'min_transit_time',
    'max_transit_time',
    'shipping_policy_id',
] as const;

async function inspectMerchantSchemaStatus(
    client: ReturnType<typeof createSupabaseAdminClient>
): Promise<MerchantSchemaStatus> {
    const missingColumns: string[] = [];
    let missingMigration = false;
    let missingLogisticsMigration = false;

    const { error: merchant20Error } = await client
        .from('produtos')
        .select('merchant_enabled, brand, availability, availability_date, custom_label_0')
        .limit(1);

    if (merchant20Error) {
        if (isMissingRelationOrColumnError(merchant20Error)) {
            missingMigration = true;
            missingColumns.push(...MERCHANT_SCHEMA_PROBE_COLUMNS);
        } else {
            throw merchant20Error;
        }
    }

    const { error: logisticsColError } = await client
        .from('produtos')
        .select('shipping_mode, shipping_rate, shipping_length, min_transit_time, shipping_policy_id')
        .limit(1);

    if (logisticsColError) {
        if (isMissingRelationOrColumnError(logisticsColError)) {
            missingLogisticsMigration = true;
            missingColumns.push(...MERCHANT_LOGISTICS_PROBE_COLUMNS);
        } else {
            throw logisticsColError;
        }
    }

    const { error: policiesTableError } = await client
        .from('shipping_policies')
        .select('id')
        .limit(1);

    if (policiesTableError) {
        if (isMissingRelationOrColumnError(policiesTableError)) {
            missingLogisticsMigration = true;
            missingColumns.push('shipping_policies');
        } else {
            throw policiesTableError;
        }
    }

    const ready = !missingMigration && !missingLogisticsMigration;
    let message = 'Estrutura Merchant 2.0 e Logística 2.1 ativa no Supabase.';
    if (missingMigration && missingLogisticsMigration) {
        message =
            'Migrações SQL do Merchant 2.0 (20261130000000_merchant_2_0_commercial_fields.sql) e Logística 2.1 (20261201000000_merchant_2_1_logistics_and_policies.sql) pendentes no Supabase.';
    } else if (missingMigration) {
        message =
            'Migração SQL do Merchant 2.0 (20261130000000_merchant_2_0_commercial_fields.sql) pendente no Supabase.';
    } else if (missingLogisticsMigration) {
        message =
            'Migração SQL de Logística Merchant 2.1 (20261201000000_merchant_2_1_logistics_and_policies.sql) pendente no Supabase.';
    }

    return {
        ready,
        missingMigration,
        missingLogisticsMigration,
        missingColumns,
        message,
    };
}

export async function checkMerchantSchemaStatus(): Promise<AdminResult<MerchantSchemaStatus>> {
    return runAdmin(async (client) => inspectMerchantSchemaStatus(client));
}

export async function getAdminProducts(): Promise<AdminResult<Product[]>> {
    return runAdmin(async (client) => {
        const PAGE_SIZE = 1000;
        const MAX_PAGES = 20;
        const produtos: Product[] = [];

        for (let page = 0; page < MAX_PAGES; page++) {
            const from = page * PAGE_SIZE;
            const to = from + PAGE_SIZE - 1;
            const { data, error } = await client
                .from('produtos')
                .select('*')
                .order('id', { ascending: true })
                .range(from, to);

            if (error) throw error;
            if (!data || data.length === 0) break;
            produtos.push(...(data as Product[]));
            if (data.length < PAGE_SIZE) break;
        }

        return produtos;
    });
}

function revalidateProducts(slug?: string, id?: number) {
    clearProductServiceCache();
    try {
        revalidateTag('produtos', 'max');
        revalidateTag('loja', 'max');
        revalidateTag('categorias', 'max');
        revalidateTag('relacionados', 'max');
        if (typeof updateTag === 'function') {
            updateTag('produtos');
            updateTag('loja');
            updateTag('categorias');
            updateTag('relacionados');
        }

    } catch (err) {
        console.error('Falha ao revalidar tags:', err);
    }
    revalidatePath('/', 'layout');
    revalidatePath('/loja', 'page');
    revalidatePath('/loja', 'layout');
    revalidatePath('/categoria/[id]', 'page');
    revalidatePath('/categoria', 'layout');
    revalidatePath('/produto/[id]', 'page');
    if (slug) {
        revalidatePath(`/produto/${slug}`, 'page');
        revalidatePath(`/produto/${slug}`, 'layout');
        revalidatePath(`/produto/${slug}/opengraph-image`);
    }
    if (id) {
        revalidatePath(`/produto/${id}`, 'page');
        revalidatePath(`/produto/${id}`, 'layout');
    }
    revalidatePath('/busca', 'page');
    revalidatePath('/carrinho', 'page');
    revalidatePath('/api/google-feed');
    revalidatePath('/api/meta-feed');
    revalidatePath('/api/pinterest-feed');
    revalidatePath('/sitemap.xml');
    revalidatePath('/admin', 'layout');

    // Despacho assíncrono para o IndexNow (Bing, Yep/Ahrefs) para indexação instantânea
    const urlsToNotify = [
        `${siteConfig.appUrl}/`,
        `${siteConfig.appUrl}/loja`,
        ...(slug ? [`${siteConfig.appUrl}/produto/${slug}`] : []),
    ];
    submitToIndexNow(urlsToNotify, { isBackground: true }).catch((err) => {
        console.warn('Falha ao despachar URLs para IndexNow:', err);
    });
}

function revalidateCategories() {
    try {
        revalidateTag('categorias', 'max');
        revalidateTag('loja', 'max');
        if (typeof updateTag === 'function') {
            updateTag('categorias');
            updateTag('loja');
        }
    } catch (err) {
        console.error('Falha ao revalidar tags de categoria:', err);
    }
    revalidatePath('/', 'layout');
    revalidatePath('/loja', 'page');
    revalidatePath('/categoria/[id]', 'page');
    revalidatePath('/categoria', 'layout');
    revalidatePath('/admin', 'layout');

    submitToIndexNow([`${siteConfig.appUrl}/loja`], { isBackground: true }).catch(() => {});
}

function revalidateCampaigns() {
    clearProductServiceCache();
    try {
        revalidateTag('campaign', 'max');
        revalidateTag('produtos', 'max');
        revalidateTag('loja', 'max');
        if (typeof updateTag === 'function') {
            updateTag('campaign');
            updateTag('produtos');
            updateTag('loja');
        }
    } catch (err) {
        console.error('Falha ao revalidar tags de campanha:', err);
    }
    revalidatePath('/', 'layout');
    revalidatePath('/loja', 'page');
    revalidatePath('/loja', 'layout');
    revalidatePath('/produto/[id]', 'page');
    revalidatePath('/categoria/[id]', 'page');
    revalidatePath('/api/google-feed');
    revalidatePath('/api/meta-feed');
    revalidatePath('/api/pinterest-feed');
    revalidatePath('/admin', 'layout');
}

export async function getPrivateAdminData(kind: 'coupons' | 'notifications' | 'participants' | 'prizes', id?: number) {
    return runAdmin(async (client) => {
        switch (kind) {
            case 'coupons': {
                const { data, error } = await client.from('cupons').select('*').order('created_at', { ascending: false });
                if (error) throw error;
                return data;
            }
            case 'notifications': {
                const { data, error } = await client.from('notificacoes_push_queue')
                    .select('*').eq('status', 'rascunho').order('created_at', { ascending: false });
                if (error) throw error;
                return data;
            }
            case 'participants': {
                const raffleId = positiveId(id ?? 0);
                const { data, error } = await client.from('participantes_rifa').select('*').eq('rifa_id', raffleId).order('created_at');
                if (error) throw error;
                return data;
            }
            case 'prizes': {
                const raffleId = positiveId(id ?? 0);
                const { data, error } = await client.from('premios').select('*').eq('rifa_id', raffleId).order('ordem');
                if (error) throw error;
                return data;
            }
            default:
                throw new Error('Consulta administrativa inválida.');
        }
    });
}

export async function saveProduct(input: unknown, id?: number) {
    return runAdmin(async (client) => {
        const data = record(input);
        const mediaList = Array.isArray(data.media_urls) && data.media_urls.length <= 30
            ? data.media_urls.map((url) => safeUrl(url, 'URL da mídia') as string)
            : (() => { throw new Error('Mídias inválidas.'); })();

        const nome = text(data.nome, 'Nome', 200);
        const slug = text(data.slug, 'Slug', 220);
        const preco = numberValue(data.preco, 'Preço');
        const precoPromocional =
            data.preco_promocional == null ? null : numberValue(data.preco_promocional, 'Preço promocional');
        if (precoPromocional != null && precoPromocional >= preco) {
            throw new Error('O preço promocional deve ser menor que o preço normal.');
        }

        const inicioPromocao = optionalDateIso(data.inicio_promocao, 'Data de início da promoção');
        const fimPromocao = optionalDateIso(data.fim_promocao, 'Data de término da promoção');
        if (inicioPromocao && fimPromocao && Date.parse(inicioPromocao) > Date.parse(fimPromocao)) {
            throw new Error('A data de início da promoção não pode ser posterior à data de término.');
        }

        const payload: Record<string, unknown> = {
            nome,
            slug,
            descricao: text(data.descricao, 'Descrição', 10_000, true),
            preco,
            preco_promocional: precoPromocional,
            preco_pix: data.preco_pix == null ? null : numberValue(data.preco_pix, 'Preço PIX'),
            categoria_id: data.categoria_id == null ? null : positiveId(Number(data.categoria_id)),
            tags: Array.isArray(data.tags) && data.tags.length <= 50 && data.tags.every((tag) => typeof tag === 'string' && tag.length <= 100)
                ? data.tags
                : (() => { throw new Error('Tags inválidas.'); })(),
            em_estoque: booleanValue(data.em_estoque, 'Estoque'),
            media_urls: mediaList,
            imagens: mediaList,
            variants: validateVariants(data.variants),
            inicio_promocao: inicioPromocao,
            fim_promocao: fimPromocao
        };

        // Campos Merchant 2.0 (retrocompatível: omite campos undefined para não sobrescrever em chamadas parciais)
        if (data.brand !== undefined) {
            payload.brand = optionalText(data.brand, 'Marca (brand)', 120);
        }
        if (data.gtin !== undefined) {
            const rawGtin = optionalText(data.gtin, 'GTIN / EAN', 32);
            if (rawGtin !== null) {
                const normalizedGtin = rawGtin.replace(/[\s-]/g, '');
                if (!isValidGtin(normalizedGtin)) {
                    throw new Error('GTIN / EAN inválido (verifique os dígitos e o dígito verificador GS1).');
                }
                payload.gtin = normalizedGtin;
            } else {
                payload.gtin = null;
            }
        }
        if (data.mpn !== undefined) {
            payload.mpn = optionalText(data.mpn, 'MPN', 120);
        }
        if (data.identifier_exists !== undefined) {
            payload.identifier_exists = optionalBoolean(data.identifier_exists, 'Identificador existe');
        }
        if (data.condition !== undefined) {
            payload.condition = optionalEnum(data.condition, 'Condição', MERCHANT_CONDITIONS);
        }
        if (data.manufacturer !== undefined) {
            payload.manufacturer = optionalText(data.manufacturer, 'Fabricante', 120);
        }
        if (data.google_product_category !== undefined) {
            payload.google_product_category = optionalText(data.google_product_category, 'Categoria Google', 300);
        }
        if (data.product_type !== undefined) {
            payload.product_type = optionalText(data.product_type, 'Tipo de produto', 300);
        }
        if (data.merchant_title !== undefined) {
            payload.merchant_title = optionalText(data.merchant_title, 'Título Merchant', 200);
        }
        if (data.merchant_description !== undefined) {
            payload.merchant_description = optionalText(data.merchant_description, 'Descrição Merchant', 5000);
        }
        if (data.merchant_enabled !== undefined) {
            payload.merchant_enabled = optionalBoolean(data.merchant_enabled, 'Merchant habilitado') ?? true;
        }
        if (data.merchant_image_url !== undefined) {
            const normalizedImageInput =
                typeof data.merchant_image_url === 'string' && !data.merchant_image_url.trim()
                    ? null
                    : data.merchant_image_url;
            const merchantImageUrl = safeUrl(normalizedImageInput, 'Imagem principal do Merchant', true);
            if (merchantImageUrl && /\.(mp4|webm|mov|ogg|avi|mkv)($|\?)/i.test(merchantImageUrl)) {
                throw new Error('Imagem principal do Merchant não pode ser um arquivo de vídeo.');
            }
            payload.merchant_image_url = merchantImageUrl;
        }

        let availabilityValue: string | null | undefined;
        if (data.availability !== undefined) {
            availabilityValue = optionalEnum(data.availability, 'Disponibilidade Merchant', MERCHANT_AVAILABILITIES);
            payload.availability = availabilityValue;
        }
        let availabilityDateValue: string | null | undefined;
        if (data.availability_date !== undefined) {
            availabilityDateValue = optionalDateIso(data.availability_date, 'Data de disponibilidade');
            payload.availability_date = availabilityDateValue;
        }
        if ((availabilityValue === 'preorder' || availabilityValue === 'backorder') && !availabilityDateValue) {
            throw new Error(
                'Produtos em pré-venda (preorder) ou aguardando reposição (backorder) exigem data prevista de envio (availability_date). Para produtos fabricados sob encomenda com prazo regular, utilize "in_stock".'
            );
        }
        if (
            (availabilityValue === 'preorder' || availabilityValue === 'backorder') &&
            availabilityDateValue &&
            Date.parse(availabilityDateValue) < Date.now()
        ) {
            throw new Error('A data prevista de disponibilidade (availability_date) não pode estar no passado.');
        }

        let minHandlingTime: number | null | undefined;
        if (data.min_handling_time !== undefined) {
            minHandlingTime = optionalInt(data.min_handling_time, 'Prazo mínimo de fabricação', 0, 365);
            payload.min_handling_time = minHandlingTime;
        }
        let maxHandlingTime: number | null | undefined;
        if (data.max_handling_time !== undefined) {
            maxHandlingTime = optionalInt(data.max_handling_time, 'Prazo máximo de fabricação', 0, 365);
            payload.max_handling_time = maxHandlingTime;
        }
        if (minHandlingTime != null && maxHandlingTime != null && minHandlingTime > maxHandlingTime) {
            throw new Error('Prazo mínimo de fabricação não pode ser maior que o prazo máximo.');
        }

        if (data.shipping_label !== undefined) {
            payload.shipping_label = optionalText(data.shipping_label, 'Etiqueta de frete', 120);
        }

        let shippingModeValue: MerchantShippingMode | null | undefined;
        if (data.shipping_mode !== undefined) {
            shippingModeValue = optionalEnum(data.shipping_mode, 'Modalidade de frete', MERCHANT_SHIPPING_MODES);
            payload.shipping_mode = shippingModeValue;
        }
        let shippingRateValue: number | null | undefined;
        if (data.shipping_rate !== undefined) {
            shippingRateValue = optionalNonNegativeNumber(data.shipping_rate, 'Valor do frete', 100_000);
            payload.shipping_rate = shippingRateValue;
        }
        if (shippingModeValue === 'fixed' && (shippingRateValue == null || shippingRateValue < 0)) {
            throw new Error('Frete fixo exige um valor válido (R$ >= 0).');
        }
        if (data.shipping_length !== undefined) {
            payload.shipping_length = optionalPositiveNumber(data.shipping_length, 'Comprimento da embalagem (cm)', 1000);
        }
        if (data.shipping_width !== undefined) {
            payload.shipping_width = optionalPositiveNumber(data.shipping_width, 'Largura da embalagem (cm)', 1000);
        }
        if (data.shipping_height !== undefined) {
            payload.shipping_height = optionalPositiveNumber(data.shipping_height, 'Altura da embalagem (cm)', 1000);
        }
        let minTransitTime: number | null | undefined;
        if (data.min_transit_time !== undefined) {
            minTransitTime = optionalInt(data.min_transit_time, 'Prazo mínimo de transporte', 0, 365);
            payload.min_transit_time = minTransitTime;
        }
        let maxTransitTime: number | null | undefined;
        if (data.max_transit_time !== undefined) {
            maxTransitTime = optionalInt(data.max_transit_time, 'Prazo máximo de transporte', 0, 365);
            payload.max_transit_time = maxTransitTime;
        }
        if (minTransitTime != null && maxTransitTime != null && minTransitTime > maxTransitTime) {
            throw new Error('Prazo mínimo de transporte não pode ser maior que o prazo máximo.');
        }
        if (data.shipping_policy_id !== undefined) {
            payload.shipping_policy_id = optionalUuid(data.shipping_policy_id, 'Política logística');
        }

        if (data.color !== undefined) {
            payload.color = optionalText(data.color, 'Cor', 100);
        }
        if (data.size !== undefined) {
            payload.size = optionalText(data.size, 'Tamanho', 100);
        }
        if (data.gender !== undefined) {
            payload.gender = optionalEnum(data.gender, 'Gênero', MERCHANT_GENDERS);
        }
        if (data.age_group !== undefined) {
            payload.age_group = optionalEnum(data.age_group, 'Faixa etária', MERCHANT_AGE_GROUPS);
        }
        if (data.material !== undefined) {
            payload.material = optionalText(data.material, 'Material', 200);
        }
        if (data.pattern !== undefined) {
            payload.pattern = optionalText(data.pattern, 'Estampa / Padrão', 120);
        }
        if (data.item_group_id !== undefined) {
            payload.item_group_id = optionalText(data.item_group_id, 'ID do grupo de variantes', 100);
        }
        if (data.weight !== undefined) {
            payload.weight = optionalPositiveNumber(data.weight, 'Peso (kg)', 10_000);
        }
        if (data.custom_label_0 !== undefined) {
            payload.custom_label_0 = optionalText(data.custom_label_0, 'Custom label 0', 100);
        }
        if (data.custom_label_1 !== undefined) {
            payload.custom_label_1 = optionalText(data.custom_label_1, 'Custom label 1', 100);
        }
        if (data.custom_label_2 !== undefined) {
            payload.custom_label_2 = optionalText(data.custom_label_2, 'Custom label 2', 100);
        }
        if (data.custom_label_3 !== undefined) {
            payload.custom_label_3 = optionalText(data.custom_label_3, 'Custom label 3', 100);
        }
        if (data.custom_label_4 !== undefined) {
            payload.custom_label_4 = optionalText(data.custom_label_4, 'Custom label 4', 100);
        }

        let oldCanonicalSlug: string | undefined;
        let oldRawSlug: string | undefined;
        const targetId = id ? positiveId(id) : undefined;
        if (targetId) {
            const { data: existingProd } = await client
                .from('produtos')
                .select('slug, nome')
                .eq('id', targetId)
                .maybeSingle();
            if (existingProd) {
                oldRawSlug = existingProd.slug || undefined;
                oldCanonicalSlug = getCanonicalProductSlug({ id: targetId, nome: existingProd.nome, slug: existingProd.slug });
            }
        }

        const query = targetId
            ? client.from('produtos').update(payload).eq('id', targetId)
            : client.from('produtos').insert(payload);
        let { error } = await query;
        let migrationPending = false;
        let warning: string | null = null;

        if (error && isMissingRelationOrColumnError(error)) {
            const isMerchant21DataPresent =
                (payload.shipping_mode != null && payload.shipping_mode !== 'manual') ||
                payload.shipping_rate != null ||
                payload.shipping_length != null ||
                payload.shipping_width != null ||
                payload.shipping_height != null ||
                payload.min_transit_time != null ||
                payload.max_transit_time != null ||
                payload.shipping_policy_id != null;

            if (isMerchant21DataPresent) {
                throw new Error(
                    'MIGRATION_REQUIRED: A migração SQL de Logística Merchant 2.1 (20261201000000_merchant_2_1_logistics_and_policies.sql) ainda não foi aplicada no Supabase. Os campos de frete, dimensões, trânsito e política logística NÃO foram descartados; aplique a migração antes de salvá-los.'
                );
            }

            const payloadWithout21 = { ...payload };
            for (const col of MERCHANT_21_LOGISTICS_COLUMNS) {
                delete payloadWithout21[col];
            }
            const retry20Query = targetId
                ? client.from('produtos').update(payloadWithout21).eq('id', targetId)
                : client.from('produtos').insert(payloadWithout21);
            const retry20Res = await retry20Query;
            error = retry20Res.error;

            if (!error) {
                migrationPending = true;
                warning =
                    'Produto salvo sem os novos campos de logística porque a migração SQL do Merchant 2.1 ainda não foi aplicada no Supabase.';
            } else if (isMissingRelationOrColumnError(error)) {
                const hasPromoSchedule = payload.inicio_promocao != null || payload.fim_promocao != null;
                const hasNonDefaultMerchantFields = MERCHANT_COLUMNS.some((col) => {
                    if (!(col in payload)) return false;
                    const value = payload[col];
                    if (col === 'merchant_enabled') return value === false;
                    if (col === 'condition') return value != null && value !== 'new';
                    if (col === 'shipping_mode') return value != null && value !== 'manual';
                    return value != null;
                });

                if (hasPromoSchedule || hasNonDefaultMerchantFields) {
                    throw new Error(
                        'MIGRATION_REQUIRED: A migração SQL do Merchant 2.0 (20261130000000_merchant_2_0_commercial_fields.sql) ainda não foi aplicada no Supabase. Os atributos comerciais e datas promocionais NÃO foram descartados; aplique a migração antes de salvá-los.'
                    );
                }

                const strippedPayload = { ...payload };
                delete strippedPayload.inicio_promocao;
                delete strippedPayload.fim_promocao;
                for (const col of MERCHANT_COLUMNS) {
                    delete strippedPayload[col];
                }
                const fallbackQuery = targetId
                    ? client.from('produtos').update(strippedPayload).eq('id', targetId)
                    : client.from('produtos').insert(strippedPayload);
                const fallbackRes = await fallbackQuery;
                error = fallbackRes.error;
                if (!error) {
                    migrationPending = true;
                    warning = 'Produto salvo apenas com os campos básicos porque a migração SQL do Merchant 2.0 ainda não foi aplicada no Supabase.';
                }
            }
        }
        if (error) throw error;
        const canonicalSlug = getCanonicalProductSlug({ id: targetId ?? 0, nome, slug });
        revalidateProducts(canonicalSlug, targetId);
        if (oldCanonicalSlug && oldCanonicalSlug !== canonicalSlug) {
            revalidatePath(`/produto/${oldCanonicalSlug}`, 'page');
            revalidatePath(`/produto/${oldCanonicalSlug}`, 'layout');
            revalidatePath(`/produto/${oldCanonicalSlug}/opengraph-image`);
        }
        if (oldRawSlug && oldRawSlug !== canonicalSlug && oldRawSlug !== oldCanonicalSlug) {
            revalidatePath(`/produto/${oldRawSlug}`, 'page');
            revalidatePath(`/produto/${oldRawSlug}`, 'layout');
            revalidatePath(`/produto/${oldRawSlug}/opengraph-image`);
        }
        return { migrationPending, warning };
    });
}

function mapShippingPolicyRow(row: Record<string, unknown>): ShippingPolicyRecord {
    const rawMode = typeof row.shipping_mode === 'string' ? row.shipping_mode.trim().toLowerCase() : 'manual';
    const shippingMode: MerchantShippingMode = (MERCHANT_SHIPPING_MODES as readonly string[]).includes(rawMode)
        ? (rawMode as MerchantShippingMode)
        : 'manual';

    const rawRates = Array.isArray(row.regional_rates) ? row.regional_rates : [];
    const regionalRates: ShippingPolicyRegionalRate[] = rawRates
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object' && !Array.isArray(item)))
        .map((item) => ({
            region: typeof item.region === 'string' ? item.region : '',
            rate: item.rate != null && Number.isFinite(Number(item.rate)) ? Number(item.rate) : null,
            min_transit_time:
                item.min_transit_time != null && Number.isInteger(Number(item.min_transit_time))
                    ? Number(item.min_transit_time)
                    : null,
            max_transit_time:
                item.max_transit_time != null && Number.isInteger(Number(item.max_transit_time))
                    ? Number(item.max_transit_time)
                    : null,
            notes: typeof item.notes === 'string' ? item.notes : null,
        }))
        .filter((item) => item.region.length > 0);

    return {
        id: String(row.id ?? ''),
        name: String(row.name ?? ''),
        shipping_label: String(row.shipping_label ?? ''),
        shipping_mode: shippingMode,
        default_rate: row.default_rate != null && Number.isFinite(Number(row.default_rate)) ? Number(row.default_rate) : null,
        default_min_transit_time:
            row.default_min_transit_time != null && Number.isInteger(Number(row.default_min_transit_time))
                ? Number(row.default_min_transit_time)
                : null,
        default_max_transit_time:
            row.default_max_transit_time != null && Number.isInteger(Number(row.default_max_transit_time))
                ? Number(row.default_max_transit_time)
                : null,
        regional_rates: regionalRates,
        notes: typeof row.notes === 'string' ? row.notes : null,
        active: typeof row.active === 'boolean' ? row.active : true,
    };
}

async function fetchShippingPoliciesInternal(
    client: ReturnType<typeof createSupabaseAdminClient>
): Promise<ShippingPolicyRecord[]> {
    const { data, error } = await client
        .from('shipping_policies')
        .select('*')
        .order('name', { ascending: true });

    if (error) {
        if (isMissingRelationOrColumnError(error)) {
            return [];
        }
        throw error;
    }

    return (data ?? []).map((row) => mapShippingPolicyRow(row as unknown as Record<string, unknown>));
}

export async function getShippingPolicies(): Promise<AdminResult<ShippingPolicyRecord[]>> {
    return runAdmin(async (client) => fetchShippingPoliciesInternal(client));
}

function validateRegionalRates(rawRates: unknown): ShippingPolicyRegionalRate[] {
    if (rawRates == null) {
        return BRAZIL_SHIPPING_REGIONS.map((region) => ({
            region,
            rate: null,
            min_transit_time: null,
            max_transit_time: null,
            notes: 'A cotar',
        }));
    }
    if (!Array.isArray(rawRates) || rawRates.length > 20) {
        throw new Error('Tarifas regionais inválidas.');
    }

    const byRegion = new Map<string, ShippingPolicyRegionalRate>();
    for (const entry of rawRates) {
        const item = record(entry);
        const regionName = text(item.region, 'Região', 60);
        const rate = optionalNonNegativeNumber(item.rate, `Tarifa (${regionName})`, 100_000);
        const minTransit = optionalInt(item.min_transit_time, `Trânsito mínimo (${regionName})`, 0, 365);
        const maxTransit = optionalInt(item.max_transit_time, `Trânsito máximo (${regionName})`, 0, 365);
        if (minTransit != null && maxTransit != null && minTransit > maxTransit) {
            throw new Error(`Na região ${regionName}, o prazo mínimo de trânsito não pode ser maior que o máximo.`);
        }
        const notes = optionalText(item.notes, `Observações (${regionName})`, 200);
        byRegion.set(regionName, {
            region: regionName,
            rate,
            min_transit_time: minTransit,
            max_transit_time: maxTransit,
            notes,
        });
    }

    const ordered: ShippingPolicyRegionalRate[] = [];
    for (const region of BRAZIL_SHIPPING_REGIONS) {
        ordered.push(
            byRegion.get(region) ?? {
                region,
                rate: null,
                min_transit_time: null,
                max_transit_time: null,
                notes: 'A cotar',
            }
        );
        byRegion.delete(region);
    }
    for (const extra of byRegion.values()) {
        ordered.push(extra);
    }
    return ordered;
}

export async function saveShippingPolicy(
    input: unknown,
    id?: string
): Promise<AdminResult<ShippingPolicyRecord>> {
    return runAdmin(async (client) => {
        const data = record(input);
        const name = text(data.name, 'Nome da política', 120);
        const shippingLabel = text(data.shipping_label, 'Grupo logístico (shipping_label)', 120);
        const shippingMode =
            optionalEnum(data.shipping_mode, 'Modalidade de frete', MERCHANT_SHIPPING_MODES) ?? 'manual';
        const defaultRate = optionalNonNegativeNumber(data.default_rate, 'Tarifa padrão (R$)', 100_000);
        if (shippingMode === 'fixed' && (defaultRate == null || defaultRate < 0)) {
            throw new Error('Frete fixo exige uma tarifa padrão válida (R$ >= 0).');
        }
        const defaultMinTransit = optionalInt(data.default_min_transit_time, 'Trânsito padrão mínimo', 0, 365);
        const defaultMaxTransit = optionalInt(data.default_max_transit_time, 'Trânsito padrão máximo', 0, 365);
        if (defaultMinTransit != null && defaultMaxTransit != null && defaultMinTransit > defaultMaxTransit) {
            throw new Error('Trânsito mínimo padrão não pode ser maior que o trânsito máximo padrão.');
        }

        const regionalRates = validateRegionalRates(data.regional_rates);
        const notes = optionalText(data.notes, 'Observações', 1000);
        const active = data.active === undefined ? true : booleanValue(data.active, 'Ativa');

        const policyId = id !== undefined ? optionalUuid(id, 'ID da política') : null;
        if (id !== undefined && !policyId) {
            throw new Error('ID da política inválido.');
        }

        const payload = {
            name,
            shipping_label: shippingLabel,
            shipping_mode: shippingMode,
            default_rate: defaultRate,
            default_min_transit_time: defaultMinTransit,
            default_max_transit_time: defaultMaxTransit,
            regional_rates: regionalRates as unknown as Json,
            notes,
            active,
        };

        const query = policyId
            ? client.from('shipping_policies').update(payload).eq('id', policyId).select('*').single()
            : client.from('shipping_policies').insert(payload).select('*').single();

        const { data: savedRow, error } = await query;
        if (error) {
            if (isMissingRelationOrColumnError(error)) {
                throw new Error(
                    'MIGRATION_REQUIRED: A tabela shipping_policies ainda não existe no Supabase. Aplique a migração 20261201000000_merchant_2_1_logistics_and_policies.sql.'
                );
            }
            throw error;
        }

        revalidateProducts();
        return mapShippingPolicyRow(savedRow as unknown as Record<string, unknown>);
    });
}

export async function bulkUpdateProductLogistics(
    input: unknown
): Promise<AdminResult<{ updatedCount: number }>> {
    return runAdmin(async (client) => {
        const data = record(input);
        if (!Array.isArray(data.productIds) || data.productIds.length === 0 || data.productIds.length > 100) {
            throw new Error('Selecione entre 1 e 100 produtos para atualização em massa.');
        }
        const productIds = Array.from(new Set(data.productIds.map((item) => positiveId(Number(item)))));

        const patch: Record<string, unknown> = {};

        let shippingMode: MerchantShippingMode | null | undefined;
        if (data.shipping_mode !== undefined) {
            shippingMode = optionalEnum(data.shipping_mode, 'Modalidade de frete', MERCHANT_SHIPPING_MODES);
            patch.shipping_mode = shippingMode;
        }
        let shippingRate: number | null | undefined;
        if (data.shipping_rate !== undefined) {
            shippingRate = optionalNonNegativeNumber(data.shipping_rate, 'Valor do frete', 100_000);
            patch.shipping_rate = shippingRate;
        }
        if (shippingMode === 'fixed' && (shippingRate == null || shippingRate < 0)) {
            throw new Error('Frete fixo exige um valor válido (R$ >= 0).');
        }
        if (data.shipping_label !== undefined) {
            patch.shipping_label = optionalText(data.shipping_label, 'Grupo logístico (shipping_label)', 120);
        }
        if (data.shipping_policy_id !== undefined) {
            patch.shipping_policy_id = optionalUuid(data.shipping_policy_id, 'Política logística');
        }

        let minHandling: number | null | undefined;
        if (data.min_handling_time !== undefined) {
            minHandling = optionalInt(data.min_handling_time, 'Preparação mínima', 0, 365);
            patch.min_handling_time = minHandling;
        }
        let maxHandling: number | null | undefined;
        if (data.max_handling_time !== undefined) {
            maxHandling = optionalInt(data.max_handling_time, 'Preparação máxima', 0, 365);
            patch.max_handling_time = maxHandling;
        }
        if (minHandling != null && maxHandling != null && minHandling > maxHandling) {
            throw new Error('Preparação mínima não pode ser maior que a preparação máxima.');
        }

        let minTransit: number | null | undefined;
        if (data.min_transit_time !== undefined) {
            minTransit = optionalInt(data.min_transit_time, 'Transporte mínimo', 0, 365);
            patch.min_transit_time = minTransit;
        }
        let maxTransit: number | null | undefined;
        if (data.max_transit_time !== undefined) {
            maxTransit = optionalInt(data.max_transit_time, 'Transporte máximo', 0, 365);
            patch.max_transit_time = maxTransit;
        }
        if (minTransit != null && maxTransit != null && minTransit > maxTransit) {
            throw new Error('Transporte mínimo não pode ser maior que o transporte máximo.');
        }

        if (Object.keys(patch).length === 0) {
            throw new Error('Selecione ao menos um campo logístico para aplicar em massa.');
        }

        const { error } = await client
            .from('produtos')
            .update(patch)
            .in('id', productIds);

        if (error) {
            if (isMissingRelationOrColumnError(error)) {
                throw new Error(
                    'MIGRATION_REQUIRED: A migração SQL de Logística Merchant 2.1 (20261201000000_merchant_2_1_logistics_and_policies.sql) ainda não foi aplicada no Supabase.'
                );
            }
            throw error;
        }

        revalidateProducts();
        return { updatedCount: productIds.length };
    });
}

export async function getMerchantDiagnosticsData(): Promise<
    AdminResult<{
        diagnostic: MerchantCatalogDiagnostic;
        feedDiff: MerchantFeedDiffReport;
        schemaStatus: MerchantSchemaStatus;
        shippingPolicies: ShippingPolicyRecord[];
    }>
> {
    return runAdmin(async (client) => {
        const PAGE_SIZE = 1000;
        const MAX_PAGES = 20;

        const fetchAllProducts = async (): Promise<MerchantProductInput[]> => {
            const produtos: MerchantProductInput[] = [];
            for (let page = 0; page < MAX_PAGES; page++) {
                const from = page * PAGE_SIZE;
                const to = from + PAGE_SIZE - 1;
                const { data, error } = await client
                    .from('produtos')
                    .select('*, categorias ( nome )')
                    .order('id', { ascending: true })
                    .range(from, to);

                if (error) throw error;
                if (!data || data.length === 0) break;
                produtos.push(...(data as MerchantProductInput[]));
                if (data.length < PAGE_SIZE) break;
            }
            return produtos;
        };

        const [schemaStatus, produtos, activeCampaign, shippingPolicies] = await Promise.all([
            inspectMerchantSchemaStatus(client),
            fetchAllProducts(),
            getActiveCampaign(),
            fetchShippingPoliciesInternal(client),
        ]);

        const shippingPoliciesById = new Map<string, ShippingPolicyRecord>();
        const shippingPoliciesByLabel = new Map<string, ShippingPolicyRecord>();
        for (const policy of shippingPolicies) {
            if (policy.id) shippingPoliciesById.set(policy.id, policy);
            if (policy.shipping_label) shippingPoliciesByLabel.set(policy.shipping_label, policy);
        }

        const diagnostic = validateMerchantCatalog(produtos, {
            siteUrl: siteConfig.appUrl,
            activeCampaign,
            shippingPoliciesById,
            shippingPoliciesByLabel,
        });
        const feedDiff = compareLegacyAndModernFeeds(produtos, {
            siteUrl: siteConfig.appUrl,
            activeCampaign,
            expandVariants: false,
        });

        return { diagnostic, feedDiff, schemaStatus, shippingPolicies };
    });
}

export async function deleteProduct(id: number) {
    return runAdmin(async (client) => {
        const prodId = positiveId(id);
        const { data: prod } = await client.from('produtos').select('slug, nome').eq('id', prodId).maybeSingle();
        const { error } = await client.from('produtos').delete().eq('id', prodId);
        if (error) throw error;
        const canonicalSlug = prod ? getCanonicalProductSlug({ id: prodId, nome: prod.nome, slug: prod.slug }) : undefined;
        revalidateProducts(canonicalSlug, prodId);
    });
}

export async function setProductStock(id: number, inStock: boolean) {
    return runAdmin(async (client) => {
        const stockStatus = booleanValue(inStock, 'Estoque');
        const prodId = positiveId(id);
        const { data: prod, error: fetchError } = await client
            .from('produtos')
            .select('slug, nome')
            .eq('id', prodId)
            .maybeSingle();
        if (fetchError) throw fetchError;
        if (!prod) throw new Error('Produto não encontrado.');

        const { error } = await client.from('produtos').update({
            em_estoque: stockStatus
        }).eq('id', prodId);
        if (error) throw error;

        const canonicalSlug = getCanonicalProductSlug({ id: prodId, nome: prod.nome, slug: prod.slug });
        revalidateProducts(canonicalSlug, prodId);
    });
}

export async function setProductProntaEntrega(id: number, prontaEntrega: boolean) {
    return runAdmin(async (client) => {
        const isReady = booleanValue(prontaEntrega, 'Pronta Entrega');
        const prodId = positiveId(id);
        const { data: prod, error: fetchError } = await client
            .from('produtos')
            .select('slug, nome, tags')
            .eq('id', prodId)
            .maybeSingle();
        if (fetchError) throw fetchError;
        if (!prod) throw new Error('Produto não encontrado.');

        const updatedTags = applyProntaEntregaToTags(Array.isArray(prod.tags) ? prod.tags : [], isReady);
        const { error } = await client
            .from('produtos')
            .update({ tags: updatedTags })
            .eq('id', prodId);
        if (error) throw error;

        const canonicalSlug = getCanonicalProductSlug({ id: prodId, nome: prod.nome, slug: prod.slug });
        revalidateProducts(canonicalSlug, prodId);
    });
}

export async function saveCategory(name: string) {
    return runAdmin(async (client) => {
        const { error } = await client.from('categorias').insert({ nome: text(name, 'Nome da categoria', 100) });
        if (error) throw error;
        revalidateCategories();
    });
}

export async function deleteCategory(id: number) {
    return runAdmin(async (client) => {
        const { error } = await client.from('categorias').delete().eq('id', positiveId(id));
        if (error) throw error;
        revalidateCategories();
    });
}

export async function saveCampaign(input: unknown, id?: number) {
    return runAdmin(async (client) => {
        const data = record(input);

        const dataInicio = optionalDateIso(data.data_inicio, 'Data de início');
        const dataFim = optionalDateIso(data.data_fim, 'Data de término');
        if (dataInicio && dataFim && Date.parse(dataInicio) > Date.parse(dataFim)) {
            throw new Error('A data de início da campanha não pode ser posterior à data de término.');
        }

        let tipoDesconto: 'percentual' | 'fixo' | null = null;
        if (data.tipo_desconto && data.tipo_desconto !== 'nenhum') {
            if (data.tipo_desconto !== 'percentual' && data.tipo_desconto !== 'fixo') {
                throw new Error('Tipo de desconto inválido.');
            }
            tipoDesconto = data.tipo_desconto;
        }

        let valorDesconto: number | null = null;
        if (tipoDesconto) {
            valorDesconto = numberValue(
                data.valor_desconto,
                'Valor do desconto',
                0.01,
                tipoDesconto === 'percentual' ? 100 : 1_000_000
            );
        }

        const aplicarEmTodos = typeof data.aplicar_em_todos === 'boolean' ? data.aplicar_em_todos : false;

        let produtosAplicaveis: number[] | null = null;
        if (Array.isArray(data.produtos_aplicaveis)) {
            if (!data.produtos_aplicaveis.every((item) => Number.isSafeInteger(item) && item > 0)) {
                throw new Error('Lista de produtos aplicáveis inválida.');
            }
            produtosAplicaveis = Array.from(new Set(data.produtos_aplicaveis.map(Number)));
        } else if (data.produtos_aplicaveis === null || data.produtos_aplicaveis === undefined) {
            produtosAplicaveis = null;
        } else {
            throw new Error('Lista de produtos aplicáveis inválida.');
        }

        const produtosDescontos: Array<{ produto_id: number; tipo: 'percentual' | 'fixo' | 'preco_fixo'; valor: number }> = [];
        if (Array.isArray(data.produtos_descontos)) {
            for (const item of data.produtos_descontos) {
                if (!item || typeof item !== 'object') continue;
                const pId = Number((item as any).produto_id);
                const tipo = String((item as any).tipo);
                const valor = Number((item as any).valor);
                if (!Number.isSafeInteger(pId) || pId <= 0) continue;
                if (!['percentual', 'fixo', 'preco_fixo'].includes(tipo)) continue;
                if (!Number.isFinite(valor) || valor <= 0) continue;
                if (tipo === 'percentual' && valor > 100) continue;
                produtosDescontos.push({
                    produto_id: pId,
                    tipo: tipo as 'percentual' | 'fixo' | 'preco_fixo',
                    valor: Math.round(valor * 100) / 100,
                });
            }
        }

        if (produtosDescontos.length > 0) {
            const ruleIds = produtosDescontos.map((d) => d.produto_id);
            produtosAplicaveis = Array.from(new Set([...(produtosAplicaveis || []), ...ruleIds]));
        }

        const payload = {
            nome_campanha: text(data.nome_campanha, 'Nome da campanha', 200),
            banner_url: safeUrl(data.banner_url, 'Banner', true),
            aviso_deslizante_texto: data.aviso_deslizante_texto == null ? null : text(data.aviso_deslizante_texto, 'Aviso', 1000),
            cor_fundo: text(data.cor_fundo, 'Cor de fundo', 7),
            cor_texto: text(data.cor_texto, 'Cor do texto', 7),
            cor_destaque: text(data.cor_destaque, 'Cor de destaque', 7),
            data_inicio: dataInicio,
            data_fim: dataFim,
            tipo_desconto: tipoDesconto,
            valor_desconto: valorDesconto,
            produtos_aplicaveis: produtosAplicaveis,
            aplicar_em_todos: aplicarEmTodos,
            produtos_descontos: produtosDescontos
        };
        if (![payload.cor_fundo, payload.cor_texto, payload.cor_destaque].every((color) => /^#[0-9a-f]{6}$/i.test(color))) {
            throw new Error('As cores da campanha devem estar no formato hexadecimal.');
        }
        const query = id
            ? client.from('campanhas').update(payload).eq('id', positiveId(id))
            : client.from('campanhas').insert(payload);
        let { error } = await query;
        if (error && isColumnMissingError(error)) {
            const stripped = {
                nome_campanha: payload.nome_campanha,
                banner_url: payload.banner_url,
                aviso_deslizante_texto: payload.aviso_deslizante_texto,
                cor_fundo: payload.cor_fundo,
                cor_texto: payload.cor_texto,
                cor_destaque: payload.cor_destaque,
            };
            const fallbackQuery = id
                ? client.from('campanhas').update(stripped).eq('id', positiveId(id))
                : client.from('campanhas').insert(stripped);
            const fallbackRes = await fallbackQuery;
            error = fallbackRes.error;
        }
        if (error) throw error;
        revalidateCampaigns();
    });
}

export async function deleteCampaign(id: number) {
    return runAdmin(async (client) => {
        const { error } = await client.from('campanhas').delete().eq('id', positiveId(id));
        if (error) throw error;
        revalidateCampaigns();
    });
}

export async function getActiveCampaignConfig() {
    return runAdmin(async (client) => {
        const { data, error } = await client
            .from('configuracoes_site')
            .select('campanha_ativa_id')
            .limit(1)
            .maybeSingle();
        if (error) throw error;
        return data?.campanha_ativa_id ?? null;
    });
}

export async function setActiveCampaign(id: number | null) {
    return runAdmin(async (client) => {
        if (id !== null) positiveId(id);
        const { error } = await client.from('configuracoes_site').upsert({ id: 1, campanha_ativa_id: id });
        if (error) throw error;
        revalidateCampaigns();
    });
}

export async function saveShopConfig(days: number) {
    return runAdmin(async (client) => {
        if (!Number.isSafeInteger(days) || days < 1 || days > 365) throw new Error('O período deve estar entre 1 e 365 dias.');
        const { error } = await client.from('configuracoes').upsert(
            { chave: 'dias_novo', valor: String(days) },
            { onConflict: 'chave' }
        );
        if (error) throw error;
        try {
            revalidateTag('configuracoes', 'max');
            revalidateTag('loja', 'max');
            if (typeof updateTag === 'function') {
                updateTag('configuracoes');
                updateTag('loja');
            }
        } catch {}
        revalidatePath('/loja', 'page');
    });
}

export async function saveCoupon(input: unknown, id?: number) {
    return runAdmin(async (client) => {
        const data = record(input);
        const code = text(data.codigo, 'Código', 64).toUpperCase();
        if (!/^[\p{L}\p{N}_-]+$/u.test(code)) throw new Error('Código de cupom inválido.');
        const discountType = text(data.tipo_desconto, 'Tipo de desconto', 30);
        if (!['percentual', 'fixo'].includes(discountType)) throw new Error('Tipo de desconto inválido.');
        const application = text(data.tipo_aplicacao, 'Aplicação', 30);
        if (!['geral', 'produto'].includes(application)) throw new Error('Aplicação do cupom inválida.');
        const applicableProducts = data.produtos_aplicaveis;
        if (application === 'produto' && (!Array.isArray(applicableProducts) || applicableProducts.length > 100 || !applicableProducts.every((value) => Number.isSafeInteger(value) && value > 0))) {
            throw new Error('Produtos aplicáveis inválidos.');
        }
        const parsedLimit = data.limite_uso == null ? null : numberValue(data.limite_uso, 'Limite de uso', 1, 1_000_000);
        const payload: Record<string, unknown> = {
            codigo: code,
            tipo_desconto: discountType,
            valor_desconto: numberValue(data.valor_desconto, 'Valor do desconto', 0, discountType === 'percentual' ? 100 : 1_000_000),
            tipo_aplicacao: application,
            produtos_aplicaveis: application === 'produto' ? applicableProducts : null,
            metodo_pagamento_restrito: data.metodo_pagamento_restrito == null ? null : text(data.metodo_pagamento_restrito, 'Método de pagamento', 30),
            data_validade: data.data_validade == null ? null : text(data.data_validade, 'Validade', 40),
            limite_uso: parsedLimit,
            limite_usos: parsedLimit,
        };
        if (payload.metodo_pagamento_restrito !== null && !['pix', 'cartao_credito'].includes(payload.metodo_pagamento_restrito as string)) {
            throw new Error('Método de pagamento inválido.');
        }
        if (payload.data_validade && !Number.isFinite(Date.parse(payload.data_validade as string))) {
            throw new Error('Data de validade inválida.');
        }
        const query = id
            ? client.from('cupons').update(payload).eq('id', positiveId(id))
            : client.from('cupons').insert(payload);
        let { error } = await query;

        // Fallback gracioso caso colunas estendidas não existam no Supabase
        if (error && (error.code === '42703' || error.message?.includes('does not exist'))) {
            const legacyPayload: Record<string, unknown> = {
                codigo: code,
                tipo_desconto: discountType,
                valor_desconto: payload.valor_desconto,
                data_validade: payload.data_validade,
                limite_usos: parsedLimit,
            };
            const fallbackQuery = id
                ? client.from('cupons').update(legacyPayload).eq('id', positiveId(id))
                : client.from('cupons').insert(legacyPayload);
            const fallbackRes = await fallbackQuery;
            error = fallbackRes.error;
        }

        if (error) throw error;
    });
}

export async function deleteCoupon(id: number) {
    return runAdmin(async (client) => {
        const { error } = await client.from('cupons').delete().eq('id', positiveId(id));
        if (error) throw error;
    });
}

export async function toggleCoupon(id: number, active: boolean) {
    return runAdmin(async (client) => {
        const { error } = await client.from('cupons').update({ ativo: booleanValue(active, 'Status') }).eq('id', positiveId(id));
        if (error) throw error;
    });
}

export async function createPushNotification(title: string, body: string, link: string) {
    return runAdmin(async (client) => {
        const destination = text(link, 'Destino', 2048);
        if (!destination.startsWith('/') || destination.startsWith('//')) safeUrl(destination, 'Destino');
        const { error } = await client.from('notificacoes_push_queue').insert({
            titulo: text(title, 'Título', 120),
            mensagem: text(body, 'Mensagem', 1000),
            link_url: destination,
            status: 'aprovado'
        });
        if (error) throw error;
    });
}

export async function approvePushNotification(id: number) {
    return runAdmin(async (client) => {
        const { error } = await client.from('notificacoes_push_queue')
            .update({ status: 'aprovado' }).eq('id', positiveId(id)).eq('status', 'rascunho');
        if (error) throw error;
    });
}

export async function deletePushNotification(id: number) {
    return runAdmin(async (client) => {
        const { error } = await client.from('notificacoes_push_queue').delete().eq('id', positiveId(id));
        if (error) throw error;
    });
}

const VALID_B2B_SECTIONS = [
    'galeria',
    'cliente',
    'hero',
    'projetos',
    'sobre',
    'tubulacoes',
    'soldas',
    'caldeiraria',
    'manutencao',
    'segmentos',
] as const;

const SINGLE_ASSET_B2B_SECTIONS = new Set(['hero', 'sobre', 'segmentos']);

export async function saveB2BAsset(input: unknown, id?: string, replaceSingle = false) {
    return runAdmin(async (client) => {
        const data = record(input);
        const section = text(data.section, 'Seção', 30);
        if (!VALID_B2B_SECTIONS.includes(section as any)) throw new Error('Seção inválida.');
        const payload: Record<string, unknown> = {
            section,
            url: safeUrl(data.url, 'Imagem') as string,
            title: data.title == null ? null : text(data.title, 'Título', 10000),
            ...(section === 'projetos'
                ? { secondary_url: safeUrl(data.secondary_url, 'Imagem secundária') }
                : section === 'galeria' && 'secondary_url' in data
                    ? { secondary_url: safeUrl(data.secondary_url, 'Imagem secundária', true) }
                    : {})
        };
        if (replaceSingle && SINGLE_ASSET_B2B_SECTIONS.has(section) && !id) {
            const { error } = await client.from('b2b_assets').delete().eq('section', section);
            if (error) console.warn(`Erro ao substituir ${section}:`, error.message);
        }
        const cleanId = id ? String(id).trim() : undefined;
        const isPureInteger = cleanId ? /^\d+$/.test(cleanId) : false;
        const targetId = cleanId ? (isPureInteger ? parseInt(cleanId, 10) : cleanId) : undefined;
        const query = targetId !== undefined
            ? client.from('b2b_assets').update(payload).eq('id', targetId as any)
            : client.from('b2b_assets').insert(payload);
        let { error } = await query;

        // Fallback gracioso caso colunas do Supabase usem o schema alternativo (tipo, titulo, url, descricao)
        if (error && (error.code === '42703' || error.message?.includes('does not exist'))) {
            const legacyPayload: Record<string, unknown> = {
                tipo: section,
                url: payload.url,
                titulo: payload.title || 'Mídia B2B',
                descricao: payload.secondary_url || null,
            };
            const fallbackQuery = targetId !== undefined
                ? client.from('b2b_assets').update(legacyPayload).eq('id', targetId as any)
                : client.from('b2b_assets').insert(legacyPayload);
            const fallbackRes = await fallbackQuery;
            error = fallbackRes.error;
        }

        if (error) throw error;
        revalidatePath('/gs-servicos-industriais', 'page');
    });
}

export async function deleteB2BAsset(id: string | number) {
    return runAdmin(async (client) => {
        const strId = String(id).trim();
        if (!strId) throw new Error('ID da mídia B2B não informado.');
        const isPureInteger = /^\d+$/.test(strId);
        const query = isPureInteger
            ? client.from('b2b_assets').delete().eq('id', parseInt(strId, 10) as any)
            : client.from('b2b_assets').delete().eq('id', strId as any);
        const { error } = await query;
        if (error) throw error;
        revalidatePath('/gs-servicos-industriais', 'page');
    });
}

export async function updateParticipantStatus(id: number, status: 'pago' | 'cancelado', raffleId: number) {
    return runAdmin(async (client) => {
        const participantId = positiveId(id);
        const rifaId = positiveId(raffleId);
        if (status !== 'pago' && status !== 'cancelado') throw new Error('Status de pagamento inválido.');
        const { error } = await client.rpc('admin_update_participant_status', {
            p_participante_id: participantId,
            p_rifa_id: rifaId,
            p_status: status
        });
        if (error) throw error;
        revalidatePath('/rifa', 'page');
        revalidatePath('/acompanhar-rifa', 'page');
        revalidatePath('/admin', 'layout');
    });
}

export async function getMerchant3AlphaOverviewAction() {
    return runAdmin(async (client) => getMerchant3AlphaOverview(client));
}

export async function saveMerchant3IntegrationAction(input: SaveIntegrationInput) {
    return runAdmin(async (client) => {
        const result = await saveMerchantIntegrationSettings(client, input, 'admin_session');
        revalidatePath('/admin', 'layout');
        return result;
    });
}

export async function runMerchant3ReadOnlySyncAction() {
    return runAdmin(async (client) => {
        const result = await enqueueAndRunMerchantReadOnlySync(client, {
            actor: 'admin_session',
            trigger: 'admin_manual',
        });
        revalidatePath('/admin', 'layout');
        return result;
    });
}

export async function transitionMerchant3IssueStatusAction(input: {
    issueId: string;
    targetStatus: 'open' | 'ignored' | 'resolved';
    reason?: string;
}) {
    return runAdmin(async (client) => {
        const result = await transitionMerchantIssueStatus(client, {
            issueId: input.issueId,
            targetStatus: input.targetStatus,
            actor: 'admin_session',
            reason: input.reason ?? null,
        });
        revalidatePath('/admin', 'layout');
        return result;
    });
}
