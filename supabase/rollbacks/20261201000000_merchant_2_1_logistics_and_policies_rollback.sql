-- Rollback: 20261201000000_merchant_2_1_logistics_and_policies_rollback.sql
-- Description: Reversible rollback for Merchant 2.1 logistics fields and public.shipping_policies.
--              Preserves existing Merchant 2.0 columns (weight, shipping_label, min_handling_time, max_handling_time).

-- 1. Restore public SELECT grants on public.produtos to the 40 Merchant 2.0 public columns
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

-- 2. Drop Merchant 2.1 CHECK constraints and partial index on public.produtos
ALTER TABLE public.produtos
    DROP CONSTRAINT IF EXISTS chk_produtos_shipping_mode,
    DROP CONSTRAINT IF EXISTS chk_produtos_shipping_rate_non_negative,
    DROP CONSTRAINT IF EXISTS chk_produtos_shipping_dimensions_positive,
    DROP CONSTRAINT IF EXISTS chk_produtos_transit_time_range;

DROP INDEX IF EXISTS public.idx_produtos_shipping_policy_id;

-- 3. Drop ONLY the 8 new logistics columns from public.produtos
ALTER TABLE public.produtos
    DROP COLUMN IF EXISTS shipping_policy_id,
    DROP COLUMN IF EXISTS max_transit_time,
    DROP COLUMN IF EXISTS min_transit_time,
    DROP COLUMN IF EXISTS shipping_height,
    DROP COLUMN IF EXISTS shipping_width,
    DROP COLUMN IF EXISTS shipping_length,
    DROP COLUMN IF EXISTS shipping_rate,
    DROP COLUMN IF EXISTS shipping_mode;

-- 4. Drop public.shipping_policies trigger, table, and trigger function
DROP TRIGGER IF EXISTS trg_shipping_policies_updated_at ON public.shipping_policies;
DROP TABLE IF EXISTS public.shipping_policies;
DROP FUNCTION IF EXISTS public.set_shipping_policies_updated_at();
