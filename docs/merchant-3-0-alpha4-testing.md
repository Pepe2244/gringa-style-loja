# Merchant 3.0 Alpha.4 — Matriz de Testes e Evidências Honestamente Categorizada (80 Cenários)

## 1. Resumo Real das Execuções Observadas no Final Release Gate

| Execução | Escopo | Resultado Exato | Observações |
|---|---|---|---|
| `npm run typecheck` | Checagem completa TypeScript (`tsc --noEmit`) | **PASS** (`exit 0`) | `0` erros |
| `npm run lint` | Análise estática ESLint (`eslint .`) | **PASS** (`exit 0`) | `0` erros/warnings bloqueantes |
| `npm test` | Suíte automatizada (`node --test tests/*.test.mts`) | **156 / 156 PASS** (`0` fail, `0` skipped) | 153 anteriores preservados + 3 novos testes P01/P02/P03/P04 |
| `node scripts/verify-alpha4.mjs` | Banco descartável PG `17.12` | **13 / 13 PASS** | Inclui transição Alpha.3↔Alpha.4, P02, P03 e rollback com `partial` + `ignored` |
| `node scripts/verify-hotfix-1-0-rc.mjs` | Banco descartável PG `17.12` | **10 / 10 PASS** | Cadeia completa + concorrência real |
| `node scripts/verify-alpha3.mjs` | Banco descartável PG `17.12` | **18 / 18 PASS** | Concorrência real + timezone + reconciliação granular |
| PostgREST local `127.0.0.1:54321` | Requisições `anon` às 5 tabelas e 5 RPCs | **10 / 10 HTTP 401 (`42501`)** | `admin_transition_merchant_issue_status` validada com `42501` em PG `17.12` |
| `npm run build` + `npm run audit:bundle` | Build Next.js 16 + OpenNext com credenciais sintéticas privadas | **PASS** (`57/57` páginas, `1.751` arquivos, **`LEAK_HITS: 0`**) | `.open-next/cloudflare/next-env.mjs` contém somente `NEXT_PUBLIC_*` |

## 2. Distribuição Honesta dos 80 Cenários por Natureza da Evidência

| Categoria de Evidência | Quantidade | % do Total | O que comprova |
|---|---:|---:|---|
| `TESTE REAL (PG 17.12 / PostgREST)` | **31** | 38,75% | Execução real em PostgreSQL `17.12` ou PostgREST HTTP (transações, triggers, concorrência 2 conexões, rollback, RLS/ACLs) |
| `TESTE UNITÁRIO / MOCK` | **31** | 38,75% | Testes automatizados em `node --test` com fixtures/mocks controlados (HTTP 401–503, loop paginação, executor, P01 gate, pricing, frete, auth HMAC) |
| `TESTE ESTÁTICO / ESTRUTURAL` | **9** | 11,25% | Asserções via `git diff HEAD`, regex em código/SQL/rotas/middleware e verificação de estrutura TypeScript/UI compilada |
| `AUDITORIA DE BUILD / BUNDLE` | **4** | 5,00% | `tsc --noEmit`, `eslint .`, `npm run build` (`57/57`) + `npm run audit:bundle` (`LEAK_HITS: 0`) + estado limpo PG |
| `PENDENTE (PRODUÇÃO)` | **5** | 6,25% | Chamada real Google Merchant API, migration remota, deploy Cloudflare real, `/admin` no navegador ao vivo e retenção agendada |
| **TOTAL** | **80** | **100,00%** | **75 verificados localmente + 5 pendentes de produção** |

## 3. Matriz Completa dos 80 Cenários

### Bloco 1 — Banco PostgreSQL 17.12, Transações, Segurança DB e Compatibilidade (`#1–#31`: `TESTE REAL (PG 17.12 / PostgREST)`)
| # | Cenário | Tipo | Fonte | Resultado |
|---|---|---|---|---|
| 1 | Transição Worker Alpha.4 + DB Alpha.3 desativado (integração off, catálogo intacto) | `TESTE REAL (PG 17.12 / PostgREST)` | `verify-alpha4.mjs` #0 | PASS |
| 2 | Aplicação incremental Alpha.4 sobre Alpha.3 + idempotência 2x | `TESTE REAL (PG 17.12 / PostgREST)` | `verify-alpha4.mjs` #1 | PASS |
| 3 | Preservação de 23 tabelas públicas e 23 RLS pós-migration | `TESTE REAL (PG 17.12 / PostgREST)` | `verify-alpha4.mjs` #1 + `psql` | PASS |
| 4 | Trigger `trg_enforce_merchant_sync_job_account_id` rejeita job sem/divergente `account_id` (`22023`) | `TESTE REAL (PG 17.12 / PostgREST)` | `verify-alpha4.mjs` #2 | PASS |
| 5 | Kill switch em `claim_merchant_sync_job` bloqueia claim quando `enabled = false` | `TESTE REAL (PG 17.12 / PostgREST)` | `verify-alpha4.mjs` #2 | PASS |
| 6 | Rejeição explícita de `provider` / `job_type` incompatíveis e `job_id` inexistente | `TESTE REAL (PG 17.12 / PostgREST)` | `verify-alpha4.mjs` #3 | PASS |
| 7 | Concorrência real (2 conexões paralelas) retorna exatamente 1 claim vencedor | `TESTE REAL (PG 17.12 / PostgREST)` | `verify-alpha4.mjs` #4 | PASS |
| 8 | Auto-cancelamento de jobs `queued` legados sem `account_id` | `TESTE REAL (PG 17.12 / PostgREST)` | `verify-alpha4.mjs` #4 | PASS |
| 9 | Auto-cancelamento de jobs `queued` com `account_id` divergente da integração | `TESTE REAL (PG 17.12 / PostgREST)` | `verify-alpha4.mjs` #4 | PASS |
| 10 | P02: `commit` rejeita `issue.source = 'local_audit'` (`INVALID_ISSUE_SOURCE_PAYLOAD`) e preserva linha local | `TESTE REAL (PG 17.12 / PostgREST)` | `verify-alpha4.mjs` #5 | PASS |
| 11 | P02: `commit` rejeita `issue.source` ausente/vazio (`INVALID_ISSUE_SOURCE_PAYLOAD`) | `TESTE REAL (PG 17.12 / PostgREST)` | `verify-alpha4.mjs` #5 | PASS |
| 12 | P03: `commit` rejeita `p_account_id` divergente (`ACCOUNT_ID_MISMATCH_INTEGRATION`) | `TESTE REAL (PG 17.12 / PostgREST)` | `verify-alpha4.mjs` #5 | PASS |
| 13 | P03: `commit` rejeita `status.account_id` ausente ou divergente (`ACCOUNT_ID_MISMATCH_STATUS_PAYLOAD`) | `TESTE REAL (PG 17.12 / PostgREST)` | `verify-alpha4.mjs` #5 | PASS |
| 14 | P03: `commit` rejeita `issue.account_id` ausente ou divergente (`ACCOUNT_ID_MISMATCH_ISSUE_PAYLOAD`) | `TESTE REAL (PG 17.12 / PostgREST)` | `verify-alpha4.mjs` #5 | PASS |
| 15 | P03: `commit` rejeita `scope.account_id` divergente (`ACCOUNT_ID_MISMATCH_SCOPE_PAYLOAD`) | `TESTE REAL (PG 17.12 / PostgREST)` | `verify-alpha4.mjs` #5 | PASS |
| 16 | P03: `commit` rejeita job `running` legado sem `account_id` (`ACCOUNT_ID_MISSING_IN_JOB`) | `TESTE REAL (PG 17.12 / PostgREST)` | `verify-alpha4.mjs` #6 | PASS |
| 17 | Sync `partial` grava `last_sync_status = 'partial'` mantendo `last_complete_sync_at` nulo | `TESTE REAL (PG 17.12 / PostgREST)` | `verify-alpha4.mjs` #6 | PASS |
| 18 | Sync completo (`succeeded`) atualiza `last_complete_sync_at` e resolve apenas escopo observado | `TESTE REAL (PG 17.12 / PostgREST)` | `verify-alpha4.mjs` #7 | PASS |
| 19 | Issue `ignored` preservada no próximo sync com atualização de `last_seen_at` | `TESTE REAL (PG 17.12 / PostgREST)` | `verify-alpha4.mjs` #7 | PASS |
| 20 | Mudança de severidade em issue `ignored` marca `severity_changed_while_ignored = true` + `previous_severity` | `TESTE REAL (PG 17.12 / PostgREST)` | `verify-alpha4.mjs` #7 | PASS |
| 21 | Transições `open -> ignored -> open -> ignored` via `admin_transition_merchant_issue_status` gravam `audit_logs` | `TESTE REAL (PG 17.12 / PostgREST)` | `verify-alpha4.mjs` #7 | PASS |
| 22 | Lease expirada entre `America/Sao_Paulo` e `UTC` bloqueada com rollback integral (`zero` parciais) | `TESTE REAL (PG 17.12 / PostgREST)` | `verify-alpha4.mjs` #8 + `verify-alpha3.mjs` #17 | PASS |
| 23 | Desativação da integração durante execução faz `renew` retornar `false` e `commit` cancelar com `0` gravações | `TESTE REAL (PG 17.12 / PostgREST)` | `verify-alpha4.mjs` #9 | PASS |
| 24 | ACL + guarda `42501` bloqueiam `anon` e `authenticated` nas RPCs e função da trigger Alpha.4 | `TESTE REAL (PG 17.12 / PostgREST)` | `verify-alpha4.mjs` #10 | PASS |
| 25 | Transição Worker Alpha.3 (4/8 args) no Banco Alpha.4 desativado executa sem erro de assinatura | `TESTE REAL (PG 17.12 / PostgREST)` | `verify-alpha4.mjs` #11 | PASS |
| 26 | Rollback não destrutivo preserva registros sintéticos de sync `partial`, issues `ignored`, `local_audit` e produtos; reaplicação limpa | `TESTE REAL (PG 17.12 / PostgREST)` | `verify-alpha4.mjs` #12 | PASS |
| 27 | PostgREST local bloqueia leitura direta às 5 tabelas Merchant para `anon` (`HTTP 401` / `42501`) | `TESTE REAL (PG 17.12 / PostgREST)` | HTTP `127.0.0.1:54321` | PASS |
| 28 | PostgREST local bloqueia RPCs Merchant publicadas para `anon` (`HTTP 401` / `42501`) | `TESTE REAL (PG 17.12 / PostgREST)` | HTTP `127.0.0.1:54321` | PASS |
| 29 | Reconciliação granular, fencing tokens e lease expiry da suíte Alpha.3 em PG `17.12` | `TESTE REAL (PG 17.12 / PostgREST)` | `verify-alpha3.mjs` (18/18) | PASS |
| 30 | Cadeia completa Hotfix 1.0 -> Merchant 2.1 -> Alpha.3 + rifas `pausada`/concorrência em PG `17.12` | `TESTE REAL (PG 17.12 / PostgREST)` | `verify-hotfix-1-0-rc.mjs` (10/10) | PASS |
| 31 | Integração PG `17.12` + PostgREST do Security Hotfix 1.0 (RLS, permissões, RPCs, catálogo) | `TESTE REAL (PG 17.12 / PostgREST)` | `security-hotfix-1-0-db-integration.test.mts` | PASS |

### Bloco 2 — Testes Unitários & Mocks Controlados (`#32–#62`: `TESTE UNITÁRIO / MOCK`)
| # | Cenário | Tipo | Fonte | Resultado |
|---|---|---|---|---|
| 32 | Feature flag `MERCHANT_3_ALPHA_ENABLED` fail-closed em produção | `TESTE UNITÁRIO / MOCK` | `merchant-3-alpha4-stability.test.mts` | PASS |
| 33 | Kill switches (`enabled`, `sync_mode`, `write_locked`, `alpha_readonly`, `merchant_account_id`) bloqueiam chamada externa | `TESTE UNITÁRIO / MOCK` | `merchant-3-alpha4-stability.test.mts` | PASS |
| 34 | Allowlist bloqueia escrita e aceita apenas `reports:search` legítimo em POST | `TESTE UNITÁRIO / MOCK` | `merchant-3-api-client.test.mts` | PASS |
| 35 | Bloqueio anti-bypass de URL (`..`, `%2e`, `\`, CRLF, origem externa) | `TESTE UNITÁRIO / MOCK` | `merchant-3-alpha4-stability.test.mts` | PASS |
| 36 | Erros `401`, `403` e `404` tratados como terminais (`retryable = false`, `p_terminal = true`) | `TESTE UNITÁRIO / MOCK` | `merchant-3-alpha4-stability.test.mts` | PASS |
| 37 | Resposta `429` respeita `Retry-After` sem exceder limite do Worker | `TESTE UNITÁRIO / MOCK` | `merchant-3-alpha4-stability.test.mts` | PASS |
| 38 | Erro transiente `503` realiza retry e recupera resposta válida | `TESTE UNITÁRIO / MOCK` | `merchant-3-alpha4-stability.test.mts` | PASS |
| 39 | Timeout de rede classificado corretamente sem vazamento | `TESTE UNITÁRIO / MOCK` | `merchant-3-alpha4-stability.test.mts` | PASS |
| 40 | JSON malformado gera `INVALID_JSON` terminal | `TESTE UNITÁRIO / MOCK` | `merchant-3-alpha4-stability.test.mts` | PASS |
| 41 | Loop de `nextPageToken` repetido dispara `PAGINATION_TOKEN_LOOP` terminal | `TESTE UNITÁRIO / MOCK` | `merchant-3-alpha4-stability.test.mts` | PASS |
| 42 | `classifyMerchantSyncOutcome` distingue `succeeded` completo vs 7 motivos de `partial` | `TESTE UNITÁRIO / MOCK` | `merchant-3-alpha4-stability.test.mts` | PASS |
| 43 | Lista Google vazia com catálogo local ativo marca `partial`; com catálogo vazio conclui limpo | `TESTE UNITÁRIO / MOCK` | `merchant-3-alpha4-stability.test.mts` | PASS |
| 44 | `buildMerchantIssueKey` neutraliza separador interno `::` | `TESTE UNITÁRIO / MOCK` | `merchant-3-alpha4-stability.test.mts` | PASS |
| 45 | `redactSensitiveText` e `sanitizeAuditState` ocultam JWT, `ya29`, `sb_secret_`, PEM e campos JSON | `TESTE UNITÁRIO / MOCK` | `merchant-3-alpha4-stability.test.mts` | PASS |
| 46 | P01 Gate fixture: aprova `.open-next` limpo (`exit 0`) e bloqueia vazamento privado (`exit 1`) sem imprimir valores | `TESTE UNITÁRIO / MOCK` | `merchant-3-alpha4-stability.test.mts` | PASS |
| 47 | P02/P03 Executor: `enqueueJob` sempre inclui `account_id` válido, rejeita inválido e garante `source = google_merchant_api` | `TESTE UNITÁRIO / MOCK` | `merchant-3-alpha4-stability.test.mts` | PASS |
| 48 | Worker stale com renovação negada aborta antes de `commitSyncResult` | `TESTE UNITÁRIO / MOCK` | `merchant-3-sync-runner.test.mts` | PASS |
| 49 | Concorrência simulada entre Worker A e Worker B valida token crescente | `TESTE UNITÁRIO / MOCK` | `merchant-3-sync-runner.test.mts` | PASS |
| 50 | Falha no commit dispara `failJob` sem retornar sucesso | `TESTE UNITÁRIO / MOCK` | `merchant-3-sync-runner.test.mts` | PASS |
| 51 | Escopos granulares de reconciliação emitidos apenas para pares observados completos | `TESTE UNITÁRIO / MOCK` | `merchant-3-sync-runner.test.mts` | PASS |
| 52 | Assinatura JWT RS256 Service Account via Web Crypto + isolamento de cache OAuth Redis/memória | `TESTE UNITÁRIO / MOCK` | `merchant-3-google-auth.test.mts` | PASS |
| 53 | Mapeamento de todos os 22 IDs locais para formatos Google Merchant + todos contextos de severidade | `TESTE UNITÁRIO / MOCK` | `merchant-3-api-client.test.mts` | PASS |
| 54 | Autenticação admin HMAC v2 constant-time, invalidação por rotação e bloqueio força bruta | `TESTE UNITÁRIO / MOCK` | `security-hardening-1-1-auth.test.mts` | PASS |
| 55 | Cálculo de preços de checkout no servidor, seleção PIX e limite de quantidade | `TESTE UNITÁRIO / MOCK` | `checkout-pricing.test.mts` | PASS |
| 56 | Cupons de desconto (validade, uso, mínimo, tipo geral/produto) | `TESTE UNITÁRIO / MOCK` | `checkout-pricing.test.mts` | PASS |
| 57 | Promoções pontuais, campanhas com menor preço vencedor e `sale_price_effective_date` | `TESTE UNITÁRIO / MOCK` | `promotional-pricing.test.mts` + `feed-pricing.test.mts` | PASS |
| 58 | Variantes XML, schema JSON-LD, disponibilidade e canonicalização de slugs/URLs | `TESTE UNITÁRIO / MOCK` | `merchant-xml-and-variants.test.mts` + `search-and-slugs.test.mts` | PASS |
| 59 | Prontidão comercial e diagnóstico de políticas logísticas Merchant 2.1 | `TESTE UNITÁRIO / MOCK` | `merchant-diagnostics.test.mts` + `merchant-logistics-and-schema.test.mts` | PASS |
| 60 | Fallback regional de frete (Faixas 1–5) e ajuste por peso | `TESTE UNITÁRIO / MOCK` | `shipping-fallback.test.mts` | PASS |
| 61 | Validação de CPF e formatação | `TESTE UNITÁRIO / MOCK` | `validation.test.mts` | PASS |
| 62 | Eventos analytics (`select_item` e `begin_checkout`) sem disparo duplicado | `TESTE UNITÁRIO / MOCK` | `analytics-events.test.mts` | PASS |

### Bloco 3 — Verificações Estáticas / Estruturais (`#63–#71`: `TESTE ESTÁTICO / ESTRUTURAL`)
| # | Cenário | Tipo | Fonte | Resultado |
|---|---|---|---|---|
| 63 | Imutabilidade das migrations anteriores (Hotfix 1.0, Merchant 2.1, Alpha.3) | `TESTE ESTÁTICO / ESTRUTURAL` | `git diff HEAD` + `merchant-3-alpha4-stability.test.mts` | PASS |
| 64 | Preservação integral de `app/api/google-feed`, `lib/merchant.ts` e ausência de `ALTER TABLE produtos` | `TESTE ESTÁTICO / ESTRUTURAL` | `git diff HEAD` + `merchant-3-alpha4-stability.test.mts` | PASS |
| 65 | Presença de `BEGIN`/`COMMIT`, `lock_timeout='5s'`, `statement_timeout='30s'`, `NOTIFY pgrst` na Alpha.4 SQL | `TESTE ESTÁTICO / ESTRUTURAL` | `merchant-3-alpha4-stability.test.mts` | PASS |
| 66 | Presença de trigger P03, checks P02/P03 na Alpha.4 SQL e guarda `PGRST202` em `merchant-sync-runner.ts` | `TESTE ESTÁTICO / ESTRUTURAL` | `merchant-3-alpha4-stability.test.mts` | PASS |
| 67 | Header `Cache-Control: no-store` nas rotas admin Merchant 3 e `/api/cron/merchant-sync` | `TESTE ESTÁTICO / ESTRUTURAL` | `merchant-3-alpha4-stability.test.mts` | PASS |
| 68 | `/api/cron/merchant-sync` protegido por `isMerchant3AlphaFeatureEnabled()` e rate limit em `middleware.ts` | `TESTE ESTÁTICO / ESTRUTURAL` | `merchant-3-alpha4-stability.test.mts` | PASS |
| 69 | Server Actions administrativas (incluindo `transitionMerchant3IssueStatusAction`) protegidas por `runAdmin` | `TESTE ESTÁTICO / ESTRUTURAL` | `security-hotfix-1-0-unit.test.mts` | PASS |
| 70 | Painel admin (`Merchant3AlphaPanel.tsx`) sem Health Score, com timestamps, filtros e transição auditada | `TESTE ESTÁTICO / ESTRUTURAL` | `tsc --noEmit` + revisão de `Merchant3AlphaPanel.tsx` | PASS |
| 71 | Configuração segura `wrangler.jsonc`, `scripts/build.cjs`, placeholders e ausência de `supabase_admin` em hotfix | `TESTE ESTÁTICO / ESTRUTURAL` | `security-hardening-1-1-auth.test.mts` + `security-hotfix-1-0-unit.test.mts` | PASS |

### Bloco 4 — Auditoria de Build & Bundle (`#72–#75`: `AUDITORIA DE BUILD / BUNDLE`)
| # | Cenário | Tipo | Fonte | Resultado |
|---|---|---|---|---|
| 72 | Checagem global de tipos TypeScript (`npm run typecheck`) | `AUDITORIA DE BUILD / BUNDLE` | Execução local (`exit 0`) | PASS |
| 73 | Análise estática global ESLint (`npm run lint`) | `AUDITORIA DE BUILD / BUNDLE` | Execução local (`exit 0`) | PASS |
| 74 | Build completo Next.js 16 + OpenNext (`57/57` páginas) com sanitização de `cloudflare/next-env.mjs` | `AUDITORIA DE BUILD / BUNDLE` | `npm run build` com credenciais sintéticas | PASS |
| 75 | Gate automático `npm run audit:bundle`: `1.751` arquivos, `10` segredos testados, `0` vazamentos | `AUDITORIA DE BUILD / BUNDLE` | `scripts/audit-open-next-secrets.mjs` | PASS |

### Bloco 5 — Pendências de Produção (`#76–#80`: `PENDENTE (PRODUÇÃO)`)
| # | Cenário | Tipo | Motivo |
|---|---|---|---|
| 76 | Chamada real à Google Merchant API v1 em produção | `PENDENTE (PRODUÇÃO)` | Proibido antes da janela autorizada |
| 77 | Aplicação remota da migration Alpha.4 + regularização de histórico de migrations | `PENDENTE (PRODUÇÃO)` | Aguardando autorização de implantação |
| 78 | Deploy final no Cloudflare Workers + validação das 7 rotas em domínio publicado | `PENDENTE (PRODUÇÃO)` | Aguardando gate de implantação |
| 79 | Teste interativo em navegador real na aba `/admin` conectada à produção | `PENDENTE (PRODUÇÃO)` | Pós-deploy |
| 80 | Rotação das credenciais antigas, validação de restauração de backup e primeiro agendamento de retenção | `PENDENTE (PRODUÇÃO)` | Checklist operacional pós-gate |
