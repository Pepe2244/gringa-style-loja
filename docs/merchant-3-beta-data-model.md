# Gringa Style — Merchant 3.0 Beta: Modelo de Dados

- **Migration:** `supabase/migrations/20261208000000_merchant_3_0_beta_intelligence.sql`
- **Rollback:** `supabase/rollbacks/20261208000000_merchant_3_0_beta_intelligence_rollback.sql`
- **Natureza:** 100% aditiva, transacional (`BEGIN; ... COMMIT;`), idempotente, `lock_timeout = '5s'`, `statement_timeout = '30s'`.

## 1. Novas Tabelas

### 1.1 `public.product_health_scores`
Armazena o estado mais recente das três dimensões independentes por produto.
- **PK/FK:** `produto_id BIGINT PRIMARY KEY REFERENCES public.produtos(id) ON DELETE CASCADE`
- **Technical Health:** `technical_formula_version`, `technical_score NUMERIC(5,2)`, `technical_status ('available'|'provisional'|'unavailable')`, `technical_coverage NUMERIC(5,4)`
- **Data Confidence:** `confidence_formula_version`, `confidence_score NUMERIC(5,2)`, `confidence_status`, `provisional_technical BOOLEAN`, `provisional_reason TEXT`
- **Commercial Performance:** `commercial_formula_version`, `commercial_score NUMERIC(5,2)`, `commercial_status ('available'|'insufficient_data')`, `commercial_reason TEXT`
- **Evidências & Rastreabilidade:** `dimensions`, `confidence_components`, `commercial_metrics`, `evidence`, `loss_reasons`, `unknown_fields`, `not_applicable_criteria` (JSONB)
- **Índices:** `(technical_status, technical_score)`, `(calculated_at DESC)`
- **Trigger:** `trg_product_health_scores_updated_at` reutilizando `public.set_merchant_3_updated_at()`.

### 1.2 `public.product_health_score_snapshots`
Histórico imutável de evolução por produto com deduplicação por hash canônico.
- **PK:** `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`
- **FK:** `produto_id BIGINT NOT NULL REFERENCES public.produtos(id) ON DELETE CASCADE`
- **Campos:** `captured_at`, `content_hash TEXT NOT NULL`, versões de fórmula, scores/status de cada eixo, `recommendation_keys JSONB`, `payload JSONB`
- **Índices:** `(produto_id, captured_at DESC)`, `(produto_id, content_hash)`

### 1.3 `public.shipping_quotes`
Cache temporal de cotações logísticas sem qualquer dado pessoal (PII-free).
- **PK:** `cache_key TEXT PRIMARY KEY` (formato `sq:<provider>:<configVersion>:<hash128>`)
- **Campos:** `provider`, `status ('ok'|'failure'|'empty')`, `source ('calculated_provider'|'estimated_fallback')`, `options JSONB`, `failure_kind`, `config_version`, `fetched_at`, `expires_at`
- **Índices:** `(expires_at)`, `(provider, config_version)`

### 1.4 `public.optimization_suggestions`
Recomendações determinísticas com preservação de decisões humanas e auditoria.
- **PK:** `stable_key TEXT PRIMARY KEY` (estável por produto + regra + escopo)
- **FK:** `produto_id BIGINT NOT NULL REFERENCES public.produtos(id) ON DELETE CASCADE`
- **Campos:** `rule_id`, `category` (10 categorias), `severity` (5 níveis), `priority INTEGER`, `state ('open'|'acknowledged'|'ignored'|'resolved')`, `source`, `evidence JSONB`, `explanation`, `qualitative_impact`, `effort`
- **Auditoria humana:** `acknowledged_at`, `acknowledged_by`, `ignored_at`, `ignored_by`, `ignore_reason`, `ignored_at_severity`, `resolved_at`, `note`, `reopen_count`
- **Índices:** `(produto_id, state)`, `(state, priority DESC)`, `(category, severity)`

## 2. Alteração Aditiva em Tabela Existente (A01)

- **`public.merchant_issues`:**
  - `ADD COLUMN IF NOT EXISTS country TEXT`
  - Constraint `chk_merchant_issues_country`: `country IS NULL OR country ~ '^[A-Z]{2}$'`
  - Índice `idx_merchant_issues_account_prod_ctx_country` em `(account_id, produto_id, reporting_context, country)`
  - Preserva integralmente os registros históricos com `country = NULL`.

## 3. RPCs Auxiliares (`SECURITY DEFINER`)

1. `public.admin_transition_optimization_suggestion(p_stable_key, p_to_state, p_actor, p_reason)`:
   - Restrita a `service_role` (`ERRCODE = '42501'` para `anon`/`authenticated`).
   - Exige justificativa `>= 10` caracteres para `ignored`.
   - Atualiza histórico, incrementa `reopen_count` ao reabrir e registra evento em `public.audit_logs`.
2. `public.cleanup_merchant_3_beta_retention(p_quote_grace_hours DEFAULT 24, p_snapshot_max_days DEFAULT 90)`:
   - Restrita a `service_role`.
   - Remove cotações expiradas além da janela de carência e snapshots acima do limite de retenção.
