# Merchant 3.0 Alpha.4 — Relatório Consolidado de Release

## 1. Sumário Executivo
A release **Merchant 3.0 Alpha.4 (`Pre-Operational Stability Release`)** endureceu a camada transacional, a resiliência de rede/paginação contra a Google Merchant API v1, os kill switches fail-closed, a governança de issues `ignored`, o painel diagnóstico no `/admin` e a suíte de QA antes da primeira sincronização oficial em produção.

Nenhuma migration ou alteração foi aplicada em produção; todo código e SQL foi validado localmente em ambiente controlado (Node `v24.21.0`, Next.js `16.4.6`, OpenNext `1.20.14`, PostgreSQL `17.12` descartável isolado e PostgREST local `127.0.0.1:54321`).

## 2. Comparativo Antes vs Depois (Alpha.3 -> Alpha.4)

| Dimensão | Antes (Alpha.3) | Depois (Alpha.4) |
|---|---|---|
| Kill switches no banco | Verificados principalmente na app | Impostos dentro de `claim`, `renew`, `commit` e `fail` + auto-cancelamento de `queued` de outra conta |
| Ordem de locks SQL | Risco potencial de inversão sob disputa | Padronizada: `pg_advisory_xact_lock -> merchant_integrations -> merchant_sync_jobs` |
| Validação de `account_id` | Parâmetro e troca básica de conta | 6 camadas: integração, parâmetro, `p_statuses`, `p_issues` e `p_reconciliation_scopes` |
| Classificação de sync | Apenas `succeeded` após commit | Distinção formal `succeeded` vs `partial` (`last_complete_sync_at` só sobe em `succeeded`) |
| Expiração de lease no commit | Validada na leitura inicial da transação | Revalida `clock_timestamp()` antes da gravação final (`ERRCODE 55P03` se expirada) |
| Issues `ignored` | Podiam ser sobrescritas/reabertas pelo upsert | Preservadas no upsert; `last_seen_at` atualizado; alerta `severity_changed_while_ignored`; transição manual auditada |
| API Client HTTP / Paginação | Retry genérico sem detecção de loop de token | `pathPattern` regex, `Retry-After` limitado ao Worker, erros terminais (`401`/`403`/`404`/`INVALID_JSON`), anti-loop `PAGINATION_TOKEN_LOOP` |
| Colisão de `issue_key` e redação | Concatenação com risco teórico de `::` | Segmentos sanitizados sem `:` e `redactSensitiveText` cobre JWTs, OAuth, `sb_secret_` e PEM |
| Rate Limit e Cache rotas | Cron sem entrada dedicada no middleware | `/api/cron/merchant-sync` com rate limit (`10/15min`), guarda `503` e `Cache-Control: no-store` |
| Painel `/admin` | Sem separação Parcial/Completa nem filtro de `ignored` | Exibe `Completa`/`Parcial`, `lastAttemptAt`, `lastCompleteSyncAt`, não verificados, filtros e alerta de severidade |

## 3. Relatórios Individuais dos 5 Agentes Especializados

1. **Agente 1 — PostgreSQL, Supabase & Consistência Transacional**: entregou `supabase/migrations/20261206000000_merchant_3_0_alpha4_stability.sql` e `supabase/rollbacks/20261206000000_merchant_3_0_alpha4_stability_rollback.sql`, validando idempotência 2x, ordem de lock determinística, `clock_timestamp()` pós-lock, 6 camadas de `account_id`, preservação `ignored` e transição auditada `admin_transition_merchant_issue_status`.
2. **Agente 2 — Backend Engine & API Client Resilience**: endureceu [`lib/merchant-api-client.ts`](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/lib/merchant-api-client.ts), [`lib/merchant-sync-core.ts`](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/lib/merchant-sync-core.ts), [`lib/merchant-sync-executor.ts`](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/lib/merchant-sync-executor.ts) e [`types/database.types.ts`](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/types/database.types.ts) com allowlist regex, detecção de loop de paginação, retentativa terminal vs transiente, `durationMs` e classificação `succeeded`/`partial`.
3. **Agente 3 — Interface Administrativa & Governança**: atualizou [`lib/merchant-sync-runner.ts`](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/lib/merchant-sync-runner.ts), [`app/actions/admin-data.ts`](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/app/actions/admin-data.ts) e [`components/admin/Merchant3AlphaPanel.tsx`](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/components/admin/Merchant3AlphaPanel.tsx) para exibir cobertura completa (`totalSynced/totalLocalProducts`), aviso de ausência de verificação, filtros, transição auditada (`Ignorar`/`Reabrir`) e alerta de severidade, mantendo zero Health Score.
4. **Agente 4 — Segurança, Auth, Middleware & Rotas HTTP**: ampliou redação de credenciais em [`lib/google-auth.ts`](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/lib/google-auth.ts), travou `write_locked`/`alpha_readonly` em [`lib/merchant-sync-runner.ts`](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/lib/merchant-sync-runner.ts), adicionou `Cache-Control: no-store` nas APIs admin/cron, fail-closed `503` no cron e rate limit no [`middleware.ts`](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/middleware.ts).
5. **Agente 5 — QA, Automação, Build & Documentação**: criou `scripts/verify-alpha4.mjs` (`11/11` pass PG 17.12) e `tests/merchant-3-alpha4-stability.test.mts`, executou regressão completa (`153/153` pass, `verify-hotfix-1-0-rc` `10/10` pass, `verify-alpha3` `18/18` pass), validou PostgREST, audita `.open-next/` e produziu os 6 documentos Alpha.4 + atualização de setup.

## 4. Hashes SHA-256 Verificados
- `supabase/migrations/20261206000000_merchant_3_0_alpha4_stability.sql`: `42B8C6D2BEB2103FCEFCB1E8DA307B8AFA7F68F4760FF398678AADC6639E302B`
- `supabase/rollbacks/20261206000000_merchant_3_0_alpha4_stability_rollback.sql`: `D1D8AC02911BBA857CAB5D94C4510218A8278AFC9632F1084B21691BCC96F031`
- `scripts/verify-alpha4.mjs`: `C7BB7AF159ACFB69F2E83C20EC1B008FF1F34841EBAE32548EDE6817E10E20EE`
- `lib/merchant-api-client.ts`: `3A616AAC6A856CD4E2AD14ADC775471E5F8F13EC9A1CEB9726534DF1E9B11AA2`
- `lib/merchant-sync-core.ts`: `9CE0E20AE77B9690E239C735C937E2D91F551E990692CB25E947E8632B4031FA`
- `lib/merchant-sync-executor.ts`: `A3081D8C3EEC9FC3D448D48B7DCB72F7308D8C8B3BF14B3C64A63C757FFFECA0`
- `lib/merchant-sync-runner.ts`: `1904C138D75D35DB97920BE544160FD8BF3904130366EABF44E930FD89AD4A54`
- `lib/google-auth.ts`: `A3E1BF02D38F8D267F2D0DCC5A3037EB115C0BED01A47D450A2B9E6D1B809B37`
- `components/admin/Merchant3AlphaPanel.tsx`: `BC677833015C1FCFC65B5EE6C848D661CC680EC363F8589208C3B22168691982`
- `tests/merchant-3-alpha4-stability.test.mts`: `7A91C7901DAD34B4D306DA4D041615831F62EDC0544DFC05FAB92A8175F15929`

## 5. Riscos Conhecidos e Pontos Pendentes Pré-Produção
1. **`.open-next/cloudflare/next-env.mjs` em builds locais**: quando `.env.local` está presente no workspace, o build local OpenNext incorpora essas chaves nesse arquivo interno do adaptador (`0` ocorrências nos bundles de cliente, server-functions e `worker.js`). Builds para publicação **devem** rodar em CI sem `.env.local`.
2. **Chamada real contra Google Merchant API**: pendente por restrição estrita desta fase; validar após aplicar a migration em produção em janela controlada.
3. **Interação UI em navegador real**: validada via typecheck, lint e compilação Next.js 16; testar visualmente em `/admin` logo após o deploy.

## 6. Declaração Factual Obrigatória
Declaro que este relatório cita exclusivamente arquivos efetivamente lidos ou criados, hashes SHA-256 calculados neste workspace e resultados reais de comandos, builds e testes executados localmente no ambiente controlado (Node `v24.21.0`, Next.js `16.4.6`, OpenNext `1.20.14`, PostgreSQL `17.12` descartável e PostgREST local). Nenhuma alteração, migration, secret, deploy, commit ou chamada à Google Merchant API foi executada em produção.
