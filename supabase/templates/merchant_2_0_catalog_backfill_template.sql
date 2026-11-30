-- ============================================================================
-- GRINGA STYLE — MERCHANT 2.0 CATALOG BACKFILL TEMPLATE (NÃO É UMA MIGRATION)
-- ============================================================================
-- IMPORTANTE:
-- 1. Este arquivo é um TEMPLATE manual de revisão e preenchimento de catálogo.
--    NÃO o aplique como migration automática nem execute sem revisar os IDs,
--    GTINs, MPNs e marcas reais com o fornecedor/fabricante.
-- 2. Nunca invente GTIN ou MPN para produtos de terceiros (isso causa reprovação
--    por identificadores inválidos no Google Merchant Center).
-- 3. Execute sempre dentro de uma transação (BEGIN; ... ROLLBACK/COMMIT;) após
--    realizar backup da tabela `produtos`.
-- ============================================================================


-- ============================================================================
-- STEP 0: PRÉ-BACKUP E VERIFICAÇÃO DO CATÁLOGO ATUAL (~22 PRODUTOS)
-- ============================================================================
-- Execute estas consultas somente-leitura antes de qualquer alteração para
-- mapear os IDs reais, slugs, estoque e tags atuais (incluindo __pronta_entrega__).

SELECT
    id,
    nome,
    slug,
    em_estoque,
    tags,
    preco,
    preco_promocional,
    brand,
    gtin,
    mpn,
    identifier_exists,
    availability,
    availability_date,
    shipping_label,
    weight
FROM public.produtos
ORDER BY id ASC;

SELECT
    COUNT(*) AS total_produtos,
    COUNT(*) FILTER (WHERE em_estoque IS TRUE) AS em_estoque_true,
    COUNT(*) FILTER (WHERE em_estoque IS FALSE) AS em_estoque_false,
    COUNT(*) FILTER (WHERE brand IS NULL OR btrim(brand) = '') AS sem_brand,
    COUNT(*) FILTER (WHERE identifier_exists IS NULL) AS identifier_exists_pendente
FROM public.produtos;


-- ============================================================================
-- STEP 1: PILOTO DE 3 PRODUTOS (REVISAR IDS E PREENCHER PLACEHOLDERS ANTES DE RODAR)
-- ============================================================================
/*
BEGIN;

-- 1.1) Máscara modelo 2027 (fabricação/curadoria própria Gringa Style)
--      Confirme o ID real no Step 0 e ajuste o MPN próprio (ex.: GS-2027 ou GS-0XX).
UPDATE public.produtos
SET
    brand = 'Gringa Style',
    manufacturer = 'Gringa Style',
    mpn = 'GS-XXX', -- SUBSTITUIR pelo MPN interno real (ex.: GS-001 / GS-2027)
    identifier_exists = TRUE,
    condition = 'new',
    availability = CASE WHEN em_estoque THEN 'in_stock' ELSE 'out_of_stock' END
    -- shipping_label = 'frete-padrao', -- OPCIONAL: preencher se configurado no Merchant Center
    -- weight = 0.850                   -- OPCIONAL: peso real embalado em kg
WHERE id = <ID_MASCARA_2027>;

-- 1.2) Bota de Segurança Bracol (marca de terceiro — NÃO usar brand = 'Gringa Style')
--      Obrigatório confirmar GTIN-13 oficial na embalagem/nota fiscal do fabricante.
UPDATE public.produtos
SET
    brand = 'Bracol',
    manufacturer = 'Bracol',
    gtin = '<PREENCHER_GTIN_13_BRACOL>', -- PREENCHER GTIN REAL CONFIRMADO COM FABRICANTE (8, 12, 13 ou 14 dígitos Mod-10)
    mpn = '<PREENCHER_MPN_BRACOL>',      -- OPCIONAL/RECOMENDADO: código de referência do fabricante
    identifier_exists = TRUE,
    condition = 'new',
    gender = 'unisex',
    age_group = 'adult',
    availability = CASE WHEN em_estoque THEN 'in_stock' ELSE 'out_of_stock' END
WHERE id = <ID_BOTA_BRACOL>;

-- 1.3) Lente Automática Lake Michigan (Tefuwane / Lake Michigan)
--      Defina a marca principal conforme o fabricante/embalagem e valide availability.
UPDATE public.produtos
SET
    brand = 'Tefuwane', -- ou 'Lake Michigan', conforme rótulo oficial do produto
    manufacturer = 'Tefuwane',
    gtin = '<PREENCHER_GTIN_OU_NULL>', -- PREENCHER GTIN REAL CONFIRMADO COM FABRICANTE (ou NULL se não houver)
    mpn = '<PREENCHER_MPN_OU_REF>',    -- PREENCHER MPN do fabricante se disponível
    identifier_exists = NULL,          -- ALTERAR para TRUE (com GTIN ou Brand+MPN) ou FALSE (se confirmado sem identificador)
    condition = 'new',
    availability = CASE WHEN em_estoque THEN 'in_stock' ELSE 'out_of_stock' END
    -- Se for pré-venda ou sob encomenda com prazo futuro:
    -- availability = 'preorder',
    -- availability_date = '2026-XX-XXT00:00:00Z'
WHERE id = <ID_LENTE_LAKE_MICHIGAN>;

-- Confira o resultado antes de dar COMMIT:
SELECT id, nome, brand, gtin, mpn, identifier_exists, availability, availability_date
FROM public.produtos
WHERE id IN (<ID_MASCARA_2027>, <ID_BOTA_BRACOL>, <ID_LENTE_LAKE_MICHIGAN>);

-- ROLLBACK; -- Use ROLLBACK para testar sem gravar
COMMIT;
*/


-- ============================================================================
-- STEP 2: RESTANTE DO CATÁLOGO POR GRUPOS (TEMPLATE COM PLACEHOLDERS)
-- ============================================================================
-- Preencha os IDs reais obtidos no Step 0 e os GTINs/MPNs reais confirmados
-- com fabricante/fornecedor antes de descomentar e executar cada bloco.
/*
BEGIN;

-- 2.1) Lentes / Itens Oudopanda
UPDATE public.produtos
SET
    brand = 'Oudopanda',
    manufacturer = 'Oudopanda',
    gtin = '<PREENCHER_GTIN_OUDOPANDA_OU_NULL>', -- PREENCHER GTIN REAL CONFIRMADO COM FABRICANTE
    mpn = '<PREENCHER_MPN_OUDOPANDA>',           -- PREENCHER MPN REAL CONFIRMADO COM FABRICANTE
    identifier_exists = TRUE,                    -- Ajustar para FALSE apenas se o fabricante não emitir GTIN/MPN
    condition = 'new'
WHERE id IN (<IDS_OUDOPANDA>);

-- 2.2) Óculos Neon -> Steelflex
UPDATE public.produtos
SET
    brand = 'Steelflex',
    manufacturer = 'Steelflex',
    gtin = '<PREENCHER_GTIN_STEELFLEX>', -- PREENCHER GTIN REAL CONFIRMADO COM FABRICANTE
    mpn = '<PREENCHER_MPN_STEELFLEX>',   -- PREENCHER MPN REAL CONFIRMADO COM FABRICANTE
    identifier_exists = TRUE,
    condition = 'new'
WHERE id IN (<IDS_OCULOS_STEELFLEX>);

-- 2.3) Mochila Tech & Safe -> Búfalo CWB
UPDATE public.produtos
SET
    brand = 'Búfalo CWB',
    manufacturer = 'Búfalo CWB',
    gtin = '<PREENCHER_GTIN_BUFALO_OU_NULL>', -- PREENCHER GTIN REAL CONFIRMADO COM FABRICANTE
    mpn = '<PREENCHER_MPN_BUFALO>',           -- PREENCHER MPN REAL CONFIRMADO COM FABRICANTE
    identifier_exists = TRUE,
    condition = 'new'
WHERE id IN (<IDS_MOCHILA_BUFALO>);

-- 2.4) Máscara em couro (fabricação/customização Gringa Style)
UPDATE public.produtos
SET
    brand = 'Gringa Style',
    manufacturer = 'Gringa Style',
    mpn = '<PREENCHER_MPN_INTERNO_COURO>', -- Ex.: GS-MASC-COURO
    identifier_exists = TRUE,
    material = 'Couro legítimo',
    condition = 'new'
WHERE id IN (<IDS_MASCARA_COURO>);

-- 2.5) Máscara de caldeira
UPDATE public.produtos
SET
    brand = 'Gringa Style', -- Confirmar se fabricação própria ou marca de terceiro
    manufacturer = 'Gringa Style',
    mpn = '<PREENCHER_MPN_CALDEIRA>', -- PREENCHER MPN REAL CONFIRMADO
    identifier_exists = TRUE,
    condition = 'new'
WHERE id IN (<IDS_MASCARA_CALDEIRA>);

-- 2.6) Cabos TIG (ex.: cabo de madeira anatômico para tocha TIG)
UPDATE public.produtos
SET
    brand = 'Gringa Style', -- Confirmar fabricante real se terceiro
    manufacturer = 'Gringa Style',
    mpn = '<PREENCHER_MPN_CABO_TIG>', -- PREENCHER MPN REAL CONFIRMADO
    identifier_exists = TRUE,
    condition = 'new'
WHERE id IN (<IDS_CABOS_TIG>);

-- 2.7) Kit consumíveis TIG
UPDATE public.produtos
SET
    brand = 'Gringa Style', -- Confirmar se kit próprio ou marca do fabricante
    manufacturer = 'Gringa Style',
    mpn = '<PREENCHER_MPN_KIT_TIG>', -- PREENCHER MPN REAL CONFIRMADO
    identifier_exists = TRUE,
    condition = 'new'
WHERE id IN (<IDS_KIT_CONSUMIVEIS_TIG>);

-- 2.8) Camisetas / Camisas (Vestuário exige gender, age_group, color, size no Merchant)
UPDATE public.produtos
SET
    brand = 'Gringa Style',
    manufacturer = 'Gringa Style',
    mpn = '<PREENCHER_MPN_VESTUARIO>', -- Ex.: GS-CAM-XXX (ou NULL + identifier_exists = FALSE se artesanal sem MPN)
    identifier_exists = TRUE,
    condition = 'new',
    gender = 'unisex',
    age_group = 'adult'
    -- color = '<COR_PRINCIPAL>',
    -- size = '<TAMANHO_OU_GRADE>'
WHERE id IN (<IDS_CAMISETAS_CAMISAS>);

-- 2.9) Bonés (Acessórios de vestuário: gender, age_group, color, size)
UPDATE public.produtos
SET
    brand = 'Gringa Style',
    manufacturer = 'Gringa Style',
    mpn = '<PREENCHER_MPN_BONE>', -- Ex.: GS-BONE-XXX
    identifier_exists = TRUE,
    condition = 'new',
    gender = 'unisex',
    age_group = 'adult',
    size = 'Único'
    -- color = '<COR_PRINCIPAL>'
WHERE id IN (<IDS_BONES>);

COMMIT;
*/


-- ============================================================================
-- STEP 3: AUDITORIA PÓS-BACKFILL
-- ============================================================================
-- Execute após os updates para identificar produtos ainda sem marca ou com
-- identificadores pendentes de confirmação (brand IS NULL ou identifier_exists IS NULL).

SELECT
    id,
    nome,
    em_estoque,
    availability,
    availability_date,
    brand,
    gtin,
    mpn,
    identifier_exists,
    shipping_label,
    weight,
    CASE
        WHEN brand IS NULL OR btrim(brand) = '' THEN 'PENDENTE_BRAND'
        WHEN identifier_exists IS NULL THEN 'PENDENTE_IDENTIFIER_EXISTS'
        WHEN identifier_exists = TRUE AND (gtin IS NULL OR btrim(gtin) = '') AND (mpn IS NULL OR btrim(mpn) = '') THEN 'INCONSISTENTE_IDENTIFIERS'
        WHEN availability = 'preorder' AND availability_date IS NULL THEN 'PREORDER_SEM_DATA'
        WHEN em_estoque = FALSE AND availability <> 'out_of_stock' THEN 'ESTOQUE_DIVERGENTE'
        ELSE 'OK'
    END AS status_auditoria
FROM public.produtos
WHERE
    brand IS NULL
    OR btrim(brand) = ''
    OR identifier_exists IS NULL
    OR (identifier_exists = TRUE AND (gtin IS NULL OR btrim(gtin) = '') AND (mpn IS NULL OR btrim(mpn) = ''))
    OR (availability = 'preorder' AND availability_date IS NULL)
    OR (em_estoque = FALSE AND availability <> 'out_of_stock')
ORDER BY id ASC;
