# Merchant 3.0 Alpha.4 — Segurança, Controles e Auditoria de Segredos (Final Gate)

## 1. Correções Críticas Implementadas no Final Release Gate

### 1.1 P01 — Sanitização Automática de Build & Gate Anti-Vazamento (`.open-next/`)
- **[scripts/build.cjs](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/scripts/build.cjs)**:
  - Executa `opennextjs-cloudflare build` mantendo apenas `NEXT_PUBLIC_*` pré-carregadas de `wrangler.jsonc`.
  - Pós-build, executa `sanitizeOpenNextEnvFile`, reescrevendo `.open-next/cloudflare/next-env.mjs` (`production`, `development`, `test`) para conter **exclusivamente** chaves `NEXT_PUBLIC_*`. Na execução final com credenciais sintéticas privadas e `.env.local` no workspace, `14` entradas privadas foram removidas e `8` chaves públicas foram preservadas.
  - Invoca automaticamente [scripts/audit-open-next-secrets.mjs](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/scripts/audit-open-next-secrets.mjs) e interrompe o processo (`exit 1`) caso haja qualquer violação.
- **[scripts/audit-open-next-secrets.mjs](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/scripts/audit-open-next-secrets.mjs)** (`npm run audit:bundle`):
  - Audita todos os artefatos `.js`, `.mjs`, `.cjs`, `.html`, `.css`, `.txt`, `.json`, `.rsc` e `.map` em `.open-next/` (incluindo `cloudflare/next-env.mjs`, `worker.js`, `assets/`, `server-functions/` e `middleware/`).
  - Reprova sem imprimir segredos se detectar: (a) qualquer chave não-`NEXT_PUBLIC_` em `cloudflare/next-env.mjs`, (b) valores privados de `.env*` ou de `process.env` rastreados (`ADMIN_PASSWORD`, `ADMIN_SESSION_SECRET`, `SUPABASE_SERVICE_ROLE_KEY`, `R2_*`, `SUPERFRETE_TOKEN`, `GOOGLE_SERVICE_ACCOUNT_JSON`, `CRON_SECRET`, etc.), ou (c) padrões de alto risco (`PEM_PRIVATE_KEY` com corpo base64, `sb_secret_...`, `ya29....`, JWT com `"role":"service_role"`).
- **Resultado da Auditoria Pós-Sanitização (com credenciais sintéticas privadas)**:
  - Arquivos escaneados: **`1.751`**
  - Segredos verificados: **`10`**
  - Chaves exportadas em `.open-next/cloudflare/next-env.mjs`: apenas `NEXT_PUBLIC_PIX_KEY`, `NEXT_PUBLIC_R2_PUBLIC_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `NEXT_PUBLIC_SUPABASE_URL` (`test: {}`)
  - Ocorrências detectadas (`LEAK_HITS`): **`0`** (`STATUS: PASS`)
- **[.github/workflows/ci.yml](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/.github/workflows/ci.yml)** e **[package.json](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/package.json)**: scripts `preview` e `deploy` agora obrigatoriamente passam por `node scripts/build.cjs`, e o CI executa `npm run audit:bundle` com variáveis privadas sintéticas após `npm run build`.

### 1.2 P02 — Origem Exclusiva `google_merchant_api` nos Diagnósticos de Sincronização
- **Banco (`commit_merchant_readonly_sync_result`)**:
  - Rejeita o payload inteiro com `{ "committed": false, "reason": "INVALID_ISSUE_SOURCE_PAYLOAD" }` se qualquer elemento de `p_issues` tiver `source` ausente, vazio ou distinto de `'google_merchant_api'`.
  - Mesmo após validação, projeta o literal `'google_merchant_api'` no `INSERT INTO public.merchant_issues`, impedindo mutação ou interferência sobre diagnósticos de `source` `'local_audit'`, `'search_console'` ou `'commerce_readiness'`.
- **Backend ([lib/merchant-sync-executor.ts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/lib/merchant-sync-executor.ts))**: valida `issue.source === 'google_merchant_api'` em memória antes de invocar `commitSyncResult`.

### 1.3 P03 — Identidade Obrigatória de `account_id` em Todo o Ciclo do Job
- **Criação e Atualização (`trg_enforce_merchant_sync_job_account_id` + `enforce_merchant_sync_job_account_id()`)**:
  - Todo `INSERT` de job `('google_merchant', 'readonly_pull')` exige `payload.account_id` numérico (`^[0-9]{4,20}$`) igual ao `merchant_account_id` configurado em `merchant_integrations` (erro `22023` caso contrário). `UPDATE OF payload` também proíbe remover/alterar um `account_id` válido já vinculado.
  - Função da trigger protegida com `SET search_path = public, pg_temp`, `REVOKE ALL FROM PUBLIC, anon, authenticated` e `GRANT EXECUTE TO service_role`.
- **`claim_merchant_sync_job` / `renew_merchant_sync_lease` / `commit_merchant_readonly_sync_result`**:
  - `claim` exige `merchant_account_id ~ '^[0-9]{4,20}$'` e cancela automaticamente jobs `queued` legados ou divergentes cujo `payload.account_id` esteja ausente, inválido ou diferente da conta autorizada.
  - `renew` retorna `false` se `payload.account_id` estiver ausente ou divergir da conta ativa.
  - `commit` rejeita jobs legados sem `account_id` (`ACCOUNT_ID_MISSING_IN_JOB`), conta divergente (`ACCOUNT_ID_MISMATCH_JOB`) e qualquer item em `p_statuses`/`p_issues`/`p_reconciliation_scopes` sem `account_id` exato.
- **Backend ([lib/merchant-sync-executor.ts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/lib/merchant-sync-executor.ts))**: valida `/^\d{4,20}$/.test(accountId)` antes de `enqueueJob` e valida `statusRow.account_id === accountId` e `issue.account_id === accountId` antes do commit.

## 2. Demais Controles Mantidos e Verificados
- **ACLs estritas e guarda `42501`**: todas as 6 RPCs Merchant e a função de trigger bloqueiam `anon` e `authenticated` (validado em PG `17.12` + PostgREST local `HTTP 401`).
- **RLS ativa em `23/23` tabelas públicas**.
- **Checklist manual pendente pós-gate**: revogação/rotação das credenciais antigas na origem, restauração/validação de backup remoto e regularização controlada do histórico de migrations em produção.
