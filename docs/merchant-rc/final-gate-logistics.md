# Final Gate de logística e procedência (RC01–RC03)

## RC01 — Integração do resolver logístico público

O caminho público de frete em `lib/shipping.ts` (`quoteShipping`) e `app/api/shipping/route.ts` conecta-se diretamente ao resolver canônico `resolvePublicLogisticsPackage` (`lib/merchant-rc/logistics-evidence-store.ts`) e ao planejador `planPublicPackage` (`lib/merchant-rc/public-shipping.ts`) quando a feature flag `MERCHANT_3_RC_PUBLIC_LOGISTICS_ENABLED` (com Stable e logística canônica habilitadas, sem kill switch) está ativa.

- **Preservação do legado:** com as flags desativadas (padrão), `quoteShipping` mantém 100% do comportamento comercial anterior sem consultar `merchant_rc_logistics_evidence`.
- **Múltiplos produtos e quantidades:** `parseCanonicalCart` normaliza `items`, `product_ids` e `product_id`, agrega duplicidades e respeita teto de 99 unidades.
- **Envelope, limites e frete manual:** pacotes acima de 30 kg, lado > 100 cm, soma de dimensões > 200 cm, origens de postagem divergentes ou sem peso estimável retornam `ManualShippingRequired` (HTTP `422`, `shipping_quote_kind: 'manual'`, `tariff_source: 'manual'`).
- **Orçamento e cache:** chamadas ao provedor passam por `claim_merchant_rc_shipping_call` / `release_merchant_rc_shipping_call` e chave canônica versionada (`buildShippingQuoteCacheKey`).

## RC02 — Classificação de cotações com medidas estimadas

`annotatePublicShipping` (`lib/merchant-rc/public-shipping.ts`) separa explicitamente origem da tarifa, origem das medidas, confiabilidade da embalagem e tipo da cotação:

- `tariff_source`: `'superfrete' | 'correios' | 'fallback'`
- `package_source`: `'approved_evidence' | 'estimated_catalog_weight' | 'assembled_packages' | 'unknown'`
- `package_reliability`: `'confirmed' | 'hypothetical' | 'unknown'`
- `shipping_quote_kind`: `'confirmed_package' | 'hypothetical_package' | 'estimated_fallback'`
- `is_estimate`: `true` sempre que `!providerAnswered || !confirmed`

Uma resposta válida do SuperFrete ou Correios sobre embalagem hipotética ou empilhada nunca é promovida a cotação oficial confirmada (`is_estimate: true`, `shipping_quote_kind: 'hypothetical_package'`).

## RC03 — Procedência logística integrada ao motor Beta

A migration incremental `20261214000000_merchant_3_0_rc_logistics_gate.sql` adiciona:

- Colunas e constraint de revogação auditada (`revoked_at`, `revoked_by`, `revocation_reason`) em `public.merchant_rc_logistics_evidence`.
- Trigger `merchant_rc_logistics_revision` incrementando `evidence_revision` em qualquer mutação da evidência logística.
- RPCs `service_role`-only: `read_merchant_rc_approved_logistics`, `read_merchant_rc_recalc_logistics_evidence` e `revoke_merchant_rc_logistics`.

`lib/merchant-intelligence/service.ts` consome `approvedLogistics` via `diagnoseApprovedLogistics` (`lib/merchant-rc/logistics-diagnostic.ts`), conectando a evidência aprovada ao Technical Health Score, Data Confidence Score, resumo logístico, recomendações e detalhamento individual. Evidências preliminares (`in_review`) não resolvem recomendações; aprovação resolve após recálculo; revogação incrementa revisão, registra `audit_logs` (`merchant_rc_logistics_revoke`) e reabre a recomendação no recálculo seguinte.

## Verificação

- `tests/merchant-rc-logistics-gate.test.mts`: cobre `quoteShipping` público (legado desligado, embalagem confirmada, empilhamento multi-unidade, embalagem hipotética, falha de evidência, fallback de provedor, frete manual 422) e fluxo real PostgreSQL 17.12 completo (`import → in_review → recalc → approved → recalc → revoke → recalc`).
