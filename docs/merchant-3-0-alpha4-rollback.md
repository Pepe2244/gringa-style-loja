# Merchant 3.0 Alpha.4 — Procedimento de Rollback Não Destrutivo

## 1. Objetivo
Reverter exclusivamente as alterações funcionais da **Alpha.4** para o comportamento estrutural da **Alpha.3** **sem apagar tabelas, colunas populadas, históricos de jobs, status de produtos, issues ou trilhas de `audit_logs`**, preservando integralmente o Security Hotfix 1.0 e o Security Hardening 1.1.

## 2. Pré-condições e Artefato Oficial
- **Script de rollback**: `supabase/rollbacks/20261206000000_merchant_3_0_alpha4_stability_rollback.sql`
- **SHA-256 verificado**: `D1D8AC02911BBA857CAB5D94C4510218A8278AFC9632F1084B21691BCC96F031`
- **Validação em homologação**: Cenário 11 de `scripts/verify-alpha4.mjs` executou rollback completo + verificação de preservação de registros + reaplicação limpa da Alpha.4 em PG `17.12` com resultado **PASS**.

## 3. O que o Rollback Faz
1. Executa dentro de transação segura (`BEGIN; SET LOCAL lock_timeout = '5s'; SET LOCAL statement_timeout = '30s'; ... COMMIT;`).
2. Desativa imediatamente a integração em `public.merchant_integrations` (`enabled = false`, garantindo bloqueio imediato de novas execuções).
3. Remove a RPC exclusiva da Alpha.4 (`admin_transition_merchant_issue_status`) e assinaturas adicionadas na Alpha.4 (`commit_merchant_readonly_sync_result` 9 args, `fail_merchant_sync_job` 5 args).
4. Restaura as definições Alpha.3 das RPCs (`claim_merchant_sync_job`, `renew_merchant_sync_lease`, `commit_merchant_readonly_sync_result` 8 args, `fail_merchant_sync_job` 4 args).
5. Reaplica rigorosamente `REVOKE ALL ... FROM PUBLIC, anon, authenticated;` e `GRANT EXECUTE ... TO service_role;` em todas as funções restauradas.
6. **Não executa `DROP COLUMN` nem `DELETE`**: preserva `last_attempt_at`, `last_complete_sync_at`, `last_sync_status` e metadados de `ignored` em banco.

## 4. Passos Operacionais em Caso de Incidente
1. **Kill switch imediato (0–30 segundos)**:
   - Desativar a chave `Ativa` (`enabled = false`) no `/admin` ou via SQL autenticado, ou remover/definir `MERCHANT_3_ALPHA_ENABLED=false` no Worker Cloudflare.
2. **Rollback de aplicação (Cloudflare Worker)**:
   - Promover/reverter o Worker `gringa-style-loja` para a versão anterior validada (ex.: release anterior da Alpha.3 + Hardening 1.1).
3. **Rollback de banco (opcional se necessário reverter assinatura de RPC)**:
   - Executar `supabase/rollbacks/20261206000000_merchant_3_0_alpha4_stability_rollback.sql`.
   - Verificar que todas as `23` tabelas permanecem com RLS ativa e `0` erros em `/api/google-feed`.
