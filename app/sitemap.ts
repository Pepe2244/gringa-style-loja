import { MetadataRoute } from 'next';
import { PHASE_PRODUCTION_BUILD } from 'next/constants';
import { supabase } from '@/lib/supabase';
import { siteConfig } from '@/lib/site-config';
import { getCanonicalCategorySlug, getCanonicalProductSlug } from '@/utils/slugify';
import { isColumnMissingError } from '@/lib/product-service';

export const revalidate = 3600; // Revalida o sitemap a cada 1 hora

function toValidDate(value?: string | null): Date | undefined {
  if (!value) return undefined;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const baseUrl = siteConfig.appUrl;

  const staticUrls: MetadataRoute.Sitemap = [
    { url: `${baseUrl}`, changeFrequency: 'daily', priority: 1.0 },
    { url: `${baseUrl}/loja`, changeFrequency: 'daily', priority: 0.9 },
    { url: `${baseUrl}/rifa`, changeFrequency: 'daily', priority: 0.8 },
    { url: `${baseUrl}/historico`, changeFrequency: 'weekly', priority: 0.7 },
    { url: `${baseUrl}/sobre`, changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/guias`, changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/gs-servicos-industriais`, changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/devolucao-e-reembolso`, changeFrequency: 'monthly', priority: 0.6 },
    { url: `${baseUrl}/privacidade`, changeFrequency: 'yearly', priority: 0.4 },
  ];

  try {
    const PAGE_SIZE = 1000;
    const allProducts: Array<{
      id: number;
      nome: string;
      slug: string | null;
      categoria_id?: number | null;
      created_at?: string | null;
      updated_at?: string | null;
    }> = [];
    let from = 0;

    while (true) {
      let { data, error } = await supabase
        .from('produtos')
        .select('id, nome, slug, categoria_id, created_at, updated_at')
        .order('id', { ascending: false })
        .range(from, from + PAGE_SIZE - 1);

      if (error && isColumnMissingError(error)) {
        const fallback = await supabase
          .from('produtos')
          .select('id, nome, slug, categoria_id, created_at')
          .order('id', { ascending: false })
          .range(from, from + PAGE_SIZE - 1);
        data = fallback.data as any;
        error = fallback.error;
      }

      if (error) {
        console.error('Erro ao buscar produtos para sitemap:', error);
        throw error;
      }

      if (!data || data.length === 0) break;
      allProducts.push(...data);
      if (data.length < PAGE_SIZE) break;
      from += PAGE_SIZE;
    }

    const { data: categoriesData, error: catError } = await supabase
      .from('categorias')
      .select('id, nome, created_at')
      .order('nome');

    if (catError) {
      console.error('Erro ao buscar categorias para sitemap:', catError);
      throw catError;
    }

    const usedCategoryIds = new Set<number>();
    const categoryLatestDate = new Map<number, Date>();

    const productUrls: MetadataRoute.Sitemap = allProducts.map((product) => {
      const canonicalSlug = getCanonicalProductSlug(product);
      const lastMod = toValidDate(product.updated_at || product.created_at);

      if (product.categoria_id !== null && product.categoria_id !== undefined) {
        const catId = Number(product.categoria_id);
        if (Number.isFinite(catId)) {
          usedCategoryIds.add(catId);
          if (lastMod) {
            const currentMax = categoryLatestDate.get(catId);
            if (!currentMax || lastMod.getTime() > currentMax.getTime()) {
              categoryLatestDate.set(catId, lastMod);
            }
          }
        }
      }

      return {
        url: `${baseUrl}/produto/${canonicalSlug}`,
        ...(lastMod ? { lastModified: lastMod } : {}),
        changeFrequency: 'weekly' as const,
        priority: 0.9,
      };
    });

    const categoryUrls: MetadataRoute.Sitemap = (categoriesData || [])
      .filter((category) => usedCategoryIds.has(Number(category.id)))
      .map((category) => {
        const lastMod = categoryLatestDate.get(Number(category.id));
        return {
          url: `${baseUrl}/categoria/${getCanonicalCategorySlug(category)}`,
          ...(lastMod ? { lastModified: lastMod } : {}),
          changeFrequency: 'weekly' as const,
          priority: 0.8,
        };
      });

    const deduped = new Map<string, MetadataRoute.Sitemap[number]>();
    for (const entry of [...staticUrls, ...categoryUrls, ...productUrls]) {
      if (!deduped.has(entry.url)) {
        deduped.set(entry.url, entry);
      }
    }

    return Array.from(deduped.values());
  } catch (error) {
    console.error('Erro ao gerar sitemap dinâmico:', error);
    if (process.env.NEXT_PHASE === PHASE_PRODUCTION_BUILD) {
      return staticUrls;
    }
    throw error;
  }
}
