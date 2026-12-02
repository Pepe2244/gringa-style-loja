# Runbook Definitivo de Regularização do Histórico de Migrations (Somente Execução Humana)

> **IMPORTANTE:** Nenhum comando abaixo foi executado em produção. Não executar `supabase db reset`, `supabase migration squash` ou reexecutar `20261030000000_consolidated_schema_and_policies.sql` (arquivada em `supabase/migration-archive/`).

## Pré-condições (PowerShell + Supabase CLI `3.5.0`)
1. Supabase CLI instalado (`npx supabase --version` = `3.5.0` no ambiente validado).
2. Backup atualizado concluído e validado.
3. Arquivo histórico `migration_history_original.csv` salvo com segurança fora do repositório.
4. Confirmar que `supabase\migrations\` possui exatamente os **11 arquivos genuínos** (as 3 históricas de `202610*`, as 6 pré-Alpha.4, `20261206000000` e `20261207000000` — sem `20261030000000` e sem `alpha3_baseline_candidate.sql`).

## Passo 1 — Conferir Estado Atual sem Alterar Nada
```powershell
npx supabase migration list --remote
if ($LASTEXITCODE -ne 0) { Write-Error "Falha ao listar migrations remotas"; exit 1 }
```
Resultado esperado inicial no remoto: `20261005000100`, `20261006000100` e `20261014000100` marcadas como aplicadas em ambos os lados (`Local` e `Remote`), e as `8` versões de `20261117000000` a `20261207000000` apenas locais.

## Passo 2 — Aplicar Security Hotfix 1.2 Prioritariamente (se ainda não aplicado)
1. Confirmar antes no painel/API oficial que os 4 buckets estão com `public = false` (pré-requisito `H02`).
2. Executar `supabase\migrations\20261207000000_security_hotfix_1_2_storage.sql` no SQL Editor autenticado da produção (ou validar via `scripts\verify-security-hotfix-1-2.sql`: `0` policies Storage, `4/4` buckets `public = false`, `has_table_privilege('anon'|'authenticated', ..., 'TRUNCATE') = false`).

## Passo 3 — Marcar como `applied` Somente o que Já Está Validado em Produção
> **Atenção:** só incluir `20261207000000` abaixo **após** comprovar no Passo 2 que as 23 políticas Storage foram removidas. **Nunca** marcar `20261030000000` (arquivada) e **nunca** marcar `20261206000000` antes da execução real.

```powershell
# Marcar as 6 versões pré-Alpha.4 já presentes na produção (sem reexecutar SQL antigo)
npx supabase migration repair --remote --status applied 20261117000000 20261129000000 20261130000000 20261130120000 20261201000000 20261205000000
if ($LASTEXITCODE -ne 0) { Write-Error "Falha ao reparar versões pré-Alpha.4"; exit 1 }

# Somente após comprovar que o Hotfix 1.2 foi aplicado no Passo 2:
npx supabase migration repair --remote --status applied 20261207000000
if ($LASTEXITCODE -ne 0) { Write-Error "Falha ao registrar Hotfix 1.2"; exit 1 }
```

## Passo 4 — Dry-Run Obrigatório Antes de Aplicar Alpha.4
```powershell
npx supabase db push --remote --dry-run --include-all
if ($LASTEXITCODE -ne 0) { Write-Error "Dry-run falhou; interromper antes de tocar produção"; exit 1 }
```
**Critério estrito de parada:** a saída do `--dry-run --include-all` deve listar **exclusivamente**:
`Would push these migrations: • 20261206000000_merchant_3_0_alpha4_stability.sql`.
Se qualquer outra migration aparecer na lista pendente, **INTERROMPER IMEDIATAMENTE**.

## Passo 5 — Aplicação Controlada da Alpha.4 e Conferência Final (`11/11`)
Após confirmar o dry-run listando apenas `20261206000000`:
```powershell
npx supabase db push --remote --include-all
if ($LASTEXITCODE -ne 0) { Write-Error "Falha ao aplicar Alpha.4"; exit 1 }

npx supabase migration list --remote
```
Resultado final esperado: **11/11 versões alinhadas** (`20261005000100` até `20261207000000`) sem qualquer registro para `20261030000000`.
*(Alternativa igualmente segura para a Alpha.4: aplicar `20261206000000_merchant_3_0_alpha4_stability.sql` diretamente no SQL Editor em transação única e registrar com `npx supabase migration repair --remote --status applied 20261206000000`).*
