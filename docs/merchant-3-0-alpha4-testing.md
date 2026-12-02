# Merchant 3.0 Alpha.4 — Matriz de Testes, Verificação e Evidências

## 1. Resumo Executivo de Execuções Verificadas

| Suite / Verificação | Comando | Resultado Observado | Ambiente |
|---|---|---|---|
| TypeScript | `npm run typecheck` | PASS (`exit 0`) | Workspace local |
| ESLint | `npm run lint` | PASS (`exit 0`) | Workspace local |
| Testes unitários e integração | `npm test` | **153 / 153 PASS** (`0` fail, `0` skipped) | Node `v24.21.0` + PG `17.12` |
| Verificação Alpha.4 isolada | `node scripts/verify-alpha4.mjs` | **11 / 11 PASS** (banco descartável removido) | PostgreSQL `17.12` |
| Verificação Hotfix 1.0 RC isolada | `node scripts/verify-hotfix-1-0-rc.mjs` | **10 / 10 PASS** (banco descartável removido) | PostgreSQL `17.12` |
| Verificação Alpha.3 isolada | `node scripts/verify-alpha3.mjs` | **18 / 18 PASS** (banco descartável removido) | PostgreSQL `17.12` |
| PostgREST bloqueio anônimo | Consulta HTTP `GET`/`POST` | **10 / 10 HTTP 401 (`42501`)** (5 tabelas + 5 RPCs Alpha.3; Alpha.4 RPC testada em `verify-alpha4.mjs`) | Kong/PostgREST `127.0.0.1:54321` |
| Build produção Next.js + OpenNext | `npm run build` | PASS (`exit 0`, `57/57` páginas estáticas, `.open-next/worker.js` gerado) | Next.js `16.4.6` / OpenNext `1.20.14` |
| Auditoria bundle `.open-next/` | Varredura sanitizada (`1.751` arquivos / `7` chaves) | `0` vazamentos em client/server/worker; `7` em `cloudflare/next-env.mjs` por `.env.local` local | Bundle local |

## 2. Matriz de Cobertura dos 80 Cenários de QA

### Bloco A — Banco de Dados, Concorrência, Leases e Kill Switches (Cenários 1–20)
| # | Cenário | Evidência / Fonte | Status |
|---|---|---|---|
| 1 | Aplicação incremental Alpha.4 sobre Alpha.3 | `scripts/verify-alpha4.mjs` #1 | PASS |
| 2 | Idempotência 2x consecutivas da migration Alpha.4 | `scripts/verify-alpha4.mjs` #1 | PASS |
| 3 | Preservação de 23 tabelas e 23 RLS pós-migration | `scripts/verify-alpha4.mjs` #1 + `psql` | PASS |
| 4 | Bloqueio de `claim_merchant_sync_job` com integração desativada | `scripts/verify-alpha4.mjs` #2 | PASS |
| 5 | Rejeição de `provider` incompatível | `scripts/verify-alpha4.mjs` #3 | PASS |
| 6 | Rejeição de `job_type` incompatível | `scripts/verify-alpha4.mjs` #3 | PASS |
| 7 | Rejeição de `job_id` inexistente | `scripts/verify-alpha4.mjs` #3 | PASS |
| 8 | Concorrência real com 2 conexões paralelas (`claim` único vencedor) | `scripts/verify-alpha4.mjs` #4 | PASS |
| 9 | Cancelamento automático de jobs `queued` de conta divergente | `scripts/verify-alpha4.mjs` #4 | PASS |
| 10 | Rejeição de `account_id` divergente no parâmetro da RPC | `scripts/verify-alpha4.mjs` #5 | PASS |
| 11 | Rejeição de `account_id` divergente em `p_statuses` | `scripts/verify-alpha4.mjs` #5 | PASS |
| 12 | Rejeição de `account_id` divergente em `p_issues` | `scripts/verify-alpha4.mjs` #5 | PASS |
| 13 | Rejeição de `account_id` divergente em `p_reconciliation_scopes` | `scripts/verify-alpha4.mjs` #5 | PASS |
| 14 | Expiração de lease real com `clock_timestamp()` em `America/Sao_Paulo` e `UTC` | `scripts/verify-alpha4.mjs` #8 + `verify-alpha3.mjs` #17/#18 | PASS |
| 15 | Desativação da integração durante execução cancela job com 0 persistências | `scripts/verify-alpha4.mjs` #9 | PASS |
| 16 | Bloqueio `42501` e ACL para `anon` e `authenticated` nas RPCs Alpha.4 | `scripts/verify-alpha4.mjs` #10 | PASS |
| 17 | PostgREST bloqueia acesso direto às 5 tabelas Merchant e RPCs (`401` / `42501`) | Verificação HTTP `127.0.0.1:54321` | PASS |
| 18 | Rollback não destrutivo preserva linhas e mantém segurança | `scripts/verify-alpha4.mjs` #11 | PASS |
| 19 | Reaplicação Alpha.4 após rollback conclui sem erros | `scripts/verify-alpha4.mjs` #11 | PASS |
| 20 | Cadeia completa Hotfix 1.0 + Merchant 2.1 + Alpha.3 íntegra | `verify-hotfix-1-0-rc.mjs` (10/10) + `verify-alpha3.mjs` (18/18) | PASS |

### Bloco B — Sync Parcial vs Completo e Preservação de Issues Ignoradas (Cenários 21–38)
| # | Cenário | Evidência / Fonte | Status |
|---|---|---|---|
| 21 | Sync completo atualiza `last_complete_sync_at` e `last_sync_status = 'succeeded'` | `scripts/verify-alpha4.mjs` #6 + `merchant-3-alpha4-stability.test.mts` | PASS |
| 22 | Sync com paginação incompleta classifica como `partial` | `tests/merchant-3-alpha4-stability.test.mts` | PASS |
| 23 | Sync truncado por `maxPages` classifica como `partial` | `tests/merchant-3-alpha4-stability.test.mts` | PASS |
| 24 | Falha em `list_data_sources` classifica como `partial` (`DATA_SOURCES_FETCH_FAILED`) | `tests/merchant-3-alpha4-stability.test.mts` | PASS |
| 25 | Produto Google sem `productStatus` ou `itemLevelIssues` classifica como `partial` | `tests/merchant-3-alpha4-stability.test.mts` | PASS |
| 26 | Produtos Google não mapeados classificam como `partial` (`UNMATCHED_GOOGLE_PRODUCTS`) | `tests/merchant-3-sync-runner.test.mts` | PASS |
| 27 | `offerId` duplicado classifica como `partial` (`DUPLICATE_OFFER_IDS`) | `tests/merchant-3-alpha4-stability.test.mts` | PASS |
| 28 | Resposta vazia do Google com catálogo local ativo classifica como `partial` e bloqueia auto-resolução | `tests/merchant-3-alpha4-stability.test.mts` | PASS |
| 29 | Resposta vazia com catálogo local vazio permite conclusão limpa | `tests/merchant-3-alpha4-stability.test.mts` | PASS |
| 30 | Sync `partial` grava `last_sync_status = 'partial'` e mantém `last_complete_sync_at` inalterado/nulo | `scripts/verify-alpha4.mjs` #6 | PASS |
| 31 | Issue com status `ignored` é preservada no commit (não reabre automaticamente) | `scripts/verify-alpha4.mjs` #7 | PASS |
| 32 | Issue `ignored` recebe atualização de `last_seen_at` durante novo sync | `scripts/verify-alpha4.mjs` #7 | PASS |
| 33 | Mudança de severidade em issue `ignored` aciona `severity_changed_while_ignored = true` e `previous_severity` | `scripts/verify-alpha4.mjs` #7 | PASS |
| 34 | Transição manual `open -> ignored` via `admin_transition_merchant_issue_status` grava motivo e autor | `scripts/verify-alpha4.mjs` #7 | PASS |
| 35 | Transição manual `ignored -> open` limpa metadados e grava `audit_logs` | `scripts/verify-alpha4.mjs` #7 | PASS |
| 36 | Auto-resolução granular ocorre apenas para pares `(produto_id, reporting_context)` observados completos | `tests/merchant-3-sync-runner.test.mts` + `verify-alpha3.mjs` | PASS |
| 37 | Alteração de conta suspende auto-resolução preservando histórico | `tests/merchant-3-sync-runner.test.mts` + `verify-alpha3.mjs` #9 | PASS |
| 38 | Worker lento com renovação de lease negada aborta antes de `commitSyncResult` | `tests/merchant-3-sync-runner.test.mts` + `verify-alpha3.mjs` #3 | PASS |

### Bloco C — Segurança da API, Resiliência HTTP, Paginação, Auth e Redação (Cenários 39–60)
| # | Cenário | Evidência / Fonte | Status |
|---|---|---|---|
| 39 | Feature flag `MERCHANT_3_ALPHA_ENABLED` fail-closed em produção | `tests/merchant-3-alpha4-stability.test.mts` + `merchant-3-sync-queue.test.mts` | PASS |
| 40 | `ALPHA_WRITE_LOCKED` impede habilitação de escrita em `saveMerchantIntegrationSettings` | `tests/merchant-3-alpha4-stability.test.mts` | PASS |
| 41 | Bloqueio explícito de métodos `PUT`/`PATCH`/`DELETE` e `POST` não allowlisted | `tests/merchant-3-api-client.test.mts` + `merchant-3-alpha4-stability.test.mts` | PASS |
| 42 | Bloqueio de path traversal (`..`, `%2e`), backslash e CRLF na URL | `tests/merchant-3-alpha4-stability.test.mts` | PASS |
| 43 | Bloqueio de domínio externo diferente de `merchantapi.googleapis.com` | `tests/merchant-3-alpha4-stability.test.mts` | PASS |
| 44 | Erro `401` classificado como terminal (`p_terminal = true`, sem retentativa cega) | `tests/merchant-3-alpha4-stability.test.mts` | PASS |
| 45 | Erro `403` classificado como terminal | `tests/merchant-3-alpha4-stability.test.mts` | PASS |
| 46 | Erro `404` classificado como terminal | `tests/merchant-3-alpha4-stability.test.mts` | PASS |
| 47 | Resposta `429` respeita header `Retry-After` dentro do limite de Worker | `tests/merchant-3-alpha4-stability.test.mts` | PASS |
| 48 | Erro transiente `503` realiza retry e recupera sucesso | `tests/merchant-3-alpha4-stability.test.mts` | PASS |
| 49 | Timeout (`AbortError`) tratado sem derrubar pipeline silenciosamente | `tests/merchant-3-alpha4-stability.test.mts` | PASS |
| 50 | JSON malformado gera `INVALID_JSON` terminal | `tests/merchant-3-alpha4-stability.test.mts` | PASS |
| 51 | Token de paginação repetido (`nextPageToken` loop) aborta com `PAGINATION_TOKEN_LOOP` terminal | `tests/merchant-3-alpha4-stability.test.mts` | PASS |
| 52 | `buildMerchantIssueKey` neutraliza separador interno `::` contra colisões | `tests/merchant-3-alpha4-stability.test.mts` | PASS |
| 53 | `redactSensitiveText` oculta JWTs (`eyJ...`), `ya29...`, `sb_secret_...` e chaves PEM | `tests/merchant-3-alpha4-stability.test.mts` | PASS |
| 54 | `sanitizeAuditState` remove chaves sensíveis aninhadas antes de auditar | `tests/merchant-3-sync-queue.test.mts` | PASS |
| 55 | Autenticação admin HMAC v2 constant-time + invalidação por rotação + rate limiting | `tests/security-hardening-1-1-auth.test.mts` | PASS |
| 56 | Server Actions administrativas exigem autenticação admin (`runAdmin`) | `tests/security-hotfix-1-0-unit.test.mts` + `merchant-3-alpha4-stability.test.mts` | PASS |
| 57 | Rotas admin e cron enviam `Cache-Control: no-store` e `/api/cron/merchant-sync` retorna `503` se flag off | `tests/merchant-3-alpha4-stability.test.mts` | PASS |
| 58 | `middleware.ts` aplica rate limiting dedicado a `/api/cron/merchant-sync` | `tests/merchant-3-alpha4-stability.test.mts` | PASS |
| 59 | Imutabilidade das migrations anteriores verificada via `git diff HEAD` | `tests/merchant-3-alpha4-stability.test.mts` | PASS |
| 60 | Auditoria de vazamento de segredos no bundle `.open-next/` (`0` hits cliente/server/worker) | Script de auditoria sanitizada (`1.751` arquivos) | PASS |

### Bloco D — Regressão Comercial, Build, UI Admin e Prontidão Operacional (Cenários 61–80)
| # | Cenário | Evidência / Fonte | Status |
|---|---|---|---|
| 61 | Cálculo de preços de checkout, PIX e trava de preço no servidor | `tests/checkout-pricing.test.mts` | PASS |
| 62 | Cupons (validade, limite de uso, mínimo, tipo geral/produto) | `tests/checkout-pricing.test.mts` | PASS |
| 63 | Promoções pontuais, campanhas e `sale_price_effective_date` | `tests/promotional-pricing.test.mts` + `feed-pricing.test.mts` | PASS |
| 64 | Mapeamento de todos os 22 IDs de produtos para `offerId` Google Merchant | `tests/merchant-3-api-client.test.mts` | PASS |
| 65 | Variantes XML, schema JSON-LD, disponibilidade e slugs canônicos | `tests/merchant-xml-and-variants.test.mts` + `search-and-slugs.test.mts` | PASS |
| 66 | Fallback regional de frete (Faixas 1–5) e conversão por peso | `tests/shipping-fallback.test.mts` | PASS |
| 67 | Validação de CPF e formatação de entrada | `tests/validation.test.mts` | PASS |
| 68 | Prontidão comercial e diagnóstico de políticas logísticas | `tests/merchant-diagnostics.test.mts` + `merchant-logistics-and-schema.test.mts` | PASS |
| 69 | Rifa: status `pausada`, proteção de prêmios sorteados e reserva concorrente | `tests/security-hotfix-1-0-db-integration.test.mts` + `verify-hotfix-1-0-rc.mjs` | PASS |
| 70 | Compilação TypeScript completa (`tsc --noEmit`) | `npm run typecheck` | PASS |
| 71 | Análise estática ESLint (`eslint .`) | `npm run lint` | PASS |
| 72 | Build de produção Next.js 16 + OpenNext Cloudflare (`57/57` páginas) | `npm run build` | PASS |
| 73 | Limpeza de bancos temporários (`0` residuais) e integridade do DB principal | `psql` em `supabase_db_gringa-merchant-homologacao` | PASS |
| 74 | UI Admin exibe métricas `totalSynced/totalLocalProducts`, timestamps e `unverifiedLocalProducts` | Inspeção estática + compilação `Merchant3AlphaPanel.tsx` | PASS |
| 75 | UI Admin exibe filtros e alerta `severity_changed_while_ignored` + botões `Ignorar`/`Reabrir` | Inspeção estática + compilação `Merchant3AlphaPanel.tsx` | PASS |
| 76 | Execução real contra Google Merchant API com credenciais de produção | Bloqueado por política do projeto | PENDENTE (aguarda janela controlada de produção) |
| 77 | Aplicação da migration `20261206000000` em produção e validação de registro remoto | Proibido nesta etapa | PENDENTE (runbook de deploy) |
| 78 | Deploy Cloudflare Workers + confirmação de secrets e cron real | Proibido nesta etapa | PENDENTE (runbook de deploy) |
| 79 | Teste interativo em navegador real no `/admin` conectado ao ambiente publicado | Fora do ambiente local | PENDENTE (checklist pós-deploy) |
| 80 | Primeiro ciclo automatizado de `cleanup_merchant_3_retention` em produção | Depende de agendamento futuro | PENDENTE (pós-ativação) |
