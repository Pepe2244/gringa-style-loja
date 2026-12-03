# Gringa Style — Merchant 3.0 Beta: Runbook de Rollback (3 Níveis)

A reversão da Merchant 3.0 Beta segue **três níveis progressivos**, priorizando a preservação dos dados acumulados e das decisões humanas (`acknowledged` / `ignored` com justificativa).

## Nível 1 — Desativação Instantânea via Feature Flag (Recomendado / Zero Perda de Dados)

1. Definir `MERCHANT_3_BETA_ENABLED=false` (ou remover a variável) no Cloudflare Workers.
2. **Efeito imediato (zero downtime, sem DDL):**
   - Todas as 9 rotas `/api/admin/merchant-intelligence/*` retornam HTTP `503 beta_disabled` (fail-closed).
   - O painel **Merchant 3.0 Alpha.4.1**, feed XML, checkout, frete e catálogo continuam operando integralmente.
   - **Zero perda de dados:** scores, snapshots históricos, cotações em cache e decisões humanas permanecem intactos no PostgreSQL.

## Nível 2 — Reversão de Código Compatível com Schema Aditivo (Zero Perda de Dados)

1. Caso seja necessário reverter o código da aplicação para o commit baseline da Alpha.4.1 (`de2ef33c03e62dccb9dc888dcc3a1f07d9e2dda4`), o schema da Beta é 100% aditivo e retrocompatível:
   - A assinatura de `commit_merchant_readonly_sync_result` foi preservada integralmente; chamadas legadas Alpha.4.1 que **omitem a chave `country`** continuam operando normalmente (escopo legado `mi.country IS NULL`, sem tocar issues com país da Beta), enquanto payloads Beta com `country: null` explícito são bloqueados operacionalmente (F02).
   - Nenhuma tabela ou coluna da Beta interfere nas tabelas ou consultas da Alpha.4.1.
   - **Zero perda de dados.**

## Nível 3 — Rollback Estrutural de Banco (Excepcional e Destrutivo para Dados da Beta)

> **ATENÇÃO (B11):** Este nível **EXCLUI PERMANENTEMENTE** todos os dados acumulados da Beta (`product_health_scores`, `product_health_score_snapshots`, `shipping_quotes`, `optimization_suggestions` — incluindo decisões humanas `acknowledged`/`ignored` e justificativas — e a coluna `merchant_issues.country`). **NUNCA** apresente ou execute este nível como operação sem perda de dados. Exige **backup verificado** prévio.

1. Confirmar backup lógico/físico verificado do banco de dados antes da execução.
2. Executar `supabase/rollbacks/20261208000000_merchant_3_0_beta_intelligence_rollback.sql` (`BEGIN; ... COMMIT;`).
3. O script, em ordem segura e idempotente:
   - Restaura `public.commit_merchant_readonly_sync_result` para sua implementação exata da Alpha.4.1 (sem referências a `country`) e suas ACLs *antes* de remover a coluna `country`.
   - Remove os RPCs e sequência da Beta (`commit_merchant_intelligence_recalculation`, `begin_merchant_intelligence_recalculation`, `admin_transition_optimization_suggestion`, `run_merchant_3_beta_retention_maintenance`, `cleanup_merchant_3_beta_retention`, `merchant_intelligence_recalc_seq`).
   - Remove as 4 tabelas da Beta (`optimization_suggestions`, `shipping_quotes`, `product_health_score_snapshots`, `product_health_scores`).
   - Remove índice, constraint e coluna `country` de `public.merchant_issues`.
4. **Integridade da Alpha.4.1 preservada (validado em PostgreSQL 17.12 isolado):** `produtos`, `shipping_policies`, `merchant_integrations`, `merchant_product_status`, `merchant_issues` (demais colunas/linhas), `merchant_sync_jobs` e `audit_logs` permanecem intactas e funcionais com a Alpha.4.1.
