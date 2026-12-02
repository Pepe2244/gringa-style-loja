# Gringa Style — Merchant 3.0 Alpha.4.1 (Relatório Técnico & Gate)

**Escopo:** Correção cirúrgica de compatibilidade com ProtoJSON / Google Merchant API v1 (`products.list`).  
**Status do parecer:** **GO** (pronto para implantação controlada em produção).

---

## 1. Causa raiz confirmada

Na primeira execução oficial da Alpha.4 em 02/12/2026 (13:47:25, OAuth HTTP 200, Merchant API HTTP 200, 22/22 produtos retornados e associados, 0 issues, sem `nextPageToken`, token #1), todos os 22 produtos retornaram `productStatus` válido com `destinationStatuses` (`FREE_LOCAL_LISTINGS` e `FREE_LISTINGS` aprovados em `BR`) e omitiram a chave `itemLevelIssues`.

Pela especificação oficial do ProtoJSON (`https://protobuf.dev/programming-guides/json/`) e da Merchant API v1 (`accounts.products`), campos `repeated` vazios são omitidos por padrão na serialização JSON. Em `lib/merchant-api-client.ts` (linhas 786–788 originais), `hasCompleteItemLevelIssues` verificava estritamente `Array.isArray(googleProduct.productStatus?.itemLevelIssues)`, marcando os 22 produtos como observações incompletas, elevando `incompleteObservationsCount` em `lib/merchant-sync-executor.ts` e forçando `partial` (`INCOMPLETE_PRODUCT_STATUS_OR_ISSUES`) em `lib/merchant-sync-core.ts`, o que impedia a atualização de `last_complete_sync_at` e bloqueava a reconciliação granular nos contextos efetivamente observados.

---

## 2. Arquivos modificados e criados

| Arquivo | Tipo | Papel na Alpha.4.1 |
| --- | --- | --- |
| `lib/merchant-api-client.ts` | Modificado | Normalização ProtoJSON estrita no limite da API, bloqueio de query params de projeção, resumo por destino |
| `lib/merchant-sync-executor.ts` | Modificado | Propagação de `responseProjected`, uso de `isCompleteObservation` e telemetria `protoJsonOmittedIssuesCount` |
| `components/admin/Merchant3AlphaPanel.tsx` | Modificado | Distinção visual entre `Status Consolidado` e `Destinos Observados` (com países e aviso de contextos ausentes) |
| `tests/merchant-3-api-client.test.mts` | Modificado | Expansão da asserção 2 de Hardening 1.1 para distinguir omissão ProtoJSON legítima vs resposta projetada |
| `tests/merchant-3-sync-runner.test.mts` | Modificado | Cobertura end-to-end no executor para omissão ProtoJSON não-projetada vs resposta projetada bloqueada |
| `tests/merchant-3-alpha4-1-protojson.test.mts` | Criado | Suíte dedicada validando integralmente os 25 cenários obrigatórios com fixture realista de 22 produtos |
| `docs/qa/merchant-3-alpha4-1-report.md` | Criado | Relatório técnico consolidado da entrega Alpha.4.1 |
| `reports/SHA256SUMS-ALPHA4-1.txt` | Criado | Manifesto SHA-256 dos artefatos Alpha.4.1 |

---

## 3. Diff relevante (resumo técnico)

- `lib/merchant-api-client.ts`:
  - Adicionados `hasMerchantApiFieldProjection`, trava em `validateMerchantApiRequestTarget` para impedir `fields`, `$fields`, `readMask`, `fieldMask`, `updateMask` e `mask` em `list_products` / `get_product`, e retorno explícito `responseProjected: false` em `fetchMerchantAccountProducts`.
  - Adicionada função `normalizeGoogleProductStatus(rawProductStatus, { responseProjected })` retornando estados granulares (`productStatusState`, `destinationStatusesState`, `itemLevelIssuesState`, `isCompleteObservation`) sem substituir campos inválidos por arrays vazios.
  - Adicionada função `summarizeDestinationStatuses(destinations)` e refinamento de `classifyApprovalStatus` (retornando `'limited'` quando há mistura de aprovado + pendente ou aprovado + reprovado, e `'unknown'` quando não há países reportados).
- `lib/merchant-sync-executor.ts`:
  - Consome `responseProjected` no mapeamento, contabiliza `incompleteObservationsCount` via `!mapped.isCompleteObservation` e registra `incompleteObservationsCount`, `protoJsonOmittedIssuesCount` e `responseProjected` no `result_summary`.
- `components/admin/Merchant3AlphaPanel.tsx`:
  - Renomeia `Aprovados` para `Aprovados (obs.)` e `Status Oficial` para `Status Consolidado`, adiciona coluna `Destinos Observados` por produto (ex.: `FREE_LISTINGS · ✓ BR`) e nota explícita de que destinos ausentes (como `SHOPPING_ADS` quando não retornado) não equivalem a aprovação ou reprovação.

---

## 4. Decisões de normalização (Bloco A)

| Caso recebido em `productStatus` | Estado atribuído | `hasCompleteItemLevelIssues` | `isCompleteObservation` | Tratamento |
| --- | --- | --- | --- | --- |
| `productStatus` ausente ou malformado (`null`, array, primitivo) | `missing` / `invalid` | `false` | `false` | Aprovação `unknown`, reconciliação bloqueada, gera `partial` |
| `productStatus` válido + `itemLevelIssues` omitido em resposta integral não-projetada | `omitted_protojson` | `true` | `true` (se `destinationStatuses` válido) | Normalizado para `[]` no limite de entrada; não gera falso `partial` |
| `itemLevelIssues` omitido em resposta marcada como projetada (`responseProjected: true`) | `projected_untrusted` | `false` | `false` | Conservador: marca incompleto e bloqueia reconciliação |
| `itemLevelIssues === []` explícito | `present_empty` | `true` | `true` (se `destinationStatuses` válido) | Lista vazia válida |
| `itemLevelIssues` com elementos válidos | `present_non_empty` | `true` | `true` (se `destinationStatuses` válido) | Issues extraídas e persistidas normalmente |
| `itemLevelIssues` não-array (`null`, string, objeto) ou com elementos malformados (`{}`, `null`, tipo inválido) | `invalid_type` / `invalid_elements` | `false` | `false` | Preserva issues válidas irmãs; bloqueia reconciliação e força `partial` |
| `destinationStatuses` ausente (`undefined`) ou malformado | `omitted` / `invalid_type` / `invalid_elements` | — | `false` | Nunca presume aprovação (`unknown`); bloqueia reconciliação e força `partial` |
| `destinationStatuses === []` | `present_empty` | `true` | `true` | `approval_status = 'unknown'`; zero `reconcilableReportingContexts` (nunca resolve issues anteriores) |

---

## 5. Tratamento de completude, reconciliação e destinos (Blocos B & C)

- **Preservação Alpha.3 / Alpha.4:** Fencing tokens, lease com renovação antes do commit, isolamento por `account_id`, preservação de issues `ignored` (com alerta de severidade), preservação de issues `global`, bloqueio por paginação incompleta/truncada, duplicidade, produto não associado ou falha em `listDataSources` seguem 100% intactos.
- **Reconciliação granular:** Somente pares `(produto_id, reporting_context)` com `isCompleteObservation === true` entram em `reconcilableReportingContexts`. Quando o Google retorna `FREE_LOCAL_LISTINGS` e `FREE_LISTINGS`, apenas esses dois contextos são elegíveis; `SHOPPING_ADS` ausente **nunca** é incluído e suas eventuais issues permanecem preservadas.
- **`last_complete_sync_at`:** Nenhuma migration SQL foi alterada; a RPC `commit_merchant_readonly_sync_result` (Alpha.4) atualiza `last_complete_sync_at` exclusivamente quando `p_final_status = 'succeeded'`, permanecendo protegida contra qualquer resposta `partial`.
- **Commerce Readiness vs Status Google:** Separação visual e lógica mantida integralmente no painel.

---

## 6. Matriz de testes e resultados

### 6.1 Cobertura dos 25 cenários obrigatórios (`tests/merchant-3-alpha4-1-protojson.test.mts`)

| # | Cenário | Resultado | Evidência |
| --- | --- | --- | --- |
| 1 | 22 produtos com `productStatus` válido e `itemLevelIssues` omitido | PASS | `Caso 1 & 23`: 22/22 matched, 0 issues, `protoJsonOmittedIssuesCount=22`, `succeeded` |
| 2 | Lista vazia explícita `[]` | PASS | `Casos 2 & 3`: `present_empty`, `succeeded` |
| 3 | Lista preenchida de issues | PASS | `Casos 2 & 3`: `present_non_empty`, extração normalizada |
| 4 | `productStatus` ausente | PASS | `Casos 4, 5, 6 & 7`: `missing`, `unknown`, `partial`, 0 escopos |
| 5 | `productStatus` malformado | PASS | `Casos 4, 5, 6 & 7`: `null`/`[]`/string/number -> `invalid`, `partial` |
| 6 | `itemLevelIssues` inválido | PASS | `Casos 4, 5, 6 & 7`: `null`/string/number/`{}` -> `invalid_type`, `partial` |
| 7 | Elementos inválidos dentro de `itemLevelIssues` | PASS | `Casos 4, 5, 6 & 7`: `invalid_elements`, preserva issue válida irmã, bloqueia reconciliação |
| 8 | `destinationStatuses` ausente | PASS | `Casos 8 & 9`: `omitted`, `unknown`, `isCompleteObservation=false` |
| 9 | `destinationStatuses` vazio | PASS | `Casos 8 & 9`: `present_empty`, `unknown`, zero `reconcilableReportingContexts` |
| 10 | Resposta com campos projetados/filtrados | PASS | `Caso 10`: bloqueio de URL em `validateMerchantApiRequestTarget` + `projected_untrusted` -> `partial` |
| 11 | Paginação incompleta | PASS | `Casos 11–15`: `PAGINATION_INCOMPLETE` + `TRUNCATED_BY_MAX_PAGES` -> `partial` |
| 12 | Paginação completa | PASS | `Casos 11–15`: 2 páginas via `fetchMerchantAccountProducts` -> `succeeded` |
| 13 | Falha na consulta de fontes de dados | PASS | `Casos 11–15`: `DATA_SOURCES_FETCH_FAILED` -> `partial` |
| 14 | Offer IDs duplicados | PASS | `Casos 11–15`: `DUPLICATE_OFFER_IDS` -> `partial` |
| 15 | Produtos não associados | PASS | `Casos 11–15`: `UNMATCHED_GOOGLE_PRODUCTS` -> `partial`, órfão sem escopos |
| 16 | Issues anteriores em `FREE_LISTINGS` | PASS | `Casos 16–19`: `FREE_LISTINGS` elegível para reconciliação quando observado |
| 17 | Issues anteriores em `SHOPPING_ADS` ausente | PASS | `Casos 16–19`: `SHOPPING_ADS` ausente nunca entra em `p_reconciliation_scopes` |
| 18 | Issues de outra conta Merchant | PASS | `Casos 16–19`: troca de conta bloqueia reconciliação (`scopes=[]`) |
| 19 | Issues ignoradas | PASS | `Casos 16–19` + `verify-alpha4.mjs` (Cenário 7): preservadas com alerta |
| 20 | Destinos simultaneamente aprovados e reprovados | PASS | `Casos 20 & 21`: `limited`; pendente bloqueado, erro e aprovado observados preservados |
| 21 | Aprovação restrita ao Brasil | PASS | `Casos 20 & 21`: `approvedCountriesByContext` = `['BR']`, `hasShoppingAdsObserved=false` |
| 22 | Resposta vazia com catálogo local ativo | PASS | `Casos 22, 24 & 25`: `EMPTY_GOOGLE_RESPONSE_WITH_LOCAL_CATALOG` -> `partial` |
| 23 | Resposta legítima sem issues -> `succeeded` | PASS | `Caso 1 & 23`: `p_final_status === 'succeeded'` |
| 24 | Resposta incompleta -> permanece `partial` | PASS | `Casos 22, 24 & 25`: 21 válidos + 1 ausente -> `partial` |
| 25 | Garantias de concorrência, reconciliação e UI | PASS | `Casos 22, 24 & 25`: `lease_lost`, multi-variante bloqueado e separação no painel |

### 6.2 Execução dos gates técnicos

| Verificação | Comando | Resultado | Observações |
| --- | --- | --- | --- |
| TypeScript | `npm run typecheck` | **PASS** | 0 erros (`tsc --noEmit`) |
| ESLint | `npm run lint` | **PASS** | 0 erros / 0 avisos |
| Suíte completa Node | `npm test` | **PASS** | **169/169 testes** aprovados (0 falhas, 0 skipped) |
| Regressão PG Alpha.3 | `node scripts/verify-alpha3.mjs` | **PASS** | **18/18 cenários** em Postgres isolado (banco `postgres` intacto) |
| Regressão PG Alpha.4 | `node scripts/verify-alpha4.mjs` | **PASS** | **13/13 cenários** em PG 17.12 isolado (banco `postgres` intacto) |

---

## 7. Resultado do build

- Comando: `npm run build` (OpenNext Cloudflare `1.20.14`, Next.js `16.4.6` `--webpack`).
- Resultado: **PASS** (exit code `0`, 57 páginas geradas, `.open-next/worker.js` gerado e `.open-next/cloudflare/next-env.mjs` sanitizado com 8 variáveis públicas mantidas e 14 chaves privadas removidas).

---

## 8. Resultado da auditoria de segredos

- Bundle OpenNext (`node scripts/audit-open-next-secrets.mjs --json`):
  - `filesScanned`: `2084` (`textFilesScanned: 2084`, `literalBinaryFilesScanned: 22`, `uninspectedFiles: 0`)
  - `secretsChecked`: `6`
  - `leakHits`: **`0`** (`STATUS: PASS`)

---

## 9. Confirmação de preservação das migrations e do feed

- `git diff --name-only HEAD` confirmou zero alterações em:
  - `app/api/google-feed` e `lib/merchant.ts` (XML primário preservado).
  - `supabase/migrations/20261205000000_merchant_3_0_alpha_core.sql` (`af61cb9ec3239fc09240ea06462aa2b459cdf64c644c314809f4664aed137b3c`)
  - `supabase/migrations/20261206000000_merchant_3_0_alpha4_stability.sql` (`9ca0c0ec5097142d4f3feaa74c847e1b7366aa677b1608964d6132e42c5780ba`)
  - `supabase/migrations/20261206000000_merchant_3_0_alpha4_stability_rollback.sql`
- Todos os demais arquivos `.sql` em `supabase/migrations/` mantiveram exatamente os mesmos hashes SHA-256 antes e depois da implementação da Alpha.4.1. Nenhuma migration nova foi necessária.

---

## 10. Limitações restantes

1. Os testes automatizados da Alpha.4.1 usam fixtures sintéticas baseadas na resposta oficial observada do Google Merchant API v1 (não foram feitas chamadas ao vivo contra produção conforme restrição operacional).
2. A ausência de `SHOPPING_ADS` em `destinationStatuses` continua significando "contexto não retornado/não observado" — o painel agora deixa isso explícito, sem presumir aprovação ou reprovação comercial em anúncios pagos.
3. Agendamento automático (cron) e operações de escrita continuam desligados na fase Alpha.4.1.

---

## 11. Procedimento de implantação e rollback

### Implantação controlada
1. Confirmar pré-requisitos de ambiente no repositório limpo (`npm run typecheck`, `npm run lint`, `npm test`, `npm run build` e auditoria de segredos).
2. Realizar build e deploy controlado do Worker Cloudflare conforme janela operacional padrão do projeto (nenhuma migration SQL precisa ser executada no Supabase remoto).
3. Manter cron desativado e `writeLocked = true` (`xml_primary_api_readonly`).
4. Executar **uma única sincronização manual** no painel `/admin` e validar:
   - 22/22 produtos associados;
   - `Destinos Observados` exibindo os contextos efetivamente retornados por produto;
   - `Última sync completa` (`last_complete_sync_at`) preenchida caso não haja outras pendências de paginação, `dataSources`, duplicidade ou produtos não associados.

### Rollback
- Como não houve alteração de banco de dados, migrations ou feed XML, o rollback consiste exclusivamente em reimplantar o artefato/versão Worker anterior (Alpha.4) no Cloudflare Workers (`wrangler` / histórico de deploy). A integridade dos dados já persistidos é preservada.

---

## 12. Parecer GO/NO-GO

**PARECER: GO.**  
Causa raiz resolvida na camada de borda da Merchant API v1 com aderência estrita ao padrão ProtoJSON, proteções Alpha.3 e Alpha.4 integralmente preservadas, cobertura de todos os 25 casos obrigatórios e validação positiva de typecheck, lint, 169 testes unitários/contrato, 31 cenários em PostgreSQL isolado, build OpenNext e auditoria zero-vazamentos.
