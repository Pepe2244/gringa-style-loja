-- Migration: 20261201000000_merchant_2_1_logistics_and_policies.sql
-- Description: Add Merchant 2.1 shipping_policies table, strict RLS, initial 6-group seed,
--              8 new logistics fields on public.produtos (reusing existing weight, shipping_label,
--              min_handling_time, max_handling_time), CHECK constraints, partial index, and
--              column-level SELECT grants.

-- 1. Create reusable public.shipping_policies table (idempotent)
CREATE TABLE IF NOT EXISTS public.shipping_policies (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL,
    shipping_label TEXT NOT NULL UNIQUE,
    shipping_mode TEXT NOT NULL DEFAULT 'manual',
    default_rate NUMERIC(10,2),
    default_min_transit_time INTEGER,
    default_max_transit_time INTEGER,
    regional_rates JSONB NOT NULL DEFAULT '[]'::jsonb,
    notes TEXT,
    active BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 2. Idempotent CHECK constraints on public.shipping_policies
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_shipping_policies_mode'
          AND conrelid = 'public.shipping_policies'::regclass
    ) THEN
        ALTER TABLE public.shipping_policies
            ADD CONSTRAINT chk_shipping_policies_mode
            CHECK (shipping_mode IN ('manual', 'fixed', 'free', 'calculated'));
    END IF;
END $$;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_shipping_policies_rate'
          AND conrelid = 'public.shipping_policies'::regclass
    ) THEN
        ALTER TABLE public.shipping_policies
            ADD CONSTRAINT chk_shipping_policies_rate
            CHECK (default_rate IS NULL OR default_rate >= 0);
    END IF;
END $$;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_shipping_policies_transit'
          AND conrelid = 'public.shipping_policies'::regclass
    ) THEN
        ALTER TABLE public.shipping_policies
            ADD CONSTRAINT chk_shipping_policies_transit
            CHECK (
                (default_min_transit_time IS NULL OR (default_min_transit_time >= 0 AND default_min_transit_time <= 365))
                AND (default_max_transit_time IS NULL OR (default_max_transit_time >= 0 AND default_max_transit_time <= 365))
                AND (default_min_transit_time IS NULL OR default_max_transit_time IS NULL OR default_min_transit_time <= default_max_transit_time)
            );
    END IF;
END $$;

-- 3. updated_at trigger on public.shipping_policies
CREATE OR REPLACE FUNCTION public.set_shipping_policies_updated_at() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_shipping_policies_updated_at ON public.shipping_policies;
CREATE TRIGGER trg_shipping_policies_updated_at
    BEFORE UPDATE ON public.shipping_policies
    FOR EACH ROW
    EXECUTE FUNCTION public.set_shipping_policies_updated_at();

-- 4. Strict RLS on public.shipping_policies (admin/service_role only)
ALTER TABLE public.shipping_policies ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.shipping_policies FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.shipping_policies TO service_role;
REVOKE ALL ON FUNCTION public.set_shipping_policies_updated_at() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_shipping_policies_updated_at() TO service_role;

-- 5. Idempotent seed for the 6 shipping policy groups
WITH base_regions AS (
    SELECT '[
        {"region": "SP", "rate": null, "min_transit_time": null, "max_transit_time": null, "notes": "A cotar"},
        {"region": "Sudeste", "rate": null, "min_transit_time": null, "max_transit_time": null, "notes": "A cotar"},
        {"region": "Sul", "rate": null, "min_transit_time": null, "max_transit_time": null, "notes": "A cotar"},
        {"region": "Centro-Oeste", "rate": null, "min_transit_time": null, "max_transit_time": null, "notes": "A cotar"},
        {"region": "Nordeste", "rate": null, "min_transit_time": null, "max_transit_time": null, "notes": "A cotar"},
        {"region": "Norte", "rate": null, "min_transit_time": null, "max_transit_time": null, "notes": "A cotar"}
    ]'::jsonb AS regional_rates
),
seed_groups(name, shipping_label, notes) AS (
    VALUES
        ('Máscaras de Solda', 'mascaras', 'Política base para máscaras de solda — tarifas e prazos a cotar por região'),
        ('Vestuário', 'vestuario', 'Política base para vestuário — tarifas e prazos a cotar por região'),
        ('Acessórios', 'acessorios', 'Política base para acessórios — tarifas e prazos a cotar por região'),
        ('Equipamentos TIG', 'equipamentos_tig', 'Política base para equipamentos TIG — tarifas e prazos a cotar por região'),
        ('Lentes', 'lentes', 'Política base para lentes — tarifas e prazos a cotar por região'),
        ('Calçados', 'calcados', 'Política base para calçados — tarifas e prazos a cotar por região')
)
INSERT INTO public.shipping_policies (
    name,
    shipping_label,
    shipping_mode,
    default_rate,
    default_min_transit_time,
    default_max_transit_time,
    regional_rates,
    notes,
    active
)
SELECT
    sg.name,
    sg.shipping_label,
    'manual',
    NULL::numeric(10,2),
    NULL::integer,
    NULL::integer,
    br.regional_rates,
    sg.notes,
    true
FROM seed_groups sg
CROSS JOIN base_regions br
ON CONFLICT (shipping_label) DO NOTHING;

-- 6. Add ONLY the 8 new logistics columns to public.produtos
--    (Reuses existing weight, shipping_label, min_handling_time, max_handling_time)
ALTER TABLE public.produtos
    ADD COLUMN IF NOT EXISTS shipping_mode TEXT DEFAULT 'manual',
    ADD COLUMN IF NOT EXISTS shipping_rate NUMERIC(10,2),
    ADD COLUMN IF NOT EXISTS shipping_length NUMERIC(10,2),
    ADD COLUMN IF NOT EXISTS shipping_width NUMERIC(10,2),
    ADD COLUMN IF NOT EXISTS shipping_height NUMERIC(10,2),
    ADD COLUMN IF NOT EXISTS min_transit_time INTEGER,
    ADD COLUMN IF NOT EXISTS max_transit_time INTEGER,
    ADD COLUMN IF NOT EXISTS shipping_policy_id UUID REFERENCES public.shipping_policies(id) ON DELETE SET NULL;

-- 7. Idempotent CHECK constraints on public.produtos
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_produtos_shipping_mode'
          AND conrelid = 'public.produtos'::regclass
    ) THEN
        ALTER TABLE public.produtos
            ADD CONSTRAINT chk_produtos_shipping_mode
            CHECK (shipping_mode IS NULL OR shipping_mode IN ('manual', 'fixed', 'free', 'calculated'));
    END IF;
END $$;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_produtos_shipping_rate_non_negative'
          AND conrelid = 'public.produtos'::regclass
    ) THEN
        ALTER TABLE public.produtos
            ADD CONSTRAINT chk_produtos_shipping_rate_non_negative
            CHECK (shipping_rate IS NULL OR shipping_rate >= 0);
    END IF;
END $$;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_produtos_shipping_dimensions_positive'
          AND conrelid = 'public.produtos'::regclass
    ) THEN
        ALTER TABLE public.produtos
            ADD CONSTRAINT chk_produtos_shipping_dimensions_positive
            CHECK (
                (shipping_length IS NULL OR shipping_length > 0)
                AND (shipping_width IS NULL OR shipping_width > 0)
                AND (shipping_height IS NULL OR shipping_height > 0)
            );
    END IF;
END $$;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_produtos_transit_time_range'
          AND conrelid = 'public.produtos'::regclass
    ) THEN
        ALTER TABLE public.produtos
            ADD CONSTRAINT chk_produtos_transit_time_range
            CHECK (
                (min_transit_time IS NULL OR (min_transit_time >= 0 AND min_transit_time <= 365))
                AND (max_transit_time IS NULL OR (max_transit_time >= 0 AND max_transit_time <= 365))
                AND (min_transit_time IS NULL OR max_transit_time IS NULL OR min_transit_time <= max_transit_time)
            );
    END IF;
END $$;

-- 8. Partial index for policy joins
CREATE INDEX IF NOT EXISTS idx_produtos_shipping_policy_id
    ON public.produtos (shipping_policy_id)
    WHERE shipping_policy_id IS NOT NULL;

-- 9. Column documentation
COMMENT ON TABLE public.shipping_policies IS '[Merchant 2.1] Reusable regional shipping policies keyed by shipping_label';
COMMENT ON COLUMN public.shipping_policies.regional_rates IS '[Merchant 2.1] JSONB array of { region, rate, min_transit_time, max_transit_time, notes }';

COMMENT ON COLUMN public.produtos.shipping_mode IS '[Merchant Logistics] Shipping calculation mode: manual, fixed, free, or calculated';
COMMENT ON COLUMN public.produtos.shipping_rate IS '[Merchant Logistics] Product-level flat shipping rate in BRL (non-negative)';
COMMENT ON COLUMN public.produtos.shipping_length IS '[Merchant Logistics] Package length in centimeters (positive)';
COMMENT ON COLUMN public.produtos.shipping_width IS '[Merchant Logistics] Package width in centimeters (positive)';
COMMENT ON COLUMN public.produtos.shipping_height IS '[Merchant Logistics] Package height in centimeters (positive)';
COMMENT ON COLUMN public.produtos.min_transit_time IS '[Merchant Logistics] Minimum carrier transit time in days (0-365)';
COMMENT ON COLUMN public.produtos.max_transit_time IS '[Merchant Logistics] Maximum carrier transit time in days (0-365)';
COMMENT ON COLUMN public.produtos.shipping_policy_id IS '[Merchant Logistics] Optional FK to reusable public.shipping_policies (internal service_role only)';

-- 10. Restrict public SELECT permissions on public.produtos to PUBLIC_PRODUCT_COLUMNS
--     Internal Merchant fields (merchant_title, merchant_description, merchant_enabled,
--     shipping_label, shipping_policy_id, custom_label_0..4) remain accessible only to service_role.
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
    weight,
    shipping_mode,
    shipping_rate,
    shipping_length,
    shipping_width,
    shipping_height,
    min_transit_time,
    max_transit_time
) ON public.produtos TO anon, authenticated;
GRANT ALL ON public.produtos TO service_role;
