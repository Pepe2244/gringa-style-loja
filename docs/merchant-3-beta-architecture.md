# Gringa Style — Merchant 3.0 Beta: Arquitetura

- **Baseline de referência:** Merchant 3.0 Alpha.4.1 (`de2ef33c03e62dccb9dc888dcc3a1f07d9e2dda4`)
- **Stack:** Next.js 16.4.6, React 19.2.1, OpenNext Cloudflare, Cloudflare Workers, Supabase PostgreSQL 17.12
- **Modo operacional:** `xml_primary_api_readonly` (escritas externas bloqueadas, cron automático desativado, IA generativa desativada)

## 1. Visão Geral da Arquitetura

A **Merchant 3.0 Beta** adiciona a camada de inteligência determinística (**Merchant Intelligence Center**) sobre a fundação operacional da Alpha.4.1, mantendo desacoplamento total e capacidade de desativação imediata via feature flag (`MERCHANT_3_BETA_ENABLED`, fail-closed por padrão).

```
[Admin UI: MerchantDiagnosticsManager -> aba "Intelligence Center (Beta)"]
        │
        ▼ (same-origin + cookie sessão HMAC v2 + flag MERCHANT_3_BETA_ENABLED)
[API Admin: /api/admin/merchant-intelligence/*]
   ├── GET  /overview
   ├── GET  /products
   ├── GET  /products/[id]
   ├── GET  /logistics
   ├── GET  /recommendations
   ├── POST /recommendations/transition
   └── POST /recalculate (somente cálculo local, sem chamadas ao Google)
        │
        ▼
[Coordinator Service: lib/merchant-intelligence/service.ts]
   ├── scoring/         (Agente 2: Technical Health, Data Confidence, Commercial Performance)
   ├── shipping/        (Agente 3: Diagnóstico, Cache PII-free, Adaptadores SuperFrete/Correios)
   ├── reconciliation/  (Agente 4: A01 país, A02 cobertura vs completude, A03 projeção)
   ├── history/         (Agente 5: Snapshots canônicos SHA-256, tendências, retenção free-tier)
   └── recommendations/ (Agente 5: Regras determinísticas, deduplicação, decisões humanas)
        │
        ▼ (service_role exclusivamente)
[Supabase PostgreSQL — Migration 20261208000000]
   ├── product_health_scores
   ├── product_health_score_snapshots
   ├── shipping_quotes
   ├── optimization_suggestions
   └── merchant_issues (+ coluna aditiva country)
```

## 2. Fronteiras, Contratos e Feature Flags

- **Contratos compartilhados:** `lib/merchant-intelligence/types.ts` e `lib/merchant-intelligence/view-types.ts`.
- **Feature Flags (`lib/merchant-intelligence/flags.ts`):**
  - `MERCHANT_3_BETA_ENABLED`: padrão `false` (fail-closed). Desativar esta variável retorna HTTP `503` com código `beta_disabled` nas rotas da Beta preservando 100% da Alpha.4.1.
  - `MERCHANT_3_BETA_SHIPPING_CACHE_ENABLED`: controla o cache persistente de cotações (exige `MERCHANT_3_BETA_ENABLED=true`).
  - Guardrails imutáveis em código: `writeLocked: true`, `cronEnabled: false`, `aiEnabled: false`.
- **Compatibilidade Cloudflare Workers:** todos os módulos puros (`scoring`, `shipping`, `reconciliation`, `history`, `recommendations`, `flags`, `validation`) utilizam apenas Web APIs (`crypto.subtle`, `URL`, `TextEncoder`) sem dependências nativas do Node.js.

## 3. Preservação da Alpha.4.1

- Nenhuma migration histórica (11 arquivos anteriores) foi modificada.
- O feed XML (`app/api/google-feed`, `lib/merchant.ts`, `lib/merchant-xml.ts`) não foi modificado.
- A fila de sincronização, lease, fencing token, OAuth RS256 e políticas RLS da Alpha.4.1 foram integralmente preservados.

## 4. Limites da Reconciliação (A01–A04)

- **A01 (País):** coluna `country` adicionada a `merchant_issues` (`^[A-Z]{2}$` ou `NULL`). O planejador `buildCountryReconciliationPlan` só autoriza escopos explicitamente observados em `destinationStatuses`; países ausentes nunca são inferidos e issues sem país bloqueiam o encerramento daquele contexto.
- **A02 (Cobertura vs Completude):** `evaluateResponseCompleteness` (integridade da resposta Google) é estritamente separada de `computeCatalogCoverage` (fração do catálogo local associada). Uma consulta completa pode ter cobertura parcial do catálogo.
- **A03 (Respostas projetadas):** bloqueio por query params (`fields`, `$fields`, `readMask`, `read_mask`, `fieldMask`, `updateMask`, `mask`) e cabeçalhos (`X-Goog-FieldMask`). Respostas projetadas nunca autorizam reconciliação mesmo quando arrays estão presentes.
- **A04 (Testes reais PostgreSQL):** validados diretamente em Postgres 17.12 isolado (`tests/merchant-3-beta-reconciliation-pg.test.mts`).

## 5. Estimativa de Recursos (Infraestrutura Gratuita)

Para o catálogo atual (~22 produtos ativos, projetado até ~500 produtos):
- `product_health_scores`: 1 linha por produto (~4 KB/linha -> ~88 KB para 22 produtos; ~2 MB para 500 produtos).
- `product_health_score_snapshots`: retenção free-tier (~31 snapshots/produto no pior caso via `planRetention`) -> ~682 linhas (~2,5 MB para 22 produtos).
- `optimization_suggestions`: ~3 a 8 recomendações/produto (~150 linhas -> < 300 KB).
- `shipping_quotes`: expiração automática por TTL + limpeza via `cleanup_merchant_3_beta_retention` (< 1 MB).
- **Custo adicional:** R$ 0,00 (100% dentro dos limites gratuitos de Supabase e Cloudflare Workers).
