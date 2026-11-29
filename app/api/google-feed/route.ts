import { NextResponse } from 'next/server';
import { PHASE_PRODUCTION_BUILD } from 'next/constants';
import { supabase } from '@/lib/supabase';
import { getCanonicalProductSlug } from '@/utils/slugify';
import { getProductTaxonomy } from '@/lib/taxonomy';
import { isProductPromoActive } from '@/lib/checkout-pricing';
import { buildSalePriceEffectiveDate } from '@/lib/feed-pricing';
import { buildStorageUrl, isLegacyDeadStorageUrl } from '@/lib/site-config';
import { isProntaEntrega } from '@/utils/productAvailability';

export const revalidate = 300; // Revalida a cada 5 minutos para refletir estoque rapidamente

export async function GET() {
  try {
    // JOIN com a tabela de categorias para obter a taxonomia real da loja (com paginação para >1000 itens)
    const PAGE_SIZE = 1000;
    const produtos: any[] = [];
    let from = 0;

    while (true) {
      const { data, error } = await supabase
        .from('produtos')
        .select(`
          *,
          categorias (
            nome
          )
        `)
        .eq('em_estoque', true)
        .order('id', { ascending: true })
        .range(from, from + PAGE_SIZE - 1);

      if (error) {
        console.error('Erro na DB ao gerar Feed:', error);
        throw error;
      }

      if (!data || data.length === 0) break;
      produtos.push(...data);
      if (data.length < PAGE_SIZE) break;
      from += PAGE_SIZE;
    }

    const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || 'https://gringastylebr.com.br').replace(/\/+$/, '');

    const cleanFeedText = (text: string | null | undefined): string => {
      if (!text) return '';
      return String(text)
        .replace(/<[^>]*>?/gm, '')
        .replace(/&quot;|&#34;/gi, '"')
        .replace(/&apos;|&#39;/gi, "'")
        .replace(/&amp;/gi, '&')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&nbsp;/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    };

    const escapeXml = (unsafe: string | null | undefined) => {
      if (!unsafe) return '';
      return String(unsafe)
        .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
        .replace(/[<>&'"]/g, (c) => {
          switch (c) {
            case '<': return '&lt;';
            case '>': return '&gt;';
            case '&': return '&amp;';
            case '\'': return '&apos;';
            case '"': return '&quot;';
            default: return c;
          }
        });
    };

    const formatImageUrl = (url: unknown): string | null => {
      if (!url || typeof url !== 'string') return null;
      const trimmed = url.trim();
      if (!trimmed || isLegacyDeadStorageUrl(trimmed)) return null;
      // Ignora vídeos
      if (/\.(mp4|webm|mov|ogg|avi|mkv)($|\?)/i.test(trimmed)) return null;
      if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) return trimmed;
      const resolved = buildStorageUrl(trimmed);
      if (resolved.startsWith('http://') || resolved.startsWith('https://')) return resolved;
      return `${SITE_URL}${resolved.startsWith('/') ? resolved : `/${resolved}`}`;
    };

    let itemsXml = '';

    (produtos || []).forEach((produto: any) => {
      // Coleta imagens de media_urls e imagens descartando vídeos e duplicatas (até 4 fotos)
      const rawMediaList = [
        ...(Array.isArray(produto.media_urls) ? produto.media_urls : []),
        ...(Array.isArray(produto.imagens) ? produto.imagens : []),
      ];

      const validImages: string[] = [];
      const seenImages = new Set<string>();

      for (const raw of rawMediaList) {
        const formatted = formatImageUrl(raw);
        if (formatted && !seenImages.has(formatted)) {
          seenImages.add(formatted);
          validImages.push(formatted);
          if (validImages.length >= 4) break; // Limite de 4 imagens automáticas
        }
      }

      if (validImages.length === 0) return;

      const mainImage = validImages[0];
      const additionalImages = validImages.slice(1);

      const canonicalSlug = getCanonicalProductSlug(produto);
      const productUrl = `${SITE_URL}/produto/${canonicalSlug}`;

      const precoNum = Number(produto.preco);
      if (!Number.isFinite(precoNum) || precoNum <= 0) return;

      const precoBase = precoNum.toFixed(2);
      const promoNum = produto.preco_promocional !== null && produto.preco_promocional !== undefined
        ? Number(produto.preco_promocional)
        : NaN;
      const isPromo = isProductPromoActive(produto);
      const salePrice = (isPromo && Number.isFinite(promoNum) && promoNum > 0 && promoNum < precoNum)
        ? promoNum.toFixed(2)
        : null;

      const productTitle = cleanFeedText(produto.nome);
      const descricaoText = cleanFeedText(produto.descricao) || productTitle;
      
      // Extração de dados dinâmicos e taxonomia Google oficial
      const categoriaNome = produto.categorias?.nome || 'Diversos';
      const brandName = produto.marca || 'Gringa Style';
      const mpnCode = `GS-${String(produto.id).padStart(3, '0')}`;
      const rawGtin = produto.gtin13 ? String(produto.gtin13).trim() : '';
      const hasValidGtin = /^\d{8,14}$/.test(rawGtin);

      // Taxonomia oficial rigorosa da Gringa Style (impede desvios como CDs/DVDs no Google Shopping)
      const taxonomy = getProductTaxonomy(productTitle, categoriaNome);
      const prontaEntrega = isProntaEntrega(produto);

      const additionalImagesXml = additionalImages
        .map((img) => `\n            <g:additional_image_link>${escapeXml(img)}</g:additional_image_link>`)
        .join('');

      itemsXml += `
        <item>
            <g:id>${produto.id}</g:id>
            <g:title>${escapeXml(productTitle)}</g:title>
            <g:description>${escapeXml(descricaoText)}</g:description>
            <g:link>${escapeXml(productUrl)}</g:link>
            <g:image_link>${escapeXml(mainImage)}</g:image_link>${additionalImagesXml}
            <g:condition>new</g:condition>
            <g:availability>in_stock</g:availability>
            <g:price>${precoBase} BRL</g:price>
            <g:google_product_category>${escapeXml(taxonomy.googleCategoryPath)}</g:google_product_category>
            <g:product_type>${escapeXml(taxonomy.productType)}</g:product_type>
            <g:brand>${escapeXml(brandName)}</g:brand>
            <g:mpn>${escapeXml(mpnCode)}</g:mpn>
            <g:custom_label_0>${prontaEntrega ? 'Pronta Entrega' : 'Sob Encomenda'}</g:custom_label_0>
            <g:min_handling_time>${prontaEntrega ? 1 : 5}</g:min_handling_time>
            <g:max_handling_time>${prontaEntrega ? 2 : 10}</g:max_handling_time>`;
      
      // Validação de Identificadores (Conforme diretrizes oficiais do Google Merchant Center)
      if (hasValidGtin) {
          itemsXml += `\n            <g:gtin>${escapeXml(rawGtin)}</g:gtin>`;
          itemsXml += `\n            <g:identifier_exists>yes</g:identifier_exists>`;
      } else {
          // Produtos artesanais/personalizados sem código de barras EAN/GTIN de fábrica
          itemsXml += `\n            <g:identifier_exists>no</g:identifier_exists>`;
      }

      // Frete base alinhado com o checkout real (evita suspensão por divergência de frete)
      itemsXml += `
            <g:shipping>
                <g:country>BR</g:country>
                <g:service>Correios PAC</g:service>
                <g:price>28.90 BRL</g:price>
            </g:shipping>`;

      if (salePrice) {
        const effectiveDate = buildSalePriceEffectiveDate(produto.inicio_promocao, produto.fim_promocao);
        itemsXml += `
            <g:sale_price>${salePrice} BRL</g:sale_price>`;
        if (effectiveDate) {
          itemsXml += `
            <g:sale_price_effective_date>${effectiveDate}</g:sale_price_effective_date>`;
        }
      }

      itemsXml += `
        </item>`;
    });

    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss xmlns:g="http://base.google.com/ns/1.0" version="2.0">
    <channel>
        <title>Gringa Style</title>
        <link>${escapeXml(SITE_URL)}</link>
        <description>Catálogo Oficial de Produtos Gringa Style</description>
${itemsXml}
    </channel>
</rss>`;

    return new NextResponse(xml, {
      headers: {
        'Content-Type': 'application/xml; charset=utf-8',
        'Cache-Control': 's-maxage=300, stale-while-revalidate=3600',
      },
    });
  } catch (error) {
    console.error('ERRO CRÍTICO AO GERAR FEED XML:', error);
    if (process.env.NEXT_PHASE === PHASE_PRODUCTION_BUILD) {
      return new NextResponse('Erro interno ao gerar o feed do Google Merchant.', { status: 500 });
    }
    throw error;
  }
}
