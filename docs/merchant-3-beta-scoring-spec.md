# Gringa Style — Merchant 3.0 Beta: Especificação de Pontuação

Módulo: `lib/merchant-intelligence/scoring/` (funções puras, determinísticas, sem I/O).

## 1. Princípios Fundamentais

1. **Desconhecido não é zero:** ausência de evidência (`unknown`) ou critério `not_applicable` nunca recebe nota `0`; ambos são excluídos do denominador.
2. **Sem dupla penalização:** cada issue do Google Merchant Center é classificada em exatamente **uma** dimensão por `classifyGoogleIssue()`.
3. **Evidência desatualizada (`stale`):** recebe fator de peso `STALE_EVIDENCE_FACTOR = 0.5`, sem zerar o critério.
4. **Cobertura mínima obrigatória:**
   - `coverage < 0.30` (`PROVISIONAL_FLOOR`) -> `status = 'unavailable'`, `score = null`.
   - `0.30 <= coverage < 0.60` (`MIN_COVERAGE`) -> `status = 'provisional'`, nota acompanhada de aviso explícito.
   - `coverage >= 0.60` -> `status = 'available'`.
5. **Versionamento explícito:** toda mudança de peso ou limiar exige nova versão (`TECHNICAL_FORMULA_VERSION`, `CONFIDENCE_FORMULA_VERSION`, `COMMERCIAL_FORMULA_VERSION`).

## 2. Technical Health Score (`beta-tech-1.0`)

| Dimensão | Peso Definitivo | Critérios Avaliados | Evita Dupla Penalização |
| --- | :---: | --- | --- |
| `google_status` | 25% | Aprovação oficial (`approved`=100, `limited`=55, `disapproved`=0, `pending`/`unknown`=desconhecido), associação quando resposta completa, issues gerais | Issues específicas são roteadas para suas dimensões |
| `commercial_attributes` | 20% | Nome, descrição, imagem principal/galeria, categoria Google, condição; atributos de vestuário apenas quando `requiresApparelAttributes=true` | Atributos de vestuário são `not_applicable` para não-vestuário |
| `logistics` | 20% | Peso real, dimensões (C×L×A), ausência de campos inválidos, clareza de modalidade (manual ≠ grátis, fallback penalizado moderadamente), separação preparo/trânsito | Se diagnóstico logístico ausente -> `unknown` |
| `price_availability` | 15% | Preço positivo válido, consistência promocional (`promo < normal`, janela válida), consistência estoque/disponibilidade | Issues de preço/estoque ficam apenas aqui |
| `seo_schema` | 10% | Comprimento de título (>=20), descrição (>=80), slug, JSON-LD Product/Offer quando observados | JSON-LD não observado -> `unknown` |
| `identifiers` | 10% | Marca, GTIN (validação GS1 módulo 10), MPN; respeita `identifier_exists = false` | Quando `identifier_exists=false`, GTIN/MPN são `not_applicable` |

**Janelas de atualidade:** Google = 72h, Logística = 7 dias, Schema = 30 dias, Catálogo = 90 dias.

## 3. Data Confidence Score (`beta-conf-1.0`)

Mede a confiabilidade dos dados em 8 componentes independentes:
- `coverage` (20%), `freshness` (15%), `consistency` (15%), `provenance` (10%), `validation` (10%), `completeness` (10%), `identifier_quality` (10%), `logistics_reliability` (10%).
- **Regra de resultado provisório:** se `technical.score >= 70` (`HIGH_TECHNICAL_SCORE`) e `confidence.score < 60` (`LOW_CONFIDENCE_SCORE`) ou `null`, o motor marca `provisionalTechnical = true` com motivo explícito em pt-BR.

## 4. Commercial Performance Score (`beta-comm-1.0`)

- **Nunca confunde cliques no WhatsApp com vendas:** `whatsappClicksExcluded` é explicitamente excluído do cálculo de conversão.
- **Nunca penaliza produtos novos:** idade `< 14` dias (`NEW_PRODUCT_DAYS`) retorna `status: 'insufficient_data'`, `isNewProduct: true`, `score: null`.
- **Nunca inventa métricas:** exige `impressions >= 100` e `exposureDays >= 14`; caso contrário retorna `insufficient_data` com explicação clara.
- **Fórmula quando há evidência suficiente:** `CTR` (50%, referência heurística 2% = 100), `Conversão verificada` (35%, referência heurística 2% = 100, exige `>= 30` cliques), `Tendência` (15%).
- **Preparação para RC:** declara `futureIntegrations: ['merchant_reports', 'search_console', 'ga4']`.
