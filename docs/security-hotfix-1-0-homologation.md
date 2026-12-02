# Relatório de Homologação — Gringa Style Security Hotfix 1.0

**Ambiente validado:** Supabase local independente (`supabase_db_gringa-merchant-homologacao`, PostgreSQL `17.12.0.006` na porta `54322`, PostgREST `v16.6` / Kong na porta `54321`, GoTrue `v2.199.0`).
**Dados:** Exclusivamente fictícios em runtime, removidos integralmente no bloco `finally` dos testes.
**Produção:** Intocada (**nenhum SQL executado em produção, nenhum deploy realizado, nenhuma rotação executada**).

---

## 1. Resumo das Validações Executadas

| Categoria | Escopo / Comando | Resultado | Observações |
| --- | --- | --- | --- |
| **Aplicação & Idempotência SQL** | `20261130120000_security_hotfix_1_0.sql` executado **2x seguidas** via `psql -v ON_ERROR_STOP=1` | **PASS** (exit 0 nas 2 execuções) | 0 erros; `DROP IF EXISTS` e `CREATE OR REPLACE` idempotentes |
| **Auditoria Read-Only Pós-Hotfix** | `security_hotfix_1_0_prod_readonly_audit.sql` contra banco local `54322` | **PASS** (exit 0) | `non_service_executable_funcs = 0`, `exposed_secret_cols = 0`, `legacy_external_triggers = 0` |
| **Compatibilidade Merchant 2.1 + 3.0 Alpha.2** | Execução combinada de `20261201000000` + `20261205000000` dentro de `BEGIN; ... ROLLBACK;` sobre o Hotfix 1.0 | **PASS** (exit 0) | Todas as 6 novas tabelas (`shipping_policies`, `merchant_*`, `audit_logs`) e 5 RPCs operacionais ficaram estritamente `service_role` only; estado local preservado no Hotfix 1.0 via `ROLLBACK` |
| **Reversibilidade (Rollback)** | `20261130120000_security_hotfix_1_0_rollback.sql` validado dentro de `BEGIN; ... ROLLBACK;` | **PASS** (exit 0) | Sintaxe e transação validadas sem reintroduzir credenciais legadas |
| **TypeScript** | `npm run typecheck` (`tsc --noEmit`) | **PASS** (exit 0) | Sem erros |
| **Lint** | `npm run lint` (`eslint .`) | **PASS** (exit 0) | 0 erros, 0 warnings |
| **Testes Automatizados** | `npm test` (`node --test tests/*.test.mts`) | **135/135 PASS** (0 falhas, 0 skipped, ~14.2s) | 127 testes existentes (Merchant 2.0/2.1/3.0, pricing, XML, frete, slugs) + 7 unitários de segurança + 1 suíte de integração real Postgres/PostgREST (`3.3s`) |
| **Build de Produção** | `npm run build` (`opennextjs-cloudflare build` + `next build --webpack`) | **PASS** (exit 0) | 57/57 páginas estáticas geradas; `.open-next\worker.js` gerado |
| **Limpeza Pós-Homologação** | Consulta de contagem nas tabelas principais do banco local `54322` | **PASS** | `0` registros residuais nas 10 tabelas verificadas (`produtos`, `categorias`, `campanhas`, `configuracoes_site`, `rifas`, `participantes_rifa`, `premios`, `cupons`, `notificacoes_push_queue`, `push_subscriptions`) |

---

## 2. Cobertura Detalhada da Suíte Real (PostgreSQL 17.12 + PostgREST)

Executada em [security-hotfix-1-0-db-integration.test.mts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/tests/security-hotfix-1-0-db-integration.test.mts) contra `http://127.0.0.1:54321` e `127.0.0.1:54322`:

1. **Usuário Anônimo (`anon`) e Usuário Autenticado Comum (`authenticated` com JWT real emitido pelo GoTrue local):**
   - **Permitido (Catálogo Público):** `SELECT` nas colunas públicas de `produtos`, `categorias`, `campanhas`, `rifas`, `premios` (somente `id, rifa_id, ordem, descricao, imagem_url`), `b2b_assets`, `configuracoes` (apenas `chave = 'dias_novo'`, bloqueando chaves privadas), e `configuracoes_site_publica` (`campanha_ativa_id`, sem credenciais).
   - **Bloqueado (Credenciais e Colunas Internas):** `SELECT *` em `configuracoes_site`, `SELECT` direto em `superfrete_token`, `correios_usuario`, `correios_senha`, `cep_origem`, `produtos.merchant_title/custom_label_0/merchant_enabled`, e `premios.vencedor_nome/vencedor_numero/vencedor_telefone`.
   - **Bloqueado (9 Tabelas Privadas):** leitura em `cupons`, `participantes_rifa`, `pedidos`, `notificacoes_push_queue`, `push_subscriptions`, `analytics_sessions`, `analytics_events`, `analytics_daily_metrics`, `galeria_b2b`.
   - **Bloqueado (Escrita Administrativa / Pública Indevida):** `INSERT`/`UPDATE` em `produtos`, `campanhas`, `categorias`, `configuracoes_site`, `b2b_assets`, `galeria_b2b`, `notificacoes_push_queue`.
   - **Bloqueado (RPCs):** todas as 5 `admin_*`, `increment_coupon_usage`, `increment_daily_metrics`, `reservar_numeros_rifa`, além da confirmação de ausência de `inserir_review` e da sobrecarga `reservar_numeros_rifa(bigint, ...)`.
   - **Defesa em Profundidade Interna (`SQLSTATE 42501`):** simulação direta via `psql` definindo `request.jwt.claims = '{"role":"authenticated"}'` dentro da função `SECURITY DEFINER`, confirmando rejeição imediata.
2. **Backend Autorizado (`service_role`):**
   - Ciclo completo de rifas: `admin_save_raffle_with_prizes` -> `reservar_numeros_rifa` -> `admin_update_participant_status('pago')` -> `admin_draw_raffle_winner` (1º prêmio) -> `admin_set_raffle_winner_by_number` (2º prêmio, finalizando a rifa) -> `admin_delete_raffle`.
   - `increment_daily_metrics` e `push_subscriptions` (formato `keys jsonb` de produção) + `notificacoes_push_queue` (sem disparo de trigger externo).
3. **Concorrência Real (`Promise.all` com clientes independentes):**
   - Duas chamadas simultâneas a `reservar_numeros_rifa` disputando o mesmo número `7`: exatamente `1` sucesso e `1` falha de conflito.
   - Duas chamadas simultâneas a `increment_coupon_usage` em cupom com `limite_uso = 1`: exatamente `1` incremento (`success: true`) e `1` bloqueio (`success: false`).

---

## 3. Estado do Ambiente Local para Retomada no PowerShell

- Container Docker `supabase_db_gringa-merchant-homologacao` (porta `54322`) e API local (`54321`) permanecem ativos e operacionais.
- O banco local está exatamente no estado **Security Hotfix 1.0 aplicado** (pronto para inspeção ou aplicação sequencial de homologação do Merchant 2.1 e 3.0 Alpha.2 pelo PowerShell, sem dados fictícios residuais).
