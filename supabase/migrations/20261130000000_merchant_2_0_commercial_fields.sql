-- Migration: 20261130000000_merchant_2_0_commercial_fields.sql
-- Description: Add Merchant 2.0 commercial, identity, attribute, and custom label fields to public.produtos

-- 1. Add Merchant 2.0 columns to public.produtos (idempotent)
ALTER TABLE public.produtos
    -- Identity
    ADD COLUMN IF NOT EXISTS brand TEXT,
    ADD COLUMN IF NOT EXISTS gtin TEXT,
    ADD COLUMN IF NOT EXISTS mpn TEXT,
    ADD COLUMN IF NOT EXISTS identifier_exists BOOLEAN,
    ADD COLUMN IF NOT EXISTS condition TEXT DEFAULT 'new',
    ADD COLUMN IF NOT EXISTS manufacturer TEXT,
    ADD COLUMN IF NOT EXISTS google_product_category TEXT,
    ADD COLUMN IF NOT EXISTS product_type TEXT,
    -- Commercial info
    ADD COLUMN IF NOT EXISTS merchant_title TEXT,
    ADD COLUMN IF NOT EXISTS merchant_description TEXT,
    ADD COLUMN IF NOT EXISTS merchant_enabled BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS merchant_image_url TEXT,
    ADD COLUMN IF NOT EXISTS availability TEXT,
    ADD COLUMN IF NOT EXISTS availability_date TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS min_handling_time INTEGER,
    ADD COLUMN IF NOT EXISTS max_handling_time INTEGER,
    ADD COLUMN IF NOT EXISTS shipping_label TEXT,
    -- Attributes & variations
    ADD COLUMN IF NOT EXISTS color TEXT,
    ADD COLUMN IF NOT EXISTS size TEXT,
    ADD COLUMN IF NOT EXISTS gender TEXT,
    ADD COLUMN IF NOT EXISTS age_group TEXT,
    ADD COLUMN IF NOT EXISTS material TEXT,
    ADD COLUMN IF NOT EXISTS pattern TEXT,
    ADD COLUMN IF NOT EXISTS item_group_id TEXT,
    ADD COLUMN IF NOT EXISTS weight NUMERIC(10,3),
    -- Strategic custom labels
    ADD COLUMN IF NOT EXISTS custom_label_0 TEXT,
    ADD COLUMN IF NOT EXISTS custom_label_1 TEXT,
    ADD COLUMN IF NOT EXISTS custom_label_2 TEXT,
    ADD COLUMN IF NOT EXISTS custom_label_3 TEXT,
    ADD COLUMN IF NOT EXISTS custom_label_4 TEXT;

-- 2. Idempotent CHECK constraints
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_produtos_condition') THEN
        ALTER TABLE public.produtos
            ADD CONSTRAINT chk_produtos_condition
            CHECK (condition IS NULL OR condition IN ('new', 'refurbished', 'used'));
    END IF;
END $$;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_produtos_availability') THEN
        ALTER TABLE public.produtos
            ADD CONSTRAINT chk_produtos_availability
            CHECK (availability IS NULL OR availability IN ('in_stock', 'out_of_stock', 'preorder', 'backorder'));
    END IF;
END $$;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_produtos_gender') THEN
        ALTER TABLE public.produtos
            ADD CONSTRAINT chk_produtos_gender
            CHECK (gender IS NULL OR gender IN ('male', 'female', 'unisex'));
    END IF;
END $$;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_produtos_age_group') THEN
        ALTER TABLE public.produtos
            ADD CONSTRAINT chk_produtos_age_group
            CHECK (age_group IS NULL OR age_group IN ('newborn', 'infant', 'toddler', 'kids', 'adult'));
    END IF;
END $$;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_produtos_handling_time_range') THEN
        ALTER TABLE public.produtos
            ADD CONSTRAINT chk_produtos_handling_time_range
            CHECK (
                (min_handling_time IS NULL OR (min_handling_time >= 0 AND min_handling_time <= 365))
                AND (max_handling_time IS NULL OR (max_handling_time >= 0 AND max_handling_time <= 365))
                AND (min_handling_time IS NULL OR max_handling_time IS NULL OR min_handling_time <= max_handling_time)
            );
    END IF;
END $$;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_produtos_weight_positive') THEN
        ALTER TABLE public.produtos
            ADD CONSTRAINT chk_produtos_weight_positive
            CHECK (weight IS NULL OR weight > 0);
    END IF;
END $$;

-- 3. Partial index for Merchant feed filtering
CREATE INDEX IF NOT EXISTS idx_produtos_merchant_enabled
    ON public.produtos (merchant_enabled)
    WHERE merchant_enabled = true;

-- 4. Column documentation by commercial group
COMMENT ON COLUMN public.produtos.brand IS '[Merchant Identity] Product brand name';
COMMENT ON COLUMN public.produtos.gtin IS '[Merchant Identity] Global Trade Item Number (EAN/UPC/ISBN)';
COMMENT ON COLUMN public.produtos.mpn IS '[Merchant Identity] Manufacturer Part Number';
COMMENT ON COLUMN public.produtos.identifier_exists IS '[Merchant Identity] Override for identifier_exists (NULL = auto, true/false = explicit)';
COMMENT ON COLUMN public.produtos.condition IS '[Merchant Identity] Product condition: new, refurbished, or used';
COMMENT ON COLUMN public.produtos.manufacturer IS '[Merchant Identity] Product manufacturer name';
COMMENT ON COLUMN public.produtos.google_product_category IS '[Merchant Identity] Google product taxonomy category ID or path';
COMMENT ON COLUMN public.produtos.product_type IS '[Merchant Identity] Store-defined product category path';

COMMENT ON COLUMN public.produtos.merchant_title IS '[Merchant Commercial] Custom title override for Google Merchant feed';
COMMENT ON COLUMN public.produtos.merchant_description IS '[Merchant Commercial] Custom description override for Google Merchant feed';
COMMENT ON COLUMN public.produtos.merchant_enabled IS '[Merchant Commercial] Whether product is eligible for Merchant feed export';
COMMENT ON COLUMN public.produtos.merchant_image_url IS '[Merchant Commercial] Custom primary image URL override for Merchant feed';
COMMENT ON COLUMN public.produtos.availability IS '[Merchant Commercial] Explicit availability override: in_stock, out_of_stock, preorder, backorder';
COMMENT ON COLUMN public.produtos.availability_date IS '[Merchant Commercial] Restock or release date for preorder/backorder items';
COMMENT ON COLUMN public.produtos.min_handling_time IS '[Merchant Commercial] Minimum order handling time in days (0-365)';
COMMENT ON COLUMN public.produtos.max_handling_time IS '[Merchant Commercial] Maximum order handling time in days (0-365)';
COMMENT ON COLUMN public.produtos.shipping_label IS '[Merchant Commercial] Google Merchant shipping rule label';

COMMENT ON COLUMN public.produtos.color IS '[Merchant Attributes] Primary color attribute';
COMMENT ON COLUMN public.produtos.size IS '[Merchant Attributes] Size attribute';
COMMENT ON COLUMN public.produtos.gender IS '[Merchant Attributes] Target gender: male, female, or unisex';
COMMENT ON COLUMN public.produtos.age_group IS '[Merchant Attributes] Target age group: newborn, infant, toddler, kids, or adult';
COMMENT ON COLUMN public.produtos.material IS '[Merchant Attributes] Primary material attribute';
COMMENT ON COLUMN public.produtos.pattern IS '[Merchant Attributes] Pattern or graphic print attribute';
COMMENT ON COLUMN public.produtos.item_group_id IS '[Merchant Attributes] Variant group identifier linking product variations';
COMMENT ON COLUMN public.produtos.weight IS '[Merchant Attributes] Shipping weight in kilograms (positive)';

COMMENT ON COLUMN public.produtos.custom_label_0 IS '[Merchant Custom Labels] Strategic campaign custom label 0';
COMMENT ON COLUMN public.produtos.custom_label_1 IS '[Merchant Custom Labels] Strategic campaign custom label 1';
COMMENT ON COLUMN public.produtos.custom_label_2 IS '[Merchant Custom Labels] Strategic campaign custom label 2';
COMMENT ON COLUMN public.produtos.custom_label_3 IS '[Merchant Custom Labels] Strategic campaign custom label 3';
COMMENT ON COLUMN public.produtos.custom_label_4 IS '[Merchant Custom Labels] Strategic campaign custom label 4';

-- 5. Restrict public SELECT permissions on public.produtos to PUBLIC_PRODUCT_COLUMNS only
-- Internal Merchant fields (merchant_title, merchant_description, merchant_enabled,
-- shipping_label, custom_label_0..4) remain accessible only to service_role.
REVOKE SELECT ON public.produtos FROM PUBLIC, anon, authenticated;
GRANT SELECT (
    id,
    created_at,
    updated_at,
    nome,
    slug,
    descricao,
    preco,
    preco_promocional,
    preco_pix,
    inicio_promocao,
    fim_promocao,
    categoria_id,
    tags,
    em_estoque,
    imagens,
    media_urls,
    video,
    variants,
    produtos_relacionados_ids,
    brand,
    gtin,
    mpn,
    identifier_exists,
    condition,
    manufacturer,
    google_product_category,
    product_type,
    merchant_image_url,
    availability,
    availability_date,
    min_handling_time,
    max_handling_time,
    color,
    size,
    gender,
    age_group,
    material,
    pattern,
    item_group_id,
    weight
) ON public.produtos TO anon, authenticated;
GRANT ALL ON public.produtos TO service_role;
