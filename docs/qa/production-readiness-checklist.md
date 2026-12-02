# Checklist de Prontidão para Produção — Gringa Style (Revisão 1.1)

## Pré-requisitos Obrigatórios (Execução Humana Antes de Qualquer SQL/Deploy Remoto)
- [ ] Confirmar restauração do último backup completo em ambiente isolado (`gringa_pos_alpha3_pre_alpha4_2026-12-02_072346.dump` ou novo backup).
- [ ] Conferir SHA-256 local de `20261207000000_security_hotfix_1_2_storage.sql` (`8738810FBA64C795E1AEAD3FEA285A2BED8F8B457EFD6E9B4A30B31FAEB417A3`) e `20261206000000_merchant_3_0_alpha4_stability.sql` (`9CA0C0EC5097142D4F3FEAA74C847E1B7366AA677B1608964D6132E42C5780BA`) contra [SHA256SUMS.txt](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/reports/SHA256SUMS.txt).
- [ ] Garantir que `merchant_integrations.enabled = false` e `MERCHANT_3_ALPHA_ENABLED` desligada.

## Etapa 1 — Security Hotfix 1.2 (Entrega Prioritária Independente)
- [ ] Confirmar via `scripts/verify-security-hotfix-1-2.sql` que os 4 buckets existem e estão com `public = false` (pré-requisito `H02`) e listar eventuais políticas extras (`H03`).
- [ ] Executar `supabase/migrations/20261207000000_security_hotfix_1_2_storage.sql` em janela controlada (validação `H01` pré-`COMMIT` garantirá rollback se qualquer invariante falhar).
- [ ] Rodar `scripts/verify-security-hotfix-1-2.sql` confirmando `0` políticas Storage, `4/4` buckets privados e `has_table_privilege('anon'|'authenticated', ..., 'TRUNCATE') = false`.
- [ ] Verificar imagens de banners, produtos, prêmios e rifas no site publicado (via R2).

## Etapa 2 — Revogação de Credenciais Antigas & Plano `send-push` (Bloco E)
- [ ] Confirmar na origem a revogação dos tokens R2 antigos e de eventuais secret keys Supabase antigas (`ADMIN_PASSWORD`, `ADMIN_SESSION_SECRET`, `PAYMENT_ACCESS_SECRET`, novas chaves R2 e nova `sb_secret_...` já configurados).
- [ ] Renovar `SUPERFRETE_TOKEN`, atualizar com `npx wrangler secret put SUPERFRETE_TOKEN` (ciente da geração de nova versão do Worker) e revogar o token antigo no SuperFrete.
- [ ] Executar o plano específico para `send-push` e `verify_jwt` em [credential-revocation-runbook.md](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/docs/security/credential-revocation-runbook.md) antes de desativar *Legacy API Keys* (JWT `service_role` legada).

## Etapa 3 — Regularização do Histórico (`11` versões) & Alpha.4 em Produção
- [ ] Executar `npx supabase migration list --remote` (esperado: `20261005000100`, `20261006000100`, `20261014000100` alinhadas; `20261030000000` fora de `supabase/migrations/`).
- [ ] Aplicar `npx supabase migration repair --remote --status applied` para as 6 versões pré-Alpha.4 (`20261117000000` até `20261205000000`) + `20261207000000` somente se o Hotfix 1.2 já estiver validado na Etapa 1.
- [ ] Executar `npx supabase db push --remote --dry-run --include-all` e confirmar **exclusivamente** `20261206000000_merchant_3_0_alpha4_stability.sql`.
- [ ] Executar `npx supabase db push --remote --include-all` e validar `11/11` em `npx supabase migration list --remote` + `7/7` rotas públicas `HTTP 200` (`22` itens em `/api/google-feed`).

## Etapa 4 — Ativação Google Merchant (Posterior e Controlada)
- [ ] Cadastrar `GOOGLE_SERVICE_ACCOUNT_JSON` + `CRON_SECRET` via Cloudflare Secrets, habilitar `MERCHANT_3_ALPHA_ENABLED=true`, configurar `merchant_account_id` e validar 1 sync manual read-only no `/admin`.
