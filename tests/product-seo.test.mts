import assert from 'node:assert/strict';
import test from 'node:test';
import {
    MAX_SEO_DESCRIPTION_LENGTH,
    MAX_SEO_TITLE_LENGTH,
    formatSEODescription,
    formatSEOTitle,
    normalizeProductNameForSEO,
    truncateAtWord,
    truncateTitleText,
} from '../lib/product-seo.ts';

const DANGLING_END_RE = /\s+(a|as|o|os|e|ou|de|da|do|das|dos|em|no|na|nos|nas|com|sem|para|por|p\/|&|-|–|—|\|)$/i;

test('Mascara ID 28 gera titulo limpo com Couro Legitimo sem duplicar marca nem cortar palavra', () => {
    const nome = 'Máscara de Solda Personalizada Gringa Style - Couro Legítimo & Alta Performance';
    const title = formatSEOTitle(nome, '950,00', true, false);

    assert.equal(title, 'Máscara de Solda Personalizada Couro Legítimo | Gringa Style');
    assert.ok(title.length <= MAX_SEO_TITLE_LENGTH);
    assert.ok(!title.includes('...'));
    assert.ok(!title.includes('Styl...'));
    assert.equal(title.match(/gringa style/gi)?.length, 1);
    assert.ok(title.includes('Couro Legítimo'));

    const description = formatSEODescription({
        nome,
        precoFormatado: '950,00',
        estoqueTexto: 'Sob encomenda com envio para todo o Brasil',
        descricao:
            'Eleve o nível do seu trabalho com a Máscara de Solda Gringa Style, revestimento em couro legítimo tratado e lente automática.',
    });

    assert.ok(description.length <= MAX_SEO_DESCRIPTION_LENGTH);
    assert.ok(!description.endsWith('com…'));
    assert.ok(!description.includes('…'));
    assert.ok(description.includes('Couro Legítimo'));
    assert.ok(description.includes('R$ 950,00'));
    assert.ok(description.includes('12x no cartão'));
});

test('Mascara ID 38 gera titulo distinto da Mascara ID 28 e sem duplicar Gringa Style', () => {
    const nome28 = 'Máscara de Solda Personalizada Gringa Style - Couro Legítimo & Alta Performance';
    const nome38 = 'Máscara de Solda Personalizada Gringa Style - Edição Custom';

    const title28 = formatSEOTitle(nome28, '950,00', true, false);
    const title38 = formatSEOTitle(nome38, '950,00', true, false);

    assert.equal(title38, 'Máscara de Solda Personalizada Edição Custom | Gringa Style');
    assert.ok(title38.length <= MAX_SEO_TITLE_LENGTH);
    assert.notEqual(title28, title38);
    assert.equal(title38.match(/gringa style/gi)?.length, 1);
});

test('Collab ID 13 preserva Gringa Style & Oudopanda sem duplicar sufixo de marca', () => {
    const nome = 'Camiseta Gringa Style & Oudopanda - Premium Edição Soldador';
    const normalized = normalizeProductNameForSEO(nome);

    assert.equal(normalized.brandAlreadyInName, true);
    assert.equal(normalized.cleanName, nome);

    const title = formatSEOTitle(nome, '129,90', true, true);
    assert.equal(title, 'Camiseta Gringa Style & Oudopanda - Premium Edição Soldador');
    assert.ok(title.length <= MAX_SEO_TITLE_LENGTH);
    assert.equal(title.match(/gringa style/gi)?.length, 1);
    assert.ok(title.includes('Oudopanda'));
});

test('Todos os titulos longos reais do catalogo respeitam 60 chars, nao cortam palavras e nao duplicam marca', () => {
    const longCatalogCases = [
        {
            nome: 'Máscara de Caldeira Gringa Style - Especial para Parede de Caldeiraria',
            preco: '780,00',
            emEstoque: true,
            prontaEntrega: false,
        },
        {
            nome: 'Camisa de Soldador Gringa Style Manga Longa - Tecido Retardante a Chamas',
            preco: '249,90',
            emEstoque: true,
            prontaEntrega: true,
        },
        {
            nome: 'Camiseta Gringa Style Artist Series - Estampas Exclusivas Autorais',
            preco: '119,90',
            emEstoque: true,
            prontaEntrega: true,
        },
        {
            nome: 'Bota de Segurança Detroit Pro Bracol - Cano Médio Preto e Vermelho',
            preco: '389,90',
            emEstoque: true,
            prontaEntrega: true,
        },
        {
            nome: 'Lente de Solda Passiva Oudopanda - Classe Óptica 1/1/1/1 Profissional',
            preco: '45,00',
            emEstoque: true,
            prontaEntrega: true,
        },
        {
            nome: 'Máscara de Solda Gringa Style - Linha Sand Croco',
            preco: '980,00',
            emEstoque: true,
            prontaEntrega: false,
        },
    ];

    for (const item of longCatalogCases) {
        const title = formatSEOTitle(item.nome, item.preco, item.emEstoque, item.prontaEntrega);
        assert.ok(title.length <= MAX_SEO_TITLE_LENGTH, `Título excedeu 60 chars: ${title} (${title.length})`);
        assert.ok(!title.includes('...'), `Título não deve ter reticências: ${title}`);
        assert.equal(
            title.match(/gringa style/gi)?.length ?? 0,
            1,
            `Título deve conter marca exatamente 1 vez: ${title}`,
        );

        const withoutSuffix = title
            .replace(/\s*\|\s*Gringa Style$/i, '')
            .replace(/\s*\|\s*(Pronta Entrega|Sob Encomenda|Indisponível)$/i, '')
            .replace(/\s*-\s*R\$\s*[\d.,]+$/i, '')
            .trim();
        assert.ok(!DANGLING_END_RE.test(withoutSuffix), `Título terminou com conector solto: ${title}`);

        // Verifica que cada palavra do prefixo preservado aparece inteira no nome normalizado
        const normalized = normalizeProductNameForSEO(item.nome).cleanName.toLowerCase();
        const words = withoutSuffix.toLowerCase().split(/\s+/).filter((w) => !['-', '–', '—', '|', '&'].includes(w));
        for (const word of words) {
            assert.ok(
                normalized.split(/\s+/).includes(word),
                `Palavra "${word}" cortada ou alterada indevidamente em "${title}" (base: "${normalized}")`,
            );
        }
    }
});

test('Produtos curtos e casos extremos mantem formatacao comercial e de estoque', () => {
    assert.equal(
        formatSEOTitle('Boné Aba Curva - Gringa Style---Promo', '89,90', true, true),
        'Boné Aba Curva - R$ 89,90 | Pronta Entrega | Gringa Style',
    );
    assert.equal(
        formatSEOTitle('Carneira Exclusiva Gringa Style', '140,00', true, false),
        'Carneira Exclusiva - R$ 140,00 | Gringa Style',
    );
    assert.equal(
        formatSEOTitle('Óculos Steelflex Neon', '59,90', false, true),
        'Óculos Steelflex Neon | Indisponível | Gringa Style',
    );
    assert.equal(
        formatSEOTitle('Gringa Style', '100,00', true, true),
        'Gringa Style - R$ 100,00 | Pronta Entrega',
    );
});

test('truncateTitleText e truncateAtWord respeitam limite de palavra e evitam finais artificiais', () => {
    assert.equal(
        truncateTitleText('Máscara de Solda Personalizada Couro Legítimo & Alta Performance', 45),
        'Máscara de Solda Personalizada Couro Legítimo',
    );

    const truncatedDesc = truncateAtWord(
        'Produto especial para soldadores com proteção contra respingos e faíscas de alta intensidade em aço carbono',
        66,
    );
    assert.ok(truncatedDesc.length <= 66);
    assert.ok(truncatedDesc.endsWith('…'));
    assert.ok(!/\s+(com|de|e|para|em)…$/i.test(truncatedDesc), `Final solto em: ${truncatedDesc}`);
});

test('formatSEODescription limpa HTML, aproveita descricao em produtos curtos e nao corta no meio', () => {
    const shortDesc = formatSEODescription({
        nome: 'Boné Gringa Style',
        precoFormatado: '89,90',
        estoqueTexto: 'Pronta entrega com envio rápido',
        descricao: '<p>Sarja <strong>premium</strong> com bordado em alto relevo para o dia a dia na oficina.</p>',
    });

    assert.ok(shortDesc.length <= MAX_SEO_DESCRIPTION_LENGTH);
    assert.ok(!shortDesc.includes('<p>') && !shortDesc.includes('<strong>'));
    assert.ok(shortDesc.includes('Sarja premium'));
    assert.ok(!/\s+(com|de|e|para|em|a|o)…$/i.test(shortDesc));

    const longDesc = formatSEODescription({
        nome: 'Bota de Segurança Detroit Pro Bracol - Cano Médio Preto e Vermelho',
        precoFormatado: '389,90',
        estoqueTexto: 'Pronta entrega com envio rápido',
        descricao: 'Biqueira em composite ultraleve e solado bidensidade resistente.',
    });

    assert.ok(longDesc.length <= MAX_SEO_DESCRIPTION_LENGTH);
    assert.ok(longDesc.includes('R$ 389,90'));
    assert.ok(!/\s+(com|de|e|para|em|a|o)…$/i.test(longDesc));
});

test('Produto ID 4 remove "+" solto no titulo, meta description e truncateAtWord', () => {
    const nome = 'Kit Consumíveis TIG Completo para Tochas + Estojo';
    const title = formatSEOTitle(nome, '270,00', true, false);

    assert.equal(title, 'Kit Consumíveis TIG Completo para Tochas | Gringa Style');
    assert.ok(title.length <= MAX_SEO_TITLE_LENGTH);
    assert.ok(!/\+\s*\|/.test(title));

    const description = formatSEODescription({
        nome,
        precoFormatado: '270,00',
        estoqueTexto: 'Sob encomenda com envio para todo o Brasil',
        descricao: null,
    });

    assert.equal(
        description,
        'Kit Consumíveis TIG Completo para Tochas por R$ 270,00. Sob encomenda com envio para todo o Brasil, PIX com desconto e até 12x no cartão.',
    );
    assert.ok(description.length <= MAX_SEO_DESCRIPTION_LENGTH);
    assert.ok(!description.includes('+ por R$'));

    const truncated = truncateAtWord('Kit Consumíveis TIG Completo para Tochas + Estojo completo', 45);
    assert.equal(truncated, 'Kit Consumíveis TIG Completo para Tochas…');
});
