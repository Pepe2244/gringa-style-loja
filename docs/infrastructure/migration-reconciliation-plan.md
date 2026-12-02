# Plano Unificado de Reconciliação Histórica de Migrations (11 Versões Genuínas)

## 1. Comparativo das Alternativas para Versões Históricas Ausentes (M03)

| Critério | Alternativa A (ESCOLHIDA) — Preservação das 3 Históricas na Pasta Ativa + Arquivamento de `20261030` | Alternativa B — Remover Históricas da Pasta Ativa + Reconciliar apenas por Baseline | Alternativa C — `migration repair --status reverted` nos 3 Registros Antigos |
|---|---|---|---|
| Comportamento real do Supabase CLI `3.5.0` | **`migration list`, `migration repair`, `db push --dry-run --include-all` e `db push` passam 100% nativamente** | **FALHA** em `db push --dry-run` e `--include-all` (`Remote migration versions not found in local migrations directory`) | Apaga trilha auditável real em `schema_migrations` (proibido pelo gate M03) |
| Reexecução de SQL antigo em produção | **Zero** (as 3 já constam em `schema_migrations`; as 6 seguintes são reparadas sem reexecução) | Exigiria apagar ou mascarar histórico | Exigiria reexecutar ou recriar histórico artificial |
| Risco de `20261030000000` (schema drift) | **Zero** (movida para `supabase/migration-archive/`, nunca marcada como `applied` nem executada) | Alto se `20261030` ficar na pasta ativa | Médio se mantiver cadeia divergente |
| Fluxo futuro (`db push`) | **100% padrão** (comprovado com migration incremental `20261208000000` sem `--include-all`) | Quebrado sem wrapper externo | Perde rastreabilidade histórica |
| Bootstrap de ambiente limpo | Separado via `supabase/baseline-candidates/alpha3_baseline_candidate.sql` (fora de `supabase/migrations/`) | Dependente de patch manual | Dependente de scripts externos |

---

## 2. Matriz Unificada de Reconciliação (Contagem Final = 11 Versões)

| # | Versão | Arquivo / Origem | Evidência Direta Observada em `gringa_recovery` | Estado em Produção | Ação Definitiva no CLI `3.5.0` |
|---:|---|---|---|---|---|
| 1 | `20261005000100` | `supabase/migrations/20261005000100_secure_admin_rls.sql` | Já registrada em `schema_migrations` (`secure_admin_rls`) | Aplicada historicamente | **PRESERVAR** (alinhada `Local == Remote`, zero alteração) |
| 2 | `20261006000100` | `supabase/migrations/20261006000100_atomic_raffle_operations.sql` | Já registrada em `schema_migrations` (`atomic_raffle_operations`) | Aplicada historicamente | **PRESERVAR** (alinhada `Local == Remote`, zero alteração) |
| 3 | `20261014000100` | `supabase/migrations/20261014000100_fix_raffle_multi_prize_draw.sql` | Já registrada em `schema_migrations` (`fix_raffle_multi_prize_draw`) | Aplicada historicamente | **PRESERVAR** (alinhada `Local == Remote`, zero alteração) |
| — | `20261030000000` | `supabase/migration-archive/20261030000000_consolidated_schema_and_policies.sql` | **Divergente** (`cupons`/`b2b_assets` `bigint` vs `uuid`, omite `galeria_b2b`) | **NUNCA aplicada** | **ARQUIVADA / FORA DA CADEIA ATIVA** — não contar, não marcar `applied`, não executar |
| 4 | `20261117000000` | `supabase/migrations/20261117000000_promotional_pricing_and_campaign_discounts.sql` | `inicio_promocao`, `fim_promocao`, `idx_produtos_promocao_datas`, `idx_campanhas_datas` | Aplicada fora do CLI | **`migration repair --status applied 20261117000000`** |
| 5 | `20261129000000` | `supabase/migrations/20261129000000_produtos_updated_at.sql` | `produtos.updated_at`, `trg_produtos_updated_at`, `set_produtos_updated_at()` (`now()`) | Incorporada / Substituída | **`migration repair --status applied 20261129000000`** |
| 6 | `20261130000000` | `supabase/migrations/20261130000000_merchant_2_0_commercial_fields.sql` | 30 colunas Merchant + 6 CHECKs (`chk_produtos_condition`) + `idx_produtos_merchant_enabled` | Aplicada fora do CLI | **`migration repair --status applied 20261130000000`** |
| 7 | `20261130120000` | `supabase/migrations/20261130120000_security_hotfix_1_0.sql` | `configuracoes_site_publica`, 23 RLS, `ALTER DEFAULT PRIVILEGES`, RPCs 42501 | Aplicada e validada | **`migration repair --status applied 20261130120000`** |
| 8 | `20261201000000` | `supabase/migrations/20261201000000_merchant_2_1_logistics_and_policies.sql` | 8 colunas logísticas + `shipping_policies` (`6` políticas manuais) | Aplicada e validada | **`migration repair --status applied 20261201000000`** |
| 9 | `20261205000000` | `supabase/migrations/20261205000000_merchant_3_0_alpha_core.sql` | 4 tabelas `merchant_*` + `audit_logs` + 6 RPCs + `enabled=false` | Aplicada e validada | **`migration repair --status applied 20261205000000`** |
| 10 | `20261207000000` | `supabase/migrations/20261207000000_security_hotfix_1_2_storage.sql` | Homologada localmente (`12/12 PASS`) | **PENDENTE (PRIORIDADE 1)** | **APLICAR PRIMEIRO** (SQL Editor ou CLI) e registrar somente após validar `0` policies |
| 11 | `20261206000000` | `supabase/migrations/20261206000000_merchant_3_0_alpha4_stability.sql` | Homologada localmente (`13/13 PG` + hash congelado) | **PENDENTE (PRIORIDADE 2)** | **APLICAR POR ÚLTIMO** via `supabase db push --include-all --remote` (após `--dry-run`) |

---

## 3. Ensaio Real Executado com Supabase CLI `3.5.0` (`scripts/verify-infrastructure-gate.mjs`)
- **Prova negativa (`M03`)**: com o layout anterior sem `20261005/20261006/20261014` em `supabase/migrations/`, tanto `db push --dry-run` quanto `db push --dry-run --include-all` falham com `Remote migration versions not found in local migrations directory`.
- **Reconciliação definitiva (`M01`/`M02`)**: sobre cópia fiel de `gringa_recovery` (`3` registros iniciais), executando os comandos reais do Supabase CLI `3.5.0`:
  1. `migration list` (`3` alinhadas, `8` locais pendentes)
  2. Execução independente de `20261207000000_security_hotfix_1_2_storage.sql` (`0` policies Storage)
  3. `migration repair --status applied 20261117000000 20261129000000 20261130000000 20261130120000 20261201000000 20261205000000 20261207000000`
  4. `db push --dry-run` (recusa `20261206000000` sem `--include-all` por ser anterior a `20261207000000`, orientando `--include-all`)
  5. `db push --dry-run --include-all` (lista **exclusivamente** `20261206000000_merchant_3_0_alpha4_stability.sql`)
  6. `db push --include-all` (aplica `Alpha.4` sem erros)
  7. `migration list` final (**`11/11` versões alinhadas**, `0` registro de `20261030000000`, **`5/5` hashes comerciais preservados**)
  8. Teste incremental futuro (`20261208000000_future_incremental_check.sql` com `db push --dry-run` sem `--include-all`) -> reconhecido automaticamente.
