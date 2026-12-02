# Merchant 3.0 Alpha.4 — Runbook de Implantação Controlada em Produção

> **AVISO:** Nenhum comando deste runbook foi executado em produção. Todas as ações abaixo devem ser realizadas manualmente em janela controlada com backup prévio.

## 1. Pré-requisitos e Verificações Iniciais
1. Confirmar que o backup completo mais recente do Supabase de produção foi gerado e validado.
2. Confirmar que o ambiente de homologação local/CI aprovou:
   - `npm run typecheck` (`exit 0`)
   - `npm run lint` (`exit 0`)
   - `npm test` (`153/153` pass)
   - `node scripts/verify-alpha4.mjs` (`11/11` pass em PG `17.12`)
   - `node scripts/verify-hotfix-1-0-rc.mjs` (`10/10` pass em PG `17.12`)
   - `node scripts/verify-alpha3.mjs` (`18/18` pass em PG `17.12`)
3. Confirmar os hashes SHA-256 dos artefatos antes da execução:
   - `supabase/migrations/20261206000000_merchant_3_0_alpha4_stability.sql`: `42B8C6D2BEB2103FCEFCB1E8DA307B8AFA7F68F4760FF398678AADC6639E302B`
   - `supabase/rollbacks/20261206000000_merchant_3_0_alpha4_stability_rollback.sql`: `D1D8AC02911BBA857CAB5D94C4510218A8278AFC9632F1084B21691BCC96F031`

## 2. Aplicação da Migration SQL no Supabase (Produção)
Aplicar **somente** após `20261205000000_merchant_3_0_alpha_core.sql` já constar aplicada:

```bash
# Aplicar via CLI oficial ou SQL Editor autenticado dentro da janela de manutenção:
# Arquivo: supabase/migrations/20261206000000_merchant_3_0_alpha4_stability.sql
```

Validações imediatas pós-migration (somente leitura no PostgreSQL):
```sql
SELECT column_name
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name IN ('merchant_integrations', 'merchant_issues')
  AND column_name IN (
    'last_attempt_at', 'last_complete_sync_at', 'last_sync_status',
    'ignored_at', 'ignored_by', 'ignore_reason',
    'severity_changed_while_ignored', 'previous_severity'
  )
ORDER BY table_name, column_name;

SELECT provider, enabled, sync_mode, config
FROM public.merchant_integrations
WHERE provider = 'google_merchant';
```
Resultado esperado:
- As `8` novas colunas presentes (`3` em `merchant_integrations`, `5` em `merchant_issues`).
- `enabled = false`, `sync_mode = 'xml_primary_api_readonly'`, `config.write_locked = true`, `config.alpha_readonly = true`.

## 3. Build e Deploy via CI (Sem `.env.local` Local)
> **Importante:** na auditoria local, quando `.env.local` está presente na raiz, o plugin `@opennextjs/cloudflare` grava variáveis em `.open-next/cloudflare/next-env.mjs`. Portanto, o deploy para Cloudflare Workers deve ser gerado em CI limpo (ou sem `.env.local` local) para que segredos venham exclusivamente dos **Cloudflare Secrets**.

1. Verificar secrets configurados no Worker `gringa-style-loja`:
   - `ADMIN_PASSWORD`
   - `ADMIN_SESSION_SECRET`
   - `SUPABASE_SERVICE_ROLE_KEY`
   - `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`
   - `SUPERFRETE_TOKEN`
   - `CRON_SECRET`
   - `GOOGLE_SERVICE_ACCOUNT_JSON` (quando pronto para consulta)
2. Manter inicialmente `MERCHANT_3_ALPHA_ENABLED` ausente ou `false` até validar rotas públicas pós-deploy:
   - `/` (`HTTP 200`)
   - `/loja` (`HTTP 200`)
   - `/rifa` (`HTTP 200`)
   - `/acompanhar-rifa` (`HTTP 200`)
   - `/gs-servicos-industriais` (`HTTP 200`)
   - `/api/google-feed` (`HTTP 200`, 22 produtos intactos)
   - `/sitemap.xml` (`HTTP 200`)

## 4. Ativação Gradual (Somente Leitura)
1. Habilitar secret/variável `MERCHANT_3_ALPHA_ENABLED=true` no ambiente alvo.
2. Acessar `/admin → Diagnóstico Merchant → Merchant 3.0 Alpha`.
3. Informar `merchant_account_id`, ativar `enabled = true` mantendo obrigatoriamente `sync_mode = 'xml_primary_api_readonly'`.
4. Executar **Consultar Status Google (Leitura)** manualmente pela UI Admin.
5. Verificar se `last_sync_status` registrou `'succeeded'` (ou `'partial'` com motivo explícito) e revisar `merchant_product_status`, `merchant_issues` e `audit_logs`.

## 5. Plano Futuro de Agendamento — `cleanup_merchant_3_retention`
- A função `public.cleanup_merchant_3_retention` (restrita a `service_role`) já existe e não deve ser exposta a clientes.
- Após estabilizar os primeiros ciclos operacionais em produção, agendar uma rotina semanal/diária executada via worker/cron autenticado com `service_role` (ou `pg_cron` no Postgres, nunca via endpoint sem segredo) com janela conservadora de retenção, mantendo `audit_logs` íntegros dentro da política de auditoria.
