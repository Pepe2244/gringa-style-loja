# Merchant 3.0 Alpha.4 — Procedimento de Rollback Não Destrutivo

## 1. Artefato Oficial e Verificação com Registros Sintéticos
- **Arquivo**: [supabase/rollbacks/20261206000000_merchant_3_0_alpha4_stability_rollback.sql](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/supabase/rollbacks/20261206000000_merchant_3_0_alpha4_stability_rollback.sql)
- **Tamanho / SHA-256**: `23.715 bytes` | `9C1E42A509D08D0B32EB06553006E785399CEBDF670D3CAE75C3DFED7E6948AD`
- **Validação em PostgreSQL `17.12` (Cenário 12 de `scripts/verify-alpha4.mjs`)**:
  - Antes do rollback, foram inseridos/gerados **registros sintéticos reais**: um job `status = 'partial'` com `last_sync_status = 'partial'` (`last_complete_sync_at` nulo), uma issue `status = 'ignored'` com metadados completos (`ignore_reason`, `severity_changed_while_ignored = true`, `previous_severity = 'warning'`) e uma issue `source = 'local_audit'`.
  - Após aplicar o rollback: `enabled` foi definido como `false`, o trigger `trg_enforce_merchant_sync_job_account_id`, a função `enforce_merchant_sync_job_account_id()` e a RPC `admin_transition_merchant_issue_status` foram removidos, as assinaturas Alpha.3 (4 e 8 args) foram restauradas com ACL `service_role`-only, **100% dos registros `partial`, `ignored`, `local_audit` e `produtos` permaneceram preservados**, e a reaplicação da Alpha.4 na sequência ocorreu sem erros.

## 2. Sequência de Reversão em Incidente
1. **Desativação instantânea (Kill switch)**: manter/definir `enabled = false` em `merchant_integrations` e `MERCHANT_3_ALPHA_ENABLED=false`.
2. **Rollback do Worker**: reverter deployment no Cloudflare Workers para a versão anterior estável.
3. **Rollback de banco (opcional)**: aplicar `20261206000000_merchant_3_0_alpha4_stability_rollback.sql` no Supabase e confirmar `23/23` tabelas com RLS ativa e `/api/google-feed` operando normalmente.
