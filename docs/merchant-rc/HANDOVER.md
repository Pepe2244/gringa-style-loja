# HANDOVER — Merchant 3.0 RC + Stable Integration Final Gate 1.0

## Estado atual

- **Data e hora:** 2026-12-03 15:18 (-03:00)
- **Diretório:** `C:\Users\pedro\Desktop\gringa-style-loja-main`
- **Branch:** `main`
- **Commit-base:** `4f2f8efa2025bc11b6b25272cfb1db6278090942` (Merchant 3.0 Beta Integration Final Gate 1.1)
- **Estado do Git:** Alterações locais não commitadas (nenhum commit, push, deploy ou migration remota executada).
- **Versão em desenvolvimento:** `merchant-3.0-rc-stable-final-gate-1-0` — **CONCLUÍDA PARA NOVA AUDITORIA INDEPENDENTE E HOMOLOGAÇÃO CONTROLADA**.
- **Backup sanitizado pré-continuidade:** `build/backups/handover-wip-pre-antigravity.zip` (485 arquivos, SHA256 `071ef1ec6e4846223403ee16d6903f350af1fda4cfe2081b3aa5a74e00985dfb`).
- **Artefatos RC originais preservados intactos em `build/deliverables/`:**
  - `merchant-3.0-rc-stable-full.zip`: `1e1fcf7cb6234d90f6fa78398b3549aaf06c7014dd379f622cce790aef897aea`
  - `merchant-3.0-rc-stable-patch.zip`: `476a9585e07dd5cfc34df1862f1325b2fe0a94a2fa623b07d5655168e54e2bb3`
  - `PATCH-MANIFEST.json`: `3a0d32f54c6b0c2fe0efac7d6559c08abdfe2e83ff688965ac610d1deb06cb41`

## Correções (Matriz RC01–RC08)

| ID | Frente | Estado | Evidência principal |
| --- | --- | --- | --- |
| **RC01** | Logistics | **Concluído** | `lib/shipping.ts`, `lib/merchant-rc/public-shipping.ts`, `app/api/shipping/route.ts`, `tests/merchant-rc-logistics-gate.test.mts` (PASS) |
| **RC02** | Logistics | **Concluído** | `annotatePublicShipping`, `is_estimate`, `tariff_source`, `package_source`, `package_reliability`, `shipping_quote_kind` (PASS) |
| **RC03** | Logistics | **Concluído** | `20261214_rc_logistics_gate.sql` + rollback, `service.ts`, `RC03 PostgreSQL` em PG 17.12 real (PASS) |
| **RC04** | Data | **Concluído** | `20261215_rc_data_quality.sql` + rollback, `report-service.ts`, `Final Gate RC04 PostgreSQL` (2/2 PASS) |
| **RC05** | Operations | **Concluído** | `merchant-worker.mjs`, `wrangler.jsonc`, `20261216_rc_operations_gate.sql`, `verify-merchant-rc-worker.mjs` (workerd PASS) |
| **RC06** | Operations | **Concluído** | `collection-budget.ts`, `collection-service.ts`, `20261216_rc_operations_gate.sql`, `tests/merchant-rc-schedule-budget-pg.test.mts` (4/4 PASS incl. concorrência) |
| **RC07** | Data | **Concluído** | `merchant_rc_confirmed_sales`, `20261215_rc_data_quality.sql`, `Final Gate RC07 PostgreSQL` (2/2 PASS) + `merchant-3-rc-conversions-pg.test.mts` (3/3 PASS) |
| **RC08** | Data | **Concluído** | `commercial-comparability.ts`, `commercial-score.ts` (`merchant-comm-2.1`), UI e `tests/merchant-rc-integration.test.mts` (PASS) |

## Alterações realizadas na continuidade

- `tests/merchant-rc-logistics-gate.test.mts`: corrigida tipagem `registerHooks` para `@types/node` v20 (`tsc --noEmit` 0 erros), incluído `read_merchant_rc_commercial_evidence` na allowlist RPC do teste PG17 RC03 com suporte a `p_ga4`, `p_end::date` e booleano `p_sales`.
- `scripts/verify-merchant-rc-postgres.mjs`, `tests/merchant-3-rc-conversions-pg.test.mts`, `tests/security-hotfix-1-0-db-integration.test.mts`: adicionado o container descartável `gringa-merchant-gate1-verify` à allowlist para homologação isolada sem interferir nos containers existentes.
- `scripts/package-merchant-rc.mjs`: alinhados os nomes dos artefatos Final Gate 1.0 em `build/deliverables/integration-final-gate-1-0/` para `merchant-3.0-rc-stable-final-gate-1-0-{full,patch,evidence}.zip`.
- Documentação consolidada: `docs/merchant-rc/final-gate-logistics.md`, `docs/merchant-rc/final-gate-qa.md`, `docs/merchant-rc/integration-final-gate-1-0.md`, `docs/merchant-rc/HANDOVER.md`.

## Testes

- `npm run typecheck`: **PASS** (0 erros).
- `npm run lint`: **PASS** (0 erros, 0 warnings).
- `verify-merchant-rc-postgres.mjs` (`baseline` → `apply-rc-baseline` → `apply-integration-gate` → `prepare-sales` → `rollback` → `apply`): **PASS** (todas as 9 migrations RC/Gate aplicadas, revertidas e reaplicadas).
- Suíte PostgreSQL 17.12 RC + Final Gate (`merchant-rc-logistics-gate`, `merchant-rc-data-quality-pg`, `merchant-rc-schedule-budget-pg`, `merchant-rc-operations-pg`, `merchant-3-rc-conversions-pg`): **18/18 PASS** (0 falhas, 0 pulados).
- Suíte integral do repositório em corrida única com todas as suítes PostgreSQL 17.12 habilitadas (`MERCHANT_RC_PG_CONTAINER=gringa-merchant-gate1-verify`, `MERCHANT_RC_CONVERSION_PG=1`, `MERCHANT_BETA_PG_CONTAINER=gringa-merchant-gate1-beta-verify`, `node --test --test-concurrency=4 tests/*.test.mts`): **308/308 PASS** (`0` falhas, `0` cancelados, `0` ignorados, `64387.7ms`). Log sanitizado: `final-gate-1-0-full-regression-308.log`.
- `node scripts/verify-merchant-rc-worker.mjs` (Miniflare/workerd): **PASS**.
- `npm run build` (Next.js 16.4.6 + OpenNext Cloudflare) + `npm run audit:bundle`: **PASS** (`TEXT_SCANNED: 2128`, `BINARY_LITERAL_SCANNED: 22`, `LEAK_HITS: 0`).

## Ambiente

- Containers existentes preservados sem alteração: `almoxarifado-postgres`, `gringa-restore-test`, `supabase_db_gringa-merchant-homologacao`, `beta-db-agent1`, `gringa-merchant-gate1-candidate`, `gringa-merchant-gate1-legacy`, `gringa-merchant-rc-pg17*`, `gringa-merchant-rc-pg`.
- Containers exclusivos criados nesta operação: `gringa-merchant-gate1-verify` (RC/Final Gate/Conversões) e `gringa-merchant-gate1-beta-verify` (Beta), ambos `--network none`, sem portas expostas e **parados** ao final da certificação.
- Artefatos gerados em: `build/deliverables/integration-final-gate-1-0/`.
- Logs sanitizados em: `build/deliverables/integration-final-gate-1-0/logs/` e `merchant-3.0-rc-stable-final-gate-1-0-evidence.zip`.

## Próxima ação

Submeter os artefatos em `build/deliverables/integration-final-gate-1-0/` à nova auditoria independente e, após aprovação humana, seguir `docs/merchant-rc/runbooks.md` para homologação autorizada das integrações externas (Google Merchant Reports, Search Console, GA4, Measurement Protocol, SuperFrete com medidas físicas e limites de Worker).

## Restrições

- Nenhum commit, push, deploy, migration remota, alteração em produção, alteração de preços/estoque/feed XML, ativação de cron ou escrita na Merchant API foi executado.
