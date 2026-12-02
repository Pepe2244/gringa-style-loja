# Relatório Técnico e de Homologação — Merchant 3.0 Alpha.3

> **Status:** Corrigido e homologado em banco PostgreSQL 17.12 **descartável e isolado** via `scripts/verify-alpha3.mjs`.
> **Produção:** Intocada (**nenhum SQL executado em produção, nenhum deploy realizado**).
> **Banco principal local (`postgres` na porta 54322):** Preservado intocado na versão **Security Hotfix 1.0 + Merchant 2.1 (`18` tabelas públicas)**.

---

## 1. Relatório das Causas Identificadas

1. **Problema 01 — Expiração de lease em `fail_merchant_sync_job`:**
   - **Causa:** Na versão anterior (`Alpha.2`), `fail_merchant_sync_job` validava `status = 'running'`, `lease_owner`, `fencing_token` e `last_fencing_token <= p_fencing_token`, mas **não** verificava `lease_expires_at IS NULL OR lease_expires_at <= v_now` e inicializava `v_now := timezone('utc'::text, now())` em `DECLARE` (antes da aquisição de locks).
   - **Risco:** Um worker lento cuja lease já havia expirado podia alterar `merchant_sync_jobs` e `merchant_integrations.last_error` antes que outro worker reivindicasse a tarefa.
   - **Correção Alpha.3:** `fail_merchant_sync_job` adquire `pg_advisory_xact_lock(hashtext(v_provider || ':' || v_job_type))` e `SELECT ... FOR UPDATE` em `merchant_sync_jobs` e `merchant_integrations`, calcula `v_now := timezone('utc'::text, clock_timestamp())` **após os locks**, rejeita expressamente `v_job.lease_expires_at IS NULL OR v_job.lease_expires_at <= v_now` (`reason: 'LEASE_EXPIRED', rows_updated: 0`), repete a guarda no `WHERE` do `UPDATE` e valida `GET DIAGNOSTICS v_job_rows = ROW_COUNT` (`<> 1` dispara exceção/rollback atômico). As mesmas garantias (locks, `clock_timestamp()` pós-lock, `ROW_COUNT`, `search_path = public, pg_temp` e guarda interna `SQLSTATE 42501`) foram revisadas e reforçadas em `claim_merchant_sync_job`, `renew_merchant_sync_lease`, `commit_merchant_readonly_sync_result` e `cleanup_merchant_3_retention`, além de `set_merchant_3_updated_at()`.

2. **Problema 02 — Reconciliação global por booleano e cobertura percentual:**
   - **Causa:** `commit_merchant_readonly_sync_result` aceitava `p_allow_issue_reconciliation BOOLEAN` e encerrava todas as `merchant_issues` abertas da conta não presentes em `p_issues`, guiada no TypeScript por `evaluateIssueReconciliationEligibility` (heurística de `>= 50%` do catálogo local).
   - **Risco:** Respostas parciais da API, reporting contexts não retornados naquela consulta ou issues globais/não mapeadas podiam ser fechados indevidamente como `resolved`.
   - **Correção Alpha.3:** Substituído o parâmetro booleano por `p_reconciliation_scopes JSONB DEFAULT '[]'::jsonb` no SQL e por `buildGranularReconciliationPlan` em `lib/merchant-sync-core.ts`. A reconciliação agora fecha **exclusivamente** issues ligadas a pares explícitos `(account_id, produto_id, scope_key, reporting_context)` observados com `productStatus` válido, nunca fecha `scope_key = 'global'`, produtos não mapeados (`produto_id IS NULL`), produtos ausentes, contextos ausentes, outra conta, nem qualquer resposta com erro, paginação incompleta ou truncada.

3. **Problema 03 — Ausência de script reproduzível no repositório:**
   - **Causa:** Não havia script versionado reproduzível para validação independente dos cenários em PostgreSQL real.
   - **Correção Alpha.3:** Adicionado [scripts/verify-alpha3.mjs](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/scripts/verify-alpha3.mjs), que clona estruturalmente o ambiente local em um banco descartável e executa os 16 cenários obrigatórios (incluindo conexões PostgreSQL independentes simultâneas) destruindo o banco temporário ao final.

---

## 2. Relação de Arquivos Alterados e Criados

| Arquivo | Tipo | Finalidade |
| --- | --- | --- |
| [20261205000000_merchant_3_0_alpha_core.sql](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/supabase/migrations/20261205000000_merchant_3_0_alpha_core.sql) | Alterado | Migração final **Alpha.3** (`fail_merchant_sync_job` com expiração pós-lock, `commit_merchant_readonly_sync_result` granular por `p_reconciliation_scopes`, `clock_timestamp()`, `ROW_COUNT`, guarda `42501`, `search_path = public, pg_temp`, `REVOKE/GRANT`) |
| [20261205000000_merchant_3_0_alpha_core_rollback.sql](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/supabase/rollbacks/20261205000000_merchant_3_0_alpha_core_rollback.sql) | Alterado | Rollback seguro cobrindo assinatura Alpha.3 e Alpha.2 + `NOTIFY pgrst, 'reload schema'` |
| [merchant-api-client.ts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/lib/merchant-api-client.ts) | Alterado | Extração de `hasProductStatus` e `observedReportingContexts` por produto |
| [merchant-sync-core.ts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/lib/merchant-sync-core.ts) | Alterado | Nova função `buildGranularReconciliationPlan` sem heurística percentual ou reconciliação global |
| [merchant-sync-executor.ts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/lib/merchant-sync-executor.ts) | Alterado | Envio de `p_reconciliation_scopes` granulares no `commitSyncResult` e campo `reconciliationScopesCount` |
| [database.types.ts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/types/database.types.ts) | Alterado | Tipagem de `commit_merchant_readonly_sync_result` atualizada para `p_reconciliation_scopes: Json` |
| [verify-alpha3.mjs](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/scripts/verify-alpha3.mjs) | Criado | Harness reproduzível dos 16 cenários obrigatórios em banco descartável isolado |
| [merchant-3-sync-queue.test.mts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/tests/merchant-3-sync-queue.test.mts) | Alterado | Novos testes unitários de reconciliação granular e verificação estática da migração Alpha.3 |
| [merchant-3-sync-runner.test.mts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/tests/merchant-3-sync-runner.test.mts) | Alterado | Atualização para `p_reconciliation_scopes` + teste de emissão estrita de escopos granulares |
| [security-hotfix-1-0-db-integration.test.mts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/tests/security-hotfix-1-0-db-integration.test.mts) | Alterado | Ajuste do filtro de funções não-trigger para compatibilidade com a função trigger `set_shipping_policies_updated_at()` já aplicada pelo Merchant 2.1 no banco `postgres` local |
| [merchant-3-0-alpha-3-report.md](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/docs/merchant-3-0-alpha-3-report.md) | Criado | Este relatório de entrega e homologação Alpha.3 |

*(Nota: `lib/merchant-sync-runner.ts` não precisou de edição textual porque repassa `params` diretamente para `client.rpc('commit_merchant_readonly_sync_result', params)` e já adota a assinatura de `MerchantSyncPersistenceAdapter`.)*

---

## 3. Migração Final Alpha.3 e Rollback

- **Migração final:** [20261205000000_merchant_3_0_alpha_core.sql](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/supabase/migrations/20261205000000_merchant_3_0_alpha_core.sql)
- **Rollback correspondente:** [20261205000000_merchant_3_0_alpha_core_rollback.sql](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/supabase/rollbacks/20261205000000_merchant_3_0_alpha_core_rollback.sql)

---

## 4. Script de Verificação Reproduzível (`scripts/verify-alpha3.mjs`)

Execute no diretório do projeto (com Docker ativo e container `supabase_db_gringa-merchant-homologacao` saudável):

```powershell
node scripts/verify-alpha3.mjs
```

- Cria um banco descartável `merchant_alpha3_verify_<timestamp>` com extensões em `extensions` e estrutura `public` clonada do banco local `postgres` (Hotfix 1.0 + Merchant 2.1).
- Executa todos os 16 cenários e destrói o banco descartável no bloco `finally` (`DROP DATABASE ... WITH (FORCE)`).
- **Não** toca em produção, **não** altera o banco `postgres` principal e **não** interage com `almoxarifado-postgres`.

---

## 5. Resultados Reais dos 16 Cenários (`verify-alpha3.mjs`)

Execução observada contra `supabase_db_gringa-merchant-homologacao` (PostgreSQL `17.12`):

- `[PASS] Cenário 01`: `fail_merchant_sync_job` rejeita lease expirado (`reason: 'LEASE_EXPIRED'`, `rows_updated: 0`) sem alterar tarefa ou integração.
- `[PASS] Cenário 02`: Worker antigo bloqueado ao chamar `fail_merchant_sync_job` após Worker B assumir a tarefa (`status='running'`, `lease_owner='worker-B'` preservados).
- `[PASS] Cenário 03`: Worker antigo rejeitado no `commit_merchant_readonly_sync_result` (`reason: 'FENCING_TOKEN_OR_LEASE_LOST'`) com zero gravações.
- `[PASS] Cenário 04`: Concorrência real (`Promise.all` com 2 conexões `psql` independentes simultâneas) — exatamente `1` claim vencedor e `1` retorno vazio.
- `[PASS] Cenário 05`: Resposta parcial (produto `101` retornado, `102` ausente) — reconcilia apenas `101`; issue do produto `102` permanece `open`.
- `[PASS] Cenário 06`: Resposta truncada por paginação (`p_reconciliation_scopes = []`) — `0` issues encerradas.
- `[PASS] Cenário 07`: Produto não mapeado / `scope_key = 'global'` preservado `open` (nunca auto-resolvido).
- `[PASS] Cenário 08`: Reporting context incompleto (`101` possui `SHOPPING_ADS` e `FREE_LISTINGS`; resposta traz apenas `SHOPPING_ADS`) — `FREE_LISTINGS` permanece `open`.
- `[PASS] Cenário 09`: Mudança de conta (`5342198765` -> `9999999999`) bloqueia reconciliação no SQL e preserva issues da outra conta.
- `[PASS] Cenário 10`: Reconciliação granular legítima fecha apenas a issue ausente dentro de `(5342198765, 101, SHOPPING_ADS)` e mantém a issue ainda reportada `open`.
- `[PASS] Cenário 11`: Bloqueio de `EXECUTE` para `PUBLIC`/`anon`/`authenticated` e guarda interna `SQLSTATE 42501` em todas as 6 funções Alpha.3 (5 RPCs + `set_merchant_3_updated_at`).
- `[PASS] Cenário 12`: Preservação integral do Security Hotfix 1.0 (`0` colunas secretas expostas em `configuracoes_site`, `0` privilégios `anon/authenticated` nas novas tabelas/sequência, `0` RPCs chamáveis por `PUBLIC/anon/authenticated`).
- `[PASS] Cenário 13`: Compatibilidade estrutural e relacional com Merchant 2.1 (`shipping_policies`, colunas logísticas de `produtos`, FKs).
- `[PASS] Cenário 14`: Idempotência da migração Alpha.3 aplicada `2x` consecutivas sem erros.
- `[PASS] Cenário 15`: Rollback completo em ambiente isolado (retornando exatamente às `18` tabelas anteriores) seguido de reaplicação limpa (`23` tabelas).
- `[PASS] Cenário 16`: Verificação final explícita confirmando `1` issue `resolved` e `5` issues `open` preservadas sem nenhum encerramento indevido.

---

## 6. Resultados de Typecheck, Lint, Testes e Build

| Comando | Resultado | Detalhes |
| --- | --- | --- |
| `node scripts/verify-alpha3.mjs` | **PASS** (`exit 0`) | `16/16` cenários aprovados; banco descartável removido; `postgres` preservado com `18` tabelas |
| `npm run typecheck` | **PASS** (`exit 0`) | `tsc --noEmit` sem erros |
| `npm run lint` | **PASS** (`exit 0`) | `eslint .` sem erros nem warnings |
| `npm test` | **PASS** (`exit 0`) | **`138/138` testes aprovados**, `0` falhas, `0` skipped (~10.7s) — inclui os 135 testes anteriores + 3 novos testes Alpha.3 + suíte de integração real Hotfix 1.0 |
| `npm run build` | **PASS** (`exit 0`) | `next build --webpack` (57/57 páginas) + `opennextjs-cloudflare build` (`.open-next\worker.js`) |

---

## 7. Instruções para Homologação Manual (PowerShell, sem alterar produção)

1. Confirmar que o container local está ativo e reproduzir a bateria isolada:
   ```powershell
   node scripts/verify-alpha3.mjs
   ```
2. Quando desejar **aplicar** o Alpha.3 no ambiente local de homologação (após revisar os arquivos), aplicar `supabase\migrations\20261205000000_merchant_3_0_alpha_core.sql` via `psql` na porta `54322` e validar que `public` passa de `18` para `23` tabelas mantendo `0` exposições do Hotfix 1.0.
3. Para testar rollback no ambiente local (caso necessário), executar `supabase\rollbacks\20261205000000_merchant_3_0_alpha_core_rollback.sql`.

---

## 8. Confirmação de Estado de Produção e Banco Local Principal

- **Produção:** Nenhuma alteração executada, nenhum SQL aplicado e nenhum deploy realizado.
- **Banco principal local (`postgres`, porta 54322):** Permanece inalterado no estágio **Security Hotfix 1.0 + Merchant 2.1 (`18` tabelas públicas)**, com `0` bancos `merchant_alpha3_verify_*` residuais.
- **Container `almoxarifado-postgres`:** Não foi acessado nem modificado.
