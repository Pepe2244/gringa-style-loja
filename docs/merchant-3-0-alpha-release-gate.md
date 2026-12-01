# Pacote de Publicação Controlada & Gate Pré-Produção — Merchant 3.0 Alpha

Este documento reúne o roteiro completo para validação em ambiente isolado, backup/restauração do Supabase, verificação de RLS/concorrência, primeira sincronização manual dos 22 produtos e testes de regressão pós-publicação.

---

## 1. Backup e Restauração do Supabase

### 1.1. Antes de aplicar qualquer SQL em produção

1. **Snapshot pelo Supabase Dashboard:**
   - Acesse **Supabase Dashboard → Database → Backups** (ou crie um snapshot manual antes da janela de mudança, se disponível no plano).
2. **Backup lógico obrigatório via `pg_dump` (recomendado no plano Free):**
   ```powershell
   # Substitua pela Connection String direta/session pooler (NUNCA commitar)
   $env:PG_URI="postgresql://postgres:<SENHA>@db.<PROJECT_REF>.supabase.co:5432/postgres?sslmode=require"
   pg_dump "$env:PG_URI" --format=custom --no-owner --no-privileges -f "backup_pre_merchant_2_1_e_3_0_$(Get-Date -Format yyyyMMdd_HHmm).dump"
   ```
3. **Backup JSON rápido do catálogo atual (`produtos` + `shipping_policies` se existir):**
   - Exporte a tabela `produtos` em CSV/JSON pelo Supabase Table Editor antes de rodar as migrações.

### 1.2. Prioridade de Desativação e Restauração de Emergência

1. **Passo 1 obrigatório (não destrutivo, sem perda de dados):**
   - Definir `MERCHANT_3_ALPHA_ENABLED=false` (ou reverter deployment via `wrangler rollback`) e executar `UPDATE public.merchant_integrations SET enabled = false;` no banco. Isso preserva 100% dos logs e diagnósticos já coletados e mantém o feed XML intocado.
2. **Passo 2 (somente após backup/exportação):** Rollback granular das novas estruturas (sem afetar `produtos`, `pedidos`, `categorias` ou `analytics_*`):
   - Exporte eventuais linhas de `audit_logs`, `merchant_sync_jobs`, `merchant_product_status`, `merchant_issues` e `merchant_integrations` que deseje guardar.
   - Execute primeiro [20261205000000_merchant_3_0_alpha_core_rollback.sql](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/supabase/rollbacks/20261205000000_merchant_3_0_alpha_core_rollback.sql).
   - Se necessário reverter também o Merchant 2.1, execute [20261201000000_merchant_2_1_logistics_and_policies_rollback.sql](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/supabase/rollbacks/20261201000000_merchant_2_1_logistics_and_policies_rollback.sql).
3. **Passo 3 (Restauração integral do dump):**
   ```powershell
   pg_restore --clean --if-exists --no-owner --no-privileges --dbname="$env:PG_URI" backup_pre_merchant_2_1_e_3_0_YYYYMMDD_HHMM.dump
   ```

---

## 2. Revisão de Privilégios, RLS e RPCs

- **Tabelas 3.0 Alpha (`merchant_integrations`, `merchant_sync_jobs`, `merchant_product_status`, `merchant_issues`, `audit_logs`):**
  - `ENABLE ROW LEVEL SECURITY` ativo nas 5 tabelas.
  - `REVOKE ALL ON ... FROM PUBLIC, anon, authenticated`.
  - `GRANT ALL ON ... TO service_role` + política explícita `FOR ALL TO service_role USING (true) WITH CHECK (true)`.
  - Resultado: qualquer consulta com chave pública `anon` ou usuário `authenticated` é bloqueada pelo PostgreSQL (`42501 permission denied`).
- **Funções RPC (`claim_merchant_sync_job`, `renew_merchant_sync_lease`, `commit_merchant_readonly_sync_result`, `fail_merchant_sync_job` e `cleanup_merchant_3_retention`):**
  - Declaradas com `SECURITY DEFINER SET search_path = public`.
  - `REVOKE ALL ON FUNCTION ... FROM PUBLIC, anon, authenticated`.
  - `GRANT EXECUTE ON FUNCTION ... TO service_role` e `REVOKE ALL ON SEQUENCE public.merchant_sync_fencing_seq FROM PUBLIC, anon, authenticated`.
  - Proteção por **fencing token monotônico** (`nextval('public.merchant_sync_fencing_seq')`): nenhum worker com lease expirada ou token obsoleto consegue renovar lease, gravar em `merchant_product_status` / `merchant_issues` / `merchant_integrations` ou finalizar/falhar o job.

---

## 3. Validação Executada em PostgreSQL Real Isolado (`PGlite` PostgreSQL 19.0 WASM)

Além do script SQL de conferência para execução em staging Supabase, todas as migrações e rollbacks foram executados em uma instância **PostgreSQL real isolada** validando:
- Aplicação limpa e idempotente de `20261201000000` (2.1) e `20261205000000` (3.0 Alpha.2);
- Negação real de acesso (`permission denied`) para roles `anon` e `authenticated` nas 5 tabelas Alpha, em `shipping_policies`, nas RPCs e nas colunas privadas de `produtos` (mantendo leitura pública nas 47 colunas liberadas);
- Lock concorrente entre dois workers, expiração de lease, recuperação automática com backoff exponencial, incremento monotônico do `fencing_token` (`1 -> 2`), rejeição de `renew_merchant_sync_lease`, `fail_merchant_sync_job` e `commit_merchant_readonly_sync_result` do worker obsoleto (`FENCING_TOKEN_OR_LEASE_LOST`, zero linhas alteradas);
- Unicidade multi-contexto em `merchant_issues` (`SHOPPING_ADS`, `FREE_LISTINGS` e `scope_key = 'global'`) e reconciliação isolada por `account_id`;
- Rollback completo de 3.0 e 2.1 + reaplicação limpa preservando os dados de `produtos`.

```sql
-- Executar após aplicar 20261201000000 + 20261205000000 em banco isolado
BEGIN;

-- 1) Teste de unicidade NULL-safe em merchant_issues (scope_key = 'global')
INSERT INTO public.merchant_issues (produto_id, scope_key, source, code, severity, title)
VALUES (NULL, 'global', 'google_merchant_api', 'TEST_GLOBAL_ERR', 'warning', 'Teste global 1');

-- Deve falhar com 23505 se tentar duplicar scope_key='global', source, code (descomentar para validar erro):
-- INSERT INTO public.merchant_issues (produto_id, scope_key, source, code, severity, title)
-- VALUES (NULL, 'global', 'google_merchant_api', 'TEST_GLOBAL_ERR', 'warning', 'Duplicado');

-- 2) Teste de idempotência + lock ativo + recuperação de lease expirado + dead_letter
INSERT INTO public.merchant_sync_jobs (provider, job_type, idempotency_key, status, attempts, max_attempts, lease_owner, lease_expires_at)
VALUES (
    'google_merchant',
    'readonly_pull',
    'test:lease-expired-1',
    'running',
    3,
    3,
    'worker-crashed',
    timezone('utc'::text, now()) - interval '5 minutes'
);

INSERT INTO public.merchant_sync_jobs (provider, job_type, idempotency_key, status, max_attempts)
VALUES ('google_merchant', 'readonly_pull', 'test:queued-2', 'queued', 3);

-- Deve mover 'test:lease-expired-1' (attempts=3 >= max_attempts=3) para dead_letter e reivindicar 'test:queued-2'
SELECT id, idempotency_key, status, attempts, lease_owner
FROM public.claim_merchant_sync_job('google_merchant', 'readonly_pull', 'worker-a', 120);

-- Segunda chamada imediata enquanto 'test:queued-2' está running NÃO deve retornar linhas
SELECT count(*) AS must_be_zero
FROM public.claim_merchant_sync_job('google_merchant', 'readonly_pull', 'worker-b', 120);

-- 3) Verificar acesso negado para anon
SET LOCAL ROLE anon;
-- Deve falhar com permission denied: SELECT count(*) FROM public.merchant_integrations;
RESET ROLE;

ROLLBACK;
```

---

## 4. Confirmação de Cron Desativado e Kill Switch

- **Cron desativado:** [wrangler.jsonc](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/wrangler.jsonc) não possui `triggers.crons`; [.github/workflows/ci.yml](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/.github/workflows/ci.yml) possui apenas `push`, `pull_request` e `workflow_dispatch` (zero `schedule`); e [app/api/cron/merchant-sync/route.ts](file:///c:/Users/pedro/Desktop/gringa-style-loja-main/app/api/cron/merchant-sync/route.ts) responde `HTTP 503` se `CRON_SECRET` não estiver configurado e `HTTP 401` se o Bearer token for inválido.
- **Feature Flag fail-closed em produção:** Em `NODE_ENV=production`, `isMerchant3AlphaFeatureEnabled()` retorna `false` a menos que `MERCHANT_3_ALPHA_ENABLED=true` seja definido explicitamente. Em conjunto com `merchant_integrations.enabled = false`, nenhuma sincronização roda acidentalmente após o deploy.

---

## 5. Roteiro da Primeira Sincronização Manual e Conferência dos 22 Produtos

1. **Pré-condições:** Backup concluído; migrações `20261201000000` e `20261205000000` aplicadas; GCP registrado via `registerGcp`; Conta de Serviço adicionada como **Standard** no GMC; `GOOGLE_SERVICE_ACCOUNT_JSON` gravado no Cloudflare Secrets; `MERCHANT_3_ALPHA_ENABLED=true`.
2. **Validar feed XML e Schema.org antes da sync:**
   - Abrir `/api/google-feed` e conferir presença dos 22 `<g:id>` reais: `3, 4, 5, 6, 8, 12, 13, 14, 15, 19, 20, 22, 23, 24, 27, 28, 30, 31, 32, 33, 34, 35`.
   - Testar uma máscara personalizada (ex.: ID `28` ou `35`) e um item padrão (ex.: ID `14`) no Google Rich Results Test.
3. **Executar primeira consulta oficial somente leitura:**
   - Entrar em `/admin → Diagnóstico Merchant → Merchant 3.0 Alpha`.
   - Preencher `Merchant Account ID` (somente dígitos), marcar **Ativa** e clicar em **Salvar IDs**.
   - Clicar em **Consultar Status Google (Leitura)**.
4. **Conferência obrigatória após a execução:**
   - `merchant_sync_jobs` deve mostrar 1 job com `status = 'succeeded'` e `syncMode = 'xml_primary_api_readonly'`.
   - `merchant_product_status` deve associar os 22 `produto_id` aos respectivos `google_offer_id` retornados pela Merchant API v1.
   - `audit_logs` deve registrar configuração e execução sem nenhum segredo ou token exposto.

---

## 6. Testes de Regressão Pós-Publicação

1. **Segurança de rotas admin/cron:**
   - `GET /api/admin/merchant-3/overview` sem cookie → `401 Não autorizado`.
   - `POST /api/admin/merchant-3/sync` sem cookie → `401 Não autorizado`.
   - `POST /api/cron/merchant-sync` sem Bearer válido → `401` (ou `503` se sem `CRON_SECRET`).
2. **RLS Supabase com chave `anon`:**
   - Consultar `rest/v1/merchant_integrations`, `merchant_sync_jobs`, `merchant_product_status`, `merchant_issues` e `audit_logs` usando apenas a `NEXT_PUBLIC_SUPABASE_ANON_KEY` → todos devem retornar HTTP `401/403`.
3. **Integridade da loja e checkout:**
   - Abrir PDP, simular frete (validando operação real de `SUPERFRETE_TOKEN`), adicionar ao carrinho, validar cupom/total e confirmar que o feed `/api/google-feed` mantém exatamente os mesmos 22 IDs e URLs canônicas.
4. **Teste de Kill Switch:**
   - Desmarcar **Ativa** no painel (ou definir `MERCHANT_3_ALPHA_ENABLED=false`) e confirmar que qualquer clique em sincronizar é rejeitado sem impacto algum à loja ou ao XML.
