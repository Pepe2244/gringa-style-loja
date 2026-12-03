# Gringa Style — Merchant 3.0 Beta: Integration Final Gate 1.0 — Relatório Final de QA

- **Data:** 02/12/2026
- **Baseline Alpha.4.1:** `de2ef33c03e62dccb9dc888dcc3a1f07d9e2dda4`
- **Ambiente de validação:** Local + PostgreSQL 17.12 isolado (`beta-db-agent1`) + OpenNext Cloudflare Build
- **Parecer Final:** **GO (para homologação controlada e revisão humana; nenhuma alteração aplicada em produção)**

## 1. Matriz Consolidada B01–B11 (Causa, Correção e Evidência Operacional)

| ID | Problema Auditado | Correção Aplicada | Evidência de Integração & Teste | Status |
| :---: | --- | --- | --- | :---: |
| **B01** | Reconciliação por país desconectada do executor e do RPC | `mapGoogleProductToStatusAndIssues` extrai países explícitos; `executeMerchantReadOnlySync` chama `buildCountryReconciliationPlan`; `commit_merchant_readonly_sync_result` valida/persiste `country` e reconcilia estritamente por país (ou `country IS NULL` em modo legado Alpha.4.1) | `tests/merchant-3-beta-reconciliation-pg.test.mts` (A04 PG-4): executor real -> RPC real resolve `BR` preservando `US`, `NULL`, `SHOPPING_ADS`, outra conta e `ignored` | **RESOLVIDO** |
| **B02** | `responseProjected` e `malformedProductEntriesCount` não propagados pelo executor | `executeMerchantReadOnlySync` detecta entradas malformadas e propaga ambos para `buildGranularReconciliationPlan`, `buildCountryReconciliationPlan`, `classifyMerchantSyncOutcome` e `resultSummary` | `tests/merchant-3-beta-final-gate-e2e.test.mts` (B02): `RESPONSE_PROJECTED`, `MALFORMED_PRODUCT_ENTRIES`, `PAGINATION_INCOMPLETE`, `DUPLICATE_OFFER_IDS` | **RESOLVIDO** |
| **B03** | Cache logístico (`getOrFetchShippingQuote` / `createSupabaseQuoteCacheStorage`) sem chamador operacional | Criada rota `POST /api/admin/merchant-intelligence/logistics/quote`, funções `requestAdminShippingQuote` / `invalidateAdminShippingQuoteCache` em `service.ts` e UI controlada em `LogisticsCenterSection.tsx` | `tests/merchant-3-beta-final-gate-e2e.test.mts` (B03): miss -> persistência em `public.shipping_quotes` -> hit -> expiração -> invalidação por `configVersion` -> fallback `estimated_fallback` | **RESOLVIDO** |
| **B04** | Recálculo em 3 operações separadas sem atomicidade | Criado RPC transacional `public.commit_merchant_intelligence_recalculation` (`SECURITY DEFINER`, `service_role`-only, `pg_advisory_xact_lock`); `recalculateMerchantIntelligence()` usa chamada única | `tests/merchant-3-beta-final-gate-e2e.test.mts` (B04): falha induzida em recomendação reverte integralmente (`0` scores, `0` snapshots, `0` recomendações, `0` audit_logs) | **RESOLVIDO** |
| **B05** | Concorrência no upsert de recomendações sobrescrevendo decisões humanas | Reconciliação executada dentro do RPC transacional preservando `ignored` (+ nota de escalonamento de severidade), `acknowledged`, autor/justificativa/data e `reopen_count` | `tests/merchant-3-beta-final-gate-e2e.test.mts` (B05): 2 sessões `psql` concorrentes (`admin_transition_optimization_suggestion` vs `commit_merchant_intelligence_recalculation`) preservam `ignored` e `ignore_reason` | **RESOLVIDO** |
| **B06** | Indicadores fixos (`countryGranularitySupported: true`, `duplicates: 0`) | Removidos valores fixos; `service.ts` consulta o `result_summary` do último `merchant_sync_jobs` concluído/parcial e expõe `duplicates: number | null`, `countryGranularityImplemented` vs `countryGranularityObservedInLastSync` | `lib/merchant-intelligence/service.ts`, `OverviewSection.tsx` e testes de integração | **RESOLVIDO** |
| **B07** | Campos promocionais incorretos (`promocao_inicio`/`promocao_fim`) e colunas inexistentes em `ProductRow` | `ProductRow` alinhado ao schema real (`inicio_promocao`, `fim_promocao`, `imagens`, `media_urls`, `merchant_image_url`, `categorias(nome)`, `merchant_enabled`); `technical.ts` trata promoções futuras, ativas, expiradas e inconsistentes | `tests/merchant-3-beta-final-gate-e2e.test.mts` (B07): 5 cenários promocionais + verificação estática de `service.ts` | **RESOLVIDO** |
| **B08** | Falhas em consultas Supabase convertidas silenciosamente em `[]` | Todas as consultas em `fetchCoreData()` e `getProductDetail()` verificam `.error`; `sourceErrors` exposto no overview; `issuesObserved` nunca `true` em falha; `p_reconciled_product_ids = []` impede auto-resolução degradada | `tests/merchant-3-beta-final-gate-e2e.test.mts` (B08): auditoria de `.error` nas 9 tabelas + scores com dados `unknown`/`stale` | **RESOLVIDO** |
| **B09** | Retenção (`planRetention` / `cleanup_merchant_3_beta_retention`) sem acionamento operacional | Criada rota manual `POST /api/admin/merchant-intelligence/maintenance/retention`, `runManualRetentionMaintenance()` em `service.ts` e botão controlado em `OverviewSection.tsx` (cron permanece OFF) | `tests/merchant-3-beta-final-gate-e2e.test.mts` (B09): execução real em `beta-db-agent1` + `planRetention` | **RESOLVIDO** |
| **B10** | Deduplicação concorrente de snapshots sem proteção transacional | `commit_merchant_intelligence_recalculation` verifica último `content_hash` sob `pg_advisory_xact_lock`, evitando duplicatas concorrentes e preservando histórico legítimo `A -> B -> A` | `tests/merchant-3-beta-final-gate-e2e.test.mts` (B10): 2 sessões `psql` concorrentes produzem exatamente 1 snapshot; sequência `A -> B -> A` preserva 3 snapshots | **RESOLVIDO** |
| **B11** | Rollback destrutivo sem salvaguarda de 3 níveis e compatibilidade Alpha.4.1 | Documentados 3 níveis (Nível 1 flag sem perda, Nível 2 código compatível sem perda, Nível 3 DDL destrutivo com backup); script SQL restaura `commit_merchant_readonly_sync_result` da Alpha.4.1 antes de remover `country` | `tests/merchant-3-beta-final-gate-e2e.test.mts` (B11): rollback real -> Alpha.4.1 funcional -> reaplicação limpa da Beta em `beta-db-agent1` | **RESOLVIDO** |

## 2. Matriz de Rastreabilidade de Integração (Zero Funções Órfãs)

| Funcionalidade | Implementação | Ponto de Entrada Operacional | Chamador Real | Persistência | Teste de Integração |
| --- | --- | --- | --- | --- | --- |
| Reconciliação por país (B01) | `lib/merchant-intelligence/reconciliation/country.ts`, `merchant-api-client.ts`, `merchant-sync-executor.ts` | `executeMerchantReadOnlySync` (`/api/admin/merchant-3/sync`) | `Merchant3AlphaPanel.tsx` / `merchant-sync-runner.ts` | `merchant_issues.country` + `commit_merchant_readonly_sync_result` | `merchant-3-beta-reconciliation-pg.test.mts` (A04 PG-4) |
| Proteções B02 | `lib/merchant-sync-core.ts`, `merchant-sync-executor.ts` | `executeMerchantReadOnlySync` | `merchant-sync-runner.ts` | `merchant_sync_jobs.result_summary` | `merchant-3-beta-final-gate-e2e.test.mts` |
| Cache logístico operacional (B03) | `lib/merchant-intelligence/shipping/*`, `service.ts` | `POST /api/admin/merchant-intelligence/logistics/quote` | `LogisticsCenterSection.tsx` | `public.shipping_quotes` (`createSupabaseQuoteCacheStorage`) | `merchant-3-beta-final-gate-e2e.test.mts` |
| Recálculo atômico + B05 + B10 | `lib/merchant-intelligence/service.ts` + SQL RPC | `POST /api/admin/merchant-intelligence/recalculate` | `OverviewSection.tsx` | `commit_merchant_intelligence_recalculation` (`product_health_scores`, `snapshots`, `optimization_suggestions`, `audit_logs`) | `merchant-3-beta-final-gate-e2e.test.mts` (multi-conexão PG) |
| Transição humana de recomendações | `lib/merchant-intelligence/recommendations/engine.ts`, `service.ts` | `POST /api/admin/merchant-intelligence/recommendations/transition` | `RecommendationsCenterSection.tsx` | `admin_transition_optimization_suggestion` + `audit_logs` | `merchant-3-beta-final-gate-e2e.test.mts` (concorrência PG) |
| Retenção manual (B09) | `lib/merchant-intelligence/history/snapshots.ts`, `service.ts` | `POST /api/admin/merchant-intelligence/maintenance/retention` | `OverviewSection.tsx` | `product_health_score_snapshots`, `shipping_quotes`, `cleanup_merchant_3_beta_retention` | `merchant-3-beta-final-gate-e2e.test.mts` |
| Overview, Ranking, Detalhe, Logística | `lib/merchant-intelligence/service.ts` | `GET /api/admin/merchant-intelligence/{overview,products,products/[id],logistics,recommendations}` | `MerchantIntelligenceCenter.tsx` (aba em `MerchantDiagnosticsManager.tsx`) | Todas as tabelas Beta + Alpha.4.1 (somente leitura) | `merchant-3-beta-admin-api.test.mts` + `final-gate-e2e` |

## 3. Resultados Finais de Verificação

- **TypeScript (`npm run typecheck`):** PASS — **0 erros**
- **ESLint (`npm run lint`):** PASS — **0 erros, 0 avisos**
- **Testes Automatizados (`npm test`):** PASS — **253/253 aprovados**, **0 falhas**, **0 pulados** (nenhum teste PostgreSQL ignorado; inclui testes multi-conexão concorrentes em `beta-db-agent1`)
- **Alterações justificadas em testes pré-Beta:**
  - `tests/infrastructure-final-gate.test.mts`: contador de migrations ativas `11 -> 12` (11 históricas congeladas + 1 Beta).
  - `tests/merchant-3-alpha4-1-protojson.test.mts:626` e `tests/merchant-3-sync-runner.test.mts:401,447`: fixtures com `approvedCountries: ['BR']` agora emitem `country: 'BR'` no escopo de reconciliação (comportamento B01 esperado).
- **Build OpenNext Cloudflare (`npm run build`):** PASS — todas as rotas (incluindo as 9 rotas `/api/admin/merchant-intelligence/*`) compiladas com sucesso.
- **Auditoria de Segredos (`scripts/audit-open-next-secrets.mjs`):** PASS — **0 vazamentos** em `.open-next`, `full.zip` e `patch.zip`.
- **Restrições Absolutas:** produção intacta, 11 migrations históricas intocadas, feed XML intocado, `writeLocked: true`, `cronEnabled: false`, `aiEnabled: false`.

## 4. Parecer Final

**GO** — Todas as 11 descobertas da auditoria independente (B01–B11) foram corrigidas e comprovadas de ponta a ponta em código real e PostgreSQL 17.12 real (incluindo concorrência multi-conexão e rollback em 3 níveis). Entrega pronta para homologação controlada e aprovação humana.
