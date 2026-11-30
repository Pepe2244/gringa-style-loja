import { NextResponse } from 'next/server';
import { PHASE_PRODUCTION_BUILD } from 'next/constants';
import { supabase } from '@/lib/supabase';
import { getActiveCampaign } from '@/lib/campaign-service';
import { buildGoogleMerchantFeedXml } from '@/lib/merchant-xml';

export const revalidate = 300; // Revalida a cada 5 minutos para refletir estoque rapidamente

export async function GET() {
  try {
    // JOIN com a tabela de categorias para obter a taxonomia real da loja (com paginação para >1000 itens)
    const PAGE_SIZE = 1000;
    const produtos: any[] = [];
    let from = 0;
    const activeCampaignPromise = getActiveCampaign();

    while (true) {
      const { data, error } = await supabase
        .from('produtos')
        .select(`
          *,
          categorias (
            nome
          )
        `)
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

    const activeCampaign = await activeCampaignPromise;
    const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || 'https://gringastylebr.com.br').replace(/\/+$/, '');
    const { xml } = buildGoogleMerchantFeedXml(produtos, {
      siteUrl: SITE_URL,
      activeCampaign,
    });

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
