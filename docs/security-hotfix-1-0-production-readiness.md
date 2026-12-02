# Relatório de Prontidão para Produção — Security Hotfix 1.0 (Production Release Candidate)

> **Veredicto Executivo:** **PRONTO PARA IMPLANTAÇÃO CONTROLADA (GO condicional ao checklist)**  
> **Escopo Garantido:** **Zero SQL executado em produção**, **zero deploy realizado**, **zero rotação de credenciais executada**, **nenhum contato com o projeto legado externo `tsilaaurmpahookyanbe`**, **Merchant 2.1 e Merchant 3.0 Alpha.3 integralmente preservados**, **custo estimado: `R$ 0,00`**.

---

## 1. Arquivos Alterados e Criados neste Release Candidate

| Arquivo | Ação | Finalidade no Release Candidate |
| --- | --- | --- |
| [20261130120000_security_hotfix_1_0.sql](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/supabase/migrations/20261130120000_security_hotfix_1_0.sql) | Refinado | Removido bloco de `ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin` (papel gerenciado pelo Supabase); mantido hardening `FOR ROLE postgres`, remoção do `trigger_push_on_insert`, RLS/ACLs de menor privilégio e preservação integral de dados |
| [20261130120000_security_hotfix_1_0_rollback.sql](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/supabase/rollbacks/20261130120000_security_hotfix_1_0_rollback.sql) | Refinado | Adicionado `REVOKE ALL FROM PUBLIC, anon, authenticated` + `GRANT EXECUTE TO service_role` após as 4 RPCs `admin_*` restauradas; mantida `participantes_rifa` fora de `supabase_realtime`; não restaura `trigger_push_on_insert` nem credenciais |
| [security-hotfix-1-0-unit.test.mts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/tests/security-hotfix-1-0-unit.test.mts) | Expandido | Adicionados 2 testes RC cobrindo ausência de `supabase_admin` default ACL, preservação DML de notificações/inscrições e segurança do rollback (elevando a suíte para **140 testes**) |
| [verify-hotfix-1-0-rc.mjs](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/scripts/verify-hotfix-1-0-rc.mjs) | Criado | Suíte reproduzível em banco descartável isolado a partir de `schema_producao.sql` (7 cenários end-to-end: pré-hotfix, idempotência 2x, auditoria read-only, preservação 30+4, compatibilidade transitória, rollback seguro e cadeia Hotfix 1.0 -> Merchant 2.1 -> Alpha.3) |
| [verify-alpha3.mjs](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/scripts/verify-alpha3.mjs) | Ajustado | Ajuste na asserção do Cenário 15 para calcular a contagem pré-Alpha.3 (18 tabelas) quando o banco local `postgres` já está no estágio Alpha.3 (23 tabelas) |
| [security-hotfix-1-0-production-readiness.md](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/docs/security-hotfix-1-0-production-readiness.md) | Criado | Este relatório consolidado de prontidão, compatibilidade transitória, notificações, riscos e resultados |
| [security-hotfix-1-0-deployment-runbook.md](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/docs/security-hotfix-1-0-deployment-runbook.md) | Criado | Runbook passo a passo em PowerShell e SQL (pré-checks, backup + SHA-256, aplicação, validação PostgREST, deploy e rollback) |
| [security-hotfix-1-0-production-checklist.md](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/docs/security-hotfix-1-0-production-checklist.md) | Criado | Checklist executável com critérios GO/NO-GO, invariantes e smoke test dos 13 fluxos |

---

## 2. Diferenças Confirmadas: Produção Real vs. Homologação Local

| Aspecto | Produção Real (`evgabdhvekmdhfvzteow`) | Homologação Local (`supabase_db_gringa-merchant-homologacao`) | Impacto no Hotfix 1.0 |
| --- | --- | --- | --- |
| Versão PostgreSQL | `17.6` | `17.12` | Compatível; SQL usa apenas recursos padrão PG 17 sem alterar papéis gerenciados (`supabase_admin`) |
| Tabelas em `public` | **17 tabelas** (pré-Merchant 2.1 / 3.0) | **23 tabelas** no banco `postgres` local (Hotfix 1.0 + Merchant 2.1 + Alpha.3); **17 -> 23** validado no banco descartável a partir de `schema_producao.sql` | A migração itera de forma segura com `to_regclass(...)` e `information_schema.columns` sobre as 17 tabelas existentes |
| Funções `SECURITY DEFINER` | Todas as 8 ativas **já estão protegidas** contra `anon`/`authenticated` em produção | Após restauração estrutural inicial, ficaram expostas até a aplicação do Hotfix 1.0 | Hotfix 1.0 reforça `REVOKE`/`GRANT`, guarda interna `42501`, `search_path` e remove `inserir_review` e `reservar_numeros_rifa(bigint, ...)` |
| Credenciais em `configuracoes_site` | `superfrete_token`, `correios_usuario`, `correios_senha` acessíveis publicamente, **atualmente todas vazias** | Restritas exclusivamente a `service_role`; `configuracoes_site_publica` expõe 5 colunas públicas | Risco imediato de vazamento histórico reduzido pelo estado vazio, porém bloqueio de coluna + view continuam obrigatórios |
| `galeria_b2b` | Permissões excessivas para `anon`/`authenticated` | Restrita a `service_role` only (`42501` para `anon`/`authenticated`) | Sem impacto no site: páginas B2B usam `b2b_assets` |
| Sequências (13 em `public`) | Privilégios excessivos para `anon`/`authenticated` | Todas revogadas (`service_role` only) | `REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, anon, authenticated` corrige integralmente |
| `pg_default_acl` | Permissões padrão abertas para `postgres` e `supabase_admin` | Endurecido para `postgres`; `supabase_admin` preservado como papel gerenciado | Removida tentativa de `ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin`; novas migrações já aplicam ACL explícita |
| Realtime (`participantes_rifa`) | Publicada em `supabase_realtime` | Removida de `supabase_realtime`; apenas `rifas` permanece publicada | Nenhuma quebra: [app/rifa/page.tsx](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/app/rifa/page.tsx#L124-L133) assina somente `table: 'rifas'` |
| `notificacoes_push_queue` e `push_subscriptions` | Trigger legado `trigger_push_on_insert` ativo + **30 notificações** (`15` `aprovado`, `15` `enviando`) + **4 inscrições** | Trigger removido; dados preservados sem reprocessamento | Validado no banco descartável com massa sintética espelho (`30` + `4`) |

---

## 3. Análise de Notificações Legadas e Credenciais (Agente 2)

1. **Remoção do mecanismo legado:** O comando `DROP TRIGGER IF EXISTS trigger_push_on_insert ON public.notificacoes_push_queue;` remove o disparo HTTP externo que embutia o JWT legado apontando para o projeto desativado `tsilaaurmpahookyanbe`.
2. **Preservação integral dos registros históricos:**
   - A migração e o rollback **não executam** `DELETE`, `TRUNCATE` ou `UPDATE` nas tabelas `notificacoes_push_queue` e `push_subscriptions`.
   - As **30 notificações** (`15` `aprovado`, `15` `enviando`; `23` origem `manual`, `7` sem origem) e as **4 inscrições push** permanecem intactas.
   - As 15 notificações em `enviando` (paradas há ~1 ano) **não serão reprocessadas automaticamente**.
3. **Dependências verificadas no código atual da aplicação:**
   - [PushNotificationManager.tsx](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/components/admin/PushNotificationManager.tsx) e [admin-data.ts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/app/actions/admin-data.ts#L1441-L1468) listam rascunhos (`status = 'rascunho'`), inserem novos registros com `status: 'aprovado'` e aprovam/excluem rascunhos via `service_role`. Não há dependência do trigger externo nem erro de UI com a sua remoção; novos disparos ficam dormentes na fila até futura modernização de notificações.
   - [PushNotificationButton.tsx](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/components/PushNotificationButton.tsx) e [app/api/push/subscribe/route.ts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/app/api/push/subscribe/route.ts) gravam inscrições via `service_role` com fallback automático para `keys jsonb` (schema real de produção).
   - [supabase/functions/send-push/index.ts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/supabase/functions/send-push/index.ts) utiliza comparação `constantTimeEqual` (SHA-256) e leitura compatível com `sub.keys?.auth` / `sub.keys?.p256dh`.
4. **Requisito obrigatório de revogação em eventual reativação legada:** O JWT embutido em `trigger_push_on_insert` foi omitido de código, SQL, logs e documentação. Caso o projeto externo `tsilaaurmpahookyanbe` venha a ser reativado no futuro, sua **JWT Secret / chave `service_role` deve ser rotacionada imediatamente antes da reativação**, conforme [security-hotfix-1-0-credential-rotation.md](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/docs/security-hotfix-1-0-credential-rotation.md).

---

## 4. Matriz de Compatibilidade Transitória (Agente 3)

A análise abaixo cobre os **13 fluxos da loja e do admin** nas 4 combinações possíveis durante o rollout, considerando que o deploy atual em produção seja igual ou posterior ao commit `811445b` (onde projeções públicas já evitam `produtos.select('*')` como `anon`):

| Fluxo | Prod (`>= 811445b`) × Banco Pré-Hotfix | Prod (`>= 811445b`) × Banco Pós-Hotfix | Código Atualizado (`HEAD`) × Banco Pré-Hotfix | Código Atualizado (`HEAD`) × Banco Pós-Hotfix | Observação Técnica |
| --- | --- | --- | --- | --- | --- |
| **1. Home (`/`)** | OK | OK | OK | OK | Lê `produtos`, `categorias` e campanha via `configuracoes_site` (5 colunas públicas preservadas) ou `configuracoes_site_publica` |
| **2. Loja (`/loja`)** | OK | OK | OK | OK | `produtos` (whitelist pública), `categorias`, `configuracoes` (`dias_novo` preservado por `public_read_configuracoes_dias_novo`) |
| **3. Produtos (`/produto/[id]`)** | OK | OK | OK | OK | Slugs, preços, variações, relacionados (`PUBLIC_PRODUCT_COLUMNS` com fallback legado) preservados |
| **4. Checkout (`/carrinho`)** | OK | OK | OK | OK | `createOrderRecord` usa `service_role`; nenhuma alteração em preços, pedidos ou cálculo |
| **5. Cupons (`/api/validate-coupon` + uso)** | Alerta de drift pré-hotfix* | OK (corrigido) | Alerta de drift pré-hotfix* | OK (corrigido) | *O Hotfix 1.0 corrige o schema drift `limite_uso`/`usos_atuais` na RPC `increment_coupon_usage` e adiciona fallback seguro em `checkout.ts` |
| **6. Rifas (`/rifa`, `/acompanhar-rifa`, `/api/rifas/*`)** | OK | OK | OK | OK | `/rifa` lê `rifas` e assina realtime somente em `rifas`; APIs de resultado/histórico/tracking usam `service_role` com máscara de PII |
| **7. Campanhas (`campaign-service.ts`, `CampaignManager`)** | OK | OK | OK | OK | Em banco pós-Hotfix, `anon` mantém `SELECT (campanha_ativa_id, ...)` em `configuracoes_site`; `HEAD` consulta `configuracoes_site_publica` com fallback automático `42P01`/`PGRST205` |
| **8. Galeria B2B (`/gs-servicos-industriais`, `/soldas-especiais`)** | OK | OK | OK | OK | Consultam exclusivamente `b2b_assets` (`SELECT` público mantido); bloqueio de `galeria_b2b` não afeta a vitrine |
| **9. Painel Admin (`/admin`)** | OK | OK | OK | OK | Autenticação HMAC própria; Server Actions operam via `service_role`; `CampaignManager` em `HEAD` migra leitura de `configuracoes_site` para Server Action `getActiveCampaignConfig` |
| **10. Analytics (`/api/analytics/session`)** | OK | OK | OK | OK | Leitura e escrita exclusivas no servidor via `service_role`; `increment_daily_metrics` preservado para backend |
| **11. Notificações (`/admin`, `/api/push/subscribe`)** | OK (legado ativo) | OK (trigger removido) | OK (schema fallback) | OK | Em `HEAD`, `/api/push/subscribe` suporta `keys jsonb` de produção; os 30 registros e 4 inscrições ficam intactos |
| **12. Feed XML Google Merchant (`/api/google-feed`)** | OK | OK | OK | OK | Usa `service_role` quando disponível e whitelist pública com fallback quando `anon`; zero mudança em `<g:id>`, preços ou URLs |
| **13. JSON-LD & SEO (`/produto/[id]`, `/sitemap.xml`)** | OK | OK | OK | OK | Schemas `Product`/`BreadcrumbList` e `sitemap.xml` consomem apenas colunas públicas liberadas na whitelist |

> **Portão Crítico de Ordem de Deploy:** Caso `npx wrangler deployments list --name gringa-style-loja` indique um build ativo **anterior a `811445b`** (que ainda chamava `produtos.select('*')` com `anon` em `lib/product-service.ts` / `app/loja`), **implante o código `HEAD` antes de aplicar o SQL**; para qualquer build `>= 811445b`, recomenda-se aplicar o SQL primeiro (protege credenciais imediatamente) e em seguida publicar o código `HEAD`.

---

## 5. Resultados Reais da Suíte de Validação (Agente 4)

Todas as execuções abaixo foram realizadas após o último ajuste no código e SQL, exclusivamente no ambiente local (`supabase_db_gringa-merchant-homologacao`, PostgreSQL `17.12` na porta `54322`, PostgREST na porta `54321`), sem tocar `almoxarifado-postgres` (porta `5432`) nem produção:

| Verificação | Comando | Resultado Observado | Observações |
| --- | --- | --- | --- |
| **Validação RC em Banco Descartável** | `node scripts/verify-hotfix-1-0-rc.mjs` | **7/7 cenários PASS** (`exit 0`) | Clona `schema_producao.sql` com trigger stub seguro, aplica Hotfix 2x (idempotência), valida auditoria read-only, preserva `30` notificações (`15`/`15`) e `4` inscrições, testa `anon`/`authenticated`/`service_role`, valida rollback seguro e cadeia `Hotfix 1.0 -> Merchant 2.1 -> Alpha.3` (`23` tabelas) |
| **Verificação Alpha.3 Completa** | `node scripts/verify-alpha3.mjs` | **16/16 cenários PASS** (`exit 0`) | Confirma preservação de todas as garantias do Security Hotfix 1.0 junto ao Merchant 2.1 e 3.0 Alpha.3 |
| **TypeScript** | `npm run typecheck` | **PASS** (`exit 0`) | Sem erros de tipo |
| **ESLint** | `npm run lint` | **PASS** (`exit 0`) | 0 erros e 0 warnings |
| **Suíte Automatizada (Unit + DB Real)** | `npm test` | **140/140 PASS** (`exit 0`) | 0 falhas, 0 skipped; inclui integração real Postgres `17.12` + PostgREST (`anon`, `authenticated` via GoTrue, `service_role`, concorrência) |
| **Build de Produção Cloudflare** | `npm run build` | **PASS** (`exit 0`) | OpenNext + Next.js `16.4.6`; **57/57** páginas geradas e `.open-next\worker.js` produzido |

---

## 6. Riscos Residuais, Mitigações e Custo

1. **`pg_default_acl` do papel `supabase_admin`:** Por ser um papel gerenciado pela infraestrutura do Supabase, suas ACLs padrão não devem ser alteradas pela migração de aplicação. **Mitigação:** Todas as migrações do projeto (`Merchant 2.1`, `Merchant 3.0 Alpha.3` e futuras) aplicam `REVOKE ALL` / `GRANT` explícitos sobre cada nova tabela, sequência ou função criada, comportamento já validado pela auditoria pós-hotfix e por `verify-alpha3.mjs`.
2. **Notificações Web Push dormentes após remoção do trigger:** Com a remoção de `trigger_push_on_insert`, inserções em `notificacoes_push_queue` não disparam automaticamente para o projeto externo legado. **Mitigação:** Comportamento desejado e seguro; a modernização futura de push poderá acionar diretamente a Edge Function [send-push](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/supabase/functions/send-push/index.ts) via webhook/secret dedicado.
3. **Possível reativação do projeto externo `tsilaaurmpahookyanbe`:** Caso venha a ocorrer fora deste repositório, rotacionar imediatamente sua JWT Secret / `service_role`.
4. **Estimativa de Custos:** **`R$ 0,00`** — nenhuma nova dependência npm, nenhum recurso pago adicional no Supabase ou na Cloudflare.
