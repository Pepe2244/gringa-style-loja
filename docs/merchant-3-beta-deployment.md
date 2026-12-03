# Gringa Style — Merchant 3.0 Beta: Runbook de Implantação (Integration Final Gate 1.1)

> **Atenção:** Este runbook orienta a homologação e futura implantação humana controlada. **Nenhuma alteração foi aplicada em produção.**

## 1. Pré-requisitos

1. Aprovação humana do parecer final em `docs/qa/merchant-3-beta-final-gate-1-1-report.md` (e baseline em `docs/qa/merchant-3-beta-final-report.md`).
2. Backup recente e verificado do PostgreSQL de produção.
3. Confirmação do baseline Alpha.4.1 (`de2ef33c03e62dccb9dc888dcc3a1f07d9e2dda4`, 11 migrations aplicadas).

## 2. Etapas de Implantação Controlada

### Etapa 1 — Migration Incremental no Supabase
1. Revisar e conferir o SHA-256 de `supabase/migrations/20261208000000_merchant_3_0_beta_intelligence.sql` em `reports/SHA256SUMS-MERCHANT-3-BETA-FINAL-GATE-1-1.txt`.
2. Aplicar primeiro em ambiente de homologação e validar:
   - Criação das 4 tabelas (`product_health_scores`, `product_health_score_snapshots`, `shipping_quotes`, `optimization_suggestions`), sequência monotônica (`merchant_intelligence_recalc_seq`), coluna `merchant_issues.country`, RPCs (`commit_merchant_readonly_sync_result` com distinção F02 legado Alpha.4.1 vs Beta, `begin_merchant_intelligence_recalculation`, `commit_merchant_intelligence_recalculation` com fencing F01 + resolução por evidência F04, `admin_transition_optimization_suggestion`, `run_merchant_3_beta_retention_maintenance` transacional F05 e `cleanup_merchant_3_beta_retention`), RLS e privilégios `service_role`-only.
   - Preservação integral dos produtos, políticas logísticas, jobs e eventos de auditoria.

### Etapa 2 — Deploy em Dark Launch (`MERCHANT_3_BETA_ENABLED=false`)
1. Manter `MERCHANT_3_BETA_ENABLED=false` (ou ausente) no Cloudflare Workers.
2. Executar deploy controlado após aprovação humana.
3. Confirmar que todas as 9 rotas `/api/admin/merchant-intelligence/*` retornam `503 beta_disabled` e que a loja + Alpha.4.1 operam normalmente.

### Etapa 3 — Ativação Controlada e Validação Operacional
1. Ativar `MERCHANT_3_BETA_ENABLED=true` (e opcionalmente `MERCHANT_3_BETA_SHIPPING_CACHE_ENABLED=true`). Manter `write_locked=true`, `xml_primary_api_readonly` e **cron desativado**.
2. Acessar `/admin` -> **Merchant Center** -> **Intelligence Center (Beta)**.
3. Executar manualmente:
   - **"Recalcular inteligência"** (`POST /api/admin/merchant-intelligence/recalculate` — aloca geração monotônica via `begin_merchant_intelligence_recalculation` e persiste atomicamente via `commit_merchant_intelligence_recalculation` com rejeição de gerações obsoletas F01 e resolução por evidência F04; 100% local, zero chamadas ao Google).
   - **"Consultar / Testar Cache de Cotação"** (`POST /api/admin/merchant-intelligence/logistics/quote` — protegido por rate limit administrativo, cota por provedor e deduplicação single-flight F06; valida preenchimento operacional de `shipping_quotes` e invalidação; fallback nunca é promovido a cotação oficial).
   - **"Manutenção de retenção"** (`POST /api/admin/merchant-intelligence/maintenance/retention` — execução manual transacional e auditada via `run_merchant_3_beta_retention_maintenance`, sem truncamento de 1000 linhas e sem cron; dry-run reflete todos os critérios efetivos incluindo cotações expiradas e preservação de snapshots protegidos).

### Variáveis Opcionais de Proteção de Cotações (F06)
- `MERCHANT_QUOTE_ROUTE_MAX_PER_MIN` (padrão `20`): limite por minuto na rota administrativa.
- `MERCHANT_QUOTE_SUPERFRETE_MAX_PER_MIN` / `MERCHANT_QUOTE_SUPERFRETE_MAX_PER_HOUR` (padrões `10` / `100`).
- `MERCHANT_QUOTE_CORREIOS_MAX_PER_MIN` / `MERCHANT_QUOTE_CORREIOS_MAX_PER_HOUR` (padrões `6` / `60`).
- Quando `UPSTASH_REDIS_REST_URL` e `UPSTASH_REDIS_REST_TOKEN` estiverem configurados, os limites operam de forma distribuída via `@upstash/ratelimit`, com fallback local em janela deslizante.

## 3. Estimativa de Armazenamento (Sem Garantia de Custo Zero)

Para o catálogo atual (~22 produtos ativos) com recálculo manual diário e manutenção periódica de retenção:
- `product_health_scores`: ~5–8 KB/linha (incluindo JSONB de dimensões/evidências + índices) ≈ 180 KB.
- `product_health_score_snapshots`: ~8–12 KB/linha × até ~31 snapshots retidos/produto ≈ 6–9 MB (cresce proporcionalmente se o catálogo crescer ou se a manutenção manual não for executada).
- `optimization_suggestions`: ~2–4 KB/linha × ~5–10 sugestões/produto ≈ 500 KB–1 MB.
- `shipping_quotes`: ~1–3 KB/linha com expiração por TTL e limpeza manual via `cleanup_merchant_3_beta_retention`.
- **Observação:** o volume estimado permanece baixo dentro dos limites típicos do plano gratuito atual para o catálogo observado, mas **custo zero não é garantia absoluta** caso o catálogo, a frequência de recálculo ou o volume de cotações cresçam sem manutenção periódica.
