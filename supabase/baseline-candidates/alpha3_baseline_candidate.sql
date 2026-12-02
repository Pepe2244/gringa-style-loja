-- ==============================================================================
-- Baseline Candidate: Alpha.3 Equivalent Structural Reference (OUTSIDE active migrations)
-- Derived from sanitized production recovery snapshot: gringa_recovery (PG 17.12)
-- Includes:
--   - All 23 public tables (including galeria_b2b and 7 legacy produtos columns)
--   - All 23 tables with RLS enabled + 14 hardened RLS policies
--   - All 16 SECURITY DEFINER / trigger public functions (search_path = public, pg_temp)
--   - All 5 sequences, constraints, indexes, triggers, and configuracoes_site_publica view
--   - Least-privilege ACLs (Security Hardening 1.1 & Alpha.3)
--   - Safe, idempotent, zero-PII, zero-secrets structural seeds only
--   - Preserves supabase_realtime -> public.rifas ONLY (never participantes_rifa)
-- NOTE: Do NOT place directly into supabase/migrations/ while legacy chain exists.
-- ==============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

CREATE SCHEMA IF NOT EXISTS public;
CREATE SCHEMA IF NOT EXISTS extensions;

CREATE EXTENSION IF NOT EXISTS "uuid-ossp" WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS "pgcrypto" WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS "unaccent" WITH SCHEMA public;

SELECT pg_catalog.set_config('search_path', 'public, extensions, pg_temp', true);

--
-- PostgreSQL database dump
--


-- Dumped from database version 17.12
-- Dumped by pg_dump version 17.12


--
-- Name: public; Type: SCHEMA; Schema: -; Owner: -
--



--
-- Name: SCHEMA public; Type: COMMENT; Schema: -; Owner: -
--



--
-- Name: admin_delete_raffle(integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_delete_raffle(p_rifa_id integer) RETURNS void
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


--
-- Name: admin_draw_raffle_winner(integer, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_draw_raffle_winner(p_rifa_id integer, p_premio_id integer) RETURNS jsonb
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


--
-- Name: admin_save_raffle_with_prizes(jsonb, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_save_raffle_with_prizes(p_raffle jsonb, p_prizes jsonb) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $_$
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
$_$;


--
-- Name: admin_set_raffle_winner_by_number(integer, integer, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_set_raffle_winner_by_number(p_rifa_id integer, p_premio_id integer, p_numero integer) RETURNS jsonb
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


--
-- Name: admin_update_participant_status(integer, integer, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_update_participant_status(p_rifa_id integer, p_participante_id integer, p_status text) RETURNS void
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


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: merchant_sync_jobs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.merchant_sync_jobs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    provider text NOT NULL,
    job_type text NOT NULL,
    idempotency_key text NOT NULL,
    status text DEFAULT 'queued'::text NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    max_attempts integer DEFAULT 3 NOT NULL,
    next_run_at timestamp with time zone DEFAULT now() NOT NULL,
    lease_owner text,
    lease_expires_at timestamp with time zone,
    locked_at timestamp with time zone,
    fencing_token bigint DEFAULT 0 NOT NULL,
    payload jsonb DEFAULT '{}'::jsonb NOT NULL,
    result_summary jsonb,
    error_message text,
    created_by text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    started_at timestamp with time zone,
    finished_at timestamp with time zone,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT chk_merchant_sync_jobs_attempts CHECK (((attempts >= 0) AND (max_attempts >= 1) AND (max_attempts <= 20))),
    CONSTRAINT chk_merchant_sync_jobs_status CHECK ((status = ANY (ARRAY['queued'::text, 'running'::text, 'succeeded'::text, 'partial'::text, 'failed'::text, 'dead_letter'::text, 'cancelled'::text])))
);


--
-- Name: TABLE merchant_sync_jobs; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.merchant_sync_jobs IS '[Merchant 3.0 Alpha.3] Idempotent sync queue with atomic active lock, monotonic fencing token, lease recovery and exponential backoff';


--
-- Name: claim_merchant_sync_job(text, text, text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.claim_merchant_sync_job(p_provider text, p_job_type text, p_lease_owner text, p_lease_seconds integer DEFAULT 120) RETURNS SETOF public.merchant_sync_jobs
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
    v_raw_claims TEXT;
    v_jwt_role TEXT;
    v_pg_role TEXT;
    v_now TIMESTAMPTZ;
    v_lease_secs INTEGER := GREATEST(30, LEAST(900, COALESCE(p_lease_seconds, 120)));
    v_candidate_id UUID;
    v_next_token BIGINT;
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

    IF NULLIF(btrim(p_provider), '') IS NULL
       OR NULLIF(btrim(p_job_type), '') IS NULL
       OR NULLIF(btrim(p_lease_owner), '') IS NULL THEN
        RAISE EXCEPTION 'Parâmetros inválidos para claim_merchant_sync_job.';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext(p_provider || ':' || p_job_type));
    v_now := clock_timestamp();

    -- Recover interrupted jobs whose lease is null or expired (inclusive <= v_now)
    UPDATE public.merchant_sync_jobs
    SET
        status = CASE
            WHEN attempts >= max_attempts THEN 'dead_letter'
            ELSE 'queued'
        END,
        lease_owner = NULL,
        lease_expires_at = NULL,
        locked_at = NULL,
        finished_at = CASE
            WHEN attempts >= max_attempts THEN v_now
            ELSE finished_at
        END,
        next_run_at = CASE
            WHEN attempts >= max_attempts THEN next_run_at
            ELSE v_now + make_interval(secs => LEAST(3600, (POWER(2, GREATEST(attempts, 1))::integer * 15)))
        END,
        error_message = COALESCE(error_message, 'Lease expirada antes da conclusão; recuperação automática aplicada.')
    WHERE provider = p_provider
      AND job_type = p_job_type
      AND status = 'running'
      AND (lease_expires_at IS NULL OR lease_expires_at <= v_now);

    -- Respect active non-expired running lock
    IF EXISTS (
        SELECT 1
        FROM public.merchant_sync_jobs
        WHERE provider = p_provider
          AND job_type = p_job_type
          AND status = 'running'
          AND lease_expires_at IS NOT NULL
          AND lease_expires_at > v_now
    ) THEN
        RETURN;
    END IF;

    -- Claim next queued eligible job atomically
    SELECT id
    INTO v_candidate_id
    FROM public.merchant_sync_jobs
    WHERE provider = p_provider
      AND job_type = p_job_type
      AND status = 'queued'
      AND next_run_at <= v_now
    ORDER BY next_run_at ASC, created_at ASC
    LIMIT 1
    FOR UPDATE SKIP LOCKED;

    IF v_candidate_id IS NULL THEN
        RETURN;
    END IF;

    v_next_token := nextval('public.merchant_sync_fencing_seq');

    RETURN QUERY
    UPDATE public.merchant_sync_jobs
    SET
        status = 'running',
        attempts = attempts + 1,
        lease_owner = p_lease_owner,
        locked_at = v_now,
        started_at = v_now,
        lease_expires_at = v_now + make_interval(secs => v_lease_secs),
        fencing_token = v_next_token
    WHERE id = v_candidate_id
      AND status = 'queued'
    RETURNING *;
EXCEPTION
    WHEN unique_violation THEN
        RETURN;
END;
$$;


--
-- Name: cleanup_merchant_3_retention(integer, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.cleanup_merchant_3_retention(p_jobs_days integer DEFAULT 90, p_audit_days integer DEFAULT 180) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
    v_raw_claims TEXT;
    v_jwt_role TEXT;
    v_pg_role TEXT;
    v_now TIMESTAMPTZ := clock_timestamp();
    v_jobs_deleted INTEGER := 0;
    v_audits_deleted INTEGER := 0;
    v_jobs_cutoff TIMESTAMPTZ := v_now - make_interval(days => GREATEST(7, COALESCE(p_jobs_days, 90)));
    v_audits_cutoff TIMESTAMPTZ := v_now - make_interval(days => GREATEST(30, COALESCE(p_audit_days, 180)));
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

    DELETE FROM public.merchant_sync_jobs
    WHERE status IN ('succeeded', 'partial', 'failed', 'dead_letter', 'cancelled')
      AND COALESCE(finished_at, created_at) < v_jobs_cutoff;
    GET DIAGNOSTICS v_jobs_deleted = ROW_COUNT;

    DELETE FROM public.audit_logs
    WHERE created_at < v_audits_cutoff;
    GET DIAGNOSTICS v_audits_deleted = ROW_COUNT;

    RETURN jsonb_build_object(
        'jobs_deleted', v_jobs_deleted,
        'audit_logs_deleted', v_audits_deleted,
        'executed_at', v_now
    );
END;
$$;


--
-- Name: commit_merchant_readonly_sync_result(uuid, text, bigint, text, jsonb, jsonb, jsonb, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.commit_merchant_readonly_sync_result(p_job_id uuid, p_lease_owner text, p_fencing_token bigint, p_account_id text, p_statuses jsonb DEFAULT '[]'::jsonb, p_issues jsonb DEFAULT '[]'::jsonb, p_reconciliation_scopes jsonb DEFAULT '[]'::jsonb, p_result_summary jsonb DEFAULT '{}'::jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $_$
DECLARE
    v_raw_claims TEXT;
    v_jwt_role TEXT;
    v_pg_role TEXT;
    v_now TIMESTAMPTZ;
    v_provider TEXT;
    v_job_type TEXT;
    v_job public.merchant_sync_jobs%ROWTYPE;
    v_last_integration_token BIGINT := 0;
    v_last_synced_account_id TEXT := NULL;
    v_clean_account_id TEXT := NULLIF(btrim(p_account_id), '');
    v_statuses_upserted INTEGER := 0;
    v_issues_upserted INTEGER := 0;
    v_issues_resolved INTEGER := 0;
    v_scopes_applied INTEGER := 0;
    v_int_rows INTEGER := 0;
    v_job_rows INTEGER := 0;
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

    IF p_job_id IS NULL
       OR NULLIF(btrim(p_lease_owner), '') IS NULL
       OR p_fencing_token IS NULL OR p_fencing_token <= 0
       OR v_clean_account_id IS NULL THEN
        RAISE EXCEPTION 'Parâmetros obrigatórios inválidos em commit_merchant_readonly_sync_result.';
    END IF;

    IF jsonb_typeof(COALESCE(p_statuses, '[]'::jsonb)) <> 'array'
       OR jsonb_typeof(COALESCE(p_issues, '[]'::jsonb)) <> 'array'
       OR jsonb_typeof(COALESCE(p_reconciliation_scopes, '[]'::jsonb)) <> 'array' THEN
        RAISE EXCEPTION 'Payloads p_statuses, p_issues e p_reconciliation_scopes devem ser arrays JSONB.';
    END IF;

    SELECT provider, job_type
    INTO v_provider, v_job_type
    FROM public.merchant_sync_jobs
    WHERE id = p_job_id;

    IF NOT FOUND THEN
        RETURN jsonb_build_object(
            'committed', false,
            'reason', 'JOB_NOT_FOUND'
        );
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext(v_provider || ':' || v_job_type));

    SELECT *
    INTO v_job
    FROM public.merchant_sync_jobs
    WHERE id = p_job_id
    FOR UPDATE;

    SELECT COALESCE(last_fencing_token, 0), NULLIF(btrim(last_synced_account_id), '')
    INTO v_last_integration_token, v_last_synced_account_id
    FROM public.merchant_integrations
    WHERE provider = v_job.provider
    FOR UPDATE;

    v_now := clock_timestamp();

    IF v_job.status <> 'running'
       OR v_job.lease_owner IS DISTINCT FROM p_lease_owner
       OR v_job.fencing_token <> p_fencing_token
       OR v_job.lease_expires_at IS NULL
       OR v_job.lease_expires_at <= v_now
       OR p_fencing_token < COALESCE(v_last_integration_token, 0) THEN
        RETURN jsonb_build_object(
            'committed', false,
            'reason', 'FENCING_TOKEN_OR_LEASE_LOST',
            'current_job_status', v_job.status,
            'current_job_token', v_job.fencing_token,
            'integration_token', COALESCE(v_last_integration_token, 0)
        );
    END IF;

    -- 8.1. Upsert official product statuses protected by fencing_token
    INSERT INTO public.merchant_product_status (
        produto_id,
        account_id,
        google_offer_id,
        google_product_name,
        approval_status,
        destination_statuses,
        item_issues_count,
        fencing_token,
        last_google_sync_at,
        raw_status_summary
    )
    SELECT
        (elem->>'produto_id')::integer,
        COALESCE(NULLIF(btrim(elem->>'account_id'), ''), v_clean_account_id),
        elem->>'google_offer_id',
        NULLIF(elem->>'google_product_name', ''),
        COALESCE(NULLIF(elem->>'approval_status', ''), 'unknown'),
        COALESCE(elem->'destination_statuses', '[]'::jsonb),
        GREATEST(0, COALESCE((elem->>'item_issues_count')::integer, 0)),
        p_fencing_token,
        v_now,
        COALESCE(elem->'raw_status_summary', '{}'::jsonb)
    FROM jsonb_array_elements(COALESCE(p_statuses, '[]'::jsonb)) AS elem
    ON CONFLICT (produto_id) DO UPDATE
    SET
        account_id = EXCLUDED.account_id,
        google_offer_id = EXCLUDED.google_offer_id,
        google_product_name = EXCLUDED.google_product_name,
        approval_status = EXCLUDED.approval_status,
        destination_statuses = EXCLUDED.destination_statuses,
        item_issues_count = EXCLUDED.item_issues_count,
        fencing_token = EXCLUDED.fencing_token,
        last_google_sync_at = EXCLUDED.last_google_sync_at,
        raw_status_summary = EXCLUDED.raw_status_summary
    WHERE public.merchant_product_status.fencing_token <= EXCLUDED.fencing_token;

    GET DIAGNOSTICS v_statuses_upserted = ROW_COUNT;

    -- 8.2. Upsert issues keyed by (source, issue_key) protected by fencing_token
    INSERT INTO public.merchant_issues (
        produto_id,
        scope_key,
        account_id,
        reporting_context,
        issue_key,
        source,
        code,
        severity,
        attribute,
        title,
        detail,
        resolution_hint,
        status,
        fencing_token,
        last_seen_at,
        resolved_at
    )
    SELECT
        CASE WHEN NULLIF(elem->>'produto_id', '') IS NULL THEN NULL ELSE (elem->>'produto_id')::integer END,
        COALESCE(NULLIF(elem->>'scope_key', ''), 'global'),
        COALESCE(NULLIF(btrim(elem->>'account_id'), ''), v_clean_account_id),
        COALESCE(NULLIF(btrim(elem->>'reporting_context'), ''), 'GENERAL'),
        elem->>'issue_key',
        COALESCE(NULLIF(elem->>'source', ''), 'google_merchant_api'),
        elem->>'code',
        COALESCE(NULLIF(elem->>'severity', ''), 'info'),
        NULLIF(elem->>'attribute', ''),
        elem->>'title',
        NULLIF(elem->>'detail', ''),
        NULLIF(elem->>'resolution_hint', ''),
        'open',
        p_fencing_token,
        v_now,
        NULL
    FROM jsonb_array_elements(COALESCE(p_issues, '[]'::jsonb)) AS elem
    ON CONFLICT (source, issue_key) DO UPDATE
    SET
        produto_id = EXCLUDED.produto_id,
        scope_key = EXCLUDED.scope_key,
        account_id = EXCLUDED.account_id,
        reporting_context = EXCLUDED.reporting_context,
        code = EXCLUDED.code,
        severity = EXCLUDED.severity,
        attribute = EXCLUDED.attribute,
        title = EXCLUDED.title,
        detail = EXCLUDED.detail,
        resolution_hint = EXCLUDED.resolution_hint,
        status = 'open',
        fencing_token = EXCLUDED.fencing_token,
        last_seen_at = v_now,
        resolved_at = NULL
    WHERE public.merchant_issues.fencing_token <= EXCLUDED.fencing_token;

    GET DIAGNOSTICS v_issues_upserted = ROW_COUNT;

    -- 8.3. Granular issue reconciliation ONLY for explicitly observed (account_id, produto_id, scope_key, reporting_context)
    -- Never closes global issues, unmapped issues, cross-account issues, unobserved products, or unobserved contexts.
    IF jsonb_array_length(COALESCE(p_reconciliation_scopes, '[]'::jsonb)) > 0
       AND (v_last_synced_account_id IS NULL OR v_last_synced_account_id = v_clean_account_id) THEN
        WITH valid_scopes AS (
            SELECT DISTINCT
                btrim(elem->>'account_id') AS account_id,
                (elem->>'produto_id')::integer AS produto_id,
                btrim(elem->>'scope_key') AS scope_key,
                btrim(elem->>'reporting_context') AS reporting_context
            FROM jsonb_array_elements(p_reconciliation_scopes) AS elem
            WHERE NULLIF(btrim(elem->>'account_id'), '') = v_clean_account_id
              AND NULLIF(btrim(elem->>'produto_id'), '') ~ '^[0-9]+$'
              AND (elem->>'produto_id')::integer > 0
              AND NULLIF(btrim(elem->>'scope_key'), '') = (elem->>'produto_id')::text
              AND NULLIF(btrim(elem->>'reporting_context'), '') IS NOT NULL
              AND upper(btrim(elem->>'reporting_context')) <> 'GENERAL'
        ),
        incoming_keys AS (
            SELECT DISTINCT COALESCE(elem->>'issue_key', '') AS issue_key
            FROM jsonb_array_elements(COALESCE(p_issues, '[]'::jsonb)) AS elem
            WHERE COALESCE(elem->>'issue_key', '') <> ''
        ),
        resolved_rows AS (
            UPDATE public.merchant_issues AS mi
            SET
                status = 'resolved',
                resolved_at = v_now,
                fencing_token = p_fencing_token
            WHERE mi.source = 'google_merchant_api'
              AND mi.account_id = v_clean_account_id
              AND mi.produto_id IS NOT NULL
              AND mi.scope_key <> 'global'
              AND mi.status = 'open'
              AND mi.fencing_token < p_fencing_token
              AND EXISTS (
                  SELECT 1
                  FROM valid_scopes AS vs
                  WHERE vs.account_id = mi.account_id
                    AND vs.produto_id = mi.produto_id
                    AND vs.scope_key = mi.scope_key
                    AND vs.reporting_context = mi.reporting_context
              )
              AND NOT EXISTS (
                  SELECT 1 FROM incoming_keys AS ik WHERE ik.issue_key = mi.issue_key
              )
            RETURNING mi.id
        )
        SELECT
            (SELECT count(*)::integer FROM valid_scopes),
            (SELECT count(*)::integer FROM resolved_rows)
        INTO v_scopes_applied, v_issues_resolved;
    END IF;

    -- 8.4. Update integration watermark protected by fencing_token
    UPDATE public.merchant_integrations
    SET
        last_sync_at = v_now,
        last_error = NULL,
        last_fencing_token = p_fencing_token,
        last_synced_account_id = v_clean_account_id
    WHERE provider = v_job.provider
      AND last_fencing_token <= p_fencing_token;

    GET DIAGNOSTICS v_int_rows = ROW_COUNT;
    IF v_int_rows <> 1 THEN
        RAISE EXCEPTION 'Fencing watermark conflict ao atualizar merchant_integrations.';
    END IF;

    -- 8.5. Finalize claimed job with strict lease_owner + fencing_token + status + unexpired lease guard
    UPDATE public.merchant_sync_jobs
    SET
        status = 'succeeded',
        lease_owner = NULL,
        lease_expires_at = NULL,
        locked_at = NULL,
        finished_at = v_now,
        result_summary = COALESCE(p_result_summary, '{}'::jsonb),
        error_message = NULL
    WHERE id = p_job_id
      AND status = 'running'
      AND lease_owner = p_lease_owner
      AND fencing_token = p_fencing_token
      AND lease_expires_at IS NOT NULL
      AND lease_expires_at > v_now;

    GET DIAGNOSTICS v_job_rows = ROW_COUNT;
    IF v_job_rows <> 1 THEN
        RAISE EXCEPTION 'Falha ao finalizar merchant_sync_jobs após perda de propriedade ou expiração de lease.';
    END IF;

    RETURN jsonb_build_object(
        'committed', true,
        'statuses_upserted', v_statuses_upserted,
        'issues_upserted', v_issues_upserted,
        'issues_resolved', v_issues_resolved,
        'reconciliation_scopes_applied', v_scopes_applied,
        'fencing_token', p_fencing_token
    );
END;
$_$;


--
-- Name: fail_merchant_sync_job(uuid, text, bigint, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.fail_merchant_sync_job(p_job_id uuid, p_lease_owner text, p_fencing_token bigint, p_error_message text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
    v_raw_claims TEXT;
    v_jwt_role TEXT;
    v_pg_role TEXT;
    v_now TIMESTAMPTZ;
    v_provider TEXT;
    v_job_type TEXT;
    v_job public.merchant_sync_jobs%ROWTYPE;
    v_last_integration_token BIGINT := 0;
    v_next_status TEXT;
    v_next_run_at TIMESTAMPTZ;
    v_finished_at TIMESTAMPTZ;
    v_clean_error TEXT := LEFT(COALESCE(NULLIF(p_error_message, ''), 'Erro desconhecido'), 500);
    v_job_rows INTEGER := 0;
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

    IF p_job_id IS NULL OR NULLIF(btrim(p_lease_owner), '') IS NULL OR p_fencing_token IS NULL OR p_fencing_token <= 0 THEN
        RETURN jsonb_build_object(
            'updated', false,
            'reason', 'INVALID_PARAMETERS',
            'rows_updated', 0
        );
    END IF;

    SELECT provider, job_type
    INTO v_provider, v_job_type
    FROM public.merchant_sync_jobs
    WHERE id = p_job_id;

    IF NOT FOUND THEN
        RETURN jsonb_build_object(
            'updated', false,
            'reason', 'JOB_NOT_FOUND',
            'rows_updated', 0
        );
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext(v_provider || ':' || v_job_type));

    SELECT *
    INTO v_job
    FROM public.merchant_sync_jobs
    WHERE id = p_job_id
    FOR UPDATE;

    SELECT COALESCE(last_fencing_token, 0)
    INTO v_last_integration_token
    FROM public.merchant_integrations
    WHERE provider = v_job.provider
    FOR UPDATE;

    v_now := clock_timestamp();

    IF v_job.id IS NULL THEN
        RETURN jsonb_build_object('updated', false, 'reason', 'JOB_NOT_FOUND', 'rows_updated', 0);
    END IF;

    IF v_job.status <> 'running' THEN
        RETURN jsonb_build_object(
            'updated', false,
            'reason', 'JOB_NOT_RUNNING',
            'current_job_status', v_job.status,
            'rows_updated', 0
        );
    END IF;

    IF v_job.lease_owner IS DISTINCT FROM p_lease_owner THEN
        RETURN jsonb_build_object(
            'updated', false,
            'reason', 'LEASE_OWNER_MISMATCH',
            'current_job_token', v_job.fencing_token,
            'rows_updated', 0
        );
    END IF;

    IF v_job.fencing_token <> p_fencing_token THEN
        RETURN jsonb_build_object(
            'updated', false,
            'reason', 'FENCING_TOKEN_MISMATCH',
            'current_job_token', v_job.fencing_token,
            'rows_updated', 0
        );
    END IF;

    IF v_job.lease_expires_at IS NULL OR v_job.lease_expires_at <= v_now THEN
        RETURN jsonb_build_object(
            'updated', false,
            'reason', 'LEASE_EXPIRED',
            'current_job_token', v_job.fencing_token,
            'rows_updated', 0
        );
    END IF;

    IF p_fencing_token < COALESCE(v_last_integration_token, 0) THEN
        RETURN jsonb_build_object(
            'updated', false,
            'reason', 'STALE_FENCING_TOKEN',
            'integration_token', COALESCE(v_last_integration_token, 0),
            'rows_updated', 0
        );
    END IF;

    IF v_job.attempts >= v_job.max_attempts THEN
        v_next_status := 'dead_letter';
        v_next_run_at := v_job.next_run_at;
        v_finished_at := v_now;
    ELSE
        v_next_status := 'queued';
        v_next_run_at := v_now + make_interval(secs => LEAST(3600, (POWER(2, GREATEST(v_job.attempts, 1))::integer * 15)));
        v_finished_at := NULL;
    END IF;

    UPDATE public.merchant_sync_jobs
    SET
        status = v_next_status,
        next_run_at = v_next_run_at,
        lease_owner = NULL,
        lease_expires_at = NULL,
        locked_at = NULL,
        finished_at = v_finished_at,
        error_message = v_clean_error
    WHERE id = p_job_id
      AND status = 'running'
      AND lease_owner = p_lease_owner
      AND fencing_token = p_fencing_token
      AND lease_expires_at IS NOT NULL
      AND lease_expires_at > v_now;

    GET DIAGNOSTICS v_job_rows = ROW_COUNT;
    IF v_job_rows <> 1 THEN
        RAISE EXCEPTION 'Falha ao atualizar merchant_sync_jobs: alteração concorrente ou expiração de lease detectada.';
    END IF;

    UPDATE public.merchant_integrations
    SET last_error = v_clean_error
    WHERE provider = v_job.provider
      AND last_fencing_token <= p_fencing_token;

    RETURN jsonb_build_object(
        'updated', true,
        'next_status', v_next_status,
        'next_run_at', v_next_run_at,
        'fencing_token', p_fencing_token,
        'rows_updated', v_job_rows
    );
END;
$$;


--
-- Name: increment_coupon_usage(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.increment_coupon_usage(p_codigo text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $_$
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
$_$;


--
-- Name: increment_daily_metrics(date, boolean, integer, integer, text, boolean, text[]); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.increment_daily_metrics(p_date date, p_is_new_session boolean, p_page_views integer DEFAULT 1, p_duration integer DEFAULT 0, p_device_type text DEFAULT 'desktop'::text, p_has_conversion boolean DEFAULT false, p_pages text[] DEFAULT ARRAY[]::text[]) RETURNS void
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


--
-- Name: renew_merchant_sync_lease(uuid, text, bigint, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.renew_merchant_sync_lease(p_job_id uuid, p_lease_owner text, p_fencing_token bigint, p_lease_seconds integer DEFAULT 120) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
    v_raw_claims TEXT;
    v_jwt_role TEXT;
    v_pg_role TEXT;
    v_provider TEXT;
    v_job_type TEXT;
    v_job public.merchant_sync_jobs%ROWTYPE;
    v_now TIMESTAMPTZ;
    v_lease_secs INTEGER := GREATEST(30, LEAST(900, COALESCE(p_lease_seconds, 120)));
    v_rows INTEGER := 0;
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

    IF p_job_id IS NULL OR NULLIF(btrim(p_lease_owner), '') IS NULL OR p_fencing_token IS NULL OR p_fencing_token <= 0 THEN
        RETURN false;
    END IF;

    SELECT provider, job_type
    INTO v_provider, v_job_type
    FROM public.merchant_sync_jobs
    WHERE id = p_job_id;

    IF NOT FOUND THEN
        RETURN false;
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext(v_provider || ':' || v_job_type));

    SELECT *
    INTO v_job
    FROM public.merchant_sync_jobs
    WHERE id = p_job_id
    FOR UPDATE;

    v_now := clock_timestamp();

    IF v_job.id IS NULL
       OR v_job.status <> 'running'
       OR v_job.lease_owner IS DISTINCT FROM p_lease_owner
       OR v_job.fencing_token <> p_fencing_token
       OR v_job.lease_expires_at IS NULL
       OR v_job.lease_expires_at <= v_now THEN
        RETURN false;
    END IF;

    UPDATE public.merchant_sync_jobs
    SET lease_expires_at = v_now + make_interval(secs => v_lease_secs)
    WHERE id = p_job_id
      AND status = 'running'
      AND lease_owner = p_lease_owner
      AND fencing_token = p_fencing_token
      AND lease_expires_at IS NOT NULL
      AND lease_expires_at > v_now;

    GET DIAGNOSTICS v_rows = ROW_COUNT;
    RETURN (v_rows = 1);
END;
$$;


--
-- Name: reservar_numeros_rifa(integer, integer[], text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.reservar_numeros_rifa(id_rifa_param integer, numeros_escolhidos_param integer[], nome_cliente_param text, telefone_param text) RETURNS TABLE(participante_id bigint, status text)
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


--
-- Name: set_merchant_3_updated_at(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.set_merchant_3_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
    NEW.updated_at = clock_timestamp();
    RETURN NEW;
END;
$$;


--
-- Name: set_produtos_updated_at(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.set_produtos_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN NEW.updated_at = now(); RETURN NEW; END; $$;


--
-- Name: set_shipping_policies_updated_at(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.set_shipping_policies_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$;


--
-- Name: analytics_daily_metrics; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.analytics_daily_metrics (
    id bigint NOT NULL,
    date date NOT NULL,
    total_sessions integer DEFAULT 0 NOT NULL,
    total_page_views integer DEFAULT 0 NOT NULL,
    total_duration numeric DEFAULT 0 NOT NULL,
    unique_users integer DEFAULT 0 NOT NULL,
    bounce_rate numeric DEFAULT 0 NOT NULL,
    device_types jsonb DEFAULT '{}'::jsonb NOT NULL,
    top_pages jsonb DEFAULT '{}'::jsonb NOT NULL,
    conversion_rate numeric DEFAULT 0 NOT NULL,
    avg_session_duration numeric DEFAULT 0 NOT NULL,
    total_revenue numeric(10,2) DEFAULT 0 NOT NULL
);


--
-- Name: analytics_daily_metrics_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.analytics_daily_metrics_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: analytics_daily_metrics_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.analytics_daily_metrics_id_seq OWNED BY public.analytics_daily_metrics.id;


--
-- Name: analytics_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.analytics_events (
    id bigint NOT NULL,
    session_id text NOT NULL,
    event_type text NOT NULL,
    event_category text NOT NULL,
    event_action text NOT NULL,
    event_label text,
    event_value numeric(10,2) DEFAULT 0,
    custom_parameters jsonb DEFAULT '{}'::jsonb,
    "timestamp" timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL,
    created_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL
);


--
-- Name: analytics_events_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.analytics_events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: analytics_events_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.analytics_events_id_seq OWNED BY public.analytics_events.id;


--
-- Name: analytics_sessions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.analytics_sessions (
    id bigint NOT NULL,
    session_id text NOT NULL,
    created_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL,
    start_time timestamp with time zone NOT NULL,
    end_time timestamp with time zone NOT NULL,
    duration integer DEFAULT 0 NOT NULL,
    page_views integer DEFAULT 1 NOT NULL,
    user_agent text,
    referrer text,
    device_type text,
    screen_resolution text,
    timezone text
);


--
-- Name: analytics_sessions_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.analytics_sessions_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: analytics_sessions_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.analytics_sessions_id_seq OWNED BY public.analytics_sessions.id;


--
-- Name: audit_logs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.audit_logs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    actor text NOT NULL,
    action text NOT NULL,
    entity_type text NOT NULL,
    entity_id text,
    before_state jsonb,
    after_state jsonb,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: TABLE audit_logs; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.audit_logs IS '[Merchant 3.0 Alpha.3] Sanitized administrative audit trail';


--
-- Name: b2b_assets; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.b2b_assets (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    section text NOT NULL,
    title text,
    url text NOT NULL,
    secondary_url text,
    created_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL
);


--
-- Name: campanhas; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.campanhas (
    id bigint NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    nome_campanha text,
    banner_imagem_url text,
    banner_link text,
    cor_fundo_site text,
    cor_texto_principal text,
    cor_destaque_botoes text,
    aviso_deslizante_texto text,
    banner_url text,
    cor_fundo text,
    cor_texto text,
    cor_destaque text,
    nome text,
    data_inicio timestamp with time zone,
    data_fim timestamp with time zone,
    tipo_desconto text,
    valor_desconto numeric(10,2) DEFAULT NULL::numeric,
    produtos_aplicaveis bigint[] DEFAULT '{}'::bigint[],
    aplicar_em_todos boolean DEFAULT false,
    produtos_descontos jsonb DEFAULT '[]'::jsonb,
    CONSTRAINT campanhas_tipo_desconto_check CHECK (((tipo_desconto IS NULL) OR (tipo_desconto = ANY (ARRAY['percentual'::text, 'fixo'::text]))))
);


--
-- Name: COLUMN campanhas.data_inicio; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.campanhas.data_inicio IS 'Data/hora de início da campanha promocional';


--
-- Name: COLUMN campanhas.data_fim; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.campanhas.data_fim IS 'Data/hora de término da campanha promocional';


--
-- Name: COLUMN campanhas.tipo_desconto; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.campanhas.tipo_desconto IS 'Tipo de desconto aplicado pela campanha: percentual ou fixo';


--
-- Name: COLUMN campanhas.valor_desconto; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.campanhas.valor_desconto IS 'Valor nominal ou porcentagem do desconto da campanha';


--
-- Name: COLUMN campanhas.produtos_aplicaveis; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.campanhas.produtos_aplicaveis IS 'Array de IDs de produtos elegíveis ao desconto da campanha';


--
-- Name: COLUMN campanhas.aplicar_em_todos; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.campanhas.aplicar_em_todos IS 'Flag indicando se a campanha aplica o desconto em todos os produtos da loja';


--
-- Name: COLUMN campanhas.produtos_descontos; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.campanhas.produtos_descontos IS 'Array JSON com regras de desconto individuais por produto: [{ produto_id, tipo, valor }]';


--
-- Name: campanhas_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.campanhas ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME public.campanhas_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: categorias; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.categorias (
    id bigint NOT NULL,
    nome text NOT NULL,
    created_at timestamp with time zone DEFAULT now()
);


--
-- Name: categorias_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.categorias ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME public.categorias_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: configuracoes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.configuracoes (
    chave text NOT NULL,
    valor text,
    descricao text
);


--
-- Name: configuracoes_site; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.configuracoes_site (
    id integer NOT NULL,
    campanha_ativa_id bigint,
    notificacoes_push_ativas boolean DEFAULT false,
    cep_origem character varying(9),
    superfrete_token text,
    correios_usuario character varying(255),
    correios_senha character varying(255),
    frete_ativo boolean DEFAULT true,
    updated_at timestamp with time zone DEFAULT now()
);


--
-- Name: COLUMN configuracoes_site.superfrete_token; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.configuracoes_site.superfrete_token IS '[SECURITY HOTFIX 1.0] Credencial privada/legada restrita a service_role. Preferir process.env.SUPERFRETE_TOKEN.';


--
-- Name: COLUMN configuracoes_site.correios_usuario; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.configuracoes_site.correios_usuario IS '[SECURITY HOTFIX 1.0] Credencial privada/legada restrita a service_role. Preferir secrets de servidor.';


--
-- Name: COLUMN configuracoes_site.correios_senha; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.configuracoes_site.correios_senha IS '[SECURITY HOTFIX 1.0] Credencial privada/legada restrita a service_role. Preferir secrets de servidor.';


--
-- Name: configuracoes_site_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.configuracoes_site ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME public.configuracoes_site_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: configuracoes_site_publica; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.configuracoes_site_publica WITH (security_invoker='true') AS
 SELECT id,
    campanha_ativa_id,
    notificacoes_push_ativas,
    frete_ativo,
    updated_at
   FROM public.configuracoes_site;


--
-- Name: cupons; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cupons (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    codigo text,
    tipo_desconto text,
    valor_desconto numeric,
    tipo_aplicacao text,
    data_validade timestamp with time zone,
    limite_uso integer,
    usos_atuais integer DEFAULT 0,
    ativo boolean DEFAULT true,
    produtos_aplicaveis text[],
    metodos_pagamento_aplicaveis text[],
    metodo_pagamento_restrito text,
    CONSTRAINT cupons_metodo_pagamento_restrito_check CHECK ((metodo_pagamento_restrito = ANY (ARRAY['pix'::text, 'cartao_credito'::text])))
);


--
-- Name: galeria_b2b; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.galeria_b2b (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    url text NOT NULL,
    ordem integer DEFAULT 0,
    created_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL
);


--
-- Name: merchant_integrations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.merchant_integrations (
    provider text NOT NULL,
    enabled boolean DEFAULT false NOT NULL,
    sync_mode text DEFAULT 'xml_primary_api_readonly'::text NOT NULL,
    merchant_account_id text,
    data_source_id text,
    gsc_site_url text,
    ga4_property_id text,
    config jsonb DEFAULT '{}'::jsonb NOT NULL,
    last_fencing_token bigint DEFAULT 0 NOT NULL,
    last_synced_account_id text,
    last_sync_at timestamp with time zone,
    last_error text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT chk_merchant_integrations_provider CHECK ((provider = ANY (ARRAY['google_merchant'::text, 'google_search_console'::text, 'google_analytics'::text, 'superfrete'::text]))),
    CONSTRAINT chk_merchant_integrations_sync_mode CHECK ((sync_mode = ANY (ARRAY['xml_primary_api_readonly'::text, 'xml_primary_api_supplemental'::text, 'api_primary'::text])))
);


--
-- Name: TABLE merchant_integrations; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.merchant_integrations IS '[Merchant 3.0 Alpha.3] External API configuration, fencing watermark and sync_mode governance (never stores secrets)';


--
-- Name: merchant_issues; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.merchant_issues (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    produto_id integer,
    scope_key text NOT NULL,
    account_id text DEFAULT ''::text NOT NULL,
    reporting_context text DEFAULT 'GENERAL'::text NOT NULL,
    issue_key text NOT NULL,
    source text NOT NULL,
    code text NOT NULL,
    severity text NOT NULL,
    attribute text,
    title text NOT NULL,
    detail text,
    resolution_hint text,
    status text DEFAULT 'open'::text NOT NULL,
    fencing_token bigint DEFAULT 0 NOT NULL,
    first_seen_at timestamp with time zone DEFAULT now() NOT NULL,
    last_seen_at timestamp with time zone DEFAULT now() NOT NULL,
    resolved_at timestamp with time zone,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT chk_merchant_issues_scope_key CHECK ((scope_key = COALESCE((produto_id)::text, 'global'::text))),
    CONSTRAINT chk_merchant_issues_severity CHECK ((severity = ANY (ARRAY['error'::text, 'warning'::text, 'info'::text]))),
    CONSTRAINT chk_merchant_issues_source CHECK ((source = ANY (ARRAY['local_audit'::text, 'google_merchant_api'::text, 'search_console'::text, 'commerce_readiness'::text]))),
    CONSTRAINT chk_merchant_issues_status CHECK ((status = ANY (ARRAY['open'::text, 'resolved'::text, 'ignored'::text])))
);


--
-- Name: TABLE merchant_issues; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.merchant_issues IS '[Merchant 3.0 Alpha.3] Unified diagnostic issues with NULL-safe scope_key and account/destination/attribute-aware uniqueness';


--
-- Name: merchant_product_status; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.merchant_product_status (
    produto_id integer NOT NULL,
    account_id text DEFAULT ''::text NOT NULL,
    google_offer_id text NOT NULL,
    google_product_name text,
    approval_status text DEFAULT 'unknown'::text NOT NULL,
    destination_statuses jsonb DEFAULT '[]'::jsonb NOT NULL,
    item_issues_count integer DEFAULT 0 NOT NULL,
    fencing_token bigint DEFAULT 0 NOT NULL,
    last_synced_hash text,
    last_google_sync_at timestamp with time zone,
    raw_status_summary jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT chk_merchant_product_status_approval CHECK ((approval_status = ANY (ARRAY['approved'::text, 'disapproved'::text, 'pending'::text, 'limited'::text, 'unknown'::text]))),
    CONSTRAINT chk_merchant_product_status_issues_count CHECK ((item_issues_count >= 0))
);


--
-- Name: TABLE merchant_product_status; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.merchant_product_status IS '[Merchant 3.0 Alpha.3] Official product status mirror retrieved read-only from Google Merchant API v1';


--
-- Name: merchant_sync_fencing_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.merchant_sync_fencing_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: notificacoes_push_queue; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.notificacoes_push_queue (
    id bigint NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    titulo text,
    mensagem text,
    link text,
    status text,
    origem text,
    link_url text
);


--
-- Name: notificacoes_push_queue_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.notificacoes_push_queue ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME public.notificacoes_push_queue_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: participantes_rifa; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.participantes_rifa (
    id bigint NOT NULL,
    created_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL,
    rifa_id bigint NOT NULL,
    nome text NOT NULL,
    telefone text NOT NULL,
    numeros_escolhidos integer[] NOT NULL,
    status_pagamento text DEFAULT 'pendente'::text NOT NULL,
    total_pago numeric NOT NULL,
    payment_id text,
    payment_url text,
    payment_method text,
    CONSTRAINT participantes_rifa_status_pagamento_check CHECK ((status_pagamento = ANY (ARRAY['pendente'::text, 'pago'::text, 'cancelado'::text])))
);


--
-- Name: participantes_rifa_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.participantes_rifa ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME public.participantes_rifa_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: pedidos; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.pedidos (
    id bigint NOT NULL,
    created_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL,
    codigo_pedido text,
    cliente_nome text NOT NULL,
    cliente_email text,
    cliente_telefone text NOT NULL,
    endereco_entrega jsonb,
    itens jsonb NOT NULL,
    subtotal numeric(10,2) NOT NULL,
    desconto numeric(10,2) DEFAULT 0,
    frete numeric(10,2) DEFAULT 0,
    total numeric(10,2) NOT NULL,
    metodo_pagamento text NOT NULL,
    status_pagamento text DEFAULT 'pendente'::text NOT NULL,
    cupom_aplicado text
);


--
-- Name: pedidos_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.pedidos_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: pedidos_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.pedidos_id_seq OWNED BY public.pedidos.id;


--
-- Name: premios; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.premios (
    id bigint NOT NULL,
    created_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL,
    rifa_id bigint NOT NULL,
    ordem integer NOT NULL,
    descricao text NOT NULL,
    imagem_url text,
    vencedor_nome text,
    vencedor_numero integer,
    vencedor_telefone text
);


--
-- Name: premios_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.premios ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME public.premios_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: produtos; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.produtos (
    id bigint NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    nome text,
    preco numeric,
    "emEstoque" boolean DEFAULT true,
    imagens text[],
    descricao text,
    video text,
    variants jsonb,
    preco_promocional numeric,
    media_urls text[],
    tags text[],
    categoria_id bigint,
    destaque_novo_ate timestamp with time zone,
    produtos_relacionados_ids bigint[],
    em_estoque boolean DEFAULT true,
    slug text,
    technical_specs text,
    peso numeric DEFAULT 0.3,
    largura numeric DEFAULT 11.0,
    altura numeric DEFAULT 2.0,
    comprimento numeric DEFAULT 16.0,
    preco_pix numeric,
    inicio_promocao timestamp with time zone,
    fim_promocao timestamp with time zone,
    updated_at timestamp with time zone DEFAULT now(),
    brand text,
    gtin text,
    mpn text,
    identifier_exists boolean,
    condition text DEFAULT 'new'::text,
    manufacturer text,
    google_product_category text,
    product_type text,
    merchant_title text,
    merchant_description text,
    merchant_enabled boolean DEFAULT true NOT NULL,
    merchant_image_url text,
    availability text,
    availability_date timestamp with time zone,
    min_handling_time integer,
    max_handling_time integer,
    shipping_label text,
    color text,
    size text,
    gender text,
    age_group text,
    material text,
    pattern text,
    item_group_id text,
    weight numeric(10,3),
    custom_label_0 text,
    custom_label_1 text,
    custom_label_2 text,
    custom_label_3 text,
    custom_label_4 text,
    shipping_mode text DEFAULT 'manual'::text,
    shipping_rate numeric(10,2),
    shipping_length numeric(10,2),
    shipping_width numeric(10,2),
    shipping_height numeric(10,2),
    min_transit_time integer,
    max_transit_time integer,
    shipping_policy_id uuid,
    CONSTRAINT chk_produtos_age_group CHECK (((age_group IS NULL) OR (age_group = ANY (ARRAY['newborn'::text, 'infant'::text, 'toddler'::text, 'kids'::text, 'adult'::text])))),
    CONSTRAINT chk_produtos_availability CHECK (((availability IS NULL) OR (availability = ANY (ARRAY['in_stock'::text, 'out_of_stock'::text, 'preorder'::text, 'backorder'::text])))),
    CONSTRAINT chk_produtos_condition CHECK (((condition IS NULL) OR (condition = ANY (ARRAY['new'::text, 'refurbished'::text, 'used'::text])))),
    CONSTRAINT chk_produtos_gender CHECK (((gender IS NULL) OR (gender = ANY (ARRAY['male'::text, 'female'::text, 'unisex'::text])))),
    CONSTRAINT chk_produtos_handling_time_range CHECK ((((min_handling_time IS NULL) OR ((min_handling_time >= 0) AND (min_handling_time <= 365))) AND ((max_handling_time IS NULL) OR ((max_handling_time >= 0) AND (max_handling_time <= 365))) AND ((min_handling_time IS NULL) OR (max_handling_time IS NULL) OR (min_handling_time <= max_handling_time)))),
    CONSTRAINT chk_produtos_shipping_dimensions_positive CHECK ((((shipping_length IS NULL) OR (shipping_length > (0)::numeric)) AND ((shipping_width IS NULL) OR (shipping_width > (0)::numeric)) AND ((shipping_height IS NULL) OR (shipping_height > (0)::numeric)))),
    CONSTRAINT chk_produtos_shipping_mode CHECK (((shipping_mode IS NULL) OR (shipping_mode = ANY (ARRAY['manual'::text, 'fixed'::text, 'free'::text, 'calculated'::text])))),
    CONSTRAINT chk_produtos_shipping_rate_non_negative CHECK (((shipping_rate IS NULL) OR (shipping_rate >= (0)::numeric))),
    CONSTRAINT chk_produtos_transit_time_range CHECK ((((min_transit_time IS NULL) OR ((min_transit_time >= 0) AND (min_transit_time <= 365))) AND ((max_transit_time IS NULL) OR ((max_transit_time >= 0) AND (max_transit_time <= 365))) AND ((min_transit_time IS NULL) OR (max_transit_time IS NULL) OR (min_transit_time <= max_transit_time)))),
    CONSTRAINT chk_produtos_weight_positive CHECK (((weight IS NULL) OR (weight > (0)::numeric)))
);


--
-- Name: COLUMN produtos.peso; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.produtos.peso IS 'Peso do produto em KG para cálculo de frete';


--
-- Name: COLUMN produtos.largura; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.produtos.largura IS 'Largura da embalagem em CM (Mínimo 11)';


--
-- Name: COLUMN produtos.altura; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.produtos.altura IS 'Altura da embalagem em CM (Mínimo 2)';


--
-- Name: COLUMN produtos.comprimento; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.produtos.comprimento IS 'Comprimento da embalagem em CM (Mínimo 16)';


--
-- Name: COLUMN produtos.inicio_promocao; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.produtos.inicio_promocao IS 'Data/hora de início da vigência do preço promocional';


--
-- Name: COLUMN produtos.fim_promocao; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.produtos.fim_promocao IS 'Data/hora de término da vigência do preço promocional';


--
-- Name: COLUMN produtos.brand; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.produtos.brand IS '[Merchant Identity] Product brand name';


--
-- Name: COLUMN produtos.gtin; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.produtos.gtin IS '[Merchant Identity] Global Trade Item Number (EAN/UPC/ISBN)';


--
-- Name: COLUMN produtos.mpn; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.produtos.mpn IS '[Merchant Identity] Manufacturer Part Number';


--
-- Name: COLUMN produtos.identifier_exists; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.produtos.identifier_exists IS '[Merchant Identity] Override for identifier_exists (NULL = auto, true/false = explicit)';


--
-- Name: COLUMN produtos.condition; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.produtos.condition IS '[Merchant Identity] Product condition: new, refurbished, or used';


--
-- Name: COLUMN produtos.manufacturer; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.produtos.manufacturer IS '[Merchant Identity] Product manufacturer name';


--
-- Name: COLUMN produtos.google_product_category; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.produtos.google_product_category IS '[Merchant Identity] Google product taxonomy category ID or path';


--
-- Name: COLUMN produtos.product_type; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.produtos.product_type IS '[Merchant Identity] Store-defined product category path';


--
-- Name: COLUMN produtos.merchant_title; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.produtos.merchant_title IS '[Merchant Commercial] Custom title override for Google Merchant feed';


--
-- Name: COLUMN produtos.merchant_description; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.produtos.merchant_description IS '[Merchant Commercial] Custom description override for Google Merchant feed';


--
-- Name: COLUMN produtos.merchant_enabled; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.produtos.merchant_enabled IS '[Merchant Commercial] Whether product is eligible for Merchant feed export';


--
-- Name: COLUMN produtos.merchant_image_url; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.produtos.merchant_image_url IS '[Merchant Commercial] Custom primary image URL override for Merchant feed';


--
-- Name: COLUMN produtos.availability; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.produtos.availability IS '[Merchant Commercial] Explicit availability override: in_stock, out_of_stock, preorder, backorder';


--
-- Name: COLUMN produtos.availability_date; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.produtos.availability_date IS '[Merchant Commercial] Restock or release date for preorder/backorder items';


--
-- Name: COLUMN produtos.min_handling_time; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.produtos.min_handling_time IS '[Merchant Commercial] Minimum order handling time in days (0-365)';


--
-- Name: COLUMN produtos.max_handling_time; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.produtos.max_handling_time IS '[Merchant Commercial] Maximum order handling time in days (0-365)';


--
-- Name: COLUMN produtos.shipping_label; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.produtos.shipping_label IS '[Merchant Commercial] Google Merchant shipping rule label';


--
-- Name: COLUMN produtos.color; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.produtos.color IS '[Merchant Attributes] Primary color attribute';


--
-- Name: COLUMN produtos.size; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.produtos.size IS '[Merchant Attributes] Size attribute';


--
-- Name: COLUMN produtos.gender; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.produtos.gender IS '[Merchant Attributes] Target gender: male, female, or unisex';


--
-- Name: COLUMN produtos.age_group; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.produtos.age_group IS '[Merchant Attributes] Target age group: newborn, infant, toddler, kids, or adult';


--
-- Name: COLUMN produtos.material; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.produtos.material IS '[Merchant Attributes] Primary material attribute';


--
-- Name: COLUMN produtos.pattern; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.produtos.pattern IS '[Merchant Attributes] Pattern or graphic print attribute';


--
-- Name: COLUMN produtos.item_group_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.produtos.item_group_id IS '[Merchant Attributes] Variant group identifier linking product variations';


--
-- Name: COLUMN produtos.weight; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.produtos.weight IS '[Merchant Attributes] Shipping weight in kilograms (positive)';


--
-- Name: COLUMN produtos.custom_label_0; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.produtos.custom_label_0 IS '[Merchant Custom Labels] Strategic campaign custom label 0';


--
-- Name: COLUMN produtos.custom_label_1; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.produtos.custom_label_1 IS '[Merchant Custom Labels] Strategic campaign custom label 1';


--
-- Name: COLUMN produtos.custom_label_2; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.produtos.custom_label_2 IS '[Merchant Custom Labels] Strategic campaign custom label 2';


--
-- Name: COLUMN produtos.custom_label_3; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.produtos.custom_label_3 IS '[Merchant Custom Labels] Strategic campaign custom label 3';


--
-- Name: COLUMN produtos.custom_label_4; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.produtos.custom_label_4 IS '[Merchant Custom Labels] Strategic campaign custom label 4';


--
-- Name: COLUMN produtos.shipping_mode; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.produtos.shipping_mode IS '[Merchant Logistics] Shipping calculation mode: manual, fixed, free, or calculated';


--
-- Name: COLUMN produtos.shipping_rate; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.produtos.shipping_rate IS '[Merchant Logistics] Product-level flat shipping rate in BRL (non-negative)';


--
-- Name: COLUMN produtos.shipping_length; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.produtos.shipping_length IS '[Merchant Logistics] Package length in centimeters (positive)';


--
-- Name: COLUMN produtos.shipping_width; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.produtos.shipping_width IS '[Merchant Logistics] Package width in centimeters (positive)';


--
-- Name: COLUMN produtos.shipping_height; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.produtos.shipping_height IS '[Merchant Logistics] Package height in centimeters (positive)';


--
-- Name: COLUMN produtos.min_transit_time; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.produtos.min_transit_time IS '[Merchant Logistics] Minimum carrier transit time in days (0-365)';


--
-- Name: COLUMN produtos.max_transit_time; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.produtos.max_transit_time IS '[Merchant Logistics] Maximum carrier transit time in days (0-365)';


--
-- Name: COLUMN produtos.shipping_policy_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.produtos.shipping_policy_id IS '[Merchant Logistics] Optional FK to reusable public.shipping_policies (internal service_role only)';


--
-- Name: produtos_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.produtos ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME public.produtos_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: push_subscriptions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.push_subscriptions (
    id bigint NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    endpoint text,
    keys jsonb,
    user_agent text,
    user_id uuid
);


--
-- Name: push_subscriptions_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.push_subscriptions ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME public.push_subscriptions_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: rifas; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.rifas (
    id bigint NOT NULL,
    created_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL,
    nome_premio text NOT NULL,
    descricao text NOT NULL,
    preco_numero numeric NOT NULL,
    total_numeros integer NOT NULL,
    status text DEFAULT 'ativa'::text NOT NULL,
    imagem_premio_url text,
    data_sorteio timestamp with time zone,
    numeros_vendidos integer[] DEFAULT '{}'::integer[],
    numeros_reservados integer[] DEFAULT '{}'::integer[],
    numero_vencedor integer,
    CONSTRAINT rifas_status_check CHECK ((status = ANY (ARRAY['ativa'::text, 'pausada'::text, 'finalizada'::text, 'cancelada'::text])))
);


--
-- Name: rifas_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.rifas ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME public.rifas_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: shipping_policies; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.shipping_policies (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    shipping_label text NOT NULL,
    shipping_mode text DEFAULT 'manual'::text NOT NULL,
    default_rate numeric(10,2),
    default_min_transit_time integer,
    default_max_transit_time integer,
    regional_rates jsonb DEFAULT '[]'::jsonb NOT NULL,
    notes text,
    active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT chk_shipping_policies_mode CHECK ((shipping_mode = ANY (ARRAY['manual'::text, 'fixed'::text, 'free'::text, 'calculated'::text]))),
    CONSTRAINT chk_shipping_policies_rate CHECK (((default_rate IS NULL) OR (default_rate >= (0)::numeric))),
    CONSTRAINT chk_shipping_policies_transit CHECK ((((default_min_transit_time IS NULL) OR ((default_min_transit_time >= 0) AND (default_min_transit_time <= 365))) AND ((default_max_transit_time IS NULL) OR ((default_max_transit_time >= 0) AND (default_max_transit_time <= 365))) AND ((default_min_transit_time IS NULL) OR (default_max_transit_time IS NULL) OR (default_min_transit_time <= default_max_transit_time))))
);


--
-- Name: TABLE shipping_policies; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.shipping_policies IS '[Merchant 2.1] Reusable regional shipping policies keyed by shipping_label';


--
-- Name: COLUMN shipping_policies.regional_rates; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.shipping_policies.regional_rates IS '[Merchant 2.1] JSONB array of { region, rate, min_transit_time, max_transit_time, notes }';


--
-- Name: analytics_daily_metrics id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.analytics_daily_metrics ALTER COLUMN id SET DEFAULT nextval('public.analytics_daily_metrics_id_seq'::regclass);


--
-- Name: analytics_events id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.analytics_events ALTER COLUMN id SET DEFAULT nextval('public.analytics_events_id_seq'::regclass);


--
-- Name: analytics_sessions id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.analytics_sessions ALTER COLUMN id SET DEFAULT nextval('public.analytics_sessions_id_seq'::regclass);


--
-- Name: pedidos id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pedidos ALTER COLUMN id SET DEFAULT nextval('public.pedidos_id_seq'::regclass);


--
-- Name: analytics_daily_metrics analytics_daily_metrics_date_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.analytics_daily_metrics
    ADD CONSTRAINT analytics_daily_metrics_date_key UNIQUE (date);


--
-- Name: analytics_daily_metrics analytics_daily_metrics_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.analytics_daily_metrics
    ADD CONSTRAINT analytics_daily_metrics_pkey PRIMARY KEY (id);


--
-- Name: analytics_events analytics_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.analytics_events
    ADD CONSTRAINT analytics_events_pkey PRIMARY KEY (id);


--
-- Name: analytics_sessions analytics_sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.analytics_sessions
    ADD CONSTRAINT analytics_sessions_pkey PRIMARY KEY (id);


--
-- Name: analytics_sessions analytics_sessions_session_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.analytics_sessions
    ADD CONSTRAINT analytics_sessions_session_id_key UNIQUE (session_id);


--
-- Name: audit_logs audit_logs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_logs
    ADD CONSTRAINT audit_logs_pkey PRIMARY KEY (id);


--
-- Name: b2b_assets b2b_assets_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.b2b_assets
    ADD CONSTRAINT b2b_assets_pkey PRIMARY KEY (id);


--
-- Name: campanhas campanhas_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.campanhas
    ADD CONSTRAINT campanhas_pkey PRIMARY KEY (id);


--
-- Name: categorias categorias_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.categorias
    ADD CONSTRAINT categorias_pkey PRIMARY KEY (id);


--
-- Name: configuracoes configuracoes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.configuracoes
    ADD CONSTRAINT configuracoes_pkey PRIMARY KEY (chave);


--
-- Name: configuracoes_site configuracoes_site_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.configuracoes_site
    ADD CONSTRAINT configuracoes_site_pkey PRIMARY KEY (id);


--
-- Name: cupons cupons_codigo_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cupons
    ADD CONSTRAINT cupons_codigo_key UNIQUE (codigo);


--
-- Name: cupons cupons_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cupons
    ADD CONSTRAINT cupons_pkey PRIMARY KEY (id);


--
-- Name: galeria_b2b galeria_b2b_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.galeria_b2b
    ADD CONSTRAINT galeria_b2b_pkey PRIMARY KEY (id);


--
-- Name: merchant_integrations merchant_integrations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_integrations
    ADD CONSTRAINT merchant_integrations_pkey PRIMARY KEY (provider);


--
-- Name: merchant_issues merchant_issues_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_issues
    ADD CONSTRAINT merchant_issues_pkey PRIMARY KEY (id);


--
-- Name: merchant_product_status merchant_product_status_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_product_status
    ADD CONSTRAINT merchant_product_status_pkey PRIMARY KEY (produto_id);


--
-- Name: merchant_sync_jobs merchant_sync_jobs_idempotency_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_sync_jobs
    ADD CONSTRAINT merchant_sync_jobs_idempotency_key_key UNIQUE (idempotency_key);


--
-- Name: merchant_sync_jobs merchant_sync_jobs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_sync_jobs
    ADD CONSTRAINT merchant_sync_jobs_pkey PRIMARY KEY (id);


--
-- Name: notificacoes_push_queue notificacoes_push_queue_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notificacoes_push_queue
    ADD CONSTRAINT notificacoes_push_queue_pkey PRIMARY KEY (id);


--
-- Name: participantes_rifa participantes_rifa_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.participantes_rifa
    ADD CONSTRAINT participantes_rifa_pkey PRIMARY KEY (id);


--
-- Name: pedidos pedidos_codigo_pedido_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pedidos
    ADD CONSTRAINT pedidos_codigo_pedido_key UNIQUE (codigo_pedido);


--
-- Name: pedidos pedidos_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pedidos
    ADD CONSTRAINT pedidos_pkey PRIMARY KEY (id);


--
-- Name: premios premios_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.premios
    ADD CONSTRAINT premios_pkey PRIMARY KEY (id);


--
-- Name: produtos produtos_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.produtos
    ADD CONSTRAINT produtos_pkey PRIMARY KEY (id);


--
-- Name: produtos produtos_slug_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.produtos
    ADD CONSTRAINT produtos_slug_key UNIQUE (slug);


--
-- Name: push_subscriptions push_subscriptions_endpoint_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.push_subscriptions
    ADD CONSTRAINT push_subscriptions_endpoint_key UNIQUE (endpoint);


--
-- Name: push_subscriptions push_subscriptions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.push_subscriptions
    ADD CONSTRAINT push_subscriptions_pkey PRIMARY KEY (id);


--
-- Name: rifas rifas_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rifas
    ADD CONSTRAINT rifas_pkey PRIMARY KEY (id);


--
-- Name: shipping_policies shipping_policies_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shipping_policies
    ADD CONSTRAINT shipping_policies_pkey PRIMARY KEY (id);


--
-- Name: shipping_policies shipping_policies_shipping_label_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shipping_policies
    ADD CONSTRAINT shipping_policies_shipping_label_key UNIQUE (shipping_label);


--
-- Name: merchant_issues uq_merchant_issues_source_issue_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_issues
    ADD CONSTRAINT uq_merchant_issues_source_issue_key UNIQUE (source, issue_key);


--
-- Name: idx_analytics_daily_date; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_analytics_daily_date ON public.analytics_daily_metrics USING btree (date);


--
-- Name: idx_analytics_events_session; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_analytics_events_session ON public.analytics_events USING btree (session_id);


--
-- Name: idx_audit_logs_action; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_audit_logs_action ON public.audit_logs USING btree (action);


--
-- Name: idx_audit_logs_created_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_audit_logs_created_at ON public.audit_logs USING btree (created_at DESC);


--
-- Name: idx_audit_logs_entity; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_audit_logs_entity ON public.audit_logs USING btree (entity_type, entity_id);


--
-- Name: idx_campanhas_datas; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_campanhas_datas ON public.campanhas USING btree (data_inicio, data_fim);


--
-- Name: idx_cupons_codigo; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_cupons_codigo ON public.cupons USING btree (codigo);


--
-- Name: idx_merchant_issues_account_source_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_merchant_issues_account_source_status ON public.merchant_issues USING btree (account_id, source, status);


--
-- Name: idx_merchant_issues_produto_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_merchant_issues_produto_id ON public.merchant_issues USING btree (produto_id) WHERE (produto_id IS NOT NULL);


--
-- Name: idx_merchant_issues_source_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_merchant_issues_source_status ON public.merchant_issues USING btree (source, status);


--
-- Name: idx_merchant_issues_status_severity; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_merchant_issues_status_severity ON public.merchant_issues USING btree (status, severity);


--
-- Name: idx_merchant_product_status_account_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_merchant_product_status_account_id ON public.merchant_product_status USING btree (account_id);


--
-- Name: idx_merchant_product_status_approval; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_merchant_product_status_approval ON public.merchant_product_status USING btree (approval_status);


--
-- Name: idx_merchant_product_status_offer_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_merchant_product_status_offer_id ON public.merchant_product_status USING btree (google_offer_id);


--
-- Name: idx_merchant_sync_jobs_active_lock; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_merchant_sync_jobs_active_lock ON public.merchant_sync_jobs USING btree (provider, job_type) WHERE (status = 'running'::text);


--
-- Name: idx_merchant_sync_jobs_provider_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_merchant_sync_jobs_provider_created ON public.merchant_sync_jobs USING btree (provider, created_at DESC);


--
-- Name: idx_merchant_sync_jobs_running_lease; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_merchant_sync_jobs_running_lease ON public.merchant_sync_jobs USING btree (lease_expires_at) WHERE (status = 'running'::text);


--
-- Name: idx_merchant_sync_jobs_status_next_run; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_merchant_sync_jobs_status_next_run ON public.merchant_sync_jobs USING btree (status, next_run_at);


--
-- Name: idx_participantes_rifa; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_participantes_rifa ON public.participantes_rifa USING btree (rifa_id, status_pagamento);


--
-- Name: idx_premios_rifa_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_premios_rifa_id ON public.premios USING btree (rifa_id, ordem);


--
-- Name: idx_produtos_categoria; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_produtos_categoria ON public.produtos USING btree (categoria_id);


--
-- Name: idx_produtos_em_estoque; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_produtos_em_estoque ON public.produtos USING btree (em_estoque);


--
-- Name: idx_produtos_merchant_enabled; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_produtos_merchant_enabled ON public.produtos USING btree (merchant_enabled) WHERE (merchant_enabled = true);


--
-- Name: idx_produtos_promocao_datas; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_produtos_promocao_datas ON public.produtos USING btree (inicio_promocao, fim_promocao) WHERE (preco_promocional IS NOT NULL);


--
-- Name: idx_produtos_shipping_policy_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_produtos_shipping_policy_id ON public.produtos USING btree (shipping_policy_id) WHERE (shipping_policy_id IS NOT NULL);


--
-- Name: idx_produtos_slug; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_produtos_slug ON public.produtos USING btree (slug);


--
-- Name: idx_push_queue_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_push_queue_status ON public.notificacoes_push_queue USING btree (status);


--
-- Name: idx_push_subs_endpoint; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_push_subs_endpoint ON public.push_subscriptions USING btree (endpoint);


--
-- Name: idx_rifas_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_rifas_status ON public.rifas USING btree (status);


--
-- Name: merchant_integrations trg_merchant_integrations_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_merchant_integrations_updated_at BEFORE UPDATE ON public.merchant_integrations FOR EACH ROW EXECUTE FUNCTION public.set_merchant_3_updated_at();


--
-- Name: merchant_issues trg_merchant_issues_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_merchant_issues_updated_at BEFORE UPDATE ON public.merchant_issues FOR EACH ROW EXECUTE FUNCTION public.set_merchant_3_updated_at();


--
-- Name: merchant_product_status trg_merchant_product_status_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_merchant_product_status_updated_at BEFORE UPDATE ON public.merchant_product_status FOR EACH ROW EXECUTE FUNCTION public.set_merchant_3_updated_at();


--
-- Name: merchant_sync_jobs trg_merchant_sync_jobs_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_merchant_sync_jobs_updated_at BEFORE UPDATE ON public.merchant_sync_jobs FOR EACH ROW EXECUTE FUNCTION public.set_merchant_3_updated_at();


--
-- Name: produtos trg_produtos_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_produtos_updated_at BEFORE UPDATE ON public.produtos FOR EACH ROW EXECUTE FUNCTION public.set_produtos_updated_at();


--
-- Name: shipping_policies trg_shipping_policies_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_shipping_policies_updated_at BEFORE UPDATE ON public.shipping_policies FOR EACH ROW EXECUTE FUNCTION public.set_shipping_policies_updated_at();


--
-- Name: analytics_events analytics_events_session_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.analytics_events
    ADD CONSTRAINT analytics_events_session_id_fkey FOREIGN KEY (session_id) REFERENCES public.analytics_sessions(session_id) ON DELETE CASCADE;


--
-- Name: configuracoes_site configuracoes_site_campanha_ativa_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.configuracoes_site
    ADD CONSTRAINT configuracoes_site_campanha_ativa_id_fkey FOREIGN KEY (campanha_ativa_id) REFERENCES public.campanhas(id);


--
-- Name: merchant_issues merchant_issues_produto_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_issues
    ADD CONSTRAINT merchant_issues_produto_id_fkey FOREIGN KEY (produto_id) REFERENCES public.produtos(id) ON DELETE CASCADE;


--
-- Name: merchant_product_status merchant_product_status_produto_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchant_product_status
    ADD CONSTRAINT merchant_product_status_produto_id_fkey FOREIGN KEY (produto_id) REFERENCES public.produtos(id) ON DELETE CASCADE;


--
-- Name: participantes_rifa participantes_rifa_rifa_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.participantes_rifa
    ADD CONSTRAINT participantes_rifa_rifa_id_fkey FOREIGN KEY (rifa_id) REFERENCES public.rifas(id) ON DELETE CASCADE;


--
-- Name: premios premios_rifa_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.premios
    ADD CONSTRAINT premios_rifa_id_fkey FOREIGN KEY (rifa_id) REFERENCES public.rifas(id) ON DELETE CASCADE;


--
-- Name: produtos produtos_categoria_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.produtos
    ADD CONSTRAINT produtos_categoria_id_fkey FOREIGN KEY (categoria_id) REFERENCES public.categorias(id);


--
-- Name: produtos produtos_shipping_policy_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.produtos
    ADD CONSTRAINT produtos_shipping_policy_id_fkey FOREIGN KEY (shipping_policy_id) REFERENCES public.shipping_policies(id) ON DELETE SET NULL;


--
-- Name: push_subscriptions push_subscriptions_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.push_subscriptions
    ADD CONSTRAINT push_subscriptions_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: analytics_daily_metrics; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.analytics_daily_metrics ENABLE ROW LEVEL SECURITY;

--
-- Name: analytics_events; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.analytics_events ENABLE ROW LEVEL SECURITY;

--
-- Name: analytics_sessions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.analytics_sessions ENABLE ROW LEVEL SECURITY;

--
-- Name: audit_logs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

--
-- Name: audit_logs audit_logs_service_role_only; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY audit_logs_service_role_only ON public.audit_logs TO service_role USING (true) WITH CHECK (true);


--
-- Name: b2b_assets; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.b2b_assets ENABLE ROW LEVEL SECURITY;

--
-- Name: campanhas; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.campanhas ENABLE ROW LEVEL SECURITY;

--
-- Name: categorias; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.categorias ENABLE ROW LEVEL SECURITY;

--
-- Name: configuracoes; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.configuracoes ENABLE ROW LEVEL SECURITY;

--
-- Name: configuracoes_site; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.configuracoes_site ENABLE ROW LEVEL SECURITY;

--
-- Name: cupons; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.cupons ENABLE ROW LEVEL SECURITY;

--
-- Name: galeria_b2b; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.galeria_b2b ENABLE ROW LEVEL SECURITY;

--
-- Name: merchant_integrations; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.merchant_integrations ENABLE ROW LEVEL SECURITY;

--
-- Name: merchant_integrations merchant_integrations_service_role_only; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY merchant_integrations_service_role_only ON public.merchant_integrations TO service_role USING (true) WITH CHECK (true);


--
-- Name: merchant_issues; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.merchant_issues ENABLE ROW LEVEL SECURITY;

--
-- Name: merchant_issues merchant_issues_service_role_only; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY merchant_issues_service_role_only ON public.merchant_issues TO service_role USING (true) WITH CHECK (true);


--
-- Name: merchant_product_status; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.merchant_product_status ENABLE ROW LEVEL SECURITY;

--
-- Name: merchant_product_status merchant_product_status_service_role_only; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY merchant_product_status_service_role_only ON public.merchant_product_status TO service_role USING (true) WITH CHECK (true);


--
-- Name: merchant_sync_jobs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.merchant_sync_jobs ENABLE ROW LEVEL SECURITY;

--
-- Name: merchant_sync_jobs merchant_sync_jobs_service_role_only; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY merchant_sync_jobs_service_role_only ON public.merchant_sync_jobs TO service_role USING (true) WITH CHECK (true);


--
-- Name: notificacoes_push_queue; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.notificacoes_push_queue ENABLE ROW LEVEL SECURITY;

--
-- Name: participantes_rifa; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.participantes_rifa ENABLE ROW LEVEL SECURITY;

--
-- Name: pedidos; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.pedidos ENABLE ROW LEVEL SECURITY;

--
-- Name: premios; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.premios ENABLE ROW LEVEL SECURITY;

--
-- Name: produtos; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.produtos ENABLE ROW LEVEL SECURITY;

--
-- Name: b2b_assets public_read_b2b_assets; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY public_read_b2b_assets ON public.b2b_assets FOR SELECT TO authenticated, anon USING (true);


--
-- Name: campanhas public_read_campanhas; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY public_read_campanhas ON public.campanhas FOR SELECT TO authenticated, anon USING (true);


--
-- Name: categorias public_read_categorias; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY public_read_categorias ON public.categorias FOR SELECT TO authenticated, anon USING (true);


--
-- Name: configuracoes public_read_configuracoes_dias_novo; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY public_read_configuracoes_dias_novo ON public.configuracoes FOR SELECT TO authenticated, anon USING ((chave = 'dias_novo'::text));


--
-- Name: configuracoes_site public_read_configuracoes_site; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY public_read_configuracoes_site ON public.configuracoes_site FOR SELECT TO authenticated, anon USING (true);


--
-- Name: premios public_read_premios; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY public_read_premios ON public.premios FOR SELECT TO authenticated, anon USING (true);


--
-- Name: produtos public_read_produtos; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY public_read_produtos ON public.produtos FOR SELECT TO authenticated, anon USING (true);


--
-- Name: rifas public_read_rifas; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY public_read_rifas ON public.rifas FOR SELECT TO authenticated, anon USING (true);


--
-- Name: push_subscriptions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;

--
-- Name: configuracoes restrict_configuracoes_dias_novo; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY restrict_configuracoes_dias_novo ON public.configuracoes AS RESTRICTIVE FOR SELECT TO authenticated, anon USING ((chave = 'dias_novo'::text));


--
-- Name: rifas; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.rifas ENABLE ROW LEVEL SECURITY;

--
-- Name: shipping_policies; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.shipping_policies ENABLE ROW LEVEL SECURITY;

--
-- Name: SCHEMA public; Type: ACL; Schema: -; Owner: -
--

GRANT USAGE ON SCHEMA public TO postgres;
GRANT USAGE ON SCHEMA public TO anon;
GRANT USAGE ON SCHEMA public TO authenticated;
GRANT USAGE ON SCHEMA public TO service_role;



-- ==============================================================================
-- EXPLICIT LEAST-PRIVILEGE RESET PRIOR TO MINIMAL RECOVERY ACLs
-- Prevents default PUBLIC function EXECUTE / supabase_admin table grants on fresh installs
-- ==============================================================================
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, anon, authenticated;
DO $$
DECLARE
    v_fn RECORD;
BEGIN
    FOR v_fn IN
        SELECT p.oid::regprocedure AS sig
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
          AND p.proname NOT LIKE 'unaccent%'
    LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', v_fn.sig);
    END LOOP;
END $$;

--
-- Name: FUNCTION admin_delete_raffle(p_rifa_id integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_delete_raffle(p_rifa_id integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_delete_raffle(p_rifa_id integer) TO service_role;


--
-- Name: FUNCTION admin_draw_raffle_winner(p_rifa_id integer, p_premio_id integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_draw_raffle_winner(p_rifa_id integer, p_premio_id integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_draw_raffle_winner(p_rifa_id integer, p_premio_id integer) TO service_role;


--
-- Name: FUNCTION admin_save_raffle_with_prizes(p_raffle jsonb, p_prizes jsonb); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_save_raffle_with_prizes(p_raffle jsonb, p_prizes jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_save_raffle_with_prizes(p_raffle jsonb, p_prizes jsonb) TO service_role;


--
-- Name: FUNCTION admin_set_raffle_winner_by_number(p_rifa_id integer, p_premio_id integer, p_numero integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_set_raffle_winner_by_number(p_rifa_id integer, p_premio_id integer, p_numero integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_set_raffle_winner_by_number(p_rifa_id integer, p_premio_id integer, p_numero integer) TO service_role;


--
-- Name: FUNCTION admin_update_participant_status(p_rifa_id integer, p_participante_id integer, p_status text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_update_participant_status(p_rifa_id integer, p_participante_id integer, p_status text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_update_participant_status(p_rifa_id integer, p_participante_id integer, p_status text) TO service_role;


--
-- Name: TABLE merchant_sync_jobs; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.merchant_sync_jobs TO service_role;


--
-- Name: FUNCTION claim_merchant_sync_job(p_provider text, p_job_type text, p_lease_owner text, p_lease_seconds integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.claim_merchant_sync_job(p_provider text, p_job_type text, p_lease_owner text, p_lease_seconds integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.claim_merchant_sync_job(p_provider text, p_job_type text, p_lease_owner text, p_lease_seconds integer) TO service_role;


--
-- Name: FUNCTION cleanup_merchant_3_retention(p_jobs_days integer, p_audit_days integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.cleanup_merchant_3_retention(p_jobs_days integer, p_audit_days integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.cleanup_merchant_3_retention(p_jobs_days integer, p_audit_days integer) TO service_role;


--
-- Name: FUNCTION commit_merchant_readonly_sync_result(p_job_id uuid, p_lease_owner text, p_fencing_token bigint, p_account_id text, p_statuses jsonb, p_issues jsonb, p_reconciliation_scopes jsonb, p_result_summary jsonb); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.commit_merchant_readonly_sync_result(p_job_id uuid, p_lease_owner text, p_fencing_token bigint, p_account_id text, p_statuses jsonb, p_issues jsonb, p_reconciliation_scopes jsonb, p_result_summary jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION public.commit_merchant_readonly_sync_result(p_job_id uuid, p_lease_owner text, p_fencing_token bigint, p_account_id text, p_statuses jsonb, p_issues jsonb, p_reconciliation_scopes jsonb, p_result_summary jsonb) TO service_role;


--
-- Name: FUNCTION fail_merchant_sync_job(p_job_id uuid, p_lease_owner text, p_fencing_token bigint, p_error_message text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.fail_merchant_sync_job(p_job_id uuid, p_lease_owner text, p_fencing_token bigint, p_error_message text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.fail_merchant_sync_job(p_job_id uuid, p_lease_owner text, p_fencing_token bigint, p_error_message text) TO service_role;


--
-- Name: FUNCTION increment_coupon_usage(p_codigo text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.increment_coupon_usage(p_codigo text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.increment_coupon_usage(p_codigo text) TO service_role;


--
-- Name: FUNCTION increment_daily_metrics(p_date date, p_is_new_session boolean, p_page_views integer, p_duration integer, p_device_type text, p_has_conversion boolean, p_pages text[]); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.increment_daily_metrics(p_date date, p_is_new_session boolean, p_page_views integer, p_duration integer, p_device_type text, p_has_conversion boolean, p_pages text[]) FROM PUBLIC;
GRANT ALL ON FUNCTION public.increment_daily_metrics(p_date date, p_is_new_session boolean, p_page_views integer, p_duration integer, p_device_type text, p_has_conversion boolean, p_pages text[]) TO service_role;


--
-- Name: FUNCTION renew_merchant_sync_lease(p_job_id uuid, p_lease_owner text, p_fencing_token bigint, p_lease_seconds integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.renew_merchant_sync_lease(p_job_id uuid, p_lease_owner text, p_fencing_token bigint, p_lease_seconds integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.renew_merchant_sync_lease(p_job_id uuid, p_lease_owner text, p_fencing_token bigint, p_lease_seconds integer) TO service_role;


--
-- Name: FUNCTION reservar_numeros_rifa(id_rifa_param integer, numeros_escolhidos_param integer[], nome_cliente_param text, telefone_param text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.reservar_numeros_rifa(id_rifa_param integer, numeros_escolhidos_param integer[], nome_cliente_param text, telefone_param text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.reservar_numeros_rifa(id_rifa_param integer, numeros_escolhidos_param integer[], nome_cliente_param text, telefone_param text) TO service_role;


--
-- Name: FUNCTION set_merchant_3_updated_at(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.set_merchant_3_updated_at() FROM PUBLIC;
GRANT ALL ON FUNCTION public.set_merchant_3_updated_at() TO service_role;


--
-- Name: FUNCTION set_produtos_updated_at(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.set_produtos_updated_at() FROM PUBLIC;
GRANT ALL ON FUNCTION public.set_produtos_updated_at() TO service_role;


--
-- Name: FUNCTION set_shipping_policies_updated_at(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.set_shipping_policies_updated_at() FROM PUBLIC;
GRANT ALL ON FUNCTION public.set_shipping_policies_updated_at() TO service_role;


--
-- Name: TABLE analytics_daily_metrics; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.analytics_daily_metrics TO service_role;


--
-- Name: SEQUENCE analytics_daily_metrics_id_seq; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON SEQUENCE public.analytics_daily_metrics_id_seq TO service_role;


--
-- Name: TABLE analytics_events; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.analytics_events TO service_role;


--
-- Name: SEQUENCE analytics_events_id_seq; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON SEQUENCE public.analytics_events_id_seq TO service_role;


--
-- Name: TABLE analytics_sessions; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.analytics_sessions TO service_role;


--
-- Name: SEQUENCE analytics_sessions_id_seq; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON SEQUENCE public.analytics_sessions_id_seq TO service_role;


--
-- Name: TABLE audit_logs; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.audit_logs TO service_role;


--
-- Name: TABLE b2b_assets; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.b2b_assets TO service_role;
GRANT SELECT ON TABLE public.b2b_assets TO anon;
GRANT SELECT ON TABLE public.b2b_assets TO authenticated;


--
-- Name: TABLE campanhas; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.campanhas TO service_role;
GRANT SELECT ON TABLE public.campanhas TO anon;
GRANT SELECT ON TABLE public.campanhas TO authenticated;


--
-- Name: SEQUENCE campanhas_id_seq; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON SEQUENCE public.campanhas_id_seq TO service_role;


--
-- Name: TABLE categorias; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.categorias TO service_role;
GRANT SELECT ON TABLE public.categorias TO anon;
GRANT SELECT ON TABLE public.categorias TO authenticated;


--
-- Name: SEQUENCE categorias_id_seq; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON SEQUENCE public.categorias_id_seq TO service_role;


--
-- Name: TABLE configuracoes; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.configuracoes TO service_role;
GRANT SELECT ON TABLE public.configuracoes TO anon;
GRANT SELECT ON TABLE public.configuracoes TO authenticated;


--
-- Name: TABLE configuracoes_site; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.configuracoes_site TO service_role;


--
-- Name: COLUMN configuracoes_site.id; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(id) ON TABLE public.configuracoes_site TO anon;
GRANT SELECT(id) ON TABLE public.configuracoes_site TO authenticated;


--
-- Name: COLUMN configuracoes_site.campanha_ativa_id; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(campanha_ativa_id) ON TABLE public.configuracoes_site TO anon;
GRANT SELECT(campanha_ativa_id) ON TABLE public.configuracoes_site TO authenticated;


--
-- Name: COLUMN configuracoes_site.notificacoes_push_ativas; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(notificacoes_push_ativas) ON TABLE public.configuracoes_site TO anon;
GRANT SELECT(notificacoes_push_ativas) ON TABLE public.configuracoes_site TO authenticated;


--
-- Name: COLUMN configuracoes_site.frete_ativo; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(frete_ativo) ON TABLE public.configuracoes_site TO anon;
GRANT SELECT(frete_ativo) ON TABLE public.configuracoes_site TO authenticated;


--
-- Name: COLUMN configuracoes_site.updated_at; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(updated_at) ON TABLE public.configuracoes_site TO anon;
GRANT SELECT(updated_at) ON TABLE public.configuracoes_site TO authenticated;


--
-- Name: SEQUENCE configuracoes_site_id_seq; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON SEQUENCE public.configuracoes_site_id_seq TO service_role;


--
-- Name: TABLE configuracoes_site_publica; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.configuracoes_site_publica TO service_role;
GRANT SELECT ON TABLE public.configuracoes_site_publica TO anon;
GRANT SELECT ON TABLE public.configuracoes_site_publica TO authenticated;


--
-- Name: TABLE cupons; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.cupons TO service_role;


--
-- Name: TABLE galeria_b2b; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.galeria_b2b TO service_role;


--
-- Name: TABLE merchant_integrations; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.merchant_integrations TO service_role;


--
-- Name: TABLE merchant_issues; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.merchant_issues TO service_role;


--
-- Name: TABLE merchant_product_status; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.merchant_product_status TO service_role;


--
-- Name: SEQUENCE merchant_sync_fencing_seq; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON SEQUENCE public.merchant_sync_fencing_seq TO service_role;


--
-- Name: TABLE notificacoes_push_queue; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.notificacoes_push_queue TO service_role;


--
-- Name: SEQUENCE notificacoes_push_queue_id_seq; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON SEQUENCE public.notificacoes_push_queue_id_seq TO service_role;


--
-- Name: TABLE participantes_rifa; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.participantes_rifa TO service_role;


--
-- Name: SEQUENCE participantes_rifa_id_seq; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON SEQUENCE public.participantes_rifa_id_seq TO service_role;


--
-- Name: TABLE pedidos; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.pedidos TO service_role;


--
-- Name: SEQUENCE pedidos_id_seq; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON SEQUENCE public.pedidos_id_seq TO service_role;


--
-- Name: TABLE premios; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.premios TO service_role;


--
-- Name: COLUMN premios.id; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(id) ON TABLE public.premios TO anon;
GRANT SELECT(id) ON TABLE public.premios TO authenticated;


--
-- Name: COLUMN premios.rifa_id; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(rifa_id) ON TABLE public.premios TO anon;
GRANT SELECT(rifa_id) ON TABLE public.premios TO authenticated;


--
-- Name: COLUMN premios.ordem; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(ordem) ON TABLE public.premios TO anon;
GRANT SELECT(ordem) ON TABLE public.premios TO authenticated;


--
-- Name: COLUMN premios.descricao; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(descricao) ON TABLE public.premios TO anon;
GRANT SELECT(descricao) ON TABLE public.premios TO authenticated;


--
-- Name: COLUMN premios.imagem_url; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(imagem_url) ON TABLE public.premios TO anon;
GRANT SELECT(imagem_url) ON TABLE public.premios TO authenticated;


--
-- Name: SEQUENCE premios_id_seq; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON SEQUENCE public.premios_id_seq TO service_role;


--
-- Name: TABLE produtos; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.produtos TO service_role;


--
-- Name: COLUMN produtos.id; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(id) ON TABLE public.produtos TO anon;
GRANT SELECT(id) ON TABLE public.produtos TO authenticated;


--
-- Name: COLUMN produtos.created_at; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(created_at) ON TABLE public.produtos TO anon;
GRANT SELECT(created_at) ON TABLE public.produtos TO authenticated;


--
-- Name: COLUMN produtos.nome; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(nome) ON TABLE public.produtos TO anon;
GRANT SELECT(nome) ON TABLE public.produtos TO authenticated;


--
-- Name: COLUMN produtos.preco; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(preco) ON TABLE public.produtos TO anon;
GRANT SELECT(preco) ON TABLE public.produtos TO authenticated;


--
-- Name: COLUMN produtos.imagens; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(imagens) ON TABLE public.produtos TO anon;
GRANT SELECT(imagens) ON TABLE public.produtos TO authenticated;


--
-- Name: COLUMN produtos.descricao; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(descricao) ON TABLE public.produtos TO anon;
GRANT SELECT(descricao) ON TABLE public.produtos TO authenticated;


--
-- Name: COLUMN produtos.video; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(video) ON TABLE public.produtos TO anon;
GRANT SELECT(video) ON TABLE public.produtos TO authenticated;


--
-- Name: COLUMN produtos.variants; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(variants) ON TABLE public.produtos TO anon;
GRANT SELECT(variants) ON TABLE public.produtos TO authenticated;


--
-- Name: COLUMN produtos.preco_promocional; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(preco_promocional) ON TABLE public.produtos TO anon;
GRANT SELECT(preco_promocional) ON TABLE public.produtos TO authenticated;


--
-- Name: COLUMN produtos.media_urls; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(media_urls) ON TABLE public.produtos TO anon;
GRANT SELECT(media_urls) ON TABLE public.produtos TO authenticated;


--
-- Name: COLUMN produtos.tags; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(tags) ON TABLE public.produtos TO anon;
GRANT SELECT(tags) ON TABLE public.produtos TO authenticated;


--
-- Name: COLUMN produtos.categoria_id; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(categoria_id) ON TABLE public.produtos TO anon;
GRANT SELECT(categoria_id) ON TABLE public.produtos TO authenticated;


--
-- Name: COLUMN produtos.produtos_relacionados_ids; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(produtos_relacionados_ids) ON TABLE public.produtos TO anon;
GRANT SELECT(produtos_relacionados_ids) ON TABLE public.produtos TO authenticated;


--
-- Name: COLUMN produtos.em_estoque; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(em_estoque) ON TABLE public.produtos TO anon;
GRANT SELECT(em_estoque) ON TABLE public.produtos TO authenticated;


--
-- Name: COLUMN produtos.slug; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(slug) ON TABLE public.produtos TO anon;
GRANT SELECT(slug) ON TABLE public.produtos TO authenticated;


--
-- Name: COLUMN produtos.preco_pix; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(preco_pix) ON TABLE public.produtos TO anon;
GRANT SELECT(preco_pix) ON TABLE public.produtos TO authenticated;


--
-- Name: COLUMN produtos.inicio_promocao; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(inicio_promocao) ON TABLE public.produtos TO anon;
GRANT SELECT(inicio_promocao) ON TABLE public.produtos TO authenticated;


--
-- Name: COLUMN produtos.fim_promocao; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(fim_promocao) ON TABLE public.produtos TO anon;
GRANT SELECT(fim_promocao) ON TABLE public.produtos TO authenticated;


--
-- Name: COLUMN produtos.updated_at; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(updated_at) ON TABLE public.produtos TO anon;
GRANT SELECT(updated_at) ON TABLE public.produtos TO authenticated;


--
-- Name: COLUMN produtos.brand; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(brand) ON TABLE public.produtos TO anon;
GRANT SELECT(brand) ON TABLE public.produtos TO authenticated;


--
-- Name: COLUMN produtos.gtin; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(gtin) ON TABLE public.produtos TO anon;
GRANT SELECT(gtin) ON TABLE public.produtos TO authenticated;


--
-- Name: COLUMN produtos.mpn; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(mpn) ON TABLE public.produtos TO anon;
GRANT SELECT(mpn) ON TABLE public.produtos TO authenticated;


--
-- Name: COLUMN produtos.identifier_exists; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(identifier_exists) ON TABLE public.produtos TO anon;
GRANT SELECT(identifier_exists) ON TABLE public.produtos TO authenticated;


--
-- Name: COLUMN produtos.condition; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(condition) ON TABLE public.produtos TO anon;
GRANT SELECT(condition) ON TABLE public.produtos TO authenticated;


--
-- Name: COLUMN produtos.manufacturer; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(manufacturer) ON TABLE public.produtos TO anon;
GRANT SELECT(manufacturer) ON TABLE public.produtos TO authenticated;


--
-- Name: COLUMN produtos.google_product_category; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(google_product_category) ON TABLE public.produtos TO anon;
GRANT SELECT(google_product_category) ON TABLE public.produtos TO authenticated;


--
-- Name: COLUMN produtos.product_type; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(product_type) ON TABLE public.produtos TO anon;
GRANT SELECT(product_type) ON TABLE public.produtos TO authenticated;


--
-- Name: COLUMN produtos.merchant_image_url; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(merchant_image_url) ON TABLE public.produtos TO anon;
GRANT SELECT(merchant_image_url) ON TABLE public.produtos TO authenticated;


--
-- Name: COLUMN produtos.availability; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(availability) ON TABLE public.produtos TO anon;
GRANT SELECT(availability) ON TABLE public.produtos TO authenticated;


--
-- Name: COLUMN produtos.availability_date; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(availability_date) ON TABLE public.produtos TO anon;
GRANT SELECT(availability_date) ON TABLE public.produtos TO authenticated;


--
-- Name: COLUMN produtos.min_handling_time; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(min_handling_time) ON TABLE public.produtos TO anon;
GRANT SELECT(min_handling_time) ON TABLE public.produtos TO authenticated;


--
-- Name: COLUMN produtos.max_handling_time; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(max_handling_time) ON TABLE public.produtos TO anon;
GRANT SELECT(max_handling_time) ON TABLE public.produtos TO authenticated;


--
-- Name: COLUMN produtos.color; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(color) ON TABLE public.produtos TO anon;
GRANT SELECT(color) ON TABLE public.produtos TO authenticated;


--
-- Name: COLUMN produtos.size; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(size) ON TABLE public.produtos TO anon;
GRANT SELECT(size) ON TABLE public.produtos TO authenticated;


--
-- Name: COLUMN produtos.gender; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(gender) ON TABLE public.produtos TO anon;
GRANT SELECT(gender) ON TABLE public.produtos TO authenticated;


--
-- Name: COLUMN produtos.age_group; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(age_group) ON TABLE public.produtos TO anon;
GRANT SELECT(age_group) ON TABLE public.produtos TO authenticated;


--
-- Name: COLUMN produtos.material; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(material) ON TABLE public.produtos TO anon;
GRANT SELECT(material) ON TABLE public.produtos TO authenticated;


--
-- Name: COLUMN produtos.pattern; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(pattern) ON TABLE public.produtos TO anon;
GRANT SELECT(pattern) ON TABLE public.produtos TO authenticated;


--
-- Name: COLUMN produtos.item_group_id; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(item_group_id) ON TABLE public.produtos TO anon;
GRANT SELECT(item_group_id) ON TABLE public.produtos TO authenticated;


--
-- Name: COLUMN produtos.weight; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(weight) ON TABLE public.produtos TO anon;
GRANT SELECT(weight) ON TABLE public.produtos TO authenticated;


--
-- Name: COLUMN produtos.shipping_mode; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(shipping_mode) ON TABLE public.produtos TO anon;
GRANT SELECT(shipping_mode) ON TABLE public.produtos TO authenticated;


--
-- Name: COLUMN produtos.shipping_rate; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(shipping_rate) ON TABLE public.produtos TO anon;
GRANT SELECT(shipping_rate) ON TABLE public.produtos TO authenticated;


--
-- Name: COLUMN produtos.shipping_length; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(shipping_length) ON TABLE public.produtos TO anon;
GRANT SELECT(shipping_length) ON TABLE public.produtos TO authenticated;


--
-- Name: COLUMN produtos.shipping_width; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(shipping_width) ON TABLE public.produtos TO anon;
GRANT SELECT(shipping_width) ON TABLE public.produtos TO authenticated;


--
-- Name: COLUMN produtos.shipping_height; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(shipping_height) ON TABLE public.produtos TO anon;
GRANT SELECT(shipping_height) ON TABLE public.produtos TO authenticated;


--
-- Name: COLUMN produtos.min_transit_time; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(min_transit_time) ON TABLE public.produtos TO anon;
GRANT SELECT(min_transit_time) ON TABLE public.produtos TO authenticated;


--
-- Name: COLUMN produtos.max_transit_time; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(max_transit_time) ON TABLE public.produtos TO anon;
GRANT SELECT(max_transit_time) ON TABLE public.produtos TO authenticated;


--
-- Name: SEQUENCE produtos_id_seq; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON SEQUENCE public.produtos_id_seq TO service_role;


--
-- Name: TABLE push_subscriptions; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.push_subscriptions TO service_role;


--
-- Name: SEQUENCE push_subscriptions_id_seq; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON SEQUENCE public.push_subscriptions_id_seq TO service_role;


--
-- Name: TABLE rifas; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.rifas TO service_role;
GRANT SELECT ON TABLE public.rifas TO anon;
GRANT SELECT ON TABLE public.rifas TO authenticated;


--
-- Name: SEQUENCE rifas_id_seq; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON SEQUENCE public.rifas_id_seq TO service_role;


--
-- Name: TABLE shipping_policies; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.shipping_policies TO service_role;


--
-- Name: DEFAULT PRIVILEGES FOR SEQUENCES; Type: DEFAULT ACL; Schema: public; Owner: -
--

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO postgres;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO service_role;


--
-- Name: DEFAULT PRIVILEGES FOR SEQUENCES; Type: DEFAULT ACL; Schema: public; Owner: -
--



--
-- Name: DEFAULT PRIVILEGES FOR FUNCTIONS; Type: DEFAULT ACL; Schema: public; Owner: -
--

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON FUNCTIONS TO postgres;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON FUNCTIONS TO service_role;


--
-- Name: DEFAULT PRIVILEGES FOR FUNCTIONS; Type: DEFAULT ACL; Schema: public; Owner: -
--



--
-- Name: DEFAULT PRIVILEGES FOR TABLES; Type: DEFAULT ACL; Schema: public; Owner: -
--

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO postgres;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO service_role;


--
-- Name: DEFAULT PRIVILEGES FOR TABLES; Type: DEFAULT ACL; Schema: public; Owner: -
--



--
-- PostgreSQL database dump complete
--




-- ==============================================================================
-- SAFE IDEMPOTENT STRUCTURAL SEEDS ONLY (ZERO PII, ZERO SECRETS, ZERO DELETED PHOTOS)
-- ==============================================================================

-- 1. Public schema usage
GRANT USAGE ON SCHEMA public TO postgres, anon, authenticated, service_role;

-- 2. Essential non-sensitive structural config rows (credentials remain NULL)
INSERT INTO public.configuracoes (chave, valor)
VALUES ('dias_novo', '7')
ON CONFLICT (chave) DO NOTHING;

INSERT INTO public.configuracoes_site (id, notificacoes_push_ativas, frete_ativo)
VALUES (1, false, true)
ON CONFLICT (id) DO NOTHING;

-- 3. Google Merchant Integration strictly disabled in xml_primary_api_readonly
INSERT INTO public.merchant_integrations (
    provider,
    enabled,
    sync_mode,
    config
)
VALUES (
    'google_merchant',
    false,
    'xml_primary_api_readonly',
    '{"write_locked": true, "alpha_readonly": true}'::jsonb
)
ON CONFLICT (provider) DO NOTHING;

-- 4. Merchant 2.1 base manual shipping policies (6 structural entries)
INSERT INTO public.shipping_policies (
    id, name, shipping_label, shipping_mode, default_rate,
    default_min_transit_time, default_max_transit_time, regional_rates, notes, active
) VALUES
    ('43c1aba8-ba9e-4706-9742-f46a05422b9e', 'Acessórios', 'acessorios', 'manual', NULL, NULL, NULL, '[{"rate": null, "notes": "A cotar", "region": "SP", "max_transit_time": null, "min_transit_time": null}, {"rate": null, "notes": "A cotar", "region": "Sudeste", "max_transit_time": null, "min_transit_time": null}, {"rate": null, "notes": "A cotar", "region": "Sul", "max_transit_time": null, "min_transit_time": null}, {"rate": null, "notes": "A cotar", "region": "Centro-Oeste", "max_transit_time": null, "min_transit_time": null}, {"rate": null, "notes": "A cotar", "region": "Nordeste", "max_transit_time": null, "min_transit_time": null}, {"rate": null, "notes": "A cotar", "region": "Norte", "max_transit_time": null, "min_transit_time": null}]'::jsonb, 'Política base para acessórios — tarifas e prazos a cotar por região', true),
    ('914e3a2e-abf0-42dd-a135-d2993ad272b8', 'Calçados', 'calcados', 'manual', NULL, NULL, NULL, '[{"rate": null, "notes": "A cotar", "region": "SP", "max_transit_time": null, "min_transit_time": null}, {"rate": null, "notes": "A cotar", "region": "Sudeste", "max_transit_time": null, "min_transit_time": null}, {"rate": null, "notes": "A cotar", "region": "Sul", "max_transit_time": null, "min_transit_time": null}, {"rate": null, "notes": "A cotar", "region": "Centro-Oeste", "max_transit_time": null, "min_transit_time": null}, {"rate": null, "notes": "A cotar", "region": "Nordeste", "max_transit_time": null, "min_transit_time": null}, {"rate": null, "notes": "A cotar", "region": "Norte", "max_transit_time": null, "min_transit_time": null}]'::jsonb, 'Política base para calçados — tarifas e prazos a cotar por região', true),
    ('5245aa90-cb30-44d9-b8fb-221afb08ae8b', 'Equipamentos TIG', 'equipamentos_tig', 'manual', NULL, NULL, NULL, '[{"rate": null, "notes": "A cotar", "region": "SP", "max_transit_time": null, "min_transit_time": null}, {"rate": null, "notes": "A cotar", "region": "Sudeste", "max_transit_time": null, "min_transit_time": null}, {"rate": null, "notes": "A cotar", "region": "Sul", "max_transit_time": null, "min_transit_time": null}, {"rate": null, "notes": "A cotar", "region": "Centro-Oeste", "max_transit_time": null, "min_transit_time": null}, {"rate": null, "notes": "A cotar", "region": "Nordeste", "max_transit_time": null, "min_transit_time": null}, {"rate": null, "notes": "A cotar", "region": "Norte", "max_transit_time": null, "min_transit_time": null}]'::jsonb, 'Política base para equipamentos TIG — tarifas e prazos a cotar por região', true),
    ('1340efab-9bc3-4917-a33e-bdad91175787', 'Lentes', 'lentes', 'manual', NULL, NULL, NULL, '[{"rate": null, "notes": "A cotar", "region": "SP", "max_transit_time": null, "min_transit_time": null}, {"rate": null, "notes": "A cotar", "region": "Sudeste", "max_transit_time": null, "min_transit_time": null}, {"rate": null, "notes": "A cotar", "region": "Sul", "max_transit_time": null, "min_transit_time": null}, {"rate": null, "notes": "A cotar", "region": "Centro-Oeste", "max_transit_time": null, "min_transit_time": null}, {"rate": null, "notes": "A cotar", "region": "Nordeste", "max_transit_time": null, "min_transit_time": null}, {"rate": null, "notes": "A cotar", "region": "Norte", "max_transit_time": null, "min_transit_time": null}]'::jsonb, 'Política base para lentes — tarifas e prazos a cotar por região', true),
    ('63a045b8-f0c5-43a1-85fd-127e9619df88', 'Máscaras de Solda', 'mascaras', 'manual', NULL, NULL, NULL, '[{"rate": null, "notes": "A cotar", "region": "SP", "max_transit_time": null, "min_transit_time": null}, {"rate": null, "notes": "A cotar", "region": "Sudeste", "max_transit_time": null, "min_transit_time": null}, {"rate": null, "notes": "A cotar", "region": "Sul", "max_transit_time": null, "min_transit_time": null}, {"rate": null, "notes": "A cotar", "region": "Centro-Oeste", "max_transit_time": null, "min_transit_time": null}, {"rate": null, "notes": "A cotar", "region": "Nordeste", "max_transit_time": null, "min_transit_time": null}, {"rate": null, "notes": "A cotar", "region": "Norte", "max_transit_time": null, "min_transit_time": null}]'::jsonb, 'Política base para máscaras de solda — tarifas e prazos a cotar por região', true),
    ('af2a4257-5111-4e34-b5d7-63568e66e96e', 'Vestuário', 'vestuario', 'manual', NULL, NULL, NULL, '[{"rate": null, "notes": "A cotar", "region": "SP", "max_transit_time": null, "min_transit_time": null}, {"rate": null, "notes": "A cotar", "region": "Sudeste", "max_transit_time": null, "min_transit_time": null}, {"rate": null, "notes": "A cotar", "region": "Sul", "max_transit_time": null, "min_transit_time": null}, {"rate": null, "notes": "A cotar", "region": "Centro-Oeste", "max_transit_time": null, "min_transit_time": null}, {"rate": null, "notes": "A cotar", "region": "Nordeste", "max_transit_time": null, "min_transit_time": null}, {"rate": null, "notes": "A cotar", "region": "Norte", "max_transit_time": null, "min_transit_time": null}]'::jsonb, 'Política base para vestuário — tarifas e prazos a cotar por região', true)
ON CONFLICT (shipping_label) DO NOTHING;

-- 5. Legacy Storage buckets (Banners-campanhas, gringa-style-produtos, imagens-premios, imagens-rifas)
--    MUST be provisioned privately via supported Storage API / Supabase Dashboard (H02),
--    never by direct INSERT/UPDATE against storage.buckets metadata.

-- 6. Realtime publication ONLY for public.rifas (never participantes_rifa)
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
        IF NOT EXISTS (
            SELECT 1 FROM pg_publication_tables
            WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'rifas'
        ) THEN
            ALTER PUBLICATION supabase_realtime ADD TABLE public.rifas;
        END IF;
        IF EXISTS (
            SELECT 1 FROM pg_publication_tables
            WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'participantes_rifa'
        ) THEN
            ALTER PUBLICATION supabase_realtime DROP TABLE public.participantes_rifa;
        END IF;
    END IF;
END $$;

COMMIT;
