import { NextResponse } from 'next/server';
import { PHASE_PRODUCTION_BUILD } from 'next/constants';
import { supabase } from '@/lib/supabase';
import { createSupabaseAdminClient } from '@/lib/supabase-admin';
import { getActiveCampaign } from '@/lib/campaign-service';
import { buildGoogleMerchantFeedXml, resolveMerchantExpandVariantProductIds } from '@/lib/merchant-xml';
import {
  cleanMerchantText,
  PUBLIC_PRODUCT_COLUMNS,
  PUBLIC_PRODUCT_COLUMNS_LEGACY,
  type ShippingPolicyRecord,
} from '@/lib/merchant';
import { isColumnMissingError } from '@/lib/product-service';

export const dynamic = 'force-dynamic';

function isMissingShippingPoliciesTableError(error: any): boolean {
  if (!error) return false;
  if (isColumnMissingError(error)) return true;
  const code = typeof error.code === 'string' ? error.code : '';
  if (code === '42P01' || code === 'PGRST205') return true;
  const message = typeof error.message === 'string' ? error.message.toLowerCase() : '';
  return message.includes('does not exist') || message.includes('could not find the table');
}

export async function GET() {
  try {
    // JOIN com a tabela de categorias para obter a taxonomia real da loja (com paginação para >1000 itens)
    const PAGE_SIZE = 1000;
    const produtos: any[] = [];
    let from = 0;
    const activeCampaignPromise = getActiveCampaign();
    const hasServiceRole = Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY);
    const adminClient = hasServiceRole ? createSupabaseAdminClient() : null;
    const db = adminClient ?? supabase;
    const shippingPoliciesPromise = adminClient
      ? adminClient.from('shipping_policies').select('*').eq('active', true)
      : Promise.resolve({ data: [] as ShippingPolicyRecord[], error: null });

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

    const [activeCampaign, shippingPoliciesResult] = await Promise.all([
      activeCampaignPromise,
      shippingPoliciesPromise,
    ]);

    let shippingPolicies: ShippingPolicyRecord[] = [];
    if (shippingPoliciesResult.error) {
      if (!isMissingShippingPoliciesTableError(shippingPoliciesResult.error)) {
        console.error('Erro na DB ao buscar políticas de frete do Feed:', shippingPoliciesResult.error);
        throw shippingPoliciesResult.error;
      }
    } else if (Array.isArray(shippingPoliciesResult.data)) {
      shippingPolicies = shippingPoliciesResult.data as ShippingPolicyRecord[];
    }

    const shippingPoliciesById = new Map<string, ShippingPolicyRecord>();
    const shippingPoliciesByLabel = new Map<string, ShippingPolicyRecord>();
    for (const policy of shippingPolicies) {
      const id = cleanMerchantText(policy?.id);
      if (id) {
        shippingPoliciesById.set(id, policy);
      }
      const label = cleanMerchantText(policy?.shipping_label);
      if (label) {
        shippingPoliciesByLabel.set(label, policy);
      }
    }

    const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || 'https://gringastylebr.com.br').replace(/\/+$/, '');
    const expandVariantProductIds = resolveMerchantExpandVariantProductIds(
      process.env.MERCHANT_EXPAND_VARIANT_IDS
    );
    const { xml } = buildGoogleMerchantFeedXml(produtos, {
      siteUrl: SITE_URL,
      activeCampaign,
      expandVariants: false,
      expandVariantProductIds,
      shippingPoliciesById,
      shippingPoliciesByLabel,
    });

    return new NextResponse(xml, {
      headers: {
        'Content-Type': 'application/xml; charset=utf-8',
        'Cache-Control': 'no-store',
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
