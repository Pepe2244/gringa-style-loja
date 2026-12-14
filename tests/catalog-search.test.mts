import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
    filterAndSortCatalogProducts,
    matchesCatalogSearch,
    parseCatalogQueryParams,
    type SearchableCatalogProduct,
} from '../lib/catalog-search.ts';

const NOW_MS = Date.parse('2026-12-12T12:00:00Z');

function makeProduct(
    id: number,
    overrides: Partial<SearchableCatalogProduct> = {}
): SearchableCatalogProduct {
    return {
        id,
        nome: `Produto Genérico ${id}`,
        descricao: `Descrição padrão do item ${id}`,
        preco: 100 + id,
        preco_promocional: null,
        preco_pix: null,
        em_estoque: true,
        categoria_id: 1,
        created_at: new Date(NOW_MS - (id + 20) * 86_400_000).toISOString(),
        tags: [],
        availability: 'in_stock',
        ...overrides,
    };
}

test('parseCatalogQueryParams validates pagination, search term, price bounds, and sort options', () => {
    const defaults = parseCatalogQueryParams(new URLSearchParams());
    assert.equal(defaults.ok, true);
    if (defaults.ok) {
        assert.equal(defaults.params.from, 0);
        assert.equal(defaults.params.to, 11);
        assert.equal(defaults.params.q, '');
        assert.equal(defaults.params.ordenar, 'padrao');
        assert.equal(defaults.params.requiresFullCatalogScan, false);
    }

    const withSearch = parseCatalogQueryParams(
        new URLSearchParams('q=Oudopanda&from=0&limit=12&include_meta=true&ordenar=menor-preco')
    );
    assert.equal(withSearch.ok, true);
    if (withSearch.ok) {
        assert.equal(withSearch.params.q, 'Oudopanda');
        assert.equal(withSearch.params.requiresFullCatalogScan, true);
        assert.equal(withSearch.params.includeMeta, true);
        assert.equal(withSearch.params.ordenar, 'menor-preco');
    }

    const invalidCases = [
        'from=-1',
        'from=0&limit=49',
        'from=5&to=2',
        `q=${'a'.repeat(101)}`,
        'categoria=abc',
        'categoria=0',
        'exclude=-5',
        'apenas_estoque=talvez',
        'apenas_desconto=1',
        'preco_min=500&preco_max=100',
        'preco_min=-10',
        'ordenar=aleatorio',
        'dias_novo=0',
    ];

    for (const qs of invalidCases) {
        const res = parseCatalogQueryParams(new URLSearchParams(qs));
        assert.equal(res.ok, false, `Esperado erro 400 para: ${qs}`);
        if (!res.ok) assert.equal(res.status, 400);
    }
});

test('full-catalog search finds items beyond the first 12 products before paginating', () => {
    // 12 primeiros itens recentes sem "Oudopanda" + lente #3 e camiseta #13 fora da primeira página
    const firstPageItems = Array.from({ length: 12 }, (_, idx) =>
        makeProduct(100 - idx, {
            nome: `Mascara Solda Estilo ${idx + 1}`,
            categoria_id: 6,
            created_at: new Date(NOW_MS - idx * 3600_000).toISOString(),
        })
    );

    const passiveLens = makeProduct(3, {
        nome: 'Lente de Solda Passiva Oudopanda - Classe Óptica 1/1/1/1 Profissional',
        descricao: 'Lente passiva importada com filtro óptico nítido.',
        categoria_id: 9,
        preco: 550,
    });
    const shirt = makeProduct(13, {
        nome: 'Camiseta Gringa Style & Oudopanda - Premium Edição Soldador',
        descricao: 'Algodão penteado conforto diário.',
        categoria_id: 4,
        preco: 85,
    });

    const catalog = [...firstPageItems, shirt, passiveLens];
    const parsed = parseCatalogQueryParams(
        new URLSearchParams('q=Oudopanda&from=0&limit=12&include_meta=true')
    );
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;

    const result = filterAndSortCatalogProducts(catalog, parsed.params, NOW_MS);
    assert.equal(result.total, 2);
    assert.equal(result.hasMore, false);
    assert.deepEqual(
        result.items.map((p) => p.id).sort((a, b) => a - b),
        [3, 13]
    );
});

test('search supports case-insensitive, accent-insensitive, description text, stop words, and filters + sorting across catalog', () => {
    const catalog = [
        ...Array.from({ length: 12 }, (_, idx) =>
            makeProduct(200 + idx, { nome: `Item Comum ${idx + 1}`, categoria_id: 1, preco: 300 })
        ),
        makeProduct(23, {
            nome: 'Óculos Steelflex Neon — Proteção Ocular',
            descricao: 'Haste flexível para serralheria e solda.',
            categoria_id: 7,
            preco: 90,
            preco_promocional: 75,
        }),
        makeProduct(3, {
            nome: 'Lente de Solda Passiva Oudopanda',
            descricao: 'Proteção ocular com filtro escurecido.',
            categoria_id: 9,
            preco: 550,
            em_estoque: true,
        }),
        makeProduct(13, {
            nome: 'Camiseta Gringa Style & Oudopanda',
            descricao: 'Edição especial em algodão.',
            categoria_id: 4,
            preco: 85,
            em_estoque: false,
            availability: 'out_of_stock',
        }),
    ];

    // Sem acentos ("oculos") encontra Óculos fora da 1ª página
    const accentRes = parseCatalogQueryParams(new URLSearchParams('q=oculos&include_meta=true'));
    assert.equal(accentRes.ok, true);
    if (accentRes.ok) {
        const out = filterAndSortCatalogProducts(catalog, accentRes.params, NOW_MS);
        assert.deepEqual(out.items.map((p) => p.id), [23]);
    }

    // Busca na descrição + stop-word ("haste de serralheria")
    const descRes = parseCatalogQueryParams(
        new URLSearchParams('q=haste de serralheria&include_meta=true')
    );
    assert.equal(descRes.ok, true);
    if (descRes.ok) {
        const out = filterAndSortCatalogProducts(catalog, descRes.params, NOW_MS);
        assert.deepEqual(out.items.map((p) => p.id), [23]);
    }

    // Filtro por categoria + estoque durante a busca
    const comboRes = parseCatalogQueryParams(
        new URLSearchParams('q=Oudopanda&categoria=9&apenas_estoque=true&include_meta=true')
    );
    assert.equal(comboRes.ok, true);
    if (comboRes.ok) {
        const out = filterAndSortCatalogProducts(catalog, comboRes.params, NOW_MS);
        assert.deepEqual(out.items.map((p) => p.id), [3]);
    }

    // Filtro de desconto em todo o catálogo (Óculos em promo #23 fora da 1ª página aparece)
    const discountRes = parseCatalogQueryParams(
        new URLSearchParams('apenas_desconto=true&include_meta=true')
    );
    assert.equal(discountRes.ok, true);
    if (discountRes.ok) {
        const out = filterAndSortCatalogProducts(catalog, discountRes.params, NOW_MS);
        assert.deepEqual(out.items.map((p) => p.id), [23]);
    }

    // Ordenação menor-preco sobre todo o catálogo traz os baratos da página 2 primeiro
    const sortRes = parseCatalogQueryParams(
        new URLSearchParams('ordenar=menor-preco&from=0&limit=3&include_meta=true')
    );
    assert.equal(sortRes.ok, true);
    if (sortRes.ok) {
        const out = filterAndSortCatalogProducts(catalog, sortRes.params, NOW_MS);
        assert.equal(out.hasMore, true);
        assert.equal(out.total, catalog.length);
        assert.deepEqual(out.items.map((p) => p.id), [23, 13, 200]);
    }

    // Termo inexistente retorna vazio
    assert.equal(matchesCatalogSearch(catalog[0], 'termoinexistente999'), false);
});

test('route.ts preserves public projection and stripInternalMerchantFields', () => {
    const routePath = path.join(process.cwd(), 'app', 'api', 'produtos', 'route.ts');
    const content = fs.readFileSync(routePath, 'utf8');
    assert.match(content, /PUBLIC_PRODUCT_COLUMNS/);
    assert.match(content, /stripInternalMerchantFields/);
    assert.doesNotMatch(content, /INFINITEPAY|service_role|supabase-admin/i);
});
