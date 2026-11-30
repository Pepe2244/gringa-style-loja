import { NextResponse } from 'next/server';
import { isAdminAuthenticated } from '@/lib/admin-auth';
import { getActiveCampaign } from '@/lib/campaign-service';
import { validateMerchantCatalog, type MerchantProductInput } from '@/lib/merchant';
import { siteConfig } from '@/lib/site-config';
import { createSupabaseAdminClient } from '@/lib/supabase-admin';

export const dynamic = 'force-dynamic';

const PAGE_SIZE = 1000;
const MAX_PAGES = 20;

export async function GET() {
    if (!(await isAdminAuthenticated())) {
        return NextResponse.json({ error: 'Não autorizado' }, { status: 401 });
    }

    try {
        const client = createSupabaseAdminClient();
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

        const [produtos, activeCampaign] = await Promise.all([
            fetchAllProducts(),
            getActiveCampaign(),
        ]);

        const diagnostic = validateMerchantCatalog(produtos, {
            siteUrl: siteConfig.appUrl,
            activeCampaign,
        });

        return NextResponse.json(diagnostic, {
            headers: { 'Cache-Control': 'no-store' },
        });
    } catch (error) {
        console.error('Erro ao gerar diagnóstico Merchant:', error);
        return NextResponse.json(
            { error: 'Erro ao gerar diagnóstico Merchant.' },
            { status: 500 }
        );
    }
}
