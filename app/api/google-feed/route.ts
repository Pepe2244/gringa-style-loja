import { NextResponse } from 'next/server';
import { PHASE_PRODUCTION_BUILD } from 'next/constants';
import { supabase } from '@/lib/supabase';
import { createSupabaseAdminClient } from '@/lib/supabase-admin';
import { getActiveCampaign } from '@/lib/campaign-service';
import { buildGoogleMerchantFeedXml } from '@/lib/merchant-xml';
import { PUBLIC_PRODUCT_COLUMNS, PUBLIC_PRODUCT_COLUMNS_LEGACY } from '@/lib/merchant';
import { isColumnMissingError } from '@/lib/product-service';

export const revalidate = 60; // Revalida a cada 1 minuto para refletir estoque e preços rapidamente

export async function GET() {
  try {
    // JOIN com a tabela de categorias para obter a taxonomia real da loja (com paginação para >1000 itens)
    const PAGE_SIZE = 1000;
    const produtos: any[] = [];
    let from = 0;
    const activeCampaignPromise = getActiveCampaign();
    const hasServiceRole = Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY);
    const db = hasServiceRole ? createSupabaseAdminClient() : supabase;

    while (true) {
      let { data, error } = await db
        .from('produtos')
        .select(hasServiceRole ? '*, categorias ( nome )' : `${PUBLIC_PRODUCT_COLUMNS}, categorias ( nome )`)
        .order('id', { ascending: true })
        .range(from, from + PAGE_SIZE - 1);

      if (!hasServiceRole && error && isColumnMissingError(error)) {
        const fallback = await db
          .from('produtos')
          .select(`${PUBLIC_PRODUCT_COLUMNS_LEGACY}, categorias ( nome )`)
          .order('id', { ascending: true })
          .range(from, from + PAGE_SIZE - 1);
        data = fallback.data as any;
        error = fallback.error;
      }

      if (error) {
        console.error('Erro na DB ao gerar Feed:', error);
        throw error;
      }

      if (!data || data.length === 0) break;
      produtos.push(...data);
      if (data.length < PAGE_SIZE) break;
      from += PAGE_SIZE;
    }

    const activeCampaign = await activeCampaignPromise;
    const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || 'https://gringastylebr.com.br').replace(/\/+$/, '');
    const { xml } = buildGoogleMerchantFeedXml(produtos, {
      siteUrl: SITE_URL,
      activeCampaign,
      expandVariants: false,
    });

    return new NextResponse(xml, {
      headers: {
        'Content-Type': 'application/xml; charset=utf-8',
        'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=120',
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
