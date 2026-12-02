# Checklist de Execução em Produção — Security Hotfix 1.0 (RC)

> **Projeto Supabase:** `evgabdhvekmdhfvzteow` (`PostgreSQL 17.6`)  
> **Documento de referência operacional:** [security-hotfix-1-0-deployment-runbook.md](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/docs/security-hotfix-1-0-deployment-runbook.md)  
> **Gate consolidado Security Hardening 1.1:** [security-hardening-1-1-production-gate.md](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/docs/security-hardening-1-1-production-gate.md) (inclui pré-requisito de Cloudflare Secrets, `lock_timeout`/`statement_timeout`, `REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC` e compatibilidade `rifas_status_check` com `'pausada'`).

---

## 1. Critérios GO / NO-GO (Portão Obrigatório Pré-Execução)

**GO — Todos os itens abaixo DEVEM estar marcados como aprovados antes de executar qualquer comando em produção:**

- [ ] Verificação RC isolada aprovada (`node scripts/verify-hotfix-1-0-rc.mjs` -> 7/7 PASS).
- [ ] Verificação Alpha.3 aprovada (`node scripts/verify-alpha3.mjs` -> 16/16 PASS).
- [ ] `npm run typecheck`, `npm run lint`, `npm test` e `npm run build` verdes no commit candidato.
- [ ] Zero credenciais, tokens ou JWTs versionados no repositório Git.
- [ ] Versão ativa do Worker em produção confirmada (`>= 811445b`); se anterior a `811445b`, ordem ajustada para deploy de código antes do SQL.
- [ ] Novo backup pré-implantação concluído e validado com SHA-256 + snapshot no painel Supabase (quando aplicável).
- [ ] Contagens baseline registradas (`notificacoes_push_queue = 30`, `aprovado = 15`, `enviando = 15`, `push_subscriptions = 4`).
- [ ] Janela controlada confirmada e sem deploy concorrente do Merchant 2.1 ou 3.0 na mesma transação.

**NO-GO — Aborte imediatamente se qualquer condição ocorrer:**

- [ ] Falha de conexão/autenticação no `pg_dump` ou backup incompleto/zero bytes.
- [ ] Auditoria pré-hotfix revelar tabelas, triggers ou colunas inesperadas divergentes do levantamento sem análise prévia.
- [ ] Falha em qualquer verificação pós-SQL ou indisponibilidade em `/loja`, `/api/google-feed`, `/rifa` ou `/admin`.

---

## 2. Pré-Implantação

- [ ] Conferir árvore Git limpa (`git status -sb`) e commit exato do Release Candidate.
- [ ] Executar `npx wrangler deployments list --name gringa-style-loja` e confirmar commit ativo em produção.
- [ ] Validar URLs públicas pré-mudança (`/`, `/loja`, `/rifa`, `/api/google-feed`, `/sitemap.xml`) retornando `HTTP 200`.
- [ ] Executar [security_hotfix_1_0_prod_readonly_audit.sql](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/supabase/audits/security_hotfix_1_0_prod_readonly_audit.sql) em produção e salvar saída `audit_pre_hotfix.txt`.
- [ ] Registrar contagens iniciais de `notificacoes_push_queue`, `push_subscriptions`, `produtos`, `rifas`, `participantes_rifa`, `pedidos` e `cupons`.
- [ ] Gerar backup fresco (`prod_...dump`, `schema_...sql`, `data_...sql`) e registrar checksums SHA-256.

---

## 3. Execução SQL Controlada

- [ ] Confirmar que o arquivo aplicado é exatamente [20261130120000_security_hotfix_1_0.sql](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/supabase/migrations/20261130120000_security_hotfix_1_0.sql) (sem `ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin` e dentro de `BEGIN; ... COMMIT;`).
- [ ] Executar `psql "$env:PROD_DB_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/20261130120000_security_hotfix_1_0.sql` e confirmar `COMMIT` sem erros (`exit 0`).
- [ ] Confirmar emissão de `NOTIFY pgrst, 'reload schema';`.

---

## 4. Validação Pós-SQL e Pós-Deploy

### 4.1 Invariantes de Segurança (Banco & PostgREST)
- [ ] `trigger_push_on_insert` removido (`0` triggers externos em `notificacoes_push_queue`).
- [ ] Colunas `superfrete_token`, `correios_usuario`, `correios_senha`, `cep_origem` bloqueadas (`42501` / `401` / `403`) para `anon` e `authenticated`.
- [ ] View `public.configuracoes_site_publica` (`security_invoker = true`) retornando `campanha_ativa_id` via `HTTP 200` para `anon`.
- [ ] `galeria_b2b` bloqueada para `anon` e `authenticated` (`service_role` only); `b2b_assets` mantida em leitura pública.
- [ ] Todas as 13 sequências em `public` sem privilégios para `anon` e `authenticated`.
- [ ] Todas as 8 funções `SECURITY DEFINER` ativas + `set_produtos_updated_at()` sem `EXECUTE` para `PUBLIC`, `anon` e `authenticated`.
- [ ] `inserir_review(...)` e `reservar_numeros_rifa(bigint, ...)` removidas.
- [ ] `participantes_rifa` ausente de `supabase_realtime` (`public.rifas` preservada).
- [ ] `configuracoes` retornando apenas `chave = 'dias_novo'` para `anon` / `authenticated`.
- [ ] Colunas PII de vencedores em `premios` e colunas Merchant internas em `produtos` bloqueadas para `anon` / `authenticated`.

### 4.2 Preservação de Dados Históricos
- [ ] `notificacoes_push_queue` mantém exatamente **30 registros** (`15` `aprovado`, `15` `enviando`, sem reprocessamento).
- [ ] `push_subscriptions` mantém exatamente **4 registros** intactos.
- [ ] Contagens de `produtos`, `categorias`, `campanhas`, `rifas`, `participantes_rifa`, `pedidos` e `cupons` idênticas ao baseline.

### 4.3 Smoke Test Funcional dos 13 Fluxos da Aplicação
- [ ] **Home (`/`):** renderização, campanha ativa, produtos em destaque, sem erros de console/SSR.
- [ ] **Loja (`/loja`):** filtros, categorias, badge "Novo" (`dias_novo`), paginação.
- [ ] **Produtos (`/produto/[slug]`):** preços, variações, disponibilidade, produtos relacionados.
- [ ] **Checkout (`/carrinho` / Server Action):** criação de pedido sem alteração de preços/regras.
- [ ] **Cupons (`/api/validate-coupon` + checkout):** validação pública e incremento interno via `increment_coupon_usage` (`service_role`).
- [ ] **Rifas (`/rifa`, `/acompanhar-rifa`, APIs `/api/rifas/*`):** visualização em tempo real de `rifas`, mascaramento de PII e reserva de números.
- [ ] **Campanhas (`getActiveCampaign` + `CampaignManager`):** exibição correta na loja e troca no admin.
- [ ] **Galeria B2B (`/gs-servicos-industriais`):** leitura pública normal via `b2b_assets`.
- [ ] **Painel Admin (`/admin`):** login HMAC e acesso às abas (Produtos, Campanhas, Cupons, Rifas, Pedidos, B2B, Notificações).
- [ ] **Analytics (`/api/analytics/session`):** registro anônimo de sessão (`POST`) via `service_role` e leitura admin (`GET`).
- [ ] **Notificações (`/admin` + `/api/push/subscribe`):** listagem no admin sem disparo automático legado; inscrição push preservada.
- [ ] **Feed XML Google Merchant (`/api/google-feed`):** XML `200 OK`, itens, preços, URLs e IDs preservados.
- [ ] **JSON-LD & SEO (`/produto/[slug]`, `/sitemap.xml`):** metadados, slugs e schemas `Product` / `BreadcrumbList` intactos.

---

## 5. Encerramento da Janela

- [ ] Limpar variáveis temporárias de sessão (`Remove-Item Env:PROD_DB_URL, Env:PROD_ANON_KEY`).
- [ ] Arquivar backups, checksums SHA-256 e logs pré/pós-auditoria em local seguro (fora do repositório).
- [ ] Registrar nota de segurança sobre revogação da JWT do projeto legado `tsilaaurmpahookyanbe` caso venha a ser reativado.
- [ ] Liberar próximo ciclo planejado (Merchant 2.1 -> Merchant 3.0 Alpha.3) para janela futura dedicada.

| Item | Responsável | Data / Hora | Status |
| --- | --- | --- | --- |
| Backup & Pré-Auditoria | Operador | `____/__/__ __:__` | `[ ]` |
| SQL Security Hotfix 1.0 | Operador | `____/__/__ __:__` | `[ ]` |
| Deploy Aplicação (`HEAD`) | Operador | `____/__/__ __:__` | `[ ]` |
| Aprovação Final Pós-Janela | Operador | `____/__/__ __:__` | `[ ]` |
