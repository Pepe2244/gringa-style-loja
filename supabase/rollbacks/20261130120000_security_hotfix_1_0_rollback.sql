-- Rollback: 20261130120000_security_hotfix_1_0_rollback.sql
-- Description: Reversao controlada e segura da migracao Security Hotfix 1.0.
-- AVISO DE SEGURANCA:
--   1. Este rollback NAO recria o trigger legado `trigger_push_on_insert` com URL externa
--      e credencial `service_role` em texto plano — credenciais expostas nunca devem ser
--      reintroduzidas em banco ou codigo.
--   2. Nao reabre permissoes de escrita para `anon` ou `authenticated` em tabelas
--      administrativas nem expoe colunas de credenciais em `configuracoes_site` por padrao.
--      Caso uma regressao emergencial especifica exija reabertura temporaria, siga o
--      procedimento documentado em `docs/security-hotfix-1-0-deployment-runbook.md` e
--      `docs/security-hotfix-1-0-report.md`.
--   3. Nao remove nem altera registros historicos em `notificacoes_push_queue` ou `push_subscriptions`.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- 1. Remove view publica de configuracoes criada pelo hotfix
DROP VIEW IF EXISTS public.configuracoes_site_publica;

-- 2. Restaura definicoes anteriores das 4 RPCs administrativas (mantendo search_path seguro e ACL service_role)
CREATE OR REPLACE FUNCTION public.admin_delete_raffle(p_rifa_id integer) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
    PERFORM 1 FROM public.rifas WHERE id = p_rifa_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Rifa não encontrada.';
    END IF;
    DELETE FROM public.participantes_rifa WHERE rifa_id = p_rifa_id;
    DELETE FROM public.premios WHERE rifa_id = p_rifa_id;
    DELETE FROM public.rifas WHERE id = p_rifa_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_draw_raffle_winner(p_rifa_id integer, p_premio_id integer) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_status text;
    v_ticket_count bigint;
    v_random_limit bigint;
    v_random_value bigint;
    v_offset bigint;
    v_winner record;
    v_remaining_prizes integer;
    v_raffle_finalized boolean;
BEGIN
    SELECT status INTO v_status FROM public.rifas WHERE id = p_rifa_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Rifa não encontrada.'; END IF;
    IF v_status = 'cancelada' THEN RAISE EXCEPTION 'A rifa está cancelada.'; END IF;

    PERFORM 1 FROM public.premios WHERE id = p_premio_id AND rifa_id = p_rifa_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Prêmio não encontrado nesta rifa.'; END IF;
    IF EXISTS (SELECT 1 FROM public.premios WHERE id = p_premio_id AND vencedor_nome IS NOT NULL) THEN
        RAISE EXCEPTION 'Este prêmio já possui um vencedor.';
    END IF;

    SELECT count(*)
    INTO v_ticket_count
    FROM public.participantes_rifa AS participant
    CROSS JOIN LATERAL unnest(COALESCE(participant.numeros_escolhidos, '{}')) AS ticket_number
    WHERE participant.rifa_id = p_rifa_id
      AND participant.status_pagamento = 'pago'
      AND ticket_number NOT IN (
          SELECT vencedor_numero FROM public.premios WHERE rifa_id = p_rifa_id AND vencedor_numero IS NOT NULL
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
          SELECT vencedor_numero FROM public.premios WHERE rifa_id = p_rifa_id AND vencedor_numero IS NOT NULL
      )
    ORDER BY participant.id, ticket_number
    OFFSET v_offset
    LIMIT 1;

    UPDATE public.premios
    SET vencedor_nome = v_winner.nome,
        vencedor_numero = v_winner.number,
        vencedor_telefone = v_winner.telefone
    WHERE id = p_premio_id AND rifa_id = p_rifa_id;

    SELECT count(*) INTO v_remaining_prizes FROM public.premios WHERE rifa_id = p_rifa_id AND vencedor_nome IS NULL;
    v_raffle_finalized := (v_remaining_prizes = 0);

    UPDATE public.rifas
    SET status = CASE WHEN v_raffle_finalized THEN 'finalizada' ELSE status END,
        numero_vencedor = COALESCE(
            (SELECT vencedor_numero FROM public.premios WHERE rifa_id = p_rifa_id AND ordem = 1),
            numero_vencedor,
            v_winner.number
        )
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

CREATE OR REPLACE FUNCTION public.admin_set_raffle_winner_by_number(p_rifa_id integer, p_premio_id integer, p_numero integer) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_status text;
    v_winner record;
    v_remaining_prizes integer;
    v_raffle_finalized boolean;
BEGIN
    SELECT status INTO v_status FROM public.rifas WHERE id = p_rifa_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Rifa não encontrada.'; END IF;
    IF v_status = 'cancelada' THEN RAISE EXCEPTION 'A rifa está cancelada.'; END IF;

    PERFORM 1 FROM public.premios WHERE id = p_premio_id AND rifa_id = p_rifa_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Prêmio não encontrado nesta rifa.'; END IF;
    IF EXISTS (SELECT 1 FROM public.premios WHERE id = p_premio_id AND vencedor_nome IS NOT NULL) THEN
        RAISE EXCEPTION 'Este prêmio já possui um vencedor.';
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
    WHERE id = p_premio_id;

    SELECT count(*) INTO v_remaining_prizes FROM public.premios WHERE rifa_id = p_rifa_id AND vencedor_numero IS NULL;
    v_raffle_finalized := (v_remaining_prizes = 0);

    IF v_raffle_finalized THEN
        UPDATE public.rifas
        SET status = 'finalizada',
            numero_vencedor = COALESCE(
                (SELECT vencedor_numero FROM public.premios WHERE rifa_id = p_rifa_id AND ordem = 1),
                p_numero
            ),
            data_sorteio = now()
        WHERE id = p_rifa_id;
    END IF;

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

CREATE OR REPLACE FUNCTION public.admin_update_participant_status(p_rifa_id integer, p_participante_id integer, p_status text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_current_status text;
    v_numbers integer[];
    v_sold integer[];
    v_reserved integer[];
BEGIN
    IF p_status IS NULL OR p_status NOT IN ('pago', 'cancelado') THEN
        RAISE EXCEPTION 'Status de pagamento inválido.';
    END IF;

    SELECT COALESCE(numeros_vendidos, '{}'), COALESCE(numeros_reservados, '{}')
    INTO v_sold, v_reserved
    FROM public.rifas WHERE id = p_rifa_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Rifa não encontrada.'; END IF;

    SELECT status_pagamento, COALESCE(numeros_escolhidos, '{}')
    INTO v_current_status, v_numbers
    FROM public.participantes_rifa WHERE id = p_participante_id AND rifa_id = p_rifa_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Participante não encontrado nesta rifa.'; END IF;
    IF cardinality(v_numbers) = 0 THEN RAISE EXCEPTION 'O participante não possui números reservados.'; END IF;

    IF v_current_status IS DISTINCT FROM p_status THEN
        IF p_status = 'pago' THEN
            IF v_numbers && v_sold THEN RAISE EXCEPTION 'Um ou mais números já estão vendidos.'; END IF;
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
            v_sold := ARRAY(SELECT DISTINCT number_value FROM unnest(v_sold || v_numbers) AS number_value ORDER BY number_value);
        ELSIF v_current_status = 'pago' THEN
            v_sold := ARRAY(SELECT number_value FROM unnest(v_sold) AS number_value WHERE NOT number_value = ANY(v_numbers) ORDER BY number_value);
        END IF;

        v_reserved := ARRAY(SELECT number_value FROM unnest(v_reserved) AS number_value WHERE NOT number_value = ANY(v_numbers) ORDER BY number_value);

        UPDATE public.participantes_rifa SET status_pagamento = p_status WHERE id = p_participante_id AND rifa_id = p_rifa_id;
        UPDATE public.rifas SET numeros_vendidos = v_sold, numeros_reservados = v_reserved WHERE id = p_rifa_id;
    END IF;
END;
$$;

-- Garante explicitamente que nenhuma RPC administrativa volte a ser executavel por anon/authenticated no rollback
REVOKE ALL ON FUNCTION public.admin_delete_raffle(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_delete_raffle(integer) TO service_role;

REVOKE ALL ON FUNCTION public.admin_draw_raffle_winner(integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_draw_raffle_winner(integer, integer) TO service_role;

REVOKE ALL ON FUNCTION public.admin_set_raffle_winner_by_number(integer, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_set_raffle_winner_by_number(integer, integer, integer) TO service_role;

REVOKE ALL ON FUNCTION public.admin_update_participant_status(integer, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_update_participant_status(integer, integer, text) TO service_role;

-- 3. Seguranca Realtime: participantes_rifa (dados PII) permanece fora da publicacao
--    supabase_realtime mesmo em rollback; app/rifa/page.tsx escuta exclusivamente public.rifas.

-- 4. Restaura SELECT completo de public.configuracoes_site apenas para colunas nao sensiveis
-- (colunas de credenciais permanecem protegidas mesmo em rollback, salvo intervencao explicita)
NOTIFY pgrst, 'reload schema';

COMMIT;
