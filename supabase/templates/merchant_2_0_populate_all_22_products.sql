-- ============================================================================
-- Gringa Style — Merchant 2.0: Preenchimento Completo dos 22 Produtos Reais
-- ============================================================================
-- IMPORTANTE:
-- 1. Execute PRIMEIRO a migração estrutural (caso ainda não tenha rodado):
--    supabase/migrations/20261130000000_merchant_2_0_commercial_fields.sql
-- 2. Faça backup do Supabase e salve uma cópia do XML atual (/api/google-feed)
--    antes de aplicar no ambiente de produção.
-- 3. Este script preenche todos os 22 produtos reais encontrados no catálogo
--    sem inventar GTINs nem MPNs de terceiros:
--    - 17 itens de fabricação própria Gringa Style: brand/manufacturer = 'Gringa Style',
--      mpn = 'GS-0XX', identifier_exists = true.
--    - 5 itens de terceiros (IDs 3, 19, 20, 23, 27): brand/manufacturer reais,
--      gtin = NULL, mpn = NULL, identifier_exists = NULL (pendente de confirmação
--      do código de barras/GTIN real com o fabricante ou fornecedor).
-- 4. No Google Merchant Center, crie as 5 políticas de frete (shipping_label):
--    - 'mascaras'   (máscaras personalizadas e caldeira)
--    - 'vestuario'  (camisas, camisetas e bonés)
--    - 'calcados'   (botinas de segurança)
--    - 'padrao'     (mochilas, tochas, kits e carneiras)
--    - 'leve'       (lentes, óculos e cabos TIG)
-- ============================================================================

BEGIN;

-- ============================================================================
-- [ID 3] Lente de Solda Passiva Oudopanda (Terceiro)
-- ============================================================================
UPDATE public.produtos
SET
    brand = 'Oudopanda',
    manufacturer = 'Oudopanda',
    gtin = NULL, -- Preencher com o EAN/GTIN real do fabricante quando confirmado
    mpn = NULL,
    identifier_exists = NULL,
    condition = 'new',
    google_product_category = 'Business & Industrial > Work Safety Protective Gear > Welding Helmets',
    product_type = 'Equipamentos > Lentes para Máscara de Solda',
    merchant_title = 'Lente Passiva para Máscara de Solda Oudopanda Classe Óptica 1/1/1/1',
    merchant_description = 'Lente de solda passiva Oudopanda com classificação óptica profissional 1/1/1/1, oferecendo alta nitidez visual e proteção contra radiação UV e infravermelha para processos de soldagem TIG, MIG/MAG e eletrodo revestido.',
    merchant_enabled = true,
    availability = 'in_stock',
    availability_date = NULL,
    min_handling_time = 1,
    max_handling_time = 2,
    shipping_label = 'leve',
    weight = 0.250,
    color = NULL,
    size = NULL,
    gender = NULL,
    age_group = NULL,
    material = 'Policarbonato / Vidro Óptico',
    pattern = NULL,
    item_group_id = NULL,
    custom_label_0 = 'lentes',
    custom_label_1 = 'faixa_500_1000',
    custom_label_3 = 'prioridade_alta',
    custom_label_4 = 'pronta_entrega'
WHERE id = 3;

-- ============================================================================
-- [ID 4] Kit Consumíveis TIG Completo para Tochas + Estojo (Fabricação/Kit próprio)
-- ============================================================================
UPDATE public.produtos
SET
    brand = 'Gringa Style',
    manufacturer = 'Gringa Style',
    gtin = NULL,
    mpn = 'GS-004',
    identifier_exists = true,
    condition = 'new',
    google_product_category = 'Hardware > Tools > Welding Guns & Plasma Cutters',
    product_type = 'Equipamentos > Tochas e Consumíveis TIG',
    merchant_title = 'Kit de Consumíveis e Acessórios para Tocha de Solda TIG com Estojo Gringa Style',
    merchant_description = 'Kit completo de consumíveis para tochas de soldagem TIG acompanhado de estojo organizador Gringa Style. Reúne bocais, pinças, porta-pinças e acessórios essenciais para manutenção rápida na bancada industrial ou em campo.',
    merchant_enabled = true,
    availability = 'in_stock',
    availability_date = NULL,
    min_handling_time = 1,
    max_handling_time = 2,
    shipping_label = 'padrao',
    weight = 0.650,
    color = NULL,
    size = NULL,
    gender = NULL,
    age_group = NULL,
    material = 'Cobre / Cerâmica / Polímero',
    pattern = NULL,
    item_group_id = NULL,
    custom_label_0 = 'consumiveis_tig',
    custom_label_1 = 'faixa_200_500',
    custom_label_3 = 'prioridade_alta',
    custom_label_4 = 'pronta_entrega'
WHERE id = 4;

-- ============================================================================
-- [ID 5] Tocha TIG WP-26 Profissional Alta Amperagem (Próprio)
-- ============================================================================
UPDATE public.produtos
SET
    brand = 'Gringa Style',
    manufacturer = 'Gringa Style',
    gtin = NULL,
    mpn = 'GS-005',
    identifier_exists = true,
    condition = 'new',
    google_product_category = 'Hardware > Tools > Welding Guns & Plasma Cutters',
    product_type = 'Equipamentos > Tochas e Consumíveis TIG',
    merchant_title = 'Tocha de Solda TIG WP-26 Profissional Alta Amperagem Punho Ergonômico Gringa Style',
    merchant_description = 'Tocha TIG modelo WP-26 Gringa Style desenvolvida para soldagem industrial de alta amperagem. Possui punho ergonômico, alta resistência térmica e estabilidade de arco para jornadas contínuas em caldeiraria e tubulação.',
    merchant_enabled = true,
    availability = 'in_stock',
    availability_date = NULL,
    min_handling_time = 1,
    max_handling_time = 2,
    shipping_label = 'padrao',
    weight = 1.200,
    color = 'Preto',
    size = NULL,
    gender = NULL,
    age_group = NULL,
    material = 'Cobre / Borracha Térmica / Polímero',
    pattern = NULL,
    item_group_id = NULL,
    custom_label_0 = 'tochas_cabos',
    custom_label_1 = 'faixa_500_1000',
    custom_label_3 = 'prioridade_alta',
    custom_label_4 = 'pronta_entrega'
WHERE id = 5;

-- ============================================================================
-- [ID 6] Camisa de Soldador Gringa Style Manga Longa (Vestuário — Próprio)
-- ============================================================================
UPDATE public.produtos
SET
    brand = 'Gringa Style',
    manufacturer = 'Gringa Style',
    gtin = NULL,
    mpn = 'GS-006',
    identifier_exists = true,
    condition = 'new',
    google_product_category = 'Apparel & Accessories > Clothing > Shirts & Tops',
    product_type = 'Vestuário > Camisas de Soldador',
    merchant_title = 'Camisa de Soldador Manga Longa Tecido Retardante a Chamas Gringa Style',
    merchant_description = 'Camisa de soldador manga longa Gringa Style confeccionada em tecido retardante a chamas para proteção térmica corporal na soldagem. Oferece conforto, resistência mecânica e mobilidade em oficinas e obras industriais.',
    merchant_enabled = true,
    availability = 'in_stock',
    availability_date = NULL,
    min_handling_time = 1,
    max_handling_time = 2,
    shipping_label = 'vestuario',
    weight = 0.400,
    color = 'Vermelho / Azul / Branco',
    size = 'P / M / G / GG',
    gender = 'unisex',
    age_group = 'adult',
    material = 'Algodão Retardante a Chamas',
    pattern = 'Liso',
    item_group_id = 'GS-GRP-006',
    custom_label_0 = 'vestuario',
    custom_label_1 = 'faixa_200_500',
    custom_label_3 = 'prioridade_media',
    custom_label_4 = 'pronta_entrega'
WHERE id = 6;

-- ============================================================================
-- [ID 8] Boné Gringa Style Aba Curva (Vestuário — Próprio)
-- ============================================================================
UPDATE public.produtos
SET
    brand = 'Gringa Style',
    manufacturer = 'Gringa Style',
    gtin = NULL,
    mpn = 'GS-008',
    identifier_exists = true,
    condition = 'new',
    google_product_category = 'Apparel & Accessories > Clothing Accessories > Hats',
    product_type = 'Vestuário > Bonés',
    merchant_title = 'Boné Aba Curva Gringa Style Copa Estruturada Profissional',
    merchant_description = 'Boné Gringa Style aba curva com copa estruturada, ajuste confortável e acabamento resistente para o dia a dia na oficina e uso casual. Design inspirado na cultura da soldagem industrial.',
    merchant_enabled = true,
    availability = 'in_stock',
    availability_date = NULL,
    min_handling_time = 1,
    max_handling_time = 2,
    shipping_label = 'vestuario',
    weight = 0.250,
    color = 'Preto / Branco / Cinza / Vermelho',
    size = 'Único Ajustável',
    gender = 'unisex',
    age_group = 'adult',
    material = 'Sarja de Algodão',
    pattern = 'Bordado',
    item_group_id = 'GS-GRP-008',
    custom_label_0 = 'bones',
    custom_label_1 = 'faixa_ate_200',
    custom_label_3 = 'prioridade_media',
    custom_label_4 = 'pronta_entrega'
WHERE id = 8;

-- ============================================================================
-- [ID 12] Boné Snapback Gringa Style - Bordado 3D (Vestuário — Próprio)
-- ============================================================================
UPDATE public.produtos
SET
    brand = 'Gringa Style',
    manufacturer = 'Gringa Style',
    gtin = NULL,
    mpn = 'GS-012',
    identifier_exists = true,
    condition = 'new',
    google_product_category = 'Apparel & Accessories > Clothing Accessories > Hats',
    product_type = 'Vestuário > Bonés',
    merchant_title = 'Boné Snapback Gringa Style Bordado 3D em Alto Relevo',
    merchant_description = 'Boné Snapback Gringa Style com bordado 3D em alto relevo, regulagem traseira snapback e estrutura reforçada. Une a identidade da soldagem industrial ao estilo urbano para uso diário.',
    merchant_enabled = true,
    availability = 'in_stock',
    availability_date = NULL,
    min_handling_time = 1,
    max_handling_time = 2,
    shipping_label = 'vestuario',
    weight = 0.250,
    color = 'Preto / Branco / Cinza / Azul',
    size = 'Único Ajustável',
    gender = 'unisex',
    age_group = 'adult',
    material = 'Sarja / Poliéster',
    pattern = 'Bordado 3D',
    item_group_id = 'GS-GRP-012',
    custom_label_0 = 'bones',
    custom_label_1 = 'faixa_ate_200',
    custom_label_3 = 'prioridade_media',
    custom_label_4 = 'pronta_entrega'
WHERE id = 12;

-- ============================================================================
-- [ID 13] Camiseta Gringa Style & Oudopanda (Vestuário — Próprio)
-- ============================================================================
UPDATE public.produtos
SET
    brand = 'Gringa Style',
    manufacturer = 'Gringa Style',
    gtin = NULL,
    mpn = 'GS-013',
    identifier_exists = true,
    condition = 'new',
    google_product_category = 'Apparel & Accessories > Clothing > Shirts & Tops',
    product_type = 'Vestuário > Camisetas de Soldador',
    merchant_title = 'Camiseta Gringa Style & Oudopanda Edição Soldador Premium',
    merchant_description = 'Camiseta colaboração Gringa Style e Oudopanda edição soldador em algodão confortável e resistente. Modelagem moderna voltada a profissionais da soldagem industrial e entusiastas da área.',
    merchant_enabled = true,
    availability = 'in_stock',
    availability_date = NULL,
    min_handling_time = 1,
    max_handling_time = 2,
    shipping_label = 'vestuario',
    weight = 0.300,
    color = 'Magenta / True Color / Ice Blue / Lake Michigan',
    size = 'P / M / G / GG',
    gender = 'unisex',
    age_group = 'adult',
    material = 'Algodão',
    pattern = 'Estampado',
    item_group_id = 'GS-GRP-013',
    custom_label_0 = 'vestuario',
    custom_label_1 = 'faixa_ate_200',
    custom_label_3 = 'prioridade_media',
    custom_label_4 = 'pronta_entrega'
WHERE id = 13;

-- ============================================================================
-- [ID 14] Camiseta Gringa Style Artist Series (Vestuário — Próprio)
-- ============================================================================
UPDATE public.produtos
SET
    brand = 'Gringa Style',
    manufacturer = 'Gringa Style',
    gtin = NULL,
    mpn = 'GS-014',
    identifier_exists = true,
    condition = 'new',
    google_product_category = 'Apparel & Accessories > Clothing > Shirts & Tops',
    product_type = 'Vestuário > Camisetas de Soldador',
    merchant_title = 'Camiseta Gringa Style Artist Series Estampas Exclusivas de Soldagem',
    merchant_description = 'Camiseta Gringa Style Artist Series com estampas autorais exclusivas inspiradas no universo da soldagem TIG e caldeiraria. Produzida em malha resistente com ótimo caimento para trabalho leve ou uso casual.',
    merchant_enabled = true,
    availability = 'in_stock',
    availability_date = NULL,
    min_handling_time = 1,
    max_handling_time = 2,
    shipping_label = 'vestuario',
    weight = 0.300,
    color = 'Preto',
    size = 'P / M / G / GG',
    gender = 'unisex',
    age_group = 'adult',
    material = 'Algodão',
    pattern = 'Estampado',
    item_group_id = NULL,
    custom_label_0 = 'vestuario',
    custom_label_1 = 'faixa_ate_200',
    custom_label_3 = 'prioridade_media',
    custom_label_4 = 'pronta_entrega'
WHERE id = 14;

-- ============================================================================
-- [ID 15] Boné Gringa Style Classic Aba Curva - Casual Preto (Vestuário — Próprio)
-- ============================================================================
UPDATE public.produtos
SET
    brand = 'Gringa Style',
    manufacturer = 'Gringa Style',
    gtin = NULL,
    mpn = 'GS-015',
    identifier_exists = true,
    condition = 'new',
    google_product_category = 'Apparel & Accessories > Clothing Accessories > Hats',
    product_type = 'Vestuário > Bonés',
    merchant_title = 'Boné Gringa Style Classic Aba Curva Preto em Sarja',
    merchant_description = 'Boné Gringa Style Classic aba curva na cor preta, confeccionado em sarja leve e resistente com ajuste traseiro confortável. Ideal para proteção solar e uso diário.',
    merchant_enabled = true,
    availability = 'in_stock',
    availability_date = NULL,
    min_handling_time = 1,
    max_handling_time = 2,
    shipping_label = 'vestuario',
    weight = 0.250,
    color = 'Preto',
    size = 'Único Ajustável',
    gender = 'unisex',
    age_group = 'adult',
    material = 'Sarja de Algodão',
    pattern = 'Liso',
    item_group_id = NULL,
    custom_label_0 = 'bones',
    custom_label_1 = 'faixa_ate_200',
    custom_label_3 = 'prioridade_media',
    custom_label_4 = 'pronta_entrega'
WHERE id = 15;

-- ============================================================================
-- [ID 19] Bota de Segurança Detroit Pro Bracol (Calçado Terceiro)
-- ============================================================================
UPDATE public.produtos
SET
    brand = 'Bracol',
    manufacturer = 'Bracol',
    gtin = NULL, -- Preencher com o EAN-13 real da Bota Bracol Detroit Pro quando confirmado
    mpn = NULL,  -- Preencher com a referência real do fabricante (ex.: código Bracol) quando confirmada
    identifier_exists = NULL,
    condition = 'new',
    google_product_category = 'Apparel & Accessories > Shoes',
    product_type = 'Equipamentos > Botinas de Segurança',
    merchant_title = 'Bota de Segurança Bracol Detroit Pro Cano Médio Preta e Vermelha',
    merchant_description = 'Calçado de segurança ocupacional Bracol Detroit Pro cano médio nas cores preta e vermelha. Desenvolvido com solado antiderrapante, absorção de impacto e ergonomia para longas jornadas em oficina, serralheria e indústria.',
    merchant_enabled = true,
    availability = 'in_stock',
    availability_date = NULL,
    min_handling_time = 1,
    max_handling_time = 2,
    shipping_label = 'calcados',
    weight = 1.400,
    color = 'Preto / Vermelho',
    size = '38 a 44',
    gender = 'unisex',
    age_group = 'adult',
    material = 'Couro / Microfibra / Poliuretano',
    pattern = NULL,
    item_group_id = NULL,
    custom_label_0 = 'calcados_epi',
    custom_label_1 = 'faixa_200_500',
    custom_label_3 = 'prioridade_alta',
    custom_label_4 = 'pronta_entrega'
WHERE id = 19;

-- ============================================================================
-- [ID 20] Mochila Búfalo CWB Tech & Safe (Terceiro)
-- ============================================================================
UPDATE public.produtos
SET
    brand = 'Búfalo CWB',
    manufacturer = 'Búfalo CWB',
    gtin = NULL, -- Preencher com o EAN/GTIN real do fabricante quando confirmado
    mpn = NULL,
    identifier_exists = NULL,
    condition = 'new',
    google_product_category = 'Luggage & Bags > Backpacks',
    product_type = 'Acessórios > Mochilas Técnicas',
    merchant_title = 'Mochila Técnica Búfalo CWB Tech & Safe Alta Resistência',
    merchant_description = 'Mochila Búfalo CWB modelo Tech & Safe projetada para transporte seguro de ferramentas leves, equipamentos e uso urbano ou em viagens de trabalho. Construção reforçada resistente ao desgaste diário.',
    merchant_enabled = true,
    availability = 'in_stock',
    availability_date = NULL,
    min_handling_time = 1,
    max_handling_time = 2,
    shipping_label = 'padrao',
    weight = 0.950,
    color = 'Preto',
    size = NULL,
    gender = NULL,
    age_group = NULL,
    material = 'Poliéster Balístico / Lona Reforçada',
    pattern = NULL,
    item_group_id = NULL,
    custom_label_0 = 'mochilas',
    custom_label_1 = 'faixa_200_500',
    custom_label_3 = 'prioridade_alta',
    custom_label_4 = 'pronta_entrega'
WHERE id = 20;

-- ============================================================================
-- [ID 22] Camisa Gringa Style - Copa do Mundo (Vestuário — Próprio)
-- ============================================================================
UPDATE public.produtos
SET
    brand = 'Gringa Style',
    manufacturer = 'Gringa Style',
    gtin = NULL,
    mpn = 'GS-022',
    identifier_exists = true,
    condition = 'new',
    google_product_category = 'Apparel & Accessories > Clothing > Shirts & Tops',
    product_type = 'Vestuário > Camisetas de Soldador',
    merchant_title = 'Camisa Soldador Gringa Style Coleção Copa do Mundo Brasil',
    merchant_description = 'Camisa Gringa Style edição especial Copa do Mundo inspirada na soldagem TIG e na indústria brasileira. Confeccionada em tecido leve e resistente para uso profissional ou casual.',
    merchant_enabled = true,
    availability = 'in_stock',
    availability_date = NULL,
    min_handling_time = 1,
    max_handling_time = 2,
    shipping_label = 'vestuario',
    weight = 0.300,
    color = 'Verde / Amarelo / Azul',
    size = 'P / M / G / GG',
    gender = 'unisex',
    age_group = 'adult',
    material = 'Poliéster / Algodão',
    pattern = 'Estampado',
    item_group_id = NULL,
    custom_label_0 = 'vestuario',
    custom_label_1 = 'faixa_ate_200',
    custom_label_3 = 'prioridade_media',
    custom_label_4 = 'pronta_entrega'
WHERE id = 22;

-- ============================================================================
-- [ID 23] Óculos Steelflex Neon (Terceiro)
-- ============================================================================
UPDATE public.produtos
SET
    brand = 'Steelflex',
    manufacturer = 'Steelflex',
    gtin = NULL, -- Preencher com o EAN/GTIN real do fabricante Steelflex quando confirmado
    mpn = NULL,
    identifier_exists = NULL,
    condition = 'new',
    google_product_category = 'Business & Industrial > Work Safety Protective Gear > Protective Eyewear',
    product_type = 'Equipamentos > Óculos de Proteção',
    merchant_title = 'Óculos de Proteção Industrial Steelflex Neon Lente Policarbonato',
    merchant_description = 'Óculos de segurança Steelflex modelo Neon com proteção ocular contra impactos de partículas volantes e poeira em oficinas e ambientes industriais. Armação leve com ajuste ergonômico.',
    merchant_enabled = true,
    availability = 'in_stock',
    availability_date = NULL,
    min_handling_time = 1,
    max_handling_time = 2,
    shipping_label = 'leve',
    weight = 0.150,
    color = 'Neon / Preto',
    size = 'Único',
    gender = NULL,
    age_group = NULL,
    material = 'Policarbonato',
    pattern = NULL,
    item_group_id = NULL,
    custom_label_0 = 'oculos_epi',
    custom_label_1 = 'faixa_ate_200',
    custom_label_3 = 'prioridade_alta',
    custom_label_4 = 'pronta_entrega'
WHERE id = 23;

-- ============================================================================
-- [ID 24] Camiseta Obra-Prima TIG (Vestuário — Próprio)
-- ============================================================================
UPDATE public.produtos
SET
    brand = 'Gringa Style',
    manufacturer = 'Gringa Style',
    gtin = NULL,
    mpn = 'GS-024',
    identifier_exists = true,
    condition = 'new',
    google_product_category = 'Apparel & Accessories > Clothing > Shirts & Tops',
    product_type = 'Vestuário > Camisetas de Soldador',
    merchant_title = 'Camiseta Soldador Gringa Style Edição Obra-Prima TIG',
    merchant_description = 'Camiseta Gringa Style linha Obra-Prima TIG desenvolvida em homenagem à soldagem de precisão. Malha confortável de alta durabilidade para uso diário dentro e fora da oficina.',
    merchant_enabled = true,
    availability = 'in_stock',
    availability_date = NULL,
    min_handling_time = 1,
    max_handling_time = 2,
    shipping_label = 'vestuario',
    weight = 0.300,
    color = 'Preto',
    size = 'P / M / G / GG',
    gender = 'unisex',
    age_group = 'adult',
    material = 'Algodão',
    pattern = 'Estampado',
    item_group_id = NULL,
    custom_label_0 = 'vestuario',
    custom_label_1 = 'faixa_ate_200',
    custom_label_3 = 'prioridade_media',
    custom_label_4 = 'pronta_entrega'
WHERE id = 24;

-- ============================================================================
-- [ID 27] Lente Automática Lake Michigan Tefuwane (Terceiro — Pré-venda)
-- ATENÇÃO: A descrição no banco informa envio em dezembro (pré-venda).
-- Ajuste availability_date para a data exata de chegada do lote ou altere
-- para availability = 'in_stock' e availability_date = NULL quando entrar em estoque.
-- ============================================================================
UPDATE public.produtos
SET
    brand = 'Tefuwane',
    manufacturer = 'Tefuwane',
    gtin = NULL, -- Preencher com o EAN/GTIN real Tefuwane quando confirmado
    mpn = NULL,
    identifier_exists = NULL,
    condition = 'new',
    google_product_category = 'Business & Industrial > Work Safety Protective Gear > Welding Helmets',
    product_type = 'Equipamentos > Lentes para Máscara de Solda',
    merchant_title = 'Lente Automática de Solda Tefuwane Lake Michigan Padrão 2x4.25 pol.',
    merchant_description = 'Filtro de escurecimento automático Tefuwane Lake Michigan compatível com máscaras de solda padrão 2x4.25 polegadas. Desenvolvido para soldagem TIG, MIG/MAG e eletrodo com resposta rápida e alta definição óptica.',
    merchant_enabled = true,
    availability = 'preorder',
    availability_date = '2026-12-15T12:00:00Z',
    min_handling_time = 1,
    max_handling_time = 2,
    shipping_label = 'leve',
    weight = 0.250,
    color = 'Azul',
    size = '2x4.25 pol.',
    gender = NULL,
    age_group = NULL,
    material = 'Policarbonato / Cristal Líquido',
    pattern = NULL,
    item_group_id = NULL,
    custom_label_0 = 'lentes',
    custom_label_1 = 'faixa_500_1000',
    custom_label_3 = 'prioridade_alta',
    custom_label_4 = 'pre_venda'
WHERE id = 27;

-- ============================================================================
-- [ID 28] Máscara de Solda Personalizada Gringa Style - Couro Legítimo (Próprio)
-- ============================================================================
UPDATE public.produtos
SET
    brand = 'Gringa Style',
    manufacturer = 'Gringa Style',
    gtin = NULL,
    mpn = 'GS-028',
    identifier_exists = true,
    condition = 'new',
    google_product_category = 'Business & Industrial > Work Safety Protective Gear > Welding Helmets',
    product_type = 'Equipamentos > Máscaras de Solda Personalizadas',
    merchant_title = 'Máscara de Solda Personalizada em Couro Legítimo Gringa Style',
    merchant_description = 'Máscara de solda artesanal Gringa Style revestida em couro legítimo de alta resistência térmica e mecânica. Projetada para soldagem TIG, MIG/MAG e eletrodo revestido com acabamento personalizado, leveza e conforto.',
    merchant_enabled = true,
    availability = 'in_stock',
    availability_date = NULL,
    min_handling_time = 5,
    max_handling_time = 10,
    shipping_label = 'mascaras',
    weight = 0.750,
    color = 'Personalizado',
    size = 'Único',
    gender = NULL,
    age_group = NULL,
    material = 'Couro Legítimo / Polímero Térmico',
    pattern = 'Personalizado',
    item_group_id = NULL,
    custom_label_0 = 'mascaras',
    custom_label_1 = 'faixa_acima_1000',
    custom_label_3 = 'prioridade_alta',
    custom_label_4 = 'sob_encomenda'
WHERE id = 28;

-- ============================================================================
-- [ID 30] Cabo de Madeira Anatômico para Tocha TIG (Próprio)
-- ============================================================================
UPDATE public.produtos
SET
    brand = 'Gringa Style',
    manufacturer = 'Gringa Style',
    gtin = NULL,
    mpn = 'GS-030',
    identifier_exists = true,
    condition = 'new',
    google_product_category = 'Hardware > Tools > Welding Guns & Plasma Cutters',
    product_type = 'Equipamentos > Tochas e Consumíveis TIG',
    merchant_title = 'Cabo de Madeira Anatômico Personalizado para Tocha de Solda TIG Gringa Style',
    merchant_description = 'Cabo artesanal em madeira nobre com formato anatômico para tochas de solda TIG Gringa Style. Proporciona isolamento térmico, firmeza na empunhadura e controle preciso durante longas horas de soldagem.',
    merchant_enabled = true,
    availability = 'in_stock',
    availability_date = NULL,
    min_handling_time = 5,
    max_handling_time = 10,
    shipping_label = 'leve',
    weight = 0.250,
    color = 'Madeira Natural',
    size = NULL,
    gender = NULL,
    age_group = NULL,
    material = 'Madeira Nobre',
    pattern = NULL,
    item_group_id = NULL,
    custom_label_0 = 'tochas_cabos',
    custom_label_1 = 'faixa_ate_200',
    custom_label_3 = 'prioridade_alta',
    custom_label_4 = 'sob_encomenda'
WHERE id = 30;

-- ============================================================================
-- [ID 31] Máscara de Solda Gringa Style - Linha Sand Croco (Próprio)
-- ============================================================================
UPDATE public.produtos
SET
    brand = 'Gringa Style',
    manufacturer = 'Gringa Style',
    gtin = NULL,
    mpn = 'GS-031',
    identifier_exists = true,
    condition = 'new',
    google_product_category = 'Business & Industrial > Work Safety Protective Gear > Welding Helmets',
    product_type = 'Equipamentos > Máscaras de Solda Personalizadas',
    merchant_title = 'Máscara de Solda Personalizada Sand Croco Couro Legítimo Gringa Style',
    merchant_description = 'Máscara de solda Gringa Style Linha Sand Croco com casco em tom areia e acabamento superior em couro legítimo textura croco. Leve, resistente e adequada para uso profissional contínuo em soldagem.',
    merchant_enabled = true,
    availability = 'in_stock',
    availability_date = NULL,
    min_handling_time = 5,
    max_handling_time = 10,
    shipping_label = 'mascaras',
    weight = 0.700,
    color = 'Areia / Croco',
    size = 'Único',
    gender = NULL,
    age_group = NULL,
    material = 'Couro Legítimo / Polímero',
    pattern = 'Croco',
    item_group_id = 'GS-GRP-031',
    custom_label_0 = 'mascaras',
    custom_label_1 = 'faixa_200_500',
    custom_label_3 = 'prioridade_alta',
    custom_label_4 = 'sob_encomenda'
WHERE id = 31;

-- ============================================================================
-- [ID 32] Cabo de Tocha TIG Personalizado (Próprio)
-- ============================================================================
UPDATE public.produtos
SET
    brand = 'Gringa Style',
    manufacturer = 'Gringa Style',
    gtin = NULL,
    mpn = 'GS-032',
    identifier_exists = true,
    condition = 'new',
    google_product_category = 'Hardware > Tools > Welding Guns & Plasma Cutters',
    product_type = 'Equipamentos > Tochas e Consumíveis TIG',
    merchant_title = 'Cabo de Tocha de Solda TIG Personalizado Ergonômico Gringa Style',
    merchant_description = 'Cabo personalizado para tocha de solda TIG Gringa Style com pegada ergonômica que reduz a fadiga no pulso. Fabricado com material de alta resistência térmica e acabamento exclusivo para soldadores.',
    merchant_enabled = true,
    availability = 'in_stock',
    availability_date = NULL,
    min_handling_time = 5,
    max_handling_time = 10,
    shipping_label = 'leve',
    weight = 0.250,
    color = 'Multicolorido',
    size = NULL,
    gender = NULL,
    age_group = NULL,
    material = 'Polímero Térmico / Resina',
    pattern = 'Personalizado',
    item_group_id = 'GS-GRP-032',
    custom_label_0 = 'tochas_cabos',
    custom_label_1 = 'faixa_ate_200',
    custom_label_3 = 'prioridade_alta',
    custom_label_4 = 'sob_encomenda'
WHERE id = 32;

-- ============================================================================
-- [ID 33] Máscara de Caldeira Gringa Style (Próprio)
-- ============================================================================
UPDATE public.produtos
SET
    brand = 'Gringa Style',
    manufacturer = 'Gringa Style',
    gtin = NULL,
    mpn = 'GS-033',
    identifier_exists = true,
    condition = 'new',
    google_product_category = 'Business & Industrial > Work Safety Protective Gear > Welding Helmets',
    product_type = 'Equipamentos > Máscaras de Solda Personalizadas',
    merchant_title = 'Máscara de Caldeira Compacta Gringa Style para Caldeiraria e Tubulação',
    merchant_description = 'Máscara de solda slim de caldeira Gringa Style desenvolvida para espaços confinados, parede de caldeira e caldeiraria pesada. Casco compacto com revestimento externo textura croco e forração interna confortável.',
    merchant_enabled = true,
    availability = 'in_stock',
    availability_date = NULL,
    min_handling_time = 5,
    max_handling_time = 10,
    shipping_label = 'mascaras',
    weight = 0.650,
    color = 'Vermelho / Azul / Preto',
    size = 'Compacto',
    gender = NULL,
    age_group = NULL,
    material = 'Couro Texturizado / Fibra Composta',
    pattern = 'Croco',
    item_group_id = 'GS-GRP-033',
    custom_label_0 = 'mascaras',
    custom_label_1 = 'faixa_200_500',
    custom_label_3 = 'prioridade_alta',
    custom_label_4 = 'sob_encomenda'
WHERE id = 33;

-- ============================================================================
-- [ID 34] Carneira Exclusiva Gringa Style (Próprio)
-- ============================================================================
UPDATE public.produtos
SET
    brand = 'Gringa Style',
    manufacturer = 'Gringa Style',
    gtin = NULL,
    mpn = 'GS-034',
    identifier_exists = true,
    condition = 'new',
    google_product_category = 'Business & Industrial > Work Safety Protective Gear > Welding Helmets',
    product_type = 'Equipamentos > Acessórios para Máscara de Solda',
    merchant_title = 'Carneira Ajustável Exclusiva para Máscara de Solda Gringa Style',
    merchant_description = 'Carneira interna ajustável exclusiva Gringa Style para máscaras de solda. Desenvolvida com múltiplos pontos de regulagem e apoio acolchoado para maior estabilidade e conforto em jornadas prolongadas.',
    merchant_enabled = true,
    availability = 'in_stock',
    availability_date = NULL,
    min_handling_time = 1,
    max_handling_time = 2,
    shipping_label = 'padrao',
    weight = 0.300,
    color = 'Preto',
    size = 'Ajustável',
    gender = NULL,
    age_group = NULL,
    material = 'Polímero / Espuma Acolchoada',
    pattern = NULL,
    item_group_id = NULL,
    custom_label_0 = 'acessorios_mascara',
    custom_label_1 = 'faixa_200_500',
    custom_label_3 = 'prioridade_media',
    custom_label_4 = 'pronta_entrega'
WHERE id = 34;

-- ============================================================================
-- [ID 35] Máscara de Solda Personalizada Gringa Style Modelo 2027 (Próprio)
-- ============================================================================
UPDATE public.produtos
SET
    brand = 'Gringa Style',
    manufacturer = 'Gringa Style',
    gtin = NULL,
    mpn = 'GS-035',
    identifier_exists = true,
    condition = 'new',
    google_product_category = 'Business & Industrial > Work Safety Protective Gear > Welding Helmets',
    product_type = 'Equipamentos > Máscaras de Solda Personalizadas',
    merchant_title = 'Máscara de Solda Personalizada Gringa Style Modelo 2027 Branca e Vermelha',
    merchant_description = 'Máscara de solda personalizada Gringa Style Modelo 2027 com acabamento premium branco, detalhes texturizados em vermelho e emblema oficial em alto-relevo. Projetada para máxima proteção, conforto e durabilidade na soldagem.',
    merchant_enabled = true,
    availability = 'in_stock',
    availability_date = NULL,
    min_handling_time = 5,
    max_handling_time = 10,
    shipping_label = 'mascaras',
    weight = 0.750,
    color = 'Branco / Vermelho',
    size = 'Único',
    gender = NULL,
    age_group = NULL,
    material = 'Couro Legítimo / Polímero Térmico',
    pattern = 'Personalizado',
    item_group_id = NULL,
    custom_label_0 = 'mascaras',
    custom_label_1 = 'faixa_500_1000',
    custom_label_3 = 'prioridade_alta',
    custom_label_4 = 'sob_encomenda'
WHERE id = 35;

COMMIT;

-- ============================================================================
-- Conferência pós-preenchimento (executar após o COMMIT acima)
-- ============================================================================
SELECT
    id,
    nome,
    brand,
    mpn,
    gtin,
    identifier_exists,
    availability,
    availability_date,
    min_handling_time,
    max_handling_time,
    weight,
    shipping_label,
    merchant_enabled,
    custom_label_0,
    custom_label_3,
    custom_label_4
FROM public.produtos
ORDER BY id;
