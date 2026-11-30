import { NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';
import { isColumnMissingError } from '@/lib/product-service';
import {
  PUBLIC_PRODUCT_COLUMNS,
  PUBLIC_PRODUCT_COLUMNS_LEGACY,
  resolveProductPurchaseEligibility,
  stripInternalMerchantFields,
} from '@/lib/merchant';

// Quebra o cache estático do Next.js. Garante leitura em tempo real.
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const from = Number(url.searchParams.get('from') ?? 0);
    const limitParam = url.searchParams.get('limit');
    const toParam = url.searchParams.get('to');
    const limit = limitParam === null ? null : Number(limitParam);
    const to = limit === null
      ? Number(toParam ?? 11)
      : from + limit - 1;

    if (
      !Number.isSafeInteger(from) || from < 0 || from > 10_000 ||
      (limit !== null && (!Number.isSafeInteger(limit) || limit < 1 || limit > 48)) ||
      !Number.isSafeInteger(to) || to < from || to - from + 1 > 48
    ) {
      return NextResponse.json({ error: 'Parâmetros de paginação inválidos.' }, { status: 400 });
    }

    const categoryId = url.searchParams.get('categoria')?.trim();
    const excludeId = url.searchParams.get('exclude')?.trim();
    if ((categoryId && categoryId.length > 100) || (excludeId && excludeId.length > 64)) {
      return NextResponse.json({ error: 'Parâmetros de filtro inválidos.' }, { status: 400 });
    }

    const inStockOnly = url.searchParams.get('apenas_estoque') === 'true';

    let numCategory: number | null = null;
    if (categoryId) {
      const parsedCategory = Number(categoryId);
      if (Number.isSafeInteger(parsedCategory) && parsedCategory > 0) {
        numCategory = parsedCategory;
      } else {
        return NextResponse.json({ error: 'Parâmetro categoria inválido.' }, { status: 400 });
      }
    }

    let numEx: number | null = null;
    if (excludeId) {
      const parsedEx = Number(excludeId);
      if (Number.isSafeInteger(parsedEx) && parsedEx > 0) {
        numEx = parsedEx;
      }
    }

    let query = supabase
      .from('produtos')
      .select(PUBLIC_PRODUCT_COLUMNS)
      .order('created_at', { ascending: false })
      .range(from, to);

    if (inStockOnly) {
      query = query
        .or('em_estoque.eq.true,availability.eq.preorder,availability.eq.backorder')
        .or('availability.is.null,availability.neq.out_of_stock');
    }

    if (numCategory !== null) {
      query = query.eq('categoria_id', numCategory);
    }

    if (numEx !== null) {
      query = query.neq('id', numEx);
    }

    let { data, error } = await query;
    if (error && isColumnMissingError(error)) {
      let fallbackQuery = supabase
        .from('produtos')
        .select(PUBLIC_PRODUCT_COLUMNS_LEGACY)
        .order('created_at', { ascending: false })
        .range(from, to);
      if (inStockOnly) fallbackQuery = fallbackQuery.eq('em_estoque', true);
      if (numCategory !== null) fallbackQuery = fallbackQuery.eq('categoria_id', numCategory);
      if (numEx !== null) fallbackQuery = fallbackQuery.neq('id', numEx);
      const fallback = await fallbackQuery;
      data = fallback.data as any;
      error = fallback.error;
    }
    if (error) throw error;

    const sanitized = ((data as any[]) || []).map((row) => stripInternalMerchantFields(row));
    const filtered = inStockOnly
      ? sanitized.filter((row) => resolveProductPurchaseEligibility(row).purchasable)
      : sanitized;

    return NextResponse.json(filtered);
  } catch (error) {
    console.error('Erro em GET /api/produtos:', error);
    return NextResponse.json({ error: 'Erro ao buscar produtos.' }, { status: 500 });
  }
}