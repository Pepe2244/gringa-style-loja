# Merchant 3.0 Alpha.4 — Arquitetura e Compatibilidade Banco ↔ Worker

## 1. Visão Arquitetural
A release **Merchant 3.0 Alpha.4 (`Pre-Operational Stability Release`)** opera exclusivamente em `sync_mode = 'xml_primary_api_readonly'`, `write_locked = true` e `alpha_readonly = true`, preservando integralmente `public.produtos`, `/api/google-feed`, checkout, cupons, rifas e pagamentos.

Componentes principais:
- **PostgreSQL 17 ([20261206000000_merchant_3_0_alpha4_stability.sql](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/supabase/migrations/20261206000000_merchant_3_0_alpha4_stability.sql))**: colunas aditivas em `merchant_integrations` (`last_attempt_at`, `last_complete_sync_at`, `last_sync_status`) e `merchant_issues` (`ignored_at`, `ignored_by`, `ignore_reason`, `severity_changed_while_ignored`, `previous_severity`), trigger `trg_enforce_merchant_sync_job_account_id`, ordem de lock padronizada (`pg_advisory_xact_lock -> merchant_integrations -> merchant_sync_jobs`), validação de conta em 6 camadas, origem exclusiva `'google_merchant_api'`, preservação de `ignored` + alerta de severidade, verificação `clock_timestamp()` pré-commit (`ERRCODE 55P03`) e RPC auditada `admin_transition_merchant_issue_status`.
- **Sync Engine & Security Client**: [lib/merchant-api-client.ts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/lib/merchant-api-client.ts), [lib/merchant-sync-core.ts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/lib/merchant-sync-core.ts), [lib/merchant-sync-executor.ts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/lib/merchant-sync-executor.ts), [lib/merchant-sync-runner.ts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/lib/merchant-sync-runner.ts), [lib/google-auth.ts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/lib/google-auth.ts).
- **UI Admin, Server Actions, Rotas e Middleware**: [components/admin/Merchant3AlphaPanel.tsx](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/components/admin/Merchant3AlphaPanel.tsx), [app/actions/admin-data.ts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/app/actions/admin-data.ts), rotas `/api/admin/merchant-3/*` e `/api/cron/merchant-sync`, e [middleware.ts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/middleware.ts).
- **Build Sanitizado**: [scripts/build.cjs](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/scripts/build.cjs) e [scripts/audit-open-next-secrets.mjs](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/scripts/audit-open-next-secrets.mjs).

## 2. Matriz de Compatibilidade Banco ↔ Worker (Transição Alpha.3 ↔ Alpha.4)

| Cenário de Transição | Estado da Integração | Assinaturas & Comportamento | Resultado Verificado |
|---|---|---|---|
| **1. Worker Alpha.3 + Banco Alpha.4** | Desativada (`enabled = false`, `MERCHANT_3_ALPHA_ENABLED` off) | `commit_merchant_readonly_sync_result` (9º param `DEFAULT 'succeeded'`) e `fail_merchant_sync_job` (5º param `DEFAULT false`) mantêm uma única assinatura compatível com chamadas de 8 e 4 args da Alpha.3. `claim` retorna `0` linhas com integração desativada. | **COMPÁTIVEL E VERIFICADO** (`verify-alpha4.mjs` cenário #11 em PG `17.12`) |
| **2. Worker Alpha.4 + Banco Alpha.3** | Desativada (`enabled = false`) | `evaluateMerchant3KillSwitches` bloqueia qualquer sync antes de chamar RPCs; `getMerchant3AlphaOverview` usa `select('*')` e trata campos ausentes como `null`; `transitionMerchantIssueStatus` captura `PGRST202`/`42883` com erro orientativo claro. | **COMPATÍVEL E VERIFICADO** (`verify-alpha4.mjs` cenário #0 + teste estático/runner) |
| **3. Worker Alpha.4 + Banco Alpha.4** | Desativada ou Ativada controlada | Todas as garantias P02/P03, kill switches em banco e aplicação, lease `clock_timestamp()`, `partial` vs `succeeded`, `ignored` preservadas e transição auditada operam integralmente. | **TOTALMENTE OPERACIONAL** (`verify-alpha4.mjs` cenários #1–#10 + `npm test`) |
| **4. Rollback (Worker Alpha.3 + Rollback SQL Alpha.4)** | Desativada automaticamente pelo script de rollback | Rollback desativa `enabled = false`, remove trigger P03 e assinaturas Alpha.4, restaura RPCs Alpha.3 com ACLs `42501` e **preserva** registros `partial`, issues `ignored` e `local_audit`. | **SEGURO E VERIFICADO** (`verify-alpha4.mjs` cenário #12 em PG `17.12`) |
| **5. Feed XML & Rotas Comerciais (`/api/google-feed`)** | Qualquer etapa acima | Zero alteração em `public.produtos`, `app/api/google-feed`, `lib/merchant.ts`, checkout, cupons, rifas ou frete. | **INTACTO E VERIFICADO** (`git diff HEAD` vazio + `npm test` + `npm run build` 57/57) |

## 3. Regra de Ouro de Transição Coordenada
1. Manter `merchant_integrations.enabled = false` e `MERCHANT_3_ALPHA_ENABLED` desligada durante toda a troca de banco e Worker.
2. Aplicar **primeiro** a migration SQL `20261206000000_merchant_3_0_alpha4_stability.sql`.
3. Publicar em seguida o Worker **Alpha.4** (compilado com sanitização + gate `audit:bundle` aprovado).
4. Só ativar `MERCHANT_3_ALPHA_ENABLED=true` após validar as `7` rotas públicas (`HTTP 200`).
