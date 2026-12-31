import { Metadata } from 'next';
import { supabase } from '@/lib/supabase';
import { Product, Category } from '@/types';
import CategoryPageContent from '@/components/home/CategoryPageContent';
import { notFound, permanentRedirect } from 'next/navigation';
import { buildCanonicalUrl, siteConfig } from '@/lib/site-config';
import { BreadcrumbSchema, CollectionPageSchema, ItemListSchema } from '@/components/SEO/StructuredData';
import { resolveAbsoluteUrl, getCachedCategories, isColumnMissingError } from '@/lib/product-service';
import { getCachedValue } from '@/lib/cache';
import { isProductPromoActive } from '@/lib/checkout-pricing';
import { getCanonicalCategorySlug, slugify } from '@/utils/slugify';
import {
    PUBLIC_PRODUCT_COLUMNS,
    PUBLIC_PRODUCT_COLUMNS_LEGACY,
    stripInternalMerchantFields,
} from '@/lib/merchant';

export const revalidate = 60;

async function getCachedCategoryProducts(categoryId: number): Promise<Product[]> {
    return getCachedValue(
        async () => {
            let { data, error } = await supabase
                .from('produtos')
                .select(PUBLIC_PRODUCT_COLUMNS)
                .eq('categoria_id', categoryId)
                .order('created_at', { ascending: false });

            if (error && isColumnMissingError(error)) {
                const fallback = await supabase
                    .from('produtos')
                    .select(PUBLIC_PRODUCT_COLUMNS_LEGACY)
                    .eq('categoria_id', categoryId)
                    .order('created_at', { ascending: false });
                data = fallback.data as any;
                error = fallback.error;
            }

            if (error) throw error;
            return ((data || []) as Product[]).map((item) => stripInternalMerchantFields(item));
        },
        ['category-products', String(categoryId)],
        ['produtos', 'categorias', 'loja'],
        60
    );
}

interface Props {
    params: Promise<{ id: string }>;
}

function findCategoryByParam(categories: any[], param: string): Category | undefined {
    const trimmed = param.trim();
    if (/^\d+$/.test(trimmed)) {
        const numericId = parseInt(trimmed, 10);
        if (Number.isSafeInteger(numericId) && numericId > 0) {
            const byId = categories.find((c: any) => Number(c.id) === numericId);
            if (byId) return byId as Category;
        }
    }

    const normalized = slugify(trimmed);
    return categories.find((c: any) => {
        const canonical = getCanonicalCategorySlug(c);
        return canonical === trimmed || (normalized.length > 0 && canonical === normalized);
    }) as Category | undefined;
}

export async function generateStaticParams() {
    const { data: categories } = await supabase
        .from('categorias')
        .select('id, nome')
        .order('nome');

    return categories?.map((cat) => ({ id: getCanonicalCategorySlug(cat) })) || [];
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
    const { id } = await params;
    const categories = await getCachedCategories();
    const category = findCategoryByParam(categories, id);

    if (!category) {
        return {
            title: { absolute: 'Categoria não encontrada | Gringa Style' },
            description: 'A categoria que você procura não foi encontrada.',
        };
    }

    const categoryId = Number(category.id);
    const sampleProductRes = await Promise.resolve(
        supabase
            .from('produtos')
            .select('imagens, media_urls')
            .eq('categoria_id', categoryId)
            .limit(1)
            .maybeSingle()
    ).catch((err) => {
        console.warn('[CategoriaMetadata] falha ao buscar imagem de amostra:', err);
        return { data: null, error: null };
    });

    if (sampleProductRes?.error) {
        console.warn('[CategoriaMetadata] erro ao buscar imagem de amostra:', sampleProductRes.error);
    }

    const canonicalSlug = getCanonicalCategorySlug(category);
    const categoryName = category.nome;
    const rawTitle = `${categoryName} | Compre Online | Gringa Style`;
    const title = rawTitle.length <= 60 ? rawTitle : `${categoryName} | Gringa Style`;
    const description = `${categoryName} para soldadores profissionais: máscaras, EPIs e acessórios para soldagem TIG/MIG. Envio para todo o Brasil, PIX e até 12x no cartão.`;
    const canonicalUrl = buildCanonicalUrl(`/categoria/${canonicalSlug}`);

    const rawSampleMedia = (Array.isArray(sampleProductRes.data?.media_urls) && sampleProductRes.data.media_urls.length > 0)
        ? sampleProductRes.data.media_urls
        : (Array.isArray(sampleProductRes.data?.imagens) ? sampleProductRes.data.imagens : []);
    const sampleMedia = rawSampleMedia.filter((u: unknown): u is string => typeof u === 'string' && u.trim().length > 0);
    const firstImageUrl = sampleMedia.find((u) => !u.includes('.mp4') && !u.includes('.webm'));
    const categoryOgImage = firstImageUrl ? resolveAbsoluteUrl(firstImageUrl) : `${siteConfig.appUrl}/imagens/logo_gringa_style.png`;

    const isEmptyCategory = !sampleProductRes?.error && !sampleProductRes?.data;

    return {
        title: { absolute: title },
        description,
        ...(isEmptyCategory ? { robots: { index: false, follow: true } } : {}),
        keywords: [categoryName, 'máscara de solda', 'epi soldador', 'solda tig', 'gringa style', 'acessórios solda'],
        alternates: { canonical: canonicalUrl },
        openGraph: {
            title,
            description,
            url: canonicalUrl,
            siteName: 'Gringa Style',
            locale: 'pt_BR',
            type: 'website',
            images: [
                {
                    url: categoryOgImage,
                    width: 1200,
                    height: 630,
                    alt: categoryName,
                },
            ],
        },
        twitter: {
            card: 'summary_large_image',
            title,
            description,
            images: [categoryOgImage],
        },
    };
}

export default async function CategoriaPage({ params }: Props) {
    const { id } = await params;
    const categories = await getCachedCategories();
    const category = findCategoryByParam(categories, id);

    if (!category) {
        notFound();
    }

    const canonicalSlug = getCanonicalCategorySlug(category);
    if (id !== canonicalSlug) {
        permanentRedirect(`/categoria/${canonicalSlug}`);
    }

    const categoryId = Number(category.id);
    const products = await getCachedCategoryProducts(categoryId);

    const activePromoIds = products.filter((p) => isProductPromoActive(p)).map((p) => p.id);
    const canonicalUrl = buildCanonicalUrl(`/categoria/${canonicalSlug}`);
    const schemaProducts = products.map((p) => ({
        id: p.id,
        nome: p.nome,
        descricao: p.descricao,
        preco: p.preco,
        preco_promocional: p.preco_promocional,
        inicio_promocao: p.inicio_promocao,
        fim_promocao: p.fim_promocao,
        em_estoque: p.em_estoque,
        tags: p.tags,
        imagens: p.imagens,
        media_urls: p.media_urls,
        slug: p.slug,
        created_at: p.created_at,
    }));

    return (
        <>
            <BreadcrumbSchema items={[
                { name: 'Início', url: '/' },
                { name: 'Loja', url: '/loja' },
                { name: category.nome, url: canonicalUrl },
            ]} />
            {schemaProducts.length > 0 && (
                <>
                    <ItemListSchema
                        products={schemaProducts}
                        pageUrl={canonicalUrl}
                        name={`${category.nome} | Gringa Style`}
                    />
                    <CollectionPageSchema page={{
                        name: `${category.nome} | Gringa Style`,
                        description: `${category.nome} para soldadores profissionais na Gringa Style.`,
                        url: canonicalUrl,
                        products: schemaProducts,
                    }} />
                </>
            )}
            <CategoryPageContent category={category} products={products} initialActivePromoIds={activePromoIds} />
        </>
    );
}
