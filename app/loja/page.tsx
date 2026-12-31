import type { Metadata } from 'next';
import HomeContent from '@/components/home/HomeContent';
import { supabase } from '@/lib/supabase';
import { Product } from '@/types';
import { getCachedValue } from '@/lib/cache';
import { isColumnMissingError } from '@/lib/product-service';
import {
  PUBLIC_PRODUCT_COLUMNS,
  PUBLIC_PRODUCT_COLUMNS_LEGACY,
  stripInternalMerchantFields,
} from '@/lib/merchant';
import { buildCanonicalUrl, siteConfig } from '@/lib/site-config';
import { BreadcrumbSchema, CollectionPageSchema, ItemListSchema } from '@/components/SEO/StructuredData';
import { isProductPromoActive } from '@/lib/checkout-pricing';

export const revalidate = 60;

export const metadata: Metadata = {
  title: { absolute: 'Loja Gringa Style | Máscaras de Solda e Acessórios TIG' },
  description: 'Compre máscaras de solda personalizadas, EPIs, tochas e acessórios para soldagem TIG/MIG. Envio para todo o Brasil, PIX e até 12x no cartão.',
  alternates: { canonical: buildCanonicalUrl('/loja') },
  keywords: [
    'loja solda',
    'máscara de solda',
    'epi soldador',
    'acessórios tig',
    'tocha solda',
    'gringa style loja',
  ],
  openGraph: {
    title: 'Loja Gringa Style | Máscaras de Solda, EPIs e Acessórios TIG',
    description: 'Compre máscaras de solda personalizadas, EPIs, tochas e acessórios para soldagem TIG/MIG. Envio para todo o Brasil.',
    url: buildCanonicalUrl('/loja'),
    siteName: 'Gringa Style',
    locale: 'pt_BR',
    type: 'website',
    images: [
      {
        url: `${siteConfig.appUrl}/imagens/logo_gringa_style.png`,
        width: 800,
        height: 600,
        alt: 'Loja Gringa Style',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Loja Gringa Style | Máscaras de Solda, EPIs e Acessórios TIG',
    description: 'Compre máscaras de solda personalizadas, EPIs, tochas e acessórios para soldagem TIG/MIG.',
    images: [`${siteConfig.appUrl}/imagens/logo_gringa_style.png`],
  },
};

export default async function LojaPage() {
  const [products, categories, diasNovo] = await Promise.all([
    getCachedValue(
      async () => {
        let { data, error } = await supabase
          .from('produtos')
          .select(PUBLIC_PRODUCT_COLUMNS)
          .order('created_at', { ascending: false })
          .limit(12);

        if (error && isColumnMissingError(error)) {
          const fallback = await supabase
            .from('produtos')
            .select(PUBLIC_PRODUCT_COLUMNS_LEGACY)
            .order('created_at', { ascending: false })
            .limit(12);
          data = fallback.data as any;
          error = fallback.error;
        }

        if (error) throw error;
        return ((data || []) as Product[]).map((item) => stripInternalMerchantFields(item));
      },
      ['loja-products-list'],
      ['produtos', 'loja'],
      30,
    ),
    getCachedValue(
      async () => {
        const [{ data, error }, usedRes] = await Promise.all([
          supabase.from('categorias').select('*').order('nome'),
          supabase.from('produtos').select('categoria_id').not('categoria_id', 'is', null),
        ]);
        if (error) throw error;
        const categoriesList = data || [];
        if (usedRes.error) {
          console.warn('[LojaPage] falha ao filtrar categorias vazias:', usedRes.error);
          return categoriesList;
        }
        const usedCategoryIds = new Set(
          (usedRes.data || [])
            .map((row: { categoria_id: number | null }) => Number(row.categoria_id))
            .filter((id: number) => Number.isFinite(id)),
        );
        return categoriesList.filter((cat: { id: number }) => usedCategoryIds.has(Number(cat.id)));
      },
      ['loja-categories-list'],
      ['categorias', 'produtos', 'loja'],
      60,
    ).catch((err) => {
      console.error('[LojaPage] categorias indisponíveis:', err);
      return [];
    }),
    getCachedValue(
      async () => {
        const { data, error } = await supabase.from('configuracoes').select('*').eq('chave', 'dias_novo').maybeSingle();
        if (error) throw error;
        return (data ? parseInt(data.valor, 10) : 0) || 7;
      },
      ['loja-config-dias-novo'],
      ['configuracoes', 'loja'],
      60,
    ).catch((err) => {
      console.error('[LojaPage] config dias_novo indisponível:', err);
      return 7;
    }),
  ]);

  const lojaUrl = buildCanonicalUrl('/loja');
  const activePromoIds = products.filter((p) => isProductPromoActive(p)).map((p) => p.id);

  return (
    <>
      <BreadcrumbSchema items={[
        { name: 'Início', url: '/' },
        { name: 'Loja', url: lojaUrl },
      ]} />
      <ItemListSchema
        products={products.map((p) => ({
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
        }))}
        pageUrl={lojaUrl}
        name="Catálogo de Produtos | Loja Gringa Style"
      />
      <CollectionPageSchema page={{
        name: 'Loja Gringa Style',
        description: 'Catálogo de máscaras de solda personalizadas, EPIs e acessórios para soldagem TIG e MIG.',
        url: lojaUrl,
        products: products.map(p => ({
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
        })),
      }} />
      <HomeContent initialProducts={products} categories={categories} diasNovo={diasNovo} initialActivePromoIds={activePromoIds} />
    </>
  );
}
