# Gate Final de Produção — Security Hardening 1.1 & Release Candidate

> **Worker Cloudflare:** `gringa-style-loja`  
> **Versão Ativa Confirmada em Produção:** `38bb02ff-2121-47a2-b667-f947f8e12d14`  
> **Versão Anterior em Produção:** `51a14fe7-2121-4313-bcbf-c99492e8a9ae`  
> **Projeto Supabase Produção:** `evgabdhvekmdhfvzteow` (PostgreSQL `17.6`, 17 tabelas em `public`)  
> **Custo Adicional Previsto:** `R$ 0,00`  
> **Regra de Execução:** **Nenhuma intervenção em produção é executada automaticamente.** Todas as etapas abaixo dependem de aprovação explícita do proprietário.

---

## 1. Ordem Macro Exata das Operações em Produção

1. **Fase 0 — Confirmação Commit ↔ Deployment & Saúde Inicial (Somente Leitura):**
   - Validar que as 7 rotas públicas respondem `HTTP 200` (`/`, `/loja`, `/rifa`, `/acompanhar-rifa`, `/gs-servicos-industriais`, `/api/google-feed`, `/sitemap.xml`).
   - Verificar `npx wrangler deployments list --name gringa-style-loja` e confirmar a origem exata da versão `38bb02ff-2121-47a2-b667-f947f8e12d14` (especialmente se é `>= 811445b`, onde projeções públicas já não usam `produtos.select('*')` como `anon`).
2. **Fase 1 — Ação Imediata Prioritária: Cloudflare Secrets & Rotação de `ADMIN_PASSWORD`:**
   - Executar [security-hardening-1-1-rotation-runbook.md](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/docs/security-hardening-1-1-rotation-runbook.md):
     1. Cadastrar `ADMIN_PASSWORD` (nova senha forte) e `ADMIN_SESSION_SECRET` (novo segredo aleatório) via `npx wrangler secret put`.
     2. Remover quaisquer variáveis plaintext equivalentes no painel Cloudflare.
     3. Cadastrar `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `SUPERFRETE_TOKEN`, `SUPABASE_SERVICE_ROLE_KEY` e `PAYMENT_ACCESS_SECRET` como Secrets e rotacionar as chaves externas expostas no histórico (`d58ffa7`, `84fca2a`, `a467bb6`), **sem** rotacionar indiscriminadamente o `JWT_SECRET` do Supabase.
3. **Fase 2 — Backup Completo e Auditoria Pré-SQL em Produção:**
   - Gerar snapshot manual no Supabase (se disponível) + `pg_dump` custom, schema-only e data-only com checksums `SHA-256`.
   - Executar [security_hotfix_1_0_prod_readonly_audit.sql](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/supabase/audits/security_hotfix_1_0_prod_readonly_audit.sql) e registrar baseline (`notificacoes_push_queue = 30`, `push_subscriptions = 4`, `22` produtos).
4. **Fase 3 — Implantação do Security Hotfix 1.0 (com Hardening 1.1):**
   - **Caso padrão** (versão ativa `38bb02ff... >= 811445b`): aplicar [20261130120000_security_hotfix_1_0.sql](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/supabase/migrations/20261130120000_security_hotfix_1_0.sql) em transação única (`lock_timeout = 5s`, `statement_timeout = 30s`).
   - **Exceção** (caso a inspeção mostre versão ativa `< 811445b` com `select('*')` público): fazer **Fase 4 (Deploy do código candidato)** imediatamente antes da Fase 3, pois o código candidato é retrocompatível com o banco pré-hotfix.
   - Executar auditoria pós-SQL e bateria PostgREST (`anon`) descrita em [security-hotfix-1-0-deployment-runbook.md](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/docs/security-hotfix-1-0-deployment-runbook.md).
5. **Fase 4 — Deploy do Candidato Reproduzível (Security Hardening 1.1):**
   - Confirmar árvore limpa / commit aprovado, `MERCHANT_3_ALPHA_ENABLED` ausente ou `false`, executar `npm run build` e `npx wrangler deploy`.
   - Validar as 7 rotas (`HTTP 200`) + os 13 fluxos da aplicação (produtos, checkout, cupons, rifas com status `pausada`, campanhas, painel admin com nova senha e cookies `HttpOnly; Secure; SameSite=Strict`, analytics, notificações dormentes, feed XML e JSON-LD).
6. **Fase 5 — Janelas Futuras Separadas (Merchant 2.1 -> Merchant 3.0 Alpha.3):**
   - Somente após estabilidade comprovada do Security Hotfix 1.0 + Hardening 1.1:
     1. Aplicar [20261201000000_merchant_2_1_logistics_and_policies.sql](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/supabase/migrations/20261201000000_merchant_2_1_logistics_and_policies.sql).
     2. Aplicar [20261205000000_merchant_3_0_alpha_core.sql](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/supabase/migrations/20261205000000_merchant_3_0_alpha_core.sql) mantendo `enabled = false`, `sync_mode = 'xml_primary_api_readonly'` e `MERCHANT_3_ALPHA_ENABLED=false` até configuração do Google Cloud e autorização do proprietário.

---

## 2. Compatibilidade com a Versão Publicada (`38bb02ff-2121-47a2-b667-f947f8e12d14`)

- **Compatibilidade Banco -> Versão Publicada (`>= 811445b`):**
  - `configuracoes_site`: mantém `SELECT` para `anon`/`authenticated` nas 5 colunas públicas (`id`, `campanha_ativa_id`, `notificacoes_push_ativas`, `frete_ativo`, `updated_at`), preservando a Home mesmo antes do deploy do código `HEAD`.
  - `produtos`: mantém as colunas públicas de catálogo e Merchant 2.0 na whitelist (`PUBLIC_PRODUCT_COLUMNS`).
  - `configuracoes`: mantém `dias_novo` legível por `anon`/`authenticated`.
  - `b2b_assets`: mantém leitura pública (`galeria_b2b` bloqueada sem afetar `/gs-servicos-industriais`).
  - `rifas` e `premios`: leitura pública de catálogo e prêmios sem PII; `participantes_rifa` fora de `supabase_realtime` sem afetar `/rifa` (que assina apenas `rifas`).
  - `notificacoes_push_queue`: remoção de `trigger_push_on_insert` mantém os 30 registros históricos intactos e impede disparos para o projeto externo `tsilaaurmpahookyanbe`.
- **Invalidação de Sessões Admin após Rotação/Deploy:**
  - O novo formato `v2` de token em [admin-session-core.ts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/lib/admin-session-core.ts) vincula a assinatura HMAC a `ADMIN_SESSION_SECRET` e `ADMIN_PASSWORD`. Qualquer sessão antiga (`v1` ou assinada com a senha comprometida) será rejeitada imediatamente com `401`, exigindo novo login com a senha rotacionada.

---

## 3. Critérios GO / NO-GO

### Condições Obrigatórias para **GO**
- [ ] `npm run typecheck`, `npm run lint`, `npm test` e `npm run build` aprovados sem erros no commit candidato.
- [ ] `node scripts/verify-hotfix-1-0-rc.mjs` (`10/10` PASS) e `node scripts/verify-alpha3.mjs` (`18/18` PASS) verdes em homologação local isolada.
- [ ] Auditoria de bundles `.open-next/` confirmando `0` segredos vazados no bundle cliente/servidor.
- [ ] `npx wrangler secret list --name gringa-style-loja` exibindo todos os Secrets obrigatórios cadastrados (`ADMIN_PASSWORD`, `ADMIN_SESSION_SECRET`, `SUPABASE_SERVICE_ROLE_KEY`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `SUPERFRETE_TOKEN`) e nenhuma variável plaintext sensível restante no painel Cloudflare.
- [ ] Nova `ADMIN_PASSWORD` validada no login `/admin` e senha antiga rejeitada (`401`).
- [ ] Correspondência commit ↔ deployment `38bb02ff-2121-47a2-b667-f947f8e12d14` verificada.
- [ ] Backup fresco de produção gerado com checksums `SHA-256` verificados.
- [ ] `MERCHANT_3_ALPHA_ENABLED` mantido desativado (`false`/ausente) e `merchant_integrations.enabled = false`.
- [ ] Aprovação explícita do proprietário para iniciar a janela.

### Condições de **NO-GO** (Abortar Imediatamente)
- Qualquer segredo detectado em `wrangler.jsonc`, bundles `.open-next/` ou saída de build.
- Falha de conexão, truncamento ou erro no backup `pg_dump`.
- Divergência não explicada na auditoria pré-SQL de produção (`audit_pre_hotfix.txt`).
- Indisponibilidade (`HTTP != 200`) em qualquer das 7 rotas públicas ou erro `500`/`403` no feed XML, checkout, rifas ou painel admin pós-intervenção.

---

## 4. Plano de Recuperação Rápida

1. **Rollback de Aplicação (Cloudflare Workers):**
   ```powershell
   npx wrangler rollback --name gringa-style-loja
   ```
   *(Com `keep_vars: true`, os Cloudflare Secrets já configurados permanecem intactos.)*
2. **Rollback Seguro de Banco (Security Hotfix 1.0):**
   ```powershell
   psql "$env:PROD_DB_URL" -v ON_ERROR_STOP=1 -f "supabase/rollbacks/20261130120000_security_hotfix_1_0_rollback.sql"
   ```
   *(NÃO restaura `trigger_push_on_insert`, NÃO reexpõe credenciais ou `participantes_rifa` em Realtime, NÃO altera `search_path` de `set_produtos_updated_at()` e mantém RPCs restritas a `service_role`.)*
3. **Último Recurso:** Restauração do snapshot manual no Supabase / `pg_restore` do backup custom-format da Fase 2.

---

## 5. Previsão de Custos

- **Custo adicional previsto:** **`R$ 0,00`** — zero novos serviços pagos, zero upgrades obrigatórios de plano no Cloudflare, R2 ou Supabase.
