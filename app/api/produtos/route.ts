import { NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';
import { isColumnMissingError } from '@/lib/product-service';
import {
  PUBLIC_PRODUCT_COLUMNS,
  PUBLIC_PRODUCT_COLUMNS_LEGACY,
  resolveProductPurchaseEligibility,
  stripInternalMerchantFields,
  type MerchantProductInput,
} from '@/lib/merchant';
import {
  filterAndSortCatalogProducts,
  parseCatalogQueryParams,
  type SearchableCatalogProduct,
} from '@/lib/catalog-search';

// Quebra o cache estático do Next.js. Garante leitura em tempo real.
export const dynamic = 'force-dynamic';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' };

async function fetchCatalogBatch(params: {
  columns: string;
  from: number;
  to: number;
  categoria: number | null;
  exclude: number | null;
  inStockSqlFilter: boolean;
  legacyInStockOnly?: boolean;
}): Promise<{ data: Record<string, unknown>[] | null; error: unknown }> {
  let query = supabase
    .from('produtos')
    .select(params.columns)
    .order('created_at', { ascending: false })
    .range(params.from, params.to);

  if (params.inStockSqlFilter) {
    if (params.legacyInStockOnly) {
      query = query.eq('em_estoque', true);
    } else {
      query = query
        .or('em_estoque.eq.true,availability.eq.preorder,availability.eq.backorder')
        .or('availability.is.null,availability.neq.out_of_stock');
    }
  }

  if (params.categoria !== null) {
    query = query.eq('categoria_id', params.categoria);
  }

  if (params.exclude !== null) {
    query = query.neq('id', params.exclude);
  }

  const res = await query;
  return {
    data: (res.data as unknown as Record<string, unknown>[] | null) ?? null,
    error: res.error,
  };
}

async function fetchAllPublicProductsForSearch(params: {
  categoria: number | null;
  exclude: number | null;
}): Promise<SearchableCatalogProduct[]> {
  const PAGE_SIZE = 1000;
  const MAX_PAGES = 10;
  const allRows: SearchableCatalogProduct[] = [];
  let useLegacyColumns = false;

  for (let page = 0; page < MAX_PAGES; page++) {
    const from = page * PAGE_SIZE;
    const to = from + PAGE_SIZE - 1;
    let { data, error } = await fetchCatalogBatch({
      columns: useLegacyColumns ? PUBLIC_PRODUCT_COLUMNS_LEGACY : PUBLIC_PRODUCT_COLUMNS,
      from,
      to,
      categoria: params.categoria,
      exclude: params.exclude,
      inStockSqlFilter: false,
    });

    if (error && !useLegacyColumns && isColumnMissingError(error)) {
      useLegacyColumns = true;
      const fallback = await fetchCatalogBatch({
        columns: PUBLIC_PRODUCT_COLUMNS_LEGACY,
        from,
        to,
        categoria: params.categoria,
        exclude: params.exclude,
        inStockSqlFilter: false,
      });
      data = fallback.data;
      error = fallback.error;
    }

    if (error) {
      throw error;
    }

    const batch = data || [];
    for (const row of batch) {
      allRows.push(stripInternalMerchantFields(row) as unknown as SearchableCatalogProduct);
    }

    if (batch.length < PAGE_SIZE) {
      break;
    }
  }

  return allRows;
}

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const parsed = parseCatalogQueryParams(url.searchParams);
    if (!parsed.ok) {
      return NextResponse.json({ error: parsed.error }, { status: parsed.status });
    }

    const queryParams = parsed.params;

    if (!queryParams.requiresFullCatalogScan) {
      let { data, error } = await fetchCatalogBatch({
        columns: PUBLIC_PRODUCT_COLUMNS,
        from: queryParams.from,
        to: queryParams.to,
        categoria: queryParams.categoria,
        exclude: queryParams.exclude,
        inStockSqlFilter: queryParams.apenasEstoque,
      });

      if (error && isColumnMissingError(error)) {
        const fallback = await fetchCatalogBatch({
          columns: PUBLIC_PRODUCT_COLUMNS_LEGACY,
          from: queryParams.from,
          to: queryParams.to,
          categoria: queryParams.categoria,
          exclude: queryParams.exclude,
          inStockSqlFilter: queryParams.apenasEstoque,
          legacyInStockOnly: true,
        });
        data = fallback.data;
        error = fallback.error;
      }

      if (error) throw error;

      const sanitized = (data || []).map((row) => stripInternalMerchantFields(row));
      const filtered = queryParams.apenasEstoque
        ? sanitized.filter(
            (row) =>
              resolveProductPurchaseEligibility(row as unknown as MerchantProductInput).purchasable
          )
        : sanitized;

      return NextResponse.json(filtered);
    }

    const catalogProducts = await fetchAllPublicProductsForSearch({
      categoria: queryParams.categoria,
      exclude: queryParams.exclude,
    });

    const result = filterAndSortCatalogProducts(catalogProducts, queryParams, Date.now());

    if (queryParams.includeMeta) {
      return NextResponse.json(
        {
          items: result.items,
          total: result.total,
          hasMore: result.hasMore,
          from: queryParams.from,
          limit: queryParams.limit,
        },
        { status: 200, headers: NO_STORE_HEADERS }
      );
    }

    return NextResponse.json(result.items, {
      status: 200,
      headers: {
        ...NO_STORE_HEADERS,
        'X-Total-Count': String(result.total),
        'X-Has-More': String(result.hasMore),
      },
    });
  } catch (error) {
    console.error('Erro em GET /api/produtos:', error);
    return NextResponse.json({ error: 'Erro ao buscar produtos.' }, { status: 500 });
  }
}
