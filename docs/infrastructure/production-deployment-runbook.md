# Runbook Definitivo de Implantação Controlada em Produção (PowerShell)

> **PROIBIÇÃO ATENDIDA:** nenhum destes passos foi executado pelos agentes. Executar manualmente na ordem exata em janela de manutenção autorizada.

## Risco de Configuração Cloudflare (`keep_vars: true` & OpenNext)
- `wrangler.jsonc` define `"keep_vars": true` e armazena **apenas** variáveis públicas em `"vars"` (`NEXT_PUBLIC_PIX_KEY`, `NEXT_PUBLIC_R2_PUBLIC_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `NEXT_PUBLIC_SUPABASE_URL`, `R2_ACCOUNT_ID`).
- **Risco crítico controlado:** builds executados em máquina com `.env.local` incorporavam chaves privadas em `.open-next/cloudflare/next-env.mjs`. Isso foi neutralizado por [`scripts/build.cjs`](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/scripts/build.cjs) + [`scripts/audit-open-next-secrets.mjs`](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/scripts/audit-open-next-secrets.mjs) (`LEAK_HITS: 0`, com inspeção literal de arquivos binários e análise estrita de padrões). Sempre publicar a partir de CI limpo ou após `npm run build` + `npm run audit:bundle`.

## Sequência Operacional em 14 Etapas (Execução Humana)

1. **Backup atualizado**: gerar novo dump PostgreSQL completo e confirmar integridade antes de qualquer comando remoto.
2. **Conferir Git e árvore limpa**:
   ```powershell
   git status --short
   git log -n 3 --oneline
   ```
   *(Interromper se houver alterações não revisadas).*
3. **Verificar hashes SHA-256 locais**:
   ```powershell
   Get-FileHash -Algorithm SHA256 supabase\migrations\20261207000000_security_hotfix_1_2_storage.sql, supabase\migrations\20261206000000_merchant_3_0_alpha4_stability.sql
   ```
   Confirmar respectivamente `8738810FBA64C795E1AEAD3FEA285A2BED8F8B457EFD6E9B4A30B31FAEB417A3` (Hotfix 1.2 revisado) e `9CA0C0EC5097142D4F3FEAA74C847E1B7366AA677B1608964D6132E42C5780BA` (Alpha.4 congelada).
4. **Conferir estado atual de migrations & Storage** (somente leitura: `scripts\verify-security-hotfix-1-2.sql` + `npx supabase migration list --remote`). Confirmar que os 4 buckets estão privados (`public = false`) via painel/API oficial (pré-requisito `H02`) e que não há políticas não auditadas além das 23 esperadas (`H03`).
5. **Confirmar permissões/estado Merchant travado**: `enabled = false`, `MERCHANT_3_ALPHA_ENABLED` desligada.
6. **Aplicar Security Hotfix 1.2 (Prioridade Independente)**:
   Executar `supabase\migrations\20261207000000_security_hotfix_1_2_storage.sql` no SQL Editor de produção (transação atômica com validação obrigatória `H01` pré-`COMMIT`).
7. **Testes pós-Hotfix 1.2**:
   - Executar `scripts\verify-security-hotfix-1-2.sql` -> esperar `0` policies Storage, `4/4` buckets `public = false`, `has_table_privilege(..., 'TRUNCATE') = false`, `service_role` preservado.
   - Testar visualmente `/`, `/loja`, `/rifa`, `/acompanhar-rifa`, `/gs-servicos-industriais`, `/api/google-feed`, `/sitemap.xml` -> todos `HTTP 200`. *(Condição de parada: imagem comercial quebrada por dependência real no Supabase Storage -> executar rollback documentado ou mover imagem para R2).*
8. **Revogação de credenciais antigas e plano `send-push`**: seguir exatamente [credential-revocation-runbook.md](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/docs/security/credential-revocation-runbook.md) (confirmar revogação dos tokens R2/Supabase antigos, renovar `SUPERFRETE_TOKEN`, e executar plano `send-push`/`verify_jwt` antes de desligar chaves JWT legadas).
9. **Regularização histórica (`migration repair`)**: conforme [migration-repair-runbook.md](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/docs/infrastructure/migration-repair-runbook.md), registrar as 6 versões pré-Alpha.4 + `20261207000000` (nunca `20261030000000`).
10. **Validação de dry-run (`--remote`)**:
    ```powershell
    npx supabase db push --remote --dry-run --include-all
    if ($LASTEXITCODE -ne 0) { exit 1 }
    ```
    **Critério de aborto:** somente `20261206000000_merchant_3_0_alpha4_stability.sql` pode aparecer pendente.
11. **Aplicação Alpha.4 em produção**:
    ```powershell
    npx supabase db push --remote --include-all
    if ($LASTEXITCODE -ne 0) { exit 1 }
    ```
12. **Testes pós-migration Alpha.4**: confirmar `8` novas colunas, trigger `trg_enforce_merchant_sync_job_account_id`, ACL `service_role`, `11/11` em `npx supabase migration list --remote`, e `0` erros em `/api/google-feed` (`22` produtos).
13. **Validar build Worker + deploy seguro (quando aplicável)** mantendo integração desativada:
    ```powershell
    npm run typecheck; if ($LASTEXITCODE -ne 0) { exit 1 }
    npm run lint; if ($LASTEXITCODE -ne 0) { exit 1 }
    npm test; if ($LASTEXITCODE -ne 0) { exit 1 }
    npm run build; if ($LASTEXITCODE -ne 0) { exit 1 }
    npm run audit:bundle; if ($LASTEXITCODE -ne 0) { exit 1 }
    ```
    *(Deploy `npx wrangler deploy` apenas após aprovação final; rollback do Worker via `npx wrangler rollback`).*
14. **Configuração Google em fase posterior**: cadastrar `GOOGLE_SERVICE_ACCOUNT_JSON` e `CRON_SECRET`, habilitar `MERCHANT_3_ALPHA_ENABLED=true`, executar uma consulta manual somente leitura pelo `/admin` e validar auditoria.

## Pontos de Rollback Explicitados
- **Incidente pós-Hotfix 1.2**: aplicar `supabase\rollbacks\20261207000000_security_hotfix_1_2_storage_rollback.sql` (nunca restaura `Noem` `true` nem executa `UPDATE storage.buckets`) e migrar asset faltante para R2.
- **Incidente pós-Alpha.4**: definir `enabled = false` + `MERCHANT_3_ALPHA_ENABLED=false` e aplicar `supabase\rollbacks\20261206000000_merchant_3_0_alpha4_stability_rollback.sql`.
