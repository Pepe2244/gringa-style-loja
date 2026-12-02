# Auditoria Histórica das Migrations (Revisão Independente Final Gate 1.1)

## 1. Estado Atual do Histórico em Produção (`supabase_migrations.schema_migrations`)
Conforme evidência recuperada em `gringa_recovery` (e alinhada ao arquivo local protegido `migration_history_original.csv`), a tabela remota `supabase_migrations.schema_migrations` registra atualmente **3 versões**:

| Versão | Nome | Arquivo Original | Situação na Pasta Ativa (`supabase/migrations/`) |
|---|---|---|---|
| `20261005000100` | `secure_admin_rls` | Removido no commit `f7d0b12` | **Preservada em `supabase/migrations/`** (cópia documental também em `supabase/migration-archive/`) |
| `20261006000100` | `atomic_raffle_operations` | Removido no commit `f7d0b12` | **Preservada em `supabase/migrations/`** (cópia documental também em `supabase/migration-archive/`) |
| `20261014000100` | `fix_raffle_multi_prize_draw` | Removido no commit `f7d0b12` | **Preservada em `supabase/migrations/`** (cópia documental também em `supabase/migration-archive/`) |

## 2. Origem da Divergência e Decisão de Arquivamento de `20261030000000`
1. No commit `f7d0b12` (`fix(prod): auditoria geral de SEO, feed Google Merchant, busca NFD e checkout mobile`), os 3 arquivos anteriores foram removidos da pasta ativa e substituídos por `20261030000000_consolidated_schema_and_policies.sql` (`40.486 bytes`), que **nunca foi executada** contra o banco de produção e contém divergências materiais em relação a `gringa_recovery` (`b2b_assets`, `cupons`, `configuracoes`, `push_subscriptions` e omissão de `galeria_b2b`).
2. Como comprovado em execução real do Supabase CLI `3.5.0` (`scripts/verify-infrastructure-gate.mjs`), remover `20261005000100`, `20261006000100` e `20261014000100` da pasta ativa faz `supabase db push --dry-run` e até `supabase db push --dry-run --include-all` falharem com `Remote migration versions not found in local migrations directory`.
3. Por isso, na revisão Final Gate 1.1:
   - As **3 migrations históricas** de `f7d0b12~1` foram mantidas na pasta ativa `supabase/migrations/` (sem reexecução, pois já estão registradas em `schema_migrations`).
   - `20261030000000_consolidated_schema_and_policies.sql` foi movida para `supabase/migration-archive/` e aposentada (jamais reexecutada e jamais marcada falsamente como `applied`).
   - As 6 migrations subsequentes (`20261117000000` até `20261205000000`) possuem evidência estrutural direta no snapshot de produção e totalizam **11 arquivos genuínos** com `20261206000000` (Alpha.4) e `20261207000000` (Hotfix 1.2).

## 3. Evidências Estruturais Conservadas por Versão
- **Promotional Pricing (`20261117000000`)**: 9 colunas de promoção/campanha (`inicio_promocao`, `fim_promocao`, `data_inicio`, `data_fim`, etc.), `idx_produtos_promocao_datas`, `idx_campanhas_datas` e constraints presentes em `gringa_recovery`.
- **Produtos Updated At (`20261129000000`)**: coluna `updated_at` (`default now()`) e trigger `trg_produtos_updated_at` presentes; função moderna `public.set_produtos_updated_at()` com `NEW.updated_at = now()` e `search_path = 'public', 'pg_temp'` preservada.
- **Merchant 2.0 (`20261130000000`)**: 30 campos comerciais, 6 CHECK constraints (`chk_produtos_condition` etc.), índice `idx_produtos_merchant_enabled` e grants por coluna aplicados.
- **Security Hotfix 1.0 (`20261130120000`) + Hardening 1.1**: view `configuracoes_site_publica`, RLS em `23` tabelas, remoção de trigger legado de push, `ALTER DEFAULT PRIVILEGES` de `postgres` e proteção de RPCs administrativas verificadas.
- **Merchant 2.1 (`20261201000000`)**: 8 campos logísticos, tabela `shipping_policies` com 6 registros manuais, constraints e índice `idx_produtos_shipping_policy_id` presentes.
- **Merchant 3.0 Alpha.3 (`20261205000000`)**: 4 tabelas `merchant_*` + `audit_logs`, 6 RPCs protegidas e `merchant_integrations` com `enabled = false` verificadas.
- **Alpha.4 (`20261206000000`)** e **Security Hotfix 1.2 (`20261207000000`)**: homologadas localmente com Supabase CLI `3.5.0` real e PostgreSQL `17.12`; pendentes de execução humana em produção.

> **Nota metodológica:** a presença das estruturas no banco confirma equivalência de estado, não constituindo por si só log literal de execução via CLI; por isso o histórico original permanece preservado sem apagar registros (`migration_history_original.csv` offline + 3 versões históricas preservadas em `schema_migrations` e `supabase/migrations/`).
