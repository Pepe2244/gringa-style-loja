-- ============================================================================
-- Gringa Style — Merchant 2.0: Preenchimento Fiel à Matriz Manual (22 Produtos)
-- ============================================================================
-- Baseado estritamente na matriz "GRINGA STYLE | MERCHANT 2.0" (30/11/2026).
--
-- Regras aplicadas:
-- 1. Campos vazios na matriz permanecem NULL (sem dados fictícios):
--    - manufacturer = NULL, mpn = NULL, gtin = NULL, identifier_exists = NULL (Automático)
--    - min_handling_time = NULL, max_handling_time = NULL, weight = NULL, shipping_label = NULL
--    - size = NULL, gender = NULL, age_group = NULL, item_group_id = NULL, custom_label_2 = NULL
--    - merchant_image_url = NULL (mantém imagem do cadastro)
-- 2. ID 5 (Tocha TIG WP-26): brand = NULL conforme matriz (pendente confirmação).
-- 3. IDs 30, 32, 3, 27, 4, 34: google_product_category = NULL conforme matriz
--    (o motor usa fallback seguro da taxonomia até revisão manual).
-- 4. ID 27 (Lente Automática Lake Michigan): availability = NULL e
--    availability_date = NULL (sem inventar data fictícia; definir no painel
--    como 'preorder'/'backorder' com data real ou 'in_stock' quando confirmado).
-- 5. Pré-requisito: ter executado
--    supabase/migrations/20261130000000_merchant_2_0_commercial_fields.sql
-- ============================================================================

BEGIN;

-- ============================================================================
-- [ID 28] Máscara de Solda Personalizada Gringa Style em Couro Legítimo
-- Pendências: Confirmar lente inclusa, CA, acabamento, cor, prazo real, peso embalado e política de frete.
-- ============================================================================
UPDATE public.produtos
SET
    merchant_title = 'Máscara de Solda Personalizada Gringa Style em Couro Legítimo',
    merchant_description = 'Máscara de solda personalizada Gringa Style com revestimento em couro legítimo e acabamento artesanal. Confira as opções de personalização e os componentes incluídos.',
    brand = 'Gringa Style',
    manufacturer = NULL,
    mpn = NULL,
    gtin = NULL,
    identifier_exists = NULL,
    condition = 'new',
    google_product_category = 'Business & Industrial > Work Safety Protective Gear > Welding Helmets',
    product_type = 'Soldagem > Máscaras personalizadas',
    merchant_enabled = true,
    merchant_image_url = NULL,
    availability = 'in_stock',
    availability_date = NULL,
    min_handling_time = NULL,
    max_handling_time = NULL,
    weight = NULL,
    shipping_label = NULL,
    color = NULL,
    size = NULL,
    gender = NULL,
    age_group = NULL,
    material = 'Couro legítimo (revestimento)',
    pattern = NULL,
    item_group_id = NULL,
    custom_label_0 = 'mascaras',
    custom_label_1 = '501_1000',
    custom_label_2 = NULL,
    custom_label_3 = 'alta',
    custom_label_4 = 'sob_encomenda'
WHERE id = 28;

-- ============================================================================
-- [ID 35] Máscara de Solda Personalizada Gringa Style Modelo 2027
-- Pendências: Confirmar material do casco, lente inclusa, CA, prazo real, peso embalado e política de frete.
-- ============================================================================
UPDATE public.produtos
SET
    merchant_title = 'Máscara de Solda Personalizada Gringa Style Modelo 2027',
    merchant_description = 'Máscara de solda Gringa Style modelo 2027, com acabamento branco, detalhes vermelhos texturizados e emblema da marca em alto-relevo.',
    brand = 'Gringa Style',
    manufacturer = NULL,
    mpn = NULL,
    gtin = NULL,
    identifier_exists = NULL,
    condition = 'new',
    google_product_category = 'Business & Industrial > Work Safety Protective Gear > Welding Helmets',
    product_type = 'Soldagem > Máscaras personalizadas',
    merchant_enabled = true,
    merchant_image_url = NULL,
    availability = 'in_stock',
    availability_date = NULL,
    min_handling_time = NULL,
    max_handling_time = NULL,
    weight = NULL,
    shipping_label = NULL,
    color = 'Branco/Vermelho',
    size = NULL,
    gender = NULL,
    age_group = NULL,
    material = NULL,
    pattern = NULL,
    item_group_id = NULL,
    custom_label_0 = 'mascaras',
    custom_label_1 = '201_500',
    custom_label_2 = NULL,
    custom_label_3 = 'alta',
    custom_label_4 = 'sob_encomenda'
WHERE id = 35;

-- ============================================================================
-- [ID 30] Cabo de Madeira Anatômico para Tocha TIG Gringa Style
-- Pendências: Confirmar categoria Google, modelos compatíveis, dimensões, acabamento, prazo real e peso.
-- ============================================================================
UPDATE public.produtos
SET
    merchant_title = 'Cabo de Madeira Anatômico para Tocha TIG Gringa Style',
    merchant_description = 'Empunhadura de madeira com formato anatômico para tocha TIG, com acabamento artesanal. Confira a compatibilidade antes da compra.',
    brand = 'Gringa Style',
    manufacturer = NULL,
    mpn = NULL,
    gtin = NULL,
    identifier_exists = NULL,
    condition = 'new',
    google_product_category = NULL,
    product_type = 'Soldagem > Empunhaduras TIG',
    merchant_enabled = true,
    merchant_image_url = NULL,
    availability = 'in_stock',
    availability_date = NULL,
    min_handling_time = NULL,
    max_handling_time = NULL,
    weight = NULL,
    shipping_label = NULL,
    color = NULL,
    size = NULL,
    gender = NULL,
    age_group = NULL,
    material = 'Madeira',
    pattern = NULL,
    item_group_id = NULL,
    custom_label_0 = 'acessorios_tig',
    custom_label_1 = '101_200',
    custom_label_2 = NULL,
    custom_label_3 = 'alta',
    custom_label_4 = 'sob_encomenda'
WHERE id = 30;

-- ============================================================================
-- [ID 31] Máscara de Solda Gringa Style Sand Croco
-- Pendências: Confirmar material do detalhe, lente inclusa, CA, cor, prazo real, peso embalado e política de frete.
-- ============================================================================
UPDATE public.produtos
SET
    merchant_title = 'Máscara de Solda Gringa Style Sand Croco',
    merchant_description = 'Máscara de solda da linha Sand Croco Gringa Style, com casco em tom areia e detalhe superior com textura croco.',
    brand = 'Gringa Style',
    manufacturer = NULL,
    mpn = NULL,
    gtin = NULL,
    identifier_exists = NULL,
    condition = 'new',
    google_product_category = 'Business & Industrial > Work Safety Protective Gear > Welding Helmets',
    product_type = 'Soldagem > Máscaras de solda',
    merchant_enabled = true,
    merchant_image_url = NULL,
    availability = 'in_stock',
    availability_date = NULL,
    min_handling_time = NULL,
    max_handling_time = NULL,
    weight = NULL,
    shipping_label = NULL,
    color = 'Areia',
    size = NULL,
    gender = NULL,
    age_group = NULL,
    material = NULL,
    pattern = 'Textura croco',
    item_group_id = NULL,
    custom_label_0 = 'mascaras',
    custom_label_1 = '201_500',
    custom_label_2 = NULL,
    custom_label_3 = 'alta',
    custom_label_4 = 'sob_encomenda'
WHERE id = 31;

-- ============================================================================
-- [ID 32] Cabo Personalizado para Tocha TIG Gringa Style
-- Pendências: Confirmar categoria Google, material, dimensões, compatibilidade WP-17/18/26, prazo real e peso.
-- ============================================================================
UPDATE public.produtos
SET
    merchant_title = 'Cabo Personalizado para Tocha TIG Gringa Style',
    merchant_description = 'Empunhadura personalizada para tocha TIG, com formato anatômico e acabamento exclusivo Gringa Style.',
    brand = 'Gringa Style',
    manufacturer = NULL,
    mpn = NULL,
    gtin = NULL,
    identifier_exists = NULL,
    condition = 'new',
    google_product_category = NULL,
    product_type = 'Soldagem > Empunhaduras TIG',
    merchant_enabled = true,
    merchant_image_url = NULL,
    availability = 'in_stock',
    availability_date = NULL,
    min_handling_time = NULL,
    max_handling_time = NULL,
    weight = NULL,
    shipping_label = NULL,
    color = NULL,
    size = NULL,
    gender = NULL,
    age_group = NULL,
    material = NULL,
    pattern = NULL,
    item_group_id = NULL,
    custom_label_0 = 'acessorios_tig',
    custom_label_1 = '101_200',
    custom_label_2 = NULL,
    custom_label_3 = 'alta',
    custom_label_4 = 'sob_encomenda'
WHERE id = 32;

-- ============================================================================
-- [ID 23] Óculos de Proteção Steelflex Neon
-- Pendências: Confirmar CA, cor exata, material da lente, peso embalado e prazo. Revisar piloto salvo.
-- ============================================================================
UPDATE public.produtos
SET
    merchant_title = 'Óculos de Proteção Steelflex Neon',
    merchant_description = 'Óculos Steelflex modelo Neon para uso conforme as especificações do fabricante. Confira a ficha técnica antes de escolher a proteção adequada.',
    brand = 'Steelflex',
    manufacturer = NULL,
    mpn = NULL,
    gtin = NULL,
    identifier_exists = NULL,
    condition = 'new',
    google_product_category = 'Business & Industrial > Work Safety Protective Gear > Protective Eyewear',
    product_type = 'Equipamentos > Óculos de proteção',
    merchant_enabled = true,
    merchant_image_url = NULL,
    availability = 'in_stock',
    availability_date = NULL,
    min_handling_time = NULL,
    max_handling_time = NULL,
    weight = NULL,
    shipping_label = NULL,
    color = NULL,
    size = NULL,
    gender = NULL,
    age_group = NULL,
    material = NULL,
    pattern = NULL,
    item_group_id = NULL,
    custom_label_0 = 'epis',
    custom_label_1 = 'ate_100',
    custom_label_2 = NULL,
    custom_label_3 = 'alta',
    custom_label_4 = 'sob_encomenda'
WHERE id = 23;

-- ============================================================================
-- [ID 3] Lente de Solda Passiva Oudopanda
-- Pendências: Confirmar categoria Google, classe óptica, tonalidade, dimensões, marca e certificações.
-- ============================================================================
UPDATE public.produtos
SET
    merchant_title = 'Lente de Solda Passiva Oudopanda',
    merchant_description = 'Lente passiva Oudopanda para reposição em máscara de solda. Confira as dimensões, tonalidade e compatibilidade com o visor antes da compra.',
    brand = 'Oudopanda',
    manufacturer = NULL,
    mpn = NULL,
    gtin = NULL,
    identifier_exists = NULL,
    condition = 'new',
    google_product_category = NULL,
    product_type = 'Soldagem > Lentes passivas',
    merchant_enabled = true,
    merchant_image_url = NULL,
    availability = 'in_stock',
    availability_date = NULL,
    min_handling_time = NULL,
    max_handling_time = NULL,
    weight = NULL,
    shipping_label = NULL,
    color = NULL,
    size = NULL,
    gender = NULL,
    age_group = NULL,
    material = NULL,
    pattern = NULL,
    item_group_id = NULL,
    custom_label_0 = 'lentes',
    custom_label_1 = '501_1000',
    custom_label_2 = NULL,
    custom_label_3 = 'alta',
    custom_label_4 = 'sob_encomenda'
WHERE id = 3;

-- ============================================================================
-- [ID 27] Lente Automática de Solda Tefuwane Lake Michigan
-- Pendências: Confirmar categoria Google, encaixe 2x4,25 pol., certificações,
--             situação real (in_stock, preorder ou backorder) e data real se aplicável.
-- ============================================================================
UPDATE public.produtos
SET
    merchant_title = 'Lente Automática de Solda Tefuwane Lake Michigan',
    merchant_description = 'Lente automática Tefuwane Lake Michigan para máscara de solda. Confira as medidas e a compatibilidade com o visor.',
    brand = 'Tefuwane',
    manufacturer = NULL,
    mpn = NULL,
    gtin = NULL,
    identifier_exists = NULL,
    condition = 'new',
    google_product_category = NULL,
    product_type = 'Soldagem > Lentes automáticas',
    merchant_enabled = true,
    merchant_image_url = NULL,
    availability = NULL,
    availability_date = NULL,
    min_handling_time = NULL,
    max_handling_time = NULL,
    weight = NULL,
    shipping_label = NULL,
    color = NULL,
    size = NULL,
    gender = NULL,
    age_group = NULL,
    material = NULL,
    pattern = NULL,
    item_group_id = NULL,
    custom_label_0 = 'lentes',
    custom_label_1 = '501_1000',
    custom_label_2 = NULL,
    custom_label_3 = 'alta',
    custom_label_4 = 'sob_encomenda'
WHERE id = 27;

-- ============================================================================
-- [ID 4] Kit de Consumíveis para Tochas TIG com Estojo Gringa Style
-- Pendências: Confirmar categoria Google, fabricante, conteúdo, quantidades, bitolas e compatibilidade WP-17/18/26.
-- ============================================================================
UPDATE public.produtos
SET
    merchant_title = 'Kit de Consumíveis para Tochas TIG com Estojo Gringa Style',
    merchant_description = 'Conjunto de consumíveis para tochas TIG acompanhado de estojo organizador, destinado à reposição de componentes de soldagem.',
    brand = 'Gringa Style',
    manufacturer = NULL,
    mpn = NULL,
    gtin = NULL,
    identifier_exists = NULL,
    condition = 'new',
    google_product_category = NULL,
    product_type = 'Soldagem > Consumíveis TIG',
    merchant_enabled = true,
    merchant_image_url = NULL,
    availability = 'in_stock',
    availability_date = NULL,
    min_handling_time = NULL,
    max_handling_time = NULL,
    weight = NULL,
    shipping_label = NULL,
    color = NULL,
    size = NULL,
    gender = NULL,
    age_group = NULL,
    material = NULL,
    pattern = NULL,
    item_group_id = NULL,
    custom_label_0 = 'acessorios_tig',
    custom_label_1 = '201_500',
    custom_label_2 = NULL,
    custom_label_3 = 'alta',
    custom_label_4 = 'sob_encomenda'
WHERE id = 4;

-- ============================================================================
-- [ID 19] Bota de Segurança Bracol Detroit Pro Cano Médio Preta e Vermelha
-- Pendências: Confirmar CA, biqueira, proteção, numeração, gênero, faixa etária e GTIN por variante.
-- ============================================================================
UPDATE public.produtos
SET
    merchant_title = 'Bota de Segurança Bracol Detroit Pro Cano Médio Preta e Vermelha',
    merchant_description = 'Bota Bracol Detroit Pro de cano médio, com acabamento preto e vermelho. Confira a numeração e as especificações do fabricante.',
    brand = 'Bracol',
    manufacturer = NULL,
    mpn = NULL,
    gtin = NULL,
    identifier_exists = NULL,
    condition = 'new',
    google_product_category = 'Apparel & Accessories > Shoes',
    product_type = 'Equipamentos > Botas de segurança',
    merchant_enabled = true,
    merchant_image_url = NULL,
    availability = 'in_stock',
    availability_date = NULL,
    min_handling_time = NULL,
    max_handling_time = NULL,
    weight = NULL,
    shipping_label = NULL,
    color = 'Preto/Vermelho',
    size = NULL,
    gender = NULL,
    age_group = NULL,
    material = NULL,
    pattern = NULL,
    item_group_id = NULL,
    custom_label_0 = 'epis',
    custom_label_1 = '201_500',
    custom_label_2 = NULL,
    custom_label_3 = 'alta',
    custom_label_4 = 'sob_encomenda'
WHERE id = 19;

-- ============================================================================
-- [ID 20] Mochila Búfalo CWB Tech & Safe
-- Pendências: Confirmar cor, capacidade, material, compartimentos, dimensões, peso embalado e prazo real.
-- ============================================================================
UPDATE public.produtos
SET
    merchant_title = 'Mochila Búfalo CWB Tech & Safe',
    merchant_description = 'Mochila Búfalo CWB Tech & Safe para organização de itens pessoais e acessórios no dia a dia.',
    brand = 'Búfalo CWB',
    manufacturer = NULL,
    mpn = NULL,
    gtin = NULL,
    identifier_exists = NULL,
    condition = 'new',
    google_product_category = 'Luggage & Bags > Backpacks',
    product_type = 'Acessórios > Mochilas',
    merchant_enabled = true,
    merchant_image_url = NULL,
    availability = 'in_stock',
    availability_date = NULL,
    min_handling_time = NULL,
    max_handling_time = NULL,
    weight = NULL,
    shipping_label = NULL,
    color = NULL,
    size = NULL,
    gender = NULL,
    age_group = NULL,
    material = NULL,
    pattern = NULL,
    item_group_id = NULL,
    custom_label_0 = 'acessorios',
    custom_label_1 = '201_500',
    custom_label_2 = NULL,
    custom_label_3 = 'alta',
    custom_label_4 = 'sob_encomenda'
WHERE id = 20;

-- ============================================================================
-- [ID 33] Máscara de Solda Compacta para Caldeiraria Gringa Style
-- Pendências: Confirmar CA, lente, material, fixação e divergência R$420 na descrição antiga vs R$450 promo.
-- ============================================================================
UPDATE public.produtos
SET
    merchant_title = 'Máscara de Solda Compacta para Caldeiraria Gringa Style',
    merchant_description = 'Máscara de solda Gringa Style com formato compacto, voltada a aplicações de caldeiraria. Confira os componentes e as características de proteção antes do uso.',
    brand = 'Gringa Style',
    manufacturer = NULL,
    mpn = NULL,
    gtin = NULL,
    identifier_exists = NULL,
    condition = 'new',
    google_product_category = 'Business & Industrial > Work Safety Protective Gear > Welding Helmets',
    product_type = 'Soldagem > Máscaras de caldeiraria',
    merchant_enabled = true,
    merchant_image_url = NULL,
    availability = 'in_stock',
    availability_date = NULL,
    min_handling_time = NULL,
    max_handling_time = NULL,
    weight = NULL,
    shipping_label = NULL,
    color = NULL,
    size = NULL,
    gender = NULL,
    age_group = NULL,
    material = NULL,
    pattern = NULL,
    item_group_id = NULL,
    custom_label_0 = 'mascaras',
    custom_label_1 = '201_500',
    custom_label_2 = NULL,
    custom_label_3 = 'alta',
    custom_label_4 = 'sob_encomenda'
WHERE id = 33;

-- ============================================================================
-- [ID 5] Tocha de Solda TIG WP-26
-- Pendências: Confirmar marca, corrente nominal, ciclo de trabalho, conexões, comprimento, prazo e peso.
-- ============================================================================
UPDATE public.produtos
SET
    merchant_title = 'Tocha de Solda TIG WP-26',
    merchant_description = 'Tocha de soldagem TIG modelo WP-26 com empunhadura ergonômica. Confira a conexão e a compatibilidade com a máquina de solda.',
    brand = NULL,
    manufacturer = NULL,
    mpn = NULL,
    gtin = NULL,
    identifier_exists = NULL,
    condition = 'new',
    google_product_category = 'Hardware > Tools > Welding Guns & Plasma Cutters',
    product_type = 'Soldagem > Tochas TIG',
    merchant_enabled = true,
    merchant_image_url = NULL,
    availability = 'in_stock',
    availability_date = NULL,
    min_handling_time = NULL,
    max_handling_time = NULL,
    weight = NULL,
    shipping_label = NULL,
    color = NULL,
    size = NULL,
    gender = NULL,
    age_group = NULL,
    material = NULL,
    pattern = NULL,
    item_group_id = NULL,
    custom_label_0 = 'acessorios_tig',
    custom_label_1 = '501_1000',
    custom_label_2 = NULL,
    custom_label_3 = 'alta',
    custom_label_4 = 'sob_encomenda'
WHERE id = 5;

-- ============================================================================
-- [ID 34] Carneira Exclusiva para Máscara de Solda Gringa Style
-- Pendências: Confirmar categoria Google, compatibilidade, mecanismo, cor, materiais e disponibilidade real.
-- ============================================================================
UPDATE public.produtos
SET
    merchant_title = 'Carneira Exclusiva para Máscara de Solda Gringa Style',
    merchant_description = 'Carneira personalizada Gringa Style para máscara de solda. Confira a compatibilidade com o casco e os pontos de fixação.',
    brand = 'Gringa Style',
    manufacturer = NULL,
    mpn = NULL,
    gtin = NULL,
    identifier_exists = NULL,
    condition = 'new',
    google_product_category = NULL,
    product_type = 'Soldagem > Carneiras',
    merchant_enabled = true,
    merchant_image_url = NULL,
    availability = 'in_stock',
    availability_date = NULL,
    min_handling_time = NULL,
    max_handling_time = NULL,
    weight = NULL,
    shipping_label = NULL,
    color = NULL,
    size = NULL,
    gender = NULL,
    age_group = NULL,
    material = NULL,
    pattern = NULL,
    item_group_id = NULL,
    custom_label_0 = 'acessorios_mascaras',
    custom_label_1 = '201_500',
    custom_label_2 = NULL,
    custom_label_3 = 'alta',
    custom_label_4 = 'sob_encomenda'
WHERE id = 34;

-- ============================================================================
-- [ID 6] Camisa de Soldador Manga Longa Gringa Style
-- Pendências: Confirmar tecido FR, CA e proteção declarada; tamanho, cor, gênero, faixa etária, prazo e peso.
-- ============================================================================
UPDATE public.produtos
SET
    merchant_title = 'Camisa de Soldador Manga Longa Gringa Style',
    merchant_description = 'Camisa de manga longa Gringa Style destinada ao vestuário de soldadores. Confira a tabela de medidas e as características do tecido.',
    brand = 'Gringa Style',
    manufacturer = NULL,
    mpn = NULL,
    gtin = NULL,
    identifier_exists = NULL,
    condition = 'new',
    google_product_category = 'Apparel & Accessories > Clothing > Shirts & Tops',
    product_type = 'Vestuário > Camisas de soldador',
    merchant_enabled = true,
    merchant_image_url = NULL,
    availability = 'in_stock',
    availability_date = NULL,
    min_handling_time = NULL,
    max_handling_time = NULL,
    weight = NULL,
    shipping_label = NULL,
    color = NULL,
    size = NULL,
    gender = NULL,
    age_group = NULL,
    material = NULL,
    pattern = NULL,
    item_group_id = NULL,
    custom_label_0 = 'vestuario',
    custom_label_1 = '201_500',
    custom_label_2 = NULL,
    custom_label_3 = 'media',
    custom_label_4 = 'sob_encomenda'
WHERE id = 6;

-- ============================================================================
-- [ID 8] Boné Gringa Style Aba Curva
-- Pendências: Confirmar cor, composição, ajuste, tamanho, gênero, faixa etária, prazo e peso.
-- ============================================================================
UPDATE public.produtos
SET
    merchant_title = 'Boné Gringa Style Aba Curva',
    merchant_description = 'Boné Gringa Style com aba curva e visual casual inspirado na cultura da soldagem.',
    brand = 'Gringa Style',
    manufacturer = NULL,
    mpn = NULL,
    gtin = NULL,
    identifier_exists = NULL,
    condition = 'new',
    google_product_category = 'Apparel & Accessories > Clothing Accessories > Hats',
    product_type = 'Vestuário > Bonés',
    merchant_enabled = true,
    merchant_image_url = NULL,
    availability = 'in_stock',
    availability_date = NULL,
    min_handling_time = NULL,
    max_handling_time = NULL,
    weight = NULL,
    shipping_label = NULL,
    color = NULL,
    size = NULL,
    gender = NULL,
    age_group = NULL,
    material = NULL,
    pattern = NULL,
    item_group_id = NULL,
    custom_label_0 = 'bones',
    custom_label_1 = 'ate_100',
    custom_label_2 = NULL,
    custom_label_3 = 'media',
    custom_label_4 = 'sob_encomenda'
WHERE id = 8;

-- ============================================================================
-- [ID 12] Boné Snapback Gringa Style com Bordado 3D
-- Pendências: Confirmar cor, composição, ajuste, tamanho, gênero, faixa etária, prazo e peso.
-- ============================================================================
UPDATE public.produtos
SET
    merchant_title = 'Boné Snapback Gringa Style com Bordado 3D',
    merchant_description = 'Boné Snapback Gringa Style com bordado em alto-relevo e estilo casual.',
    brand = 'Gringa Style',
    manufacturer = NULL,
    mpn = NULL,
    gtin = NULL,
    identifier_exists = NULL,
    condition = 'new',
    google_product_category = 'Apparel & Accessories > Clothing Accessories > Hats',
    product_type = 'Vestuário > Bonés',
    merchant_enabled = true,
    merchant_image_url = NULL,
    availability = 'in_stock',
    availability_date = NULL,
    min_handling_time = NULL,
    max_handling_time = NULL,
    weight = NULL,
    shipping_label = NULL,
    color = NULL,
    size = NULL,
    gender = NULL,
    age_group = NULL,
    material = NULL,
    pattern = 'Bordado 3D',
    item_group_id = NULL,
    custom_label_0 = 'bones',
    custom_label_1 = 'ate_100',
    custom_label_2 = NULL,
    custom_label_3 = 'media',
    custom_label_4 = 'sob_encomenda'
WHERE id = 12;

-- ============================================================================
-- [ID 13] Camiseta Gringa Style & Oudopanda Edição Soldador
-- Pendências: Confirmar marca da colaboração, tecido, estampas, cores, tamanhos, gênero e faixa etária.
-- ============================================================================
UPDATE public.produtos
SET
    merchant_title = 'Camiseta Gringa Style & Oudopanda Edição Soldador',
    merchant_description = 'Camiseta da edição Gringa Style & Oudopanda, com identidade visual inspirada na soldagem.',
    brand = 'Gringa Style',
    manufacturer = NULL,
    mpn = NULL,
    gtin = NULL,
    identifier_exists = NULL,
    condition = 'new',
    google_product_category = 'Apparel & Accessories > Clothing > Shirts & Tops',
    product_type = 'Vestuário > Camisetas',
    merchant_enabled = true,
    merchant_image_url = NULL,
    availability = 'in_stock',
    availability_date = NULL,
    min_handling_time = NULL,
    max_handling_time = NULL,
    weight = NULL,
    shipping_label = NULL,
    color = NULL,
    size = NULL,
    gender = NULL,
    age_group = NULL,
    material = NULL,
    pattern = NULL,
    item_group_id = NULL,
    custom_label_0 = 'vestuario',
    custom_label_1 = 'ate_100',
    custom_label_2 = NULL,
    custom_label_3 = 'media',
    custom_label_4 = 'sob_encomenda'
WHERE id = 13;

-- ============================================================================
-- [ID 14] Camiseta Gringa Style Artist Series com Estampa Autoral
-- Pendências: Confirmar tecido, estampa específica, cor, tamanho, gênero e faixa etária.
-- ============================================================================
UPDATE public.produtos
SET
    merchant_title = 'Camiseta Gringa Style Artist Series com Estampa Autoral',
    merchant_description = 'Camiseta Artist Series Gringa Style com arte autoral inspirada na cultura industrial e na soldagem.',
    brand = 'Gringa Style',
    manufacturer = NULL,
    mpn = NULL,
    gtin = NULL,
    identifier_exists = NULL,
    condition = 'new',
    google_product_category = 'Apparel & Accessories > Clothing > Shirts & Tops',
    product_type = 'Vestuário > Camisetas',
    merchant_enabled = true,
    merchant_image_url = NULL,
    availability = 'in_stock',
    availability_date = NULL,
    min_handling_time = NULL,
    max_handling_time = NULL,
    weight = NULL,
    shipping_label = NULL,
    color = NULL,
    size = NULL,
    gender = NULL,
    age_group = NULL,
    material = NULL,
    pattern = 'Arte autoral',
    item_group_id = NULL,
    custom_label_0 = 'vestuario',
    custom_label_1 = '101_200',
    custom_label_2 = NULL,
    custom_label_3 = 'media',
    custom_label_4 = 'sob_encomenda'
WHERE id = 14;

-- ============================================================================
-- [ID 15] Boné Gringa Style Classic Aba Curva Preto
-- Pendências: Confirmar sarja, ajuste, tamanho, gênero e faixa etária.
-- ============================================================================
UPDATE public.produtos
SET
    merchant_title = 'Boné Gringa Style Classic Aba Curva Preto',
    merchant_description = 'Boné Classic Gringa Style na cor preta, com aba curva e design casual.',
    brand = 'Gringa Style',
    manufacturer = NULL,
    mpn = NULL,
    gtin = NULL,
    identifier_exists = NULL,
    condition = 'new',
    google_product_category = 'Apparel & Accessories > Clothing Accessories > Hats',
    product_type = 'Vestuário > Bonés',
    merchant_enabled = true,
    merchant_image_url = NULL,
    availability = 'in_stock',
    availability_date = NULL,
    min_handling_time = NULL,
    max_handling_time = NULL,
    weight = NULL,
    shipping_label = NULL,
    color = 'Preto',
    size = NULL,
    gender = NULL,
    age_group = NULL,
    material = NULL,
    pattern = NULL,
    item_group_id = NULL,
    custom_label_0 = 'bones',
    custom_label_1 = 'ate_100',
    custom_label_2 = NULL,
    custom_label_3 = 'media',
    custom_label_4 = 'sob_encomenda'
WHERE id = 15;

-- ============================================================================
-- [ID 22] Camiseta Gringa Style Coleção Copa do Mundo
-- Pendências: Confirmar arte, tecido, cor, tamanho, gênero e faixa etária.
-- ============================================================================
UPDATE public.produtos
SET
    merchant_title = 'Camiseta Gringa Style Coleção Copa do Mundo',
    merchant_description = 'Camiseta Gringa Style da coleção Copa do Mundo, com temática de futebol e soldagem.',
    brand = 'Gringa Style',
    manufacturer = NULL,
    mpn = NULL,
    gtin = NULL,
    identifier_exists = NULL,
    condition = 'new',
    google_product_category = 'Apparel & Accessories > Clothing > Shirts & Tops',
    product_type = 'Vestuário > Camisetas',
    merchant_enabled = true,
    merchant_image_url = NULL,
    availability = 'in_stock',
    availability_date = NULL,
    min_handling_time = NULL,
    max_handling_time = NULL,
    weight = NULL,
    shipping_label = NULL,
    color = NULL,
    size = NULL,
    gender = NULL,
    age_group = NULL,
    material = NULL,
    pattern = NULL,
    item_group_id = NULL,
    custom_label_0 = 'vestuario',
    custom_label_1 = '101_200',
    custom_label_2 = NULL,
    custom_label_3 = 'media',
    custom_label_4 = 'sob_encomenda'
WHERE id = 22;

-- ============================================================================
-- [ID 24] Camiseta Gringa Style Obra-Prima TIG
-- Pendências: Confirmar estampa específica, composição, cor, tamanho, gênero e faixa etária.
-- ============================================================================
UPDATE public.produtos
SET
    merchant_title = 'Camiseta Gringa Style Obra-Prima TIG',
    merchant_description = 'Camiseta da coleção Obra-Prima TIG com estampas inspiradas na soldagem TIG e na estética industrial.',
    brand = 'Gringa Style',
    manufacturer = NULL,
    mpn = NULL,
    gtin = NULL,
    identifier_exists = NULL,
    condition = 'new',
    google_product_category = 'Apparel & Accessories > Clothing > Shirts & Tops',
    product_type = 'Vestuário > Camisetas',
    merchant_enabled = true,
    merchant_image_url = NULL,
    availability = 'in_stock',
    availability_date = NULL,
    min_handling_time = NULL,
    max_handling_time = NULL,
    weight = NULL,
    shipping_label = NULL,
    color = NULL,
    size = NULL,
    gender = NULL,
    age_group = NULL,
    material = NULL,
    pattern = NULL,
    item_group_id = NULL,
    custom_label_0 = 'vestuario',
    custom_label_1 = '101_200',
    custom_label_2 = NULL,
    custom_label_3 = 'media',
    custom_label_4 = 'sob_encomenda'
WHERE id = 24;

COMMIT;

-- ============================================================================
-- Conferência pós-preenchimento
-- ============================================================================
SELECT
    id,
    merchant_title,
    brand,
    identifier_exists,
    condition,
    google_product_category,
    product_type,
    availability,
    availability_date,
    color,
    material,
    pattern,
    custom_label_0,
    custom_label_1,
    custom_label_3,
    custom_label_4
FROM public.produtos
ORDER BY id;
