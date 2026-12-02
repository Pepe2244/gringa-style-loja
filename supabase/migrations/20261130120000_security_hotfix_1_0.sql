-- Migration: 20261130120000_security_hotfix_1_0.sql
-- Description: Gringa Style Security Hotfix 1.0
--              - Removes legacy external HTTP push trigger (trigger_push_on_insert)
--              - Drops broken/ambiguous legacy RPCs (inserir_review, reservar_numeros_rifa(bigint,...))
--              - Hardens ALTER DEFAULT PRIVILEGES in schema public (least privilege)
--              - Enforces least-privilege table, column, and sequence grants across all 17 public tables
--              - Separates public site config via security_invoker view public.configuracoes_site_publica
--              - Removes permissive/duplicate RLS policies and enforces strict service_role vs public policies
--              - Removes participantes_rifa from supabase_realtime publication
--              - Hardens all 8 SECURITY DEFINER RPCs with backend-only authorization guards, safe search_path,
--                parameter validation, schema-drift resilience, and strict service_role-only EXECUTE ACLs.
--              - Preserves 100% of existing data across all 17 tables (zero DML/DELETE/TRUNCATE/UPDATE on user data,
--                including historical notificacoes_push_queue and push_subscriptions records).
-- Target: Applied BEFORE Merchant 2.1 (20261201000000) and Merchant 3.0 Alpha.3 (20261205000000).

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- ==============================================================================
-- 1. REMOCAO DO TRIGGER LEGADO COM CREDENCIAL EXTERNA (AGENTE 5)
-- ==============================================================================
DROP TRIGGER IF EXISTS trigger_push_on_insert ON public.notificacoes_push_queue;

-- ==============================================================================
-- 2. REMOCAO DE FUNCOES LEGADAS QUEBRADAS / AMBIGUAS / INSEGURAS (AGENTE 2 & 5)
-- ==============================================================================
-- Referencia tabela inexistente (reviews_produtos), sem search_path e exposta a PUBLIC/anon/authenticated
DROP FUNCTION IF EXISTS public.inserir_review(integer, text, integer, text);

-- Sobrecarga legada sem SECURITY DEFINER, sem search_path, sem validacoes e causa ambiguidade PGRST203
DROP FUNCTION IF EXISTS public.reservar_numeros_rifa(bigint, integer[], text, text);

-- ==============================================================================
-- 3. HARDENING DE DEFAULT PRIVILEGES NO SCHEMA PUBLIC (AGENTE 1)
-- ==============================================================================
-- Garante que novos objetos criados futuramente (ex: Merchant 2.1 / 3.0) nao herdem
-- privilegios indevidos para PUBLIC, anon ou authenticated.
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM PUBLIC, anon, authenticated;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO postgres, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO postgres, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON FUNCTIONS TO postgres, service_role;

-- PostgreSQL concede EXECUTE para PUBLIC em funcoes criadas em qualquer schema quando nao ha
-- revogacao global (sem IN SCHEMA). Os demais schemas gerenciados (auth, realtime, extensions,
-- supabase_functions, graphql, graphql_public) pertencem a supabase_admin / supabase_auth_admin
-- e storage possui default ACL explicito proprio para postgres. Qualquer funcao futura criada
-- manualmente por postgres fora de public que exija acesso publico devera receber GRANT explicito.
ALTER DEFAULT PRIVILEGES FOR ROLE postgres REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

-- Observacao: supabase_admin eh um papel gerenciado pela plataforma Supabase; seus
-- default privileges nao sao alterados aqui por ausencia de privilegio/suporte no
-- contexto gerenciado. Em contrapartida, toda migracao subsequente (ex: Merchant 2.1
-- e Merchant 3.0 Alpha.3) aplica REVOKE/GRANT explicito em todos os objetos criados.

-- ==============================================================================
-- 4. RLS E PRIVILEGIOS DE MENOR PRIVILEGIO NAS 17 TABELAS (AGENTE 1, 3, 4, 5)
-- ==============================================================================
DO $$
DECLARE
    tbl text;
    all_tables text[] := ARRAY[
        'analytics_daily_metrics',
        'analytics_events',
        'analytics_sessions',
        'b2b_assets',
        'campanhas',
        'categorias',
        'configuracoes',
        'configuracoes_site',
        'cupons',
        'galeria_b2b',
        'notificacoes_push_queue',
        'participantes_rifa',
        'pedidos',
        'premios',
        'produtos',
        'push_subscriptions',
        'rifas'
    ];
    public_full_read_tables text[] := ARRAY[
        'b2b_assets',
        'campanhas',
        'categorias',
        'rifas'
    ];
    col text;
    all_cols_sql text;
    produto_public_whitelist text[] := ARRAY[
        'id', 'created_at', 'updated_at', 'nome', 'slug', 'descricao',
        'preco', 'preco_promocional', 'preco_pix', 'inicio_promocao', 'fim_promocao',
        'categoria_id', 'tags', 'em_estoque', 'imagens', 'media_urls', 'video',
        'variants', 'produtos_relacionados_ids',
        'brand', 'gtin', 'mpn', 'identifier_exists', 'condition', 'manufacturer',
        'google_product_category', 'product_type', 'merchant_image_url',
        'availability', 'availability_date', 'min_handling_time', 'max_handling_time',
        'color', 'size', 'gender', 'age_group', 'material', 'pattern', 'item_group_id', 'weight',
        'shipping_mode', 'shipping_rate', 'shipping_length', 'shipping_width',
        'shipping_height', 'min_transit_time', 'max_transit_time'
    ];
    produto_cols_sql text;
    premio_public_whitelist text[] := ARRAY[
        'id', 'rifa_id', 'ordem', 'descricao', 'imagem_url'
    ];
    premio_cols_sql text;
    config_site_public_whitelist text[] := ARRAY[
        'id', 'campanha_ativa_id', 'notificacoes_push_ativas', 'frete_ativo', 'updated_at'
    ];
    config_site_cols_sql text;
BEGIN
    -- 4.1 Habilitar RLS, revogar privilegios de tabela e de coluna de PUBLIC/anon/authenticated e conceder ALL a service_role
    FOREACH tbl IN ARRAY all_tables LOOP
        IF to_regclass(format('public.%I', tbl)) IS NOT NULL THEN
            EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
            EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE public.%I FROM PUBLIC, anon, authenticated', tbl);
            SELECT string_agg(quote_ident(column_name), ', ' ORDER BY ordinal_position)
            INTO all_cols_sql
            FROM information_schema.columns
            WHERE table_schema = 'public'
              AND table_name = tbl;
            IF all_cols_sql IS NOT NULL THEN
                EXECUTE format('REVOKE ALL (%s) ON TABLE public.%I FROM PUBLIC, anon, authenticated', all_cols_sql, tbl);
            END IF;
            EXECUTE format('GRANT ALL PRIVILEGES ON TABLE public.%I TO service_role', tbl);
        END IF;
    END LOOP;

    -- 4.2 Leitura publica integral apenas para tabelas de catalogo publico
    FOREACH tbl IN ARRAY public_full_read_tables LOOP
        IF to_regclass(format('public.%I', tbl)) IS NOT NULL THEN
            EXECUTE format('GRANT SELECT ON TABLE public.%I TO anon, authenticated', tbl);
        END IF;
    END LOOP;

    -- 4.3 Leitura publica restrita por linha em public.configuracoes (somente dias_novo via RLS)
    IF to_regclass('public.configuracoes') IS NOT NULL THEN
        GRANT SELECT ON TABLE public.configuracoes TO anon, authenticated;
    END IF;

    -- 4.4 Leitura publica restrita por coluna em public.premios (oculta PII de vencedores)
    IF to_regclass('public.premios') IS NOT NULL THEN
        SELECT string_agg(quote_ident(column_name), ', ' ORDER BY ordinal_position)
        INTO premio_cols_sql
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'premios'
          AND column_name = ANY(premio_public_whitelist);

        IF premio_cols_sql IS NOT NULL THEN
            EXECUTE format('GRANT SELECT (%s) ON TABLE public.premios TO anon, authenticated', premio_cols_sql);
        END IF;
    END IF;

    -- 4.5 Leitura publica restrita por coluna em public.produtos (oculta campos internos Merchant/legados)
    IF to_regclass('public.produtos') IS NOT NULL THEN
        SELECT string_agg(quote_ident(column_name), ', ' ORDER BY ordinal_position)
        INTO produto_cols_sql
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'produtos'
          AND column_name = ANY(produto_public_whitelist);

        IF produto_cols_sql IS NOT NULL THEN
            EXECUTE format('GRANT SELECT (%s) ON TABLE public.produtos TO anon, authenticated', produto_cols_sql);
        END IF;
    END IF;

    -- 4.6 Leitura publica restrita por coluna em public.configuracoes_site
    -- Protege superfrete_token, correios_usuario, correios_senha e cep_origem (exclusivos de service_role)
    IF to_regclass('public.configuracoes_site') IS NOT NULL THEN
        SELECT string_agg(quote_ident(column_name), ', ' ORDER BY ordinal_position)
        INTO config_site_cols_sql
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'configuracoes_site'
          AND column_name = ANY(config_site_public_whitelist);

        IF config_site_cols_sql IS NOT NULL THEN
            EXECUTE format('GRANT SELECT (%s) ON TABLE public.configuracoes_site TO anon, authenticated', config_site_cols_sql);
            EXECUTE format(
                'CREATE OR REPLACE VIEW public.configuracoes_site_publica WITH (security_invoker = true) AS SELECT %s FROM public.configuracoes_site',
                config_site_cols_sql
            );
            REVOKE ALL ON public.configuracoes_site_publica FROM PUBLIC, anon, authenticated;
            GRANT SELECT ON public.configuracoes_site_publica TO anon, authenticated, service_role;
        END IF;
    END IF;
END
$$;

-- Comentarios de governanca nas colunas sensiveis de public.configuracoes_site
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'configuracoes_site' AND column_name = 'superfrete_token'
    ) THEN
        COMMENT ON COLUMN public.configuracoes_site.superfrete_token IS
            '[SECURITY HOTFIX 1.0] Credencial privada/legada restrita a service_role. Preferir process.env.SUPERFRETE_TOKEN.';
    END IF;
    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'configuracoes_site' AND column_name = 'correios_usuario'
    ) THEN
        COMMENT ON COLUMN public.configuracoes_site.correios_usuario IS
            '[SECURITY HOTFIX 1.0] Credencial privada/legada restrita a service_role. Preferir secrets de servidor.';
    END IF;
    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'configuracoes_site' AND column_name = 'correios_senha'
    ) THEN
        COMMENT ON COLUMN public.configuracoes_site.correios_senha IS
            '[SECURITY HOTFIX 1.0] Credencial privada/legada restrita a service_role. Preferir secrets de servidor.';
    END IF;
END
$$;

-- ==============================================================================
-- 5. LIMPEZA DE POLITICAS RLS PERMISSIVAS / LEGADAS / DUPLICADAS (AGENTE 1, 4, 5)
-- ==============================================================================
-- Remove todas as policies antigas que permitiam escrita por usuarios autenticados comuns
-- ou leitura irrestrita em tabelas sensiveis.
DROP POLICY IF EXISTS "Autenticados gerenciam campanhas" ON public.campanhas;
DROP POLICY IF EXISTS "Leitura pública de campanhas" ON public.campanhas;
DROP POLICY IF EXISTS "public_read_campanhas" ON public.campanhas;

DROP POLICY IF EXISTS "Autenticados gerenciam categorias" ON public.categorias;
DROP POLICY IF EXISTS "Leitura pública de categorias" ON public.categorias;
DROP POLICY IF EXISTS "public_read_categorias" ON public.categorias;

DROP POLICY IF EXISTS "Autenticados gerenciam configuracoes" ON public.configuracoes_site;
DROP POLICY IF EXISTS "Leitura pública configuracoes" ON public.configuracoes_site;
DROP POLICY IF EXISTS "public_read_configuracoes_site" ON public.configuracoes_site;

DROP POLICY IF EXISTS "Autenticados gerenciam produtos" ON public.produtos;
DROP POLICY IF EXISTS "Leitura pública de produtos" ON public.produtos;
DROP POLICY IF EXISTS "public_read_produtos" ON public.produtos;

DROP POLICY IF EXISTS "Enable all access for authenticated users" ON public.b2b_assets;
DROP POLICY IF EXISTS "Enable read access for all users" ON public.b2b_assets;
DROP POLICY IF EXISTS "public_read_b2b_assets" ON public.b2b_assets;

DROP POLICY IF EXISTS "Enable all access for authenticated users" ON public.galeria_b2b;
DROP POLICY IF EXISTS "Enable read access for all users" ON public.galeria_b2b;

DROP POLICY IF EXISTS "Permitir inserção de notificações para autenticados" ON public.notificacoes_push_queue;
DROP POLICY IF EXISTS "Permitir leitura pública de notificações" ON public.notificacoes_push_queue;

DROP POLICY IF EXISTS "Permitir inscrição pública" ON public.push_subscriptions;
DROP POLICY IF EXISTS "Permitir que usuários vejam suas inscrições" ON public.push_subscriptions;

DROP POLICY IF EXISTS "Permitir leitura pública de configurações" ON public.configuracoes;
DROP POLICY IF EXISTS "public_read_configuracoes_dias_novo" ON public.configuracoes;
DROP POLICY IF EXISTS "restrict_configuracoes_dias_novo" ON public.configuracoes;

DROP POLICY IF EXISTS "public_read_premios" ON public.premios;
DROP POLICY IF EXISTS "public_read_rifas" ON public.rifas;

-- Recria exclusivamente as policies minimas necessarias de leitura publica
CREATE POLICY public_read_b2b_assets
    ON public.b2b_assets FOR SELECT TO anon, authenticated USING (true);

CREATE POLICY public_read_campanhas
    ON public.campanhas FOR SELECT TO anon, authenticated USING (true);

CREATE POLICY public_read_categorias
    ON public.categorias FOR SELECT TO anon, authenticated USING (true);

CREATE POLICY public_read_configuracoes_site
    ON public.configuracoes_site FOR SELECT TO anon, authenticated USING (true);

CREATE POLICY public_read_premios
    ON public.premios FOR SELECT TO anon, authenticated USING (true);

CREATE POLICY public_read_produtos
    ON public.produtos FOR SELECT TO anon, authenticated USING (true);

CREATE POLICY public_read_rifas
    ON public.rifas FOR SELECT TO anon, authenticated USING (true);

CREATE POLICY public_read_configuracoes_dias_novo
    ON public.configuracoes FOR SELECT TO anon, authenticated USING (chave = 'dias_novo');

CREATE POLICY restrict_configuracoes_dias_novo
    ON public.configuracoes AS RESTRICTIVE FOR SELECT TO anon, authenticated USING (chave = 'dias_novo');

-- ==============================================================================
-- 6. PRIVILEGIOS DE SEQUENCIAS (AGENTE 1)
-- ==============================================================================
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, anon, authenticated;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO service_role;

-- ==============================================================================
-- 7. PUBLICACAO SUPABASE REALTIME (REMOVER TABELA PRIVADA PARTICIPANTES_RIFA)
-- ==============================================================================
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
        IF EXISTS (
            SELECT 1 FROM pg_publication_tables
            WHERE pubname = 'supabase_realtime'
              AND schemaname = 'public'
              AND tablename = 'participantes_rifa'
        ) THEN
            ALTER PUBLICATION supabase_realtime DROP TABLE public.participantes_rifa;
        END IF;
    END IF;
END
$$;

-- ==============================================================================
-- 7.1 COMPATIBILIDADE DE STATUS 'pausada' NA CONSTRAINT DE public.rifas
-- ==============================================================================
DO $$
DECLARE
    v_chk_name text;
BEGIN
    IF to_regclass('public.rifas') IS NOT NULL THEN
        FOR v_chk_name IN
            SELECT con.conname
            FROM pg_constraint AS con
            WHERE con.conrelid = 'public.rifas'::regclass
              AND con.contype = 'c'
              AND pg_get_constraintdef(con.oid) ~* '\ystatus\y'
        LOOP
            EXECUTE format('ALTER TABLE public.rifas DROP CONSTRAINT IF EXISTS %I', v_chk_name);
        END LOOP;

        ALTER TABLE public.rifas DROP CONSTRAINT IF EXISTS rifas_status_check;
        ALTER TABLE public.rifas
            ADD CONSTRAINT rifas_status_check
            CHECK (status = ANY (ARRAY['ativa'::text, 'pausada'::text, 'finalizada'::text, 'cancelada'::text]));
    END IF;
END
$$;

-- ==============================================================================
-- 8. HARDENING DAS 9 FUNCOES ATIVAS (AGENTE 2 & 5)
-- ==============================================================================
-- Padrao de guarda interna para todas as funcoes SECURITY DEFINER:
-- mesmo se uma role nao privilegiada obtivesse EXECUTE, a funcao bloqueia via JWT claim / role GUC.

-- 8.1 admin_delete_raffle(integer)
CREATE OR REPLACE FUNCTION public.admin_delete_raffle(p_rifa_id integer) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_raw_claims text;
    v_jwt_role text;
    v_pg_role text;
BEGIN
    v_raw_claims := NULLIF(current_setting('request.jwt.claims', true), '');
    v_jwt_role := COALESCE(
        NULLIF(current_setting('request.jwt.claim.role', true), ''),
        CASE
            WHEN v_raw_claims IS NOT NULL AND left(btrim(v_raw_claims), 1) = '{'
            THEN v_raw_claims::jsonb ->> 'role'
            ELSE NULL
        END
    );
    v_pg_role := NULLIF(current_setting('role', true), '');
    IF (v_jwt_role IS NOT NULL AND v_jwt_role <> 'service_role')
       OR (v_pg_role IS NOT NULL AND v_pg_role NOT IN ('none', 'service_role', 'postgres', 'supabase_admin')) THEN
        RAISE EXCEPTION 'Acesso negado: execução restrita ao backend autorizado.' USING ERRCODE = '42501';
    END IF;

    IF p_rifa_id IS NULL OR p_rifa_id <= 0 THEN
        RAISE EXCEPTION 'Identificador da rifa inválido.';
    END IF;

    PERFORM 1 FROM public.rifas WHERE id = p_rifa_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Rifa não encontrada.';
    END IF;
    DELETE FROM public.participantes_rifa WHERE rifa_id = p_rifa_id;
    DELETE FROM public.premios WHERE rifa_id = p_rifa_id;
    DELETE FROM public.rifas WHERE id = p_rifa_id;
END;
$$;

-- 8.2 admin_draw_raffle_winner(integer, integer)
CREATE OR REPLACE FUNCTION public.admin_draw_raffle_winner(p_rifa_id integer, p_premio_id integer) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_raw_claims text;
    v_jwt_role text;
    v_pg_role text;
    v_status text;
    v_ticket_count bigint;
    v_random_limit bigint;
    v_random_value bigint;
    v_offset bigint;
    v_winner record;
    v_remaining_prizes integer;
    v_raffle_finalized boolean;
BEGIN
    v_raw_claims := NULLIF(current_setting('request.jwt.claims', true), '');
    v_jwt_role := COALESCE(
        NULLIF(current_setting('request.jwt.claim.role', true), ''),
        CASE
            WHEN v_raw_claims IS NOT NULL AND left(btrim(v_raw_claims), 1) = '{'
            THEN v_raw_claims::jsonb ->> 'role'
            ELSE NULL
        END
    );
    v_pg_role := NULLIF(current_setting('role', true), '');
    IF (v_jwt_role IS NOT NULL AND v_jwt_role <> 'service_role')
       OR (v_pg_role IS NOT NULL AND v_pg_role NOT IN ('none', 'service_role', 'postgres', 'supabase_admin')) THEN
        RAISE EXCEPTION 'Acesso negado: execução restrita ao backend autorizado.' USING ERRCODE = '42501';
    END IF;

    IF p_rifa_id IS NULL OR p_rifa_id <= 0 OR p_premio_id IS NULL OR p_premio_id <= 0 THEN
        RAISE EXCEPTION 'Identificador da rifa ou do prêmio inválido.';
    END IF;

    SELECT status INTO v_status
    FROM public.rifas
    WHERE id = p_rifa_id
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Rifa não encontrada.';
    END IF;
    IF v_status = 'cancelada' THEN
        RAISE EXCEPTION 'A rifa está cancelada.';
    END IF;
    IF v_status = 'finalizada' THEN
        RAISE EXCEPTION 'Esta rifa já foi finalizada.';
    END IF;

    PERFORM 1 FROM public.premios WHERE rifa_id = p_rifa_id FOR UPDATE;
    IF NOT EXISTS (SELECT 1 FROM public.premios WHERE id = p_premio_id AND rifa_id = p_rifa_id) THEN
        RAISE EXCEPTION 'Prêmio não encontrado nesta rifa.';
    END IF;
    IF EXISTS (
        SELECT 1 FROM public.premios
        WHERE id = p_premio_id AND (vencedor_nome IS NOT NULL OR vencedor_numero IS NOT NULL)
    ) THEN
        RAISE EXCEPTION 'Este prêmio já possui um vencedor.';
    END IF;

    SELECT count(*)
    INTO v_ticket_count
    FROM public.participantes_rifa AS participant
    CROSS JOIN LATERAL unnest(COALESCE(participant.numeros_escolhidos, '{}')) AS ticket_number
    WHERE participant.rifa_id = p_rifa_id
      AND participant.status_pagamento = 'pago'
      AND ticket_number NOT IN (
          SELECT vencedor_numero
          FROM public.premios
          WHERE rifa_id = p_rifa_id AND vencedor_numero IS NOT NULL
      );
    IF v_ticket_count = 0 THEN
        RAISE EXCEPTION 'Nenhum número pago disponível para este sorteio (todos já foram contemplados ou não há números pagos).';
    END IF;
    IF v_ticket_count > 4294967296 THEN
        RAISE EXCEPTION 'A quantidade de números pagos excede o limite do sorteio.';
    END IF;

    v_random_limit := (4294967296 / v_ticket_count) * v_ticket_count;
    LOOP
        v_random_value := ('x' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8))::bit(32)::bigint;
        EXIT WHEN v_random_value < v_random_limit;
    END LOOP;
    v_offset := v_random_value % v_ticket_count;

    SELECT participant.id, participant.nome, participant.telefone, ticket_number AS number
    INTO v_winner
    FROM public.participantes_rifa AS participant
    CROSS JOIN LATERAL unnest(COALESCE(participant.numeros_escolhidos, '{}')) AS ticket_number
    WHERE participant.rifa_id = p_rifa_id
      AND participant.status_pagamento = 'pago'
      AND ticket_number NOT IN (
          SELECT vencedor_numero
          FROM public.premios
          WHERE rifa_id = p_rifa_id AND vencedor_numero IS NOT NULL
      )
    ORDER BY participant.id, ticket_number
    OFFSET v_offset
    LIMIT 1;

    UPDATE public.premios
    SET vencedor_nome = v_winner.nome,
        vencedor_numero = v_winner.number,
        vencedor_telefone = v_winner.telefone
    WHERE id = p_premio_id AND rifa_id = p_rifa_id;

    SELECT count(*)
    INTO v_remaining_prizes
    FROM public.premios
    WHERE rifa_id = p_rifa_id
      AND vencedor_nome IS NULL
      AND vencedor_numero IS NULL;

    v_raffle_finalized := (v_remaining_prizes = 0);

    UPDATE public.rifas
    SET status = CASE WHEN v_raffle_finalized THEN 'finalizada' ELSE status END,
        numero_vencedor = COALESCE(
            (SELECT vencedor_numero FROM public.premios WHERE rifa_id = p_rifa_id AND ordem = 1),
            numero_vencedor,
            v_winner.number
        ),
        data_sorteio = CASE WHEN v_raffle_finalized THEN now() ELSE data_sorteio END
    WHERE id = p_rifa_id;

    RETURN jsonb_build_object(
        'participant_id', v_winner.id,
        'name', v_winner.nome,
        'phone', v_winner.telefone,
        'number', v_winner.number,
        'remaining_prizes', v_remaining_prizes,
        'raffle_finalized', v_raffle_finalized
    );
END;
$$;

-- 8.3 admin_save_raffle_with_prizes(jsonb, jsonb) (com resiliencia a schema drift em rifas)
CREATE OR REPLACE FUNCTION public.admin_save_raffle_with_prizes(p_raffle jsonb, p_prizes jsonb) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_raw_claims text;
    v_jwt_role text;
    v_pg_role text;
    v_id integer;
    v_requested_id integer;
    v_prize jsonb;
    v_prize_id integer;
    v_order integer;
    v_rows integer;
    v_prize_ids integer[];
    v_has_discount_cols boolean;
    v_discount_qty integer;
    v_discount_price numeric;
    v_sold integer[];
    v_reserved integer[];
BEGIN
    v_raw_claims := NULLIF(current_setting('request.jwt.claims', true), '');
    v_jwt_role := COALESCE(
        NULLIF(current_setting('request.jwt.claim.role', true), ''),
        CASE
            WHEN v_raw_claims IS NOT NULL AND left(btrim(v_raw_claims), 1) = '{'
            THEN v_raw_claims::jsonb ->> 'role'
            ELSE NULL
        END
    );
    v_pg_role := NULLIF(current_setting('role', true), '');
    IF (v_jwt_role IS NOT NULL AND v_jwt_role <> 'service_role')
       OR (v_pg_role IS NOT NULL AND v_pg_role NOT IN ('none', 'service_role', 'postgres', 'supabase_admin')) THEN
        RAISE EXCEPTION 'Acesso negado: execução restrita ao backend autorizado.' USING ERRCODE = '42501';
    END IF;

    IF jsonb_typeof(p_raffle) <> 'object' OR jsonb_typeof(p_prizes) <> 'array' THEN
        RAISE EXCEPTION 'Dados da rifa ou dos prêmios inválidos.';
    END IF;
    IF jsonb_array_length(p_prizes) > 20 THEN
        RAISE EXCEPTION 'Uma rifa pode ter no máximo 20 prêmios.';
    END IF;
    IF NULLIF(btrim(p_raffle->>'nome_premio'), '') IS NULL
       OR length(p_raffle->>'nome_premio') > 200
       OR NULLIF(btrim(p_raffle->>'descricao'), '') IS NULL
       OR length(p_raffle->>'descricao') > 5000
       OR (p_raffle->>'preco_numero')::numeric IS NULL
       OR (p_raffle->>'preco_numero')::numeric <= 0
       OR (p_raffle->>'total_numeros')::integer IS NULL
       OR (p_raffle->>'total_numeros')::integer < 1
       OR (p_raffle->>'total_numeros')::integer > 1000000
       OR COALESCE(p_raffle->>'status', 'ativa') NOT IN ('ativa', 'pausada', 'finalizada', 'cancelada') THEN
        RAISE EXCEPTION 'Preço, quantidade de números, nome, descrição ou status da rifa inválido.';
    END IF;

    v_requested_id := NULLIF(p_raffle->>'id', '')::integer;
    IF v_requested_id IS NOT NULL AND v_requested_id <= 0 THEN
        RAISE EXCEPTION 'Identificador da rifa inválido.';
    END IF;

    v_discount_qty := NULLIF(p_raffle->>'preco_numero_desconto_quantidade', '')::integer;
    v_discount_price := NULLIF(p_raffle->>'preco_numero_desconto', '')::numeric;

    SELECT (
        EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'rifas' AND column_name = 'preco_numero_desconto_quantidade'
        )
        AND EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'rifas' AND column_name = 'preco_numero_desconto'
        )
    ) INTO v_has_discount_cols;

    IF v_requested_id IS NULL THEN
        IF v_has_discount_cols THEN
            EXECUTE
                'INSERT INTO public.rifas (
                    nome_premio, descricao, preco_numero,
                    preco_numero_desconto_quantidade, preco_numero_desconto,
                    total_numeros, imagem_premio_url, status
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id'
            INTO v_id
            USING
                btrim(p_raffle->>'nome_premio'),
                btrim(p_raffle->>'descricao'),
                (p_raffle->>'preco_numero')::numeric,
                v_discount_qty,
                v_discount_price,
                (p_raffle->>'total_numeros')::integer,
                p_raffle->>'imagem_premio_url',
                COALESCE(p_raffle->>'status', 'ativa');
        ELSE
            INSERT INTO public.rifas (
                nome_premio, descricao, preco_numero,
                total_numeros, imagem_premio_url, status
            )
            VALUES (
                btrim(p_raffle->>'nome_premio'),
                btrim(p_raffle->>'descricao'),
                (p_raffle->>'preco_numero')::numeric,
                (p_raffle->>'total_numeros')::integer,
                p_raffle->>'imagem_premio_url',
                COALESCE(p_raffle->>'status', 'ativa')
            )
            RETURNING id INTO v_id;
        END IF;
    ELSE
        SELECT id, COALESCE(numeros_vendidos, '{}'), COALESCE(numeros_reservados, '{}')
        INTO v_id, v_sold, v_reserved
        FROM public.rifas
        WHERE id = v_requested_id
        FOR UPDATE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'Rifa não encontrada.';
        END IF;

        IF EXISTS (
            SELECT 1
            FROM unnest(v_sold || v_reserved) AS occupied_num
            WHERE occupied_num >= (p_raffle->>'total_numeros')::integer
        ) THEN
            RAISE EXCEPTION 'Não é possível reduzir o total de números abaixo dos números já vendidos ou reservados.';
        END IF;

        IF v_has_discount_cols THEN
            EXECUTE
                'UPDATE public.rifas
                 SET nome_premio = $1,
                     descricao = $2,
                     preco_numero = $3,
                     preco_numero_desconto_quantidade = $4,
                     preco_numero_desconto = $5,
                     total_numeros = $6,
                     imagem_premio_url = $7,
                     status = $8
                 WHERE id = $9'
            USING
                btrim(p_raffle->>'nome_premio'),
                btrim(p_raffle->>'descricao'),
                (p_raffle->>'preco_numero')::numeric,
                v_discount_qty,
                v_discount_price,
                (p_raffle->>'total_numeros')::integer,
                p_raffle->>'imagem_premio_url',
                COALESCE(p_raffle->>'status', 'ativa'),
                v_id;
        ELSE
            UPDATE public.rifas
            SET nome_premio = btrim(p_raffle->>'nome_premio'),
                descricao = btrim(p_raffle->>'descricao'),
                preco_numero = (p_raffle->>'preco_numero')::numeric,
                total_numeros = (p_raffle->>'total_numeros')::integer,
                imagem_premio_url = p_raffle->>'imagem_premio_url',
                status = COALESCE(p_raffle->>'status', 'ativa')
            WHERE id = v_id;
        END IF;
    END IF;

    PERFORM 1 FROM public.premios WHERE rifa_id = v_id FOR UPDATE;

    SELECT COALESCE(array_agg((prize->>'id')::integer), '{}')
    INTO v_prize_ids
    FROM jsonb_array_elements(p_prizes) AS prize
    WHERE NULLIF(prize->>'id', '') IS NOT NULL;

    IF cardinality(v_prize_ids) <> cardinality(ARRAY(SELECT DISTINCT unnest(v_prize_ids))) THEN
        RAISE EXCEPTION 'Há prêmios duplicados na solicitação.';
    END IF;
    IF EXISTS (
        SELECT 1
        FROM unnest(v_prize_ids) AS incoming_id
        WHERE NOT EXISTS (
            SELECT 1 FROM public.premios
            WHERE id = incoming_id AND rifa_id = v_id
        )
    ) THEN
        RAISE EXCEPTION 'Um prêmio informado não pertence a esta rifa.';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.premios
        WHERE rifa_id = v_id
          AND NOT (id = ANY(v_prize_ids))
          AND (vencedor_nome IS NOT NULL OR vencedor_numero IS NOT NULL)
    ) THEN
        RAISE EXCEPTION 'Não é possível remover um prêmio que já possui vencedor sorteado.';
    END IF;

    DELETE FROM public.premios
    WHERE rifa_id = v_id
      AND NOT (id = ANY(v_prize_ids));

    FOR v_prize, v_order IN
        SELECT value, ordinal::integer
        FROM jsonb_array_elements(p_prizes) WITH ORDINALITY AS prizes(value, ordinal)
    LOOP
        IF NULLIF(btrim(v_prize->>'descricao'), '') IS NULL OR length(btrim(v_prize->>'descricao')) > 300 THEN
            RAISE EXCEPTION 'A descrição de cada prêmio é obrigatória e deve ter até 300 caracteres.';
        END IF;

        v_prize_id := NULLIF(v_prize->>'id', '')::integer;
        IF v_prize_id IS NULL THEN
            INSERT INTO public.premios (rifa_id, ordem, descricao, imagem_url)
            VALUES (v_id, v_order, btrim(v_prize->>'descricao'), v_prize->>'imagem_url');
        ELSE
            UPDATE public.premios
            SET ordem = v_order,
                descricao = btrim(v_prize->>'descricao'),
                imagem_url = v_prize->>'imagem_url'
            WHERE id = v_prize_id AND rifa_id = v_id;
            GET DIAGNOSTICS v_rows = ROW_COUNT;
            IF v_rows = 0 THEN
                RAISE EXCEPTION 'Prêmio não encontrado nesta rifa.';
            END IF;
        END IF;
    END LOOP;

    RETURN v_id;
END;
$$;

-- 8.4 admin_set_raffle_winner_by_number(integer, integer, integer)
CREATE OR REPLACE FUNCTION public.admin_set_raffle_winner_by_number(p_rifa_id integer, p_premio_id integer, p_numero integer) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_raw_claims text;
    v_jwt_role text;
    v_pg_role text;
    v_status text;
    v_total_numeros integer;
    v_winner record;
    v_remaining_prizes integer;
    v_raffle_finalized boolean;
BEGIN
    v_raw_claims := NULLIF(current_setting('request.jwt.claims', true), '');
    v_jwt_role := COALESCE(
        NULLIF(current_setting('request.jwt.claim.role', true), ''),
        CASE
            WHEN v_raw_claims IS NOT NULL AND left(btrim(v_raw_claims), 1) = '{'
            THEN v_raw_claims::jsonb ->> 'role'
            ELSE NULL
        END
    );
    v_pg_role := NULLIF(current_setting('role', true), '');
    IF (v_jwt_role IS NOT NULL AND v_jwt_role <> 'service_role')
       OR (v_pg_role IS NOT NULL AND v_pg_role NOT IN ('none', 'service_role', 'postgres', 'supabase_admin')) THEN
        RAISE EXCEPTION 'Acesso negado: execução restrita ao backend autorizado.' USING ERRCODE = '42501';
    END IF;

    IF p_rifa_id IS NULL OR p_rifa_id <= 0 OR p_premio_id IS NULL OR p_premio_id <= 0 OR p_numero IS NULL OR p_numero < 0 THEN
        RAISE EXCEPTION 'Dados do sorteio ou número sorteado inválidos.';
    END IF;

    SELECT status, total_numeros INTO v_status, v_total_numeros
    FROM public.rifas
    WHERE id = p_rifa_id
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Rifa não encontrada.';
    END IF;

    IF v_status = 'cancelada' THEN
        RAISE EXCEPTION 'A rifa está cancelada.';
    END IF;
    IF v_status = 'finalizada' THEN
        RAISE EXCEPTION 'Esta rifa já foi finalizada.';
    END IF;
    IF p_numero >= v_total_numeros THEN
        RAISE EXCEPTION 'Número % fora do intervalo da rifa (0 a %).', p_numero, (v_total_numeros - 1);
    END IF;

    PERFORM 1 FROM public.premios WHERE rifa_id = p_rifa_id FOR UPDATE;
    IF NOT EXISTS (SELECT 1 FROM public.premios WHERE id = p_premio_id AND rifa_id = p_rifa_id) THEN
        RAISE EXCEPTION 'Prêmio não encontrado nesta rifa.';
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.premios
        WHERE id = p_premio_id AND (vencedor_nome IS NOT NULL OR vencedor_numero IS NOT NULL)
    ) THEN
        RAISE EXCEPTION 'Este prêmio já possui um vencedor.';
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.premios
        WHERE rifa_id = p_rifa_id AND vencedor_numero = p_numero
    ) THEN
        RAISE EXCEPTION 'O número % já foi sorteado em outro prêmio desta rifa.', p_numero;
    END IF;

    SELECT participant.id, participant.nome, participant.telefone
    INTO v_winner
    FROM public.participantes_rifa AS participant
    WHERE participant.rifa_id = p_rifa_id
      AND participant.status_pagamento = 'pago'
      AND p_numero = ANY(participant.numeros_escolhidos)
    LIMIT 1;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Nenhum participante pago comprou o número % nesta rifa.', p_numero;
    END IF;

    UPDATE public.premios
    SET vencedor_numero = p_numero,
        vencedor_nome = v_winner.nome,
        vencedor_telefone = v_winner.telefone
    WHERE id = p_premio_id AND rifa_id = p_rifa_id;

    SELECT count(*)
    INTO v_remaining_prizes
    FROM public.premios
    WHERE rifa_id = p_rifa_id
      AND vencedor_nome IS NULL
      AND vencedor_numero IS NULL;

    v_raffle_finalized := (v_remaining_prizes = 0);

    UPDATE public.rifas
    SET status = CASE WHEN v_raffle_finalized THEN 'finalizada' ELSE status END,
        numero_vencedor = COALESCE(
            (SELECT vencedor_numero FROM public.premios WHERE rifa_id = p_rifa_id AND ordem = 1),
            numero_vencedor,
            p_numero
        ),
        data_sorteio = CASE WHEN v_raffle_finalized THEN now() ELSE data_sorteio END
    WHERE id = p_rifa_id;

    RETURN jsonb_build_object(
        'success', true,
        'name', v_winner.nome,
        'phone', v_winner.telefone,
        'number', p_numero,
        'remaining_prizes', v_remaining_prizes,
        'raffle_finalized', v_raffle_finalized
    );
END;
$$;

-- 8.5 admin_update_participant_status(integer, integer, text)
CREATE OR REPLACE FUNCTION public.admin_update_participant_status(p_rifa_id integer, p_participante_id integer, p_status text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_raw_claims text;
    v_jwt_role text;
    v_pg_role text;
    v_current_status text;
    v_numbers integer[];
    v_sold integer[];
    v_reserved integer[];
BEGIN
    v_raw_claims := NULLIF(current_setting('request.jwt.claims', true), '');
    v_jwt_role := COALESCE(
        NULLIF(current_setting('request.jwt.claim.role', true), ''),
        CASE
            WHEN v_raw_claims IS NOT NULL AND left(btrim(v_raw_claims), 1) = '{'
            THEN v_raw_claims::jsonb ->> 'role'
            ELSE NULL
        END
    );
    v_pg_role := NULLIF(current_setting('role', true), '');
    IF (v_jwt_role IS NOT NULL AND v_jwt_role <> 'service_role')
       OR (v_pg_role IS NOT NULL AND v_pg_role NOT IN ('none', 'service_role', 'postgres', 'supabase_admin')) THEN
        RAISE EXCEPTION 'Acesso negado: execução restrita ao backend autorizado.' USING ERRCODE = '42501';
    END IF;

    IF p_rifa_id IS NULL OR p_rifa_id <= 0 OR p_participante_id IS NULL OR p_participante_id <= 0 THEN
        RAISE EXCEPTION 'Identificador da rifa ou participante inválido.';
    END IF;
    IF p_status IS NULL OR p_status NOT IN ('pago', 'cancelado') THEN
        RAISE EXCEPTION 'Status de pagamento inválido.';
    END IF;

    SELECT COALESCE(numeros_vendidos, '{}'), COALESCE(numeros_reservados, '{}')
    INTO v_sold, v_reserved
    FROM public.rifas
    WHERE id = p_rifa_id
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Rifa não encontrada.';
    END IF;

    SELECT status_pagamento, COALESCE(numeros_escolhidos, '{}')
    INTO v_current_status, v_numbers
    FROM public.participantes_rifa
    WHERE id = p_participante_id AND rifa_id = p_rifa_id
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Participante não encontrado nesta rifa.';
    END IF;
    IF cardinality(v_numbers) = 0 THEN
        RAISE EXCEPTION 'O participante não possui números reservados.';
    END IF;

    IF v_current_status IS DISTINCT FROM p_status THEN
        IF p_status = 'pago' THEN
            IF v_numbers && v_sold THEN
                RAISE EXCEPTION 'Um ou mais números já estão vendidos.';
            END IF;
            IF EXISTS (
                SELECT 1
                FROM public.participantes_rifa AS other_participant
                CROSS JOIN LATERAL unnest(COALESCE(other_participant.numeros_escolhidos, '{}')) AS number_value
                WHERE other_participant.rifa_id = p_rifa_id
                  AND other_participant.id <> p_participante_id
                  AND other_participant.status_pagamento IN ('pendente', 'pago')
                  AND number_value = ANY(v_numbers)
            ) THEN
                RAISE EXCEPTION 'Um ou mais números não pertencem mais a esta reserva.';
            END IF;
            v_sold := ARRAY(
                SELECT DISTINCT number_value
                FROM unnest(v_sold || v_numbers) AS number_value
                ORDER BY number_value
            );
        ELSIF v_current_status = 'pago' THEN
            IF EXISTS (
                SELECT 1
                FROM public.premios
                WHERE rifa_id = p_rifa_id
                  AND vencedor_numero = ANY(v_numbers)
            ) THEN
                RAISE EXCEPTION 'Não é possível cancelar um participante cujo número já foi sorteado em um prêmio.';
            END IF;
            v_sold := ARRAY(
                SELECT number_value
                FROM unnest(v_sold) AS number_value
                WHERE NOT number_value = ANY(v_numbers)
                ORDER BY number_value
            );
        END IF;

        v_reserved := ARRAY(
            SELECT number_value
            FROM unnest(v_reserved) AS number_value
            WHERE NOT number_value = ANY(v_numbers)
            ORDER BY number_value
        );

        UPDATE public.participantes_rifa
        SET status_pagamento = p_status
        WHERE id = p_participante_id AND rifa_id = p_rifa_id;

        UPDATE public.rifas
        SET numeros_vendidos = v_sold,
            numeros_reservados = v_reserved
        WHERE id = p_rifa_id;
    END IF;
END;
$$;

-- 8.6 increment_coupon_usage(text) (com resiliencia a schema drift de cupons em producao)
CREATE OR REPLACE FUNCTION public.increment_coupon_usage(p_codigo text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_raw_claims text;
    v_jwt_role text;
    v_pg_role text;
    v_clean_code text;
    v_coupon_json jsonb;
    v_coupon_id_text text;
    v_ativo boolean;
    v_validade timestamptz;
    v_limit integer;
    v_current integer;
    v_next integer;
    v_has_qtd_usos boolean;
BEGIN
    v_raw_claims := NULLIF(current_setting('request.jwt.claims', true), '');
    v_jwt_role := COALESCE(
        NULLIF(current_setting('request.jwt.claim.role', true), ''),
        CASE
            WHEN v_raw_claims IS NOT NULL AND left(btrim(v_raw_claims), 1) = '{'
            THEN v_raw_claims::jsonb ->> 'role'
            ELSE NULL
        END
    );
    v_pg_role := NULLIF(current_setting('role', true), '');
    IF (v_jwt_role IS NOT NULL AND v_jwt_role <> 'service_role')
       OR (v_pg_role IS NOT NULL AND v_pg_role NOT IN ('none', 'service_role', 'postgres', 'supabase_admin')) THEN
        RAISE EXCEPTION 'Acesso negado: execução restrita ao backend autorizado.' USING ERRCODE = '42501';
    END IF;

    v_clean_code := NULLIF(upper(btrim(p_codigo)), '');
    IF v_clean_code IS NULL OR length(v_clean_code) > 64 THEN
        RETURN jsonb_build_object('success', false, 'error', 'Código de cupom inválido.');
    END IF;

    SELECT to_jsonb(c)
    INTO v_coupon_json
    FROM public.cupons AS c
    WHERE upper(btrim(c.codigo)) = v_clean_code
    FOR UPDATE;

    IF v_coupon_json IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'Cupom não encontrado.');
    END IF;

    v_coupon_id_text := v_coupon_json ->> 'id';
    v_ativo := COALESCE((v_coupon_json ->> 'ativo')::boolean, true);
    v_validade := NULLIF(v_coupon_json ->> 'data_validade', '')::timestamptz;

    IF v_ativo = false THEN
        RETURN jsonb_build_object('success', false, 'error', 'Este cupom está inativo.');
    END IF;

    IF v_validade IS NOT NULL AND v_validade < NOW() THEN
        RETURN jsonb_build_object('success', false, 'error', 'Este cupom está expirado.');
    END IF;

    v_limit := COALESCE(
        NULLIF(v_coupon_json ->> 'limite_uso', '')::integer,
        NULLIF(v_coupon_json ->> 'limite_usos', '')::integer
    );
    v_current := COALESCE(
        NULLIF(v_coupon_json ->> 'usos_atuais', '')::integer,
        NULLIF(v_coupon_json ->> 'quantidade_usos', '')::integer,
        0
    );

    IF v_limit IS NOT NULL AND v_limit > 0 AND v_current >= v_limit THEN
        RETURN jsonb_build_object('success', false, 'error', 'Limite de utilização do cupom atingido.');
    END IF;

    v_next := v_current + 1;

    UPDATE public.cupons
    SET usos_atuais = v_next
    WHERE id::text = v_coupon_id_text;

    SELECT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'cupons' AND column_name = 'quantidade_usos'
    ) INTO v_has_qtd_usos;

    IF v_has_qtd_usos THEN
        EXECUTE 'UPDATE public.cupons SET quantidade_usos = $1 WHERE id::text = $2'
        USING v_next, v_coupon_id_text;
    END IF;

    RETURN jsonb_build_object('success', true, 'count', v_next);
END;
$$;

-- 8.7 increment_daily_metrics(...)
CREATE OR REPLACE FUNCTION public.increment_daily_metrics(
    p_date date,
    p_is_new_session boolean,
    p_page_views integer DEFAULT 1,
    p_duration integer DEFAULT 0,
    p_device_type text DEFAULT 'desktop'::text,
    p_has_conversion boolean DEFAULT false,
    p_pages text[] DEFAULT ARRAY[]::text[]
) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_raw_claims text;
    v_jwt_role text;
    v_pg_role text;
    v_page text;
    v_clean_device text;
    v_bounce integer;
    v_conversion integer;
BEGIN
    v_raw_claims := NULLIF(current_setting('request.jwt.claims', true), '');
    v_jwt_role := COALESCE(
        NULLIF(current_setting('request.jwt.claim.role', true), ''),
        CASE
            WHEN v_raw_claims IS NOT NULL AND left(btrim(v_raw_claims), 1) = '{'
            THEN v_raw_claims::jsonb ->> 'role'
            ELSE NULL
        END
    );
    v_pg_role := NULLIF(current_setting('role', true), '');
    IF (v_jwt_role IS NOT NULL AND v_jwt_role <> 'service_role')
       OR (v_pg_role IS NOT NULL AND v_pg_role NOT IN ('none', 'service_role', 'postgres', 'supabase_admin')) THEN
        RAISE EXCEPTION 'Acesso negado: execução restrita ao backend autorizado.' USING ERRCODE = '42501';
    END IF;

    IF p_date IS NULL OR p_is_new_session IS NULL THEN
        RAISE EXCEPTION 'Parâmetros de data ou sessão inválidos.';
    END IF;
    IF p_page_views IS NULL OR p_page_views < 0 OR p_page_views > 500 THEN
        RAISE EXCEPTION 'Quantidade de visualizações inválida.';
    END IF;
    IF p_duration IS NULL OR p_duration < 0 OR p_duration > 604800000 THEN
        RAISE EXCEPTION 'Duração de sessão inválida.';
    END IF;
    IF COALESCE(cardinality(p_pages), 0) > 100 THEN
        RAISE EXCEPTION 'Quantidade de páginas excede o limite permitido.';
    END IF;

    v_clean_device := COALESCE(NULLIF(btrim(p_device_type), ''), 'desktop');
    IF v_clean_device NOT IN ('desktop', 'mobile', 'tablet') THEN
        v_clean_device := 'desktop';
    END IF;

    v_bounce := CASE WHEN p_page_views = 1 THEN 1 ELSE 0 END;
    v_conversion := CASE WHEN COALESCE(p_has_conversion, false) THEN 1 ELSE 0 END;

    INSERT INTO public.analytics_daily_metrics (
        date,
        total_sessions,
        total_page_views,
        total_duration,
        bounce_rate,
        device_types,
        top_pages,
        conversion_rate,
        avg_session_duration,
        total_revenue
    )
    VALUES (
        p_date,
        CASE WHEN p_is_new_session THEN 1 ELSE 0 END,
        CASE WHEN p_is_new_session THEN p_page_views ELSE 0 END,
        p_duration,
        CASE WHEN p_is_new_session THEN v_bounce ELSE 0 END,
        jsonb_build_object(v_clean_device, 1),
        '{}'::jsonb,
        CASE WHEN p_is_new_session THEN v_conversion ELSE 0 END,
        p_duration,
        0
    )
    ON CONFLICT (date) DO UPDATE
    SET
        total_sessions = CASE
            WHEN p_is_new_session THEN public.analytics_daily_metrics.total_sessions + 1
            ELSE public.analytics_daily_metrics.total_sessions
        END,
        total_page_views = public.analytics_daily_metrics.total_page_views + (
            CASE WHEN p_is_new_session THEN p_page_views ELSE 0 END
        ),
        total_duration = CASE
            WHEN p_is_new_session THEN public.analytics_daily_metrics.total_duration + p_duration
            ELSE GREATEST(public.analytics_daily_metrics.total_duration, p_duration)
        END,
        device_types = CASE
            WHEN p_is_new_session THEN
                jsonb_set(
                    public.analytics_daily_metrics.device_types,
                    ARRAY[v_clean_device],
                    to_jsonb(COALESCE((public.analytics_daily_metrics.device_types ->> v_clean_device)::int, 0) + 1)
                )
            ELSE public.analytics_daily_metrics.device_types
        END,
        avg_session_duration = CASE
            WHEN public.analytics_daily_metrics.total_sessions + (CASE WHEN p_is_new_session THEN 1 ELSE 0 END) > 0 THEN
                (public.analytics_daily_metrics.total_duration + p_duration) /
                (public.analytics_daily_metrics.total_sessions + (CASE WHEN p_is_new_session THEN 1 ELSE 0 END))
            ELSE 0
        END;

    IF p_pages IS NOT NULL AND array_length(p_pages, 1) > 0 THEN
        FOREACH v_page IN ARRAY p_pages LOOP
            IF v_page IS NOT NULL AND length(v_page) > 0 AND v_page NOT IN ('__proto__', 'constructor', 'prototype') THEN
                UPDATE public.analytics_daily_metrics
                SET top_pages = jsonb_set(
                    COALESCE(top_pages, '{}'::jsonb),
                    ARRAY[substring(v_page from 1 for 150)],
                    to_jsonb(COALESCE((top_pages ->> substring(v_page from 1 for 150))::int, 0) + 1)
                )
                WHERE date = p_date;
            END IF;
        END LOOP;
    END IF;
END;
$$;

-- 8.8 reservar_numeros_rifa(integer, integer[], text, text) (com resiliencia a schema drift em rifas)
CREATE OR REPLACE FUNCTION public.reservar_numeros_rifa(
    id_rifa_param integer,
    numeros_escolhidos_param integer[],
    nome_cliente_param text,
    telefone_param text
) RETURNS TABLE(participante_id bigint, status text)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
AS $_$
DECLARE
    v_raw_claims text;
    v_jwt_role text;
    v_pg_role text;
    v_rifa_id bigint;
    v_rifa_status text;
    v_total_numeros integer;
    v_preco_numero numeric;
    v_sold integer[];
    v_reserved integer[];
    v_rifa_json jsonb;
    v_discount_qty integer;
    v_discount_price numeric;
    v_num integer;
    v_clean_nome text;
    v_clean_telefone text;
    v_participante_id bigint;
    v_preco numeric(10,2);
    v_total_calculado numeric(10,2);
BEGIN
    v_raw_claims := NULLIF(current_setting('request.jwt.claims', true), '');
    v_jwt_role := COALESCE(
        NULLIF(current_setting('request.jwt.claim.role', true), ''),
        CASE
            WHEN v_raw_claims IS NOT NULL AND left(btrim(v_raw_claims), 1) = '{'
            THEN v_raw_claims::jsonb ->> 'role'
            ELSE NULL
        END
    );
    v_pg_role := NULLIF(current_setting('role', true), '');
    IF (v_jwt_role IS NOT NULL AND v_jwt_role <> 'service_role')
       OR (v_pg_role IS NOT NULL AND v_pg_role NOT IN ('none', 'service_role', 'postgres', 'supabase_admin')) THEN
        RAISE EXCEPTION 'Acesso negado: execução restrita ao backend autorizado.' USING ERRCODE = '42501';
    END IF;

    IF id_rifa_param IS NULL OR id_rifa_param <= 0 THEN
        RAISE EXCEPTION 'Identificador da rifa inválido.';
    END IF;

    IF numeros_escolhidos_param IS NULL OR cardinality(numeros_escolhidos_param) = 0 THEN
        RAISE EXCEPTION 'Selecione ao menos um número.';
    END IF;

    IF cardinality(numeros_escolhidos_param) > 100 THEN
        RAISE EXCEPTION 'Limite máximo de 100 números por reserva excedido.';
    END IF;

    v_clean_nome := NULLIF(btrim(nome_cliente_param), '');
    IF v_clean_nome IS NULL OR length(v_clean_nome) < 2 OR length(v_clean_nome) > 120 THEN
        RAISE EXCEPTION 'Informe um nome válido.';
    END IF;

    v_clean_telefone := NULLIF(btrim(telefone_param), '');
    IF v_clean_telefone IS NULL OR NOT (v_clean_telefone ~ '^[+\d ()-]{8,24}$') THEN
        RAISE EXCEPTION 'Informe um telefone válido.';
    END IF;

    SELECT r.id, r.status, r.total_numeros, r.preco_numero,
           COALESCE(r.numeros_vendidos, '{}'),
           COALESCE(r.numeros_reservados, '{}'),
           to_jsonb(r)
    INTO v_rifa_id, v_rifa_status, v_total_numeros, v_preco_numero, v_sold, v_reserved, v_rifa_json
    FROM public.rifas AS r
    WHERE r.id = id_rifa_param
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Rifa não encontrada.';
    END IF;

    IF v_rifa_status <> 'ativa' THEN
        RAISE EXCEPTION 'Esta rifa não está mais ativa para novas reservas.';
    END IF;

    IF (SELECT count(DISTINCT n) FROM unnest(numeros_escolhidos_param) AS n) <> cardinality(numeros_escolhidos_param) THEN
        RAISE EXCEPTION 'Números duplicados na seleção.';
    END IF;

    FOREACH v_num IN ARRAY numeros_escolhidos_param LOOP
        IF v_num IS NULL OR v_num < 0 OR v_num >= v_total_numeros THEN
            RAISE EXCEPTION 'Número % fora do intervalo da rifa (0 a %).', v_num, (v_total_numeros - 1);
        END IF;

        IF v_num = ANY(v_sold) THEN
            RAISE EXCEPTION 'O número % já foi vendido.', v_num;
        END IF;

        IF v_num = ANY(v_reserved) THEN
            RAISE EXCEPTION 'O número % já está reservado por outro participante.', v_num;
        END IF;
    END LOOP;

    IF EXISTS (
        SELECT 1
        FROM public.participantes_rifa AS existing_p
        WHERE existing_p.rifa_id = id_rifa_param
          AND existing_p.status_pagamento IN ('pendente', 'pago')
          AND existing_p.numeros_escolhidos && numeros_escolhidos_param
    ) THEN
        RAISE EXCEPTION 'Um ou mais números selecionados já estão reservados ou vendidos.';
    END IF;

    v_discount_qty := NULLIF(v_rifa_json ->> 'preco_numero_desconto_quantidade', '')::integer;
    v_discount_price := NULLIF(v_rifa_json ->> 'preco_numero_desconto', '')::numeric;

    IF v_discount_qty IS NOT NULL
       AND v_discount_price IS NOT NULL
       AND v_discount_qty > 0
       AND cardinality(numeros_escolhidos_param) >= v_discount_qty THEN
        v_preco := v_discount_price;
    ELSE
        v_preco := v_preco_numero;
    END IF;
    v_total_calculado := cardinality(numeros_escolhidos_param) * v_preco;

    INSERT INTO public.participantes_rifa (
        rifa_id,
        nome,
        telefone,
        numeros_escolhidos,
        status_pagamento,
        total_pago
    )
    VALUES (
        id_rifa_param,
        v_clean_nome,
        v_clean_telefone,
        numeros_escolhidos_param,
        'pendente',
        v_total_calculado
    )
    RETURNING id INTO v_participante_id;

    UPDATE public.rifas
    SET numeros_reservados = array_cat(COALESCE(numeros_reservados, '{}'), numeros_escolhidos_param)
    WHERE id = id_rifa_param;

    RETURN QUERY
    SELECT v_participante_id, 'pendente'::text;
END;
$_$;

-- 8.9 set_produtos_updated_at() - search_path seguro
ALTER FUNCTION public.set_produtos_updated_at() SET search_path TO 'public', 'pg_temp';

-- 8.10 ACL explicita: revogar EXECUTE de PUBLIC, anon e authenticated em TODAS as 9 funcoes;
-- conceder EXECUTE exclusivamente a service_role.
REVOKE ALL ON FUNCTION public.admin_delete_raffle(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_delete_raffle(integer) TO service_role;

REVOKE ALL ON FUNCTION public.admin_draw_raffle_winner(integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_draw_raffle_winner(integer, integer) TO service_role;

REVOKE ALL ON FUNCTION public.admin_save_raffle_with_prizes(jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_save_raffle_with_prizes(jsonb, jsonb) TO service_role;

REVOKE ALL ON FUNCTION public.admin_set_raffle_winner_by_number(integer, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_set_raffle_winner_by_number(integer, integer, integer) TO service_role;

REVOKE ALL ON FUNCTION public.admin_update_participant_status(integer, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_update_participant_status(integer, integer, text) TO service_role;

REVOKE ALL ON FUNCTION public.increment_coupon_usage(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.increment_coupon_usage(text) TO service_role;

REVOKE ALL ON FUNCTION public.increment_daily_metrics(date, boolean, integer, integer, text, boolean, text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.increment_daily_metrics(date, boolean, integer, integer, text, boolean, text[]) TO service_role;

REVOKE ALL ON FUNCTION public.reservar_numeros_rifa(integer, integer[], text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reservar_numeros_rifa(integer, integer[], text, text) TO service_role;

REVOKE ALL ON FUNCTION public.set_produtos_updated_at() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_produtos_updated_at() TO service_role;

-- ==============================================================================
-- 9. RECARREGA CACHE DE SCHEMA DO POSTGREST
-- ==============================================================================
NOTIFY pgrst, 'reload schema';

COMMIT;
