# Merchant 3.0 Alpha.4 — Arquitetura de Estabilidade Pré-Operacional

## 1. Propósito e Escopo
A release **Merchant 3.0 Alpha.4 (`Pre-Operational Stability Release`)** consolida a base transacional, operacional e de segurança da integração **somente leitura** com a **Google Merchant API v1** antes da primeira sincronização oficial em produção.

Escopo estrito:
- **Zero reconstrução**: todas as mudanças atuam de forma incremental sobre a base Alpha.3, Merchant 2.1, Merchant 2.0 e Security Hotfix 1.0 + Hardening 1.1.
- **Modo exclusivo mantido**: `sync_mode = 'xml_primary_api_readonly'`, `config.write_locked = true`, `config.alpha_readonly = true`.
- **Catálogo comercial preservado**: nenhuma alteração em `public.produtos`, `/api/google-feed`, checkout, carrinho, cupons, rifas ou pagamentos.
- **Fora de escopo**: sem Health Score, sem escrita/mutação na Google Merchant API, sem expansão Beta/RC/3.1.

## 2. Arquitetura em Camadas

### 2.1 Camada PostgreSQL 17 (Migration `20261206000000_merchant_3_0_alpha4_stability.sql`)
- **Timeouts e atomicidade**: executa dentro de `BEGIN; SET LOCAL lock_timeout = '5s'; SET LOCAL statement_timeout = '30s'; ... COMMIT;`.
- **Novas colunas**:
  - `public.merchant_integrations`: `last_attempt_at TIMESTAMPTZ`, `last_complete_sync_at TIMESTAMPTZ`, `last_sync_status TEXT` (`'succeeded' | 'partial' | 'failed' | 'cancelled'`).
  - `public.merchant_issues`: `ignored_at TIMESTAMPTZ`, `ignored_by TEXT`, `ignore_reason TEXT`, `severity_changed_while_ignored BOOLEAN NOT NULL DEFAULT false`, `previous_severity TEXT`.
- **Ordem padronizada de lock**: todas as RPCs críticas (`claim_merchant_sync_job`, `renew_merchant_sync_lease`, `commit_merchant_readonly_sync_result`, `fail_merchant_sync_job`) adquirem bloqueios na ordem determinística `pg_advisory_xact_lock -> merchant_integrations -> merchant_sync_jobs` e operam com `SET search_path = public, pg_temp`.
- **Kill switches transacionais no banco**:
  - `claim_merchant_sync_job` recusa claims se `enabled IS DISTINCT FROM true`, `sync_mode IS DISTINCT FROM 'xml_primary_api_readonly'`, `write_locked`/`alpha_readonly` desabilitados ou `merchant_account_id` inválido. Também cancela automaticamente jobs `queued` antigos cuja conta difere da configuração ativa.
  - `renew_merchant_sync_lease`, `commit_merchant_readonly_sync_result` e `fail_merchant_sync_job` revalidam kill switches e `clock_timestamp()` antes e após os bloqueios, abortando (`ERRCODE 55P03` ou `cancelled: true`) se a integração tiver sido desativada ou a lease expirado durante a execução.
- **Validação de `account_id` em 6 camadas** em `commit_merchant_readonly_sync_result`: rejeita divergências entre parâmetro `p_account_id`, integração ativa, itens em `p_statuses`, itens em `p_issues` e escopos em `p_reconciliation_scopes`.
- **Classificação `succeeded` vs `partial`**: `p_final_status DEFAULT 'succeeded'` (`'succeeded' | 'partial'`). Apenas execuções `'succeeded'` atualizam `last_complete_sync_at`.
- **Preservação de issues `ignored`**: upsert preserva `status = 'ignored'` e metadados (`ignored_at`, `ignored_by`, `ignore_reason`), atualiza `last_seen_at` e `severity`, e marca `severity_changed_while_ignored = true` + `previous_severity` quando há mudança de severidade enquanto ignorada.
- **Transição auditada**: nova RPC `admin_transition_merchant_issue_status(UUID, TEXT, TEXT, TEXT)` restrita a `service_role`, gravando evento em `public.audit_logs`.

### 2.2 Camada de Aplicação (`lib/`)
- [`lib/google-auth.ts`](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/lib/google-auth.ts): `redactSensitiveText` ampliada para mascarar tokens `Bearer`/JWT (`eyJ...`), `ya29...`, `sb_secret_...`, chaves PEM e credenciais em JSON.
- [`lib/merchant-api-client.ts`](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/lib/merchant-api-client.ts): validação `pathPattern` por operação, `MerchantApiSecurityError`, `MerchantApiRequestError`, `validateMerchantApiRequestTarget` anti-traversal/origin-bypass, retries limitados (`MAX_WORKER_RETRY_SLEEP_MS = 1500` com `Retry-After`) e bloqueio de loop de `nextPageToken` (`PAGINATION_TOKEN_LOOP`).
- [`lib/merchant-sync-core.ts`](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/lib/merchant-sync-core.ts): `buildMerchantIssueKey` resistente a colisão com `::`, `evaluateMerchant3KillSwitches` (fail-closed) e `classifyMerchantSyncOutcome`.
- [`lib/merchant-sync-executor.ts`](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/lib/merchant-sync-executor.ts): execução completa com rastreio de `durationMs`, `dataSourcesError`, `duplicateOfferIdsCount`, `unmatchedGoogleProducts`, classificação explícita `succeeded`/`partial`, tratamento de cancelamento mid-run e `p_terminal` em falhas não retentáveis (`401`/`403`/`404`/`INVALID_JSON`/`PAGINATION_TOKEN_LOOP`).
- [`lib/merchant-sync-runner.ts`](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/lib/merchant-sync-runner.ts): expõe resumo completo (`totalLocalProducts`, `unverifiedLocalProducts`, `openIssues`, `resolvedIssues`, `ignoredIssues`, `localIssues`, `googleIssues`, `severityAlertsCount`) e `transitionMerchantIssueStatus`, além de bloquear qualquer tentativa de desligar `write_locked` ou `alpha_readonly`.

### 2.3 Camada HTTP, Server Actions, Rate Limit e UI Admin
- [`middleware.ts`](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/middleware.ts): rate limit dedicado em `/api/cron/merchant-sync` (`10` requisições / `15` min).
- [`app/api/cron/merchant-sync/route.ts`](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/app/api/cron/merchant-sync/route.ts): fail-closed (`503`) se `isMerchant3AlphaFeatureEnabled()` estiver desligada; resposta com `Cache-Control: no-store`.
- [`app/api/admin/merchant-3/overview/route.ts`](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/app/api/admin/merchant-3/overview/route.ts) e [`app/api/admin/merchant-3/sync/route.ts`](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/app/api/admin/merchant-3/sync/route.ts): `Cache-Control: no-store` explícito.
- [`app/actions/admin-data.ts`](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/app/actions/admin-data.ts): Server Action `transitionMerchant3IssueStatusAction` protegida por `runAdmin`.
- [`components/admin/Merchant3AlphaPanel.tsx`](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/components/admin/Merchant3AlphaPanel.tsx): exibe `lastAttemptAt`, `lastSyncAt`, `lastCompleteSyncAt`, badge `Completa`/`Parcial`, aviso de produtos não verificados (`unverifiedLocalProducts`), filtros por status e origem, alerta `severity_changed_while_ignored` e botões `Ignorar`/`Reabrir` (sem Health Score).

## 3. Fluxo de Execução Fim a Fim

```mermaid
flowchart TD
    A["Trigger: Admin Manual ou Cron"] --> B{"MERCHANT_3_ALPHA_ENABLED?"}
    B -- "Não" --> C["Bloqueio 503 fail-closed"]
    B -- "Sim" --> D{"evaluateMerchant3KillSwitches"}
    D -- "Bloqueado" --> E["Abort sem chamada externa"]
    D -- "Liberado" --> F["claim_merchant_sync_job (Advisory Lock + Token++)"]
    F --> G["GET Google Merchant API v1 (Read-Only Allowlist)"]
    G --> H{"renew_merchant_sync_lease + clock_timestamp()"}
    H -- "Lease perdida ou desativada" --> I["Abort limpo sem gravacao"]
    H -- "Valida" --> J["classifyMerchantSyncOutcome (succeeded vs partial)"]
    J --> K["commit_merchant_readonly_sync_result (6 camadas account_id + ignored preserved)"]
    K --> L["Atualiza last_complete_sync_at apenas se succeeded"]
```
