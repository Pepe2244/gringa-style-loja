# Merchant 3.0 Alpha.4 — Runbook de Implantação Coordenada em Produção

> **RESTRIÇÃO:** Nenhum comando remoto deste runbook foi executado. A implantação requer autorização explícita e execução manual em janela controlada.

## 1. Pré-requisitos Obrigatórios
1. Confirmar backup completo recente e **testar a integridade de restauração do backup** em instância isolada antes de alterar produção.
2. Regularizar ou conferir o histórico de migrations em produção (`supabase_migrations`) para evitar divergência com o estado local.
3. Confirmar rotação/revogação manual de credenciais legadas eventualmente expostas em histórico ou backups antigos, mantendo `ADMIN_PASSWORD`, `ADMIN_SESSION_SECRET`, `SUPABASE_SERVICE_ROLE_KEY`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `SUPERFRETE_TOKEN`, `CRON_SECRET` e `GOOGLE_SERVICE_ACCOUNT_JSON` **exclusivamente** em Cloudflare Secrets e GitHub Secrets.
4. Validar que o gate local/CI aprovou `npm run typecheck`, `npm run lint`, `npm test` (`156/156`), `verify-alpha4.mjs` (`13/13`), `verify-hotfix-1-0-rc.mjs` (`10/10`), `verify-alpha3.mjs` (`18/18`), `npm run build` e `npm run audit:bundle` (`LEAK_HITS: 0`).

## 2. Sequência Coordenada de Implantação (Integração Sempre Desativada)

### Passo 1 — Travar Estado Seguro Inicial
- Confirmar em produção: `merchant_integrations.enabled = false`, `sync_mode = 'xml_primary_api_readonly'`, `write_locked = true`, `alpha_readonly = true`, e `MERCHANT_3_ALPHA_ENABLED` ausente ou `false`.

### Passo 2 — Aplicar Migration SQL Alpha.4 (`20261206000000_merchant_3_0_alpha4_stability.sql`)
- Conferir hash SHA-256 esperado: `9CA0C0EC5097142D4F3FEAA74C847E1B7366AA677B1608964D6132E42C5780BA` (`46.399 bytes`).
- Aplicar após `20261205000000_merchant_3_0_alpha_core.sql` em janela de manutenção.
- Validar imediatamente (somente leitura):
```sql
SELECT count(*) AS new_columns
FROM information_schema.columns
WHERE table_schema = 'public'
  AND (
    (table_name = 'merchant_integrations' AND column_name IN ('last_attempt_at', 'last_complete_sync_at', 'last_sync_status'))
    OR
    (table_name = 'merchant_issues' AND column_name IN ('ignored_at', 'ignored_by', 'ignore_reason', 'severity_changed_while_ignored', 'previous_severity'))
  );

SELECT tgname FROM pg_trigger WHERE tgname = 'trg_enforce_merchant_sync_job_account_id';
SELECT provider, enabled, sync_mode, config FROM public.merchant_integrations WHERE provider = 'google_merchant';
```
- Esperado: `new_columns = 8`, `tgname = 'trg_enforce_merchant_sync_job_account_id'`, `enabled = false`.
- **Nota de transição**: mesmo se uma requisição atingir um Worker Alpha.3 por alguns segundos antes do passo 3, as assinaturas de 4 e 8 args são 100% compatíveis e a integração permanece bloqueada em `enabled = false`.

### Passo 3 — Build Limpo, Gate de Segredos e Deploy do Worker Alpha.4
1. Executar pipeline no CI (sem `.env.local` no repositório):
   ```bash
   npm ci
   npm run typecheck
   npm run lint
   npm test
   npm run build        # executa sanitizeOpenNextEnvFile + scripts/audit-open-next-secrets.mjs
   npm run audit:bundle # confirmação explícita LEAK_HITS: 0
   ```
2. Implantar o Worker resultante no Cloudflare Workers (`gringa-style-loja`) mantendo `MERCHANT_3_ALPHA_ENABLED` desligada.

### Passo 4 — Smoke Check Pós-Deploy (Integração Ainda Desligada)
Verificar `HTTP 200` e integridade dos `22` produtos nas `7` rotas públicas:
- `/`, `/loja`, `/rifa`, `/acompanhar-rifa`, `/gs-servicos-industriais`, `/api/google-feed`, `/sitemap.xml`.
- Verificar que `/api/cron/merchant-sync` sem `MERCHANT_3_ALPHA_ENABLED=true` responde `503`.

### Passo 5 — Ativação Gradual Controlada (Após Autorização Expressa)
1. Configurar `GOOGLE_SERVICE_ACCOUNT_JSON` nos Cloudflare Secrets e `MERCHANT_3_ALPHA_ENABLED=true`.
2. No `/admin → Diagnóstico Merchant → Merchant 3.0 Alpha`, informar `Merchant Account ID`, salvar, marcar `Ativa`, manter `xml_primary_api_readonly` e disparar **uma** consulta manual somente leitura.
3. Inspecionar `merchant_sync_jobs`, `merchant_product_status`, `merchant_issues` e `audit_logs`.

## 3. Plano Futuro de Retenção (`cleanup_merchant_3_retention`)
- Após validar os primeiros ciclos estáveis em produção, configurar agendamento conservador exclusivo via backend autenticado com `service_role` ou `pg_cron` no banco, mantendo `audit_logs` preservados conforme janela legal/operacional.
