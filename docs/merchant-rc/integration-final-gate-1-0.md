# Merchant 3.0 RC + Stable — Relatório Integration Final Gate 1.0

**Commit-base:** `4f2f8efa2025bc11b6b25272cfb1db6278090942` (Merchant 3.0 Beta Integration Final Gate 1.1)  
**Branch:** `main`  
**Estratégia de migrations:** 12 migrations históricas e 6 migrations RC originais preservadas como imutáveis; correções estruturais do Final Gate consolidadas em 3 migrations incrementais aditivas (`20261214`, `20261215`, `20261216`) com seus respectivos rollbacks.  
**Verificação dos 61 documentos recuperados:** 0 arquivos ausentes frente ao ZIP original `merchant-3.0-rc-stable-full.zip` (462 entradas, SHA256 `1e1fcf7cb6234d90f6fa78398b3549aaf06c7014dd379f622cce790aef897aea`) e 0 ausentes frente ao `PATCH-MANIFEST.json` original (91 entradas, SHA256 `3a0d32f54c6b0c2fe0efac7d6559c08abdfe2e83ff688965ac610d1deb06cb41`). Backup sanitizado pré-continuidade preservado em `build/backups/handover-wip-pre-antigravity.zip`.

---

## Detalhamento Individual RC01–RC08

### RC01 — Integrar resolver logístico público
- **Problema original:** `resolvePublicLogisticsPackage` estava implementado mas desconectado do caminho público de cálculo de frete.
- **Estado encontrado ao assumir / Trabalho realizado pelo Codex:** Integração implementada em `lib/shipping.ts` (`quoteCanonicalShipping`), `lib/merchant-rc/public-shipping.ts`, `lib/merchant-rc/logistics-evidence-store.ts`, `app/api/shipping/route.ts` e `tests/merchant-rc-logistics-gate.test.mts`, controlada por `MERCHANT_3_RC_PUBLIC_LOGISTICS_ENABLED` (desativada por padrão).
- **Alterações adicionais realizadas na continuidade:** Corrigida compatibilidade TypeScript de `registerHooks` em `tests/merchant-rc-logistics-gate.test.mts` (`tsc --noEmit` 0 erros) e criada documentação `docs/merchant-rc/final-gate-logistics.md`.
- **Arquivos envolvidos:** `lib/shipping.ts`, `lib/merchant-rc/public-shipping.ts`, `lib/merchant-rc/logistics-evidence-store.ts`, `app/api/shipping/route.ts`, `tests/merchant-rc-logistics-gate.test.mts`.
- **Testes executados e evidências:** `tests/merchant-rc-logistics-gate.test.mts` exercendo `quoteShipping` público (legado desligado, embalagem confirmada, múltiplos itens/quantidades, limites/frete manual 422, falha de evidência, fallback).
- **Resultado:** **APROVADO**.
- **Riscos residuais:** Certificação SuperFrete ao vivo e medição física dos 22 produtos seguem pendentes de homologação autorizada.

### RC02 — Classificação de cotações com medidas estimadas
- **Problema original:** Respostas válidas do SuperFrete sobre embalagens estimadas podiam sair com `is_estimate: false`.
- **Estado encontrado ao assumir / Trabalho realizado pelo Codex:** `annotatePublicShipping` e `publicShippingFallback` em `lib/merchant-rc/public-shipping.ts` distinguem `tariff_source`, `package_source`, `package_reliability`, `shipping_quote_kind` e mantêm `is_estimate: true` sempre que a embalagem não for confirmada.
- **Alterações adicionais realizadas na continuidade:** Validação integral na suíte comportamental, typecheck e build OpenNext; documentação consolidada em `docs/merchant-rc/final-gate-logistics.md`.
- **Arquivos envolvidos:** `lib/merchant-rc/public-shipping.ts`, `lib/shipping.ts`, `app/api/shipping/route.ts`, `components/ShippingEstimator.tsx`, `tests/merchant-rc-logistics-gate.test.mts`.
- **Testes executados e evidências:** `tests/merchant-rc-logistics-gate.test.mts` validando `confirmed_package` (`is_estimate: false`), `hypothetical_package` (`is_estimate: true`, `tariff_source: 'superfrete'`), `assembled_packages` (`is_estimate: true`), `estimated_fallback` (`is_estimate: true`) e `manual` (HTTP 422).
- **Resultado:** **APROVADO**.
- **Riscos residuais:** Homologação visual e comercial da sinalização no storefront antes de habilitar `MERCHANT_3_RC_PUBLIC_LOGISTICS_ENABLED`.

### RC03 — Procedência logística integrada ao motor Beta
- **Problema original:** Aprovação/revogação em `merchant_rc_logistics_evidence` precisava alimentar scores, recomendações, diagnóstico e detalhamento da Merchant Intelligence.
- **Estado encontrado ao assumir / Trabalho realizado pelo Codex:** Migration `20261214000000_merchant_3_0_rc_logistics_gate.sql` (+ rollback), `lib/merchant-rc/logistics-diagnostic.ts`, `lib/merchant-intelligence/service.ts` (`diagnoseApprovedLogistics`, `fetchRcRecalculationData`), UI (`LogisticsProvenanceSection.tsx`, `ProductDetailModal.tsx`, `ProductRankingSection.tsx`) e teste PG `RC03 PostgreSQL`.
- **Alterações adicionais realizadas na continuidade:** Corrigida integração do teste `RC03 PostgreSQL` em `tests/merchant-rc-logistics-gate.test.mts` para permitir e tipar corretamente `read_merchant_rc_commercial_evidence` (`p_ga4`, `p_end::date`, booleano `p_sales`) durante `recalculateMerchantIntelligence`; executado contra PostgreSQL 17.12 real isolado.
- **Arquivos envolvidos:** `supabase/migrations/20261214000000_merchant_3_0_rc_logistics_gate.sql`, `supabase/rollbacks/20261214000000_merchant_3_0_rc_logistics_gate_rollback.sql`, `lib/merchant-rc/logistics-diagnostic.ts`, `lib/merchant-intelligence/service.ts`, `tests/merchant-rc-logistics-gate.test.mts`.
- **Testes executados e evidências:** `RC03 PostgreSQL` validou em PostgreSQL 17.12: `import → in_review → recalc (open) → approved → recalc (resolved + score atualizado) → revoke → recalc (reaberto + score atualizado + audit_logs)` + ACLs `service_role`-only.
- **Resultado:** **APROVADO**.
- **Riscos residuais:** Evidências preliminares permanecem sem efeito no motor até aprovação humana explícita.

### RC04 — Atualidade e cobertura por período
- **Problema original:** Atualidade usava `last_complete_at` global e data mais recente entre registros, podendo validar períodos distintos ou invalidar histórico consolidado.
- **Estado encontrado ao assumir / Trabalho realizado pelo Codex:** Migration `20261215000000_merchant_3_0_rc_data_quality.sql` (+ rollback), `lib/merchant-rc/report-service.ts`, `lib/merchant-rc/report-view.ts`, `docs/merchant-rc/final-gate-data.md` e `tests/merchant-rc-data-quality-pg.test.mts`.
- **Alterações adicionais realizadas na continuidade:** Execução real em PostgreSQL 17.12 isolado (`gringa-merchant-gate1-verify`) incluindo rollback e reaplicação da migration `20261215`.
- **Arquivos envolvidos:** `supabase/migrations/20261215000000_merchant_3_0_rc_data_quality.sql`, `supabase/rollbacks/20261215000000_merchant_3_0_rc_data_quality_rollback.sql`, `lib/merchant-rc/report-service.ts`, `lib/merchant-rc/report-view.ts`, `tests/merchant-rc-data-quality-pg.test.mts`, `tests/merchant-rc-integration.test.mts`.
- **Testes executados e evidências:** `Final Gate RC04 PostgreSQL` (2 testes PG17) + unitários em `tests/merchant-rc-integration.test.mts` validando publicação escopada por período, maturidade por fonte, histórico consolidado e isolamento de coletas prematuras/parciais.
- **Resultado:** **APROVADO**.
- **Riscos residuais:** Homologação ao vivo com contas reais Google Merchant Reports, Search Console e GA4 continua pendente de autorização.

### RC05 — Agendamento efetivo
- **Problema original:** `POST /api/cron/merchant-rc` não possuía adaptador `scheduled` efetivo para Cloudflare Workers.
- **Estado encontrado ao assumir / Trabalho realizado pelo Codex:** Entrypoint `merchant-worker.mjs`, `wrangler.jsonc` (`main: "merchant-worker.mjs"`, sem `triggers.crons`), `lib/merchant-rc/schedule.ts`, `lib/merchant-rc/scheduler-store.ts`, `app/api/cron/merchant-rc/route.ts`, migration `20261216000000_merchant_3_0_rc_operations_gate.sql` (+ rollback), `scripts/verify-merchant-rc-worker.mjs`, `tests/merchant-rc-schedule-budget*.test.mts`, `docs/merchant-rc/final-gate-operations.md`.
- **Alterações adicionais realizadas na continuidade:** Verificação independente real em Miniflare/workerd (`scripts/verify-merchant-rc-worker.mjs`) e em PostgreSQL 17.12 isolado (`tests/merchant-rc-schedule-budget-pg.test.mts` + rollback/reaplicação).
- **Arquivos envolvidos:** `merchant-worker.mjs`, `wrangler.jsonc`, `lib/merchant-rc/schedule.ts`, `lib/merchant-rc/scheduler-store.ts`, `app/api/cron/merchant-rc/route.ts`, `supabase/migrations/20261216000000_merchant_3_0_rc_operations_gate.sql`.
- **Testes executados e evidências:** `scripts/verify-merchant-rc-worker.mjs` (PASS em workerd local), `tests/merchant-rc-schedule-budget.test.mts` (4/4 PASS) e `tests/merchant-rc-schedule-budget-pg.test.mts` (slots idempotentes, RLS/ACL, recuperação de lease).
- **Resultado:** **APROVADO**.
- **Riscos residuais:** Cron permanece desativado (`triggers.crons` ausente, `MERCHANT_3_RC_CRON_ENABLED=false`, `MERCHANT_3_RC_CRON_DRY_RUN=true`) até homologação de capacidade e custos do plano Workers.

### RC06 — Orçamento global de chamadas
- **Problema original:** Limites por execução isolada não garantiam orçamento compartilhado entre jobs/instâncias nem proteção sem Redis.
- **Estado encontrado ao assumir / Trabalho realizado pelo Codex:** `lib/merchant-rc/collection-budget.ts`, `lib/merchant-rc/collection-service.ts`, migration `20261216000000_merchant_3_0_rc_operations_gate.sql` (+ rollback) com reserva atômica transacional no PostgreSQL por global, fonte e propriedade/conta, e liquidação pós-execução.
- **Alterações adicionais realizadas na continuidade:** Execução independente da suíte PostgreSQL 17.12 de concorrência (`tests/merchant-rc-schedule-budget-pg.test.mts`) + rollback/reaplicação.
- **Arquivos envolvidos:** `lib/merchant-rc/collection-budget.ts`, `lib/merchant-rc/collection-service.ts`, `supabase/migrations/20261216000000_merchant_3_0_rc_operations_gate.sql`, `tests/merchant-rc-schedule-budget-pg.test.mts`.
- **Testes executados e evidências:** `Final Gate PostgreSQL` validou reserva por propriedade/fonte/concorrência, liquidação de tentativas reais, preservação de consumo em lease expirado e disputa concorrente em duas conexões simultâneas.
- **Resultado:** **APROVADO**.
- **Riscos residuais:** Orçamento protege chamadas de coleta Google Reports/GSC/GA4; cotas externas do Google continuam sujeitas à homologação ao vivo.

### RC07 — Consistência de conversões e receita
- **Problema original:** `merchant_conversion_revenue` e `read_merchant_rc_commercial_evidence` podiam divergir quanto ao conceito de venda confirmada.
- **Estado encontrado ao assumir / Trabalho realizado pelo Codex:** View `public.merchant_rc_confirmed_sales` (`security_invoker`, restrita a `service_role`) + trigger de revisão em `pedidos.status_pagamento` na migration `20261215000000_merchant_3_0_rc_data_quality.sql`, unificando receita, conversões por produto e seleção da outbox.
- **Alterações adicionais realizadas na continuidade:** Validação em PostgreSQL 17.12 isolado (`Final Gate RC07 PostgreSQL` + `tests/merchant-3-rc-conversions-pg.test.mts` em banco dedicado `merchant_rc_sales`).
- **Arquivos envolvidos:** `supabase/migrations/20261215000000_merchant_3_0_rc_data_quality.sql`, `tests/merchant-rc-data-quality-pg.test.mts`, `tests/merchant-3-rc-conversions-pg.test.mts`.
- **Testes executados e evidências:** `Final Gate RC07 PostgreSQL` (receita, conversão por produto, transporte, cancelamento e modificação concorrente de pagamento bloqueando envio obsoleto) + `merchant-3-rc-conversions-pg.test.mts` (3/3 PASS).
- **Resultado:** **APROVADO**.
- **Riscos residuais:** Envio real ao Measurement Protocol permanece bloqueado por flag até homologação com venda legítima autorizada.

### RC08 — Comparabilidade do Commercial Performance Score
- **Problema original:** Renormalização de componentes disponíveis podia fazer produtos com menos evidências exibirem scores aparentemente superiores.
- **Estado encontrado ao assumir / Trabalho realizado pelo Codex:** `lib/merchant-rc/commercial-comparability.ts`, `lib/merchant-rc/commercial-score.ts` (`merchant-comm-2.1`), `lib/merchant-intelligence/history/snapshots.ts`, `lib/merchant-intelligence/types.ts`, `lib/merchant-intelligence/view-types.ts`, e UI (`OverviewSection.tsx`, `ProductRankingSection.tsx`, `ProductDetailModal.tsx`).
- **Alterações adicionais realizadas na continuidade:** Validação em suíte unitária/integração, typecheck, lint e build OpenNext.
- **Arquivos envolvidos:** `lib/merchant-rc/commercial-comparability.ts`, `lib/merchant-rc/commercial-score.ts`, `lib/merchant-intelligence/history/snapshots.ts`, `components/admin/merchant-intelligence/*`, `tests/merchant-rc-integration.test.mts`.
- **Testes executados e evidências:** `tests/merchant-rc-integration.test.mts` confirmando abstenção para produtos novos/baixa cobertura e bloqueio de falsa melhora ao perder componentes.
- **Resultado:** **APROVADO**.
- **Riscos residuais:** A ativação operacional do score comercial depende da homologação das fontes Google ao vivo.
