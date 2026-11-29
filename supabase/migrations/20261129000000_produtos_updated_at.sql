ALTER TABLE public.produtos ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ;
UPDATE public.produtos SET updated_at = created_at WHERE updated_at IS NULL;
ALTER TABLE public.produtos ALTER COLUMN updated_at SET DEFAULT timezone('utc'::text, now());
CREATE OR REPLACE FUNCTION public.set_produtos_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.updated_at = timezone('utc'::text, now()); RETURN NEW; END; $$;
DROP TRIGGER IF EXISTS trg_produtos_updated_at ON public.produtos;
CREATE TRIGGER trg_produtos_updated_at BEFORE UPDATE ON public.produtos FOR EACH ROW EXECUTE FUNCTION public.set_produtos_updated_at();
