# Merchant 3.0 Alpha.4 — Segurança, Controles e Higiene de Credenciais

## 1. Modelo de Defesa em Profundidade

### 1.1 PostgreSQL & PostgREST (`supabase/migrations/20261206000000_merchant_3_0_alpha4_stability.sql`)
- **ACLs estritas**: `REVOKE ALL ON FUNCTION ... FROM PUBLIC, anon, authenticated;` e `GRANT EXECUTE ON FUNCTION ... TO service_role;` em todas as 5 RPCs de sincronização/retenção e na nova `admin_transition_merchant_issue_status`.
- **Guarda interna `42501`**: além de ACL no catálogo, as RPCs validam explicitamente `current_user`/`auth.role()` no corpo PL/pgSQL (`USING ERRCODE = '42501'`), impedindo invocação indevida mesmo sob contextos alterados.
- **RLS ativa**: todas as `23/23` tabelas públicas mantêm Row Level Security habilitada; validado diretamente no banco local e via endpoint PostgREST local (`http://127.0.0.1:54321`) onde requisições anônimas retornaram `HTTP 401` (`code: 42501`) nas 5 tabelas Merchant e nas RPCs publicadas.
- **`search_path` fixo**: `SET search_path = public, pg_temp` em todas as funções Alpha.4, prevenindo hijacking de objetos em schemas temporários.
- **Imutabilidade de catálogo e hotfix**: nenhum objeto de `20261130120000_security_hotfix_1_0.sql` ou migrations anteriores foi enfraquecido ou alterado.

### 1.2 Kill Switches Fail-Closed e Anti-Bypass na Google API
- **Whitelist estrita de operações** (`lib/merchant-api-client.ts`): somente operações read-only explicitamente mapeadas (`list_products`, `list_data_sources`, `search_reports`) com `method` e `pathPattern` regex.
- **Bloqueio de mutações**: métodos de escrita (`POST` fora de `reports:search`, `PUT`, `PATCH`, `DELETE`), URLs absolutas fora de `https://merchantapi.googleapis.com`, traversal (`..`, `%2e`), backslashes (`\`) e CRLF disparam `MerchantApiSecurityError`.
- **Bloqueio de escrita forçado**: `ALPHA_WRITE_LOCKED` e `ALPHA_READONLY` não podem ser desativados por configuração nem por `saveMerchantIntegrationSettings` em [`lib/merchant-sync-runner.ts`](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/lib/merchant-sync-runner.ts).
- **Guardas de rota**:
  - `/api/cron/merchant-sync`: exige `CRON_SECRET`, feature flag `MERCHANT_3_ALPHA_ENABLED` e sofre rate limit (`10 req / 15 min`) no `middleware.ts`.
  - `/api/admin/merchant-3/overview` e `/api/admin/merchant-3/sync`: autenticação HMAC v2 admin + `Cache-Control: no-store`.
  - `transitionMerchant3IssueStatusAction`: protegida via `runAdmin`.

### 1.3 Sanitização de Logs, Auditoria e Bundle OpenNext
- `redactSensitiveText` ([`lib/google-auth.ts`](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/lib/google-auth.ts)) mascara JWTs (`eyJ...`), tokens OAuth (`ya29...`), secrets Supabase (`sb_secret_...`), blocos PEM (`-----BEGIN ... PRIVATE KEY-----`) e campos sensíveis em JSON antes de persistir mensagens em `merchant_sync_jobs.last_error` ou `audit_logs`.
- **Auditoria do build `.open-next/` (`1.751` arquivos verificados contra `7` segredos de `.env.local`)**:
  - `.open-next/assets/` (bundle cliente): **0 ocorrências**.
  - `.open-next/server-functions/`: **0 ocorrências**.
  - `.open-next/worker.js`: **0 ocorrências**.
  - `.open-next/cloudflare/next-env.mjs`: **7 ocorrências** quando `npm run build` é executado em máquina local com `.env.local` presente no diretório raiz (comportamento padrão do `@opennextjs/cloudflare`).
  - **Regra obrigatória de deploy**: builds destinados ao Cloudflare Workers devem ocorrer exclusivamente via CI (onde `.env.local` não existe) ou sem `.env.local` local, garantindo que segredos venham somente de **Cloudflare Secrets**.

## 2. Checklist de Higiene e Revogação Manual de Credenciais

> Nenhuma credencial real foi alterada, rotacionada ou impressa pela equipe de agentes.

Antes da ativação operacional em produção:
1. Confirmar no Cloudflare Dashboard / `wrangler secret list` que `ADMIN_PASSWORD`, `ADMIN_SESSION_SECRET`, `SUPABASE_SERVICE_ROLE_KEY`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `SUPERFRETE_TOKEN`, `GOOGLE_SERVICE_ACCOUNT_JSON` e `CRON_SECRET` residem apenas em **Cloudflare Secrets** e **GitHub Secrets**.
2. Caso qualquer segredo tenha sido exposto em backups ou logs legados anteriores ao Security Hardening 1.1, rotacionar na origem (Supabase Service Role Key, tokens R2, SuperFrete, nova `ADMIN_PASSWORD` e nova `ADMIN_SESSION_SECRET`) e atualizar via `wrangler secret put`.
3. Verificar que a conta de serviço Google Merchant possua **somente acesso de leitura / relatórios** se aplicável e nunca expor `GOOGLE_SERVICE_ACCOUNT_JSON` em `wrangler.jsonc` ou variáveis `NEXT_PUBLIC_*`.
