# Análise de Estratégia da Baseline Estrutural (Alpha.3) e Bootstrap Oficial

## 1. Descoberta Crítica sobre `20261030000000`
Ao executar a antiga cadeia `20261030000000_consolidated_schema_and_policies.sql` em um banco PostgreSQL completamente limpo, a execução **falhou** em `20261130120000_security_hotfix_1_0.sql` com:
`ERROR: relation "public.galeria_b2b" does not exist`.

Além disso, `20261030000000` diverge estruturalmente de `gringa_recovery` (`b2b_assets.id`, `cupons.id`, `push_subscriptions.keys`, `configuracoes` por `chave`, e 7 colunas legadas em `produtos`) e nunca foi executada em produção. Por isso, foi movida para `supabase/migration-archive/`.

## 2. Comparativo das Alternativas (Bootstrap + Histórico)

| Critério | Estratégia Escolhida (M03-A + B02) — Histórico Genuíno em `migrations/` + Baseline Candidata Isolada | Alternativa B — Substituir Tudo pela Baseline Agora | Alternativa C — Manter `20261030` na Pasta Ativa com Patch |
|---|---|---|---|
| Reprodutibilidade em stack Supabase CLI limpa | **100% comprovada** via `supabase init` + `supabase db push` (`18/18` dimensões equivalentes a `gringa_recovery`) | Dependeria de apagar as 3 versões antigas de `schema_migrations` ou recriar histórico | **Falha** (`galeria_b2b` ausente + schema drift) |
| Compatibilidade com produção existente | **100% compatível** (`11/11` versões genuínas alinhadas no CLI `3.5.0`) | Exige janela separada para aposentar histórico antigo | Risco de aplicar SQL divergente em produção |
| Segurança (`ALTER DEFAULT PRIVILEGES` + ACLs + RLS) | Incorporada nativamente na baseline (inclusive `REVOKE ALL` para `postgres` default privileges corrigido em `B01`) | Igual, porém perde histórico granular | Depende de hotfix posterior |
| Buckets privados (`H02`) | Provisionados via Storage API oficial (`public = false`), zero `INSERT`/`UPDATE` em `storage.buckets` | Igual | Mistura SQL direto em metadados do Storage |

## 3. Posicionamento Seguro da Baseline Candidata (`B02`)
- **Localização obrigatória:** `supabase/baseline-candidates/alpha3_baseline_candidate.sql` (`160.187 bytes`, SHA-256 `1FF10DB13A8275B0A4C738347488594E41AD2F8EB1DCBF163714563B3E205DF4`) **permanece fora de `supabase/migrations/`** até aprovação da equipe para eventual squash futuro após Alpha.4.
- **Bootstrap oficial comprovado:** em projeto Supabase local descartável (`supabase init` + `supabase start`), copiar a baseline candidata para `supabase/migrations/` e executar `supabase db push` reproduz integralmente o schema Alpha.3 sem depender de `pg_dump` de homologação nem de dados de `gringa_recovery`, aceitando em seguida `Alpha.4`, `Hotfix 1.2` e futuras migrations incrementais via `supabase db push`.
