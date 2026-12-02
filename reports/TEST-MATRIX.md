# Matriz Consolidada de Verificações — Final Gate 1.1

| Categoria Real de Teste | Previstos / Planejados | Executados | Aprovados | Reprovados | Pendentes (Produção) | Fontes |
|---|---:|---:|---:|---:|---:|---|
| Testes Unitários & Mocks (`node --test`) | 159 | 159 | 159 | 0 | 0 | `tests/*.test.mts` (inclui `S01`/`S02`/`S03` e `H01`–`H03` estáticos) |
| Testes Reais PostgreSQL + PostgREST (`node --test` Hotfix 1.0) | 1 | 1 | 1 | 0 | 0 | `tests/security-hotfix-1-0-db-integration.test.mts` |
| Testes Reais PG 17.12 + Supabase CLI `3.5.0` (Harnesses Node) | 52 | 52 | 52 | 0 | 0 | `verify-alpha4` (13), `verify-alpha3` (18), `verify-hotfix-1-0-rc` (10), `verify-infrastructure-gate` (4), `verify-hotfix-1-2` DB (7) |
| Testes Reais Storage HTTP API (`127.0.0.1:57321` descartável) | 5 | 5 | 5 | 0 | 0 | `verify-hotfix-1-2.mjs` #8–#12 (stack descartável, `T01`/`T02`) |
| Verificações de Build / TypeScript / Lint / Bundle & ZIP Secrets | 6 | 6 | 6 | 0 | 0 | `typecheck`, `lint`, `build`, `audit:bundle` (`LEAK_HITS: 0`), auditoria dos 2 ZIPs |
| Navegador ao vivo & Operações Humanas em Produção | 5 | 0 | 0 | 0 | 5 | Bloqueado por restrição estrita desta etapa |

Detalhes completos em [docs/qa/security-test-matrix.md](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/docs/qa/security-test-matrix.md).
