# Gringa Style — Arquitetura Revisada do Merchant Center 3.0

Este documento consolida as decisões da **Fase Zero (aprovada com ressalvas)** e a implementação em desenvolvimento da **Fase Alpha**.

---

## 1. Princípios Arquiteturais Obrigatórios

1. **Fonte central e preservação de 2.0/2.1:** Supabase permanece a única fonte de verdade do catálogo (`produtos` + `shipping_policies`). URLs, slugs, IDs, preços, estoque, carrinho, checkout e `/api/google-feed` não são alterados.
2. **XML Primário + API Somente Leitura:** O modo inicial obrigatório é `xml_primary_api_readonly`. A Merchant API é usada exclusivamente para leitura de status oficial, fontes de dados e relatórios. Operações de escrita (`insert`, `patch`, `delete`, `updateDataSource`) permanecem bloqueadas em código por operação/endpoint.
3. **Zero duplicação de módulos e tabelas:**
   - `shipping_policies`, `lib/shipping.ts` (SuperFrete + Correios Internacional + fallback regional), `pedidos` e `analytics_*` são reutilizados.
   - Melhor Envio e Frenet **não** entram nesta fase; primeiro valida-se o funcionamento real do SuperFrete em produção, mantendo **cotação manual** como modalidade operacional válida.
   - IA generativa (`Gemini`) fica explicitamente adiada para o **Merchant 3.1**.
4. **Segurança e isolamento de credenciais:**
   - Segredos residem exclusivamente em variáveis de ambiente / Cloudflare Wrangler Secrets (`wrangler secret put`).
   - Todas as tabelas do Merchant 3.0 possuem RLS habilitada com acesso exclusivo de `service_role`.
   - Tokens OAuth2 Google são armazenados em cache isolado por hash SHA-256 de `(client_email + escopos ordenados)`.

---

## 2. Revisões Incorporadas ao Modelo de Dados (Alpha e Próximas Fases)

### 2.1. Implementado na Fase Alpha (`20261205000000_merchant_3_0_alpha_core.sql`)

- **`merchant_integrations`**: controla `enabled`, `sync_mode` e IDs públicos (`merchant_account_id`, `data_source_id`, `gsc_site_url`, `ga4_property_id`).
- **`merchant_sync_jobs` + `claim_merchant_sync_job`**:
  - Índice parcial único `idx_merchant_sync_jobs_active_lock` em `(provider, job_type) WHERE status = 'running'` para impedir execução simultânea.
  - Lease com expiração (`lease_owner`, `lease_expires_at`), recuperação automática de jobs interrompidos, backoff exponencial limitado a 1h e estado terminal `dead_letter`.
- **`merchant_product_status`**: espelho oficial do status Google (`approved`, `disapproved`, `pending`, `limited`, `unknown`) e `destination_statuses`.
- **`merchant_issues`**: utiliza coluna `scope_key` (`COALESCE(produto_id::text, 'global')`) na chave única `(scope_key, source, code)`, evitando duplicações quando `produto_id` é `NULL`.
- **`audit_logs` + `cleanup_merchant_3_retention`**: trilha sanitizada (remove tokens, segredos, senhas e chaves privadas antes de gravar) e retenção automática (90 dias para jobs finalizados, 180 dias para auditoria).

### 2.2. Especificação Aprovada para Próximas Fases

- **Fase Beta — Logística Inteligente & Health Score:**
  - Modalidades explícitas: `manual`, `automatica` (`calculated`/`fixed`/`free`) e `hibrida`.
  - **Product Health Score 2.0** dividido em 3 dimensões independentes (para não penalizar produtos novos sem vendas e separar dado ausente de resultado zero):
    1. `technical_health_score` (qualidade cadastral, logística, mídia, conformidade)
    2. `commercial_performance_score` (impressões, cliques, CTR, conversões — calculado somente quando `data_confidence` atingir limiar mínimo)
    3. `data_confidence` (`insufficient`, `low`, `medium`, `high` com contagem de amostra)
  - Nova tabela `product_health_score_snapshots` com PK composta/UUID + `captured_at` para preservar histórico evolutivo.
  - Sugestões de frete baseadas em `shipping_quotes` permanecem consultivas até confirmação explícita do administrador.
- **Fase RC — SEO, GA4 & Conversões:**
  - Substituição da flag isolada `ga4_purchase_sent_at` por **Outbox Transacional (`conversion_outbox`)** com `transaction_id` estável (`codigo_pedido`), `attempt_count`, `next_retry_at`, `status` (`pending`, `sent`, `dead_letter`) e bloqueio atômico.
  - Cliques de WhatsApp (`whatsapp_click`) e intenção de compra (`purchase_intent`) jamais são contabilizados como venda concluída; somente pedidos reconciliados entram no evento `purchase`.
  - Respeito explícito a consentimento (`consent_analytics`) antes de enviar `client_id` ao GA4 Measurement Protocol.
- **9º Pilar — Commerce Readiness:**
  - Implementado desde a Alpha em `lib/merchant-commerce-readiness.ts` para monitorar continuamente elegibilidade entre Listagens Gratuitas e Google Shopping Ads (especialmente transparência de preço, frete manual, política de devolução e restrição de checkout via WhatsApp).

---

## 3. Plano de Reversão (Banco, Aplicação e Google Merchant Center)

1. **Reversão instantânea (0s):** desativar `merchant_integrations.enabled = false` no painel admin ou definir `MERCHANT_3_ALPHA_ENABLED=false`. O feed XML e o Schema.org continuam idênticos.
2. **Reversão de código:** `wrangler rollback` no Cloudflare Workers.
3. **Reversão de banco:** exportar/backup prévio das tabelas e executar `supabase/rollbacks/20261205000000_merchant_3_0_alpha_core_rollback.sql`.
4. **Reversão no Google Merchant Center (para fases futuras que venham a ativar API suplementar/primária):** manter a fonte XML cadastrada (ou pausada, nunca excluída imediatamente durante a janela de transição) no Merchant Center para reativação em 1 clique caso qualquer integração de API seja desfeita.
