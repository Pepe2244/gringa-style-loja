# Runbook — Instalação Limpa e Bootstrap Oficial via Supabase CLI (B02)

## 1. Requisitos e Isolamento
- Supabase CLI `3.5.0` e Docker ativos.
- **Nunca** reutilizar os containers ou portas da homologação existente (`54321`–`54327`), de `gringa-restore-test` (`gringa_recovery` / `gringa_alpha4_test`) ou da porta `5432` (`almoxarifado-postgres`).
- Todos os testes de instalação limpa devem usar um diretório descartável com portas isoladas (ex.: `56320`–`56329`).

## 2. Sequência Reproduzida (`scripts/verify-infrastructure-gate.mjs` — `B02`)
1. Inicializar projeto Supabase descartável (`npx supabase init --yes`) com portas isoladas e iniciar a stack local (`npx supabase start -x studio,mailpit,imgproxy,edge-runtime,logflare,vector,supavisor`).
2. Copiar a baseline candidata para a pasta de migrations do ambiente descartável:
   - Origem: `supabase/baseline-candidates/alpha3_baseline_candidate.sql` (`160.187 bytes`, SHA-256 `1FF10DB13A8275B0A4C738347488594E41AD2F8EB1DCBF163714563B3E205DF4`).
   - Destino descartável: `<tmp>/supabase/migrations/20261205000000_alpha3_baseline_candidate.sql`.
3. Aplicar via fluxo oficial do CLI:
   ```powershell
   npx supabase --workdir <tmp> db push
   ```
4. Provisionar os 4 buckets privados pela API oficial do Supabase Storage (`POST /storage/v1/bucket` com `service_role` e `{"public": false}` — conforme `H02`, sem `INSERT`/`UPDATE` direto em `storage.buckets`).
5. Copiar `supabase/migrations/20261206000000_merchant_3_0_alpha4_stability.sql` e `supabase/migrations/20261207000000_security_hotfix_1_2_storage.sql` para `<tmp>/supabase/migrations/` e executar via CLI oficial:
   ```powershell
   npx supabase --workdir <tmp> db push --dry-run
   npx supabase --workdir <tmp> db push
   ```
6. Validar reconhecimento de migration incremental futura (`20261208000000_...`) com `npx supabase --workdir <tmp> db push --dry-run`.
7. Executar consultas read-only de [scripts/verify-baseline.sql](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/scripts/verify-baseline.sql) e [scripts/verify-security-hotfix-1-2.sql](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/scripts/verify-security-hotfix-1-2.sql).

## 3. Resultado Esperado e Comprovado (18 Dimensões `B01` PASS)
- `23` tabelas públicas (`305` colunas de tabelas base + `5` da view `configuracoes_site_publica` = `310` em `information_schema.columns`), `23/23` com RLS habilitada (`100%`).
- `68` constraints, `9` foreign keys, `61` índices, `14` sequences (`5` explícitas + `9` identity), `20` funções públicas (`16` da aplicação com `SECURITY DEFINER`/`search_path = public, pg_temp` + `4` `unaccent`), `6` triggers, `1` view e `14` políticas RLS idênticas 1:1 a `gringa_recovery`.
- ACLs efetivas (`72` pares tabela/role, `915` coluna/role, `42` sequence/role, `48` função/role) e `pg_default_acl` de `postgres` idênticos 1:1 a `gringa_recovery`.
- `supabase_realtime` publicando exclusivamente `public.rifas` (`0` exposição em `participantes_rifa`).
- Storage: `4/4` buckets `public = false` (criados via Storage API), `0` policies permissivas e `TRUNCATE` revogado.
