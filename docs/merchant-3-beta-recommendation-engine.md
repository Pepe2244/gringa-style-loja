# Gringa Style — Merchant 3.0 Beta: Histórico & Recommendation Engine

Módulos: `lib/merchant-intelligence/history/` e `lib/merchant-intelligence/recommendations/`.

## 1. Inteligência Histórica (Snapshots)

### 1.1 Deduplicação Canônica
- `snapshotContent()` extrai exclusivamente campos semânticos (versões de fórmula, scores, status, cobertura, dimensões ordenadas e `recommendationKeys` ordenadas), ignorando timestamps voláteis (`calculatedAt`, `observedAt`, `capturedAt`).
- `contentHash()` calcula SHA-256 (Web Crypto) sobre o JSON canônico (`canonicalJson`).
- `shouldCreateSnapshot()` bloqueia a inserção de snapshot redundante (`reason: 'identical_hash'`) quando o conteúdo não mudou.

### 1.2 Comparação de Tendência e Mudança de Fórmula
- `compareSnapshots(previous, current, epsilon = 1)` retorna:
  - `first` (primeiro snapshot)
  - `formula_changed` (sempre que `technicalFormulaVersion` ou `confidenceFormulaVersion` divergir — **deltas são obrigatoriamente `null`**, impedindo comparação direta entre fórmulas incompatíveis)
  - `improved` (`scoreDelta >= +1`), `regressed` (`scoreDelta <= -1`), `unchanged`

### 1.3 Retenção Compatível com Infraestrutura Gratuita
`planRetention()` mantém por produto:
- Os últimos `5` snapshots (`keepLatest`)
- O último snapshot de cada dia nos últimos `14` dias UTC (`dailyDays`)
- O último snapshot de cada semana nas últimas `12` semanas (`weeklyWeeks`)
- O primeiro snapshot de cada combinação de versão de fórmula (`keepFormulaBoundaries`)
- Volume máximo estimado: ~31 snapshots por produto (~682 linhas para 22 produtos).

## 2. Recommendation Engine (Determinístico)

### 2.1 Estrutura e Identidade Estável
- `buildRecommendationStableKey(productId, ruleId, scopeKey)` gera chave estável no padrão `/^[A-Za-z0-9:_.\-|]{1,200}$/`.
- `computeRecommendationPriority(severity, effort)` combina severidade (`critical=100`, `high=75`, `medium=50`, `low=25`, `info=10`) + bônus de esforço rápido (`minutes=+15`, `hours=+8`, `days=+2`, `unknown=0`).

### 2.2 Categorias Cobertas (10/10)
`identifiers`, `logistics`, `pricing`, `stock`, `commercial_attributes`, `seo`, `schema_org`, `merchant_center`, `data_quality`, `commerce_readiness`.

### 2.3 Regras de Governança e Decisões Humanas
- **Impacto estritamente qualitativo:** nenhuma regra inventa impacto percentual sobre vendas, cliques ou posicionamento (verificado em teste automatizado).
- **Nenhuma mutação automática do catálogo:** recomendações são estritamente consultivas.
- **Preservação de decisões humanas (`reconcileRecommendations`):**
  - `acknowledged` permanece `acknowledged` em recálculos subsequentes.
  - `ignored` exige justificativa entre 10 e 500 caracteres, permanece `ignored` e registra nota explícita caso a severidade escale acima de `ignoredAtSeverity`.
  - Quando um achado desaparece, `open`/`acknowledged` transita para `resolved`; `ignored` é preservado.
  - Se um achado previamente `resolved` reaparece, reabre como `open` incrementando `reopenCount`.

### 2.4 Extensibilidade para Merchant 3.1 (IA)
O contrato `RecommendationEnricher` está definido apenas em nível de tipo/interface em `engine.ts`, sem nenhuma integração de Gemini ou OpenAI nesta entrega.
