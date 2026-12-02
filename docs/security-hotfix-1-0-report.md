# Gringa Style Security Hotfix 1.0 — Relatório Técnico Consolidado

> **Status:** Aplicado e homologado exclusivamente no ambiente local (`127.0.0.1:54322` / `54321`). **Nenhuma alteração foi executada em produção e nenhum deploy foi realizado.**

---

## 1. Relatório de Vulnerabilidades Confirmadas e Riscos Potenciais

### 1.1 Vulnerabilidades Críticas e Altas Confirmadas na Infraestrutura Restaurada (Schema de Produção + Homologação)

| ID | Origem | Achado Confirmado | Impacto / Risco | Status no Hotfix 1.0 |
| --- | --- | --- | --- | --- |
| **VULN-01** | RPC / ACL | Todas as **5 funções administrativas de rifas** (`admin_delete_raffle`, `admin_draw_raffle_winner`, `admin_save_raffle_with_prizes`, `admin_set_raffle_winner_by_number`, `admin_update_participant_status`) são `SECURITY DEFINER` e possuíam `EXECUTE` concedido a `anon` e `authenticated` no ambiente restaurado (em razão de `ALTER DEFAULT PRIVILEGES` e restauração estrutural), sem validação interna de autorização. | Qualquer usuário anônimo ou autenticado comum poderia chamar via PostgREST `/rest/v1/rpc/*` para excluir rifas, forçar sorteios, adulterar prêmios ou aprovar pagamentos manualmente. | **Corrigido** (ACL `REVOKE ALL FROM PUBLIC, anon, authenticated` + guarda interna `SQLSTATE 42501` em todas as 8 RPCs `SECURITY DEFINER`). |
| **VULN-02** | RPC / ACL | `increment_coupon_usage(text)`, `increment_daily_metrics(...)` e `reservar_numeros_rifa(integer, ...)` também usavam `SECURITY DEFINER` com `EXECUTE` para `anon`/`authenticated`. Além disso, `app/actions/checkout.ts` exportava `incrementCouponUsage` como Server Action pública sem autenticação. | Esgotamento intencional de limite de cupons (`limite_uso`), envenenamento de métricas diárias e reserva fraudulenta em massa diretamente via RPC. | **Corrigido** (revogado `EXECUTE` de `PUBLIC/anon/authenticated`, adicionada guarda interna + validação de parâmetros, e removida exportação pública de `incrementCouponUsage`). |
| **VULN-03** | RPC Legada | Existiam 2 funções legadas sem `search_path`: `inserir_review(integer, text, integer, text)` (referenciando tabela inexistente `reviews_produtos`, com `EXECUTE` para `PUBLIC/anon/authenticated`) e `reservar_numeros_rifa(bigint, integer[], text, text)` (sobrecarga sem `SECURITY DEFINER`, sem validações e causando ambiguidade `PGRST203`). | Risco de hijacking de `search_path`, superfície de ataque desnecessária e ambiguidade de assinatura no PostgREST. | **Corrigido** (`DROP FUNCTION IF EXISTS` de ambas as funções legadas). |
| **VULN-04** | Credenciais | `public.configuracoes_site` possuía `GRANT SELECT` na tabela inteira + policy pública (`USING (true)`), expondo `superfrete_token`, `correios_usuario`, `correios_senha` e `cep_origem` via `anon` e `authenticated`. Em `lib/campaign-service.ts` e `components/admin/CampaignManager.tsx`, havia leitura direta dessa tabela pelo cliente público. | Vazamento de credenciais de integração logística (SuperFrete e Correios) via REST `GET /rest/v1/configuracoes_site?select=*`. | **Corrigido** (revogado `SELECT` na tabela; `GRANT SELECT` apenas nas 5 colunas públicas não sensíveis; criada view `configuracoes_site_publica` com `security_invoker = true`; `campaign-service.ts` migrado para view e `CampaignManager.tsx` para Server Action admin). |
| **VULN-05** | RLS / Privilégios | **17/17 tabelas** tinham `GRANT ALL` para `anon` e `authenticated` no ambiente restaurado, combinados com policies permissivas antigas: `Autenticados gerenciam produtos/campanhas/categorias/configuracoes` (`TO authenticated USING (true)`), `Enable all access for authenticated users` em `b2b_assets` e `galeria_b2b`, `Permitir inscrição pública` e leitura irrestrita (`user_id IS NULL`) em `push_subscriptions`, `Permitir inserção de notificações para autenticados` / leitura pública em `notificacoes_push_queue`, e `Permitir leitura pública de configurações` (sobrepondo o filtro `dias_novo`). | Qualquer usuário autenticado comum no Supabase Auth poderia escrever/apagar catálogo, campanhas, categorias, configurações e mídias B2B diretamente via PostgREST, além de ler fila de notificações e inscrições Web Push (`endpoint`/`keys`). | **Corrigido** (todas as policies permissivas/legadas removidas; `REVOKE ALL` nas 17 tabelas; `service_role` only nas 9 tabelas privadas; leitura pública estrita apenas nas tabelas/colunas de catálogo; `ALTER DEFAULT PRIVILEGES` endurecido para `postgres`). |
| **VULN-06** | Trigger Legado | Em `schema_producao.sql`, o trigger `trigger_push_on_insert` na tabela `notificacoes_push_queue` executa `supabase_functions.http_request` apontando para o projeto Supabase externo legado `https://tsilaaurmpahookyanbe.supabase.co/functions/v1/send-push` com um token `Bearer <JWT service_role>` hardcoded. | Exposição de chave `service_role` de projeto externo no schema SQL, acoplamento legado quebrado e disparo automático indevido a cada `INSERT` na fila. | **Corrigido** (`DROP TRIGGER IF EXISTS trigger_push_on_insert` na migração e remoção do plano de restauração no rollback; definida arquitetura substituta segura abaixo). |
| **VULN-07** | Realtime / PII | A tabela `public.participantes_rifa` estava publicada na `supabase_realtime` em `schema_producao.sql`. | Exposição potencial de eventos de participantes em tempo real caso permissões fossem afrouxadas. | **Corrigido** (removida `participantes_rifa` de `supabase_realtime`; mantida apenas `public.rifas`). |
| **VULN-08** | Schema Drift | Diferenças entre `schema_producao.sql` e o código/migração consolidada: (a) `rifas` em produção não possui `preco_numero_desconto_quantidade`/`preco_numero_desconto` (quebraria `reservar_numeros_rifa` e `admin_save_raffle_with_prizes`); (b) `cupons` em produção usa `limite_uso`/`usos_atuais` sem `limite_usos`/`quantidade_usos` (quebraria `increment_coupon_usage` e o fallback de `checkout.ts`); (c) `push_subscriptions` em produção usa `keys jsonb` em vez de colunas `auth`/`p256dh`. | Falhas silenciosas ou erros `42703` (`column does not exist`) em produção ao reservar rifas, incrementar cupons ou salvar inscrições push. | **Corrigido** (leitura/escrita resiliente via `to_jsonb(...)` e checagem de colunas nas RPCs e fallbacks no código). |

### 1.2 Auditoria de Autenticação Administrativa (`AGENTE 4`)
- O painel admin utiliza sessão HMAC-SHA256 assinada em cookie `HttpOnly; SameSite=Strict` (`lib/admin-auth.ts`), verificada no Edge (`middleware.ts` para `/api/admin/*`) e em todas as Server Actions (`app/actions/admin-data.ts` via `runAdmin`, `app/actions/rifa.ts`, `app/actions/campanha.ts`, `app/actions/produtos.ts`) e rotas protegidas (`/api/upload`, `/api/analytics/session` GET, `/api/indexnow`).
- **Não** existe confiança em usuário `authenticated` comum do Supabase Auth em nenhum endpoint administrativo da aplicação; a falha residia no banco de dados (policies RLS `TO authenticated` e `EXECUTE` em RPCs `admin_*`).

### 1.3 Riscos Potenciais Remanescentes (Pendentes de Ação em Produção)
1. **Confirmar estado real de produção com script read-only:** A diferença entre `schema_producao.sql` (que tinha `REVOKE ALL` nas 8 RPCs `SECURITY DEFINER`, mas mantinha `ALTER DEFAULT PRIVILEGES` aberto e `GRANT SELECT` amplo em `configuracoes_site`, `galeria_b2b`, `produtos_id_seq`, etc.) e o ambiente restaurado local (11/11 funções executáveis por `anon`/`authenticated`) precisa ser confirmada em produção usando exclusivamente `supabase/audits/security_hotfix_1_0_prod_readonly_audit.sql`.
2. **Credenciais potencialmente expostas:** `superfrete_token`, `correios_usuario`, `correios_senha` (expostos via `configuracoes_site`) e o JWT `service_role` do projeto externo `tsilaaurmpahookyanbe` precisam de rotação/revogação conforme plano em [security-hotfix-1-0-credential-rotation.md](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/docs/security-hotfix-1-0-credential-rotation.md).

---

## 2. Matriz de Permissões — Antes vs. Depois

### 2.1 Tabelas e Colunas (17 Tabelas em `public`)

| Tabela | Antes (Homologação Restaurada) | Antes (Dump Produção) | Depois (Security Hotfix 1.0) |
| --- | --- | --- | --- |
| `analytics_daily_metrics` | `anon/auth`: ALL + RLS ON (0 policies) | `service_role`: ALL; seq: `anon/auth` ALL | `service_role` ONLY (0 privilégios `anon/auth` em tabela e sequência) |
| `analytics_events` | `anon/auth`: ALL + RLS ON (0 policies) | `service_role`: ALL; seq: `anon/auth` ALL | `service_role` ONLY |
| `analytics_sessions` | `anon/auth`: ALL + RLS ON (0 policies) | `service_role`: ALL; seq: `anon/auth` ALL | `service_role` ONLY |
| `cupons` | `anon/auth`: ALL + RLS ON (0 policies) | `service_role`: ALL | `service_role` ONLY |
| `galeria_b2b` | `anon/auth`: ALL + policies `Enable all access for authenticated` e `Enable read access for all` | `anon/auth`: ALL + mesmas policies permissivas | `service_role` ONLY (0 policies e 0 privilégios `anon/auth`) |
| `notificacoes_push_queue` | `anon/auth`: ALL + policies leitura pública e INSERT para `authenticated` + trigger JWT externo | `service_role`: ALL + mesmas policies permissivas + trigger JWT externo | `service_role` ONLY (policies antigas e `trigger_push_on_insert` removidos) |
| `participantes_rifa` | `anon/auth`: ALL + Realtime publicado | `service_role`: ALL + Realtime publicado | `service_role` ONLY + **removida da `supabase_realtime`** |
| `pedidos` | `anon/auth`: ALL + RLS ON (0 policies) | `service_role`: ALL; seq: `anon/auth` ALL | `service_role` ONLY |
| `push_subscriptions` | `anon/auth`: ALL + policies INSERT público e SELECT `user_id IS NULL` | `service_role`: ALL + mesmas policies permissivas | `service_role` ONLY (API `/api/push/subscribe` grava via `service_role`) |
| `b2b_assets` | `anon/auth`: ALL + policy `Enable all access for authenticated` | `anon/auth`: SELECT + policy `Enable all access for authenticated` | `anon/auth`: `SELECT` ONLY (`public_read_b2b_assets`); `service_role`: ALL |
| `campanhas` | `anon/auth`: ALL + policy `Autenticados gerenciam campanhas` | `anon/auth`: SELECT + policy `Autenticados gerenciam campanhas` | `anon/auth`: `SELECT` ONLY (`public_read_campanhas`); `service_role`: ALL |
| `categorias` | `anon/auth`: ALL + policy `Autenticados gerenciam categorias` | `anon/auth`: SELECT + policy `Autenticados gerenciam categorias` | `anon/auth`: `SELECT` ONLY (`public_read_categorias`); `service_role`: ALL |
| `rifas` | `anon/auth`: ALL + policy `public_read_rifas` | `anon/auth`: SELECT + policy `public_read_rifas` | `anon/auth`: `SELECT` ONLY (`public_read_rifas`); `service_role`: ALL (+ Realtime) |
| `configuracoes` | `anon/auth`: ALL + policy irrestrita + policies `dias_novo` | `anon/auth`: SELECT + policy irrestrita + `restrict_configuracoes_dias_novo` | `anon/auth`: `SELECT` ONLY + policies `dias_novo` (PERMISSIVE + RESTRICTIVE); `service_role`: ALL |
| `configuracoes_site` | `anon/auth`: ALL (incluindo `superfrete_token`, `correios_usuario`, `correios_senha`) + policy `Autenticados gerenciam` | `anon/auth`: SELECT em **todas** as colunas (expondo 3 credenciais) + policy `Autenticados gerenciam` | `anon/auth`: `SELECT` apenas `(id, campanha_ativa_id, notificacoes_push_ativas, frete_ativo, updated_at)`; **credenciais bloqueadas (`service_role` ONLY)**; view `configuracoes_site_publica` (`security_invoker=true`) |
| `premios` | `anon/auth`: ALL + policy `public_read_premios` | `anon/auth`: SELECT apenas em 5 colunas públicas | `anon/auth`: `SELECT (id, rifa_id, ordem, descricao, imagem_url)` ONLY (PII de vencedores bloqueada); `service_role`: ALL |
| `produtos` | `anon/auth`: ALL + policy `Autenticados gerenciam produtos` | `anon/auth`: SELECT por coluna + policy `Autenticados gerenciam produtos` | `anon/auth`: `SELECT` apenas nas colunas públicas da whitelist (Merchant interno/legado oculto); `service_role`: ALL |

### 2.2 Sequências e Default Privileges
- **Antes:** Todas as 13 sequências em `public` tinham `USAGE, SELECT, UPDATE` para `anon` e `authenticated`. `pg_default_acl` para `postgres` e `supabase_admin` concedia `ALL` em `TABLES`, `SEQUENCES` e `FUNCTIONS` para `anon` e `authenticated`.
- **Depois:** Todas as sequências revogadas de `PUBLIC, anon, authenticated` (`service_role` ONLY). `ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public` endurecido para conceder `TABLES`, `SEQUENCES` e `FUNCTIONS` apenas a `postgres` e `service_role` (com tentativa resiliente para `supabase_admin` quando o executor possuir privilégio).

### 2.3 Funções RPC em `public` (11 Funções Auditadas)

| Função | Antes (Homologação) | Depois (Hotfix 1.0) | `SECURITY DEFINER` / `search_path` / Guarda |
| --- | --- | --- | --- |
| `admin_delete_raffle(integer)` | `anon/auth`: EXECUTE | **Apenas `service_role`** | `SECURITY DEFINER`, `public, pg_temp`, guarda `42501` |
| `admin_draw_raffle_winner(integer, integer)` | `anon/auth`: EXECUTE | **Apenas `service_role`** | `SECURITY DEFINER`, `public, pg_temp`, guarda `42501` |
| `admin_save_raffle_with_prizes(jsonb, jsonb)` | `anon/auth`: EXECUTE | **Apenas `service_role`** | `SECURITY DEFINER`, `public, pg_temp`, guarda `42501` + fix drift `rifas` |
| `admin_set_raffle_winner_by_number(integer, integer, integer)` | `anon/auth`: EXECUTE | **Apenas `service_role`** | `SECURITY DEFINER`, `public, pg_temp`, guarda `42501` |
| `admin_update_participant_status(integer, integer, text)` | `anon/auth`: EXECUTE | **Apenas `service_role`** | `SECURITY DEFINER`, `public, pg_temp`, guarda `42501` |
| `increment_coupon_usage(text)` | `anon/auth`: EXECUTE | **Apenas `service_role`** | `SECURITY DEFINER`, `public, pg_temp`, guarda `42501` + fix drift `cupons` |
| `increment_daily_metrics(...)` | `anon/auth`: EXECUTE | **Apenas `service_role`** | `SECURITY DEFINER`, `public, pg_temp`, guarda `42501` + validação inputs |
| `reservar_numeros_rifa(integer, integer[], text, text)` | `anon/auth`: EXECUTE | **Apenas `service_role`** | `SECURITY DEFINER`, `public, pg_temp`, guarda `42501` + fix drift `rifas` |
| `reservar_numeros_rifa(bigint, integer[], text, text)` | `anon/auth`: EXECUTE (sem `SECURITY DEFINER`, ambígua) | **REMOVIDA (`DROP FUNCTION`)** | N/A |
| `inserir_review(integer, text, integer, text)` | `PUBLIC/anon/auth`: EXECUTE (tabela inexistente) | **REMOVIDA (`DROP FUNCTION`)** | N/A |
| `set_produtos_updated_at()` | `PUBLIC/anon/auth`: EXECUTE (sem `search_path`) | **Apenas `service_role`** | Trigger function com `SET search_path = public, pg_temp` |

---

## 3. Inventário Completo das Chamadas RPC no Código

| Função RPC | Arquivo e Linha | Cliente Utilizado | Controle de Acesso / Origem |
| --- | --- | --- | --- |
| `admin_update_participant_status` | `app/actions/admin-data.ts:1539` | `createSupabaseAdminClient()` (`service_role`) | Server Action protegida por `runAdmin()` -> `isAdminAuthenticated()` |
| `reservar_numeros_rifa` | `app/actions/rifa.ts:43` | `createSupabaseAdminClient()` (`service_role`) | Server Action pública validada no servidor (status `'ativa'`, limites, regex) |
| `admin_save_raffle_with_prizes` | `app/actions/rifa.ts:145` | `createSupabaseAdminClient()` (`service_role`) | Server Action protegida por `isAdminAuthenticated()` |
| `admin_delete_raffle` | `app/actions/rifa.ts:168` | `createSupabaseAdminClient()` (`service_role`) | Server Action protegida por `isAdminAuthenticated()` |
| `admin_draw_raffle_winner` | `app/actions/rifa.ts:239` | `createSupabaseAdminClient()` (`service_role`) | Server Action protegida por `isAdminAuthenticated()` |
| `admin_set_raffle_winner_by_number` | `app/actions/rifa.ts:280` | `createSupabaseAdminClient()` (`service_role`) | Server Action protegida por `isAdminAuthenticated()` |
| `increment_coupon_usage` | `app/actions/checkout.ts:73` | `createSupabaseAdminClient()` (`service_role`) | Função interna `incrementCouponUsageInternal()` chamada apenas dentro de `createOrderRecord()` |
| `increment_daily_metrics` | `app/api/analytics/session/route.ts:213` | `createSupabaseAdminClient()` (`service_role`) | Route Handler `POST /api/analytics/session` com validação estrita de payload e rate-limit no Edge |
| `claim_merchant_sync_job` | `lib/merchant-sync-runner.ts:520` | `createSupabaseAdminClient()` (`service_role`) | Merchant 3.0 Alpha.2 (admin / cron autenticado) |
| `renew_merchant_sync_lease` | `lib/merchant-sync-runner.ts:524` | `createSupabaseAdminClient()` (`service_role`) | Merchant 3.0 Alpha.2 (admin / cron autenticado) |
| `commit_merchant_readonly_sync_result` | `lib/merchant-sync-runner.ts:532` | `createSupabaseAdminClient()` (`service_role`) | Merchant 3.0 Alpha.2 (admin / cron autenticado) |
| `fail_merchant_sync_job` | `lib/merchant-sync-runner.ts:536` | `createSupabaseAdminClient()` (`service_role`) | Merchant 3.0 Alpha.2 (admin / cron autenticado) |
| `inserir_review` | **Nenhuma ocorrência no código** | N/A | Função órfã removida |
| `reservar_numeros_rifa(bigint, ...)` | **Nenhuma chamada direta com `bigint`** | N/A | Sobrecarga legada removida (evita ambiguidade `PGRST203`) |

---

## 4. Substituição Segura de Notificações Web Push (`AGENTE 5`)

1. **Situação encontrada:** O trigger `trigger_push_on_insert` em `public.notificacoes_push_queue` chamava o endpoint de outro projeto Supabase (`https://tsilaaurmpahookyanbe.supabase.co/functions/v1/send-push`) embutindo um JWT `service_role` na definição SQL. Enquanto isso, o repositório já possui a Edge Function própria [supabase/functions/send-push/index.ts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/supabase/functions/send-push/index.ts) que valida `Authorization: Bearer <SUPABASE_SERVICE_ROLE_KEY>` ou `x-webhook-secret: <PUSH_WEBHOOK_SECRET>` e suporta os segredos VAPID sem custo adicional.
2. **Correções aplicadas neste hotfix:**
   - Trigger externo removido via `DROP TRIGGER IF EXISTS trigger_push_on_insert ON public.notificacoes_push_queue;`.
   - `app/api/push/subscribe/route.ts` passou a suportar fallback automático entre colunas diretas (`auth`, `p256dh`) e o formato de produção (`keys jsonb`).
   - `supabase/functions/send-push/index.ts` passou a usar comparação em tempo constante (`constantTimeEqual` via SHA-256), leitura compatível de `sub.auth ?? sub.keys?.auth` e fallback no update de status da fila.
3. **Mecanismo substituto recomendado (custo R$ 0,00):**
   - Configurar um **Database Webhook nativo do próprio projeto Supabase** (ou invocação direta autenticada via `fetch` dentro das Server Actions `createPushNotification` / `approvePushNotification` em `app/actions/admin-data.ts`) apontando para a Edge Function **do projeto atual** (`<NEXT_PUBLIC_SUPABASE_URL>/functions/v1/send-push`) apenas quando `status = 'aprovado'`, autenticando com `x-webhook-secret: process.env.PUSH_WEBHOOK_SECRET` (nunca gravando JWT ou secret no código SQL versionado).

---

## 5. Estratégia Segura de Rollback (Entregável #5)

- Arquivo versionado: [20261130120000_security_hotfix_1_0_rollback.sql](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/supabase/rollbacks/20261130120000_security_hotfix_1_0_rollback.sql).
- **Garantias do rollback:**
  1. Remove a view `public.configuracoes_site_publica` (o código em `lib/campaign-service.ts` possui fallback automático para `configuracoes_site`, garantindo zero downtime).
  2. Restaura as assinaturas anteriores das funções `admin_*` e `reset search_path` de `set_produtos_updated_at()`, executando em transação atômica (`BEGIN; ... COMMIT;`).
  3. **Nunca** recria o trigger `trigger_push_on_insert` com JWT ou URL de projeto externo, nem reabre escrita irrestrita para `anon`/`authenticated` ou leitura de `superfrete_token`/`correios_usuario`/`correios_senha`.
  4. Caso o código da aplicação precise ser revertido em conjunto, basta fazer `git revert` dos commits de aplicação mantendo as proteções mínimas no banco até nova janela controlada.

---

## 6. Ordem de Implantação Compatível com Merchant 2.1 e 3.0 Alpha.2 (Entregável #10)

> **Aguardar autorização explícita antes de executar qualquer etapa em produção.**

1. **Auditoria Read-Only em Produção:** Executar [security_hotfix_1_0_prod_readonly_audit.sql](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/supabase/audits/security_hotfix_1_0_prod_readonly_audit.sql) no SQL Editor de produção (somente leitura) e comparar com o baseline de homologação.
2. **Backup Pré-Implantação:** Confirmar snapshot/backup atualizado de produção antes de iniciar.
3. **Aplicar Security Hotfix 1.0 no Banco de Produção:** Executar [20261130120000_security_hotfix_1_0.sql](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/supabase/migrations/20261130120000_security_hotfix_1_0.sql) e reexecutar o script de auditoria read-only para confirmar 0 brechas.
4. **Deploy da Aplicação (Hotfix 1.0):** Publicar as alterações de aplicação (`lib/campaign-service.ts`, `app/actions/admin-data.ts`, `components/admin/CampaignManager.tsx`, `app/actions/checkout.ts`, `app/api/push/subscribe/route.ts`, Edge Function `send-push`).
5. **Rotação de Credenciais:** Executar o plano em [security-hotfix-1-0-credential-rotation.md](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/docs/security-hotfix-1-0-credential-rotation.md) (SuperFrete, Correios, projeto externo legado, `PUSH_WEBHOOK_SECRET`).
6. **Implantação Merchant 2.1:** Aplicar [20261201000000_merchant_2_1_logistics_and_policies.sql](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/supabase/migrations/20261201000000_merchant_2_1_logistics_and_policies.sql) (compatibilidade validada em transação real sobre o Hotfix 1.0).
7. **Implantação Merchant 3.0 Alpha.2:** Configurar Google Cloud / Merchant API e aplicar [20261205000000_merchant_3_0_alpha_core.sql](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/supabase/migrations/20261205000000_merchant_3_0_alpha_core.sql) (compatibilidade validada em transação real sobre o Hotfix 1.0 + Merchant 2.1).
