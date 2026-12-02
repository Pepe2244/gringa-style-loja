# Runbook — Security Hotfix 1.2 (Storage Hardening — Revisão Independente)

> **Aplicação prioritária e independente:** pode ser aplicado manualmente tanto sobre **Alpha.3** quanto sobre **Alpha.4**, sem aguardar a baseline ou a regularização do histórico de migrations.

## 1. Artefato e Integridade
- **Migration**: [supabase/migrations/20261207000000_security_hotfix_1_2_storage.sql](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/supabase/migrations/20261207000000_security_hotfix_1_2_storage.sql)
- **Tamanho / SHA-256**: `19.625 bytes` | `8738810FBA64C795E1AEAD3FEA285A2BED8F8B457EFD6E9B4A30B31FAEB417A3`
- **Verificação read-only**: [scripts/verify-security-hotfix-1-2.sql](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/scripts/verify-security-hotfix-1-2.sql) (`3.173 bytes`)
- **Rollback operacional seguro**: [supabase/rollbacks/20261207000000_security_hotfix_1_2_storage_rollback.sql](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/supabase/rollbacks/20261207000000_security_hotfix_1_2_storage_rollback.sql) (`4.168 bytes` | SHA-256 `40F27E46DC5CEE9411603BE81DA377BA6D059DF0ADE060950C221B1F5D336EF`)

## 2. Proteções Transacionais (H01, H02, H03)
- **H02 — Verificação obrigatória dos buckets (sem `UPDATE storage.buckets`):** a migration confirma a presença dos 4 buckets esperados (`Banners-campanhas`, `gringa-style-produtos`, `imagens-premios`, `imagens-rifas`) e exige `public = false` em todos os buckets de `storage.buckets`. Se qualquer bucket ainda estiver público, a transação aborta com `RAISE EXCEPTION` orientando privatização via Painel Supabase ou Storage API oficial (`PUT /storage/v1/bucket/<id> {"public": false}`).
- **H03 — Bloqueio diante de políticas inesperadas:** remove explicitamente **somente** as 23 políticas auditadas. Caso exista qualquer política adicional em `storage.objects` ou `storage.buckets`, a transação aborta com `RAISE EXCEPTION` para revisão humana, nunca apagando políticas desconhecidas silenciosamente.
- **H01 — Validação obrigatória pré-`COMMIT`:** antes do `COMMIT`, confirma via `has_table_privilege`, `has_any_column_privilege`, `aclexplode`, `pg_has_role`, `pg_policies` e `pg_class.relrowsecurity` que:
  1. Os 4 buckets e todos os objetos existentes (`storage.objects`) permaneceram intactos em relação ao snapshot pré-transacional;
  2. RLS está habilitado em `storage.objects` e `storage.buckets` com `0` políticas restantes;
  3. `TRUNCATE`, `REFERENCES`, `TRIGGER` e `MAINTAIN` (tabela e coluna) estão `false` para `PUBLIC`, `anon` e `authenticated`;
  4. Nenhum grant de coluna, `PUBLIC`, `WITH GRANT OPTION` ou grant fora da baseline do owner `supabase_storage_admin` permanece ativo;
  5. `anon` e `authenticated` não possuem `rolsuper`, `rolbypassrls` nem herdam `postgres`, `service_role`, `supabase_admin`, `supabase_storage_admin`, `supabase_read_only_user`, `pg_read_all_data` ou `pg_write_all_data`;
  6. `service_role` preserva `USAGE` em `storage` e `SELECT/INSERT/UPDATE/DELETE` em `storage.objects` e `storage.buckets`.

## 3. Pré-condições Obrigatórias
1. Backup PostgreSQL recente gerado e validado.
2. Conferir o hash SHA-256 local antes de copiar/executar:
```powershell
Get-FileHash -Algorithm SHA256 supabase\migrations\20261207000000_security_hotfix_1_2_storage.sql
```
3. Confirmar via [scripts/verify-security-hotfix-1-2.sql](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/scripts/verify-security-hotfix-1-2.sql) que os 4 buckets existem e estão com `public = false` no painel/API oficial (pré-requisito H02) e revisar se há políticas não previstas em `pg_policies`.

## 4. Execução Humana Autorizada (Somente Após Aprovação)
1. Executar `20261207000000_security_hotfix_1_2_storage.sql` no SQL Editor autenticado da produção (transação atômica com `lock_timeout = 5s`, `statement_timeout = 30s` e validação `H01` pré-`COMMIT`).
2. Executar imediatamente as consultas read-only de [scripts/verify-security-hotfix-1-2.sql](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/scripts/verify-security-hotfix-1-2.sql):
   - Buckets públicos esperados: `0` (`4/4` com `public = false`) e contagem de `storage.objects` preservada.
   - Políticas em `storage.objects`/`storage.buckets`: `0`.
   - RLS ativo em `storage.objects` e `storage.buckets`: `true`.
   - `has_table_privilege` e `has_any_column_privilege` para `TRUNCATE`, `REFERENCES`, `TRIGGER`, `MAINTAIN` (`anon`/`authenticated`): todos `false`.
   - `service_role`: `SELECT/INSERT/UPDATE/DELETE` todos `true`.
3. Verificar visualmente `/`, `/loja`, `/rifa`, `/acompanhar-rifa`, `/gs-servicos-industriais`, `/api/google-feed` e `/sitemap.xml` (`HTTP 200`, imagens R2 intactas).
4. Registrar `20261207000000` somente quando o histórico for reconciliado conforme [migration-repair-runbook.md](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/docs/infrastructure/migration-repair-runbook.md) (nunca registrar antecipadamente).

## 5. Política de Rollback (Técnico vs Estado Seguro vs Vulnerável)
- **Rollback técnico ([20261207000000_security_hotfix_1_2_storage_rollback.sql](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/supabase/rollbacks/20261207000000_security_hotfix_1_2_storage_rollback.sql))**: reassegura `service_role`, mantém `TRUNCATE` revogado, **não executa `UPDATE storage.buckets`** (`H02`) e valida antes do `COMMIT` via `has_table_privilege`, `pg_class.relrowsecurity` e `pg_policies` que os buckets permanecem privados e nenhuma política permissiva foi reintroduzida.
- **Estado operacional seguro**: nenhuma política anônima `Noem` (`true`) é restaurada. Caso uma tela legada realmente precisasse de um arquivo específico no Storage, deve-se migrar o arquivo para o Cloudflare R2 ou gerar Signed URL server-side via `service_role`.
- **Restauração vulnerável (PROIBIDA)**: recriar `Noem 1vp4it5_*` ou políticas `USING (true)`/`WITH CHECK (true)` nunca deve ser automatizada.
