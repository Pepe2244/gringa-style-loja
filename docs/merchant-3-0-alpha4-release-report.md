# Merchant 3.0 Alpha.4 — Relatório Final Release Gate

## 1. Parecer Final do Gate
**CLASSIFICAÇÃO: `GO`** para **implantação coordenada controlada em produção (mantendo a integração desativada até a ativação manual assistida)**, condicionado ao cumprimento do checklist pré-produção (restauração de backup validada, regularização do histórico de migrations e rotação das credenciais antigas).

## 2. Atendimento aos 10 Itens Obrigatórios do Final Release Gate
1. **P02 — Origem exclusiva `google_merchant_api`**: `commit_merchant_readonly_sync_result` rejeita payloads com `source` distinto ou ausente (`INVALID_ISSUE_SOURCE_PAYLOAD`) e força literal `'google_merchant_api'` no `INSERT`, além de validação prévia no executor TypeScript.
2. **P03 — `account_id` obrigatório em todo o ciclo do job**: trigger `trg_enforce_merchant_sync_job_account_id` bloqueia criação/alteração de payload sem `account_id` válido compatível com a integração (`22023`); `claim`, `renew` e `commit` rejeitam ou cancelam jobs sem/divergente `account_id` (`ACCOUNT_ID_MISSING_IN_JOB`).
3. **P01 — Sanitização do build Next.js/OpenNext**: `scripts/build.cjs` remove todas as variáveis privadas de `.open-next/cloudflare/next-env.mjs` mantendo apenas `NEXT_PUBLIC_*`.
4. **Build limpo com credenciais sintéticas**: executado com `ADMIN_PASSWORD`, `ADMIN_SESSION_SECRET`, `SUPABASE_SERVICE_ROLE_KEY`, `R2_*`, `SUPERFRETE_TOKEN`, `CRON_SECRET` e `GOOGLE_SERVICE_ACCOUNT_JSON` sintéticas -> `0` segredos em qualquer dos `1.751` arquivos de `.open-next/` (incluindo `cloudflare/next-env.mjs`).
5. **Gate automático de segurança (`npm run audit:bundle`)**: criado em [scripts/audit-open-next-secrets.mjs](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/scripts/audit-open-next-secrets.mjs), acoplado ao `scripts/build.cjs`, `package.json` (`preview`/`deploy`) e `.github/workflows/ci.yml`; aprovado sem nunca imprimir segredos.
6. **Compatibilidade de assinaturas Alpha.3 ↔ Alpha.4**: RPCs mantêm sobrecarga única com parâmetros `DEFAULT` compatíveis com chamadas 4/8 args da Alpha.3; `transitionMerchantIssueStatus` trata `PGRST202`/`42883` graciosamente.
7. **Cinco cenários de transição testados**: Worker Alpha.3 + DB Alpha.4 desativado, Worker Alpha.4 + DB Alpha.3 desativado, Worker Alpha.4 + DB Alpha.4, Rollback Worker/DB e preservação `/api/google-feed` — todos verificados em [merchant-3-0-alpha4-architecture.md](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/docs/merchant-3-0-alpha4-architecture.md).
8. **Matriz de 80 cenários revisada**: categorizada honestamente em [merchant-3-0-alpha4-testing.md](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/docs/merchant-3-0-alpha4-testing.md) (`31` testes reais PG/PostgREST, `31` unitários/mock, `9` estáticos/estruturais, `4` build/bundle, `5` pendentes de produção).
9. **Rollback com registros sintéticos `partial` e `ignored`**: validado em `verify-alpha4.mjs` cenário #12 com preservação integral de dados e reaplicação limpa.
10. **Suíte expandida**: todos os `153` testes anteriores preservados + `3` novos testes Final Gate (`156/156 PASS`).

## 3. Hashes SHA-256 Finais e Tamanhos Verificados

| Artefato | Tamanho (bytes) | SHA-256 |
|---|---:|---|
| `supabase/migrations/20261206000000_merchant_3_0_alpha4_stability.sql` | 46.399 | `9CA0C0EC5097142D4F3FEAA74C847E1B7366AA677B1608964D6132E42C5780BA` |
| `supabase/rollbacks/20261206000000_merchant_3_0_alpha4_stability_rollback.sql` | 23.715 | `9C1E42A509D08D0B32EB06553006E785399CEBDF670D3CAE75C3DFED7E6948AD` |
| `scripts/verify-alpha4.mjs` | 38.111 | `FF9F9AA01BBD694173D757D1A54B2C6E2A4473B5006BF13B8ADC556F017F3206` |
| `scripts/audit-open-next-secrets.mjs` | 9.561 | `CF8F7143387EFB89BDD9A67DDDF34DF46AA54D731C11A19947BA620A8CD1D432` |
| `scripts/build.cjs` | 2.839 | `59E0CD3AA3931F35382046AAFD2E006ED049818E3E6863F7086F674E1C8AC455` |
| `lib/merchant-api-client.ts` | 33.958 | `3A616AAC6A856CD4E2AD14ADC775471E5F8F13EC9A1CEB9726534DF1E9B11AA2` |
| `lib/merchant-sync-core.ts` | 16.905 | `9CE0E20AE77B9690E239C735C937E2D91F551E990692CB25E947E8632B4031FA` |
| `lib/merchant-sync-executor.ts` | 25.772 | `F3883488D4552A7C9A36E5DA4B1F584945F6746410CC76F8064A824B535D0FEB` |
| `lib/merchant-sync-runner.ts` | 23.465 | `665DE2627F3CC33F3CFFFDD1A8917730446B7069B3EC606C5875AED6AC25AAD4` |
| `lib/google-auth.ts` | 13.401 | `A3E1BF02D38F8D267F2D0DCC5A3037EB115C0BED01A47D450A2B9E6D1B809B37` |
| `components/admin/Merchant3AlphaPanel.tsx` | 46.863 | `BC677833015C1FCFC65B5EE6C848D661CC680EC363F8589208C3B22168691982` |
| `tests/merchant-3-alpha4-stability.test.mts` | 26.273 | `43CDA368B7765180138EA9F729BB2C3E7D100B25BF0E40EBC7BDEAD57EC7AAA0` |

## 4. Declaração Factual Obrigatória
Declaro que todos os resultados, hashes SHA-256, tamanhos de arquivos, contagens de cenários (`156/156` testes Node, `13/13` Alpha.4 PG `17.12`, `10/10` Hotfix 1.0 RC PG `17.12`, `18/18` Alpha.3 PG `17.12`, `10/10` PostgREST `401`/`42501`, `57/57` páginas Next.js, `1.751` arquivos auditados com `0` vazamentos em `.open-next/`) foram diretamente observados nesta sessão de trabalho. Nenhuma migration, alteração SQL, deploy, alteração de secret, commit, push ou chamada à Google Merchant API foi executada em produção.
